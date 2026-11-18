"""edit.json storage, the inputs hash and EditSettings on the project."""
from __future__ import annotations

import json
from datetime import UTC, datetime

import numpy as np
from test_edit_cadence import make

from setcut.edit import store
from setcut.edit.models import CameraShare, Edit, EditStats, Shot
from setcut.edit.video import VideoAnalysis
from setcut.project.models import Camera, EditSettings, PartOverride, Project, Recording, SyncResult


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
