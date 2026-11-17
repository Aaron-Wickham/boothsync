"""Beat-grid repair: raw beat_this output -> a continuous 4/4 grid with honest per-beat confidence.

Every cut snaps to this grid, so the rule is "never confident-and-wrong": anything that cannot be
made trustworthy is reported as an `unsure` span instead.

Pipeline (all pure numpy; the only I/O is `low_onset_envelope`):
1. Period prior: robust local mode of raw inter-beat intervals (never the plain median, which the
   50 fps frame quantisation of beat_this biases). The local prior (+-60 s) is confined to +-15% of
   the set-wide mode, so a long lock-up or a stretch of half-beat extras cannot drag it to x1.25 /
   x2; a genuine tempo change of more than 15% inside one set is therefore not followed (it would be
   rejected as a lock-up and end up unsure) -- acceptable for beat-matched DJ sets. The +-60 s
   prior also lags an *instant* tempo step: after a step of more than ~6-7% (the run tolerance),
   runs near the step on the minority side are rejected, so up to tens of seconds around it are
   bridged / re-tracked and come out either onset-confirmed or unsure (never confident-and-wrong);
   the shorter the clip, the larger that share. Gradual DJ tempo moves are followed normally.
2. Runs: a tracker walks the raw beats predicting each next beat from a linear regression of beat
   time vs beat index over the last 16 matches, taking the nearest raw beat within ~7% of a period
   and ignoring spurious extras. Runs whose tempo is > 6% off the local prior (x1.25 / x1.5 / x2 /
   x0.75 lock-ups) are rejected; overlaps are resolved in favour of the longer run; runs are
   split where under half the beats matched (sparse stretches are bridged, not tracked). The
   kept chain maximises matched beats minus a penalty per phase discontinuity, which drops short
   runs sitting half a beat off (offbeat tracking, the other deck during a transition).
3. Smoothing: grid times are a local (tricube-weighted, +-8 beat) linear fit of time vs index, so
   the output is sub-frame and not +-10 ms jittery, and follows gradual tempo glides.
4. Gaps between runs are bridged with an interpolated tempo (edge periods from 32-match fits)
   when the beat count across the gap is unambiguous (|n - round(n)| <= 0.2); otherwise the gap
   is a phase discontinuity: filled, confidence capped at DISC_CONF unless its own onsets
   confirm the beat (onset target within SNAP_TOL).
5. Weak regions (little raw-beat support: lock-ups, long gaps) are re-tracked by dynamic
   programming over the low-band onset envelope, constrained to +-4% of the neighbouring tempo and
   anchored at the confident beats on either side. The re-track replaces the grid when it differs
   anywhere by more than SNAP_TOL and the onsets prefer it (better on/off-beat agreement or closer
   to the onset peaks). Then every made-up beat is checked on its own against its onset target
   (local fit of sub-frame onset peaks): moved onto it when > SNAP_MOVE off and the move stays
   beat-like, and never confident when still > SNAP_TOL off. A discontinuity beat is capped at
   DISC_CONF unless confirmed (target within SNAP_TOL, or its own peak within SNAP_TOL / 2).
6. Confidence per beat = raw-beat support (+-4 beats) and low-band onset agreement (+-8 beats:
   onset energy on the beat vs between beats). Beats the grid made up (bridged gaps, discontinuity
   fills, re-tracks) longer than SHORT_FILL beats are judged on their own beats only -- no support
   or onsets borrowed from the tracked beats around them -- so a bridge is confident only when its
   own onsets agree. < 0.5 -> unsure.
7. Bar phase: Viterbi over the 4 phases with a high switching cost; emissions are raw downbeats
   weighted by the low-band onset strength at that beat, so short wrong stretches (breakdowns)
   inherit the phase of the confident music around them while a sustained re-phase still wins.
   Ties break toward the latest switch, so a re-phase lands right before the first raw downbeat
   of the new phase (no invented short bar after the last old-phase vote).

Output contract (`Grid`):
- `beats`: every grid beat in time order. `bar` counts downbeats from 1; beats before the first
  downbeat have `bar` 0. Bars are 4 beats except at a bar-phase change, where one bar is shorter or
  longer (1..7 beats). `confidence` is about beat *timing*: >= CONF_THRESHOLD means "safe to cut
  here, on the beat".
- `unsure`: (start, end) spans in seconds covering every beat with confidence < CONF_THRESHOLD,
  each extended half a beat either side, clipped to `music_span`, sorted and non-overlapping;
  spans less than 2 bars apart are merged into one. Music not covered by any beat for more than a
  bar at either end of `music_span` is unsure too. Downstream code never places a cut inside one.
- `repaired`: spans whose beats were replaced by the onset-envelope re-track (step 5). Beat
  timing there is as trustworthy as its per-beat confidence says (no separate rule); the span is
  informational (UI / reports).
- `contested`: spans where the *bar phase* is uncertain while beat timing is trusted (per-beat
  confidence still applies): (a) >= 4 consecutive raw downbeats agree on a beat other than the
  grid's beat 1 (the grid kept the surrounding phase), and (b) at a bar-phase change, the
  vote-free stretch between the last raw downbeat of the old phase and the first of the new.
  For (a), consecutive disagreeing votes more than CONTEST_MAX_BARS (16) bars apart never chain
  into one span; (b) covers the whole vote-free stretch however long. Spans < 2 bars apart merge. Inside one, cutting on a beat is fine, but "beat 1" may be beat 3 (or 2/4): drop
  detection should not promote a drop there to high confidence on bar phase alone, and bar-
  aligned edits should prefer bar lines outside it.
- `tempo`: (t, bpm) at each downbeat, from a +-16 beat fit within continuous stretches.
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from pydantic import BaseModel
from scipy.signal import butter, sosfiltfilt

from setcut.analysis.beats import RawBeats, decode_mono

ENV_RATE = 100  # onset envelope frames per second
ENV_SR = 8000  # decode rate for the low-band envelope (band tops out at 200 Hz)
LOW_BAND = (40.0, 200.0)
BEATS_PER_BAR = 4
CONF_THRESHOLD = 0.5

FIT_HALF = 8  # +-beats in the smoothing fit (~16-beat window)
TRACK_FIT = 16  # matches in the tracker's running regression
MAX_MISS = 8  # consecutive predicted beats without a raw beat before a run ends
MIN_RUN = 8  # matched beats for a run to count
TEMPO_DEV = 0.06  # run tempo vs local prior
RETRACK_DEV = 0.04  # DP re-track tempo freedom vs neighbours
SHORT_FILL = 2  # made-up stretches up to this long keep their neighbours' evidence
SWITCH_COST = 10.0  # Viterbi cost of a bar-phase change (in vote-weight units)
CONTEST_MAX_BARS = 16  # disagreeing votes further apart than this never chain into one span
DISC_PEN = 24.0  # run-chain cost of a phase discontinuity (in matched beats)
DISC_CONF = 0.3  # confidence cap for beats at an unrepaired phase discontinuity
PEAK_WIN = 0.06  # s: onset peaks this close to a made-up beat are evidence for/against it
SNAP_TOL = 0.012  # s: a made-up beat further than this from its onset target is never confident
#   (12 ms + ~5 ms target noise keeps every confident made-up beat within the 20 ms bar)
SNAP_MOVE = 0.008  # s: a made-up beat further than this from its onset target is moved onto it
SYNTH_RAW_TOL = 0.015  # s: raw-beat support tolerance for made-up beats


class GridBeat(BaseModel):
    t: float
    bar: int  # 1-based count of downbeats; 0 before the first downbeat
    beat_in_bar: int  # 1..4
    confidence: float


class Grid(BaseModel):
    beats: list[GridBeat] = []
    tempo: list[tuple[float, float]] = []  # (t, bpm) at each downbeat
    unsure: list[tuple[float, float]] = []
    repaired: list[tuple[float, float]] = []  # spans re-tracked from the onset envelope
    contested: list[tuple[float, float]] = []  # bar phase uncertain, beat timing trusted
    # contracts for all fields: module docstring, "Output contract"


# ---------------------------------------------------------------------------------- envelope


def low_onset_from_signal(x: np.ndarray, sr: int, rate: int = ENV_RATE) -> np.ndarray:
    """Low-band (40-200 Hz) onset strength at `rate` frames/s; frame i is time i / rate."""
    x = np.asarray(x, dtype=np.float64)
    if len(x) < sr // 10:
        return np.zeros(max(1, int(len(x) * rate / sr)), dtype=np.float32)
    y = sosfiltfilt(butter(4, LOW_BAND, btype="bandpass", fs=sr, output="sos"), x)
    hop = sr / rate
    n = int(len(x) / hop)
    half = int(round(hop))  # 20 ms energy window centred on the frame
    c = np.concatenate([[0.0], np.cumsum(y * y)])
    centres = np.round(np.arange(n) * hop).astype(np.int64)
    lo = np.clip(centres - half, 0, len(y))
    hi = np.clip(centres + half, 0, len(y))
    e = (c[hi] - c[lo]) / (2 * half)
    le = np.log10(e + 0.01 * float(np.mean(e)) + 1e-12)
    d = np.zeros(n)
    d[1:-1] = (le[2:] - le[:-2]) / 2
    return np.maximum(d, 0.0).astype(np.float32)


def low_onset_envelope(master_path: Path) -> tuple[np.ndarray, int]:
    """Decode the master (ffmpeg) and return its low-band onset envelope and frame rate."""
    return low_onset_from_signal(decode_mono(Path(master_path), ENV_SR), ENV_SR, ENV_RATE), ENV_RATE


# ---------------------------------------------------------------------------------- helpers


def _linfit(x: np.ndarray, y: np.ndarray, w: np.ndarray | None = None) -> tuple[float, float]:
    """Weighted least squares y = a*x + b -> (a, b)."""
    if w is None:
        w = np.ones(len(x))
    sw = w.sum()
    mx = (w * x).sum() / sw
    my = (w * y).sum() / sw
    vx = (w * (x - mx) ** 2).sum()
    a = (w * (x - mx) * (y - my)).sum() / vx if vx > 0 else 0.0
    return float(a), float(my - a * mx)


def _mode(vals: np.ndarray) -> float:
    """Robust mode of interval values (1 ms histogram, smoothed), refined by a local mean so
    frame-quantised values (e.g. 0.42 / 0.44 s for a 0.4286 s beat) average out."""
    # pad the range by more than the kernel half-width so a narrow (steady-tempo) range never
    # yields fewer bins than the kernel; 'full' convolution sliced back keeps bins aligned
    lo, hi = float(vals.min()) - 0.03, float(vals.max()) + 0.03
    nb = int((hi - lo) / 0.001) + 1
    h, edges = np.histogram(vals, bins=nb, range=(lo, lo + nb * 0.001))
    k = np.exp(-0.5 * (np.arange(-24, 25) / 8.0) ** 2)
    hs = np.convolve(h.astype(float), k, mode="full")[24 : 24 + nb]
    m = edges[int(np.argmax(hs))] + 0.0005
    for _ in range(3):  # re-centre: the window must span both neighbouring frame values
        near = vals[np.abs(vals - m) <= max(0.03, 0.05 * m)]
        if not len(near):
            break
        m = float(near.mean())
    return float(m)


class _Prior:
    """Local beat-period prior: mode of raw IBIs in +-60 s, kept within 15% of the global mode."""

    def __init__(self, b: np.ndarray):
        ibi = np.diff(b)
        mid = (b[1:] + b[:-1]) / 2
        ok = (ibi > 0.2) & (ibi < 1.5)
        ibi, mid = ibi[ok], mid[ok]
        self.global_p = _mode(ibi) if len(ibi) else 0.5
        g = self.global_p
        band = (ibi > 0.85 * g) & (ibi < 1.15 * g)
        ibi, mid = ibi[band], mid[band]
        self.ts = np.arange(b[0], b[-1] + 5.0, 5.0)
        ps = []
        for t in self.ts:
            m = np.abs(mid - t) < 60.0
            ps.append(_mode(ibi[m]) if m.sum() >= 8 else g)
        self.ps = np.array(ps)

    def __call__(self, t: float) -> float:
        return float(np.interp(t, self.ts, self.ps))


# ---------------------------------------------------------------------------------- tracking


def _track_runs(b: np.ndarray, prior: _Prior) -> list[tuple[np.ndarray, np.ndarray]]:
    """Greedy runs over the raw beats: list of (beat index k, raw time t) per run."""
    n = len(b)
    used = np.zeros(n, dtype=bool)
    runs = []
    for s in range(n):
        if used[s]:
            continue
        ks, ts, ids = [0], [float(b[s])], [s]
        k, misses = 0, 0
        while True:
            k += 1
            p0 = prior(ts[-1])
            pred, p = ts[-1] + (k - ks[-1]) * p0, p0
            if len(ks) >= 6:
                a, c = _linfit(np.array(ks[-TRACK_FIT:], float), np.array(ts[-TRACK_FIT:]))
                if 0.92 * p0 <= a <= 1.08 * p0:
                    pred, p = c + a * k, a
            tol = max(0.025, 0.07 * p)
            if pred > b[-1] + tol:
                break
            lo = max(int(np.searchsorted(b, pred - tol)), ids[-1] + 1)
            hi = int(np.searchsorted(b, pred + tol, side="right"))
            best, bd = -1, tol
            for j in range(lo, hi):
                if not used[j] and abs(b[j] - pred) <= bd:
                    best, bd = j, abs(b[j] - pred)
            if best >= 0:
                ks.append(k)
                ts.append(float(b[best]))
                ids.append(best)
                misses = 0
            else:
                misses += 1
                if misses > MAX_MISS:
                    break
        used[ids] = True
        runs.append((np.array(ks), np.array(ts)))
    return runs


def _dense_pieces(ks: np.ndarray, ts: np.ndarray):
    """Split a run where fewer than half the beats around a match were matched: sparse stretches
    (lock-ups, coincidental hits) are better bridged from both sides than tracked through."""
    full = np.zeros(ks[-1] - ks[0] + 1)
    full[ks - ks[0]] = 1.0
    dense = _window_mean(full, 4)[ks - ks[0]] >= 0.5
    out, start = [], None
    for i in range(len(ks) + 1):
        if i < len(ks) and dense[i]:
            start = i if start is None else start
            continue
        if start is not None and i - start >= MIN_RUN:
            out.append((ks[start:i], ts[start:i]))
        start = None
    return out


def _select_runs(runs, prior: _Prior) -> list[tuple[np.ndarray, np.ndarray]]:
    cands = []
    for ks, ts in runs:
        if len(ks) < MIN_RUN or len(ks) / (ks[-1] - ks[0] + 1) < 0.4:
            continue
        a, _ = _linfit(ks.astype(float), ts)
        if abs(a / prior(float(ts.mean())) - 1) > TEMPO_DEV:
            continue  # x1.25 / x1.5 / x2 / x0.75 lock-ups and other tempo outliers
        for pk, pt in _dense_pieces(ks, ts):
            cands.append((pk, pt, a))
    cands.sort(key=lambda r: -len(r[0]))
    taken: list[tuple[float, float]] = []
    out = []
    for ks, ts, a in cands:
        free = np.array([not any(lo - 0.5 * a <= t <= hi + 0.5 * a for lo, hi in taken) for t in ts])
        # split the free matches into contiguous pieces
        start = None
        for i in range(len(ts) + 1):
            if i < len(ts) and free[i]:
                if start is None:
                    start = i
                continue
            if start is not None:
                pk, pt = ks[start:i], ts[start:i]
                if len(pk) >= MIN_RUN:
                    out.append((pk - pk[0], pt))
                    taken.append((float(pt[0]), float(pt[-1])))
                start = None
    out.sort(key=lambda r: r[1][0])
    return out


def _smooth(ks: np.ndarray, ts: np.ndarray, kq: np.ndarray, half: int = FIT_HALF):
    """Local linear fit of t vs k evaluated at kq -> (times, periods)."""
    ks = ks.astype(float)
    out_t, out_p = np.empty(len(kq)), np.empty(len(kq))
    for i, k in enumerate(kq):
        dist = np.abs(ks - k)
        m = dist <= half
        if m.sum() >= 4:
            w = (1 - (dist[m] / (half + 1)) ** 3) ** 3
            a, c = _linfit(ks[m], ts[m], w)
        else:
            near = np.argsort(dist)[: min(len(ks), 6)]
            a, c = _linfit(ks[near], ts[near])
        out_t[i], out_p[i] = c + a * k, a
    return out_t, out_p


def _smooth_run(ks: np.ndarray, ts: np.ndarray):
    kq = np.arange(ks[0], ks[-1] + 1)
    t, p = _smooth(ks, ts, kq)
    res = ts - t[ks - ks[0]]
    good = np.abs(res) < 0.02  # drop matches that were a nearby spurious beat
    if good.sum() >= MIN_RUN and not good.all():
        t, p = _smooth(ks[good], ts[good], kq)
    return t, p


# ---------------------------------------------------------------------------------- onsets


def _env_max(env: np.ndarray, rate: int, t: np.ndarray, half_s: float) -> np.ndarray:
    h = max(1, int(round(half_s * rate)))
    f = np.round(np.asarray(t) * rate).astype(np.int64)
    out = np.zeros(len(f))
    for i, c in enumerate(f):
        lo, hi = max(0, c - h), min(len(env), c + h + 1)
        out[i] = env[lo:hi].max() if hi > lo else 0.0
    return out


def _onsets(env, rate, t, p, bias=0.0):
    """Per beat: onset strength on the beat (A) and mean strength between beats (B). Tight
    (+-15 ms) windows around the bias-corrected beat, so a grid 20+ ms off loses its agreement."""
    t = np.asarray(t) + bias
    a = _env_max(env, rate, t, 0.015)
    b = np.mean([_env_max(env, rate, t + f * p, 0.015) for f in (0.25, 0.5, 0.75)], axis=0)
    return a, b


def _window_sum(x: np.ndarray, half: int) -> np.ndarray:
    c = np.concatenate([[0.0], np.cumsum(x)])
    i = np.arange(len(x))
    return c[np.minimum(len(x), i + half + 1)] - c[np.maximum(0, i - half)]


def _window_mean(x: np.ndarray, half: int) -> np.ndarray:
    ones = _window_sum(np.ones(len(x)), half)
    return _window_sum(x, half) / ones


def _agreement(a: np.ndarray, b: np.ndarray, floor: float, half: int = FIT_HALF) -> np.ndarray:
    """Onset agreement in [-1, 1]: on-beat vs between-beat low-band onsets; ~0 with no evidence."""
    sa, sb = _window_sum(a, half), _window_sum(b, half)
    n = _window_sum(np.ones(len(a)), half)
    return (sa - sb) / (sa + sb + n * floor)


def _onset_peaks(env, rate, x, h_min: float, half: float = PEAK_WIN) -> np.ndarray:
    """Strongest local onset-envelope peak (>= h_min) within +-half of each time in x, at sub-frame
    precision (parabolic interpolation); NaN where there is none."""
    out = np.full(len(x), np.nan)
    h = int(round(half * rate))
    n = len(env)
    for i, xi in enumerate(np.asarray(x)):
        c = int(round(xi * rate))
        lo, hi = max(1, c - h), min(n - 1, c + h + 1)
        if hi <= lo:
            continue
        seg = env[lo:hi]
        f = lo + np.flatnonzero((seg >= env[lo - 1 : hi - 1]) & (seg >= env[lo + 1 : hi + 1])
                                & (seg > 0) & (seg >= h_min))
        if not len(f):
            continue
        f = int(f[np.argmax(env[f])])
        y0, y1, y2 = float(env[f - 1]), float(env[f]), float(env[f + 1])
        den = y0 - 2 * y1 + y2
        d = 0.5 * (y0 - y2) / den if den < 0 else 0.0
        out[i] = (f + float(np.clip(d, -0.5, 0.5))) / rate
    return out


def _env_bias(env, rate, t, mask) -> float:
    """Systematic offset of envelope peaks vs grid beats (from well-supported beats)."""
    x = t[mask][:: max(1, int(mask.sum() // 2000))]
    pk = _onset_peaks(env, rate, x, 0.0, half=0.04)
    offs = (pk - x)[~np.isnan(pk)]
    return float(np.clip(np.median(offs), -0.03, 0.03)) if len(offs) >= 16 else 0.0


def _onset_targets(t, synth, env, rate, bias, h_min) -> np.ndarray:
    """Where the onsets put each made-up beat: a local linear fit (beat index vs onset-peak time,
    peaks of tracked neighbours included) of the bias-corrected onset peaks, over +-3 beats or, when
    clearly better (a tempo step inside the window), over the 3 beats on one side. Single peaks
    scatter ~+-9 ms at 100 fps (kick vs bass-only beats); the fit halves that. NaN where fewer
    than 3 peaks are near."""
    out = np.full(len(t), np.nan)
    idx = np.flatnonzero(synth)
    if not len(idx):
        return out
    near = np.unique(np.clip(np.concatenate([idx + k for k in range(-3, 4)]), 0, len(t) - 1))
    pk = np.full(len(t), np.nan)
    pk[near] = _onset_peaks(env, rate, t[near] + bias, h_min) - bias
    for i in idx:
        best = None
        for lo, hi in ((i - 3, i + 4), (i - 3, i + 1), (i, i + 4)):  # centred, left, right
            js = np.arange(max(0, lo), min(len(t), hi))
            js = js[~np.isnan(pk[js])]
            if len(js) < 3 or not np.any(js == i):
                continue
            a, c = _linfit(js.astype(float), pk[js])
            rms = float(np.sqrt(np.mean((pk[js] - (c + a * js)) ** 2)))
            if best is None or rms < best[0] - 0.002:  # one-sided only if clearly better (a kink)
                best = (rms, c + a * i)
        if best is not None:
            out[i] = best[1]
    return out


def _snap_made_up(t, synth, p, env, rate, bias, h_min) -> np.ndarray:
    """Move each made-up beat onto its onset target (see `_onset_targets`) when it is more than
    SNAP_MOVE away and the move keeps the interval to the previous beat beat-like."""
    t = t.copy()
    tgt = _onset_targets(t, synth, env, rate, bias, h_min)
    for i in np.flatnonzero(synth & ~np.isnan(tgt)):
        if abs(tgt[i] - t[i]) <= SNAP_MOVE:
            continue
        if i == 0 or 0.9 * p[i] <= tgt[i] - t[i - 1] <= 1.1 * p[i]:
            t[i] = tgt[i]
    return t


def _peak_misfit(env, rate, x, bias, h_min) -> float:
    """Mean distance (s, capped at PEAK_WIN) from beats to their onset peaks; beats with no peak
    count as PEAK_WIN."""
    if len(x) == 0:
        return PEAK_WIN
    pk = _onset_peaks(env, rate, np.asarray(x) + bias, h_min)
    d = np.where(np.isnan(pk), PEAK_WIN, np.minimum(np.abs(pk - (np.asarray(x) + bias)), PEAK_WIN))
    return float(d.mean())


def _dp_retrack(env, rate, ta, tb, period, bias):
    """Ellis-style DP beat track over the onset envelope from anchor ta to anchor tb, period
    constrained to +-RETRACK_DEV. Returns beat times including both anchors, or None."""
    fa, fb = int(round((ta + bias) * rate)), int(round((tb + bias) * rate))
    if fa < 0 or fb >= len(env) or fb - fa < 2:
        return None
    seg = env[fa : fb + 1].astype(float)
    norm = np.percentile(seg, 95)
    seg = np.clip(seg / norm, 0, 2) if norm > 0 else seg
    pf = period * rate
    taus = np.arange(int(math.floor(pf * (1 - RETRACK_DEV))), int(math.ceil(pf * (1 + RETRACK_DEV))) + 1)
    pen = -50.0 * np.log(taus / pf) ** 2
    n = len(seg)
    score = np.full(n, -np.inf)
    back = np.full(n, -1, dtype=np.int64)
    score[0] = 0.0
    for f in range(int(taus[0]), n):
        c = f - taus
        ok = c >= 0
        vals = score[c[ok]] + pen[ok]
        j = int(np.argmax(vals))
        if np.isfinite(vals[j]):
            score[f] = seg[f] + vals[j]
            back[f] = c[ok][j]
    if not np.isfinite(score[n - 1]):
        return None
    path = [n - 1]
    while path[-1] > 0:
        path.append(int(back[path[-1]]))
    frames = np.array(path[::-1], dtype=float)
    out = (fa + frames) / rate - bias
    out[0], out[-1] = ta, tb
    if len(out) > 4:  # sub-frame: local linear fit of the DP beats, anchors kept
        k = np.arange(len(out))
        inner, _ = _smooth(k, out, k[1:-1], half=6)
        out[1:-1] = inner
    return out


# ---------------------------------------------------------------------------------- assembly


def _edge_period(ks, ts, fallback):
    """Period at a run edge from a wide (32-match) fit: a 16-beat one-sided fit is ~0.3% off
    under 20 ms quantisation, which drifts a long bridged gap by tens of ms."""
    return _linfit(ks.astype(float), ts)[0] if len(ks) >= MIN_RUN else fallback


def _bridge(ta, pa, tb, pb):
    """Beats across a gap: (n beats, |n - round(n)|)."""
    n = (tb - ta) / ((pa + pb) / 2)
    return int(round(n)), abs(n - round(n))


def _consistent(nn: int, frac: float) -> bool:
    return nn >= 1 and frac <= 0.2


def _chain(sm) -> list[int]:
    """Choose the runs to keep: maximise matched beats minus DISC_PEN per phase discontinuity.
    Drops short runs that sit half a beat off between two runs that agree with each other
    (offbeat tracking, or the other deck during a transition)."""
    n = len(sm)
    score, back = np.zeros(n), np.full(n, -1)
    for j in range(n):
        best, arg = 0.0, -1
        for i in range(j):
            nn, frac = _bridge(sm[i]["t"][-1], sm[i]["p_end"], sm[j]["t"][0], sm[j]["p_start"])
            v = score[i] - (0.0 if _consistent(nn, frac) else DISC_PEN)
            if v > best:
                best, arg = v, i
        score[j], back[j] = sm[j]["n"] + best, arg
    j = int(np.argmax(score))
    out = []
    while j >= 0:
        out.append(j)
        j = int(back[j])
    return out[::-1]


def _assemble(runs):
    """Smoothed runs joined by bridged gaps -> (t, support override, switch-cost scale,
    discontinuity flag) per beat."""
    sm = []
    for ks, rt in runs:
        t, p = _smooth_run(ks, rt)
        sm.append({"t": t, "p": p, "n": len(ks), "p_start": _edge_period(ks[:32], rt[:32], p[0]),
                   "p_end": _edge_period(ks[-32:], rt[-32:], p[-1])})
    ts, sup, sw, disc = [], [], [], []
    prev = None
    for r in (sm[i] for i in _chain(sm)):
        t = r["t"]
        if prev is not None:
            ta, pa = prev["t"][-1], prev["p_end"]
            tb, pb = t[0], r["p_start"]
            d = tb - ta
            nn, frac = _bridge(ta, pa, tb, pb)
            if _consistent(nn, frac):
                per = pa + (pb - pa) * (np.arange(nn) + 0.5) / nn
                per *= d / per.sum()
                fill = ta + np.cumsum(per)[:-1]
                ts.extend(fill), sup.extend([0.0] * len(fill))
                sw.extend([1.0] * len(fill)), disc.extend([False] * len(fill))
            else:  # beat count across the gap is ambiguous: a phase discontinuity
                fwd = ta + pa * np.arange(1, 64)
                fwd = fwd[fwd < ta + d / 2 - 0.25 * pa]
                bwd = tb - pb * np.arange(1, 64)
                bwd = bwd[bwd > ta + d / 2 + 0.25 * pb][::-1]
                fill = np.concatenate([fwd, bwd])
                ts.extend(fill), sup.extend([0.0] * len(fill)), sw.extend([0.1] * len(fill))
                disc[-1] = True  # the seam's neighbours are not safe cut points either
                disc.extend([True] * len(fill))
                if len(fill) == 0:
                    sw[-1] = 0.1
                ts.extend(t[:1]), sup.extend([np.nan]), sw.extend([1.0]), disc.append(True)
                t = t[1:]
        ts.extend(t), sup.extend([np.nan] * len(t)), sw.extend([1.0] * len(t))
        disc.extend([False] * len(t))
        prev = r
    return np.array(ts), np.array(sup), np.array(sw), np.array(disc, dtype=bool)


def _tempo_periods(t: np.ndarray, disc: np.ndarray) -> np.ndarray:
    """Beat period per beat from a +-16 beat fit within each continuous stretch (never across a
    phase discontinuity, where the interval is not a beat)."""
    out = _periods(t).astype(float)
    cuts = [0] + [i for i in range(1, len(t)) if disc[i] != disc[i - 1] or disc[i]] + [len(t)]
    for lo, hi in zip(cuts[:-1], cuts[1:]):
        if hi - lo >= 4 and not disc[lo]:
            k = np.arange(lo, hi)
            _, out[lo:hi] = _smooth(k, t[lo:hi], k, half=16)
    good = np.flatnonzero(~disc)
    if len(good):  # a seam interval is not a beat: report the nearest real tempo there
        bad = np.flatnonzero(disc)
        out[bad] = out[good[np.clip(np.searchsorted(good, bad), 0, len(good) - 1)]]
    return out


def _raw_support(t: np.ndarray, p: np.ndarray, b: np.ndarray, tol: float = 0.025) -> np.ndarray:
    if len(t) == 0:
        return np.zeros(0)
    idx = np.clip(np.searchsorted(b, t), 1, len(b) - 1)
    near = np.minimum(np.abs(b[idx] - t), np.abs(b[idx - 1] - t))
    return (near <= np.maximum(tol, 0.06 * p)).astype(float)


def _periods(t: np.ndarray) -> np.ndarray:
    if len(t) < 2:
        return np.full(len(t), 0.5)
    return np.gradient(t)


def _confidence(t, p, synth, b, env, rate, bias):
    """Per-beat confidence = 0.2 + 0.6 * raw support (+-4 beats) + 0.5 * onset agreement (+-8).

    `synth` marks beats the grid made up (bridged gaps, discontinuity fills, re-tracks). A made-up
    stretch longer than SHORT_FILL beats is judged on its own beats only: its raw support and onset
    agreement are not borrowed from the tracked beats around it, so it is confident only if the
    onsets (or raw beats) inside it agree. A 1-2 beat fill keeps the neighbourhood evidence:
    interpolating one or two beats between tracked beats cannot drift.
    """
    r = _raw_support(t, p, b)
    r[synth] = _raw_support(t[synth], np.zeros(int(synth.sum())), b, tol=SYNTH_RAW_TOL)
    r_loc = _window_mean(r, 4)
    a, bb = _onsets(env, rate, t, p, bias)
    base = a[(r_loc >= 0.75) & ~synth]
    floor = 0.1 * float(np.median(base if len(base) >= 16 else a)) + 1e-9
    o = _agreement(a, bb, floor)
    conf = np.clip(0.2 + 0.6 * r_loc + 0.5 * o, 0.0, 1.0)
    for i, j in _segments(synth):
        if j - i > SHORT_FILL:
            rs = _window_mean(r[i:j], 4)
            # evaluated per beat as well: good beats near the anchors must not vouch for
            # drifted ones in the middle of the same stretch
            os_ = np.minimum(_agreement(a[i:j], bb[i:j], floor), _agreement(a[i:j], bb[i:j], floor, half=0))
            conf[i:j] = np.clip(0.2 + 0.6 * rs + 0.5 * os_, 0.0, 1.0)
            r_loc[i:j] = rs
    return conf, r_loc, a, bb, floor


def _segments(mask: np.ndarray) -> list[tuple[int, int]]:
    """Half-open [i, j) index ranges of consecutive True values."""
    out, i, n = [], 0, len(mask)
    while i < n:
        if not mask[i]:
            i += 1
            continue
        j = i
        while j < n and mask[j]:
            j += 1
        out.append((i, j))
        i = j
    return out


def _phase(t, conf, a, sw, d):
    """Viterbi bar phase (0..3) per beat from raw downbeat votes."""
    n = len(t)
    votes = np.zeros(n)
    if len(d):
        p = _periods(t)
        idx = np.clip(np.searchsorted(t, d), 0, n - 1)
        for x, i in zip(d, idx):
            j = i if i == 0 or abs(t[i] - x) < abs(t[i - 1] - x) else i - 1
            if abs(t[j] - x) <= max(0.035, 0.1 * p[j]):
                votes[j] += 1
    meda = float(np.median(a[conf >= CONF_THRESHOLD])) if (conf >= CONF_THRESHOLD).any() else 0.0
    accent = np.minimum(a / meda, 2.0) if meda > 0 else np.zeros(n)
    w = np.minimum(votes, 1) * (0.5 + accent) * (conf >= CONF_THRESHOLD)
    score = np.zeros(BEATS_PER_BAR)
    back = np.zeros((n, BEATS_PER_BAR), dtype=np.int64)
    k = np.arange(BEATS_PER_BAR)
    for i in range(n):
        cost = SWITCH_COST * sw[i]
        best = int(np.argmax(score))
        stay = score
        move = score[best] - cost
        # ties go to the switch: scores only tie across vote-free beats, and backtracking then
        # places the change right before the first vote of the new phase, not after the last
        # vote of the old one (which would invent a short bar and a wrong downbeat)
        back[i] = np.where(stay > move, k, best)
        score = np.maximum(stay, move) + np.where((i - k) % BEATS_PER_BAR == 0, w[i], 0.0)
    ph = np.zeros(n, dtype=np.int64)
    ph[-1] = int(np.argmax(score))
    for i in range(n - 1, 0, -1):
        ph[i - 1] = back[i, ph[i]]
    return ph, (votes > 0) & (conf >= CONF_THRESHOLD)


def _contested(t, p, bib, ph, voted) -> list[tuple[float, float]]:
    """Spans where the grid's bar phase is uncertain (see module doc, "contested"):
    (a) >= 4 consecutive raw downbeats agree with each other on a beat other than the grid's
        beat 1 (the grid kept the surrounding phase);
    (b) at a bar-phase change, the WHOLE vote-free stretch between the last raw downbeat of the
        old phase and the first one of the new phase (the change could be anywhere in it).
    A run of (a) breaks when two consecutive votes are more than CONTEST_MAX_BARS apart, so (a)
    never chains across a long vote-free stretch; (b) is not capped. Spans < 2 bars apart merge."""
    bar_s = BEATS_PER_BAR * float(np.median(p))
    cap = CONTEST_MAX_BARS * bar_s
    idx = np.flatnonzero(voted)
    spans, i = [], 0
    while i < len(idx):
        j = i
        while (j + 1 < len(idx) and bib[idx[j + 1]] == bib[idx[i]] != 1
               and t[idx[j + 1]] - t[idx[j]] <= cap):
            j += 1
        if bib[idx[i]] != 1 and j - i + 1 >= 4:
            spans.append((float(t[idx[i]]), float(t[idx[j]] + p[idx[j]])))
        i = j + 1
    for c in np.flatnonzero(np.diff(ph) != 0) + 1:  # beat c starts the new phase
        before = idx[idx < c]
        after = idx[idx >= c]
        end = float(t[after[0]]) if len(after) else float(t[c])
        start = float(t[before[-1]]) if len(before) else float(t[0])
        spans.append((start, end))
    return _merge(spans, 2 * bar_s)


def _spans(t, p, bad, lo, hi):
    spans = []
    i, n = 0, len(t)
    while i < n:
        if not bad[i]:
            i += 1
            continue
        j = i
        while j + 1 < n and bad[j + 1]:
            j += 1
        s, e = max(lo, t[i] - p[i] / 2), min(hi, t[j] + p[j] / 2)
        if spans and s - spans[-1][1] < 2 * BEATS_PER_BAR * p[i]:
            spans[-1] = (spans[-1][0], e)
        else:
            spans.append((s, e))
        i = j + 1
    return spans


def build_grid(raw: RawBeats, onset_env: np.ndarray, env_rate: int, music_span: tuple[float, float]) -> Grid:
    s0, s1 = float(music_span[0]), float(music_span[1])
    env = np.asarray(onset_env, dtype=np.float64)
    b = np.sort(np.asarray(raw.beats, dtype=float))
    b = b[(b >= s0 - 0.02) & (b <= s1)]
    d = np.sort(np.asarray(raw.downbeats, dtype=float))
    d = d[(d >= s0 - 0.02) & (d <= s1)]
    whole = [(s0, s1)] if s1 > s0 else []
    if len(b) < MIN_RUN:
        return Grid(unsure=whole)
    prior = _Prior(b)
    runs = _select_runs(_track_runs(b, prior), prior)
    if not runs:
        return Grid(unsure=whole)
    t, sup, sw, disc = _assemble(runs)
    p = _periods(t)
    bias = _env_bias(env, env_rate, t, _window_mean(_raw_support(t, p, b), 4) >= 0.75)
    conf, r_loc, a, bb, floor = _confidence(t, p, ~np.isnan(sup), b, env, env_rate, bias)
    sup_ok = (r_loc >= 0.75) & np.isnan(sup)
    h_min = 0.3 * float(np.median(a[sup_ok] if sup_ok.sum() >= 16 else a))  # significant onset peak

    # re-track weak regions (and discontinuities) from the onset envelope, anchored on
    # supported beats either side; replace only where the envelope clearly prefers the re-track
    repaired = []
    weak = (r_loc < 0.5) | disc
    i, pieces, last = 0, [], 0

    def cols(lo, hi):
        return t[lo:hi], sup[lo:hi], sw[lo:hi], disc[lo:hi]

    while i < len(t):
        if not weak[i]:
            i += 1
            continue
        j = i
        while j + 1 < len(t) and weak[j + 1]:
            j += 1
        ia, ib = i - 1, j + 1
        if ia >= 0 and ib < len(t) and (j - i + 1 >= 3 or disc[i : j + 1].any()):
            pr = (p[ia] + p[ib]) / 2
            dp = _dp_retrack(env, env_rate, t[ia], t[ib], pr, bias)
            if dp is not None and len(dp) > 2:
                cur = t[ia : ib + 1]
                da, db = _onsets(env, env_rate, dp[1:-1], np.full(len(dp) - 2, pr), bias)
                ca, cb = a[i : j + 1], bb[i : j + 1]
                score_dp = (da.sum() - db.sum()) / (da.sum() + db.sum() + len(da) * floor)
                score_cur = (ca.sum() - cb.sum()) / (ca.sum() + cb.sum() + len(ca) * floor)
                same = len(dp) == len(cur) and np.max(np.abs(dp - cur)) < SNAP_TOL
                align_dp = _peak_misfit(env, env_rate, dp[1:-1], bias, h_min)
                align_cur = _peak_misfit(env, env_rate, cur[1:-1], bias, h_min)
                better = (score_dp > score_cur + 0.15 or align_dp < align_cur - 0.003
                          or (disc[i : j + 1].any() and score_dp > score_cur))
                if not same and score_dp > 0.3 and better:
                    m = len(dp) - 2
                    pieces.append(cols(last, ia + 1))
                    pieces.append((dp[1:-1], np.zeros(m), np.full(m, 0.3), np.zeros(m, dtype=bool)))
                    last = ib
                    repaired.append((float(t[ia]), float(t[ib])))
        i = j + 1
    if repaired:
        pieces.append(cols(last, len(t)))
        t, sup, sw, disc = (np.concatenate([x[c] for x in pieces]) for c in range(4))
        p = _periods(t)
    # per-beat onset check of every made-up beat (bridged, discontinuity fill, re-tracked): move it
    # onto its onset peak when that stays beat-like, else it can never be confident
    synth = ~np.isnan(sup)
    t = _snap_made_up(t, synth, p, env, env_rate, bias, h_min)
    p = _periods(t)
    conf, r_loc, a, bb, floor = _confidence(t, p, synth, b, env, env_rate, bias)
    tgt = _onset_targets(t, synth | disc, env, env_rate, bias, h_min)
    own = _onset_peaks(env, env_rate, t + bias, h_min) - bias
    # confirmed by the fitted onset target, or by the beat's own peak when it is very close (single
    # peaks scatter ~+-9 ms, so <= SNAP_TOL / 2 still bounds the error to ~15 ms)
    on_onset = ((~np.isnan(tgt) & (np.abs(tgt - t) <= SNAP_TOL))
                | (~np.isnan(own) & (np.abs(own - t) <= SNAP_TOL / 2)))
    tgt = np.where(np.isnan(tgt), own, tgt)
    conf = np.where(synth & ~np.isnan(tgt) & ~on_onset, np.minimum(conf, DISC_CONF), conf)
    # a discontinuity beat is capped unless its own onsets confirm it
    conf = np.where(disc & ~on_onset, np.minimum(conf, DISC_CONF), conf)

    keep = (t >= s0 - 0.02) & (t <= s1)
    t, p, conf, a, sw, disc = t[keep], p[keep], conf[keep], a[keep], sw[keep], disc[keep]
    if len(t) == 0:
        return Grid(unsure=whole)
    per = _tempo_periods(t, disc)
    ph, voted = _phase(t, conf, a, sw, d)
    bib = (np.arange(len(t)) - ph) % BEATS_PER_BAR + 1
    contested = _contested(t, p, bib, ph, voted)

    beats, tempo, bar = [], [], 0
    for i in range(len(t)):
        if bib[i] == 1:
            bar += 1
            tempo.append((round(float(t[i]), 4), round(60.0 / float(per[i]), 2)))
        beats.append(GridBeat(t=round(float(t[i]), 4), bar=bar, beat_in_bar=int(bib[i]),
                              confidence=round(float(conf[i]), 3)))

    unsure = _spans(t, p, conf < CONF_THRESHOLD, s0, s1)
    bar_s = BEATS_PER_BAR * float(np.median(p))
    if t[0] - s0 > bar_s:
        unsure.insert(0, (s0, float(t[0] - p[0] / 2)))
    if s1 - t[-1] > bar_s:
        unsure.append((float(t[-1] + p[-1] / 2), s1))
    unsure = _merge(unsure, 2 * bar_s)
    return Grid(beats=beats, tempo=tempo, unsure=[(round(s, 3), round(e, 3)) for s, e in unsure],
                repaired=[(round(s, 3), round(e, 3)) for s, e in repaired],
                contested=[(round(s, 3), round(e, 3)) for s, e in contested])


def _merge(spans, gap):
    out = []
    for s, e in sorted(spans):
        if out and s - out[-1][1] < gap:
            out[-1] = (out[-1][0], max(out[-1][1], e))
        else:
            out.append((s, e))
    return out


# ---------------------------------------------------------------------------------- stats


def grid_stats(grid: Grid, raw: RawBeats) -> dict:
    """Summary numbers for reports / UI: downbeat agreement, unsure share, tempo range."""
    spans = {"unsure_seconds": round(sum(e - s for s, e in grid.unsure), 2),
             "contested_seconds": round(sum(e - s for s, e in grid.contested), 2)}
    if not grid.beats:
        return {"n_beats": 0, "n_bars": 0, "downbeat_agreement": None, "downbeat_agreement_all": None,
                "pct_unsure": 100.0, "tempo_min": None, "tempo_max": None, "tempo_median": None,
                "beat_support": None, "phase_changes": [], **spans}
    t = np.array([x.t for x in grid.beats])
    conf = np.array([x.confidence for x in grid.beats])
    bib = np.array([x.beat_in_bar for x in grid.beats])
    p = _periods(t)
    ok = conf >= CONF_THRESHOLD
    d = np.asarray(raw.downbeats, dtype=float)
    d = d[(d >= t[0] - 0.05) & (d <= t[-1] + 0.05)]
    agree_c = n_c = agree_a = n_a = 0
    for x in d:
        j = int(np.argmin(np.abs(t - x)))
        if abs(t[j] - x) > max(0.035, 0.1 * p[j]):
            continue
        n_a += 1
        agree_a += bib[j] == 1
        if ok[j]:
            n_c += 1
            agree_c += bib[j] == 1
    rb = np.sort(np.asarray(raw.beats, dtype=float))
    support = _raw_support(t, p, rb) if len(rb) >= 2 else np.zeros(len(t))
    downs = np.flatnonzero(bib == 1)
    changes = [round(float(t[j]), 2) for i, j in zip(downs[:-1], downs[1:]) if j - i != BEATS_PER_BAR]
    conf_at = dict(zip(t.tolist(), conf.tolist()))
    bpm = np.array([x[1] for x in grid.tempo if conf_at.get(x[0], 0.0) >= CONF_THRESHOLD])
    tempo = {"tempo_min": None, "tempo_max": None, "tempo_median": None}
    if len(bpm):  # over confident downbeats only
        tempo = {"tempo_min": round(float(bpm.min()), 2), "tempo_max": round(float(bpm.max()), 2),
                 "tempo_median": round(float(np.median(bpm)), 2)}
    return {
        "n_beats": len(t),
        "n_bars": int(len(downs)),
        "downbeat_agreement": round(agree_c / n_c, 4) if n_c else None,
        "downbeat_agreement_all": round(agree_a / n_a, 4) if n_a else None,
        "pct_unsure": round(100.0 * float((~ok).mean()), 2),
        **tempo,
        "beat_support": round(float(support[ok].mean()), 4) if ok.any() else None,
        "phase_changes": changes,
        **spans,
    }
