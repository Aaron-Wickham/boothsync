"""Effect placement: events on an edit's shots (pure).

`place_effects(shots, effective analysis, bar features, effect settings, camera zoom)` returns the
same shots with `effects` filled in (and `zoom_dir` on locked cuts and cuts with their own Motion);
camera, edges, lock and flags are never touched, so effects can be re-placed on every read and
follow the song map at once. The engine stores events, the UI evaluates their shapes
(ui/src/lib/effects.ts), linearly, as Premiere's two Scale keys per event run.

- motion: every shot with a camera gets one event spanning the shot: in = 1 -> 1 + z, out = 1 + z -> 1
  (the scale is never under 1). A drop that lands inside a cut splits that cut's Motion at the drop: the
  part before pushes in (the cut's own strength), the part from the drop pulls back from where that left
  off; the cut counts as the drop's anchor. Inside a shot the picture never jumps: every part starts at
  the scale and window the part before ended on (a part after one that ended at 1 pushes in instead), and
  a camera carrying on into its next file ("continue" records, edit/picture.py) moves as one shot.
- how far (z): the zoom's *speed* is what a preset sets, not its total, so a 2-beat shot in a build no
  longer pumps and a 32-beat shot still moves. The preset's amount, zp = intensity / 100 * MOTION_MAX *
  the factor of the part holding the event (its midpoint; from a drop, a moment past the drop) * the
  camera's zoom (Full 1, Half 0.5, Off 0: no Motion on its cuts), is what a shot of REF_BEATS beats
  zooms. A shorter shot zooms at that same speed (z = zp * beats / REF_BEATS); a longer one keeps the
  speed up to LONG_MAX * zp in all and is slower from there. The bars under the event nudge it: z is
  scaled by their energy (kick and loudness) against the part's typical bar, within 1 -/+ ENERGY_SWING,
  so the stronger bars of a section get the stronger moves.
- which way: the shot starting at an effect drop (within DROP_SNAP, about a frame) is out (it pulls
  back on the drop) and the shot before it is in. Every shot of a build pushes in. A shot whose bars
  rise in energy from its first half to its second (by TREND of the part's typical bar) goes in, one
  whose bars fall goes out. Everything else takes turns (`directions`), counted from the drops, so both
  sides of a cut sit at about the same scale.
- no Motion, and no turn in that order: a held still frame, a piece under about a beat (MIN_BEATS), and
  a sliver of a cut split by a hand-over (a piece under SLIVER_BEATS: the cut's camera had no picture
  for a moment, edit/picture.py). A zoom on those is a twitch, and their turn flipped every later cut.
- a locked cut, or one with its own Motion, keeps the direction it was placed with (`zoom_dir`), so a
  re-roll of the cuts around it never flips it.

Motion styles (the effect settings), each an event with `style` and, when it is more than one straight zoom
about the middle, `keys` (time, scale, window centre x / y): `aim_at_dj` zooms toward where the DJ stands in that
recording (`anchors_of`, from the people check: that spot stays put on screen); `pan_wides` turns a wide's
zoom into a slow sideways drift (PAN_SPEED) at a little zoom, away from the drops (and never on a cut with a
drop inside it); `snap_on_drop` starts the
drop's cut SNAP_ZOOM tighter and eases back over half a beat; `beat_pulse` pushes in PULSE on every beat of a
drop, back by half a beat (never at a drop inside a cut: no jump there); `drop_in` "whip" swings the cut before a drop out to one side and the drop's cut in
from the other in WHIP_S, "flash" puts a white flash (FLASH_S, a `flash` event, no scale) on the drop's cut.
The window always stays inside the picture and the scale never goes under 1.

A shot's Motion comes from the most specific level that has one (`motion_at`): the cut's own, the
section's, the part kind's, the song's, the whole set's. Every level is scaled by the part factor, so a
preset (Low / Medium / High) means the same zoom wherever it is set. On/off comes from the same level as
the strength.
"""
from __future__ import annotations

import hashlib
from bisect import bisect_left, bisect_right
from collections.abc import Mapping
from typing import Literal

import numpy as np

from boothsync.analysis.effective import EffectiveAnalysis, EffectiveDrop, _containing
from boothsync.analysis.features import BarFeatures
from boothsync.edit.footage import PRESENT_CONF
from boothsync.edit.models import MotionKey, Shot, ShotEffect
from boothsync.project.models import EffectKind, EffectSetting, EffectSettings

_EPS = 1e-6
DROP_SNAP = 0.04  # a drop within this of a cut's start (about a frame) anchors that cut
MOTION_MAX = 0.12  # zoom at intensity 100 on a drop part
PART_FACTOR = {"drop": 1.0, "build": 0.85, "hook": 0.75, "verse": 0.6, "groove": 0.6, "mix": 0.5,
               "intro": 0.45, "breakdown": 0.4, "outro": 0.4}
OUTSIDE_FACTOR = 0.5  # a shot whose midpoint is in no part
REF_BEATS = 8.0  # a shot this long zooms the preset's amount; shorter ones zoom at the same speed
LONG_MAX = 2.0  # a longer shot keeps that speed up to this many times the preset's amount in all
MIN_BEATS = 0.9  # a piece under about a beat holds still (and takes no turn in the in / out order)
SLIVER_BEATS = 2.0  # so does a piece this short of a cut split by a hand-over
ENERGY_SWING = 0.25  # the bars under an event scale its zoom by their energy, within 1 -/+ this
TREND = 0.15  # energy rising (falling) this much of the part's typical bar across a shot: in (out)
NO_BEAT = 0.5  # s: the beat when the grid has under two beats
_SPLIT = ("handover", "hold")  # the cut kinds of the later pieces of a cut split by edit/picture.py
PAN_ZOOM = 0.06  # a panning wide is zoomed in at least this much (room to move)
PAN_ROOM = 0.8  # ... and moves over at most this share of that room
PAN_SPEED = 0.012  # picture widths per second: slow
SNAP_ZOOM = 0.1  # the snap on a drop's hit: this much tighter, back over half a beat
PULSE = 0.02  # the beat pulse: at most 2 % on each beat of a drop, back by half a beat
WHIP_S = 0.15  # s: the whip into a drop, at the end of the cut before and the start of the drop's
WHIP_ZOOM = 0.25
FLASH_S = 0.25  # s: the white flash on a drop's cut
DJ_Y = 0.4  # where the DJ's centre sits down the picture when the people check did not say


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
    ms = sorted((e for e in shot.effects if e.kind == "motion" and e.style != "flash"), key=lambda e: e.start)
    if not ms or ms[0].scale_from is None or ms[0].scale_to is None or ms[0].scale_from == ms[0].scale_to:
        return None
    return "in" if ms[0].scale_to > ms[0].scale_from else "out"


def _pinned(shot: Shot) -> bool:
    """A cut that keeps its zoom direction: locked, or with its own Motion."""
    return shot.locked or shot.motion is not None


class _Placer:
    def __init__(self, shots: list[Shot], a: EffectiveAnalysis, fx: EffectSettings, cams: Mapping[str, float],
                 bars: list[BarFeatures] = (), dj: Mapping[str, tuple[float, float]] | None = None,
                 roles: Mapping[str, str] | None = None):
        self.a, self.fx, self.cams = a, fx, cams
        self.dj, self.roles = dj or {}, roles or {}
        self.src = shots
        self.out = [s.model_copy(update={"effects": []}, deep=True) for s in shots]
        self.starts = np.array([s.start for s in shots])
        self.ends = np.array([s.end for s in shots])
        self.drops = effect_drops(a)
        self.inner: dict[int, list[float]] = {}  # shot index -> the drops inside it (past its start)
        self.anchors = self._anchors()
        self.beats = [b.t for b in a.grid.beats]
        self.bars = bars
        self.bar_starts = [b.start for b in bars]
        self.energy = np.array([(b.kick + b.loudness) / 2 for b in bars], dtype=float)
        self.cum = np.concatenate(([0.0], np.cumsum(self.energy)))
        self._typical: dict[tuple[float, float] | None, float] = {}
        self.moves = [self._moves(i) for i in range(len(shots))]
        self.pos = np.concatenate(([0], np.cumsum(self.moves))).astype(int)  # the turns taken before shot i

    def period(self, t: float) -> float:
        """Seconds per beat around `t` (over up to 8 beats of the grid)."""
        bt, n = self.beats, len(self.beats)
        if n < 2:
            return NO_BEAT
        hi = min(n - 1, max(bisect_left(bt, t) + 4, 8))
        lo = max(0, hi - 8)
        return (bt[hi] - bt[lo]) / (hi - lo) or NO_BEAT

    def _moves(self, i: int) -> bool:
        """Whether shot `i` can carry Motion and takes a turn in the in / out order: not a held frame, a
        piece under about a beat, or a sliver of a cut split by a hand-over."""
        s = self.src[i]
        if s.hold is not None or "held_frame" in s.flags:
            return False
        beats = (s.end - s.start) / self.period((s.start + s.end) / 2)
        if beats < MIN_BEATS:
            return False
        piece = s.cut in _SPLIT or (i + 1 < len(self.src) and self.src[i + 1].cut in _SPLIT)
        return not (piece and beats < SLIVER_BEATS)

    def _bar_span(self, t0: float, t1: float) -> tuple[int, int]:
        """[i0, i1): the bars under [t0, t1) (at least one when there are bars)."""
        n = len(self.bar_starts)
        if n == 0:
            return 0, 0
        i0 = min(max(bisect_right(self.bar_starts, t0 + _EPS) - 1, 0), n - 1)
        return i0, min(max(bisect_left(self.bar_starts, t1 - _EPS), i0 + 1), n)

    def _mean(self, i0: int, i1: int) -> float:
        return float(self.cum[i1] - self.cum[i0]) / (i1 - i0)

    def typical(self, t: float) -> float:
        """The typical (median) bar energy of the part holding `t`; outside every part, of the whole set."""
        part = _containing(self.a.parts, t)
        key = (part.start, part.end) if part is not None else None
        if key not in self._typical:
            i0, i1 = self._bar_span(*key) if key is not None else (0, len(self.energy))
            self._typical[key] = float(np.median(self.energy[i0:i1])) if i1 > i0 else 0.0
        return self._typical[key]

    def energy_factor(self, t0: float, t1: float, at: float) -> float:
        """How much stronger (weaker) than the part's typical bar the bars under [t0, t1) are, as a
        factor on the zoom within 1 -/+ ENERGY_SWING; 1 without bar features."""
        i0, i1 = self._bar_span(t0, t1)
        ref = self.typical(at) if i1 > i0 else 0.0
        if ref <= _EPS:
            return 1.0
        return min(max(self._mean(i0, i1) / ref, 1 - ENERGY_SWING), 1 + ENERGY_SWING)

    def trend(self, t0: float, t1: float) -> bool | None:
        """True = out (the energy falls across the shot's bars), False = in (it rises), None = neither
        (or the shot is under two bars)."""
        i0, i1 = self._bar_span(t0, t1)
        if i1 - i0 < 2:
            return None
        ref = self.typical((t0 + t1) / 2)
        if ref <= _EPS:
            return None
        h = (i0 + i1) // 2
        d = (self._mean(h, i1) - self._mean(i0, h)) / ref
        return None if abs(d) < TREND else d < 0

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
        """True = zoom out, per shot index.

        Taking turns first. Only shots that move take a turn (`_moves`; camera-less shots take one too):
        the count below is in turns, so a sliver or a held frame between two cuts never flips the cuts
        after it. Anchors A1..Ak are the shots starting at an effect drop, or holding one (`_anchors`);
        each is out and the one before it in.
        Before A1 and after Ak the turns count from the nearest anchor. Between Ak and Ak+1 they
        count forward from Ak up to a seam and back from Ak+1 after it; the seam is the first shot
        starting at or after the start of the part before Ak+1's own drop part (the build), clamped to the shot before Ak+1, or after the
        midpoint of the two anchors when that part starts at or before Ak. No effect drops: even = in.

        Then the music, on every shot but an anchor and the shot before one: a shot in a build pushes in;
        a shot whose bars rise in energy goes in, one whose bars fall goes out (`trend`)."""
        n = len(self.starts)
        anchors, pos = self.anchors, self.pos
        if not anchors:
            out = [int(pos[i]) % 2 == 1 for i in range(n)]
        else:
            out = [False] * n
            first, last = anchors[0][0], anchors[-1][0]
            for i in range(first):
                out[i] = (pos[first] - pos[i]) % 2 == 0
            for i in range(last, n):
                out[i] = (pos[i] - pos[last]) % 2 == 0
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
                    out[i] = (pos[i] - pos[a]) % 2 == 0
                for i in range(seam, b + 1):
                    out[i] = (pos[b] - pos[i]) % 2 == 0
        fixed = set()  # the anchors and the shot (the one that moves) before each: the drop's own pair
        for b, _ in anchors:
            fixed.add(b)
            j = b - 1
            while j >= 0 and not self.moves[j]:
                j -= 1
            fixed.add(j)
        for i, s in enumerate(self.src):
            if i in fixed or not self.moves[i]:
                continue
            part = _containing(self.a.parts, (s.start + s.end) / 2)
            if part is not None and part.kind == "build":
                out[i] = False
                continue
            t = self.trend(s.start, s.end)
            if t is not None:
                out[i] = t
        return out

    def motion(self) -> None:
        dirs = self.directions()
        snapped = {i for i, t in self.anchors if abs(self.starts[i] - t) <= DROP_SNAP}  # cuts that start on a drop
        for i, shot in enumerate(self.out):
            computed: Literal["in", "out"] = "out" if dirs[i] else "in"
            if _pinned(shot):  # keeps the direction it had: stored, else as it was placed, else now
                shot.zoom_dir = self.src[i].zoom_dir or _placed_dir(self.src[i]) or computed
            else:
                shot.zoom_dir = None
            if shot.camera_id is None or shot.hold is not None or "held_frame" in shot.flags:
                continue
            cam = self.cams.get(shot.camera_id, 1.0)
            segs: list[tuple[float, float, float, float, EffectSetting, float]] = []  # t0, t1, from, to, setting, z
            if self.moves[i] and cam > 0:
                inner = sorted(self.inner.get(i, []))
                edges = [shot.start, *inner, shot.end]
                if inner and not _pinned(shot):
                    computed = "in"  # the drop inside pulls back from where the part before it pushed in to
                    shot.zoom_dir = None
                cur = 1.0  # the scale the part before ended on: the next one starts there (no jump inside a shot)
                for j, (t0, t1) in enumerate(zip(edges, edges[1:])):
                    # the cut's own stretch: its midpoint (all of it when no drop is inside); from a drop: just past the drop
                    at = (t0 + t1) / 2 if j == 0 else t0 + min(1.0, (t1 - t0) / 2)
                    ms, f, _ = motion_at(shot, self.fx, self.a, at=None if len(edges) == 2 else at)
                    z = 0.0
                    if _active(ms):
                        beats = (t1 - t0) / self.period((t0 + t1) / 2)
                        z = (ms.intensity / 100 * MOTION_MAX * f * cam * min(beats / REF_BEATS, LONG_MAX)
                             * self.energy_factor(t0, t1, (t0 + t1) / 2 if len(edges) == 2 else at))
                    if j == 0:
                        if z <= 0:
                            continue
                        zoom_in = (shot.zoom_dir or computed) == "in"
                        a0, a1 = (1.0, 1 + z) if zoom_in else (1 + z, 1.0)
                    elif cur > 1.0 + _EPS:
                        a0, a1, z = cur, 1.0, max(z, cur - 1.0)  # from the drop: pull back from where it was
                    elif z > 0:
                        a0, a1 = 1.0, 1 + z  # the part before ended at 1 (or had no Motion): push in from there
                    else:
                        continue
                    segs.append((t0, t1, a0, a1, ms, z))
                    cur = a1
            style = self.style_of(i, shot, snapped)
            for t0, t1, a0, a1, ms, z in segs:
                self.shape(i, shot, t0, t1, a0, a1, ms, z, style, snapped)
            if self.fx.drop_in == "flash" and i in snapped and self.motion_wanted(i):
                dur = min(FLASH_S, (shot.end - shot.start) / 3)
                self.out[i].effects.append(ShotEffect(kind="motion", start=float(shot.start), end=float(shot.start + dur),
                                                      amount=1.0, style="flash"))

    # ------------------------------------------------------------------ motion styles

    def motion_wanted(self, i: int) -> bool:
        """Whether the cut's Motion is on where it starts (the drop-in effects follow Motion's on / off)."""
        ms, _, _ = motion_at(self.src[i], self.fx, self.a, at=self.src[i].start + 1e-3)
        return _active(ms) and self.cams.get(self.src[i].camera_id or "", 1.0) > 0

    def style_of(self, i: int, shot: Shot, snapped: set[int]) -> str | None:
        """How the cut's window moves: "pan" (a wide drifting sideways), "aim" (toward the DJ), or None (the middle)."""
        near_drop = i in snapped or (i + 1) in snapped
        if (self.fx.pan_wides and self.roles.get(shot.camera_id or "") == "wide" and not near_drop
                and i not in self.inner):  # a pan's zoom is one level: a drop inside would make it jump
            return "pan"
        if self.fx.aim_at_dj and shot.recording_id in self.dj:
            return "aim"
        return None

    def shape(self, i: int, shot: Shot, t0: float, t1: float, a0: float, a1: float, ms: EffectSetting, z: float,
              style: str | None, snapped: set[int]) -> None:
        """One Motion event over [t0, t1) from scale a0 to a1, with the cut's motion styles: keyed when it does
        more than one straight zoom about the middle."""
        per = self.period((t0 + t1) / 2)
        times = {t0, t1}
        env: list = []  # (kind, ...) multipliers on the scale, and moves of the window
        drop_part = _containing(self.a.parts, (t0 + t1) / 2)
        drop_hit = i in snapped and abs(t0 - shot.start) < _EPS
        if drop_hit and self.fx.snap_on_drop:
            d = min(per / 2, (t1 - t0) / 3)
            times.add(t0 + d)
            env.append(("snap", t0, d))
        if self.fx.beat_pulse and drop_part is not None and drop_part.kind == "drop":
            for b in self.beats[bisect_left(self.beats, t0 - _EPS):bisect_left(self.beats, t1 - _EPS)]:
                times |= {b, min(b + per / 2, t1)}
            # no pulse on the edge of a part inside a shot (a drop inside it): the part next to it starts or ends there
            inner = [x for x in (t0, t1) if shot.start + _EPS < x < shot.end - _EPS]
            env.append(("pulse", per, inner))
        whip_out = self.fx.drop_in == "whip" and (i + 1) in snapped and abs(t1 - shot.end) < _EPS and self.motion_wanted(i + 1)
        whip_in = self.fx.drop_in == "whip" and drop_hit and self.motion_wanted(i)
        if whip_out:
            d = min(WHIP_S, (t1 - t0) / 3)
            times.add(t1 - d)
            env.append(("whip", t1 - d, t1, 1))
        if whip_in:
            d = min(WHIP_S, (t1 - t0) / 3)
            times.add(t0 + d)
            env.append(("whip", t0 + d, t0, -1))
        if style is None and not env:
            self.add(i, "motion", t0, t1, ms, amount=z, scale_from=a0, scale_to=a1)
            return
        anchor = self.dj.get(shot.recording_id) if style == "aim" else None
        if style == "aim" and a0 == a1 and not env:
            times.add((t0 + t1) / 2)
        elif style == "aim":
            times |= {t0 + (t1 - t0) * k / 4 for k in (1, 2, 3)}  # the aim is no straight line in scale: a few more keys
        pan = None
        if style == "pan":
            sp = max(a0, a1, 1.0 + PAN_ZOOM)
            room = 0.5 - 0.5 / sp
            d = min(room * PAN_ROOM, PAN_SPEED * (t1 - t0) / 2)
            left = (shot.zoom_dir or ("in" if i % 2 == 0 else "out")) == "in"
            pan = (sp, 0.5 - d if left else 0.5 + d, 0.5 + d if left else 0.5 - d)
        keys = []
        for t in sorted(times):
            u = (t - t0) / (t1 - t0) if t1 > t0 else 0.0
            sc = pan[0] if pan is not None else a0 + (a1 - a0) * u
            x = y = 0.5
            if pan is not None:
                x = pan[1] + (pan[2] - pan[1]) * u
            for e in env:
                if e[0] == "snap" and t <= e[1] + e[2] + _EPS:
                    sc *= 1 + SNAP_ZOOM * (1 - (t - e[1]) / e[2])
                elif e[0] == "pulse" and not any(abs(t - x) <= _EPS for x in e[2]):
                    k = bisect_right(self.beats, t + _EPS) - 1
                    if k >= 0 and t - self.beats[k] < e[1] / 2 - _EPS:
                        sc *= 1 + PULSE * (1 - (t - self.beats[k]) / (e[1] / 2))
            if anchor is not None:
                x = anchor[0] * (1 - 1 / sc) + 0.5 / sc
                y = anchor[1] * (1 - 1 / sc) + 0.5 / sc
            for e in env:
                if e[0] == "whip":
                    w0, w1, side = e[1], e[2], e[3]
                    f = min(max((t - w0) / (w1 - w0), 0.0), 1.0) if w1 != w0 else 0.0
                    sc *= 1 + WHIP_ZOOM * f
                    edge = 1 - 0.5 / sc if side > 0 else 0.5 / sc
                    x = x + (edge - x) * f
            half = 0.5 / sc
            keys.append(MotionKey(t=float(t), scale=float(sc), x=float(min(max(x, half), 1 - half)),
                                  y=float(min(max(y, half), 1 - half))))
        tag = style if style is not None else next(
            (k for k in ("whip", "snap", "pulse") if any(e[0] == k for e in env)), None)
        self.add(i, "motion", t0, t1, ms, amount=max(z, max(k.scale for k in keys) - 1.0),
                 scale_from=keys[0].scale, scale_to=keys[-1].scale, style=tag, keys=keys)


def anchors_of(people: Mapping[str, object]) -> dict[str, tuple[float, float]]:
    """Recording id -> where the DJ stands in it (centre across, centre down; footage.dj_spot), from the
    people checks (`PeopleAnalysis` by recording id); a box without its centre down takes the upper third."""
    out = {}
    for rid, pa in people.items():
        xs, ys = [], []
        for smp in getattr(pa, "samples", []):
            sure = [b for b in smp if b.conf >= PRESENT_CONF]
            if sure:
                b = max(sure, key=lambda b: b.w * b.h)
                xs.append(b.x)
                ys.append(b.y if getattr(b, "y", None) is not None else DJ_Y)
        if xs:
            out[rid] = (float(np.median(xs)), float(np.median(ys)))
    return out


def place_effects(shots: list[Shot], a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings,
                  cams: Mapping[str, float] | None = None, *, dj: Mapping[str, tuple[float, float]] | None = None,
                  roles: Mapping[str, str] | None = None, caps: Mapping[str, float] | None = None) -> list[Shot]:
    """`cams`: each camera's zoom multiplier (project.models.camera_zoom); a camera not in it takes 1.
    `dj`: recording id -> where the DJ stands (`anchors_of`), for the aim; `roles`: camera id -> role, for the pans.
    `caps`: each camera's largest scale (boothsync.edit.guard.zoom_caps: never past its own pixels); every
    Motion event of its cuts is held under it (the window kept inside the picture), and one left with no
    zoom at all is dropped. A camera not in it has no cap."""
    runs = _runs(shots)
    whole = [shots[k].model_copy(update={"end": shots[k + n - 1].end}) for k, n in runs]
    p = _Placer(whole, a, fx, cams or {}, bars, dj or {}, roles or {})
    if p.out:
        p.motion()
        for s in p.out:
            s.effects.sort(key=lambda e: (e.start, e.kind))
            cap = (caps or {}).get(s.camera_id) if s.camera_id is not None else None
            if cap is not None:
                s.effects = [x for e in s.effects if (x := capped(e, cap)) is not None]
    out: list[Shot] = []
    for (k, n), w in zip(runs, p.out):
        if n == 1:
            out.append(w.model_copy(update={"end": shots[k].end}))
            continue
        for piece in shots[k:k + n]:  # a camera's next file: the one shot's events, cut at the file change
            out.append(piece.model_copy(update={
                "effects": [x for e in w.effects if (x := _clip(e, piece.start, piece.end)) is not None],
                "zoom_dir": w.zoom_dir}, deep=True))
    return out


def capped(e: ShotEffect, cap: float) -> ShotEffect | None:
    """`e` with its scale held at or under `cap` (and the window inside the picture); None when that leaves
    a Motion event with no zoom left."""
    if e.kind != "motion" or e.scale_from is None or e.scale_to is None:
        return e
    if max([e.scale_from, e.scale_to, *(k.scale for k in e.keys or [])]) <= cap + 1e-9:
        return e
    if cap <= 1.0 + 1e-9:
        return None
    if e.keys:
        keys = []
        for k in e.keys:
            sc = min(k.scale, cap)
            half = 0.5 / sc
            keys.append(k.model_copy(update={"scale": sc, "x": min(max(k.x, half), 1 - half),
                                             "y": min(max(k.y, half), 1 - half)}))
        return e.model_copy(update={"keys": keys, "scale_from": keys[0].scale, "scale_to": keys[-1].scale,
                                    "amount": min(e.amount, max(k.scale for k in keys) - 1.0)})
    a0, a1 = min(e.scale_from, cap), min(e.scale_to, cap)
    return e.model_copy(update={"scale_from": a0, "scale_to": a1, "amount": min(e.amount, max(a0, a1) - 1.0)})


def _runs(shots: list[Shot]) -> list[tuple[int, int]]:
    """(first index, count) of each shot as the viewer sees it: a record and the "continue" records after it."""
    out: list[tuple[int, int]] = []
    for i, s in enumerate(shots):
        if s.cut == "continue" and out:
            out[-1] = (out[-1][0], out[-1][1] + 1)
        else:
            out.append((i, 1))
    return out


def _clip(e: ShotEffect, t0: float, t1: float) -> ShotEffect | None:
    """`e` over [t0, t1) only, its scale and window where it is at the new ends (straight lines between keys)."""
    a, b = max(e.start, t0), min(e.end, t1)
    if b - a <= _EPS:
        return None
    if (a, b) == (e.start, e.end):
        return e.model_copy(deep=True)
    if e.keys:
        def at(t: float) -> MotionKey:
            ks = e.keys
            if t <= ks[0].t:
                return ks[0].model_copy(update={"t": t})
            for k0, k1 in zip(ks, ks[1:]):
                if t <= k1.t:
                    u = (t - k0.t) / (k1.t - k0.t) if k1.t > k0.t else 0.0
                    return MotionKey(t=t, scale=k0.scale + (k1.scale - k0.scale) * u,
                                     x=k0.x + (k1.x - k0.x) * u, y=k0.y + (k1.y - k0.y) * u)
            return ks[-1].model_copy(update={"t": t})
        keys = [at(a), *(k for k in e.keys if a + _EPS < k.t < b - _EPS), at(b)]
        return e.model_copy(update={"start": a, "end": b, "keys": keys, "scale_from": keys[0].scale,
                                    "scale_to": keys[-1].scale})
    if e.scale_from is None or e.scale_to is None:
        return e.model_copy(update={"start": a, "end": b})
    d = e.end - e.start

    def sc(t: float) -> float:
        return e.scale_from + (e.scale_to - e.scale_from) * ((t - e.start) / d if d > 0 else 0.0)
    return e.model_copy(update={"start": a, "end": b, "scale_from": sc(a), "scale_to": sc(b)})


def effects_hash(a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings, shots: list[Shot],
                 cams: Mapping[str, float] | None = None, *, dj: Mapping[str, tuple[float, float]] | None = None,
                 roles: Mapping[str, str] | None = None, caps: Mapping[str, float] | None = None) -> str:
    """sha256 over everything placement reads (each camera's zoom cap too): drops, parts, song bounds and grid, each bar's kick and loudness,
    settings, each camera's zoom and role, where the DJ stands per recording and, per shot, its edges, camera
    and recording, its own Motion (none, or on and strength), its lock and kept direction, whether it is a held
    frame, whether it is a later piece of a split cut and whether it carries on the shot before ("continue"). Taken over the shots as placed (the
    kept direction is set by placement)."""
    h = hashlib.sha256()
    # v9: no punch-ins, no jump inside a shot (a drop inside a cut, a camera's next file); v8: punch-ins, the aim at the DJ, pans on wides, snap, beat pulse, whip and flash into drops
    # (v7: a preset sets the zoom's speed, bar energy, builds push in, no Motion on slivers and held frames;
    # v6: linear Motion, presets scaled at every level, camera zoom, drops inside cuts, kept directions; v5: Flash removed; v4: drop-anchored direction; v3: Motion replaces four effects), so edits placed before it re-place on next view
    h.update(b"effects-v9|")

    def feed(x) -> None:
        h.update(np.ascontiguousarray(x, dtype=np.float64).tobytes())
        h.update(b"|")

    feed([d.t for d in effect_drops(a)])
    for p in a.parts:
        h.update(f"{p.kind}:{p.start!r}:{p.end!r};".encode())
    feed([x for b in a.grid.beats for x in (b.t, b.confidence)])
    feed([x for span in a.grid.unsure for x in span])
    feed(a.kick_cuts if a.kick_cuts is not None else [])
    feed([x for b in bars for x in (b.start, b.end, b.kick, b.loudness)])
    h.update(fx.model_dump_json().encode())
    h.update(b"".join(f"{x.start!r}:{x.end!r};".encode() for x in a.songs))
    feed([x for s in shots for x in (s.start, s.end, s.camera_id is None,
                                     -1 if s.motion is None else s.motion.on, -1 if s.motion is None else s.motion.intensity,
                                     s.locked, {"in": 1, "out": 2}.get(s.zoom_dir or "", 0),
                                     s.hold is not None or "held_frame" in s.flags, s.cut in _SPLIT,
                                     s.cut == "continue")])
    h.update(b"".join(f"{s.camera_id}:{s.recording_id};".encode() for s in shots))
    h.update(b"".join(f"{k}:{v!r};".encode() for k, v in sorted((cams or {}).items())))
    h.update(b"".join(f"{k}:{v};".encode() for k, v in sorted((roles or {}).items())))
    h.update(b"".join(f"{k}:{v[0]!r},{v[1]!r};".encode() for k, v in sorted((dj or {}).items())))
    if caps:
        h.update(b"caps|" + b"".join(f"{k}:{v!r};".encode() for k, v in sorted(caps.items())))
    return h.hexdigest()
