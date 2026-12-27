"""Loudness as YouTube measures it: integrated LUFS (ITU-R BS.1770-4: K-weighting, 400 ms blocks with
75 % overlap, the -70 LUFS absolute and -10 LU relative gates) and true peak (4x oversampled), in
numpy, block by block so a two-hour mix never sits in memory whole.

`plan_trim` turns a measurement into the master trim that lands the mix on a target without going over
the true-peak ceiling (-1 dBTP): when it would, the trim stops at the ceiling and says so.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from boothsync.late import late

resample_poly = late("scipy.signal", "resample_poly")
sosfilt = late("scipy.signal", "sosfilt")

ABS_GATE = -70.0
REL_GATE = -10.0
YOUTUBE_LUFS = -14.0
PEAK_CEILING_DB = -1.0
_NEAR = 256  # samples either side of a block's loudest that are oversampled for the true peak
_KEPT = 8  # how many of a block's loudest samples are looked at closely
_GUARD = 8  # samples either side of one whose oversampled peak is read


def k_weighting(sr: int) -> np.ndarray:
    """The two K-weighting stages as second-order sections (BS.1770's high shelf, then its high-pass),
    designed for `sr` (at 48 kHz they are the standard's own coefficients)."""
    g, q, fc = 3.999843853973347, 0.7071752369554196, 1681.974450955533
    k = math.tan(math.pi * fc / sr)
    vh = 10 ** (g / 20)
    vb = vh ** 0.4996667741545416
    a0 = 1 + k / q + k * k
    shelf = [(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0,
             1.0, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0]
    fc, q = 38.13547087602444, 0.5003270373238773
    k = math.tan(math.pi * fc / sr)
    d = 1 + k / q + k * k
    hp = [1.0, -2.0, 1.0, 1.0, 2 * (k * k - 1) / d, (1 - k / q + k * k) / d]
    return np.array([shelf, hp])


@dataclass(frozen=True)
class Loudness:
    lufs: float | None  # None: silent (nothing over the absolute gate)
    true_peak_db: float | None  # None: digital silence


RING = 10  # samples at each end of a stretch whose oversampled peak also hears the stretch's own cut end


def true_peaks(x: np.ndarray, floor: float = 0.0) -> np.ndarray:
    """The highest point of the wave (4x oversampled, every channel) round each sample of an (n, channels) block.
    When no sample reaches 0.7 of `floor` the samples themselves: nothing between them can be over it."""
    peak = np.abs(x).max(axis=1)
    if len(x) < 2 or peak.max(initial=0.0) < 0.7 * floor:
        return peak
    up = np.abs(resample_poly(np.asarray(x, dtype=np.float64), 4, 1, axis=0)).max(axis=1).reshape(-1, 4)
    between = up[:, 1:].max(axis=1)  # after each sample, before the next: it counts for both
    out = np.maximum(peak, between)
    out[1:] = np.maximum(out[1:], between[:-1])
    return out


class LoudnessMeter:
    """Feed (n, channels) float blocks in order with `add`; `result()` at the end. Channels weigh 1 each
    (left, right: BS.1770's front channels)."""

    def __init__(self, sr: int, channels: int):
        self.sr, self.channels = sr, channels
        self.sos = k_weighting(sr)
        self.zi = np.zeros((channels, self.sos.shape[0], 2))
        self.step = int(round(0.1 * sr))  # 100 ms: a gating block is four of these
        self.carry = np.zeros((0, channels))
        self.steps: list[float] = []  # the K-weighted mean square of each 100 ms, summed over channels
        self.peak = 0.0

    def add(self, x: np.ndarray) -> None:
        x = np.asarray(x, dtype=np.float64)
        if x.ndim == 1:
            x = x[:, None]
        if not len(x):
            return
        self._true_peak(x)
        y = np.empty_like(x)
        for c in range(self.channels):
            y[:, c], self.zi[c] = sosfilt(self.sos, x[:, c], zi=self.zi[c])
        y = np.concatenate([self.carry, y])
        whole = len(y) // self.step * self.step
        if whole:
            ms = np.square(y[:whole]).reshape(-1, self.step, self.channels).mean(axis=1).sum(axis=1)
            self.steps += ms.tolist()
        self.carry = y[whole:]

    def _true_peak(self, x: np.ndarray) -> None:
        mag = np.abs(x).max(axis=1)
        top = float(mag.max())
        self.peak = max(self.peak, top)
        if top < self.peak * 0.7:  # can't beat the peak so far (oversampling adds well under 3 dB)
            return
        for i in np.argsort(mag)[-_KEPT:]:
            lo = max(0, i - _NEAR)
            near = x[lo: i + _NEAR]
            if len(near) > 8:
                up = np.abs(resample_poly(near, 4, 1, axis=0))
                # only around the sample itself: the snippet's own cut ends ring
                a = 4 * max(0, i - lo - _GUARD)
                self.peak = max(self.peak, float(up[a: 4 * (i - lo + _GUARD)].max()))

    def result(self) -> Loudness:
        tp = 20 * math.log10(self.peak) if self.peak > 0 else None
        s = np.array(self.steps)
        if len(s) < 4:
            return Loudness(None, tp)
        blocks = (s[:-3] + s[1:-2] + s[2:-1] + s[3:]) / 4  # 400 ms every 100 ms
        loud = -0.691 + 10 * np.log10(np.maximum(blocks, 1e-30))
        kept = blocks[loud > ABS_GATE]
        if not len(kept):
            return Loudness(None, tp)
        rel = -0.691 + 10 * math.log10(kept.mean()) + REL_GATE
        kept = blocks[(loud > ABS_GATE) & (loud > rel)]
        return Loudness(round(-0.691 + 10 * math.log10(kept.mean()), 2), None if tp is None else round(tp, 2))


def measure(x: np.ndarray, sr: int) -> Loudness:
    """Integrated loudness and true peak of a whole (n, channels) array."""
    x = np.asarray(x)
    m = LoudnessMeter(sr, 1 if x.ndim == 1 else x.shape[1])
    m.add(x)
    return m.result()


def target_lufs(mode: str, custom: float) -> float | None:
    """The target a loudness setting names: None (off), -14 (YouTube) or the custom value."""
    return None if mode == "off" else YOUTUBE_LUFS if mode == "youtube" else float(custom)


@dataclass(frozen=True)
class Trim:
    db: float  # the master trim (dB) written on every sound item
    lufs: float | None  # the mix's loudness after it
    true_peak_db: float | None  # and its true peak
    peak_limited: bool  # the target would have gone over the ceiling: the trim stops there


def plan_trim(measured: Loudness, target: float, ceiling: float = PEAK_CEILING_DB) -> Trim:
    """The trim that lands `measured` on `target` LUFS, lowered as far as needed to keep its true peak at
    `ceiling` or under. A silent mix is left as it is."""
    if measured.lufs is None:
        return Trim(0.0, None, measured.true_peak_db, False)
    trim = target - measured.lufs
    limited = False
    if measured.true_peak_db is not None and measured.true_peak_db + trim > ceiling + 1e-9:
        trim = ceiling - measured.true_peak_db
        limited = True
    tp = None if measured.true_peak_db is None else round(measured.true_peak_db + trim, 2)
    return Trim(round(trim, 2), round(measured.lufs + trim, 2), tp, limited)
