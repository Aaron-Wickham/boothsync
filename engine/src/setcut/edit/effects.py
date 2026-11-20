"""Effect placement: events on an edit's shots (pure).

`place_effects(shots, effective analysis, bar features, effect settings, camera zoom)` returns the
same shots with `effects` filled in (and `zoom_dir` on locked cuts and cuts with their own Motion);
camera, edges, lock and flags are never touched, so effects can be re-placed on every read and
follow the song map at once. The engine stores events, the UI evaluates their shapes
(ui/src/lib/effects.ts), linearly, as Premiere's two Scale keys per event run.

- motion: every shot with a camera gets one event spanning the shot. Shots alternate in / out
  (in = 1 -> 1 + z, out = 1 + z -> 1), so both sides of a cut sit at about the same scale. The
  direction is anchored to the effect drops (`directions`): the shot starting at a drop (within
  DROP_SNAP, about a frame) is out (it pulls back on the drop) and the shot before it is in. A drop
  that lands inside a cut splits that cut's Motion at the drop: the part before keeps the cut's own
  direction and strength, the part from the drop pulls back with the drop's strength; the cut counts
  as the drop's anchor, so the cuts on either side alternate around it.
  z = intensity / 100 * 0.12 * the factor of the part holding the event (its midpoint; from a drop,
  a moment past the drop) * the camera's zoom (Full 1, Half 0.5, Off 0: no Motion on its cuts).
- a locked cut, or one with its own Motion, keeps the direction it was placed with (`zoom_dir`), so a
  re-roll of the cuts around it never flips it.

A shot's Motion comes from the most specific level that has one (`motion_at`): the cut's own, the
section's, the part kind's, the song's, the whole set's. Every level is scaled by the part factor, so a
preset (Low / Medium / High) means the same zoom wherever it is set. On/off comes from the same level as
the strength.
"""
from __future__ import annotations

import hashlib
from collections.abc import Mapping
from typing import Literal

import numpy as np

from setcut.analysis.effective import EffectiveAnalysis, EffectiveDrop, _containing
from setcut.analysis.features import BarFeatures
from setcut.edit.models import Shot, ShotEffect
from setcut.project.models import EffectKind, EffectSetting, EffectSettings

_EPS = 1e-6
DROP_SNAP = 0.04  # a drop within this of a cut's start (about a frame) anchors that cut
MOTION_MAX = 0.12  # zoom at intensity 100 on a drop part
PART_FACTOR = {"drop": 1.0, "build": 0.85, "hook": 0.75, "verse": 0.6, "groove": 0.6, "mix": 0.5,
               "intro": 0.45, "breakdown": 0.4, "outro": 0.4}
OUTSIDE_FACTOR = 0.5  # a shot whose midpoint is in no part


MotionLevel = Literal["cut", "section", "kind", "song", "set"]


def _part_override(fx: EffectSettings, a: EffectiveAnalysis, kind: EffectKind, part) -> EffectSetting | None:
    for o in reversed(fx.parts):  # the last override of a part wins
        if kind in o.effects and _containing(a.parts, o.t) is part:
            return o.effects[kind]
    return None


def setting_at(fx: EffectSettings, a: EffectiveAnalysis, kind: EffectKind, t: float) -> EffectSetting:
    """The part override for the part containing `t`, else the project setting."""
    part = _containing(a.parts, t)
    o = _part_override(fx, a, kind, part) if part is not None else None
    return o if o is not None else getattr(fx, kind)


def motion_at(shot: Shot, fx: EffectSettings, a: EffectiveAnalysis, at: float | None = None) -> tuple[EffectSetting, float, MotionLevel]:
    """The Motion setting for `shot` (at `at`, by default its midpoint), the factor its strength is
    scaled by and the level it came from. Every level takes the factor of the part holding that point
    (OUTSIDE_FACTOR outside every part), so a preset is the same zoom at every level."""
    mid = (shot.start + shot.end) / 2 if at is None else at
    part = _containing(a.parts, mid)
    f = PART_FACTOR.get(part.kind, OUTSIDE_FACTOR) if part is not None else OUTSIDE_FACTOR
    if shot.motion is not None:
        return shot.motion, f, "cut"
    if part is not None:
        o = _part_override(fx, a, "motion", part)
        if o is not None:
            return o, f, "section"
        if part.kind in fx.kinds:
            return fx.kinds[part.kind], f, "kind"
    if fx.songs:
        song = _containing(a.songs, mid)
        if song is not None:
            for o in reversed(fx.songs):  # the last setting of a song wins
                if _containing(a.songs, o.t) is song:
                    return o.motion, f, "song"
    return fx.motion, f, "set"


def _active(s: EffectSetting) -> bool:
    return s.on and s.intensity > 0


def effect_drops(a: EffectiveAnalysis) -> list[EffectiveDrop]:
    """The drops that force a cut (and so get effects), in time order."""
    return sorted((d for d in a.drops if d.visible and d.timed and not d.off_downbeat), key=lambda d: d.t)


def _placed_dir(shot: Shot) -> Literal["in", "out"] | None:
    """The direction of the shot's (first) Motion event as it was placed, if it has one."""
    ms = sorted((e for e in shot.effects if e.kind == "motion"), key=lambda e: e.start)
    if not ms or ms[0].scale_from is None or ms[0].scale_to is None or ms[0].scale_from == ms[0].scale_to:
        return None
    return "in" if ms[0].scale_to > ms[0].scale_from else "out"


def _pinned(shot: Shot) -> bool:
    """A cut that keeps its zoom direction: locked, or with its own Motion."""
    return shot.locked or shot.motion is not None


class _Placer:
    def __init__(self, shots: list[Shot], a: EffectiveAnalysis, fx: EffectSettings, cams: Mapping[str, float]):
        self.a, self.fx, self.cams = a, fx, cams
        self.src = shots
        self.out = [s.model_copy(update={"effects": []}, deep=True) for s in shots]
        self.starts = np.array([s.start for s in shots])
        self.ends = np.array([s.end for s in shots])
        self.drops = effect_drops(a)
        self.inner: dict[int, list[float]] = {}  # shot index -> the drops inside it (past its start)
        self.anchors = self._anchors()

    def _anchors(self) -> list[tuple[int, float]]:
        """(shot index, drop t) per effect drop: the shot starting within DROP_SNAP of it, else the shot
        holding it (the drop is then inside that shot: `inner`). One anchor per shot."""
        out: list[tuple[int, float]] = []
        n = len(self.starts)
        for d in self.drops:
            i = self.shot_at(d.t)
            if i is None:
                continue
            if i + 1 < n and self.starts[i + 1] - d.t <= DROP_SNAP:
                i, snapped = i + 1, True
            else:
                snapped = d.t - self.starts[i] <= DROP_SNAP
            if not snapped:
                self.inner.setdefault(i, []).append(float(d.t))
            if not out or out[-1][0] != i:
                out.append((i, float(d.t)))
        return out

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

        Anchors A1..Ak are the shots starting at an effect drop, or holding one (`_anchors`); each is out
        and the one before it in.
        Before A1 and after Ak the parity counts from the nearest anchor. Between Ak and Ak+1 it
        counts forward from Ak up to a seam and back from Ak+1 after it; the seam is the first shot
        starting at or after the start of the part before Ak+1's own drop part (the build), clamped to the shot before Ak+1, or after the
        midpoint of the two anchors when that part starts at or before Ak. No effect drops: even = in."""
        n = len(self.starts)
        anchors = self.anchors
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
            computed: Literal["in", "out"] = "out" if dirs[i] else "in"
            if _pinned(shot):  # keeps the direction it had: stored, else as it was placed, else now
                shot.zoom_dir = self.src[i].zoom_dir or _placed_dir(self.src[i]) or computed
            else:
                shot.zoom_dir = None
            if shot.camera_id is None:
                continue
            cam = self.cams.get(shot.camera_id, 1.0)
            if cam <= 0:
                continue
            edges = [shot.start, *sorted(self.inner.get(i, [])), shot.end]
            for j, (t0, t1) in enumerate(zip(edges, edges[1:])):
                # the cut's own stretch: its midpoint (all of it when no drop is inside); from a drop: just past the drop
                at = (t0 + t1) / 2 if j == 0 else t0 + min(1.0, (t1 - t0) / 2)
                ms, f, _ = motion_at(shot, self.fx, self.a, at=None if len(edges) == 2 else at)
                if not _active(ms):
                    continue
                z = ms.intensity / 100 * MOTION_MAX * f * cam
                zoom_in = j == 0 and (shot.zoom_dir or computed) == "in"
                self.add(i, "motion", t0, t1, ms, amount=z, scale_from=1.0 if zoom_in else 1 + z,
                         scale_to=1 + z if zoom_in else 1.0)


def place_effects(shots: list[Shot], a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings,
                  cams: Mapping[str, float] | None = None) -> list[Shot]:
    """`cams`: each camera's zoom multiplier (project.models.camera_zoom); a camera not in it takes 1."""
    p = _Placer(shots, a, fx, cams or {})
    if p.out:
        p.motion()
        for s in p.out:
            s.effects.sort(key=lambda e: (e.start, e.kind))
    return p.out


def effects_hash(a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings, shots: list[Shot],
                 cams: Mapping[str, float] | None = None) -> str:
    """sha256 over everything placement reads: drops, parts, song bounds and grid, kick features, settings, each
    camera's zoom and, per shot, its edges, whether it has a camera, its own Motion (none, or on and strength),
    its lock and kept direction. Taken over the shots as placed (the kept direction is set by placement)."""
    h = hashlib.sha256()
    # v6: linear Motion, presets scaled at every level, camera zoom, drops inside cuts, kept directions
    # (v5: Flash removed; v4: drop-anchored direction; v3: Motion replaces four effects), so edits placed before it re-place on next view
    h.update(b"effects-v6|")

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
    h.update(b"".join(f"{x.start!r}:{x.end!r};".encode() for x in a.songs))
    feed([x for s in shots for x in (s.start, s.end, s.camera_id is None,
                                     -1 if s.motion is None else s.motion.on, -1 if s.motion is None else s.motion.intensity,
                                     s.locked, {"in": 1, "out": 2}.get(s.zoom_dir or "", 0))])
    h.update(b"".join(f"{k}:{v!r};".encode() for k, v in sorted((cams or {}).items())))
    return h.hexdigest()
