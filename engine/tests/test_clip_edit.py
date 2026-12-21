"""A clip's own edit: storage, generating over a span, copying the set's cuts, the per-clip hash."""
from __future__ import annotations

from datetime import UTC, datetime

import numpy as np
import pytest
from test_edit_cadence import P, make
from test_edit_generate import FULL, check_valid, long_set, rig
from test_edit_store import an_edit

from boothsync.edit import clip_edit, store
from boothsync.edit.cadence import candidates
from boothsync.edit.generate import generate
from boothsync.edit.models import CameraShare, Edit, EditStats, Shot
from boothsync.project.models import Camera, EditSettings, EffectSetting, Project, Recording, SyncResult

SPAN = (200.0, 242.0)
A = make(1000)  # 140 BPM, 428 s


def beats(a, t0, t1):
    bt = np.array([b.t for b in a.grid.beats])
    return float(np.interp(t1, bt, np.arange(len(bt))) - np.interp(t0, bt, np.arange(len(bt))))


def edit_of(shots: list[Shot]) -> Edit:
    return Edit(created_at=datetime(2026, 1, 1, tzinfo=UTC), seed=1, inputs_hash="h", settings=EditSettings(),
                shots=shots, stats=EditStats(alive=0, shots=len(shots), median_shot_beats=0,
                                             shares=[CameraShare(camera_id="a", target=1, actual=1)]),
                notes=[])


def shot(t0, t1, cam, **kw):
    kw.setdefault("cut", "beat")
    return Shot(start=t0, end=t1, camera_id=cam, recording_id=f"{cam}-r", **kw)


def three_cams(a):
    return rig(a, [("a", "wide", FULL), ("b", "decks", FULL), ("c", "crowd", FULL)])


# ------------------------------------------------------------------ generate over a span


def test_generate_span_contiguous():
    a = long_set()
    tracks, recs = three_cams(a)
    s = EditSettings()
    e = generate(a, tracks, recs, s, 1, a.duration_s, span=SPAN)
    shots = e.shots
    assert shots[0].start == 200.0 and shots[-1].end == 242.0
    assert shots[0].cut == "start"
    for x, y in zip(shots, shots[1:]):
        assert x.end == y.start
    cand = {c.t for c in candidates(a, s, halves=True)}  # the generator's: half-rate beats too
    assert len(shots) > 2
    assert all(sh.start in cand for sh in shots[1:])
    assert sum(c.actual for c in e.stats.shares) == pytest.approx(1.0)  # shares of the span, not the set


def test_generate_span_keeps_fixed_inside_and_ignores_outside():
    a = long_set()
    tracks, recs = three_cams(a)
    lock = shot(240 * P, 248 * P, "b", locked=True)  # 102.9 s - 106.3 s: before the span
    inside = shot(480 * P, 488 * P, "b", locked=True)  # 205.7 s - 209.1 s
    assert SPAN[0] < inside.start < inside.end < SPAN[1] and lock.end < SPAN[0]
    e = generate(a, tracks, recs, EditSettings(), 1, a.duration_s, [lock, inside], span=SPAN)
    assert inside in e.shots and lock not in e.shots
    assert e.shots[0].start == 200.0 and e.shots[-1].end == 242.0


def test_full_span_is_the_full_set():
    a = long_set(nbeats=800)
    tracks, recs = three_cams(a)
    full = generate(a, tracks, recs, EditSettings(), 3, a.duration_s)
    spanned = generate(a, tracks, recs, EditSettings(), 3, a.duration_s, span=(0.0, a.duration_s))
    assert spanned.shots == full.shots and spanned.stats == full.stats and spanned.notes == full.notes
    check_valid(full, a.duration_s)


# ------------------------------------------------------------------ copy from the set


def test_copy_span_trims_and_keeps_locks():
    a = long_set()
    tracks, recs = three_cams(a)
    full = generate(a, tracks, recs, EditSettings(), 1, a.duration_s)
    k = next(i for i, sh in enumerate(full.shots) if sh.start > 210 and sh.end < 235)
    shots = list(full.shots)
    motion = EffectSetting(on=True, intensity=80)
    shots[k] = shots[k].model_copy(update={"locked": True, "motion": motion})
    out = clip_edit.copy_span(full.model_copy(update={"shots": shots}), 200.0, 242.0, a)
    assert out is not None
    assert out[0].start == 200.0 and out[-1].end == 242.0
    for x, y in zip(out, out[1:]):
        assert x.end == y.start
    locked = [sh for sh in out if sh.locked]
    assert len(locked) == 1
    assert (locked[0].start, locked[0].end, locked[0].camera_id, locked[0].motion) == (
        shots[k].start, shots[k].end, shots[k].camera_id, motion)
    # the cuts inside are the set's own (one within a beat of an edge is merged away)
    assert [(sh.start, sh.camera_id) for sh in out[1:] if sh.start < 242.0 - P] == [
        (sh.start, sh.camera_id) for sh in full.shots if 200.0 + P < sh.start < 242.0 - P]
    assert all(beats(a, sh.start, sh.end) >= 1.0 for sh in out)


def test_copy_span_merges_sliver():
    a = make(1000)
    edge = 200.0 + 0.1 * P
    set_edit = edit_of([shot(0.0, edge, "a", cut="start"), shot(edge, 230.0, "b"),
                        shot(230.0, 242.0 - 0.1 * P, "c", locked=True), shot(242.0 - 0.1 * P, 400.0, "a")])
    out = clip_edit.copy_span(set_edit, 200.0, 242.0, a)
    assert out is not None
    assert out[0].start == 200.0 and out[-1].end == 242.0
    assert all(beats(a, sh.start, sh.end) >= 1.0 for sh in out)
    assert [sh.camera_id for sh in out] == ["b", "c"]
    assert out[0].cut == "start" and out[1].locked


def test_copy_span_nothing_overlaps():
    a = make(1000)
    assert clip_edit.copy_span(edit_of([shot(0.0, 100.0, "a", cut="start")]), 200.0, 242.0, a) is None


def test_copy_span_single_shot_is_trimmed_not_merged():
    a = make(1000)
    out = clip_edit.copy_span(edit_of([shot(0.0, 400.0, "a", cut="start")]), 200.0, 242.0, a)
    assert out is not None and [(sh.start, sh.end, sh.camera_id) for sh in out] == [(200.0, 242.0, "a")]


# ------------------------------------------------------------------ per-clip hash


def hash_project(nudge_out=0.0, nudge_in=0.0) -> Project:
    """c1 placed over the whole set, c2 placed over 500-600 s (outside the span)."""
    return Project(
        id="p", name="p", created_at=datetime(2026, 1, 1),
        cameras=[Camera(id="c1", label="c1", recordings=[Recording(id="c1-r", files=[], media=[], duration_s=900.0)]),
                 Camera(id="c2", label="c2", recordings=[Recording(id="c2-r", files=[], media=[], duration_s=100.0)])],
        sync={"c1-r": SyncResult(offset_s=-1.0, drift_ppm=0.0, confidence=0.9, status="ok", nudge_s=nudge_in),
              "c2-r": SyncResult(offset_s=500.0, drift_ppm=0.0, confidence=0.9, status="ok", nudge_s=nudge_out)})


def test_clip_hash_ignores_outside():
    def h(drop_beat=100, p=None, span=SPAN, s=EditSettings()):
        a = make(1000, drops=[dict(beat=drop_beat), dict(beat=500)],
                 parts=[("build", 0, 400), ("drop", 400, 1000)])
        return clip_edit.clip_inputs_hash(a, p or hash_project(), {}, span, s)

    base = h()
    assert h(drop_beat=120) == base  # a drop well before the span moved
    assert h(drop_beat=600) == h(drop_beat=620)  # ... and one after it (beyond the 1-beat margin)
    assert h(p=hash_project(nudge_out=0.2)) == base  # sync of a recording not in the span
    assert h(p=hash_project(nudge_in=0.2)) != base  # sync of one that is
    assert h(drop_beat=480) != h(drop_beat=484)  # a drop inside the span moved
    assert h(drop_beat=565) != h(drop_beat=600)  # within a beat of the end counts
    assert h(s=EditSettings(energy=2)) != base  # the clip's settings
    assert h(span=(200.0, 243.0)) != base
    # the set's hash still sees everything
    a1 = make(1000, drops=[dict(beat=100)])
    a2 = make(1000, drops=[dict(beat=120)])
    assert store.inputs_hash(a1, hash_project(), {}) != store.inputs_hash(a2, hash_project(), {})


# ------------------------------------------------------------------ trim or extend


def test_trim_or_extend():
    e = edit_of([shot(200.0, 210.0, "a", cut="start"), shot(210.0, 220.0, "b", locked=True),
                 shot(220.0, 230.0, "c", locked=True), shot(230.0, 242.0, "a")])
    kept, dropped = clip_edit.trim_or_extend(e, 200.0, 215.0, A)
    assert [(s.start, s.end, s.camera_id, s.locked) for s in kept] == [
        (200.0, 210.0, "a", False), (210.0, 215.0, "b", True)]
    assert [(s.start, s.camera_id, s.locked) for s in dropped] == [(220.0, "c", True), (230.0, "a", False)]

    kept, dropped = clip_edit.trim_or_extend(e, 205.0, 242.0, A)
    assert kept[0].start == 205.0 and kept[0].cut == "start" and len(kept) == 4 and dropped == []

    kept, dropped = clip_edit.trim_or_extend(e, 190.0, 250.0, A)  # lengthened: the caller fills 190-200, 242-250
    assert [(s.start, s.end) for s in kept] == [(s.start, s.end) for s in e.shots] and dropped == []
    assert kept[0].cut == "lock"  # no longer the clip's start


def test_trim_or_extend_leaves_no_sliver():
    e = edit_of([shot(200.0, 210.0, "a", cut="start"), shot(210.0, 220.0, "b", locked=True),
                 shot(220.0, 230.0, "c"), shot(230.0, 242.0, "a")])
    kept, dropped = clip_edit.trim_or_extend(e, 210.0 - 0.5 * P, 230.0 + 0.5 * P, A)
    assert all(beats(A, s.start, s.end) >= 1.0 for s in kept)
    assert [(s.start, s.end, s.camera_id) for s in kept] == [(210.0 - 0.5 * P, 220.0, "b"), (220.0, 230.0 + 0.5 * P, "c")]
    assert kept[0].cut == "start" and kept[0].locked
    assert [s.start for s in dropped] == [200.0, 230.0]  # the slivers' shots go with the dropped ones


# ------------------------------------------------------------------ storage


def test_clip_edit_files_separate(tmp_path):
    clip_id = "0123456789ab"
    path = store.save_edit(tmp_path, an_edit("clip"), clip_id)
    assert path == store.clip_edit_path(tmp_path, clip_id) == tmp_path / "edit" / "clips" / f"{clip_id}.json"
    assert not store.edit_path(tmp_path).exists()
    store.save_edit(tmp_path, an_edit("set"))
    store.save_edit(tmp_path, an_edit("clip2"), clip_id)
    assert store.read_edit(tmp_path) == (an_edit("set"), False)
    assert store.read_edit(tmp_path, clip_id) == (an_edit("clip2"), False)
    assert store.load_edit(tmp_path, clip_id) == an_edit("clip2")
    assert sorted(p.name for p in path.parent.iterdir()) == [f"{clip_id}.json"]

    store.move_clip_edit_aside(tmp_path, clip_id)
    assert store.read_edit(tmp_path, clip_id) == (None, False)
    assert (path.parent / f"{clip_id}.removed.json").exists()
    assert store.bring_back_clip_edit(tmp_path, clip_id) is True
    assert store.read_edit(tmp_path, clip_id) == (an_edit("clip2"), False)
    assert not (path.parent / f"{clip_id}.removed.json").exists()
    store.move_clip_edit_aside(tmp_path, "ffffffffffff")  # nothing to move: no error
    assert store.bring_back_clip_edit(tmp_path, "ffffffffffff") is False
    assert store.read_edit(tmp_path) == (an_edit("set"), False)


def test_bring_back_never_overwrites_a_newer_clip_edit(tmp_path):
    clip_id = "0123456789ab"
    store.save_edit(tmp_path, an_edit("old"), clip_id)
    store.move_clip_edit_aside(tmp_path, clip_id)
    store.save_edit(tmp_path, an_edit("new"), clip_id)
    assert store.bring_back_clip_edit(tmp_path, clip_id) is False
    assert store.read_edit(tmp_path, clip_id) == (an_edit("new"), False)
    removed = store.clip_edit_path(tmp_path, clip_id).with_name(f"{clip_id}.removed.json")
    assert store.Edit.model_validate_json(removed.read_text()) == an_edit("old")


def test_unreadable_clip_edit_is_set_aside_next_to_it(tmp_path):
    clip_id = "0123456789ab"
    path = store.clip_edit_path(tmp_path, clip_id)
    path.parent.mkdir(parents=True)
    path.write_text("{not json")
    assert store.read_edit(tmp_path, clip_id) == (None, True)
    store.set_aside(tmp_path, clip_id)
    assert (path.parent / f"{clip_id}.unreadable.json").read_text() == "{not json"
    assert not path.exists()


@pytest.mark.parametrize("bad", ["", "..", "../edit", "a/b", "a.b"])
def test_clip_edit_path_refuses_odd_ids(tmp_path, bad):
    with pytest.raises(ValueError):
        store.clip_edit_path(tmp_path, bad)
