from __future__ import annotations

import json
from datetime import datetime

import pytest

from conftest import make_camera, noise_bursts
from boothsync.project.models import Camera, Project, Recording, SyncReason, SyncResult, SyncWindow
from boothsync.sync.review import fmt_mss, review_camera
from boothsync.sync.service import sync_arrays

from test_sync_service import FPS, SR, _media, _noop, _rec  # noqa: F401
from test_sync_service import master900  # noqa: F401  (fixture)


def _codes(res: SyncResult) -> list[str]:
    return [r.code for r in res.reasons]


def test_fmt_mss():
    assert fmt_mss(125.0) == "2:05"
    assert fmt_mss(2.4) == "0:02"
    assert fmt_mss(0) == "0:00"


def test_few_check_points_reason_copy(master900):
    cam = make_camera(master900, start_s=50.0, seconds=125)  # 2:05, 4 windows
    cam[60 * SR : 70 * SR] = noise_bursts(10.0, SR, seed=8)  # someone shouts over the third
    res = sync_arrays(master900, cam, SR, FPS, _noop)
    assert res.status == "needs_review"
    assert _codes(res) == ["few_check_points"]
    r = res.reasons[0]
    assert r.level == "warn"
    assert r.short == "Short clip, few check points"
    assert r.detail == "3 of 4 check points agree. A 2:05 clip needs 4."


def test_unrelated_audio_reasons(master900):
    cam = make_camera(noise_bursts(400.0, SR, seed=77), start_s=0.0, seconds=300)
    res = sync_arrays(master900, cam, SR, FPS, _noop)
    assert "low_agreement" in _codes(res)
    low = next(r for r in res.reasons if r.code == "low_agreement")
    assert low.short == "Check points disagree"
    assert low.detail.endswith("check points agree.")
    assert all(r.level == "warn" for r in res.reasons)


def test_ok_result_has_no_reasons(master900):
    cam = make_camera(master900, start_s=50.0, seconds=400)
    res = sync_arrays(master900, cam, SR, FPS, _noop)
    assert res.status == "ok"
    assert res.reasons == []


def test_tiny_clip_is_one_check_point(master900):
    cam = make_camera(master900, start_s=50.0, seconds=2.4)
    res = sync_arrays(master900, cam, SR, FPS, _noop)
    assert res.status == "needs_review"
    few = next(r for r in res.reasons if r.code == "few_check_points")
    assert few.detail == "Only 1 check point in a 0:02 clip."


def test_no_audio_reason(tmp_path):
    from boothsync.sync.service import sync_recording
    from test_sync_service import _project

    rec = _rec([_media("a.mp4", audio=False)])
    res = sync_recording(_project([rec]), rec, tmp_path / "x.wav", _noop)
    assert res.status == "manual_required"
    assert [(r.code, r.short, r.level) for r in res.reasons] == [("no_audio", "No camera audio", "warn")]
    assert res.reasons[0].detail == (
        "This recording has no audio track, so it can't be matched to the music. Line it up by hand."
    )


def test_reasons_default_empty_and_old_json_loads():
    old = {"offset_s": 1.0, "drift_ppm": 0.0, "confidence": 0.9, "status": "ok"}
    assert SyncResult.model_validate(old).reasons == []
    res = SyncResult(
        offset_s=1.0, drift_ppm=0.0, confidence=0.9, status="needs_review",
        reasons=[SyncReason(code="few_check_points", short="s", detail="d", level="warn")],
    )
    assert SyncResult.model_validate(json.loads(res.model_dump_json())) == res


# -- same-camera overlap -------------------------------------------------------


def _cam(*specs) -> tuple[Camera, dict[str, SyncResult]]:
    """specs: (id, file, duration, offset, confidence[, status])"""
    recs, sync = [], {}
    for s in specs:
        rid, f, dur, off, conf = s[:5]
        status = s[5] if len(s) > 5 else "ok"
        recs.append(_rec([_media(f, dur=dur)], rid=rid))
        wins = [SyncWindow(rec_t=4.0 + 30 * i, offset_s=off, score=0.9, inlier=True) for i in range(6)]
        sync[rid] = SyncResult(
            offset_s=off, drift_ppm=0.0, confidence=conf, status=status, windows=wins
        )
    return Camera(id="c", label="c", recordings=recs), sync


def test_overlap_marks_lower_confidence():
    cam, sync = _cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 82.0, 50.0, 0.7))
    out = review_camera(cam, sync)
    assert out["a"] == sync["a"]
    b = out["b"]
    assert b.status == "needs_review"
    assert [(r.code, r.short, r.level) for r in b.reasons] == [
        ("overlaps_recording", "Overlaps another clip", "warn")
    ]
    assert b.reasons[0].ref_recording_id == "a"
    assert b.reasons[0].detail == (
        "This camera can't record two clips at once; B.mp4 overlaps A.mp4 by 50.0 s."
    )
    assert sync["b"].status == "ok"  # input untouched


def test_overlap_tie_marks_shorter():
    cam, sync = _cam(("a", "A.mp4", 100.0, 0.0, 0.8), ("b", "B.mp4", 30.0, 90.0, 0.8))
    out = review_camera(cam, sync)
    assert out["a"].status == "ok" and out["b"].status == "needs_review"


def test_overlap_threshold_and_drift_nudge():
    cam, sync = _cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 50.0, 99.6, 0.7))
    assert review_camera(cam, sync)["b"].status == "ok"  # 0.4 s overlap
    sync["b"] = sync["b"].model_copy(update={"nudge_s": -0.5})  # now 0.9 s
    assert review_camera(cam, sync)["b"].status == "needs_review"


def test_overlap_clears_when_resolved():
    cam, sync = _cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 82.0, 50.0, 0.7))
    flagged = review_camera(cam, sync)
    flagged["b"] = flagged["b"].model_copy(update={"offset_s": 200.0})
    again = review_camera(cam, flagged)
    assert again["b"].status == "ok" and again["b"].reasons == []


def test_overlap_keeps_other_reasons_and_idempotent():
    cam, sync = _cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 82.0, 50.0, 0.7, "needs_review"))
    few = SyncReason(code="few_check_points", short="s", detail="d", level="warn")
    sync["b"] = sync["b"].model_copy(update={"reasons": [few]})
    once = review_camera(cam, sync)
    assert [r.code for r in once["b"].reasons] == ["few_check_points", "overlaps_recording"]
    assert review_camera(cam, once) == once
    once["b"] = once["b"].model_copy(update={"offset_s": 500.0})
    cleared = review_camera(cam, once)
    assert cleared["b"].status == "needs_review"  # still has few_check_points
    assert [r.code for r in cleared["b"].reasons] == ["few_check_points"]


def test_manual_never_changed():
    cam, sync = _cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 82.0, 50.0, 1.0, "manual"))
    out = review_camera(cam, sync)
    assert out["b"] == sync["b"]
    assert out["a"].status == "needs_review"  # manual (1.0) outranks it; manual itself untouched


def test_pending_and_missing_skipped():
    cam, sync = _cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 82.0, 50.0, 0.0, "pending"))
    cam.recordings.append(_rec([_media("C.mp4")], rid="c"))
    assert review_camera(cam, sync) == sync


def test_accepted_overlap_stays_ok_until_placement_changes():
    cam, sync = _cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 82.0, 50.0, 0.7))
    flagged = review_camera(cam, sync)
    b = flagged["b"]
    assert b.status == "needs_review"
    accepted = b.model_copy(update={
        "status": "ok", "decision_rev": 1,
        "accepted_overlaps": [r.detail for r in b.reasons],
    })
    flagged["b"] = accepted
    again = review_camera(cam, flagged)
    assert again["b"].status == "ok" and again == flagged  # unchanged, same objects
    moved = dict(again)
    moved["b"] = again["b"].model_copy(update={"offset_s": 60.0})  # overlap now 40.0 s
    assert review_camera(cam, moved)["b"].status == "needs_review"


def test_clearing_overlap_keeps_needs_review_when_result_is_weak():
    # A weak result that was already needs_review before the overlap (written before reasons
    # existed: no reason of its own) goes back to needs_review, never to ok.
    cam, sync = _cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 82.0, 50.0, 0.4, "needs_review"))
    sync["b"] = sync["b"].model_copy(update={"windows": []})
    flagged = review_camera(cam, sync)
    flagged["b"] = flagged["b"].model_copy(update={"offset_s": 500.0})
    assert review_camera(cam, flagged)["b"].status == "needs_review"


def _clock_placed_short(cam_sync):
    cam, sync = cam_sync
    clock = SyncReason(code="placed_by_clock", short="Placed using camera clock", detail="d", level="info")
    wins = [SyncWindow(rec_t=1.0, offset_s=50.0, score=0.5, inlier=True)]  # < 5 inliers: fails _clean alone
    sync["b"] = sync["b"].model_copy(update={"windows": wins, "confidence": 0.5, "reasons": [clock]})
    return cam, sync


def test_clearing_overlap_on_a_clock_placed_clip_restores_ok():
    cam, sync = _clock_placed_short(_cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 5.0, 50.0, 0.5)))
    flagged = review_camera(cam, sync)
    assert flagged["b"].status == "needs_review"
    flagged["b"] = flagged["b"].model_copy(update={"offset_s": 500.0})
    cleared = review_camera(cam, flagged)["b"]
    assert cleared.status == "ok" and [r.code for r in cleared.reasons] == ["placed_by_clock"]


def test_clearing_overlap_flagged_by_an_older_build_treats_placed_by_clock_as_passing():
    cam, sync = _clock_placed_short(_cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 5.0, 500.0, 0.5)))
    overlap = SyncReason(code="overlaps_recording", short="Overlaps another clip", detail="x", level="warn")
    sync["b"] = sync["b"].model_copy(update={"status": "needs_review", "reasons": sync["b"].reasons + [overlap]})
    assert review_camera(cam, sync)["b"].status == "ok"


def test_clearing_overlap_restores_the_status_from_before_it():
    # ok before the overlap -> ok after it, even if its own numbers are thin.
    cam, sync = _cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 82.0, 50.0, 0.4))
    sync["b"] = sync["b"].model_copy(update={"windows": []})
    flagged = review_camera(cam, sync)
    flagged["b"] = flagged["b"].model_copy(update={"offset_s": 500.0})
    cleared = review_camera(cam, flagged)["b"]
    assert cleared.status == "ok" and cleared.reasons == []


def test_needs_review_without_a_warn_reason_falls_back_after_a_decision():
    # e.g. Undo of an Accept restored needs_review after the overlap it was about went away
    cam, sync = _clock_placed_short(_cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 5.0, 500.0, 0.5)))
    sync["b"] = sync["b"].model_copy(update={"status": "needs_review", "decision_rev": 2})
    assert review_camera(cam, sync)["b"].status == "ok"
    sync["b"] = sync["b"].model_copy(update={"reasons": []})  # no reason at all, but decided on
    assert review_camera(cam, sync)["b"].status == "ok"
    sync["b"] = sync["b"].model_copy(update={"decision_rev": 0})  # undecided and reasonless: an old result's doubt
    assert review_camera(cam, sync)["b"].status == "needs_review"


def test_needs_review_always_keeps_a_warn_reason_after_overlap_clears():
    def cleared(cam, sync):
        flagged = review_camera(cam, sync)
        assert flagged["b"].status == "needs_review" and "overlaps_recording" in _codes(flagged["b"])
        flagged["b"] = flagged["b"].model_copy(update={"offset_s": 500.0})
        return review_camera(cam, flagged)["b"]

    # nothing but the overlap was wrong: no doubt is left, and no warning either
    for cam, sync in (
        _cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 82.0, 50.0, 0.4)),
        _clock_placed_short(_cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 5.0, 50.0, 0.5))),
        _cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 82.0, 50.0, 0.7)),
    ):
        b = cleared(cam, sync)
        assert b.status == "ok" and not any(r.level == "warn" for r in b.reasons)
    # it had a doubt of its own: still to review, and the reason why is still there
    cam, sync = _cam(("a", "A.mp4", 100.0, 0.0, 0.9), ("b", "B.mp4", 82.0, 50.0, 0.4))
    own = SyncReason(code="low_agreement", short="Check points disagree", detail="d", level="warn")
    sync["b"] = sync["b"].model_copy(update={"status": "needs_review", "reasons": [own]})
    b = cleared(cam, sync)
    assert b.status == "needs_review" and b.reasons == [own]


def test_short_manual_flags_the_longer_auto_it_overlaps():
    # A clean auto sync often scores 1.0 too: the tie used to go by duration, so the short
    # manual clip "lost", the pair was skipped and the wrong-but-ok auto clip stayed ok.
    cam, sync = _cam(("a", "A.mp4", 300.0, 0.0, 1.0), ("m", "M.mp4", 20.0, 100.0, 1.0, "manual"))
    out = review_camera(cam, sync)
    assert out["m"] == sync["m"]
    assert out["a"].status == "needs_review"
    (why,) = out["a"].reasons
    assert why.code == "overlaps_recording" and why.ref_recording_id == "m"


def test_two_manual_overlapping_are_both_left_alone():
    cam, sync = _cam(("a", "A.mp4", 100.0, 0.0, 1.0, "manual"), ("b", "B.mp4", 82.0, 50.0, 1.0, "manual"))
    assert review_camera(cam, sync) == sync


def test_overlap_detail_tells_same_named_recordings_apart():
    # Two cards in one camera both hold GX010001: the detail uses the UI's folder
    # disambiguation (shortest unique folder chain), names as stems like the UI's sentences.
    cam, sync = _cam(("a", "/Volumes/Card A/GX010001.MP4", 100.0, 0.0, 0.9),
                     ("b", "/Volumes/Card B/GX010001.MP4", 82.0, 96.8, 0.7))
    (why,) = review_camera(cam, sync)["b"].reasons
    assert why.detail == (
        "This camera can't record two clips at once; GX010001 (Card B) overlaps GX010001 (Card A) by 3.2 s."
    )


def test_overlap_detail_falls_back_to_ordinals_for_identical_paths():
    cam, sync = _cam(("a", "/x/GX010001.MP4", 100.0, 0.0, 0.9), ("b", "/x/GX010001.mp4", 82.0, 50.0, 0.7))
    (why,) = review_camera(cam, sync)["b"].reasons
    assert "GX010001 (2nd) overlaps GX010001 (1st) by 50.0 s." in why.detail


def test_overlap_detail_folder_chain_grows_until_unique():
    cam, sync = _cam(("a", "/A/DCIM/100GOPRO/GX010001.MP4", 100.0, 0.0, 0.9),
                     ("b", "/B/DCIM/100GOPRO/GX010001.MP4", 82.0, 50.0, 0.7),
                     ("c", "/B/DCIM/100GOPRO/GX010002.MP4", 10.0, 300.0, 0.9))
    (why,) = review_camera(cam, sync)["b"].reasons
    assert "GX010001 (B/DCIM/100GOPRO) overlaps GX010001 (A/DCIM/100GOPRO)" in why.detail
