"""Who the DJ is through a whole recording (edit/dj_track.py), on made-up detections."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from boothsync.edit.dj_track import _Boxes, _clicked, _same, dj_gaps, dj_track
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


def test_the_first_sample_of_someone_walking_in_is_put_on_its_own_time_too():
    # nobody was there before them, so it is their pace from here on that says where they were
    xs = heads(dj_track([[]] * 8 + [[dj(0.9 - 0.04 * i)] for i in range(12)] + [[dj(0.46)]] * 8, RATE, lag=0.125))
    assert xs[8] == pytest.approx(0.92, abs=1e-3)


def test_the_first_sample_is_never_put_outside_the_picture():
    xs = heads(dj_track([[]] * 8 + [[dj(0.99 - 0.06 * i)] for i in range(8)] + [[dj(0.57)]] * 8, RATE, lag=0.125))
    assert xs[8] <= 1.0


def test_the_gaps_between_two_sightings_of_the_dj():
    # missed for 1 s: from the last sample they are seen in to the next. One sample is left out, so is a long absence
    samples = [[dj(0.4)]] * 10 + [[]] * 4 + [[dj(0.5)]] * 10 + [[]] + [[dj(0.5)]] * 10 + [[]] * 40 + [[dj(0.5)]] * 10
    (a, b, s, e), = dj_gaps(samples, RATE)
    assert (a, b) == (9, 14) and s.hx == 0.4 and e.hx == 0.5
    assert dj_gaps([[]] * 5, RATE) == [] and dj_gaps([], RATE) == []


def test_a_friends_face_behind_the_dj_is_not_the_djs_head():
    # the DJ steps in front of a friend at 0.56 whose face shows beside them and is taken for theirs
    samples = [[dj(0.35)]] * 12 + [[friend(0.56, w=0.1), dj(0.65, fx=0.56)]] * 4 + [[friend(0.56, w=0.1), dj(0.65)]] * 12
    track = dj_track(samples, RATE)
    assert track[14].hx == pytest.approx(0.65, abs=0.01)


def walking_off(x: float, far: float) -> Box:
    """The DJ, `far` (0..1) of the way to the back of the room: half the size, higher up the picture."""
    return dj(x, w=0.2 - 0.12 * far, h=0.6 - 0.36 * far, y=0.6 - 0.15 * far, fy=0.4)


def test_the_dj_walking_to_the_back_of_the_room_is_still_followed():
    n = 24
    away = [[walking_off(0.45, i / n)] for i in range(n)] + [[walking_off(0.45, 1.0)]] * 12
    samples = [[dj(0.45)]] * 80 + away + away[::-1] + [[dj(0.45)]] * 80
    assert None not in heads(dj_track(samples, RATE, "dj_face"))


def test_a_dj_hurrying_out_by_the_side_is_followed_to_it_and_nobody_after():
    # out to the right in a second, cut narrower by the picture's side, while a friend comes in from there
    out = [[dj(x)] for x in (0.55, 0.66, 0.77)] + [[dj(0.88)], [dj(0.94, w=0.11, fx=0.95)]]
    after = [[friend(0.92 - 0.04 * i)] for i in range(18)]
    samples = [[dj(0.5)]] * 60 + out + after + [[]] * 20 + [[dj(0.5)]] * 60
    xs = heads(dj_track(samples, RATE, "dj_face"))
    assert xs[64] is not None and xs[64] > 0.85
    assert all(x is None for x in xs[67:84])
    assert xs[104] == pytest.approx(0.5, abs=0.01)


def test_a_dj_hurrying_in_from_the_side_is_followed_from_there():
    back = [[dj(0.05, w=0.1, fx=0.06), friend(0.8)], [dj(0.14), friend(0.8)], [dj(0.26), friend(0.8)], [dj(0.38), friend(0.8)]]
    samples = [[dj(0.5), friend(0.8)]] * 60 + [[friend(0.8)]] * 40 + back + [[dj(0.5), friend(0.8)]] * 60
    xs = heads(dj_track(samples, RATE, "dj_face"))
    assert all(x is None for x in xs[62:98])
    assert xs[100] is not None and xs[100] < 0.2


def test_the_same_person_keeps_one_number_and_two_who_cant_be_told_apart_get_new_ones():
    ids = _same([_Boxes(s) for s in [[dj(0.3), friend(0.7)], [friend(0.71), dj(0.32)], [], [dj(0.34)]]], RATE)
    assert ids[0] == [0, 1] and ids[1] == [1, 0] and ids[3] == [0]
    ids = _same([_Boxes(s) for s in [[dj(0.5)], [dj(0.46), dj(0.54)]]], RATE)
    assert 0 not in ids[1]


FRAMES = Path(__file__).parents[2] / "ui" / "src" / "lib" / "pickDj.frames.json"


def test_clicks_on_two_people_who_overlap():
    """21 real moments, with where someone would click on each of two people (read off the picture by eye). The app
    asks which one it was where these can't be told well apart: ui/src/lib/pickDj.test.ts holds the same file."""
    right = total = 0
    for frame in json.loads(FRAMES.read_text()):
        boxes = _Boxes([Box(x=x, y=y, w=w, h=h, fx=fx, fy=fy, conf=1.0) for x, y, w, h, fx, fy in frame["people"]])
        for c in frame["clicks"]:
            k, _ = _clicked(boxes, *c["at"])
            assert k == c["engine"], (frame["name"], c)
            right += k == c["person"]
            total += 1
    assert total == 77 and right >= 72


def test_a_click_on_the_djs_shoulder_is_not_the_friend_behind_it():
    there = [dj(0.45, w=0.26), friend(0.56, fx=0.56)]
    for at, x in (((0.52, 0.52), 0.45), ((0.56, 0.34), 0.56)):
        assert dj_track([there] * 40, RATE, pins=[(5.0, *at)])[20].x == pytest.approx(x, abs=0.01)


def test_a_click_on_someone_missed_in_that_very_sample_is_them():
    # the friend behind the DJ is found in every sample but the one clicked
    samples = [[dj(0.45), friend(0.6)]] * 20 + [[dj(0.45)]] + [[dj(0.45), friend(0.6)]] * 20
    xs = heads(dj_track(samples, RATE, pins=[(5.0, 0.6, 0.35)]))
    assert set(xs) == {0.6}


def test_who_was_followed_before_a_pick_is_not_mixed_into_the_person_picked():
    samples = [[dj(0.3)]] * 40 + [[dj(0.3), friend(0.6)]] * 40
    got = dj_track(samples, RATE, pins=[(10.0, 0.6, 0.35)], lag=0.11)
    assert got[40].hx == pytest.approx(0.6)


def neighbour(x: float, **over) -> Box:
    """Someone nearly as big as the DJ, who would do for the DJ with nobody else in the picture."""
    return dj(x, **{"w": 0.15, "h": 0.5, "y": 0.62, "fy": 0.42, **over})


@pytest.mark.parametrize("role", ["booth", "dj_face", "wide"])
def test_someone_who_stood_beside_the_dj_is_not_followed_once_the_dj_ducks(role):
    # a neighbour comes to stand at the edge, a second later the DJ ducks below the decks for 6 s
    there = [dj(0.45), neighbour(0.9)]
    samples = [[dj(0.45)]] * 80 + [there] * 4 + [[neighbour(0.9)]] * 24 + [there] * 80
    xs = heads(dj_track(samples, RATE, role))
    assert {x for x in xs if x is not None} == {0.45}
    assert xs[95] is None and xs[112] == 0.45  # nobody rather than the neighbour, and the DJ again when back up


def test_the_neighbour_lost_for_a_moment_during_the_duck_is_still_the_neighbour():
    samples = [[dj(0.45)]] * 80 + [[dj(0.45), neighbour(0.9)]] * 8 + [[neighbour(0.9)]] * 4 + [[]] * 4 \
        + [[neighbour(0.92, h=0.55)]] * 20 + [[dj(0.45), neighbour(0.92, h=0.55)]] * 80
    assert {x for x in heads(dj_track(samples, RATE, "booth")) if x is not None} == {0.45}


def test_the_dj_coming_back_where_a_bystander_was_just_lost_is_the_dj():
    # the DJ goes out on the right; a friend on the left is lost as the DJ comes back in front of them
    out = [[dj(0.45 + 0.05 * k), friend(0.2)] for k in range(1, 10)]
    samples = [[dj(0.45), friend(0.2)]] * 80 + out + [[friend(0.2)]] * 20 + [[dj(0.22)]] * 80
    xs = heads(dj_track(samples, RATE, "booth"))
    assert xs[100] is None
    assert set(xs[112:]) == {0.22}


def test_the_neighbour_can_still_be_picked():
    samples = [[dj(0.45), neighbour(0.9)]] * 40 + [[neighbour(0.9)]] * 24 + [[dj(0.45), neighbour(0.9)]] * 40
    assert set(heads(dj_track(samples, RATE, "booth", [(5.0, 0.9, 0.6)]))) == {0.9}


# -- what the body poses know, and people who come up while the DJ is out of sight


def pose(x: float, **over) -> Box:
    return dj(x, **{"conf": 0.8, **over})


def test_a_dj_only_the_poses_find_is_followed_through_a_lean():
    # the detector loses them for 1.25 s, leaning to 0.2 and back; a man behind them is found all the while
    lean = [0.38, 0.25, 0.2, 0.25, 0.38]
    behind = friend(0.62)
    samples = [[dj(0.5), behind]] * 20 + [[behind]] * 5 + [[dj(0.5), behind]] * 20
    poses = [[pose(0.5)]] * 20 + [[pose(x), friend(0.62)] for x in lean] + [[pose(0.5)]] * 20
    assert min(heads(dj_track(samples, RATE))) == pytest.approx(0.5)
    xs = heads(dj_track(samples, RATE, poses=poses))
    assert xs[22] < 0.27 and None not in xs
    assert xs[:18] == [0.5] * 18 and xs[28:] == [0.5] * 17


def test_a_pose_too_far_to_be_the_dj_is_not_taken_for_them():
    samples = [[dj(0.3)]] * 20 + [[]] * 3 + [[dj(0.3)]] * 20
    poses = [[]] * 20 + [[pose(0.8)]] * 3 + [[]] * 20
    assert set(heads(dj_track(samples, RATE, poses=poses))) == {0.3}


def test_a_pose_alone_never_becomes_the_dj():
    samples = [[dj(0.3)]] * 20 + [[]] * 40
    poses = [[]] * 20 + [[pose(0.7)]] * 40
    assert set(heads(dj_track(samples, RATE, poses=poses))[22:]) == {None}


def test_the_head_on_the_djs_own_shoulders_wins_over_the_face_behind_them():
    # the box's head was the face of the man behind; the pose as big as the box says where the DJ's is
    samples = [[dj(0.4, fx=0.48, fy=0.35)]] * 20
    assert set(heads(dj_track(samples, RATE, poses=[[pose(0.4, fx=0.33, fy=0.45)]] * 20))) == {0.33}


def test_a_small_pose_found_in_the_djs_box_does_not_take_their_head_away():
    # side on, the DJ's pose is much narrower than their box: it says nothing new, and must not count as a second person
    samples = [[dj(0.35, w=0.45, h=0.9, fx=0.49)]] * 30
    poses = [[pose(0.46, w=0.2, h=0.6)]] * 30
    assert set(heads(dj_track(samples, RATE, poses=poses))) == {0.49}


def test_someone_who_comes_up_while_the_dj_is_down_is_not_followed():
    # never seen beside the DJ: they step in right after the DJ ducks and are gone when the DJ is back
    guest = dj(0.75, w=0.17, h=0.5, fy=0.35)
    samples = [[dj(0.4)]] * 40 + [[guest]] * 16 + [[dj(0.4)]] * 40
    assert {x for x in heads(dj_track(samples, RATE, "booth")) if x is not None} == {0.4}


def test_the_dj_moving_over_and_staying_is_still_followed():
    samples = [[dj(0.4)]] * 40 + [[]] * 6 + [[dj(0.75, w=0.17, h=0.5)]] * 60 + [[]] * 6 + [[dj(0.4)]] * 40
    assert heads(dj_track(samples, RATE))[70] == pytest.approx(0.75)


def test_a_click_on_the_head_the_app_shows_is_that_person_whatever_the_poses_say():
    # the poses put the DJ's head where the friend's is shown; the click is on the friend's, to the point
    samples = [[dj(0.4, fx=0.40), friend(0.47, fx=0.47, fy=0.4)]] * 40
    poses = [[pose(0.4, fx=0.47, fy=0.4)]] * 40
    got = dj_track(samples, RATE, pins=[(5.0, 0.47, 0.4)], poses=poses)
    assert got[20].w == pytest.approx(0.12)


def test_a_picked_person_is_not_swapped_for_the_dj_where_they_are_missed():
    samples = [[dj(0.4), friend(0.6)]] * 20 + [[dj(0.5)]] * 3 + [[dj(0.4), friend(0.6)]] * 20
    got = dj_track(samples, RATE, pins=[(2.0, 0.6, 0.35)], poses=[[]] * 43)
    assert min(heads(got)) == pytest.approx(0.6, abs=0.01)
