from datetime import datetime

import numpy as np
import pytest

from boothsync.edit.footage import CamTrack, covers, footage_tracks, recording_spans
from boothsync.edit.video import VideoAnalysis
from boothsync.project.models import Camera, Project, Recording, SyncResult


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


def test_truncated_analysis_tail_is_unusable():
    cam = Camera(id="c", label="c", recordings=[_rec("r", 60.0)])
    p = _project([cam], {"r": _sync(0.0)})
    v = _video("r", 20.0)  # only 40 samples for a 60 s recording
    t = footage_tracks(p, {"r": v}, BEATS)[0]
    assert t.usable[int(10 / 0.5)] and t.alive[int(10 / 0.5)] > 0
    assert not t.usable[int(50 / 0.5)] and t.alive[int(50 / 0.5)] == 0.0
    assert covers(t, 45.0, 55.0, recording_spans(p)) is None
    assert covers(t, 5.0, 15.0, recording_spans(p)) == "r"


def test_covers_checks_off_beat_boundaries():
    # sample k = rec second k/2; unusable only at 20.0-20.5 s (sample 40), beat 40 (master 20.0)
    us = [True] * 120
    us[40] = False
    cam = Camera(id="c", label="c", recordings=[_rec("r", 60.0)])
    p = _project([cam], {"r": _sync(0.0)})
    t = footage_tracks(p, {"r": _video("r", 60.0, usable=us)}, BEATS)[0]
    spans = recording_spans(p)
    # kill the beat entirely: three more unusable samples around, so 20.0-20.5 is dead
    assert covers(t, 10.0, 15.0, spans) == "r"
    us2 = [True] * 120
    us2[40] = us2[41] = False  # beats at 20.0 and 20.5 unusable (master 20.0-21.0)
    t2 = footage_tracks(p, {"r": _video("r", 60.0, usable=us2)}, BEATS)[0]
    assert covers(t2, 19.2, 20.2, spans) is None  # t1 off-beat inside the dead beat
    # t0 off-beat inside the dead beat 20.5: beat 21.0, 21.5 are fine but 20.7-21.0 is not
    assert covers(t2, 20.7, 22.0, spans) is None
    assert covers(t2, 21.2, 22.0, spans) == "r"
    assert covers(t2, 18.8, 19.7, spans) == "r"


def test_covers_ninety_percent_threshold():
    us = [True] * 120
    us[25] = False  # rec 12.5 s -> master 22.5 s (offset 10)
    cam = Camera(id="c", label="c", recordings=[_rec("r", 60.0)])
    p = _project([cam], {"r": _sync(10.0)})
    spans = recording_spans(p)
    t = footage_tracks(p, {"r": _video("r", 60.0, usable=us)}, BEATS)[0]
    assert covers(t, 20.0, 25.0, spans) == "r"  # 9 of 10 beats usable: exactly 90 %
    us[26] = False
    t = footage_tracks(p, {"r": _video("r", 60.0, usable=us)}, BEATS)[0]
    assert covers(t, 20.0, 25.0, spans) is None  # 8 of 10


def test_usable_samples_follow_drifted_position():
    # drift +1e5 ppm: master = rec * 1.1. Rec time >= 30 s unusable -> master >= 33 s.
    us = [True] * 60 + [False] * 60
    cam = Camera(id="c", label="c", recordings=[_rec("r", 60.0)])
    p = _project([cam], {"r": _sync(0.0, drift=1e5)})
    t = footage_tracks(p, {"r": _video("r", 60.0, usable=us)}, BEATS)[0]
    assert t.usable[int(31 / 0.5)]  # rec 28.2 s
    assert t.usable[int(32.5 / 0.5)]  # rec 29.5 s
    assert not t.usable[int(34 / 0.5)]  # rec 30.9 s


def test_gimbal_shake_weight():
    from boothsync.edit import footage
    assert footage.GIMBAL_SHAKE_W == 0.7
    n = 120
    motion, shake = np.linspace(0.0, 1.0, n), np.linspace(0.0, 1.0, n)
    cams = [Camera(id=m, label=m, role="wide", motion=m, recordings=[_rec(f"r{m}", 60.0)])
            for m in ("fixed", "gimbal", "mobile")]
    p = _project(cams, {f"r{m}": _sync(0.0) for m in ("fixed", "gimbal", "mobile")})
    vids = {f"r{m}": _video(f"r{m}", 60.0, motion=motion, shake=shake) for m in ("fixed", "gimbal", "mobile")}
    tf, tg, tm = footage_tracks(p, vids, BEATS)
    i = int(55 / 0.5)
    assert tf.alive[i] < tg.alive[i] < tm.alive[i]
    # weights 1.0 / 0.7 / 0.4 are evenly spaced, so the alive gaps are equal
    assert tg.alive[i] - tf.alive[i] == pytest.approx(tm.alive[i] - tg.alive[i])


def test_a_camera_with_no_footage_gets_no_track():
    """Its only import failed: nothing to cut to, so no track (and so no share in the edit's mix)."""
    real = Camera(id="a", label="a", recordings=[_rec("r", 60.0)])
    broken = Camera(id="b", label="Broken Card", recordings=[])
    p = _project([real, broken], {"r": _sync(0.0)})
    assert [t.camera_id for t in footage_tracks(p, {}, BEATS)] == ["a"]
