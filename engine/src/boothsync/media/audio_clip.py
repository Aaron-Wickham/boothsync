"""Short PCM clips for the sync audition: just one window, decoded on demand."""

from __future__ import annotations

import io
import wave
from pathlib import Path

import numpy as np

from boothsync.media.concat import CHAPTER_TIMELINE_AF  # sound that starts late in its file, or has a hole in it, stays in its place
from boothsync.media.ffmpeg import FFmpegError, one_shot

def real_numbers(x: np.ndarray) -> np.ndarray:
    """`x` (float samples, changed in place) with silence for every one that isn't a number or is infinite: a 32-bit float
    recording can hold some, and a single one spreads over everything worked out from the rest."""
    if x.size and not (np.isfinite(x.max()) and np.isfinite(x.min())):
        x[~np.isfinite(x)] = 0.0
    return x


CLIP_SR = 48000
MAX_CLIP_S = 30.0


def clip_samples(path: Path, start: float, end: float, sr: int = CLIP_SR, channels: int = 1) -> np.ndarray:
    """Float32 samples of [start, end] seconds in the file's own timeline, exactly
    ``round((end - start) * sr)`` long: mono (n,) by default, (n, 2) with `channels` 2 (a mono file on
    both sides at its own level). Parts before 0 or past the end of the file are silence, so sample 0
    is always `start`: the audition lines two clips up by their first sample."""
    if end <= start:
        raise ValueError("need end > start")
    total = int(round((end - start) * sr))
    lead = min(total, max(0, int(round(-start * sr))))
    out = np.zeros(total if channels == 1 else (total, 2), dtype=np.float32)
    if lead >= total:
        return out  # the whole window is before the file
    t0 = max(0.0, start)
    ch = 1
    if channels == 2:
        from boothsync.media.probe import audio_channels

        ch = 1 if audio_channels(path) == 1 else 2  # ffmpeg's own upmix would lower a mono file 3 dB
    proc = one_shot(
        [
            "ffmpeg", "-hide_banner", "-loglevel", "error",
            "-ss", f"{t0:.6f}", "-t", f"{end - t0:.6f}",
            "-i", str(path), "-vn", "-af", CHAPTER_TIMELINE_AF, "-ac", str(ch), "-ar", str(sr), "-f", "s16le", "-",
        ],
    )
    if proc.returncode != 0 and not proc.stdout:
        raise FFmpegError(proc.stderr.decode("utf-8", "replace")[-2000:])
    raw = proc.stdout[: len(proc.stdout) - len(proc.stdout) % (2 * ch)]
    pcm = np.frombuffer(raw, dtype="<i2").astype(np.float32).reshape(-1, ch) / 32768.0
    n = min(len(pcm), total - lead)
    if channels == 1:
        out[lead : lead + n] = pcm[:n, 0]
    else:
        out[lead : lead + n] = pcm[:n] if ch == 2 else np.repeat(pcm[:n], 2, axis=1)
    return out


LIMIT_CEILING = 0.995


def soft_limit(x: np.ndarray, knee: float = 0.9) -> np.ndarray:
    """`x` kept under full scale without a hard clip: untouched up to `knee`, then bent smoothly so it
    only ever nears LIMIT_CEILING. Sound that stays under the knee comes back as it went in."""
    mag = np.abs(x)
    over = mag > knee
    if not over.any():
        return x
    room = LIMIT_CEILING - knee
    out = np.array(x, dtype=np.float32, copy=True)
    out[over] = np.sign(x[over]) * (knee + room * np.tanh((mag[over] - knee) / room))
    return out


def to_wav(samples: np.ndarray, sr: int = CLIP_SR) -> bytes:
    """16-bit PCM WAV: mono for (n,) samples, stereo (interleaved) for (n, 2)."""
    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).round().astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1 if pcm.ndim == 1 else pcm.shape[1])
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()
