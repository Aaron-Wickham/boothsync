"""Effect placement: events on an edit's shots (pure).

`place_effects(shots, effective analysis, bar features, effect settings)` returns the same shots
with `effects` filled in; camera, edges, lock and flags are never touched, so effects can be
re-placed on every read and follow the song map at once. The engine stores events, the UI
evaluates their shapes (ui/src/lib/effects.ts).

- motion: every shot with a camera gets one event spanning the shot. Shots alternate in / out
  (in = 1 -> 1 + z, out = 1 + z -> 1), so both sides of a cut sit at about the same scale. The
  direction is anchored to the effect drops (`directions`): the shot starting at a drop is out (it
  pulls back under the Flash) and the shot before it is in. z = intensity / 100 * 0.12 * the factor of
  the part holding the shot's midpoint.
- flash: starts exactly at a drop that would force a cut (visible, timed, on the downbeat) and lasts
  max(0.5 beat, 0.12 s), clipped to the shot holding the drop.

A kind's setting comes from the part containing its anchor (`setting_at`).
"""
from __future__ import annotations

import hashlib

import numpy as np

from setcut.analysis.effective import EffectiveAnalysis, EffectiveDrop, _containing
from setcut.analysis.features import BarFeatures
from setcut.edit.models import Shot, ShotEffect
from setcut.project.models import EffectKind, EffectSetting, EffectSettings

_EPS = 1e-6
FLASH_BEATS, FLASH_MIN_S = 0.5, 0.12
MOTION_MAX = 0.12  # zoom at intensity 100 on a drop part
PART_FACTOR = {"drop": 1.0, "build": 0.85, "groove": 0.6, "mix": 0.5, "calm": 0.4}
OUTSIDE_FACTOR = 0.5  # a shot whose midpoint is in no part


def setting_at(fx: EffectSettings, a: EffectiveAnalysis, kind: EffectKind, t: float) -> EffectSetting:
    """The part override for the part containing `t`, else the project setting."""
    part = next((p for p in a.parts if p.start - _EPS <= t < p.end - _EPS), None)
    if part is not None:
        for o in reversed(fx.parts):  # the last override of a part wins
            if kind in o.effects and _containing(a.parts, o.t) is part:
                return o.effects[kind]
    return getattr(fx, kind)


def _active(s: EffectSetting) -> bool:
    return s.on and s.intensity > 0


def effect_drops(a: EffectiveAnalysis) -> list[EffectiveDrop]:
    """The drops that force a cut (and so get effects), in time order."""
    return sorted((d for d in a.drops if d.visible and d.timed and not d.off_downbeat), key=lambda d: d.t)


class _Placer:
    def __init__(self, shots: list[Shot], a: EffectiveAnalysis, fx: EffectSettings):
        self.a, self.fx = a, fx
        self.out = [s.model_copy(update={"effects": []}, deep=True) for s in shots]
        self.starts = np.array([s.start for s in shots])
        self.ends = np.array([s.end for s in shots])
        self.bt = np.array([b.t for b in a.grid.beats])
        self.drops = effect_drops(a)

    def period(self, t: float) -> float:
        bt = self.bt
        if len(bt) < 2:
            return 0.5
        i = int(np.clip(np.searchsorted(bt, t), 1, len(bt) - 1))
        return float(bt[i] - bt[i - 1])

    def shot_at(self, t: float) -> int | None:
        i = int(np.searchsorted(self.starts, t + _EPS, "right")) - 1
        return i if i >= 0 and t < self.ends[i] - _EPS else None

    def add(self, i: int, kind: EffectKind, start: float, end: float, s: EffectSetting, amount: float | None = None, **kw) -> None:
        """One event on shot `i`, clipped to it (and to >= 0)."""
        start, end = max(start, self.starts[i], 0.0), min(end, self.ends[i])
        if end > start:
            self.out[i].effects.append(ShotEffect(kind=kind, start=float(start), end=float(end),
                                                  amount=s.intensity / 100 if amount is None else amount, **kw))

    def directions(self) -> list[bool]:
        """True = zoom out, per shot index (camera-less shots take a slot too).

        Anchors A1..Ak are the shots starting at an effect drop; each is out and the one before it in.
        Before A1 and after Ak the parity counts from the nearest anchor. Between Ak and Ak+1 it
        counts forward from Ak up to a seam and back from Ak+1 after it; the seam is the first shot
        starting at or after the start of the part before Ak+1's own drop part (the build), clamped to the shot before Ak+1, or after the
        midpoint of the two anchors when that part starts at or before Ak. No effect drops: even = in."""
        n = len(self.starts)
        anchors: list[tuple[int, float]] = []  # (shot index, drop t)
        for d in self.drops:
            i = self.shot_at(d.t)
            if i is not None and abs(self.starts[i] - d.t) <= 1e-3 and (not anchors or anchors[-1][0] != i):
                anchors.append((i, d.t))
        if not anchors:
            return [i % 2 == 1 for i in range(n)]
        out = [False] * n
        first, last = anchors[0][0], anchors[-1][0]
        for i in range(first):
            out[i] = (first - i) % 2 == 0
        for i in range(last, n):
            out[i] = (i - last) % 2 == 0
        for (a, _), (b, tb) in zip(anchors[:-1], anchors[1:]):
            own = next((p for p in self.a.parts if p.start - _EPS <= tb < p.end - _EPS), None)
            before = (min(tb, own.start) if own is not None else tb) - 1e-3  # a beat-unsure drop sits inside its own part
            part = next((p for p in self.a.parts if p.start - _EPS <= before < p.end - _EPS), None)
            if part is not None and part.start > self.starts[a] + _EPS:
                seam_t = part.start
            else:
                seam_t = (self.starts[a] + self.starts[b]) / 2
            seam = min(max(int(np.searchsorted(self.starts, seam_t - _EPS, "left")), a + 1), b)
            if b - 1 >= a + 1:
                seam = min(seam, b - 1)  # the shot just before a drop always counts back from it: in
            for i in range(a, seam):
                out[i] = (i - a) % 2 == 0
            for i in range(seam, b + 1):
                out[i] = (b - i) % 2 == 0
        return out

    def motion(self) -> None:
        dirs = self.directions()
        for i, shot in enumerate(self.out):
            if shot.camera_id is None:
                continue
            mid = (shot.start + shot.end) / 2
            ms = setting_at(self.fx, self.a, "motion", mid)
            if not _active(ms):
                continue
            part = next((p for p in self.a.parts if p.start - _EPS <= mid < p.end - _EPS), None)
            f = PART_FACTOR.get(part.kind, OUTSIDE_FACTOR) if part is not None else OUTSIDE_FACTOR
            z = ms.intensity / 100 * MOTION_MAX * f
            zoom_in = not dirs[i]
            self.add(i, "motion", shot.start, shot.end, ms, amount=z, scale_from=1.0 if zoom_in else 1 + z,
                     scale_to=1 + z if zoom_in else 1.0)

    def flash(self) -> None:
        for d in self.drops:
            i = self.shot_at(d.t)
            fs = setting_at(self.fx, self.a, "flash", d.t)
            if i is not None and _active(fs):
                b = self.period(d.t)
                self.add(i, "flash", d.t, d.t + max(FLASH_BEATS * b, FLASH_MIN_S), fs,
                         decay_s=max(FLASH_BEATS * b, FLASH_MIN_S))


def place_effects(shots: list[Shot], a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings) -> list[Shot]:
    p = _Placer(shots, a, fx)
    if p.out:
        p.motion()
        if len(p.bt):
            p.flash()
        for s in p.out:
            s.effects.sort(key=lambda e: (e.start, e.kind))
    return p.out


def effects_hash(a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings, shots: list[Shot]) -> str:
    """sha256 over everything placement reads: drops, parts and grid, kick features, settings and, per shot, its edges and whether it has a camera."""
    h = hashlib.sha256()
    h.update(b"effects-v4|")  # v4: drop-anchored direction, camera-less shots hashed (v3: Motion replaces four effects), so edits placed before it re-place on next view

    def feed(x) -> None:
        h.update(np.ascontiguousarray(x, dtype=np.float64).tobytes())
        h.update(b"|")

    feed([d.t for d in effect_drops(a)])
    for p in a.parts:
        h.update(f"{p.kind}:{p.start!r}:{p.end!r};".encode())
    feed([x for b in a.grid.beats for x in (b.t, b.confidence)])
    feed([x for span in a.grid.unsure for x in span])
    feed(a.kick_cuts if a.kick_cuts is not None else [])
    feed([x for b in bars for x in (b.start, b.end, b.kick)])
    h.update(fx.model_dump_json().encode())
    feed([x for s in shots for x in (s.start, s.end, s.camera_id is None)])
    return h.hexdigest()
