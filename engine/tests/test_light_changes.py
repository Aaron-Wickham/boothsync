"""Where the room's light changes for good, and what isn't that."""
from __future__ import annotations

import numpy as np
import pytest

from boothsync import light_changes
from boothsync.light_changes import measured, stretches

from test_export_crowd_stem import _project, _rec, _sync

ROOM = np.array([25, 80, 0.45, 3, 8.0])
CLUB = np.array([12, 50, 0.0, 25, -40.0])
N = 270  # 45 minutes


def _seen(*parts, cams=3, show=0.0, seed=1):
    """Each camera's measures: `parts` are (how many times, the light)."""
    rng = np.random.default_rng(seed)
    base = np.concatenate([np.tile(light, (n, 1)) for n, light in parts])
    wave = np.where(np.arange(len(base)) % 2, 1, -1)[:, None] * np.array([5, 14, 0, 10, 10]) * show
    return {str(c): base + wave + rng.normal(0, 1, base.shape) * [1.5, 3, 0.03, 2, 2] for c in range(cams)}


def test_a_steady_room_is_one_stretch():
    assert stretches(_seen((N, ROOM))) == []
    assert stretches(_seen((N, CLUB), show=1.0)) == []


@pytest.mark.parametrize("at", [2, 37, 200, N - 4])
def test_the_lights_going_down_or_up_is_found_where_it_happens(at):
    assert stretches(_seen((at, ROOM), (N - at, CLUB))) == [at]
    assert stretches(_seen((at, CLUB), (N - at, ROOM))) == [at]


def test_it_is_found_under_a_light_show():
    seen = _seen((37, ROOM), (N - 37, CLUB))
    show = _seen((37, ROOM), (N - 37, CLUB), show=1.0)
    for c in seen:
        seen[c][37:] = show[c][37:]
    got = stretches(seen)
    assert len(got) == 1 and abs(got[0] - 37) <= 1


def test_a_blackout_a_strobe_and_one_wash_are_not_the_room():
    white, red, black = np.array([60, 95, 0.4, 0, 0.0]), np.array([15, 52, 0, 60, 40.0]), np.array([1, 5, 0, 0, 0.0])
    for other in (white, red, black):
        assert stretches(_seen((100, CLUB), (1, other), (N - 101, CLUB))) == []


def test_the_lights_up_and_down_again_is_two_changes():
    assert stretches(_seen((100, CLUB), (12, ROOM), (N - 112, CLUB))) == [100, 112]


def test_one_camera_alone_is_not_the_room():
    seen = _seen((N, CLUB))
    seen["0"][120:] = _seen((N, ROOM))["0"][120:]  # somebody turned it to the bar
    assert stretches(seen) == []
    assert len(stretches({"0": seen["0"]})) == 1  # filming alone, it is all there is to go by


def test_one_cameras_white_wandering_in_ordinary_light_counts():
    seen = _seen((N, ROOM))
    seen["1"][150:, 4] += 24
    assert stretches(seen) == [150]


def test_cameras_that_filmed_only_a_part():
    seen = _seen((37, ROOM), (N - 37, CLUB))
    seen["0"][60:] = np.nan
    seen["1"][:20] = np.nan
    assert stretches(seen) == [37]
    seen["2"][:] = np.nan
    assert stretches(seen) == [37]


def test_nothing_or_too_little_to_go_by():
    assert stretches({}) == [] and stretches(_seen((3, ROOM))) == []
    assert stretches({"0": np.full((50, 5), np.nan)}) == []


def test_what_is_measured():
    grey = measured(np.full((100, 3), 0.5))
    assert grey[2] == 1 and abs(grey[3:]).max() < 1 and 50 < grey[0] < 56
    assert measured(np.tile([0.1, 0.05, 0.9], (100, 1)))[2] == 0
    assert measured(np.zeros((100, 3)))[2] == 0


def _filmed(tmp_path):
    (tmp_path / "a.mp4").write_bytes(b"not a video")
    return _project([_rec("r", [(str(tmp_path / "a.mp4"), 600.0)])], {"r": _sync(0.0)})


def test_a_camera_that_could_not_be_read_is_looked_at_again(tmp_path):
    """Its drive was away: "the light never changes" was kept as the answer for good."""
    p, kept, spans = _filmed(tmp_path), tmp_path / "analysis" / "colour" / "light.json", {"r": (0.0, 600.0)}
    assert light_changes.find_once(p, tmp_path, (0.0, 600.0), spans) == [] and not kept.exists()
    lit = lambda at: ROOM if at.at < 300 else CLUB  # noqa: E731
    got = light_changes.find_once(p, tmp_path, (0.0, 600.0), spans, lit)
    assert len(got) == 1 and abs(got[0] - 300) < 2 and kept.exists()
    assert light_changes.find_once(p, tmp_path, (0.0, 600.0), spans, lambda at: 1 / 0) == got  # as kept


def test_a_camera_without_a_picture_there_is_no_reason_to_look_again(tmp_path):
    light_changes.find_once(_filmed(tmp_path), tmp_path, (0.0, 600.0), {"r": (0.0, 600.0)}, lambda at: None)
    assert (tmp_path / "analysis" / "colour" / "light.json").exists()
