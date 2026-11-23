"""The crowd riding the music: its level under the music follows the set's map, as a few Level keys an
editor can move in Premiere.

- quiet sections (intro, breakdown, outro) lift the crowd LIFT_DB: it is heard where the music thins;
- dense sections (drops, grooves, hooks, verses, a mix) settle it DENSE_DB under, so it never muddies them;
- each shown drop swells it from SWELL_LEAD_S before up to SWELL_DB on the hit, then it settles over
  SETTLE_S to the drop's own level;
- between two songs it lifts GAP_DB for a few seconds (the mix is where a crowd is heard most).

The ride is a list of (master seconds, dB) points; between points the level runs straight in linear
gain, as Premiere draws it between two keys, so the export's keys and "Hear it" give the same level.
Outside the music the ride is 0 dB (the room sound has its own fades).
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

LIFT_DB = 4.0
DENSE_DB = -3.0
BUILD_DB = 0.0
SWELL_DB = 5.0
GAP_DB = 3.0
RAMP_S = 1.0  # a section change slides the level over this long
SWELL_LEAD_S = 8.0
SETTLE_S = 2.0
GAP_S = 4.0  # either side of a song change

KIND_DB = {"intro": LIFT_DB, "breakdown": LIFT_DB, "outro": LIFT_DB, "build": BUILD_DB,
           "drop": DENSE_DB, "groove": DENSE_DB, "hook": DENSE_DB, "verse": DENSE_DB, "mix": DENSE_DB}


@dataclass(frozen=True)
class Ride:
    points: tuple[tuple[float, float], ...]  # (master seconds, dB), times rising

    def gain(self, t):
        """Linear gain at `t` (a number or an array): straight between points in linear gain, held
        before the first and after the last; 1 with no points."""
        if not self.points:
            return 1.0 if np.isscalar(t) else np.ones_like(np.asarray(t, dtype=float))
        ts = np.array([p[0] for p in self.points])
        gs = 10 ** (np.array([p[1] for p in self.points]) / 20)
        out = np.interp(t, ts, gs)
        return float(out) if np.isscalar(t) else out

    def times(self, t0: float, t1: float) -> list[float]:
        """The points' times inside [t0, t1]: where Level keys go."""
        return [t for t, _ in self.points if t0 <= t <= t1]


def _level_at(parts, t: float) -> float:
    for p in parts:
        if p.start <= t < p.end:
            return KIND_DB.get(p.kind, 0.0)
    return 0.0


def crowd_ride(a) -> Ride:
    """The ride over the music of an analysis (`EffectiveAnalysis`)."""
    m0, m1 = a.music_span
    parts = sorted((p for p in a.parts if p.end > m0 and p.start < m1), key=lambda p: p.start)
    pts: list[tuple[float, float]] = [(m0, _level_at(parts, m0))]
    for prev, p in zip(parts, parts[1:]):
        before, after = KIND_DB.get(prev.kind, 0.0), KIND_DB.get(p.kind, 0.0)
        if abs(before - after) > 1e-9:
            pts += [(p.start, before), (min(p.start + RAMP_S, p.end), after)]
    pts.append((m1, _level_at(parts, m1 - 1e-6)))

    def carve(lo: float, hi: float, inner: list[tuple[float, float]]) -> None:
        nonlocal pts
        edge = [(lo, _at(pts, lo)), *inner, (hi, _at(pts, hi))]
        pts = sorted([x for x in pts if not lo <= x[0] <= hi] + edge)

    taken: list[tuple[float, float]] = []
    for d in sorted(x.t for x in a.drops if x.visible):
        lo, hi = max(m0, d - SWELL_LEAD_S), min(m1, d + SETTLE_S)
        if hi <= lo or d <= m0 or d >= m1 or any(lo < b and hi > a_ for a_, b in taken):
            continue
        carve(lo, hi, [(d, SWELL_DB)])
        taken.append((lo, hi))
    songs = sorted(a.songs, key=lambda s: s.start)
    for s in songs[1:]:
        b = s.start
        lo, hi = max(m0, b - GAP_S), min(m1, b + GAP_S)
        if hi - lo < 2 * RAMP_S or any(lo < y and hi > x for x, y in taken):
            continue
        carve(lo, hi, [(b - GAP_S / 4, GAP_DB), (b + GAP_S / 4, GAP_DB)])
        taken.append((lo, hi))
    # one point per time, and none that repeats the level either side of it
    clean: list[tuple[float, float]] = []
    for t, db in pts:
        if clean and abs(t - clean[-1][0]) < 1e-6:
            clean[-1] = (t, db)
        else:
            clean.append((round(t, 6), round(db, 3)))
    thin = [p for i, p in enumerate(clean)
            if i in (0, len(clean) - 1) or not (abs(clean[i - 1][1] - p[1]) < 1e-9 and abs(clean[i + 1][1] - p[1]) < 1e-9)]
    return Ride(tuple(thin))


def _at(pts: list[tuple[float, float]], t: float) -> float:
    """The dB of the polyline `pts` at `t` (straight in linear gain, as Ride.gain)."""
    r = Ride(tuple(sorted(pts)))
    return float(20 * np.log10(max(r.gain(t), 1e-9)))
