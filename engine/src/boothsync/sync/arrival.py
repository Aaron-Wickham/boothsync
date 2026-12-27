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

from boothsync.late import late
from boothsync.sync.correlate import _parabolic, search_curve

resample_poly = late("scipy.signal", "resample_poly")

Window = tuple[float, float, float]  # (rec_t, local offset, score)

GRID_HZ = 64000  # the patterns' own resolution (1/64 ms)
STEP_S = 0.0015  # how far the pattern may move from one check point to the next (30 s: a 50 ppm error, or half a metre)
FLOOR = 4.0  # times the noise: anything lower is not an arrival
ALIKE = 0.5  # two patterns this alike (0..1) are the same room
LATEST = 0.15  # the share of the newest check point in the running pattern (a camera that is moved is followed)
MIN_FOLLOWED = 0.6  # of the check points that heard the music; fewer: they stay as they were
SMOOTH_S = 0.0005  # the whole pattern is smoothed over this: a peak rings either side of itself, 0.3 ms away
FIRST_SHARE = 0.5  # the first arrival is the earliest at least this share of the strongest
CLIP_FIRST_SHARE = 0.35  # in a clip, too short to even out how loud each arrival happens to be (sets #013 and #014, 4 to 30 s)
CLIP_WIN_S = 4.0  # a clip's pattern is the mean of windows this long (all of a shorter one)...
CLIP_STEP_S = 1.0  # ...this far apart
CLIP_REACH_S = 0.05  # the first arrival is looked for this far about the strongest
CLIP_CLEAR = 6.0  # times the noise: a clip whose strongest arrival is lower has none to go by
CLIP_FLOOR = 6.0  # FLOOR, against that quieter noise (4 took noise for an arrival, up to 28 ms off; 8 let echoes win)
CLIP_QUIET_S = 0.02  # no arrival is louder than the direct sound by coming this much later
CLIP_DRIFT_FROM_S = 12.0  # a clip this long shows its clock's drift
CLIP_DRIFTS_PPM = [p for p in range(-100, 101, 5) if p]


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


def _smooth(whole: np.ndarray) -> np.ndarray:
    bell = np.hanning(int(SMOOTH_S * GRID_HZ) + 1)
    return np.convolve(whole, bell / bell.sum(), mode="same")


def _first(whole: np.ndarray, share: float) -> int | None:
    """Where in a pattern (GRID_HZ, a later arrival is lower) the first arrival at least `share` of the strongest is."""
    whole = _smooth(whole)
    peaks = np.flatnonzero((whole[1:-1] > whole[:-2]) & (whole[1:-1] >= whole[2:])) + 1
    if not len(peaks):
        return None
    p = int(peaks[whole[peaks] >= share * whole[peaks].max()].max())
    near = peaks[(peaks <= p) & (peaks >= p - int(SMOOTH_S * GRID_HZ))]  # this close it is one arrival: its strongest part
    return int(near[np.argmax(whole[near])])


def clip_arrival(master: np.ndarray, rec: np.ndarray, sr: int, offset: float, drift: float = 0.0,
                 find_drift: bool = True) -> tuple[float, float] | None:
    """The first arrival in a clip too short for check points to compare (`one_arrival` needs three): (the offset at
    its start, drift as a ratio), looked for within CLIP_REACH_S of `offset`. The whole clip makes one pattern. From
    CLIP_DRIFT_FROM_S on, a clock that is off smears that pattern, so the drift that leaves it clearest is found too
    (`find_drift`). None when nothing in the clip stands clear of the noise, or the music doesn't cover it."""
    length = len(rec) / sr
    win = min(CLIP_WIN_S, length)
    half = int(round(CLIP_REACH_S * GRID_HZ))
    grid = np.arange(-half, half + 1) / GRID_HZ
    at, rows = [], []
    for t in np.arange(win / 2, length - win / 2 + 1e-6, CLIP_STEP_S):
        line = offset + t * drift
        curve = search_curve(master, rec, sr, float(t), line, win, CLIP_REACH_S, drift)
        if curve is None or curve[1] <= 0:
            continue
        search, sigma, first = curve
        up = resample_poly(search / sigma, 4, 1)
        at.append(float(t))
        rows.append(np.interp(grid, (first + np.arange(len(up)) / 4) / sr - line, up, left=0.0, right=0.0))
    if not rows:
        return None
    mid = float(np.mean(at))

    def pattern(more: float) -> np.ndarray:
        return np.mean([_shifted(r, int(round((t - mid) * more * GRID_HZ))) for t, r in zip(at, rows)], axis=0)

    more, whole = 0.0, pattern(0.0)
    if find_drift and at[-1] - at[0] >= CLIP_DRIFT_FROM_S:
        for ppm in CLIP_DRIFTS_PPM:
            other = pattern(ppm * 1e-6)
            if _smooth(other).max() > _smooth(whole).max():
                more, whole = ppm * 1e-6, other
    clear = _smooth(whole)
    noise = 1.4826 * float(np.median(np.abs(clear - np.median(clear))))
    if clear.max() < CLIP_CLEAR * noise:
        return None
    floor = FLOOR
    # behind the strongest arrival the room's echoes fill the pattern; well before it there is only noise
    quiet = clear[int(np.argmax(clear)) + int(CLIP_QUIET_S * GRID_HZ) :]
    if len(quiet) > CLIP_QUIET_S * GRID_HZ:
        noise, floor = 1.4826 * float(np.median(np.abs(quiet - np.median(quiet)))), CLIP_FLOOR
    p = _first(whole, min(1.0, max(CLIP_FIRST_SHARE, floor * noise / float(clear.max()))))
    if p is None:
        return None
    direct = offset + float(grid[p]) + _parabolic(*map(float, clear[p - 1 : p + 2])) / GRID_HZ
    return direct - mid * more, drift + more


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
    p = _first(whole, FIRST_SHARE)
    if p is None:
        return windows
    direct = float(grid[p]) + _parabolic(*map(float, _smooth(whole)[p - 1 : p + 2])) / GRID_HZ
    out = list(windows)
    for j in np.flatnonzero(followed):
        t, _, score = windows[idx[j]]
        out[idx[j]] = (t, offset + t * drift + direct + float(shift[j]) / GRID_HZ, score)
    return out
