"""Auto-cut generator: camera assignment, locks and re-roll (pure)."""
from __future__ import annotations

import time
from datetime import datetime

import numpy as np
import pytest
from test_edit_cadence import P, make

from boothsync.edit.cadence import MIN_BEATS, candidates, rate_per_beat
from boothsync.edit.footage import covers, footage_tracks, recording_spans
from boothsync.edit.generate import ROLE_ORDER, MixTargets, generate, reroll_range, role_rank
from boothsync.edit.models import Edit, Shot
from boothsync.edit.video import VideoAnalysis
from boothsync.project.models import (
    Camera,
    EditSettings,
    KindOverride,
    PartOverride,
    Project,
    Recording,
    SongOverride,
    SyncResult,
)

FULL = None  # recording spec shorthand: covers the whole set


def rig(a, cams, videos=None):
    """cams: [(camera_id, role, [(rec_id, master_offset, duration_s)] or FULL)] -> (tracks, recs)."""
    cameras, sync = [], {}
    for cid, role, recs in cams:
        if recs is FULL:
            recs = [(f"{cid}-r", -1.0, a.duration_s + 2.0)]
        cameras.append(Camera(id=cid, label=cid, role=role,
                              recordings=[Recording(id=r, files=[], media=[], duration_s=d) for r, _, d in recs]))
        for r, off, _ in recs:
            sync[r] = SyncResult(offset_s=off, drift_ppm=0.0, confidence=0.9, status="ok")
    p = Project(id="p", name="p", created_at=datetime(2026, 1, 1), cameras=cameras, sync=sync)
    bt = np.array([b.t for b in a.grid.beats])
    return footage_tracks(p, videos or {}, bt), recording_spans(p)


def long_set(nbeats=2400, drop_every=256):
    """A long synthetic set: alternating build/drop parts with a timed drop at each drop part."""
    parts, drops = [], []
    k = 0
    while k + drop_every <= nbeats:
        parts += [("build", k, k + 64), ("drop", k + 64, k + drop_every)]
        drops.append(dict(beat=k + 64))
        k += drop_every
    if k < nbeats:
        parts.append(("groove", k, nbeats))
    return make(nbeats, parts=parts, drops=drops)


def gen(a, tracks, recs, s=None, seed=1, fixed=()):
    return generate(a, tracks, recs, s or EditSettings(), seed, a.duration_s, fixed)


def beat_pos(a, t):
    bt = np.array([b.t for b in a.grid.beats])
    return float(np.interp(t, bt, np.arange(len(bt)), right=len(bt) - 1 + (t - bt[-1]) / P))


def check_valid(e: Edit, duration: float):
    shots = e.shots
    assert shots and shots[0].start == 0.0
    assert shots[-1].end == pytest.approx(duration)
    for x, y in zip(shots, shots[1:]):
        assert x.end == pytest.approx(y.start, abs=1e-9)
    for s in shots:
        assert s.end > s.start


def real(shots):
    # shots playing their camera (a held frame shows a still, not the camera's footage)
    return [s for s in shots if "no_footage" not in s.flags and s.hold is None]


def no_repeats(shots):
    # a held frame is a still, not a camera choice: the camera it comes from may play next to it
    shots = [s for s in shots if s.recording_id is not None and s.hold is None]
    return all(x.camera_id != y.camera_id or x.end != y.start for x, y in zip(shots, shots[1:]))


def picture_everywhere(e, recs):
    # never a black frame: every shot plays a recording that covers it, or holds a frame where none does
    assert not [s for s in e.shots if "no_footage" in s.flags]
    for s in e.shots:
        if s.hold is not None:
            assert not [r for r, (a, b) in recs.items() if a < s.end - 0.02 and b > s.start + 0.02], s
        else:
            a, b = recs[s.recording_id]
            assert a <= s.start + 0.02 and b >= s.end - 0.02, s


def shares(e):
    return {c.camera_id: c.actual for c in e.stats.shares}


def footage_ok(e, tracks, recs):
    by = {t.camera_id: t for t in tracks}
    for s in real(e.shots):
        assert s.camera_id is not None and s.recording_id is not None
        got = covers(by[s.camera_id], s.start, s.end, recs)
        if got is None and s.cut in ("handover", "hold"):  # off the grid: the recording's own span decides
            a, b = recs[s.recording_id]
            got = s.recording_id if a <= s.start + 0.02 and b >= s.end - 0.02 else None
        assert got == s.recording_id, s


# ------------------------------------------------------------------ ratios


def test_three_cameras_60_20_20_within_5pp():
    a = long_set()
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
    for seed in (1, 2, 3):
        e = gen(a, tracks, recs, EditSettings(ratios={"a": 60, "b": 20, "c": 20}), seed)
        check_valid(e, a.duration_s)
        sh = shares(e)
        assert sh["a"] == pytest.approx(0.6, abs=0.05), sh
        assert sh["b"] == pytest.approx(0.2, abs=0.05), sh
        assert sh["c"] == pytest.approx(0.2, abs=0.05), sh
        assert no_repeats(e.shots)
        assert {c.camera_id: c.target for c in e.stats.shares} == pytest.approx({"a": 0.6, "b": 0.2, "c": 0.2})


def test_two_cameras_70_30_within_5pp_and_ratio_holds_capped():
    a = long_set()
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL)])
    rate = rate_per_beat(a, EditSettings())
    for seed in (1, 2, 3):
        e = gen(a, tracks, recs, EditSettings(ratios={"a": 70, "b": 30}), seed)
        sh = shares(e)
        assert sh["a"] == pytest.approx(0.7, abs=0.05), sh
        assert sh["b"] == pytest.approx(0.3, abs=0.05), sh
        assert no_repeats(e.shots)
        held = [s for s in e.shots if "held_ratio" in s.flags]
        assert held
        for s in held:
            k = int(np.argmin([abs(b.t - s.start) for b in a.grid.beats]))
            assert beat_pos(a, s.end) - beat_pos(a, s.start) <= 3 * rate[k] + 1e-6


def unsure_set(nbeats=4400, drop_every=256, unsure_len=104, unsure_gap=360):
    """A long set with a 104-beat beat-unsure span every ~360 beats and no kick cuts: each span
    is one decision interval with no cut point inside it."""
    parts, drops = [], []
    k = 0
    while k + drop_every <= nbeats:
        parts += [("build", k, k + 64), ("drop", k + 64, k + drop_every)]
        drops.append(dict(beat=k + 64))
        k += drop_every
    if k < nbeats:
        parts.append(("groove", k, nbeats))
    uns, u = [], 150
    while u + unsure_len < nbeats:
        uns.append((u, u + unsure_len))
        u += unsure_len + unsure_gap
    return make(nbeats, parts=parts, drops=drops, unsure=uns, kicks=[])


@pytest.mark.parametrize("ratios", [
    {"a": 70, "b": 30},
    {"a": 30, "b": 70},
    {"a": 60, "b": 20, "c": 20},
], ids=["2cam-70-30", "2cam-30-70", "3cam-60-20-20"])
def test_shares_hold_with_long_held_unsure_spans(ratios):
    a = unsure_set()
    roles = {"a": "wide", "b": "decks", "c": "crowd"}
    tracks, recs = rig(a, [(c, roles[c], FULL) for c in ratios])
    rate = rate_per_beat(a, EditSettings())
    for seed in (1, 2, 3):
        e = gen(a, tracks, recs, EditSettings(ratios=ratios), seed)
        check_valid(e, a.duration_s)
        sh = shares(e)
        for c, r in ratios.items():
            assert sh[c] == pytest.approx(r / 100, abs=0.05), (seed, sh)
        assert no_repeats(e.shots)
        for s in e.shots:
            if "held_ratio" in s.flags:
                # the cap is counted at the rate where it is held: a shot may run out of a drop into slower time
                k0, k1 = (int(np.argmin([abs(b.t - x) for b in a.grid.beats])) for x in (s.start, s.end))
                assert beat_pos(a, s.end) - beat_pos(a, s.start) <= 3 * max(rate[k0:k1 + 1]) + 1e-6, s


def test_two_camera_target_out_of_reach_gets_a_note():
    a = long_set()
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL)])
    e = gen(a, tracks, recs, EditSettings(ratios={"a": 90, "b": 10}))
    assert shares(e)["a"] < 0.85  # the 3x hold cap stays: 90 % is out of reach
    notes = [n for n in e.notes if n.code == "ratio_unreachable"]
    assert [(n.camera_id, n.text) for n in notes] == [
        ("a", "With two cameras, cuts would get too long to go higher.")]
    for ratios in ({"a": 70, "b": 30}, {"a": 30, "b": 70}, {}):
        e = gen(a, tracks, recs, EditSettings(ratios=ratios))
        assert not [n for n in e.notes if n.code == "ratio_unreachable"], ratios
    # three cameras never get it
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
    e = gen(a, tracks, recs, EditSettings(ratios={"a": 90, "b": 5, "c": 5}))
    assert not [n for n in e.notes if n.code == "ratio_unreachable"]


def test_missing_camera_in_ratio_map_gets_100_over_n_and_empty_is_equal():
    a = long_set(1200)
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
    e = gen(a, tracks, recs, EditSettings(ratios={"a": 100 / 3 * 2 // 1}))  # a 66, b/c 33.3 each
    t = {c.camera_id: c.target for c in e.stats.shares}
    assert t["b"] == pytest.approx(t["c"]) and t["a"] == pytest.approx(66 / (66 + 200 / 3))
    e = gen(a, tracks, recs)
    assert [c.target for c in e.stats.shares] == pytest.approx([1 / 3] * 3)


def test_zero_percent_camera_only_when_it_is_the_only_footage():
    a = long_set(1200)
    d = a.duration_s
    tracks, recs = rig(a, [("a", "wide", FULL),
                           ("b", "decks", [("b1", -1.0, d / 2 + 1.0)]),
                           ("c", "crowd", [("c1", -1.0, d / 2 + 1.0)])])
    e = gen(a, tracks, recs, EditSettings(ratios={"a": 0, "b": 50, "c": 50}))
    check_valid(e, d)
    footage_ok(e, tracks, recs)
    first = [s for s in e.shots if s.end <= d / 2 - 1]
    assert first and all(s.camera_id != "a" for s in first)
    late = [s for s in e.shots if s.end > d / 2 + 1]
    assert late and all(s.camera_id == "a" and "only_footage" in s.flags for s in late)
    assert any(n.code == "zero_only" and n.camera_id == "a" for n in e.notes)


def test_per_part_ratios_replace_global_targets():
    a = make(1600, parts=[("drop", 0, 800), ("drop", 800, 1600)], drops=[dict(beat=0), dict(beat=800)])
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL)])
    s = EditSettings(ratios={"a": 70, "b": 30}, part_overrides=[PartOverride(t=900 * P, ratios={"a": 30, "b": 70})])
    e = gen(a, tracks, recs, s)
    mid = 800 * P

    def share(lo, hi, cam):
        return sum(min(x.end, hi) - max(x.start, lo) for x in e.shots
                   if x.camera_id == cam and x.end > lo and x.start < hi) / (hi - lo)

    assert share(0, mid, "a") > 0.6
    assert share(mid, a.duration_s, "a") < 0.4
    assert {c.camera_id: c.target for c in e.stats.shares} == pytest.approx({"a": 0.7, "b": 0.3})


def test_mix_precedence_section_kind_song_whole_set():
    a = make(200, parts=[("drop", 0, 50), ("drop", 50, 100), ("breakdown", 100, 150)], songs=[(0, 100), (100, 200)])
    ids = ["a", "b"]
    s = EditSettings(ratios={"a": 90, "b": 10},
                     kind_overrides={"drop": KindOverride(ratios={"a": 20, "b": 80}), "breakdown": KindOverride(rate=4)},
                     song_overrides=[SongOverride(t=120 * P, ratios={"a": 40, "b": 60}),
                                     SongOverride(t=10 * P, ratios={"a": 70, "b": 30})],
                     part_overrides=[PartOverride(t=60 * P, ratios={"a": 50, "b": 50})])

    def at(s, beat):
        part = next((p for p in a.parts if p.start <= beat * P < p.end), None)
        return MixTargets(a, s, ids).at(part.id if part else None, beat * P)["a"]

    assert at(s, 10) == pytest.approx(0.2)  # kind beats song
    assert at(s, 60) == pytest.approx(0.5)  # section beats kind
    assert at(s, 120) == pytest.approx(0.4)  # breakdown has only a rate: the song's mix
    assert at(s, 170) == pytest.approx(0.4)  # outside a part: the song
    no_kind = s.model_copy(update={"kind_overrides": {}})
    assert at(no_kind, 10) == pytest.approx(0.7) and at(no_kind, 60) == pytest.approx(0.5)
    no_song = no_kind.model_copy(update={"song_overrides": []})
    assert at(no_song, 10) == pytest.approx(0.9) and at(no_song, 170) == pytest.approx(0.9)
    # a song override in no song is ignored
    lost = EditSettings(song_overrides=[SongOverride(t=999.0, ratios={"a": 0, "b": 100})])
    assert at(lost, 10) == pytest.approx(0.5)


def test_kind_ratios_steer_the_cut():
    a = make(1600, parts=[("drop", 0, 800), ("breakdown", 800, 1600)], drops=[dict(beat=0)])
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL)])
    s = EditSettings(ratios={"a": 70, "b": 30}, kind_overrides={"breakdown": KindOverride(ratios={"a": 30, "b": 70})})
    e = gen(a, tracks, recs, s)
    mid = 800 * P

    def share(lo, hi, cam):
        return sum(min(x.end, hi) - max(x.start, lo) for x in e.shots
                   if x.camera_id == cam and x.end > lo and x.start < hi) / (hi - lo)

    assert share(0, mid, "a") > 0.6
    assert share(mid, a.duration_s, "a") < 0.4


# ------------------------------------------------------------------ grid contract


def test_every_forced_drop_is_a_shot_start():
    a = long_set()
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
    e = gen(a, tracks, recs, EditSettings(ratios={"a": 80, "b": 10, "c": 10}))
    starts = {round(s.start, 9) for s in e.shots}
    forced = [c for c in candidates(a, EditSettings()) if c.forced]
    assert forced and all(round(c.t, 9) in starts for c in forced)
    assert all(s.cut == "drop" for s in e.shots if round(s.start, 9) in {round(c.t, 9) for c in forced})


def test_grid_contract_randomised():
    rng = np.random.default_rng(7)
    for trial in range(25):
        n = int(rng.integers(200, 900))
        cuts = sorted(set(rng.integers(8, n - 8, size=int(rng.integers(2, 8))).tolist()))
        bounds = [0, *cuts, n]
        kinds = rng.choice(["breakdown", "build", "drop", "groove", "mix"], size=len(bounds) - 1)
        parts = [(str(k), a, b) for k, a, b in zip(kinds, bounds, bounds[1:])]
        drops = [dict(beat=b, timed=bool(rng.random() < 0.8), off_downbeat=bool(rng.random() < 0.1))
                 for k, b in zip(kinds, bounds) if k == "drop"]
        u0 = int(rng.integers(0, n - 30))
        unsure = [(u0, u0 + int(rng.integers(4, 30)))]
        low = [(int(x), int(x) + 3) for x in rng.integers(0, n - 3, size=3)]
        kicks = sorted((rng.integers(0, n, size=20) * P + rng.normal(0, 0.02, 20)).tolist())
        a = make(n, parts=parts, drops=drops, unsure=unsure, low=low, kicks=kicks)
        d = a.duration_s
        ncam = int(rng.integers(1, 5))
        cams = []
        for i in range(ncam):
            if rng.random() < 0.5:
                cams.append((f"c{i}", "wide", FULL))
            else:
                s0, s1 = sorted(rng.uniform(-5, d + 5, 2))
                cams.append((f"c{i}", "decks", [(f"c{i}-a", s0, max(s1 - s0, 1.0))]))
        tracks, recs = rig(a, cams)
        ratios = {f"c{i}": int(rng.integers(0, 100)) for i in range(ncam) if rng.random() < 0.7}
        s = EditSettings(ratios=ratios, energy=[0.5, 1, 2][trial % 3])
        cands = candidates(a, s, halves=True)  # the generator's: half-rate beats too
        allowed = {round(c.t, 9) for c in cands} | {0.0}
        forced = {round(c.t, 9) for c in cands if c.forced}
        e = generate(a, tracks, recs, s, trial, d)
        check_valid(e, d)
        assert no_repeats(e.shots)
        footage_ok(e, tracks, recs)
        picture_everywhere(e, recs)
        for x, y in zip(e.shots, e.shots[1:]):
            if y.cut in ("handover", "hold") or x.cut in ("handover", "hold"):
                continue  # a camera running out of picture cuts off the beat: a cut off the beat beats black
            assert round(y.start, 9) in allowed
            # no shot under MIN_BEATS unless the cut that ends it is forced
            if beat_pos(a, x.end) - beat_pos(a, x.start) < MIN_BEATS - 1e-6:
                assert round(y.start, 9) in forced
        assert e.shots[0].cut == "start"
        for sh in e.shots:
            for u0_, u1_ in a.grid.unsure:
                if sh.hold is None and min(sh.end, u1_) - max(sh.start, u0_) > 1e-6:
                    assert "held_unsure" in sh.flags


# ------------------------------------------------------------------ determinism, alive


def test_same_seed_identical_new_seed_differs():
    a = long_set(1200)
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
    e1, e2, e3 = gen(a, tracks, recs, seed=5), gen(a, tracks, recs, seed=5), gen(a, tracks, recs, seed=6)
    assert e1.shots == e2.shots and e1.stats == e2.stats
    assert [s.camera_id for s in e1.shots] != [s.camera_id for s in e3.shots]
    assert e1.seed == 5 and e1.created_at.tzinfo is not None and e1.inputs_hash == ""
    assert generate(a, tracks, recs, EditSettings(), 5, a.duration_s, inputs_hash="h").inputs_hash == "h"


@pytest.mark.parametrize("ratios", [{"a": 60, "b": 40}, {"a": 40, "b": 60}], ids=["60-40", "40-60"])
def test_two_cameras_reroll_varies_the_cut(ratios):
    """With two cameras the camera at every cut is forced, so the seed varies where cuts fall:
    Re-roll all and a range re-roll both give a different cut, at the same shares and pace."""
    a = long_set(1200)
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL)])
    s = EditSettings(ratios=ratios)
    key = lambda e: [(round(x.start, 6), x.camera_id) for x in e.shots]  # noqa: E731
    base = gen(a, tracks, recs, s, seed=1)
    keep = reroll_range(base, a.duration_s * 0.3, a.duration_s * 0.7)
    for seed in range(2, 7):
        e = gen(a, tracks, recs, s, seed=seed)
        assert key(e) != key(base), seed
        assert no_repeats(e.shots)
        for c, r in ratios.items():
            assert shares(e)[c] == pytest.approx(r / 100, abs=0.05), (seed, shares(e))
        # the same pace: shots of half, one and two rates, so the mean (not the median) is what holds
        mean = lambda x: np.mean([beat_pos(a, y.end) - beat_pos(a, y.start) for y in x.shots])  # noqa: E731
        assert mean(e) == pytest.approx(mean(base), rel=0.15), seed
        r = gen(a, tracks, recs, s, seed=seed, fixed=keep)
        check_valid(r, a.duration_s)
        assert key(r) != key(base), seed
        assert no_repeats(r.shots)


def _video(rid, motion):
    n = len(motion)
    return VideoAnalysis(rec_id=rid, proxy_mtime_ns=0, usable=[True] * n, motion=list(motion), shake=[0.0] * n)


def test_livelier_camera_wins_more_often():
    a = long_set(2400)
    d = a.duration_s
    n = int((d + 2.0) * 2)
    half = np.arange(n) < n // 2
    vids = {"a-r": _video("a-r", np.where(half, 0.0, 1.0)),  # dull, then lively
            "b-r": _video("b-r", np.where(half, 1.0, 0.0)),  # lively, then dull
            "c-r": _video("c-r", np.full(n, 0.5))}
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "wide", FULL), ("c", "wide", FULL)], vids)
    wins = {"a": [0, 0], "b": [0, 0]}
    for seed in range(4):
        e = gen(a, tracks, recs, seed=seed)
        for s in e.shots:
            if s.camera_id in wins:
                wins[s.camera_id][s.start >= d / 2] += s.end - s.start
        assert 0 <= e.stats.alive <= 100
    assert wins["a"][1] > 1.3 * wins["a"][0]
    assert wins["b"][0] > 1.3 * wins["b"][1]


# ------------------------------------------------------------------ locks and re-roll


def test_locked_shot_kept_exactly_and_neighbours_differ():
    a = long_set(1200)
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
    e = gen(a, tracks, recs, seed=1)
    i = len(e.shots) // 2
    lock = e.shots[i].model_copy(update={"locked": True})
    for seed in range(2, 8):
        e2 = gen(a, tracks, recs, seed=seed, fixed=[lock])
        check_valid(e2, a.duration_s)
        j = next(k for k, s in enumerate(e2.shots) if s.locked)
        assert e2.shots[j] == lock
        assert e2.shots[j - 1].camera_id != lock.camera_id
        assert e2.shots[j + 1].camera_id != lock.camera_id
        assert no_repeats(e2.shots)


def test_lock_on_odd_times_cuts_at_lock_edges():
    a = long_set(1200)
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL)])
    lock = Shot(start=100.123, end=130.456, camera_id="a", recording_id="a-r", locked=True, cut="lock", alive=0.5)
    e = gen(a, tracks, recs, fixed=[lock])
    check_valid(e, a.duration_s)
    j = e.shots.index(lock)
    assert e.shots[j + 1].start == 130.456 and e.shots[j + 1].cut in ("lock", "beat", "drop", "kick")
    assert e.shots[j + 1].camera_id == "b" and e.shots[j - 1].camera_id == "b"


def test_a_lock_over_a_drop_is_kept_whole_with_a_note():
    """A drop inside a locked cut gets no cut (the lock wins) but a note saying so; a lock that
    starts on the drop gets none."""
    a = long_set(1200)
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL)])
    drop = next(c.t for c in candidates(a, EditSettings()) if c.forced)
    lock = Shot(start=drop - 8 * P, end=drop + 8 * P, camera_id="a", recording_id="a-r", locked=True, cut="lock",
                alive=0.5)
    e = gen(a, tracks, recs, fixed=[lock])
    assert lock in e.shots and all(round(s.start, 9) != round(drop, 9) for s in e.shots)
    m, s = divmod(int(drop), 60)
    m0, s0 = divmod(int(lock.start), 60)
    assert [n.text for n in e.notes if n.code == "lock_covers_drop"] == [
        f"The locked cut at {m0}:{s0:02d} covers the drop at {m}:{s:02d}: unlock it to cut on the drop."]
    on = lock.model_copy(update={"start": drop})
    e = gen(a, tracks, recs, fixed=[on])
    assert not [n for n in e.notes if n.code == "lock_covers_drop"]


def test_reroll_range_changes_nothing_outside_widened_range():
    a = long_set(1200)
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
    prev = gen(a, tracks, recs, seed=1)
    s0 = prev.shots[10].start + 0.3  # mid-shot: widened back to shot 10's start
    s1 = prev.shots[20].end - 0.3  # mid-shot: widened to shot 20's end
    keep = reroll_range(prev, s0, s1)
    assert keep == prev.shots[:10] + prev.shots[21:]
    changed = False
    for seed in range(2, 6):
        e = gen(a, tracks, recs, seed=seed, fixed=keep)
        check_valid(e, a.duration_s)
        assert e.shots[:10] == prev.shots[:10]
        assert e.shots[-len(prev.shots[21:]):] == prev.shots[21:]
        assert no_repeats(e.shots)
        changed |= e.shots[10:-len(prev.shots[21:])] != prev.shots[10:21]
    assert changed
    # locked shots inside the range stay
    locked = prev.shots[15].model_copy(update={"locked": True})
    prev2 = prev.model_copy(update={"shots": prev.shots[:15] + [locked] + prev.shots[16:]})
    assert locked in reroll_range(prev2, s0, s1)


def test_reroll_touching_set_edges_and_full_locks():
    a = long_set(1200)
    d = a.duration_s
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
    prev = gen(a, tracks, recs, seed=1)
    assert reroll_range(prev, 0.0, d) == []
    e = gen(a, tracks, recs, seed=2, fixed=reroll_range(prev, 0.0, d))
    check_valid(e, d)
    keep = reroll_range(prev, 0.0, prev.shots[3].end)
    e = gen(a, tracks, recs, seed=3, fixed=keep)
    check_valid(e, d)
    assert e.shots[0].cut == "start" and e.shots[-len(keep):] == keep
    keep = reroll_range(prev, prev.shots[-4].start, d)
    e = gen(a, tracks, recs, seed=3, fixed=keep)
    check_valid(e, d)
    assert e.shots[:len(keep)] == keep
    # everything locked: the edit is the locks, untouched
    locks = [s.model_copy(update={"locked": True}) for s in prev.shots]
    e = gen(a, tracks, recs, seed=9, fixed=reroll_range(prev.model_copy(update={"shots": locks}), 0.0, d))
    assert e.shots == locks


# ------------------------------------------------------------------ footage gaps (review focus 2)


def test_camera_footage_ends_mid_set_never_shown_without_footage():
    a = long_set(1200)
    d = a.duration_s
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", [("b1", -1.0, d / 3)]),
                           ("c", "crowd", [("c1", -1.0, 100.0), ("c2", 160.0, d)])])  # c overheats 99-160 s
    for seed in range(5):
        e = gen(a, tracks, recs, seed=seed)
        check_valid(e, d)
        footage_ok(e, tracks, recs)
        assert no_repeats(e.shots)
        assert not [s for s in e.shots if "no_footage" in s.flags]


def test_no_camera_has_footage_holds_the_last_frame_with_a_note():
    # both cameras stop at 200 s and start again at 300 s: never black, the last frame before holds
    a = long_set(1200)
    d = a.duration_s
    tracks, recs = rig(a, [("a", "wide", [("a1", -1.0, 201.0), ("a2", 300.0, d)]),
                           ("b", "decks", [("b1", -1.0, 201.0), ("b2", 300.0, d)])])
    e = gen(a, tracks, recs)
    check_valid(e, d)
    footage_ok(e, tracks, recs)
    picture_everywhere(e, recs)
    held = [s for s in e.shots if s.hold is not None]
    assert len(held) == 1  # the span nobody has picture for is one held frame
    g = held[0]
    assert (g.start, g.end) == (pytest.approx(200.0), pytest.approx(300.0))
    assert g.flags == ["held_frame"] and g.recording_id in ("a1", "b1")
    assert g.hold == pytest.approx(200.0 - recs[g.recording_id][0] - 0.05)  # its last frame
    assert e.shots[e.shots.index(g) - 1].recording_id == g.recording_id  # the camera that was on screen
    assert e.shots[e.shots.index(g) + 1].start == pytest.approx(300.0)  # picture again the moment one starts
    notes = [n for n in e.notes if n.code == "held_frame"]
    assert len(notes) == 1 and notes[0].text == "No camera has picture from 3:20 to 5:00: a still frame holds there."
    assert not [n for n in e.notes if n.code == "no_footage"]


def test_locked_partial_picture_shot_is_on_screen_for_its_neighbours():
    a = long_set(1200)
    d = a.duration_s
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
    lock = Shot(start=100.0, end=120.0, camera_id="a", recording_id="a-r", locked=True, cut="lock",
                alive=0.5, flags=["no_footage"])
    for seed in range(1, 21):
        e = gen(a, tracks, recs, seed=seed, fixed=[lock])
        check_valid(e, d)
        assert no_repeats(e.shots)
        j = next(k for k, s in enumerate(e.shots) if (s.start, s.end) == (100.0, 120.0))
        assert e.shots[j].locked and e.shots[j].camera_id == "a"
        assert e.shots[j].flags == []  # a covers it: the stale flag goes
        assert e.shots[j - 1].camera_id != "a" and e.shots[j + 1].camera_id != "a"
    # its picture counts as screen time (all of it here: a covers the whole set)
    sa = {c.camera_id: c for c in e.stats.shares}["a"]
    assert sa.no_footage_s == 0.0
    assert sa.actual * d == pytest.approx(sum(s.end - s.start for s in e.shots if s.camera_id == "a"))


def test_a_lock_past_its_cameras_picture_keeps_its_edges_and_hands_over():
    # a2 starts at 115 s, after the lock on it does (113.1 s): the lock keeps its span, the first 1.9 s
    # go to a camera with picture there, still locked, and nothing in the edit is black
    a = long_set(1200)
    a.grid.unsure = [(200 * P, 260 * P)]
    d = a.duration_s
    tracks, recs = rig(a, [("a", "wide", [("a1", -1.0, 100.0), ("a2", 115.0, d)]),
                           ("b", "decks", [("b1", 97.5, d)]), ("c", "crowd", [("c1", -1.0, 192 * P + 1.0)])])
    locks = [Shot(start=0.0, end=192 * P, camera_id="c", recording_id="c1", locked=True, cut="lock", alive=0.5),
             Shot(start=264 * P, end=300 * P, camera_id="a", recording_id="a2", locked=True, cut="lock",
                  alive=0.5, flags=["no_footage"])]
    for seed in range(5):
        e = gen(a, tracks, recs, seed=seed, fixed=locks)
        check_valid(e, d)
        footage_ok(e, tracks, recs)
        picture_everywhere(e, recs)
        # the shots over the lock (the one before it may carry on into it on the camera handed over to: one shot)
        inside = [s for s in e.shots if s.end > 264 * P + 1e-9 and s.start < 300 * P - 1e-9]
        assert inside and all(s.locked for s in inside)
        assert inside[0].start <= 264 * P + 1e-9 and inside[-1].end == pytest.approx(300 * P)
        assert inside[-1].recording_id == "a2" and inside[-1].start == pytest.approx(115.0)


def test_handover_without_a_cut_point_cuts_where_the_picture_ends():
    # no candidates 200-260 beats (85.7-111.4 s: unsure, no kicks); a ends at 105 s, b starts at 98 s:
    # the cut goes where a's picture ends, off the beat, not black
    a = long_set(1200)
    a.grid.unsure = [(200 * P, 260 * P)]
    d = a.duration_s
    tracks, recs = rig(a, [("a", "wide", [("a1", -1.0, 105.0)]), ("b", "decks", [("b1", 98.0, d)])])
    for seed in range(3):
        e = gen(a, tracks, recs, seed=seed)
        check_valid(e, d)
        footage_ok(e, tracks, recs)
        picture_everywhere(e, recs)
        assert no_repeats(e.shots)
        on_a = [s for s in e.shots if s.camera_id == "a"]
        assert on_a and max(s.end for s in on_a) <= 105.0 + 1e-6  # never on a past its picture
        k = next(k for k, s in enumerate(e.shots) if s.start < 105.0 < s.end or s.end == pytest.approx(105.0))
        if e.shots[k].camera_id == "a":  # a's cut ran on past its end: b takes over right there, off the beat
            assert e.shots[k].end == pytest.approx(105.0) and e.shots[k + 1].cut == "handover"


def test_no_candidates_with_partial_coverage_hands_over_at_the_picture_end():
    a = make(800, parts=[("drop", 0, 800)], low=[(0, 800)], kicks=[])
    d = a.duration_s
    tracks, recs = rig(a, [("a", "wide", [("a1", -1.0, 0.6 * d + 1)]), ("b", "decks", [("b1", 0.5 * d, d)])])
    e = gen(a, tracks, recs)
    check_valid(e, d)
    picture_everywhere(e, recs)
    assert [(s.camera_id, s.cut) for s in e.shots] == [("a", "start"), ("b", "handover")]
    assert e.shots[0].end == pytest.approx(0.6 * d + 1 - 1.0) and e.shots[0].alive > 0
    assert "no_cuts" in {n.code for n in e.notes}


def test_two_cameras_never_cut_onto_a_locks_camera():
    a = long_set(1200)
    d = a.duration_s
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL)])
    base = gen(a, tracks, recs, EditSettings(ratios={"a": 70, "b": 30}), seed=1)
    lock_sets = [
        [base.shots[k] for k in range(3, len(base.shots), 7)],
        [Shot(start=t, end=t + 9.7, camera_id=c, recording_id=f"{c}-r", locked=True, cut="lock", alive=0.5)
         for t, c in ((33.3, "b"), (120.1, "a"), (250.0, "b"), (401.7, "b"))],
        [Shot(start=0.0, end=20.0, camera_id="b", recording_id="b-r", locked=True, cut="lock", alive=0.5),
         Shot(start=d - 20.0, end=d, camera_id="a", recording_id="a-r", locked=True, cut="lock", alive=0.5)],
    ]
    for locks in lock_sets:
        locks = [x.model_copy(update={"locked": True}) for x in locks]
        for seed in range(1, 6):
            e = gen(a, tracks, recs, EditSettings(ratios={"a": 70, "b": 30}), seed=seed, fixed=locks)
            check_valid(e, d)
            for k, sh in enumerate(e.shots):
                if not sh.locked:
                    continue
                for j in (k - 1, k + 1):
                    if 0 <= j < len(e.shots) and not e.shots[j].locked:
                        assert e.shots[j].camera_id != sh.camera_id, (seed, j, e.shots[j], sh)


def test_no_cameras_at_all():
    a = long_set(600)
    e = gen(a, [], {})
    check_valid(e, a.duration_s)
    assert len(e.shots) == 1 and e.shots[0].flags == ["no_footage"] and e.shots[0].camera_id is None
    assert e.notes[0].code == "no_footage" or any(n.code == "no_footage" for n in e.notes)
    assert e.stats.shares == [] and e.stats.alive == 0


# ------------------------------------------------------------------ degenerate sets (review focus 4)


def test_no_confident_beats_no_kicks_is_one_long_hold():
    a = make(800, parts=[("drop", 0, 800)], low=[(0, 800)], kicks=[])
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL)])
    e = gen(a, tracks, recs)
    check_valid(e, a.duration_s)
    assert len(e.shots) == 1 and e.shots[0].camera_id in ("a", "b")
    assert [n.code for n in e.notes] == ["no_cuts"]
    assert e.notes[0].text == "No safe place to cut: no confident beats or kick hits."
    assert e.stats.shots == 1


def test_one_usable_camera_long_holds_and_a_note():
    a = long_set(1200)
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", [])])
    e = gen(a, tracks, recs)
    check_valid(e, a.duration_s)
    assert len(e.shots) == 1 and e.shots[0].camera_id == "a"  # the same camera never jumps: one long shot
    n = [n for n in e.notes if n.code == "one_camera"]
    assert n and n[0].text == "One camera: nothing to cut between. Sync another camera to get cuts."
    # one camera with locks: still valid, locks untouched
    lock = Shot(start=50.0, end=60.0, camera_id="a", recording_id="a-r", locked=True, cut="lock", alive=0.5)
    e = gen(a, tracks, recs, EditSettings(), fixed=[lock])
    check_valid(e, a.duration_s)
    # the lock's camera on both sides: one shot, kept locked (its lock covers the moment it was set on)
    assert len(e.shots) == 1 and e.shots[0].locked and e.shots[0].camera_id == "a"


def test_empty_grid():
    a = make(0)
    a.duration_s = 120.0
    e = generate(a, [], {}, EditSettings(), 1, 120.0)
    check_valid(e, 120.0)


# ------------------------------------------------------------------ speed


def test_35_minute_set_with_4_cameras_is_fast():
    nbeats = int(35 * 60 / P)
    a = long_set(nbeats)
    d = a.duration_s
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL),
                           ("c", "crowd", [("c1", -1.0, d / 2), ("c2", d / 2 + 30, d)]), ("d", "dj_face", FULL)])
    t0 = time.thread_time()  # its own work: a busy Mac doesn't slow this clock
    e = gen(a, tracks, recs, EditSettings(ratios={"a": 40, "b": 20, "c": 20, "d": 20}))
    dt = time.thread_time() - t0
    check_valid(e, d)
    assert dt <= 3.0, dt  # 0.2 on a quiet Mac


def test_custom_role_ranks_like_other():
    order = ["dj_face", "crowd", "booth", "behind_dj", "decks", "wide", "other"]
    assert [role_rank(r) for r in order] == sorted(role_rank(r) for r in order) == list(range(7))
    assert ROLE_ORDER == dict(zip(order, range(7)))
    assert role_rank("Behind the bar") == role_rank("other") == 6


# ------------------------------------------------------------------ cut reasons (Phase 4b)


def test_every_cut_knows_the_level_and_rate_that_placed_it():
    a = make(800, parts=[("drop", 0, 200), ("drop", 200, 400), ("breakdown", 400, 600), ("groove", 600, 800)],
             drops=[dict(beat=0), dict(beat=200)], songs=[(0, 600), (600, 800)])
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
    s = EditSettings(part_overrides=[PartOverride(t=250 * P, rate=4)],
                     kind_overrides={"drop": KindOverride(rate=16)},
                     song_overrides=[SongOverride(t=10 * P, rate=2)])
    e = gen(a, tracks, recs, s)

    def placed(lo, hi):
        return [x for x in e.shots if lo * P <= x.start < hi * P and x.cut == "beat"]

    assert {(x.level, x.rate) for x in placed(0, 200)} == {("kind", 16)}  # kind beats song
    assert {(x.level, x.rate) for x in placed(200, 400)} == {("section", 4)}
    assert {(x.level, x.rate) for x in placed(400, 600)} == {("song", 2)}  # breakdown has no kind rate
    assert {(x.level, x.rate) for x in placed(600, 800)} == {("set", 8)}  # groove at Normal
    for x in e.shots:
        if x.cut not in ("beat", "kick"):
            assert x.rate is None and x.level is None, x
    assert e.shots[0].cut == "start" and any(x.cut == "drop" for x in e.shots)


def test_a_kind_ramp_is_kind_level_and_energy_keeps_the_set_level():
    a = make(160, parts=[("build", 0, 64), ("drop", 64, 160)], drops=[dict(beat=64)])
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL)])
    e = gen(a, tracks, recs, EditSettings(energy=2, kind_overrides={"build": KindOverride(ramp=(8, 4))}))
    assert {x.level for x in e.shots if x.cut == "beat" and x.start < 64 * P} == {"kind"}
    assert {(x.level, x.rate) for x in e.shots if x.cut == "beat" and x.start >= 64 * P} == {("set", 2)}


def test_an_old_shot_has_no_rate_or_level():
    old = Shot.model_validate({"start": 0, "end": 1, "camera_id": "a", "recording_id": "a-r", "cut": "beat"})
    assert old.rate is None and old.level is None
    assert Shot.model_validate({**old.model_dump(), "cut": "hand"}).cut == "hand"


def test_an_empty_override_mix_is_not_set_and_the_next_level_applies():
    a = make(200, parts=[("drop", 0, 100), ("breakdown", 100, 200)], songs=[(0, 200)])
    s = EditSettings(ratios={"a": 90, "b": 10}, kind_overrides={"drop": KindOverride(ratios={})},
                     song_overrides=[SongOverride(t=1.0, ratios={})],
                     part_overrides=[PartOverride(t=150 * P, ratios={})])
    m = MixTargets(a, s, ["a", "b"])
    assert m.at("p1", 10 * P)["a"] == pytest.approx(0.9)
    assert m.at("p2", 150 * P)["a"] == pytest.approx(0.9)


def test_a_rate_cut_nudged_onto_a_kick_keeps_its_reason_and_a_drops_own_has_none():
    a = make(200, parts=[("drop", 0, 200)], drops=[dict(beat=0), dict(beat=96, confirmed=True)],
             unsure=[(30, 50), (90, 100)], kicks=[40 * P + 0.05, 96 * P + 0.03],
             )
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
    e = gen(a, tracks, recs, EditSettings(kind_overrides={"drop": KindOverride(rate=8)}))
    nudged = next(x for x in e.shots if x.start == pytest.approx(40 * P + 0.05))
    assert (nudged.cut, nudged.rate, nudged.level) == ("kick", 8, "kind")
    forced = next(x for x in e.shots if x.start == pytest.approx(96 * P + 0.03))
    assert (forced.cut, forced.rate, forced.level) == ("drop", None, None)


def test_a_drop_on_the_last_beats_leaves_no_sliver_at_the_end():
    for strobe in (False, True):
        a = make(257, parts=[("groove", 0, 256)], drops=[dict(beat=0), dict(beat=128), dict(beat=256)])
        tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
        e = gen(a, tracks, recs, EditSettings(strobe=strobe))
        assert e.shots[-1].end == a.duration_s
        assert e.shots[-1].end - e.shots[-1].start >= MIN_BEATS * P - 1e-6
        assert any(x.cut == "drop" and x.start == pytest.approx(128 * P) for x in e.shots)


def test_the_strobe_never_flips_to_a_camera_at_zero():
    a = long_set()
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])
    flips = lambda e: [x for x in e.shots if x.end - x.start < 1.5 * P]  # noqa: E731
    for seed in range(1, 6):
        e = gen(a, tracks, recs, EditSettings(strobe=True, ratios={"a": 50, "b": 50, "c": 0}), seed)
        assert flips(e) and "c" not in {x.camera_id for x in e.shots}
    e = gen(a, tracks, recs, EditSettings(strobe=True, ratios={"a": 100, "b": 0, "c": 0}))
    assert not flips(e) and {x.camera_id for x in e.shots} == {"a"}  # one camera wanted: nothing to flip with


def test_a_confirmed_drop_where_the_beat_is_unsure_opens_like_any_drop():
    a = make(400, parts=[("groove", 0, 200), ("drop", 200, 400)], drops=[dict(beat=0), dict(beat=200, confirmed=True)],
             unsure=[(196, 202)], kicks=[200 * P + 0.03])
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "dj_face", FULL), ("c", "crowd", FULL)])
    opened = []
    for seed in range(1, 9):
        x = next(x for x in gen(a, tracks, recs, EditSettings(plan="club"), seed).shots if x.cut == "drop" and x.start > 100 * P)
        assert x.start == pytest.approx(200 * P + 0.03) and round((x.end - x.start) / P) == 8  # held for two bars
        opened.append(x.camera_id)
    assert opened.count("b") >= 6, opened
