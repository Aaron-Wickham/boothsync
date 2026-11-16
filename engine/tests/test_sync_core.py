from __future__ import annotations

from fractions import Fraction

import numpy as np
import pytest
from scipy.signal import butter, fftconvolve, resample_poly, sosfiltfilt

from conftest import make_wav, noise_bursts
from setcut.sync.audio import envelope, load_audio
from setcut.sync.correlate import coarse_offset, fine_offset
from setcut.sync.drift import fit_drift

SR = 16000
MASTER_S = 600.0
FPS = 30000 / 1001
WINDOW_STEP_S = 30.0


@pytest.fixture(scope="module")
def master() -> np.ndarray:
    return noise_bursts(MASTER_S, SR, seed=1)


def make_camera(
    source: np.ndarray,
    *,
    start_s: float,
    seconds: float,
    drift_ppm: float = 0.0,
    pre_noise_s: float = 0.0,
    seed: int = 7,
) -> np.ndarray:
    """Simulate a camera mic recording of `source` (the master timeline).

    Camera t=0 is master time `start_s - pre_noise_s`; the first `pre_noise_s`
    seconds are unrelated material (the camera rolling before the master).
    Camera time runs `drift_ppm` slow, so master_t = offset + t * (1 + drift).
    Then: 4 kHz low-pass, short exponential reverb tail, white noise at 10 dB SNR.
    """
    rng = np.random.default_rng(seed)
    drift = drift_ppm * 1e-6
    span_s = seconds * (1 + drift) + 0.1
    i0 = int(round(start_s * SR))
    body = source[i0 : i0 + int(round((span_s - pre_noise_s) * SR))]
    parts = []
    if pre_noise_s > 0:
        parts.append(noise_bursts(pre_noise_s, SR, seed=seed + 1000))
    parts.append(body)
    timeline = np.concatenate(parts).astype(np.float64)
    if drift:
        # Reading the timeline (1 + drift) faster: resample by 1 / (1 + drift).
        ratio = Fraction(1 / (1 + drift)).limit_denominator(1_000_000)
        timeline = resample_poly(timeline, ratio.numerator, ratio.denominator)
    cam = timeline[: int(round(seconds * SR))]
    cam = sosfiltfilt(butter(8, 4000, fs=SR, output="sos"), cam)
    t = np.arange(int(0.08 * SR)) / SR
    ir = rng.standard_normal(len(t)) * 0.3 * np.exp(-t / 0.02)
    ir[0] = 1.0
    cam = fftconvolve(cam, ir)[: len(cam)]
    noise = rng.standard_normal(len(cam))
    noise *= np.sqrt(np.mean(cam**2) / 10 ** (10 / 10)) / np.std(noise)
    return (cam + noise).astype(np.float32)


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


def test_fine_offset_window_outside_master_scores_zero(master):
    cam = master[: 30 * SR]
    assert fine_offset(master, cam, SR, 10.0, -20.0) == (-20.0, 0.0)
    assert fine_offset(master, cam, SR, 29.0, 0.0) == (0.0, 0.0)
