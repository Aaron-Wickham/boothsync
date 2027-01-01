"""Effective analysis = stored analysis (analysis.json) + user overrides (project.json).

Pure: `effective_analysis(stored, overrides)` never mutates its inputs and is computed on every
read, so overrides survive a re-analysis -- each is re-resolved against the grid it is read with:

- bar_shifts first: the grid beats in [start, end) get beat_in_bar rotated by `shift` (+1: beat 1
  moves one beat later), bars are renumbered (a bar at a shift edge is 3 or 5 beats, as at any
  phase change), tempo entries follow the new downbeats, and the shifted range is no longer
  contested (the user resolved the bar phase there). Everything below uses this grid.
- Drops are referenced by time: an analysed drop by its own analysed time (`from_t` / `t`,
  matched within MATCH_BEATS beats, so a re-analysis that moves it slightly still finds it), a
  user drop (drops_added) by where it was put. User times (added drops, move targets, song
  splits) are re-snapped to the nearest downbeat (within one bar). A moved or added drop is
  `timed` only if that downbeat is confident; a promoted drop keeps its own `timed`.
- Songs: the analysed boundaries, minus merges (a boundary matched within one bar), plus splits.
  BPM per song is the median of the grid tempo inside it.
- Parts are recomputed (`structure.parts`) from the stored bar features with the effective
  drops (visible, promoted or user-added drops make parts) and songs.
- part_edits (sections) apply in list order on top of those parts, before names: move_edge (the
  boundary within half a beat of `t` moves to `to`, clamped so both neighbours keep a bar), split
  (at `t`; both pieces must last a bar), delete (the part containing `t` joins the part before; the
  first joins the next) and set_kind. Parts stay contiguous; a part keeps its id through edits, a
  split's right piece gets one from its start time, and a part whose span changed takes the song
  holding its midpoint. An edit names the sections it was made on (PartEdit.on); read when the sections
  are made another way (the phrase grid came after it, or the user has since turned rekordbox's phrases
  on or off), what it changed there is laid over today's sections (`_edited_parts`), so it stays.
- Names (song / part) apply to whatever song / part contains their time.
- bars_confirmed: the user says the bar lines in [start, end) are right. The range is re-snapped
  to the nearest grid beats and subtracted from `contested` (no shift); a drop inside that was
  only untimed because its bar phase was contested becomes timed.
- drops_confirmed: the user says a drop's time is right (any drop, sure or not; matched by its
  current time within MATCH_BEATS beats): it counts as timed and its beat-unsure / contested flags clear -- unless a
  bar shift left it off the bar line (`off_downbeat`), which only moving it fixes.
- drops_dismissed: the user says a possible drop is "not a drop" (matched by its analysed time,
  like drops_promoted). It stays a possible drop with `dismissed: true`; promoting it (or adding a
  drop there) clears the dismissal. Orphaned when no possible drop is there any more.
- missed: downbeats where the low band (stored bar feature `low`, drums + bass below 150 Hz) comes
  back -- the 2-bar mean is >= MISSED_RISE x the mean of the previous 8 bars and stays there for
  4 bars -- away from every drop and possible drop and every drop the user removed
  (> MISSED_CLEAR_BARS bars): drops the analysis may have missed. Empty without stored features.
An override whose target is gone (no drop there any more, no downbeat near, no beats in a shift
range, ...) is kept and reported with `orphaned: true` in `overrides`; it simply has no effect.

`apply_ops` turns PATCH ops into new overrides (validated against the current effective view;
InvalidOp on the first op that cannot apply), keeping the override lists minimal: undoing an
edit removes the override instead of stacking a second one.
"""
from __future__ import annotations

import math
from datetime import datetime
from typing import Annotated, Literal, Union

import numpy as np
from pydantic import BaseModel, BeforeValidator, Field, field_validator

from boothsync.analysis.builds import BuildInfo, SetLevels, bar_index, build_at, intensity_at
from boothsync.analysis.grid import BEATS_PER_BAR, CONF_THRESHOLD, Grid, GridBeat
from boothsync.analysis.phrases import change_strength, energy_level, phrase_lines
from boothsync.analysis.store import AnalysisStamp, GridStats, StoredAnalysis
from boothsync.analysis.structure import (
    BUILD_MAX, BUILD_MIN, MIN_SONG_BARS, SONG_SNAP_BARS, Drop, Song, _tone as tone_of, legacy_parts, parts as make_parts, song_bounds_k,
)
from boothsync.project.models import (
    AnalysisOverrides, BarRange, BarShift, DropMove, DropRef, FromEvent, MusicBound, NameOverride, PartEdit, PartKind, SongCut, Tracklist, legacy_kind,
)
from boothsync.set_clock import EDGE_S, inside

MATCH_BEATS = 2.0  # an override names a drop within this many beats of it
SNAP_BARS = 1.0  # a user time snaps to a downbeat at most this many bars away
NAME_MAX = 80
MAX_OPS = 100  # per PATCH
MAX_RESTORE = 1000  # override entries in one restore snapshot
MISSED_RISE = 2.0  # the low band's 2-bar mean over its previous 8-bar mean
MISSED_BEFORE_BARS = 8
MISSED_MEAN_BARS = 2
MISSED_HOLD_BARS = 4  # it stays up this long
MISSED_CLEAR_BARS = 8  # not within this many bars of a drop or possible drop
MISSED_MAX = 8
MISSED_FLOOR = 0.05  # the previous mean is floored here (features are 0-1), so near-silence -> quiet is not "2x"
_EPS = 1e-6
SLIVER_S = 0.05  # a leftover of a bar-start-unsure stretch shorter than this is rounding, not a stretch


class EffectiveDrop(BaseModel):
    id: str
    t: float
    bar: int
    confidence: Literal["high", "medium", "low"]
    kind: Literal["full", "bass_only", "kick_only"]
    beat_unsure: bool = False
    phase_contested: bool = False
    absence_bars: int = 0
    promoted: bool = False
    timed: bool = True
    visible: bool  # shown as a drop (and makes parts): full + high, promoted, or user-added
    source: Literal["auto", "user", "file"] = "auto"  # "file": found in a track's own file
    from_file: bool = False  # what the track files said decided it (made a drop, or marked not one)
    moved: bool = False
    anchor_t: float | None = None  # an analysed drop's own time (what overrides refer to)
    # an analysed drop a user bar shift left off the effective downbeat: untimed (the generator
    # holds through it) until the user moves it onto a bar line
    off_downbeat: bool = False
    confirmed: bool = False  # the user confirmed its time (drops_confirmed)
    dismissed: bool = False  # a possible drop the user said is "not a drop" (drops_dismissed)
    # how likely a possible drop is real, 0-1 (structure.SCORE, nudged by its build and blended with what the
    # user's answers taught: boothsync.analysis.learning); a user drop is 1
    score: float = 0.0
    shape: Literal["return", "roll", "break"] = "return"  # how it was found (structure.Drop.shape)
    # how big it lands, 0-1 (boothsync.analysis.builds.intensity_at: loudness, low end back, its build); for
    # ordering drops (zoom, best clips). None without stored features
    intensity: float | None = None
    build: BuildInfo | None = None  # what leads into it: roll, sweep, riser, gap (boothsync.analysis.builds)
    build_bars: int | None = None  # the build part's length when one was heard (else the absence rule)
    learned: float | None = None  # what the user's answers say (0-1), when that is in use


class EffectiveSong(BaseModel):
    id: str
    start: float
    end: float
    bpm: float
    name: str | None = None
    # its key, read from the stored chroma (boothsync.analysis.key): Camelot ("8A"), name ("A minor"), 0-1 how clear
    key: str | None = None
    key_name: str | None = None
    key_confidence: float | None = None


class EffectivePart(BaseModel):
    id: str
    kind: Annotated[PartKind, BeforeValidator(legacy_kind)]
    start: float
    end: float
    song_id: str | None = None
    name: str | None = None
    energy: Literal["high", "mid", "low"] | None = None  # how hard it plays (boothsync.analysis.phrases)


class MissedMoment(BaseModel):
    """A downbeat where the bass comes back away from any drop: maybe a drop the analysis missed."""

    t: float
    bar: int
    song_id: str | None = None


class EffectiveAnalysis(BaseModel):
    schema_version: Literal[1] = 1
    stamp: AnalysisStamp
    created_at: datetime
    duration_s: float
    music_span: tuple[float, float]
    device: str
    grid: Grid
    grid_stats: GridStats
    energy: list[tuple[int, float]]
    mix: list[tuple[float, float]]
    drops: list[EffectiveDrop]
    songs: list[EffectiveSong]
    parts: list[EffectivePart]
    # the stored overrides, each entry with an `orphaned` flag
    overrides: dict[str, list[dict]]
    timings: dict[str, float]
    kick_cuts: list[float] | None = None  # stored as analysed; None = analysis made before 2b
    missed: list[MissedMoment] = Field(default_factory=list)  # loudest jump first, at most MISSED_MAX
    # possible song changes (downbeat times): faint tone boundaries, none where a song starts or the user said no
    song_maybes: list[float] = Field(default_factory=list)
    # the tracklist and the songs disagree on how many there are (what to do about it), else None
    tracklist_note: str | None = None
    zero_s: float | None = None  # one of an event's sets: where its clock starts (boothsync.set_clock)


# ------------------------------------------------------------------ grid helpers

def _period(g: Grid) -> float:
    if len(g.beats) < 2:
        return 0.5
    return float(np.median(np.diff([b.t for b in g.beats])))


def _downbeats(g: Grid) -> list[GridBeat]:
    return [b for b in g.beats if b.beat_in_bar == 1 and b.bar >= 1]


def snap_downbeat(g: Grid, t: float) -> GridBeat | None:
    """The downbeat nearest `t`, if one is within SNAP_BARS bars."""
    downs = _downbeats(g)
    if not downs:
        return None
    best = min(downs, key=lambda b: abs(b.t - t))
    return best if abs(best.t - t) <= SNAP_BARS * BEATS_PER_BAR * _period(g) + _EPS else None


def _snap_beat(g: Grid, t: float) -> float:
    return min((b.t for b in g.beats), key=lambda x: abs(x - t))


def _inside(t: float, spans) -> bool:
    return any(a - _EPS <= t <= b + _EPS for a, b in spans)


def _subtract(spans, cut: tuple[float, float]):
    """`spans` without `cut`. A stretch is stored to the millisecond and a cut runs beat to beat, so an edge can
    be a fraction of a millisecond short: a leftover shorter than SLIVER_S is that, not a stretch to check."""
    out = []
    for a, b in spans:
        if b <= cut[0] or a >= cut[1]:
            out.append((a, b))
            continue
        if cut[0] - a > SLIVER_S:
            out.append((a, cut[0]))
        if b - cut[1] > SLIVER_S:
            out.append((cut[1], b))
    return out


def apply_bar_shifts(g: Grid, shifts: list[BarShift]) -> tuple[Grid, list[bool]]:
    """(shifted grid, orphaned flag per shift)."""
    out = Grid.model_validate(g.model_dump())
    orphaned = []
    for s in shifts:
        hit = [b for b in out.beats if s.start - _EPS <= b.t < s.end - _EPS]
        orphaned.append(not hit)
        for b in hit:
            b.beat_in_bar = (b.beat_in_bar - 1 - s.shift) % BEATS_PER_BAR + 1
        if hit:
            out.contested = _subtract(out.contested, (s.start, s.end))
    if not any(not o for o in orphaned):
        return out, orphaned
    old_tempo = sorted(out.tempo)
    ts = np.array([x[0] for x in old_tempo])
    bar = 0
    tempo = []
    for b in out.beats:
        if b.beat_in_bar == 1:
            bar += 1
            if old_tempo:
                i = int(np.argmin(np.abs(ts - b.t)))
                tempo.append((b.t, old_tempo[i][1]))
        b.bar = bar
    out.tempo = tempo
    return out, orphaned


def apply_bar_confirms(g: Grid, confirms: list[BarRange]) -> list[bool]:
    """Subtract each confirmed range (re-snapped to the nearest grid beats) from `g.contested`, in
    place. Orphaned flag per range: no beats there, or no contested stretch left to confirm."""
    orphaned = []
    for c in confirms:
        if not g.beats:
            orphaned.append(True)
            continue
        a, b = _snap_beat(g, c.start), _snap_beat(g, c.end)
        hit = b > a and any(x < b - _EPS and y > a + _EPS for x, y in g.contested)
        orphaned.append(not hit)
        if hit:
            g.contested = _subtract(g.contested, (a, b))
    return orphaned


def _confirmed(g: Grid, ov: AnalysisOverrides, flags: dict) -> list[tuple[float, float]]:
    """The confirmed bar ranges that took effect, re-snapped to the grid."""
    return [(_snap_beat(g, c.start), _snap_beat(g, c.end))
            for c, o in zip(ov.bars_confirmed, flags["bars_confirmed"]) if not o]


def _applied(ov: AnalysisOverrides, flags: dict) -> list[tuple[float, float]]:
    """The bar-shift ranges that took effect."""
    return [(s.start, s.end) for s, o in zip(ov.bar_shifts, flags["bar_shifts"]) if not o]


def _snap_parts(parts: list, g: Grid, shifted) -> list:
    """Part boundaries inside a shifted range move to the nearest effective downbeat (parts come
    from bar features measured on the analysed bar lines); parts left empty are dropped."""
    downs = np.array([b.t for b in _downbeats(g)])
    if not shifted or not len(downs) or len(parts) < 2:
        return parts
    for a, b in zip(parts, parts[1:]):
        if _inside(b.start, shifted):
            t = float(downs[int(np.argmin(np.abs(downs - b.start)))])
            a.end = b.start = t
    kept = [p for p in parts if p.end > p.start + _EPS]
    for i, p in enumerate(kept[1:], 1):  # keep the strip contiguous after a removal
        p.start = kept[i - 1].end
    for i, p in enumerate(kept):
        p.id = f"p{i + 1}"
    return kept


def _edge_near(parts: list, t: float, tol: float) -> int | None:
    """Index j of the part whose start is the boundary (parts[j-1] | parts[j]) nearest t, within tol."""
    near = [j for j in range(1, len(parts)) if abs(parts[j].start - t) <= tol + _EPS]
    return min(near, key=lambda j: abs(parts[j].start - t)) if near else None


def _edge_range(parts: list, j: int, bar_s: float) -> tuple[float, float]:
    """Where the boundary before parts[j] may go: both neighbours keep at least one bar."""
    return parts[j - 1].start + bar_s, parts[j].end - bar_s


def _clamp_edge(g: Grid, to: float, lo: float, hi: float) -> float:
    """`to` inside [lo, hi]; when clamped, the grid beat nearest the clamp inside the range (if any)."""
    c = min(max(to, lo), hi)
    if c != to:
        inside = [b.t for b in g.beats if lo - _EPS <= b.t <= hi + _EPS]
        if inside:
            c = min(inside, key=lambda x: abs(x - c))
    return c


def _split_ok(p, t: float, bar_s: float) -> bool:
    return t - p.start >= bar_s - _EPS and p.end - t >= bar_s - _EPS


def _part_id(parts: list, t: float) -> str:
    base = f"pt{int(round(t * 1000))}"  # from the start time (ms): stable across refetches
    used = {p.id for p in parts}
    pid, n = base, 1
    while pid in used:
        n += 1
        pid = f"{base}_{n}"
    return pid


def _apply_part_edit(parts: list, e: PartEdit, g: Grid, bar_s: float, tol: float, changed: set) -> bool:
    """Apply one section edit in place; False (orphaned, no effect) when its target is gone."""
    if e.op == "move_edge":
        # within a bar: a drop edit elsewhere can regenerate the parts and shift the analysed edge a beat or
        # two; the user's move still names that edge (parts last at least a bar, so it can't name another)
        j = _edge_near(parts, e.t, bar_s - _EPS) if e.to is not None else None
        if j is None:
            return False
        lo, hi = _edge_range(parts, j, bar_s)
        if lo > hi + _EPS:
            return False
        to = _clamp_edge(g, e.to, lo, hi)
        parts[j - 1].end = parts[j].start = to
        changed.update((parts[j - 1].id, parts[j].id))
        return True
    p = _containing(parts, e.t)
    if p is None:
        return False
    if e.op == "split":
        if any(abs(q.start - e.t) < bar_s - _EPS for q in parts[1:]):  # an edge there already (a song split next to it): done
            return True
        if not _split_ok(p, e.t, bar_s):
            return False
        right = EffectivePart(id=_part_id(parts, e.t), kind=e.kind or p.kind, start=e.t, end=p.end, song_id=p.song_id)
        p.end = e.t
        parts.insert(parts.index(p) + 1, right)
        changed.update((p.id, right.id))
    elif e.op == "delete":
        if len(parts) < 2:
            return False
        j = parts.index(p)
        if j > 0:
            parts[j - 1].end = p.end
            changed.add(parts[j - 1].id)
        else:
            parts[1].start = p.start
            changed.add(parts[1].id)
        del parts[j]
    elif e.op == "set_kind":
        if e.kind is None:
            return False
        p.kind = e.kind
    return True


def apply_part_edits(parts: list, edits: list[PartEdit], g: Grid, songs: list, flags: list[bool]) -> list:
    """`parts` with the section edits applied in order (see the module docstring); fills `flags`
    (orphaned per edit). Without edits, `parts` itself."""
    if not edits:
        return parts
    period = _period(g)
    bar_s, tol = BEATS_PER_BAR * period, 0.5 * period
    out = [p.model_copy() for p in parts]
    changed: set[str] = set()
    for i, e in enumerate(edits):
        flags[i] = not _apply_part_edit(out, e, g, bar_s, tol, changed)
    for p in out:  # a part whose span changed may now sit mostly in another song
        if p.id in changed and songs:
            song = _containing(songs, (p.start + p.end) / 2)
            if song is not None:
                p.song_id = song.id
    return out


def _laid_over(parts: list, before: list, after: list, bar_s: float) -> list:
    """`parts` with what the user changed from `before` to `after` (the same sections before and after their
    edits): where a section's kind changed, the edited section stands; an edge they made is there, one they
    took away isn't. The rest of `parts` is untouched."""
    def edges(ps):
        return [p.start for p in ps[1:]]

    def kind(ps, t):
        p = _containing(ps, t)
        return p.kind if p is not None else None

    def near(xs, t):
        return any(abs(x - t) < bar_s - _EPS for x in xs)

    made = [t for t in edges(after) if not any(abs(t - x) <= _EPS for x in edges(before))]
    gone = [t for t in edges(before) if not any(abs(t - x) <= _EPS for x in edges(after))]
    cuts = sorted({parts[0].start, parts[-1].end, *edges(before), *edges(after)})
    changed: list[tuple[float, float, str]] = []  # (start, end, the kind the user gave it)
    for a, b in zip(cuts, cuts[1:]):
        k = kind(after, (a + b) / 2)
        if k is not None and k != kind(before, (a + b) / 2):
            if changed and changed[-1][1] == a and changed[-1][2] == k and not any(abs(a - t) <= _EPS for t in made):
                changed[-1] = (changed[-1][0], b, k)
            else:
                changed.append((a, b, k))
    if not made and not gone and not changed:
        return parts

    def home(t):  # an end of a changed stretch that is no edge of theirs: today's edge there, when one is near
        if any(abs(t - x) <= _EPS for x in made):
            return t
        close = [x for x in edges(parts) if abs(x - t) <= SONG_LINE_BARS * bar_s + _EPS and not near(gone, x)]
        return min(close, key=lambda x: abs(x - t)) if close else t

    changed = [(x, z, k) for x, z, k in ((home(a), home(b), k) for a, b, k in changed) if z - x >= bar_s - _EPS]
    hard = [*made, *(x for a, b, _ in changed for x in (a, b))]

    def stays(t):
        return not (near(hard, t) or near(gone, t) or any(a < t < b for a, b, _ in changed))

    start, end = parts[0].start, parts[-1].end
    inner = sorted({t for t in [*hard, *(t for t in edges(parts) if stays(t))] if start + _EPS < t < end - _EPS})
    out: list = []
    for a, b in zip([start, *inner], [*inner, end]):
        mid = (a + b) / 2
        old = _containing(parts, mid)
        mine = next((k for x, z, k in changed if x <= mid < z), None)
        if out and (mine or old.kind) == out[-1].kind and not any(abs(a - t) <= _EPS for t in made) and (
                near(gone, a) or not any(abs(a - t) <= _EPS for t in edges(parts))):
            out[-1].end = b  # it goes on as what is before it: no edge there, or one the user took away
            continue
        p = old.model_copy(update={"start": a, "end": b, "kind": mine or old.kind})
        if any(q.id == p.id for q in out):
            p.id = _part_id(out, a)
        out.append(p)
    return out


def _edited_parts(make, on: str | None, edits: list[PartEdit], g: Grid, songs: list, flags: list[bool]) -> list:
    """The sections with the user's edits. `make(on)`: the automatic sections made one way (PartEdit.on);
    `on`: the way they are made now. A run of edits made another way is applied to the sections it was made
    on, and what it changed is laid over today's (`_laid_over`)."""
    bar_s = BEATS_PER_BAR * _period(g)
    runs: list[list[int]] = []
    for i, e in enumerate(edits):
        if runs and edits[runs[-1][0]].on == e.on:
            runs[-1].append(i)
        else:
            runs.append([i])
    known: dict = {}

    def at(way, k: int) -> list:
        """The sections made `way`, after the first k runs."""
        if (way, k) in known:
            return known[way, k]
        if k == 0:
            out = make(way)
        else:
            run = runs[k - 1]
            theirs = edits[run[0]].on
            before = at(theirs, k - 1)
            f = [False] * len(run)
            after = apply_part_edits(before, [edits[i] for i in run], g, songs, f)
            for i, x in zip(run, f):
                flags[i] = x
            out = after if theirs == way else _laid_over([p.model_copy() for p in at(way, k - 1)], before, after, bar_s)
        known[way, k] = out
        return out

    return at(on, len(runs))


def _energy(stored: StoredAnalysis, g: Grid, shifted) -> list[tuple[int, float]]:
    """Per effective bar: the energy of the analysed bar starting nearest its downbeat (so bar
    numbers always match the effective grid)."""
    if not shifted or not stored.features or not stored.energy:
        return stored.energy
    e = dict(stored.energy)
    starts = np.array([f.start for f in stored.features])
    bars = [f.bar for f in stored.features]
    out = []
    for db in _downbeats(g):
        bar = bars[int(np.argmin(np.abs(starts - db.t)))]
        if bar in e:
            out.append((db.bar, e[bar]))
    return out


# ------------------------------------------------------------------ effective view

def _as_effective(d: Drop) -> EffectiveDrop:
    return EffectiveDrop(**d.model_dump(), visible=d.visible, anchor_t=d.t)


def _match(drops: list[EffectiveDrop], t: float, tol: float, anchor: bool) -> EffectiveDrop | None:
    def key(d):
        return d.anchor_t if anchor else d.t

    cands = [d for d in drops if (key(d) is not None) and abs(key(d) - t) <= tol + _EPS]
    return min(cands, key=lambda d: abs(key(d) - t)) if cands else None


def _place(d: EffectiveDrop, g: Grid, db: GridBeat) -> None:
    d.t, d.bar = db.t, db.bar
    d.timed = db.confidence >= CONF_THRESHOLD
    d.beat_unsure = _inside(db.t, g.unsure)
    d.phase_contested = _inside(db.t, g.contested)


def _file_windows(songs: list[EffectiveSong], tl: Tracklist | None) -> list[tuple[int, float, float]]:
    """(track index, start, end) of each track placed in the set by its own file: the song it names in
    `songs`, the analysis' own song cut (before the user's splits and merges). What a file says (its drops,
    its vocals) belongs to where the track plays, so splitting, merging or renaming songs never moves or
    drops it."""
    if tl is None or not songs:
        return []
    return [(i, s.start, s.end) for s, i in zip(songs, song_tracks(songs, tl))
            if i is not None and tl.tracks[i].found_by == "file"]


def _rekordbox_phrases(songs: list[EffectiveSong], tl: Tracklist | None, g: Grid) -> list[tuple[float, float, str]]:
    """(start, end, word) of rekordbox's phrases of the tracks placed by their own files, each kept to where
    its track is heard in its own song (elsewhere the set's own sound decides). A track whose phrases don't
    start on the set's bar lines (half of them more than a beat off) gives none: its bars are counted
    another way in rekordbox, and every section would start mid-bar."""
    downs = np.array([b.t for b in _downbeats(g)])
    out: list[tuple[float, float, str]] = []
    for i, lo, hi in _file_windows(songs, tl) if len(downs) else []:
        t = tl.tracks[i]
        a, b = t.heard or (lo, hi)
        lo, hi = max(lo, a), min(hi, b)
        mine = [p for p in (t.rekordbox.phrases if t.rekordbox else []) if p[1] > lo and p[0] < hi]
        if mine and np.median([np.min(np.abs(downs - p[0])) for p in mine]) <= 1.1 * _period(g):
            out += [(max(x, lo), min(y, hi), w) for x, y, w in mine]
    return sorted(out)


def _file_sung(songs: list[EffectiveSong], tl: Tracklist | None) -> tuple[list, list]:
    """(sung stretches, stretches they cover): from the tracks placed by their own files whose vocals
    were found (boothsync.trackfiles.sing_pass), each kept to where its track plays."""
    if tl is None or not songs:
        return [], []
    sung, cover = [], []
    for i, lo, hi in _file_windows(songs, tl):
        t = tl.tracks[i]
        if not t.vocals_checked:  # vocals not read yet (or unreadable): the set's guess stands
            continue
        cover.append((lo, hi))
        sung += [(max(a, lo), min(b, hi)) for a, b in t.sung if b > lo and a < hi]
    return sung, cover


FILE_SHOWN_BONUS = 4  # bars: a drop already shown is preferred to a possible one this much further
FILE_SAME_BARS = 1  # a file drop this close to any drop already there (the user's own too) is that drop
FILE_DROP_BARS = 8  # a drop found in a track's file stands for the set's own drop this close to it (drops of one track are 16+ bars apart)


FILE_HINT_BARS = 2  # a track file's looser return (Track.drop_hints) and the set's own full drop this close are one
FILE_LIFT = 0.1  # a drop only the file has: the set's low end (0-1) rises at least this much over it ...
FILE_LIFT_BARS = (4, 8)  # ... from the bars before to the bars after, else the DJ mixed it away


def _lifts(features: list, t: float) -> bool:
    """Whether the set's low end comes up at `t` (master s). True without features to tell by."""
    if not features:
        return True
    i = min(range(len(features)), key=lambda k: abs(features[k].start - t))
    before, after = features[max(0, i - FILE_LIFT_BARS[0]):i], features[i:i + FILE_LIFT_BARS[1]]
    return not before or float(np.mean([f.low for f in after]) - np.mean([f.low for f in before])) >= FILE_LIFT


def _with_file_drops(drops: list[EffectiveDrop], songs: list[EffectiveSong], tl: Tracklist | None,
                     ov: AnalysisOverrides, g: Grid, flags: dict, features: list) -> list[EffectiveDrop]:
    """The drops with what the track files say (boothsync.trackfiles), in each song a track placed by
    its own file names: a drop found in its clean file is a drop (a possible drop there is made one;
    none there, one is added where the set's low end lifts too, `source` "file"), a full drop the analysis
    only thought possible is one where the file has a looser return (Track.drop_hints), and a possible drop in such a song with no file drop
    near is marked not a drop. Like every drop, it waits for the user's yes (drops_confirmed). The
    user's own word wins: a drop they removed stays removed, a possible drop they said isn't one
    stays so."""
    if tl is None or not songs:
        return drops
    windows = _file_windows(songs, tl)
    if not windows:
        return drops
    covered = [(lo, hi) for _, lo, hi in windows]
    # once the next track is found playing, the DJ has handed over: the one before's later drops aren't heard as its drops
    starts = sorted(t.found_t for t in tl.tracks if t.found_t is not None)

    def handed_over(i: int) -> float:
        own = tl.tracks[i].found_t
        return next((x for x in starts if own is not None and x > own + _EPS), math.inf)

    file_ts = [(x, lo, hi) for i, lo, hi in windows for x in tl.tracks[i].drops
               if lo - _EPS <= x < hi - _EPS and x < handed_over(i) - _EPS]

    def theirs(t: float, lo: float, hi: float) -> bool:
        """`t` can be this track's: inside its window, or in no other file track's window (a drop in the
        next track's stretch is that track's, however near)."""
        return lo - _EPS <= t < hi - _EPS or not any(a - _EPS <= t < b - _EPS for a, b in covered)

    out = [d.model_copy() for d in drops]
    near = FILE_DROP_BARS * BEATS_PER_BAR * _period(g)
    dedupe = (FILE_SAME_BARS * BEATS_PER_BAR + 0.5) * _period(g)
    for x, lo, hi in file_ts:
        db = snap_downbeat(g, x)
        if db is None:
            continue
        gone = [i for i, e in enumerate(ov.drops_removed) if abs(db.t - e.t) <= near and theirs(e.t, lo, hi)]
        if gone:  # the user removed it (or the set's drop it stands for): it stays removed
            for i in gone:
                flags["drops_removed"][i] = False
            continue
        # the set's own drop near it is the one heard (the DJ brings the bass back on the decks, not
        # always where the track does): the nearest, a shown one counting FILE_SHOWN_BONUS bars nearer.
        # Only what the analysis found, at its own time: a drop the user made (promoted or added) is theirs,
        # never one a file drop stands for, and moving a drop doesn't change which file drop it is.
        bonus = FILE_SHOWN_BONUS * BEATS_PER_BAR * _period(g)

        def at(d: EffectiveDrop) -> float:
            return d.anchor_t if d.anchor_t is not None else d.t

        def found_shown(d: EffectiveDrop) -> bool:
            return d.visible and not d.promoted

        pool = [d for d in out if d.source == "auto" and not d.promoted and not d.dismissed and theirs(at(d), lo, hi)
                and abs(at(d) - db.t) <= near + (bonus if found_shown(d) else 0.0)]
        m = min(pool, key=lambda d: abs(at(d) - db.t) - (bonus if found_shown(d) else 0.0), default=None)
        if m is not None:
            m.visible, m.from_file = True, True
            continue
        # any drop already there, within about a bar (one the user made or moved, a possible drop they
        # answered, another file's), or a drop the analysis found that the user promoted as far off as an
        # auto drop may be: it is this one, and keeps the user's answers on it
        same = min((d for d in out if theirs(d.t, lo, hi) and (abs(d.t - db.t) <= dedupe or (
                    d.promoted and d.source == "auto" and abs(at(d) - db.t) <= near))),
                   key=lambda d: abs(d.t - db.t), default=None)
        if same is not None:
            if not same.dismissed:  # a possible drop the user said isn't one stays so
                same.visible, same.from_file = True, True
            continue
        answered = any(abs(db.t - e) <= dedupe for e in [*(e.t for e in ov.drops_confirmed), *(e.from_t for e in ov.drops_moved)])
        if not answered and not _lifts(features, db.t):
            continue
        d = EffectiveDrop(id="", t=db.t, bar=db.bar, confidence="high", kind="full", visible=True, source="file",
                          score=1.0, from_file=True)
        _place(d, g, db)
        out.append(d)
    close = FILE_HINT_BARS * BEATS_PER_BAR * _period(g)
    for i, lo, hi in windows:
        for x in tl.tracks[i].drop_hints:
            if not (lo - _EPS <= x < hi - _EPS and x < handed_over(i) - _EPS):
                continue
            m = min((d for d in out if d.source == "auto" and d.kind == "full" and not d.visible and not d.dismissed
                     and abs((d.anchor_t if d.anchor_t is not None else d.t) - x) <= close), key=lambda d: abs(d.t - x), default=None)
            if m is not None:
                m.visible, m.from_file = True, True
    tol = MATCH_BEATS * _period(g)
    for i, e in enumerate(ov.drops_confirmed):  # the user's yes on a drop only the file found
        if not flags["drops_confirmed"][i]:
            continue
        m = _match([d for d in out if d.source == "file"], e.t, tol, anchor=False)
        if m is not None:
            m.confirmed, flags["drops_confirmed"][i] = True, False
    for d in out:  # in a song its track's file accounts for, a possible drop not made one isn't one
        if not d.visible and not d.dismissed and any(a - _EPS <= d.t < b - _EPS for a, b in covered):
            d.dismissed, d.from_file = True, True
    out.sort(key=lambda d: d.t)
    for j, d in enumerate(out):
        d.id = f"d{j + 1}"
    return out


def _effective_drops(stored: StoredAnalysis, ov: AnalysisOverrides, g: Grid, flags: dict) -> list[EffectiveDrop]:
    tol = MATCH_BEATS * _period(g)
    auto = [_as_effective(d) for d in stored.drops]
    shifted = _applied(ov, flags)
    if shifted and g.beats:  # bar numbers follow the shifted grid
        for d in auto:
            near = min(g.beats, key=lambda b: abs(b.t - d.t))
            d.bar = near.bar
            if _inside(d.t, shifted) and near.beat_in_bar != 1:
                d.off_downbeat, d.timed = True, False
    removed: list[EffectiveDrop] = []
    for i, e in enumerate(ov.drops_removed):
        m = _match(auto, e.t, tol, anchor=True)
        flags["drops_removed"][i] = m is None
        if m is not None:
            auto.remove(m)
            removed.append(m)
    for i, e in enumerate(ov.drops_moved):
        m = _match(auto, e.from_t, tol, anchor=True)
        db = snap_downbeat(g, e.to_t)
        flags["drops_moved"][i] = m is None or db is None
        if m is not None and db is not None:
            _place(m, g, db)
            m.moved, m.off_downbeat = True, False
    for i, e in enumerate(ov.drops_promoted):
        m = _match(auto, e.t, tol, anchor=True)
        flags["drops_promoted"][i] = m is None
        if m is not None:
            m.promoted = True  # keeps its own `timed`
            m.visible = True
    for i, e in enumerate(ov.drops_dismissed):
        m = _match(auto, e.t, tol, anchor=True)
        flags["drops_dismissed"][i] = m is None or m.visible
        if m is not None and not m.visible:
            m.dismissed = True
    user = []
    for i, e in enumerate(ov.drops_added):
        db = snap_downbeat(g, e.t)
        flags["drops_added"][i] = db is None
        if db is None:
            continue
        clash = _match(auto, db.t, tol, anchor=False)
        if clash is not None:  # a re-analysis found a drop where the user put one: the user's wins
            auto.remove(clash)
        d = EffectiveDrop(id="", t=db.t, bar=db.bar, confidence="high", kind="full", visible=True, source="user", score=1.0)
        _place(d, g, db)
        user.append(d)
    out = sorted(auto + user, key=lambda d: d.t)
    confirmed = _confirmed(g, ov, flags)
    period = _period(g)
    for d in out:  # the bar phase around it is confirmed now
        if not d.phase_contested or not any(a - _EPS <= d.t < b - _EPS for a, b in confirmed):
            continue
        d.phase_contested = False
        near = min(g.beats, key=lambda b: abs(b.t - d.t))
        on_bar = near.beat_in_bar == 1 and abs(near.t - d.t) <= 0.25 * period
        if not d.timed and not d.beat_unsure and not d.off_downbeat and on_bar:
            d.timed = True
    for i, e in enumerate(ov.drops_confirmed):
        m = _match(out, e.t, tol, anchor=False)
        flags["drops_confirmed"][i] = m is None
        if m is not None:
            # heard right by ear: timed, but beat_unsure / phase_contested stay (Phase 2b still
            # places the cut on a kick onset inside an unsure span, R12)
            m.confirmed = True
            m.timed = not m.off_downbeat
    for j, d in enumerate(out):
        d.id = f"d{j + 1}"
    return out


def _song_bpm(g: Grid, a: float, b: float) -> float:
    v = [bpm for t, bpm in g.tempo if a - _EPS <= t < b - _EPS]
    return round(float(np.median(v)), 1) if v else 0.0


def _song_maybes(stored: StoredAnalysis, ov: AnalysisOverrides, g: Grid, songs: list[EffectiveSong],
                 flags: dict) -> list[float]:
    """The analysed possible song changes on the effective downbeats, minus any within a bar of a
    song start (accepted, or a split the user made) or of a dismissal."""
    bar_s = BEATS_PER_BAR * _period(g)
    starts = [s.start for s in songs]
    out, hit = [], [False] * len(ov.song_maybes_dismissed)
    for t in stored.song_maybes:
        db = snap_downbeat(g, t)
        x = db.t if db is not None else t
        no = [i for i, e in enumerate(ov.song_maybes_dismissed) if abs(e.t - t) <= bar_s + _EPS]
        for i in no:
            hit[i] = True
        if no or any(abs(x - b) <= bar_s + 1e-3 for b in starts):  # 1 ms: beat times are rounded
            continue
        out.append(round(x, 4))
    flags["song_maybes_dismissed"] = [not h for h in hit]
    return out


def _snap_to_builds(bounds: list[float], g: Grid, drops: list[EffectiveDrop]) -> list[tuple[float, float]]:
    """(analysed, now) for each analysed song boundary: one near a shown drop moves to the start of
    its build (structure SONG_SNAP_BARS, BUILD_MIN..BUILD_MAX bars before the drop), with the drops as
    they are now (the analysis placed them knowing only its own sure drops): a track's first drop
    belongs to it. A move that would leave a song shorter than MIN_SONG_BARS keeps the boundary."""
    downs = _downbeats(g)
    if not downs or not drops:
        return [(b, b) for b in bounds]
    dt = np.array([b.t for b in downs])
    bar_s = BEATS_PER_BAR * _period(g)
    shown = sorted((d for d in drops if d.visible), key=lambda d: d.t)
    out: list[tuple[float, float]] = []
    for b in bounds:
        to = b
        near = [d for d in shown if abs(d.t - b) <= SONG_SNAP_BARS * bar_s + _EPS]
        if near:
            d = min(near, key=lambda d: abs(d.t - b))
            i = int(np.argmin(np.abs(dt - d.t)))  # the nearer bar line, as structure.song_bounds
            back = int(np.clip(d.absence_bars, BUILD_MIN, BUILD_MAX))
            to = float(dt[max(0, i - back)])
            if any(abs(to - x) < MIN_SONG_BARS * bar_s - _EPS for _, x in out):
                to = b
        out.append((b, to))
    return out


FOUND_COVER = 0.4  # a found track names the song when they share this much of the shorter of the two


def song_names(songs: list, tl: Tracklist) -> list[str | None]:
    return [tl.name(i) if i is not None else None for i in song_tracks(songs, tl)]


def song_tracks(songs: list, tl: Tracklist) -> list[int | None]:
    """A name per song from the tracklist. A track found in the set by its waveform names the song
    it covers most (when it covers at least FOUND_COVER of it), wherever it is in the list:
    playlists are not always in play order. When there are as many songs as tracks and the found
    tracks play in list order (so the list can be trusted as the play order), the songs left take
    the tracks left, in list order (a placeholder "Track n" names nothing)."""
    out: list[int | None] = [None] * len(songs)
    used: set[int] = set()
    pairs = []
    times = sorted(float(t.t) for t in tl.tracks if t.t is not None)
    for i, t in enumerate(tl.tracks):
        if t.found_t is not None and t.found_end is not None:
            lo, hi = t.found_t, t.found_end
        elif t.t is not None:  # the list's own time: from there to the next track's
            lo = float(t.t)
            hi = next((x for x in times if x > lo + 1e-6), songs[-1].end)
            if not tl.timed:  # untimed tracks may follow it: it plays to the end of the song it starts
                hi = min(hi, next((s.end for s in songs if s.start - 1.0 <= lo < s.end - 1.0), hi))
        else:
            continue
        for j, s in enumerate(songs):
            # of the shorter: a song mostly heard as the track, or a track found mostly inside the song
            overlap = max(0.0, min(s.end, hi) - max(s.start, lo))
            cover = overlap / max(min(s.end - s.start, hi - lo), 1e-6)
            if cover >= FOUND_COVER:
                pairs.append((overlap, i, j))
    # the longest overlap first (a one-bar sliver split off a song is covered whole, but the song is still the
    # rest of it); a tie: the earlier song
    for _, i, j in sorted(pairs, key=lambda p: (-p[0], p[2], p[1])):
        if i not in used and out[j] is None:
            out[j] = i
            used.add(i)
    played = [i for i in sorted(used, key=lambda i: tl.tracks[i].found_t if tl.tracks[i].found_t is not None else float(tl.tracks[i].t))]
    in_order = played == sorted(played)
    if len(songs) == len(tl.tracks):
        rest = [i for i in range(len(tl.tracks)) if i not in used and not tl.placeholder(i)]
        empty = [j for j in range(len(songs)) if out[j] is None]
        if len(rest) == 1 and len(empty) == 1:  # one track left for one song: it plays there
            out[empty[0]] = rest[0]
            return out
    if len(songs) == len(tl.tracks) and in_order:
        rest = [i for i in range(len(tl.tracks)) if i not in used]
        for j in range(len(songs)):
            if out[j] is None and rest:
                i = rest.pop(0)
                if not tl.placeholder(i):
                    out[j] = i
    return out


_K_CACHE: dict[tuple, list[int] | None] = {}


def _anchored_bounds(feats: list, g: Grid, tl: Tracklist) -> tuple[list[float], list[bool]] | None:
    """Song starts from a list where only some tracks say when they start: (times, which are the
    list's own). Each timed track starts at its time (snapped to a downbeat); the stretch between
    two of them -- or from the music's start to the first, or from the last to the end -- holds
    the untimed tracks listed between them, and is cut into that many songs by its tone
    (song_bounds_k on those bars; evenly when it is too short to tell by sound). None when the
    times don't rise down the list or leave an untimed track no bars: they can't be trusted as
    anchors, and the set is cut by sound alone."""
    starts = np.array([f.start for f in feats])
    times = [None if t.t is None else float(t.t) for t in tl.tracks]
    known = [(i, x) for i, x in enumerate(times) if x is not None]
    if any(b[1] <= a[1] for a, b in zip(known, known[1:])):
        return None
    # (track index, bar index) of each anchor, the set's two ends included
    marks = [(0, 0)] if known[0][0] != 0 else []
    for i, x in known:
        db = snap_downbeat(g, x)
        marks.append((i, int(np.argmin(np.abs(starts - (db.t if db is not None else x))))))
    marks.append((len(times), len(feats)))
    out: list[float] = []
    own: list[bool] = []
    for (i, a), (j, z) in zip(marks, marks[1:]):
        k = j - i  # songs in bars [a, z)
        if z - a < k:
            return None
        if i > 0:
            out.append(float(starts[a]))
            own.append(times[i] is not None)
        if k > 1:
            cuts = song_bounds_k(feats[a:z], k) or [round(m * (z - a) / k) for m in range(1, k)]
            out += [float(starts[a + c]) for c in cuts]
            own += [False] * len(cuts)
    return out, own


def _tracklist_bounds(stored: StoredAnalysis, g: Grid, tl: Tracklist | None, edges: tuple[float, float] | None = None) -> tuple[list[float], bool | list[bool]] | None:
    """Song starts from a tracklist: (times, timed). Timed: each track's own time, snapped to a
    downbeat (with times on only some tracks: `_anchored_bounds`, timed per song start). Else the
    set cut into exactly as many songs as tracks by their tone (structure song_bounds_k, cached
    per analysis; with every track placed, `_handovers` then picks one per change of track). None: no
    tracklist, one track, or no tone to cut by."""
    if tl is None or len(tl.tracks) < 2 or not stored.features:
        return None
    feats = [f for f in stored.features if edges is None or edges[0] - _EPS <= f.start < edges[1] - _EPS] or stored.features
    if tl.some_timed:
        anchored = _anchored_bounds(feats, g, tl)
        if anchored is not None:
            return anchored
    if tl.timed:
        out = []
        # by time, not list order: the earliest starts the set, every later one starts a song
        for t in sorted(tl.tracks, key=lambda t: float(t.t))[1:]:
            db = snap_downbeat(g, float(t.t))
            out.append(db.t if db is not None else float(t.t))
        return out, True
    key = (stored.stamp.master_path, stored.stamp.master_mtime_ns, stored.created_at, feats[0].start, len(feats), len(tl.tracks))
    try:
        idx = _K_CACHE[key]
    except KeyError:
        idx = song_bounds_k(feats, len(tl.tracks))
        if len(_K_CACHE) > 16:
            _K_CACHE.clear()
        _K_CACHE[key] = idx
    tone = [feats[i].start for i in idx] if idx else []
    return (tone, False) if tone else None


def _handovers(tl: Tracklist | None) -> list[tuple[float, float]] | None:
    """With every track placed in the set (by its file or its waveform): (lo, hi) for each change of
    track, in play order -- the stretch from where the next track is first heard to where the one
    before is last heard (their blend; a gap when they don't overlap). None: not every track is placed."""
    if tl is None or len(tl.tracks) < 2:
        return None
    played = sorted((t for t in tl.tracks if t.found_t is not None and t.found_end is not None), key=lambda t: t.found_t)
    if len(played) != len(tl.tracks):
        return None
    out = []
    for a, b in zip(played, played[1:]):
        a_end = max(a.found_end, a.heard[1]) if a.heard else a.found_end
        b_start = min(b.found_t, b.heard[0]) if b.heard else b.found_t
        out.append((min(a_end, b_start), max(a_end, b_start)))
    return out


def _fit_handovers(pairs: list[tuple[float, float]], windows: list[tuple[float, float]], g: Grid,
                   drops: list[EffectiveDrop]) -> list[tuple[float, float]]:
    """One song start per change of track (`_handovers`). Where a song start heard in the sound (the
    tone cut, already moved to a drop's build) lies within SONG_SNAP_BARS of the blend, it is that
    change: the nearest, each used once and in play order. A change with none near starts where the
    track before is last heard (moved to the build of a drop there, as a heard boundary is). What the
    files say where the tracks change hands; the sound says where in that stretch the song turns over."""
    bar_s = BEATS_PER_BAR * _period(g)
    reach = SONG_SNAP_BARS * bar_s + _EPS
    far = lambda x, w: max(0.0, w[0] - x, x - w[1])  # noqa: E731
    cand = sorted(pairs, key=lambda p: p[1])
    near = sorted(((far(p[1], w), abs(p[1] - (w[0] + w[1]) / 2), j, k) for j, w in enumerate(windows)
                   for k, p in enumerate(cand) if far(p[1], w) <= reach))
    chosen: dict[int, tuple[float, float]] = {}
    used: set[int] = set()
    for _, _, j, k in near:
        if j in chosen or k in used:
            continue
        # in play order: no change before an earlier one's start nor after a later one's
        if any((jj < j and q[1] >= cand[k][1]) or (jj > j and q[1] <= cand[k][1]) for jj, q in chosen.items()):
            continue
        chosen[j] = cand[k]
        used.add(k)
    out: list[tuple[float, float]] = []
    for j, (lo, hi) in enumerate(windows):
        if j in chosen:
            out.append(chosen[j])
            continue
        db = snap_downbeat(g, hi)
        at = db.t if db is not None else hi
        to = _snap_to_builds([at], g, drops)[0][1]
        to = to if to >= lo - _EPS else at
        prev = out[-1][1] if out else -math.inf
        nxt = min((chosen[jj][1] for jj in chosen if jj > j), default=math.inf)
        if prev < to < nxt:
            out.append((at, to))
    return out


SONG_LINE_BARS = 4  # a song start moves at most this far to its phrase line


def _on_phrase_lines(pairs: list[tuple[float, float]], stored: StoredAnalysis, drops: list[EffectiveDrop], bar_s: float,
                     told: set[float], shifted) -> list[tuple[float, float, float]]:
    """(analysed, at its drop's build, on its phrase line) for each song start: the tone tells where the
    songs change only to a few bars, and a section can't start mid-phrase. The nearest phrase line
    (boothsync.analysis.phrases) within SONG_LINE_BARS, when it is the next bar or more changes there; a
    time the tracklist gave, or one in a stretch the user shifted, stays."""
    feats = stored.features
    if not pairs or not feats:
        return [(a, b, b) for a, b in pairs]
    starts = np.array([f.start for f in feats])
    at = [int(np.argmin(np.abs(starts - d.t))) for d in drops if d.visible]
    tone = tone_of(feats)
    lines, gain = phrase_lines(feats, at, tone), change_strength(feats, tone)
    out: list[tuple[float, float, float]] = []
    for a, b in pairs:
        to = b
        if b not in told and not _inside(b, shifted) and lines:
            i = int(np.argmin(np.abs(starts - b)))
            j = min(lines, key=lambda x: abs(x - i))
            near = float(starts[j])
            if (abs(j - i) <= 1 or (abs(j - i) <= SONG_LINE_BARS and gain[j] > gain[i])) and (
                    not out or near - out[-1][2] > bar_s):
                to = near
        out.append((a, b, to))
    return out


def _effective_songs(stored: StoredAnalysis, ov: AnalysisOverrides, g: Grid, flags: dict,
                     drops: list[EffectiveDrop] | None = None, tl: Tracklist | None = None,
                     on_lines: bool = True, edges: tuple[float, float] | None = None) -> list[EffectiveSong]:
    """`on_lines=False`: song starts as they were before they sat on phrase lines. `edges`: where the tracklist's songs play."""
    if not stored.songs:
        for k in ("song_splits", "song_merges"):
            flags[k] = [True] * len(flags[k])
        return []
    start, end = stored.songs[0].start, stored.songs[-1].end
    bounds = [s.start for s in stored.songs[1:]]
    from_list = _tracklist_bounds(stored, g, tl, edges)
    timed: bool | list[bool] = False
    if from_list is not None:  # the tracklist says how many songs (and maybe where)
        bounds, timed = from_list
    own = dict(zip(bounds, timed if isinstance(timed, list) else [timed] * len(bounds)))  # the list's own times
    shifted = _applied(ov, flags)
    downs = np.array([b.t for b in _downbeats(g)])
    if shifted and len(downs):  # like _snap_parts: analysed bounds sat on the analysed bar lines
        snapped = {(float(downs[int(np.argmin(np.abs(downs - b)))]) if _inside(b, shifted) else b): own[b] for b in bounds}
        own = {b: snapped[b] for b in sorted(snapped) if start + _EPS < b < end - _EPS}
        bounds = list(own)
    # a time the list gives stays; a boundary heard in the sound moves to a nearby drop's build
    snapped_pairs = sorted([(b, b) for b in bounds if own[b]]
                           + _snap_to_builds([b for b in bounds if not own[b]], g, drops or []), key=lambda p: p[1])
    pairs = [(a0, b) for a0, b in snapped_pairs if start + _EPS < b < end - _EPS]
    windows = _handovers(tl)
    if windows is not None:  # every track placed: one song start per change of track
        pairs = [(a0, b) for a0, b in _fit_handovers(pairs, windows, g, drops or []) if start + _EPS < b < end - _EPS]
    bar_s = BEATS_PER_BAR * _period(g)
    pairs = (_on_phrase_lines(pairs, stored, drops or [], bar_s, {b for b in own if own[b]}, shifted) if on_lines
             else [(a, b, b) for a, b in pairs])
    for i, e in enumerate(ov.song_merges):
        # a merge names the boundary where it was when merged: as analysed, or where a drop moved it
        # (or, before song starts sat on phrase lines, a few bars from one)
        near = [p for p in pairs if min(abs(x - e.t) for x in p) <= bar_s + _EPS]
        flags["song_merges"][i] = not near
        if near:
            pairs.remove(min(near, key=lambda p: min(abs(x - e.t) for x in p)))
    bounds = sorted({p[-1] for p in pairs})
    for i, e in enumerate(ov.song_splits):
        db = snap_downbeat(g, e.t)
        ok = db is not None and start + _EPS < db.t < end - _EPS and all(abs(db.t - b) > _EPS for b in bounds)
        flags["song_splits"][i] = not ok
        if ok:
            bounds.append(db.t)
    edges = [start] + sorted(bounds) + [end]
    return [EffectiveSong(id=f"s{j + 1}", start=a, end=b, bpm=_song_bpm(g, a, b))
            for j, (a, b) in enumerate(zip(edges[:-1], edges[1:]))]


def _containing(items, t: float):
    return next((x for x in items if x.start - _EPS <= t < x.end - _EPS), None)


def _missed(stored: StoredAnalysis, g: Grid, drops: list[EffectiveDrop], songs: list[EffectiveSong],
            removed: list[float], dismissed: list[float] | None = None, hit: list[bool] | None = None) -> list[MissedMoment]:
    """See the module docstring. Bars are the stored feature bars (analysed bar lines); each moment
    takes the effective downbeat nearest its bar start for its time and bar number. The 2x rule is
    a ratio of the mapped 0-1 `low` levels (dB mapped over the set), not of energy. `removed` are
    the anchor times of analysed drops the user removed: no moment is offered near one either (the
    user just rejected that spot)."""
    feats = stored.features
    downs = _downbeats(g)
    if len(feats) < MISSED_BEFORE_BARS + MISSED_HOLD_BARS or not downs:
        return []
    low = np.array([f.low for f in feats], dtype=float)
    means = np.convolve(low, np.ones(MISSED_MEAN_BARS) / MISSED_MEAN_BARS, mode="valid")  # means[i] = bars i, i+1
    cands = []
    for i in range(MISSED_BEFORE_BARS, len(feats) - MISSED_HOLD_BARS + 1):
        before = max(MISSED_FLOOR, float(low[i - MISSED_BEFORE_BARS:i].mean()))
        need = MISSED_RISE * before
        if means[i] >= need and all(means[j] >= need for j in range(i, i + MISSED_HOLD_BARS - MISSED_MEAN_BARS + 1)):
            cands.append((float(means[i]) - before, i))
    events: list[int] = []  # one per rise: its biggest jump (later bars of the same rise also qualify)
    for _, i in sorted(cands, key=lambda c: (-c[0], c[1])):
        if all(abs(i - j) > MISSED_BEFORE_BARS for j in events):
            events.append(i)
    down_t = np.array([b.t for b in downs])

    def bar_near(t: float) -> int:
        return downs[int(np.argmin(np.abs(down_t - t)))].bar

    clear = [d.bar for d in drops] + [bar_near(t) for t in removed]
    said_no = [bar_near(t) for t in (dismissed or [])]
    out = []
    for i in events:
        db = downs[int(np.argmin(np.abs(down_t - feats[i].start)))]
        no = [k for k, b in enumerate(said_no) if abs(db.bar - b) <= 1]
        if no:  # the user heard it and said it isn't a drop
            for k in no:
                if hit is not None:
                    hit[k] = True
            continue
        if any(abs(db.bar - b) <= MISSED_CLEAR_BARS for b in clear):
            continue
        song = _containing(songs, db.t)
        out.append(MissedMoment(t=db.t, bar=db.bar, song_id=song.id if song else None))
        if len(out) == MISSED_MAX:
            break
    return out


MIN_MUSIC_S = 10.0  # the music lasts at least this long, however its edges are set


def music_span_of(stored: StoredAnalysis, ov: AnalysisOverrides, of_set: FromEvent | None = None) -> tuple[float, float]:
    """The music's [start, end]: the analysis', with the user's start / end (music_bounds) over it. One of an
    event's sets starts from its own edges instead."""
    m0, m1 = stored.music_span if of_set is None else (of_set.zero_s, of_set.end_s)
    if m1 <= m0:  # no beat was found anywhere (talking, a silent file): all of it, so that it can still be cut and saved
        m0, m1 = 0.0, stored.duration_s
    for b in ov.music_bounds:
        if b.edge == "start":
            m0 = b.t
        else:
            m1 = b.t
    m0 = min(max(0.0, m0), stored.duration_s)
    m1 = min(max(0.0, m1), stored.duration_s)
    return (m0, m1)


BUILD_SCORE = 0.05  # a possible drop's score moves this much per unit of build strength above BUILD_SURE
BUILD_SURE = 0.4  # a build this strong (boothsync.analysis.builds) sets the build part's length


def _phrase(bars: int) -> int:
    """A heard build's length on the phrase: the nearest multiple of 4 bars (at least 4)."""
    return max(4, int(round(bars / 4.0)) * 4)


def _annotate_drops(stored: StoredAnalysis, drops: list[EffectiveDrop], learned) -> None:
    """Each drop's build, intensity and shape-aware score (boothsync.analysis.builds), and the learned blend
    of its score (boothsync.analysis.learning) when a model is in use. In place."""
    feats = stored.features
    if not feats:
        return
    levels = SetLevels(feats)
    for d in drops:
        i = bar_index(feats, d.t)
        b = build_at(feats, i, levels)
        d.build = b
        # the build part runs from where the build is heard, on the phrase, BUILD_MIN..BUILD_MAX bars (a long
        # breakdown before an 8-bar roll is not the build; a 4-bar roll still gets the usual 8)
        if b.bars is not None and b.strength >= BUILD_SURE:
            d.build_bars = int(np.clip(_phrase(b.bars), BUILD_MIN, BUILD_MAX))
        d.intensity = intensity_at(feats, i, b, d.absence_bars, levels).value
        if d.source != "auto":
            continue
        score = float(np.clip(d.score + BUILD_SCORE * (b.strength - BUILD_SURE), 0.0, 1.0))
        if learned is not None:
            from boothsync.analysis.learning import blend, candidate_features

            d.learned = round(float(learned.predict(candidate_features(stored, d, levels))[0]), 3)
            score = blend(score, d.learned, learned.n)
        d.score = round(score, 3)


def _keys(stored: StoredAnalysis, songs: list[EffectiveSong]) -> None:
    from boothsync.analysis.key import song_key

    for s in songs:
        k = song_key(stored.features, s.start, s.end) if stored.features else None
        if k is not None:
            s.key, s.key_name, s.key_confidence = k.camelot, k.name, k.confidence


def effective_analysis(stored: StoredAnalysis, ov: AnalysisOverrides, tracklist: Tracklist | None = None,
                       learned="auto", rekordbox: bool | None = None, of_set: FromEvent | None = None) -> EffectiveAnalysis:
    """`learned`: the drop model blended into the scores (boothsync.analysis.learning) -- "auto": the kept one
    when learning is on and has enough answers; None: the analysis' own scores. `rekordbox`: sections from
    rekordbox's phrases where the tracklist has them; None: as the user set it (MusicSettings). `of_set`: one of
    an event's sets (boothsync.set_clock): its tracklist says what plays between its edges, not before or after."""
    if learned == "auto":
        from boothsync.analysis.learning import active_model

        learned = active_model()
    flags = {k: [False] * len(getattr(ov, k)) for k in AnalysisOverrides.model_fields}
    # confirms first, on the analysed contested stretches: a later bar shift over a confirmed range
    # (which also clears contested there) must not make the confirm look orphaned
    g0 = Grid.model_validate(stored.grid.model_dump())
    flags["bars_confirmed"] = apply_bar_confirms(g0, ov.bars_confirmed)
    g, shift_orphans = apply_bar_shifts(g0, ov.bar_shifts)
    flags["bar_shifts"] = shift_orphans
    drops = _effective_drops(stored, ov, g, flags)
    span = music_span_of(stored, ov, of_set)
    # where the set was marked, not where its edges were moved to since: a moved edge leaves the songs, and so the cuts
    edges = (of_set.zero_s, of_set.end_s) if of_set is not None else None
    ours = lambda songs: songs if edges is None else inside(songs, edges, EDGE_S) or songs  # noqa: E731
    songs = _effective_songs(stored, ov, g, flags, drops, tracklist, edges=edges)
    # what the track files say follows each track's song as the analysis cut it: the user's splits and
    # merges change the songs shown, never which drops and vocals a file brings
    own = (_effective_songs(stored, ov.model_copy(update={"song_splits": [], "song_merges": []}), g,
                            {"song_splits": [], "song_merges": [], **{k: v[:] for k, v in flags.items()
                                                                      if k not in ("song_splits", "song_merges")}},
                            drops, tracklist, edges=edges)
           if ov.song_splits or ov.song_merges else songs)
    own = ours(own)
    drops = _with_file_drops(drops, own, tracklist, ov, g, flags, stored.features)
    _annotate_drops(stored, drops, learned)
    _keys(stored, songs)
    # the songs stay the analysis' own: the export stretches the first and last cuts to its start and end, and
    # leaving the songs alone keeps every cut current (the edit's inputs don't include the music span)
    as_drops = [Drop(**{k: v for k, v in d.model_dump().items() if k in Drop.model_fields}) for d in drops]
    for d, e in zip(as_drops, drops):
        d.promoted = e.visible  # every shown drop makes parts
    song_list = [Song(id=s.id, start=s.start, end=s.end, bpm=s.bpm) for s in songs]
    shifted = _applied(ov, flags)
    sung, cover = _file_sung(own, tracklist)
    on = _sections_on(tracklist, rekordbox)

    def make(way: str | None) -> list:
        if way is None:  # as before the phrase grid
            before = _effective_songs(stored, ov, g, {k: v[:] for k, v in flags.items()}, drops, tracklist, on_lines=False, edges=edges)
            made = legacy_parts(stored.features, g, as_drops, mix=stored.mix, sung=sung, sung_cover=cover,
                                song_list=[Song(id=s.id, start=s.start, end=s.end, bpm=s.bpm) for s in before] or None)
        else:
            given = _rekordbox_phrases(own, tracklist, g) if way == "rekordbox" else None
            made = make_parts(stored.features, g, as_drops, song_list=song_list or None, mix=stored.mix,
                              sung=sung, sung_cover=cover, given=given)
        return _snap_parts([EffectivePart(**p.model_dump()) for p in made], g, shifted)

    parts = _edited_parts(make, on, ov.part_edits, g, songs, flags["part_edits"])
    for p in parts:
        p.energy = energy_level([f for f in stored.features if p.start - _EPS <= f.start < p.end - _EPS])
    note = None
    if tracklist is not None and tracklist.tracks and songs:
        listed = ours(songs)
        for s, name in zip(listed, song_names(listed, tracklist)):
            if name:
                s.name = name
        if len(listed) != len(tracklist.tracks):
            k, n_ = len(tracklist.tracks), len(listed)
            note = (f"The tracklist has {k} tracks and the song map has {n_} songs. "
                    f"{'Split' if n_ < k else 'Merge'} songs until they match, and the names follow.")
        else:
            named = {s.name for s in listed if s.name}
            missing = [tracklist.name(i) for i in range(len(tracklist.tracks))
                       if not tracklist.placeholder(i) and tracklist.name(i) not in named]
            unnamed = [f"Song {j + 1}" for j, s in enumerate(listed) if not s.name]
            if missing:
                quoted = " and ".join(f"“{m}”" for m in missing) if len(missing) <= 3 else \
                    ", ".join(f"“{m}”" for m in missing[:3]) + f" and {len(missing) - 3} more"
                where = " and ".join(unnamed) if len(unnamed) <= 4 else f"{len(unnamed)} songs"
                note = (f"Couldn't tell by sound which of {quoted} plays in {where}. Name them on the song map."
                        if len(missing) > 1 else
                        f"Couldn't tell by sound where {quoted} plays. Name its song on the song map.")
    for i, n in enumerate(ov.names):
        target = _containing(songs if n.target == "song" else parts, n.t)
        flags["names"][i] = target is None
        if target is not None:
            target.name = n.name
    maybes = [] if tracklist is not None and len(tracklist.tracks) > 1 else _song_maybes(stored, ov, g, songs, flags)
    missed_hit = [False] * len(ov.missed_dismissed)
    missed = _missed(stored, g, drops, songs, [e.t for e, o in zip(ov.drops_removed, flags["drops_removed"]) if not o],
                     [e.t for e in ov.missed_dismissed], missed_hit)
    flags["missed_dismissed"] = [not h for h in missed_hit]
    overrides = {k: [{**e.model_dump(), "orphaned": flags[k][i]} for i, e in enumerate(getattr(ov, k))]
                 for k in AnalysisOverrides.model_fields}
    return EffectiveAnalysis(
        stamp=stored.stamp, created_at=stored.created_at, duration_s=stored.duration_s,
        music_span=span, device=stored.device, grid=g, grid_stats=stored.grid_stats,
        energy=_energy(stored, g, shifted), mix=stored.mix, drops=drops, songs=songs, parts=parts,
        overrides=overrides, timings=stored.timings, kick_cuts=stored.kick_cuts,
        missed=missed,
        song_maybes=maybes,
        tracklist_note=note,
        zero_s=of_set.zero_s if of_set is not None else None,
    )


# ------------------------------------------------------------------ PATCH ops

class _Op(BaseModel):
    model_config = {"extra": "forbid", "allow_inf_nan": False}


class AddDrop(_Op):
    op: Literal["add_drop"]
    t: float


class RemoveDrop(_Op):
    op: Literal["remove_drop"]
    t: float


class MoveDrop(_Op):
    op: Literal["move_drop"]
    t: float
    to: float


class PromoteDrop(_Op):
    op: Literal["promote_drop"]
    t: float


class SplitSong(_Op):
    op: Literal["split_song"]
    t: float


class MergeSongs(_Op):
    op: Literal["merge_songs"]
    t: float  # the boundary (start of the second song)


class RenameSong(_Op):
    op: Literal["rename_song"]
    t: float
    name: str | None


class RenamePart(_Op):
    op: Literal["rename_part"]
    t: float
    name: str | None


class ShiftBars(_Op):
    op: Literal["shift_bars"]
    start: float
    end: float
    shift: Literal[-1, 1]


class Reset(_Op):
    op: Literal["reset"]


class ConfirmBars(_Op):
    op: Literal["confirm_bars"]
    start: float
    end: float


class ConfirmDrop(_Op):
    op: Literal["confirm_drop"]
    t: float


class SetMusicEdge(_Op):
    """Where the music starts or ends (master seconds); t null = back to the analysis' own."""

    op: Literal["set_music_start", "set_music_end"]
    t: float | None = None


class DismissPossible(_Op):
    """"Not a drop": mark a possible drop as dismissed (it stays a possible drop)."""

    op: Literal["dismiss_possible"]
    t: float


class DismissMissed(_Op):
    """"Not a drop" on a "bass jumps here" moment: it isn't offered again (by its time)."""

    op: Literal["dismiss_missed"]
    t: float


class DismissSongMaybe(_Op):
    """"Not a new song": hide a possible song change (by its time)."""

    op: Literal["dismiss_song_maybe"]
    t: float


class MovePartEdge(_Op):
    """Move the section boundary at t (within half a beat) to `to`, clamped so both keep a bar."""

    op: Literal["move_part_edge"]
    t: float
    to: float


class SplitPart(_Op):
    """Split the section containing t at t; the right piece takes `kind` (default: the same)."""

    op: Literal["split_part"]
    t: float
    kind: PartKind | None = None


class DeletePart(_Op):
    """Remove the section containing t: it joins the one before (the first joins the next)."""

    op: Literal["delete_part"]
    t: float


class SetPartKind(_Op):
    op: Literal["set_part_kind"]
    t: float
    kind: PartKind


def _finite(x) -> None:
    if isinstance(x, float) and not math.isfinite(x):
        raise ValueError("times must be finite numbers")
    if isinstance(x, dict):
        for v in x.values():
            _finite(v)
    elif isinstance(x, list):
        for v in x:
            _finite(v)


class Restore(_Op):
    """Replace every override with `overrides` (a snapshot, e.g. the `overrides` of an earlier GET;
    the per-entry `orphaned` flag is ignored). Used for undo, redo and reset."""

    op: Literal["restore"]
    overrides: AnalysisOverrides

    @field_validator("overrides", mode="before")
    @classmethod
    def _known_and_finite(cls, v):
        if isinstance(v, dict):
            unknown = set(v) - set(AnalysisOverrides.model_fields)
            if unknown:
                raise ValueError(f"unknown override list {sorted(unknown)[0]!r}")
            _finite(v)
        return v


Op = Annotated[
    Union[AddDrop, RemoveDrop, MoveDrop, PromoteDrop, SplitSong, MergeSongs, RenameSong, RenamePart, ShiftBars, Reset,
          ConfirmBars, ConfirmDrop, DismissPossible, DismissMissed, DismissSongMaybe, SetMusicEdge, MovePartEdge, SplitPart, DeletePart, SetPartKind,
          Restore],
    Field(discriminator="op"),
]


class OpsBody(BaseModel):
    model_config = {"extra": "forbid"}
    ops: list[Op] = Field(min_length=1, max_length=MAX_OPS)


class InvalidOp(ValueError):
    def __init__(self, index: int, detail: str):
        super().__init__(detail)
        self.index = index
        self.detail = detail


def _fmt(t: float, zero: float = 0.0) -> str:
    t = round(t - zero, 1)
    return f"{'−' if t < 0 else ''}{int(abs(t) // 60)}:{abs(t) % 60:04.1f}"


def _check_time(stored: StoredAnalysis, k: str, x: float | None) -> None:
    if x is not None and not 0.0 <= x <= stored.duration_s:
        raise ValueError(f"{k}={x:g} s is outside the master (0..{stored.duration_s:g} s)")


def _restore(stored: StoredAnalysis, ov: AnalysisOverrides, snap: AnalysisOverrides) -> None:
    """Validate a snapshot like the ops that make overrides, then replace every list with it."""
    entries = [e for k in AnalysisOverrides.model_fields for e in getattr(snap, k)]
    if len(entries) > MAX_RESTORE:
        raise ValueError(f"too many overrides to restore ({len(entries)} > {MAX_RESTORE})")
    for e in entries:
        for k in ("t", "to", "from_t", "to_t", "start", "end"):
            _check_time(stored, k, getattr(e, k, None))
        if isinstance(e, PartEdit) and ((e.op == "move_edge" and e.to is None) or (e.op == "set_kind" and e.kind is None)):
            raise ValueError(f"a {e.op} section edit needs {'to' if e.op == 'move_edge' else 'kind'}")
        if isinstance(e, (BarShift, BarRange)) and e.end <= e.start:
            raise ValueError("a bar range must have end > start")
        if isinstance(e, NameOverride):
            e.name = e.name.strip()
            if not e.name:
                raise ValueError("empty name in the snapshot")
            if len(e.name) > NAME_MAX:
                raise ValueError(f"name longer than {NAME_MAX} characters")
    for k in AnalysisOverrides.model_fields:
        setattr(ov, k, [x.model_copy() for x in getattr(snap, k)])


def _sections_on(tracklist: Tracklist | None, rekordbox: bool | None = None) -> str:
    """How the sections are made now (PartEdit.on)."""
    if tracklist is None or not any(t.rekordbox is not None and t.rekordbox.phrases for t in tracklist.tracks):
        return "phrases"
    if rekordbox is None:
        from boothsync.music_settings import load_settings

        rekordbox = load_settings().rekordbox_phrases
    return "rekordbox" if rekordbox else "phrases"


def _apply_one(stored: StoredAnalysis, ov: AnalysisOverrides, op, tracklist: Tracklist | None = None, of_set: FromEvent | None = None) -> None:
    for k in ("t", "to", "start", "end"):
        _check_time(stored, k, getattr(op, k, None))
    if isinstance(op, Restore):
        _restore(stored, ov, op.overrides)
        return
    eff = effective_analysis(stored, ov, tracklist, of_set=of_set)
    said = lambda t: _fmt(t, eff.zero_s or 0.0)  # noqa: E731
    g = eff.grid
    tol = MATCH_BEATS * _period(g)

    def target_drop(t: float) -> EffectiveDrop:
        m = _match(eff.drops, t, tol, anchor=False)
        if m is None:
            raise ValueError(f"no drop at {said(t)}")
        return m

    def downbeat(t: float) -> GridBeat:
        db = snap_downbeat(g, t)
        if db is None:
            raise ValueError(f"no downbeat near {said(t)}")
        return db

    def added_index(d: EffectiveDrop) -> int:
        for i, e in enumerate(ov.drops_added):
            db = snap_downbeat(g, e.t)
            if db is not None and abs(db.t - d.t) <= _EPS:
                return i
        raise ValueError(f"no user drop at {said(d.t)}")  # cannot happen for a resolved user drop

    def undismiss(anchor: float) -> None:  # matched like the view does (survives a re-analysis)
        ov.drops_dismissed = [e for e in ov.drops_dismissed if abs(e.t - anchor) > tol + _EPS]

    def forget(anchor: float) -> None:  # drop the move / promote / dismiss overrides of an analysed drop
        ov.drops_moved = [e for e in ov.drops_moved if abs(e.from_t - anchor) > _EPS]
        ov.drops_promoted = [e for e in ov.drops_promoted if abs(e.t - anchor) > _EPS]
        undismiss(anchor)

    def unconfirm(d: EffectiveDrop) -> None:  # a moved or removed drop loses its confirmation
        ov.drops_confirmed = [e for e in ov.drops_confirmed if abs(e.t - d.t) > tol + _EPS]

    if isinstance(op, Reset):
        for k in AnalysisOverrides.model_fields:
            setattr(ov, k, [])
    elif isinstance(op, AddDrop):
        db = downbeat(op.t)
        here = _match(eff.drops, db.t, tol, anchor=False)
        if here is not None and here.visible:
            raise ValueError(f"there is already a drop at {said(here.t)}")
        undo = [e for e in ov.drops_removed if abs(e.t - db.t) <= tol]
        if here is not None:  # a possible drop there: adding it = promoting it
            ov.drops_promoted.append(DropRef(t=here.anchor_t))
            undismiss(here.anchor_t)
        else:
            # the analysed drop the user removed here comes back; a removal that no longer names one (an undo put it
            # back twice, a new analysis hears nothing there) brings nothing back, so the drop is the user's own
            ov.drops_removed = [e for e in ov.drops_removed if e not in undo]
            back = _match(effective_analysis(stored, ov, tracklist, of_set=of_set).drops, db.t, tol, anchor=False) if undo else None
            if back is None:
                ov.drops_added.append(DropRef(t=db.t))
            elif not back.visible:
                ov.drops_promoted.append(DropRef(t=back.anchor_t))
                undismiss(back.anchor_t)
    elif isinstance(op, RemoveDrop):
        d = target_drop(op.t)
        unconfirm(d)
        if d.source == "user":
            del ov.drops_added[added_index(d)]
        elif d.source == "file":  # only the track's file found it: removed where it is
            ov.drops_removed.append(DropRef(t=d.t))
        else:
            forget(d.anchor_t)
            ov.drops_removed.append(DropRef(t=d.anchor_t))
    elif isinstance(op, MoveDrop):
        d = target_drop(op.t)
        db = downbeat(op.to)
        other = next((x for x in eff.drops if x is not d and abs(x.t - db.t) <= tol), None)
        if other is not None:
            raise ValueError(f"there is already a drop at {said(other.t)}")
        unconfirm(d)
        if d.source == "user":
            ov.drops_added[added_index(d)] = DropRef(t=db.t)
        elif d.source == "file":  # moved = removed here, the user's own drop there
            ov.drops_removed.append(DropRef(t=d.t))
            ov.drops_added.append(DropRef(t=db.t))
        else:
            ov.drops_moved = [e for e in ov.drops_moved if abs(e.from_t - d.anchor_t) > _EPS]
            if abs(db.t - d.anchor_t) > _EPS:  # moved back home: no override left
                ov.drops_moved.append(DropMove(from_t=d.anchor_t, to_t=db.t))
    elif isinstance(op, PromoteDrop):
        d = target_drop(op.t)
        if not d.visible:
            ov.drops_promoted.append(DropRef(t=d.anchor_t))
            undismiss(d.anchor_t)
    elif isinstance(op, SplitSong):
        db = downbeat(op.t)
        if not eff.songs:
            raise ValueError("no songs to split")
        song = _containing(eff.songs, db.t)
        if song is None or abs(db.t - song.start) <= _EPS:
            raise ValueError(f"{said(db.t)} is not inside a song")
        bar_s = BEATS_PER_BAR * _period(g)
        undo = [e for e in ov.song_merges if abs(e.t - db.t) <= bar_s]
        ov.song_merges = [e for e in ov.song_merges if e not in undo]
        # the merged boundary comes back; a merge that no longer names one brings nothing back: split here
        was = {x.start for x in eff.songs}
        back = effective_analysis(stored, ov, tracklist, of_set=of_set).songs if undo else []
        if not any(x.start not in was and abs(x.start - db.t) <= bar_s + _EPS for x in back):
            ov.song_splits.append(SongCut(t=db.t))
    elif isinstance(op, MergeSongs):
        bar_s = BEATS_PER_BAR * _period(g)
        bounds = [s.start for s in eff.songs[1:]]
        near = [b for b in bounds if abs(b - op.t) <= bar_s + _EPS]
        if not near:
            raise ValueError(f"no song boundary near {said(op.t)}")
        b = min(near, key=lambda x: abs(x - op.t))
        split = next((i for i, e in enumerate(ov.song_splits)
                      if (db := snap_downbeat(g, e.t)) is not None and abs(db.t - b) <= _EPS), None)
        if split is not None:
            del ov.song_splits[split]
        else:
            ov.song_merges.append(SongCut(t=b))
    elif isinstance(op, (RenameSong, RenamePart)):
        kind = "song" if isinstance(op, RenameSong) else "part"
        items = eff.songs if kind == "song" else eff.parts
        target = _containing(items, op.t)
        if target is None:
            raise ValueError(f"no {kind} at {said(op.t)}")
        name = (op.name or "").strip()
        if len(name) > NAME_MAX:
            raise ValueError(f"name longer than {NAME_MAX} characters")
        ov.names = [n for n in ov.names
                    if not (n.target == kind and target.start - _EPS <= n.t < target.end - _EPS)]
        if name:
            ov.names.append(NameOverride(target=kind, t=round((target.start + target.end) / 2, 4), name=name))
    elif isinstance(op, ShiftBars):
        if not g.beats:
            raise ValueError("no beat grid to shift")
        if op.end <= op.start:
            raise ValueError("shift range must have end > start")
        start, end = _snap_beat(g, op.start), _snap_beat(g, op.end)
        if end <= start:
            raise ValueError("shift range holds no beats")
        undo = next((s for s in ov.bar_shifts
                     if abs(s.start - start) <= _EPS and abs(s.end - end) <= _EPS and s.shift == -op.shift), None)
        if undo is not None:
            ov.bar_shifts.remove(undo)
        else:
            ov.bar_shifts.append(BarShift(start=start, end=end, shift=op.shift))
    elif isinstance(op, ConfirmBars):
        if not g.beats:
            raise ValueError("no beat grid to confirm")
        if op.end <= op.start:
            raise ValueError("confirm range must have end > start")
        start, end = _snap_beat(g, op.start), _snap_beat(g, op.end)
        if not (end > start and any(a < end - _EPS and b > start + _EPS for a, b in g.contested)):
            raise ValueError(f"no bar start unsure stretch between {said(op.start)} and {said(op.end)}")
        ov.bars_confirmed.append(BarRange(start=start, end=end))
    elif isinstance(op, ConfirmDrop):
        d = target_drop(op.t)
        if d.off_downbeat:
            raise ValueError(f"the drop at {said(d.t)} is off the bar line; move it onto a bar line first")
        if not d.confirmed:  # a sure drop too: the Drops step confirms every found drop (Phase 4a)
            ov.drops_confirmed.append(DropRef(t=d.t))
    elif isinstance(op, SetMusicEdge):
        edge = "start" if op.op == "set_music_start" else "end"
        ov.music_bounds = [b for b in ov.music_bounds if b.edge != edge]
        if op.t is not None:
            other = music_span_of(stored, ov, of_set)
            m0, m1 = (op.t, other[1]) if edge == "start" else (other[0], op.t)
            if m1 - m0 < MIN_MUSIC_S:
                raise ValueError(f"the music must last at least {MIN_MUSIC_S:g} s (start {said(m0)}, end {said(m1)})")
            ov.music_bounds.append(MusicBound(edge=edge, t=op.t))
    elif isinstance(op, DismissPossible):
        d = target_drop(op.t)
        if d.visible or d.anchor_t is None:
            raise ValueError(f"the drop at {said(d.t)} is not a possible drop")
        # a possible drop a track's file passed over reads dismissed too: the user's own no is kept as well,
        # so it leaves the suggestions
        if (not d.dismissed or d.from_file) and not any(abs(e.t - d.anchor_t) <= _EPS for e in ov.drops_dismissed):
            ov.drops_dismissed.append(DropRef(t=d.anchor_t))
    elif isinstance(op, DismissMissed):
        bar_s = BEATS_PER_BAR * _period(g)
        m = min((x for x in eff.missed if abs(x.t - op.t) <= bar_s + _EPS), key=lambda x: abs(x.t - op.t), default=None)
        if m is None:
            raise ValueError(f"no bass jump near {said(op.t)}")
        if not any(abs(e.t - m.t) <= _EPS for e in ov.missed_dismissed):
            ov.missed_dismissed.append(DropRef(t=m.t))
    elif isinstance(op, DismissSongMaybe):
        bar_s = BEATS_PER_BAR * _period(g)
        t = next((t for t in stored.song_maybes if abs(t - op.t) <= bar_s + _EPS), None)
        if t is None:
            raise ValueError(f"no possible song change near {said(op.t)}")
        if not any(abs(e.t - t) <= _EPS for e in ov.song_maybes_dismissed):
            ov.song_maybes_dismissed.append(SongCut(t=t))
    elif isinstance(op, MovePartEdge):
        parts, on = eff.parts, _sections_on(tracklist)
        j = _edge_near(parts, op.t, 0.5 * _period(g))
        if j is None:
            raise ValueError(f"no section edge near {said(op.t)}")
        lo, hi = _edge_range(parts, j, BEATS_PER_BAR * _period(g))
        if lo > hi + _EPS:
            raise ValueError("a section must last at least one bar")
        to = round(_clamp_edge(g, op.to, lo, hi), 4)
        if abs(to - parts[j].start) > _EPS:
            ov.part_edits.append(PartEdit(op="move_edge", t=parts[j].start, to=to, on=on))
    elif isinstance(op, (SplitPart, DeletePart, SetPartKind)):
        p = _containing(eff.parts, op.t)
        if p is None:
            raise ValueError(f"no section at {said(op.t)}")
        mid, on = round((p.start + p.end) / 2, 4), _sections_on(tracklist)
        if isinstance(op, SplitPart):
            if not _split_ok(p, op.t, BEATS_PER_BAR * _period(g)):
                raise ValueError("a section must last at least one bar")
            ov.part_edits.append(PartEdit(op="split", t=op.t, kind=op.kind, on=on))
        elif isinstance(op, DeletePart):
            if len(eff.parts) < 2:
                raise ValueError("the only section can't be deleted")
            ov.part_edits.append(PartEdit(op="delete", t=mid, on=on))
        elif p.kind != op.kind:
            ov.part_edits.append(PartEdit(op="set_kind", t=mid, kind=op.kind, on=on))


def apply_ops(stored: StoredAnalysis, ov: AnalysisOverrides, ops: list, tracklist: Tracklist | None = None, of_set: FromEvent | None = None) -> AnalysisOverrides:
    """New overrides with `ops` applied in order (inputs untouched). InvalidOp(index, detail)
    on the first op that cannot apply; then nothing applies."""
    out = ov.model_copy(deep=True)
    for i, op in enumerate(ops):
        try:
            _apply_one(stored, out, op, tracklist, of_set)
        except ValueError as exc:
            raise InvalidOp(i, str(exc)) from None
    return out
