"""Short PCM clips for the sync audition: just one window, decoded on demand."""

from __future__ import annotations

import io
import subprocess
import wave
from pathlib import Path

import numpy as np

from setcut.media.ffmpeg import FFmpegError

CLIP_SR = 48000
MAX_CLIP_S = 30.0


def clip_samples(path: Path, start: float, end: float, sr: int = CLIP_SR) -> np.ndarray:
    """Mono float32 samples of [start, end] seconds in the file's own timeline, exactly
    ``round((end - start) * sr)`` long. Parts before 0 or past the end of the file are silence,
    so sample 0 is always `start`: the audition lines two clips up by their first sample."""
    if end <= start:
        raise ValueError("need end > start")
    total = int(round((end - start) * sr))
    lead = min(total, max(0, int(round(-start * sr))))
    out = np.zeros(total, dtype=np.float32)
    if lead >= total:
        return out  # the whole window is before the file
    t0 = max(0.0, start)
    proc = subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-loglevel", "error",
            "-ss", f"{t0:.6f}", "-t", f"{end - t0:.6f}",
            "-i", str(path), "-vn", "-ac", "1", "-ar", str(sr), "-f", "s16le", "-",
        ],
        capture_output=True,
    )
    if proc.returncode != 0 and not proc.stdout:
        raise FFmpegError(proc.stderr.decode("utf-8", "replace")[-2000:])
    raw = proc.stdout[: len(proc.stdout) - len(proc.stdout) % 2]
    pcm = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    n = min(len(pcm), total - lead)
    out[lead : lead + n] = pcm[:n]
    return out


def to_wav(samples: np.ndarray, sr: int = CLIP_SR) -> bytes:
    """16-bit PCM mono WAV."""
    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).round().astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()
