"""Cut features: half-rate phrase rhythm, punch-ins, hero drop openers, strobe, pace from energy,
content-aware picks and role rules (setcut.edit.generate), behaviour on the synthetic set."""
from __future__ import annotations

import collections

import numpy as np
import pytest
from test_edit_cadence import P
from test_edit_cut_variety import A, KIND, SPAN, THREE, TWO, beats, free_drop_shots, run, start_beat
from test_edit_generate import FULL, check_valid, no_repeats, rig

from setcut.analysis.features import BarFeatures
from setcut.edit import video as video_mod
from setcut.edit.cadence import candidates
from setcut.edit.generate import CROWD_MOVE, PUNCH_MAX, PUNCH_MIN, WIDE_AFTER, generate
from setcut.edit.video import VideoAnalysis
from setcut.project.models import EditSettings

DROPS = [d.t for d in A.drops]


def drop_shots(e):
    """Shots wholly inside a drop part."""
    return [s for s in e.shots if KIND.get(s.part_id) == "drop" and start_beat(s) + beats(s) <= SPAN[s.part_id][1]]


# ------------------------------------------------------------------ 0: phrase-aware lengths with half-rate shots


@pytest.mark.parametrize("cams,plan", [(TWO, "even"), (THREE, "even"), (THREE, "club")], ids=["2-even", "3-even", "3-club"])
def test_drop_shots_average_their_rate_with_half_one_and_two_rate_lengths(cams, plan):
    means = []
    for seed in (1, 2, 3, 4):
        e = run(cams, seed, plan=plan)
        lens = [beats(s) for s in drop_shots(e)]
        assert min(lens) >= 2 and set(lens) <= {4, 8, 16}
        means.append(np.mean(lens))
    assert np.mean(means) == pytest.approx(8, rel=0.15), means  # within 15 % of the drop's rate


def test_every_8_bar_phrase_line_of_a_drop_is_a_cut():
    for seed in (1, 2, 3):
        e = run(THREE, seed, plan="even")
        starts = {start_beat(s) for s in e.shots}
        for pid, kind in KIND.items():
            if kind != "drop":
                continue
            lo, hi = SPAN[pid]
            assert set(range(lo, hi, 32)) <= starts, (seed, pid)  # the drop is the anchor: 0, 32, 64, 96


def test_half_rate_cuts_land_on_half_rate_candidates_never_under_two_beats():
    s = EditSettings(plan="even")
    halves = {round(c.t, 9) for c in candidates(A, s, halves=True) if c.half}
    full = {round(c.t, 9) for c in candidates(A, s)}
    assert halves and not halves & full
    assert all(c.rate // 2 >= 2 for c in candidates(A, s, halves=True) if c.half)
    e = run(THREE, 2, plan="even")
    used = {round(x.start, 9) for x in e.shots} & halves
    assert used  # half-rate shots are really cut


# ------------------------------------------------------------------ 1: punch-ins


def test_punch_ins_default_to_some_with_two_cameras_and_off_with_three():
    two = run(TWO, 3, plan="even")
    three = run(THREE, 3, plan="even")
    punched = [s for s in two.shots if s.punch is not None]
    assert punched and not [s for s in three.shots if s.punch is not None]
    for s in punched:
        prev = two.shots[two.shots.index(s) - 1]
        assert prev.camera_id == s.camera_id and prev.punch is None and prev.end == s.start  # same camera, tighter
        assert PUNCH_MIN <= s.punch <= PUNCH_MAX
    assert no_repeats(two.shots)
    lots = run(TWO, 3, plan="even", punch_ins="lots")
    assert sum(s.punch is not None for s in lots.shots) > len(punched)
    assert not [s for s in run(TWO, 3, plan="even", punch_ins="off").shots if s.punch is not None]
    assert [s for s in run(THREE, 3, plan="even", punch_ins="some").shots if s.punch is not None]


def test_punch_ins_keep_every_cut_on_a_candidate_and_no_three_equal_lengths():
    s = EditSettings(plan="even", punch_ins="lots")
    allowed = {round(c.t, 9) for c in candidates(A, s, halves=True)} | {0.0}
    for seed in (1, 2):
        e = run(TWO, seed, plan="even", punch_ins="lots")
        check_valid(e, A.duration_s)
        assert {round(x.start, 9) for x in e.shots} <= allowed
        for r in free_drop_shots(e):
            for x, y, z in zip(r, r[1:], r[2:]):
                assert not beats(x) == beats(y) == beats(z)


# ------------------------------------------------------------------ 2: hero drop openers


def test_drop_openers_hold_one_or_two_bars_and_never_repeat_running():
    for seed in (1, 2, 3, 4):
        e = run(THREE, seed, plan="even")
        opens = [s for s in e.shots if s.cut == "drop"]
        assert opens and all(beats(s) in (4, 8) for s in opens)
        song = lambda s: int(s.start // (640 * P))  # noqa: E731
        for x, y in zip(opens, opens[1:]):
            if song(x) == song(y):
                assert x.camera_id != y.camera_id


def test_the_drop_opener_prefers_the_camera_with_the_dj_in_frame():
    tracks, recs = rig(A, [("A", "wide", FULL), ("B", "other", FULL), ("C", "other", FULL)])
    for tr in tracks:  # the people check saw the DJ on B only
        tr.present = np.full(len(tr.beat_times), 1.0 if tr.camera_id == "B" else 0.0)
    got = collections.Counter()
    for seed in range(1, 9):
        e = generate(A, tracks, recs, EditSettings(plan="even"), seed, A.duration_s)
        got.update(s.camera_id for s in e.shots if s.cut == "drop")
    assert got["B"] > got["A"] and got["B"] > got["C"], got
    off = collections.Counter()
    for seed in range(1, 9):
        e = generate(A, tracks, recs, EditSettings(plan="even", hero_drops=False), seed, A.duration_s)
        off.update(s.camera_id for s in e.shots if s.cut == "drop")
    assert got["B"] > off["B"]


# ------------------------------------------------------------------ 3: build-up strobe


def test_strobe_flips_two_cameras_on_every_beat_of_the_bar_before_each_drop():
    assert not _strobed(run(THREE, 4, plan="even"))  # off by default
    for cams in (TWO, THREE):
        e = run(cams, 4, plan="even", strobe=True)
        check_valid(e, A.duration_s)
        assert no_repeats(e.shots)
        assert len(_strobed(e)) == len(DROPS)
        for d in DROPS:
            bar = [s for s in e.shots if d - 4 * P - 1e-6 <= s.start < d - 1e-6]
            assert len(bar) >= 3 and all(beats(s) in (1, 2) for s in bar)
            assert len({s.camera_id for s in bar}) == 2  # two cameras, taking turns
            assert all(x.camera_id != y.camera_id for x, y in zip(bar, bar[1:]))


def _strobed(e):
    return [d for d in DROPS if sum(1 for s in e.shots if d - 4 * P - 1e-6 <= s.start < d - 1e-6 and beats(s) == 1) >= 2]


# ------------------------------------------------------------------ 4: pace from energy


def _bars(hot_second_half: bool):
    """One bar per 4 beats; in every drop the second half's bars are busier than the first's."""
    out = []
    for b in range(len(A.grid.beats) // 4):
        t0 = b * 4 * P
        pid = next((p for p, (lo, hi) in SPAN.items() if lo <= b * 4 < hi), None)
        lo, hi = SPAN.get(pid, (0, 1))
        hot = hot_second_half and KIND.get(pid) == "drop" and b * 4 >= (lo + hi) / 2
        e = 0.9 if hot else 0.4
        out.append(BarFeatures(bar=b + 1, start=t0, end=t0 + 4 * P, kick=e, bass=0.5, low=0.5, riser=0.0,
                               vocal=0.0, loudness=e))
    return out


def test_busier_bars_of_a_drop_get_shorter_shots():
    tracks, recs = rig(A, THREE)
    bars = _bars(True)

    def halves(settings):
        first, second = [], []
        for seed in (1, 2, 3, 4):
            e = generate(A, tracks, recs, settings, seed, A.duration_s, bars=bars)
            for s in drop_shots(e):
                lo, hi = SPAN[s.part_id]
                (second if start_beat(s) >= (lo + hi) / 2 else first).append(beats(s))
        return np.mean(first), np.mean(second)

    calm, busy = halves(EditSettings(plan="even"))
    assert busy < calm - 1.0, (calm, busy)
    calm0, busy0 = halves(EditSettings(plan="even", pace_from_energy=False))
    assert abs(busy0 - calm0) < abs(busy - calm)


# ------------------------------------------------------------------ 5: content-aware picks


def _va(rid, n, *, motion=0.02, sharp=None, exposure=None):
    return VideoAnalysis(rec_id=rid, proxy_mtime_ns=1, usable=[True] * n, motion=[motion] * n, shake=[0.5] * n,
                         sharp=sharp, exposure=exposure)


def test_a_soft_badly_exposed_stretch_is_less_alive():
    n = int(A.duration_s * 2) + 4
    good = _va("A-r", n, sharp=[0.9] * n, exposure=[0.95] * n)
    half = n // 2
    bad = _va("A-r", n, sharp=[0.9] * half + [0.2] * (n - half), exposure=[0.95] * half + [0.3] * (n - half))
    t_good, _ = rig(A, [("A", "wide", FULL)], {"A-r": good})
    t_bad, _ = rig(A, [("A", "wide", FULL)], {"A-r": bad})
    late = slice(len(A.grid.beats) * 3 // 4, None)
    assert t_bad[0].alive[late].mean() < t_good[0].alive[late].mean() - 0.1
    # an analysis made before the scores existed reads as before
    old, _ = rig(A, [("A", "wide", FULL)], {"A-r": _va("A-r", n)})
    assert old[0].alive.mean() == pytest.approx(t_good[0].alive.mean(), rel=0.3)


def test_the_footage_check_scores_focus_and_exposure():
    rng = np.random.default_rng(1)
    sharp = rng.random((video_mod.H, video_mod.W)).astype(np.float32)
    k = np.ones(5) / 5
    soft = np.apply_along_axis(lambda r: np.convolve(r, k, "same"), 1, sharp)
    soft = np.apply_along_axis(lambda c: np.convolve(c, k, "same"), 0, soft).astype(np.float32)
    assert video_mod._sharp(sharp) > 2 * video_mod._sharp(soft)
    mid = np.full((video_mod.H, video_mod.W), 0.45, np.float32)
    blown = np.full((video_mod.H, video_mod.W), 0.99, np.float32)
    assert video_mod._exposure(mid) > 0.9 > 0.2 > video_mod._exposure(blown)


# ------------------------------------------------------------------ 6: role rules


def test_a_still_crowd_is_not_cut_to_a_moving_one_is():
    n = int(A.duration_s * 2) + 4
    ramp = np.linspace(0.0, 0.1, n).tolist()  # the crowd camera's movement grows through the set
    videos = {"A-r": _va("A-r", n, motion=0.05), "B-r": _va("B-r", n), "C-r": _va("C-r", n, motion=0.05)}
    videos["B-r"] = VideoAnalysis(rec_id="B-r", proxy_mtime_ns=1, usable=[True] * n, motion=ramp, shake=[0.5] * n)
    tracks, recs = rig(A, THREE, videos)
    crowd = next(t for t in tracks if t.role == "crowd")
    still = crowd.movement < CROWD_MOVE
    e = generate(A, tracks, recs, EditSettings(plan="even"), 2, A.duration_s)
    on = [s for s in e.shots if s.camera_id == "B"]
    bt = crowd.beat_times
    in_still = [s for s in on if still[min(int(np.searchsorted(bt, s.start)), len(bt) - 1)]]
    assert on and len(in_still) < 0.2 * len(on)
    off = generate(A, tracks, recs, EditSettings(plan="even", role_rules=False), 2, A.duration_s)
    assert sum(1 for s in off.shots if s.camera_id == "B" and still[min(int(np.searchsorted(bt, s.start)), len(bt) - 1)]) \
        > 2 * len(in_still)


def test_crowd_shots_are_never_long_and_a_wide_comes_back():
    for seed in (1, 2, 3):
        e = run(THREE, seed, plan="even")
        for s in e.shots:
            if s.camera_id == "B" and KIND.get(s.part_id) == "drop" and not s.flags:
                assert beats(s) <= 8, (seed, s.start)  # never a two-rate shot in a drop
        run_len = best = 0
        for s in e.shots:
            run_len = 0 if s.camera_id == "C" else run_len + 1
            best = max(best, run_len)
        assert best <= WIDE_AFTER + 3


# ------------------------------------------------------------------ determinism


def test_the_same_seed_gives_the_same_edit_with_every_feature_on():
    kw = dict(plan="club", strobe=True, punch_ins="lots")
    tracks, recs = rig(A, THREE)
    bars = _bars(True)
    e1 = generate(A, tracks, recs, EditSettings(**kw), 9, A.duration_s, bars=bars)
    e2 = generate(A, tracks, recs, EditSettings(**kw), 9, A.duration_s, bars=bars)
    assert e1.shots == e2.shots
