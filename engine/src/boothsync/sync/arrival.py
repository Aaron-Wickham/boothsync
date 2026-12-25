"""Put every check point of a recording on the same sound: the first one to reach the mic.

A mic in a room hears the music several times over: from the nearest speaker, from the others, off the walls.
Any of them can be the strongest at a given check point, and a line fitted through a mix of them leans. Set #014:
two arrivals 9 ms apart at one GoPro, the later one winning mostly late in the set, so the fitted line ran 9 ms out
from start to end while every check point was within half a frame of it.

The pattern of arrivals is the room's and hardly changes, so whole patterns are lined up from one check point to the
next. That gives the camera's clock whichever arrival is the strongest, and all of them added up show the pattern
clearly enough to pick the first arrival in it, once, for the whole recording.
"""
from __future__ import annotations

import numpy as np
from scipy.signal import resample_poly

from boothsync.sync.correlate import _parabolic, search_curve

Window = tuple[float, float, float]  # (rec_t, local offset, score)

GRID_HZ = 64000  # the patterns' own resolution (1/64 ms)
STEP_S = 0.0015  # how far the pattern may move from one check point to the next (30 s: a 50 ppm error, or half a metre)
FLOOR = 4.0  # times the noise: anything lower is not an arrival
ALIKE = 0.5  # two patterns this alike (0..1) are the same room
LATEST = 0.15  # the share of the newest check point in the running pattern (a camera that is moved is followed)
MIN_FOLLOWED = 0.6  # of the check points that heard the music; fewer: they stay as they were
SMOOTH_S = 0.0005  # the whole pattern is smoothed over this: a peak rings either side of itself, 0.3 ms away
FIRST_SHARE = 0.5  # the first arrival is the earliest at least this share of the strongest


def _shifted(row: np.ndarray, by: int) -> np.ndarray:
    """`row` moved `by` entries to the left, zeros coming in."""
    out = np.zeros_like(row)
    if by >= 0:
        out[: len(row) - by] = row[by:]
    else:
        out[-by:] = row[:by]
    return out


def _best_shift(pattern: np.ndarray, row: np.ndarray, about: int, reach: int) -> tuple[int, float]:
    """(the shift within `reach` of `about` that lays `row` on `pattern`, how alike they then are)."""
    best, at = -1.0, about
    norm = float(np.linalg.norm(pattern) * np.linalg.norm(row))
    if norm <= 0:
        return about, 0.0
    for by in range(about - reach, about + reach + 1):
        a, b = max(0, -by), min(len(row), len(row) - by)
        v = float(pattern[a:b] @ row[a + by : b + by])
        if v > best:
            best, at = v, by
    return at, best / norm


def one_arrival(
    master: np.ndarray, rec: np.ndarray, sr: int, windows: list[Window], offset: float, drift: float,
    win_s: float, search_s: float, min_score: float,
) -> list[Window]:
    """`windows` with every offset measured on the first arrival. `offset`, `drift` (a ratio): the line fitted to
    them so far. Windows that heard no music, or whose pattern is not the others', are left as they are, and so are
    all of them when too few have a pattern in common."""
    half = int(round(search_s * GRID_HZ))
    grid = np.arange(-half, half + 1) / GRID_HZ  # offsets about the line, s: a later arrival is lower
    idx: list[int] = []
    rows: list[np.ndarray] = []
    for i, (t, _, score) in enumerate(windows):
        if score < min_score:
            continue
        line = offset + t * drift
        curve = search_curve(master, rec, sr, t, line, win_s, search_s, drift)
        if curve is None or curve[1] <= 0:
            continue
        search, sigma, first = curve
        up = resample_poly(search / sigma, 4, 1)
        at = (first + np.arange(len(up)) / 4) / sr - line
        idx.append(i)
        rows.append(np.interp(grid, at, up, left=0.0, right=0.0).astype(np.float32))
    if len(rows) < 3:
        return windows
    clear = [np.maximum(r - FLOOR, 0.0) for r in rows]
    reach = int(round(STEP_S * GRID_HZ))

    # outward from the clearest check point, each laid on the pattern of those before it
    seed = int(np.argmax([r.max() for r in rows]))
    shift = np.zeros(len(rows), dtype=int)
    for order in (range(seed + 1, len(rows)), range(seed - 1, -1, -1)):
        pattern, about = clear[seed].copy(), 0
        for j in order:
            by, alike = _best_shift(pattern, clear[j], about, reach)
            if alike >= ALIKE:
                about = by
                pattern = (1 - LATEST) * pattern + LATEST * _shifted(clear[j], by)
            shift[j] = about
    # and once more on the pattern of the whole recording, which no single check point leans
    whole = np.mean([_shifted(r, s) for r, s in zip(clear, shift)], axis=0)
    followed = np.zeros(len(rows), dtype=bool)
    for j, r in enumerate(clear):
        shift[j], alike = _best_shift(whole, r, int(shift[j]), reach // 2)
        followed[j] = alike >= ALIKE
    if followed.sum() < max(3, MIN_FOLLOWED * len(rows)):
        return windows

    whole = np.mean([_shifted(rows[j], int(shift[j])) for j in np.flatnonzero(followed)], axis=0)
    bell = np.hanning(int(SMOOTH_S * GRID_HZ) + 1)
    whole = np.convolve(whole, bell / bell.sum(), mode="same")
    peaks = np.flatnonzero((whole[1:-1] > whole[:-2]) & (whole[1:-1] >= whole[2:])) + 1
    if not len(peaks):
        return windows
    p = int(peaks[whole[peaks] >= FIRST_SHARE * whole[peaks].max()].max())
    near = peaks[(peaks <= p) & (peaks >= p - int(SMOOTH_S * GRID_HZ))]  # this close it is one arrival: its strongest part
    p = int(near[np.argmax(whole[near])])
    direct = float(grid[p]) + _parabolic(*map(float, whole[p - 1 : p + 2])) / GRID_HZ
    out = list(windows)
    for j in np.flatnonzero(followed):
        t, _, score = windows[idx[j]]
        out[idx[j]] = (t, offset + t * drift + direct + float(shift[j]) / GRID_HZ, score)
    return out
