"""Audit M1 / M2: Motion keeps its speed, not its total, across shot lengths; stronger bars move more;
builds push in; handed-over slivers, held frames and pieces under a beat hold still and take no slot."""
from __future__ import annotations

import pytest
from test_edit_cadence import P, make
from test_edit_effects import bars_for, fx, is_out, mshots

from boothsync.analysis.features import BarFeatures
from boothsync.edit.effects import LONG_MAX, REF_BEATS, effects_hash, place_effects
from boothsync.edit.models import Shot
from boothsync.project.models import EffectSetting

ON = EffectSetting(on=True)  # Medium: 6 % on a drop


def cuts(edges, **kw):
    return [Shot(start=a * P, end=b * P, camera_id="c1", recording_id="r1", cut="beat", **kw)
            for a, b in zip(edges[:-1], edges[1:])]


def speed(e):
    return e.amount / (e.end - e.start)


def bars(n, energy=lambda bar: 0.5):
    return [BarFeatures(bar=i + 1, start=i * 4 * P, end=(i + 1) * 4 * P, kick=energy(i + 1), bass=0.5, low=0.5,
                        riser=0.0, vocal=0.0, loudness=energy(i + 1)) for i in range(n // 4)]


# ---- M1: speed, not total ----

def test_short_and_reference_shots_zoom_at_the_same_speed():
    a = make(400, parts=[("drop", 0, 400)])
    edges = [0, 2, 4, 8, 16, 24, 40, 72, 400]  # 2, 2, 4, 8, 8, 16, 32 beats (and the rest)
    es = [m[0] for m in mshots(place_effects(cuts(edges), a, bars_for(400), fx(motion=ON)))]
    ref = 0.06 / (REF_BEATS * P)  # Medium on a drop over the reference shot
    for e in es[:6]:  # up to 16 beats: one speed
        assert speed(e) == pytest.approx(ref)
    assert es[0].amount == pytest.approx(0.06 * 2 / REF_BEATS) and es[3].amount == pytest.approx(0.06)


def test_a_2_beat_shot_is_at_most_a_few_times_faster_than_a_32_beat_one():
    a = make(400, parts=[("drop", 0, 400)])
    es = [m[0] for m in mshots(place_effects(cuts([0, 2, 34, 400]), a, bars_for(400), fx(motion=ON)))]
    assert speed(es[0]) / speed(es[1]) <= 2.0 + 1e-9  # was 16x
    assert es[1].amount == pytest.approx(0.06 * LONG_MAX)  # a long shot moves more in all, so it still shows
    assert es[2].amount == pytest.approx(0.06 * LONG_MAX)  # however long: capped


def test_scale_never_goes_under_1_and_the_fields_stay_two_straight_keys():
    a = make(400, parts=[("build", 0, 64), ("drop", 64, 400)], drops=[dict(beat=64)])
    out = place_effects(cuts([0, 2, 4, 6, 8, 16, 48, 64, 66, 70, 400]), a, bars_for(400), fx(motion=EffectSetting(on=True, intensity=100)))
    for e in (e for s in out for e in s.effects):
        assert e.kind == "motion" and e.amount > 0
        assert sorted((e.scale_from, e.scale_to)) == [1.0, pytest.approx(1 + e.amount)]
        assert 1 + e.amount <= 1 + 0.12 * LONG_MAX + 1e-9


def test_stronger_bars_get_stronger_moves():
    a = make(160, parts=[("drop", 0, 160)])
    loud = bars(160, lambda bar: 0.9 if 5 <= bar <= 6 else 0.3 if 9 <= bar <= 10 else 0.6)
    out = mshots(place_effects(cuts(list(range(0, 161, 8))), a, loud, fx(motion=ON)))
    typical, strong, weak = out[0][0].amount, out[2][0].amount, out[4][0].amount  # bars 1-2, 5-6, 9-10
    assert typical == pytest.approx(0.06)
    assert strong > typical > weak
    assert strong <= 0.06 * 1.25 + 1e-9 and weak >= 0.06 * 0.75 - 1e-9  # a nudge, not a new preset
    f = fx(motion=ON)
    assert effects_hash(a, loud, f, cuts([0, 8, 160])) != effects_hash(a, bars(160), f, cuts([0, 8, 160]))


def test_every_shot_of_a_build_pushes_in_and_the_drop_pulls_out():
    a = make(200, parts=[("groove", 0, 48), ("build", 48, 80), ("drop", 80, 200)], drops=[dict(beat=80)])
    edges = [*range(0, 48, 8), *range(48, 80, 2), *range(80, 201, 8)]
    out = place_effects(cuts(edges), a, bars_for(200), fx(motion=ON))
    by = {round(s.start / P): m[0] for s, m in zip(out, mshots(out))}
    assert all(not is_out(by[b]) for b in range(48, 80, 2))  # no in/out pumping through the build
    assert is_out(by[80])


def test_direction_follows_the_music_where_the_energy_rises_or_falls():
    a = make(320, parts=[("groove", 0, 320)])
    # bars 1-8 flat, 9-12 rising, 13-16 flat, 17-20 falling, then flat
    def energy(bar):
        if 9 <= bar <= 12:
            return 0.5 + 0.1 * (bar - 9)
        if 17 <= bar <= 20:
            return 0.8 - 0.1 * (bar - 17)
        return 0.8 if 13 <= bar <= 16 else 0.5
    out = place_effects(cuts(list(range(0, 321, 16))), a, bars(320, energy), fx(motion=ON))
    d = [is_out(m[0]) for m in mshots(out)]
    assert d[0:2] == [False, True]  # flat music: in, out
    assert d[2] is False and d[4] is True  # rising: in (the slot would say in); falling: out (the slot says in)
    flat = [is_out(m[0]) for m in mshots(place_effects(cuts(list(range(0, 321, 16))), a, bars(320), fx(motion=ON)))]
    assert flat[4] is False and d != flat  # so the order is no longer strictly in / out


# ---- M2: no Motion, and no slot, for slivers, held frames and anything under a beat ----

def test_a_piece_under_a_beat_gets_no_motion_and_takes_no_slot():
    a = make(200, parts=[("drop", 0, 200)])
    whole = place_effects(cuts([0, 8, 16, 24, 32, 200]), a, bars_for(200), fx(motion=ON))
    split = place_effects(cuts([0, 8, 16, 16.6, 24, 32, 200]), a, bars_for(200), fx(motion=ON))
    assert split[2].effects == []
    assert [is_out(m[0]) for m in mshots(whole)] == [is_out(m[0]) for m in mshots(split) if m]  # nothing flipped


def test_a_handed_over_sliver_gets_no_motion_and_does_not_flip_the_cuts_after_it():
    a = make(200, parts=[("drop", 0, 200)])
    sh = cuts([0, 8, 16, 22.6, 24, 32, 200])
    sliver = sh[3].model_copy(update={"cut": "handover", "camera_id": "c2", "recording_id": "r2"})  # 1.4 beats: 0.6 s
    assert sliver.end - sliver.start == pytest.approx(0.6)
    out = place_effects([*sh[:3], sliver, *sh[4:]], a, bars_for(200), fx(motion=ON))
    assert out[3].effects == []
    assert [is_out(m[0]) for m in mshots(out) if m] == [False, True, False, True, False]
    # the first piece of a split cut can be the sliver too (the cut's own camera comes in late)
    first = [*sh[:2], sh[2].model_copy(update={"end": 17.4 * P, "camera_id": "c2"}),
             sh[2].model_copy(update={"start": 17.4 * P, "end": 24 * P, "cut": "handover"}), *sh[4:]]
    out = place_effects(first, a, bars_for(200), fx(motion=ON))
    assert out[2].effects == [] and out[3].effects
    assert [is_out(m[0]) for m in mshots(out) if m] == [False, True, False, True, False]


def test_a_long_handed_over_stretch_is_a_shot_like_any_other():
    a = make(200, parts=[("drop", 0, 200)])
    sh = cuts([0, 8, 16, 24, 200])
    sh[2] = sh[2].model_copy(update={"cut": "handover", "camera_id": "c2"})
    assert place_effects(sh, a, bars_for(200), fx(motion=ON))[2].effects


def test_a_held_frame_gets_no_motion_and_takes_no_slot():
    a = make(200, parts=[("drop", 0, 200)])
    sh = cuts([0, 8, 16, 24, 32, 200])
    sh[2] = sh[2].model_copy(update={"cut": "hold", "hold": 12.0, "flags": ["held_frame"]})
    out = place_effects(sh, a, bars_for(200), fx(motion=ON))
    assert out[2].effects == []
    assert [is_out(m[0]) for m in mshots(out) if m] == [False, True, False, True]
    f = fx(motion=ON)
    assert effects_hash(a, bars_for(200), f, sh) != effects_hash(a, bars_for(200), f, cuts([0, 8, 16, 24, 32, 200]))
