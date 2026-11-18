"""Effect placement: Motion on every shot (pure, never changes the cut)."""
from __future__ import annotations

import hashlib
import random
import time

import pytest
from test_edit_cadence import P, make

from setcut.analysis.features import BarFeatures
from setcut.edit.effects import effects_hash, place_effects, setting_at
from setcut.edit.models import Edit, Shot
from setcut.project.models import EffectSetting, EffectSettings, PartEffects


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
    on = {k: EffectSetting(on=False) for k in ("motion",)}
    on.update(kw)
    return EffectSettings(parts=list(parts), **on)


def events(shots, kind):
    return [e for s in shots for e in s.effects if e.kind == kind]


def mshots(out):
    return [[e for e in s.effects if e.kind == "motion"] for s in out]


ON = EffectSetting(on=True)


def test_every_shot_with_a_camera_gets_one_motion_event_spanning_it():
    a = make(200, parts=[("groove", 0, 200)])
    out = place_effects(shots_for(200, cuts=(5, 13)), a, bars_for(200), fx(motion=ON))
    for s, es in zip(out, mshots(out)):
        assert len(es) == 1 and (es[0].start, es[0].end) == (s.start, s.end)


def test_without_effect_drops_direction_is_index_parity_and_cuts_line_up():
    a = make(200, parts=[("drop", 0, 200)])
    out = place_effects(shots_for(200, every=4), a, bars_for(200), fx(motion=ON))
    es = [m[0] for m in mshots(out)]
    z = 0.06
    for i, e in enumerate(es):
        assert e.amount == pytest.approx(z, abs=1e-9)
        want = (1.0, 1 + z) if i % 2 == 0 else (1 + z, 1.0)
        assert (e.scale_from, e.scale_to) == (pytest.approx(want[0], abs=1e-9), pytest.approx(want[1], abs=1e-9))
    for left, right in zip(es[:-1], es[1:]):
        assert left.scale_to == pytest.approx(right.scale_from, abs=1e-9)  # both sides of a cut line up


def is_out(e):
    return e.scale_from > e.scale_to


def dirs_of(out):
    return {round(s.start / P): is_out(m[0]) for s, m in zip(out, mshots(out)) if m}


@pytest.mark.parametrize("drop_beat", [32, 36, 40, 44])  # the drop shot lands at an even and an odd index
def test_the_drop_shot_zooms_out_and_the_shot_before_it_zooms_in(drop_beat):
    a = make(200, parts=[("drop", drop_beat, 200)], drops=[dict(beat=drop_beat)])
    shots = shots_for(200, every=4, cuts=(drop_beat,))
    out = place_effects(shots, a, bars_for(200), fx(motion=ON))
    d = dirs_of(out)
    i = next(k for k, s in enumerate(shots) if round(s.start / P) == drop_beat)
    assert d[drop_beat] is True and d[round(shots[i - 1].start / P)] is False
    for k, s in enumerate(shots):  # alternating on both sides
        assert d[round(s.start / P)] == ((k - i) % 2 == 0)


def test_two_drops_both_get_the_out_in_pair_and_the_seam_sits_at_the_build_start():
    # drops at beats 32 and 80 with a 4-beat shot cadence; the second drop's build starts at beat 58
    a = make(200, parts=[("drop", 32, 50), ("groove", 50, 58), ("build", 58, 80), ("drop", 80, 200)],
             drops=[dict(beat=32), dict(beat=80)])
    shots = shots_for(200, every=4, cuts=(58,))
    out = place_effects(shots, a, bars_for(200), fx(motion=ON))
    d = dirs_of(out)
    starts = [round(s.start / P) for s in shots]
    assert d[32] is True and d[80] is True and d[76] is False
    ia, ib = starts.index(32), starts.index(80)
    seam = starts.index(58)
    for k in range(ia, seam):  # forward from the first drop
        assert d[starts[k]] == ((k - ia) % 2 == 0)
    for k in range(seam, ib + 1):  # backward from the second
        assert d[starts[k]] == ((ib - k) % 2 == 0)


def test_the_seam_falls_back_to_the_midpoint_when_the_part_before_a_drop_starts_at_or_before_the_previous_drop():
    a = make(200, parts=[("drop", 0, 200)], drops=[dict(beat=32), dict(beat=64)])
    shots = shots_for(200, every=8, cuts=(45,))  # 32, 40, 45, 48, 56, 64
    out = place_effects(shots, a, bars_for(200), fx(motion=ON))
    d = dirs_of(out)
    starts = [round(s.start / P) for s in shots]
    ia, ib = starts.index(32), starts.index(64)
    seam = starts.index(48)  # first start >= midpoint 48
    assert [d[starts[k]] for k in range(ia, seam)] == [(k - ia) % 2 == 0 for k in range(ia, seam)]
    assert [d[starts[k]] for k in range(seam, ib + 1)] == [(ib - k) % 2 == 0 for k in range(seam, ib + 1)]
    assert d[64] is True and d[56] is False


def test_a_range_reroll_between_two_drops_keeps_every_direction_outside_that_stretch():
    a = make(200, parts=[("drop", 32, 50), ("groove", 50, 58), ("build", 58, 80), ("drop", 80, 200)],
             drops=[dict(beat=32), dict(beat=80)])
    f = fx(motion=ON)
    base = dirs_of(place_effects(shots_for(200, every=4, cuts=(58,)), a, bars_for(200), f))
    other = dirs_of(place_effects(shots_for(200, every=4, cuts=(58, 43, 47, 66, 71)), a, bars_for(200), f))
    for beat, v in base.items():
        if beat <= 32 or beat >= 80:
            assert other[beat] == v, beat
    assert [b for b in base if b < 32] == [b for b in other if b < 32]


@pytest.mark.parametrize("kind,f", [("drop", 1.0), ("build", 0.85), ("groove", 0.6), ("mix", 0.5), ("calm", 0.4)])
def test_zoom_amount_follows_the_part_kind(kind, f):
    a = make(200, parts=[(kind, 0, 200)])
    full = place_effects(shots_for(200), a, bars_for(200), fx(motion=EffectSetting(on=True, intensity=100)))
    assert all(m[0].amount == pytest.approx(0.12 * f, abs=1e-9) for m in mshots(full))
    half = place_effects(shots_for(200), a, bars_for(200), fx(motion=ON))
    assert mshots(half)[0][0].amount == pytest.approx(0.06 * f, abs=1e-9)


def test_z_at_50_is_6_percent_in_a_drop_part_and_2_4_in_a_calm_part_and_the_midpoint_picks_the_part():
    a = make(200, parts=[("calm", 0, 36), ("drop", 36, 200)])
    out = place_effects(shots_for(200, every=8, cuts=(36,)), a, bars_for(200), fx(motion=ON))
    amounts = {round(s.start / P): m[0].amount for s, m in zip(out, mshots(out))}
    assert amounts[0] == pytest.approx(0.024, abs=1e-9) and amounts[32] == pytest.approx(0.024, abs=1e-9)
    assert amounts[36] == pytest.approx(0.06, abs=1e-9)
    straddle = place_effects(shots_for(200, every=40), make(200, parts=[("calm", 0, 15), ("drop", 15, 200)]),
                             bars_for(200), fx(motion=ON))
    assert mshots(straddle)[0][0].amount == pytest.approx(0.06, abs=1e-9)  # midpoint 20 is in the drop


def test_a_shot_outside_every_part_uses_half():
    a = make(200, parts=[("drop", 100, 200)])
    out = place_effects(shots_for(200), a, bars_for(200), fx(motion=EffectSetting(on=True, intensity=100)))
    assert mshots(out)[0][0].amount == pytest.approx(0.06, abs=1e-9)


def test_part_override_turns_motion_off_in_one_part_only():
    a = make(200, parts=[("drop", 0, 64), ("groove", 64, 200)])
    f = fx(motion=ON, parts=[PartEffects(t=70 * P, effects={"motion": EffectSetting(on=False)})])
    out = place_effects(shots_for(200), a, bars_for(200), f)
    for s, m in zip(out, mshots(out)):
        assert bool(m) == ((s.start + s.end) / 2 < 64 * P)
    assert setting_at(f, a, "motion", 10 * P).on is True and setting_at(f, a, "motion", 70 * P).on is False


def test_part_override_changes_the_intensity_in_one_part():
    a = make(200, parts=[("drop", 0, 64), ("drop", 64, 200)])
    f = fx(motion=ON, parts=[PartEffects(t=70 * P, effects={"motion": EffectSetting(on=True, intensity=100)})])
    out = place_effects(shots_for(200), a, bars_for(200), f)
    assert mshots(out)[0][0].amount == pytest.approx(0.06, abs=1e-9)
    assert mshots(out)[-1][0].amount == pytest.approx(0.12, abs=1e-9)


def test_shots_without_a_camera_get_no_motion_but_still_count_for_parity():
    a = make(200, parts=[("drop", 0, 200)])  # no drops: parity
    shots = shots_for(200, every=8)
    shots[1] = shots[1].model_copy(update={"camera_id": None, "recording_id": None, "flags": ["no_footage"]})
    out = place_effects(shots, a, bars_for(200), fx(motion=ON))
    assert out[1].effects == []
    assert (mshots(out)[0][0].scale_from, mshots(out)[2][0].scale_from) == (1.0, 1.0)  # index 0 and 2 both go in
    assert mshots(out)[3][0].scale_from == pytest.approx(1.06)  # index 3 goes out


def test_off_and_zero_intensity_place_no_motion():
    a = make(200, parts=[("drop", 32, 200)], drops=[dict(beat=32)])
    for m in (EffectSetting(on=True, intensity=0), EffectSetting(on=False)):
        out = place_effects(shots_for(200), a, bars_for(200), fx(motion=m))
        assert not events(out, "motion")
    out = place_effects(shots_for(200), a, bars_for(200), fx(motion=ON))
    assert events(out, "motion") and {e.kind for s in out for e in s.effects} == {"motion"}


def test_a_very_short_shot_gets_a_valid_event_and_parity_holds_at_the_edges():
    a = make(200, parts=[("drop", 0, 200)])
    shots = [Shot(start=0, end=0.2 * P, camera_id="c1", recording_id="r", cut="start"),
             Shot(start=0.2 * P, end=8 * P, camera_id="c1", recording_id="r", cut="beat"),
             Shot(start=8 * P, end=200 * P, camera_id="c1", recording_id="r", cut="beat")]
    es = [m[0] for m in mshots(place_effects(shots, a, bars_for(200), fx(motion=ON)))]
    assert all(e.end > e.start for e in es) and es[0].end - es[0].start == pytest.approx(0.2 * P)
    assert [e.scale_from for e in es] == [1.0, pytest.approx(1.06), 1.0]


def test_replacing_after_the_shot_list_changes_recomputes_the_parity():
    a, bars = make(200, parts=[("drop", 0, 200)]), bars_for(200)
    shots = shots_for(200, every=8)
    shots2 = [shots[0].model_copy(update={"end": shots[1].end}), *shots[2:]]  # one shot merged away
    before = place_effects(shots, a, bars, fx(motion=ON))
    after = place_effects(shots2, a, bars, fx(motion=ON))
    assert [m[0].scale_from for m in mshots(after)] == [1.0 if i % 2 == 0 else pytest.approx(1.06) for i in range(len(after))]
    assert mshots(before)[2][0].scale_from == 1.0 and mshots(after)[1][0].scale_from == pytest.approx(1.06)
    assert effects_hash(a, bars, fx(motion=ON), shots) != effects_hash(a, bars, fx(motion=ON), shots2)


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
        out = place_effects(shots, a, bars_for(n), fx(motion=on))
        assert [s.model_dump(exclude={"effects"}) for s in out] == before
        assert all(not s.effects for s in shots)
        assert any(s.effects for s in out)


def test_35_minute_set_in_50_ms():
    n = 4900  # ~35 min at 140 BPM
    drops = [dict(beat=k) for k in range(64, n - 64, 256)]
    parts = []
    for d in drops:
        parts += [("build", d["beat"] - 48, d["beat"]), ("drop", d["beat"], d["beat"] + 64)]
    a = make(n, parts=parts, drops=drops)
    bars, shots = bars_for(n), shots_for(n, every=4)
    f = fx(motion=ON, parts=[PartEffects(t=p[1] * P + 1, effects={"motion": ON}) for p in parts])
    place_effects(shots, a, bars, f)  # warm up
    t0 = time.perf_counter()
    out = place_effects(shots, a, bars, f)
    dt = time.perf_counter() - t0
    assert any(s.effects for s in out)
    assert dt < 0.05, dt


def test_effects_hash_tracks_whether_a_shot_has_a_camera():
    a = make(200, parts=[("drop", 32, 200)], drops=[dict(beat=32)])
    shots = shots_for(200)
    bare = [shots[0].model_copy(update={"camera_id": None}), *shots[1:]]
    assert effects_hash(a, bars_for(200), fx(), shots) != effects_hash(a, bars_for(200), fx(), bare)


def test_effects_hash_tracks_settings_and_shot_edges_but_is_stable():
    a = make(200, parts=[("drop", 32, 200)], drops=[dict(beat=32)])
    bars, shots, f = bars_for(200), shots_for(200), fx(motion=ON)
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


def test_a_2c_edit_with_removed_effect_kinds_loads_with_no_events():
    old = [{"kind": k, "start": 0, "end": 1, "amount": 0.5, "ramp": [0, 1], "slice_s": 0.1}
           for k in ("punch_in", "pulse", "stutter", "push_in")]
    old.append({"kind": "flash", "start": 0, "end": 0.3, "amount": 0.5, "decay_s": 0.3})
    e = Edit.model_validate({
        "created_at": "2026-01-01T00:00:00Z", "seed": 1, "inputs_hash": "x", "settings": {}, "effects_hash": "old",
        "shots": [{"start": 0, "end": 1, "camera_id": "c", "recording_id": "r", "cut": "start", "effects": old}],
        "stats": {"alive": 0, "shots": 1, "median_shot_beats": 8, "shares": []}, "notes": [],
    })
    assert e.shots[0].effects == []  # flash events drop too


def test_effect_settings_ignore_removed_kinds_and_default_the_new_ones():
    off = {"on": False, "intensity": 50}
    f = EffectSettings.model_validate({
        "punch_in": {"on": True, "intensity": 50}, "push_in": off, "pulse": off, "stutter": {"on": True, "intensity": 90},
        "flash": {"on": False, "intensity": 30},
        "parts": [{"t": 3.0, "effects": {"punch_in": off, "flash": {"on": True, "intensity": 70}}},
                  {"t": 9.0, "effects": {"pulse": off}}]})
    assert f.motion == EffectSetting(on=True, intensity=50)
    assert f.parts == []  # both parts held only removed kinds: gone
    assert EffectSettings() == EffectSettings(motion=EffectSetting(on=True))


def test_a_part_override_left_with_no_kinds_is_dropped():
    f = EffectSettings.model_validate({"parts": [{"t": 1.0, "effects": {"push_in": {"on": True, "intensity": 50}}},
                                                 {"t": 2.0, "effects": {}}]})
    assert f.parts == []


def test_the_untouched_2c_dict_takes_the_new_defaults_but_any_edit_migrates_as_saved():
    def old(**kw):
        off, on = {"on": False, "intensity": 50}, {"on": True, "intensity": 50}
        return {"punch_in": on, "push_in": on, "pulse": off, "flash": off, "stutter": off, "parts": [], **kw}
    assert EffectSettings.model_validate(old()) == EffectSettings()  # Motion on 50
    assert EffectSettings.model_validate({k: v for k, v in old().items() if k != "parts"}) == EffectSettings()
    edited = EffectSettings.model_validate(old(flash={"on": True, "intensity": 70}))
    assert edited.motion == EffectSetting(on=True, intensity=50) and not hasattr(edited, "flash")
    off_kept = EffectSettings.model_validate(old(punch_in={"on": False, "intensity": 50}))
    assert off_kept.motion.on


def check_pairs(out, d_beats, ia_beat, seam_beat, ib_beat):
    d = dirs_of(out)
    starts = [round(s.start / P) for s in out]
    ia, seam, ib = starts.index(ia_beat), starts.index(seam_beat), starts.index(ib_beat)
    for k in range(ia, seam):
        assert d[starts[k]] == ((k - ia) % 2 == 0)
    for k in range(seam, ib + 1):
        assert d[starts[k]] == ((ib - k) % 2 == 0)
    assert d[ib_beat] is True and d[starts[ib - 1]] is False


def test_a_drop_part_starting_20_ms_before_the_drop_still_seams_at_the_build_and_the_shot_before_is_in():
    ds = 80 * P - 0.02  # the drop part starts 20 ms before the drop t
    a = make(200, parts=[("drop", 32, 50), ("groove", 50, 58), ("build", 58, 80 - 0.02 / P), ("drop", 80 - 0.02 / P, 200)],
             drops=[dict(beat=32), dict(beat=80)])
    assert a.parts[3].start == pytest.approx(ds)
    out = place_effects(shots_for(200, every=4, cuts=(58,)), a, bars_for(200), fx(motion=ON))
    check_pairs(out, None, 32, 58, 80)


def test_the_seam_is_clamped_to_the_shot_before_the_drop_when_the_build_starts_after_that_shots_start():
    # the build starts at beat 79, after the start (76) of the shot before the drop at 80
    a = make(200, parts=[("drop", 32, 79), ("build", 79, 80), ("drop", 80, 200)], drops=[dict(beat=32), dict(beat=80)])
    out = place_effects(shots_for(200, every=4, cuts=(34,)), a, bars_for(200), fx(motion=ON))  # an extra shot flips the parity from the first drop
    check_pairs(out, None, 32, 76, 80)


def test_saved_flash_settings_and_part_overrides_are_ignored_on_load():  # the one place Flash is named
    f = EffectSettings.model_validate({
        "motion": {"on": True, "intensity": 40}, "flash": {"on": True, "intensity": 80},
        "parts": [{"t": 3.0, "effects": {"motion": {"on": False, "intensity": 50}, "flash": {"on": True, "intensity": 60}}},
                  {"t": 9.0, "effects": {"flash": {"on": False, "intensity": 60}}}]})
    assert f.motion == EffectSetting(on=True, intensity=40)
    assert [(p.t, list(p.effects)) for p in f.parts] == [(3.0, ["motion"])]
    assert "flash" not in f.model_dump()
    off = EffectSettings.model_validate({"flash": {"on": False, "intensity": 50}})
    assert off == EffectSettings()


def test_an_edit_with_saved_flash_events_loads_without_them_or_decay():
    ev = [{"kind": "flash", "start": 0, "end": 0.3, "amount": 0.5, "decay_s": 0.3},
          {"kind": "motion", "start": 0, "end": 1, "amount": 0.06, "scale_from": 1.0, "scale_to": 1.06}]
    e = Edit.model_validate({
        "created_at": "2026-01-01T00:00:00Z", "seed": 1, "inputs_hash": "x", "settings": {}, "effects_hash": "old",
        "shots": [{"start": 0, "end": 1, "camera_id": "c", "recording_id": "r", "cut": "start", "effects": ev}],
        "stats": {"alive": 0, "shots": 1, "median_shot_beats": 8, "shares": []}, "notes": [],
    })
    assert [x.kind for x in e.shots[0].effects] == ["motion"] and "decay_s" not in e.shots[0].effects[0].model_dump()


def test_placement_yields_motion_only_and_the_hash_is_v5():
    a = make(200, parts=[("drop", 32, 200)], drops=[dict(beat=32)])
    out = place_effects(shots_for(200), a, bars_for(200), fx(motion=ON))
    assert {e.kind for s in out for e in s.effects} == {"motion"}
    h = effects_hash(a, bars_for(200), fx(motion=ON), shots_for(200))
    assert h != "" and len(h) == 64
    # the salt is the first thing fed: a v4 digest over the same inputs differs
    assert h != _hash_with_salt(b"effects-v4|", a, bars_for(200), fx(motion=ON), shots_for(200))


def _hash_with_salt(salt, a, bars, f, shots):
    import setcut.edit.effects as m
    src = hashlib.sha256
    class H:
        def __init__(self): self.h = src(); self.first = True
        def update(self, b):
            self.h.update(salt if self.first else b); self.first = False
        def hexdigest(self): return self.h.hexdigest()
    orig = m.hashlib.sha256
    m.hashlib.sha256 = lambda: H()
    try:
        return m.effects_hash(a, bars, f, shots)
    finally:
        m.hashlib.sha256 = orig


def test_motion_events_for_a_whole_set_fixture_are_unchanged():
    kinds = ["drop", "build", "groove", "mix", "calm"]
    parts = [(k, i * 20, i * 20 + 20) for i, k in enumerate(kinds)]
    a = make(200, parts=parts, drops=[dict(beat=0)])
    out = place_effects(shots_for(200, every=20), a, bars_for(200), fx(motion=ON))
    zs = [round(e.amount, 4) for s in out for e in s.effects if e.kind == "motion"]
    assert zs[:5] == [0.06, 0.051, 0.036, 0.03, 0.024]
