"""The shape of the automatic cut: a pace per kind of section, lengths that vary on the bars but keep
their average, no ping-pong between two cameras, a build that lands on its drop (pure)."""
from __future__ import annotations

import numpy as np
import pytest
from test_edit_cadence import P, make
from test_edit_cut_variety import A, KIND, SPAN, THREE, TWO, beats, run, start_beat
from test_edit_generate import FULL, no_repeats, rig, shares

from boothsync.edit.generate import generate
from boothsync.edit.video import VideoAnalysis
from boothsync.project.models import EditSettings, KindOverride, PartOverride, SongOverride

SEEDS = (1, 2, 3, 4)


def inside(e, kind):
    """The shots that start and end inside one section of `kind`, after its first."""
    return [s for s in e.shots if KIND.get(s.part_id) == kind and s.cut != "drop"
            and start_beat(s) >= SPAN[s.part_id][0] and start_beat(s) + beats(s) <= SPAN[s.part_id][1]]


def mean_length(kind, seeds=SEEDS, cams=THREE, **settings):
    """Beats per shot over whole sections of `kind`: the section's beats over the cuts in it."""
    n = total = 0
    for seed in seeds:
        e = run(cams, seed, **settings)
        starts = [start_beat(s) for s in e.shots]
        for pid, k in KIND.items():
            if k == kind:
                lo, hi = SPAN[pid]
                total += hi - lo
                n += sum(1 for b in starts if lo <= b < hi)
    return total / n


def ping_pong(seq):
    """The longest run of shots that only swaps two cameras (A B A = 3)."""
    best = n = min(len(seq), 2)
    for i in range(2, len(seq)):
        n = n + 1 if seq[i] == seq[i - 2] else 2
        best = max(best, n)
    return best


# ------------------------------------------------------------------ a pace per kind of section


def test_a_drop_cuts_faster_than_a_groove_and_a_groove_faster_than_a_breakdown():
    m = {k: mean_length(k, plan="club") for k in ("intro", "groove", "breakdown", "drop", "outro")}
    assert m["drop"] == pytest.approx(4, rel=0.15), m
    assert m["groove"] == pytest.approx(8, rel=0.15), m
    for calm in ("breakdown", "outro"):
        assert m[calm] == pytest.approx(16, rel=0.2), m
    fast = {k: mean_length(k, plan="club", energy=2) for k in ("groove", "breakdown", "drop")}
    slow = {k: mean_length(k, plan="club", energy=0.5) for k in ("groove", "breakdown", "drop")}
    assert all(fast[k] < m[k] < slow[k] for k in fast), (fast, m, slow)  # Energy still scales every kind
    assert fast["drop"] < fast["groove"] < fast["breakdown"] and slow["drop"] < slow["groove"] < slow["breakdown"]


# ------------------------------------------------------------------ the average is the setting


@pytest.mark.parametrize("rate", [2, 4, 8, 16])
@pytest.mark.parametrize("level", ["section", "kind", "song"])
def test_a_rate_the_user_set_is_the_average(level, rate):
    if level == "section":  # every drop, one by one
        kw = dict(part_overrides=[PartOverride(t=(lo + 1) * P, rate=rate) for pid, (lo, _) in SPAN.items() if KIND[pid] == "drop"])
    elif level == "kind":
        kw = dict(kind_overrides={"drop": KindOverride(rate=rate)})
    else:
        kw = dict(song_overrides=[SongOverride(t=(640 * i + 1) * P, rate=rate) for i in range(6)])
    assert mean_length("drop", plan="even", **kw) == pytest.approx(rate, rel=0.12)


# ------------------------------------------------------------------ lengths


def test_lengths_inside_a_section_vary_and_no_one_length_takes_over():
    for seed in SEEDS:
        lens = [beats(s) for s in inside(run(THREE, seed, plan="even", kind_overrides={"drop": KindOverride(rate=8)}), "drop")]
        n = {x: lens.count(x) / len(lens) for x in set(lens)}
        assert set(n) == {4, 8, 12, 16} and min(n.values()) >= 0.05 and max(n.values()) <= 0.45, n


def test_cuts_favour_the_start_of_a_bar_and_of_four_bars():
    # at 4 beats a shot of 2 or 6 leaves the bar: used, but most cuts are on a bar's start
    on = []
    line = {True: 0, False: 0}
    for seed in SEEDS:
        shots = inside(run(THREE, seed, plan="even"), "drop")
        on += [start_beat(s) % 4 == 0 for s in shots]
        for s in shots:
            if start_beat(s) % 4 == 0 and start_beat(s) % 32:  # (every 8 bars is always a cut)
                line[start_beat(s) % 16 == 0] += 1
    assert 0.7 <= np.mean(on) < 1.0
    # one bar start in seven is a four-bar line there: it takes more than its share of the cuts
    assert line[True] / (line[True] + line[False]) > 1.15 / 7, line


# ------------------------------------------------------------------ no ping-pong


@pytest.mark.parametrize("plan", ["even", "club"])
def test_three_cameras_swap_two_at_most_once_and_are_no_rotation(plan):
    # (role rules off: they keep the crowd off long shots, which can leave only two cameras to cut between)
    returns = []
    for seed in SEEDS:
        e = run(THREE, seed, plan=plan, role_rules=False)
        assert no_repeats(e.shots)
        runs, cur = [], []
        for s in e.shots:
            # a drop's opener and a song's first shot are picked for themselves: a run starts over there. In a
            # build the club plan gives the DJ over half the mix, so that camera has to be every other shot
            if s.cut in ("drop", "song") or (plan == "club" and KIND.get(s.part_id) == "build"):
                runs.append(cur)
                cur = []
            if not (plan == "club" and KIND.get(s.part_id) == "build"):
                cur.append(s.camera_id)
        assert max(ping_pong(r) for r in [*runs, cur]) <= 3, seed
        seq = [s.camera_id for s in e.shots]
        returns.append(np.mean([x == y for x, y in zip(seq, seq[2:])]))
    assert 0.1 < np.mean(returns) < 0.4  # a return now and then: never one would be a fixed rotation


def test_the_ping_pong_rule_gives_way_to_the_users_mix():
    want = {"A": 45, "B": 45, "C": 10}  # C breaks up A and B, but is not made a regular
    for seed in SEEDS:
        e = run(THREE, seed, plan="even", ratios=want, role_rules=False)
        for c, v in shares(e).items():
            assert v == pytest.approx(want[c] / 100, abs=0.07), (seed, shares(e))


def test_a_camera_at_zero_or_a_still_crowd_is_not_brought_in_to_break_a_ping_pong():
    e = run(THREE, 1, plan="even", ratios={"A": 50, "B": 50, "C": 0})
    assert {s.camera_id for s in e.shots[1:]} == {"A", "B"}
    n = int(A.duration_s * 2) + 4
    va = {f"{c}-r": VideoAnalysis(rec_id=f"{c}-r", proxy_mtime_ns=1, usable=[True] * n, shake=[0.5] * n,
                                  motion=np.linspace(0, 0.1, n).tolist() if c == "B" else [0.05] * n) for c in "ABC"}
    tracks, recs = rig(A, THREE, va)
    e = generate(A, tracks, recs, EditSettings(plan="even"), 2, A.duration_s)
    early = [s for s in e.shots if s.end < A.duration_s * 0.3]  # the crowd stands still here
    assert early and sum(s.camera_id == "B" for s in early) <= 0.05 * len(early)


def test_two_cameras_still_take_turns():
    assert ping_pong([s.camera_id for s in run(TWO, 1, plan="even").shots]) > 50


# ------------------------------------------------------------------ into and out of a drop


@pytest.mark.parametrize("cams", [TWO, THREE], ids=["2", "3"])
def test_a_build_speeds_up_and_its_last_bar_is_the_fastest(cams):
    for seed in SEEDS:
        e = run(cams, seed, plan="club")
        for pid, kind in KIND.items():
            if kind == "build":
                lo, hi = SPAN[pid]
                lens = [beats(s) for s in e.shots if lo <= start_beat(s) < hi]
                assert lens == sorted(lens, reverse=True) and lens[-2:] == [2, 2], lens


def test_a_drop_opens_on_a_longer_shot_and_then_cuts_fast():
    for settings, first, rate in ((dict(), 8, 4), (dict(kind_overrides={"drop": KindOverride(rate=8)}), 12, 8),
                                  (dict(kind_overrides={"drop": KindOverride(rate=16)}), 16, 16)):
        for seed in SEEDS:
            e = run(THREE, seed, plan="club", **settings)
            for x, y in zip(e.shots, e.shots[1:]):
                if x.cut == "drop":
                    assert beats(x) == first and beats(y) <= rate, (seed, x.start)
    e = run(THREE, 1, plan="club", hero_drops=False)  # without the opener, a drop starts at its rate
    assert all(beats(s) == 4 for s in e.shots if s.cut == "drop")


def test_the_plans_drop_camera_is_saved_for_the_drop():
    # club's drop camera is the crowd (B): off screen just before a drop, so it can open it
    before = opens = n = 0
    for seed in SEEDS:
        e = run(THREE, seed, plan="club", hero_drops=False)
        for x, y in zip(e.shots, e.shots[1:]):
            if y.cut == "drop":
                n += 1
                before += x.camera_id == "B"
                opens += y.camera_id == "B"
    assert before <= 0.1 * n and opens >= 0.85 * n, (before, opens, n)


# ------------------------------------------------------------------ the opening


def test_the_opening_holds_the_wide_through_the_silence_before_the_music():
    # a set whose first beat comes a minute in: no beat to cut on before it
    a = make(400, parts=[("intro", 0, 64), ("groove", 64, 400)])
    a.grid.beats = [b.model_copy(update={"t": b.t + 60.0}) for b in a.grid.beats]
    for x in (*a.parts, *a.songs):
        x.start, x.end = x.start + 60.0, x.end + 60.0
    a.duration_s += 60.0
    tracks, recs = rig(a, [("A", "dj_face", FULL), ("B", "crowd", FULL), ("C", "wide", FULL)])
    for seed in SEEDS:
        e = generate(a, tracks, recs, EditSettings(plan="club"), seed, a.duration_s)
        assert e.shots[0].camera_id == "C" and e.shots[0].end >= 60.0 - 1e-6
