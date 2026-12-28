"""Vertical framing maths (clips_framing): the fit, the clamp, the offset and the follow path."""
from __future__ import annotations

import pytest

import json
from pathlib import Path

from boothsync.clips_framing import SAFE, clamp_x, default_framing, dj_of, fit, follow_path, follow_x, offset_px
from boothsync.edit.dj_track import Seen
from boothsync.edit.people import Box, PeopleAnalysis, attach_heads
from boothsync.project.models import Camera, DjPick, Framing, Project, Recording

W, H = 5312, 2988  # GoPro 5.3K 16:9
RATE = 4.0


HALF = 0.158203125  # half the window's width at zoom 1


def at(x: float | None) -> Seen | None:
    """The DJ with their head at x."""
    return None if x is None else Seen(x, 0.4, x, 0.6, 0.2, 0.6)


def track(xs) -> list[Seen | None]:
    return [at(x) for x in xs]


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


def x_at(path, t: float) -> float:
    for (ta, xa), (tb, xb) in zip(path, path[1:]):
        if t <= tb:
            return xa + (xb - xa) * (t - ta) / (tb - ta)
    return path[-1][1]


def speeds(path, step: float = 0.1) -> list[float]:
    n = int((path[-1][0] - path[0][0]) / step)
    xs = [x_at(path, path[0][0] + k * step) for k in range(n + 1)]
    return [(b - a) / step for a, b in zip(xs, xs[1:])]


def keeps_the_head(path, seen, zoom=zoom1, slack=0.002) -> bool:
    """The head within the middle SAFE of the window at every sample (or the window at the picture's edge)."""
    for i, s in enumerate(seen):
        t = i / RATE
        if s is None or not path[0][0] <= t <= path[-1][0]:
            continue
        half = HALF / zoom(t)
        near = clamp_x(s.hx, W, H, zoom(t))
        if abs(x_at(path, t) - near) > SAFE * half + slack:
            return False
    return True


def test_a_swaying_dj_gets_a_still_window_centred_on_them():
    path = follow_path(track(0.5 + (0.03 if i % 2 else -0.03) for i in range(40)), RATE, 1.0, 9.0, 0.2, W, H, zoom1)
    assert [t for t, _ in path] == [1.0, 9.0] and path[0][1] == path[1][1] == pytest.approx(0.5, abs=0.01)


def test_the_window_is_moving_before_the_dj_leaves_it_and_turns_nowhere():
    seen = track([0.3] * 24 + [0.3 + 0.05 * k for k in range(1, 9)] + [0.7] * 24)  # a walk of 0.4 in 2 s, from 6 s
    path = follow_path(seen, RATE, 0.0, 13.75, 0.5, W, H, zoom1)
    assert x_at(path, 6.0) > 0.31  # under way as they set off
    assert keeps_the_head(path, seen)
    v = speeds(path)
    assert min(v) >= -1e-6 and max(v) < 0.35  # one way, no faster than it has to be
    assert max(abs(b - a) for a, b in zip(v, v[1:])) / 0.1 < 0.6  # it speeds up and slows down
    assert x_at(path, 1.0) == pytest.approx(0.3, abs=0.01) and x_at(path, 13.0) == pytest.approx(0.7, abs=0.01)


def test_the_head_stays_in_even_when_that_needs_more_than_the_top_speed():
    seen = track([0.2] * 20 + [0.45, 0.7] + [0.8] * 20)
    path = follow_path(seen, RATE, 0.0, 10.25, 0.5, W, H, zoom1)
    assert keeps_the_head(path, seen, slack=0.03)  # between two steps the head may turn a corner
    assert max(speeds(path)) > 0.35


def test_a_dj_crossing_the_picture_stays_near_the_middle_of_the_window():
    # 0.45 of the picture in 1.75 s: the window keeps up instead of trailing them with half a head cut off
    xs = [0.25] * 16 + [round(0.25 + 0.45 * k / 7, 4) for k in range(1, 8)] + [0.7] * 16
    path = follow_path(track(xs), RATE, 0.0, 9.5, 0.5, W, H, zoom1)
    off = [abs(x_at(path, i / RATE) - x) for i, x in enumerate(xs)]
    assert max(off) < 0.36 * HALF
    v = [s for s in speeds(path) if abs(s) > 0.005]
    assert v and min(v) > 0  # one way, no turning back


def test_swaying_does_not_make_the_window_tighter():
    from boothsync.clips_framing import _rooms

    sway = [0.5 + (0.02 if k // 5 % 2 else -0.02) for k in range(60)]
    assert _rooms(sway, 0.1) == [1.0] * 60
    assert min(_rooms([0.2 + 0.02 * k for k in range(30)], 0.1)) == pytest.approx(0.3)
    assert _rooms([None, 0.2, None], 0.1) == [1.0] * 3


def test_a_dj_out_of_sight_is_glided_to_where_they_come_back():
    seen = track([0.3] * 20 + [None] * 16 + [0.7] * 20)
    path = follow_path(seen, RATE, 0.0, 13.75, 0.5, W, H, zoom1)
    assert keeps_the_head(path, seen)
    assert max(speeds(path)) < 0.2 and min(speeds(path)) >= -1e-6


def test_the_window_holds_where_the_dj_ducked_and_is_there_when_they_come_up():
    # down behind the decks at 3 s, up again further along at 11 s
    seen = track([0.3] * 12 + [None] * 32 + [0.62] * 16)
    path = follow_path(seen, RATE, 0.0, 14.75, 0.5, W, H, zoom1)
    assert all(x_at(path, t / 2) == pytest.approx(0.3, abs=0.01) for t in range(5, 15))  # no drift
    assert keeps_the_head(path, seen)
    assert max(speeds(path)) < 0.2 and min(speeds(path)) >= -1e-6


def test_a_dj_who_left_by_the_side_is_waited_for_there():
    # out to the right, away 10 s, back on the left: the window stays at that side, then goes to be there in time
    seen = track([0.5] * 8 + [0.65, 0.8, 0.93] + [None] * 40 + [0.3] * 12)
    path = follow_path(seen, RATE, 0.0, 15.5, 0.5, W, H, zoom1)
    side = 1.0 - HALF
    assert all(x_at(path, t / 2) == pytest.approx(side, abs=0.01) for t in range(7, 18))
    assert keeps_the_head(path, seen, slack=0.03)
    back = [(a, b) for a, b in zip(path, path[1:]) if a[0] >= 5.0]
    assert max(abs(b[1] - a[1]) / (b[0] - a[0]) for a, b in back) < 0.4  # going back, no hurry


def test_nobody_in_the_cut_holds_where_they_were_just_before_or_at_the_slider():
    assert {x for _, x in follow_path(track([0.6] * 8 + [None] * 40), RATE, 3.0, 9.0, 0.3, W, H, zoom1)} == {0.6}
    assert {x for _, x in follow_path(track([0.6] * 8 + [None] * 40), RATE, 6.0, 9.0, 0.3, W, H, zoom1)} == {0.3}
    assert {x for _, x in follow_path([], RATE, 0.0, 5.0, 0.0, W, H, zoom1)} == {HALF}


def test_the_window_stays_inside_the_picture_as_the_zoom_changes():
    def zoom(t: float) -> float:
        return 1.0 + 0.1 * t / 10

    seen = track(0.02 + 0.012 * i for i in range(80))
    path = follow_path(seen, RATE, 0.0, 10.0, 0.5, W, H, zoom)
    for k in range(101):
        x = x_at(path, k / 10)
        assert clamp_x(x, W, H, zoom(k / 10)) == pytest.approx(x, abs=0.001)
    assert keeps_the_head(path, seen, zoom)


def test_a_cut_shorter_than_a_sample():
    path = follow_path(track([0.4] * 8), RATE, 1.0, 1.02, 0.5, W, H, zoom1)
    assert path == [(1.0, 0.4), (1.02, 0.4)]


PATHS = Path(__file__).parents[2] / "ui" / "src" / "lib" / "framing.paths.json"


def test_the_apps_typescript_twin_is_checked_against_these_paths():
    """ui/src/lib/framing.test.ts runs the same file. After changing the maths on both sides, write the new
    paths into it."""
    cases = json.loads(PATHS.read_text())
    assert len(cases) >= 5
    for c in cases:
        a, b = c["zoom"]
        got = follow_path(track(c["heads"]), RATE, c["t0"], c["t1"], c["startX"], W, H, lambda t: a + b * t, tuple(c.get("frame", (1080, 1920))))
        assert [list(p) for p in got] == [pytest.approx(p) for p in c["path"]], c["name"]


def test_faces_and_pose_heads_go_to_the_box_they_sit_in():
    dj_box = Box(x=0.5, w=0.3, h=0.6, conf=0.9, y=0.5)  # top at 0.2
    side = Box(x=0.85, w=0.1, h=0.3, conf=0.9, y=0.6)
    heads = [(0.9, 0.5), (0.55, 0.25), (0.45, 0.6)]  # the side person's, the DJ's face, a hand on the decks
    out = attach_heads([side, dj_box], heads)
    assert [(b.fx, b.fy) for b in out] == [(0.9, 0.5), (0.55, 0.25)]  # each box its own, the DJ's nearest the top
    assert attach_heads(out, [(0.5, 0.3)]) == out  # a box keeps the face it has (body pose only fills in)
    assert attach_heads([Box(x=0.2, w=0.1, h=0.3, conf=0.9)], [(0.6, 0.3)])[0].fx is None  # not inside: none


def test_default_framing_follows_a_dj_who_is_there():
    assert default_framing([track([0.66] * 8 + [None] * 2)], "dj_face") == Framing(mode="follow", x=0.66)
    # over every recording of the camera
    assert default_framing([track([0.3] * 10), track([0.4] * 11)], "booth") == Framing(mode="follow", x=0.4)


def test_default_framing_holds_where_a_dj_seen_now_and_then_usually_is():
    assert default_framing([track([0.7] * 3 + [None] * 7)], "wide") == Framing(mode="fixed", x=0.7)


def test_default_framing_is_the_middle_with_no_dj_to_frame():
    middle = Framing(mode="fixed", x=0.5)
    assert default_framing([track([0.7] + [None] * 99)], "wide") == middle  # someone walked past
    assert default_framing([[]], "wide") == middle
    assert default_framing([track([0.7] * 10)], "crowd") == middle
    assert default_framing([track([0.7] * 10)], "decks") == middle


def test_follow_x_is_the_djs_head_or_the_slider():
    seen = track([0.6, 0.7, None])
    assert follow_x(seen, RATE, 0.0, 0.5) == 0.6
    assert follow_x(seen, RATE, 0.125, 0.5) == pytest.approx(0.65)
    assert follow_x(seen, RATE, 0.5, 0.5) == 0.5
    assert follow_x(seen, RATE, 99.0, 0.5) == 0.5


def test_dj_of_reads_the_cameras_role_and_this_recordings_picks():
    big, small = (Box(x=x, w=w, h=h, conf=0.9, y=0.6, fx=x, fy=0.4) for x, w, h in ((0.3, 0.2, 0.6), (0.7, 0.12, 0.4)))
    pa = PeopleAnalysis(rec_id="r1", proxy_mtime_ns=1, samples=[[big, small]] * 20)
    cam = Camera(id="c1", label="CAM", recordings=[Recording(id=r, files=[], media=[], duration_s=5.0) for r in ("r1", "r2")])
    p = Project(id="p", name="n", created_at="2026-01-01T00:00:00Z", cameras=[cam])
    assert dj_of(p, "r1", pa)[10].hx == 0.3
    p.vertical_framing["c1"] = Framing(mode="follow", dj=[DjPick(rec_id="r2", t=2.0, x=0.7, y=0.4)])
    assert dj_of(p, "r1", pa)[10].hx == 0.3  # a pick in another recording says nothing here
    p.vertical_framing["c1"].dj.append(DjPick(rec_id="r1", t=2.0, x=0.7, y=0.4))
    assert dj_of(p, "r1", pa)[10].hx == 0.7
    assert Framing().model_dump() == {"mode": "fixed", "x": 0.5}  # nothing stored until somebody picks
