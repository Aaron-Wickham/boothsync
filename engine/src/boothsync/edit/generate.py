"""The auto-cut generator: camera assignment, locks and re-cut (pure, synchronous).

Cuts only ever land on `cadence.candidates` (confident beats, timed drops, kick cuts), on the
edges of fixed shots (locks, or the kept shots of a range re-cut) and at 0 (for a clip's edit,
the start of its span). The generator walks the candidates in time order over the free intervals
between fixed shots. At each one the cameras with footage for [this cut, next candidate) that
differ from the camera on screen are scored by how far each is behind its ratio target (within
the song and within the current drop-to-drop stretch of it), how alive its footage is there and
whether it would repeat the pattern of the last shots; the pick is drawn from those scores, so
the order is not a rotation.

Shot lengths come from a rhythm laid out before the cameras are picked (`_Rhythm`): each shot runs
half, one, one and a half or two times its rate (never under MIN_BEATS), every 8-bar phrase line
(16 bars where two shots of the rate are longer) and every change of part is a cut, and no three
shots of one length run in a row where there is a choice. The seed's own row of the beat a shot
starts on draws its length: a shot that ends on a bar's start (more so on a four-bar line) is
likelier than one that leaves the bar, and the further a section's shots have run from their rate,
the harder the draw pulls back, so they average the rate (a verse a little over it and steadier, a hook
a little under it and more uneven: `KIND_LENGTHS`). With `pace_from_energy` the bars under it
tilt the draw (busier than the part's typical bar: shorter; calmer: longer). A rate of MIN_BEATS the
user set has nothing shorter to mix in: it cuts evenly. A build cuts on every one of its candidates
(it keeps its speed-up, the last bar the fastest); a drop opens on a longer shot (`hero_drops`: two
bars, three where its rate is two; else its rate), then cuts at its rate or faster. The walk cuts on
the planned candidates and holds through the others (the half-rate ones are candidates only for that).
Ratios lengthen a shot (flagged `held_ratio`, up to HOLD_MAX x the rate of the beat it is held at)
only for a camera whose target no order of cuts can reach: more than half the mix.

No ping-pong: with a third camera to go to, two cameras swap at most once (A B A, then the third),
and even that is made unlikely; now and then it happens, since never would make three cameras a fixed
rotation. The third camera must be one the edit wants there: with picture, not at 0 %, not ruled out
by the role rules, and not one the mix keeps rare (PING_SHARE) that has had its share. A drop's
opener is picked for the drop, not for this, and the pattern starts over there; the camera a
drop should open on is kept off the last shot before one, so it can open it.

A span through beat-unsure time with no cut point, longer than one nominal shot, stays with the
camera on screen when it is still furthest behind once the span is counted (a cut would only
hand the span over). Where no camera has footage the span becomes one shot flagged
`no_footage`, never a camera shown without footage.

The seed's randomness is a table with one row per grid beat, and the ratio accounting starts
again at every song: a decision reads only its own beat's row and its own song's shots, so a
hand-picked shot or a re-cut range changes the cuts around it and leaves the other songs alone.
With three cameras or more a song is cut the same whatever is on screen when it starts: when its own first
camera is already there, another stands in for that one shot (`stand_in`).

Cut features, from the edit settings:
- hero drops: a drop's first shot prefers a DJ / decks camera, without one the side of the booth, and without
  that a camera with the DJ in frame (the people check). With two of them the one that didn't open the song's
  last drop goes first; with one, it opens every drop. The
  shot plan's own favourite in drops opens where there is no such camera, and always under the crowd plan.
- role rules: a crowd camera only while its crowd moves (footage check), a crowd shot no longer
  than its rate (two bars where that is less, and never over CROWD_MAX beats), and a wide shot again
  after WIDE_AFTER shots without one.
- strobe: the last bar before a drop flips between two cameras on every (sure) beat.

Opening (the set's start, in the full set or a clip from 0): the first shot is the steadiest wide camera (a camera with role wide when
one covers the opening, else the least shaky, then the one with the DJ in frame most) and holds at least
OPEN_BEATS beats (8 bars) unless a drop cuts it or its picture ends.

Cuts land only on picture a camera has past its start-up and before its stop frames (`cut_recs`,
boothsync.edit.guard.trimmed); with `bad`, `ensure_picture` keeps every shot off bad picture and slivers.

The same camera never jumps: a cut always changes camera. Where only the camera on screen has picture
the walk doesn't cut at all, so that stretch is one long shot however long it runs (there were
punch-ins, same-camera cuts to a tighter crop: gone). Whatever else would put one camera on two shots
in a row (a hand-over, a fixed shot's neighbour, the strobe) is made one shot by `ensure_picture`
(boothsync.edit.picture), which every edit goes through.
"""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from functools import lru_cache
from dataclasses import dataclass, field
from datetime import UTC, datetime

import numpy as np
from numpy.random import PCG64, Generator

from boothsync.analysis.effective import EffectiveAnalysis, _containing
from boothsync.analysis.grid import CONF_THRESHOLD
from boothsync.edit.cadence import MIN_BEATS, RATE, Candidate, candidates, rate_per_beat
from boothsync.edit import plans
from boothsync.edit.footage import CamTrack, covers
from boothsync.edit.picture import ensure_picture, whole_shots
from boothsync.edit.models import (
    CameraShare,
    CutKind,
    Edit,
    EditNote,
    EditStats,
    Shot,
    ShotFlag,
)
from boothsync.project.models import EditSettings

HOLD_MAX = 3  # a ratio hold keeps a shot at most this many times the rate where it is held
DEFICIT_GAIN = 4.0
ALIVE_FLOOR = 0.25
PICK_SHARP = 6.0  # how firmly the pick follows the scores (0 = any camera, large = always the best)
RETURN_PENALTY = 0.3  # odds of the camera on screen two shots ago, when a third camera is there for the cut
PING_PONG = -1e4  # log-odds for a second swap in a row (A B A B): only when no third camera is there
PING_SHARE = 0.125  # a third camera with less of the mix than this breaks a swap only while it is behind its target
SAVE_PENALTY = 0.03  # odds of the plan's drop camera on the last shot before a drop
PATTERN_PENALTY = 0.03  # a pick that would repeat the last three shots in the same order
NEEDS_HOLD = 0.5  # a target above this share of the mix is out of reach of the pick alone: its shots run longer
DROP_OPEN = 8  # a shot starting within this many beats after a drop cut is never held: the drop opens at its rate
PRIOR_BEATS = 16  # the accounting starts each song and stretch as if this much were already on target
PARTIAL_NEAR = 0.10  # a partial-picture pick prefers a camera off screen within 10 % of the best
ROLE_ORDER = {"dj_face": 0, "crowd": 1, "booth": 2, "behind_dj": 3, "decks": 4, "wide": 5, "other": 6}
UNREACHABLE_TWO = 0.72  # with two cameras and the HOLD_MAX cap, targets above this may not be met
UNREACHABLE_SHORT = 0.05  # ... and the note shows when the share falls this far short
# the rhythm: odds of a shot of half, one, one and a half and two times the rate, before anything tilts them
LEN_WEIGHTS = (0.32, 0.34, 0.17, 0.17)
# ... and in a verse (steadier) and a hook (short shots against long ones), with how long their shots run on average, in
# rates: the two share the groove's rate and would cut alike. Only at the app's own rate, never at one the user set
KIND_LENGTHS = {"verse": ((0.12, 0.45, 0.23, 0.20), 1.15), "hook": ((0.50, 0.18, 0.08, 0.24), 0.85)}
AVERAGE_GAIN = 1.0  # how hard the draw pulls a section's shots back to their rate, per rate they are off
AVERAGE_MAX = 3.0  # ... counted up to this many rates
OFF_BAR = 0.35  # odds of a shot that ends inside a bar
FOUR_BARS = 1.5  # ... and of one that ends on a four-bar line
OPENER_BEATS = 8  # a drop's first shot runs at least two bars, and longer than the drop's rate
PHRASE_BEATS = 32  # an 8-bar phrase: every line is a cut (16 bars where two shots of the rate run longer)
PACE_GAIN = 2.0  # how hard the bars' energy (against the part's typical bar) tilts the lengths
PACE_RANGE = (0.6, 1.6)
# the cameras a drop opens on, best first: the DJ's own, then the side of the booth (it shows the DJ too)
HERO_ROLES = (frozenset({"dj_face", "decks"}), frozenset({"booth"}))
HERO_GAIN = 12.0  # log-odds the DJ gets to open a drop under a plan: how far behind the others are hardly matters
HERO_PRESENT = 0.6  # a camera "has the DJ in frame" from this share of the time
CROWD_MOVE = 0.35  # a crowd camera whose movement (0-1, its own footage) is under this is not cut to
CROWD_STILL = -1e6  # log-odds for it: only when nothing else can be on screen
CROWD_MAX = 16  # beats: a crowd shot is no longer, nor longer than its rate (never a long shot)
CROWD_MIN = 8  # ... two bars are short enough whatever the rate
CROWD_LONG = -1e6  # log-odds for the crowd on a shot the rhythm made longer: only when nothing else can
WIDE_AFTER = 5  # shots without a wide one before a wide camera is all but sure to come back
WIDE_GAIN = 3.0
OPEN_BEATS = 32  # the opening shot holds at least 8 bars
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
    s = int(max(0.0, t))
    return f"{s // 3600}:{s // 60 % 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60}:{s % 60:02d}"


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


def plan_roles(tracks: Sequence[CamTrack]) -> dict[str, str]:
    """What each camera counts as for the shot plan: its role, or, for one nobody gave a role ("other"), the DJ's
    camera when the people check saw the DJ in it most of the time and not in every other such camera. So a plan
    steers the mix before any role is set."""
    out = {tr.camera_id: tr.role for tr in tracks}
    seen = {}
    for tr in tracks:
        v = tr.present[~np.isnan(tr.present)] if tr.role == "other" and tr.present is not None else ()
        if len(v):
            seen[tr.camera_id] = float(np.mean(v))
    dj = [c for c, x in seen.items() if x >= HERO_PRESENT]
    if len(dj) < len(seen):
        out |= dict.fromkeys(dj, "dj_face")
    return out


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
    swap: list[str] = field(default_factory=list)  # the cameras to show in place of `cam`, best first (see `stand_in`)


class _Energy:
    """Per-bar energy (kick and loudness, as Motion reads it) against the typical bar of its part."""

    def __init__(self, a: EffectiveAnalysis, bars):
        self.a = a
        self.starts = np.array([b.start for b in bars], float)
        e = np.array([(b.kick + b.loudness) / 2 for b in bars], float)
        self.cum = np.concatenate(([0.0], np.cumsum(e)))
        self._typ: dict = {}

    def _span(self, t0: float, t1: float) -> tuple[int, int]:
        n = len(self.starts)
        i0 = min(max(int(np.searchsorted(self.starts, t0 + _EPS, "right")) - 1, 0), max(n - 1, 0))
        return i0, min(max(int(np.searchsorted(self.starts, t1 - _EPS, "left")), i0 + 1), n)

    def ratio(self, t0: float, t1: float) -> float:
        """Mean bar energy over [t0, t1) over the part's median bar; 1 without bars."""
        if not len(self.starts):
            return 1.0
        part = _containing(self.a.parts, t0)
        key = (part.start, part.end) if part is not None else None
        if key not in self._typ:
            i0, i1 = self._span(*key) if key else (0, len(self.starts))
            d = np.diff(self.cum[i0:i1 + 1])
            self._typ[key] = float(np.median(d)) if len(d) else 0.0
        ref = self._typ[key]
        i0, i1 = self._span(t0, t1)
        if ref <= _EPS or i1 <= i0:
            return 1.0
        return float((self.cum[i1] - self.cum[i0]) / (i1 - i0) / ref)


@lru_cache(maxsize=4096)
def _fits(rest: int, last: int, run: int, parts: tuple[int, ...]) -> bool:
    """Whether `rest` beats split into `parts` with no three equal in a row after a run of `run` x `last`."""
    if rest == 0:
        return True
    return any(x <= rest and not (x == last and run >= 2) and _fits(rest - x, x, run + 1 if x == last else 1, parts)
               for x in parts)


class _Rhythm:
    """The planned cuts (see the module docstring): which candidates the walk cuts on."""

    def __init__(self, g: "_Gen", u: np.ndarray):
        self.g, self.u = g, u
        self.planned: set[tuple[float, int]] = set()
        kind_of = g.mix.kind_of
        lens: list[int] = []
        cur: Candidate | None = None
        target = 0
        over = 0.0  # how far this section's shots have run past their rate so far, in rates
        opened = False  # the shot on screen opened a drop
        for c in g.cands:
            kind = kind_of.get(c.part_id)
            n = c.beat - cur.beat if cur is not None else 0
            if cur is not None and not c.forced:
                if n < MIN_BEATS:
                    continue
                line = not c.half and c.step % self.phrase(c.rate) == 0
                build = kind == "build" and not c.half
                if not (build or line or c.part_id != cur.part_id or n >= target):
                    continue
            self.planned.add((c.t, c.beat))
            if cur is not None:
                lens.append(n)
                over += n / cur.rate - self.lengths(cur)[1]
                if (c.part_id, c.rate) != (cur.part_id, cur.rate):
                    over = 0.0
            opener = c.kind == "drop" and c.forced
            cur, target = c, self.opener(c) if opener else self.length(c, lens, over, short=opened)
            opened = opener

    @staticmethod
    def phrase(rate: int) -> int:
        return max(PHRASE_BEATS, 2 * rate)

    def lengths(self, c: Candidate) -> tuple[tuple[float, ...], float]:
        """The odds of each length for a shot starting at `c`, and the average its section keeps to, in rates."""
        return KIND_LENGTHS.get(self.g.mix.kind_of.get(c.part_id) if c.level == "set" else None, (LEN_WEIGHTS, 1.0))

    def opener(self, c: Candidate) -> int:
        """The beats a drop's first shot is planned to run (`hero_drops`): two bars, or the first
        half-rate step past its rate, so it always holds longer than the cuts it opens; its rate
        where that is long already."""
        r = c.rate
        if not self.g.s.hero_drops or r >= CROWD_MAX:
            return r
        unit = r // 2 if r % 2 == 0 and r // 2 >= MIN_BEATS else r
        return next(x for x in range(unit, 4 * CROWD_MAX, unit) if x >= OPENER_BEATS and x > r)

    def length(self, c: Candidate, lens: list[int], over: float = 0.0, short: bool = False) -> int:
        """The beats the shot starting at `c` is planned to run. `over`: how many rates the section's
        shots have run past their rate so far. `short`: no longer than the rate (after a drop's opener)."""
        g, r = self.g, c.rate
        ph = self.phrase(r)
        rem = ph - c.step % ph
        if g.mix.kind_of.get(c.part_id) == "build" or (r <= MIN_BEATS and c.level != "set"):
            return r
        half = r // 2 if r % 2 == 0 and r // 2 >= MIN_BEATS else 0
        odds = self.lengths(c)[0]
        w = {r: odds[1], 2 * r: odds[3]}
        if half:
            w |= {half: odds[0], 3 * half: odds[2]}
        parts = tuple(sorted(w))
        last, run = (lens[-1], 1) if lens else (0, 0)
        while run < len(lens) and lens[-1 - run] == last:
            run += 1
        # lengths that fit the phrase and leave a rest that still fits it with no three equal in a row
        opts = [x for x in parts if x <= rem and not (x == last and run >= 2)
                and _fits(rem - x, x, run + 1 if x == last else 1, parts)]
        if not opts:
            opts = [x for x in parts if x <= rem and _fits(rem - x, x, 3, parts)] or [x for x in parts if x <= rem]
        if short:
            opts = [x for x in opts if x <= r] or opts
        if not opts:
            return max(rem, MIN_BEATS)
        tilt = 1.0
        if g.s.pace_from_energy and g.energy is not None:
            tilt = min(max(g.energy.ratio(c.t, c.t + r * g.beats.period), PACE_RANGE[0]), PACE_RANGE[1])
        pull = AVERAGE_GAIN * min(max(over, -AVERAGE_MAX), AVERAGE_MAX)
        row = self.u[min(c.beat, len(self.u) - 1)]
        best, key = opts[0], -math.inf
        for x in opts:
            lw = math.log(w[x]) - pull * (x / r - 1)
            if x != r:
                lw += (PACE_GAIN if x < r else -PACE_GAIN) * math.log(tilt)
            if (c.step + x) % 4:
                lw += math.log(OFF_BAR)
            elif (c.step + x) % 16 == 0:
                lw += math.log(FOUR_BARS)
            u = float(row[parts.index(x)])  # each length its own column, so a choice that goes leaves the others' draw
            k = lw - math.log(-math.log(min(max(u, 1e-12), 1 - 1e-12)))
            if k > key:
                best, key = x, k
        return best

    def has(self, c: Candidate | None) -> bool:
        return c is not None and (c.t, c.beat) in self.planned

    def end_after(self, t: float) -> float | None:
        """The first planned cut after `t` (None: none)."""
        if not hasattr(self, "_times"):
            self._times = sorted(x for x, _ in self.planned)
        i = int(np.searchsorted(self._times, t + _EPS, "right"))
        return self._times[i] if i < len(self._times) else None


class _Gen:
    def __init__(self, a, tracks, recs, s, seed, duration, span=None, bars=()):
        self.a, self.recs, self.s, self.duration = a, recs, s, duration
        self.span = span  # (t0, t1) for a clip's edit; None = the whole set, [0, duration]
        self.t0, self.t1 = span if span is not None else (0.0, duration)
        self.tracks = list(tracks)
        self.by_id = {t.camera_id: t for t in self.tracks}
        self.ids = [t.camera_id for t in self.tracks]
        self.alive = {t.camera_id: _Alive(t) for t in self.tracks}
        self.pic = {t.camera_id: _Picture(t) for t in self.tracks}
        self.beats = _Beats(a, s)
        self.cands = candidates(a, s, halves=True)
        # the seed's randomness, one row per grid beat and one column per camera: a decision reads
        # its own beat's row whatever was decided before it, so a change elsewhere never shifts it
        self.noise = Generator(PCG64(seed)).gumbel(size=(len(self.beats.t) + 1, max(len(self.ids), 1)))
        self.col = {c: j for j, c in enumerate(self.ids)}
        self.roles = plan_roles(self.tracks)
        self.mix = MixTargets(a, s, self.ids, self.roles)
        self.global_t = self.mix.whole
        self.vis_t = np.sort([d.t for d in a.drops if d.visible])
        self.song_t = np.array([x.start for x in a.songs], float)
        self.drop_cuts = np.array([c.t for c in self.cands if c.forced and c.kind in ("drop", "kick")], float)
        self.prior = PRIOR_BEATS * self.beats.period
        self.acc: dict[tuple, dict[str, float]] = {}  # seconds on screen per camera, per song and per stretch of it
        self.out: list[Shot] = []
        self.generated: set[int] = set()  # indices into out of generated (not fixed) shots
        self.seq: list[str | None] = []  # camera of every shot so far (None = no footage)
        self.song_seq = False  # `seq` began at a song's start
        self.lens: list[int] = []  # length in beats of every shot so far
        self.zero_used: set[str] = set()
        self.energy = _Energy(a, bars) if bars else None
        nb = len(self.beats.t) + 1
        rng = Generator(PCG64([seed, 0x5E7C]))  # the cut features' own stream: the picks' table stays as it was
        self.u_len, self.u_feat = rng.random(size=(nb, len(LEN_WEIGHTS))), rng.random(size=(nb, 3))
        self.rhythm = _Rhythm(self, self.u_len)
        self.openers: dict[int, str] = {}  # song index -> the camera that opened its last drop
        self.has_wide = any(t.role == "wide" for t in self.tracks)
        self.realign: int | None = None  # the song whose two cameras hold once to take turns again
        self.opener, self.open_end = self._opener()

    # ---------------------------------------------------------------- helpers

    def _opener(self) -> tuple[str | None, float]:
        """The full set's opening camera and the time it holds until (see the module docstring)."""
        if self.t0 > _EPS or not self.tracks:  # the set's own opening (a clip from 0 opens the same way)
            return None, self.t0
        p0 = self.beats.pos(self.t0)
        bt = self.beats.t
        target = p0 + OPEN_BEATS
        if len(bt) > target:
            t_end = float(np.interp(target, np.arange(len(bt), dtype=float), bt))
        else:
            t_end = self.t0 + OPEN_BEATS * self.beats.period
        t_end = min(t_end, self.t1)
        part = self.part_at(self.t0)
        targ = self.targets_at(part.id if part else None, self.t0)
        able = [tr for tr in self.tracks if covers(tr, self.t0, t_end, self.recs) is not None]
        able = [tr for tr in able if targ.get(tr.camera_id, 0.0) > 0] or able
        if not able:
            return None, self.t0

        def key(tr: CamTrack):
            shake = self._mean(tr.shake, tr, self.t0, t_end)
            present = self._mean(tr.present, tr, self.t0, t_end)
            return (tr.role != "wide", shake if shake is not None else math.inf,
                    -(present if present is not None else 0.0), role_rank(tr.role))

        return min(able, key=key).camera_id, t_end

    def part_at(self, t: float):
        return _containing(self.a.parts, t)

    def stretch_of(self, t: float) -> int:
        return int(np.searchsorted(self.vis_t, t + _EPS, "right"))

    def targets_at(self, part_id: str | None, t: float) -> dict[str, float]:
        return self.mix.at(part_id, t)

    def groups(self, t: float) -> tuple[tuple, tuple]:
        """The two accounts a moment counts toward: its song, and its drop-to-drop stretch of that
        song. Both start again at a song's start, so no song's cuts depend on another's."""
        song = int(np.searchsorted(self.song_t, t + _EPS, "right"))
        return ("song", song), ("stretch", song, self.stretch_of(t))

    def account(self, t0: float, t1: float, cam: str | None) -> None:
        if cam is None or cam not in self.col or t1 <= t0:
            return
        for g in self.groups(t0):
            acc = self.acc.setdefault(g, {})
            acc[cam] = acc.get(cam, 0.0) + t1 - t0

    def deficits(self, t: float, pool: list[str], targ: dict[str, float], span: float = 0.0) -> dict[str, float]:
        """Each camera's deficit (target minus share, in the song and in the current stretch) if it
        were given the next `span` seconds (0 = as things stand). Each account counts as if `prior`
        seconds were already on target, so the first shots of a song don't swing it."""
        out = dict.fromkeys(pool, 0.0)
        for g in self.groups(t):
            acc = self.acc.get(g, {})
            tot = sum(acc.values()) + span + self.prior
            for c in pool:
                out[c] += 0.5 * (targ[c] - (acc.get(c, 0.0) + span + targ[c] * self.prior) / tot)
        return out

    def row(self, c: Candidate | None, t: float) -> np.ndarray:
        """The seed's random numbers for the decision at `c` (at `t`, when it is no candidate)."""
        if c is not None:
            return self.noise[c.beat]
        return self.noise[int(np.clip(round(self.beats.pos(t)), 0, len(self.noise) - 1))]

    def needs_hold(self, cam: str, pool: list[str], targ: dict[str, float]) -> bool:
        """The camera's target is over half the mix of `pool`: cut to every other time it still
        falls short, so only longer shots get it there."""
        tot = sum(targ[x] for x in pool)
        return tot > 0 and cam in targ and targ[cam] / tot > NEEDS_HOLD + _EPS

    def keys(self, choices: list[str], row: np.ndarray, t0: float, t1: float, targ: dict[str, float],
             pool: list[str], ncover: int, opener: bool = False) -> dict[str, float]:
        """Each camera's log chance of being cut to, plus its random number for this beat: the
        highest is the pick (a draw from those chances that stays put when the others change)."""
        # the first shot of a drop: the DJ, or the camera the plan favours most in drops, when it can
        fav, heroes = self.drop_favourites(choices, t0, t1) if opener else (None, False)
        # the last shot before one: not that camera, or it couldn't open the drop (a cut changes camera)
        save, saved = None, False
        end = self.rhythm.end_after(t0)  # the shot's planned end: the next place to cut can be well before the drop
        if self.s.plan != "even" and not opener and end is not None and self.before_drop(end):  # (even: the mix goes first)
            able = self.opener_choices(pool, end)
            save, saved = self.drop_favourites(able, end, end + OPENER_BEATS * self.beats.period)
        seq = self.seq
        d = self.deficits(t0, choices, targ, t1 - t0)
        bias = {c: self.feature_bias(c, t0, t1, self.needs_hold(c, pool, targ), opener)
                for c in choices}
        # a third camera to cut to instead of swapping two (see the module docstring)
        third = not opener and len(seq) >= 2 and any(
            c != seq[-2] and c not in (save or ()) and bias[c] > CROWD_LONG / 2
            and (targ[c] >= PING_SHARE - _EPS or d[c] > 0) for c in choices)
        logw = {}
        for c in choices:
            sc = DEFICIT_GAIN * d[c] + math.log(ALIVE_FLOOR + (1 - ALIVE_FLOOR) * self.alive[c].over(t0, t1))
            if fav and c in fav:
                sc += math.log(plans.OPENER_GAIN)
            sc *= PICK_SHARP
            if ncover >= 3 and not self.needs_hold(c, pool, targ):  # that one has to come back every other shot
                if third and c == seq[-2]:
                    # (a song's fourth shot never goes back to its second: the first may be shown on the camera of
                    # the third, see `stand_in`, and that would be a second swap)
                    twice = len(seq) >= 3 and seq[-1] == seq[-3] or len(seq) == 3 and self.song_seq
                    sc += PING_PONG if twice else math.log(RETURN_PENALTY)
                # the last three shots, about to be shown again in the same order
                if len(seq) >= 5 and c == seq[-3] and seq[-2:] == seq[-5:-3]:
                    sc += math.log(PATTERN_PENALTY)
            if fav and c in fav and heroes and self.s.plan != "even":
                sc += HERO_GAIN
            if save and c in save:
                sc += math.log(SAVE_PENALTY) - (HERO_GAIN if saved else 0.0)
            sc += bias[c]
            logw[c] = sc
        top = max(logw.values())
        norm = top + math.log(sum(math.exp(v - top) for v in logw.values()))
        return {c: logw[c] - norm + float(row[self.col[c]]) for c in choices}

    def drop_favourites(self, cams: list[str], t0: float, t1: float) -> tuple[set[str] | None, bool]:
        """The cameras of `cams` a drop opening over [t0, t1) goes to first (None when no camera stands out), and
        whether they are there for the DJ. With hero
        drops that is the DJ, whatever the plan favours in the rest of the drop, except under the plan that
        asks for the crowd."""
        plan = self.favourites(cams)
        if not self.s.hero_drops or (self.s.plan == "crowd" and plan):
            return plan, False
        # the DJ's own cameras; only without one, any with the DJ in frame (a wide shot has the DJ in it all night)
        heroes = next((h for roles in HERO_ROLES if (h := {c for c in cams if self.roles[c] in roles})), set())
        if not heroes:
            seen = {c: self._mean(self.by_id[c].present, self.by_id[c], t0, t1) for c in cams}
            heroes = {c for c, x in seen.items() if x is not None and x >= HERO_PRESENT}
        return (heroes, True) if heroes and len(heroes) < len(cams) else (plan, False)

    def favourites(self, cams: list[str]) -> set[str] | None:
        """The cameras of `cams` the plan favours most in drops; None when it favours none over the others."""
        if self.s.plan == "even":
            return None
        w = {c: plans.weight(self.s.plan, "drop", self.roles[c]) for c in cams}
        fav = {c for c in cams if w[c] >= max(w.values())}
        return fav if len(fav) < len(cams) else None

    def before_drop(self, t: float) -> bool:
        """Whether a drop's cut falls at `t`."""
        i = int(np.searchsorted(self.drop_cuts, t - _EPS))
        return i < len(self.drop_cuts) and self.drop_cuts[i] <= t + _EPS

    def _mean(self, arr: np.ndarray | None, tr: CamTrack, t0: float, t1: float) -> float | None:
        """Mean of a per-beat array over the beats touching [t0, t1), NaN skipped; None when unmeasured."""
        if arr is None or not len(tr.beat_times):
            return None
        a = max(int(np.searchsorted(tr.beat_times, t0 + _EPS, "right")) - 1, 0)
        b = min(max(int(np.searchsorted(tr.beat_times, t1 - _EPS, "left")), a + 1), len(arr))
        v = arr[a:b]
        v = v[~np.isnan(v)]
        return float(v.mean()) if len(v) else None

    def feature_bias(self, c: str, t0: float, t1: float, long_ok: bool = False, opener: bool = False) -> float:
        """Log-odds the role rules add to cutting to `c` over [t0, t1) (see the module docstring). `long_ok`: the camera's target needs long shots (a crowd
        plan's crowd camera), so a long shot is not held against it. `opener`: a drop's first shot, which
        is longer than the drop's rate by design (up to CROWD_MAX the crowd may open one)."""
        tr = self.by_id[c]
        out = 0.0
        if self.s.role_rules:
            if tr.role == "crowd":
                mv = self._mean(tr.movement, tr, t0, t1)
                if mv is not None and mv < CROWD_MOVE:
                    out += CROWD_STILL
                end = self.rhythm.end_after(t0)
                most = CROWD_MAX if opener else min(CROWD_MAX, max(CROWD_MIN, self.beats.rate_at(t0)))
                if not long_ok and end is not None and self.beats.beats(t0, end) > most + _EPS:
                    out += CROWD_LONG  # the rhythm has a long shot here: not for the crowd
            if self.has_wide and tr.role == "wide":
                run = 0
                for x in reversed(self.seq):
                    if x is None or self.by_id[x].role == "wide":
                        break
                    run += 1
                if run >= WIDE_AFTER:
                    out += WIDE_GAIN
        return out

    def song_of(self, t: float) -> int:
        return int(np.searchsorted(self.song_t, t + _EPS, "right"))

    def opener_choices(self, choices: list[str], t: float) -> list[str]:
        """A drop's opener is not the camera that opened the song's last drop when another can, unless it is the
        only one there for the DJ ("each drop opens on the DJ"; not under "even", where no camera is favoured)."""
        last = self.openers.get(self.song_of(t)) if self.s.hero_drops else None
        if last in choices and self.s.plan != "even":
            fav, heroes = self.drop_favourites(choices, t, t + OPENER_BEATS * self.beats.period)
            if heroes and fav == {last}:
                return choices
        return [x for x in choices if x != last] or choices

    def step_aside(self, open_: _Open, p: float, q: float, pool: list[str], targ: dict[str, float]) -> bool:
        """The shot on screen when a drop lands at `p` is on the only camera there for the DJ (with two cameras it often
        is): a cut changes camera, so the drop couldn't open on it. Another camera takes that last shot, if one has
        the picture. Never the edit's opening shot, and with two cameras never in a build (the shot before is on the
        other one: they would be one shot, and the build cuts on every step)."""
        fav, heroes = self.drop_favourites(pool, p, q)
        if self.s.plan == "even" or not heroes or fav != {open_.cam} or open_.start < self.open_end - _EPS:
            return False
        found = {c: covers(self.by_id[c], open_.start, p, self.recs) for c in pool if c != open_.cam}
        found = {c: rid for c, rid in found.items() if rid is not None}
        before = self.out[-1].camera_id if self.out else None
        able = [c for c in found if c != before] or ([] if self.mix.kind_of.get(open_.part_id) == "build" else list(found))
        if not able:
            return False
        cam = self.pick(able, self.row(None, open_.start), open_.start, p, targ, pool, len(found))
        open_.cam, open_.rid = cam, found[cam]
        open_.flags.discard("held_ratio")
        return True

    def pick(self, choices: list[str], row: np.ndarray, t0: float, t1: float, targ: dict[str, float],
             pool: list[str], ncover: int, opener: bool = False) -> str:
        if len(choices) == 1:
            return choices[0]
        k = self.keys(choices, row, t0, t1, targ, pool, ncover, opener)
        return max(choices, key=lambda c: (k[c], -role_rank(self.by_id[c].role)))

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

    def hold_odds(self, c: Candidate, p: float, q: float, pool: list[str], others: list[str],
                  targ: dict[str, float], open_: _Open) -> tuple[float, bool]:
        """(the odds of keeping the camera on screen through the planned cut at `c`, whether its ratio is why).

        Never in a build or the first bars of a drop: those cut on the rhythm. A camera whose target is
        over half the mix, out of reach of the pick, holds when it is still the furthest behind once
        the span is counted, up to HOLD_MAX shots' length; the cap is counted at the rate of this beat,
        so a shot never holds on into faster cutting (inf = hold, 0 = cut)."""
        if self.mix.kind_of.get(c.part_id) == "build":
            return 0.0, False
        if self.drop_open(open_):
            return 0.0, False  # the shot started in the drop's first bars
        if self.beats.beats(open_.start, q) > HOLD_MAX * c.rate + _EPS:
            return 0.0, False
        cur = open_.cam
        d = self.deficits(p, pool, targ, q - p)
        if self.needs_hold(cur, pool, targ) and d[cur] > max(d[x] for x in others):
            return math.inf, True  # still the furthest behind once this span is counted
        return 0.0, False

    def drop_open(self, open_: _Open) -> bool:
        """Whether the shot started in a drop's first DROP_OPEN beats."""
        k = int(np.searchsorted(self.drop_cuts, open_.start + _EPS, "right")) - 1
        return k >= 0 and self.beats.beats(float(self.drop_cuts[k]), open_.start) < DROP_OPEN - _EPS

    def realign_at(self, c: Candidate, p: float, open_: _Open) -> bool:
        """Whether the song's one hold to take turns again (see the walk) falls on the planned cut at `c`:
        the first one after the song's start where a hold may be, that makes no shot over two rates."""
        if self.realign is None or self.realign != self.song_of(p) or not self.rhythm.has(c):
            return False
        if self.mix.kind_of.get(c.part_id) == "build" or self.drop_open(open_) or c.half:
            return False
        end = self.rhythm.end_after(p)
        return end is not None and self.beats.beats(open_.start, end) <= 2 * c.rate + _EPS

    def wants_cut(self, c: Candidate, p: float, q: float, pool: list[str], targ: dict[str, float],
                  open_: _Open) -> bool:
        """Whether the walk cuts at the non-forced candidate `c` (else the shot on screen runs on): the
        rhythm planned a cut here, or a crowd shot reached CROWD_MAX beats, or a shot held for its ratio
        would pass HOLD_MAX shots, or (half a rate in) a camera that only longer shots keep on target
        waits further behind than the one on screen."""
        if self.rhythm.has(c) and "held_ratio" not in open_.flags:
            return True
        now = self.beats.beats(open_.start, p)
        if "held_ratio" in open_.flags:
            if self.beats.beats(open_.start, q) > HOLD_MAX * c.rate + _EPS or self.mix.kind_of.get(c.part_id) == "build":
                return True
            return self.rhythm.has(c)  # the hold is weighed again at the next planned cut
        if self.drop_open(open_) or now < c.rate / 2 - _EPS or self.mix.kind_of.get(c.part_id) == "build":
            return False
        others = [x for x in pool if x != open_.cam]
        if not others:
            return False
        d = self.deficits(p, pool, targ, q - p)
        return any(d[x] > d[open_.cam] and self.needs_hold(x, pool, targ) for x in others)

    def _gap_hold(self, p: float, q: float, pool: list[str], targ: dict[str, float], open_: _Open) -> bool:
        """[p, q) runs through beat-unsure time with no cut point for longer than one nominal shot:
        a cut here would not shorten it, only hand the whole span to another camera. It stays with
        the camera on screen when that camera is still the one furthest behind once the span is
        counted. Not a ratio hold (flagged held_unsure on close), so HOLD_MAX does not apply."""
        if self.beats.pos(q) - self.beats.pos(p) <= open_.rate + _EPS:
            return False
        if not any(min(q, u1) - max(p, u0) > _EPS for u0, u1 in self.a.grid.unsure):
            return False
        if self.s.plan != "even" and self.before_drop(q):
            able = self.opener_choices(pool, q)
            if open_.cam in (self.drop_favourites(able, q, q + OPENER_BEATS * self.beats.period)[0] or ()):
                return False  # the camera the drop at the end of it should open on
        d = self.deficits(p, pool, targ, q - p)
        return d[open_.cam] >= max(d.values()) - 1e-12

    def song_opens(self, t: float) -> bool:
        """Whether a song starts at `t` (or up to half a beat before it)."""
        return self.song_of(t) != self.song_of(t - 0.5 * self.beats.period)

    def stand_in(self, open_: _Open, end: float, after: str | None) -> None:
        """A song's first shot whose own camera was on screen already shows another one, so the song still starts
        with a cut: the best that covers it, and not the camera of the shot before or `after` it. Everything else
        in the walk goes on as if the song's own camera had opened it, so what the song before ended on (a cut
        locked there) changes this one shot at most. No other camera: its own runs on (made one shot)."""
        near = {after, self.out[-1].camera_id if self.out else None}
        for c in open_.swap:
            rid = covers(self.by_id[c], open_.start, end, self.recs) if c not in near else None
            if rid is not None:
                open_.cam, open_.rid = c, rid
                return

    def close(self, open_: _Open, end: float, after: str | None = None) -> None:
        if open_.swap:
            self.stand_in(open_, end, after)
        self.lens.append(round(self.beats.beats(open_.start, end)))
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
        """Decision points in [f0, f1): f0 (the candidate there, a forced one first, else None), then
        the candidates (ruling: a non-forced candidate less than MIN_BEATS beats after the previous
        point or before f1 is skipped, and so is any cut that close to the edit's end)."""
        ts = [c.t for c in self.cands]
        at = int(np.searchsorted(ts, f0 - _EPS, "left")) if self.cands else 0
        here = self.cands[at] if at < len(self.cands) and abs(self.cands[at].t - f0) <= _EPS else None
        pts: list[Candidate | None] = [here]
        last, p1 = f0, self.beats.pos(f1)
        lo = int(np.searchsorted(ts, f0 + _EPS, "left")) if self.cands else 0
        for c in self.cands[lo:]:
            if c.t >= f1 - _EPS:
                break
            if c.t <= last + _EPS:
                continue  # duplicate time (a forced cut sorts first)
            if not c.forced:
                pc = self.beats.pos(c.t)
                if pc - self.beats.pos(last) < MIN_BEATS - _EPS or p1 - pc < MIN_BEATS - _EPS:
                    continue
            elif f1 >= self.t1 - _EPS and p1 - self.beats.pos(c.t) < MIN_BEATS - _EPS:
                continue  # a drop or a song on the last beats: no room left for a shot of it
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
            first = i == 0
            p = f0 if first else c.t
            q = pts[i + 1].t if i + 1 < len(pts) else f1
            forced = first or c.forced
            row = self.row(c, p)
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

            # after a fixed shot the cut keeps its reason when a candidate sits there (a re-cut
            # range that starts on a drop still cuts on the drop); "lock" only where none does
            if first and f0 <= self.t0 + _EPS:
                kind: CutKind = "start"
            else:
                kind = c.kind if c is not None else "lock"
            rate = c.rate if c is not None else self.beats.rate_at(p)

            cut, cam, rid, nf = True, None, None, False
            swap: list[str] = []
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
            elif first and kind == "start" and self.opener in cov:
                cam = self.opener
            elif (not first and open_ is not None and open_.cam == self.opener and p < self.open_end - _EPS
                  and cov.get(open_.cam) == open_.rid and not (c is not None and c.forced and c.kind == "drop")):
                cut = False  # the opening shot holds its 8 bars
            elif c is not None and c.forced and len(pool) >= 3 and self.song_opens(p):
                # a song's first camera is its own numbers' pick of every camera, whatever is on screen
                self.seq.clear()
                keys = self.keys(pool, row, p, q, targ, pool, len(cov), opener=kind == "drop")
                rank = sorted(pool, key=lambda x: (-keys[x], role_rank(self.by_id[x].role)))
                cam = next((x for x in rank if x != avoid), rank[0])
                if cam == screen:
                    swap = [x for x in rank if x != cam]
            elif first:
                ch = others or [x for x in pool if x != screen] or pool
                if kind == "drop":
                    ch = self.opener_choices(ch, p)
                cam = self.pick(ch, row, p, q, targ, pool, len(cov), opener=kind == "drop")
            elif not forced and can_hold and others and self._gap_hold(p, q, pool, targ, open_):
                cut = False  # flagged held_unsure on close
                open_.flags.discard("held_ratio")  # its length is now down to the unsure span
            elif not forced and can_hold and not self.wants_cut(c, p, q, pool, targ, open_):
                cut = False  # off the rhythm: the shot runs on
            elif not forced and can_hold and self.realign_at(c, p, open_):
                cut = False  # once: two cameras take turns as the song's own numbers say again
                self.realign = None
            elif kind == "drop" and can_hold and self.step_aside(open_, p, q, pool, targ):
                cam = screen  # the only camera there for the DJ was on just before: another shows that shot instead
                self.seq[-1] = open_.cam
            elif others:
                ch = self.opener_choices(others, p) if kind == "drop" else others
                keys = self.keys(ch, row, p, q, targ, pool, len(cov), opener=kind == "drop")
                cam = max(ch, key=lambda x: (keys[x], -role_rank(self.by_id[x].role)))
                odds, ratio = self.hold_odds(c, p, q, pool, others, targ, open_) if not forced and can_hold \
                    else (0.0, False)
                # the camera on screen stays when its own number for this beat beats the best pick's
                if math.isinf(odds):
                    cut, cam = False, None
                    if ratio:
                        open_.flags.add("held_ratio")
            elif can_hold:
                cut = False  # nobody else (but the next fixed shot's camera) has footage: hold
                open_.flags.discard("held_ratio")  # its length is now down to coverage, not ratios
            else:  # only the next fixed shot's camera, or the one on screen on another recording
                cam = self.pick([x for x in pool if x != screen] or pool, row, p, q, targ, pool, len(cov))
            if (cut and not nf and not swap and open_ is not None and cam is not None and cam == open_.cam
                    and (rid or cov.get(cam)) == open_.rid):
                cut = False  # the camera on screen again, on the same file: the same camera never jumps
            if cut:
                if open_ is not None:
                    self.close(open_, p, cam)
                if cam is not None and rid is None:
                    rid = cov.get(cam)
                # a rate-placed cut (on a beat, or nudged onto a kick) keeps its reason; forced, start and lock don't
                placed = c is not None and not c.forced and kind in ("beat", "kick")
                open_ = _Open(start=p, cam=cam, rid=rid, cut=kind, part_id=part_id, rate=rate,
                              level=c.level if placed else None, swap=swap)
                if nf:
                    open_.flags.add("no_footage")
                elif cam is not None and zero_only:
                    open_.flags.add("only_footage")
                    self.zero_used.add(cam)
                if c is not None and c.forced:
                    # a drop or a song start: what came before it no longer counts as a pattern to
                    # avoid, so the cuts after it don't depend on how the cuts before it fell
                    self.lens.clear()
                    del self.seq[:-1]
                    self.song_seq = self.song_opens(p)
                    if len(pool) >= 3:
                        self.seq.clear()  # ... nor on what was on screen, so a change in one song fades out by the next
                    # two cameras only take turns: the song starts on the one its own number favours,
                    # or holds once soon after, so a change in an earlier song never flips this one
                    self.realign = None
                    if c.kind == "song" and len(pool) == 2 and screen in pool:
                        if max(pool, key=lambda x: float(row[self.col[x]])) == screen:
                            self.realign = self.song_of(p)
                if kind == "drop" and cam is not None:
                    self.openers[self.song_of(p)] = cam
                self.seq.append(cam)
            self.account(p, q, open_.cam)
        if open_ is not None:
            self.close(open_, f1, avoid_end)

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
                self.lens.append(round(self.beats.beats(nxt.start, nxt.end)))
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
        mine = [i in self.generated for i in range(len(self.out))]
        out = list(self.out)
        if self.s.strobe:
            out, mine = self.strobe(out, mine)
        return out

    # ---------------------------------------------------------------- cut features after the walk

    def _sure(self, t: float) -> bool:
        """A grid beat at `t` that a cut may land on: confident and outside the unsure stretches."""
        k = int(np.argmin(np.abs(self.beats.t - t))) if len(self.beats.t) else -1
        if k < 0 or abs(self.beats.t[k] - t) > _EPS:
            return False
        if self.a.grid.beats[k].confidence < CONF_THRESHOLD:
            return False
        return not any(u0 - _EPS <= t <= u1 + _EPS for u0, u1 in self.a.grid.unsure)

    def strobe(self, out: list[Shot], mine: list[bool]) -> tuple[list[Shot], list[bool]]:
        """The bar before each drop cut flips between two cameras on every beat (see the module
        docstring). Only over generated shots with picture, only on sure beats, only where two
        cameras the mix wants (over 0 %) each have a recording covering the whole bar."""
        for td in sorted(self.drop_cuts):
            kd = int(np.argmin(np.abs(self.beats.t - td))) if len(self.beats.t) else 0
            if kd < 4 or abs(self.beats.t[kd] - td) > 0.25 * self.beats.period:
                continue
            ts = [float(x) for x in self.beats.t[kd - 4:kd]]
            t0 = ts[0]
            if t0 < self.t0 + _EPS or not all(self._sure(x) for x in ts):
                continue
            idx = [i for i, x in enumerate(out) if x.end > t0 + _EPS and x.start < td - _EPS]
            if not idx or any(not mine[i] or out[i].camera_id is None or out[i].recording_id is None
                              or out[i].flags for i in idx) or abs(out[idx[-1]].end - td) > _EPS:
                continue
            first = out[idx[0]]
            before = first.camera_id if first.start < t0 - _EPS else (
                out[idx[0] - 1].camera_id if idx[0] > 0 else None)
            nxt = out[idx[-1] + 1].camera_id if idx[-1] + 1 < len(out) else None
            cov = {tr.camera_id: covers(tr, t0, td, self.recs) for tr in self.tracks}
            # a camera at 0 % is never one of the two
            targ = self.targets_at(first.part_id, t0)
            cov = {k: v for k, v in cov.items() if v is not None and targ.get(k, 0.0) > 0}
            if len(cov) < 2:
                continue
            row = self.u_feat[kd]
            order = sorted(cov, key=lambda c: -row[self.col[c] % 3])
            p_cam = next((c for c in order if c != before), None)
            q_cam = next((c for c in order if c not in (p_cam,) and c != nxt), None) \
                or next((c for c in order if c != p_cam), None)
            if p_cam is None or q_cam is None:
                continue
            seq = [p_cam if j % 2 == 0 else q_cam for j in range(4)]
            if seq[-1] == nxt:  # the drop's own camera would come twice: the last two beats go to the third
                seq = seq[:3]
            edges = [*ts[:len(seq)], td]
            new = []
            if first.start < t0 - _EPS:
                new.append(first.model_copy(update={"end": t0}))
            for j, cam in enumerate(seq):
                new.append(Shot(start=edges[j], end=edges[j + 1], camera_id=cam, recording_id=cov[cam],
                                part_id=first.part_id, cut="beat", rate=1, level="set",
                                alive=round(self.alive[cam].over(edges[j], edges[j + 1]), 4)))
            a, b = idx[0], idx[-1] + 1
            out = [*out[:a], *new, *out[b:]]
            mine = [*mine[:a], *([True] * len(new)), *mine[b:]]
        return out, mine

    # ---------------------------------------------------------------- stats & notes

    def stats(self, shots: list[Shot]) -> EditStats:
        dur = sum(s.end - s.start for s in shots)
        alive = sum(s.alive * (s.end - s.start) for s in shots) / dur if dur > 0 else 0.0
        runs = whole_shots(shots)  # a camera carrying on into its next file is one shot, not two
        lens = [self.beats.pos(e) - self.beats.pos(b) for b, e in runs]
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
        return EditStats(alive=int(round(100 * alive)), shots=len(runs),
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
        held: list[tuple[float, float]] = []  # where a frame holds (boothsync.edit.picture), merged across shots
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
    bars: Sequence = (),
    bad: Mapping[str, Sequence[tuple[float, float]]] | None = None,
    cut_recs: Mapping[str, tuple[float, float]] | None = None,
    edges: Mapping[str, tuple[bool, bool]] | None = None,
) -> Edit:
    """A full, contiguous edit over [0, duration], or over `span` (a clip's edit: its first shot
    starts at span[0], its last ends at span[1], shares are of the span). `fixed` (locks, and for a
    range re-cut every shot outside the range) is kept exactly; its edges are forced cuts. With a
    span, fixed shots outside it are ignored (one crossing its edge is refused). `bars`: the
    analysis' per-bar features, for the pace from energy (none: every bar typical). `cut_recs`: the
    spans cuts may land on (each recording without its start-up and stop frames; default `recs`), `bad`:
    the bad picture `ensure_picture` keeps shots off (boothsync.edit.guard)."""
    g = _Gen(a, tracks, dict(cut_recs) if cut_recs is not None else recs, s, seed, duration, span, bars)
    # every moment shows a camera's picture: a cut past its camera's file is handed over (boothsync.edit.picture)
    shots = ensure_picture(g.run(fixed), recs, owner if owner is not None else _owner(tracks),
                           bad=bad, beats=g.beats.t if bad is not None else None, edges=edges)
    shots = rescored(shots, tracks)
    return Edit(created_at=datetime.now(UTC), seed=seed, inputs_hash=inputs_hash, settings=s,
                shots=shots, stats=g.stats(shots), notes=g.notes(shots))


def _owner(tracks: list[CamTrack]) -> dict[str, str]:
    """Recording id -> camera id, from the recordings the tracks put on air (when the project's own list isn't given)."""
    return {r: t.camera_id for t in tracks for r in t.rec_at if r}


def reroll_window(prev: Edit, start: float, end: float) -> tuple[float, float] | None:
    """[start, end) widened to the whole shots it touches; None when it touches none."""
    hit = [s for s in prev.shots if s.end > start + _EPS and s.start < end - _EPS]
    return (min(s.start for s in hit), max(s.end for s in hit)) if hit else None


def reroll_range(prev: Edit, start: float, end: float) -> list[Shot]:
    """The shots to keep fixed when re-cutting [start, end): every locked shot plus every shot
    entirely outside the range widened to whole shots."""
    w = reroll_window(prev, start, end)
    if w is None:
        return list(prev.shots)
    return [s for s in prev.shots if s.locked or s.end <= w[0] + _EPS or s.start >= w[1] - _EPS]


def same_cut(x: Sequence[Shot], y: Sequence[Shot], t0: float, t1: float) -> bool:
    """Whether two edits show the same cameras over the same shots inside [t0, t1)."""
    def cut(shots):
        return [(round(s.start, 6), round(s.end, 6), s.camera_id) for s in shots
                if s.end > t0 + _EPS and s.start < t1 - _EPS]
    return cut(x) == cut(y)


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


def rescored(shots: Sequence[Shot], tracks: Sequence[CamTrack]) -> list[Shot]:
    """`shots` with how alive each handed-over stretch (`stand_in`) is: it was given its camera after the walk scored the rest."""
    by_cam: dict[str, _Alive] = {}
    out = []
    for s in shots:
        track = next((t for t in tracks if t.camera_id == s.camera_id), None) if s.stand_in else None
        if track is not None:
            if track.camera_id not in by_cam:
                by_cam[track.camera_id] = _Alive(track)
            s = s.model_copy(update={"alive": round(by_cam[track.camera_id].over(s.start, s.end), 4)})
        out.append(s)
    return out


def alive_over(track: CamTrack, t0: float, t1: float) -> float:
    """Time-weighted alive of one camera over [t0, t1), as stored on a shot."""
    return _Alive(track).over(t0, t1)
