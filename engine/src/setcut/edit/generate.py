"""The auto-cut generator: camera assignment, locks and re-roll (pure, synchronous).

Cuts only ever land on `cadence.candidates` (confident beats, timed drops, kick cuts), on the
edges of fixed shots (locks, or the kept shots of a range re-roll) and at 0 (for a clip's edit,
the start of its span). The generator walks the candidates in time order over the free intervals
between fixed shots. At each one it picks
among the cameras that have footage for [this cut, next candidate) and differ from the camera on
screen, scoring each by how far it is behind its ratio target (globally and within the current
drop-to-drop stretch), how alive its footage is there, and a seeded jitter. A non-forced
candidate is held (no cut) when the camera on screen is the one furthest behind its target, as
long as the shot stays within HOLD_MAX x its nominal rate; deficits are projected over the span
being decided. A span through beat-unsure time with no cut point, longer than one nominal shot,
stays with the camera on screen when it is still furthest behind once the span is counted
(HOLD_MAX does not apply: a cut would only hand the span over). With only one other camera to
cut to, the camera at each cut is forced, so a seeded VARY chance holds one more candidate (while
the shot stays within 2x its rate) to let a re-roll move the cuts. Where no camera has footage the span
becomes one shot flagged `no_footage`, never a camera shown without footage.
"""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime

import numpy as np
from numpy.random import PCG64, Generator

from setcut.analysis.effective import EffectiveAnalysis, _containing
from setcut.edit.cadence import MIN_BEATS, RATE, Candidate, candidates, rate_per_beat
from setcut.edit import plans
from setcut.edit.footage import CamTrack, covers
from setcut.edit.picture import ensure_picture
from setcut.edit.models import (
    CameraShare,
    CutKind,
    Edit,
    EditNote,
    EditStats,
    Shot,
    ShotFlag,
)
from setcut.project.models import EditSettings

HOLD_MAX = 3  # a ratio hold keeps a shot at most this many times its nominal rate
DEFICIT_GAIN = 4.0
ALIVE_FLOOR = 0.25
JITTER = (0.9, 1.1)
REPEAT_PENALTY = 0.8  # the camera on screen two shots ago, when >= 3 cameras can cover
TIE = 0.02
VARY = 0.08  # seeded chance to hold one more candidate when only one other camera can be cut to
PARTIAL_NEAR = 0.10  # a partial-picture pick prefers a camera off screen within 10 % of the best
ROLE_ORDER = {"dj_face": 0, "crowd": 1, "booth": 2, "behind_dj": 3, "decks": 4, "wide": 5, "other": 6}
UNREACHABLE_TWO = 0.72  # with two cameras and the HOLD_MAX cap, targets above this may not be met
UNREACHABLE_SHORT = 0.05  # ... and the note shows when the share falls this far short
_EPS = 1e-6

NOTE_ONE_CAMERA = "One camera: nothing to cut between. Sync another camera to get cuts."
NOTE_NO_CUTS = "No safe place to cut: no confident beats or kick hits."
NOTE_NO_FOOTAGE = "No camera has footage from {t0} to {t1}."
NOTE_NO_CUT_POINT = "No beat to cut on while {camera} hands over: {t0}–{t1} has no picture."
NOTE_HELD_FRAME = "No camera has picture from {t0} to {t1}: a still frame holds there."
NOTE_UNREACHABLE = "With two cameras, cuts would get too long to go higher."
NOTE_ZERO_ONLY = "Set to 0 % but used where it is the only footage. Sync another camera there to replace it."
NOTE_LOCK_COVERS_DROP = "The locked cut at {t0} covers the drop at {t}: unlock it to cut on the drop."


def role_rank(role: str) -> int:
    """Tie-break rank of a camera role; a custom role ranks like "other"."""
    return ROLE_ORDER.get(role, ROLE_ORDER["other"])


def _mmss(t: float) -> str:
    t = max(0.0, t)
    return f"{int(t // 60)}:{int(t % 60):02d}"


def targets(ratios: dict[str, int], camera_ids: list[str]) -> dict[str, float]:
    """Ratio targets as fractions: empty = equal; a camera missing from a non-empty map gets
    100/n; then normalised to sum 1 (all zero stays all zero)."""
    n = len(camera_ids)
    if not n:
        return {}
    if not ratios:
        return {c: 1.0 / n for c in camera_ids}
    raw = {c: max(0.0, float(ratios.get(c, 100.0 / n))) for c in camera_ids}
    tot = sum(raw.values())
    return {c: (v / tot if tot > 0 else 0.0) for c, v in raw.items()}


class MixTargets:
    """The ratio targets in force at a time. Most specific wins: the section's (part override),
    the part kind's, the containing song's, then the whole set's."""

    def __init__(self, a: EffectiveAnalysis, s: EditSettings, camera_ids: list[str], roles: dict[str, str] | None = None):
        self.a = a
        self.plan, self.roles = s.plan, roles or {}
        self.whole = targets(s.ratios, camera_ids)
        self.part: dict[str, dict[str, float]] = {}
        for o in s.part_overrides:
            part = _containing(a.parts, o.t)
            if part is not None and o.ratios:  # an empty mix is not set: the next level applies
                self.part[part.id] = targets(o.ratios, camera_ids)
        self.kind = {k: targets(o.ratios, camera_ids) for k, o in s.kind_overrides.items() if o.ratios}
        self.song: dict[str, dict[str, float]] = {}
        for o in s.song_overrides:
            song = _containing(a.songs, o.t)
            if song is not None and o.ratios:
                self.song[song.id] = targets(o.ratios, camera_ids)
        self.kind_of = {p.id: p.kind for p in a.parts}

    def at(self, part_id: str | None, t: float) -> dict[str, float]:
        """The section's or the kind's own ratios as set; else the song's or the whole set's,
        weighted by the shot plan for the part's kind."""
        if part_id in self.part:
            return self.part[part_id]
        kind = self.kind_of.get(part_id)
        if kind in self.kind:
            return self.kind[kind]
        base = self.whole
        if self.song:
            song = _containing(self.a.songs, t)
            if song is not None and song.id in self.song:
                base = self.song[song.id]
        return plans.apply(base, self.roles, self.plan, kind)


class BeatGrid:
    """Beat positions (fractional grid-beat index) at any time, extrapolated past the ends."""

    def __init__(self, a: EffectiveAnalysis):
        self.t = np.array([b.t for b in a.grid.beats], float)
        n = len(self.t)
        self.period = float(np.median(np.diff(self.t))) if n > 1 else 0.5
        self.idx = np.arange(n, dtype=float)

    def pos(self, x: float) -> float:
        t, n = self.t, len(self.t)
        if n < 2:
            return x / self.period
        if x <= t[0]:
            return (x - t[0]) / (t[1] - t[0])
        if x >= t[-1]:
            return n - 1 + (x - t[-1]) / (t[-1] - t[-2])
        return float(np.interp(x, t, self.idx))

    def beats(self, t0: float, t1: float) -> float:
        """Grid beats from t0 to t1 (fractional)."""
        return float(self.pos(t1) - self.pos(t0))


class _Beats(BeatGrid):
    """Beat positions and the nominal rate at any time."""

    def __init__(self, a: EffectiveAnalysis, s: EditSettings):
        super().__init__(a)
        self.rate = rate_per_beat(a, s) if len(self.t) else np.zeros(0, int)

    def rate_at(self, x: float) -> int:
        if not len(self.t):
            return RATE["outside"]
        i = int(np.clip(np.searchsorted(self.t, x), 0, len(self.t) - 1))
        if i > 0 and abs(self.t[i - 1] - x) < abs(self.t[i] - x):
            i -= 1
        return int(self.rate[i])


class _Alive:
    """Time-weighted alive of one track over [t0, t1), via prefix sums over beat intervals."""

    def __init__(self, tr: CamTrack):
        bt = tr.beat_times
        self.bt = bt
        if len(bt) > 1:
            dur = np.diff(np.append(bt, bt[-1] + float(np.median(np.diff(bt)))))
        else:
            dur = np.full(len(bt), 0.5)
        self.cd = np.concatenate(([0.0], np.cumsum(dur)))
        self.ca = np.concatenate(([0.0], np.cumsum(dur * tr.alive)))

    def over(self, t0: float, t1: float) -> float:
        n = len(self.bt)
        if n == 0:
            return 0.0
        a = max(int(np.searchsorted(self.bt, t0 + _EPS, "right")) - 1, 0)
        b = max(int(np.searchsorted(self.bt, t1 - _EPS, "left")), a + 1)
        b = min(b, n)
        if b <= a:
            return 0.0
        d = self.cd[b] - self.cd[a]
        return float((self.ca[b] - self.ca[a]) / d) if d > 0 else 0.0


class _Picture:
    """Per-beat picture of one track: which recording, and usable seconds, for the shots that
    no single recording covers (`no_footage`)."""

    def __init__(self, tr: CamTrack):
        bt = tr.beat_times
        self.bt = bt
        if len(bt) > 1:
            dur = np.diff(np.append(bt, bt[-1] + float(np.median(np.diff(bt)))))
        else:
            dur = np.full(len(bt), 0.5)
        self.rids = sorted({r for r in tr.rec_at if r})
        code = {r: j for j, r in enumerate(self.rids)}
        self.code = np.array([code[r] if r else -1 for r in tr.rec_at], dtype=np.int64)
        self.usable = np.asarray(tr.usable, bool) & (self.code >= 0)
        self.w = np.where(self.usable, tr.usable_frac * dur, 0.0) if len(bt) else np.zeros(0)

    def span(self, t0: float, t1: float) -> tuple[int, int]:
        """Beat index range [a, b) touching [t0, t1) (as `_Alive.over`)."""
        n = len(self.bt)
        a = max(int(np.searchsorted(self.bt, t0 + _EPS, "right")) - 1, 0)
        b = min(max(int(np.searchsorted(self.bt, t1 - _EPS, "left")), a + 1), n)
        return a, b

    def best(self, t0: float, t1: float) -> tuple[str, float] | None:
        """The recording with the most usable seconds in [t0, t1), and those seconds."""
        if not len(self.bt) or not self.rids:
            return None
        a, b = self.span(t0, t1)
        m = self.usable[a:b]
        if not m.any():
            return None
        secs = np.bincount(self.code[a:b][m], weights=self.w[a:b][m], minlength=len(self.rids))
        j = int(np.argmax(secs))
        return (self.rids[j], float(secs[j])) if secs[j] > 0 else None

    def bad(self, t0: float, t1: float, rid: str | None) -> list[tuple[int, int]]:
        """Runs [i, j) of beats in [t0, t1) without a usable picture from `rid`."""
        a, b = self.span(t0, t1)
        ok = self.usable[a:b] & (self.code[a:b] == (self.rids.index(rid) if rid in self.rids else -2))
        runs, i = [], None
        for k, good in enumerate(ok):
            if not good and i is None:
                i = k
            elif good and i is not None:
                runs.append((a + i, a + k))
                i = None
        if i is not None:
            runs.append((a + i, b))
        return runs


@dataclass
class _Open:
    start: float
    cam: str | None  # None = no footage
    rid: str | None
    cut: CutKind
    part_id: str | None
    rate: int
    level: str | None = None  # the level `rate` came from; None unless the rate placed the start
    flags: set = field(default_factory=set)


class _Gen:
    def __init__(self, a, tracks, recs, s, seed, duration, span=None):
        self.a, self.recs, self.s, self.duration = a, recs, s, duration
        self.span = span  # (t0, t1) for a clip's edit; None = the whole set, [0, duration]
        self.t0, self.t1 = span if span is not None else (0.0, duration)
        self.tracks = list(tracks)
        self.by_id = {t.camera_id: t for t in self.tracks}
        self.ids = [t.camera_id for t in self.tracks]
        self.alive = {t.camera_id: _Alive(t) for t in self.tracks}
        self.pic = {t.camera_id: _Picture(t) for t in self.tracks}
        self.rng = Generator(PCG64(seed))
        self.beats = _Beats(a, s)
        self.cands = candidates(a, s)
        self.mix = MixTargets(a, s, self.ids, {t.camera_id: t.role for t in self.tracks})
        self.global_t = self.mix.whole
        self.vis_t = np.sort([d.t for d in a.drops if d.visible])
        self.glob: dict[str, float] = {c: 0.0 for c in self.ids}
        self.glob_tot = 0.0
        self.stretch: dict[int, dict[str, float]] = {}
        self.out: list[Shot] = []
        self.generated: set[int] = set()  # indices into out of generated (not fixed) shots
        self.seq: list[str | None] = []  # camera of every shot so far (None = no footage)
        self.zero_used: set[str] = set()

    # ---------------------------------------------------------------- helpers

    def part_at(self, t: float):
        return _containing(self.a.parts, t)

    def stretch_of(self, t: float) -> int:
        return int(np.searchsorted(self.vis_t, t + _EPS, "right"))

    def targets_at(self, part_id: str | None, t: float) -> dict[str, float]:
        return self.mix.at(part_id, t)

    def account(self, t0: float, t1: float, cam: str | None) -> None:
        if cam is None or cam not in self.glob or t1 <= t0:
            return
        d = t1 - t0
        self.glob[cam] += d
        self.glob_tot += d
        st = self.stretch.setdefault(self.stretch_of(t0), {c: 0.0 for c in self.ids})
        st[cam] += d

    def deficits(self, t: float, pool: list[str], targ: dict[str, float], span: float = 0.0) -> dict[str, float]:
        """Each camera's deficit (target minus share, globally and in the current stretch) if it
        were given the next `span` seconds (0 = as things stand)."""
        st = self.stretch.get(self.stretch_of(t), {})
        st_tot = sum(st.values())
        out = {}
        for c in pool:
            g = (self.glob[c] + span) / (self.glob_tot + span) if self.glob_tot + span > 0 else 0.0
            sc = (st.get(c, 0.0) + span) / (st_tot + span) if st_tot + span > 0 else 0.0
            out[c] = 0.5 * (targ[c] - g) + 0.5 * (targ[c] - sc)
        return out

    def pick(self, choices: list[str], t0: float, t1: float, targ: dict[str, float], ncover: int,
             opener: bool = False) -> str:
        u = self.rng.uniform(*JITTER, size=len(self.ids))
        if len(choices) == 1:
            return choices[0]
        # the first shot of a drop: the camera the plan favours most in drops, when it can
        fav = None
        if opener and self.s.plan != "even":
            w = {c: plans.weight(self.s.plan, "drop", self.by_id[c].role) for c in choices}
            top = max(w.values())
            if sum(1 for v in w.values() if v >= top) < len(choices):
                fav = {c for c in choices if w[c] >= top}
        two_ago = self.seq[-2] if len(self.seq) >= 2 else None
        d = self.deficits(t0, choices, targ, t1 - t0)
        scores = {}
        for c in choices:
            sc = math.exp(DEFICIT_GAIN * d[c]) * (ALIVE_FLOOR + (1 - ALIVE_FLOOR) * self.alive[c].over(t0, t1))
            sc *= u[self.ids.index(c)]
            if ncover >= 3 and c == two_ago:
                sc *= REPEAT_PENALTY
            if fav and c in fav:
                sc *= plans.OPENER_GAIN
            scores[c] = sc
        best = max(scores.values())
        tied = [c for c in choices if scores[c] >= best * (1 - TIE)]
        return min(tied, key=lambda c: (role_rank(self.by_id[c].role), -scores[c]))

    def partial(self, p: float, q: float, avoid: set) -> tuple[str, str] | None:
        """When no recording covers [p, q): the camera and recording with the most usable picture
        there, preferring one not in `avoid` (on screen / the next fixed shot's) when its usable
        seconds are within PARTIAL_NEAR of the best; ties by track order. None = no picture."""
        found = []
        for tr in self.tracks:
            r = self.pic[tr.camera_id].best(p, q)
            if r is not None:
                found.append((r[1], tr.camera_id, r[0]))
        if not found:
            return None
        top = max(f[0] for f in found)
        near = [f for f in found if f[1] not in avoid and f[0] >= (1 - PARTIAL_NEAR) * top - 1e-9]
        _, cam, rid = max(near or found, key=lambda f: f[0])
        return cam, rid

    def _ratio_hold(self, p: float, q: float, pool: list[str], targ: dict[str, float], open_: _Open) -> bool:
        """The camera on screen is the one furthest behind its target and the shot, held to q,
        stays within HOLD_MAX x its nominal rate."""
        d = self.deficits(p, pool, targ, q - p)
        if d[open_.cam] < max(d.values()) - 1e-12:
            return False
        return self.beats.pos(q) - self.beats.pos(open_.start) <= HOLD_MAX * open_.rate + _EPS

    def _gap_hold(self, p: float, q: float, pool: list[str], targ: dict[str, float], open_: _Open) -> bool:
        """[p, q) runs through beat-unsure time with no cut point for longer than one nominal shot:
        a cut here would not shorten it, only hand the whole span to another camera. It stays with
        the camera on screen when that camera is still the one furthest behind once the span is
        counted. Not a ratio hold (flagged held_unsure on close), so HOLD_MAX does not apply."""
        if self.beats.pos(q) - self.beats.pos(p) <= open_.rate + _EPS:
            return False
        if not any(min(q, u1) - max(p, u0) > _EPS for u0, u1 in self.a.grid.unsure):
            return False
        d = self.deficits(p, pool, targ, q - p)
        return d[open_.cam] >= max(d.values()) - 1e-12

    def close(self, open_: _Open, end: float) -> None:
        if open_.cam is None:
            flags: set = {"no_footage"} | (open_.flags & {"held_unsure"})
            alive = 0.0
        else:
            flags = set(open_.flags)
            alive = self.alive[open_.cam].over(open_.start, end)
        if any(min(end, u1) - max(open_.start, u0) > _EPS for u0, u1 in self.a.grid.unsure):
            flags.add("held_unsure")
        order: list[ShotFlag] = ["no_footage", "only_footage", "held_ratio", "held_unsure"]
        self.generated.add(len(self.out))
        self.out.append(Shot(
            start=open_.start, end=end, camera_id=open_.cam, recording_id=open_.rid,
            part_id=open_.part_id, cut=open_.cut, alive=round(alive, 4),
            rate=open_.rate if open_.level is not None else None, level=open_.level,
            flags=[f for f in order if f in flags]))

    # ---------------------------------------------------------------- walk

    def points(self, f0: float, f1: float) -> list[Candidate | None]:
        """Decision points in [f0, f1): None for f0, then the candidates (ruling: a non-forced
        candidate less than MIN_BEATS beats after the previous point or before f1 is skipped)."""
        pts: list[Candidate | None] = [None]
        last, p1 = f0, self.beats.pos(f1)
        lo = int(np.searchsorted([c.t for c in self.cands], f0 + _EPS, "left")) if self.cands else 0
        for c in self.cands[lo:]:
            if c.t >= f1 - _EPS:
                break
            if c.t <= last + _EPS:
                continue  # duplicate time (a forced cut sorts first)
            if not c.forced:
                pc = self.beats.pos(c.t)
                if pc - self.beats.pos(last) < MIN_BEATS - _EPS or p1 - pc < MIN_BEATS - _EPS:
                    continue
            pts.append(c)
            last = c.t
        return pts

    def interval(self, f0: float, f1: float, next_fixed: Shot | None) -> None:
        pts = self.points(f0, f1)
        avoid_end = None
        if next_fixed is not None and next_fixed.recording_id is not None:  # not black
            avoid_end = next_fixed.camera_id
        open_: _Open | None = None
        for i, c in enumerate(pts):
            p = f0 if c is None else c.t
            q = pts[i + 1].t if i + 1 < len(pts) else f1
            first = c is None
            forced = first or c.forced
            part = self.part_at(p)
            part_id = c.part_id if c is not None else (part.id if part else None)
            targ = self.targets_at(part_id, p)
            cov = {}
            for tr in self.tracks:
                rid = covers(tr, p, q, self.recs)
                if rid is not None:
                    cov[tr.camera_id] = rid
            nz = [x for x in cov if targ.get(x, 0.0) > 0]
            pool = nz or list(cov)
            zero_only = bool(cov) and not nz
            screen = self.seq[-1] if self.seq else None
            cur = open_.cam if open_ is not None else None
            avoid = avoid_end if q >= f1 - _EPS else None
            # never onto the camera of the fixed shot this one may run into, unless nothing else can
            # be on screen (a cut onto it would be a hold anyway)
            others = [x for x in pool if x != screen and x != avoid]
            can_hold = (not first and cur is not None and cur in pool and cov[cur] == open_.rid
                        and not (cur == avoid and others))

            if first:
                kind: CutKind = "start" if f0 <= self.t0 + _EPS else "lock"
            else:
                kind = c.kind
            rate = c.rate if c is not None else self.beats.rate_at(p)

            cut, cam, rid, nf = True, None, None, False
            if not pool:
                part_cam = self.partial(p, q, {screen, avoid} - {None})
                if part_cam is None:  # nobody has any footage here
                    cut = open_ is None or open_.cam is not None
                    nf = True
                elif open_ is not None and (open_.cam, open_.rid) == part_cam:
                    cut = False  # the camera on screen keeps the most picture: extend, flagged
                    open_.flags.add("no_footage")
                    open_.flags.discard("held_ratio")
                else:
                    (cam, rid), nf = part_cam, True
            elif first:
                cam = self.pick(others or [x for x in pool if x != screen] or pool, p, q, targ, len(cov))
            elif not forced and can_hold and others and self._gap_hold(p, q, pool, targ, open_):
                cut = False  # flagged held_unsure on close
                open_.flags.discard("held_ratio")  # its length is now down to the unsure span
            elif not forced and can_hold and others and self._ratio_hold(p, q, pool, targ, open_):
                cut = False
                open_.flags.add("held_ratio")
            elif (not forced and can_hold and len(others) == 1 and self.rng.random() < VARY
                  and self.beats.pos(q) - self.beats.pos(open_.start) <= 2 * open_.rate + _EPS):
                cut = False  # one camera to cut to: the seed varies where the cuts fall instead
            elif others:
                cam = self.pick(others, p, q, targ, len(cov), opener=kind == "drop")
            elif can_hold:
                cut = False  # nobody else (but the next fixed shot's camera) has footage: hold
                open_.flags.discard("held_ratio")  # its length is now down to coverage, not ratios
            else:  # only the next fixed shot's camera, or the one on screen on another recording
                cam = self.pick([x for x in pool if x != screen] or pool, p, q, targ, len(cov))
            if cut:
                if open_ is not None:
                    self.close(open_, p)
                if cam is not None and rid is None:
                    rid = cov.get(cam)
                # a rate-placed cut (on a beat, or nudged onto a kick) keeps its reason; forced, start and lock don't
                placed = c is not None and not c.forced and kind in ("beat", "kick")
                open_ = _Open(start=p, cam=cam, rid=rid, cut=kind, part_id=part_id, rate=rate,
                              level=c.level if placed else None)
                if nf:
                    open_.flags.add("no_footage")
                elif cam is not None and zero_only:
                    open_.flags.add("only_footage")
                    self.zero_used.add(cam)
                self.seq.append(cam)
            self.account(p, q, open_.cam)
        if open_ is not None:
            self.close(open_, f1)

    def run(self, fixed: Sequence[Shot]) -> list[Shot]:
        if self.span is not None:  # fixed shots outside the span are not this edit's
            fixed = [x for x in fixed if x.end > self.t0 + _EPS and x.start < self.t1 - _EPS]
            if any(x.start < self.t0 - _EPS or x.end > self.t1 + _EPS for x in fixed):
                raise ValueError("a fixed shot crosses the span's edge")
        fx = sorted(fixed, key=lambda x: x.start)
        for x, y in zip(fx, fx[1:]):
            if y.start < x.end - _EPS:
                raise ValueError("fixed shots overlap")
        cursor = self.t0
        for nxt in [*fx, None]:
            f1 = nxt.start if nxt is not None else self.t1
            if f1 - cursor > _EPS:
                self.interval(cursor, f1, nxt)
            if nxt is not None:
                self.out.append(nxt)
                black = nxt.recording_id is None  # a partial-picture shot is on screen
                self.seq.append(None if black else nxt.camera_id)
                if not black:
                    self.account(nxt.start, nxt.end, nxt.camera_id)
                cursor = nxt.end
        # a generated no-footage shot names the camera that comes back after it
        for i in sorted(self.generated):
            sh = self.out[i]
            if "no_footage" in sh.flags and sh.camera_id is None:
                nxt = self.out[i + 1] if i + 1 < len(self.out) else None
                cam = nxt.camera_id if nxt is not None else None
                self.out[i] = sh.model_copy(update={"camera_id": cam})
        return self.out

    # ---------------------------------------------------------------- stats & notes

    def stats(self, shots: list[Shot]) -> EditStats:
        dur = sum(s.end - s.start for s in shots)
        alive = sum(s.alive * (s.end - s.start) for s in shots) / dur if dur > 0 else 0.0
        lens = [self.beats.pos(s.end) - self.beats.pos(s.start) for s in shots]
        shares = []
        on = {c: 0.0 for c in self.ids}
        nf = {c: 0.0 for c in self.ids}
        for s in shots:
            if s.camera_id not in on:
                continue
            dark = sum(t1 - t0 for t0, t1, _ in self.dark(s))
            on[s.camera_id] += s.end - s.start - dark  # the picture portion
            nf[s.camera_id] += dark  # the portion without picture
        for c in self.ids:
            shares.append(CameraShare(camera_id=c, target=self.global_t[c],
                                      actual=on[c] / (self.t1 - self.t0) if self.t1 > self.t0 else 0.0,
                                      no_footage_s=round(nf[c], 6)))
        return EditStats(alive=int(round(100 * alive)), shots=len(shots),
                         median_shot_beats=round(float(np.median(lens)), 2) if lens else 0.0, shares=shares)

    def dark(self, s: Shot) -> list[tuple[float, float, bool]]:
        """The stretches of a `no_footage` shot without picture from its own recording (all of a
        black shot), each with whether another camera has picture there."""
        if "no_footage" not in s.flags:
            return []
        ref = self.pic.get(s.camera_id) if s.recording_id is not None else None
        if ref is None:
            ref = next(iter(self.pic.values()), None)
        if ref is None or not len(ref.bt):
            return [(s.start, s.end, False)]
        runs = []
        for i, j in ref.bad(s.start, s.end, s.recording_id):
            t0 = max(s.start, float(ref.bt[i]))
            t1 = min(s.end, float(ref.bt[j])) if j < len(ref.bt) else s.end
            others = s.recording_id is not None and any(
                p.usable[i:j].any() for c, p in self.pic.items() if c != s.camera_id)
            if t1 > t0 + _EPS:
                runs.append((t0, t1, others))
        return runs

    def gaps(self, shots: list[Shot]) -> list[tuple[str, str | None, float, float]]:
        """The stretches without picture inside `no_footage` shots, merged across shots:
        ("no_footage", None, t0, t1) where no camera has a usable picture, ("no_cut_point", camera,
        t0, t1) where another camera does but there is no cut point to reach it."""
        out: list[tuple[str, str | None, float, float]] = []
        for s in shots:
            for t0, t1, others in self.dark(s):
                code, cam = ("no_cut_point", s.camera_id) if others else ("no_footage", None)
                if out and out[-1][0] == code and out[-1][1] == cam and abs(out[-1][3] - t0) < 1e-6:
                    out[-1] = (code, cam, out[-1][2], t1)
                else:
                    out.append((code, cam, t0, t1))
        return out

    def has_picture(self, tr: CamTrack) -> bool:
        """Whether the camera has any usable picture in the edit's time (the set, or the span)."""
        if self.span is None:
            return bool(tr.usable.any())
        bt = tr.beat_times
        a = max(int(np.searchsorted(bt, self.t0, "right")) - 1, 0)
        b = int(np.searchsorted(bt, self.t1, "left"))
        return bool(np.asarray(tr.usable)[a:b].any())

    def covered_drops(self, shots: list[Shot]) -> list[EditNote]:
        """A note for each drop cut (a forced candidate) that falls inside a locked shot: the lock is
        kept whole, so the drop gets no cut until it is unlocked."""
        out = []
        locked = [x for x in shots if x.locked]
        for c in self.cands:
            if c.kind not in ("drop", "kick") or not c.forced or not self.t0 < c.t < self.t1:
                continue
            x = next((x for x in locked if x.start + _EPS < c.t < x.end - _EPS), None)
            if x is not None:
                out.append(EditNote(code="lock_covers_drop",
                                    text=NOTE_LOCK_COVERS_DROP.format(t0=_mmss(x.start), t=_mmss(c.t))))
        return out

    def notes(self, shots: list[Shot]) -> list[EditNote]:
        notes = []
        if sum(1 for t in self.tracks if self.has_picture(t)) == 1:
            notes.append(EditNote(code="one_camera", text=NOTE_ONE_CAMERA))
        if not self.cands or (self.span is not None
                              and not any(self.t0 < c.t < self.t1 for c in self.cands)):
            notes.append(EditNote(code="no_cuts", text=NOTE_NO_CUTS))
        for code, cam, t0, t1 in self.gaps(shots):
            if code == "no_footage":
                text = NOTE_NO_FOOTAGE.format(t0=_mmss(t0), t1=_mmss(t1))
            else:
                text = NOTE_NO_CUT_POINT.format(camera=cam, t0=_mmss(t0), t1=_mmss(t1))
            notes.append(EditNote(code=code, text=text, camera_id=cam))
        held: list[tuple[float, float]] = []  # where a frame holds (setcut.edit.picture), merged across shots
        for x in shots:
            if "held_frame" in x.flags:
                if held and abs(held[-1][1] - x.start) < 1e-6:
                    held[-1] = (held[-1][0], x.end)
                else:
                    held.append((x.start, x.end))
        notes += [EditNote(code="held_frame", text=NOTE_HELD_FRAME.format(t0=_mmss(a), t1=_mmss(b))) for a, b in held]
        for c in self.ids:
            if c in self.zero_used:
                notes.append(EditNote(code="zero_only", text=NOTE_ZERO_ONLY, camera_id=c))
        notes += self.covered_drops(shots)
        usable = [t.camera_id for t in self.tracks if self.has_picture(t)]
        if len(usable) == 2:
            actual = {sh.camera_id: sh.actual for sh in self.stats(shots).shares}
            for c in usable:
                t = self.global_t[c]
                if t > UNREACHABLE_TWO and actual[c] < t - UNREACHABLE_SHORT - 1e-9:
                    notes.append(EditNote(code="ratio_unreachable", text=NOTE_UNREACHABLE, camera_id=c))
        return notes


def generate(
    a: EffectiveAnalysis,
    tracks: list[CamTrack],
    recs: dict[str, tuple[float, float]],
    s: EditSettings,
    seed: int,
    duration: float,
    fixed: Sequence[Shot] = (),
    *,
    inputs_hash: str = "",
    span: tuple[float, float] | None = None,
    owner: Mapping[str, str] | None = None,
) -> Edit:
    """A full, contiguous edit over [0, duration], or over `span` (a clip's edit: its first shot
    starts at span[0], its last ends at span[1], shares are of the span). `fixed` (locks, and for a
    range re-roll every shot outside the range) is kept exactly; its edges are forced cuts. With a
    span, fixed shots outside it are ignored (one crossing its edge is refused)."""
    g = _Gen(a, tracks, recs, s, seed, duration, span)
    # every moment shows a camera's picture: a cut past its camera's file is handed over (setcut.edit.picture)
    shots = ensure_picture(g.run(fixed), recs, owner if owner is not None else _owner(tracks))
    return Edit(created_at=datetime.now(UTC), seed=seed, inputs_hash=inputs_hash, settings=s,
                shots=shots, stats=g.stats(shots), notes=g.notes(shots))


def _owner(tracks: list[CamTrack]) -> dict[str, str]:
    """Recording id -> camera id, from the recordings the tracks put on air (when the project's own list isn't given)."""
    return {r: t.camera_id for t in tracks for r in t.rec_at if r}


def reroll_range(prev: Edit, start: float, end: float) -> list[Shot]:
    """The shots to keep fixed when re-rolling [start, end): every locked shot plus every shot
    entirely outside the range widened to whole shots."""
    hit = [s for s in prev.shots if s.end > start + _EPS and s.start < end - _EPS]
    if not hit:
        return list(prev.shots)
    w0, w1 = min(s.start for s in hit), max(s.end for s in hit)
    return [s for s in prev.shots if s.locked or s.end <= w0 + _EPS or s.start >= w1 - _EPS]


def restat(
    a: EffectiveAnalysis,
    tracks: list[CamTrack],
    recs: dict[str, tuple[float, float]],
    s: EditSettings,
    duration: float,
    shots: list[Shot],
    span: tuple[float, float] | None = None,
) -> tuple[EditStats, list[EditNote]]:
    """Stats and (gap, one-camera, no-cuts) notes for shots changed by hand, computed exactly as
    `generate` does (over `span` for a clip's edit). `zero_only` notes come from the walk and are
    not recomputed here."""
    g = _Gen(a, tracks, recs, s, 0, duration, span)
    return g.stats(shots), g.notes(shots)


def alive_over(track: CamTrack, t0: float, t1: float) -> float:
    """Time-weighted alive of one camera over [t0, t1), as stored on a shot."""
    return _Alive(track).over(t0, t1)
