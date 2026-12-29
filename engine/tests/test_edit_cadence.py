"""Cut candidates: every cut on a confident beat, a timed drop or a kick cut (pure)."""
from __future__ import annotations

import time
from datetime import datetime, timezone

import numpy as np

from boothsync.analysis.effective import EffectiveAnalysis, EffectiveDrop, EffectivePart, EffectiveSong
from boothsync.analysis.grid import Grid, GridBeat
from boothsync.analysis.store import AnalysisStamp, GridStats
import pytest

from boothsync.edit.cadence import BUILD_STEPS, candidates, ramp_steps, rate_per_beat
from boothsync.project.models import EditSettings, KindOverride, PartOverride, SongOverride

P = 60 / 140  # 140 BPM


def make(nbeats=400, parts=(), drops=(), unsure=(), contested=(), kicks=None, low=(), songs=None,
         first_bar_offset=0):
    """Beats at 140 BPM from t=0 (beat k at k*P, beat_in_bar (k+offset)%4+1); `low` = beat ranges
    with confidence 0.3."""
    beats = []
    for k in range(nbeats):
        c = 0.3 if any(a <= k < b for a, b in low) else 0.9
        beats.append(GridBeat(t=k * P, bar=(k + first_bar_offset) // 4 + 1, beat_in_bar=(k + first_bar_offset) % 4 + 1,
                              confidence=c))
    grid = Grid(beats=beats, unsure=[(a * P, b * P) for a, b in unsure],
                contested=[(a * P, b * P) for a, b in contested])
    end = nbeats * P
    sg = songs or [(0, nbeats)]
    return EffectiveAnalysis(
        stamp=AnalysisStamp(master_path="/m.wav", master_mtime_ns=1), created_at=datetime.now(timezone.utc),
        duration_s=end, music_span=(0.0, end), device="cpu", grid=grid, grid_stats=GridStats(),
        energy=[], mix=[], drops=[_drop(i, **d) for i, d in enumerate(drops)],
        songs=[EffectiveSong(id=f"s{i + 1}", start=a * P, end=b * P, bpm=140.0) for i, (a, b) in enumerate(sg)],
        parts=[EffectivePart(id=f"p{i + 1}", kind=k, start=a * P, end=b * P, song_id="s1")
               for i, (k, a, b) in enumerate(parts)],
        overrides={}, timings={}, kick_cuts=kicks)


def _drop(i, beat, **kw):
    kw.setdefault("visible", True)
    return EffectiveDrop(id=f"d{i + 1}", t=kw.pop("t", beat * P), bar=beat // 4 + 1, confidence="high", kind="full", **kw)


def beats_of(cs):
    return [c.beat for c in cs]


def test_drop_part_cuts_every_4_beats_from_the_drop():
    a = make(100, parts=[("drop", 16, 80)], drops=[dict(beat=16)])
    cs = [c for c in candidates(a, EditSettings()) if 16 <= c.beat < 80]
    assert beats_of(cs) == list(range(16, 80, 4))
    assert cs[0].kind == "drop" and cs[0].forced and cs[0].t == 16 * P
    assert all(c.kind == "beat" and not c.forced and c.rate == 4 for c in cs[1:])


def test_build_quarters_count_back_from_the_drop():
    a = make(120, parts=[("build", 0, 64), ("drop", 64, 120)], drops=[dict(beat=64)])
    cs = candidates(a, EditSettings())
    b = beats_of(c for c in cs if c.beat < 64)
    for q, steps in enumerate(BUILD_STEPS):
        assert len([x for x in b if 16 * q <= x < 16 * (q + 1)]) == 16 // steps
    assert b[-1] == 62 and 64 - b[-1] == 2
    assert [c.rate for c in cs if c.beat < 64][-1] == 2


def test_energy_scales_rate_and_clamps():
    a = make(100, parts=[("drop", 16, 100)], drops=[dict(beat=16)])
    assert [x for x in beats_of(candidates(a, EditSettings(energy=2))) if x >= 16][:4] == [16, 18, 20, 22]
    assert [x for x in beats_of(candidates(a, EditSettings(energy=0.5))) if x >= 16][:3] == [16, 24, 32]
    r = rate_per_beat(make(10, parts=[("breakdown", 0, 10)]), EditSettings(energy=0.5))
    assert set(r) == {32}  # 16 x 2, at the cap
    b = make(80, parts=[("build", 0, 64)])
    assert rate_per_beat(b, EditSettings(energy=2)).min() == 2  # 2 / 2 clamped to MIN_BEATS
    assert rate_per_beat(b, EditSettings(energy=0.5)).max() == 32


def test_part_override_replaces_rate_and_ignores_energy():
    a = make(100, parts=[("drop", 16, 100)], drops=[dict(beat=16)])
    s = EditSettings(energy=2, part_overrides=[PartOverride(t=30 * P, rate=8)])
    assert [x for x in beats_of(candidates(a, s)) if x >= 16][:4] == [16, 24, 32, 40]
    s = EditSettings(energy=0.5, part_overrides=[PartOverride(t=30 * P, rate=8)])
    assert [x for x in beats_of(candidates(a, s)) if x >= 16][:4] == [16, 24, 32, 40]
    assert set(rate_per_beat(a, s)[16:100]) == {8}
    # an override whose time is in no part has no effect
    s = EditSettings(part_overrides=[PartOverride(t=999.0, rate=8)])
    assert set(rate_per_beat(a, s)[16:100]) == {4}


def test_rates_for_every_part_kind_and_outside():
    a = make(60, parts=[("breakdown", 0, 10), ("groove", 10, 20), ("mix", 20, 30)])
    r = rate_per_beat(a, EditSettings())
    assert r[5] == 16 and r[15] == 8 and r[25] == 16 and r[45] == 16
    # (a build ramps: its own tests)
    want = {"intro": 16, "verse": 8, "hook": 8, "groove": 8, "drop": 4, "breakdown": 16, "outro": 16, "mix": 16}
    for kind, rate in want.items():
        assert set(rate_per_beat(make(10, parts=[(kind, 0, 10)]), EditSettings())) == {rate}, kind


def test_contested_phase_does_not_shift_the_drop_rhythm():
    # bar phase flips (half a bar) in the contested stretch before the drop at beat 50
    a = make(120, parts=[("drop", 50, 120)], drops=[dict(beat=50)], contested=[(30, 50)])
    a.grid.beats = [b.model_copy(update={"beat_in_bar": (b.beat_in_bar + 1) % 4 + 1 if 30 <= i < 50 else b.beat_in_bar})
                    for i, b in enumerate(a.grid.beats)]
    b = beats_of(candidates(a, EditSettings()))
    assert all((x - 50) % 4 == 0 for x in b if x >= 50)
    assert 50 in b and 54 in b


def test_unsure_span_with_kicks_cuts_on_the_kicks():
    a = make(100, parts=[("drop", 0, 100)], drops=[dict(beat=0)], unsure=[(30, 50)],
             kicks=[40 * P + 0.05, 33 * P])
    cs = [c for c in candidates(a, EditSettings()) if 30 <= c.beat <= 50]
    assert [(c.beat, c.kind) for c in cs] == [(40, "kick")]
    assert cs[0].t == 40 * P + 0.05 and not cs[0].forced  # 0.05 s < KICK_TOL beats (0.107 s)


def test_unsure_span_without_kicks_holds():
    for kicks in ([], None):
        a = make(100, parts=[("drop", 0, 100)], drops=[dict(beat=0)], unsure=[(30, 50)], kicks=kicks)
        assert not [c for c in candidates(a, EditSettings()) if 30 <= c.t / P <= 50]
        assert 24 in beats_of(candidates(a, EditSettings())) and 56 in beats_of(candidates(a, EditSettings()))


def test_kick_outside_tolerance_does_not_count():
    a = make(100, parts=[("drop", 0, 100)], drops=[dict(beat=0)], unsure=[(30, 50)], kicks=[40 * P + 0.3 * P])
    assert not [c for c in candidates(a, EditSettings()) if 30 <= c.t / P <= 50]


def test_low_confidence_beat_outside_unsure_needs_a_kick_too():
    a = make(100, parts=[("drop", 0, 100)], drops=[dict(beat=0)], low=[(40, 41)], kicks=[40 * P])
    c = [c for c in candidates(a, EditSettings()) if c.beat == 40]
    assert len(c) == 1 and c[0].kind == "kick"
    a.kick_cuts = []
    assert 40 not in beats_of(candidates(a, EditSettings()))


def test_r5_timed_drop_in_unsure_cuts_at_its_own_t():
    t = 40 * P + 0.04
    a = make(100, parts=[("drop", 40, 100)], drops=[dict(beat=40, t=t, beat_unsure=True)], unsure=[(36, 44)])
    c = [c for c in candidates(a, EditSettings()) if c.forced]
    assert len(c) == 1 and c[0].t == t and c[0].kind == "drop"
    assert c[0].beat == 40


def test_confirmed_drop_in_unsure_needs_a_kick():
    d = dict(beat=40, confirmed=True, beat_unsure=True)
    a = make(100, parts=[("drop", 40, 100)], drops=[d], unsure=[(36, 44)], kicks=[40 * P + 0.03])
    c = [c for c in candidates(a, EditSettings()) if c.forced]
    assert len(c) == 1 and c[0].kind == "kick" and c[0].t == 40 * P + 0.03
    a = make(100, parts=[("drop", 40, 100)], drops=[d], unsure=[(36, 44)], kicks=[38 * P])
    assert not [c for c in candidates(a, EditSettings()) if c.forced]
    a = make(100, parts=[("drop", 40, 100)], drops=[d], unsure=[(36, 44)], kicks=None)
    assert not [c for c in candidates(a, EditSettings()) if c.forced]


def test_untimed_and_off_downbeat_drops_are_held_through():
    for kw in (dict(timed=False), dict(off_downbeat=True, timed=False)):
        a = make(100, parts=[("drop", 0, 100)], drops=[dict(beat=0), dict(beat=40, **kw)])
        b = beats_of(candidates(a, EditSettings()))
        assert not [x for x in b if 38 <= x <= 42]
        assert 32 in b and 48 in b and not any(c.forced and c.beat == 40 for c in candidates(a, EditSettings()))


def test_forced_cut_removes_nearby_beat_candidates():
    # a drop at beat 21 over a groove every 8 (the cadence from beat 0 would put 16 and 24 around it)
    a = make(100, parts=[("groove", 0, 100)], drops=[dict(beat=0), dict(beat=21)])
    cs = candidates(a, EditSettings())
    assert [c.beat for c in cs if 16 < c.beat < 26] == [21]


def test_no_drops_first_confident_downbeat_exact():
    a = make(100, parts=[("groove", 0, 100)], low=[(0, 5)], first_bar_offset=1)
    # beat_in_bar 1 where (k+1)%4==0: k=3,7,...; beats 0-4 are not confident -> first is 7
    b = beats_of(candidates(a, EditSettings()))
    assert b[0] == 7 and all((x - 7) % 8 == 0 for x in b)


def test_anchor_uses_nearest_drop_in_the_same_song_only():
    a = make(160, parts=[("groove", 0, 160)], songs=[(0, 80), (80, 160)],
             drops=[dict(beat=3), dict(beat=100)])
    cs = candidates(a, EditSettings())
    b = beats_of([c for c in cs if c.kind != "song"])
    assert all((x - 3) % 8 == 0 for x in b if x < 80) and all((x - 100) % 8 == 0 for x in b if x >= 80)
    assert [(c.beat, c.forced) for c in cs if c.kind == "song"] == [(80, True)]  # the second song's start


def test_every_song_start_after_the_first_is_a_forced_cut_and_no_shot_crosses_one():
    """Generated cuts agree with hand edits: no shot passes over a song's start."""
    from test_edit_generate import FULL, gen, rig

    a = make(400, parts=[("groove", 0, 400)], songs=[(0, 131), (131, 270), (270, 400)], drops=[dict(beat=64)])
    cs = candidates(a, EditSettings())
    starts = [s.start for s in a.songs[1:]]
    assert sorted(c.t for c in cs if c.kind == "song") == starts
    assert all(c.rate for c in cs)  # a forced song cut has no rate reason on its shot, but a rate to walk on
    tracks, recs = rig(a, [("a", "wide", FULL), ("b", "decks", FULL)])
    for seed in range(4):
        e = gen(a, tracks, recs, seed=seed)
        assert not any(s.start + 1e-6 < x < s.end - 1e-6 for s in e.shots for x in starts)
        assert all(s.cut == "song" and s.rate is None for s in e.shots if any(abs(s.start - x) < 1e-6 for x in starts))


def test_a_drop_just_after_a_song_start_cuts_for_it():
    """No sliver of a shot between a song's start and a drop a moment later: the drop's cut stands for it."""
    a = make(400, parts=[("groove", 0, 400)], songs=[(0, 131), (131, 400)],
             drops=[dict(beat=131, t=131 * P + 0.02), dict(beat=64)])
    cs = candidates(a, EditSettings())
    assert not [c for c in cs if c.kind == "song"]
    assert [round(c.t, 4) for c in cs if c.forced and abs(c.t - 131 * P) < 1] == [round(131 * P + 0.02, 4)]


def test_drop_in_unsure_is_not_an_anchor():
    a = make(100, parts=[("groove", 0, 100)], drops=[dict(beat=41, beat_unsure=True)], unsure=[(38, 44)],
             kicks=[])
    b = beats_of(candidates(a, EditSettings()))
    assert 0 in b and 8 in b  # first confident downbeat anchors the song


def test_stretch_counts_visible_drops():
    a = make(100, parts=[("groove", 0, 100)], drops=[dict(beat=8), dict(beat=40), dict(beat=70, visible=False)])
    cs = candidates(a, EditSettings())
    by = {c.beat: c.stretch for c in cs}
    assert by[0] == 0 and by[8] == 1 and by[16] == 1 and by[40] == 2 and by[48] == 2 and by[72] == 2
    assert [c.t for c in cs] == sorted(c.t for c in cs)


def test_part_id_and_empty_grid():
    a = make(40, parts=[("drop", 0, 20)], drops=[dict(beat=0)])
    cs = candidates(a, EditSettings())
    assert cs[0].part_id == "p1" and [c for c in cs if c.beat >= 20][0].part_id is None
    assert candidates(make(0), EditSettings()) == []


def test_edit_settings_contract():
    s = EditSettings()
    assert s.energy == 1 and s.ratios == {} and s.part_overrides == []
    assert EditSettings(energy=2).energy == 2 and EditSettings(energy=0.5).energy == 0.5
    assert EditSettings().ratios is not EditSettings().ratios



# ------------------------------------------------------------------ kind and song levels

def test_ramp_steps_round_log2_toward_the_end():
    assert ramp_steps(16, 2) == (16, 8, 4, 2) == BUILD_STEPS
    assert ramp_steps(8, 2) == (8, 4, 4, 2)
    assert ramp_steps(32, 8) == (32, 16, 16, 8)
    assert ramp_steps(16, 8) == (16, 16, 8, 8)
    assert ramp_steps(4, 4) == (4, 4, 4, 4)
    assert ramp_steps(2, 16) == (2, 4, 8, 16)  # slows into the drop
    assert ramp_steps(32, 2) == (32, 16, 4, 2)  # 5, 3.67, 2.33, 1


def test_rate_precedence_section_kind_song_whole_set():
    # two songs; drops in each; outside-part beats at the end of song 2
    a = make(200, parts=[("drop", 0, 50), ("drop", 50, 100), ("drop", 100, 150)], songs=[(0, 100), (100, 200)])
    s1, s2_part, s2_out = slice(0, 50), slice(100, 150), slice(150, 200)
    every = EditSettings(kind_overrides={"drop": KindOverride(rate=4)},
                         song_overrides=[SongOverride(t=120 * P, rate=32), SongOverride(t=10 * P, rate=2)],
                         part_overrides=[PartOverride(t=60 * P, rate=16)])
    r = rate_per_beat(a, every)
    assert set(r[s1]) == {4}  # kind beats song
    assert set(r[50:100]) == {16}  # section beats kind
    assert set(r[s2_part]) == {4}  # kind beats song
    assert set(r[s2_out]) == {32}  # outside a part: the song applies
    # removing a level falls back to the next one
    no_section = every.model_copy(update={"part_overrides": []})
    assert set(rate_per_beat(a, no_section)[50:100]) == {4}
    no_kind = every.model_copy(update={"kind_overrides": {}})
    r = rate_per_beat(a, no_kind)
    assert set(r[s1]) == {2} and set(r[s2_part]) == {32} and set(r[50:100]) == {16}
    no_song = no_kind.model_copy(update={"song_overrides": []})
    r = rate_per_beat(a, no_song)
    assert set(r[s1]) == {4} and set(r[s2_out]) == {16}


def test_kind_and_song_rates_scale_with_energy_but_section_does_not():
    a = make(200, parts=[("drop", 0, 50), ("breakdown", 50, 100), ("groove", 100, 150)], songs=[(0, 100), (100, 200)])
    s = EditSettings(energy=2, kind_overrides={"drop": KindOverride(rate=16)},
                     song_overrides=[SongOverride(t=120 * P, rate=8)],
                     part_overrides=[PartOverride(t=60 * P, rate=8)])
    r = rate_per_beat(a, s)
    assert set(r[0:50]) == {8} and set(r[50:100]) == {8} and set(r[100:200]) == {4}
    s = s.model_copy(update={"energy": 0.5, "kind_overrides": {"drop": KindOverride(rate=32)}})
    r = rate_per_beat(a, s)
    assert set(r[0:50]) == {32}  # 64 clipped to MAX_BEATS
    assert set(r[100:200]) == {16} and set(r[50:100]) == {8}
    s = EditSettings(energy=2, kind_overrides={"drop": KindOverride(rate=2)})
    assert set(rate_per_beat(a, s)[0:50]) == {2}  # 1 clipped to MIN_BEATS


def test_build_kind_ramp_and_what_replaces_it():
    a = make(80, parts=[("build", 0, 64), ("drop", 64, 80)], songs=[(0, 80)])

    def quarters(s):
        r = rate_per_beat(a, s)
        return tuple(int(r[16 * q]) for q in range(4))

    assert quarters(EditSettings()) == (16, 8, 4, 2)
    ramp = {"build": KindOverride(ramp=(8, 2))}
    assert quarters(EditSettings(kind_overrides=ramp)) == (8, 4, 4, 2)
    assert quarters(EditSettings(energy=2, kind_overrides=ramp)) == (4, 2, 2, 2)
    # a fixed kind rate replaces the ramp
    assert quarters(EditSettings(kind_overrides={"build": KindOverride(rate=4, ramp=(8, 2))})) == (4, 4, 4, 4)
    # a section rate replaces it (not scaled by Energy)
    sec = [PartOverride(t=10 * P, rate=8)]
    assert quarters(EditSettings(energy=2, kind_overrides=ramp, part_overrides=sec)) == (8, 8, 8, 8)
    # a song rate replaces the default ramp, but not one set for all builds (kind beats song)
    song = [SongOverride(t=10 * P, rate=16)]
    assert quarters(EditSettings(song_overrides=song)) == (16, 16, 16, 16)
    assert quarters(EditSettings(song_overrides=song, kind_overrides=ramp)) == (8, 4, 4, 2)
    # ratios only for builds keep the default ramp
    assert quarters(EditSettings(kind_overrides={"build": KindOverride(ratios={"a": 50})})) == (16, 8, 4, 2)


def test_midpoint_keyed_song_override_survives_a_boundary_move():
    over = EditSettings(song_overrides=[SongOverride(t=150 * P, rate=32)])
    for boundary in (100, 110):
        a = make(200, parts=[("drop", 0, 200)], songs=[(0, boundary), (boundary, 200)])
        r = rate_per_beat(a, over)
        assert set(r[boundary:200]) == {32}  # still song 2's
        assert 32 not in set(r[0:boundary])


def test_song_override_outside_every_song_is_ignored():
    a = make(100, parts=[("drop", 0, 100)], songs=[(0, 100)])
    s = EditSettings(song_overrides=[SongOverride(t=999.0, rate=2)])
    assert set(rate_per_beat(a, s)) == {4}


def test_kind_and_song_settings_contract():
    s = EditSettings()
    assert s.kind_overrides == {} and s.song_overrides == []
    assert EditSettings().kind_overrides is not EditSettings().kind_overrides
    ok = EditSettings.model_validate({"kind_overrides": {"build": {"ramp": [16, 4]}, "drop": {"rate": 4, "ratios": {"a": 10}}},
                                      "song_overrides": [{"t": 3.0, "rate": 8}]})
    assert ok.kind_overrides["build"].ramp == (16, 4) and ok.kind_overrides["drop"].rate == 4
    for bad in ({"kind_overrides": {"outside": {"rate": 4}}}, {"kind_overrides": {"drop": {"rate": 3}}},
                {"kind_overrides": {"build": {"ramp": [16, 3]}}}, {"kind_overrides": {"build": {"ramp": [16]}}},
                {"song_overrides": [{"rate": 4}]}, {"song_overrides": [{"t": 1.0, "rate": 64}]}):
        with pytest.raises(ValueError):
            EditSettings.model_validate(bad)


def test_35_minute_set_is_fast():
    nb = int(35 * 60 / P)
    drops = [dict(beat=i) for i in range(32, nb, 128)]
    parts = [("drop", i, min(i + 96, nb)) for i in range(32, nb, 128)] + [("build", i + 96, i + 128) for i in range(32, nb - 128, 128)]
    parts.sort(key=lambda p: p[1])
    a = make(nb, parts=parts, drops=drops, unsure=[(500, 620)], kicks=list(np.arange(500, 620, 0.5) * P))
    t0 = time.thread_time()  # its own work: a busy Mac doesn't slow this clock
    cs = candidates(a, EditSettings())
    dt = time.thread_time() - t0
    print(f"35 min: {nb} beats, {len(cs)} candidates, {dt * 1000:.1f} ms")
    assert dt < 1.0 and len(cs) > 300
