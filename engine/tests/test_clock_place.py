"""Same-camera clock placement pass (synthetic signals)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import numpy as np
import pytest

from conftest import make_camera, noise_bursts
from setcut.project.models import (
    Camera,
    Fps,
    MediaInfo,
    Project,
    Recording,
    SyncReason,
    SyncResult,
    SyncWindow,
)
from setcut.sync.clock_place import clock_starts, place_camera
from setcut.sync.service import sync_arrays

SR = 16000
FPS = 30.0
DRIFT_PPM = -20.0
CAM_START = 5.0  # master time at camera-signal t=0
BASE = datetime(2026, 3, 1, 22, 0, 0, tzinfo=timezone.utc)
# camera-signal spans (start, end) of the four recordings; gaps between them
SPANS = {"r1": (0.0, 70.0), "r2": (80.0, 120.0), "r3": (125.0, 127.5), "r4": (135.0, 245.0)}
DECOY_AT = 260.0  # master copy of r2's span lives here (coarse can land on it)


def _noop(frac: float, msg: str) -> None:
    pass


# make_camera's resampling and reverb shift the camera audio by a few ms; measured once
# from a full sync of a long recording, so "true" means where the engine places clean audio.
_BIAS: list[float] = [0.0]


def true_offset(rid: str) -> float:
    return CAM_START + SPANS[rid][0] * (1 + DRIFT_PPM * 1e-6) + _BIAS[0]


@pytest.fixture(scope="module")
def signals():
    master = noise_bursts(310, SR, seed=11)
    # r2's master span repeats later in the set: an exact copy at DECOY_AT.
    a = int(round(true_offset("r2") * SR))
    n = int(round(40.5 * SR))
    d = int(DECOY_AT * SR)
    master[d : d + n] = master[a : a + n]
    cam = make_camera(master, sr=SR, start_s=CAM_START, seconds=250, drift_ppm=DRIFT_PPM, seed=5)
    recs = {rid: cam[int(round(s * SR)) : int(round(e * SR))] for rid, (s, e) in SPANS.items()}
    _BIAS[0] = 0.0
    _BIAS[0] = sync_arrays(master, recs["r1"], SR, FPS, _noop).offset_s - true_offset("r1")
    assert abs(_BIAS[0]) < 0.01
    return master, recs


def _media(dur: float, ct: datetime | None) -> MediaInfo:
    return MediaInfo(
        path="x.mp4", duration_s=dur, width=1920, height=1080, fps=Fps(num=30, den=1),
        video_codec="h264", bit_depth=8, aspect_label="16:9", color_profile="standard",
        color_confidence=1.0, has_audio=True, audio_sample_rate=48000, creation_time=ct,
        camera_model=None, is_gopro=False, variable_fps=False,
    )


def _camera(convention: str = "start", rids=("r1", "r2", "r3", "r4")) -> Camera:
    recs = []
    for rid in rids:
        s, e = SPANS[rid]
        # The camera clock is far off in absolute terms (base) and has 1 s resolution.
        t = s if convention == "start" else e
        ct = BASE + timedelta(seconds=int(np.floor(t)))
        recs.append(Recording(id=rid, files=[f"/cam/{rid}.mp4"], media=[_media(e - s, ct)], duration_s=e - s))
    return Camera(id="c", label="Cam 1", recordings=recs)


def _anchor(rid: str) -> SyncResult:
    off = true_offset(rid)
    dur = SPANS[rid][1] - SPANS[rid][0]
    wins = [
        SyncWindow(rec_t=t, offset_s=off + t * DRIFT_PPM * 1e-6, score=0.95, inlier=True)
        for t in np.linspace(4, dur - 4, 6)
    ]
    return SyncResult(offset_s=off, drift_ppm=DRIFT_PPM, confidence=0.95, status="ok", windows=wins)


def _weak(offset: float, n_windows: int, reasons: list[str]) -> SyncResult:
    wins = [SyncWindow(rec_t=4.0 + 30 * i, offset_s=offset, score=0.8, inlier=True) for i in range(n_windows)]
    return SyncResult(
        offset_s=offset, drift_ppm=0.0, confidence=0.8, status="needs_review", windows=wins,
        reasons=[SyncReason(code=c, short="x", detail="x") for c in reasons],
    )


def _project(cam: Camera, sync: dict[str, SyncResult]) -> Project:
    return Project(id="p", name="p", created_at=BASE, cameras=[cam], sync=sync,
                   settings={"fps": Fps(num=30, den=1)})


def _loader(recs):
    return lambda rec: recs[rec.id]


def _base_sync(signals) -> dict[str, SyncResult]:
    master, recs = signals
    # r2: what the global search did — check its envelope match really is ambiguous,
    # then pin it on the decoy copy (the failure we are fixing).
    r2 = sync_arrays(master, recs["r2"], SR, FPS, _noop)
    assert any(r.code == "ambiguous_match" for r in r2.reasons)
    decoy = DECOY_AT
    return {
        "r1": _anchor("r1"),
        "r2": _weak(decoy, 2, ["ambiguous_match", "few_check_points"]),
        "r3": _weak(true_offset("r3") + 41.0, 0, ["few_check_points"]),  # coarse guessed wrong
        "r4": _anchor("r4"),
    }


def test_clock_model_start_convention_predicts_starts():
    cam = _camera("start")
    sync = {"r1": _anchor("r1"), "r4": _anchor("r4")}
    model = clock_starts(cam, sync, FPS)
    assert model is not None and model.convention == "start"
    for rec in cam.recordings:
        assert abs(model.predict(rec) - true_offset(rec.id)) < 1.0


def test_ambiguous_recording_is_placed_by_clock(signals):
    master, recs = signals
    cam = _camera("start")
    out = place_camera(_project(cam, _base_sync(signals)), cam, master, _loader(recs), _noop)
    r2 = out["r2"]
    assert abs(r2.offset_s + r2.nudge_s - true_offset("r2")) < 0.002
    assert r2.status == "ok"
    codes = [r.code for r in r2.reasons]
    assert codes == ["placed_by_clock"]
    assert r2.reasons[0].level == "info"
    assert r2.reasons[0].short == "Placed using camera clock"


def test_short_clip_is_placed_by_clock(signals):
    master, recs = signals
    cam = _camera("start")
    out = place_camera(_project(cam, _base_sync(signals)), cam, master, _loader(recs), _noop)
    r3 = out["r3"]
    assert abs(r3.offset_s - true_offset("r3")) < 0.020
    assert r3.status == "ok"
    assert "placed_by_clock" in [r.code for r in r3.reasons]
    assert all(r.level == "info" for r in r3.reasons)


def test_end_convention_camera_is_detected_and_placed(signals):
    master, recs = signals
    cam = _camera("end")
    sync = _base_sync(signals)
    model = clock_starts(cam, sync, FPS)
    assert model is not None and model.convention == "end"
    out = place_camera(_project(cam, sync), cam, master, _loader(recs), _noop)
    assert abs(out["r2"].offset_s - true_offset("r2")) < 0.002 and out["r2"].status == "ok"


def test_conventions_that_both_fail_give_no_model():
    cam = _camera("start")
    # Anchors whose clock deltas fit neither convention (clock reset between recordings).
    sync = {"r1": _anchor("r1"), "r4": _anchor("r4").model_copy(update={"offset_s": true_offset("r4") + 30})}
    assert clock_starts(cam, sync, FPS) is None


def test_single_recording_camera_is_untouched(signals):
    master, recs = signals
    cam = _camera("start", rids=("r2",))
    sync = {"r2": _weak(DECOY_AT, 2, ["ambiguous_match", "few_check_points"])}
    assert clock_starts(cam, sync, FPS) is None
    assert place_camera(_project(cam, sync), cam, master, _loader(recs), _noop) == {}


def test_manual_result_is_untouched(signals):
    master, recs = signals
    cam = _camera("start")
    sync = _base_sync(signals)
    sync["r2"] = SyncResult(offset_s=DECOY_AT, drift_ppm=0.0, confidence=1.0, status="manual", decision_rev=1)
    out = place_camera(_project(cam, sync), cam, master, _loader(recs), _noop)
    assert "r2" not in out
    assert out["r3"].status == "ok"  # the rest of the camera is still placed


def test_short_clip_agreeing_with_clock_becomes_ok_without_audio_work(signals):
    master, recs = signals
    cam = _camera("start")
    sync = _base_sync(signals)
    # a correct 2-window result flagged only for few check points
    sync["r2"] = _weak(true_offset("r2"), 2, ["few_check_points"])

    def no_audio(rec):
        raise AssertionError(f"should not load audio for {rec.id}")

    sync["r3"] = sync["r3"].model_copy(update={"status": "manual", "decision_rev": 1})
    out = place_camera(_project(cam, sync), cam, master, no_audio, _noop)
    assert out["r2"].status == "ok"
    assert out["r2"].reasons == []
    assert out["r2"].offset_s == true_offset("r2")


def test_unconfirmed_clip_is_flagged_at_clock_estimate(signals):
    master, recs = signals
    cam = _camera("start")
    sync = _base_sync(signals)
    silent = {**recs, "r3": np.zeros_like(recs["r3"])}
    out = place_camera(_project(cam, sync), cam, master, _loader(silent), _noop)
    r3 = out["r3"]
    assert r3.status == "needs_review"
    assert any(r.level == "warn" and r.code in ("clock_disagrees", "clock_estimate_only") for r in r3.reasons)
    assert abs(r3.offset_s - true_offset("r3")) < 1.0  # sits where the clock puts it
