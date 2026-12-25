from __future__ import annotations

import numpy as np
import pytest
from scipy.signal import resample_poly

from conftest import make_camera, make_short_audio_chapters, make_wav, noise_bursts, onsets
from boothsync.media.probe import probe_file
from boothsync.sync.audio import envelope, load_audio
from boothsync.sync.correlate import coarse_offset, fine_offset
from boothsync.sync.drift import fit_drift

SR = 16000
MASTER_S = 600.0
FPS = 30000 / 1001
WINDOW_STEP_S = 30.0


@pytest.fixture(scope="module")
def master() -> np.ndarray:
    return noise_bursts(MASTER_S, SR, seed=1)


def fine_windows(
    master: np.ndarray, cam: np.ndarray, predicted_offset: float, win_s: float = 8.0
) -> list[tuple[float, float, float]]:
    """Fine windows every 30 s, skipping those whose master span is outside the master."""
    out = []
    rec_len = len(cam) / SR
    master_len = len(master) / SR
    rec_t = win_s / 2
    while rec_t + win_s / 2 <= rec_len:
        m_t = predicted_offset + rec_t
        if m_t - win_s / 2 - 0.05 >= 0 and m_t + win_s / 2 + 0.05 <= master_len:
            off, score = fine_offset(master, cam, SR, rec_t, predicted_offset)
            out.append((rec_t, off, score))
        rec_t += WINDOW_STEP_S
    return out


def test_load_audio_concatenates_and_resamples(tmp_path):
    a = noise_bursts(1.0, 48000, seed=3)
    b = noise_bursts(0.5, 48000, seed=4)
    pa = make_wav(tmp_path, "a.wav", a)
    pb = make_wav(tmp_path, "b's.wav", b)  # quote in name exercises concat escaping
    x = load_audio([pa, pb], sr=16000)
    assert x.dtype == np.float32 and x.ndim == 1
    assert abs(len(x) - 24000) <= 32
    ref = resample_poly(np.concatenate([a, b]).astype(np.float64), 1, 3)
    n = min(len(x), len(ref))
    assert np.corrcoef(x[:n], ref[:n])[0, 1] > 0.95


def test_load_audio_chapters_sit_on_the_video_timeline(tmp_path):
    # Each chapter has 3.003 s of video but only 2.9 s of audio: the decoded PCM must keep
    # the gap, so chapter 2's audio starts where chapter 2's video does.
    a, b = make_short_audio_chapters(tmp_path)
    x = load_audio([a, b], sr=SR)
    clicks = onsets(x, SR)
    assert len(clicks) == 2
    assert clicks[0] == pytest.approx(0.0, abs=0.001)
    assert clicks[1] == pytest.approx(probe_file(a).duration_s, abs=0.001)


def test_load_audio_single_file_keeps_its_audio_start_offset(tmp_path):
    # Audio that starts 0.48 s after the picture (phones, screen recorders): a single file's audio
    # sits on its video timeline too, as chapters' audio does (audit S3). It used to read as if it
    # started with the picture, so the sync was 0.48 s out.
    import subprocess

    from conftest import click_track

    v = make_short_audio_chapters(tmp_path)[0]  # 3.003 s of video, a click at its audio's start
    out = tmp_path / "late.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(v), "-itsoffset", "0.48",
                    "-i", str(v), "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", str(out)], check=True)
    assert click_track(1.0)[0] > 0
    (click,) = onsets(load_audio([out], sr=SR), SR)
    assert click == pytest.approx(0.48, abs=0.03)
    # the master is an audio file: decoded as it is
    (plain,) = onsets(load_audio([out], sr=SR, timeline=False), SR)
    assert plain == pytest.approx(0.0, abs=0.03)


def test_load_audio_stops_when_the_job_is_cancelled(tmp_path):
    from boothsync.jobs.queue import JobCancelled
    from boothsync.sync.audio import cancel_with

    wav = make_wav(tmp_path, "long.wav", noise_bursts(120.0, 48000, seed=5))
    calls = []

    def check():
        calls.append(1)
        raise JobCancelled()

    with pytest.raises(JobCancelled):
        with cancel_with(check):
            load_audio([wav], sr=SR)
    assert len(calls) == 1  # stopped at the first chunk, not after the whole decode
    assert len(load_audio([wav], sr=SR)) == pytest.approx(120 * SR, abs=64)  # outside: no check


def test_envelope_rate(master):
    env = envelope(master[: 10 * SR], SR)
    assert env.dtype == np.float32
    assert abs(len(env) - 10_000) <= 1
    assert np.all(env >= 0)


def test_coarse_offset_positive(master):
    cam = make_camera(master, start_s=123.456, seconds=300)
    offset, ratio = coarse_offset(master, cam, SR)
    assert abs(offset - 123.456) < 0.005
    assert ratio > 2.0


def test_coarse_offset_negative(master):
    cam = make_camera(master, start_s=0.0, seconds=300, pre_noise_s=7.0)
    offset, ratio = coarse_offset(master, cam, SR)
    assert abs(offset - (-7.0)) < 0.005
    assert ratio > 2.0


def test_fine_offset_submillisecond(master):
    cam = make_camera(master, start_s=123.456, seconds=300)
    for rec_t, guess in [(60.0, 123.456 + 0.02), (200.0, 123.456 - 0.03)]:
        offset, score = fine_offset(master, cam, SR, rec_t, guess)
        assert abs(offset - 123.456) < 0.001
        assert 0.0 <= score <= 1.0
        assert score > 0.5


def test_drift_recovered(master):
    cam = make_camera(master, start_s=0.0, seconds=600, drift_ppm=50.0, pre_noise_s=2.0)
    coarse, _ = coarse_offset(master, cam, SR)
    windows = fine_windows(master, cam, coarse)
    assert len(windows) >= 15
    offset, drift_ppm, confidence, inliers = fit_drift(windows, FPS)
    assert abs(drift_ppm - 50.0) < 2.0
    assert abs(offset - (-2.0)) < 0.001
    assert all(inliers)
    assert confidence > 0.5


def test_outlier_windows_rejected(master):
    cam = make_camera(master, start_s=40.0, seconds=500, drift_ppm=-30.0)
    coarse, _ = coarse_offset(master, cam, SR)
    windows = fine_windows(master, cam, coarse)
    rng = np.random.default_rng(5)
    bad = [2, 7, 11]
    for i in bad:
        rec_t, off, _ = windows[i]
        windows[i] = (rec_t, off + rng.uniform(0.1, 0.4) * rng.choice([-1, 1]), 0.9)
    offset, drift_ppm, _, inliers = fit_drift(windows, FPS)
    assert abs(drift_ppm - (-30.0)) < 2.0
    assert abs(offset - 40.0) < 0.001
    assert [i for i, ok in enumerate(inliers) if not ok] == bad


def test_no_overlap_low_confidence(master):
    other = noise_bursts(MASTER_S, SR, seed=99)
    cam = make_camera(other, start_s=0.0, seconds=300)
    _, ratio = coarse_offset(master, cam, SR)
    assert ratio < 1.5
    # Predict an offset that keeps every window inside the master span.
    windows = fine_windows(master, cam, 100.0)
    assert len(windows) >= 5
    _, _, confidence, _ = fit_drift(windows, FPS)
    assert confidence < 0.3


def test_fit_drift_degenerate_inputs():
    assert fit_drift([], FPS) == (0.0, 0.0, 0.0, [])
    offset, drift_ppm, conf, inliers = fit_drift([(10.0, 5.0, 0.8)], FPS)
    assert (offset, drift_ppm, inliers) == (5.0, 0.0, [True])
    assert conf == pytest.approx(0.8)


def test_fit_drift_with_one_window_that_heard_nothing():
    offset, drift_ppm, _, _ = fit_drift([(4.0, 5.0, 0.8), (34.0, 5.001, 0.0)], FPS)
    assert offset == pytest.approx(5.0, abs=0.002) and np.isfinite(drift_ppm)


def test_fine_offset_window_outside_master_scores_zero(master):
    cam = master[: 30 * SR]
    assert fine_offset(master, cam, SR, 10.0, -20.0) == (-20.0, 0.0)
    assert fine_offset(master, cam, SR, 29.0, 0.0) == (0.0, 0.0)
