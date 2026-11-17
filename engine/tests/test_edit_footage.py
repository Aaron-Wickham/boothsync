from datetime import datetime

import numpy as np
import pytest

from setcut.edit.footage import CamTrack, covers, footage_tracks, recording_spans
from setcut.edit.video import VideoAnalysis
from setcut.project.models import Camera, Project, Recording, SyncResult


def _rec(rid: str, dur: float) -> Recording:
    return Recording(id=rid, files=[], media=[], duration_s=dur)


def _sync(offset: float, status="ok", drift=0.0, nudge=0.0) -> SyncResult:
    return SyncResult(offset_s=offset, drift_ppm=drift, confidence=0.9, status=status, nudge_s=nudge)


def _project(cams: list[Camera], sync: dict[str, SyncResult]) -> Project:
    return Project(id="p", name="p", created_at=datetime(2026, 1, 1), cameras=cams, sync=sync)


def _video(rid: str, dur: float, *, usable=True, motion=0.5, shake=0.0) -> VideoAnalysis:
    n = int(dur * 2)
    mo = motion if isinstance(motion, np.ndarray) else np.full(n, motion)
    sh = shake if isinstance(shake, np.ndarray) else np.full(n, shake)
    us = usable if isinstance(usable, list) else [usable] * n
    return VideoAnalysis(rec_id=rid, proxy_mtime_ns=0, usable=us, motion=list(mo), shake=list(sh))


BEATS = np.arange(0.0, 100.0, 0.5)


def test_coverage_from_offset_and_drift():
    p = _project([Camera(id="c", label="c", recordings=[_rec("r1", 60.0)])], {"r1": _sync(10.0)})
    spans = recording_spans(p)
    assert spans == {"r1": (pytest.approx(10.0), pytest.approx(70.0))}
    t = footage_tracks(p, {"r1": None}, BEATS)[0]
    assert t.rec_at[int(40 / 0.5)] == "r1"
    assert t.rec_at[int(80 / 0.5)] is None
    assert t.rec_at[int(5 / 0.5)] is None
    # drift stretches the end: 60 s at +1e5 ppm -> 66 s
    p2 = _project([Camera(id="c", label="c", recordings=[_rec("r1", 60.0)])], {"r1": _sync(10.0, drift=1e5)})
    assert recording_spans(p2)["r1"][1] == pytest.approx(76.0)


def test_gap_between_recordings_is_none():
    cam = Camera(id="c", label="c", recordings=[_rec("a", 30.0), _rec("b", 30.0)])
    p = _project([cam], {"a": _sync(0.0), "b": _sync(40.0)})
    t = footage_tracks(p, {}, BEATS)[0]
    assert t.rec_at[int(10 / 0.5)] == "a"
    assert t.rec_at[int(35 / 0.5)] is None
    assert t.rec_at[int(50 / 0.5)] == "b"
    assert not t.usable[int(35 / 0.5)] and t.alive[int(35 / 0.5)] == 0.0


def test_unmeasured_is_half_alive_and_usable_where_covered():
    p = _project([Camera(id="c", label="c", recordings=[_rec("r1", 60.0)])], {"r1": _sync(10.0)})
    t = footage_tracks(p, {"r1": None}, BEATS)[0]
    assert not t.measured
    i = int(40 / 0.5)
    assert t.usable[i] and t.alive[i] == 0.5
    assert not t.usable[0] and t.alive[0] == 0.0


def test_needs_review_counts_pending_does_not():
    cam = Camera(id="c", label="c", recordings=[_rec("a", 30.0), _rec("b", 30.0), _rec("m", 30.0), _rec("x", 30.0)])
    p = _project([cam], {
        "a": _sync(0.0, "needs_review"), "b": _sync(0.0, "pending"),
        "m": _sync(0.0, "manual"), "x": _sync(0.0, "manual_required"),
    })
    assert set(recording_spans(p)) == {"a", "m"}
    p2 = _project([Camera(id="c", label="c", recordings=[_rec("b", 30.0)])], {"b": _sync(0.0, "pending")})
    assert footage_tracks(p2, {}, BEATS)[0].rec_at == [None] * len(BEATS)
    assert recording_spans(p2) == {}


def test_missing_sync_not_placed():
    p = _project([Camera(id="c", label="c", recordings=[_rec("r", 30.0)])], {})
    assert recording_spans(p) == {}


def test_alive_measured_normalised_and_mobile_shake_penalised_less():
    n = 120
    motion = np.linspace(0.0, 1.0, n)
    shake = np.linspace(0.0, 1.0, n)
    cams = [
        Camera(id="f", label="f", role="wide", motion="fixed", recordings=[_rec("rf", 60.0)]),
        Camera(id="m", label="m", role="crowd", motion="mobile", recordings=[_rec("rm", 60.0)]),
    ]
    p = _project(cams, {"rf": _sync(0.0), "rm": _sync(0.0)})
    vids = {"rf": _video("rf", 60.0, motion=motion, shake=shake), "rm": _video("rm", 60.0, motion=motion, shake=shake)}
    tf, tm = footage_tracks(p, vids, BEATS)
    assert tf.measured and tm.measured
    i = int(55 / 0.5)  # high motion and high shake near the end
    assert 0.0 <= tf.alive[i] <= 1.0
    assert tm.alive[i] > tf.alive[i]
    # same motion, no shake: identical alive
    j = int(30 / 0.5)
    vids2 = {"rf": _video("rf", 60.0, motion=motion), "rm": _video("rm", 60.0, motion=motion)}
    tf2, tm2 = footage_tracks(p, vids2, BEATS)
    assert tf2.alive[j] == pytest.approx(tm2.alive[j])
    # motion matters: later (more motion) beats are livelier
    assert tf2.alive[int(50 / 0.5)] > tf2.alive[int(10 / 0.5)]


def test_unusable_samples_zero_alive():
    us = [True] * 60 + [False] * 60
    cam = Camera(id="c", label="c", recordings=[_rec("r", 60.0)])
    p = _project([cam], {"r": _sync(0.0)})
    t = footage_tracks(p, {"r": _video("r", 60.0, usable=us, motion=np.linspace(0, 1, 120))}, BEATS)[0]
    assert t.usable[int(10 / 0.5)] and t.alive[int(10 / 0.5)] > 0
    assert not t.usable[int(45 / 0.5)] and t.alive[int(45 / 0.5)] == 0.0


def test_covers():
    us = [True] * 80 + [False] * 40  # usable 0-40 s, unusable 40-60 s of the recording
    cam = Camera(id="c", label="c", recordings=[_rec("r", 60.0)])
    p = _project([cam], {"r": _sync(10.0)})
    t = footage_tracks(p, {"r": _video("r", 60.0, usable=us)}, BEATS)[0]
    spans = recording_spans(p)
    assert covers(t, 20.0, 30.0, spans) == "r"
    assert covers(t, 55.0, 65.0, spans) is None  # unusable
    assert covers(t, 41.0, 50.0, spans) == "r"  # rec 31-40 s: all usable
    assert covers(t, 45.0, 55.0, spans) is None  # rec 35-45 s: half unusable
    assert covers(t, 5.0, 15.0, spans) is None  # starts before the recording
    assert covers(t, 65.0, 75.0, spans) is None  # runs past the end
    assert covers(t, 40.0, 60.0, spans) is None  # 50% usable
    # exactly at the 90 % line: 9 usable of 10 beats-worth passes, 8 of 10 does not
    assert covers(t, 45.5, 55.0, spans) is None


def test_covers_spanning_two_recordings_is_none():
    cam = Camera(id="c", label="c", recordings=[_rec("a", 30.0), _rec("b", 30.0)])
    p = _project([cam], {"a": _sync(0.0), "b": _sync(30.0)})
    t = footage_tracks(p, {}, BEATS)[0]
    spans = recording_spans(p)
    assert covers(t, 10.0, 20.0, spans) == "a"
    assert covers(t, 40.0, 50.0, spans) == "b"
    assert covers(t, 25.0, 35.0, spans) is None


def test_camtrack_fields_and_roles():
    cam = Camera(id="c", label="c", role="decks", motion="mobile", recordings=[_rec("r", 60.0)])
    t = footage_tracks(_project([cam], {"r": _sync(0.0)}), {}, BEATS)[0]
    assert isinstance(t, CamTrack)
    assert (t.camera_id, t.role, t.motion) == ("c", "decks", "mobile")
    assert len(t.rec_at) == len(t.usable) == len(t.alive) == len(BEATS)
    assert t.usable.dtype == bool
