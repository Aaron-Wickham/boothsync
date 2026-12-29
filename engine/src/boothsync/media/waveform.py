"""Waveform peaks for the UI: min/max pairs over a time range, and optionally three frequency bands
(low / mid / high) per bucket for a coloured waveform.

A file is read whole once, into a `_Summary` (its min/max every 8 ms, its bands every 32 ms) kept on disk
(boothsync.kept), and every view wide enough is added up from that in a few milliseconds. Only a close zoom,
finer than the summary, or a short stretch of a file not read yet is decoded for the request."""

from __future__ import annotations

import io
import subprocess
import tempfile
import threading
from collections import OrderedDict
from pathlib import Path

import numpy as np

from boothsync import kept
from boothsync.media.concat import CHAPTER_TIMELINE_AF
from boothsync.media.ffmpeg import ONE_SHOT_S, FFmpegError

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

    def power(self, x: np.ndarray) -> np.ndarray:
        """(frames, bands): the mean square of each band in each whole frame of `x`."""
        frames = x.reshape(-1, _FRAME) * self.window
        return ((np.abs(np.fft.rfft(frames, axis=1)) ** 2) @ self.masks.T) * self.scale

    def feed(self, chunk: np.ndarray, final: bool = False) -> None:
        buf = np.concatenate((self.pending, chunk)) if len(self.pending) else chunk
        n_frames = len(buf) // _FRAME
        if final and len(buf) % _FRAME:
            n_frames += 1
            buf = np.concatenate((buf, np.zeros(n_frames * _FRAME - len(buf), dtype=np.float32)))
        used = n_frames * _FRAME
        if n_frames:
            band = self.power(buf[:used])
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
        return self.levels(self.sums, self.counts)

    @staticmethod
    def levels(sums: np.ndarray, counts: np.ndarray) -> dict[str, list[float]]:
        rms = np.sqrt(np.divide(sums, counts, out=np.zeros_like(sums), where=counts > 0))
        top = float(rms.max()) if rms.size else 0.0
        if top > 1e-9:
            rms = np.clip(rms / top, 0.0, 1.0)
        else:
            rms = np.zeros_like(rms)
        return {name: [float(x) for x in rms[k]] for k, name in enumerate(BAND_NAMES)}


def peaks(path: Path, start: float, end: float, points: int) -> list[float]:
    """`points` (min, max) pairs flattened to ``[min0, max0, min1, max1, ...]`` (length
    ``2 * points``), values in [-1, 1].

    [start, end] is in seconds of the file's own timeline, read as 8 kHz mono (module docstring).
    Parts of the range past the end of the file (or a file without audio) read as 0.
    """
    return _read(path, start, end, points, bands=False)[0]


def peaks_with_bands(path: Path, start: float, end: float, points: int) -> tuple[list[float], dict[str, list[float]]]:
    """`peaks(...)` plus, per bucket, the RMS of the low (< 150 Hz), mid (150-2000 Hz) and high
    (> 2000 Hz) band of the 8 kHz decode, each normalised by the request's loudest bucket across
    all three bands (so values are in [0, 1]; all 0 for silence)."""
    pk, bands = _read(path, start, end, points, bands=True)
    assert bands is not None
    return pk, bands


# ------------------------------------------------------------------ the whole file, read once

SUMMARY_VERSION = 1
_CELL = 64  # samples to one min/max of the summary: 8 ms
WHOLE_FROM_S = 120.0  # a view this long is worth reading the whole file for; a shorter one is quicker decoded
_IN_MEMORY = 6

_summaries: OrderedDict[tuple, "_Summary"] = OrderedDict()
_reading: dict[tuple, threading.Lock] = {}
_guard = threading.Lock()


class _Summary:
    """A whole file at 8 kHz mono: `lo`/`hi` per _CELL samples (16-bit), `power` (bands, frames) per _FRAME."""

    def __init__(self, lo: np.ndarray, hi: np.ndarray, power: np.ndarray):
        self.lo, self.hi, self.power = lo, hi, power

    def pack(self) -> bytes:
        out = io.BytesIO()
        np.savez(out, lo=self.lo, hi=self.hi, power=self.power)
        return out.getvalue()

    @classmethod
    def unpack(cls, data: bytes) -> _Summary:
        with np.load(io.BytesIO(data), allow_pickle=False) as z:
            return cls(z["lo"], z["hi"], z["power"])

    def view(self, start: float, end: float, points: int, bands: bool) -> tuple[list[float], dict[str, list[float]] | None]:
        first, total = start * PEAK_SR, (end - start) * PEAK_SR

        def cells(size: int, count: int) -> tuple[slice, np.ndarray]:
            """The cells whose middle is in the view, and the bucket each falls in."""
            a = max(0, int(np.ceil(first / size - 0.5)))
            z = max(a, min(count, int(np.ceil((first + total) / size - 0.5))))
            mid = (np.arange(a, z) + 0.5) * size - first
            return slice(a, z), np.clip((mid * points / total).astype(np.int64), 0, points - 1)

        out = np.zeros(2 * points)
        at, idx = cells(_CELL, len(self.lo))
        if len(idx):
            starts = np.concatenate(([0], np.flatnonzero(np.diff(idx)) + 1))
            out[2 * idx[starts]] = np.minimum.reduceat(self.lo[at], starts) / 32768.0
            out[2 * idx[starts] + 1] = np.maximum.reduceat(self.hi[at], starts) / 32768.0
        if not bands:
            return out.tolist(), None
        # a band frame can be wider than a bucket: each cell takes the frame it is in
        frames = np.minimum(np.arange(at.start, at.stop) * _CELL // _FRAME, self.power.shape[1] - 1)
        sums = np.stack([np.bincount(idx, weights=self.power[k, frames], minlength=points) for k in range(len(BAND_NAMES))]).astype(float)
        return out.tolist(), _Bands.levels(sums, np.bincount(idx, minlength=points).astype(float))


def _summary_key(path: Path) -> tuple | None:
    mark = kept.file_mark(path)
    return None if mark is None else (SUMMARY_VERSION, mark)


def moved(was: tuple[str, int, int], path: Path) -> None:
    """The same file is at `path` now (`was`: its kept.file_mark before): its summary is kept under that too."""
    key, got = _summary_key(path), _known((SUMMARY_VERSION, was))
    if key is not None and got is not None:
        _remember(key, got)
        kept.save("waveform", key, got.pack())


def _known(key: tuple) -> _Summary | None:
    """The summary when it is in memory or on disk."""
    with _guard:
        hit = _summaries.get(key)
        if hit is not None:
            _summaries.move_to_end(key)
            return hit
    data = kept.load("waveform", key)
    if data is None:
        return None
    try:
        got = _Summary.unpack(data)
    except Exception:  # noqa: BLE001 - a damaged file: read the sound again
        return None
    _remember(key, got)
    return got


def _remember(key: tuple, got: _Summary) -> None:
    with _guard:
        _summaries[key] = got
        while len(_summaries) > _IN_MEMORY:
            _summaries.popitem(last=False)


def summary(path: Path) -> _Summary | None:
    """The whole file's summary, read now when it isn't kept (once, however many ask). None when it is gone."""
    key = _summary_key(path)
    if key is None:
        return None
    got = _known(key)
    if got is not None:
        return got
    with _guard:
        lock = _reading.setdefault(key, threading.Lock())
    try:
        with lock:
            got = _known(key)
            if got is None:
                got, whole, clean = _summarise(path)
                if whole and _summary_key(path) == key:  # its drive may have gone while it was read
                    _remember(key, got)
                    if clean:
                        kept.save("waveform", key, got.pack())
            return got
    finally:
        with _guard:
            _reading.pop(key, None)


def _summarise(path: Path) -> tuple[_Summary, bool, bool]:
    """(the summary, whether ffmpeg got to the end, whether it had nothing to complain about)"""
    ended: list[tuple[int, str]] = []
    lo: list[np.ndarray] = []
    hi: list[np.ndarray] = []
    power: list[np.ndarray] = []
    meter = _Bands(1, 1)

    def add(x: np.ndarray) -> None:
        cells = x.reshape(-1, _CELL)
        lo.append(cells.min(axis=1))
        hi.append(cells.max(axis=1))
        power.append(meter.power(x.astype(np.float32) / 32768.0).astype(np.float32))

    left = np.zeros(0, dtype=np.int16)
    for chunk in _samples(path, [], ended):
        x = np.concatenate((left, chunk))
        used = len(x) - len(x) % _FRAME
        if used:
            add(x[:used])
        left = x[used:]
    if len(left) or not lo:
        add(np.concatenate((left, np.zeros(_FRAME - len(left), dtype=np.int16))))
    code, said = ended[0]
    return _Summary(np.concatenate(lo), np.concatenate(hi), np.concatenate(power).T), code == 0, not said.strip()


def _read(path: Path, start: float, end: float, points: int,
          bands: bool) -> tuple[list[float], dict[str, list[float]] | None]:
    if points < 1 or end <= start:
        raise ValueError("need points >= 1 and end > start")
    if (end - start) * PEAK_SR >= 2 * _CELL * points:
        key = _summary_key(path)
        got = _known(key) if key is not None else None
        if got is None and end - start >= WHOLE_FROM_S:
            got = summary(path)
        if got is not None:
            return got.view(start, end, points, bands)
    return _decode(path, start, end, points, bands)


# ------------------------------------------------------------------ one stretch, decoded

def _samples(path: Path, span: list[str], ended: list | None = None):
    """The file's sound (`span`: ffmpeg's -ss/-t; none: all of it), silence kept where it starts late or has a gap, as 8 kHz mono int16, in chunks. FFmpegError when it can't be
    read at all. `ended` is given (exit code, what ffmpeg said) once it is done."""
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", *span, "-i", str(path), "-vn", "-af", CHAPTER_TIMELINE_AF, "-ac", "1", "-ar", str(PEAK_SR), "-f", "s16le", "-"]
    # stderr goes to a temp file, never a pipe: a chatty ffmpeg (a damaged file warns per packet)
    # would fill a pipe nobody reads while stdout is drained, and both sides would wait for ever.
    with tempfile.TemporaryFile() as err:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=err)
        assert proc.stdout is not None
        any_yet = False
        carry = b""
        hung = threading.Event()

        def end() -> None:
            hung.set()
            proc.kill()

        def read() -> bytes:
            clock = threading.Timer(ONE_SHOT_S, end)  # a drive that hangs would hold the request for ever
            clock.daemon = True
            clock.start()
            try:
                return proc.stdout.read(_CHUNK_SAMPLES * 2)
            finally:
                clock.cancel()

        try:
            while raw := read():
                raw = carry + raw
                usable = len(raw) - len(raw) % 2
                carry = raw[usable:]
                any_yet = any_yet or usable > 0
                yield np.frombuffer(raw[:usable], dtype="<i2")
        finally:
            proc.stdout.close()  # ffmpeg gets SIGPIPE if we stopped early
            proc.wait()
        err.seek(0)
        stderr = err.read().decode("utf-8", "replace")
    if ended is not None:
        ended.append((proc.returncode, stderr))
    if hung.is_set():  # what came before it stopped is not the file
        raise FFmpegError(f"{path.name} stopped answering after {ONE_SHOT_S:g} s")
    if proc.returncode != 0 and not any_yet:
        raise FFmpegError(stderr[-2000:])


def _decode(path: Path, start: float, end: float, points: int,
            bands: bool) -> tuple[list[float], dict[str, list[float]] | None]:
    if points < 1 or end <= start:
        raise ValueError("need points >= 1 and end > start")
    total = max(1, round((end - start) * PEAK_SR))
    acc = _Bands(points, total) if bands else None
    lo = np.full(points, np.inf)
    hi = np.full(points, -np.inf)
    offset = 0
    for raw in _samples(path, ["-ss", f"{max(0.0, start):.6f}", "-t", f"{end - max(0.0, start):.6f}"]):
        n = min(len(raw), total - offset)  # ignore anything beyond the requested span
        if n <= 0:
            break
        chunk = raw[:n].astype(np.float32) / 32768.0
        idx = np.minimum((np.arange(offset, offset + n, dtype=np.int64) * points) // total, points - 1)
        starts = np.concatenate(([0], np.flatnonzero(np.diff(idx)) + 1))
        buckets = idx[starts]
        lo[buckets] = np.minimum(lo[buckets], np.minimum.reduceat(chunk, starts))
        hi[buckets] = np.maximum(hi[buckets], np.maximum.reduceat(chunk, starts))
        if acc is not None:
            acc.feed(chunk)
        offset += n
    lo[np.isinf(lo)] = 0.0
    hi[np.isinf(hi)] = 0.0
    out = np.empty(2 * points)
    out[0::2], out[1::2] = lo, hi
    if acc is not None:
        acc.feed(np.zeros(0, dtype=np.float32), final=True)
    return [float(x) for x in out], (acc.result() if acc is not None else None)
