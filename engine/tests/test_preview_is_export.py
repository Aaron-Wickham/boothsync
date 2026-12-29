"""What the app shows is what the MP4 gets: one decoded frame of flat patches through both colour paths, for each
way a file can be tagged. The preview's path is the real one up to the browser, which is stood in for by what it
does: the picture decoded by the file's tags (a small untagged one as BT.601), then the camera's colour table."""
from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import numpy as np
import pytest

from boothsync.camera_colour import preview_usable, rec_converter
from boothsync.colour_match import to_lab
from boothsync.export.common import Builder, Fps, MediaTable
from boothsync import grade
from boothsync.export.encode import COLOUR_TAGS
from boothsync.export.render import frame_command, project_looks
from boothsync.export.timeline import ClipItem, ExportSequence, Param, Rate
from boothsync.media.color import apply_cube, lut_for, read_cube
from boothsync.media.ffmpeg import lut_filter
from boothsync.media.probe import probe_file
from boothsync.media.proxy import make_proxy
from boothsync.project.models import Camera, Project, Recording

COLS, ROWS = 8, 6
LEVELS = np.linspace(0.05, 0.92, COLS)
HUES = np.array([[1, 1, 1], [1, 0.45, 0.4], [0.45, 1, 0.5], [0.4, 0.5, 1], [1, 0.9, 0.35], [0.9, 0.4, 1]])
PATCHES = (LEVELS[None, :, None] * HUES[:, None, :]).reshape(-1, 3)  # picture values as the file stores them


def _source(folder: Path, name: str, size=(1920, 1080), matrix="bt709", rng="tv", trc="bt709", prim="bt709",
            tagged=True, more="", flags=()) -> Path:
    w, h = size
    img = np.repeat(np.repeat(PATCHES.reshape(ROWS, COLS, 3), h // ROWS, axis=0), w // COLS, axis=1)
    raw = (img * 65535).round().astype("<u2").tobytes()
    say = (f"setparams=colorspace={matrix}:color_primaries={prim}:color_trc={trc}:range={rng}" if tagged else
           "setparams=colorspace=unknown:color_primaries=unknown:color_trc=unknown:range=unknown")
    out = folder / f"{name}.mov"
    tags = (["-colorspace", matrix, "-color_primaries", prim, "-color_trc", trc, "-color_range", rng] if tagged else [])
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb48le", "-s", f"{w}x{h}", "-r", "30",
                    "-i", "-", "-vf", f"scale=out_color_matrix={matrix}:out_range={rng},format=yuv420p10le,{say}{more}",
                    "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", *flags, *tags, str(out)],
                   input=raw * 6, check=True)
    return out


def _patches(img: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    ys, xs = (np.arange(ROWS) + 0.5) * h / ROWS, (np.arange(COLS) + 0.5) * w / COLS
    return np.array([[img[int(y) - 4: int(y) + 4, int(x) - 4: int(x) + 4].mean(axis=(0, 1)) for x in xs] for y in ys]).reshape(-1, 3)


def _tags(path: Path) -> dict:
    return json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_streams", "-of", "json", str(path)],
                                     capture_output=True, check=True).stdout)["streams"][0]


def _decoded(path: Path, matrix: str) -> np.ndarray:
    s = _tags(path)
    w, h = s["width"], s["height"]
    out = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-frames:v", "1", "-vf",
                          f"scale=in_color_matrix={matrix}:out_color_matrix=bt709:out_range=pc,format=rgb48le", "-f", "rawvideo", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(out, "<u2").reshape(h, w, 3) / 65535


def _shown(rec: Recording) -> np.ndarray:
    """The preview as the app shows it."""
    proxy = Path(rec.proxy_path)
    s = _tags(proxy)
    assert s.get("color_transfer", "unknown") in ("bt709", "unknown"), "the browser would convert it a second time"
    assert s.get("color_primaries", "unknown") in ("bt709", "unknown")
    img = _patches(_decoded(proxy, "bt709" if s.get("color_space") == "bt709" else "bt601"))
    look = grade.shown_look(rec, grade.look_of(rec))
    return _drawn(look, img) if look else img


def _drawn(look, img: np.ndarray) -> np.ndarray:
    """As the app's graphics chip draws it: from the bytes it is sent."""
    raw = grade.packed(look)
    n = int.from_bytes(raw[:4], "little")
    cube = np.frombuffer(raw, "<f2", offset=20).reshape(n, n, n, 4)[..., :3].transpose(2, 1, 0, 3).astype(float)
    return apply_cube(cube, img)


def _saved(rec: Recording, folder: Path) -> np.ndarray:
    """The same frame as the MP4 draws it."""
    p = Project(id="p", name="p", created_at="2026-01-01T00:00:00Z", cameras=[Camera(id="c", label="A", recordings=[rec])])
    table = MediaTable(30.0)
    table.recording(rec, 0)
    media = table.by_path[rec.media[0].path]
    item = ClipItem(name="a", media_id=media.id, start=0, end=5, src_in=0, src_out=5, rec_id=rec.id,
                    params=[Param(name="scale", value=100.0), Param(name="position", point=(0.0, 0.0))])
    m = rec.media[0]
    seq = ExportSequence(name="s", width=m.width, height=m.height, rate=Rate(timebase=30, ntsc=False), duration=5,
                         video=[[item]], audio=[], media=[media])
    out = folder / "frame.mkv"
    cmd = frame_command(seq, 0, project_looks(p, folder), folder, out)
    subprocess.run(["ffmpeg", "-v", "error", "-y", *cmd[:-3], "-c:v", "libx264", "-qp", "0", *COLOUR_TAGS, str(out)], check=True)
    return _patches(_decoded(out, "bt709"))


def _off(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    return np.linalg.norm(to_lab(np.clip(a, 0, 1)) - to_lab(np.clip(b, 0, 1)), axis=1)


CASES = {
    "normal": (dict(), None),
    "normal, full range": (dict(rng="pc"), None),
    "untagged HD": (dict(tagged=False), None),
    "untagged SD": (dict(tagged=False, matrix="smpte170m", size=(640, 480)), None),
    "SD": (dict(matrix="smpte170m", prim="smpte170m", trc="smpte170m", size=(640, 480)), None),
    "S-Log3": (dict(), "slog3"),
    "GP-Log, full range": (dict(rng="pc"), "gp_log"),
    "log in an untagged file": (dict(tagged=False), "slog3"),
    "log tagged BT.2020": (dict(matrix="bt2020nc", prim="bt2020", trc="bt709"), "apple_log"),
    "HLG": (dict(matrix="bt2020nc", prim="bt2020", trc="arib-std-b67"), None),
    "PQ": (dict(matrix="bt2020nc", prim="bt2020", trc="smpte2084"), None),
    "BT.2020, not HDR": (dict(matrix="bt2020nc", prim="bt2020", trc="bt709"), None),
    "P3": (dict(prim="smpte432"), None),
    "squeezed pixels": (dict(size=(1440, 1080), more=",setsar=4/3"), None),
    "half pictures, log": (dict(more=",setfield=tff", flags=("-flags", "+ilme+ildct")), "slog3"),
    "N-Log": (dict(), "nlog"),
}


@pytest.mark.parametrize("name", CASES)
def test_the_preview_is_the_export(tmp_path, name):
    how, profile = CASES[name]
    src = _source(tmp_path, "clip", **how)
    rec = Recording(id="r", files=[str(src)], media=[probe_file(src)], duration_s=0.2, color_override=profile)
    rec.proxy_path = str(make_proxy(rec, tmp_path, lambda *_: None))
    assert preview_usable(rec)
    shown, saved = _shown(rec), _saved(rec, tmp_path)
    fn = rec_converter(rec)
    right = fn(PATCHES) if fn else PATCHES
    # the MP4 against the maths itself: 8 bits, and an SD picture's matrix changed on the way
    assert _off(saved, right).mean() < (1.6 if "SD" in name else 1.0)
    # the preview against the MP4: the preview is small, 8-bit and compressed, and bright PQ is where that shows most
    # (GitHub's previews are made in software, conftest.py, and on another kind of processor: bright PQ rounds differently)
    off = _off(shown, saved)
    mean, most = (2.1, 6.5) if name != "PQ" else (2.4, 11.0) if os.environ.get("CI") else (2.1, 9.0)
    assert off.mean() < mean and np.quantile(off, 0.99) < most, (off.mean(), np.quantile(off, 0.99))


def test_both_paths_draw_one_frame_the_same(tmp_path):
    """No compression in the way: the app's table and ffmpeg's, on the same values."""
    rng = np.random.default_rng(0)
    px = np.clip(rng.uniform(0, 1, (64, 64, 1)) * rng.uniform(0.3, 1, (64, 64, 3)), 0, 1)
    for profile in ("slog3", "gp_log", "dlog_m", "hdr_hlg", "sdr_2020", "sdr_p3"):
        lut = lut_for(profile)
        out = subprocess.run(["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "gbrpf32le", "-s", "64x64", "-i", "-", "-vf",
                              lut_filter(lut), "-f", "rawvideo", "-pix_fmt", "gbrpf32le", "-"],
                             input=px[..., [1, 2, 0]].transpose(2, 0, 1).astype("<f4").tobytes(), capture_output=True, check=True).stdout
        ff = np.frombuffer(out, "<f4").reshape(3, 64, 64)[[2, 0, 1]].transpose(1, 2, 0)
        off = _off(apply_cube(read_cube(lut), px).reshape(-1, 3), ff.reshape(-1, 3))
        assert off.mean() < 1 and np.quantile(off, 0.99) < 2, (profile, off.mean(), np.quantile(off, 0.99))


def test_a_held_frame_is_read_as_the_moving_picture_is(tmp_path):
    """An untagged HD file: ffmpeg alone reads the still as Rec.601, and the colour jumps as the frame holds."""
    f = tmp_path / "a.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=0xC03020:s=1920x1080:r=30:d=1", "-vf",
                    "scale=out_color_matrix=bt709,format=yuv420p,setparams=colorspace=unknown", "-c:v", "libx264", "-qp", "1", str(f)], check=True)
    m = probe_file(f)
    assert m.color_space == "untagged"
    p = Project(id="p", name="x", created_at="2026-01-01T00:00:00Z", cameras=[Camera(id="c", label="A", recordings=[Recording(id="r", files=[str(f)], media=[m], duration_s=1.0)])])
    path, _ = Builder(p, Fps(num=30, den=1), 0.0, stills=tmp_path / "stills").still(p.cameras[0].recordings[0], 0.5)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-vf", "crop=2:2:900:500,format=rgb24", "-f", "rawvideo", "-"], capture_output=True, check=True).stdout
    assert np.abs(np.frombuffer(raw[:3], np.uint8).astype(int) - [0xC0, 0x30, 0x20]).max() <= 4
