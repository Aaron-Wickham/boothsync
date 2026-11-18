"""Vertical framing maths (clips_framing): the fit, the clamp, the offset and the follow path."""
from __future__ import annotations

import pytest

from setcut.clips_framing import clamp_x, fit, follow_path, offset_px
from setcut.edit.people import Box

W, H = 5312, 2988  # GoPro 5.3K 16:9
RATE = 4.0


def one(x: float, w: float = 0.1) -> list[Box]:
    return [Box(x=x, w=w, h=0.3, conf=0.9)]


def zoom1(_t: float) -> float:
    return 1.0


def test_fit_values():
    assert fit(5312, 2988) == pytest.approx(0.642570281, rel=1e-6)
    assert fit(3840, 2160) == pytest.approx(0.888888889, rel=1e-6)
    assert fit(5312, 4648) == pytest.approx(0.413080895, rel=1e-6)


def test_clamp_x_edges():
    lo = clamp_x(0, W, H, 1.0)
    assert lo == pytest.approx(0.5 * 1080 / (5312 * fit(W, H)))
    assert lo == pytest.approx(0.158203125)
    assert clamp_x(1, W, H, 1.0) == pytest.approx(1 - lo)
    assert clamp_x(0, W, H, 1.12) < lo  # zoomed in: the window can go further out
    assert clamp_x(0.4, W, H, 1.0) == 0.4
    assert clamp_x(0.1, 1080, 1920, 1.0) == 0.5  # a 9:16 source fills the window: always centred


def test_offset_px():
    assert offset_px(0.5, W, H, 1.0) == 0.0
    scaled = 5312 * fit(W, H)
    assert offset_px(0.3, W, H, 1.0) == pytest.approx(0.2 * scaled)
    assert offset_px(0.0, W, H, 1.0) == pytest.approx((0.5 - clamp_x(0, W, H, 1.0)) * scaled)
    assert offset_px(0.0, W, H, 1.0) == pytest.approx(scaled / 2 - 540)  # the window's left edge on the picture's


def test_follow_holds_inside_dead_zone():
    samples = [one(0.5 + (0.03 if i % 2 else -0.03)) for i in range(40)]  # 10 s of sway
    path = follow_path(samples, RATE, 1.0, 9.0, 0.5, W, H, zoom1)
    assert len(path) == 2
    (ta, xa), (tb, xb) = path
    assert (ta, tb) == (1.0, 9.0) and xa == xb


def test_follow_starts_on_the_person_nearest_the_slider():
    samples = [[Box(x=0.3, w=0.1, h=0.3, conf=0.9), Box(x=0.62, w=0.1, h=0.3, conf=0.9)]] * 8
    assert follow_path(samples, RATE, 0.0, 2.0, 0.7, W, H, zoom1) == [(0.0, 0.62), (2.0, 0.62)]


def test_follow_max_speed():
    samples = [one(0.3)] * 8 + [one(0.7)] * 60  # a jump of 0.4 at 2 s
    path = follow_path(samples, RATE, 0.0, 16.0, 0.3, W, H, zoom1)
    assert path[0] == (0.0, 0.3) and path[-1][0] == 16.0
    for (ta, xa), (tb, xb) in zip(path, path[1:]):
        assert tb > ta
        assert abs(xb - xa) <= 0.15 * (tb - ta) + 1e-9
        assert tb - ta <= 0.5 + 1e-9 or xa == xb  # a point every 0.5 s while moving
    assert path[-1][1] == pytest.approx(0.7)  # it got there


def test_follow_moves_only_when_leaving_the_middle():
    # The window is 0.316 of the picture wide: 0.2 of it is 0.063. A person 0.05 off centre stays put.
    samples = [one(0.5)] * 8 + [one(0.55)] * 20
    assert follow_path(samples, RATE, 0.0, 7.0, 0.5, W, H, zoom1) == [(0.0, 0.5), (7.0, 0.5)]
    samples = [one(0.5)] * 8 + [one(0.58)] * 20
    path = follow_path(samples, RATE, 0.0, 7.0, 0.5, W, H, zoom1)
    assert path[-1][1] == pytest.approx(0.58)


def test_follow_dead_zone_is_measured_in_the_zoomed_window():
    # At zoom 1.5 the window is 0.21 of the picture: 0.05 off centre is outside its middle 0.4.
    samples = [one(0.5)] * 8 + [one(0.55)] * 20
    path = follow_path(samples, RATE, 0.0, 7.0, 0.5, W, H, lambda t: 1.5)
    assert path[-1][1] == pytest.approx(0.55)


def test_follow_keeps_same_person():
    samples = []
    for i in range(80):
        t = i / RATE
        right_x = 0.7 - min(0.25, 0.05 * t)  # walks towards the left one, past the middle
        left_x = 0.3 if t < 10 else max(0.2, 0.3 - 0.02 * (i - 40))  # steps left from 10 s
        samples.append([Box(x=left_x, w=0.1, h=0.3, conf=0.9), Box(x=right_x, w=0.14, h=0.35, conf=0.8)])
    path = follow_path(samples, RATE, 0.0, 19.0, 0.25, W, H, zoom1)
    assert path[0] == (0.0, 0.3)
    assert all(x == 0.3 for t, x in path if t < 10)  # the right one walking does not pull the window
    assert path[-1][1] == pytest.approx(0.2)


def test_follow_holds_when_lost():
    samples = [one(0.3)] * 8 + [[]] * 12 + [one(0.3)] * 8  # 3 s with nobody
    path = follow_path(samples, RATE, 0.0, 6.75, 0.3, W, H, zoom1)
    assert {x for _, x in path} == {0.3}


def test_follow_lost_while_moving_holds_after_a_second():
    # walks 0.3 -> 0.7 from 1 s, last seen at 1.75 s, then nobody for 10 s
    samples = [one(0.3)] * 4 + [one(x) for x in (0.4, 0.5, 0.6, 0.7)] + [[]] * 40
    path = follow_path(samples, RATE, 0.0, 11.0, 0.3, W, H, zoom1)
    moved_at = [t for (t, x), (_, px) in zip(path[1:], path) if x != px]
    assert max(moved_at) == pytest.approx(2.75)  # kept going for 1 s after the last sighting, then held
    assert path[-1][1] == pytest.approx(0.3 + 0.15 * 0.25 * 8)
    assert path[-1][1] < 0.7


def test_follow_takes_whoever_is_nearest_after_a_long_loss():
    # nobody within 0.15 of the person for over 1 s: the window takes the one nearest itself
    samples = [one(0.3)] * 8 + [one(0.7)] * 60
    path = follow_path(samples, RATE, 0.0, 16.0, 0.3, W, H, zoom1)
    i = next(i for i in range(1, len(path)) if path[i][1] != path[i - 1][1])
    # last seen at 1.75 s; lost for more than 1 s at 3.0 s, so the move starts after 2.75 s
    assert path[i - 1] == (2.75, 0.3)
    assert path[i][1] == pytest.approx(0.3 + 0.15 * 0.5)
    assert path[-1][1] == pytest.approx(0.7)


def test_follow_clamped():
    samples = [one(0.02)] * 40
    path = follow_path(samples, RATE, 0.0, 10.0, 0.5, W, H, zoom1)
    lo = clamp_x(0, W, H, 1.0)
    assert all(x >= lo - 1e-12 for _, x in path)
    assert path[-1][1] == pytest.approx(lo)


def test_follow_nobody_at_all_stays_at_the_slider():
    path = follow_path([[]] * 20, RATE, 0.0, 5.0, 0.05, W, H, zoom1)
    lo = clamp_x(0, W, H, 1.0)
    assert path == [(0.0, lo), (5.0, lo)]


def test_follow_past_the_samples_holds():
    path = follow_path([one(0.5)] * 4, RATE, 0.0, 5.0, 0.5, W, H, zoom1)
    assert path == [(0.0, 0.5), (5.0, 0.5)]


def _interp(path, t):
    for (ta, xa), (tb, xb) in zip(path, path[1:]):
        if ta <= t <= tb:
            return xa if tb == ta else xa + (xb - xa) * (t - ta) / (tb - ta)
    raise AssertionError(f"{t} outside the path")


def test_follow_points_reproduce_the_simulated_path():
    from setcut.clips_framing import _simulate

    def person(t):
        if t < 1:
            return 0.5
        if t < 2:
            return 0.5 + 0.3 * (t - 1)  # right, the window follows
        if t < 3:
            return 0.8 - 0.4 * (t - 2)  # back left while the window is still moving right
        return max(0.05, 0.4 - 0.175 * (t - 3))  # to the left edge, then stays there

    def zoom(t):  # zooms out from 7 s to 10 s: the left clamp pushes the window right
        return 1.6 if t < 7 else 1.0 if t > 10 else 1.6 - 0.2 * (t - 7)

    samples = [one(person(i / RATE)) for i in range(60)]
    t1 = 11.9  # not on a sample: the last step is shorter
    times, xs = _simulate(samples, RATE, 0.0, t1, 0.5, W, H, zoom)
    path = follow_path(samples, RATE, 0.0, t1, 0.5, W, H, zoom)

    speeds = [(xb - xa) / (tb - ta) for ta, tb, xa, xb in zip(times, times[1:], xs, xs[1:])]
    assert any(a > 0 > b for a, b in zip(speeds, speeds[1:]))  # a reversal while moving
    assert times[-1] - times[-2] < 1 / RATE - 1e-9  # a partial last step
    clamped = [k for k in range(1, len(xs)) if xs[k] != xs[k - 1] and xs[k] == clamp_x(0, W, H, zoom(times[k]))]
    assert len(clamped) >= 4  # the window moved because the clamp did
    assert len(path) < len(times)  # still a compression
    for t, x in zip(times, xs):
        assert abs(_interp(path, t) - x) * W <= 1.0, t  # within 1 source px everywhere
