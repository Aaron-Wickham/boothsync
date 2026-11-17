"""Effect placement: beat-locked events on an existing edit's shots (pure, never changes the cut)."""
from __future__ import annotations

import random
import time

import pytest
from test_analysis_effective import apply, bar_t, make_stored
from test_edit_cadence import P, make

from setcut.analysis.effective import effective_analysis
from setcut.analysis.features import BarFeatures
from setcut.edit.effects import effects_hash, place_effects, setting_at
from setcut.edit.models import Edit, Shot
from setcut.project.models import AnalysisOverrides, EffectSetting, EffectSettings, PartEffects


def bars_for(nbeats, kick=0.9, low=()):
    """One BarFeatures per 4 beats; `low` = bar numbers (1-based) with a weak kick."""
    return [BarFeatures(bar=i + 1, start=i * 4 * P, end=(i + 1) * 4 * P, kick=0.1 if i + 1 in low else kick,
                        bass=0.5, low=0.5, riser=0.0, vocal=0.0, loudness=0.5) for i in range(nbeats // 4)]


def shots_for(nbeats, every=8, cuts=()):
    """Contiguous shots over the beats: every `every` beats, plus a cut at each beat in `cuts`."""
    edges = sorted({0, nbeats, *range(0, nbeats, every), *cuts})
    return [Shot(start=a * P, end=b * P, camera_id="c1", recording_id="r1", cut="beat")
            for a, b in zip(edges[:-1], edges[1:])]


def fx(parts=(), **kw):
    on = {k: EffectSetting(on=False) for k in ("punch_in", "push_in", "pulse", "flash", "stutter")}
    on.update(kw)
    return EffectSettings(parts=list(parts), **on)


def events(shots, kind):
    return [e for s in shots for e in s.effects if e.kind == kind]


ON = EffectSetting(on=True)


def test_punch_in_and_flash_start_at_the_drop():
    a = make(200, parts=[("drop", 32, 200)], drops=[dict(beat=32)])
    out = place_effects(shots_for(200), a, bars_for(200), fx(punch_in=ON, flash=EffectSetting(on=True, intensity=80)))
    (p,) = events(out, "punch_in")
    assert p.start == 32 * P and p.end == pytest.approx(36 * P) and p.amount == 0.5
    (f,) = events(out, "flash")
    assert f.start == 32 * P and f.end == pytest.approx(32 * P + max(0.5 * P, 0.12)) and f.amount == 0.8


def test_punch_in_is_clipped_to_its_shot_and_the_next_drop():
    a = make(200, parts=[("drop", 32, 200)], drops=[dict(beat=32), dict(beat=34)])
    out = place_effects(shots_for(200, cuts=(34,)), a, bars_for(200), fx(punch_in=ON))
    ps = events(out, "punch_in")
    assert [(e.start, e.end) for e in ps][0] == (32 * P, 34 * P)  # the next drop's cut
    for s in out:
        for e in s.effects:
            assert s.start <= e.start < e.end <= s.end + 1e-9


def test_pulse_on_every_kick_beat_of_the_drop_part_except_the_first_and_not_in_weak_bars():
    a = make(200, parts=[("drop", 32, 64)], drops=[dict(beat=32)])
    bars = bars_for(200, low=(11,))  # bar 11 = beats 40..43
    out = place_effects(shots_for(200), a, bars, fx(punch_in=ON, pulse=ON))
    got = sorted(round(e.start / P) for e in events(out, "pulse"))
    assert got == [k for k in range(33, 64) if not 40 <= k < 44]
    for s in out:
        for e in s.effects:
            if e.kind == "pulse":
                assert e.amount == 0.5 and e.end <= s.end + 1e-9 and e.end - e.start <= 0.5 * P + 1e-9


def test_pulse_skips_unsure_beats_and_uses_kick_cuts_there():
    a = make(120, parts=[("drop", 32, 80)], drops=[dict(beat=32)], unsure=[(48, 56)],
             kicks=[50.3 * P, 52.0 * P, 100 * P])
    out = place_effects(shots_for(120), a, bars_for(120), fx(pulse=ON))
    got = sorted(e.start for e in events(out, "pulse"))
    inside = [t for t in got if 48 * P <= t <= 56 * P]
    assert inside == [pytest.approx(50.3 * P), pytest.approx(52.0 * P)]
    assert all(t < 80 * P for t in got)  # the kick cut at 100 is outside the drop part
    a2 = make(120, parts=[("drop", 32, 80)], drops=[dict(beat=32)], unsure=[(48, 56)])
    out2 = place_effects(shots_for(120), a2, bars_for(120), fx(pulse=ON))
    assert not [e for e in events(out2, "pulse") if 48 * P <= e.start <= 56 * P]


@pytest.mark.parametrize("intensity,n", [(20, 1), (50, 2), (90, 4)])
def test_stutter_event_count_and_slices(intensity, n):
    a = make(200, parts=[("build", 0, 64), ("drop", 64, 200)], drops=[dict(beat=64)])
    out = place_effects(shots_for(200), a, bars_for(200), fx(stutter=EffectSetting(on=True, intensity=intensity)))
    es = sorted(events(out, "stutter"), key=lambda e: e.start)
    assert [round(e.start / P) for e in es] == list(range(64 - n, 64))
    assert es[-1].slice_s == pytest.approx(P / 8)
    assert all(e.slice_s == pytest.approx(P / 4) for e in es[:-1])
    assert all(e.end == pytest.approx(e.start + P) for e in es)


def test_push_in_on_a_build_spanning_three_shots_carries_the_full_ramp():
    a = make(200, parts=[("build", 16, 64), ("drop", 64, 200)], drops=[dict(beat=64)])
    out = place_effects(shots_for(200, every=16), a, bars_for(200), fx(push_in=EffectSetting(on=True, intensity=70)))
    es = events(out, "push_in")
    assert len(es) == 3
    assert all(e.ramp == (pytest.approx(16 * P), pytest.approx(64 * P)) for e in es)
    assert all(e.amount == 0.7 for e in es)
    assert (es[0].start, es[-1].end) == (pytest.approx(16 * P), pytest.approx(64 * P))


def test_push_in_only_from_builds_ending_at_an_effect_drop():
    a = make(200, parts=[("build", 16, 64), ("groove", 64, 200)])
    assert not events(place_effects(shots_for(200), a, bars_for(200), fx(push_in=ON)), "push_in")


@pytest.mark.parametrize("kw", [dict(timed=False), dict(off_downbeat=True), dict(visible=False)])
def test_untimed_off_downbeat_and_possible_drops_get_nothing(kw):
    a = make(200, parts=[("build", 16, 64), ("drop", 64, 200)], drops=[dict(beat=64, **kw)])
    out = place_effects(shots_for(200), a, bars_for(200), fx(punch_in=ON, flash=ON, pulse=ON, stutter=ON, push_in=ON))
    assert not [e for s in out for e in s.effects]


def test_off_and_zero_intensity_place_nothing():
    a = make(200, parts=[("build", 16, 64), ("drop", 64, 200)], drops=[dict(beat=64)])
    z = EffectSetting(on=True, intensity=0)
    out = place_effects(shots_for(200), a, bars_for(200), fx(punch_in=z, flash=z, pulse=z, stutter=z, push_in=z))
    assert not [e for s in out for e in s.effects]
    assert not [e for s in place_effects(shots_for(200), a, bars_for(200), fx()) for e in s.effects]


def test_part_override_switches_flash_on_for_one_drop_only():
    a = make(200, parts=[("drop", 32, 100), ("drop", 100, 200)], drops=[dict(beat=32), dict(beat=100)])
    f = fx(parts=[PartEffects(t=40 * P, effects={"flash": ON})])
    out = place_effects(shots_for(200), a, bars_for(200), f)
    assert [e.start for e in events(out, "flash")] == [32 * P]
    assert setting_at(f, a, "flash", 100 * P).on is False and setting_at(f, a, "flash", 33 * P).on is True
    assert setting_at(f, a, "punch_in", 33 * P).on is False  # the project setting


def test_a_moved_drop_moves_its_punch_in():
    stored = make_stored()
    bars = list(stored.features)
    on = fx(punch_in=ON)
    beat = 60 / 128
    shots = [Shot(start=i * 8 * beat, end=(i + 1) * 8 * beat, camera_id="c", recording_id="r", cut="beat")
             for i in range(60)]
    a0 = effective_analysis(stored, AnalysisOverrides())
    p0 = events(place_effects(shots, a0, bars, on), "punch_in")
    assert [e.start for e in p0] == [pytest.approx(bar_t(33))]
    ov = apply(stored, AnalysisOverrides(), {"op": "move_drop", "t": bar_t(33), "to": bar_t(35)})
    a1 = effective_analysis(stored, ov)
    p1 = events(place_effects(shots, a1, bars, on), "punch_in")
    assert [e.start for e in p1] == [pytest.approx(bar_t(35))]
    assert effects_hash(a0, bars, on, shots) != effects_hash(a1, bars, on, shots)


def test_drop_near_the_start_and_close_drops_get_no_early_stutter_or_push_in():
    a = make(200, parts=[("build", 0, 2), ("drop", 2, 6), ("drop", 6, 200)],
             drops=[dict(beat=2), dict(beat=6)])
    on = EffectSetting(on=True, intensity=90)
    out = place_effects(shots_for(200, every=2), a, bars_for(200), fx(stutter=on, push_in=on))
    for e in events(out, "stutter") + events(out, "push_in"):
        assert e.start >= 0
    # the first drop has only beats 0 and 1 before it; the second, 4 beats on, has none left
    assert sorted(round(e.start / P) for e in events(out, "stutter")) == [0, 1]
    assert all(e.ramp[0] >= 0 for e in events(out, "push_in"))


def test_stutter_window_starts_after_the_previous_drop_plus_four_beats():
    a = make(200, parts=[("drop", 8, 12), ("build", 12, 20), ("drop", 20, 200)],
             drops=[dict(beat=8), dict(beat=20)])
    out = place_effects(shots_for(200), a, bars_for(200), fx(stutter=EffectSetting(on=True, intensity=90)))
    assert sorted(round(e.start / P) for e in events(out, "stutter") if e.start > 8 * P) == [16, 17, 18, 19]
    a2 = make(200, parts=[("drop", 8, 200)], drops=[dict(beat=8), dict(beat=14)])
    out2 = place_effects(shots_for(200), a2, bars_for(200), fx(stutter=EffectSetting(on=True, intensity=90)))
    assert sorted(round(e.start / P) for e in events(out2, "stutter") if e.start > 8 * P) == [12, 13]


def test_low_confidence_beats_are_not_stuttered():
    a = make(200, parts=[("build", 0, 64), ("drop", 64, 200)], drops=[dict(beat=64)], low=[(61, 62)])
    out = place_effects(shots_for(200), a, bars_for(200), fx(stutter=EffectSetting(on=True, intensity=90)))
    assert sorted(round(e.start / P) for e in events(out, "stutter")) == [60, 62, 63]


def test_cut_is_untouched_and_input_not_mutated():
    rnd = random.Random(7)
    for _ in range(20):
        n = 300
        cuts = sorted(rnd.sample(range(1, n), 25))
        shots = [Shot(start=a * P, end=b * P, camera_id=rnd.choice(["c1", "c2", None]), recording_id="r",
                      locked=rnd.random() < 0.2, part_id="p1", cut=rnd.choice(["beat", "kick", "lock"]),
                      alive=rnd.random(), flags=rnd.sample(["no_footage", "held_ratio"], 1))
                 for a, b in zip([0, *cuts], [*cuts, n])]
        before = [s.model_dump(exclude={"effects"}) for s in shots]
        drops = [dict(beat=k) for k in sorted(rnd.sample(range(20, 280, 8), 4))]
        a = make(n, parts=[("drop", d["beat"], d["beat"] + 8) for d in drops], drops=drops)
        on = EffectSetting(on=True, intensity=rnd.choice([30, 60, 100]))
        out = place_effects(shots, a, bars_for(n), fx(punch_in=on, pulse=on, flash=on, stutter=on, push_in=on))
        assert [s.model_dump(exclude={"effects"}) for s in out] == before
        assert all(not s.effects for s in shots)
        assert any(s.effects for s in out)


def test_35_minute_set_in_50_ms():
    n = 4900  # ~35 min at 140 BPM
    drops = [dict(beat=k) for k in range(64, n - 64, 256)]
    parts = []
    for d in drops:
        parts += [("build", d["beat"] - 48, d["beat"]), ("drop", d["beat"], d["beat"] + 64)]
    a = make(n, parts=parts, drops=drops, kicks=[k * P + 0.01 for k in range(0, n, 2)])
    bars, shots = bars_for(n), shots_for(n)
    on = EffectSetting(on=True, intensity=90)
    f = fx(punch_in=on, pulse=on, flash=on, stutter=on, push_in=on)
    place_effects(shots, a, bars, f)  # warm up
    t0 = time.perf_counter()
    out = place_effects(shots, a, bars, f)
    dt = time.perf_counter() - t0
    assert any(s.effects for s in out)
    assert dt < 0.05, dt


def test_effects_hash_tracks_settings_and_shot_edges_but_is_stable():
    a = make(200, parts=[("drop", 32, 200)], drops=[dict(beat=32)])
    bars, shots, f = bars_for(200), shots_for(200), fx(flash=ON)
    h = effects_hash(a, bars, f, shots)
    assert h == effects_hash(a, bars, f, shots_for(200)) and len(h) == 64
    assert h != effects_hash(a, bars, fx(), shots)
    assert h != effects_hash(a, bars, f, shots_for(200, every=4))
    assert h != effects_hash(a, bars_for(200, kick=0.2), f, shots)


def test_old_edit_json_without_effects_loads():
    e = Edit.model_validate({
        "created_at": "2026-01-01T00:00:00Z", "seed": 1, "inputs_hash": "x", "settings": {},
        "shots": [{"start": 0, "end": 1, "camera_id": "c", "recording_id": "r", "cut": "start"}],
        "stats": {"alive": 0, "shots": 1, "median_shot_beats": 8, "shares": []}, "notes": [],
    })
    assert e.shots[0].effects == [] and e.effects_hash == ""


def test_decay_s_is_the_unclipped_length_when_a_shot_clips_the_event():
    a = make(200, parts=[("drop", 32, 200)], drops=[dict(beat=32)])
    out = place_effects(shots_for(200, cuts=(34,)), a, bars_for(200),
                        fx(punch_in=ON, flash=ON, pulse=ON))
    (p,) = events(out, "punch_in")
    assert p.end - p.start == pytest.approx(2 * P) and p.decay_s == pytest.approx(4 * P)
    (f,) = events(out, "flash")
    assert f.decay_s == pytest.approx(max(0.5 * P, 0.12))
    pulses = events(out, "pulse")
    assert pulses and all(e.decay_s == pytest.approx(0.5 * P) for e in pulses)
    out = place_effects(shots_for(200, cuts=(40,)), a, bars_for(200), fx(pulse=ON))
    cut_t = 40 * P
    clipped = [e for e in events(out, "pulse") if e.end - e.start < 0.5 * P - 1e-9]
    assert all(e.decay_s == pytest.approx(0.5 * P) for e in clipped)
    assert events(place_effects(shots_for(200), a, bars_for(200), fx(stutter=ON)), "stutter")[0].decay_s is None
