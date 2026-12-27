"""Where the room's light changes for good, and what isn't that."""
from __future__ import annotations

import numpy as np
import pytest

from boothsync.light_changes import measured, stretches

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
