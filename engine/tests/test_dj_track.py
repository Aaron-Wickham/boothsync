"""Who the DJ is through a whole recording (edit/dj_track.py), on made-up detections."""
from __future__ import annotations

import pytest

from boothsync.edit.dj_track import dj_track
from boothsync.edit.people import Box

RATE = 4.0


def dj(x: float, **over) -> Box:
    return Box(**{"x": x, "w": 0.2, "h": 0.6, "conf": 0.9, "y": 0.6, "fx": x, "fy": 0.4, **over})


def friend(x: float, **over) -> Box:
    return dj(x, **{"w": 0.12, "h": 0.4, "y": 0.5, "fy": 0.35, **over})


def heads(track) -> list[float | None]:
    return [None if s is None else s.hx for s in track]


def test_two_people_crossing_keep_their_identity():
    # the DJ walks 0.3 -> 0.7 over 10 s while a friend walks the other way through them
    n = 40
    samples = [[friend(0.7 - 0.4 * i / n), dj(0.3 + 0.4 * i / n)] for i in range(n + 1)]
    for i, x in enumerate(heads(dj_track(samples, RATE))):
        assert x == pytest.approx(0.3 + 0.4 * i / n, abs=0.02)


def test_a_dj_who_leaves_and_comes_back_is_not_replaced_by_the_friend_who_stays():
    there = [[friend(0.85), dj(0.45)]]
    samples = there * 60 + [[friend(0.85)]] * 40 + there * 60
    xs = heads(dj_track(samples, RATE, "dj_face"))
    assert xs[50] == pytest.approx(0.45)
    assert all(x is None for x in xs[62:98])
    assert xs[110] == pytest.approx(0.45)


def test_a_bystander_who_comes_nearer_the_camera_than_the_dj():
    # for 5 s someone bigger than the DJ stands at the side: the DJ, who never left, stays the one followed
    samples = [[dj(0.4)]] * 80 + [[dj(0.4), dj(0.85, w=0.3, h=0.8)]] * 20 + [[dj(0.4)]] * 80
    assert set(heads(dj_track(samples, RATE, "booth"))) == {0.4}


def test_missing_detections_are_bridged_straight():
    samples = [[dj(0.4)] for _ in range(20)] + [[] for _ in range(4)] + [[dj(0.5)] for _ in range(20)]
    xs = heads(dj_track(samples, RATE))
    assert None not in xs
    assert xs[21] == pytest.approx(0.44, abs=0.01)
    assert xs == sorted(xs)


def test_a_friend_seen_while_the_dj_is_missed_for_a_second_is_not_taken():
    samples = [[dj(0.4), friend(0.6)]] * 40 + [[friend(0.6)]] * 4 + [[dj(0.4), friend(0.6)]] * 40
    assert max(heads(dj_track(samples, RATE))) == pytest.approx(0.4, abs=0.01)


def test_a_long_absence_is_not_seen():
    xs = heads(dj_track([[dj(0.4)]] * 20 + [[]] * 20 + [[dj(0.5)]] * 20, RATE))
    assert all(x is None for x in xs[20:40]) and xs[19] is not None and xs[40] is not None


def test_a_friends_face_inside_the_djs_box_is_not_the_djs_head():
    samples = [[dj(0.4)]] * 10 + [[dj(0.4, fx=0.49)]] * 3 + [[dj(0.4)]] * 10
    assert max(heads(dj_track(samples, RATE))) == pytest.approx(0.4, abs=0.01)


def test_a_pick_follows_that_person_even_when_they_are_smaller():
    samples = [[dj(0.3), friend(0.7 + 0.001 * i)] for i in range(80)]
    assert dj_track(samples, RATE)[40].hx == pytest.approx(0.3)
    xs = heads(dj_track(samples, RATE, pins=[(10.0, 0.74, 0.35)]))
    assert xs[0] == pytest.approx(0.7, abs=0.01) and xs[79] == pytest.approx(0.779, abs=0.01)


def test_each_pick_holds_where_it_was_made():
    # two people alike meet in the middle and turn back: only the picks say who goes on
    near = [abs(i - 40) / 200 for i in range(81)]
    samples = [[dj(0.5 - d), dj(0.5 + d)] for d in near]
    track = dj_track(samples, RATE, pins=[(2.0, 0.34, 0.4), (18.0, 0.66, 0.4)])
    assert track[8].hx == pytest.approx(0.34, abs=0.01) and track[72].hx == pytest.approx(0.66, abs=0.01)
    other = dj_track(samples, RATE, pins=[(2.0, 0.34, 0.4), (18.0, 0.34, 0.4)])
    assert other[8].hx == pytest.approx(0.34, abs=0.01) and other[72].hx == pytest.approx(0.34, abs=0.01)


def test_the_person_picked_is_the_one_followed_at_the_click_and_around_it():
    # someone the detector is surer of stands across the room, and the one picked was away for a while before:
    # the path came from the other one, and its bridge swept over the picture right where the click was
    a, b = friend(0.33, conf=0.95), friend(0.88, conf=0.7)
    samples = [[a]] * 60 + [[a, b]] * 26
    xs = heads(dj_track(samples, RATE, pins=[(18.0, 0.88, 0.35)]))
    assert all(x == pytest.approx(0.88, abs=0.01) for x in xs[62:84]), xs[56:88]


def test_a_pick_where_nobody_was_found_makes_someone_there():
    track = dj_track([[dj(0.3)]] * 40 + [[]] * 40, RATE, pins=[(15.0, 0.6, 0.4)])
    assert track[60].hx == pytest.approx(0.6)
    assert dj_track([[]] * 8, RATE, pins=[(1.0, 0.6, None)])[4].hx == pytest.approx(0.6)


def test_nobody_nothing_and_unsure_boxes():
    assert dj_track([], RATE) == []
    assert dj_track([], RATE, pins=[(1.0, 0.5, 0.5)]) == []
    assert dj_track([[]] * 3, RATE) == [None] * 3
    assert dj_track([[dj(0.5, conf=0.3)]] * 3, RATE) == [None] * 3


def test_late_samples_are_put_on_their_own_time():
    # walking 0.04 a sample, each seen 0.125 s (half a sample) late
    xs = heads(dj_track([[dj(0.2 + 0.02 * i)] for i in range(20)], RATE, lag=0.125))
    assert xs[10] == pytest.approx(0.2 + 0.02 * 9.5, abs=1e-3)


def test_a_friends_face_behind_the_dj_is_not_the_djs_head():
    # the DJ steps in front of a friend at 0.56 whose face shows beside them and is taken for theirs
    samples = [[dj(0.35)]] * 12 + [[friend(0.56, w=0.1), dj(0.65, fx=0.56)]] * 4 + [[friend(0.56, w=0.1), dj(0.65)]] * 12
    track = dj_track(samples, RATE)
    assert track[14].hx == pytest.approx(0.65, abs=0.01)
