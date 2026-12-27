"""One table for a picture's whole colour: the same as the steps it replaces, in the app and in the MP4."""
from __future__ import annotations

import os
import subprocess
from dataclasses import replace

import numpy as np
import pytest

from boothsync import grade
from boothsync.colour_match import apply as apply_match, to_lab
from boothsync.export.timeline import Lumetri
from boothsync.looks import apply_look
from boothsync.media import working
from boothsync.media.color import apply_cube, converter, lut_for, read_cube, write_cube
from boothsync.media.ffmpeg import lut_filter
from boothsync.media.log_curves import LOG_PROFILES, to_normal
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
    cube = np.frombuffer(raw, "<f2", offset=20).reshape(65, 65, 65, 4)[..., :3].transpose(2, 1, 0, 3).astype(float)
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


# -- grades and colour files (the Colour step)


LOGS = ("gp_log", "dlog_m", "slog3", "clog3")


def _filmed(profile: str, **more) -> grade.Look:
    from boothsync.media.color import lut_for

    return grade.Look(lut=lut_for(profile), profile=profile, **more)


def _spread(n=4000, seed=3):
    return np.random.default_rng(seed).uniform(0.05, 0.92, (n, 3))


@pytest.mark.parametrize("profile", LOGS)
@pytest.mark.parametrize("matched", [False, True])
def test_the_first_touch_of_a_control_does_not_jump(profile, matched):
    from boothsync.export.timeline import Lumetri
    from boothsync.project.grading import Grade

    look = _filmed(profile, lumetri=Lumetri(temperature=12, tint=-6, exposure=0.2) if matched else None)
    touched = replace(look, grades=(Grade(exposure=0.001),))
    v = _spread()
    assert np.abs(grade.values(touched, v) - grade.values(look, v)).max() < 0.006


@pytest.mark.parametrize("profile", LOGS)
def test_a_preview_with_its_colour_in_it_is_graded_like_the_file(profile):
    from boothsync.project.grading import Grade

    v, g = _spread(), (Grade(exposure=-1, highlights=-40, saturation=130),)
    normal = grade.values(_filmed(profile), v)
    a, b = grade.values(_filmed(profile, grades=g), v), grade.values(grade.Look(grades=g, was=profile), normal)
    # Canon's widest colours are cut off in the preview already: 1 in 100 of these random ones is up to 0.04 away
    assert np.abs(a - b).mean() < 0.004 and np.quantile(np.abs(a - b), 0.99) < 0.045


def test_a_colour_file_made_for_log_takes_the_place_of_the_conversion(tmp_path):
    from boothsync.media.color import apply_cube, read_cube, write_cube
    from boothsync.project.grading import Grade

    path = tmp_path / "maker.cube"
    write_cube(path, lambda x: to_normal("slog3", x) ** 1.1, 65)
    mood = ColourLook(name="file", file="0" * 12)
    file = grade.LookFile(path, "slog3")
    v = _spread()
    want = apply_cube(read_cube(path), v)
    assert np.abs(grade.values(_filmed("slog3", mood=mood, file=file), v) - want).max() < 1e-6  # filmed in it: the file, and nothing else
    # another camera at the same light ends up the same
    from boothsync.media.log_write import written_in
    from boothsync.media.working import into

    other = written_in(into(v, "slog3"), "clog3")
    inside = ((other > 0.02) & (other < 0.98)).all(axis=1)
    got = grade.values(_filmed("clog3", mood=mood, file=file), other)
    assert np.abs(got - want)[inside].max() < 0.02
    half = grade.values(_filmed("slog3", mood=mood.model_copy(update={"strength": 50}), file=file), v)
    assert np.allclose(half, (want + grade.values(_filmed("slog3"), v)) / 2)
    brighter = grade.values(_filmed("slog3", mood=mood, file=file, grades=(Grade(exposure=0.5),)), v)
    assert (brighter >= want - 1e-3).mean() > 0.99 and brighter.mean() > want.mean() + 0.02


def test_a_colour_file_for_normal_colour_goes_last(tmp_path):
    from boothsync.media.color import write_cube
    from boothsync.project.grading import Grade

    path = tmp_path / "night.cube"
    write_cube(path, lambda x: x[:, ::-1], 17)  # red and blue change places
    look = grade.Look(mood=ColourLook(name="file", file="0" * 12), file=grade.LookFile(path), grades=(Grade(saturation=40),))
    v = _spread()
    assert np.allclose(grade.values(look, v), grade.values(grade.Look(grades=look.grades), v)[:, ::-1], atol=1e-6)
    assert grade.Look(mood=look.mood).plain  # its copy is gone: drawn without it


def test_white_and_hue_picked_from_the_picture():
    from boothsync.project.grading import Grade

    cast = np.array([0.56, 0.5, 0.45])
    got = grade.picked(grade.Look(), cast, Grade())
    white = Grade(**got["white"])
    out = grade.values(grade.Look(grades=(white,)), cast[None])[0]
    assert out.max() - out.min() < 0.004
    both = grade.picked(grade.Look(grades=(Grade(temperature=-10),)), cast, Grade())["white"]  # another level has some of it already
    assert abs(both["temperature"] - (got["white"]["temperature"] + 10)) < 0.2
    assert grade.picked(grade.Look(), np.zeros(3), Grade()) == {"white": None, "hue": None}
    assert grade.picked(grade.Look(), np.array([0.5, 0.5, 0.5]), Grade())["hue"] is None
    assert 20 < grade.picked(grade.Look(), np.array([0.8, 0.1, 0.1]), Grade())["hue"] < 35


def test_a_tool_switched_off_does_nothing_and_is_kept():
    from boothsync.project.grading import Grade, Wheel

    g = Grade(exposure=1, wheels={"shadows": Wheel(x=0.5)}, off=["light", "curves"])
    assert g.off == ["light"] and g.live == Grade(wheels={"shadows": Wheel(x=0.5)})
    assert Grade.model_validate(g.model_dump()) == g and Grade(off=["wheels"]).plain


def test_a_match_still_works_under_a_colour_file_made_for_the_cameras_own_log(tmp_path):
    path = tmp_path / "log.cube"
    write_cube(path, lambda v: to_normal("slog3", v), 33)
    own = tmp_path / "own.cube"
    write_cube(own, lambda v: to_normal("slog3", v), 33)
    px = np.array([[.5, .45, .4], [.4, .4, .4], [.6, .5, .45]])

    def drawn(match, file="slog3"):
        return grade.values(grade.Look(lut=own, profile="slog3", mood=ColourLook(name="file", file="0" * 12),
                                       file=grade.LookFile(path, file), lumetri=match), px)

    plain = grade.values(grade.Look(lut=own, profile="slog3", lumetri=MATCH), px)
    assert np.abs(drawn(None) - grade.values(grade.Look(lut=own, profile="slog3"), px)).max() < 0.02
    assert np.abs(drawn(MATCH) - drawn(None)).max() > 0.05
    assert np.abs(drawn(MATCH) - plain).max() < 0.04
