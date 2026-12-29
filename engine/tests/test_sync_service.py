from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

import numpy as np
import pytest

from conftest import make_camera, make_wav, noise_bursts
from boothsync.media.probe import probe_file
from boothsync.project.models import (
    Camera,
    Fps,
    MediaInfo,
    Project,
    Recording,
    SyncResult,
)
from boothsync.sync import service
from boothsync.sync.service import (
    apply_nudge,
    default_project_fps,
    set_manual_offset,
    sync_arrays,
    sync_recording,
    to_master,
    to_recording,
)

SR = 16000
FPS = 30000 / 1001


def _noop(frac: float, msg: str) -> None:
    pass


def _sync(offset=1.5, drift=-20.0, nudge=0.25, status="ok") -> SyncResult:
    return SyncResult(offset_s=offset, drift_ppm=drift, confidence=0.9, status=status, nudge_s=nudge)


def _media(path="a.mp4", *, fps=Fps(num=30, den=1), dur=10.0, audio=True) -> MediaInfo:
    return MediaInfo(
        path=path, duration_s=dur, width=1920, height=1080, fps=fps, video_codec="h264",
        bit_depth=8, aspect_label="16:9", color_profile="standard", color_confidence=1.0,
        has_audio=audio, audio_sample_rate=48000 if audio else None, creation_time=None,
        camera_model=None, is_gopro=False, variable_fps=False,
    )


def _project(recs: list[Recording]) -> Project:
    return Project(
        id="p", name="p", created_at=datetime(2026, 1, 1),
        cameras=[Camera(id="c", label="c", recordings=recs)],
    )


def _rec(media: list[MediaInfo], rid="r1") -> Recording:
    return Recording(
        id=rid, files=[m.path for m in media], media=media,
        duration_s=sum(m.duration_s for m in media),
    )


# -- mapping ---------------------------------------------------------------


def test_mapping_inverse():
    s = _sync()
    for t in (0.0, 1.0, 1234.5, 6000.0):
        assert to_recording(s, to_master(s, t)) == pytest.approx(t, abs=1e-9)
        assert to_master(s, to_recording(s, t)) == pytest.approx(t, abs=1e-9)
    assert to_master(_sync(nudge=0.0), 100.0) == pytest.approx(1.5 + 100.0 * (1 - 20e-6))


def test_nudge_shifts_mapping():
    s = _sync(nudge=0.0)
    n = apply_nudge(s, 0.04)
    assert n.nudge_s == pytest.approx(0.04)
    assert s.nudge_s == 0.0  # input untouched
    assert to_master(n, 50.0) - to_master(s, 50.0) == pytest.approx(0.04, abs=1e-12)
    n2 = apply_nudge(n, -0.01)
    assert n2.nudge_s == pytest.approx(0.03)
    assert to_recording(n2, to_master(n2, 77.0)) == pytest.approx(77.0, abs=1e-9)


def test_set_manual_offset():
    s = set_manual_offset(12.5)
    assert (s.status, s.offset_s, s.drift_ppm, s.nudge_s) == ("manual", 12.5, 0.0, 0.0)
    assert to_master(s, 3.0) == pytest.approx(15.5)


# -- fps -------------------------------------------------------------------


def test_default_fps_majority_and_tie():
    f24, f25, f30 = Fps(num=24, den=1), Fps(num=25, den=1), Fps(num=30000, den=1001)
    # duration-weighted: 25 fps has more total time than two short 24 fps files
    p = _project([
        _rec([_media("a", fps=f24, dur=10), _media("b", fps=f24, dur=10)], "r1"),
        _rec([_media("c", fps=f25, dur=30)], "r2"),
    ])
    assert default_project_fps(p) == f25
    # tie -> higher rate
    p = _project([_rec([_media("a", fps=f24, dur=20), _media("b", fps=f30, dur=20)])])
    assert default_project_fps(p) == f30
    # media with unknown fps is ignored
    p = _project([_rec([_media("a", fps=None, dur=99), _media("b", fps=f24, dur=1)])])
    assert default_project_fps(p) == f24


# -- status ----------------------------------------------------------------


def test_no_audio_is_manual_required(tmp_path):
    rec = _rec([_media("a.mp4"), _media("b.mp4", audio=False)])
    p = _project([rec])
    res = sync_recording(p, rec, tmp_path / "does-not-exist.wav", _noop)
    assert res.status == "manual_required"
    assert res.windows == []
    json.loads(res.model_dump_json())


# -- array-level sync (R12) ------------------------------------------------


@pytest.fixture(scope="module")
def master900() -> np.ndarray:
    return noise_bursts(1000.0, SR, seed=11)


@pytest.mark.parametrize("ppm", [100.0, 400.0])
def test_running_fit_recovers_drift_over_long_recording(master900, ppm):
    # 900 s at +100 ppm: a fixed prediction is 90 ms off by the end (> the +-50 ms search);
    # at 400 ppm it is 360 ms off, beyond even the +-0.3 s seed search.
    cam = make_camera(master900, start_s=0.0, seconds=900, drift_ppm=ppm, pre_noise_s=2.0)
    res = sync_arrays(master900, cam, SR, FPS, _noop)
    assert res.status == "ok"
    assert abs(res.drift_ppm - ppm) < 2.0
    assert abs(res.offset_s - (-2.0)) < 0.003  # fit extrapolated to t=0; synthetic resampler is ~ppm-accurate
    assert sum(w.inlier for w in res.windows) >= 25
    json.loads(res.model_dump_json())


@pytest.mark.parametrize("ppm", [800.0, 1500.0])
def test_drift_wider_than_the_seed_search_is_still_synced(master900, ppm):
    # 0.72 s and 1.35 s of drift over 900 s: what 67 and 125 ppm give over a 3 h recording (audit
    # S5). The whole-recording match smears wider than its own exclusion zone (it used to read
    # "music repeats"), and the first check points sit outside the seed search around the average
    # offset (they used to be lost: 7 of 29 agreed at 1500 ppm).
    cam = make_camera(master900, start_s=0.0, seconds=900, drift_ppm=ppm, pre_noise_s=2.0)
    res = sync_arrays(master900, cam, SR, FPS, _noop)
    assert res.status == "ok", res.reasons
    assert abs(res.drift_ppm - ppm) < 5.0
    assert abs(res.offset_s - (-2.0)) < 0.005
    assert sum(w.inlier for w in res.windows) >= 27


def test_repeating_music_still_warns_without_drift(master900):
    # the smear waiver needs drift that explains it: a real repeat keeps its warning
    loop = np.tile(master900[: 60 * SR], 8)
    cam = make_camera(loop, start_s=120.0, seconds=100, seed=9)
    res = sync_arrays(loop, cam, SR, FPS, _noop)
    assert "ambiguous_match" in [r.code for r in res.reasons]


def test_windows_outside_master_are_skipped(master900):
    # Recording starts 700 s into a 1000 s master and runs 600 s: the tail is past the master end.
    cam = make_camera(master900, start_s=700.0, seconds=290, seed=3)
    long_cam = np.concatenate([cam, noise_bursts(300, SR, seed=5)])
    res = sync_arrays(master900, long_cam, SR, FPS, _noop)
    assert res.windows
    assert all(w.rec_t + 4.0 + 0.05 + res.offset_s <= 1000.0 for w in res.windows)
    assert abs(res.offset_s - 700.0) < 0.001


@pytest.mark.parametrize("seconds, points", [(72, 3), (100, 4), (139, 5)])
def test_a_short_recording_that_matches_at_every_spot_it_has_room_for_is_ok(master900, seconds, points):
    cam = make_camera(master900, start_s=50.0, seconds=seconds)
    res = sync_arrays(master900, cam, SR, FPS, _noop)
    assert len(res.windows) == points and all(w.inlier for w in res.windows)
    assert abs(res.offset_s - 50.0) < 0.001
    assert (res.status, res.reasons) == ("ok", [])


@pytest.mark.parametrize("seconds", [8, 45, 69])
def test_a_clip_without_check_points_to_compare_is_always_worth_a_listen(master900, seconds):
    res = sync_arrays(master900, make_camera(master900, start_s=50.0, seconds=seconds), SR, FPS, _noop)
    assert res.status == "needs_review" and [r.code for r in res.reasons] == ["few_check_points"]


@pytest.mark.parametrize("seconds", [30, 100])
def test_a_short_recording_of_music_that_comes_round_again_is_not_ok(master900, seconds):
    loop = np.tile(master900[: 150 * SR], 3)
    res = sync_arrays(loop, make_camera(loop, start_s=20.0, seconds=seconds), SR, FPS, _noop)
    assert res.status == "needs_review" and "ambiguous_match" in [r.code for r in res.reasons]


def test_a_long_recording_still_needs_five_spots(master900):
    # ten minutes of which only the first hundred seconds are in the music: 4 spots, all agreeing
    cam = np.concatenate([make_camera(master900, start_s=900.0, seconds=100, seed=3), noise_bursts(500, SR, seed=5)])
    res = sync_arrays(master900, cam, SR, FPS, _noop)
    assert res.status == "needs_review"
    few = next(r for r in res.reasons if r.code == "few_check_points")
    assert few.short == "Few check points"


def _doubts(confidence, inliers, rec_len):
    res = service._result(0.0, 0.0, confidence, [(4.0 + 30 * i, 0.0, 0.5) for i in range(len(inliers))], inliers, None, rec_len)
    return {r.code: (r.short, r.detail) for r in res.reasons}


def test_the_reasons_say_what_was_wrong():
    T, F = True, False
    # every spot agrees and it is still not sure: the sound is weak, nothing disagrees
    assert _doubts(0.25, [T] * 4, 100) == {"low_agreement": ("Weak match", "4 of 4 check points agree, but the sound match is weak.")}
    assert _doubts(0.5, [T] * 9 + [F], 300) == {"low_agreement": ("Weak match", "9 of 10 check points agree, but the sound match is weak.")}
    assert _doubts(0.0, [F], 12)["low_agreement"] == ("Weak match", "The sound match is weak at every spot checked.")
    assert _doubts(0.3, [T] * 6 + [F] * 12, 540) == {"low_agreement": ("Check points disagree", "6 of 18 check points agree.")}
    assert _doubts(0.9, [T, T, T, F], 100) == {"few_check_points": ("Short clip, few check points", "3 of 4 check points agree. A 1:40 clip needs 4.")}
    assert _doubts(0.9, [T] * 4, 600) == {"few_check_points": ("Few check points", "Only 4 check points in a 10:00 recording.")}
    assert _doubts(0.9, [T], 12) == {"few_check_points": ("Short clip, few check points", "Only 1 check point in a 0:12 clip.")}


def test_unrelated_audio_gets_no_made_up_place_and_json_is_finite(master900):
    cam = make_camera(noise_bursts(400.0, SR, seed=77), start_s=0.0, seconds=300)
    res = sync_arrays(master900, cam, SR, FPS, _noop)
    assert (res.status, res.offset_s, res.windows) == ("manual_required", 0.0, [])
    json.loads(res.model_dump_json())


@pytest.mark.parametrize("level", [0.0, 1e-4])  # digital silence, and a muted mic's hiss (-80 dBFS)
def test_silent_recording_is_manual_required_not_a_made_up_offset(master900, level):
    rng = np.random.default_rng(1)
    cam = (rng.standard_normal(SR * 60) * level).astype(np.float32)
    res = sync_arrays(master900, cam, SR, FPS, _noop)
    assert res.status == "manual_required"
    assert (res.offset_s, res.confidence, res.windows) == (0.0, 0.0, [])
    assert [(r.code, r.short, r.level) for r in res.reasons] == [("no_audio", "No usable audio", "warn")]
    json.loads(res.model_dump_json())


@pytest.mark.parametrize("cam", [np.zeros(0, np.float32), np.full(SR * 20, np.nan, np.float32)])
def test_empty_or_nan_recording_is_manual_required(master900, cam):
    assert sync_arrays(master900, cam, SR, FPS, _noop).status == "manual_required"


def test_silent_master_is_manual_required(master900):
    res = sync_arrays(np.zeros(SR * 60, np.float32), master900[: SR * 20].copy(), SR, FPS, _noop)
    assert res.status == "manual_required"
    assert res.reasons[0].detail.startswith("The music is silent")


def test_quiet_but_real_audio_still_syncs(master900):
    # A far-away camera: the whole clip 40 dB down still matches.
    cam = make_camera(master900, start_s=50.0, seconds=400) * 0.01
    res = sync_arrays(master900, cam.astype(np.float32), SR, FPS, _noop)
    assert res.status == "ok" and abs(res.offset_s - 50.0) < 0.01


def test_finite_caps_inf_and_nan():
    assert service._finite(float("inf")) == service.PEAK_RATIO_CAP == 1e6
    assert service._finite(float("nan")) == 0.0
    assert service._finite(2.5) == 2.5


def test_progress_called_per_window_and_cancel_propagates(master900):
    cam = make_camera(master900, start_s=10.0, seconds=200)
    calls: list[float] = []
    sync_arrays(master900, cam, SR, FPS, lambda f, m: calls.append(f))
    assert len(calls) >= 6 and calls == sorted(calls) and calls[-1] == pytest.approx(1.0)

    class Stop(Exception):
        pass

    def cancel(f: float, m: str) -> None:
        raise Stop

    with pytest.raises(Stop):
        sync_arrays(master900, cam, SR, FPS, cancel)


# -- master cache ----------------------------------------------------------


def test_master_cache_keyed_by_path_mtime_sr_holds_one(tmp_path, monkeypatch):
    calls: list[Path] = []

    def fake_load(paths, sr=16000, timeline=True):
        calls.append(paths[0])
        return np.zeros(10, dtype=np.float32)

    monkeypatch.setattr(service, "load_audio", fake_load)
    service.clear_master_cache()
    a, b = tmp_path / "a.wav", tmp_path / "b.wav"
    a.write_bytes(b"x")
    b.write_bytes(b"y")
    service._load_master(a, SR)
    service._load_master(a, SR)
    assert len(calls) == 1
    service._load_master(b, SR)  # evicts a
    service._load_master(a, SR)
    assert len(calls) == 3
    import os

    st = a.stat()
    os.utime(a, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
    service._load_master(a, SR)
    assert len(calls) == 4
    service._load_master(a, 8000)  # sr is part of the key
    assert len(calls) == 5
    service.clear_master_cache()


# -- end to end with real files -------------------------------------------


def test_sync_recording_end_to_end(tmp_path, video_factory):
    master = noise_bursts(300.0, SR, seed=21)
    cam = make_camera(master, start_s=42.0, seconds=180)
    half = len(cam) // 2
    names = []
    for i, part in enumerate((cam[:half], cam[half:])):
        names.append(
            video_factory(f"GX0{i}.mp4", audio=part, sr=SR, seconds=len(part) / SR, w=160, h=90)
        )
    master_path = make_wav(tmp_path, "master.wav", master, sr=SR)
    media = [probe_file(p) for p in names]
    rec = _rec(media)
    rec = rec.model_copy(update={"files": [str(p) for p in names]})
    project = _project([rec])
    service.clear_master_cache()
    res = sync_recording(project, rec, master_path, _noop)
    assert res.status == "ok"
    assert abs(res.offset_s - 42.0) < 0.001
    assert abs(res.drift_ppm) < 2.0
    json.loads(res.model_dump_json())


def test_a_syncs_bar_moves_through_every_step_and_never_back(tmp_path, video_factory):
    """Reading the sound is half the run: the bar moves then too, not only while matching."""
    master = noise_bursts(200.0, SR, seed=22)
    cam = make_camera(master, start_s=20.0, seconds=120)
    path = video_factory("GX01.mp4", audio=cam, sr=SR, seconds=len(cam) / SR, w=160, h=90)
    rec = _rec([probe_file(path)]).model_copy(update={"files": [str(path)]})
    said: list[tuple[float, str]] = []
    service.clear_master_cache()
    sync_recording(_project([rec]), rec, make_wav(tmp_path, "master.wav", master, sr=SR), lambda f, m="": said.append((f, m)))
    at = [f for f, _ in said]
    assert at == sorted(at) and 0.0 <= at[0] and at[-1] <= 1.0
    reading = [f for f, m in said if m == "loading recording audio"]
    assert reading[0] == service.LOAD_FROM and reading[-1] == pytest.approx(service.MATCH_FROM, abs=0.02)
    checking = {round(f, 3) for f, m in said if m == "checking the match"}
    assert len(checking) > 4  # each check point counts, not only each pass


def test_default_fps_is_always_a_standard_rate():
    """Footage whose rate is written another way counts as the standard rate it is; footage at a
    rate no edit can be built at (variable rate, a container tick rate) has no say."""
    odd = Fps(num=2997, den=100)
    p = _project([_rec([_media("a", fps=odd, dur=30), _media("b", fps=Fps(num=24, den=1), dur=10)])])
    assert default_project_fps(p) == Fps(num=30000, den=1001)
    p = _project([_rec([_media("a", fps=Fps(num=90000, den=1), dur=99), _media("b", fps=Fps(num=25, den=1), dur=1)])])
    assert default_project_fps(p) == Fps(num=25, den=1)
    p = _project([_rec([_media("a", fps=Fps(num=287, den=10), dur=99)])])
    assert default_project_fps(p) == Fps(num=30, den=1)


@pytest.mark.parametrize("ppm", [0.0, 30.0, 70.0, 150.0, -70.0])
@pytest.mark.parametrize("echo_ms", [6.5, 10.0])
def test_a_camera_locks_to_the_direct_sound_not_a_wall_whatever_its_clock(ppm, echo_ms):
    """An echo nearly as loud as the direct sound: once the drift is taken out of each check point the direct one
    wins at every one of them (before, 70 ppm put some on the echo and the line up to 2 ms off)."""
    src = noise_bursts(320, 16000, seed=11)
    cam = make_camera(src, start_s=20.0, seconds=280.0, drift_ppm=ppm)
    late = round(echo_ms * 16)
    x = cam.copy()
    x[late:] += 0.95 * cam[:-late]
    got = sync_arrays(src, x, 16000, 30.0, lambda p, m: None)
    for t in (0.0, 140.0, 280.0):
        assert got.offset_s + t * got.drift_ppm * 1e-6 == pytest.approx(20.0 + t * ppm * 1e-6, abs=0.0003)
    assert all(abs(w.offset_s - (20.0 + w.rec_t * ppm * 1e-6)) < 0.001 for w in got.windows)
