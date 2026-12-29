"""Fit offset + clock drift to fine sync windows.

Model (project-wide): master_t = offset_s + rec_t * (1 + drift_ppm * 1e-6), so a
window's local offset (master_t - rec_t) is offset_s + rec_t * drift_ppm * 1e-6:
a straight line in rec_t.
"""

from __future__ import annotations

import numpy as np

_MAX_REFITS = 5


def _wls(x: np.ndarray, y: np.ndarray, w: np.ndarray) -> tuple[float, float]:
    """Weighted least-squares line y = a + b x. Returns (a, b)."""
    if w.sum() <= 0:
        w = np.ones_like(w)
    if len(x) == 1 or np.ptp(x[w > 0]) == 0:  # one place in the recording: no slope to be had
        return float(np.average(y, weights=w)), 0.0
    xm = np.average(x, weights=w)
    ym = np.average(y, weights=w)
    b = float(np.sum(w * (x - xm) * (y - ym)) / np.sum(w * (x - xm) ** 2))
    return float(ym - b * xm), b


def fit_drift(
    windows: list[tuple[float, float, float]], fps: float
) -> tuple[float, float, float, list[bool]]:
    """Robust line fit through (rec_t, offset_s, score) windows.

    RANSAC over every pair of windows (deterministic; window counts are small)
    with an inlier threshold of half a frame, then weighted least squares on the
    inliers (weights = scores), re-selecting inliers against the refined line until
    they stop changing.

    Returns (offset_at_0, drift_ppm, confidence, inlier_flags) where
    confidence = inlier_fraction * median(inlier scores).
    """
    if not windows:
        return 0.0, 0.0, 0.0, []
    arr = np.asarray(windows, dtype=np.float64)
    x, y, s = arr[:, 0], arr[:, 1], np.clip(arr[:, 2], 0.0, 1.0)
    thr = 0.5 / fps
    n = len(x)

    best: np.ndarray | None = None
    best_key = (-1, -1.0)
    for i in range(n - 1):  # all the lines through point i at once: a four-hour recording has 115,000 pairs
        dx = x[i + 1 :] - x[i]
        ok = dx != 0
        b = (y[i + 1 :][ok] - y[i]) / dx[ok]
        near = np.abs(y - ((y[i] - b * x[i])[:, None] + b[:, None] * x)) <= thr
        counts = near.sum(axis=1)
        for k in np.flatnonzero(counts >= best_key[0]):
            key = (int(counts[k]), float(s[near[k]].sum()))
            if key > best_key:
                best_key, best = key, near[k].copy()
                if key[0] == n:
                    break
        if best_key[0] == n:
            break  # every point is on this line: no other can hold more of them
    if best is None:  # a single window (or all at the same rec_t)
        a0 = float(np.median(y))
        best = np.abs(y - a0) <= thr

    a, b = _wls(x[best], y[best], s[best])
    # Re-select inliers against the refined line until stable (bounded), so the
    # returned flags match the returned line.
    for _ in range(_MAX_REFITS):
        refined = np.abs(y - (a + b * x)) <= thr
        if not refined.any() or np.array_equal(refined, best):
            break
        best = refined
        a, b = _wls(x[best], y[best], s[best])

    inlier_fraction = float(best.sum()) / n
    confidence = inlier_fraction * float(np.median(s[best])) if best.any() else 0.0
    return a, b * 1e6, confidence, [bool(v) for v in best]
