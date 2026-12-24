"""Vertical framing maths (clips_framing): the fit, the clamp, the offset and the follow path."""
from __future__ import annotations

import pytest

from boothsync.clips_framing import (
    ACCEL, MAX_SPEED, clamp_x, default_framing, fit, follow_path, follow_x, head_x, offset_px,
)
from boothsync.edit.people import Box
from boothsync.project.models import Framing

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


def test_follow_lost_while_moving_ends_where_the_dj_was_last_seen():
    # walks 0.3 -> 0.7 from 1 s, last seen at 1.75 s, then nobody for 10 s: the window finishes its move at
    # the last-seen spot and holds there (never part way)
    samples = [one(0.3)] * 4 + [one(x) for x in (0.4, 0.5, 0.6, 0.7)] + [[]] * 40
    path = follow_path(samples, RATE, 0.0, 11.0, 0.3, W, H, zoom1)
    assert path[-1][1] == pytest.approx(0.7)
    end = next(i for i, (_, x) in enumerate(path) if x == pytest.approx(0.7))
    assert all(x == pytest.approx(0.7) for _, x in path[end:])


def test_follow_takes_the_dj_again_after_a_long_loss():
    # nobody within 0.15 of the person for over 1 s: the window takes the DJ again (the box nearest their spot)
    samples = [one(0.3)] * 8 + [one(0.7)] * 60
    path = follow_path(samples, RATE, 0.0, 16.0, 0.3, W, H, zoom1)
    i = next(i for i in range(1, len(path)) if path[i][1] != path[i - 1][1])
    # last seen at 1.75 s; lost for more than 1 s at 3.0 s, so the move starts after 2.75 s
    assert path[i - 1] == (2.75, 0.3)
    assert path[i][1] == pytest.approx(0.3 + (0.3 * 0.25) * 0.25)  # eased: one step from rest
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
    from boothsync.clips_framing import _simulate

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


# ---- M3: Follow the DJ follows the DJ (their spot and size, sure boxes only) ----

def dj(x: float = 0.5) -> Box:
    return Box(x=x, w=0.2, h=0.6, conf=0.9)


def friend(x: float, conf: float = 0.9) -> Box:
    return Box(x=x, w=0.08, h=0.25, conf=conf)  # further back: under 0.6 of the DJ's height


def test_follow_starts_on_the_dj_not_the_person_nearest_the_slider():
    samples = [[friend(0.72), dj(0.5)]] * 40
    assert follow_path(samples, RATE, 0.0, 5.0, 0.7, W, H, zoom1) == [(0.0, 0.5), (5.0, 0.5)]


def test_follow_ignores_unsure_boxes():
    # a 0.3-sure ghost right on the slider at the start, and next to the DJ when the DJ's box drops out
    ghost = Box(x=0.7, w=0.2, h=0.6, conf=0.3)
    samples = [[ghost, dj(0.5)]] * 8 + [[ghost]] * 12 + [[ghost, dj(0.5)]] * 20
    assert {x for _, x in follow_path(samples, RATE, 0.0, 9.0, 0.7, W, H, zoom1)} == {0.5}


def test_a_friend_leaning_in_does_not_steal_the_window_when_the_dj_is_lost():
    # the DJ's box is gone for 4 s while a friend stands close by: the window holds, then the DJ is back
    samples = [[dj(0.5)]] * 8 + [[friend(0.62)]] * 16 + [[friend(0.62), dj(0.5)]] * 16
    assert {x for _, x in follow_path(samples, RATE, 0.0, 9.0, 0.5, W, H, zoom1)} == {0.5}


def test_of_two_people_the_dj_s_size_the_one_at_the_dj_s_spot_is_taken_not_the_one_nearest_the_window():
    other = Box(x=0.72, w=0.2, h=0.6, conf=0.9)
    # the DJ (spot 0.3) walks to 0.45 and their box drops out for 4 s; when both show, the DJ is taken
    samples = [[dj(0.3)]] * 100 + [[dj(0.45)]] * 20 + [[]] * 16 + [[dj(0.3), other]] * 40
    path = follow_path(samples, RATE, 25.0, 40.0, 0.5, W, H, zoom1)
    assert path[0] == (25.0, 0.45) and path[-1][1] == pytest.approx(0.3)  # 0.72 is as near the window as 0.3 is far


def test_with_no_dj_at_the_start_the_window_waits_at_the_slider_and_takes_the_dj_when_seen():
    samples = [[friend(0.3)]] * 8 + [[friend(0.3), dj(0.6)]] * 60
    path = follow_path(samples, RATE, 0.0, 10.0, 0.4, W, H, zoom1)
    assert path[0] == (0.0, 0.4) and path[1] == (1.75, 0.4)  # held at the slider until the DJ shows at 2 s
    assert path[-1][1] == pytest.approx(0.6)


def test_the_dj_is_still_followed_when_they_walk_away_from_their_spot():
    walk = [[dj(min(0.9, 0.5 + 0.02 * i))] for i in range(40)]  # 0.5 -> 0.9: far from their spot
    samples = [[dj(0.5)]] * 200 + walk
    path = follow_path(samples, RATE, 50.0, 59.75, 0.5, W, H, zoom1)
    assert path[-1][1] == pytest.approx(clamp_x(0.9, W, H, 1.0))


def test_a_friend_right_beside_the_dj_is_not_tracked_in_their_place():
    # the DJ's box drops out while a friend's is within MATCH of it: the friend is not the tracked person,
    # so when the DJ shows again further over, the window goes to the DJ
    samples = [[dj(0.6)]] * 20 + [[friend(0.62)]] * 20 + [[dj(0.72), friend(0.62)]] * 40
    path = follow_path(samples, RATE, 0.0, 19.0, 0.4, W, H, zoom1)
    assert all(x == 0.6 for t, x in path if t < 10) and path[-1][1] == pytest.approx(0.72)


# ---- eased follow and head tracking ----

def test_the_follow_path_eases_in_and_out_with_no_jump_in_speed():
    samples = [one(0.3)] * 8 + [one(0.75)] * 72  # a jump of 0.45 at 2 s
    times, xs = _sim(samples, 0.0, 20.0, 0.3)
    v = [(xb - xa) / (tb - ta) for ta, tb, xa, xb in zip(times, times[1:], xs, xs[1:])]
    moving = [k for k, x in enumerate(v) if x != 0]
    assert moving and v[moving[0]] <= ACCEL * 0.25 + 1e-9  # starts slowly ...
    assert max(v) <= MAX_SPEED + 1e-9 and max(v) == pytest.approx(MAX_SPEED)  # ... reaches full speed ...
    for a, b in zip(v[moving[0]:moving[-1]], v[moving[0] + 1:moving[-1] + 1]):
        assert b - a <= ACCEL * 0.25 + 1e-9  # ... never speeds up faster than ACCEL
    tail = v[moving[-1] - 3:moving[-1] + 1]
    assert all(b <= a + 1e-12 for a, b in zip(tail, tail[1:]))  # and slows down into the stop
    assert xs[-1] == pytest.approx(0.75)


def test_the_window_follows_the_face_when_the_people_check_found_one():
    # the upper body's box is centred at 0.5, the face sits at 0.62 (leaning over the decks)
    b = Box(x=0.5, w=0.2, h=0.6, conf=0.9, fx=0.62, fy=0.3)
    path = follow_path([[b]] * 40, RATE, 0.0, 9.0, 0.5, W, H, zoom1)
    assert path[0][1] == pytest.approx(0.62) and path[-1][1] == pytest.approx(0.62)
    assert head_x(Box(x=0.4, w=0.2, h=0.6, conf=0.9)) == 0.4  # no face: the box's centre


def _sim(samples, t0, t1, start):
    from boothsync.clips_framing import _simulate
    return _simulate(samples, RATE, t0, t1, start, W, H, zoom1)


def test_faces_and_pose_heads_go_to_the_box_they_sit_in():
    from boothsync.edit.people import attach_heads

    dj_box = Box(x=0.5, w=0.3, h=0.6, conf=0.9, y=0.5)  # top at 0.2
    side = Box(x=0.85, w=0.1, h=0.3, conf=0.9, y=0.6)
    heads = [(0.9, 0.5), (0.55, 0.25), (0.45, 0.6)]  # the side person's, the DJ's face, a hand on the decks
    out = attach_heads([side, dj_box], heads)
    assert [(b.fx, b.fy) for b in out] == [(0.9, 0.5), (0.55, 0.25)]  # each box its own, the DJ's nearest the top
    assert attach_heads(out, [(0.5, 0.3)]) == out  # a box keeps the face it has (body pose only fills in)
    assert attach_heads([Box(x=0.2, w=0.1, h=0.3, conf=0.9)], [(0.6, 0.3)])[0].fx is None  # not inside: none


def test_default_framing_follows_a_dj_who_is_there():
    seen = [[Box(x=0.7, w=0.2, h=0.6, conf=0.9, fx=0.66)]] * 8 + [[]] * 2
    assert default_framing([seen], "dj_face") == Framing(mode="follow", x=0.66)
    # over every recording of the camera
    assert default_framing([[one(0.3)] * 10, [one(0.4)] * 11], "booth") == Framing(mode="follow", x=0.4)


def test_default_framing_holds_where_a_dj_seen_now_and_then_usually_is():
    assert default_framing([[one(0.7)] * 3 + [[]] * 7], "wide") == Framing(mode="fixed", x=0.7)


def test_default_framing_is_the_middle_with_no_dj_to_frame():
    middle = Framing(mode="fixed", x=0.5)
    assert default_framing([[one(0.7)] + [[]] * 99], "wide") == middle  # someone walked past
    assert default_framing([[]], "wide") == middle
    assert default_framing([[one(0.7)] * 10], "crowd") == middle
    assert default_framing([[one(0.7)] * 10], "decks") == middle


def test_follow_x_is_the_djs_head_or_the_slider():
    samples = [[Box(x=0.7, w=0.2, h=0.6, conf=0.9, fx=0.66), Box(x=0.2, w=0.05, h=0.2, conf=0.9)], []]
    assert follow_x(samples, RATE, 0.0, 0.5) == 0.66
    assert follow_x(samples, RATE, 0.25, 0.5) == 0.5
    assert follow_x(samples, RATE, 99.0, 0.5) == 0.5
