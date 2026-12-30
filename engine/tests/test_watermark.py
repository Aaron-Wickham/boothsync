"""The watermark: its copy, its place in every shape, and what is drawn (read back from real pixels)."""
from __future__ import annotations

import shutil
import subprocess

import numpy as np
import pytest

from boothsync import watermarks
from boothsync.export.recipe import Spec
from boothsync.export.render import RenderFailed, render_mp4
from boothsync.export.timeline import ClipItem, ExportSequence, Keyframe, Light, Media, Param, Rate
from boothsync.export.watermark import MarkDraw, drawn, first_place_said, shape_of
from boothsync.jobs.failure import JobError
from boothsync.project.models import Watermark, WatermarkPlace

needs_sips = pytest.mark.skipif(shutil.which("sips") is None, reason="needs sips, the image tool in macOS")
SOFT = ["-c:v", "libx264", "-preset", "ultrafast", "-qp", "4", "-pix_fmt", "yuv420p"]


def image(path, w=40, h=20, color="white", alpha=1.0, more=""):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color={color}@{alpha}:s={w}x{h},format=rgba{more}", "-frames:v", "1", str(path)], check=True)
    return path


def mark(w=1920, h=1080, on=True, opacity=100, **places):
    return Watermark(image="a" * 16, name="logo.png", width=w, height=h, on=on, opacity=opacity,
                     places=places.get("places") or {"1.78": WatermarkPlace(x=0.5, y=0.5, size=1920 / 1080)})


# -- where it goes ---------------------------------------------------------------


def test_the_same_mark_is_200_percent_on_4k_and_100_on_1080p():
    big, small = drawn(mark(), 3840, 2160), drawn(mark(), 1920, 1080)
    assert (big.x, big.y, big.w, big.h, big.percent) == (0, 0, 3840, 2160, 200)
    assert (small.x, small.y, small.w, small.h, small.percent) == (0, 0, 1920, 1080, 100)
    assert big.enlarged and not small.enlarged


def test_halves_round_up_as_on_the_screen():
    m = drawn(mark(900, 300, places={"1.78": WatermarkPlace(x=0.8864583333, y=1957 / 2160, size=700 / 2160)}), 3840, 2160)
    assert (m.w, m.h, m.y) == (700, 233, 1841)  # 1840.5: ui/src/lib/watermark.test.ts has the same


def test_480p_is_the_same_shape_as_1080p():
    assert shape_of(854, 480) == shape_of(1920, 1080) == "1.78"
    assert shape_of(1080, 1920) == shape_of(480, 854) == "0.56"


def test_a_new_shape_keeps_the_corner_its_margin_and_its_share_of_the_short_side():
    m = mark(400, 100, places={"1.78": WatermarkPlace(x=1 - (43.2 + 100) / 1920, y=1 - (43.2 + 25) / 1080, size=200 / 1080)})
    wide, square = drawn(m, 1920, 1080), drawn(m, 1080, 1080)
    for d, (w, h) in ((wide, (1920, 1080)), (square, (1080, 1080))):
        assert (d.w, d.h) == (200, 50)
        assert abs(w - d.x - d.w - 43) <= 1 and abs(h - d.y - d.h - 43) <= 1


def test_on_an_upright_video_it_starts_top_right_clear_of_the_phone_apps():
    m = mark(400, 100, places={"1.78": WatermarkPlace(x=1 - (43.2 + 100) / 1920, y=1 - (43.2 + 25) / 1080, size=200 / 1080)})
    d = drawn(m, 1080, 1920)
    assert (d.w, d.h) == (200, 50) and abs(1080 - d.x - d.w - 65) <= 1 and abs(d.y - 269) <= 1
    feed = drawn(m, 1080, 1350)  # 4:5 shows in a feed, with nothing over it
    assert abs(1080 - feed.x - feed.w - 43) <= 1 and abs(feed.y - 43) <= 1
    mine = m.model_copy(update={"places": m.places | {"0.56": WatermarkPlace(x=0.2, y=0.8, size=0.2)}})
    assert drawn(mine, 1080, 1350).x < 200  # an upright place the user chose is what another one starts from


@pytest.fixture
def overlay(tmp_path):
    """A full 16:9 overlay: see-through but for a logo of 384 x 108 at the bottom left, 96 from both edges."""
    got = watermarks.add(image(tmp_path / "overlay.png", 1920, 1080, "white", 0.0, ",drawbox=x=96:y=876:w=384:h=108:color=white@1:t=fill:replace=1"))
    return Watermark(image=got["id"], name="overlay.png", width=1920, height=1080, places={"1.78": WatermarkPlace(x=0.5, y=0.5, size=1920 / 1080)})


def _logo(d):
    k = d.w / 1920
    return round(d.x + 96 * k), round(d.y + 876 * k), round(384 * k), round(108 * k)


@needs_sips
def test_a_full_overlay_goes_by_the_part_that_shows(overlay):
    assert np.allclose(watermarks.seen_box(overlay.image), (96 / 1920, 876 / 1080, 480 / 1920, 984 / 1080), atol=1e-3)
    x, y, w, h = _logo(drawn(overlay, 1080, 1920))
    assert abs(x + w - (1080 - 65)) <= 2 and abs(y - 269) <= 2 and abs(w - 324) <= 2  # top right, not across the middle
    x, y, w, h = _logo(drawn(overlay, 1080, 1080))
    assert abs(x - 96) <= 2 and abs(y + h - 984) <= 2 and abs(w - 384) <= 2  # the same corner
    assert _logo(drawn(overlay, 1920, 1080)) == (96, 876, 384, 108)


@needs_sips
def test_a_video_saved_with_the_old_place_is_told_from_one_with_the_new(overlay):
    assert first_place_said(overlay, 1920, 1080) == ""  # its own place
    assert first_place_said(overlay, 1080, 1920).startswith("@")
    assert first_place_said(overlay.model_copy(update={"on": False}), 1080, 1920) == ""
    logo = mark(400, 100, places={"1.78": WatermarkPlace(x=0.9, y=0.9, size=0.2)})
    assert first_place_said(logo, 1080, 1080) == ""  # a logo on a square one is where it was


def test_one_that_fills_a_wide_frame_fits_inside_an_upright_one():
    d = drawn(mark(), 1080, 1920)
    assert (d.x, d.w) == (0, 1080) and abs(d.y + d.h / 2 - 960) <= 1


def test_a_shape_with_its_own_place_uses_it():
    m = mark(400, 100, places={"1.78": WatermarkPlace(x=0.1, y=0.1, size=0.2), "0.56": WatermarkPlace(x=0.5, y=0.5, size=0.5)})
    assert drawn(m, 1080, 1920).w == 540


@pytest.mark.parametrize("x,y", [(-3, 0.5), (4, 0.5), (0.5, -3), (0.5, 4), (4, 4)])
def test_it_never_leaves_the_picture(x, y):
    d = drawn(mark(400, 100, places={"1.78": WatermarkPlace(x=x, y=y, size=0.2)}), 1920, 1080)
    assert d.x < 1920 - 7 and d.y < 1080 - 7 and d.x + d.w > 7 and d.y + d.h > 7


def test_off_is_none():
    assert drawn(mark(on=False), 1920, 1080) is None
    assert drawn(None, 1920, 1080) is None


# -- its copy --------------------------------------------------------------------


@needs_sips
def test_the_copy_outlives_the_original_and_the_same_image_is_kept_once(tmp_path):
    src = image(tmp_path / "My logo.png", 64, 32, "red", 0.5)
    got = watermarks.add(src)
    assert (got["name"], got["width"], got["height"]) == ("My logo.png", 64, 32)
    assert watermarks.add(src)["id"] == got["id"]
    src.unlink()
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(watermarks.path_of(got["id"])), "-f", "rawvideo", "-pix_fmt", "rgba", "-"], capture_output=True).stdout
    assert len(raw) == 64 * 32 * 4 and abs(raw[3] - 128) <= 1 and raw[0] >= 250


@needs_sips
def test_a_turned_photo_is_stood_up(tmp_path):
    flat = tmp_path / "flat.jpg"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=64x32", "-frames:v", "1", str(flat)], check=True)
    d = flat.read_bytes()
    exif = b"Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0"
    turned = tmp_path / "turned.jpg"
    turned.write_bytes(d[:2] + b"\xff\xe1" + (len(exif) + 2).to_bytes(2, "big") + exif + d[2:])
    got = watermarks.add(turned)
    assert (got["width"], got["height"]) == (32, 64)


@pytest.mark.parametrize("name,body,why", [
    ("logo.svg", b"<svg/>", "Use a PNG or a JPEG."), ("logo.png", b"GIF89a....", "Use a PNG or a JPEG."),
    pytest.param("cut.png", b"\x89PNG\r\n\x1a\n1234", "That image can't be read. Save it again as a PNG.", marks=needs_sips),
])
def test_other_files_are_refused_in_words(tmp_path, name, body, why):
    f = tmp_path / name
    f.write_bytes(body)
    with pytest.raises(ValueError, match=why):
        watermarks.add(f)


def test_a_file_that_is_gone_says_so(tmp_path):
    with pytest.raises(ValueError, match="Can't find that image"):
        watermarks.add(tmp_path / "no.png")


@needs_sips
def test_the_last_one_is_offered_switched_off(tmp_path):
    assert watermarks.last() is None
    got = watermarks.add(image(tmp_path / "logo.png"))
    watermarks.remember(mark().model_copy(update={"image": got["id"]}))
    assert watermarks.last().on is False and watermarks.last().name == "logo.png"
    watermarks.remember(None)  # taking it off forgets nothing
    assert watermarks.last() is not None


# -- what is drawn ---------------------------------------------------------------


@pytest.fixture
def soft(monkeypatch):
    from boothsync.export import render
    monkeypatch.setattr(render, "encoder_args", lambda s, fps, software: ("h264_videotoolbox", SOFT))


def film(tmp_path, color="0x404040", keys=(), lights=(), gap=0):
    src = tmp_path / "cam.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color={color}:s=320x180:r=25:d=2", "-c:v", "libx264", "-qp", "2", "-pix_fmt", "yuv420p", str(src)], check=True)
    params = [Param(name="scale", value=100.0)]
    if keys:
        params.append(Param(name="opacity", value=100.0, keys=[Keyframe(frame=f, value=v) for f, v in keys]))
    item = ClipItem(name="cam", media_id="m", start=0, end=25, src_in=0, src_out=25, params=params)
    m = Media(id="m", path=str(src), duration=50, width=320, height=180, audio_channels=0)
    return ExportSequence(name="s", width=320, height=180, rate=Rate(timebase=25, ntsc=False), duration=25 + gap, video=[[item]], audio=[], media=[m], markers=[], lights=list(lights))


def frames(path, w=320, h=180):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w).astype(int)


def saved(seq, tmp_path, m, **spec):
    return frames(render_mp4(seq, tmp_path / "out.mp4", lambda i: None, Spec(320, 180, mbps=5, sound="none", mark=m, **spec)).path)


def drawn_at(tmp_path, x=100, y=60, w=80, h=40, opacity=100, **kind):
    return MarkDraw(path=str(image(tmp_path / "wm.png", 40, 20, **kind)), x=x, y=y, w=w, h=h, opacity=opacity, percent=200.0)


def test_it_is_drawn_where_it_was_put_at_its_size_and_opacity(soft, tmp_path):
    seq = film(tmp_path)
    plain = saved(seq, tmp_path, None)[12]
    got = saved(seq, tmp_path, drawn_at(tmp_path))[12]
    assert got[80, 140] >= 250 and abs(got[62, 102] - 255) <= 6 and abs(got[97, 177] - 255) <= 6
    outside = np.ones_like(got, bool)
    outside[58:102, 98:182] = False
    assert np.abs(got - plain)[outside].max() <= 3
    half = saved(seq, tmp_path, drawn_at(tmp_path, opacity=50))[12]
    assert abs(half[80, 140] - (255 + plain[80, 140]) / 2) <= 4


def test_it_is_on_every_frame_of_every_piece(soft, tmp_path):
    seq = film(tmp_path)
    item = seq.video[0][0]
    seq.video[0] = [item.model_copy(update={"start": a, "end": a + 5, "src_in": a, "src_out": a + 5}) for a in range(0, 25, 5)]
    assert saved(seq, tmp_path, drawn_at(tmp_path))[:, 80, 140].min() >= 250


def test_a_flash_leaves_it_alone(soft, tmp_path):
    seq = film(tmp_path, lights=[Light(kind="light", frame=5, frames=8, amount=1.0)])
    got = saved(seq, tmp_path, drawn_at(tmp_path, color="black"))
    assert got[5, 10, 10] >= 240 and got[5, 80, 140] <= 6


def test_it_fades_with_the_picture_and_isnt_there_where_there_is_none(soft, tmp_path):
    seq = film(tmp_path, color="white", keys=[(0, 0), (10, 100), (24, 100)], gap=10)
    got = saved(seq, tmp_path, drawn_at(tmp_path))
    assert got[0, 80, 140] <= 4 and got[30, 80, 140] <= 4
    for n in range(1, 25):  # white on white: it can't be seen on any frame of the fade
        assert abs(got[n, 80, 140] - got[n, 10, 10]) <= 3, n


def test_soft_edges_have_no_dark_rim(soft, tmp_path):
    """White beside see-through black: made bigger, its edge goes from white to the picture and never under it."""
    m = drawn_at(tmp_path, more=",geq=r='if(lt(X,20),255,0)':g='if(lt(X,20),255,0)':b='if(lt(X,20),255,0)':a='if(lt(X,20),255,0)'")
    seq = film(tmp_path, color="white")
    assert saved(seq, tmp_path, m)[12].min() >= 250


def test_one_partly_outside_and_bigger_than_the_frame(soft, tmp_path):
    got = saved(film(tmp_path), tmp_path, drawn_at(tmp_path, x=-60, y=-30, w=440, h=220))[12]
    assert got.min() >= 250


def test_without_its_image_the_export_stops_and_says_so(soft, tmp_path):
    m = drawn_at(tmp_path)
    (tmp_path / "wm.png").write_bytes(b"\x89PNG\r\n\x1a\nbroken")
    for _ in range(2):
        with pytest.raises((JobError, RenderFailed), match="watermark"):
            saved(film(tmp_path), tmp_path, m)
        assert not (tmp_path / "out.mp4").exists()
        (tmp_path / "wm.png").unlink(missing_ok=True)


@pytest.mark.parametrize("kind", ["png", "jpg"])
def test_an_image_too_big_is_refused_before_it_is_drawn(tmp_path, monkeypatch, kind):
    """A small file can hold a picture that fills the memory: its size is in its first bytes."""
    if kind == "png":
        body = b"\x89PNG\r\n\x1a\n" + (13).to_bytes(4, "big") + b"IHDR" + (60000).to_bytes(4, "big") * 2 + b"\x08\x06\0\0\0"
    else:
        body = b"\xff\xd8\xff\xe0\0\x04ab\xff\xff\xc2\0\x0b\x08" + (60000).to_bytes(2, "big") * 2 + b"\x01\x01\x11\0"
    (tmp_path / f"big.{kind}").write_bytes(body)
    monkeypatch.setattr(watermarks, "one_shot", lambda *a, **k: pytest.fail("it was drawn"))
    with pytest.raises(ValueError, match="too big. Use one up to 8192 pixels wide"):
        watermarks.add(tmp_path / f"big.{kind}")


@pytest.mark.parametrize("kind", ["png", "jpg"])
def test_the_size_an_image_says(tmp_path, kind):
    assert watermarks._size(image(tmp_path / f"a.{kind}", 640, 334)) == (640, 334)
