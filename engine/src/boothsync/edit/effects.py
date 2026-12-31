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
  re-cut of the cuts around it never flips it.

Motion styles (the effect settings), each an event with `style` and, when it is more than one straight zoom
about the middle, `keys` (time, scale, window centre x / y): `aim_at_dj` zooms toward where the DJ stands in that
recording (`anchors_of`, from the people check: that spot stays put on screen, and is one that keeps the whole head in the picture); `pan_wides` turns a wide's
zoom into a slow sideways drift (PAN_SPEED) at a little zoom, away from the drops (and never on a cut with a
drop inside it); `snap_on_drop` starts the
drop's cut SNAP_ZOOM tighter and eases back over half a beat; `beat_pulse` pushes in PULSE on every beat of a
drop, back by half a beat (never at a drop inside a cut: no jump there); `drop_in` "whip" swings the cut before a drop out to one side and the drop's cut in
from the other in WHIP_S, "flash" puts a white flash (FLASH_S, a `flash` event, no scale) on the drop's cut.
The window always stays inside the picture and the scale never goes under 1.

Motion's numbers (project.models.MotionParams): where any level sets one, that cut is placed by `shape_numbers`
from `resolve`d values; a cut no level sets a number for is placed exactly as before they existed. There a zoom %
is what the cut really zooms (from FULL_BEATS beats up; no speed rule, no energy swing), the ease, punch, pulse
and shake are keys on one joined line (`ShotEffect.joined`), and everything takes the camera's own %. Lights and
the colour split hang on the drops themselves (`lights`), cut or no cut; a strobe never flashes more than
three times a second.

A shot's Motion comes from the most specific level that has one (`motion_at`): the cut's own, the
section's, the part kind's, the song's, the whole set's. Every level is scaled by the part factor, so a
preset (Low / Medium / High) means the same zoom wherever it is set. On/off comes from the same level as
the strength.
"""
from __future__ import annotations

import hashlib
import math
from bisect import bisect_left, bisect_right
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Literal

import numpy as np

from boothsync.analysis.effective import EffectiveAnalysis, EffectiveDrop, _containing
from boothsync.analysis.features import BarFeatures
from boothsync.edit.footage import PRESENT_CONF
from boothsync.edit.models import NO_ZOOM_STYLES, MotionKey, Shot, ShotEffect
from boothsync.project.models import ZOOM_KINDS, EffectKind, EffectSetting, EffectSettings, MotionParams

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
FULL_BEATS = 4.0  # a zoom given in % is reached in full by a cut this long; a shorter one takes its share
MAX_SCALE = 2.0  # zoom, punch, pulse and whip together (ui/src/lib/effects.ts KEYED_CAP)
SHAKE_MAX = 0.03  # a shake of 100 sways this share of the picture each way
FLASH_GAP = 1 / 3  # s: a strobe never flashes faster than three times a second
SPLIT_BEATS = 1.0  # the colour split closes over this
HEAD_SHARE = 0.3  # of the DJ's box, from its top: their head, when the people check found the person and not the head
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


def zoom_table(intensity: int) -> dict[str, float]:
    """The zoom % per section type an `intensity` stands for (Low 25, Medium 50, High 75), in the sliders' steps."""
    return {k: round(intensity / 100 * MOTION_MAX * 100 * PART_FACTOR.get(k, OUTSIDE_FACTOR) * 2) / 2 for k in ZOOM_KINDS}


def switch_values(fx: EffectSettings) -> dict:
    """What every number is where no level sets it: today's switches and constants, as MotionParams values."""
    return {"direction": "music", "ease": "linear",
            "punch_pct": SNAP_ZOOM * 100 if fx.snap_on_drop else 0.0, "punch_beats": 0.5,
            "pulse_pct": PULSE * 100 if fx.beat_pulse else 0.0, "pulse_every": 1, "pulse_kinds": ["drop"],
            "shake": 0, "shake_speed": 0.8, "pan_pct": PAN_SPEED * 100 if fx.pan_wides else 0.0,
            "aim": "dj" if fx.aim_at_dj else "centre", "drop_in": "cut" if fx.drop_in == "off" else fx.drop_in,
            "drop_in_s": WHIP_S if fx.drop_in == "whip" else FLASH_S,
            "light": "off", "light_pct": 60, "light_beats": 4.0, "split_pct": 0}


NUMBERS = tuple(k for k in MotionParams.model_fields if k not in ("zoom", "zoom_pct"))


@dataclass
class Resolved:
    """Motion at one moment of one cut, every number settled. `own`: the numbers a level really sets;
    `levels`: which one each came from ("switch": none)."""

    on: bool
    setting: EffectSetting  # the level the zoom comes from
    zoom_pct: float | None  # None: that level gives a strength (intensity), not a number
    values: dict = field(default_factory=dict)
    own: frozenset[str] = frozenset()
    levels: dict[str, str] = field(default_factory=dict)

    def __getattr__(self, name: str):
        try:
            return self.__dict__["values"][name]
        except KeyError:
            raise AttributeError(name) from None

    @property
    def numbers(self) -> bool:
        return self.zoom_pct is not None or bool(self.own)

    @property
    def wanted(self) -> bool:
        return self.on and (self.setting.intensity > 0 or self.numbers)


def levels_at(shot: Shot, fx: EffectSettings, a: EffectiveAnalysis, at: float) -> tuple[list[tuple[MotionLevel, EffectSetting]], str]:
    """Every level with a Motion setting for `shot` at `at`, most specific first (the whole set's always
    last), and the type of the section there ("other" outside every one)."""
    out: list[tuple[MotionLevel, EffectSetting]] = []
    part = _containing(a.parts, at)
    if shot.motion is not None:
        out.append(("cut", shot.motion))
    if part is not None:
        o = _part_override(fx, a, "motion", part)
        if o is not None:
            out.append(("section", o))
        if part.kind in fx.kinds:
            out.append(("kind", fx.kinds[part.kind]))
    if fx.songs:
        song = _containing(a.songs, at)
        o = next((o for o in reversed(fx.songs) if song is not None and _containing(a.songs, o.t) is song), None)
        if o is not None:
            out.append(("song", o.motion))
    out.append(("set", fx.motion))
    return out, part.kind if part is not None else "other"


def resolve(shot: Shot, fx: EffectSettings, a: EffectiveAnalysis, at: float, base: dict | None = None) -> Resolved:
    """Motion for `shot` at `at`. On or off is the most specific level's; the zoom the most specific level's
    that has its own (`owns_zoom`; none when that level is off); every other number the most specific
    level's that sets it, else the switches' (`switch_values`)."""
    ls, kind = levels_at(shot, fx, a, at)
    name, owner = next(((n, s) for n, s in ls if s.owns_zoom()), ls[-1])
    values, levels, own = dict(base if base is not None else switch_values(fx)), {}, set()
    for k in NUMBERS:
        for n, s in ls:
            v = getattr(s.params, k) if s.params is not None else None
            if v is not None:
                values[k], levels[k] = v, n
                own.add(k)
                break
    if "drop_in" in own and "drop_in_s" not in own:
        values["drop_in_s"] = WHIP_S if values["drop_in"] == "whip" else FLASH_S
    pct = None
    if owner.params is not None and owner.params.sets_zoom():
        pct = (owner.params.zoom or {}).get(kind)
        if pct is None:
            pct = owner.params.zoom_pct
    if not owner.on:
        pct = 0.0
    levels["zoom"] = name
    return Resolved(ls[0][1].on, owner, pct, values, frozenset(own), levels)


def eased(kind: str, u: float, snap: float = 0.25) -> float:
    """How far along a zoom is at `u` (0-1) of its time. `snap`: it is over by this share of it."""
    if kind == "ease_in":
        return u * u
    if kind == "ease_out":
        return 1 - (1 - u) ** 2
    if kind == "ease_in_out":
        return u * u * (3 - 2 * u)
    if kind == "snap":
        return 1 - (1 - min(u / snap, 1.0)) ** 3
    return u


def shake_at(t: float, speed: float) -> tuple[float, float]:
    """A hand's sway at master time `t`, each way within 1: the same at a time wherever it is drawn (the
    preview, the MP4 and the editors' files), smooth, never repeating to the eye."""
    w = 2 * math.pi * speed * t
    return (0.55 * math.sin(w + 0.4) + 0.27 * math.sin(1.63 * w + 2.1) + 0.18 * math.sin(0.41 * w + 4.0),
            0.55 * math.sin(0.87 * w + 1.9) + 0.27 * math.sin(1.79 * w + 5.2) + 0.18 * math.sin(0.37 * w + 0.7))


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
    ms = sorted((e for e in shot.effects if e.kind == "motion" and e.style not in NO_ZOOM_STYLES), key=lambda e: e.start)
    if not ms or ms[0].scale_from is None or ms[0].scale_to is None or ms[0].scale_from == ms[0].scale_to:
        return None
    return "in" if ms[0].scale_to > ms[0].scale_from else "out"


def _pinned(shot: Shot) -> bool:
    """A cut that keeps its zoom direction: locked, or with its own Motion."""
    return shot.locked or shot.motion is not None


class _Placer:
    def __init__(self, shots: list[Shot], a: EffectiveAnalysis, fx: EffectSettings, cams: Mapping[str, float],
                 bars: list[BarFeatures] = (), dj: Mapping[str, tuple[float, float]] | None = None,
                 roles: Mapping[str, str] | None = None, caps: Mapping[str, float] | None = None):
        self.a, self.fx, self.cams = a, fx, cams
        self.caps = caps or {}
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
        self.switches = switch_values(fx)
        # whether any level sets a number: without one every cut is placed as it always was
        self.any_numbers = any(s.params is not None or s.inherit_zoom for s in (
            fx.motion, *fx.kinds.values(), *(o.motion for o in fx.songs), *(e for o in fx.parts for e in o.effects.values()),
            *(s.motion for s in shots if s.motion is not None)))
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

    def resolved(self, i: int, at: float) -> Resolved | None:
        """Motion's numbers for shot `i` at `at`; None where no level sets one (placed as before)."""
        if not self.any_numbers:
            return None
        r = resolve(self.src[i], self.fx, self.a, at, self.switches)
        return r if r.numbers or r.setting is not motion_at(self.src[i], self.fx, self.a, at=at)[0] else None

    def directions(self, music: bool = True) -> list[bool]:
        """True = zoom out, per shot index. `music` False: turns and the drops' pairs only.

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
        if not music:
            return out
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
        turns = self.directions(music=False) if self.any_numbers else dirs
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
            most = self.caps.get(shot.camera_id, math.inf) - 1.0  # a zoom goes this far over its whole length, not further and then stops
            # t0, t1, from, to, setting, z, the numbers (None: placed as before there were any)
            segs: list[tuple[float, float, float, float, EffectSetting, float, Resolved | None]] = []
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
                    beats = (t1 - t0) / self.period((t0 + t1) / 2)
                    r = self.resolved(i, (shot.start + shot.end) / 2 if len(edges) == 2 else at)
                    extra = r is not None and r.on and self.more_than_zoom(i, r, snapped)
                    if r is not None:
                        ms = r.setting
                    if r is not None and not r.on:
                        pass
                    elif r is not None and r.zoom_pct is not None:
                        z = r.zoom_pct / 100 * cam * min(beats / FULL_BEATS, 1.0)
                    elif _active(ms):
                        z = (ms.intensity / 100 * MOTION_MAX * f * cam * min(beats / REF_BEATS, LONG_MAX)
                             * self.energy_factor(t0, t1, (t0 + t1) / 2 if len(edges) == 2 else at))
                    z = min(z, most)
                    if j == 0:
                        if z <= 0 and not extra:
                            continue
                        zoom_in = (shot.zoom_dir or computed) == "in"
                        if r is not None and r.direction != "music":
                            zoom_in = r.direction == "in" or (r.direction == "alternate" and not turns[i])
                        a0, a1 = (1.0, 1 + z) if zoom_in else (1 + z, 1.0)
                    elif cur > 1.0 + _EPS:
                        a0, a1, z = cur, 1.0, max(z, cur - 1.0)  # from the drop: pull back from where it was
                    elif z > 0 or extra:
                        a0, a1 = 1.0, 1 + z  # the part before ended at 1 (or had no Motion): push in from there
                    else:
                        continue
                    segs.append((t0, t1, a0, a1, ms, z, r))
                    cur = a1
            style = self.style_of(i, shot, snapped)
            for t0, t1, a0, a1, ms, z, r in segs:
                if r is not None:
                    self.shape_numbers(i, shot, t0, t1, a0, a1, r, z, cam, snapped)
                else:
                    self.shape(i, shot, t0, t1, a0, a1, ms, z, style, snapped)
            drop_in, length = self.drop_in(i)
            if drop_in == "flash" and i in snapped and self.motion_wanted(i):
                dur = min(length, (shot.end - shot.start) / 3)
                self.out[i].effects.append(ShotEffect(kind="motion", start=float(shot.start), end=float(shot.start + dur),
                                                      amount=1.0, style="flash"))
        if self.any_numbers:
            self.lights(snapped)

    # ------------------------------------------------------------------ Motion's numbers

    def drop_in(self, i: int) -> tuple[str, float]:
        """How the picture goes into the drop that cut `i` starts on, and how long that takes (s)."""
        r = self.resolved(i, self.src[i].start + 1e-3)
        if r is not None:
            return r.drop_in, r.drop_in_s
        return self.fx.drop_in, WHIP_S if self.fx.drop_in == "whip" else FLASH_S

    def more_than_zoom(self, i: int, r: Resolved, snapped: set[int]) -> bool:
        """Whether the cut moves even where its zoom is 0."""
        if r.shake > 0 or ("pulse_pct" in r.own and r.pulse_pct > 0) or ("punch_pct" in r.own and r.punch_pct > 0 and i in snapped):
            return True
        if "pan_pct" in r.own and r.pan_pct > 0 and self.roles.get(self.src[i].camera_id or "") == "wide":
            return True
        return any(j in snapped and self.drop_in(j)[0] == "whip" for j in (i, i + 1))

    def lights(self, snapped: set[int]) -> None:
        """The lights and the colour split of every drop, on the cuts under them. The drop's own cut decides."""
        for d in self.drops:
            i = self.shot_at(d.t)
            if i is None:
                continue
            if i + 1 < len(self.src) and self.starts[i + 1] - d.t <= DROP_SNAP:
                i += 1
            t0 = max(float(d.t), float(self.starts[i]))
            r = self.resolved(i, t0 + 1e-3)
            if r is None or not r.on:
                continue
            per = self.period(t0)
            if r.split_pct > 0:
                self.light(i, t0, t0 + SPLIT_BEATS * per, r.split_pct / 100, "split")
            if r.light == "off" or r.light_pct <= 0:
                continue
            flashed = r.drop_in == "flash" and i in snapped  # the drop is white already
            if r.light == "flash":
                if not flashed:
                    self.light(i, t0, t0 + r.light_beats * per, r.light_pct / 100, "light")
                continue
            last = t0 if flashed else -math.inf
            end = t0 + r.light_beats * per
            on = [t0, *self.beats[bisect_right(self.beats, t0 + per / 2):bisect_left(self.beats, end - per / 4)]]
            for t in on:
                if t - last >= FLASH_GAP - 1e-3:
                    self.light(self.shot_at(t), t, t + per / 2, r.light_pct / 100, "light")
                    last = t

    def light(self, i: int | None, t0: float, t1: float, amount: float, style: str) -> None:
        if i is not None and self.src[i].camera_id is not None:
            t0, t1 = max(t0, float(self.starts[i])), min(t1, float(self.ends[i]))
            if t1 > t0:
                self.out[i].effects.append(ShotEffect(kind="motion", start=t0, end=t1, amount=amount, style=style))

    def shape_numbers(self, i: int, shot: Shot, t0: float, t1: float, a0: float, a1: float, r: Resolved, z: float,
                      cam: float, snapped: set[int]) -> None:
        """One Motion event over [t0, t1) from scale a0 to a1, drawn from the numbers `r`: a plain zoom when
        that is all it is, else keys on one joined line."""
        length, per = t1 - t0, self.period((t0 + t1) / 2)
        near_drop = i in snapped or (i + 1) in snapped or i in self.inner
        pan = r.pan_pct / 100 * cam if self.roles.get(shot.camera_id or "") == "wide" and not near_drop else 0.0
        anchor = self.dj.get(shot.recording_id) if shot.aim is None and pan <= 0 and r.aim == "dj" else None
        drop_hit = i in snapped and abs(t0 - shot.start) < _EPS
        times = {t0, t1}

        snap = min(per, length / 2) / length  # a snapping zoom is over within a beat
        if a0 != a1 and r.ease != "linear":
            span = snap if r.ease == "snap" else 1.0
            times |= {t0 + length * span * k / 8 for k in range(1, 9)}
        elif anchor is not None and a0 != a1:
            times |= {t0 + length * k / 4 for k in (1, 2, 3)}

        punch = r.punch_pct / 100 * cam if drop_hit else 0.0
        back = min(per * r.punch_beats, length * 0.9)
        if punch > 0:
            times |= {t0 + back * k / 6 for k in range(1, 7)}

        pulse, hits = r.pulse_pct / 100 * cam, []
        attack, decay = min(0.05, per / 6), per * (0.5 if r.pulse_every == 1 else 0.9)
        part = _containing(self.a.parts, (t0 + t1) / 2)
        if pulse > 0 and part is not None and part.kind in r.pulse_kinds:
            inner = [x for x in (t0, t1) if shot.start + _EPS < x < shot.end - _EPS]  # no jump where two parts of a cut meet
            k0, k1 = bisect_left(self.beats, t0 - _EPS), bisect_left(self.beats, t1 - _EPS)
            for k in range(k0, k1):
                b = self.beats[k]
                if (self.a.grid.beats[k].beat_in_bar - 1) % r.pulse_every == 0 and not any(abs(b - x) < per / 2 for x in inner):
                    hits.append(b)
                    times |= {b, *(t for t in (b - attack, b + decay / 4, b + decay / 2, b + decay) if t0 < t < t1)}

        whips = []  # (from, to, side): the move grows from nothing at `from` to all of it at `to` (the cut)
        if (i + 1) in snapped and abs(t1 - shot.end) < _EPS and self.motion_wanted(i + 1):
            style, d = self.drop_in(i + 1)
            if style == "whip":
                d = min(d, length / 3)
                whips.append((t1 - d, t1, 1))
                times |= {t1 - d * k / 4 for k in range(1, 5)}
        if drop_hit and r.drop_in == "whip":
            d = min(r.drop_in_s, length / 3)
            whips.append((t0 + d, t0, -1))
            times |= {t0 + d * k / 4 for k in range(1, 5)}

        sway = r.shake / 100 * SHAKE_MAX * cam
        if sway > 0:
            step = max(1 / (8 * r.shake_speed), 0.04)
            times |= {k * step for k in range(math.ceil((t0 + _EPS) / step), math.ceil((t1 - _EPS) / step))}

        if pan <= 0 and anchor is None and not whips and sway <= 0 and len(times) == 2:
            if a0 != a1:
                self.add(i, "motion", t0, t1, r.setting, amount=z, scale_from=a0, scale_to=a1)
            return

        if pan > 0:  # a pan holds one zoom, with room for a faster one to travel
            wide = min(max(a0, a1, 1 + min(PAN_ZOOM * max(1.0, pan / PAN_SPEED), 0.25)), self.caps.get(shot.camera_id, math.inf))
            travel = min((0.5 - 0.5 / wide) * PAN_ROOM, pan * length / 2)
            if (shot.zoom_dir or ("in" if i % 2 == 0 else "out")) != "in":
                travel = -travel

        keys = []
        for t in sorted(times):
            u = eased(r.ease, (t - t0) / length, snap)
            sc = wide if pan > 0 else a0 + (a1 - a0) * u
            sc *= 1 + 2.2 * sway
            if punch > 0:
                sc *= 1 + punch * max(0.0, 1 - (t - t0) / back) ** 2
            if hits:
                k = bisect_right(hits, t + _EPS)
                v = max(0.0, 1 - (t - hits[k - 1]) / decay) ** 2 if k else 0.0
                if k < len(hits):
                    v = max(v, 1 - (hits[k] - t) / attack)
                sc *= 1 + pulse * v
            moves = [(side, min(max((t - w0) / (w1 - w0), 0.0), 1.0) ** 2) for w0, w1, side in whips]
            for _, f in moves:
                sc *= 1 + WHIP_ZOOM * cam * f
            sc = min(sc, MAX_SCALE)
            x = y = 0.5
            if pan > 0:
                x += travel * (2 * (u if r.ease != "snap" else (t - t0) / length) - 1)
            elif anchor is not None:
                x, y = (c * (1 - 1 / sc) + 0.5 / sc for c in anchor)
            if sway > 0:
                dx, dy = shake_at(t, r.shake_speed)
                x, y = x + sway * dx, y + sway * dy
            half = 0.5 / sc
            for side, f in moves:
                x += ((1 - half if side > 0 else half) - x) * f
            keys.append(MotionKey(t=float(t), scale=float(sc), x=float(min(max(x, half), 1 - half)),
                                  y=float(min(max(y, half), 1 - half))))
        top = max(k.scale for k in keys)
        if top <= 1 + 1e-9:
            return
        style = next((n for n, yes in (("whip", whips), ("snap", punch > 0), ("pulse", hits), ("shake", sway > 0),
                                       ("pan", pan > 0), ("aim", anchor is not None)) if yes), None)
        self.add(i, "motion", t0, t1, r.setting, amount=top - 1.0, scale_from=keys[0].scale, scale_to=keys[-1].scale,
                 style=style, keys=keys, joined=True)

    # ------------------------------------------------------------------ motion styles

    def motion_wanted(self, i: int) -> bool:
        """Whether the cut's Motion is on where it starts (the drop-in effects follow Motion's on / off)."""
        r = self.resolved(i, self.src[i].start + 1e-3)
        if r is not None:
            return r.wanted and self.cams.get(self.src[i].camera_id or "", 1.0) > 0
        ms, _, _ = motion_at(self.src[i], self.fx, self.a, at=self.src[i].start + 1e-3)
        return _active(ms) and self.cams.get(self.src[i].camera_id or "", 1.0) > 0

    def style_of(self, i: int, shot: Shot, snapped: set[int]) -> str | None:
        """How the cut's window moves: "pan" (a wide drifting sideways), "aim" (toward the DJ), or None (the middle)."""
        near_drop = i in snapped or (i + 1) in snapped
        if (self.fx.pan_wides and self.roles.get(shot.camera_id or "") == "wide" and not near_drop
                and i not in self.inner):  # a pan's zoom is one level: a drop inside would make it jump
            return "pan"
        if self.fx.aim_at_dj and shot.aim is None and shot.recording_id in self.dj:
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
        whip_out = (i + 1) in snapped and self.drop_in(i + 1)[0] == "whip" and abs(t1 - shot.end) < _EPS and self.motion_wanted(i + 1)
        whip_in = self.fx.drop_in == "whip" and drop_hit and self.motion_wanted(i)
        if whip_out:
            d = min(self.drop_in(i + 1)[1], (t1 - t0) / 3)
            times.add(t1 - d)
            env.append(("whip", t1 - d, t1, 1))
        if whip_in:
            d = min(WHIP_S, (t1 - t0) / 3)
            times.add(t0 + d)
            env.append(("whip", t0 + d, t0, -1))
        if style is None and not env:
            self.add(i, "motion", t0, t1, ms, amount=z, scale_from=a0, scale_to=a1)
            return
        anchor = self.dj.get(shot.recording_id) if shot.aim is None and style == "aim" else None
        if style == "aim" and a0 == a1 and not env:
            times.add((t0 + t1) / 2)
        elif style == "aim":
            times |= {t0 + (t1 - t0) * k / 4 for k in (1, 2, 3)}  # the aim is no straight line in scale: a few more keys
        pan = None
        if style == "pan":
            sp = min(max(a0, a1, 1.0 + PAN_ZOOM), self.caps.get(shot.camera_id, math.inf))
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


def anchors_of(people: Mapping[str, object], followed: Mapping[str, list] | None = None) -> dict[str, tuple[float, float]]:
    """Recording id -> where the DJ stands in it (centre across, centre down; footage.dj_spot), from the
    people checks (`PeopleAnalysis` by recording id); a box without its centre down takes the upper third. The spot is
    moved as little as it takes to keep their whole head in the picture however far a zoom goes (`_in_frame`).
    `followed`: recording id -> who is followed in each sample (dj_track), where the user said who the DJ is; else the
    DJ is the largest person."""
    out = {}
    for rid, pa in people.items():
        xs, ys, heads = [], [], []
        track = (followed or {}).get(rid)
        for i, smp in enumerate(getattr(pa, "samples", [])):
            sure = [b for b in smp if b.conf >= PRESENT_CONF]
            if track is not None and track[i] is None:
                continue
            if sure:
                b = (max(sure, key=lambda b: b.w * b.h) if track is None
                     else min(sure, key=lambda b: abs(b.x - track[i].x)))
                xs.append(b.x)
                ys.append(b.y if getattr(b, "y", None) is not None else DJ_Y)
                if getattr(b, "y", None) is not None:
                    heads.append(_head(b))
        if xs:
            x, y = float(np.median(xs)), float(np.median(ys))
            if heads:  # where the head is nearly all the time: they lean and step
                left, top = np.percentile([h[:2] for h in heads], 5, axis=0)
                right, bottom = np.percentile([h[2:] for h in heads], 95, axis=0)
                x, y = _in_frame(x, float(left), float(right), first=False), _in_frame(y, float(top), float(bottom), first=True)
            out[rid] = (x, y)
    return out


def _head(b) -> tuple[float, float, float, float]:
    """The DJ's head in their box (left, top, right, bottom): around the head's centre where that was found, up to the
    top of the box (a hat is in it); else the top of the box."""
    top = max(b.y - b.h / 2, 0.0)
    if b.fy is None or b.fx is None:
        return b.x - b.w / 4, top, b.x + b.w / 4, top + HEAD_SHARE * b.h
    half = min(max(b.fy - top, 0.0), HEAD_SHARE * b.h)
    return b.fx - b.w / 4, min(top, b.fy), b.fx + b.w / 4, b.fy + half


def _in_frame(a: float, lo: float, hi: float, *, first: bool) -> float:
    """The aim nearest `a` (one axis, 0-1) that keeps [lo, hi] in the picture at every scale up to MAX_SCALE: a zoom of
    s about `a` shows from a * (1 - 1 / s) on, 1 / s of the picture. No room for all of it: `lo` is kept (`first`), else
    its middle."""
    out = 1 - 1 / MAX_SCALE
    least, most = (hi - 1 / MAX_SCALE) / out, lo / out
    if least > most:
        return min(max(most if first else (least + most) / 2, 0.0), 1.0)
    return min(max(a, least, 0.0), most, 1.0)


def place_effects(shots: list[Shot], a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings,
                  cams: Mapping[str, float] | None = None, *, dj: Mapping[str, tuple[float, float]] | None = None,
                  roles: Mapping[str, str] | None = None, caps: Mapping[str, float] | None = None) -> list[Shot]:
    """`cams`: each camera's zoom multiplier (project.models.camera_zoom); a camera not in it takes 1.
    `dj`: recording id -> where the DJ stands (`anchors_of`), for the aim (not in a cut of a 360 angle that looks its own way); `roles`: camera id -> role, for the pans.
    `caps`: each camera's largest scale (boothsync.edit.guard.zoom_caps: never past its own pixels); every
    Motion event of its cuts is held under it (the window kept inside the picture), and one left with no
    zoom at all is dropped. A camera not in it has no cap."""
    runs = _runs(shots)
    whole = [shots[k].model_copy(update={"end": shots[k + n - 1].end}) for k, n in runs]
    p = _Placer(whole, a, fx, cams or {}, bars, dj or {}, roles or {}, caps)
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
        # a flash belongs to the piece it starts on: begun again on the next it would flash twice
        return e.model_copy(update={"end": b}) if e.start >= t0 - _EPS else None
    d = e.end - e.start

    def sc(t: float) -> float:
        return e.scale_from + (e.scale_to - e.scale_from) * ((t - e.start) / d if d > 0 else 0.0)
    return e.model_copy(update={"start": a, "end": b, "scale_from": sc(a), "scale_to": sc(b)})


def effects_hash(a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings, shots: list[Shot],
                 cams: Mapping[str, float] | None = None, *, dj: Mapping[str, tuple[float, float]] | None = None,
                 roles: Mapping[str, str] | None = None, caps: Mapping[str, float] | None = None) -> str:
    """sha256 over everything placement reads (each camera's zoom cap too): drops, parts, song bounds and grid, each bar's kick and loudness,
    settings, each camera's zoom and role, where the DJ stands per recording and, per shot, its edges, camera
    and recording, its own Motion (none, or on and strength), whether a 360 one looks its own way, its lock and kept direction, whether it is a held
    frame, whether it is a later piece of a split cut and whether it carries on the shot before ("continue"). Taken over the shots as placed (the
    kept direction is set by placement)."""
    h = hashlib.sha256()
    # v12: a zoom held by its camera's cap runs its whole length; v11: where each bar starts (beat pulses follow it); v10: Motion's numbers (settings without any place exactly as v9); v9: no punch-ins, no jump inside a shot (a drop inside a cut, a camera's next file); v8: punch-ins, the aim at the DJ, pans on wides, snap, beat pulse, whip and flash into drops
    # (v7: a preset sets the zoom's speed, bar energy, builds push in, no Motion on slivers and held frames;
    # v6: linear Motion, presets scaled at every level, camera zoom, drops inside cuts, kept directions; v5: Flash removed; v4: drop-anchored direction; v3: Motion replaces four effects), so edits placed before it re-place on next view
    h.update(b"effects-v12|")

    def feed(x) -> None:
        h.update(np.ascontiguousarray(x, dtype=np.float64).tobytes())
        h.update(b"|")

    feed([d.t for d in effect_drops(a)])
    for p in a.parts:
        h.update(f"{p.kind}:{p.start!r}:{p.end!r};".encode())
    feed([x for b in a.grid.beats for x in (b.t, b.confidence, b.beat_in_bar)])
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
    h.update(b"".join(f"{i}:{s.motion.model_dump_json()};".encode() for i, s in enumerate(shots)
                      if s.motion is not None and (s.motion.params is not None or s.motion.inherit_zoom)))
    h.update(b"".join(f"aim{i};".encode() for i, s in enumerate(shots) if s.aim is not None))  # none of these push in at the DJ
    if caps:
        h.update(b"caps|" + b"".join(f"{k}:{v!r};".encode() for k, v in sorted(caps.items())))
    return h.hexdigest()
