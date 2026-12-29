"""Auto-cut pacing and variety: builds speed up, drops cut at their rate, camera order and shot
lengths vary with the seed, a re-roll changes the range, a lock stays local (pure)."""
from __future__ import annotations

import collections

import numpy as np
import pytest
from test_edit_cadence import P, make
from test_edit_generate import FULL, beat_pos, check_valid, no_repeats, rig, shares

from boothsync.edit.cadence import candidates
from boothsync.edit.generate import generate, reroll_range
from boothsync.project.models import EditSettings, KindOverride

SONG = [("intro", 64), ("groove", 64), ("breakdown", 64), ("build", 32), ("drop", 128),
        ("breakdown", 64), ("build", 32), ("drop", 128), ("outro", 64)]
TWO = [("A", "dj_face", FULL), ("B", "wide", FULL)]
THREE = [("A", "dj_face", FULL), ("B", "crowd", FULL), ("C", "wide", FULL)]


def realistic(nsongs=6):
    """Songs of intro, groove, breakdown, build, drop, breakdown, build, drop, outro (640 beats each)."""
    parts, drops, songs, k = [], [], [], 0
    for _ in range(nsongs):
        s0 = k
        for kind, n in SONG:
            if kind == "drop":
                drops.append(dict(beat=k))
            parts.append((kind, k, k + n))
            k += n
        songs.append((s0, k))
    return make(k, parts=parts, drops=drops, songs=songs), parts


A, PARTS = realistic()
KIND = {f"p{i + 1}": k for i, (k, _, _) in enumerate(PARTS)}
SPAN = {f"p{i + 1}": (a, b) for i, (_, a, b) in enumerate(PARTS)}


def run(cams, seed=1, fixed=(), **settings):
    tracks, recs = rig(A, cams)
    return generate(A, tracks, recs, EditSettings(**settings), seed, A.duration_s, fixed)


def beats(s):
    return round(beat_pos(A, s.end) - beat_pos(A, s.start))


def start_beat(s):
    return round(beat_pos(A, s.start))


def free_drop_shots(e):
    """Runs of consecutive shots inside one drop part, after its opening shot and clear of its end:
    the shots whose length the generator chose freely."""
    runs, cur, last = [], [], None
    for s in e.shots:
        lo, hi = SPAN.get(s.part_id, (0, 0))
        ok = KIND.get(s.part_id) == "drop" and start_beat(s) >= lo + 8 and start_beat(s) + beats(s) < hi
        if ok and s.part_id == last:
            cur.append(s)
        else:
            if cur:
                runs.append(cur)
            cur = [s] if ok else []
        last = s.part_id if ok else None
    if cur:
        runs.append(cur)
    return runs


def cam_at(e, ts):
    st = np.array([s.start for s in e.shots])
    return np.array([e.shots[i].camera_id for i in np.searchsorted(st, ts, "right") - 1])


def key(e, lo=0.0, hi=float("inf")):
    return [(round(s.start, 6), s.camera_id) for s in e.shots if lo - 1e-6 <= s.start < hi - 1e-6]


# ------------------------------------------------------------------ C1: pace under a shot plan


@pytest.mark.parametrize("cams,plan", [(THREE, "club"), (THREE, "dj"), (TWO, "club")], ids=["3-club", "3-dj", "2-club"])
def test_a_build_cuts_on_every_step_of_its_speed_up_under_a_plan(cams, plan):
    cuts = {round(c.t, 6) for c in candidates(A, EditSettings(plan=plan)) if KIND.get(c.part_id) == "build"}
    for seed in (1, 2, 3):
        e = run(cams, seed, plan=plan)
        got = {round(s.start, 6) for s in e.shots if KIND.get(s.part_id) == "build"}
        assert got == cuts
        lens = collections.Counter(beats(s) for s in e.shots if KIND.get(s.part_id) == "build")
        assert set(lens) == {8, 4, 2}, lens  # a 32-beat build: 16/8/4/2 over quarters of 8 beats


def test_a_drop_opens_on_two_bars_and_no_ratio_hold_slows_it_under_a_plan():
    for seed in (1, 2, 3):
        e = run(THREE, seed, plan="club")
        drop = [s for s in e.shots if KIND.get(s.part_id) == "drop"]
        inside = [s for s in drop if start_beat(s) + beats(s) <= SPAN[s.part_id][1]]
        assert max(beats(s) for s in inside) <= 8  # the rate, or two of them: never 12
        assert not [s for s in drop if "held_ratio" in s.flags]  # three cameras reach the plan's mix by the pick
        assert np.mean([beats(s) for s in inside]) == pytest.approx(4, rel=0.15)  # about the drop's rate
        opens = [s for s in drop if s.cut == "drop"]
        assert len(opens) == 12 and all(beats(s) == 8 for s in opens)  # a drop opens for two bars
        e = run(THREE, seed, plan="club", hero_drops=False)
        opens = [s for s in e.shots if KIND.get(s.part_id) == "drop" and s.cut == "drop"]
        assert all(beats(s) == 4 for s in opens)  # ... or, without the hero opener, at the drop's rate


def test_a_ratio_hold_is_capped_by_the_rate_where_it_is_held():
    # 80/20 with two cameras: the favoured camera holds, but never through a build, and never
    # longer than three shots at the rate of any beat it is held over
    tracks, recs = rig(A, TWO)
    s = EditSettings(plan="even", ratios={"A": 80, "B": 20})
    e = generate(A, tracks, recs, s, 3, A.duration_s)
    rate = {c.beat: c.rate for c in candidates(A, s)}
    held = [x for x in e.shots if "held_ratio" in x.flags]
    assert held
    for x in held:
        b0, b1 = start_beat(x), start_beat(x) + beats(x)
        inside = sorted(b for b in rate if b0 < b < b1)  # the candidates it was held through
        for b, nxt in zip(inside, [*inside[1:], b1]):
            assert nxt - b0 <= 3 * rate[b], x
            assert KIND[next(pid for pid, (lo, hi) in SPAN.items() if lo <= b < hi)] != "build", x


# ------------------------------------------------------------------ C2: camera order and lengths


def test_three_cameras_are_not_a_fixed_rotation_and_still_meet_their_shares():
    seen = set()
    for seed in range(1, 6):
        # (role rules off: they keep the crowd camera off the long shots, which costs it a few points of share)
        e = run(THREE, seed, plan="even", role_rules=False)
        check_valid(e, A.duration_s)
        assert no_repeats(e.shots)
        seq = [s.camera_id for s in e.shots]
        run_len = best = 0
        for i in range(3, len(seq)):  # the longest stretch that just repeats the three shots before
            run_len = run_len + 1 if seq[i] == seq[i - 3] else 0
            best = max(best, run_len)
        assert best <= 9, best
        for c, v in shares(e).items():
            assert v == pytest.approx(1 / 3, abs=0.04), shares(e)
        seen.add(tuple(key(e)))
    assert len(seen) == 5


@pytest.mark.parametrize("cams,settings", [
    (TWO, dict(plan="even")), (THREE, dict(plan="even")), (THREE, dict(plan="club")),
    (TWO, dict(plan="even", energy=2)),
], ids=["2-even", "3-even", "3-club", "2-even-fast"])
def test_shot_lengths_vary_and_never_three_equal_in_a_row_where_the_rate_allows(cams, settings):
    rate = 8 / settings.get("energy", 1)
    settings = {**settings, "kind_overrides": {"drop": KindOverride(rate=8)}}
    for seed in (1, 2, 3):
        e = run(cams, seed, **settings)
        runs = free_drop_shots(e)
        lens = collections.Counter(beats(s) for r in runs for s in r)
        assert set(lens) == {rate / 2, rate, 1.5 * rate, 2 * rate}, lens  # from half to two rates
        assert min(lens.values()) >= 0.05 * sum(lens.values()), lens  # all four are really used
        for r in runs:
            for x, y, z in zip(r, r[1:], r[2:]):
                assert not beats(x) == beats(y) == beats(z), (seed, x.start)


def test_every_cut_still_lands_on_a_candidate_and_the_same_seed_gives_the_same_edit():
    for cams, plan in ((TWO, "even"), (THREE, "club")):
        s = EditSettings(plan=plan)
        allowed = {round(c.t, 9) for c in candidates(A, s, halves=True)} | {0.0}
        forced = {round(c.t, 9) for c in candidates(A, s) if c.forced}
        e = run(cams, 11, plan=plan)
        starts = {round(x.start, 9) for x in e.shots}
        assert starts <= allowed and forced <= starts
        assert run(cams, 11, plan=plan).shots == e.shots


def test_two_cameras_alternate_and_meet_their_shares_through_shot_length():
    for ratios, want in (({}, 0.5), ({"A": 70, "B": 30}, 0.7), ({"A": 30, "B": 70}, 0.3)):
        for seed in (1, 2, 3):
            e = run(TWO, seed, plan="even", ratios=ratios)
            assert no_repeats(e.shots)
            assert shares(e)["A"] == pytest.approx(want, abs=0.05), (ratios, seed, shares(e))


# ------------------------------------------------------------------ C3: re-roll


@pytest.mark.parametrize("cams,plan", [(TWO, "even"), (THREE, "even"), (THREE, "club")], ids=["2-even", "3-even", "3-club"])
def test_a_range_re_roll_differs_for_nearly_every_seed(cams, plan):
    base = run(cams, 7, plan=plan)
    drop = [x for x in base.shots if x.cut == "drop"][2]
    keep = reroll_range(base, drop.start, drop.start + 128 * P)
    gone = [x for x in base.shots if x not in keep]  # the range, widened to whole shots
    w0, w1 = gone[0].start, gone[-1].end
    got = set()
    same = 0
    for seed in range(1, 21):
        e = run(cams, seed, fixed=keep, plan=plan)
        check_valid(e, A.duration_s)
        assert no_repeats(e.shots)
        assert key(e, hi=w0) == key(base, hi=w0) and key(e, lo=w1) == key(base, lo=w1)
        same += key(e, w0, w1) == key(base, w0, w1)
        got.add(tuple(key(e, w0, w1)))
    # two cameras alternate, so only the lengths can differ: fewer ways to cut the same 32 bars
    assert (same <= 3 and len(got) >= 8) if len(cams) == 2 else (same <= 1 and len(got) >= 17), (same, len(got))


# ------------------------------------------------------------------ C4: a lock stays local


@pytest.mark.parametrize("cams,plan", [(TWO, "even"), (THREE, "even"), (THREE, "club")], ids=["2-even", "3-even", "3-club"])
def test_a_hand_picked_shot_leaves_the_other_songs_as_they_were(cams, plan):
    song_end = [640 * (i + 1) * P for i in range(6)]
    ts = np.arange(0, A.duration_s, 0.25)
    after = ts >= song_end[1]
    settled, agree = 0, []
    for seed in range(1, 11):
        base = run(cams, seed, plan=plan)
        x = next(s for s in base.shots if s.start >= 700 * P and beats(s) >= 8)  # early in the second song
        other = next(c for c, _, _ in cams if c != x.camera_id)
        lock = x.model_copy(update={"camera_id": other, "recording_id": f"{other}-r", "locked": True})
        e = run(cams, seed, fixed=[lock], plan=plan)
        assert key(e, hi=song_end[0]) == key(base, hi=song_end[0])  # the song before it
        assert key(e, lo=song_end[3]) == key(base, lo=song_end[3]), seed  # the last two songs, cut for cut
        settled += key(e, lo=song_end[2]) == key(base, lo=song_end[2])  # ... and mostly the one before them
        agree.append(float((cam_at(e, ts)[after] == cam_at(base, ts)[after]).mean()))
    # the song after the locked one may start on another camera and take a few cuts to fall back in
    # (two cameras only take turns: the next song holds one cut to take turns as before, a few bars in)
    assert settled >= 8 and min(agree) >= 0.7 and np.median(agree) >= 0.98, (settled, agree)


FOUR = [*THREE, ("D", "decks", FULL)]
SHORT = realistic(4)[0]


@pytest.mark.parametrize("plan", ["even", "club"])
@pytest.mark.parametrize("cams", [TWO, THREE, FOUR], ids=["2", "3", "4"])
def test_a_locked_cut_changes_no_song_past_the_next_ones_first_shot(cams, plan):
    """For every one of 60 seeds. The song after the locked one may open on another camera, when its own was already
    on screen; with three cameras or more that is one shot, and every song after is cut for cut the same."""
    tracks, recs = rig(SHORT, cams)
    song = [640 * i * P for i in range(5)]
    for seed in range(1, 61):
        def make_it(fixed=()):
            return generate(SHORT, tracks, recs, EditSettings(plan=plan), seed, SHORT.duration_s, fixed)
        base = make_it()
        x = next(s for s in base.shots if s.start >= 700 * P and beats(s) >= 8)
        other = next(c for c, _, _ in cams if c != x.camera_id)
        e = make_it([x.model_copy(update={"camera_id": other, "recording_id": f"{other}-r", "locked": True})])
        assert no_repeats(e.shots) and no_repeats(base.shots), seed
        assert key(e, hi=song[1]) == key(base, hi=song[1]), seed
        assert key(e, lo=song[3]) == key(base, lo=song[3]), seed
        if len(cams) > 2:
            third, was = key(e, song[2], song[3]), key(base, song[2], song[3])
            assert third[0][0] == was[0][0] == round(song[2], 6) and third[1:] == was[1:], seed


# ------------------------------------------------------------------ C5: a re-rolled drop stays a drop


def test_a_re_rolled_range_starting_on_a_drop_keeps_the_drop_cut_and_its_opener():
    base = run(THREE, 7, plan="club")
    drops = [x for x in base.shots if x.cut == "drop"]
    # a drop the DJ can open: not the one on screen just before, nor the one that opened the song's last drop
    i = next(i for i in range(2, len(drops) - 1, 2) if base.shots[base.shots.index(drops[i]) - 1].camera_id != "A")
    d, nxt = drops[i], drops[i + 1]
    keep = reroll_range(base, d.start, nxt.start)
    cams = collections.Counter()
    for seed in range(40):
        e = run(THREE, seed, fixed=keep, plan="club")
        x = next(x for x in e.shots if abs(x.start - d.start) < 1e-6)
        assert x.cut == "drop" and x.rate is None and x.level is None
        cams[x.camera_id] += 1
    assert cams.most_common(1)[0][0] == "A"  # the DJ: hero drops
    # a rate-placed cut that starts a re-rolled range keeps its rate and level too
    b = next(x for x in base.shots if x.cut == "beat" and x.start > nxt.start)
    e = run(THREE, 3, fixed=reroll_range(base, b.start, b.start + 64 * P), plan="club")
    x = next(x for x in e.shots if abs(x.start - b.start) < 1e-6)
    assert (x.cut, x.rate, x.level) == ("beat", b.rate, b.level)


def test_a_verse_a_groove_and_a_hook_do_not_cut_alike():
    """All three share one rate; a verse holds steadier and a hook mixes short shots with long ones. A rate the
    user set is cut the same in all of them."""
    kinds = ("verse", "groove", "hook")
    a = make(3 * 1280, parts=[(k, i * 1280, (i + 1) * 1280) for i, k in enumerate(kinds)])
    tracks, recs = rig(a, THREE)

    def lens(**kw):
        out = {k: [] for k in kinds}
        for seed in range(1, 6):
            for x in generate(a, tracks, recs, EditSettings(plan="even", **kw), seed, a.duration_s).shots[1:]:
                out[kinds[int(x.part_id[1:]) - 1]].append(round((x.end - x.start) / P))
        return out

    got = lens()
    mean = {k: np.mean(v) for k, v in got.items()}
    short = {k: np.mean([x <= 4 for x in v]) for k, v in got.items()}
    assert mean["verse"] > mean["groove"] + 0.4 and mean["groove"] > mean["hook"] + 0.4, mean
    assert short["hook"] > short["groove"] + 0.08 and short["groove"] > short["verse"] + 0.08, short
    assert all(6.4 <= m <= 9.6 for m in mean.values()), mean  # still about the 8 beats the app shows
    fixed = {k: np.mean(v) for k, v in lens(kind_overrides={k: KindOverride(rate=8) for k in kinds}).items()}
    assert all(m == pytest.approx(8, rel=0.06) for m in fixed.values()), fixed
