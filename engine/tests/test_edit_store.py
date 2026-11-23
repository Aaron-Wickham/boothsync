"""edit.json storage, the inputs hash and EditSettings on the project."""
from __future__ import annotations

import json
from datetime import UTC, datetime

import numpy as np
from test_edit_cadence import make

from setcut.edit import store
from setcut.edit.models import CameraShare, Edit, EditStats, Shot
from setcut.edit.video import VideoAnalysis
from setcut.project.models import (
    Camera,
    EditSettings,
    KindOverride,
    PartOverride,
    Project,
    Recording,
    SongOverride,
    SyncResult,
)


def an_edit(h="h") -> Edit:
    return Edit(
        created_at=datetime(2026, 1, 1, tzinfo=UTC), seed=5, inputs_hash=h, settings=EditSettings(),
        shots=[Shot(start=0, end=4, camera_id="c1", recording_id="r1", cut="start")],
        stats=EditStats(alive=50, shots=1, median_shot_beats=8, shares=[CameraShare(camera_id="c1", target=1, actual=1)]),
        notes=[])


def project(nudge=0.0, cams=("c1", "c2")) -> Project:
    return Project(
        id="p", name="p", created_at=datetime(2026, 1, 1),
        cameras=[Camera(id=c, label=c, recordings=[Recording(id=f"{c}-r", files=[], media=[], duration_s=100.0)])
                 for c in cams],
        sync={f"{c}-r": SyncResult(offset_s=1.0, drift_ppm=0.0, confidence=0.9, status="ok", nudge_s=nudge)
              for c in cams})


def test_save_and_load_round_trip_leaves_no_temp_files(tmp_path):
    e = an_edit()
    path = store.save_edit(tmp_path, e)
    assert path == tmp_path / "edit" / "edit.json"
    assert store.load_edit(tmp_path) == e
    assert [p.name for p in path.parent.iterdir()] == ["edit.json"]


def test_missing_edit_is_none_not_unreadable(tmp_path):
    assert store.read_edit(tmp_path) == (None, False)


def test_unreadable_edit_is_reported_and_left_alone(tmp_path):
    path = tmp_path / "edit" / "edit.json"
    path.parent.mkdir()
    path.write_text("{not json")
    assert store.read_edit(tmp_path) == (None, True)
    assert path.read_text() == "{not json"
    store.set_aside(tmp_path)
    assert (tmp_path / "edit" / "edit.unreadable.json").read_text() == "{not json"
    assert not path.exists()


def test_old_project_json_loads_with_default_settings():
    p = Project(id="p", name="p", created_at=datetime(2026, 1, 1))
    raw = json.loads(p.model_dump_json())
    del raw["edit_settings"]
    assert Project.model_validate(raw).edit_settings == EditSettings()


def test_inputs_hash_follows_its_inputs():
    a = make(100)
    base = store.inputs_hash(a, project(), {})
    assert store.inputs_hash(a, project(), {}) == base
    assert store.inputs_hash(a, project(nudge=0.1), {}) != base  # sync nudged
    assert store.inputs_hash(a, project(cams=("c1",)), {}) != base  # camera removed
    p = project()
    p.edit_settings = EditSettings(energy=2)
    assert store.inputs_hash(a, p, {}) != base
    va = VideoAnalysis(rec_id="c1-r", proxy_mtime_ns=7, usable=[True], motion=[0.0], shake=[0.0])
    assert store.inputs_hash(a, project(), {"c1-r": va}) != base
    assert store.inputs_hash(make(100, drops=[dict(beat=40)]), project(), {}) != base


def test_confirming_a_drop_changes_the_hash_only_where_the_cuts_read_it():
    sure = store.inputs_hash(make(100, drops=[dict(beat=40)]), project(), {})
    assert store.inputs_hash(make(100, drops=[dict(beat=40, confirmed=True)]), project(), {}) == sure
    unsure = dict(beat=40, beat_unsure=True)
    stretch = store.inputs_hash(make(100, drops=[unsure], unsure=[(32, 48)]), project(), {})
    assert store.inputs_hash(make(100, drops=[dict(unsure, confirmed=True)], unsure=[(32, 48)]),
                             project(), {}) != stretch


def test_ratios_of_unknown_cameras_are_dropped_at_read_time():
    p = project()
    p.edit_settings = EditSettings(ratios={"c1": 60, "gone": 40},
                                   part_overrides=[PartOverride(t=3.0, ratios={"gone": 100, "c2": 10})])
    s = store.project_settings(p)
    assert s.ratios == {"c1": 60}
    assert s.part_overrides[0].ratios == {"c2": 10}
    assert p.edit_settings.ratios == {"c1": 60, "gone": 40}  # stored as the user left it
    assert store.inputs_hash(make(10), p, {}) == store.inputs_hash(
        make(10), p.model_copy(update={"edit_settings": s}), {})


# hashes computed before kind and song levels existed (Phase 4b), and with the drop, part and song ids
# then in the hash (`legacy`): an edit saved then must not go stale
OLD_HASH_DEFAULT = "6d6c1276776f894167aaa98da51d98a3bcdddc4724e62af25de1010224f8594a"
OLD_HASH_SAVED = "cf0fbd5f34cd5947d918226816e30fccec1655daa68574d15c1bc8c2c63d35d5"
OLD_SETTINGS = {"energy": 2, "ratios": {"c1": 60, "c2": 40},
                "part_overrides": [{"t": 20.0, "rate": 4, "ratios": {"c1": 100}}, {"t": 30.0, "rate": None, "ratios": None}]}


def _old_analysis():
    """The test analysis stamped as made before 3.0 (the stamp's version is hashed too, so a newer
    analysis always gives a new hash; what is pinned here is that old settings hash as they did)."""
    a = make(100, parts=[("drop", 16, 80)], drops=[dict(beat=16)])
    return a.model_copy(update={"stamp": a.stamp.model_copy(update={"analysis_version": "2b.1"})})


def test_old_settings_load_and_keep_their_inputs_hash(monkeypatch):
    monkeypatch.setattr(store, "GENERATOR_VERSION", None)  # as hashed before the generator had versions
    a = _old_analysis()
    assert store.inputs_hash(a, project(), {}, legacy=True) == OLD_HASH_DEFAULT
    p = project()
    p.edit_settings = EditSettings.model_validate(OLD_SETTINGS)
    assert p.edit_settings.kind_overrides == {} and p.edit_settings.song_overrides == []
    assert store.inputs_hash(a, p, {}, legacy=True) == OLD_HASH_SAVED
    # an old project file (settings without the new keys) round-trips to the same hash
    raw = json.loads(project().model_dump_json())
    raw["edit_settings"] = OLD_SETTINGS
    assert store.inputs_hash(a, Project.model_validate(raw), {}, legacy=True) == OLD_HASH_SAVED
    # the new levels do move it
    p.edit_settings = EditSettings.model_validate(OLD_SETTINGS | {"kind_overrides": {"drop": {"rate": 4}}})
    assert store.inputs_hash(a, p, {}, legacy=True) != OLD_HASH_SAVED
    p.edit_settings = EditSettings.model_validate(OLD_SETTINGS | {"song_overrides": [{"t": 1.0, "rate": 4}]})
    assert store.inputs_hash(a, p, {}, legacy=True) != OLD_HASH_SAVED


def test_settings_without_a_plan_read_even_and_keep_their_hash_a_plan_moves_it(monkeypatch):
    monkeypatch.setattr(store, "GENERATOR_VERSION", None)  # as hashed before the generator had versions
    a = _old_analysis()
    p = project()
    p.edit_settings = EditSettings.model_validate(OLD_SETTINGS)
    assert p.edit_settings.plan == "even"
    assert store.inputs_hash(a, p, {}, legacy=True) == OLD_HASH_SAVED
    p.edit_settings = EditSettings.model_validate(OLD_SETTINGS | {"plan": "even"})
    assert store.inputs_hash(a, p, {}, legacy=True) == OLD_HASH_SAVED  # "even" is hashed as no plan
    for plan in ("club", "crowd", "dj"):
        p.edit_settings = EditSettings.model_validate(OLD_SETTINGS | {"plan": plan})
        assert store.inputs_hash(a, p, {}, legacy=True) != OLD_HASH_SAVED, plan
    assert store.project_settings(p).plan == "dj"  # clean_settings keeps the plan


def test_old_settings_with_a_calm_kind_load_as_its_three_kinds_and_change_the_hash():
    a = _old_analysis()
    p = project()
    p.edit_settings = EditSettings.model_validate(OLD_SETTINGS | {"kind_overrides": {"calm": {"rate": 32}}})
    assert set(p.edit_settings.kind_overrides) == {"intro", "breakdown", "outro"}
    assert all(o.rate == 32 for o in p.edit_settings.kind_overrides.values())
    calm = store.inputs_hash(a, p, {})
    assert calm != OLD_HASH_SAVED
    # the same as saving the three kinds today
    p.edit_settings = EditSettings.model_validate(OLD_SETTINGS | {"kind_overrides": {
        k: {"rate": 32} for k in ("intro", "breakdown", "outro")}})
    assert store.inputs_hash(a, p, {}) == calm


def test_kind_and_song_ratios_of_unknown_cameras_are_dropped_at_read_time():
    p = project()
    p.edit_settings = EditSettings(
        kind_overrides={"build": KindOverride(rate=4, ramp=(8, 2), ratios={"gone": 100, "c1": 20})},
        song_overrides=[SongOverride(t=3.0, rate=8, ratios={"gone": 5, "c2": 10}), SongOverride(t=9.0, rate=2)])
    s = store.project_settings(p)
    assert s.kind_overrides == {"build": KindOverride(rate=4, ramp=(8, 2), ratios={"c1": 20})}
    assert s.song_overrides == [SongOverride(t=3.0, rate=8, ratios={"c2": 10}), SongOverride(t=9.0, rate=2)]
    assert p.edit_settings.kind_overrides["build"].ratios == {"gone": 100, "c1": 20}  # not on disk


def test_the_generator_version_moves_the_hash_and_the_cut_features_at_their_defaults_do_not():
    """Saved edits are made again once by a new generator; a cut feature moves the hash only when set off its default."""
    a = _old_analysis()
    p = project()
    p.edit_settings = EditSettings.model_validate(OLD_SETTINGS)
    now = store.inputs_hash(a, p, {}, legacy=True)
    assert now != OLD_HASH_SAVED  # the generator's version is hashed: the edit is made again
    p.edit_settings = EditSettings.model_validate(OLD_SETTINGS | {"hero_drops": True, "strobe": False, "punch_ins": None})
    assert store.inputs_hash(a, p, {}, legacy=True) == now  # the defaults, written out, hash as not there
    for change in ({"strobe": True}, {"punch_ins": "lots"}, {"hero_drops": False}, {"pace_from_energy": False},
                   {"role_rules": False}):
        p.edit_settings = EditSettings.model_validate(OLD_SETTINGS | change)
        assert store.inputs_hash(a, p, {}, legacy=True) != now, change
        assert store.project_settings(p).model_dump(include=set(change)) == change  # clean_settings keeps them
