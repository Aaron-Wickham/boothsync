"""Cut candidates: the only places a cut may ever land (pure).

Every cut lands on a grid beat with confidence >= CONF_THRESHOLD, on a timed drop, on a song's
start (after the first, unless a drop cuts within MIN_BEATS of it: a forced "song" cut, so no shot
crosses into the next song, as a hand edit may not), or on a kick-stem cut time (R12). Inside
`grid.unsure` with no kick cut the shot holds.

Beat k is a candidate iff (k - anchor(k)) % rate(k) == 0. The anchor is the beat of the nearest
timed visible drop in the same song (so contested bar phase never shifts a drop's rhythm), else
the song's first confident downbeat outside `contested`, else its first confident beat. Rates are
powers of two, so candidate sets nest and stay on the drop's bar lines.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal

import numpy as np

from boothsync.analysis.effective import EffectiveAnalysis, _containing
from boothsync.analysis.grid import CONF_THRESHOLD
from boothsync.project.models import EditSettings

# beats per shot at Normal: calm openings, breakdowns and endings, a middle pace while a track runs, a fast drop
# (ui/src/lib/editPanel.ts KIND_RATE shows these)
RATE = {"intro": 16, "verse": 8, "hook": 8, "groove": 8, "build": 16, "drop": 4, "breakdown": 16, "outro": 16, "mix": 16,
        "outside": 16}
BUILD_STEPS = (16, 8, 4, 2)  # a build's quarters, earliest first (counted back from the drop)
MIN_BEATS = 2
MAX_BEATS = 32
KICK_TOL = 0.25  # beats
_EPS = 1e-6


@dataclass(frozen=True, slots=True)
class Candidate:
    t: float
    beat: int  # index into grid.beats (the nearest beat for a kick / drop cut)
    kind: Literal["beat", "kick", "drop", "song"]
    forced: bool
    rate: int
    part_id: str | None
    stretch: int  # drop-to-drop stretch: how many visible drops are at or before this cut
    level: str = "set"  # where `rate` came from: "section" | "kind" | "song" | "set"
    phrase: bool = True  # on a two-shot phrase line (every 2 x rate from the anchor): a longer shot ends here
    step: int = 0  # beats from its anchor (the drop, else the song's first downbeat): where it sits in the phrase
    half: bool = False  # a half-rate beat (`candidates(halves=True)`): a cut here makes a half-length shot


def _spans(t: np.ndarray, spans) -> np.ndarray:
    """Beats inside any of the (a, b) spans (inclusive, like effective._inside)."""
    m = np.zeros(len(t), bool)
    for a, b in spans:
        m |= (t >= a - _EPS) & (t <= b + _EPS)
    return m


def confirmed_matters(d, unsure) -> bool:
    """Whether a drop's `confirmed` flag changes the cuts: only a timed, on-downbeat, visible drop
    inside an unsure stretch of the beat grid reads it (see `candidates`)."""
    return bool(d.visible and d.timed and not d.off_downbeat and _spans(np.array([d.t]), unsure)[0])


def _label(t: np.ndarray, items) -> np.ndarray:
    """Index of the item (start/end, sorted, contiguous or not) containing each beat; -1 = none."""
    out = np.full(len(t), -1, int)
    for i, x in enumerate(items):
        lo = int(np.searchsorted(t, x.start - _EPS, "left"))
        hi = int(np.searchsorted(t, x.end - _EPS, "left"))
        out[lo:hi] = i
    return out


def _periods(t: np.ndarray) -> np.ndarray:
    if len(t) < 2:
        return np.full(len(t), 0.5)
    d = np.diff(t)
    return np.append(d, d[-1])


def ramp_steps(start: int, end: int) -> tuple[int, int, int, int]:
    """A build's four quarters, earliest first, from `start` to `end` beats per shot: log2 of the
    rate interpolated linearly across the quarters and rounded (a tie goes toward `end`), so every
    step is a power of two and the first and last quarters are exactly `start` and `end`."""
    a, b = math.log2(start), math.log2(end)
    out = []
    for q in range(4):
        x = a + (b - a) * q / 3
        lo, hi = math.floor(x), math.ceil(x)
        if abs((x - lo) - (hi - x)) < _EPS:  # tie
            e = lo if b < a else hi
        else:
            e = round(x)
        out.append(2 ** int(e))
    return tuple(out)


def rate_per_beat(a: EffectiveAnalysis, s: EditSettings) -> np.ndarray:
    """Beats per shot at every grid beat (see `rate_levels`)."""
    return rate_levels(a, s)[0]


def rate_levels(a: EffectiveAnalysis, s: EditSettings) -> tuple[np.ndarray, np.ndarray]:
    """Beats per shot at every grid beat, and the level each came from ("section", "kind", "song"
    or "set"). Most specific wins: a section (part override) rate as is; else a kind rate, a kind
    build ramp, a song rate, then the per-kind default (a build's default ramp), each of those
    scaled by Energy and clamped to [MIN_BEATS, MAX_BEATS]."""
    t = np.array([b.t for b in a.grid.beats])
    rate = np.full(len(t), float(RATE["outside"]))
    level = np.full(len(t), "set", object)
    sidx = _label(t, a.songs)
    song_rate = np.full(len(t), np.nan)  # a song override's rate per beat, NaN = none
    for o in s.song_overrides:
        song = _containing(a.songs, o.t)
        if song is not None and o.rate is not None:
            song_rate[sidx == a.songs.index(song)] = o.rate
    has_song = ~np.isnan(song_rate)
    pidx = _label(t, a.parts)
    for i, p in enumerate(a.parts):
        sel = np.flatnonzero(pidx == i)
        if not len(sel):
            continue
        ko = s.kind_overrides.get(p.kind)
        if ko is not None and ko.rate is not None:
            rate[sel] = ko.rate
            level[sel] = "kind"
        elif p.kind == "build" and ko is not None and ko.ramp is not None:
            rate[sel] = _ramp(len(sel), ramp_steps(*ko.ramp))
            level[sel] = "kind"
        else:
            rate[sel] = _ramp(len(sel), BUILD_STEPS) if p.kind == "build" else RATE[p.kind]
            rate[sel] = np.where(has_song[sel], song_rate[sel], rate[sel])
            level[sel] = np.where(has_song[sel], "song", "set")
    outside = (pidx < 0) & has_song  # no part, so no kind: the song's rate
    rate[outside] = song_rate[outside]
    level[outside] = "song"
    rate = np.clip(np.rint(rate / s.energy), MIN_BEATS, MAX_BEATS)
    for o in s.part_overrides:
        part = _containing(a.parts, o.t)
        if part is not None and o.rate is not None:
            sel = pidx == a.parts.index(part)
            rate[sel] = o.rate
            level[sel] = "section"
    return rate.astype(int), level


def _ramp(n: int, steps) -> np.ndarray:
    """Rates over a build's n beats, in quarters counted back from its end (the drop)."""
    back = n - 1 - np.arange(n)  # beats before the drop
    quarter = np.minimum(3 - (back * 4) // n, 3)  # 0 = earliest quarter
    return np.array(steps, float)[quarter]


def _anchors(a: EffectiveAnalysis, t, conf, bib, bar, drop_beats: np.ndarray) -> np.ndarray:
    """Anchor beat per beat; -1 = the beat has none (no confident beat in its song)."""
    n = len(t)
    anchor = np.full(n, -1, int)
    sidx = _label(t, a.songs)
    contested = _spans(t, a.grid.contested)
    confident = conf >= CONF_THRESHOLD
    for sid in np.unique(sidx):
        ks = np.flatnonzero(sidx == sid)
        d = drop_beats[sidx[drop_beats] == sid] if len(drop_beats) else drop_beats
        if len(d):
            pos = np.searchsorted(d, ks)
            left, right = d[np.clip(pos - 1, 0, len(d) - 1)], d[np.clip(pos, 0, len(d) - 1)]
            anchor[ks] = np.where(np.abs(ks - left) < np.abs(right - ks), left, right)
            continue
        for ok in (confident & (bib == 1) & (bar >= 1) & ~contested, confident):
            first = ks[ok[ks]]
            if len(first):
                anchor[ks] = first[0]
                break
    return anchor


def candidates(a: EffectiveAnalysis, s: EditSettings, halves: bool = False) -> list[Candidate]:
    """Every place a cut may land. `halves` adds the beats half-way between two rate beats (where
    half the rate is at least MIN_BEATS), flagged `half`: the generator cuts there only for a
    half-length shot."""
    beats = a.grid.beats
    if not beats:
        return []
    t = np.array([b.t for b in beats])
    conf = np.array([b.confidence for b in beats])
    bib = np.array([b.beat_in_bar for b in beats])
    bar = np.array([b.bar for b in beats])
    per = _periods(t)
    n = len(t)
    unsure = _spans(t, a.grid.unsure)
    kicks = np.sort(np.asarray(a.kick_cuts if a.kick_cuts is not None else [], float))

    def near_kick(ts: np.ndarray, tol: np.ndarray) -> np.ndarray:
        """The kick cut time within `tol` seconds of each of `ts`, NaN where none."""
        if not len(kicks):
            return np.full(len(ts), np.nan)
        pos = np.searchsorted(kicks, ts)
        lo, hi = kicks[np.clip(pos - 1, 0, len(kicks) - 1)], kicks[np.clip(pos, 0, len(kicks) - 1)]
        best = np.where(np.abs(ts - lo) <= np.abs(hi - ts), lo, hi)
        return np.where(np.abs(best - ts) <= tol + _EPS, best, np.nan)

    def nearest_beat(x: float) -> int:
        i = int(np.searchsorted(t, x))
        return i if i < n and (i == 0 or t[i] - x < x - t[i - 1]) else i - 1

    vis = [d for d in a.drops if d.visible]
    vis_t = np.sort([d.t for d in vis])
    # timed visible drops: a cut each; those off the beat grid's trust (unsure) anchor nothing
    forced, anchor_beats = [], []
    for d in vis:
        if not d.timed or d.off_downbeat:
            continue
        k = nearest_beat(d.t)
        in_unsure = bool(_spans(np.array([d.t]), a.grid.unsure)[0])
        if not in_unsure:
            anchor_beats.append(k)
            forced.append((d.t, k, "drop", d.t))
        elif d.confirmed:
            kt = near_kick(np.array([d.t]), np.array([KICK_TOL * per[k]]))[0]
            if not np.isnan(kt):
                forced.append((float(kt), k, "drop", d.t))  # still the drop's cut: it opens like one
        else:  # an auto drop timed at its own kick onset (R5): cuts at its own t
            forced.append((d.t, k, "drop", d.t))
    anchor = _anchors(a, t, conf, bib, bar, np.array(sorted(set(anchor_beats)), int))
    # song starts after the first: a cut each, none where a drop already cuts within MIN_BEATS (the
    # drop's cut stands for it rather than leave a sliver of a shot between the two)
    drop_ts = [f[0] for f in forced]
    for song in a.songs[1:]:
        if not t[0] - _EPS <= song.start <= t[-1] + _EPS:
            continue
        k = nearest_beat(song.start)
        if not any(abs(song.start - x) < MIN_BEATS * per[k] - _EPS for x in drop_ts):
            forced.append((song.start, k, "song", song.start))

    # two forced cuts under MIN_BEATS apart would leave a sliver of a shot: the earlier one stands
    # (a drop before a song start, which is only ever added clear of the drops)
    kept: list[tuple] = []
    for f in sorted(forced, key=lambda f: (f[2] == "song", f[0])):
        if not any(abs(f[0] - g[0]) < MIN_BEATS * per[f[1]] - _EPS for g in kept):
            kept.append(f)
    forced = kept

    rate, level = rate_levels(a, s)
    ks = np.flatnonzero(anchor >= 0)
    full = (ks - anchor[ks]) % rate[ks] == 0
    if halves:
        hr = rate[ks] // 2
        full |= (rate[ks] % 2 == 0) & (hr >= MIN_BEATS) & ((ks - anchor[ks]) % np.maximum(hr, 1) == 0)
    ks = ks[full]
    out_t, out_k, out_kind = t[ks], ks, np.full(len(ks), "beat", object)
    on_phrase = (np.arange(n) - anchor) % (2 * rate) == 0
    bad = (conf[ks] < CONF_THRESHOLD) | unsure[ks]
    if bad.any():  # no trustworthy beat here: cut on a kick or hold
        kt = near_kick(t[ks[bad]], KICK_TOL * per[ks[bad]])
        out_t = out_t.copy()
        out_t[bad] = kt
        out_kind[bad] = "kick"
        keep = ~np.isnan(out_t)
        out_t, out_k, out_kind = out_t[keep], out_k[keep], out_kind[keep]

    # held-through drops: nothing within 2 beats
    for d in vis:
        if d.timed and not d.off_downbeat:
            continue
        keep = np.abs(out_t - d.t) > 2 * per[out_k] + _EPS
        out_t, out_k, out_kind = out_t[keep], out_k[keep], out_kind[keep]
    # too close to a forced cut
    if forced:
        ft = np.array([f[0] for f in forced])
        pos = np.searchsorted(np.sort(ft), out_t)
        fs = np.sort(ft)
        near = np.minimum(np.abs(out_t - fs[np.clip(pos - 1, 0, len(fs) - 1)]),
                          np.abs(out_t - fs[np.clip(pos, 0, len(fs) - 1)]))
        keep = near >= MIN_BEATS * per[out_k] - _EPS
        out_t, out_k, out_kind = out_t[keep], out_k[keep], out_kind[keep]

    pidx = _label(t, a.parts)

    def part_id(k: int) -> str | None:
        return a.parts[pidx[k]].id if pidx[k] >= 0 else None

    def stretch(x: float) -> int:
        return int(np.searchsorted(vis_t, x + _EPS, "right"))

    cands = [Candidate(float(x), int(k), kind, False, int(rate[k]), part_id(k), stretch(float(x)), str(level[k]),
                       bool(on_phrase[k]), int(k - anchor[k]), bool((k - anchor[k]) % rate[k] != 0))
             for x, k, kind in zip(out_t, out_k, out_kind)]
    cands += [Candidate(x, k, kind, True, int(rate[k]), part_id(k), stretch(dt), str(level[k]),
                        step=int(k - anchor[k]) if anchor[k] >= 0 else 0)
              for x, k, kind, dt in forced]
    cands.sort(key=lambda c: (c.t, not c.forced))
    return cands
