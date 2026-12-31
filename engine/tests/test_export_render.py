"""The direct MP4 render (export/render.py): the same picture the XML describes (scale, position and zoom
as clips_framing computes them for the app's preview), the camera's colour match, black where V1 is
empty, the sequence's own mix as its sound, stopping cleanly; and poster frames drawn the same way."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import threading
import time
from pathlib import Path

import numpy as np
import pytest

from boothsync.clips_framing import WINDOW_H, WINDOW_W, fit, offset_px
from boothsync.colour_match import apply
from boothsync.export import encode, render as rendering
from boothsync.export.bitrate import read_bitrate
from boothsync.export.posters import frame_score, write_poster
from boothsync.export.recipe import Spec, auto_mbps
from boothsync.export.render import Look, RenderCancelled, aac_args, piecewise, render_mp4, value_at, work_places
from boothsync.jobs.failure import JobError
from boothsync.export.timeline import ClipItem, ExportSequence, Keyframe, Lumetri, Media, Param, Rate

RATE = Rate(timebase=30, ntsc=True)
FPS = 30000 / 1001
SX, SY = 1200, 540  # the square's centre in the source


def _ffmpeg(*args):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], check=True)


@pytest.fixture(scope="module")
def src(tmp_path_factory):
    d = tmp_path_factory.mktemp("render") / "#013 (Gig)"  # a "#" in the folder: ffmpeg's concat reads URLs
    d.mkdir()
    path = d / "src.mp4"
    _ffmpeg("-f", "lavfi", "-i", "color=c=black:s=1920x1080:r=30000/1001:d=6",
            "-f", "lavfi", "-i", "sine=f=440:d=6:sample_rate=48000",
            "-vf", f"drawbox=x={SX - 20}:y={SY - 20}:w=40:h=40:color=white:t=fill",
            "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(path))
    gray = d / "gray.mp4"
    _ffmpeg("-f", "lavfi", "-i", "color=c=0x646464:s=1920x1080:r=30000/1001:d=2", "-c:v", "libx264", "-preset",
            "ultrafast", "-qp", "0", "-pix_fmt", "yuv444p", str(gray))
    return d, path, gray


def _frame(path: Path, n: int) -> np.ndarray:
    out = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(path), "-vf",
                          f"select=eq(n\\,{n})", "-fps_mode", "passthrough", "-frames:v", "1", "-f", "rawvideo",
                          "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(out, dtype=np.uint8).reshape(WINDOW_H, WINDOW_W, 3)


def _centre(img: np.ndarray) -> tuple[float, float]:
    ys, xs = np.nonzero(img.mean(axis=2) > 128)
    return float(xs.mean()), float(ys.mean())


def _clip(path, items, duration):
    m = Media(id="file-1", path=str(path), duration=180, width=1920, height=1080, audio_channels=2)
    au = ClipItem(name="m", media_id="file-1", start=0, end=duration, src_in=0, src_out=duration,
                  params=[Param(name="level", value=0.5)])
    return ExportSequence(name="Clip", width=WINDOW_W, height=WINDOW_H, rate=RATE, duration=duration,
                          video=[items], audio=[[au]], media=[m])


def test_the_picture_lands_where_the_app_puts_it(src):
    d, path, _ = src
    s = fit(1920, 1080) * 100
    dx0 = offset_px(0.7, 1920, 1080, 1.0)
    dx1 = offset_px(0.7, 1920, 1080, 1.3)
    moving = ClipItem(name="a", media_id="file-1", start=0, end=60, src_in=10, src_out=70, params=[
        Param(name="scale", value=s, keys=[Keyframe(frame=0, value=s), Keyframe(frame=59, value=s * 1.3)]),
        Param(name="position", point=(dx0, 0.0), keys=[Keyframe(frame=0, point=(dx0, 0.0)), Keyframe(frame=59, point=(dx1, 0.0))])])
    still = ClipItem(name="b", media_id="file-1", start=75, end=120, src_in=0, src_out=45,
                     params=[Param(name="scale", value=s), Param(name="position", point=(0.0, 0.0))])
    seq = _clip(path, [moving, still], 120)
    seen = []
    res = render_mp4(seq, d / "out.mp4", lambda i: None, progress=lambda f, m: seen.append(f))
    assert res.path.is_file() and res.frames == 120 and seen[-1] == 1.0
    info = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(res.path)],
                                     capture_output=True, text=True).stdout)["streams"]
    v = next(x for x in info if x["codec_type"] == "video")
    a = next(x for x in info if x["codec_type"] == "audio")
    assert (v["width"], v["height"], int(v["nb_frames"])) == (WINDOW_W, WINDOW_H, 120)
    assert abs(float(a["duration"]) - float(v["duration"])) < 0.05
    # where the square should be: the frame's centre + Position + (its place in the source - the source's centre) * Scale
    for n, scale, dx in ((0, s, dx0), (59, s * 1.3, dx1)):
        cx, cy = _centre(_frame(res.path, n))
        assert cx == pytest.approx(WINDOW_W / 2 + dx + (SX - 960) * scale / 100, abs=3)
        assert cy == pytest.approx(WINDOW_H / 2 + (SY - 540) * scale / 100, abs=3)
    assert _frame(res.path, 66).max() < 20  # V1 empty there: black
    cx, _ = _centre(_frame(res.path, 90))
    assert cx == pytest.approx(WINDOW_W / 2 + (SX - 960) * s / 100, abs=3)


def test_a_fast_move_is_drawn_on_its_own_frame_not_the_next(src):
    d, path, _ = src
    s = fit(1920, 1080) * 100
    keys = [(0, s * 1.5), (5, s), (20, s), (24, s * 1.4)]  # a punch let go in 5 frames, and one coming in
    item = ClipItem(name="a", media_id="file-1", start=0, end=30, src_in=0, src_out=30, params=[
        Param(name="scale", value=s, keys=[Keyframe(frame=f, value=v) for f, v in keys]),
        Param(name="position", point=(-300.0, 0.0))])
    res = render_mp4(_clip(path, [item], 30), d / "fast.mp4", lambda i: None)
    for n in (0, 1, 3, 5, 20, 21, 23, 24):
        cx, _ = _centre(_frame(res.path, n))
        assert cx == pytest.approx(WINDOW_W / 2 - 300 + (SX - 960) * value_at(keys, n) / 100, abs=3), n


def test_the_colour_match_is_the_compare_views_sum(src):
    d, _, gray = src
    lum = Lumetri(temperature=40.0, tint=0.0, exposure=0.5)
    m = Media(id="file-1", path=str(gray), duration=60, width=1920, height=1080, audio_channels=0)
    item = ClipItem(name="g", media_id="file-1", start=0, end=10, src_in=0, src_out=10,
                    params=[Param(name="scale", value=fit(1920, 1080) * 100)], lumetri=lum)
    seq = ExportSequence(name="g", width=WINDOW_W, height=WINDOW_H, rate=RATE, duration=10, video=[[item]], media=[m])
    res = render_mp4(seq, d / "gray-out.mp4", lambda i: Look(lumetri=i.lumetri))
    got = _frame(res.path, 3)[900:1000, 500:600].reshape(-1, 3).mean(axis=0)
    plain = render_mp4(seq, d / "gray-plain.mp4", lambda i: None)
    base = _frame(plain.path, 3)[900:1000, 500:600].reshape(-1, 3).mean(axis=0)
    want = apply(base[None, None] / 255, lum)[0, 0] * 255
    assert got == pytest.approx(want, abs=5)  # within 2 %: two 8-bit YUV round trips
    assert got[0] > base[0] + 10  # warmer and brighter, visibly


def test_a_stopped_render_leaves_nothing(src):
    d, path, _ = src
    item = ClipItem(name="a", media_id="file-1", start=0, end=60, src_in=0, src_out=60,
                    params=[Param(name="scale", value=fit(1920, 1080) * 100)])
    with pytest.raises(RenderCancelled):
        render_mp4(_clip(path, [item], 60), d / "stopped.mp4", lambda i: None, cancel=lambda: True)
    assert not list(d.glob("stopped*")) and not list(d.glob("*boothsync*"))
    assert not list(work_places(d)[0].iterdir())


def test_piecewise_expression_matches_straight_lines():
    pts = [(0, 10.0), (30, 40.0), (50, 40.0), (59, 22.0)]
    expr = piecewise(pts)
    for n in (0, 15, 30, 40, 55, 59, 80):
        got = eval(expr.replace("if(", "_if(").replace("lt(", "_lt("), {"_if": lambda c, a, b: a if c else b,  # noqa: S307
                                                                          "_lt": lambda a, b: a < b, "n": n})
        assert got == pytest.approx(value_at(pts, n))


def test_a_poster_is_the_sharp_frame_not_the_black_one(src, tmp_path):
    d, path, _ = src
    s = fit(1920, 1080) * 100
    items = [ClipItem(name="a", media_id="file-1", start=0, end=30, src_in=0, src_out=30, params=[Param(name="scale", value=s)])]
    seq = _clip(path, items, 120)  # frames 30+ are empty
    out = write_poster(seq, 0, lambda i: None, tmp_path / "p.jpg", tmp_path)
    assert out is not None and out.stat().st_size > 1000
    assert frame_score(np.zeros((10, 10))) == 0.0
    assert write_poster(seq, 60, lambda i: None, tmp_path / "none.jpg", tmp_path) is None  # nothing on V1 there


def test_posters_score_from_the_proxy_and_draw_the_poster_small_from_the_original(src, tmp_path):
    from boothsync.export.posters import score_command, write_posters
    from boothsync.export.render import Look, frame_command
    from boothsync.media.color import write_cube

    d, path, _ = src
    s = fit(1920, 1080) * 100
    items = [ClipItem(name="a", media_id="file-1", start=0, end=60, src_in=30, src_out=90,
                      params=[Param(name="scale", value=s)], rec_id="r1")]
    seq = _clip(path, items, 120)
    lut = tmp_path / "log.cube"
    write_cube(lut, lambda v: v ** 0.5, 2)
    looks = lambda i: Look(lut=lut)  # noqa: E731
    cmd = score_command(seq, 15, looks, tmp_path, lambda item, m: ("/p/r1.mp4", 100.0, False))
    assert cmd[cmd.index("-i") + 1] == "/p/r1.mp4"
    assert abs(float(cmd[cmd.index("-ss") + 1]) - (100.0 + 45 / FPS)) < 1e-4  # the file's start in the proxy
    assert "lut3d" not in cmd[cmd.index("-filter_complex") + 1]  # the proxy has the LUT in it
    assert cmd[-5:] == ["-f", "rawvideo", "-pix_fmt", "gray", "-"]
    flat = score_command(seq, 15, looks, tmp_path, lambda item, m: ("/p/r1.mp4", 100.0, True))
    assert "lut3d" in flat[flat.index("-filter_complex") + 1]  # a proxy made as filmed still needs it
    own = score_command(seq, 15, looks, tmp_path)
    assert own[own.index("-i") + 1] == str(path) and "lut3d" in own[own.index("-filter_complex") + 1]
    graph = frame_command(seq, 15, lambda i: None, tmp_path, tmp_path / "x.jpg", 480)[-8]
    h = 2 * round(WINDOW_H * 480 / WINDOW_W / 2)
    assert f"s=480x{h}" in graph and "scale=480:" not in graph  # composed small, not drawn big and shrunk

    jobs = [(seq, 0, tmp_path / f"p{n}.jpg") for n in range(3)] + [(seq, 70, tmp_path / "none.jpg")]
    made = write_posters(jobs, lambda i: None, tmp_path, lambda item, m: (str(path), -1.0, False))
    assert made[:3] == [tmp_path / f"p{n}.jpg" for n in range(3)] and made[3] is None
    img = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0",
                          str(made[0])], capture_output=True, text=True).stdout.strip()
    w = min(1920, WINDOW_W)
    assert img == f"{w},{2 * round(WINDOW_H * w / WINDOW_W / 2)}"


def test_a_full_range_camera_still_saves_an_ordinary_file(tmp_path):
    """A GoPro's own files use the full number range; what is uploaded must not."""
    import json
    import subprocess

    from boothsync.export.render import render_mp4
    from boothsync.export.timeline import ClipItem, ExportSequence, Media, Param, Rate

    src = tmp_path / "cam.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=320x180:r=30:d=1", "-vf", "scale=out_range=pc",
                    "-pix_fmt", "yuvj420p", "-c:v", "libx264", str(src)], check=True)
    item = ClipItem(name="a", media_id="m", start=0, end=20, src_in=0, src_out=20, params=[Param(name="scale", value=100)], rec_id="r")
    seq = ExportSequence(name="s", width=320, height=180, rate=Rate(timebase=30, ntsc=False), duration=20, video=[[item]], audio=[],
                         media=[Media(id="m", path=str(src), duration=30, width=320, height=180, audio_channels=0)])
    out = render_mp4(seq, tmp_path / "o.mp4", lambda _i: None, lut_folder=tmp_path).path
    s = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_streams", "-of", "json", str(out)],
                                  capture_output=True, check=True).stdout)["streams"][0]
    assert (s["color_range"], s["color_space"], s["color_transfer"], s["color_primaries"]) == ("tv", "bt709", "bt709", "bt709")


def test_a_clip_starts_on_the_frame_nearest_its_time_at_another_frame_rate(tmp_path):
    """29.97 footage in a 25 fps film: a cut lands between two of the camera's frames. Every clip shows the
    frame nearest the time asked for, not the next one: that put the whole clip up to a frame ahead of its sound."""
    path = tmp_path / "count.mp4"  # each frame's brightness is its number
    _ffmpeg("-f", "lavfi", "-i", "color=c=black:s=320x180:r=30000/1001:d=6", "-vf", "geq=lum='30+N':cb=128:cr=128",
            "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv420p", str(path))
    starts = [11, 22, 38, 54, 81, 103]
    items = [ClipItem(name=str(i), media_id="v", start=i * 10, end=i * 10 + 10, src_in=s, src_out=s + 10,
                      params=[Param(name="scale", value=100.0)]) for i, s in enumerate(starts)]
    seq = ExportSequence(name="Film", width=320, height=180, rate=Rate(timebase=25, ntsc=False), duration=60,
                         video=[items], audio=[], media=[Media(id="v", path=str(path), duration=150, width=320, height=180)])
    res = render_mp4(seq, tmp_path / "out.mp4", lambda i: None)
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(res.path), "-vf", "extractplanes=y", "-f", "rawvideo",
                          "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
    shown = np.median(np.frombuffer(raw, np.uint8).reshape(60, -1), axis=1) - 30
    wanted = np.array([(s + n) / 25 * FPS for s in starts for n in range(10)])
    off = shown - wanted  # in the camera's frames; the encoder may blur a level or so
    # the next frame instead of the nearest moves the average; one frame alone may be a level out (half a frame + 1)
    assert abs(off.mean()) < 0.3 and np.abs(off).max() < 1.5


@pytest.mark.parametrize(("listed", "used"), [(" A....D aac  AAC\n A....D aac_at  aac (AudioToolbox)\n", "aac_at"), (" A....D aac  AAC\n", "aac")])
def test_sound_is_saved_with_apples_encoder_where_ffmpeg_has_it(monkeypatch, listed, used):
    monkeypatch.setattr("boothsync.export.render.subprocess.run", lambda *a, **k: subprocess.CompletedProcess(a, 0, listed, ""))
    aac_args.cache_clear()
    try:
        assert aac_args() == ["-c:a", used, "-b:a", "320k"]
    finally:
        aac_args.cache_clear()


def _spec(codec, w=WINDOW_W, h=WINDOW_H):
    return Spec(w, h, codec, mbps=auto_mbps(codec, w, h, FPS) if codec != "prores" else 220, sound="pcm24" if codec == "prores" else "aac")


def _streams(path):
    got = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(path)], capture_output=True, text=True).stdout)["streams"]
    return next(x for x in got if x["codec_type"] == "video"), next(x for x in got if x["codec_type"] == "audio")


@pytest.mark.parametrize(("codec", "suffix", "pix", "sound"), [("h264", ".mp4", "yuv420p", "aac"), ("hevc", ".mp4", "yuv420p10le", "aac"), ("prores", ".mov", "yuv422p10le", "pcm_s24le")])
def test_each_format_holds_its_own_picture_and_sound_and_the_same_colour(src, codec, suffix, pix, sound):
    d, _, gray = src
    lum = Lumetri(temperature=40.0, tint=0.0, exposure=0.5)
    m = Media(id="file-1", path=str(gray), duration=60, width=1920, height=1080, audio_channels=0)
    items = [ClipItem(name="g", media_id="file-1", start=a, end=a + 10, src_in=0, src_out=10, params=[Param(name="scale", value=200.0)], lumetri=lum) for a in range(0, 100, 10)]
    seq = ExportSequence(name="C", width=WINDOW_W, height=WINDOW_H, rate=RATE, duration=100, video=[items], audio=[[]], media=[m])
    res = render_mp4(seq, d / f"{codec}{suffix}", lambda i: Look(lumetri=i.lumetri), _spec(codec))  # ten items: two parts joined
    v, a = _streams(res.path)
    assert (v["codec_name"], v["pix_fmt"], int(v["nb_frames"]), a["codec_name"]) == (codec, pix, 100, sound)
    assert [v.get(k) for k in ("color_range", "color_space", "color_primaries", "color_transfer")] == ["tv", "bt709", "bt709", "bt709"]
    if codec == "prores":
        assert v["profile"] == "HQ" and v["codec_tag_string"] == "apch"
    plain = render_mp4(seq, d / f"plain-{codec}{suffix}", lambda _: None, _spec(codec))
    want = apply(_frame(plain.path, 5)[400:500, 200:300].reshape(-1, 3).mean(0)[None] / 255, lum)[0] * 255
    for n in (5, 95):
        assert np.abs(_frame(res.path, n)[400:500, 200:300].mean((0, 1)) - want).max() < 2.6  # two 8-bit reads
    assert not list(d.glob("*.part*"))


def test_ten_bit_formats_keep_the_steps_a_dark_wall_needs(tmp_path):
    """A slow dark ramp in 10 bits, lifted by a look: 8 bits would leave under a quarter of the steps."""
    ramp = tmp_path / "ramp.mov"
    _ffmpeg("-f", "lavfi", "-i", "color=c=black:s=1080x1920:r=30000/1001:d=1,format=gray10le,geq=lum='64+X*200/1080'", "-c:v", "prores_ks", "-profile:v", "hq", "-pix_fmt", "yuv422p10le", str(ramp))
    m = Media(id="file-1", path=str(ramp), duration=30, width=1080, height=1920, audio_channels=0)
    item = ClipItem(name="g", media_id="file-1", start=0, end=6, src_in=0, src_out=6)
    seq = ExportSequence(name="C", width=WINDOW_W, height=WINDOW_H, rate=RATE, duration=6, video=[[item]], audio=[[]], media=[m])
    steps = {}
    for codec, suffix in (("h264", ".mp4"), ("hevc", ".mp4"), ("prores", ".mov")):
        res = render_mp4(seq, tmp_path / f"{codec}{suffix}", lambda _: Look(lumetri=Lumetri(exposure=0.4)), _spec(codec))
        raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(res.path), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "yuv420p10le", "-"], capture_output=True, check=True).stdout
        luma = np.frombuffer(raw, "<u2")[: WINDOW_W * WINDOW_H].reshape(WINDOW_H, WINDOW_W)
        steps[codec] = len(np.unique(luma[900]))
    assert steps["hevc"] > 2 * steps["h264"] and steps["prores"] > 2 * steps["h264"], steps


@pytest.mark.parametrize("codec", ["h264", "hevc", "prores"])
def test_a_flash_leaves_the_rest_of_its_cut_as_it_was(src, tmp_path, codec):
    from boothsync.export.timeline import Light

    _, _, gray = src
    seq = _clip(gray, [ClipItem(name="a", media_id="file-1", start=0, end=40, src_in=0, src_out=40)], 40)

    def luma(flash):
        out = render_mp4(seq.model_copy(update={"lights": [Light(frame=10, frames=6, amount=1, kind="light")] if flash else []}),
                         tmp_path / f"{codec}{flash}{'.mov' if codec == 'prores' else '.mp4'}", lambda i: None, _spec(codec)).path
        raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(out), "-vf", "crop=64:64", "-f", "rawvideo", "-pix_fmt", "yuv444p10le", "-"],
                             capture_output=True, check=True).stdout
        return np.frombuffer(raw, "<u2").reshape(-1, 3, 64 * 64).astype(float).mean(axis=2)

    plain, lit = luma(False), luma(True)
    assert np.abs(lit[[2, 7, 25, 38]] - plain[[2, 7, 25, 38]]).max() < 1.5  # of 1023
    assert lit[10][0] > 900 and lit[13][0] == pytest.approx((plain[13][0] + 940) / 2, abs=25)


@pytest.fixture(scope="module")
def busy(tmp_path_factory):
    """24 cuts of a dark, noisy, moving picture: hard work for an encoder."""
    path = tmp_path_factory.mktemp("busy") / "busy.mp4"
    _ffmpeg("-f", "lavfi", "-i", "gradients=s=1920x1080:r=30000/1001:d=4:speed=0.03:c0=0x050510:c1=0x401060:c2=0x103050:n=3,noise=alls=14:allf=t",
            "-t", "4", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "14", "-pix_fmt", "yuv420p", str(path))
    m = Media(id="file-1", path=str(path), duration=119, width=1920, height=1080, audio_channels=0)
    items = [ClipItem(name="g", media_id="file-1", start=a, end=a + 30, src_in=a % 90, src_out=a % 90 + 30) for a in range(0, 720, 30)]
    return ExportSequence(name="S", width=1920, height=1080, rate=RATE, duration=720, video=[items], audio=[[]], media=[m])


@pytest.mark.skipif(bool(os.environ.get("CI")), reason="about Apple's encoder: GitHub saves with the software one")
@pytest.mark.parametrize("codec", ["h264", "hevc"])
def test_the_bitrate_stays_even_after_the_first_second(busy, tmp_path, codec):
    """No jump where pieces meet, and no lean stretch paying the first second back (HEVC held to a maximum fell to a
    fifth of its rate for six seconds)."""
    seconds = read_bitrate(render_mp4(busy, tmp_path / "out.mp4", lambda _: None, _spec(codec, 1920, 1080)).path).seconds[1:]
    said = [round(s, 1) for s in seconds]
    assert max(seconds) < 1.5 * np.median(seconds), said
    assert min(seconds) > 0.6 * np.median(seconds), said


def test_a_gap_at_the_end_keeps_the_length(src):
    d, path, _ = src
    items = [ClipItem(name="a", media_id="file-1", start=a, end=a + 10, src_in=a, src_out=a + 10) for a in range(0, 70, 10)]
    res = render_mp4(_clip(path, items, 71), d / "gap.mp4", lambda _: None)
    v, a = _streams(res.path)
    assert int(v["nb_frames"]) == 71
    assert float(a["duration"]) == pytest.approx(71 / FPS, abs=0.05)
    assert _frame(res.path, 70).max() < 20


def test_a_saved_video_with_other_than_the_edits_frames_says_so(src, monkeypatch, tmp_path):
    d, path, _ = src
    item = ClipItem(name="a", media_id="file-1", start=0, end=60, src_in=0, src_out=60, params=[])
    res = render_mp4(_clip(path, [item], 60), d / "counted.mp4", lambda i: None)
    assert res.notes == []  # every frame is there: nothing to say
    assert rendering.frames_missing(res.path, 60) == []
    assert rendering.frames_missing(res.path, 61) == ["The video is 1 frame shorter than your edit. Watch it through before you use it, or save it again."]
    assert "2 frames longer than your edit" in rendering.frames_missing(res.path, 58)[0]
    assert rendering.frames_missing(tmp_path / "gone.mp4", 60) == []  # can't be counted: no false alarm
    # and a save hands the line on with the finished video, which is kept
    monkeypatch.setattr(rendering, "run_ffprobe", lambda p: {"streams": [{"codec_type": "video", "nb_frames": "57"}]})
    res = render_mp4(_clip(path, [item], 60), d / "short.mp4", lambda i: None)
    assert res.path.is_file() and "3 frames shorter" in res.notes[0]


def test_a_file_that_came_out_too_big_says_so(src, monkeypatch):
    d, path, _ = src
    seq = _clip(path, [ClipItem(name="a", media_id="file-1", start=0, end=10, src_in=0, src_out=10)], 10)
    target = auto_mbps("h264", WINDOW_W, WINDOW_H, FPS)
    # whatever this Mac has: GitHub's have no video encoder, and a software file is never called too big
    monkeypatch.setattr(rendering, "encoder_args", lambda *a: ("h264_videotoolbox", ["-c:v", "libx264", "-pix_fmt", "yuv420p"]))
    monkeypatch.setattr(rendering, "read_settled", lambda p: target * 2)
    assert render_mp4(seq, d / "big.mp4", lambda _: None).notes == [f"The file is bigger than planned: {2 * target} Mbps, not {target}."]

    def broken(p):
        raise ValueError("can't read it")

    monkeypatch.setattr(rendering, "read_settled", broken)
    assert render_mp4(seq, d / "unread.mp4", lambda _: None).notes == []


def test_a_camera_that_goes_away_while_saving_fails_the_save(src, tmp_path, monkeypatch):
    """ffmpeg holds the last frame it could read and says all is well."""
    mine = tmp_path / "cam.mp4"
    shutil.copy(src[1], mine)
    seq = _clip(mine, [ClipItem(name="a", media_id="file-1", start=0, end=10, src_in=0, src_out=10)], 10)
    feed = rendering.OneEncoder.feed

    def then_gone(self, *a):
        feed(self, *a)
        mine.unlink()

    monkeypatch.setattr(rendering.OneEncoder, "feed", then_gone)
    dest = tmp_path / "out" / "a.mp4"
    dest.parent.mkdir()
    with pytest.raises(JobError, match="Can't find cam.mp4"):
        render_mp4(seq, dest, lambda i: None, software=True)
    assert list(dest.parent.iterdir()) == []


def test_a_read_that_failed_partway_fails_the_piece(tmp_path, monkeypatch):
    one = encode.OneEncoder(tmp_path / "a.mp4", 64, 64, "30", 30, "yuv420p", ["-c:v", "libx264"])
    monkeypatch.setattr(encode, "FFMPEG", ["sh", "-c", "echo 'cam.mp4: Input/output error' >&2"])
    try:
        with pytest.raises(encode.RenderFailed, match="Input/output error"):
            one.feed([])
    finally:
        one.stop()


def test_the_drive_it_saves_to_going_away_is_said(src, tmp_path, monkeypatch):
    dest = tmp_path / "drive" / "a.mp4"
    dest.parent.mkdir()
    seq = _clip(src[1], [ClipItem(name="a", media_id="file-1", start=0, end=10, src_in=0, src_out=10)], 10)

    def gone(self, *_a):
        shutil.rmtree(dest.parent)
        raise encode.EncoderFailed("Input/output error")

    monkeypatch.setattr(rendering.OneEncoder, "feed", gone)
    with pytest.raises(JobError, match="saves to is gone"):
        render_mp4(seq, dest, lambda i: None)


# -- the end of a save

def _still(tmp_path, sound=False):
    src = tmp_path / "cam.mp4"
    _ffmpeg("-f", "lavfi", "-i", "color=c=gray:s=320x180:r=30:d=1", *(["-f", "lavfi", "-i", "sine=d=1:r=48000", "-shortest"] if sound else []), "-c:v", "libx264", str(src))
    item = ClipItem(name="a", media_id="m", start=0, end=20, src_in=0, src_out=20, params=[Param(name="scale", value=100)], rec_id="r")
    return ExportSequence(name="s", width=320, height=180, rate=Rate(timebase=30, ntsc=False), duration=20, video=[[item]], audio=[],
                          media=[Media(id="m", path=str(src), duration=30, width=320, height=180, audio_channels=0)])


@pytest.mark.parametrize("links", [True, False])
def test_a_file_put_there_while_it_saves_is_never_written_over(tmp_path, monkeypatch, links):
    if not links:  # an exFAT drive
        monkeypatch.setattr("boothsync.export.render.os.link", lambda *a: (_ for _ in ()).throw(OSError(45, "Operation not supported")))
    seq, dest, out = _still(tmp_path), tmp_path / "out" / "Set.mp4", tmp_path / "out"
    out.mkdir()
    dest.write_bytes(b"theirs")
    (out / "Set (2).mp4").write_bytes(b"theirs too")
    res = render_mp4(seq, dest, lambda _: None, over=False)
    assert res.path == out / "Set (3).mp4" and res.path.stat().st_size > 500
    assert dest.read_bytes() == b"theirs" and (out / "Set (2).mp4").read_bytes() == b"theirs too"
    assert render_mp4(seq, dest, lambda _: None, over=True).path == dest and dest.stat().st_size > 500
    assert sorted(p.name for p in out.iterdir()) == ["Set (2).mp4", "Set (3).mp4", "Set.mp4"]


def test_a_cancel_once_the_file_is_there_is_too_late(tmp_path):
    from boothsync.jobs.queue import JobCancelled

    def progress(f, _m):
        if f >= 1.0:
            raise JobCancelled()

    assert render_mp4(_still(tmp_path), tmp_path / "o.mp4", lambda _: None, progress=progress).path.is_file()


def test_a_disk_that_fills_up_while_the_sound_is_mixed_says_so(tmp_path, monkeypatch):
    import shutil

    import soundfile as sf

    from boothsync.export import render
    from boothsync.jobs.failure import classify

    def full(*a, **k):
        raise sf.LibsndfileError(2)

    monkeypatch.setattr(render, "write_mix", full)
    usage = shutil.disk_usage(tmp_path)
    monkeypatch.setattr(render.shutil, "disk_usage", lambda p: usage._replace(free=1_000_000))
    with pytest.raises(OSError) as e:
        render_mp4(_still(tmp_path), tmp_path / "o.mp4", lambda _: None)
    assert classify(e.value) == "disk_full"


def test_the_room_a_save_needs_counts_its_sound():
    from dataclasses import replace as but

    from boothsync.export.render import room_bytes

    s = _spec("h264")
    assert room_bytes(s, 100) == round(2 * s.bytes(100)) + 3 * 384_000 * 100
    assert room_bytes(but(s, sound="pcm24"), 100) == round(2 * but(s, sound="pcm24").bytes(100)) + 384_000 * 100
    assert room_bytes(but(s, sound="none"), 100) == round(2 * but(s, sound="none").bytes(100))


@pytest.mark.parametrize("fails", [None, "sound", "picture"])
def test_the_sound_is_made_while_the_picture_is_drawn_and_either_stops_the_other(tmp_path, monkeypatch, fails):
    from boothsync.export import render

    drawing, mixing, stopped = threading.Event(), threading.Event(), []
    mix, feed = render.write_mix, render.OneEncoder.feed

    def slow_mix(*a, cancel, **k):
        mixing.set()
        assert drawing.wait(60)
        if fails == "sound":
            raise ValueError("no sound")
        if fails == "picture":
            while not cancel():
                time.sleep(0.01)
            stopped.append("sound")
            raise render.MixCancelled()
        return mix(*a, cancel=cancel, **k)

    def slow_feed(self, *a):
        drawing.set()
        assert mixing.wait(60)
        if fails == "picture":
            raise render.RenderFailed("no picture")
        while fails == "sound" and not self.cancel():
            time.sleep(0.01)
        return feed(self, *a)

    monkeypatch.setattr(render, "write_mix", slow_mix)
    monkeypatch.setattr(render.OneEncoder, "feed", slow_feed)
    seq, out = _still(tmp_path), tmp_path / "o.mp4"
    if fails is None:
        assert _streams(render_mp4(seq, out, lambda _: None).path)[1]["codec_name"] == "aac"
        return
    with pytest.raises(ValueError if fails == "sound" else render.RenderFailed, match=f"no {fails}"):
        render_mp4(seq, out, lambda _: None)
    assert stopped == (["sound"] if fails == "picture" else [])
    assert sorted(p.name for p in tmp_path.iterdir()) == ["cam.mp4", "home"]  # (BoothSync's own folder, where it works)
    assert list(render.work_places(tmp_path)[0].iterdir()) == []


def test_sound_that_fails_while_software_draws_says_why(tmp_path, monkeypatch):
    from boothsync.export import render

    drawing, feed, tries = threading.Event(), render.OneEncoder.feed, []

    def broken_mix(*a, **k):
        assert drawing.wait(60)
        raise ValueError("no sound")

    def feed_twice(self, *a):
        tries.append(1)
        if len(tries) == 1:
            raise render.EncoderFailed("Error while opening encoder")
        drawing.set()
        while not self.cancel():
            time.sleep(0.01)
        return feed(self, *a)

    monkeypatch.setattr(render, "write_mix", broken_mix)
    monkeypatch.setattr(render.OneEncoder, "feed", feed_twice)
    monkeypatch.setattr(render, "encoder_args", lambda *a: ("libx264", ["-c:v", "libx264"]))
    monkeypatch.setattr(render, "_encoders", lambda: " libx264 ")
    with pytest.raises(ValueError, match="no sound"):
        render_mp4(_still(tmp_path), tmp_path / "o.mp4", lambda _: None)
    assert len(tries) == 2


def test_a_cancel_while_the_sound_is_listened_to_stops_at_once(tmp_path, monkeypatch):
    from boothsync.export import render

    listening = threading.Event()
    heard_it_all = []

    def long_listen(path, on_seconds=None):
        listening.set()
        for _ in range(3000):  # a minute if nobody stops it
            time.sleep(0.02)
            on_seconds(0.1)
        heard_it_all.append(True)
        return np.zeros(10)

    feed = render.OneEncoder.feed

    def feed_after(self, *a):
        assert listening.wait(60)
        return feed(self, *a)

    monkeypatch.setattr(render, "file_peaks", long_listen)
    monkeypatch.setattr(render.OneEncoder, "feed", feed_after)
    asked: list[bool] = []

    def cancel():
        if listening.is_set() and not asked:
            asked.append(True)
        return bool(asked)

    with pytest.raises((RenderCancelled, render.MixCancelled)):
        render_mp4(_still(tmp_path), tmp_path / "o.mp4", lambda _: None, cancel=cancel)
    assert asked and not heard_it_all


def test_an_encoder_that_dies_partway_isnt_taken_for_a_busy_one(tmp_path, monkeypatch):
    from boothsync.export import render

    tries = []

    def dies(self, *a):
        tries.append(1)
        self.on_frame(5)
        raise render.EncoderFailed("it stopped")

    monkeypatch.setattr(render, "_encoders", lambda: " h264_videotoolbox ")
    monkeypatch.setattr(render.OneEncoder, "feed", dies)
    with pytest.raises(JobError):
        render_mp4(_still(tmp_path), tmp_path / "o.mp4", lambda _: None)
    assert len(tries) == 1


def test_a_chip_that_fails_starts_the_picture_again_and_says_so(tmp_path, monkeypatch):
    """Also in software, after the Mac's encoder failed."""
    from boothsync.export import color_chip, render

    feed, errs, said = render.OneEncoder.feed, [render.EncoderFailed("Error while opening encoder"), render.ThroughFailed("the chip")], []

    def fails(self, *a):
        if errs:
            exc = errs.pop(0)
            if isinstance(exc, render.ThroughFailed):
                self.on_frame(5)
            raise exc
        return feed(self, *a)

    monkeypatch.setattr(color_chip, "_given_up", False)
    monkeypatch.setattr(render, "encoder_args", lambda *a: ("libx264", ["-c:v", "libx264"]))
    monkeypatch.setattr(render, "_encoders", lambda: " libx264 ")
    monkeypatch.setattr(render.OneEncoder, "feed", fails)
    assert render_mp4(_still(tmp_path), tmp_path / "o.mp4", lambda _: None, progress=lambda f, m: said.append(m)).path.is_file()
    assert "Starting the picture again" in said


def test_a_cut_under_the_end_of_the_one_before_goes_on_in_its_file():
    """Two items over each other: the first is shown to its end, and the second from there on, not from its own start."""
    def item(name, start, end, src_in):
        return ClipItem(name=name, media_id="m", start=start, end=end, src_in=src_in, src_out=src_in + end - start)

    seq = ExportSequence.model_construct(video=[[item("b", 90, 200, 1000), item("a", 10, 100, 500), item("hidden", 120, 180, 0)]], duration=250)
    assert [(p.start, p.end, p.item and (p.item.name, p.item.src_in, p.item.src_out)) for p in rendering.pieces(seq)] == [
        (0, 10, None), (10, 100, ("a", 500, 590)), (100, 200, ("b", 1010, 1110)), (200, 250, None)]


def test_a_video_with_no_length_is_refused_in_words(src):
    d, path, _ = src
    with pytest.raises(JobError, match="it has no length"):
        render_mp4(_clip(path, [], 0), d / "none.mp4", lambda _: None)
    assert not (d / "none.mp4").exists()
