"""Same-camera clock placement pass (synthetic signals)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import numpy as np
import pytest

from conftest import make_camera, noise_bursts
from boothsync.project.models import (
    Camera,
    Fps,
    MediaInfo,
    Project,
    Recording,
    SyncReason,
    SyncResult,
    SyncWindow,
)
from boothsync.sync.clock_place import (
    SEARCH_S,
    ClockModel,
    _fit,
    _place_one,
    _windows,
    clock_starts,
    place_camera,
)
from boothsync.sync.service import sync_arrays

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


def _media(dur: float, ct: datetime | None, gopro: bool = False) -> MediaInfo:
    return MediaInfo(
        path="x.mp4", duration_s=dur, width=1920, height=1080, fps=Fps(num=30, den=1),
        video_codec="h264", bit_depth=8, aspect_label="16:9", color_profile="standard",
        color_confidence=1.0, has_audio=True, audio_sample_rate=48000, creation_time=ct,
        camera_model=None, is_gopro=gopro, variable_fps=False,
    )


def _camera(convention: str = "start", rids=("r1", "r2", "r3", "r4"), gopro: bool = False) -> Camera:
    recs = []
    for rid in rids:
        s, e = SPANS[rid]
        # The camera clock is far off in absolute terms (base) and has 1 s resolution.
        t = s if convention == "start" else e
        ct = BASE + timedelta(seconds=int(np.floor(t)))
        recs.append(Recording(id=rid, files=[f"/cam/{rid}.mp4"], media=[_media(e - s, ct, gopro)],
                              duration_s=e - s))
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


def test_a_clip_placed_by_clock_lands_on_the_direct_sound_not_the_louder_echo(signals, monkeypatch):
    master, recs = signals
    monkeypatch.setitem(SPANS, "r3", (125.0, 133.0))
    whole = make_camera(master, sr=SR, start_s=CAM_START, seconds=250, drift_ppm=DRIFT_PPM, seed=5)
    clean, late = whole[125 * SR : 133 * SR], round(0.009 * SR)
    r3 = 0.9 * clean
    r3[late:] += clean[:-late]
    cam = _camera("start")
    out = place_camera(_project(cam, _base_sync(signals)), cam, master, _loader({**recs, "r3": r3}), _noop)
    assert abs(out["r3"].offset_s - true_offset("r3")) < 0.002 and out["r3"].status == "ok"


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


# -- review fixes: disagreeing evidence must never become a silent ok -----------------


def test_a_clip_without_its_music_goes_where_the_clock_puts_it_for_a_look(signals):
    """The engine didn't hear the music in it (the set hadn't started): its camera's other files know when it was."""
    master, recs = signals
    recs = {**recs, "r3": noise_bursts(2.5, SR, seed=99)}
    cam = _camera()
    sync = _base_sync(signals)
    sync["r3"] = sync_arrays(master, recs["r3"], SR, FPS, _noop)
    assert sync["r3"].status == "manual_required" and [r.code for r in sync["r3"].reasons] == ["music_not_heard"]
    out = place_camera(_project(cam, sync), cam, master, _loader(recs), _noop)
    assert out["r3"].status == "needs_review" and abs(out["r3"].offset_s - true_offset("r3")) < 1.0
    assert {r.code for r in out["r3"].reasons} >= {"music_not_heard", "clock_estimate_only"}


def test_disagreeing_windows_do_not_confirm():
    # three weak windows a second apart: a 125 000 ppm "line" through them is not evidence
    assert _fit([(4.0, 100.0, 0.25), (12.0, 101.0, 0.25), (20.0, 99.3, 0.25)], FPS, 0.0) is None
    # two of four agree: fewer than three inliers is not enough with >= 3 good windows
    assert _fit([(4.0, 100.0, 0.5), (12.0, 100.0, 0.5), (20.0, 103.0, 0.5), (28.0, 98.0, 0.5)], FPS, 0.0) is None
    # five windows on a steep line: drift beyond 200 ppm is not a camera clock
    steep = [(t, 100.0 + t * 500e-6, 0.9) for t in (4.0, 12.0, 20.0, 28.0, 36.0, 44.0)]
    assert _fit(steep, FPS, 0.0) is None
    # agreeing windows still confirm, with the prior drift when there are few of them
    ok = _fit([(4.0, 100.0, 0.5), (12.0, 100.0, 0.5), (20.0, 100.0, 0.5), (28.0, 107.0, 0.5)], FPS, 0.0)
    assert ok is not None and abs(ok[0] - 100.0) < 1e-6 and ok[1] == 0.0 and ok[2] == [True, True, True, False]


def test_strong_result_far_from_clock_is_kept_and_flagged(signals):
    master, recs = signals
    cam = _camera("start")
    sync = _base_sync(signals)
    strong = _anchor("r2").model_copy(update={"offset_s": DECOY_AT, "confidence": 0.8})
    sync["r2"] = strong  # passes its own rules (confidence < 0.9, so not an anchor)

    def loader(rec):
        if rec.id == "r2":
            raise AssertionError("a strong result far from the clock is not searched")
        return recs[rec.id]

    out = place_camera(_project(cam, sync), cam, master, loader, _noop)
    r2 = out["r2"]
    assert r2.offset_s == DECOY_AT and r2.status == "needs_review"
    (why,) = [r for r in r2.reasons if r.code == "clock_disagrees"]
    assert why.level == "warn" and why.short == "Camera clock disagrees"
    assert why.detail.startswith("Audio match is ") and why.detail.endswith("the clock may have jumped.")
    gap = DECOY_AT - true_offset("r2")  # the audio sits later than the clock says: signed +
    assert f"+{gap:.0f}" in why.detail or f"+{gap:.1f}" in why.detail


def test_low_score_inliers_near_clock_are_not_promoted(signals):
    master, recs = signals
    cam = _camera("start")
    sync = _base_sync(signals)
    wrong = true_offset("r2") + 0.4
    wins = [SyncWindow(rec_t=4.0 + 30 * i, offset_s=wrong, score=0.1, inlier=True) for i in range(2)]
    sync["r2"] = SyncResult(offset_s=wrong, drift_ppm=0.0, confidence=0.1, status="needs_review", windows=wins,
                            reasons=[SyncReason(code="few_check_points", short="x", detail="x")])
    silent = {**recs, "r2": np.zeros_like(recs["r2"])}
    out = place_camera(_project(cam, sync), cam, master, _loader(silent), _noop)
    assert out["r2"].status == "needs_review"


def test_agreeing_but_ambiguous_is_rechecked_by_fresh_search(signals):
    # positive control: right offset, flagged ambiguous, clock agrees -> fresh windows with
    # the repeat guard confirm it
    master, recs = signals
    cam = _camera("start")
    sync = _base_sync(signals)
    sync["r2"] = _weak(true_offset("r2"), 2, ["ambiguous_match", "few_check_points"])
    res = place_camera(_project(cam, sync), cam, master, _loader(recs), _noop)["r2"]
    assert res.status == "ok" and [r.code for r in res.reasons] == ["placed_by_clock"]
    assert abs(res.offset_s - true_offset("r2")) < 0.002
    assert "\u22120.0" not in res.reasons[0].detail  # no "-0.0 s"


def test_short_clip_with_a_clear_peak_is_ok_with_info_only(signals):
    master, recs = signals
    cam = _camera("start")
    out = place_camera(_project(cam, _base_sync(signals)), cam, master, _loader(recs), _noop)
    r3 = out["r3"]
    assert r3.status == "ok" and [r.code for r in r3.reasons] == ["placed_by_clock"]
    assert r3.reasons[0].level == "info"


def test_short_clip_in_repeating_audio_stays_at_clock_estimate(signals):
    master, recs = signals
    cam = _camera("start")
    # The music around r3 loops every 0.6 s: every shift in the search range matches.
    m2 = master.copy()
    a = int(round(true_offset("r3") * SR))
    chunk = m2[a : a + int(0.6 * SR)].copy()
    lo, hi = a - 3 * SR, a + 6 * SR
    m2[lo:hi] = np.tile(chunk, (hi - lo) // len(chunk) + 1)[: hi - lo]
    clip = {**recs, "r3": m2[a : a + int(2.5 * SR)].copy()}
    sync = _base_sync(signals)
    out = place_camera(_project(cam, sync), cam, m2, _loader(clip), _noop)
    r3 = out["r3"]
    model = clock_starts(cam, sync, FPS)
    assert r3.status == "needs_review"
    assert r3.offset_s == pytest.approx(model.predict(cam.recordings[2]))
    (why,) = [r for r in r3.reasons if r.code == "clock_estimate_only"]
    assert why.level == "warn" and why.short == "Very short; placed by clock"
    assert why.detail.endswith("Check it by eye.")


def test_single_anchor_model_only_confirms(signals):
    master, recs = signals
    cam = _camera("start", rids=("r1", "r2", "r3"), gopro=True)
    sync = _base_sync(signals)
    del sync["r4"]
    sync["r3"] = _weak(true_offset("r3"), 2, ["few_check_points"])  # agrees: may be confirmed
    out = place_camera(_project(cam, sync), cam, master, _loader(recs), _noop)
    assert "r2" not in out  # wrong, but one anchor may not move it
    assert out["r3"].status == "ok"


def test_gopro_camera_forces_start_convention():
    cam = _camera("end", gopro=True)
    sync = {"r1": _anchor("r1"), "r4": _anchor("r4")}
    assert clock_starts(cam, sync, FPS) is None  # "end" fits, but GoPro writes the start


def test_mid_length_clip_gets_two_centred_windows(signals):
    master, recs = signals
    clip = recs["r4"][: 12 * SR]
    wins = _windows(master, clip, true_offset("r4"))
    assert [round(w[0], 3) for w in wins] == [3.0, 9.0]
    assert all(abs(w[1] - true_offset("r4")) < 0.005 and w[2] > 0.5 for w in wins)


# -- fix round 2: repeats and thin evidence in multi-window clips ----------------------


def _looping_master(seconds: float, loop_at: float, loop_len: float) -> np.ndarray:
    m = noise_bursts(seconds, SR, seed=31)
    a = int(loop_at * SR)
    chunk = m[a : a + int(0.6 * SR)].copy()
    lo, hi = a - 3 * SR, a + int((loop_len + 3) * SR)
    m[lo:hi] = np.tile(chunk, (hi - lo) // len(chunk) + 1)[: hi - lo]
    return m


def _one_rec(dur: float) -> Recording:
    return Recording(id="x", files=["/cam/x.mp4"], media=[_media(dur, BASE)], duration_s=dur)


@pytest.mark.parametrize("err", [0.7, 1.2])
def test_mid_clip_in_repeating_music_is_not_confirmed(err):
    m = _looping_master(60, 10.0, 12.0)
    clip = m[10 * SR : 22 * SR].copy()
    rec = _one_rec(12.0)
    model = ClockModel("start", 10.0 + err - BASE.timestamp(), ("a", "b"), 0.0)
    old = _weak(40.0, 0, ["ambiguous_match", "few_check_points"])
    out = _place_one(rec, old, model, m, lambda r: clip, FPS)
    assert out is not None and out.status != "ok"
    assert "ambiguous_match" in [r.code for r in out.reasons]


def test_two_usable_of_twenty_windows_do_not_confirm():
    wins = [(4.0 + 8 * i, 100.0, 0.5 if i in (3, 11) else 0.05) for i in range(20)]
    assert _fit(wins, FPS, 0.0) is None


def test_weak_old_offset_consistent_with_clock_is_kept(signals):
    master, recs = signals
    cam = _camera("start")
    sync = _base_sync(signals)
    model = clock_starts(cam, sync, FPS)
    p = model.predict(cam.recordings[1])
    old_off = p + 0.3
    sync["r2"] = SyncResult(
        offset_s=old_off, drift_ppm=0.0, confidence=0.25, status="needs_review",
        windows=[SyncWindow(rec_t=4.0, offset_s=old_off, score=0.25, inlier=True)],
        reasons=[SyncReason(code="few_check_points", short="x", detail="x")],
    )
    silent = {**recs, "r2": np.zeros_like(recs["r2"])}
    r2 = place_camera(_project(cam, sync), cam, master, _loader(silent), _noop)["r2"]
    assert r2.offset_s == old_off and r2.status == "needs_review"
    assert any(r.level == "warn" and r.detail == "Weak sound match, consistent with the camera clock; check it by eye."
               for r in r2.reasons)


# -- fix round 3: the agree path must not clear ambiguity on a wrong repeat ------------


@pytest.mark.parametrize("err", [0.6, 1.2])
def test_agree_path_does_not_promote_a_wrong_repeat(err):
    m = _looping_master(80, 10.0, 40.0)
    clip = m[10 * SR : 50 * SR].copy()
    rec = _one_rec(40.0)
    wrong = 10.0 + err  # sits on a repeat; the clock (wrongly) agrees with it
    model = ClockModel("start", wrong - BASE.timestamp(), ("a", "b"), 0.0)
    old = SyncResult(
        offset_s=wrong, drift_ppm=0.0, confidence=0.9, status="needs_review",
        windows=[SyncWindow(rec_t=4.0 + 8 * i, offset_s=wrong, score=0.9, inlier=True) for i in range(4)],
        reasons=[SyncReason(code="ambiguous_match", short="Music repeats; match unsure", detail="x")],
    )
    out = _place_one(rec, old, model, m, lambda r: clip, FPS)
    assert out is not None and out.status != "ok"
    assert "ambiguous_match" in [r.code for r in out.reasons]


def test_signed_has_no_negative_zero():
    from boothsync.sync.clock_place import _signed

    assert _signed(-0.01) == "+0.0" or _signed(-0.01) == "0.0"
    assert _signed(-1.84) == "\u22121.8" and _signed(1.84) == "+1.8"


def test_placed_by_clock_reason_copy_when_barely_moved():
    from boothsync.sync.clock_place import _placed_by_clock_reason

    near = _placed_by_clock_reason(0.02)
    assert near.short == "Matches camera clock"
    assert near.detail == "Audio match agrees with where this camera's clock puts it."
    far = _placed_by_clock_reason(-0.4)
    assert far.short == "Placed using camera clock" and "−0.4 s from the first guess" in far.detail


# -- final review: a strong audio result is never silently moved ------------------------


@pytest.mark.parametrize("err", [0.7, 1.2])
def test_strong_result_near_clock_is_not_moved_by_a_competing_match(signals, err):
    # The old audio result is strong and sits 0.5-1.5 s from the clock: inside the fresh
    # search. The fresh windows settle on a competing lag (the clock's); two audio analyses
    # disagree, so it must ask for review, never become a quiet "ok".
    master, recs = signals
    cam = _camera("start")
    sync = _base_sync(signals)
    old = _anchor("r2").model_copy(update={"offset_s": true_offset("r2") + err, "confidence": 0.8})
    sync["r2"] = old
    r2 = place_camera(_project(cam, sync), cam, master, _loader(recs), _noop)["r2"]
    assert r2.status == "needs_review"
    assert r2.offset_s == old.offset_s
    assert any(r.code == "clock_disagrees" and r.level == "warn" for r in r2.reasons)


def test_strong_result_that_overlaps_may_be_re_placed(signals):
    # spec goal 4: a strong result flagged for overlapping another clip is re-placed.
    master, recs = signals
    cam = _camera("start")
    sync = _base_sync(signals)
    sync["r2"] = _anchor("r2").model_copy(update={
        "offset_s": true_offset("r2") + 1.2, "confidence": 0.8, "status": "needs_review",
        "reasons": [SyncReason(code="overlaps_recording", short="Overlaps another clip", detail="x",
                               level="warn", ref_recording_id="r1")],
    })
    r2 = place_camera(_project(cam, sync), cam, master, _loader(recs), _noop)["r2"]
    assert r2.status == "ok" and abs(r2.offset_s - true_offset("r2")) < 0.002


def test_agree_path_needs_every_usable_window_to_agree():
    # 2 of 3 sure windows agree with the clock, the third (usable, score 0.6) points elsewhere:
    # "a clip with few check points is ok when they ALL agree", so fresh windows decide.
    m = noise_bursts(80, SR, seed=41)
    clip = m[10 * SR : 50 * SR].copy()
    rec = _one_rec(40.0)
    model = ClockModel("start", 10.0 - BASE.timestamp(), ("a", "b"), 0.0)
    wins = [SyncWindow(rec_t=4.0, offset_s=10.0, score=0.9, inlier=True),
            SyncWindow(rec_t=12.0, offset_s=10.0, score=0.9, inlier=True),
            SyncWindow(rec_t=20.0, offset_s=13.0, score=0.6, inlier=False)]
    old = SyncResult(offset_s=10.0, drift_ppm=0.0, confidence=0.6, status="needs_review", windows=wins,
                     reasons=[SyncReason(code="few_check_points", short="x", detail="x")])
    loaded = []

    def load(r):
        loaded.append(r.id)
        return clip

    out = _place_one(rec, old, model, m, load, FPS)
    assert loaded == ["x"]  # the agree shortcut was not taken
    assert out is not None and out.windows != wins
    # positive control: all usable windows agreeing still takes the shortcut
    agree = old.model_copy(update={"windows": wins[:2] + [wins[2].model_copy(update={"score": 0.1})]})
    loaded.clear()
    out = _place_one(rec, agree, model, m, load, FPS)
    assert loaded == [] and out is not None and out.status == "ok"


def _strong_dissenter(dur: float, start: float, drift_ppm: float = 0.0):
    # Strong non-anchor result (conf 0.75, one usable dissenting window) that agrees with the
    # clock, so it goes through the fresh search rather than the agree shortcut.
    ts = np.linspace(4, dur - 4, 40)
    wins = [SyncWindow(rec_t=float(t), offset_s=start, score=0.8, inlier=True) for t in ts[:-1]]
    wins.append(SyncWindow(rec_t=float(ts[-1]), offset_s=start + 3, score=0.5, inlier=False))
    return ts, SyncResult(offset_s=start, drift_ppm=drift_ppm, confidence=0.75, status="ok", windows=wins)


def _place_with_fresh(monkeypatch, old, ts, fresh_offset, fresh_ppm, dur, start):
    from types import SimpleNamespace

    from boothsync.sync import clock_place as cp

    model = SimpleNamespace(predict=lambda r: start + 0.1, anchors=("a", "b"), drift_ppm=0.0)
    monkeypatch.setattr(
        cp, "_windows",
        lambda m, a, p: [(float(t), fresh_offset + t * fresh_ppm * 1e-6, 0.8, 3.0) for t in ts],
    )
    return cp._place_one(
        SimpleNamespace(id="r"), old, model, None,
        lambda r: np.zeros(int(dur * 16000), np.float32), 25.0,
    )


def test_strong_result_with_same_start_but_different_drift_is_not_re_fit(monkeypatch):
    # Fresh windows agree at the start but drift 60 ppm over 30 min (108 ms at the end, over a
    # frame): two audio analyses disagree, so it must ask for review and keep the old line.
    dur, start = 1800.0, 100.0
    ts, old = _strong_dissenter(dur, start)
    out = _place_with_fresh(monkeypatch, old, ts, start, 60.0, dur, start)
    assert out is not None and out.status == "needs_review"
    assert out.offset_s == old.offset_s and out.drift_ppm == old.drift_ppm
    assert any(r.code == "clock_disagrees" and r.level == "warn" for r in out.reasons)


def test_agreeing_strong_result_keeps_its_exact_offset_and_drift(monkeypatch):
    # Fresh line differs by a few ms at both ends (within half a frame): no silent re-fit.
    dur, start = 1800.0, 100.0
    ts, old = _strong_dissenter(dur, start, drift_ppm=5.0)
    old = old.model_copy(update={"offset_s": start + 0.0007})
    out = _place_with_fresh(monkeypatch, old, ts, start + 0.004, 7.0, dur, start)
    assert out is not None and out.status == "ok"
    assert out.offset_s == old.offset_s and out.drift_ppm == old.drift_ppm
    assert out.confidence == old.confidence and out.windows == old.windows
    assert [r.code for r in out.reasons] == ["placed_by_clock"]
