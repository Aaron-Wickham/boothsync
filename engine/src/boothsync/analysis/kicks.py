"""Kick cut times for beat-unsure spans (ruling R12).

Inside a `grid.unsure` span the beat grid is not trustworthy, so the generator cannot cut on it.
A steady four-on-the-floor kick still gives a trustworthy time there, straight from the drums-stem
kick envelope. Same spirit as R5/R6 (never confident-and-wrong): for each grid beat in an unsure
span, take the kick-envelope peaks within +-KICK_TOL beat; accept the strongest only if

- it is at least KICK_REL x the median kick peak of the confident beats within +-REF_BEATS beats
  (the whole set's confident beats if there are none that close),
- no other peak >= COMPETE_FRAC as strong lies within +-COMPETE_BEATS beat of the grid beat
  (a ghost 16th or an off-beat kick makes it ambiguous), and
- it belongs to a chain of >= MIN_CHAIN consecutive accepted kicks spaced one local beat period
  +-CHAIN_TOL (four-on-the-floor; R18 -- a syncopated or one-off kick is never a cut time).

`kick_cuts` returns the accepted peak times (master seconds, sorted), only inside unsure spans.
A stored analysis made before this existed has `kick_cuts = None` (the generator then holds in
every unsure span).
"""
from __future__ import annotations

import numpy as np

from boothsync.analysis.grid import COMPETE_BEATS, COMPETE_FRAC, CONF_THRESHOLD, Grid

KICK_TOL = 0.25  # beats either side of a grid beat where its kick may sit
KICK_REL = 0.5  # accepted peak height vs the median confident-beat kick peak
REF_BEATS = 32  # confident beats this close (by index) give the reference height
MIN_CHAIN = 4  # consecutive accepted kicks needed
CHAIN_TOL = 0.03  # spacing tolerance, as a fraction of the local beat period
_EPS = 1e-6


def _env_peaks(env: np.ndarray, rate: int) -> tuple[np.ndarray, np.ndarray]:
    """Every local maximum of the envelope: (times at sub-frame precision, heights)."""
    env = np.asarray(env, dtype=np.float64)
    if len(env) < 3:
        return np.zeros(0), np.zeros(0)
    m = env[1:-1]
    f = 1 + np.flatnonzero((m >= env[:-2]) & (m > env[2:]) & (m > 0))
    y0, y1, y2 = env[f - 1], env[f], env[f + 1]
    den = y0 - 2 * y1 + y2
    d = np.where(den < 0, 0.5 * (y0 - y2) / np.where(den < 0, den, 1.0), 0.0)
    return (f + np.clip(d, -0.5, 0.5)) / rate, y1


def _in_spans(t: np.ndarray, spans: list[tuple[float, float]]) -> np.ndarray:
    out = np.zeros(len(t), dtype=bool)
    for s, e in spans:
        out |= (t >= s - _EPS) & (t <= e + _EPS)
    return out


def kick_cuts(grid: Grid, kick_env: np.ndarray, env_rate: int) -> list[float]:
    """Trustworthy kick times inside the grid's unsure spans (see the module docstring)."""
    beats = grid.beats
    n = len(beats)
    if n < 2 or not grid.unsure:
        return []
    t = np.array([b.t for b in beats], dtype=np.float64)
    conf = np.array([b.confidence for b in beats], dtype=np.float64)
    unsure = _in_spans(t, grid.unsure)
    if not unsure.any():
        return []
    # period around each beat: the gap to the next beat (the last one reuses the previous gap)
    gap = np.diff(t)
    period = np.append(gap, gap[-1])
    pt, ph = _env_peaks(kick_env, env_rate)
    if not len(pt):
        return []

    best_t = np.full(n, np.nan)
    best_h = np.full(n, np.nan)
    ok_compete = np.zeros(n, dtype=bool)
    for i in range(n):
        if period[i] <= 0:
            continue
        lo, hi = np.searchsorted(pt, [t[i] - KICK_TOL * period[i], t[i] + KICK_TOL * period[i]])
        if hi <= lo:
            continue
        k = lo + int(np.argmax(ph[lo:hi]))
        best_t[i], best_h[i] = pt[k], ph[k]
        clo, chi = np.searchsorted(pt, [t[i] - COMPETE_BEATS * period[i], t[i] + COMPETE_BEATS * period[i]])
        others = np.delete(ph[clo:chi], k - clo) if clo <= k < chi else ph[clo:chi]
        ok_compete[i] = not (len(others) and others.max() >= COMPETE_FRAC * ph[k])

    ref_mask = (conf >= CONF_THRESHOLD) & ~unsure & ~np.isnan(best_h)
    if not ref_mask.any():  # no confident beat with a kick at all: judge against every beat's peak
        ref_mask = ~np.isnan(best_h)
    ref_idx = np.flatnonzero(ref_mask)
    whole = float(np.median(best_h[ref_idx]))
    accepted = np.zeros(n, dtype=bool)
    for i in np.flatnonzero(unsure & ~np.isnan(best_h) & ok_compete):
        a, b = np.searchsorted(ref_idx, [i - REF_BEATS, i + REF_BEATS + 1])
        ref = float(np.median(best_h[ref_idx[a:b]])) if b > a else whole
        accepted[i] = best_h[i] >= KICK_REL * ref

    keep = np.zeros(n, dtype=bool)
    start = 0
    for i in range(1, n + 1):
        linked = (i < n and accepted[i] and accepted[i - 1]
                  and abs((best_t[i] - best_t[i - 1]) / period[i - 1] - 1.0) <= CHAIN_TOL)
        if linked:
            continue
        if accepted[start] and i - start >= MIN_CHAIN:
            keep[start:i] = True
        start = i
    return [float(x) for x in best_t[keep]]
