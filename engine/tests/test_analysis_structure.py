import numpy as np
import pytest

from boothsync.analysis.features import BarFeatures
from boothsync.analysis.grid import Grid, GridBeat
from boothsync.analysis.structure import (
    DROP_MAX_BARS, Drop, Part, Song, energy_curve, find_drops, mix_spans, music_span, parts, songs,
)

FULL = dict(kick=0.9, bass=0.9, low=0.9, loudness=0.9, riser=0.0, other=0.8)
BREAK = dict(kick=0.05, bass=0.05, low=0.05, loudness=0.35, riser=0.0, other=0.2)
P = 60 / 140
RATE = 100


def make(bars, bpm=140.0, unsure=(), contested=()):
    """Grid + per-bar features from a list of feature dicts (one per bar, bar numbers from 1).
    `bpm` is a number or a per-bar list. Lead-in: one bar 0 beat."""
    bpms = [bpm] * len(bars) if np.isscalar(bpm) else list(bpm)
    t = 1.0
    beats = [GridBeat(t=t - 60 / bpms[0], bar=0, beat_in_bar=4, confidence=0.9)]
    tempo, feats = [], []
    for i, f in enumerate(bars):
        p = 60.0 / bpms[i]
        start = t
        for k in range(4):
            beats.append(GridBeat(t=round(t, 6), bar=i + 1, beat_in_bar=k + 1, confidence=0.9))
            t += p
        tempo.append((round(start, 6), bpms[i]))
        feats.append({"vocal": 0.0, **f, "bar": i + 1, "start": round(start, 6), "end": round(t, 6)})
    grid = Grid(beats=beats, tempo=tempo, unsure=list(unsure), contested=list(contested))
    feats = [BarFeatures(**f, unsure=any(a < f["end"] and b > f["start"] for a, b in unsure),
                         contested=any(a < f["end"] and b > f["start"] for a, b in contested))
             for f in feats]
    return grid, feats


def env_for(feats, hits=()):
    """Kick-onset envelope covering the set: (time, height) hits, zero elsewhere."""
    env = np.zeros(int((feats[-1].end + 1) * RATE), dtype=np.float32)
    for t, a in hits:
        i = int(round(t * RATE))
        env[i] = max(env[i], a)
    return env


def fd(feats, grid, hits=()):
    return find_drops(feats, grid, kick_env=env_for(feats, hits), env_rate=RATE)


def build_drop(pre_full=32, breakdown=16, post=32, riser=True):
    bars = [dict(FULL) for _ in range(pre_full)]
    for k in range(breakdown):
        b = dict(BREAK)
        if riser and k >= breakdown - 8:
            b["riser"] = 0.9
            b["loudness"] = 0.35 + 0.05 * (k - breakdown + 8)
        bars.append(b)
    bars += [dict(FULL) for _ in range(post)]
    return bars


def kinds(ps):
    return [(p.kind, p.start, p.end) for p in ps]


def assert_contiguous(ps, feats, joined=True):
    assert ps[0].start == pytest.approx(feats[0].start)
    assert ps[-1].end == pytest.approx(feats[-1].end)
    for a, b in zip(ps, ps[1:]):
        assert a.end == pytest.approx(b.start)
        if joined:
            assert a.kind != b.kind or a.song_id != b.song_id  # adjacent same-kind parts are merged (up to 32 bars)


def promoted(drops):
    return [d.model_copy(update={"promoted": True}) for d in drops]


# ---------------------------------------------------------------- drops

def test_classic_build_then_drop_is_a_visible_full_drop():
    grid, feats = make(build_drop())
    drops = fd(feats, grid)
    assert len(drops) == 1
    d = drops[0]
    assert isinstance(d, Drop)
    assert (d.kind, d.confidence, d.bar) == ("full", "high", 49)
    assert d.t == pytest.approx(feats[48].start)
    assert d.visible and not d.beat_unsure and not d.phase_contested and not d.promoted
    assert d.id


def test_kick_envelope_is_required_and_must_cover_the_set():
    grid, feats = make(build_drop())
    with pytest.raises(TypeError):
        find_drops(feats, grid)  # the envelope is a required keyword argument
    short = np.zeros(int(feats[-1].end * RATE * 0.5), dtype=np.float32)
    with pytest.raises(ValueError):
        find_drops(feats, grid, kick_env=short, env_rate=RATE)


def test_bass_only_return_is_a_possible_drop():
    bars = [dict(FULL) for _ in range(24)]
    bars += [dict(FULL, bass=0.05, low=0.45, loudness=0.7) for _ in range(8)]
    bars += [dict(FULL) for _ in range(24)]
    grid, feats = make(bars)
    drops = fd(feats, grid)
    assert [(d.kind, d.bar) for d in drops] == [("bass_only", 33)]
    assert not drops[0].visible


def test_kick_only_return_is_a_possible_drop():
    bars = [dict(FULL) for _ in range(24)]
    bars += [dict(FULL, kick=0.05, low=0.5, loudness=0.7) for _ in range(8)]
    bars += [dict(FULL) for _ in range(24)]
    grid, feats = make(bars)
    drops = fd(feats, grid)
    assert [(d.kind, d.bar) for d in drops] == [("kick_only", 33)]
    assert not drops[0].visible


def test_candidates_need_four_absent_bars_before():
    bars = [dict(FULL) for _ in range(24)]
    bars += [dict(BREAK) for _ in range(8)] + [dict(FULL)] + [dict(BREAK) for _ in range(3)]
    bars += [dict(FULL) for _ in range(24)]
    grid, feats = make(bars)
    assert all(d.bar != 37 for d in fd(feats, grid))  # only 3 absent bars before bar 37


def test_dj_eq_cut_and_restore_during_a_blend_is_not_a_visible_drop():
    # a 32-bar blend gliding 140 -> 142.5 BPM; the DJ kills the lows for 4 bars mid-blend and
    # brings them back. The mids/highs keep playing (loudness barely moves), no riser.
    n = 96
    bpm = [140.0] * 32 + list(np.linspace(140.0, 142.5, 32)) + [142.5] * 32
    bars = [dict(FULL) for _ in range(n)]
    for i in range(44, 48):
        bars[i] = dict(FULL, kick=0.05, bass=0.05, low=0.05, loudness=0.7)
    grid, feats = make(bars, bpm=bpm)
    drops = fd(feats, grid)
    assert not any(d.kind == "full" and d.confidence == "high" for d in drops)
    assert not any(d.visible for d in drops)
    spans = mix_spans(grid, feats)
    assert any(a <= feats[45].start and b >= feats[46].end for a, b in spans)


def test_eq_cut_without_a_tempo_glide_is_still_not_high():
    # same lows-kill, steady tempo: a short absence with the rest of the mix still loud
    bars = [dict(FULL) for _ in range(40)]
    for i in range(20, 24):
        bars[i] = dict(FULL, kick=0.05, bass=0.05, low=0.05, loudness=0.72)
    grid, feats = make(bars)
    drops = fd(feats, grid)
    assert drops and all(d.confidence != "high" for d in drops)


def test_long_lows_kill_at_steady_tempo_is_not_visible():
    # 8 bars of kick + bass killed by the DJ: loudness falls with the lows, but the arrangement
    # (the "other" stem) plays on and there is no riser -> at most a possible drop
    bars = [dict(FULL) for _ in range(40)]
    for i in range(20, 28):
        bars[i] = dict(FULL, kick=0.05, bass=0.05, low=0.05, loudness=0.6)
    grid, feats = make(bars)
    drops = fd(feats, grid)
    assert drops and not any(d.visible for d in drops)
    assert all(d.confidence != "high" for d in drops)


def test_breakdown_without_riser_is_visible_when_the_arrangement_drops():
    grid, feats = make(build_drop(riser=False))
    assert [d.visible for d in fd(feats, grid)] == [True]


def test_breakdown_with_pads_playing_on_is_visible_when_the_mix_goes_quiet():
    # real breakdowns often keep the pads ("other") up, with no riser; but the whole mix goes near
    # silent at some point (here the bar before the drop), which a DJ low-cut can't do
    bars = build_drop(riser=False)
    for i in range(32, 48):
        bars[i] = dict(BREAK, other=0.9, loudness=0.45)
    bars[47] = dict(BREAK, other=0.4, loudness=0.05)
    grid, feats = make(bars)
    assert [d.visible for d in fd(feats, grid)] == [True]


def test_no_drop_where_energy_returns_gradually():
    bars = [dict(FULL) for _ in range(24)]
    ramp = np.linspace(0.3, 0.9, 12)
    bars += [dict(kick=k, bass=k, low=k, loudness=k, riser=0.0) for k in [0.3] * 8]
    bars += [dict(kick=k, bass=k, low=k, loudness=k, riser=0.0) for k in ramp]
    bars += [dict(FULL) for _ in range(24)]
    grid, feats = make(bars)
    assert fd(feats, grid) == []


def test_staged_return_is_timed_at_the_full_return_plus_a_possible_drop():
    # kick comes back 3 bars before the bass, with the bigger (normalised) step
    bars = build_drop(breakdown=16)
    for i in range(45, 48):
        bars[i] = dict(BREAK, kick=0.95, low=0.5, loudness=0.6)
    for i in range(48, 80):
        bars[i] = dict(FULL, bass=0.7)
    grid, feats = make(bars)
    drops = fd(feats, grid)
    assert [(d.bar, d.kind) for d in drops] == [(46, "kick_only"), (49, "full")]
    assert drops[1].t == pytest.approx(feats[48].start)
    assert not drops[0].visible
    assert drops[1].visible


def test_drop_at_unsure_downbeat_is_timed_at_its_own_kick_onset():
    bars = build_drop()
    _, feats0 = make(bars)
    t_down = feats0[48].start
    grid, feats = make(bars, unsure=[(t_down - 3.0, t_down + 2.0)])
    t_on = t_down + 0.03  # the real downbeat is 30 ms after the (unsure) grid downbeat
    d = fd(feats, grid, [(t_on + k * P, 1.0) for k in range(32)])[0]
    assert d.beat_unsure and d.bar == 49
    assert d.t == pytest.approx(t_on, abs=0.011)
    assert (d.kind, d.confidence) == ("full", "high")
    # no kick onsets to time it by: a drop still, kept at the grid time and never timed
    d2 = fd(feats, grid)[0]
    assert d2.beat_unsure and d2.visible and not d2.timed and d2.t == pytest.approx(t_down)


@pytest.mark.parametrize("early", [0.25, 0.45, 0.5])
def test_unsure_drop_is_not_timed_at_a_fill_before_the_downbeat(early):
    # a pre-drop fill / impact louder than the downbeat kick, early by a 16th / 8th
    bars = build_drop()
    _, feats0 = make(bars)
    t_down = feats0[48].start
    grid, feats = make(bars, unsure=[(t_down - 3.0, t_down + 2.0)])
    hits = [(t_down - early * P, 1.0)] + [(t_down + k * P, 0.6) for k in range(32)]
    d = fd(feats, grid, hits)[0]
    assert d.t == pytest.approx(t_down, abs=0.011)
    # a hit within half a beat before the kick: from the envelope alone it can't be told from a
    # syncopated groove whose "1" precedes an off-beat chain, so the drop is held (never off-beat)
    assert d.visible and not d.timed


@pytest.mark.parametrize("early", [0.75, 1.0, 2.0])
def test_unsure_drop_is_timed_after_a_fill_more_than_half_a_beat_early(early):
    bars = build_drop()
    _, feats0 = make(bars)
    t_down = feats0[48].start
    grid, feats = make(bars, unsure=[(t_down - 3.0, t_down + 2.0)])
    hits = [(t_down - early * P, 1.0)] + [(t_down + k * P, 0.6) for k in range(32)]
    d = fd(feats, grid, hits)[0]
    assert d.timed and d.visible and d.t == pytest.approx(t_down, abs=0.011)


SYNCOPATED = {
    "1 2& 3& 4& + hat 1&": [(0, 1.0), (1.5, 1.0), (2.5, 1.0), (3.5, 1.0), (0.5, 0.4)],
    "1 1& 2& 3& 4&": [(0, 1.0), (0.5, 1.0), (1.5, 1.0), (2.5, 1.0), (3.5, 1.0)],
    "1 2& 3& 4&": [(0, 1.0), (1.5, 1.0), (2.5, 1.0), (3.5, 1.0)],
    "1 2& 3 4&": [(0, 1.0), (1.5, 1.0), (2.0, 1.0), (3.5, 1.0)],
}


@pytest.mark.parametrize("pattern", list(SYNCOPATED))
@pytest.mark.parametrize("late", [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5])
def test_unsure_drop_with_syncopated_kicks_is_never_timed_off_beat(pattern, late):
    # syncopated kicks from the drop on; the unsure grid is late, so the off-beat kick after the
    # "1" sits nearer the grid time and has a chain of off-beat kicks one, two, three beats on
    bars = build_drop()
    _, feats0 = make(bars)
    t_down = feats0[48].start
    grid, feats = make(bars, unsure=[(t_down - 3.0, t_down + 2.0)])
    true = t_down - late * P
    hits = [(true + 4 * b * P + q * P, h) for b in range(8) for q, h in SYNCOPATED[pattern]]
    d = fd(feats, grid, hits)[0]
    assert not d.timed or d.t == pytest.approx(true, abs=0.011)
    assert d.visible


ANDS = [(q + 0.5, 1.0) for q in range(4)]
OTF = [(q, 1.0) for q in range(4)]
OFF_PHASE_HEAD = {
    # (first bar(s), then, n first bars, extra hits every bar)
    "ands x1 -> 4otf": (ANDS, OTF, 1, []),
    "ands x2 -> 4otf": (ANDS, OTF, 2, []),
    "ands x1 (0.8) -> 4otf": ([(q + 0.5, 0.8) for q in range(4)], OTF, 1, []),
    "ands x1 -> 4otf + snare 2,4": (ANDS, OTF, 1, [(1, 0.5), (3, 0.5)]),
    "ands x1 -> 4otf + hats &": (ANDS, OTF, 1, [(q + 0.5, 0.4) for q in range(4)]),
    "2& 3& 4& -> 4otf": (ANDS[1:], OTF, 1, []),
    "1& 2& 3& -> 4otf": (ANDS[:3], OTF, 1, []),
    "16th-late x1 -> 4otf": ([(q + 0.25, 1.0) for q in range(4)], OTF, 1, []),
    "16th-early x1 -> 4otf": ([(q + 0.75, 1.0) for q in range(4)], OTF, 1, []),
}


@pytest.mark.parametrize("pattern", list(OFF_PHASE_HEAD))
@pytest.mark.parametrize("late", [x / 20 for x in range(-9, 10)])
def test_unsure_drop_after_silence_is_never_timed_on_an_off_phase_head(pattern, late):
    # breakdown silence, then a bar (or two) of full-height kicks off the beat (on the "ands" or a
    # 16th late/early), then four-on-the-floor; the unsure grid is off by `late` beats. The head's
    # own chain is a beat apart, nothing comes before it, and the half-beat check only sees the
    # head -- the groove from beat 4 on is out of phase with it, so it must not be timed there
    first, rest, n_first, extra = OFF_PHASE_HEAD[pattern]
    bars = build_drop()
    _, feats0 = make(bars)
    t_down = feats0[48].start
    grid, feats = make(bars, unsure=[(t_down - 3.0, t_down + 2.0)])
    true = t_down - late * P
    hits = [(true + 4 * b * P + q * P, h) for b in range(8) for q, h in (first if b < n_first else rest) + extra]
    d = fd(feats, grid, hits)[0]
    assert not d.timed or d.t == pytest.approx(true, abs=0.011)
    assert d.visible


@pytest.mark.parametrize("late", [0.13, 0.15, 0.2])
def test_unsure_drop_is_not_timed_at_sixteenth_ghosts_when_the_grid_is_late(late):
    # the (unsure) grid downbeat is late by `late` beats; 16th-note ghost hits (0.35) follow
    # every kick, so a ghost sits nearer the grid time than the true kick and also has a chain
    bars = build_drop()
    _, feats0 = make(bars)
    t_down = feats0[48].start
    grid, feats = make(bars, unsure=[(t_down - 3.0, t_down + 2.0)])
    true = t_down - late * P
    hits = [(true + k * P, 1.0) for k in range(32)]
    hits += [(true + k * P + q * P / 4, 0.35) for k in range(32) for q in (1, 2, 3)]
    d = fd(feats, grid, hits)[0]
    assert d.t == pytest.approx(true, abs=0.011)
    assert d.visible and d.timed


@pytest.mark.parametrize("a", [0.3, 0.5, 0.8, 1.2])
@pytest.mark.parametrize("late", [0.25, 0.3, 0.4, 0.45])
def test_unsure_drop_is_never_timed_on_an_off_beat_chain(a, late):
    # off-beat ("and") hits of height `a` leak into the kick band; the unsure grid is late, so the
    # off-beat sits nearer the grid time than the kick
    bars = build_drop()
    _, feats0 = make(bars)
    t_down = feats0[48].start
    grid, feats = make(bars, unsure=[(t_down - 3.0, t_down + 2.0)])
    true = t_down - late * P
    hits = [(true + k * P, 1.0) for k in range(-8, 32)] + [(true + k * P + P / 2, a) for k in range(-8, 32)]
    d = fd(feats, grid, hits)[0]
    off = (d.t - true) / P
    on_beat = abs(off - round(off)) <= 0.1
    assert on_beat or not d.timed
    assert not d.timed or d.t == pytest.approx(true, abs=0.011)
    assert d.visible


def test_unsure_drop_with_weak_off_beats_is_still_timed():
    bars = build_drop()
    _, feats0 = make(bars)
    t_down = feats0[48].start
    grid, feats = make(bars, unsure=[(t_down - 3.0, t_down + 2.0)])
    true = t_down - 0.1 * P
    hits = [(true + k * P, 1.0) for k in range(32)] + [(true + k * P + P / 2, 0.3) for k in range(32)]
    d = fd(feats, grid, hits)[0]
    assert d.timed and d.visible and d.t == pytest.approx(true, abs=0.011)


def test_drop_timed_flag():
    bars = build_drop()
    _, feats0 = make(bars)
    t_down = feats0[48].start
    grid, feats = make(bars)
    assert fd(feats, grid)[0].timed  # a confident grid downbeat
    grid, feats = make(bars, unsure=[(t_down - 3.0, t_down + 2.0)])
    resolved = fd(feats, grid, [(t_down + 0.03 + k * P, 1.0) for k in range(32)])[0]
    unresolved = fd(feats, grid)[0]
    assert resolved.timed and not unresolved.timed
    # the user may promote an untimed drop: it gets its parts, but stays untimed (no cut there)
    pd = promoted([unresolved])
    assert not pd[0].timed
    assert "drop" in {p.kind for p in parts(feats, grid, pd)}


@pytest.mark.parametrize("gap", [5, 6, 8])
def test_long_staged_return_is_still_one_full_drop_plus_a_stage(gap):
    bars = build_drop(breakdown=16)
    for i in range(48 - gap, 48):
        bars[i] = dict(BREAK, kick=0.95, low=0.5, loudness=0.6)
    grid, feats = make(bars)
    drops = fd(feats, grid)
    assert [(d.bar, d.kind) for d in drops] == [(49 - gap, "kick_only"), (49, "full")]
    assert drops[1].visible and not drops[0].visible


def test_staged_join_needs_the_first_stem_to_stay_up():
    # A: kick-only stage (41-44), kick out again (45-48, riser), bass alone (49-56), kick back at 57:
    # the full return is bar 57, not the kickless bass-only bar 49
    b = [dict(FULL) for _ in range(32)] + [dict(BREAK) for _ in range(8)]
    b += [dict(BREAK, kick=0.95, low=0.5, loudness=0.6, other=0.5) for _ in range(4)]
    b += [dict(BREAK, riser=0.9) for _ in range(4)]
    b += [dict(BREAK, bass=0.95, low=0.5, loudness=0.6, other=0.5) for _ in range(8)]
    b += [dict(FULL) for _ in range(24)]
    grid, feats = make(b)
    drops = fd(feats, grid)
    assert [d.bar for d in drops if d.visible] == [57]
    assert next(d for d in drops if d.bar == 49).kind == "bass_only"
    # C: kick stage 41-44, both out 45-48, bass alone 49-52, kick back at 53
    b = [dict(FULL) for _ in range(32)] + [dict(BREAK) for _ in range(8)]
    b += [dict(BREAK, kick=0.95, low=0.5, loudness=0.6) for _ in range(4)]
    b += [dict(BREAK, riser=0.9) for _ in range(4)]
    b += [dict(BREAK, bass=0.95, low=0.5, loudness=0.6) for _ in range(4)]
    b += [dict(FULL) for _ in range(24)]
    grid, feats = make(b)
    drops = fd(feats, grid)
    assert [d.bar for d in drops if d.visible] == [53]
    assert all(d.kind != "full" for d in drops if d.bar < 53)


def test_staged_join_when_the_first_stem_stays_up():
    # B: the kick comes back at 41 and stays; the bass joins at 49 -> full drop at 49
    b = [dict(FULL) for _ in range(32)] + [dict(BREAK) for _ in range(8)]
    b += [dict(BREAK, kick=0.95, low=0.5, loudness=0.6, other=0.5) for _ in range(8)]
    b += [dict(FULL) for _ in range(24)]
    grid, feats = make(b)
    drops = fd(feats, grid)
    assert [(d.bar, d.kind) for d in drops] == [(41, "kick_only"), (49, "full")]
    assert drops[1].visible


def test_kick_envelope_must_reach_the_end_of_the_last_bar():
    grid, feats = make(build_drop())
    env = np.zeros(int((feats[-1].start + 0.2) * RATE), dtype=np.float32)
    with pytest.raises(ValueError):
        find_drops(feats, grid, kick_env=env, env_rate=RATE)


def test_unsure_drop_with_only_an_off_beat_hit_is_not_timed():
    bars = build_drop()
    _, feats0 = make(bars)
    t_down = feats0[48].start
    grid, feats = make(bars, unsure=[(t_down - 3.0, t_down + 2.0)])
    d = fd(feats, grid, [(t_down - 0.2 * P, 1.0)])[0]  # one hit, no beat chain after it
    assert not d.timed and d.t == pytest.approx(t_down)


def test_drop_in_contested_span_takes_its_bar_phase_from_the_onset():
    bars = build_drop()
    _, feats0 = make(bars)
    t_down = feats0[48].start
    grid, feats = make(bars, contested=[(t_down - 8 * P, t_down + 8 * P)])
    t_real = t_down - 2 * P  # kick + bass really come back on the grid's beat 3 of bar 48
    d = fd(feats, grid, [(t_real + k * P, 1.0) for k in range(40)])[0]
    assert d.phase_contested and not d.beat_unsure
    assert d.t == pytest.approx(t_real, abs=1e-3)  # beat timing is trusted: the grid beat itself
    assert d.kind == "full" and d.visible
    # no onsets to resolve the phase: at the grid's bar line, not timed
    d2 = fd(feats, grid)[0]
    assert d2.phase_contested and not d2.timed and d2.t == pytest.approx(t_down)


def test_drop_both_unsure_and_contested_resolves_phase_then_timing():
    bars = build_drop()
    _, feats0 = make(bars)
    t_down = feats0[48].start
    unsure, contested = [(t_down - 3.0, t_down + 2.0)], [(t_down - 8 * P, t_down + 8 * P)]
    grid, feats = make(bars, unsure=unsure, contested=contested)
    t_real = t_down - 2 * P + 0.02  # two beats early, and 20 ms late on its (unsure) grid beat
    d = fd(feats, grid, [(t_real + k * P, 1.0) for k in range(40)])[0]
    assert d.beat_unsure and d.phase_contested
    assert d.t == pytest.approx(t_real, abs=0.011)
    assert d.visible
    # kicks that never stop (no beat without a hit before the return) leave the phase unresolved
    d2 = fd(feats, grid, [(t_down + (k - 12) * P, 1.0) for k in range(60)])[0]
    assert not d2.timed


def test_drops_need_four_sustained_bars():
    bars = [dict(FULL) for _ in range(16)] + [dict(BREAK) for _ in range(12)]
    bars += [dict(FULL) for _ in range(2)] + [dict(BREAK) for _ in range(12)]
    grid, feats = make(bars)
    assert fd(feats, grid) == []


def test_two_drops_get_distinct_ids_in_time_order():
    bars = build_drop(post=32) + build_drop(pre_full=0, post=16)
    grid, feats = make(bars)
    drops = fd(feats, grid)
    assert [d.bar for d in drops] == [49, 97]
    assert len({d.id for d in drops}) == 2


# ---------------------------------------------------------------- drop shapes (audit N3, N4)

def test_a_return_that_ramps_up_over_a_bar_lands_where_it_reaches_its_level():
    # kick and bass at half level for one bar, then full: the drop is the full bar, not the ramp bar
    bars = build_drop()
    bars[48] = dict(BREAK, kick=0.5, bass=0.5, low=0.5, loudness=0.6, riser=0.9)
    grid, feats = make(bars)
    drops = fd(feats, grid)
    assert [(d.bar, d.kind, d.confidence) for d in drops] == [(50, "full", "high")]
    # two ramp bars: still the bar it lands on
    bars = build_drop()
    bars[48] = dict(BREAK, kick=0.4, bass=0.4, low=0.4, loudness=0.5, riser=0.9)
    bars[49] = dict(BREAK, kick=0.65, bass=0.65, low=0.65, loudness=0.7, riser=0.9)
    grid, feats = make(bars)
    assert [(d.bar, d.kind, d.visible) for d in fd(feats, grid)] == [(51, "full", True)]


def roll_build(kick, gap_low=0.5, before=24):
    """A groove, then 8 bars with the bass out and the kick at `kick` (per bar), then the groove."""
    bars = [dict(FULL) for _ in range(before)]
    bars += [dict(FULL, bass=0.05, kick=k, low=0.9 * k, loudness=0.7) for k in kick]
    bars[-1]["low"] = gap_low
    return bars + [dict(FULL) for _ in range(24)]


def test_a_kick_roll_build_is_a_visible_drop_where_the_bass_returns():
    # the kick never leaves: it rolls up through the build and breaks off in the last bar
    grid, feats = make(roll_build([0.7, 0.7, 0.7, 0.75, 0.8, 0.9, 1.0, 0.6]))
    drops = fd(feats, grid)
    assert [(d.bar, d.kind, d.shape, d.confidence) for d in drops] == [(33, "full", "roll", "high")]
    assert drops[0].visible and drops[0].absence_bars == 8


def test_a_bass_swap_under_a_steady_kick_is_not_a_kick_roll_drop():
    # the next track's kick plays on steadily while the basses are swapped, with a bar's gap before
    # the bass comes in: a DJ's transition, a possible drop at most
    grid, feats = make(roll_build([0.9] * 7 + [0.05], gap_low=0.05))
    drops = fd(feats, grid)
    assert drops and not any(d.visible for d in drops)
    assert all(d.shape != "roll" for d in drops)
    # a moving kick with no breath before the bass (the low band doesn't dip, nothing steps up): no roll either
    grid, feats = make(roll_build([0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.0, 1.0], gap_low=0.9))
    assert not any(d.visible for d in fd(feats, grid))


def short_break(n=2, other=0.1, after=None, riser=0.0):
    bars = [dict(FULL) for _ in range(32)]
    if riser:
        for i in range(26, 30):
            bars[i] = dict(FULL, riser=riser)
    bars += [dict(BREAK, other=other, loudness=0.4) for _ in range(n)]
    return bars + [dict(after or FULL) for _ in range(24)]


@pytest.mark.parametrize("n", [1, 2, 3])
def test_a_short_break_where_everything_stops_is_a_visible_drop(n):
    grid, feats = make(short_break(n))
    drops = fd(feats, grid)
    assert [(d.bar, d.kind, d.shape, d.visible, d.absence_bars) for d in drops] == [(33 + n, "full", "break", True, n)]


def test_a_short_break_that_comes_back_harder_is_a_visible_drop():
    bars = short_break(2, other=0.8, after=dict(FULL))
    for i in range(32):
        bars[i] = dict(FULL, kick=0.7, bass=0.7, low=0.7)  # the groove before is 4 dB under what comes back
    grid, feats = make(bars)
    assert [(d.bar, d.shape, d.visible) for d in fd(feats, grid)] == [(35, "break", True)]


def test_a_fill_is_not_a_drop():
    # the lows out for a bar or two with the rest playing on and the same groove after: a fill, or a DJ's cut
    for n in (1, 2, 3):
        grid, feats = make(short_break(n, other=0.8))
        assert fd(feats, grid) == []
    # a fill that only thins the kick (it never really stops) is not a break, whatever else stops
    bars = short_break(1, other=0.0)
    bars[32] = dict(BREAK, kick=0.3, bass=0.05, low=0.25, other=0.0, loudness=0.5)
    grid, feats = make(bars)
    assert fd(feats, grid) == []


def test_a_short_break_the_track_only_built_into_is_a_possible_drop():
    grid, feats = make(short_break(2, other=0.8, riser=0.9))
    drops = fd(feats, grid)
    assert [(d.bar, d.shape) for d in drops] == [(35, "break")] and not drops[0].visible


def test_a_return_that_breaks_off_again_is_the_tease_before_the_real_drop():
    # 6 bars of groove after the breakdown, a 2-bar stop, then the drop that holds
    bars = build_drop(post=6) + [dict(BREAK, other=0.1, loudness=0.3) for _ in range(2)] + [dict(FULL) for _ in range(24)]
    grid, feats = make(bars)
    drops = fd(feats, grid)
    assert [d.bar for d in drops if d.visible] == [57]
    assert next(d for d in drops if d.bar == 49).confidence == "medium"


def test_a_one_bar_tease_of_the_bass_in_the_build_is_bridged():
    # the bass shows for one bar two bars before the drop: the 4 bars before still count as absent
    bars = build_drop()
    bars[46] = dict(BREAK, bass=0.9, low=0.6, loudness=0.6, riser=0.9)
    grid, feats = make(bars)
    assert [(d.bar, d.kind, d.visible) for d in fd(feats, grid)] == [(49, "full", True)]


def test_the_arrangement_cutting_out_in_the_bar_before_is_not_a_low_cut():
    # pads up through the breakdown, no riser, never near silent -- but they cut out for the last bar
    bars = build_drop(riser=False)
    for i in range(32, 48):
        bars[i] = dict(BREAK, other=0.9, loudness=0.5) if i >= 40 else dict(FULL)
    grid, feats = make(bars)
    assert not fd(feats, grid)[0].visible  # nothing a DJ's low-cut couldn't do
    bars[47] = dict(BREAK, other=0.1, loudness=0.4)
    grid, feats = make(bars)
    assert [d.visible for d in fd(feats, grid)] == [True]


def test_a_long_breakdown_is_not_a_low_cut_when_the_beat_comes_back_whole():
    # 16 bars with no low end, the pads up and no riser: no DJ holds the lows out for that long
    bars = build_drop(riser=False)
    for i in range(32, 48):
        bars[i] = dict(BREAK, other=0.9, loudness=0.5)
    grid, feats = make(bars)
    assert [d.bar for d in fd(feats, grid) if d.visible] == [49]
    # a beat back at half its level is the next build starting, not the chorus
    for i in range(48, 80):
        bars[i] = dict(FULL, kick=0.6, bass=0.7, low=0.66)
    grid, feats = make(bars)
    assert not any(d.visible for d in fd(feats, grid))


def test_a_break_the_groove_winds_down_into_did_not_come_back_harder():
    # the kick is out a bar before the bass is: that bar is part of the stop, not the groove to compare with
    bars = [dict(FULL) for _ in range(32)] + [dict(FULL, kick=0.0, bass=0.35, low=0.25), dict(FULL, kick=0.0, bass=0.1, low=0.05)]
    grid, feats = make(bars + [dict(FULL, low=0.95) for _ in range(24)])
    assert not any(d.visible for d in fd(feats, grid))


# ---------------------------------------------------------------- energy

def test_energy_curve_is_per_bar_smoothed_and_bounded():
    grid, feats = make(build_drop())
    e = energy_curve(feats)
    assert [b for b, _ in e] == [f.bar for f in feats]
    v = np.array([x for _, x in e])
    assert ((v >= 0) & (v <= 1)).all()
    assert v[10] > 0.8 and v[40] < 0.3 and v[70] > 0.8
    assert abs(v[48] - v[47]) < 0.5  # smoothed: no full-scale step in one bar


# ---------------------------------------------------------------- parts

def test_parts_build_and_drop_around_a_drop():
    grid, feats = make(build_drop(pre_full=32, breakdown=24, post=32))
    drops = fd(feats, grid)
    ps = parts(feats, grid, drops)
    assert all(isinstance(p, Part) for p in ps)
    assert_contiguous(ps, feats)
    k = kinds(ps)
    # 24-bar breakdown: the last 16 bars are the build, the 8 before it are calm (a breakdown);
    # the 32 groove bars before the song's first build are its intro
    assert [x[0] for x in k] == ["intro", "breakdown", "build", "drop"]
    assert k[2][1] == pytest.approx(feats[40].start) and k[2][2] == pytest.approx(feats[56].start)
    assert k[3][1] == pytest.approx(drops[0].t)
    assert len({p.id for p in ps}) == len(ps)


def test_drop_part_is_at_most_drop_max_bars_then_groove():
    grid, feats = make(build_drop(post=48))
    ps = parts(feats, grid, fd(feats, grid))
    # the groove before the first build is the intro, the groove after the last drop the outro
    assert [p.kind for p in ps] == ["intro", "build", "drop", "outro"]
    assert ps[2].start == pytest.approx(feats[48].start)
    assert ps[2].end == pytest.approx(feats[48 + DROP_MAX_BARS].start)


def test_drop_part_ends_early_when_energy_falls():
    bars = build_drop(post=12) + [dict(BREAK, loudness=0.3) for _ in range(16)]
    grid, feats = make(bars)
    ps = parts(feats, grid, fd(feats, grid))
    d = next(p for p in ps if p.kind == "drop")
    assert feats[56].start <= d.end <= feats[62].start  # around the fall, far before 32 bars
    assert [p.kind for p in ps][-2:] == ["drop", "outro"]  # the calm after the last drop


def test_possible_drops_make_no_drop_or_build_parts():
    bars = [dict(FULL) for _ in range(24)]
    bars += [dict(FULL, bass=0.05, low=0.45, loudness=0.7) for _ in range(8)]
    bars += [dict(FULL) for _ in range(24)]
    grid, feats = make(bars)
    drops = fd(feats, grid)
    assert drops and not any(d.visible for d in drops)
    assert {p.kind for p in parts(feats, grid, drops)} <= {"intro", "groove", "breakdown", "outro"}
    # promoted by the user, it gets its parts
    assert "drop" in {p.kind for p in parts(feats, grid, promoted(drops))}


def test_a_build_never_starts_before_the_previous_drops_hold_ends():
    bars = [dict(FULL) for _ in range(24)] + [dict(BREAK) for _ in range(8)] + [dict(FULL) for _ in range(4)]
    bars += [dict(BREAK) for _ in range(4)] + [dict(FULL) for _ in range(24)]
    grid, feats = make(bars)
    drops = promoted(fd(feats, grid))
    assert [d.bar for d in drops] == [33, 41]
    ps = parts(feats, grid, drops)
    first = next(p for p in ps if p.kind == "drop")
    assert first.start == pytest.approx(feats[32].start) and first.end == pytest.approx(feats[36].start)
    b2 = [p for p in ps if p.kind == "build" and p.start >= feats[32].start]
    assert b2 and b2[0].start == pytest.approx(feats[36].start)


def test_a_short_breakdown_is_the_build():
    grid, feats = make(build_drop(pre_full=32, breakdown=4, post=32))
    drops = fd(feats, grid)
    ps = parts(feats, grid, promoted(drops))
    b = [p for p in ps if p.kind == "build"]
    assert len(b) == 1 and b[0].start == pytest.approx(feats[32].start) and b[0].end == pytest.approx(feats[36].start)


def test_techno_without_drops_gets_energy_parts_only():
    rng = np.random.default_rng(1)
    bars = []
    for i in range(96):
        lvl = 0.85 + 0.05 * rng.standard_normal()
        if 40 <= i < 56:  # a long low-energy stretch: kick thins, bass and loudness down, no gap
            lvl = 0.3 + 0.05 * rng.standard_normal()
        if 56 <= i < 64:  # energy comes back gradually
            lvl = 0.3 + (i - 55) * 0.07
        lvl = float(np.clip(lvl, 0, 1))
        bars.append(dict(kick=max(lvl, 0.5), bass=lvl, low=lvl, loudness=lvl, riser=0.0))
    grid, feats = make(bars)
    drops = fd(feats, grid)
    assert drops == []
    ps = parts(feats, grid, drops)
    assert_contiguous(ps, feats, joined=False)
    assert {p.kind for p in ps} <= {"breakdown", "groove"}  # calm mid-song (not at its start / end)
    calm = [p for p in ps if p.kind == "breakdown"]
    assert len(calm) == 1
    assert calm[0].start <= feats[41].start and calm[0].end >= feats[54].end


def test_a_short_dip_is_not_a_breakdown():
    bars = [dict(FULL) for _ in range(20)] + [dict(FULL, low=0.2, loudness=0.3, bass=0.4) for _ in range(4)]
    bars += [dict(FULL) for _ in range(20)]
    grid, feats = make(bars)
    ps = parts(feats, grid, fd(feats, grid))
    assert {p.kind for p in ps} == {"groove"}


def test_tempo_glide_is_a_mix_part():
    bpm = [140.0] * 48 + list(np.linspace(140.0, 143.0, 24)) + [143.0] * 48
    grid, feats = make([dict(FULL) for _ in range(120)], bpm=bpm)
    ps = parts(feats, grid, [])
    mix = [p for p in ps if p.kind == "mix"]
    assert len(mix) == 1
    assert mix[0].start <= feats[56].start and mix[0].end >= feats[70].end  # on phrase lines
    assert mix[0].end - mix[0].start < 48 * 4 * 60 / 140  # the glide and its edges, not the whole set


def test_parts_carry_song_ids_and_split_at_song_boundaries():
    bpm = [140.0] * 64 + list(np.linspace(140.0, 143.0, 16)) + [143.0] * 64
    grid, feats = make([dict(FULL) for _ in range(144)], bpm=bpm)
    mix = mix_spans(grid, feats)
    ss = songs(grid, feats, mix)
    ps = parts(feats, grid, [], song_list=ss)
    assert {p.song_id for p in ps} == {s.id for s in ss}
    for p in ps:
        s = next(s for s in ss if s.id == p.song_id)
        assert s.start - 1e-6 <= p.start and p.end <= s.end + 1e-6


# ---------------------------------------------------------------- songs

def test_tempo_change_is_a_song_boundary():
    bpm = [140.0] * 64 + list(np.linspace(140.0, 143.0, 16)) + [143.0] * 64
    grid, feats = make([dict(FULL) for _ in range(144)], bpm=bpm)
    ss = songs(grid, feats, mix_spans(grid, feats))
    assert len(ss) == 2 and all(isinstance(s, Song) for s in ss)
    assert ss[0].bpm == pytest.approx(140.0, abs=0.2) and ss[1].bpm == pytest.approx(143.0, abs=0.2)
    assert feats[63].start <= ss[1].start <= feats[81].start  # inside the transition
    assert ss[0].end == ss[1].start
    assert ss[0].start == pytest.approx(feats[0].start) and ss[-1].end == pytest.approx(feats[-1].end)
    assert any(f.start == pytest.approx(ss[1].start) for f in feats)  # on a downbeat


def test_small_or_slow_tempo_moves_are_not_song_boundaries():
    n = 400
    bpm = list(139.0 + 2.0 * np.arange(n) / n + 0.3 * np.sin(np.arange(n) / 3))  # slow ramp + wobble
    bpm[200:240] = [b + 1.0 for b in bpm[200:240]]  # a 1 BPM bump: under the 1.5 BPM bar
    grid, feats = make([dict(FULL) for _ in range(n)], bpm=bpm)
    assert len(songs(grid, feats, mix_spans(grid, feats))) == 1


def test_brief_tempo_excursion_is_not_a_song_boundary():
    bpm = [140.0] * 200
    bpm[100:108] = [178.0] * 8  # a lock-up / nudge, not sustained
    grid, feats = make([dict(FULL) for _ in range(200)], bpm=bpm)
    assert len(songs(grid, feats, [])) == 1


def test_tempo_inside_unsure_spans_is_ignored():
    bpm = [140.0] * 60 + [175.0] * 40 + [140.0] * 60  # the middle is a tracking failure
    _, f0 = make([dict(FULL) for _ in range(160)], bpm=bpm)
    grid, feats = make([dict(FULL) for _ in range(160)], bpm=bpm, unsure=[(f0[60].start, f0[99].end)])
    ss = songs(grid, feats, [])
    assert len(ss) == 1 and ss[0].bpm == pytest.approx(140.0)


def test_novelty_needs_a_mix_region_to_split_songs():
    grid, feats = make([dict(FULL) for _ in range(160)])
    nov = np.zeros(160)
    nov[50] = 1.0
    nov[110] = 1.0
    mix = [(feats[105].start, feats[115].end)]
    ss = songs(grid, feats, mix, novelty=nov)
    assert len(ss) == 2 and ss[1].start == pytest.approx(feats[110].start)
    assert len(songs(grid, feats, [], novelty=nov)) == 1


def test_songs_are_never_shorter_than_a_minimum():
    bpm = [140.0] * 64 + [143.0] * 20 + [146.0] * 64
    grid, feats = make([dict(FULL) for _ in range(148)], bpm=bpm)
    ss = songs(grid, feats, mix_spans(grid, feats))
    assert all(sum(1 for f in feats if s.start <= f.start < s.end) >= 32 for s in ss)


# ---------------------------------------------------------------- music span

SR = 11025


def _kick_music(seconds, rng, bpm=140.0):
    n = int(seconds * SR)
    x = np.zeros(n)
    kt = np.arange(int(0.12 * SR)) / SR
    kick = np.sin(2 * np.pi * 60 * kt) * np.exp(-kt * 30)
    p = 60 / bpm
    for k in range(int(seconds / p)):
        a = int(k * p * SR)
        m = min(len(kick), n - a)
        x[a : a + m] += 0.8 * kick[:m]
    tt = np.arange(n) / SR
    x += 0.2 * np.sin(2 * np.pi * 55 * tt) + 0.05 * rng.standard_normal(n)
    return x


def _talking(seconds, rng):
    """Speech-like: irregular syllable bursts of band-limited noise with a voiced 120-200 Hz buzz."""
    n = int(seconds * SR)
    x = np.zeros(n)
    t = 0.0
    while t < seconds - 0.5:
        d = rng.uniform(0.08, 0.3)
        a, b = int(t * SR), int((t + d) * SR)
        tt = np.arange(b - a) / SR
        f0 = rng.uniform(110, 200)
        env = np.sin(np.pi * np.arange(b - a) / (b - a))
        x[a:b] += 0.5 * env * (np.sign(np.sin(2 * np.pi * f0 * tt)) * 0.5 + 0.3 * rng.standard_normal(b - a))
        t += d + rng.uniform(0.02, 0.6) * (1 + (rng.random() < 0.15) * 3)
    return x


def test_music_span_skips_silent_intro_and_talking_outro():
    rng = np.random.default_rng(3)
    x = np.concatenate([1e-4 * rng.standard_normal(20 * SR), _kick_music(60, rng), _talking(25, rng)])
    s, e = music_span(x, SR)
    assert s == pytest.approx(20.0, abs=0.5)
    assert e == pytest.approx(80.0, abs=1.0)


def test_music_span_skips_talking_intro():
    rng = np.random.default_rng(4)
    x = np.concatenate([_talking(30, rng), _kick_music(60, rng)])
    s, e = music_span(x, SR)
    assert s == pytest.approx(30.0, abs=1.0)
    assert e == pytest.approx(90.0, abs=0.5)


def test_music_span_of_all_music_is_the_whole_file():
    rng = np.random.default_rng(5)
    x = _kick_music(45, rng)
    assert music_span(x, SR) == pytest.approx((0.0, 45.0), abs=0.5)


def test_music_span_of_silence_is_empty():
    s, e = music_span(np.zeros(10 * SR), SR)
    assert e <= s


# ---------------------------------------------------------------- section names (3.0)

from boothsync.analysis.structure import (  # noqa: E402
    INTRO_MAX_BARS, MIN_SONG_BARS, SONG_MAYBE, SONG_SURE, VOCAL_REL_DB, _sections, song_bounds,
)


def section_feats(n, vocal=None, tone=None):
    """n bars of plain features; `vocal` = per-bar vocal_rel (dB) or None (analysed before 3.0)."""
    return [BarFeatures(bar=i + 1, start=float(i), end=float(i + 1), kick=0.8, bass=0.8, low=0.8, riser=0.0,
                        vocal=0.0, loudness=0.8, other=0.8,
                        vocal_rel=None if vocal is None else vocal[i], tone=[] if tone is None else tone[i])
               for i in range(n)]


def labels(*runs):
    return np.array([k for k, n in runs for _ in range(n)], dtype=object)


def run_kinds(out):
    res = []
    for k in out:
        if res and res[-1][0] == k:
            res[-1][1] += 1
        else:
            res.append([k, 1])
    return [tuple(r) for r in res]


def sections(lab, song_of=None, vocal=None, tone=None):
    n = len(lab)
    return run_kinds(_sections(lab, section_feats(n, vocal, tone), song_of or ["s1"] * n, np.full(n, 0.6)))


def test_sections_intro_breakdown_outro_around_the_drops():
    lab = labels(("groove", 8), ("calm", 8), ("build", 8), ("drop", 16), ("calm", 8), ("drop", 8), ("groove", 8))
    # soft bars before the first build: intro; calm between drops: breakdown; after the last drop: outro
    assert sections(lab) == [("intro", 16), ("build", 8), ("drop", 16), ("breakdown", 8), ("drop", 8), ("outro", 8)]


def test_sections_intro_and_outro_are_at_most_32_bars():
    lab = labels(("groove", 40), ("build", 8), ("drop", 16), ("calm", 40))
    assert INTRO_MAX_BARS == 32
    assert sections(lab) == [("intro", 32), ("groove", 8), ("build", 8), ("drop", 16), ("breakdown", 8), ("outro", 32)]


def test_sections_of_a_song_without_a_drop_name_only_its_calm_start_and_end():
    lab = labels(("calm", 8), ("groove", 32), ("calm", 8), ("groove", 16), ("calm", 8))
    assert sections(lab) == [("intro", 8), ("groove", 32), ("breakdown", 8), ("groove", 16), ("outro", 8)]
    assert sections(labels(("groove", 64))) == [("groove", 64)]  # no calm: no intro or outro


def test_sections_are_named_song_by_song():
    lab = labels(("groove", 8), ("build", 8), ("drop", 16), ("groove", 8),
                 ("groove", 8), ("build", 8), ("drop", 16), ("groove", 8))
    song_of = ["s1"] * 40 + ["s2"] * 40
    assert sections(lab, song_of) == [("intro", 8), ("build", 8), ("drop", 16), ("outro", 8),
                                      ("intro", 8), ("build", 8), ("drop", 16), ("outro", 8)]


def test_a_sung_stretch_of_the_groove_is_a_verse():
    lab = labels(("groove", 8), ("build", 8), ("drop", 8), ("groove", 40), ("drop", 8), ("groove", 8))
    vocal = [-20.0] * 80
    vocal[40:52] = [-3.0] * 12  # sung bars 41-52, well above VOCAL_REL_DB
    assert VOCAL_REL_DB > -20.0 and VOCAL_REL_DB < -3.0
    out = sections(lab, vocal=vocal)
    # the 4-bar mean (one bar before, two after) is over the line on bars 40-50
    assert out == [("intro", 8), ("build", 8), ("drop", 8), ("groove", 16), ("verse", 11), ("groove", 13),
                   ("drop", 8), ("outro", 8)]
    # too short to be a verse
    short = [-20.0] * 80
    short[40:45] = [-3.0] * 5
    assert ("verse" in {k for k, _ in sections(lab, vocal=short)}) is False
    # analysed before 3.0 (no vocal level): the groove stays groove
    assert "verse" not in {k for k, _ in sections(lab)}


def test_a_sliver_joins_its_neighbour():
    # a 2-bar groove between drops joins the drop before it; a 2-bar intro (first run) joins the build after it
    lab = labels(("groove", 2), ("build", 8), ("drop", 16), ("groove", 2), ("drop", 8), ("groove", 8))
    assert sections(lab) == [("build", 10), ("drop", 26), ("outro", 8)]
    # a sliver of an outro before the next song joins the drop before it
    lab = labels(("build", 8), ("drop", 16), ("groove", 1), ("groove", 8), ("build", 8), ("drop", 16))
    song_of = ["s1"] * 25 + ["s2"] * 32
    assert sections(lab, song_of) == [("build", 8), ("drop", 17), ("intro", 8), ("build", 8), ("drop", 16)]


def test_parts_name_sections_from_the_vocal_level():
    bars = [dict(FULL, vocal_rel=-20.0) for _ in range(32)] + [dict(BREAK, vocal_rel=-20.0) for _ in range(16)]
    bars += [dict(FULL, vocal_rel=-20.0) for _ in range(40)] + [{**FULL, "vocal": 0.9, "vocal_rel": -3.0} for _ in range(16)]
    bars += [dict(FULL, vocal_rel=-20.0) for _ in range(8)] + [dict(BREAK, vocal_rel=-20.0) for _ in range(16)]
    bars += [dict(FULL, vocal_rel=-20.0) for _ in range(16)]
    grid, feats = make(bars)
    ps = parts(feats, grid, promoted(fd(feats, grid)))
    assert_contiguous(ps, feats)
    # the sung bars after the first drop's 32 are a verse inside the groove between the drops
    assert [p.kind for p in ps] == ["intro", "build", "drop", "groove", "verse", "groove", "build", "drop"]
    v = ps[4]
    assert v.start == pytest.approx(feats[88].start) and v.end == pytest.approx(feats[104].start)
    # the same set analysed before 3.0 (no vocal level): no verse
    old = [f.model_copy(update={"vocal_rel": None}) for f in feats]
    assert [p.kind for p in parts(old, grid, promoted(fd(old, grid)))] == ["intro", "build", "drop", "groove", "build", "drop"]


# ---------------------------------------------------------------- song bounds from the tone

def two_tracks(n_a=128, n_b=128, seed=3):
    rng = np.random.default_rng(seed)
    base_a, base_b = rng.normal(0, 1, 25), rng.normal(0, 1, 25)
    tone = [list(base_a + 0.3 * rng.standard_normal(25)) for _ in range(n_a)]
    tone += [list(base_b + 0.3 * rng.standard_normal(25)) for _ in range(n_b)]
    return tone


def test_song_bounds_splits_two_tracks_by_their_tone():
    tone = two_tracks()
    feats = section_feats(len(tone), tone=tone)
    b = song_bounds(feats)
    assert len(b) == 1
    i, clarity = b[0]
    assert i == 128 and clarity >= SONG_SURE


def test_song_bounds_moves_a_boundary_to_the_start_of_a_nearby_drops_build():
    tone = two_tracks()
    feats = section_feats(len(tone), tone=tone)
    drop = Drop(id="d", t=feats[134].start, bar=135, confidence="high", kind="full", absence_bars=8)
    assert song_bounds(feats, [drop])[0][0] == 126  # the drop at bar index 134 less its 8-bar build
    hidden = drop.model_copy(update={"confidence": "low", "kind": "kick_only"})  # a possible drop: no snap
    assert not hidden.visible and song_bounds(feats, [hidden])[0][0] == 128


def test_song_bounds_one_track_or_no_tone_is_no_boundary():
    rng = np.random.default_rng(4)
    base = rng.normal(0, 1, 25)
    one = [list(base + 0.3 * rng.standard_normal(25)) for _ in range(256)]
    # longer than a song (SONG_MAX_BARS) so it must be cut somewhere, but the cut is faint
    assert all(c < SONG_MAYBE for _, c in song_bounds(section_feats(256, tone=one)))
    assert song_bounds(section_feats(256)) == []  # analysed before 3.0
    assert song_bounds(section_feats(MIN_SONG_BARS, tone=one[:MIN_SONG_BARS])) == []  # shorter than two songs


def test_song_bounds_splits_two_short_different_tracks():
    # under SONG_MAX_BARS together: nothing forces a cut, the tone alone must
    tone = two_tracks(96, 96)
    b = song_bounds(section_feats(len(tone), tone=tone))
    assert len(b) == 1 and abs(b[0][0] - 96) <= 1 and b[0][1] >= SONG_SURE  # within a bar: the tone is smoothed over 4


def test_a_sliver_opening_a_song_never_takes_the_last_songs_kind():
    lab = labels(("build", 8), ("drop", 16), ("groove", 2), ("build", 8), ("drop", 16))
    song_of = ["s1"] * 24 + ["s2"] * 26
    # the 2 groove bars open song 2: they join its build, not song 1's drop
    assert sections(lab, song_of) == [("build", 8), ("drop", 16), ("build", 10), ("drop", 16)]


# ---------------------------------------------------------------- audit N6, N7

def many_tracks(lengths, seed=7, spread=0.3):
    rng = np.random.default_rng(seed)
    tone, cuts = [], []
    for n in lengths:
        base = rng.normal(0, 1, 25)
        tone += [list(base + spread * rng.standard_normal(25)) for _ in range(n)]
        cuts.append(len(tone))
    return tone, cuts[:-1]


def test_song_bounds_finds_every_change_in_a_long_set_of_uneven_tracks():
    # N6: the summed similarity of a song grows with the square of its length, so two songs merged
    # into one long one outscored the two apart and changes went missing (37 of 59 on ideal data)
    lengths = [64, 180, 96, 48, 200, 120, 72, 160, 56, 144, 88, 190, 64, 110, 76, 150]
    tone, cuts = many_tracks(lengths)
    found = [i for i, c in song_bounds(section_feats(len(tone), tone=tone)) if c >= SONG_SURE]
    assert len(found) == len(cuts)
    assert all(any(abs(c - f) <= 2 for f in found) for c in cuts)


def test_song_bounds_does_not_split_a_track_at_its_own_sections():
    # one track whose breakdown sounds a little unlike its groove, then another track: one boundary
    rng = np.random.default_rng(5)
    a, b = rng.normal(0, 1, 25), rng.normal(0, 1, 25)
    a2 = a + 0.4 * rng.normal(0, 1, 25)
    tone = [list(x + 0.3 * rng.standard_normal(25)) for x in [a] * 48 + [a2] * 16 + [a] * 48 + [b] * 112]
    found = [i for i, c in song_bounds(section_feats(len(tone), tone=tone)) if c >= SONG_SURE]
    assert len(found) == 1 and abs(found[0] - 112) <= 2


def test_the_tone_similarity_is_kept_per_analysis_and_never_a_bars_by_bars_matrix(monkeypatch):
    # N7: 2 GB at 3 hours, rebuilt five times per song-map edit
    import tracemalloc

    from boothsync.analysis import structure as ST

    tone, _ = many_tracks([120] * 40)  # 4800 bars: 2.5 hours; bars x bars float64 would be 184 MB
    feats = section_feats(len(tone), tone=tone)
    ST._TONE_CACHE.clear()
    ST._BOUNDS_CACHE.clear()
    tracemalloc.start()
    first = song_bounds(feats)
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    assert peak < 60e6
    assert len([c for _, c in first if c >= SONG_SURE]) == 39
    calls = []
    real = ST._Tone.__init__
    monkeypatch.setattr(ST._Tone, "__init__", lambda self, x: calls.append(1) or real(self, x))
    monkeypatch.setattr(ST, "_song_bounds", lambda *a: calls.append(2) or [])
    again = [f.model_copy() for f in feats]  # the same analysis loaded again
    assert song_bounds(again) == first and ST.song_bounds_k(again, 40) is not None and calls == []
    parts(again, Grid(), [])  # the sections ask for it too
    assert calls == []
