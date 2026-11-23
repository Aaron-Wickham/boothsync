"""The PA taken out of the crowd bed, so what is left is the room: cheers, claps, the crowd singing.

A room camera hears the PA (the master, a little late and coloured by the room) plus the crowd. The
master is known, so it is subtracted in the STFT domain (spectral subtraction):

- the bed and the master are cut into SEGMENT stretches on one grid of master samples (sample i is
  master time i / sr). Per stretch, the PA's delay in the room is found (GCC-PHAT over +-MAX_LAG_S) and
  how loud the master is in each frequency bin of the bed (`a`: a least-squares fit of the bed's power
  on the master's, the master's power smeared over a few frames for the room's echo);
- each STFT frame of the bed keeps G = sqrt(max(1 - OVER * a * |M|^2 / |R|^2, FLOOR^2)) of each bin,
  the same G on every channel (the stereo picture stays). Where the music fills a bin it drops to the
  floor (-20 dB); where the crowd does, it stays.

When the master can't be read, or `method` is "high_pass", the bed keeps only what is over ~150 Hz
(the kick and the bass are the PA's; the crowd lives above): the fallback.

Frames sit on the master's own sample grid (frame j centred on sample j * HOP), and the stretch a frame
belongs to decides its delay and fit, so the same master moment comes out the same whichever window
asks for it: the stem and "Hear it" agree.
"""
from __future__ import annotations

import math
from collections import OrderedDict
from collections.abc import Callable

import numpy as np
from scipy import fft as _fft

N_FFT = 2048
HOP = N_FFT // 4
SEG_FRAMES = 940  # frames per stretch: about 10 s at 48 kHz
SEGMENT = SEG_FRAMES * HOP
MAX_LAG_S = 0.25  # the PA up to ~85 m away, or a sync a little off
OVER = 2.0  # how much more than the measured music is taken out (the music's level varies within a frame)
FLOOR = 0.1  # never lower than -20 dB: deeper leaves a "watery" sound
SMEAR = (1.0, 0.6, 0.35, 0.2)  # the master's power spread over the following frames: the room's echo
MIN_PEAK = 5.0  # GCC-PHAT peak over the median of the searched lags: below it the music isn't found here
HP_LO, HP_HI = 110.0, 190.0  # the high-pass: nothing under LO, all from HI, a raised cosine between
SILENT = 1e-4
WORKERS = -1  # the batched STFTs use every core (scipy.fft; numpy's FFT runs on one)

_WIN = np.hanning(N_FFT + 1)[:-1].astype(np.float64)  # periodic: at 75 % overlap win^2 sums to 1.5
_WSUM = 1.5

Raw = Callable[[int, int], np.ndarray]  # (first master sample, n) -> (n, channels) float32
Master = Callable[[int, int], np.ndarray]  # (first master sample, n) -> (n,) float32 mono


def high_pass_gain(sr: int) -> np.ndarray:
    """The fallback's gain per bin."""
    f = np.fft.rfftfreq(N_FFT, 1 / sr)
    u = np.clip((f - HP_LO) / (HP_HI - HP_LO), 0.0, 1.0)
    return 0.5 - 0.5 * np.cos(np.pi * u)


def _frames(x: np.ndarray, count: int) -> np.ndarray:
    """`count` windowed frames of mono `x`, frame k starting at sample k * HOP."""
    view = np.lib.stride_tricks.sliding_window_view(x, N_FFT)[: (count - 1) * HOP + 1: HOP]
    return view * _WIN


def _smear(power: np.ndarray) -> np.ndarray:
    """|M|^2 spread over the frames after it (axis 0): what the room's echo keeps of it."""
    out = power * SMEAR[0]
    for k, w in enumerate(SMEAR[1:], start=1):
        out[k:] += power[:-k] * w
    return out


def find_lag(room: np.ndarray, master: np.ndarray, max_lag: int) -> tuple[int, float]:
    """(lag, sharpness): `room[i]` is most like `master[i - lag]`, for |lag| <= max_lag; `master` holds
    `max_lag` samples more on either side than `room`. Sharpness: the peak over the median."""
    n = len(room) + len(master)
    nfft = 1 << (n - 1).bit_length()
    both = np.zeros((2, nfft))
    both[0, : len(room)], both[1, : len(master)] = room, master
    spec = _fft.rfft(both, workers=WORKERS)  # the two side by side
    cross = spec[0] * np.conj(spec[1])
    cc = _fft.irfft(cross / (np.abs(cross) + 1e-12), nfft)
    # cc[d] = sum room[p + d] master[p]; room[p] ~ master[p - lag + max_lag] -> d = lag - max_lag
    ds = np.arange(-2 * max_lag, 1)
    vals = np.abs(cc[ds % nfft])
    best = int(np.argmax(vals))
    med = float(np.median(vals)) or 1e-12
    return int(ds[best] + max_lag), float(vals[best] / med)


class Cleaner:
    """The bed with the PA taken out. `raw(i0, n)`: the bed as it is; `master(i0, n)`: the master (None:
    unreadable, the high-pass is used)."""

    def __init__(self, raw: Raw, master: Master | None, sr: int, method: str = "subtract"):
        self.raw_fn, self.master_fn, self.sr = raw, master, sr
        self.method = method if master is not None else "high_pass"
        self.max_lag = int(round(MAX_LAG_S * sr))
        self.hp = high_pass_gain(sr)
        self._raw: OrderedDict[int, np.ndarray] = OrderedDict()
        self._master: OrderedDict[int, np.ndarray] = OrderedDict()
        self._params: dict[int, tuple[int, np.ndarray] | None] = {}
        self.found = 0  # stretches where the music was found and taken out
        self.missed = 0  # stretches with sound where it was not

    # -- cached stretches ---------------------------------------------------
    def _raw_seg(self, k: int) -> np.ndarray:
        if k not in self._raw:
            self._raw[k] = np.asarray(self.raw_fn(k * SEGMENT, SEGMENT), dtype=np.float32)
            while len(self._raw) > 4:
                self._raw.popitem(last=False)
        self._raw.move_to_end(k)
        return self._raw[k]

    def _master_seg(self, k: int) -> np.ndarray:
        """Master samples [k * SEGMENT - max_lag - N_FFT, (k + 1) * SEGMENT + max_lag + N_FFT)."""
        if k not in self._master:
            pad = self.max_lag + N_FFT
            self._master[k] = np.asarray(self.master_fn(k * SEGMENT - pad, SEGMENT + 2 * pad), dtype=np.float32)
            while len(self._master) > 4:
                self._master.popitem(last=False)
        self._master.move_to_end(k)
        return self._master[k]

    def _span(self, get: Callable[[int], np.ndarray], i0: int, n: int) -> np.ndarray:
        """Samples [i0, i0 + n) out of the cached stretches."""
        out = None
        at = i0
        parts = []
        while at < i0 + n:
            k = at // SEGMENT
            seg = get(k)
            lo = at - k * SEGMENT
            take = min(SEGMENT - lo, i0 + n - at)
            parts.append(seg[lo: lo + take])
            at += take
        out = np.concatenate(parts) if parts else np.zeros((0,), dtype=np.float32)
        return out

    def _master_span(self, i0: int, n: int) -> np.ndarray:
        """Master samples [i0, i0 + n), read through the stretch holding i0 (its padding reaches far enough
        for any one frame)."""
        pad = self.max_lag + N_FFT
        k = (i0 + pad) // SEGMENT
        seg = self._master_seg(k)
        lo = i0 - (k * SEGMENT - pad)
        if 0 <= lo and lo + n <= len(seg):
            return seg[lo: lo + n]
        return np.asarray(self.master_fn(i0, n), dtype=np.float32)

    # -- per stretch: the delay and the fit -----------------------------------
    def params(self, k: int) -> tuple[int, np.ndarray] | None:
        """(lag, a per bin) for stretch k; None where there is nothing to take out."""
        if k in self._params:
            return self._params[k]
        room = self._raw_seg(k).mean(axis=1).astype(np.float64)
        out = None
        if float(np.sqrt(np.mean(room ** 2))) > SILENT:
            pad = self.max_lag + N_FFT
            m = self._master_seg(k).astype(np.float64)
            if float(np.sqrt(np.mean(m ** 2))) > SILENT:
                lag, sharp = find_lag(room, m[N_FFT: len(m) - N_FFT], self.max_lag)
                if sharp >= MIN_PEAK:
                    count = SEG_FRAMES - 4
                    r = _fft.rfft(_frames(room, count), workers=WORKERS)
                    # master sample i - lag for room sample i; m[q] is master k * SEGMENT - pad + q
                    m0 = pad - lag
                    mm = _fft.rfft(_frames(m[m0 - 3 * HOP:], count + 3), workers=WORKERS)
                    pm = _smear(np.abs(mm) ** 2)[3:]
                    pr = np.abs(r) ** 2
                    a = (pr * pm).sum(axis=0) / ((pm * pm).sum(axis=0) + 1e-20)
                    a = np.convolve(a, np.ones(3) / 3, mode="same")
                    out = (lag, np.maximum(a, 0.0))
                    self.found += 1
                else:
                    self.missed += 1
        self._params[k] = out
        return out

    # -- reading ----------------------------------------------------------------
    def read(self, i0: int, n: int) -> np.ndarray:
        """The cleaned bed over master samples [i0, i0 + n): (n, channels) float32."""
        half = N_FFT // 2
        j0 = (i0 - half) // HOP + 1
        j1 = -((-(i0 + n + half)) // HOP) - 1
        a0 = j0 * HOP - half
        a1 = j1 * HOP + half
        raw = self._span(self._raw_seg, a0, a1 - a0)
        ch = raw.shape[1]
        count = j1 - j0 + 1
        frames = np.stack([_frames(raw[:, c].astype(np.float64), count) for c in range(ch)])
        spec = _fft.rfft(frames, workers=WORKERS)  # (ch, frames, bins)
        gain = np.ones(spec.shape[1:])
        if self.method == "high_pass":
            gain *= self.hp
        else:
            # the mono mix's spectrum is the channels' spectra averaged (the STFT is linear): no third FFT
            pr = np.abs(spec.mean(axis=0)) ** 2
            for k in range(j0 // SEG_FRAMES, j1 // SEG_FRAMES + 1):
                sel = np.arange(count)[(np.arange(j0, j1 + 1) // SEG_FRAMES) == k]
                if not len(sel):
                    continue
                p = self.params(k)
                if p is None:
                    continue
                lag, a = p
                first = j0 + int(sel[0])
                # master frames 3 earlier too, for the smear
                start = first * HOP - half - lag - 3 * HOP
                m = self._master_span(start, (len(sel) + 2) * HOP + N_FFT).astype(np.float64)
                pm = _smear(np.abs(_fft.rfft(_frames(m, len(sel) + 3), workers=WORKERS)) ** 2)[3:]
                g = 1.0 - OVER * a * pm / (pr[sel] + 1e-20)
                gain[sel] = np.sqrt(np.clip(g, FLOOR ** 2, 1.0))
        y = _fft.irfft(spec * gain[None], N_FFT, workers=WORKERS) * _WIN  # (ch, frames, N_FFT)
        # overlap-add: frame j's quarter q lands on block j + q (blocks of HOP samples)
        blocks = np.zeros((ch, count + 3, HOP))
        for q in range(4):
            blocks[:, q: q + count] += y[:, :, q * HOP: (q + 1) * HOP]
        out = blocks.reshape(ch, -1).T / _WSUM
        lo = i0 - a0
        return out[lo: lo + n].astype(np.float32)


def music_drop_db(before: np.ndarray, after: np.ndarray) -> float:
    """How much quieter `after` is than `before` (dB, positive = quieter)."""
    e0 = float(np.mean(np.square(before, dtype=np.float64)))
    e1 = float(np.mean(np.square(after, dtype=np.float64)))
    return 10 * math.log10((e0 + 1e-20) / (e1 + 1e-20))
