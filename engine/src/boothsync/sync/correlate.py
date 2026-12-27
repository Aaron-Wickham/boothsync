"""Coarse (envelope) and fine (GCC-PHAT) offset estimation.

Offsets follow the project mapping: `offset_s` is the master time at recording
t=0, i.e. master_t = offset_s + rec_t (locally, before drift is fitted).
"""

from __future__ import annotations

import numpy as np

from boothsync.late import late
from boothsync.sync.audio import envelope

resample_poly = late("scipy.signal", "resample_poly")
maximum_filter1d = late("scipy.ndimage", "maximum_filter1d")
irfft = late("scipy.fft", "irfft")
next_fast_len = late("scipy.fft", "next_fast_len")
rfft = late("scipy.fft", "rfft")

ENV_SR = 1000
PEAK_EXCLUDE_S = 0.5
FINE_BAND_HZ = (150.0, 4000.0)
COARSE_DETECT_HZ = (0.1, 20.0)
COARSE_REFINE_HZ = 200.0
COARSE_REFINE_S = 0.05
CLIP_SR = 8000  # clip_offset's own rate
CLIP_PROBE_S = 8.0
CLIP_PROBES = 3
CLIP_BIN_S = 0.005
CLIP_PLACES = 240  # places in the music looked at closely...
CLIP_NEAR_S = 0.03  # ...this far apart; closer is the same place
FIT_CHUNK_S = 4.0  # a clip is compared this much at a time (a clock's drift doesn't show in it)...
FIT_CHUNKS = 6  # ...at most this many times
FIT_WIN_S = 0.064  # longer than a room's strong echoes
FIT_BAND_HZ = (100.0, 3900.0)
FIT_HEARD = 1000.0  # less than this explained is any sound against any music (sets #013 and #014, one
# FIT_CHUNK_S: up to 960; the music itself: from 1230. Of 20 s: up to 2970, and from 8200)
FINE_PSR_NOISE = 7.0
FINE_PSR_SURE = 22.0


def _parabolic(y_m: float, y_0: float, y_p: float) -> float:
    """Sub-sample position of a peak from three samples around it, in [-0.5, 0.5]."""
    denom = y_m - 2.0 * y_0 + y_p
    if denom >= 0:  # not a strict local maximum
        return 0.0
    return float(np.clip(0.5 * (y_m - y_p) / denom, -0.5, 0.5))


def _phat_corr(cross: np.ndarray, n: int, lo_hz: float, hi_hz: float, fs: float) -> np.ndarray:
    """Band-limited PHAT-weighted circular cross-correlation from a cross-spectrum."""
    k = np.arange(len(cross))
    band = (k >= lo_hz * n / fs) & (k <= hi_hz * n / fs)
    mag = np.abs(cross)
    w = np.zeros(len(cross), dtype=np.float32)
    np.divide(1.0, mag, out=w, where=band & (mag > 0))
    return irfft(cross * w, n)


def coarse_offset(master: np.ndarray, rec: np.ndarray, sr: int) -> tuple[float, float]:
    """Whole-recording offset from onset-envelope cross-correlation.

    Returns (offset_s, peak_ratio): offset_s is the master time at rec t=0 (may be
    negative); peak_ratio is the best correlation peak over the highest value
    outside +/-0.5 s of it, so ~1 means no distinct match.

    The envelope cross-spectrum is PHAT-whitened (unit magnitude per frequency).
    Without whitening, the beat/bar periodicity of dance music dominates the
    correlation and lags one or more bars away score almost as high as the true
    one. The peak is picked on the 0.1-20 Hz band (robust, distinct) and then
    refined on the full envelope band within +/-COARSE_REFINE_S for precision.
    """
    em = envelope(master, sr, ENV_SR)
    er = envelope(rec, sr, ENV_SR)
    if len(em) < 3 or len(er) < 3:
        return 0.0, 1.0
    em -= em.mean()
    er -= er.mean()
    n_m, n_r = len(em), len(er)
    n = next_fast_len(n_m + n_r - 1)
    cross = rfft(em, n) * np.conj(rfft(er, n))
    del em, er

    def by_lag(cc: np.ndarray) -> np.ndarray:
        # circular index l -> lag l (0..n_m-1); index n-k -> lag -k (1..n_r-1)
        return np.concatenate([cc[n - (n_r - 1) :], cc[:n_m]])  # lag = idx - (n_r - 1)

    det = by_lag(_phat_corr(cross, n, *COARSE_DETECT_HZ, ENV_SR))
    i = int(np.argmax(det))
    best = float(det[i])
    excl = int(PEAK_EXCLUDE_S * ENV_SR)
    det[max(0, i - excl) : i + excl + 1] = -np.inf
    second = float(det.max()) if np.isfinite(det).any() else 0.0
    del det
    if best <= 0:
        ratio = 1.0
    elif second <= 0:
        ratio = float("inf")
    else:
        ratio = best / second

    ref = by_lag(_phat_corr(cross, n, COARSE_DETECT_HZ[0], COARSE_REFINE_HZ, ENV_SR))
    r = int(COARSE_REFINE_S * ENV_SR)
    lo, hi = max(1, i - r), min(len(ref) - 1, i + r + 1)
    j = lo + int(np.argmax(ref[lo:hi]))
    frac = _parabolic(ref[j - 1], ref[j], ref[j + 1]) if 0 < j < len(ref) - 1 else 0.0
    offset_s = (j - (n_r - 1) + frac) / ENV_SR
    return offset_s, ratio


def _explained(m: np.ndarray, x: np.ndarray, at: int, fs: float) -> float:
    """How much of the clip `x` the music from sample `at` on explains: 0 for nothing, higher the surer. The two are
    compared pitch by pitch over FIT_CHUNK_S at a time (coherence, as the likelihood it stands for): every layer of
    the music counts, where a match by its sharpest sounds alone takes any bar with the same drums. The room's echoes
    and the mic's own sound don't matter to it, as they stay the same all through."""
    win, hop = int(FIT_WIN_S * fs), int(FIT_WIN_S * fs) // 4
    n = int(min(FIT_CHUNK_S * fs, len(x)))
    rows = (n - win) // hop + 1
    if rows < 8:
        return 0.0
    own = 1.0 / (rows * 0.375)  # what unlike sound reaches by chance: overlapping windows count for less than their number
    count = min(FIT_CHUNKS, max(1, len(x) // n))
    hann = np.hanning(win).astype(np.float32)
    lo, hi = (int(f * win / fs) for f in FIT_BAND_HZ)
    total = 0.0
    for r in np.linspace(0, len(x) - n, count).astype(int):
        i = at + int(r)
        if i < 0 or i + n > len(m):
            continue
        a, b = (rfft(np.lib.stride_tricks.sliding_window_view(y, win)[::hop] * hann, axis=1)[:, lo:hi]
                for y in (x[r : r + n], m[i : i + n]))
        power = (np.abs(a) ** 2).sum(0) * (np.abs(b) ** 2).sum(0)
        same = np.abs((a * np.conj(b)).sum(0)) ** 2 / np.maximum(power, 1e-20)
        same = np.clip((same - own) / (1 - own), 0.0, 0.9999)
        total -= float(np.log1p(-same).sum()) / own
    return total


def clip_offset(master: np.ndarray, rec: np.ndarray, sr: int) -> tuple[float, float, bool]:
    """Where a short clip is in the whole music, by the sound itself: (offset_s to CLIP_BIN_S, peak_ratio as
    `coarse_offset`'s, whether the music was heard in it at all).

    A few seconds of onsets are like many other bars of a set (of 4 to 16 s clips of set #014, `coarse_offset` put
    9 in 10 somewhere else); the waveform is not. Up to CLIP_PROBES stretches of the clip are matched (GCC-PHAT)
    against the music a block at a time, each block against its own noise level, and added up. In a loop a few
    seconds long the same drums come round many times, so that only names the places worth a closer look:
    the CLIP_PLACES best are then told apart by how much of the whole clip the music there explains."""
    down = max(1, sr // CLIP_SR)
    m, x = (resample_poly(np.asarray(a, dtype=np.float32), 1, down) for a in (master, rec))
    fs = sr / down
    n = min(len(x), int(CLIP_PROBE_S * fs))
    if n < fs or len(m) < fs:
        return 0.0, 1.0, False
    count = min(CLIP_PROBES, int(np.ceil(len(x) / n)))
    starts = [int(v) for v in (np.linspace(0, len(x) - n, count) if count > 1 else [0])]
    size = next_fast_len(2 * n, real=True)
    bin_n = int(CLIP_BIN_S * fs)
    step = (size - n + 1) // bin_n * bin_n  # the offsets one block covers whole
    hann = np.hanning(n).astype(np.float32)
    probes = [np.conj(rfft(x[r : r + n] * hann, size)) for r in starts]
    lead = len(x)  # a clip may start before the music, and end after it
    padded = np.concatenate([np.zeros(lead, np.float32), m, np.zeros(lead + 2 * size, np.float32)])
    bins = (lead + len(m)) // bin_n + 1
    total = np.zeros(bins, dtype=np.float32)
    near = int(CLIP_NEAR_S / CLIP_BIN_S)
    places: set[int] = set()

    def best(score: np.ndarray, k: int) -> None:
        """The `k` highest of `score`, CLIP_NEAR_S apart."""
        tops = np.flatnonzero((score > 0) & (score >= maximum_filter1d(score, 2 * near + 1)))
        places.update(int(i) for i in tops[np.argsort(score[tops])[::-1][:k]])

    for r, probe in zip(starts, probes):
        top = np.zeros_like(total)
        for b in range(0, bins * bin_n, step):
            block = padded[b + r : b + r + size]
            if not block.any():
                continue
            cc = _phat_corr(rfft(block, size) * probe, size, FINE_BAND_HZ[0], min(FINE_BAND_HZ[1], 0.45 * fs), fs)
            sigma = 1.4826 * float(np.median(np.abs(cc[::7])))
            if sigma > 0:
                peaks = cc[:step].reshape(-1, bin_n).max(axis=1)[: bins - b // bin_n] / sigma
                top[b // bin_n : b // bin_n + len(peaks)] = peaks
        if count > 1:  # the music may be in one stretch of the clip only
            best(top, CLIP_PLACES // 4)
        # a clock's drift can put the next stretch a bin away
        total += np.maximum(top, np.maximum(np.append(top[1:], 0), np.append(0, top[:-1])))
    best(total, CLIP_PLACES)
    if not places:
        return 0.0, 1.0, False
    fits = {i: _explained(padded, x, int((i + 0.5) * bin_n), fs) for i in places}
    i = max(fits, key=fits.__getitem__)
    fit = fits[i]
    second = max((v for j, v in fits.items() if abs(j - i) * CLIP_BIN_S > 0.1), default=0.0)
    ratio = 1.0 if fit <= 0 else (fit / second if second > 0 else float("inf"))
    chunks = min(FIT_CHUNKS, max(1, int(len(x) / fs / FIT_CHUNK_S)))
    return ((i + 0.5) * bin_n - lead) / fs, ratio, fit >= FIT_HEARD * chunks**0.8


def _steady(rec: np.ndarray, r0: int, n: int, drift: float) -> np.ndarray:
    """`rec[r0 : r0 + n]` played at the master's speed (`drift` as a ratio), its middle staying where it is."""
    up, pad = 4, 64
    lo, hi = max(0, r0 - pad), min(len(rec), r0 + n + pad)
    x = resample_poly(rec[lo:hi].astype(np.float64), up, 1)
    mid = r0 + n / 2
    at = (mid + (np.arange(n) - n / 2) / (1.0 + drift) - lo) * up
    return np.interp(at, np.arange(len(x)), x)


def search_curve(
    master: np.ndarray, rec: np.ndarray, sr: int, rec_t: float, predicted_offset: float,
    win_s: float = 8.0, search_s: float = 0.05, drift: float = 0.0,
) -> tuple[np.ndarray, float, int] | None:
    """What `fine_offset` picks its peak from: (how well each offset fits, the noise level, the first one in samples).
    Entry p is the offset (first + p) / sr. None when the window or its master span does not fit."""
    n_win = int(round(win_s * sr))
    n_search = int(np.ceil(search_s * sr))
    r0 = int(round((rec_t - win_s / 2) * sr))
    m0 = r0 + int(np.floor(predicted_offset * sr)) - n_search
    seg_len = n_win + 2 * n_search + 1
    if n_win < 2 or r0 < 0 or r0 + n_win > len(rec) or m0 < 0 or m0 + seg_len > len(master):
        return None
    rw = (_steady(rec, r0, n_win, drift) if drift else rec[r0 : r0 + n_win].astype(np.float64)) * np.hanning(n_win)
    mw = master[m0 : m0 + seg_len].astype(np.float64)
    n = next_fast_len(seg_len + n_win)
    cross = rfft(mw, n) * np.conj(rfft(rw, n))
    hi = min(FINE_BAND_HZ[1], 0.45 * sr)
    cc = _phat_corr(cross, n, FINE_BAND_HZ[0], hi, sr)
    # Robust noise floor over every lag; true peaks are too sparse to move it.
    sigma = 1.4826 * float(np.median(np.abs(cc - np.median(cc))))
    # cc[l] = sum_k mw[k + l] * rw[k]; lags 0..2*n_search cover the search range
    return cc[: seg_len - n_win + 1], sigma, m0 - r0


def fine_offset(
    master: np.ndarray,
    rec: np.ndarray,
    sr: int,
    rec_t: float,
    predicted_offset: float,
    win_s: float = 8.0,
    search_s: float = 0.05,
    *,
    return_ratio: bool = False,
    ratio_exclude_s: float = 0.25,
    drift: float = 0.0,
) -> tuple[float, float] | tuple[float, float, float]:
    """Refine the offset around rec_t with band-limited GCC-PHAT.

    A `win_s` window of `rec` centred on `rec_t` is matched against the master
    around `rec_t + predicted_offset`, searching +/-`search_s`; the peak gets
    parabolic sub-sample interpolation. The band (150 Hz-4 kHz) skips the boomy,
    often clipped bass of a camera mic in a club and the hiss above.

    Returns (offset_s, score). score in [0, 1] maps the peak-to-noise ratio of the
    PHAT correlation (peak over a robust sigma of all lags): <= FINE_PSR_NOISE (what
    unrelated or bar-shifted audio reaches) -> 0, >= FINE_PSR_SURE -> 1. Anchors
    were calibrated on real club recordings with 8 s windows.
    If the window or its master span does not fit, returns (predicted_offset, 0.0).

    `drift` (a ratio, 0 = none): the recording's clock against the master's, taken out of the window
    before matching. 70 ppm smears an 8 s window by over half a millisecond, enough for a clean echo
    off a wall to beat the direct sound.

    With `return_ratio`, also returns the best peak over the strongest other lag more than
    `ratio_exclude_s` from it within the search range (inf when there is none above 0;
    1.0 when nothing fits): how clearly this window picks one lag over the alternatives.
    """
    curve = search_curve(master, rec, sr, rec_t, predicted_offset, win_s, search_s, drift)
    if curve is None:
        return (predicted_offset, 0.0, 1.0) if return_ratio else (predicted_offset, 0.0)
    search, sigma, first = curve
    p = int(np.argmax(search))
    frac = (
        _parabolic(search[p - 1], search[p], search[p + 1]) if 0 < p < len(search) - 1 else 0.0
    )
    offset_s = (first + p + frac) / sr
    ratio = 1.0
    if return_ratio:
        ex = int(round(ratio_exclude_s * sr))
        others = np.concatenate([search[: max(0, p - ex)], search[p + ex + 1 :]])
        best_other = float(others.max()) if len(others) else 0.0
        peak = float(search[p])
        ratio = float("inf") if best_other <= 0 < peak else (peak / best_other if best_other > 0 else 1.0)
    if sigma <= 0:
        score = 0.0
    else:
        psr = float(search[p]) / sigma
        score = float(np.clip((psr - FINE_PSR_NOISE) / (FINE_PSR_SURE - FINE_PSR_NOISE), 0.0, 1.0))
    return (offset_s, score, ratio) if return_ratio else (offset_s, score)
