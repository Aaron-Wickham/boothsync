"""The user's own colour files: what each was made for, kept in the project, and log written for the ones that want it."""
from __future__ import annotations

import numpy as np
import pytest

from boothsync import look_files as lf
from boothsync.media.color import write_cube
from boothsync.media.log_curves import LOG_PROFILES, to_normal
from boothsync.media.log_write import written_in
from boothsync.media.working import into


@pytest.mark.parametrize(("name", "log"), [
    ("DJI_DLogM_to_Rec709_V1", "dlog_m"), ("DJI D-Log to Rec.709", "dlog"), ("SLog3SGamut3.CineToLC-709", "slog3"), ("S-Log3 S-Gamut3 to 709", "slog3_sg3"),
    ("Canon Log 3 to BT709", "clog3"), ("CLog2_Kodak", "clog2"), ("VLog_to_V709", "vlog"), ("F-Log2C", "flog2c"), ("FLog2 to WDR", "flog2"), ("GP-LOG", "gp_log"),
    ("AppleLogToRec709", "apple_log"), ("ARRI LogC4 look", "logc4"), ("ARRI_LogC2Video", "logc3"), ("Night film", None), ("Catalog 3", None), ("Vlogger warm", None), ("Dialog", None)])
def test_a_name_that_says_its_log(name, log):
    assert lf.named_log(name) == log


@pytest.mark.parametrize("profile", LOG_PROFILES)
def test_a_makers_file_is_for_its_log(profile):
    fn, name = lambda v: to_normal(profile, v), LOG_PROFILES[profile].name
    if profile != "log":
        assert lf.made_for(fn, f"{name} to Rec709") == (profile, True)
    blind = lf.made_for(fn, "Untitled", "slog3")
    assert not blind.sure and blind.profile == ("slog3" if profile != "dlog_m" else None)  # never sure: asked


def test_looks_for_normal_colour():
    assert lf.made_for(lambda v: v, "Night film") == (None, True)
    assert lf.made_for(lambda v: np.clip(v + 0.3 * v * (1 - v) * (2 * v - 1), 0, 1), "Punchy") == (None, True)
    assert lf.made_for(lambda v: v, "S-Log3 colors") == (None, False)  # its name says log, its greys don't: asked


@pytest.mark.parametrize("profile", LOG_PROFILES)
def test_light_is_written_back_as_it_was_filmed(profile):
    v = np.random.default_rng(1).uniform(0.12, 0.9, (3000, 3))
    grey = np.repeat(np.linspace(0.1, 0.95, 60)[:, None], 3, 1)
    back = lambda x: written_in(into(x, profile, convert=lambda y: to_normal(profile, y)), profile)  # noqa: E731
    flat = to_normal(profile, grey)[:, 1]
    fine = (flat > 0.02) & (flat < 0.98)
    assert np.abs(back(grey) - grey)[fine].max() < 0.004
    if profile not in ("gp_log", "dlog_m"):
        assert np.abs(back(v) - v).max() < 0.002


def test_one_is_kept_in_the_project_whatever_happens_to_the_file(tmp_path):
    src, project = tmp_path / "in" / "Night film.cube", tmp_path / "project"
    write_cube(src, lambda x: x ** 1.1, 17)
    (src.parent / "deep").mkdir()
    write_cube(src.parent / "deep" / "Two.cube", lambda x: x, 2)
    (src.parent / "photo.png").write_bytes(b"x")
    assert [f.name for f in lf.in_folder(src.parent)] == ["Two.cube", "Night film.cube"]
    a = lf.add(project, src)
    assert a.name == "Night film" and a.made_for == (None, True) and lf.add(project, src).id == a.id
    src.unlink()
    lf.table_path(project, a.id).unlink()
    assert not lf.missing(project, a.id) and lf.table_path(project, a.id).is_file()  # made again from the original
    assert lf.missing(project, "000000000000")
    bad = tmp_path / "bad.cube"
    bad.write_text("LUT_3D_SIZE 33\n0 0 0\n")
    with pytest.raises(ValueError):
        lf.add(project, bad)


@pytest.mark.parametrize(("name", "log"), [
    ("Vlog Warm", None), ("Travel vlog pack 3", None), ("My_Vlog_Look", None), ("V-Log to Rec709", "vlog"), ("V-Log Warm", "vlog"), ("VLog Teal", "vlog"),
    ("VLOG", "vlog"), ("Panasonic Vlog Film", "vlog"), ("vlog_to_709", "vlog"), ("Vlog V-Gamut", "vlog")])
def test_a_look_for_vlogs_is_not_one_for_v_log(name, log):
    assert lf.named_log(name) == log


def test_a_folder_gives_all_its_colour_files(tmp_path):
    for i in range(lf.MOST + 5):
        (tmp_path / f"{i:04d}.cube").write_bytes(b"x")
    assert len(lf.in_folder(tmp_path)) == lf.MOST + 5
