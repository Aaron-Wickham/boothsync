"""Waveform peaks for the UI: min/max pairs over a time range, decoded on demand."""

from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np

from setcut.media.ffmpeg import FFmpegError

PEAK_SR = 8000
_CHUNK_SAMPLES = 1 << 18


def peaks(path: Path, start: float, end: float, points: int) -> list[float]:
    """`points` (min, max) pairs flattened to ``[min0, max0, min1, max1, ...]`` (length
    ``2 * points``), values in [-1, 1].

    Only [start, end] (seconds, in the file's own timeline) is decoded, as 8 kHz mono via
    ffmpeg (-ss/-t before -i), streamed in chunks so long ranges stay cheap on memory.
    Parts of the range past the end of the file (or a file without audio) read as 0.
    """
    if points < 1 or end <= start:
        raise ValueError("need points >= 1 and end > start")
    total = max(1, round((end - start) * PEAK_SR))
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error",
        "-ss", f"{max(0.0, start):.6f}", "-t", f"{end - max(0.0, start):.6f}",
        "-i", str(path), "-vn", "-ac", "1", "-ar", str(PEAK_SR), "-f", "s16le", "-",
    ]
    lo = np.full(points, np.inf)
    hi = np.full(points, -np.inf)
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdout is not None and proc.stderr is not None
    offset = 0
    carry = b""
    try:
        while True:
            raw = proc.stdout.read(_CHUNK_SAMPLES * 2)
            if not raw:
                break
            raw = carry + raw
            usable = len(raw) - len(raw) % 2
            carry = raw[usable:]
            chunk = np.frombuffer(raw[:usable], dtype="<i2").astype(np.float32) / 32768.0
            n = min(len(chunk), total - offset)  # ignore anything beyond the requested span
            if n <= 0:
                break
            chunk = chunk[:n]
            idx = np.minimum((np.arange(offset, offset + n, dtype=np.int64) * points) // total, points - 1)
            starts = np.concatenate(([0], np.flatnonzero(np.diff(idx)) + 1))
            buckets = idx[starts]
            lo[buckets] = np.minimum(lo[buckets], np.minimum.reduceat(chunk, starts))
            hi[buckets] = np.maximum(hi[buckets], np.maximum.reduceat(chunk, starts))
            offset += n
    finally:
        proc.stdout.close()  # ffmpeg gets SIGPIPE if we stopped early
        stderr = proc.stderr.read().decode("utf-8", "replace")
        proc.stderr.close()
        proc.wait()
    if proc.returncode != 0 and offset == 0:
        raise FFmpegError(stderr[-2000:])
    lo[np.isinf(lo)] = 0.0
    hi[np.isinf(hi)] = 0.0
    out = np.empty(2 * points)
    out[0::2], out[1::2] = lo, hi
    return [float(x) for x in out]
