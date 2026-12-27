"""One table for a picture's whole colour: the same as the steps it replaces, in the app and in the MP4."""
from __future__ import annotations

import os
import subprocess

import numpy as np
import pytest

from boothsync import grade
from boothsync.colour_match import apply as apply_match, to_lab
from boothsync.export.timeline import Lumetri
from boothsync.looks import apply_look
from boothsync.media import working
from boothsync.media.color import apply_cube, converter, lut_for, read_cube, write_cube
from boothsync.media.ffmpeg import lut_filter
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.project.models import ColourLook


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path))


rng = np.random.default_rng(4)
# as pictures are: mostly dark, mostly mild, some strong colours
PX = np.clip(rng.beta(1.2, 2.2, (20000, 1)) + rng.normal(0, 0.12, (20000, 3)) * rng.uniform(0, 1, (20000, 1)), 0, 1)
MATCH = Lumetri(temperature=22.0, tint=-9.0, exposure=0.8, contrast=0.12)


def _off(a, b):
    return np.linalg.norm(to_lab(a) - to_lab(b), axis=-1)


@pytest.mark.parametrize("profile", [None, "gp_log", "dlog_m", "slog3", "hdr_pq"])
@pytest.mark.parametrize("lum", [None, MATCH, Lumetri(exposure=-1.5)])
@pytest.mark.parametrize("mood", [None, ColourLook(name="warm"), ColourLook(name="punchy", strength=60)])
def test_the_table_is_the_three_steps(profile, lum, mood):
    look = grade.Look(lut=lut_for(profile) if profile else None, lumetri=lum, mood=mood, profile=profile)
    if look.plain:
        return
    want = converter(profile)(PX) if profile else PX
    want = apply_look(apply_match(want, lum) if lum else want, mood)
    got = apply_cube(grade.table(look).reshape(65, 65, 65, 3).transpose(2, 1, 0, 3), PX)
    assert np.abs(got - want).mean() < 1 / 255
    assert _off(got, want).mean() < 0.5 and np.quantile(_off(got, want), 0.99) < 2.0


def test_ffmpeg_reads_the_table_as_the_app_does(tmp_path):
    look = grade.Look(lut=lut_for("gp_log"), lumetri=MATCH, mood=ColourLook(name="cool"), profile="gp_log")
    out = subprocess.run(["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "gbrpf32le", "-s", "200x100", "-i", "-", "-vf",
                          lut_filter(grade.cube_file(look, tmp_path)), "-f", "rawvideo", "-pix_fmt", "gbrpf32le", "-"],
                         input=PX[:, [1, 2, 0]].T.astype("<f4").tobytes(), capture_output=True, check=True).stdout
    ff = np.frombuffer(out, "<f4").reshape(3, -1)[[2, 0, 1]].T
    raw = grade.packed(look)
    cube = np.frombuffer(raw, "<f2", offset=4).reshape(65, 65, 65, 4)[..., :3].transpose(2, 1, 0, 3).astype(float)
    assert np.abs(apply_cube(cube, PX) - ff).max() < 0.001


def test_a_look_has_one_name_until_something_changes(tmp_path):
    f = tmp_path / "a.cube"
    write_cube(f, lambda v: v, 2)
    a = grade.Look(lut=f, lumetri=MATCH)
    assert grade.key(a) == grade.key(grade.Look(lut=f, lumetri=MATCH.model_copy(), mood=ColourLook()))
    assert len({grade.key(x) for x in (a, grade.Look(lut=f), grade.Look(lumetri=MATCH), grade.Look(lut=f, lumetri=MATCH, mood=ColourLook(name="mono")))}) == 4
    one = grade.cube_file(a, tmp_path / "looks")
    assert read_cube(one).shape[0] == 65 and grade.cube_file(a, tmp_path / "looks") == one


def test_a_table_reads_as_tetrahedra():
    cube = np.zeros((2, 2, 2, 3))
    cube[1, 1, 1] = 1  # only the far corner is lit
    assert np.allclose(apply_cube(cube, np.array([[0.7, 0.4, 0.2], [0.5, 0.5, 0.5], [1, 1, 1]]))[:, 0], [0.2, 0.5, 1.0])


# -- the space colour is graded in

def test_its_log_is_the_published_one():
    assert np.allclose(working.to_log(np.array([0.0, 0.18, 1.0, 10.0, 40.0, 100.0])), [0, 0.336043, 0.513837, 0.756599, 0.903125, 1.0], atol=2e-6)
    x = np.linspace(-0.05, 100, 4001)
    assert np.allclose(working.from_log(working.to_log(x)), x, atol=1e-9)


@pytest.mark.parametrize("profile", [None, "hdr_hlg", "hdr_pq", "sdr_2020", "sdr_p3", *LOG_PROFILES])
def test_a_picture_nobody_graded_comes_back_as_it_was(profile):
    fn = converter(profile) if profile else None
    want = fn(PX) if fn else PX
    got = working.out_of(working.into(PX, profile, convert=fn))
    assert np.abs(got - want).max() < 0.25 / 255


def test_grey_is_grey_and_18_percent_is():
    lit = working.into(np.full((1, 3), 420 / 1023), "slog3", full_range=True)
    assert np.allclose(lit.rgb, 0.18, atol=1e-3)
    assert np.allclose(working.LUMA.sum(), 1.0)


RED, GREEN = (200, 40, 40), (40, 200, 40)


def test_a_jpeg_has_the_videos_colours(tmp_path):
    """HD video keeps its colour as Rec.709 and every JPEG is read as Rec.601: written as it was, red came out 185, 24, 42."""
    from boothsync.export.render import frame_command
    from boothsync.export.timeline import ClipItem, ExportSequence, Media, Param, Rate
    from boothsync.home import Picture, render_thumb

    img = np.zeros((180, 320, 3), np.uint8)
    img[:, :160], img[:, 160:] = RED, GREEN
    clip = tmp_path / "hd.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "320x180", "-r", "30", "-i", "-", "-vf",
                    "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709",
                    "-c:v", "mpeg4", "-q:v", "1", str(clip)], input=img.tobytes() * 40, check=True)

    def read(path):
        w = int(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=width", "-of", "csv=p=0", str(path)], capture_output=True, text=True).stdout)
        out = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vf", "scale=in_color_matrix=bt601", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True).stdout
        a = np.frombuffer(out, np.uint8).reshape(-1, w, 3).astype(int)
        return a[a.shape[0] // 2, w // 4], a[a.shape[0] // 2, 3 * w // 4]

    item = ClipItem(name="a", media_id="m", start=0, end=20, src_in=0, src_out=20, params=[Param(name="scale", value=100)], rec_id="r")
    seq = ExportSequence(name="s", width=320, height=180, rate=Rate(timebase=30, ntsc=False), duration=20, video=[[item]], audio=[],
                         media=[Media(id="m", path=str(clip), duration=40, width=320, height=180)])
    poster = tmp_path / "poster.jpg"
    subprocess.run(["ffmpeg", "-v", "error", "-y", *frame_command(seq, 5, lambda _: None, tmp_path, poster)], check=True)
    for path in (poster, render_thumb(tmp_path, Picture("r", clip, 0.3), "x", 320)):
        for got, want in zip(read(path), (RED, GREEN), strict=True):
            assert np.abs(got - want).max() <= 5, (path.name, got)


def test_table_files_long_unused_go_and_the_ones_in_use_stay(tmp_path):
    old, theirs = tmp_path / "grade-000000000000.cube", tmp_path / "mine.cube"
    for f in (old, theirs):
        f.write_text("x")
        os.utime(f, (1, 1))
    one = grade.cube_file(grade.Look(mood=ColourLook(name="mono")), tmp_path)
    os.utime(one, (1, 1))
    assert grade.cube_file(grade.Look(mood=ColourLook(name="mono")), tmp_path) == one  # used again: it is young again
    grade.cube_file(grade.Look(mood=ColourLook(name="punchy")), tmp_path)
    assert one.is_file() and theirs.is_file() and not old.exists()
