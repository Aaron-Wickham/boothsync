"""Never a black screen: boothsync.edit.picture hands dark stretches over, or holds a frame."""
import pytest

from boothsync.edit.models import Shot
from boothsync.edit.picture import HOLD_BACK, ensure_picture

OWNER = {"a1": "a", "a2": "a", "b1": "b", "c1": "c"}


def shot(t0, t1, cam, rec, **kw):
    return Shot(start=t0, end=t1, camera_id=cam, recording_id=rec, cut=kw.pop("cut", "beat"), alive=kw.pop("alive", 0.5), **kw)


def spans(out):
    return [(s.start, s.end, s.camera_id, s.cut, s.hold) for s in out]


def contiguous(out, t0, t1):
    assert out[0].start == t0 and out[-1].end == t1
    assert all(x.end == y.start for x, y in zip(out, out[1:]))


def test_covered_shots_come_back_unchanged():
    shots = [shot(0, 10, "a", "a1", cut="start"), shot(10, 20, "b", "b1")]
    assert ensure_picture(shots, {"a1": (0, 100), "b1": (0, 100)}, OWNER) == shots


def test_a_stale_no_footage_flag_goes_when_the_camera_covers():
    out = ensure_picture([shot(0, 10, "a", "a1", flags=["no_footage"])], {"a1": (0, 100)}, OWNER)
    assert out[0].flags == []


def test_a_file_ending_mid_cut_hands_over_to_the_camera_on_screen_before():
    shots = [shot(0, 10, "b", "b1", cut="start"), shot(10, 30, "a", "a1"), shot(30, 40, "c", "c1")]
    out = ensure_picture(shots, {"a1": (0, 20), "b1": (0, 100), "c1": (0, 100)}, OWNER)
    contiguous(out, 0, 40)
    assert spans(out) == [(0, 10, "b", "start", None), (10, 20, "a", "beat", None),
                          (20, 30, "b", "handover", None), (30, 40, "c", "beat", None)]
    assert out[2].locked is False and out[2].effects == [] and out[2].motion is None


def test_near_the_cuts_end_the_next_cuts_camera_takes_it_and_they_join():
    shots = [shot(0, 10, "b", "b1", cut="start"), shot(10, 30, "a", "a1"), shot(30, 40, "c", "c1")]
    out = ensure_picture(shots, {"a1": (0, 29.8), "b1": (0, 100), "c1": (0, 100)}, OWNER)
    # 0.2 s left: no flash back to b, c starts early instead (one cut where the picture changes)
    assert spans(out) == [(0, 10, "b", "start", None), (10, 29.8, "a", "beat", None), (29.8, 40, "c", "handover", None)]


def test_the_cuts_own_camera_resumes_on_its_next_file():
    shots = [shot(0, 30, "a", "a1", cut="start")]
    out = ensure_picture(shots, {"a1": (0, 10), "a2": (12, 100), "b1": (0, 100)}, OWNER)
    assert spans(out) == [(0, 10, "a", "start", None), (10, 12, "b", "handover", None), (12, 30, "a", "handover", None)]
    assert out[2].recording_id == "a2"


def test_no_camera_has_picture_holds_the_last_frame():
    shots = [shot(0, 20, "a", "a1", cut="start"), shot(20, 40, "b", "b1"), shot(40, 60, "a", "a1")]
    recs = {"a1": (0, 15), "a2": (50, 100), "b1": (0, 15)}
    out = ensure_picture(shots, recs, OWNER)
    contiguous(out, 0, 60)
    held = [s for s in out if s.hold is not None]
    assert len(held) == 1  # one still across the cuts, not one per cut
    h = held[0]
    assert (h.start, h.end, h.recording_id) == (15, 50, "a1") and h.flags == ["held_frame"]
    assert h.hold == pytest.approx(15 - HOLD_BACK)
    assert out[-1].recording_id == "a2" and out[-1].start == 50


def test_a_gap_at_the_very_start_holds_the_first_frame_after_it():
    out = ensure_picture([shot(0, 20, "a", "a1", cut="start")], {"a1": (5, 100)}, OWNER)
    assert spans(out) == [(0, 5, "a", "start", 0.0), (5, 20, "a", "handover", None)]


def test_a_gap_at_the_very_end_holds_the_last_frame():
    out = ensure_picture([shot(0, 20, "a", "a1", cut="start")], {"a1": (-3, 12)}, OWNER)
    assert spans(out) == [(0, 12, "a", "start", None), (12, 20, "a", "hold", pytest.approx(15 - HOLD_BACK))]


def test_a_locked_cut_keeps_its_lock_on_every_piece():
    shots = [shot(0, 10, "b", "b1", cut="start"), shot(10, 30, "a", "a1", cut="lock", locked=True)]
    out = ensure_picture(shots, {"a1": (0, 20), "b1": (0, 100)}, OWNER)
    assert [(s.start, s.end, s.camera_id, s.locked) for s in out] == [
        (0, 10, "b", False), (10, 20, "a", True), (20, 30, "b", True)]


def test_a_held_frame_stays_while_no_camera_has_picture_and_goes_when_one_does():
    shots = [shot(0, 10, "a", "a1", cut="start"), shot(10, 20, "a", "a1", cut="hold", hold=9.95, flags=["held_frame"])]
    assert ensure_picture(shots, {"a1": (0, 10)}, OWNER) == shots
    out = ensure_picture(shots, {"a1": (0, 10), "b1": (10, 50)}, OWNER)  # b's footage was added
    assert [s.hold for s in out] == [None, None] and out[1].camera_id == "b"


def test_the_pass_is_idempotent():
    shots = [shot(0, 20, "a", "a1", cut="start"), shot(20, 40, "b", "b1"), shot(40, 60, "a", "a1")]
    recs = {"a1": (0, 15), "a2": (50, 100), "b1": (0, 25)}
    once = ensure_picture(shots, recs, OWNER)
    assert ensure_picture(once, recs, OWNER) == once
