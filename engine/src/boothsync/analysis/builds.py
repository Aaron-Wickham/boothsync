"""What leads into a drop and how big it lands: the build before it and the drop's intensity.

Read from the stored per-bar features (boothsync.analysis.features), so it works for every drop the
user sees -- found, promoted, added or brought by a track's own file -- and changes nothing stored.

Build (`build_at`): the bars before a drop, looked at for four things a producer or a DJ does to
lead into it:
- roll: the drums' mid band (snares, claps) hitting faster -- the most hits a beat in the last
  ROLL_LATE bars against the usual rate in the ROLL_EARLY bars before them, in doublings (8ths to
  16ths = 1), 0-1
- sweep: the "other" stem's brightness (`tilt`, its 2-5 kHz band against the whole stem) moving one
  way bar after bar over the last SWEEP_BARS bars: a high-pass sweep or a low-pass opening. dB a
  bar times how straight the line is (r squared), SWEEP_FULL_DB = 1
- riser: the stored riser (noise sweeps), the most in the last 8 bars
- gap: the bar before the drop falls quiet (the mix GAP_FULL_DB under the drop's level = 1): the
  breath before it
`strength` weighs them (BUILD_WEIGHTS). The build starts where its first sign does (a roll's rate
rising and staying up, the riser or the sweep running into the drop), BUILD_MIN_BARS to
BUILD_MAX_BARS bars before the drop; with none, `bars` is None and the parts keep their rule (the
absence before the drop, 8 to 16 bars: structure.parts).
Without the 4.1 features (snare, tilt, loud_db) roll, sweep and gap are 0 and only the riser counts.

Intensity (`intensity_at`), 0-1, for ordering drops (zooms, best clips): how loud the drop plays
against the set's loud level (post), how much low end it brings back (low gain), how it was built
(build strength, and the build's length), and -- when a room camera heard it -- how the crowd
answered (boothsync.analysis.crowd). Weights in INTENSITY_WEIGHTS; a part without a reading is left out
and the rest are re-weighted.
"""
from __future__ import annotations

import numpy as np
from pydantic import BaseModel

from boothsync.analysis.features import BarFeatures

ROLL_LATE = 4
ROLL_EARLY = 8
SWEEP_BARS = 6
SWEEP_FULL_DB = 2.0  # dB a bar of steady brightness change
GAP_FULL_DB = 9.0
GAP_MIN_DB = 3.0
BUILD_MIN_BARS = 4
BUILD_MAX_BARS = 16
ROLL_START = 1.5  # a roll starts where the hit rate first reaches this much of the usual rate ...
SIGN_MIN = 0.3  # ... and a build is detected when one of its signs is at least this strong
BUILD_WEIGHTS = {"roll": 0.35, "sweep": 0.25, "riser": 0.2, "gap": 0.2}
POST_RANGE_DB = 6.0  # a drop this far under the set's loud level (p95 of the bars) reads 0
LOW_FULL_DB = 18.0  # the low band back up this much = 1
LENGTH_FULL_BARS = 16
INTENSITY_WEIGHTS = {"post": 0.3, "low_gain": 0.3, "build": 0.2, "length": 0.1, "crowd": 0.25}


class BuildInfo(BaseModel):
    start: float | None = None  # where the build starts (master s), None: none detected
    bars: int | None = None
    roll: float = 0.0
    sweep: float = 0.0
    riser: float = 0.0
    gap: float = 0.0
    strength: float = 0.0


class Intensity(BaseModel):
    value: float
    post: float | None = None
    low_gain: float | None = None
    build: float | None = None
    length: float | None = None
    crowd: float | None = None


def bar_index(features: list[BarFeatures], t: float) -> int:
    """The feature bar a time belongs to: the nearer bar line (as structure.parts reads a drop)."""
    starts = np.array([f.start for f in features])
    i = int(np.clip(np.searchsorted(starts, t + 1e-6) - 1, 0, len(features) - 1))
    if t > features[i].start + 1e-6 and i + 1 < len(features) and features[i + 1].start - t < t - features[i].start:
        i += 1
    return i


def _col(features: list[BarFeatures], k: str) -> np.ndarray | None:
    v = [getattr(f, k) for f in features]
    return None if any(x is None for x in v) else np.array(v, dtype=float)


def _roll(snare: np.ndarray, i: int) -> tuple[float, int | None]:
    """(roll strength 0-1, bar index where the faster hitting starts)."""
    early = snare[max(0, i - ROLL_LATE - ROLL_EARLY): max(0, i - ROLL_LATE)]
    late = snare[max(0, i - ROLL_LATE): i]
    if len(late) == 0 or len(early) < 2:
        return 0.0, None
    usual = max(0.5, float(np.median(early)))
    top = float(late.max())
    strength = float(np.clip(np.log2(max(top, 1e-6) / usual), 0.0, 1.0))
    start = None
    if strength >= SIGN_MIN:
        j = i - 1
        while j - 1 >= max(0, i - BUILD_MAX_BARS) and snare[j - 1] >= ROLL_START * usual:
            j -= 1
        k = int(np.argmax(late)) + i - len(late)  # the run up to the fastest bar
        start = min(j, k) if snare[min(j, k)] >= ROLL_START * usual else k
    return strength, start


def _sweep(tilt: np.ndarray, i: int) -> tuple[float, int | None]:
    y = tilt[max(0, i - SWEEP_BARS): i]
    if len(y) < 3:
        return 0.0, None
    x = np.arange(len(y), dtype=float)
    slope, icpt = np.polyfit(x, y, 1)
    res = y - (slope * x + icpt)
    ss = float(np.sum((y - y.mean()) ** 2))
    r2 = 1.0 - float(np.sum(res ** 2)) / ss if ss > 1e-9 else 0.0
    strength = float(np.clip(abs(slope) * max(0.0, r2) / SWEEP_FULL_DB, 0.0, 1.0))
    return strength, (i - len(y) if strength >= SIGN_MIN else None)


def build_at(features: list[BarFeatures], i: int, levels: "SetLevels | None" = None) -> BuildInfo:
    """The build into the drop at feature bar `i` (module docstring). `levels`: the set's columns,
    worked out once for many drops."""
    n = len(features)
    if not n or i <= 0 or i >= n:
        return BuildInfo()
    cols = levels or SetLevels(features)
    riser_col = cols.riser
    pre = riser_col[max(0, i - 8): i]
    riser = float(pre.max()) if len(pre) else 0.0
    starts: list[int] = []
    if riser >= SIGN_MIN:  # the riser running into the drop
        j = i - 1
        while j - 1 >= max(0, i - BUILD_MAX_BARS) and riser_col[j - 1] > 0.05:
            j -= 1
        starts.append(min(j, i - 1 - int(np.argmax(pre[::-1]))))
    roll = sweep = gap = 0.0
    snare, tilt, loud = cols.snare, cols.tilt, cols.loud
    if snare is not None:
        roll, s = _roll(snare, i)
        if s is not None:
            starts.append(s)
    if tilt is not None:
        sweep, s = _sweep(tilt, i)
        if s is not None:
            starts.append(s)
    if loud is not None:
        after = float(loud[i: i + 4].mean())
        gap = float(np.clip((after - loud[i - 1] - GAP_MIN_DB) / (GAP_FULL_DB - GAP_MIN_DB), 0.0, 1.0))
    strength = (BUILD_WEIGHTS["roll"] * roll + BUILD_WEIGHTS["sweep"] * sweep
                + BUILD_WEIGHTS["riser"] * min(1.0, riser) + BUILD_WEIGHTS["gap"] * gap)
    bars = start = None
    if starts:
        bars = int(np.clip(i - min(starts), BUILD_MIN_BARS, BUILD_MAX_BARS))
        bars = min(bars, i)
        start = features[i - bars].start
    return BuildInfo(start=start, bars=bars, roll=round(roll, 3), sweep=round(sweep, 3), riser=round(min(1.0, riser), 3),
                     gap=round(gap, 3), strength=round(float(strength), 3))


class SetLevels:
    """The set's per-bar columns and its own loud level (p95 of the bars' loudness), worked out once
    per analysis for all its drops."""

    def __init__(self, features: list[BarFeatures]):
        self.riser = np.array([f.riser for f in features], dtype=float)
        self.loudness = np.array([f.loudness for f in features], dtype=float)
        self.low = np.array([f.low for f in features], dtype=float)
        self.other = np.array([f.other for f in features], dtype=float)
        self.snare, self.tilt = _col(features, "snare"), _col(features, "tilt")
        self.loud, self.low_db = _col(features, "loud_db"), _col(features, "low_db")
        self.loud_ref = float(np.percentile(self.loud, 95)) if self.loud is not None and len(self.loud) else None


def intensity_at(features: list[BarFeatures], i: int, build: BuildInfo, absence_bars: int,
                 levels: SetLevels | None = None, crowd: float | None = None) -> Intensity:
    """How big the drop at feature bar `i` lands, 0-1 (module docstring)."""
    n = len(features)
    if not n or i >= n:
        return Intensity(value=0.0)
    levels = levels or SetLevels(features)
    loud, low_db = levels.loud, levels.low_db
    after = slice(i, min(n, i + 4))
    before = slice(max(0, i - 4), i)
    parts: dict[str, float] = {}
    if loud is not None and levels.loud_ref is not None:
        parts["post"] = float(np.clip(1.0 + (loud[after].mean() - levels.loud_ref) / POST_RANGE_DB, 0.0, 1.0))
    else:  # relative levels (0-1 over 20 dB under the music around the bar)
        parts["post"] = float(levels.loudness[after].mean())
    if i > 0:
        if low_db is not None:
            gain = float(low_db[after].mean() - low_db[before].mean())
        else:
            gain = 20.0 * float(levels.low[after].mean() - levels.low[before].mean())
        parts["low_gain"] = float(np.clip(gain / LOW_FULL_DB, 0.0, 1.0))
    parts["build"] = build.strength
    parts["length"] = float(np.clip(max(absence_bars, build.bars or 0) / LENGTH_FULL_BARS, 0.0, 1.0))
    if crowd is not None:
        parts["crowd"] = float(np.clip(crowd, 0.0, 1.0))
    w = sum(INTENSITY_WEIGHTS[k] for k in parts)
    value = sum(INTENSITY_WEIGHTS[k] * v for k, v in parts.items()) / w if w else 0.0
    return Intensity(value=round(float(value), 3), **{k: round(v, 3) for k, v in parts.items()})
