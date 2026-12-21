"""Part kinds since 3.0 (intro .. outro; "calm" read as a legacy kind) and shot plans (boothsync.edit.plans)."""
from __future__ import annotations

import pytest
from pydantic import ValidationError
from test_edit_cadence import P, make
from test_edit_generate import FULL, gen, rig

from boothsync.analysis.effective import EffectivePart, OpsBody
from boothsync.analysis.structure import Part
from boothsync.edit import plans
from boothsync.edit.generate import MixTargets
from boothsync.project.models import (
    PART_KINDS,
    AnalysisOverrides,
    EditSettings,
    EffectSetting,
    EffectSettings,
    KindOverride,
    PartEdit,
    PartOverride,
)

# ------------------------------------------------------------------ legacy "calm"


def test_a_saved_calm_kind_reads_as_a_breakdown():
    assert PartEdit(op="set_kind", t=1.0, kind="calm").kind == "breakdown"
    assert PartEdit.model_validate({"op": "split", "t": 1.0, "kind": "calm"}).kind == "breakdown"
    assert Part(id="p1", kind="calm", start=0.0, end=1.0).kind == "breakdown"
    assert EffectivePart(id="p1", kind="calm", start=0.0, end=1.0).kind == "breakdown"
    ov = AnalysisOverrides.model_validate({"part_edits": [{"op": "set_kind", "t": 2.0, "kind": "calm"}]})
    assert ov.part_edits[0].kind == "breakdown"
    assert PartEdit(op="split", t=1.0).kind is None


def test_a_saved_calm_kind_setting_spreads_to_intro_breakdown_and_outro():
    s = EditSettings.model_validate({"kind_overrides": {"calm": {"rate": 32}, "intro": {"rate": 4}, "drop": {"rate": 2}}})
    assert s.kind_overrides == {"intro": KindOverride(rate=4),  # its own setting wins
                                "breakdown": KindOverride(rate=32), "outro": KindOverride(rate=32),
                                "drop": KindOverride(rate=2)}
    fx = EffectSettings.model_validate({"kinds": {"calm": {"on": False, "intensity": 20}}})
    assert set(fx.kinds) == {"intro", "breakdown", "outro"}
    assert all(v == EffectSetting(on=False, intensity=20) for v in fx.kinds.values())


def test_unknown_kinds_are_still_rejected():
    with pytest.raises(ValidationError):
        PartEdit(op="set_kind", t=1.0, kind="loud")
    with pytest.raises(ValidationError):
        EditSettings.model_validate({"kind_overrides": {"loud": {"rate": 4}}})
    with pytest.raises(ValidationError):
        EffectSettings.model_validate({"kinds": {"loud": {"on": True, "intensity": 50}}})
    with pytest.raises(ValidationError):
        Part(id="p1", kind="loud", start=0.0, end=1.0)


def test_ops_take_only_todays_kinds():
    for op in ({"op": "split_part", "t": 1.0, "kind": "calm"}, {"op": "set_part_kind", "t": 1.0, "kind": "calm"}):
        with pytest.raises(ValidationError):
            OpsBody.model_validate({"ops": [op]})
    for kind in PART_KINDS:
        assert OpsBody.model_validate({"ops": [{"op": "set_part_kind", "t": 1.0, "kind": kind}]}).ops[0].kind == kind


# ------------------------------------------------------------------ the plan setting


def test_settings_without_a_plan_read_even():
    assert EditSettings().plan == "even"
    assert EditSettings.model_validate({"energy": 2, "ratios": {"a": 60}}).plan == "even"
    assert EditSettings.model_validate({"plan": "crowd"}).plan == "crowd"
    with pytest.raises(ValidationError):
        EditSettings.model_validate({"plan": "loud"})


# ------------------------------------------------------------------ plans.weight / plans.apply


def test_weight_is_one_for_even_unknown_kinds_and_outside_parts():
    for role in plans.ROLES:
        for kind in PART_KINDS:
            assert plans.weight("even", kind, role) == 1.0
        assert plans.weight("club", None, role) == 1.0
        assert plans.weight("club", "calm", role) == 1.0
    assert plans.weight("nope", "drop", "crowd") == 1.0


def test_weight_follows_the_plan_and_the_kind():
    # club: the room in a drop, the decks in a build and a mix
    assert plans.weight("club", "drop", "crowd") > plans.weight("club", "drop", "decks")
    assert plans.weight("club", "build", "decks") > plans.weight("club", "build", "crowd")
    assert plans.weight("club", "mix", "decks") > plans.weight("club", "mix", "crowd")
    # crowd scales the room up and the DJ down; dj the other way
    assert plans.weight("crowd", "drop", "crowd") == pytest.approx(2.0 * plans.weight("club", "drop", "crowd"))
    assert plans.weight("dj", "drop", "dj_face") == pytest.approx(2.0 * plans.weight("club", "drop", "dj_face"))
    # a custom role is "other"
    assert plans.role_key("my cam") == "other"
    assert plans.weight("club", "drop", "my cam") == plans.weight("club", "drop", "other")
    assert all(k in plans._CLUB for k in PART_KINDS)


def test_apply_even_leaves_the_targets_unchanged():
    t = {"a": 0.6, "b": 0.3, "c": 0.1}
    roles = {"a": "wide", "b": "decks", "c": "crowd"}
    for kind in (*PART_KINDS, None):
        assert plans.apply(t, roles, "even", kind) == pytest.approx(t)


def test_apply_weights_and_renormalises():
    t = {"a": 0.5, "b": 0.5}
    roles = {"a": "crowd", "b": "decks"}
    w_c, w_d = plans.weight("club", "drop", "crowd"), plans.weight("club", "drop", "decks")
    out = plans.apply(t, roles, "club", "drop")
    assert out == pytest.approx({"a": w_c / (w_c + w_d), "b": w_d / (w_c + w_d)})
    assert sum(out.values()) == pytest.approx(1.0)
    assert plans.apply({"a": 0.0, "b": 0.0}, roles, "club", "drop") == {"a": 0.0, "b": 0.0}
    # a camera without a role is "other"
    assert plans.apply(t, {}, "club", "drop") == pytest.approx(t)


def test_mix_targets_weight_the_song_or_set_mix_but_never_a_section_or_kind_set_by_hand():
    a = make(200, parts=[("drop", 0, 100), ("build", 100, 150), ("groove", 150, 200)])
    roles = {"a": "crowd", "b": "decks"}
    ids = ["a", "b"]
    drop, build, groove = a.parts

    def at(s, part):
        return MixTargets(a, s, ids, roles).at(part.id, part.start + P)

    even = EditSettings(ratios={"a": 50, "b": 50})
    assert at(even, drop) == pytest.approx({"a": 0.5, "b": 0.5})
    club = even.model_copy(update={"plan": "club"})
    assert at(club, drop) == pytest.approx(plans.apply({"a": 0.5, "b": 0.5}, roles, "club", "drop"))
    assert at(club, drop)["a"] > 0.5 and at(club, build)["a"] < 0.5
    set_kind = club.model_copy(update={"kind_overrides": {"drop": KindOverride(ratios={"a": 10, "b": 90})}})
    assert at(set_kind, drop) == pytest.approx({"a": 0.1, "b": 0.9})
    set_part = club.model_copy(update={"part_overrides": [PartOverride(t=160 * P, ratios={"a": 30, "b": 70})]})
    assert at(set_part, groove) == pytest.approx({"a": 0.3, "b": 0.7})


def _share(e, cam, lo, hi):
    return sum(min(x.end, hi) - max(x.start, lo) for x in e.shots
               if x.camera_id == cam and x.end > lo and x.start < hi) / (hi - lo)


def test_a_plan_steers_the_cut_and_even_matches_no_plan():
    a = make(1600, parts=[("build", 0, 400), ("drop", 400, 1600)], drops=[dict(beat=400)])
    tracks, recs = rig(a, [("a", "crowd", FULL), ("b", "decks", FULL)])
    base = EditSettings(ratios={"a": 50, "b": 50})
    even = gen(a, tracks, recs, base)
    assert even.shots == gen(a, tracks, recs, base.model_copy(update={"plan": "even"})).shots
    crowd = gen(a, tracks, recs, base.model_copy(update={"plan": "crowd"}))
    mid = 400 * P
    assert _share(crowd, "a", mid, a.duration_s) > _share(even, "a", mid, a.duration_s) + 0.1
    assert _share(crowd, "a", mid, a.duration_s) > 0.6


def test_a_drops_first_shot_favours_the_plans_drop_camera():
    # four drops; the camera with the most drop weight opens each under "crowd" for most seeds
    parts, drops = [], []
    for k in range(0, 1024, 256):
        parts += [("build", k, k + 64), ("drop", k + 64, k + 256)]
        drops.append(dict(beat=k + 64))
    a = make(1024, parts=parts, drops=drops)
    tracks, recs = rig(a, [("a", "crowd", FULL), ("b", "decks", FULL), ("c", "booth", FULL)])

    def opened_by_a(plan, **kw):
        hits = total = 0
        for seed in range(1, 6):
            e = gen(a, tracks, recs, EditSettings(plan=plan, **kw), seed)
            openers = []
            for d in a.drops:
                first = next(x for x in e.shots if x.start <= d.t + 1e-6 < x.end)
                total += 1
                hits += first.camera_id == "a"
                openers.append(first.camera_id)
            if kw.get("hero_drops", True):  # the hero opener: never the same camera on two drops running
                assert all(x != y for x, y in zip(openers, openers[1:])), (plan, seed, openers)
        return hits / total

    assert opened_by_a("crowd", hero_drops=False) >= 0.75
    assert opened_by_a("club", hero_drops=False) >= 0.75  # club's drop camera is the room too
    assert opened_by_a("even", hero_drops=False) < 0.5  # no plan: no favourite
    # with the hero opener (the default) the plan's camera still opens every other drop at least
    assert opened_by_a("crowd") >= 0.45 and opened_by_a("club") >= 0.45
