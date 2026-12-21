"""Waveform peaks for the UI: min/max pairs over a time range, decoded on demand, and optionally
three frequency bands (low / mid / high) per bucket for a coloured waveform."""

from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path

import numpy as np

from boothsync.media.ffmpeg import FFmpegError

PEAK_SR = 8000
_CHUNK_SAMPLES = 1 << 18
BAND_EDGES_HZ = (150.0, 2000.0)  # low < 150 Hz, mid 150-2000 Hz, high > 2000 Hz
BAND_NAMES = ("low", "mid", "high")
_FRAME = 256  # band frames: 32 ms at PEAK_SR, 31.25 Hz bins


class _Bands:
    """Per-bucket RMS of each band, streamed: samples are cut into non-overlapping Hann-windowed
    frames of _FRAME samples, each frame's band powers (summed FFT bins) are spread over the
    samples it covers and averaged per bucket. numpy only; ~14 M samples (30 min) is ~56 k FFTs."""

    def __init__(self, points: int, total: int):
        self.points, self.total = points, total
        self.sums = np.zeros((len(BAND_NAMES), points))
        self.counts = np.zeros(points)
        self.pending = np.zeros(0, dtype=np.float32)
        self.pending_at = 0  # sample offset of pending[0]
        self.window = np.hanning(_FRAME).astype(np.float32)
        freqs = np.fft.rfftfreq(_FRAME, 1.0 / PEAK_SR)
        lo, hi = BAND_EDGES_HZ
        # low excludes the DC bin: a DC offset is not bass
        self.masks = np.stack([(freqs > 0) & (freqs < lo), (freqs >= lo) & (freqs <= hi), freqs > hi]).astype(np.float64)
        self.scale = 2.0 / (_FRAME * float(np.sum(self.window ** 2)))  # one-sided Parseval: mean square

    def feed(self, chunk: np.ndarray, final: bool = False) -> None:
        buf = np.concatenate((self.pending, chunk)) if len(self.pending) else chunk
        n_frames = len(buf) // _FRAME
        if final and len(buf) % _FRAME:
            n_frames += 1
            buf = np.concatenate((buf, np.zeros(n_frames * _FRAME - len(buf), dtype=np.float32)))
        used = n_frames * _FRAME
        if n_frames:
            frames = buf[:used].reshape(n_frames, _FRAME) * self.window
            power = np.abs(np.fft.rfft(frames, axis=1)) ** 2  # (frames, bins)
            band = (power @ self.masks.T) * self.scale  # (frames, bands): mean square per band
            real = min(used, self.total - self.pending_at)  # padding is not real samples
            idx = np.minimum((np.arange(self.pending_at, self.pending_at + real, dtype=np.int64) * self.points)
                             // self.total, self.points - 1)
            per_sample = np.repeat(band, _FRAME, axis=0)[:real]
            for k in range(len(BAND_NAMES)):
                self.sums[k] += np.bincount(idx, weights=per_sample[:, k], minlength=self.points)
            self.counts += np.bincount(idx, minlength=self.points)
            self.pending_at += used
        self.pending = buf[used:].copy() if not final else np.zeros(0, dtype=np.float32)

    def result(self) -> dict[str, list[float]]:
        rms = np.sqrt(np.divide(self.sums, self.counts, out=np.zeros_like(self.sums), where=self.counts > 0))
        top = float(rms.max()) if rms.size else 0.0
        if top > 1e-9:
            rms = np.clip(rms / top, 0.0, 1.0)
        else:
            rms = np.zeros_like(rms)
        return {name: [float(x) for x in rms[k]] for k, name in enumerate(BAND_NAMES)}


def peaks(path: Path, start: float, end: float, points: int) -> list[float]:
    """`points` (min, max) pairs flattened to ``[min0, max0, min1, max1, ...]`` (length
    ``2 * points``), values in [-1, 1].

    Only [start, end] (seconds, in the file's own timeline) is decoded, as 8 kHz mono via
    ffmpeg (-ss/-t before -i), streamed in chunks so long ranges stay cheap on memory.
    Parts of the range past the end of the file (or a file without audio) read as 0.
    """
    return _decode(path, start, end, points, bands=False)[0]


def peaks_with_bands(path: Path, start: float, end: float, points: int) -> tuple[list[float], dict[str, list[float]]]:
    """`peaks(...)` plus, per bucket, the RMS of the low (< 150 Hz), mid (150-2000 Hz) and high
    (> 2000 Hz) band of the 8 kHz decode, each normalised by the request's loudest bucket across
    all three bands (so values are in [0, 1]; all 0 for silence). Same single decode."""
    pk, bands = _decode(path, start, end, points, bands=True)
    assert bands is not None
    return pk, bands


def _decode(path: Path, start: float, end: float, points: int,
            bands: bool) -> tuple[list[float], dict[str, list[float]] | None]:
    if points < 1 or end <= start:
        raise ValueError("need points >= 1 and end > start")
    total = max(1, round((end - start) * PEAK_SR))
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error",
        "-ss", f"{max(0.0, start):.6f}", "-t", f"{end - max(0.0, start):.6f}",
        "-i", str(path), "-vn", "-ac", "1", "-ar", str(PEAK_SR), "-f", "s16le", "-",
    ]
    acc = _Bands(points, total) if bands else None
    lo = np.full(points, np.inf)
    hi = np.full(points, -np.inf)
    # stderr goes to a temp file, never a pipe: a chatty ffmpeg (a damaged file warns per packet)
    # would fill a pipe nobody reads while stdout is drained, and both sides would wait for ever.
    with tempfile.TemporaryFile() as err:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=err)
        assert proc.stdout is not None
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
                if acc is not None:
                    acc.feed(chunk)
                offset += n
        finally:
            proc.stdout.close()  # ffmpeg gets SIGPIPE if we stopped early
            proc.wait()
        err.seek(0)
        stderr = err.read().decode("utf-8", "replace")
    if proc.returncode != 0 and offset == 0:
        raise FFmpegError(stderr[-2000:])
    lo[np.isinf(lo)] = 0.0
    hi[np.isinf(hi)] = 0.0
    out = np.empty(2 * points)
    out[0::2], out[1::2] = lo, hi
    if acc is not None:
        acc.feed(np.zeros(0, dtype=np.float32), final=True)
    return [float(x) for x in out], (acc.result() if acc is not None else None)
