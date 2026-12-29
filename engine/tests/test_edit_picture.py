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


# ------------------------------------------------------------------ bad picture and slivers

ALL = {"a1": (0, 100), "b1": (0, 100), "c1": (0, 100)}
OWNERS = {"a1": "a", "b1": "b", "c1": "c"}
BEATS = [i * 0.5 for i in range(201)]


def polished(shots, bad=None, recs=ALL):
    return ensure_picture(shots, recs, OWNERS, bad=bad or {}, beats=BEATS)


def cams(out):
    return [(s.start, s.end, s.camera_id, s.cut, s.locked) for s in out]


def test_bad_picture_goes_to_the_camera_that_stays_good_the_longest():
    shots = [shot(0, 40, "a", "a1", cut="start")]
    recs = {"a1": (0, 100), "b1": (0, 24), "c1": (0, 100)}
    out = polished(shots, {"a1": [(20, 30)]}, recs)
    assert cams(out) == [(0, 20, "a", "start", False), (20, 40, "c", "handover", False)]  # (b would run out at 24)


def test_bad_picture_at_a_cuts_edge_goes_to_the_camera_beside_it():
    recs = {"a1": (0, 100), "b1": (0, 60), "c1": (0, 200)}  # c is good the longest, and on neither side
    shots = [shot(0, 10, "b", "b1", cut="start"), shot(10, 30, "a", "a1"), shot(30, 40, "b", "b1")]
    # at the head the camera before runs on, for as long as it is good
    assert cams(polished(shots, {"a1": [(10, 14)]}, recs)) == [(0, 40, "b", "start", False)]
    out = polished(shots, {"a1": [(26, 30)]}, recs)
    assert cams(out) == [(0, 10, "b", "start", False), (10, 26, "a", "beat", False), (26, 40, "b", "handover", False)]


@pytest.mark.parametrize("kept", [{"locked": True}, {"cut": "hand"}])
def test_a_cut_the_user_made_keeps_its_camera_over_bad_picture(kept):
    shots = [shot(0, 10, "b", "b1", cut="start"), shot(10, 30, "a", "a1", **kept), shot(30, 40, "c", "c1")]
    for bad in ((10, 14), (18, 22), (26, 30), (0, 100)):
        assert polished(shots, {"a1": [bad]}) == shots


@pytest.mark.parametrize("kept", [{"locked": True}, {"cut": "hand"}])
def test_a_short_cut_the_user_made_stays(kept):
    shots = [shot(0, 10, "b", "b1", cut="start"), shot(10, 10.4, "a", "a1", **kept), shot(10.4, 40, "c", "c1")]
    assert polished(shots) == shots


@pytest.mark.parametrize("kept", [{"locked": True}, {"cut": "hand"}])
def test_what_is_tidied_beside_a_cut_the_user_made_leaves_its_edges(kept):
    mine = shot(20, 30, "c", "c1", **kept)
    # a sliver before it goes to the cut before, though a cut on the beat would go to the one after
    out = polished([shot(0, 19.6, "a", "a1", cut="start"), shot(19.6, 20, "b", "b1"), mine, shot(30, 40, "a", "a1")])
    assert cams(out)[0] == (0, 20, "a", "start", False) and out[1] == mine
    # ... and stays where that would run its camera into it
    shots = [shot(0, 19.6, "c", "c1", cut="start"), shot(19.6, 20, "b", "b1"), mine, shot(30, 40, "a", "a1")]
    assert polished(shots) == shots
    # bad picture before it goes to another camera than its own
    out = polished([shot(0, 20, "a", "a1", cut="start"), mine, shot(30, 40, "a", "a1")], {"a1": [(16, 20)]})
    assert cams(out)[:2] == [(0, 16, "a", "start", False), (16, 20, "b", "handover", False)] and out[2] == mine


def test_tidying_after_a_locked_cut_never_makes_it_longer():
    mine = shot(0, 20, "c", "c1", cut="start", locked=True)
    out = polished([mine, shot(20, 20.4, "b", "b1", cut="handover"), shot(20.4, 40, "a", "a1")])
    assert out[0] == mine and cams(out)[1:] == [(20, 40, "a", "handover", False)]
    out = polished([mine, shot(20, 40, "a", "a1")], {"a1": [(20, 24)]})
    assert out[0] == mine and cams(out)[1:] == [(20, 40, "b", "beat", False)]


def test_a_sliver_on_the_beat_joins_the_cut_after_it_and_one_off_it_the_cut_before():
    for cut, want in (("beat", [(0, 10, "a"), (10, 30, "c")]), ("handover", [(0, 10.4, "a"), (10.4, 30, "c")])):
        shots = [shot(0, 10, "a", "a1", cut="start"), shot(10, 10.4, "b", "b1", cut=cut), shot(10.4, 30, "c", "c1")]
        out = polished(shots)
        assert [x[:3] for x in cams(out)] == want
        assert out[1].cut == "beat"


def test_the_strobes_one_beat_shots_are_no_slivers():
    shots = [shot(0, 10, "a", "a1", cut="start"), *(shot(10 + k * 0.5, 10.5 + k * 0.5, "bca"[k % 3], "bca"[k % 3] + "1", rate=1) for k in range(6)),
             shot(13, 30, "b", "b1")]
    assert polished(shots) == shots


def test_a_stretch_handed_over_is_known_by_its_own_mark_not_by_how_lively_it_is():
    recs = {"a1": (0, 20), "b1": (0, 100)}
    out = ensure_picture([shot(0, 30, "a", "a1", cut="start")], recs, OWNER)
    assert [s.stand_in for s in out] == [False, True]
    # a dull cut that is the edit's own (nothing moves: 0) is no stand-in, so its neighbour doesn't take its place
    dull = [shot(0, 10, "b", "b1", cut="start"), shot(10, 20, "a", "a1", alive=0.0, cut="handover"), shot(20, 30, "b", "b1")]
    assert [s.stand_in for s in ensure_picture(dull, recs, OWNER)] == [False, False, False]
    # and one given its liveliness since still joins the cut on its own recording
    lively = [out[1].model_copy(update={"alive": 0.7}), shot(30, 40, "b", "b1", grade=None, alive=0.4)]
    joined = ensure_picture(lively, recs, OWNER)
    assert [(s.start, s.end, s.alive, s.stand_in) for s in joined] == [(20, 40, 0.4, False)]
