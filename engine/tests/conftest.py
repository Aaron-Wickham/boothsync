from __future__ import annotations

import subprocess
from fractions import Fraction
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from scipy.signal import butter, fftconvolve, resample_poly, sosfiltfilt


def _run(args: list[str]) -> None:
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args],
        check=True,
        capture_output=True,
    )


# Hosts a test app accepts: the real loopback names plus TestClient's "testserver".
TEST_HOSTS = ["127.0.0.1", "localhost", "testserver"]

_WAV_SUBTYPES = {"pcm_s16le": "PCM_16", "pcm_s24le": "PCM_24", "pcm_s32le": "PCM_32"}


def make_wav(tmp_path: Path, name: str, samples: np.ndarray, sr: int = 48000, codec: str = "pcm_s16le") -> Path:
    path = Path(tmp_path) / name
    sf.write(str(path), np.asarray(samples, dtype=np.float32), sr, subtype=_WAV_SUBTYPES[codec])
    return path


def noise_bursts(seconds: float, sr: int, seed: int) -> np.ndarray:
    """Deterministic pseudo-music signal: sparse clicks plus short noise bursts."""
    rng = np.random.default_rng(seed)
    n = int(seconds * sr)
    out = np.zeros(n, dtype=np.float32)
    for _ in range(max(1, int(seconds * 4))):  # clicks
        i = int(rng.integers(0, n))
        out[i] += rng.choice([-1.0, 1.0]) * rng.uniform(0.5, 1.0)
    for _ in range(max(1, int(seconds * 3))):  # bursts
        start = int(rng.integers(0, n))
        length = int(rng.integers(int(0.01 * sr), int(0.08 * sr)))
        seg = rng.standard_normal(min(length, n - start)).astype(np.float32)
        seg *= np.hanning(len(seg)).astype(np.float32) * rng.uniform(0.2, 0.7)
        out[start : start + len(seg)] += seg
    return np.clip(out, -1.0, 1.0)


def make_camera(
    source: np.ndarray,
    *,
    sr: int = 16000,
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
    i0 = int(round(start_s * sr))
    body = source[i0 : i0 + int(round((span_s - pre_noise_s) * sr))]
    parts = []
    if pre_noise_s > 0:
        parts.append(noise_bursts(pre_noise_s, sr, seed=seed + 1000))
    parts.append(body)
    timeline = np.concatenate(parts).astype(np.float64)
    if drift:
        # Reading the timeline (1 + drift) faster: resample by 1 / (1 + drift).
        ratio = Fraction(1 / (1 + drift)).limit_denominator(1_000_000)
        timeline = resample_poly(timeline, ratio.numerator, ratio.denominator)
    cam = timeline[: int(round(seconds * sr))]
    cam = sosfiltfilt(butter(8, 4000, fs=sr, output="sos"), cam)
    t = np.arange(int(0.08 * sr)) / sr
    ir = rng.standard_normal(len(t)) * 0.3 * np.exp(-t / 0.02)
    ir[0] = 1.0
    cam = fftconvolve(cam, ir)[: len(cam)]
    noise = rng.standard_normal(len(cam))
    noise *= np.sqrt(np.mean(cam**2) / 10 ** (10 / 10)) / np.std(noise)
    return (cam + noise).astype(np.float32)


def make_video(
    tmp_path: Path,
    name: str,
    *,
    w: int = 640,
    h: int = 360,
    fps: str = "30000/1001",
    seconds: float = 3.0,
    pix_fmt: str = "yuv420p",
    color_trc: str | None = None,
    audio: np.ndarray | None = None,
    sr: int = 48000,
    gopro_tags: bool = False,
    no_audio: bool = False,
    vf: str | None = None,
    audio_seconds: float | None = None,
    creation_time: str | None = None,
) -> Path:
    """Synthetic test video. `audio_seconds` makes the audio stream that long (it may be
    shorter than the video, as in some camera chapters); otherwise audio is cut to the video.
    `creation_time` (ISO 8601) is written to the container, as cameras do."""
    tmp_path = Path(tmp_path)
    out = tmp_path / name
    args = ["-f", "lavfi", "-i", f"testsrc2=size={w}x{h}:rate={fps}:duration={seconds}"]
    if not no_audio:
        if audio is not None:
            if audio_seconds is not None:
                audio = np.asarray(audio)[: int(round(audio_seconds * sr))]
            wav = make_wav(tmp_path, f"_{name}.audio.wav", audio, sr)
            args += ["-i", str(wav)]
        else:
            dur = audio_seconds if audio_seconds is not None else seconds
            args += ["-f", "lavfi", "-i", f"sine=frequency=440:sample_rate={sr}:duration={dur}"]
    ten_bit = "10" in pix_fmt
    if ten_bit:
        params = "log-level=none" + (f":transfer={color_trc}" if color_trc else "")
        args += ["-c:v", "libx265", "-preset", "ultrafast", "-x265-params", params]
    else:
        args += ["-c:v", "libx264", "-preset", "ultrafast"]
    if vf:
        args += ["-vf", vf]
    args += ["-pix_fmt", pix_fmt]
    if color_trc:
        args += ["-color_trc", color_trc]
    if gopro_tags:
        args += ["-metadata:s:v:0", "handler_name=GoPro H.265"]
    if creation_time:
        args += ["-metadata", f"creation_time={creation_time}"]
    if no_audio:
        args += ["-an"]
    else:
        args += ["-c:a", "aac", "-ar", str(sr)]
        if audio_seconds is None:
            args += ["-shortest"]
    args += [str(out)]
    _run(args)
    return out


def click_track(seconds: float, sr: int = 48000) -> np.ndarray:
    """Silence with one 10 ms full-scale burst at t=0: marks where a chapter's audio starts."""
    out = np.zeros(int(round(seconds * sr)), dtype=np.float32)
    out[: int(0.01 * sr)] = 0.9
    return out


def make_short_audio_chapters(tmp_path: Path) -> list[Path]:
    """Two chapters of 3.003 s video whose audio (a click at its start) is only 2.9 s."""
    return [
        make_video(tmp_path, f"GX0{i}0042.MP4", seconds=3.003, audio=click_track(2.9),
                   audio_seconds=2.9, w=320, h=180)
        for i in (1, 2)
    ]


def onsets(x: np.ndarray, sr: int, threshold: float = 0.3, min_gap_s: float = 1.0) -> list[float]:
    """Times (s) of the clicks in `x`: first sample above `threshold` after each quiet gap."""
    hits = np.flatnonzero(np.abs(x) > threshold)
    out: list[float] = []
    for i in hits:
        t = i / sr
        if not out or t - out[-1] > min_gap_s:
            out.append(t)
    return out


@pytest.fixture
def video_factory(tmp_path):
    def _make(name: str, **kw):
        return make_video(tmp_path, name, **kw)

    return _make
