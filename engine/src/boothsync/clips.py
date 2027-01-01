"""The clip bank: saved drops, parts and ranges, as pure functions over the effective analysis.

A clip is stored by master time (boothsync.project.models.Clip). Everything about its song and drop is
resolved here at read time, so renaming a song renames its automatic clip names and a re-analysis
keeps every clip. A clip is never deleted automatically.
"""
from __future__ import annotations

import bisect
import math
import re
import secrets
from datetime import datetime, timezone
from typing import Annotated, Literal, Union

import numpy as np
from pydantic import BaseModel, Field

from boothsync.analysis.effective import EffectiveAnalysis, EffectiveDrop, EffectiveSong
from boothsync.project.models import Clip, EditSettings, EffectSettings, LastExport
from boothsync.set_clock import clock

POSTER_EDGE_S = 0.02  # under one frame at 30 fps
NAME_MAX = 80
MAX_OPS = 100
MAX_CLIPS = 1000
DROP_MATCH_S = 0.05  # a drop asked for by time is one within this many seconds of it
DROP_MOVED_BEATS = 0.5  # a clip keeps its drop when a new analysis moves the drop by up to this much
SAME_CLIP_BEATS = 16  # "Add a clip for every drop" makes one clip for drops closer than this: 4 bars
# A drop clip's shape, in bars around the drop (`drop_clip_bars`): what leads in, then how long it stays.
LEAD_BARS, LEAD_MEDIUM_BARS, LEAD_MAX_BARS = 2, 4, 8  # no real build / a fair one (its last phrase) / at most
BUILD_STRONG, BUILD_FAIR = 0.6, 0.4  # build.strength: a strong build is heard from where it starts
PHRASE_BARS = 4
STAY_MIN_BARS, STAY_BARS = 8, 16  # after the drop: at least one 8-bar phrase, two for a big drop
INTENSITY_BIG, INTENSITY_FAIR = 0.7, 0.6  # a big drop stays 16 bars, a fair one 12, a smaller one 8
FALL = 0.7  # the drop is over where the low end stays under this share of its first 8 bars for 2 phrases
FIT_MAX_S = 45.5  # a drop clip is made 15 to about 45 seconds long
SCORE_INTENSITY, SCORE_BUILD = 0.8, 0.2  # a clip's score, 0-1 (the intensity already has the build in it, a little)
CLIP_MIN_S = 15.0  # a clip's edit is 15 to 60 seconds long
CLIP_MAX_S = 60.0
SNAP_BEATS = 4  # a span end snaps to a downbeat at most this many beats away
SNAP_CONFIDENCE = 0.5
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")  # not allowed in XML 1.0: kept out of saved names
MIN_BEATS = 4  # a clip is at least one bar
_ID = re.compile(r"^[0-9a-f]{12}$")


class TooShort(ValueError):
    """The range is shorter than one bar."""


class InvalidOp(ValueError):
    def __init__(self, index: int, detail: str):
        super().__init__(detail)
        self.index = index
        self.detail = detail


class ClipView(BaseModel):
    id: str
    start: float
    end: float
    name: str
    auto_name: bool
    source: Literal["drop", "span"]
    song_id: str | None
    song_label: str
    drop_n: int | None
    bars: float | None
    drop_missing: bool
    seconds: float
    in_range: bool  # 15 to 60 seconds: a clip's edit can be made and exported
    stale: bool  # it has an edit and the set moved under it
    has_edit: bool
    export_state: Literal["never", "current", "changed"]
    fade_out_s: float
    poster_t: float | None = Field(default=None, exclude_if=lambda v: v is None)  # the picked poster (master seconds)
    drop_t: float | None  # the drop's anchor time (a drop clip), so the UI can send `restore` for undo / redo
    created_at: datetime
    # as stored on the clip (None when unset), so a `restore` from the UI's undo puts them back unchanged
    edit_settings: EditSettings | None
    effect_settings: EffectSettings | None
    last_export: LastExport | None
    # the picture thumbnail's cache key (GET .../clips/{id}/thumb?k=...); None: no picture (boothsync.clips_thumb)
    thumb_key: str | None = None
    score: float | None = None  # a drop clip's, 0-1 (drop_score); None: a range, or its drop is gone
    rank: int | None = None  # 1 = the best score of the bank's clips; None without a score


# ------------------------------------------------------------------ helpers

mmss = clock


def _anchor(d: EffectiveDrop) -> float:
    return d.anchor_t if d.anchor_t is not None else d.t


def _period(a: EffectiveAnalysis) -> float:
    b = a.grid.beats
    return (b[-1].t - b[0].t) / (len(b) - 1) if len(b) > 1 else 0.5


def _nearest_beat(a: EffectiveAnalysis, t: float) -> int:
    ts = [b.t for b in a.grid.beats]
    i = bisect.bisect_left(ts, t)
    if i == 0:
        return 0
    if i == len(ts):
        return len(ts) - 1
    return i if ts[i] - t < t - ts[i - 1] else i - 1


def _beat_pos(a: EffectiveAnalysis, t: float) -> float | None:
    """Fractional grid-beat index of `t`; None outside the grid."""
    beats = a.grid.beats
    if len(beats) < 2 or t < beats[0].t - 1e-6 or t > beats[-1].t + 1e-6:
        return None
    ts = [b.t for b in beats]
    i = min(max(bisect.bisect_right(ts, t) - 1, 0), len(ts) - 2)
    return i + (t - ts[i]) / (ts[i + 1] - ts[i])


def _song_of(a: EffectiveAnalysis | None, t: float) -> tuple[EffectiveSong | None, str]:
    """The song containing `t` and its label, or (None, "")."""
    if a is None:
        return None, ""
    for i, s in enumerate(a.songs):
        if s.start <= t < s.end or (i == len(a.songs) - 1 and t == s.end):
            return s, s.name or f"Song {i + 1}"  # the UI's label rule (ui/src/lib/songMap.ts)
    return None, ""


def range_name(a: EffectiveAnalysis | None, start: float, end: float, limit: int | None = None) -> str:
    """"<song label> · m:ss–m:ss", without control characters. With a `limit` (characters) the song
    label is shortened to fit, never the times."""
    _, label = _song_of(a, start)
    label = _CONTROL.sub("", label).strip()
    zero = (a.zero_s if a is not None else None) or 0.0
    span = f"{mmss(start, zero)}–{mmss(end, zero)}"
    room = len(label) if limit is None else limit - len(span) - len(" · ")
    if not label or room <= 0:
        return span
    if len(label) > room:
        label = label[:room - 1].rstrip() + "…"
    return f"{label} · {span}"


# ------------------------------------------------------------------ spans

def _stay_bars(a: EffectiveAnalysis, drop: EffectiveDrop, k: int) -> int:
    """Bars a drop clip stays after the drop at grid beat `k`: by how big it lands, cut short on a phrase
    where its low end goes for good, or at the end of its drop section."""
    size = drop.intensity
    stay = STAY_BARS if size is None or size >= INTENSITY_BIG else 12 if size >= INTENSITY_FAIR else STAY_MIN_BARS
    low = dict(a.energy)
    bar = a.grid.beats[k].bar

    def level(first: int, n: int) -> float | None:
        v = [low[b] for b in range(bar + first, bar + first + n) if b in low]
        return sum(v) / len(v) if v else None

    full = level(0, STAY_MIN_BARS)
    for q in range(STAY_MIN_BARS, stay, PHRASE_BARS):
        two = [level(q, PHRASE_BARS), level(q + PHRASE_BARS, PHRASE_BARS)]  # one low phrase is only a fill
        if full and all(x is not None and x < FALL * full for x in two):
            stay = q
            break
    part = next((p for p in a.parts if p.kind == "drop" and p.start - 0.05 <= drop.t < p.end), None)
    if part is not None:
        long = round((_nearest_beat(a, part.end) - k) / 4)
        if STAY_MIN_BARS <= long < stay:
            stay = long
    return stay


def drop_clip_bars(a: EffectiveAnalysis, drop: EffectiveDrop) -> tuple[int, int]:
    """(bars before, bars after) the drop for its clip, from the music. A strong build is heard from where it
    starts (4 to 8 bars), a fair one for its last 4 bars, else 2 bars lead in; `_stay_bars` is how long it
    stays. Trimmed (the end first, by phrases) to 45 seconds and lengthened to 15."""
    beats = a.grid.beats
    k = _nearest_beat(a, drop.t)
    build = drop.build
    lead = LEAD_BARS
    if build is not None and build.strength >= BUILD_STRONG:
        lead = min(max(build.bars or LEAD_MAX_BARS, LEAD_MEDIUM_BARS), LEAD_MAX_BARS)
    elif build is not None and build.strength >= BUILD_FAIR:
        lead = LEAD_MEDIUM_BARS
    stay = _stay_bars(a, drop, k)
    room_before, room_after = k // 4, (len(beats) - 1 - k) // 4

    def seconds() -> float:
        return beats[min(k + 4 * stay, len(beats) - 1)].t - beats[max(k - 4 * lead, 0)].t

    while seconds() > FIT_MAX_S and stay - PHRASE_BARS >= STAY_MIN_BARS:
        stay -= PHRASE_BARS
    while seconds() > FIT_MAX_S and lead > LEAD_BARS:
        lead -= 1
    while seconds() < CLIP_MIN_S and stay < room_after:
        stay += PHRASE_BARS
    while seconds() < CLIP_MIN_S and lead < room_before:  # (near the set's end the lead-in makes up what is missing)
        lead += 1
    return lead, stay


def drop_clip_span(a: EffectiveAnalysis, drop: EffectiveDrop) -> tuple[float, float]:
    """The drop's clip (`drop_clip_bars` around the drop's grid beat), clamped to the grid ends and [0, duration]."""
    beats = a.grid.beats
    if not beats:
        return max(0.0, drop.t), min(a.duration_s, drop.t)
    k = _nearest_beat(a, drop.t)
    lead, stay = drop_clip_bars(a, drop)
    lo = beats[max(k - 4 * lead, 0)].t
    hi = beats[min(k + 4 * stay, len(beats) - 1)].t
    return max(0.0, lo), min(a.duration_s, hi)


def span_of_length(a: EffectiveAnalysis, start: float, end: float, seconds: float) -> tuple[float, float]:
    """The clip made as long as `seconds` allows, in whole bars: it keeps its start and ends on the last bar line
    within `seconds` of it. Where the music's grid ends first, it starts earlier instead. Without a grid it stays."""
    bt = [b.t for b in a.grid.beats]
    if len(bt) < 5:
        return start, end
    k = _nearest_beat(a, start)
    last = len(bt) - 1

    def bars(k0: int) -> int:
        n = 0
        while k0 + 4 * (n + 1) <= last and bt[k0 + 4 * (n + 1)] - bt[k0] <= seconds + 1e-6:
            n += 1
        return n

    n = bars(k)
    while k - 4 >= 0 and k + 4 * (n + 1) > last and bt[k + 4 * n] - bt[k - 4] <= seconds + 1e-6:
        k -= 4  # the set ends: the bars it can't have after, it has before
    if n == 0:
        return start, end
    return max(0.0, bt[k]), min(a.duration_s, bt[k + 4 * n])


def _drop_of(a: EffectiveAnalysis, t: float) -> EffectiveDrop | None:
    """The visible drop a clip's `drop_t` names: the nearest one, where it is now."""
    reach = max(DROP_MATCH_S, DROP_MOVED_BEATS * _period(a))
    best = min((d for d in a.drops if d.visible), key=lambda d: abs(_anchor(d) - t), default=None)
    return best if best is not None and abs(_anchor(best) - t) <= reach else None


def drop_score(drop: EffectiveDrop) -> float | None:
    """How good a clip the drop makes, 0-1: how big it lands and the build into it. None without a reading."""
    if drop.intensity is None:
        return None
    return round(SCORE_INTENSITY * drop.intensity + SCORE_BUILD * (drop.build.strength if drop.build else 0.0), 3)


def _snap_end(a: EffectiveAnalysis, t: float) -> float:
    reach = SNAP_BEATS * _period(a) + 1e-6
    best = None
    for b in a.grid.beats:
        if b.beat_in_bar == 1 and b.bar >= 1 and b.confidence >= SNAP_CONFIDENCE and abs(b.t - t) <= reach:
            if best is None or abs(b.t - t) < abs(best - t):
                best = b.t
    return t if best is None else best


def snap_span(a: EffectiveAnalysis, start: float, end: float) -> tuple[float, float]:
    """Each end goes to the nearest confident downbeat within 4 beats, else stays. TooShort below 4 beats."""
    s, e = _snap_end(a, start), _snap_end(a, end)
    if e <= s or (e - s) < MIN_BEATS * _period(a) - 1e-6:
        raise TooShort("Pick a longer range: a clip is at least one bar.")
    return s, e


EDGE_REACH_BEATS = 4  # a clip's edge moves at most this far to a clean cut of the full set


def clean_edges(a: EffectiveAnalysis, start: float, end: float, shots) -> tuple[float, float]:
    """`start` and `end` moved to the nearest cut of the full set's edit (`shots`) within EDGE_REACH_BEATS
    beats where the shot inside the clip is clean: a camera's moving picture (no held frame, no stretch
    without picture) and no sliver. An edge with no such cut near stays; the clip stays 15 to 60 s."""
    from boothsync.edit.picture import is_sliver, whole_shots

    if not shots:
        return start, end
    bt = np.array([b.t for b in a.grid.beats], float)
    reach = EDGE_REACH_BEATS * _period(a) + 1e-6
    runs = whole_shots(shots)
    heads = {round(s.start, 6): s for s in shots if s.cut != "continue"}

    def clean(t0: float, t1: float) -> bool:
        s = heads.get(round(t0, 6))
        return (s is not None and s.camera_id is not None and s.recording_id is not None and s.hold is None
                and "no_footage" not in s.flags and not is_sliver(bt, t0, t1))

    starts = [r0 for r0, r1 in runs if clean(r0, r1)]
    ends = [r1 for r0, r1 in runs if clean(r0, r1)]

    def near(t: float, opts: list[float], ok) -> float:
        best = [x for x in opts if abs(x - t) <= reach and ok(x)]
        return min(best, key=lambda x: abs(x - t)) if best else t

    def fits(s0: float, e0: float) -> bool:
        return CLIP_MIN_S - 1e-6 <= e0 - s0 <= CLIP_MAX_S + 1e-6 or abs((e0 - s0) - (end - start)) < 1e-6

    s = near(start, starts, lambda x: fits(x, end))
    e = near(end, ends, lambda x: x > s and fits(s, x))
    return s, e


# ------------------------------------------------------------------ views

def export_state_of(clip: Clip, fingerprint: str | None) -> Literal["never", "current", "changed"]:
    """never without a last export; current when it matches `fingerprint`; else changed (also when
    the fingerprint is not known)."""
    if clip.last_export is None:
        return "never"
    return "current" if fingerprint is not None and fingerprint == clip.last_export.fingerprint else "changed"


def clip_views(clips: list[Clip], a: EffectiveAnalysis | None, *,
               edit_states: dict[str, tuple[bool, bool]] | None = None,
               fingerprints: dict[str, str] | None = None,
               thumb_keys: dict[str, str] | None = None) -> list[ClipView]:
    """`edit_states` {clip id: (has_edit, stale)}, `fingerprints` {clip id: export fingerprint} and
    `thumb_keys` {clip id: thumbnail key} are facts the caller computed; a clip missing from them has no
    edit / no known fingerprint / no picture. In set order; `rank` says which is best."""
    edit_states = edit_states or {}
    thumb_keys = thumb_keys or {}
    fingerprints = fingerprints or {}
    out: list[ClipView] = []
    for c in sorted(clips, key=lambda c: (c.start, c.id)):
        is_drop = c.source == "drop" and c.drop_t is not None
        song, label = _song_of(a, c.drop_t if is_drop else c.start)
        drop_n: int | None = None
        score: float | None = None
        missing = False
        if c.source == "drop":
            match = None
            if a is not None and is_drop:
                match = _drop_of(a, c.drop_t)
            missing = match is None
            score = drop_score(match) if match is not None else None
            if match is not None and song is not None:
                inside = sorted((d for d in a.drops if d.visible and song.start <= d.t < song.end), key=lambda d: d.t)
                drop_n = next((i + 1 for i, d in enumerate(inside) if d is match), None)
        if c.name is not None:
            name, auto = c.name, False
        elif c.source == "drop":
            name = (f"{label} · Drop {drop_n}" if label and drop_n is not None
                    else f"Drop at {mmss(c.drop_t if c.drop_t is not None else c.start, (a.zero_s if a is not None else None) or 0.0)}")
            auto = True
        else:
            name, auto = range_name(a, c.start, c.end), False
        pa, pb = (_beat_pos(a, c.start), _beat_pos(a, c.end)) if a is not None else (None, None)
        bars = round((pb - pa) / 4, 2) if pa is not None and pb is not None else None
        seconds = c.end - c.start
        has_edit, stale = edit_states.get(c.id, (False, False))
        out.append(ClipView(id=c.id, start=c.start, end=c.end, name=name, auto_name=auto, source=c.source,
                            song_id=song.id if song else None, song_label=label, drop_n=drop_n,
                            bars=bars, drop_missing=missing, drop_t=c.drop_t, created_at=c.created_at,
                            seconds=seconds, in_range=CLIP_MIN_S - 1e-6 <= seconds <= CLIP_MAX_S + 1e-6,
                            stale=stale, has_edit=has_edit, fade_out_s=c.fade_out_s, poster_t=c.poster_t,
                            edit_settings=c.edit_settings, effect_settings=c.effect_settings, last_export=c.last_export,
                            export_state=export_state_of(c, fingerprints.get(c.id)),
                            thumb_key=thumb_keys.get(c.id), score=score))
    scored = sorted((v for v in out if v.score is not None), key=lambda v: (-v.score, v.start))
    for n, v in enumerate(scored, 1):
        v.rank = n
    return out


# ------------------------------------------------------------------ PATCH ops

class _Op(BaseModel):
    model_config = {"extra": "forbid", "allow_inf_nan": False}


class AddDrop(_Op):
    op: Literal["add_drop"]
    t: float
    seconds: float | None = Field(None, ge=CLIP_MIN_S, le=CLIP_MAX_S)  # as long as this allows (`span_of_length`), not what the music says


class AddSpan(_Op):
    op: Literal["add_span"]
    start: float
    end: float
    name: str | None = None


class Rename(_Op):
    op: Literal["rename"]
    id: str
    name: str | None


class Remove(_Op):
    op: Literal["remove"]
    id: str


class Restore(_Op):
    op: Literal["restore"]
    clips: list[Clip]


class SetFadeOut(_Op):
    op: Literal["set_fade_out"]
    id: str
    seconds: float


class SetPoster(_Op):
    op: Literal["set_poster"]
    id: str
    t: float | None  # master seconds inside the clip; None: back to the app's own pick


class AddEveryDrop(_Op):
    op: Literal["add_every_drop"]
    seconds: float | None = Field(None, ge=CLIP_MIN_S, le=CLIP_MAX_S)


Op = Annotated[Union[AddDrop, AddSpan, Rename, Remove, Restore, SetFadeOut, SetPoster, AddEveryDrop], Field(discriminator="op")]


class OpsBody(BaseModel):
    model_config = {"extra": "forbid"}
    ops: list[Op] = Field(min_length=1, max_length=MAX_OPS)


def needs_analysis(ops: list) -> bool:
    return any(isinstance(o, (AddDrop, AddSpan, AddEveryDrop)) for o in ops)


def _clean_name(i: int, name: str | None) -> str | None:
    if name is None:
        return None
    name = _CONTROL.sub("", name).strip()
    if len(name) > NAME_MAX:
        raise InvalidOp(i, f"Use a name of {NAME_MAX} characters or fewer.")
    return name or None


def _check_restore(i: int, clips: list[Clip], duration: float | None) -> None:
    if len(clips) > MAX_CLIPS:
        raise InvalidOp(i, f"Restore at most {MAX_CLIPS} clips.")
    seen: set[str] = set()
    for c in clips:
        if not _ID.match(c.id) or c.id in seen:
            raise InvalidOp(i, f"clip {c.id!r}: ids must be unique 12-character hex strings")
        seen.add(c.id)
        if not (math.isfinite(c.start) and math.isfinite(c.end)) or not 0 <= c.start < c.end:
            raise InvalidOp(i, f"clip {c.id}: a clip must start before it ends, inside the set")
        if duration is not None and c.end > duration + 1e-6:
            raise InvalidOp(i, f"clip {c.id}: a clip must end inside the set")
        if c.source == "drop" and (c.drop_t is None or not math.isfinite(c.drop_t)):
            raise InvalidOp(i, f"clip {c.id}: a drop clip needs its drop time")
        if c.source == "span" and c.name is None:
            raise InvalidOp(i, f"clip {c.id}: a range clip needs a name")
        if c.name is not None and (not c.name.strip() or len(c.name) > NAME_MAX):
            raise InvalidOp(i, f"clip {c.id}: use a name of 1 to {NAME_MAX} characters")


def _check_room(i: int, cur: list[Clip], adding: int) -> None:
    if len(cur) + adding > MAX_CLIPS:
        raise InvalidOp(i, f"A set holds at most {MAX_CLIPS} clips. Remove some first.")


def apply_ops(clips: list[Clip], a: EffectiveAnalysis | None, ops: list, duration: float | None,
              *, now: datetime | None = None) -> tuple[list[Clip], str | list[str] | None, str | None]:
    """(new clips, added id (a list of ids after add_every_drop), existing id). All or nothing: InvalidOp on the first op that cannot apply;
    `clips` is never mutated. `a` may be None only when `ops` has no add_drop / add_span."""
    cur = list(clips)
    added: str | list[str] | None = None
    existing = None
    now = now or datetime.now(timezone.utc)
    for i, op in enumerate(ops):
        if isinstance(op, AddDrop):
            assert a is not None
            if not a.grid.beats:
                raise InvalidOp(i, "No beat grid here")
            drop = next((d for d in a.drops if d.visible and (abs(d.t - op.t) <= DROP_MATCH_S
                                                               or abs(_anchor(d) - op.t) <= DROP_MATCH_S)), None)
            if drop is None:
                raise InvalidOp(i, f"There is no drop at {mmss(op.t, a.zero_s or 0.0)}.")
            at = _anchor(drop)
            dup = next((c for c in cur if c.source == "drop" and c.drop_t is not None
                        and _drop_of(a, c.drop_t) is drop), None)
            if dup is not None:
                existing, added = dup.id, None
                continue
            _check_room(i, cur, 1)
            s, e = drop_clip_span(a, drop)
            if op.seconds is not None:
                s, e = span_of_length(a, s, e, op.seconds)
            c = Clip(id=secrets.token_hex(6), start=s, end=e, name=None, source="drop", drop_t=at, created_at=now)
            cur.append(c)
            added, existing = c.id, None
        elif isinstance(op, AddSpan):
            assert a is not None
            if not 0 <= op.start < op.end <= (duration if duration is not None else a.duration_s) + 1e-6:
                raise InvalidOp(i, "Pick a range inside the set.")
            try:
                s, e = snap_span(a, op.start, op.end)
            except TooShort as exc:
                raise InvalidOp(i, str(exc)) from None
            s, e = max(0.0, s), min(a.duration_s, e)
            dup = next((c for c in cur if c.source == "span" and abs(c.start - s) <= 1e-6 and abs(c.end - e) <= 1e-6), None)
            if dup is not None:  # the same snapped ends are already in the bank
                existing, added = dup.id, None
                continue
            _check_room(i, cur, 1)
            name = _clean_name(i, op.name) or range_name(a, s, e, NAME_MAX)
            c = Clip(id=secrets.token_hex(6), start=s, end=e, name=name, source="span", created_at=now)
            cur.append(c)
            added, existing = c.id, None
        elif isinstance(op, Rename):
            idx = next((k for k, c in enumerate(cur) if c.id == op.id), None)
            if idx is None:
                raise InvalidOp(i, "That clip is no longer in the bank.")
            name = _clean_name(i, op.name)
            if name is None and cur[idx].source == "span":
                name = range_name(a, cur[idx].start, cur[idx].end, NAME_MAX)
            cur[idx] = cur[idx].model_copy(update={"name": name})
        elif isinstance(op, SetFadeOut):
            idx = next((k for k, c in enumerate(cur) if c.id == op.id), None)
            if idx is None:
                raise InvalidOp(i, "That clip is no longer in the bank.")
            if not 0 <= op.seconds <= 4 or abs(op.seconds * 2 - round(op.seconds * 2)) > 1e-9:
                raise InvalidOp(i, "Use a fade out of 0 to 4 seconds, in steps of 0.5.")
            cur[idx] = cur[idx].model_copy(update={"fade_out_s": op.seconds})
        elif isinstance(op, SetPoster):
            idx = next((k for k, c in enumerate(cur) if c.id == op.id), None)
            if idx is None:
                raise InvalidOp(i, "That clip is no longer in the bank.")
            t = op.t
            if t is not None:
                c0 = cur[idx]
                # the playhead at the clip's very first or last frame is rounded to a millisecond on its
                # way here, and may land a hair outside: still that frame
                if not c0.start - POSTER_EDGE_S <= t <= c0.end + POSTER_EDGE_S:
                    raise InvalidOp(i, "Pick a moment inside the clip.")
                t = min(max(t, c0.start), max(c0.start, c0.end - POSTER_EDGE_S))
            cur[idx] = cur[idx].model_copy(update={"poster_t": t})
        elif isinstance(op, AddEveryDrop):
            assert a is not None
            if not a.grid.beats:
                raise InvalidOp(i, "No beat grid here")
            new_ids: list[str] = []
            for drop in sorted((d for d in a.drops if d.visible), key=lambda d: d.t):
                at = _anchor(drop)
                near = SAME_CLIP_BEATS * _period(a) - 1e-6
                if any(c.source == "drop" and c.drop_t is not None and abs(c.drop_t - at) < near for c in cur):
                    continue
                s, e = drop_clip_span(a, drop)
                if op.seconds is not None:
                    s, e = span_of_length(a, s, e, op.seconds)
                _check_room(i, cur, 1)
                c = Clip(id=secrets.token_hex(6), start=s, end=e, name=None, source="drop", drop_t=at, created_at=now)
                cur.append(c)
                new_ids.append(c.id)
            added, existing = new_ids, None
        elif isinstance(op, Remove):
            if not any(c.id == op.id for c in cur):
                raise InvalidOp(i, "That clip is no longer in the bank.")
            cur = [c for c in cur if c.id != op.id]
        else:
            _check_restore(i, op.clips, duration if duration is not None else (a.duration_s if a else None))
            # the same rules as rename and set_poster; a poster outside its clip goes back to the app's own pick
            back = [c.model_copy(update={"name": _clean_name(i, c.name),
                                         "poster_t": c.poster_t if c.poster_t is not None and c.start <= c.poster_t <= c.end else None}) for c in op.clips]
            now_by_id = {c.id: c for c in cur}
            # the bank owns only a clip's name, fade out and poster; a clip still in the bank keeps its span, settings
            # and export state as its own edit left them. A clip coming back takes its snapshot whole.
            if any(c.name is None and c.source == "span" for c in back):
                raise InvalidOp(i, f"Use a name of 1 to {NAME_MAX} characters.")
            cur = [now_by_id[c.id].model_copy(update={"name": c.name, "fade_out_s": c.fade_out_s, "poster_t": c.poster_t})
                   if c.id in now_by_id else c for c in back]
    return cur, added, existing
