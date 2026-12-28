"""An HDR save is the normal picture with its bright parts given back."""
from __future__ import annotations

import json
import subprocess

import numpy as np
import pytest

from boothsync import grade
from boothsync.export import recipe as rc
from boothsync.export.common import MediaTable
from boothsync.export.render import project_looks, render_mp4
from boothsync.export.timeline import ClipItem, ExportSequence, Light, Param, Rate
from boothsync.export.watermark import MarkDraw
from boothsync.media import hdr
from boothsync.media.color import apply_cube, read_cube
from boothsync.media.probe import probe_file
from boothsync.media.working import WIDE, Light as Lit, out_of, white_of
from boothsync.media.log_curves import rgb_to_xyz
from boothsync.project.grading import Area, Grade
from boothsync.project.models import Camera, Fps, Project, Recipe, Recording
from test_preview_is_export import PATCHES, _off, _patches, _source


def test_normal_white_is_three_quarters_and_the_brightest_light_is_the_top():
    assert hdr.from_normal(np.ones(3), 1.0) == pytest.approx([0.75] * 3, abs=1e-3)
    assert hdr.from_normal(np.ones(3), 12.0) == pytest.approx([1.0] * 3, abs=1e-3)
    assert hdr.from_normal(np.zeros(3), 12.0) == pytest.approx([0.0] * 3, abs=1e-6)
    ramp = hdr.from_normal(np.repeat(np.linspace(0, 1, 500)[:, None], 3, axis=1), 12.0)
    assert (np.diff(ramp[:, 0]) > 0).all()
    assert hdr.light(hdr.signal(np.linspace(0, 1, 50))) == pytest.approx(np.linspace(0, 1, 50), abs=1e-6)


@pytest.mark.parametrize("white", [1.0, 3.0, 12.0])
def test_the_table_is_the_maths(tmp_path, white):
    v = np.random.default_rng(1).random((4000, 3))
    off = np.abs(apply_cube(read_cube(hdr.cube_file(tmp_path, white)), v) - hdr.from_normal(v, white))
    assert off.mean() < 0.002 and np.percentile(off, 99) < 0.035


def _normal(signal: np.ndarray, white: float) -> np.ndarray:
    """The normal picture an HDR one was made from (no light over what the signal holds)."""
    back = np.linalg.solve(rgb_to_xyz(WIDE), rgb_to_xyz(hdr.BT2020))
    return out_of(Lit(hdr.light(signal) * hdr.MOST @ back.T, white))


def _rec(tmp_path, profile=None, **how) -> Recording:
    src = _source(tmp_path, "clip", **how)
    return Recording(id="r", files=[str(src)], media=[probe_file(src)], duration_s=0.2, color_override=profile)


def _render(tmp_path, rec, spec, own=None, lights=()):
    p = Project(id="p", name="p", created_at="2026-01-01T00:00:00Z", cameras=[Camera(id="c", label="A", recordings=[rec])])
    if own is not None:
        p.grade.all = own
    table = MediaTable(30.0)
    table.recording(rec, 0)
    media = table.by_path[rec.media[0].path]
    item = ClipItem(name="a", media_id=media.id, start=0, end=5, src_in=0, src_out=5, rec_id=rec.id,
                    params=[Param(name="scale", value=100.0), Param(name="position", point=(0.0, 0.0))])
    m = rec.media[0]
    seq = ExportSequence(name="s", width=m.width, height=m.height, rate=Rate(timebase=30, ntsc=False), duration=5,
                         video=[[item]], audio=[], media=[media], lights=list(lights))
    return render_mp4(seq, tmp_path / f"out{spec.suffix}", project_looks(p, tmp_path), spec, lut_folder=tmp_path).path


def _spec(rec, on=True, **kw) -> rc.Spec:
    m = rec.media[0]
    return rc.Spec(m.width, m.height, "prores", hdr=on, sound="none", container="mov", **kw)


def _frames(path, matrix, w=1920, h=1080) -> np.ndarray:
    out = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vf", f"scale=in_color_matrix={matrix}:in_range=tv:out_range=pc,format=rgb48le",
                          "-f", "rawvideo", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(out, "<u2").reshape(-1, h, w, 3) / 65535


CASES = {
    "normal color": (None, {}, None),
    "log": ("slog3", {}, None),
    "filmed in HDR": ("hdr_hlg", dict(matrix="bt2020nc", prim="bt2020", trc="arib-std-b67"), None),
    "log, graded": ("slog3", {}, Grade(exposure=-1.0, saturation=130)),
    "an area": ("slog3", {}, Grade(areas=[Area(shape="rectangle", x=0.25, y=0.5, w=0.5, h=1.2, soft=0, exposure=-1.0)])),
    "standard definition": (None, dict(matrix="smpte170m", prim="smpte170m", trc="smpte170m", size=(640, 480)), None),
}


@pytest.mark.parametrize("name", CASES)
def test_up_to_white_it_is_the_normal_video(tmp_path, name):
    profile, how, own = CASES[name]
    rec = _rec(tmp_path, profile, **how)
    (tmp_path / "a").mkdir()
    (tmp_path / "b").mkdir()
    size = how.get("size", (1920, 1080))
    lit = _patches(_frames(_render(tmp_path / "a", rec, _spec(rec), own), "bt2020", *size)[2])
    plain = _patches(_frames(_render(tmp_path / "b", rec, _spec(rec, False), own), "bt709", *size)[2])
    white = white_of(profile)
    held = plain.max(axis=1) < 0.8  # under where the signal's own top starts to bend it
    assert held.sum() > 20
    assert _off(_normal(lit, white), plain)[held].mean() < 1.2


def test_the_light_over_white_is_there(tmp_path):
    rec = _rec(tmp_path, "slog3")
    lit = _patches(_frames(_render(tmp_path, rec, _spec(rec)), "bt2020")[2])
    assert lit.max() > 0.85  # over normal white: the grey patch at 0.92 of S-Log3
    want = hdr.from_normal(grade.values(grade.look_of(rec), PATCHES), white_of("slog3"))
    assert np.abs(lit - want).mean() < 0.01


def test_the_file_says_it_is_hdr(tmp_path):
    rec = _rec(tmp_path)
    for spec in (_spec(rec), rc.Spec(1920, 1080, "hevc", mbps=20, hdr=True, sound="none")):
        out = _render(tmp_path, rec, spec)
        s = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_streams", "-of", "json", str(out)], capture_output=True).stdout)["streams"][0]
        assert (s["color_transfer"], s["color_primaries"], s["color_space"]) == ("arib-std-b67", "bt2020", "bt2020nc"), spec.codec
        assert "10" in s["pix_fmt"]


def test_a_watermark_and_a_flash_are_normal_white(tmp_path):
    rec = _rec(tmp_path, "slog3")
    logo = tmp_path / "logo.png"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=white:s=200x200", "-frames:v", "1", str(logo)], check=True)
    out = _render(tmp_path, rec, _spec(rec, mark=MarkDraw(str(logo), 100, 100, 200, 200)), lights=[Light(kind="light", frame=3, frames=2, amount=1.0)])
    f = _frames(out, "bt2020")
    assert f[1][150:250, 150:250].mean() == pytest.approx(0.75, abs=0.01)
    assert f[3][600, 1000] == pytest.approx([0.75] * 3, abs=0.02)


def test_h264_has_no_hdr_and_hdr_gets_a_higher_rate():
    r = Recipe(codec="h264", hdr=True)
    fps = Fps(num=30, den=1)
    assert not rc.resolve(r, (3840, 2160), fps, 60).hdr
    lit = rc.resolve(r.model_copy(update={"codec": "hevc"}), (3840, 2160), fps, 60)
    assert lit.hdr and lit.mbps > rc.resolve(Recipe(codec="hevc"), (3840, 2160), fps, 60).mbps
