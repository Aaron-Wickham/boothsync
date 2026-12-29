"""Set structure from the grid and the per-bar features: music span, drops, energy, parts, songs.

All pure (numpy in, models out); the only audio this module reads is what `music_span` is given.

- `music_span(audio, sr)`: where the music is -- from the first to the last beat of a sustained,
  regular low-band (kick) pulse. Silence, talking and a beatless intro/outro are outside it, so no
  beats or drops are invented there.
- `find_drops(features, grid, *, kick_env, env_rate)`: a drop candidate is a downbeat after 4
  bars of low/absent kick or bass (a 1-bar blip inside them bridged) where kick and/or bass come
  back as a step (not a fade-in), sustained >= 4 bars. A return that takes a bar or two to come up
  lands on the bar where it reaches the level it holds (PLATEAU_TOL, RAMP_BARS), not on its first
  rising bar. Two more shapes (`Drop.shape`): a kick-roll build ("roll": the bass out, the kick
  playing on but moving -- ROLL_MOVE -- then a dip and the bass back: a full drop where the bass
  returns, its confidence from the bass's jump, not the build's length) and a short break
  ("break": kick and bass both really stopped, BREAK_GONE, for 1-3 bars of a playing groove, both
  back as a step; a drop only when everything stopped for it or it came back harder, a possible
  drop when a riser led in, and no candidate at all otherwise: most are fills). A "high" drop also
  holds: the low end stays in for HOLD_BARS bars, a fill of up to HOLD_GAP bars aside. One that breaks
  off sooner, or that stops for its fill with another drop right after it, is the tease before the
  real one.
  A bassline may rest on every 4th bar and still be back (`_ramp`'s `fill`). A bass return is a full
  drop, without the kick's own return, when neither had played for a phrase and the low band is back at
  the groove's level (FULL_LEVEL): the splitter puts a deep or broken kick in the bass stem.
  Candidates within MERGE_BARS of the first one are one event, and a
  single-stem return is joined by the other stem's return up to STAGED_BARS later if the first
  stem stayed up (>= SUSTAIN) to it, the bar right before it aside (the breath before the drop). A drop is
  the FULL return: when both stems come back, the drop is at the later of the kick and bass
  return bars; an earlier single-stem stage (kick first, bass a few bars later) is a separate
  possible drop (kick_only / bass_only). `confidence` "high" needs all of: a full return with a
  big low-band jump (from before the first stage) and big kick and bass jumps (each at its own
  return bar); an absence of >= HIGH_RUN bars, or a shorter one with no kick for a whole phrase or with
  everything stopped in its last bar; an arrangement change a DJ low-cut doesn't make
  (the "other" stem fell by >= OTHER_FALL in the absence, a riser >= RISER_BUILD led into the
  drop, the "other" stem cut out in the bar before it, OTHER_CUT, the whole mix went
  near-silent, loudness <= QUIET, in some bar of the absence, the kick or the bass played on for
  ALONE_BARS of it without the other, or neither played for LONG_OUT bars -- a low-cut takes both, for a
  phrase or two, and leaves the mids and highs playing) -- a loudness fall or the lows alone never count; no tempo glide
  (a blend) overlapping the 4 bars either side. Single-stem
  returns are at most "medium". Visible drop = full + high (`Drop.visible`); the rest are
  possible drops, which the user can promote (`Drop.promoted`).
  Timing (ruling R5), from the drums-stem kick-onset envelope `kick_env` (required, at
  `env_rate` frames/s, covering the set): in a `contested` span (bar phase uncertain, beat timing
  trusted) the bar phase is resolved first: of the grid beats within +-2 beats of the downbeat,
  the first with a kick hit after a beat without one and hits on the next 3 beats is the drop
  (`phase_contested`). Then, if that beat is in an `unsure` span, the drop is timed at a kick
  onset within a quarter beat of it that starts a chain of hits one, two and three beats later
  (each chain hit the largest peak within CHAIN_REGION beats of its slot; the strongest chain
  wins, nearest on a tie -- a pre-drop fill a 16th/8th early or a 16th ghost has no such chain),
  flagged `beat_unsure`; if a chain half a beat off (off-beat hits leaking into the kick band) is
  >= ANTI_PHASE of its strength, the beat can't be told from the off-beat and it stays untimed;
  and the onset must be the first hit of the return: a hit >= h within HEAD_GAP beats before it
  (a syncopated groove's "1" before an off-beat chain -- kicks on 1, 2&, 3&, 4& -- or a pre-drop
  fill, which the envelope can't tell apart) leaves it untimed too; and the groove must stay in
  phase with the onset: if the kick chain over beats 4-15 after it, shifted a 16th or an 8th
  either way, reaches ANTI_PHASE of the unshifted one (a bar of off-beat kicks after silence,
  then four-on-the-floor), it stays untimed. CHAIN_REGION is a whole beat
  (ruling R18): the sets are four-on-the-floor house/EDM, so a return with extra off-beat kicks
  loses its chain and is held (an accepted recall cost), never timed off-beat. A drop whose
  phase or timing can't be resolved keeps the grid time and carries `timed=False`: that it is a
  drop is heard from the bars, so it is shown (as one to check), and the generator holds through it.
- `energy_curve(features)`: per bar, 0.6 low band + 0.4 loudness, smoothed over SMOOTH_BARS.
- `mix_spans(grid, features)`: tempo glides / steps (a blend between two tracks): bars where the
  median tempo of the first vs last GLIDE_END bars of a +-GLIDE_HALF-bar window differs by >=
  GLIDE_BPM, using only bars outside unsure spans where the kick plays (a kickless breakdown's
  tempo is barely measured).
- `parts(features, grid, drops, *, song_list=None, mix=None)`: the sections, contiguous and covering
  every feature bar, cut on the phrase grid and named from the stems (boothsync.analysis.phrases). Only
  visible or user-promoted drops make drop and build parts. With `song_list`, parts are split at
  song boundaries and carry `song_id`. `legacy_parts` is how they were made before, kept to read the
  section edits users made then.
- `songs(grid, features, mix, novelty=None)`: songs only at confident boundaries, erring
  toward fewer (the user can split): a sustained tempo change > SONG_BPM (median tempo of the
  SONG_WIN bars after vs before, unsure bars ignored), or -- when a per-bar `novelty` curve (0..1,
  e.g. timbre/key novelty computed elsewhere) is given -- a peak >= NOVELTY_STRONG inside a mix
  span. Boundaries sit on a downbeat at the centre of the tempo change (or the novelty peak);
  songs are never shorter than MIN_SONG_BARS.
Levels are the 0-1 features from `features.py`: dB under the level the music around the bar plays
at, over a fixed range, so every threshold here is the same number of dB in every set.
The `vocal` feature is bleed-normalised in instrumental sets and is not used here.
"""
from __future__ import annotations

import hashlib
from typing import Literal

import numpy as np
from pydantic import BaseModel, field_validator

from boothsync.analysis.features import BarFeatures
from boothsync.analysis.grid import LOW_BAND, Grid, band_onset_from_signal
from boothsync.project.models import PartKind, legacy_kind

# drops. Levels are 0-1 over features.LEVEL_RANGE_DB (20 dB) below the level the music around
# the bar plays at, so each threshold is a fixed number of dB in every set (given beside it)
ABSENT = 0.35  # a stem below this is low/absent: 13 dB or more under the music's level
PRESENT = 0.55  # mean of the 4 bars from the drop must reach this (within 9 dB) ...
SUSTAIN = 0.4  # ... and none of them fall below this (12 dB under)
JUMP = 0.3  # returning stem: drop bar vs mean of the 4 bars before (6 dB)
STEP = 0.25  # ... and vs the bar it rose from (5 dB: a step, not a fade-in)
PLATEAU_TOL = 0.15  # the drop bar is on the level it holds (within 3 dB of the 4 bars from it) ...
RAMP_BARS = 2  # ... reached over at most this many rising bars, which are part of the way up, not the drop
MIN_ABSENT_BARS = 4  # of the 4 bars before (a 1-bar blip inside them is bridged when the bar before those is absent too)
MERGE_BARS = 4  # candidates this close to the first one are one (staged) event
HIGH_RUN = 6  # bars of absence for "high" (fewer do when it was a clear breakdown: `drop`)
# a drop holds: the low end stays in for a phrase of this many bars, the fill that may close it aside.
# One that breaks off sooner is the tease before the real drop, and is not "high". The low band is
# what is asked, not each stem: a bassline that rests, or a broken beat, is still the drop
HOLD_BARS = 8
HOLD_GAP = 2
HIGH_JUMP = 0.45  # low band, 4 bars after vs 4 before, for "high" (9 dB) ...
HIGH_STEM_JUMP = 0.35  # ... and each of kick and bass (7 dB)
OTHER_FALL = 0.2  # the "other" stem, 4 bars after vs the absence: the arrangement dropped out (4 dB)
OTHER_CUT = 0.4  # or the "other" stem cut out in the bar before the drop (8 dB under the 4 bars before it)
QUIET = 0.3  # or the whole mix (loudness) this quiet in some bar of the absence (14 dB under): not a low-cut
ALONE_BARS = 2  # or the kick or the bass played on this many bars without the other: a low-cut takes both at once
# or neither played for this many bars and the beat is back at the groove's level (FULL_LEVEL): a DJ holds
# the lows out for a phrase or two, never for three
LONG_OUT = 12
RISER_BUILD = 0.5  # or a riser this strong in the 8 bars before (1.5 dB a bar over 4 bars)
MEDIUM_RUN = 8  # a single-stem return this long and big is "medium", else "low"
# the low band back at the level the track's groove plays at (within 4 dB). After a phrase with neither
# kick nor bass that is the beat back, whichever stem holds it: the splitter puts a deep or broken
# kick in the bass stem
FULL_LEVEL = 0.8
# a kick-roll build: the bass is out and the kick plays on, but not steadily -- its level moves this
# much over the build (a roll thickening, a filter sweep; 4 dB), unlike the steady kick of the
# track a DJ is mixing in under a bass swap ...
ROLL_MOVE = 0.2
ROLL_DIP = 0.25  # ... and the low band dips in the last bar by this much under the drop (5 dB): the breath before it
# a short break: kick and bass both out for 1 to BREAK_MAX bars of a playing groove, then both back.
# Most are fills, and those make no candidate. It is a drop when the track stopped whole for it
# (OTHER_CUT, or the whole mix went near-silent: QUIET) or came back harder (the low band this much
# up on the groove before the break: 3 dB);
# when it only built into it (a riser this strong in the 8 bars before the break) it is a possible
# drop: the riser is read from the separated "other" stem's highs, the least steady measure here
BREAK_MAX = 3
BREAK_GONE = 0.2  # in a break the kick and the bass really stop (16 dB under); a fill only thins them
BREAK_RISER = 0.75
BREAK_HARDER = 0.15
ONSET_FRAC = 0.3  # a kick-onset peak this strong (vs the typical post-drop peak) is a hit
ONSET_WIN = 0.25  # beats: an unsure drop is retimed at most this far from its grid beat
CHAIN_TOL = 0.08  # beats: hits one, two and three beats on must sit this close ...
# ... and be the largest peak within this many beats of their slot: a whole beat (ruling R18 --
# four-on-the-floor sets; a beat with an extra off-beat kick as strong breaks the chain -> held)
CHAIN_REGION = 0.5
ANTI_PHASE = 0.7  # a chain half a beat off this strong (vs the best) makes the timing ambiguous
HEAD_GAP = 0.5  # beats: a retimed onset must be the first hit of the return -- none this far before
# the groove after the head must stay in phase with it: the onset's chain over these beats (from
# the 2nd bar of the return) vs the same chain shifted by a 16th/8th either way (>= ANTI_PHASE: held)
GROOVE_BEATS = range(4, 16)
GROOVE_SHIFTS = (-0.5, -0.25, 0.25, 0.5)
# a possible drop's likelihood by kind and confidence (then +-0.05 for an arrangement change, a
# blend, untimed). Measured on a confirmed set (#013): every full return the user kept was medium
# or high; about half the bass-only returns were real drops; no kick-only one was (they are the
# kick stage of a full drop, or a kick back after a short break)
SCORE = {"full": {"high": 0.95, "medium": 0.7, "low": 0.5},
         "bass_only": {"high": 0.5, "medium": 0.5, "low": 0.45},
         "kick_only": {"high": 0.2, "medium": 0.2, "low": 0.15}}
STAGED_BARS = 8  # a single-stem return is joined by the other stem's return this many bars later
# energy / parts
SMOOTH_BARS = 4
CALM_E = 0.45
CALM_MIN_BARS = 8
BUILD_MIN, BUILD_MAX = 8, 16
DROP_HOLD = 4  # bars from a drop that are always its part
DROP_MAX_BARS = 32
GLIDE_BPM = 1.0  # tempo moving this much across a +-GLIDE_HALF-bar window is a blend
GLIDE_HALF = 12
GLIDE_END = 6
# songs
SONG_BPM = 1.5
SONG_WIN = 32
MIN_SONG_BARS = 32
NOVELTY_STRONG = 0.6
NOVELTY_MIX_BARS = 8  # a novelty peak this close to a mix span coincides with it
SONG_MAX_BARS = 224  # a song (one track as played) is at most this long: ~7 min at 128 BPM
TONE_SMOOTH = 4  # bars: the tone is averaged over this many bars before comparing
TONE_CHROMA_W = 0.5  # harmony vs timbre in the bar-to-bar similarity
TONE_FAR_BARS = 200  # bars this far apart are "unrelated": their median similarity is the zero
TONE_EXACT_BARS = 2000  # a set up to this long takes that median over every pair of bars
# what a song change must gain to be cut (song_bounds): two equal songs of L bars gain L x clarity,
# so a change as clear as SONG_SURE is cut between songs of 80 bars (2.5 min) or more, and only a
# clearer one between shorter songs -- a track's own drop and breakdown differ too, over fewer bars
SONG_COST = 16.0
SONG_SURE = 0.2  # a tone boundary this clear (within-song minus across, see song_bounds) is a song
SONG_MAYBE = 0.1  # ... this clear is a possible song change the user can accept
SONG_SNAP_BARS = 16
# sections
VOCAL_REL_DB = -9.0  # the vocals stem this close to the mix (dB, 4-bar mean) is someone singing
VOCAL_MIN_BARS = 8  # a sung stretch of the groove at least this long is a verse (or a hook)
HOOK_SIM = 0.15  # a sung stretch this alike (tone) to another one in its song is its hook ...
HOOK_ENERGY = 0.0  # ... when its energy is at least the song's groove median plus this
MIN_PART_BARS = 4  # a shorter intro / verse / hook / groove / breakdown / outro joins its neighbour
INTRO_MAX_BARS = 32  # a song's intro / outro is at most this long; the calm or groove beyond is a
OUTRO_MAX_BARS = 32  # breakdown or groove  # a boundary this close to a drop moves to the start of that drop's build
# music span
SPAN_HOP = 0.5  # s
SPAN_WIN = 8.0  # s, pulse window
SPAN_LEVEL_DB = 30.0  # quieter than the set's p95 by more than this is not music
SPAN_PULSE = 0.4  # normalised autocorrelation of the low-band onsets at a beat lag (60-240 BPM)
SPAN_MIN_RUN = 8.0  # s of sustained music
SPAN_CHAIN = 4  # a beat starts/ends the music when 3 more follow/precede it at the beat period
ENV_RATE = 100

Confidence = Literal["high", "medium", "low"]


class Drop(BaseModel):
    id: str
    t: float
    bar: int
    confidence: Confidence
    kind: Literal["full", "bass_only", "kick_only"]
    beat_unsure: bool = False  # downbeat in an unsure span: timed at its own kick onset if found
    phase_contested: bool = False  # in a contested span: bar phase from the onset if found
    absence_bars: int = 0  # bars of low/absent kick or bass before it (the build length)
    promoted: bool = False  # a possible drop the user promoted (shown, makes parts)
    # time confirmed: by a kick-onset chain (unsure / contested drops) or a confident grid
    # downbeat. An untimed drop may still be promoted and makes parts, but the generator must hold
    # through it rather than cut on it.
    timed: bool = True
    # how likely a possible drop is a real one, 0-1 (for ordering the Maybe list; see SCORE). Set
    # on every drop; a visible drop is near 1.
    score: float = 0.0
    # how it was found: "return" (kick / bass back after 4+ absent bars), "roll" (a kick-roll build:
    # the bass back where the kick settles) or "break" (both back after a 1-3 bar break)
    shape: Literal["return", "roll", "break"] = "return"
    # the build's length in bars when one was heard leading in (boothsync.analysis.builds: a roll, a sweep, a
    # riser), set at read time; None: the parts take the absence before the drop (BUILD_MIN..BUILD_MAX)
    build_bars: int | None = None

    @property
    def visible(self) -> bool:
        return self.kind == "full" and self.confidence == "high"


class Part(BaseModel):
    id: str
    kind: PartKind
    start: float
    end: float
    song_id: str | None = None
    energy: Literal["high", "mid", "low"] | None = None  # how hard it plays (phrases.energy_level)

    _legacy = field_validator("kind", mode="before")(legacy_kind)


class Song(BaseModel):
    id: str
    start: float
    end: float
    bpm: float


# ------------------------------------------------------------------ helpers

def _col(features: list[BarFeatures], k: str) -> np.ndarray:
    return np.array([getattr(f, k) for f in features], dtype=float)


def _in(t: float, spans) -> bool:
    return any(a <= t <= b for a, b in spans)


def _segments(mask) -> list[tuple[int, int]]:
    out, i, n = [], 0, len(mask)
    while i < n:
        if mask[i]:
            j = i
            while j < n and mask[j]:
                j += 1
            out.append((i, j))
            i = j
        else:
            i += 1
    return out


def _bar_bpm(grid: Grid, features: list[BarFeatures]) -> np.ndarray:
    """Tempo at each feature bar's downbeat (NaN in unsure bars or without tempo)."""
    out = np.full(len(features), np.nan)
    if not grid.tempo:
        return out
    tt = np.array([t for t, _ in grid.tempo])
    bb = np.array([b for _, b in grid.tempo])
    for i, f in enumerate(features):
        if f.unsure:
            continue
        j = int(np.argmin(np.abs(tt - f.start)))
        if abs(tt[j] - f.start) < 0.5 * (f.end - f.start):
            out[i] = bb[j]
    return out


def _absence_run(k: np.ndarray, b: np.ndarray, i: int) -> int:
    """Bars of low/absent kick or bass right before bar i (1-bar gaps bridged)."""
    low = (k < ABSENT) | (b < ABSENT)
    j = i - 1
    while j >= 0 and (low[j] or (j > 0 and low[j - 1])):
        j -= 1
    return i - 1 - j


def _ramp(x: np.ndarray, i: int, fill: bool = False) -> int | None:
    """x is up and stays up from bar i, and bar i is on that level -> how many rising bars led up
    to it (0 to RAMP_BARS: a return that takes a bar or two lands where it reaches the level, not
    on its first rising bar). None: x is not up from bar i, or bar i is still on the way up. `fill`:
    the 4th bar may be empty when the next one is up again (a phrase that ends in a fill)."""
    post = x[i : i + 4]
    if fill and len(x) > i + 4 and post[3] < SUSTAIN <= x[i + 4]:
        post = post[:3]
    level = float(post.mean())
    if level < PRESENT or post.min() < SUSTAIN or x[i] < level - PLATEAU_TOL:
        return None
    r = 0
    while r < RAMP_BARS and i - r - 1 >= 4 and ABSENT <= x[i - r - 1] < min(x[i - r], level - PLATEAU_TOL):
        r += 1
    return r


def _back(x: np.ndarray, i: int, fill: bool = False) -> bool:
    """x is up and stays up from bar i, clearly above the 4 bars before (its ramp aside)."""
    r = _ramp(x, i, fill)
    return r is not None and x[i] - x[i - r - 4 : i - r].mean() >= JUMP


def _steps(x: np.ndarray, i: int, fill: bool = False) -> bool:
    """x comes back at bar i as a step (not a fade-in)."""
    r = _ramp(x, i, fill)
    return r is not None and _back(x, i, fill) and x[i] - x[i - r - 1] >= STEP


def _absent_before(gone: np.ndarray, i: int) -> bool:
    """The 4 bars before bar i are absent; a 1-bar blip inside them (a fill, a tease of the bass) is
    bridged when the bar before those 4 is absent too."""
    if i < 4:
        return False
    if gone[i - 4 : i].all():
        return True
    return (i >= 5 and bool(gone[i - 1]) and bool(gone[i - 4]) and bool(gone[i - 5])
            and int(gone[i - 4 : i].sum()) >= MIN_ABSENT_BARS - 1)


def _beat_period(grid: Grid, t: float) -> float:
    if grid.tempo:
        j = int(np.argmin([abs(a - t) for a, _ in grid.tempo]))
        return 60.0 / grid.tempo[j][1]
    return 0.5


def _env_max(env: np.ndarray, rate: int, t: float, half: float) -> float:
    a, b = max(0, int(round((t - half) * rate))), min(len(env), int(round((t + half) * rate)) + 1)
    return float(env[a:b].max()) if b > a else 0.0


def _typical_hit(env: np.ndarray, rate: int, t: float, p: float) -> float:
    """Typical kick-onset peak over the 4 bars from t (the strong half of the per-beat maxima)."""
    m = np.array([_env_max(env, rate, t + k * p, 0.25 * p) for k in range(16)])
    m = m[m > 0]
    return float(np.median(m[m >= np.median(m)])) if len(m) else 0.0


def _peak_near(env: np.ndarray, rate: int, x: float, half: float) -> tuple[float, float]:
    """(time, height) of the largest envelope value within +-half of x; (x, 0) if out of range."""
    a, b = max(0, int(round((x - half) * rate))), min(len(env), int(round((x + half) * rate)) + 1)
    if b <= a:
        return x, 0.0
    f = a + int(np.argmax(env[a:b]))
    return f / rate, float(env[f])


def _chain(env: np.ndarray, rate: int, x: float, p: float, h: float) -> float | None:
    """Strength of the chain of kick hits one, two and three beats after x: each must be >= h,
    within CHAIN_TOL beats of x + k beats, and the largest peak within CHAIN_REGION beats of it
    (so a 16th-note ghost's "chain" -- which has the real kicks a 16th away -- fails). Returns the
    summed chain-hit heights, or None."""
    total = 0.0
    for k in (1, 2, 3):
        tk, hk = _peak_near(env, rate, x + k * p, CHAIN_REGION * p)
        if hk < h or abs(tk - (x + k * p)) > CHAIN_TOL * p:
            return None
        total += hk
    return total


def _hit_before(env: np.ndarray, rate: int, x: float, p: float, h: float) -> bool:
    """A distinct kick-onset peak >= h within HEAD_GAP (+ CHAIN_TOL) beats before x (not x's own
    rising edge: only local maxima more than CHAIN_TOL beats before x count)."""
    a = max(1, int(np.floor((x - (HEAD_GAP + CHAIN_TOL) * p) * rate)))
    z = min(len(env) - 1, int(np.ceil((x - CHAIN_TOL * p) * rate)))
    if z <= a:
        return False
    seg = env[a:z]
    return bool(np.any((seg >= h) & (seg > 0) & (seg >= env[a - 1 : z - 1]) & (seg >= env[a + 1 : z + 1])))


def _onset_time(env: np.ndarray, rate: int, c: float, p: float, h: float) -> float | None:
    """The kick-onset peak (sub-frame) within ONSET_WIN beats of c, >= h, that starts the strongest
    chain of hits a beat apart (peak + chain summed; nearest to c on a tie). None if none."""
    a, b = max(1, int(np.ceil((c - ONSET_WIN * p) * rate))), min(len(env) - 1, int(np.floor((c + ONSET_WIN * p) * rate)) + 1)
    if b <= a:
        return None
    seg = env[a:b]
    pk = a + np.flatnonzero((seg >= env[a - 1 : b - 1]) & (seg >= env[a + 1 : b + 1]) & (seg >= h) & (seg > 0))
    best, best_key = None, None
    for f in pk:
        y0, y1, y2 = float(env[f - 1]), float(env[f]), float(env[f + 1])
        den = y0 - 2 * y1 + y2
        x = (f + (float(np.clip(0.5 * (y0 - y2) / den, -0.5, 0.5)) if den < 0 else 0.0)) / rate
        if abs(x - c) > ONSET_WIN * p:
            continue
        strength = _chain(env, rate, x, p, h)
        if strength is None:
            continue
        key = (round(strength + y1, 6), -abs(x - c))
        if best_key is None or key > best_key:
            best, best_key = x, key
    if best is not None:
        # anti-phase check: off-beat ("and") hits leaking into the kick band make a chain half a
        # beat off; if that one is nearly as strong, which is the beat can't be told -> hold
        anti = max(sum(_peak_near(env, rate, best + sgn * 0.5 * p + k * p, CHAIN_TOL * p)[1] for k in range(4))
                   for sgn in (-1, 1))
        if anti >= ANTI_PHASE * best_key[0]:
            return None
        # the first hit of the return: a hit within half a beat before it (a syncopated groove's
        # "1" before an off-beat chain, or a pre-drop fill -- the envelope can't tell them apart)
        # means it may be an off-beat -> hold
        if _hit_before(env, rate, best, p, h):
            return None
        # the groove must stay in phase with the head: a bar of off-beat (or 16th-off) kicks after
        # silence, then four-on-the-floor, has a head chain of its own but the groove from beat 4
        # on sits a 16th/8th off it -> hold
        if not _groove_in_phase(env, rate, best, p):
            return None
    return best


def _groove_in_phase(env: np.ndarray, rate: int, x: float, p: float) -> bool:
    """Whether the kick chain on x's beats over GROOVE_BEATS beats after x is stronger than the same
    chain shifted by each of GROOVE_SHIFTS beats by more than 1/ANTI_PHASE (peaks within CHAIN_TOL)."""
    def chain(shift: float) -> float:
        return sum(_peak_near(env, rate, x + (k + shift) * p, CHAIN_TOL * p)[1] for k in GROOVE_BEATS)
    on = chain(0.0)
    return all(chain(s) < ANTI_PHASE * on for s in GROOVE_SHIFTS)


def _phase_from_onset(grid: Grid, env: np.ndarray, rate: int, t: float, p: float, h: float):
    """In a contested span: the first grid beat within +-2 beats of t with a kick hit after a beat
    without one, and hits on the next 3 beats -> (t, bar) of that beat, or None."""
    for b in (b for b in grid.beats if abs(b.t - t) <= 2.2 * p):
        if (_env_max(env, rate, b.t, CHAIN_TOL * p) >= h and _env_max(env, rate, b.t - p, CHAIN_TOL * p) < h
                and _chain(env, rate, b.t, p, h) is not None):
            return b.t, b.bar
    return None


def _jump(x: np.ndarray, i: int) -> float:
    return float(x[i : i + 4].mean() - x[i - 4 : i].mean())


# ------------------------------------------------------------------ drops

def find_drops(features: list[BarFeatures], grid: Grid, *, kick_env: np.ndarray, env_rate: int) -> list[Drop]:
    n = len(features)
    if n and len(kick_env) / env_rate < features[-1].end - 2.0 / env_rate:
        raise ValueError(f"kick envelope ends at {len(kick_env) / env_rate:.2f} s, before the last bar "
                         f"ends ({features[-1].end:.2f} s)")
    if n < 8:
        return []
    k, b, low = _col(features, "kick"), _col(features, "bass"), _col(features, "low")
    other, riser, loud = _col(features, "other"), _col(features, "riser"), _col(features, "loudness")
    mix = mix_spans(grid, features)
    gone = (k < ABSENT) | (b < ABSENT)
    # (levels, whether its phrase may end in a fill: `_ramp`). A bassline often rests on every 4th bar;
    # a kick that plays three bars and stops is the pickup into the drop, not the drop
    stems = ((k, False), (b, True))
    cands = []  # (bar index, kick steps, bass steps, kick back, bass back)
    for i in range(4, n - 3):
        # a stem that ramps up over a bar or two was absent before its ramp
        ks, bs = (_steps(x, i, f) and _absent_before(gone, i - _ramp(x, i, f)) for x, f in stems)
        if ks or bs:
            cands.append((i, ks, bs, *(_back(x, i, f) for x, f in stems)))
    groups: list[list[tuple]] = []
    for c in cands:  # anchored on the group's first candidate
        if groups:
            g = groups[-1]
            gap = c[0] - g[0][0]
            has_k, has_b = any(x[1] for x in g), any(x[2] for x in g)
            completes = (c[1] and not has_k) or (c[2] and not has_b)  # the other stem's return
            # ... and the first stem stayed up from its return to here (else it left again and
            # this is a new return, not a stage of the same drop)
            x0 = k if has_k else b
            # (the bar right before it aside: the breath before the drop)
            stays = bool(np.all(x0[g[0][0] : max(g[0][0] + 1, c[0] - 1)] >= SUSTAIN))
            if completes and not (has_k and has_b):
                join = gap <= STAGED_BARS and stays
            else:
                join = gap <= MERGE_BARS  # a duplicate of a stem already in the group
            if join:
                g.append(c)
                continue
        groups.append([c])

    def ret_bar(g, step, back):
        return next((c[0] for c in g if c[step]), next((c[0] for c in g if c[back]), None))

    def drop(i: int, kind: str, first: int, ki, bi, shape: str = "return", run: int | None = None,
             sure: bool = True, beat_back: bool = False) -> Drop:
        f = features[i]
        if run is None:  # the bars a stem took to ramp up are still part of the absence it ends
            ramp = max(_ramp(x, i, f) or 0 for x, f in stems)
            run = _absence_run(k, b, i - ramp) + ramp
        absent = slice(max(0, i - max(run, 1)), i)
        k0, b0 = k[absent], b[absent]
        empty = int(np.sum((k0 < ABSENT) & (b0 < ABSENT)))
        alone = ((k0 >= PRESENT) & (b0 < ABSENT)) | ((b0 >= PRESENT) & (k0 < ABSENT))
        other_cut = float(other[max(0, i - 5) : i - 1].mean()) - other[i - 1] >= OTHER_CUT if i >= 2 else False
        arrangement = (other[i : i + 4].mean() - other[absent].mean() >= OTHER_FALL
                       or riser[max(0, i - 8) : i].max(initial=0.0) >= RISER_BUILD
                       or loud[absent].min(initial=1.0) <= QUIET
                       or other_cut
                       or int(np.sum(alone)) >= ALONE_BARS
                       or (empty >= LONG_OUT and low[i : i + 4].mean() >= FULL_LEVEL))
        lo_t, hi_t = features[max(0, i - 4)].start, features[min(n - 1, i + 3)].end
        in_mix = any(a < hi_t and z > lo_t for a, z in mix)
        t0, bar = f.start, f.bar
        p = _beat_period(grid, t0)
        h = ONSET_FRAC * _typical_hit(kick_env, env_rate, t0, p)
        contested = f.contested or _in(t0, grid.contested)
        centre, phase_ok = t0, not contested
        if contested and h > 0:
            r = _phase_from_onset(grid, kick_env, env_rate, t0, p, h)
            if r is not None:
                (centre, bar), phase_ok = r, True
        beat_unsure = _in(t0, grid.unsure) or _in(centre, grid.unsure)
        t, time_ok = (centre if phase_ok else t0), not beat_unsure
        if beat_unsure and phase_ok and h > 0:
            x = _onset_time(kick_env, env_rate, centre, p, h)
            if x is not None:
                t, time_ok = round(x, 4), True
        timed = phase_ok and time_ok
        after = slice(i, min(n, i + HOLD_BARS))
        holds = int(np.sum(low[after] < SUSTAIN)) <= HOLD_GAP
        if shape == "break":  # `sure`: it stopped whole or came back harder (BREAK_HARDER), not a riser alone
            arrangement = True
            conf = "high" if sure and holds and not in_mix else "low"
        elif shape == "roll" or beat_back:
            # a roll: the roll is the build (a DJ's low-cut takes the kick's lows too), so its length needn't
            # prove a breakdown; either way the bass must come back big
            arrangement = True
            conf = "high" if _jump(b, i) >= HIGH_STEM_JUMP and holds and not in_mix else "medium"
        elif kind == "full":
            lj = low[i : i + 4].mean() - low[first - 4 : first].mean()  # from before any stage
            strong = lj >= HIGH_JUMP and _jump(k, ki) >= HIGH_STEM_JUMP and _jump(b, bi) >= HIGH_STEM_JUMP
            # a long absence, or a short one that is plainly a breakdown: a whole phrase without the
            # kick, or everything stopped for the bar before
            broke = (run >= HIGH_RUN or bool(np.all(k[i - MIN_ABSENT_BARS : i] < ABSENT))
                     or (other_cut and max(k[i - 1], b[i - 1]) < BREAK_GONE))
            if strong and broke and arrangement and not in_mix and holds:
                conf = "high"
            elif strong or run >= HIGH_RUN:
                conf = "medium"
            else:
                conf = "low"
        else:
            j = _jump(k, i) if kind == "kick_only" else _jump(b, i)
            conf = "medium" if run >= MEDIUM_RUN and j >= HIGH_STEM_JUMP and not in_mix else "low"
        score = SCORE[kind][conf] + 0.05 * arrangement - 0.05 * in_mix - 0.05 * (not timed)
        return Drop(id="", t=float(t), bar=int(bar), confidence=conf, kind=kind, beat_unsure=beat_unsure,
                    phase_contested=contested, absence_bars=run, timed=timed, shape=shape,
                    score=round(float(np.clip(score, 0.0, 1.0)), 3))

    def rolls(i: int) -> bool:
        """A bass return at bar i ends a kick-roll build (ROLL_MOVE, ROLL_DIP)."""
        run = min(_absence_run(k, b, i), 8)
        build = k[i - run : i - 1]  # the last bar aside: a one-bar gap before a drop is not a roll
        return (run >= MIN_ABSENT_BARS and len(build) >= 2 and float(build.mean()) >= PRESENT
                and float(np.ptp(build)) >= ROLL_MOVE and low[i : i + 4].mean() - low[i - 1] >= ROLL_DIP)

    def beat_back(i: int) -> bool:
        """A bass return at bar i after a phrase with neither kick nor bass, at the groove's own level
        (FULL_LEVEL; the phrase's last bar can be a fill): the kick is in it."""
        a = slice(max(0, i - _absence_run(k, b, i)), i)
        empty = int(np.sum((k[a] < ABSENT) & (b[a] < ABSENT)))
        return empty >= MIN_ABSENT_BARS and float(low[i : i + 3].mean()) >= FULL_LEVEL

    drops = []
    for g in groups:
        first = g[0][0]
        ki, bi = ret_bar(g, 1, 3), ret_bar(g, 2, 4)
        if ki is not None and bi is not None:
            drops.append(drop(max(ki, bi), "full", first, ki, bi))
            if ki != bi:  # the earlier stage on its own: a possible drop
                e = min(ki, bi)
                drops.append(drop(e, "kick_only" if e == ki else "bass_only", first, ki, bi))
        elif ki is not None:
            drops.append(drop(ki, "kick_only", first, ki, None))
        elif bi is not None and rolls(bi):  # the kick settles where the bass returns: the full drop
            drops.append(drop(bi, "full", first, bi, bi, shape="roll"))
        elif bi is not None and beat_back(bi):
            drops.append(drop(bi, "full", first, bi, bi, beat_back=True))
        elif bi is not None:
            drops.append(drop(bi, "bass_only", first, None, bi))
    # short breaks: both stems out for 1-3 bars of a playing groove and both back as a step, where
    # no longer absence was found
    taken = {c[0] for g in groups for c in g}
    for i in range(5, n - 3):
        if i in taken or _absent_before(gone, i) or not (k[i - 1] < BREAK_GONE and b[i - 1] < BREAK_GONE):
            continue
        run = 1
        while run < i and k[i - run - 1] < BREAK_GONE and b[i - run - 1] < BREAK_GONE:
            run += 1
        out = i - run  # the bar it winds down in (one stem already out) is part of the stop, not of the groove
        while out > i - BREAK_MAX and min(k[out - 1], b[out - 1]) < SUSTAIN:
            out -= 1
        before = slice(max(0, out - 4), out)
        if run > BREAK_MAX or i - run < 4 or min(k[before].mean(), b[before].mean()) < PRESENT:
            continue
        sure = (float(other[before].mean()) - other[i - run : i].min() >= OTHER_CUT
                or low[i : i + 4].mean() - low[before].mean() >= BREAK_HARDER
                or loud[i - run : i].min() <= QUIET)
        built = riser[max(0, i - 8) : i - run].max(initial=0.0) >= BREAK_RISER
        if (sure or built) and all(_ramp(x, i) == 0 and x[i] - x[i - 1] >= JUMP for x in (k, b)):
            drops.append(drop(i, "full", i, i, i, shape="break", run=run, sure=sure))
    drops.sort(key=lambda d: d.t)
    # a drop that stops for more than a bar inside its first phrase, with another one right after it, is the tease
    shown, at = [d for d in drops if d.visible], {f.bar: j for j, f in enumerate(features)}
    for d, after_it in zip(shown, shown[1:]):
        i = at.get(d.bar, 0)
        if after_it.bar - d.bar <= HOLD_BARS and int(np.sum(low[i : i + HOLD_BARS] < SUSTAIN)) > 1:
            d.confidence, d.score = "medium", round(d.score - SCORE["full"]["high"] + SCORE["full"]["medium"], 3)
    for j, d in enumerate(drops):
        d.id = f"d{j + 1}"
    return drops


# ------------------------------------------------------------------ energy

def _energy(features: list[BarFeatures]) -> np.ndarray:
    if not features:
        return np.zeros(0)
    e = 0.6 * _col(features, "low") + 0.4 * _col(features, "loudness")
    w = np.ones(SMOOTH_BARS) / SMOOTH_BARS
    pad = np.concatenate([np.full(SMOOTH_BARS // 2, e[0]), e, np.full(SMOOTH_BARS - 1 - SMOOTH_BARS // 2, e[-1])])
    return np.clip(np.convolve(pad, w, mode="valid"), 0.0, 1.0)


def energy_curve(features: list[BarFeatures]) -> list[tuple[int, float]]:
    e = _energy(features)
    return [(f.bar, round(float(v), 4)) for f, v in zip(features, e)]


# ------------------------------------------------------------------ mix spans

def _glide_mask(grid: Grid, features: list[BarFeatures]) -> np.ndarray:
    bpm = _bar_bpm(grid, features)
    bpm[_col(features, "kick") < ABSENT] = np.nan  # no kick: the tempo there is barely measured
    n = len(bpm)
    out = np.zeros(n, dtype=bool)
    idx = np.arange(n)
    for i in range(n):
        a, z = max(0, i - GLIDE_HALF), min(n, i + GLIDE_HALF + 1)
        x, y = idx[a:z], bpm[a:z]
        ok = ~np.isnan(y)
        if ok.sum() < GLIDE_HALF or np.ptp(x[ok]) < 1.5 * GLIDE_HALF:
            continue
        # robust to per-bar tempo jitter: median of GLIDE_END bars at each end of the window
        lo, hi = y[ok][:GLIDE_END], y[ok][-GLIDE_END:]
        out[i] = abs(np.median(hi) - np.median(lo)) >= GLIDE_BPM
    return out


def mix_spans(grid: Grid, features: list[BarFeatures]) -> list[tuple[float, float]]:
    m = _glide_mask(grid, features)
    return [(features[a].start, features[z - 1].end) for a, z in _segments(m) if z - a >= 4]


# ------------------------------------------------------------------ songs

def songs(grid: Grid, features: list[BarFeatures], mix: list[tuple[float, float]],
          novelty: np.ndarray | None = None, tone: list[tuple[int, float]] | None = None) -> list[Song]:
    n = len(features)
    if not n:
        return []
    bpm = _bar_bpm(grid, features)
    d = np.zeros(n)
    for i in range(1, n):
        a, z = bpm[max(0, i - SONG_WIN) : i], bpm[i : i + SONG_WIN]
        a, z = a[~np.isnan(a)], z[~np.isnan(z)]
        if len(a) >= SONG_WIN // 2 and len(z) >= SONG_WIN // 2:
            d[i] = abs(np.median(z) - np.median(a))
    cands = []  # (bar index, strength)
    for a, z in _segments(d > SONG_BPM):
        seg = d[a:z]
        top = np.flatnonzero(seg >= seg.max() - 1e-9)
        cands.append((a + int(top[len(top) // 2]), float(seg.max()) / SONG_BPM))
    if novelty is not None and len(novelty) == n:
        nov = np.asarray(novelty, dtype=float)
        for i in range(1, n - 1):
            if nov[i] >= NOVELTY_STRONG and nov[i] >= nov[i - 1] and nov[i] >= nov[i + 1]:
                lo = features[max(0, i - NOVELTY_MIX_BARS)].start
                hi = features[min(n - 1, i + NOVELTY_MIX_BARS)].end
                if any(a <= hi and b >= lo for a, b in mix):
                    cands.append((i, float(nov[i])))
    # a clear tone boundary (song_bounds) is a song change; it ranks with a tempo change of the same
    # clarity relative to its threshold
    cands += [(i, c / SONG_SURE) for i, c in tone or [] if c >= SONG_SURE]
    cands = [c for c in cands if MIN_SONG_BARS <= c[0] <= n - MIN_SONG_BARS]
    keep: list[tuple[int, float]] = []
    for c in sorted(cands, key=lambda c: -c[1]):  # strongest first; drop any too close to a kept one
        if all(abs(c[0] - k[0]) >= MIN_SONG_BARS for k in keep):
            keep.append(c)
    bounds = [0] + sorted(c[0] for c in keep) + [n]
    out = []
    for j, (a, z) in enumerate(zip(bounds[:-1], bounds[1:])):
        seg = bpm[a:z]
        seg = seg[~np.isnan(seg)]
        out.append(Song(id=f"s{j + 1}", start=features[a].start,
                        end=features[z].start if z < n else features[-1].end,
                        bpm=round(float(np.median(seg)), 1) if len(seg) else 0.0))
    return out


class _Tone:
    """The bar-to-bar similarity of the stored tone (chroma, MFCC), centred so unrelated bars are ~0
    and bars of the same track are > 0 -- kept as running sums of the bars' unit vectors, never as a
    bars x bars matrix: the similarity summed over any block of bar pairs is a dot product of two
    differences of those sums, so memory is the set's length (a 4-hour set: under 2 MB)."""

    def __init__(self, x: np.ndarray):
        n = len(x)
        k = np.ones(TONE_SMOOTH) / TONE_SMOOTH

        def unit(y: np.ndarray) -> np.ndarray:
            y = (y - y.mean(0)) / (y.std(0) + 1e-9)
            y = np.array([np.convolve(y[:, j], k, mode="same") for j in range(y.shape[1])]).T
            return y / (np.linalg.norm(y, axis=1, keepdims=True) + 1e-9)

        # one vector per bar whose dot products are the weighted chroma + MFCC similarity
        v = np.hstack([np.sqrt(TONE_CHROMA_W) * unit(x[:, :12]), np.sqrt(1 - TONE_CHROMA_W) * unit(x[:, 12:])])
        self.n = n
        self.zero = self._far_median(v)
        self.cum = np.concatenate([np.zeros((1, v.shape[1])), np.cumsum(v, axis=0)])

    @staticmethod
    def _far_median(v: np.ndarray) -> float:
        """The median similarity of bars far apart (the zero). A quarter of a short set: its far
        pairs mix within- and across-track pairs, so two different tracks still read as unalike
        (half of it would be across-track pairs only, centred to 0). Every pair of a set up to
        TONE_EXACT_BARS; of a longer one, the pairs of evenly spaced bars with every bar."""
        n = len(v)
        far = min(TONE_FAR_BARS, n // 4)
        rows = np.arange(0, n, max(1, -(-n * n // TONE_EXACT_BARS ** 2)))
        v32 = v.astype(np.float32)
        sim = v32[rows] @ v32.T
        sel = sim[np.abs(rows.astype(np.int32)[:, None] - np.arange(n, dtype=np.int32)[None, :]) > far]
        del sim
        if not len(sel):
            return 0.0
        mid = len(sel) // 2
        sel.partition([mid - 1, mid] if mid else [mid])  # in place: no second copy for the median
        return float(sel[mid]) if len(sel) % 2 else 0.5 * (float(sel[mid - 1]) + float(sel[mid]))

    def block(self, a: int, z: int, a2: int | None = None, z2: int | None = None) -> float:
        """The centred similarity summed over bars [a, z) x [a2, z2) (the same span when not given)."""
        a2, z2 = (a, z) if a2 is None else (a2, z2)
        return float((self.cum[z] - self.cum[a]) @ (self.cum[z2] - self.cum[a2])) - self.zero * (z - a) * (z2 - a2)

    def squares(self, a: np.ndarray, z: int) -> np.ndarray:
        """block(a, z) for every start in `a` at once."""
        d = self.cum[z] - self.cum[a]
        return np.einsum("ij,ij->i", d, d) - self.zero * (z - a) ** 2

    def mean(self, a: int, z: int, a2: int, z2: int) -> float:
        return self.block(a, z, a2, z2) / ((z - a) * (z2 - a2))


_TONE_CACHE: dict[bytes, _Tone] = {}
_BOUNDS_CACHE: dict[tuple, list] = {}


def _tone(features: list[BarFeatures]) -> _Tone | None:
    """The set's tone similarity, kept per analysis (by what its bars sound like): the song map
    asks for it several times on every edit. None without tone (an analysis before 3.0)."""
    n = len(features)
    if n < 2 * MIN_SONG_BARS or any(not f.tone for f in features):
        return None
    x = np.array([f.tone for f in features], dtype=float)
    key = hashlib.blake2b(x.tobytes(), digest_size=16).digest()
    got = _TONE_CACHE.get(key)  # never read back after it is put there: another request may clear the rest
    if got is None:
        if len(_TONE_CACHE) >= 8:
            _TONE_CACHE.clear()
        got = _Tone(x)
        got.key = key
        _TONE_CACHE[key] = got
    return got


def _kept(key: tuple, make):
    try:
        return _BOUNDS_CACHE[key]
    except KeyError:
        got = make()
    if len(_BOUNDS_CACHE) >= 32:
        _BOUNDS_CACHE.clear()
    _BOUNDS_CACHE[key] = got
    return got


def song_bounds(features: list[BarFeatures], drops: list[Drop] | None = None) -> list[tuple[int, float]]:
    """Song changes from the tone: (bar index, clarity), clarity = mean similarity inside the two
    songs minus across them (0 = no difference). The set is cut into songs of MIN_SONG_BARS ..
    SONG_MAX_BARS bars maximising, over the songs, each song's summed similarity divided by its
    length, less SONG_COST a song (dynamic programming over the centred similarity: bars of one
    track, its drops and breakdowns included, are alike; bars of two tracks are not). Dividing by
    the length matters: a song's summed similarity grows with the square of its length, so unscaled
    two songs merged into one long one outscore the two apart and changes go missing; scaled, a cut
    between two equal songs gains their length times its clarity, and SONG_COST is what a cut must
    gain to be made at all. A boundary within SONG_SNAP_BARS of a visible drop moves back to the
    start of that drop's build: a track's first drop belongs to it, and the chapter starts as it
    builds. Empty without tone."""
    tone = _tone(features)
    if tone is None:
        return []
    n = len(features)
    starts = np.array([f.start for f in features])
    dbars = []  # bars of the visible drops and their builds
    for d in drops or []:
        if d.visible or d.promoted:
            i = int(np.clip(np.searchsorted(starts, d.t + 1e-6) - 1, 0, n - 1))
            if d.t > features[i].start + 1e-6 and i + 1 < n and features[i + 1].start - d.t < d.t - features[i].start:
                i += 1  # the nearer bar line, as parts() and the effective snap read it
            dbars.append((i, int(np.clip(d.absence_bars, BUILD_MIN, BUILD_MAX))))
    return list(_kept(("bounds", tone.key, tuple(dbars)), lambda: _song_bounds(tone, dbars)))


def _song_bounds(tone: _Tone, dbars: list[tuple[int, int]]) -> list[tuple[int, float]]:
    n = tone.n
    best = np.full(n + 1, -np.inf)
    best[0] = 0.0
    arg = np.zeros(n + 1, int)
    for z in range(MIN_SONG_BARS, n + 1):
        a = np.arange(max(0, z - SONG_MAX_BARS), z - MIN_SONG_BARS + 1)
        v = best[a] + tone.squares(a, z) / (z - a) - SONG_COST
        i = int(np.argmax(v))
        if v[i] > -np.inf:
            best[z], arg[z] = v[i], a[i]
    if best[n] == -np.inf:  # shorter than a song or no valid cut: one song
        return []
    cuts, z = [], n
    while z > 0:
        cuts.append(z)
        z = arg[z]
    cuts = sorted(cuts)[:-1]
    snapped = []

    def fits(c: int) -> bool:
        return c >= MIN_SONG_BARS and n - c >= MIN_SONG_BARS and all(abs(c - k) >= MIN_SONG_BARS for k in snapped)

    for c in cuts:
        near = [(i, bl) for i, bl in dbars if abs(i - c) <= SONG_SNAP_BARS]
        moved = c
        if near:
            i, bl = min(near, key=lambda x: abs(x[0] - c))
            moved = max(0, i - bl)
        if fits(moved):
            snapped.append(moved)
        elif fits(c):  # the build start is too close to a song already cut: keep the change where it was heard
            snapped.append(c)
    bounds = [0] + sorted(snapped) + [n]
    out = []
    for j in range(1, len(bounds) - 1):
        a, b, z = bounds[j - 1], bounds[j], bounds[j + 1]
        wa, wb = tone.block(a, b) / (b - a) ** 2, tone.block(b, z) / (z - b) ** 2
        out.append((b, round(0.5 * (wa + wb) - tone.mean(a, b, b, z), 3)))
    return out


def song_bounds_k(features: list[BarFeatures], k: int) -> list[int] | None:
    """The bar indices where songs 2..k start when the set holds exactly `k` songs (a tracklist
    says so): the same centred-tone objective as `song_bounds`, cut into exactly k songs of at
    least MIN_SONG_BARS (less when the set is too short for that), no upper limit. None without
    tone or when k songs can't fit."""
    tone = _tone(features)
    n = len(features)
    if tone is None or k < 2 or n < 2 * k:
        return None
    out = _kept(("k", tone.key, k), lambda: _song_bounds_k(tone, k))
    return None if out is None else list(out)


def _song_bounds_k(tone: _Tone, k: int) -> list[int] | None:
    n = tone.n
    lo = min(MIN_SONG_BARS, n // k)
    best = np.full((k + 1, n + 1), -np.inf)
    best[0, 0] = 0.0
    arg = np.zeros((k + 1, n + 1), int)
    rows = np.arange(k)
    for z in range(lo, n + 1):
        a = np.arange(0, z - lo + 1)
        # block(a, z) / (z - a) for every a at once: the summed block grows with the square of
        # a song's length, so unscaled it would make one huge song and k - 1 slivers. It is the
        # same for a 1st, 2nd ... kth song ending at z, so it is worked out once per z
        v = best[:k, : z - lo + 1] + (tone.squares(a, z) / (z - a))[None, :]
        i = np.argmax(v, axis=1)
        best[1:, z], arg[1:, z] = v[rows, i], i
    if best[k, n] == -np.inf:
        return None
    cuts, z = [], n
    for j in range(k, 0, -1):
        z = arg[j, z]
        cuts.append(z)
    return sorted(c for c in cuts if c > 0)


# ------------------------------------------------------------------ parts

def _drop_bars(starts: np.ndarray, drops: list[Drop]) -> list[tuple[int, Drop]]:
    """(bar index, drop) of each shown drop, one a bar: a drop timed between downbeats belongs to the
    nearer bar line."""
    n, out = len(starts), []
    for d in sorted((d for d in drops if d.visible or d.promoted), key=lambda d: d.t):
        i = int(np.clip(np.searchsorted(starts, d.t + 1e-6) - 1, 0, n - 1))
        if d.t > starts[i] + 1e-6 and i + 1 < n and starts[i + 1] - d.t < d.t - starts[i]:
            i += 1
        if not out or i >= out[-1][0] + 1:
            out.append((i, d))
    return out


def parts(features: list[BarFeatures], grid: Grid, drops: list[Drop], *, song_list: list[Song] | None = None,
          mix: list[tuple[float, float]] | None = None, sung: list[tuple[float, float]] | None = None,
          sung_cover: list[tuple[float, float]] | None = None,
          given: list[tuple[float, float, str]] | None = None) -> list[Part]:
    """The sections, on the phrase grid (boothsync.analysis.phrases): contiguous, covering every bar, split
    at song starts. `sung` / `sung_cover`: where the set is sung, known from the tracks' own files, and
    the stretches that knowledge covers (there it replaces the guess from the set's own vocals stem). `given`:
    (start, end, word) of the phrases rekordbox knows, on the set's time."""
    from boothsync.analysis.phrases import energy_level, phrase_sections

    n = len(features)
    if not n:
        return []
    starts = np.array([f.start for f in features])
    if mix is None:
        mix = mix_spans(grid, features)
    mixed = np.zeros(n, bool)
    for a, b in mix:
        mixed |= (starts >= a - 1e-6) & (starts < b - 1e-6)
    song_of: list[str | None] = [None] * n
    if song_list:
        for i, f in enumerate(features):
            s_ = next((x for x in song_list if x.start - 1e-6 <= f.start < x.end - 1e-6), song_list[-1])
            song_of[i] = s_.id
    song_starts = [0] + [i for i in range(1, n) if song_of[i] != song_of[i - 1]]
    vocal = _file_vocal(features, _vocal_mask(features), sung, sung_cover)
    bars = []
    for a, b, word in sorted(given or []):
        i, j = (int(np.argmin(np.abs(starts - x))) if x < features[-1].end - 1e-6 else n for x in (a, b))
        if j > i and (not bars or i >= bars[-1][1]):
            bars.append((i, j, word))
    out = []
    at = [(i, d.build_bars) for i, d in _drop_bars(starts, drops)]
    for a, z, kind in phrase_sections(features, at, song_starts,
                                      _energy(features), mixed, vocal, _tone(features), DROP_HOLD, bars):
        out.append(Part(id=f"p{len(out) + 1}", kind=kind, start=features[a].start,
                        end=features[z].start if z < n else features[-1].end, song_id=song_of[a],
                        energy=energy_level(features[a:z])))
    return out


def legacy_parts(features: list[BarFeatures], grid: Grid, drops: list[Drop], *, song_list: list[Song] | None = None,
                 mix: list[tuple[float, float]] | None = None, sung: list[tuple[float, float]] | None = None,
                 sung_cover: list[tuple[float, float]] | None = None) -> list[Part]:
    """The sections as BoothSync made them before the phrase grid. Only the user's section edits from
    then are read against these: they name the edges and stretches seen then (effective._painted)."""
    n = len(features)
    if not n:
        return []
    e = _energy(features)
    starts = np.array([f.start for f in features])
    label = np.where(e < CALM_E, "calm", "groove").astype(object)
    for a, z in _segments(label == "calm"):  # calm only when long enough; dips belong to the groove
        if z - a < CALM_MIN_BARS:
            label[a:z] = "groove"
    if mix is None:
        mix = mix_spans(grid, features)
    for a, b in mix:
        label[(starts >= a - 1e-6) & (starts < b - 1e-6)] = "mix"
    idx = [(i, d.build_bars if d.build_bars else int(np.clip(d.absence_bars, BUILD_MIN, BUILD_MAX)))
           for i, d in _drop_bars(starts, drops)]
    builds, prev_hold = [], 0
    for i, blen in idx:
        builds.append((min(i, max(0, i - blen, prev_hold)), i))
        prev_hold = min(n, i + DROP_HOLD)
    out_label = label.copy()
    for k, (i, _) in enumerate(idx):
        stop = min(n, i + DROP_MAX_BARS, builds[k + 1][0] if k + 1 < len(idx) else n)
        hold = min(i + DROP_HOLD, stop if k + 1 < len(idx) else n)
        out_label[i:hold] = "drop"
        j = hold
        while j < stop and label[j] == "groove":
            out_label[j] = "drop"
            j += 1
    for a, z in builds:
        out_label[a:z] = "build"
    song_of = [None] * n
    if song_list:
        for i, f in enumerate(features):
            s_ = next((x for x in song_list if x.start - 1e-6 <= f.start < x.end - 1e-6), song_list[-1])
            song_of[i] = s_.id
    label = _sections(out_label, features, song_of, e, sung, sung_cover)
    # boundaries: kind changes and song starts
    cuts = [0] + [i for i in range(1, n) if label[i] != label[i - 1]]
    if song_list:
        cuts += [i for i in range(1, n) if song_of[i] != song_of[i - 1]]
    cuts = sorted(set(cuts)) + [n]
    out = []
    for a, z in zip(cuts[:-1], cuts[1:]):
        out.append(Part(id=f"p{len(out) + 1}", kind=label[a], start=features[a].start,
                        end=features[z].start if z < n else features[-1].end, song_id=song_of[a]))
    return out


def _vocal_mask(features: list[BarFeatures]) -> np.ndarray | None:
    if any(f.vocal_rel is None for f in features):
        return None
    v = np.array([f.vocal_rel for f in features], dtype=float)
    k = np.ones(4) / 4
    return np.convolve(np.pad(v, (1, 2), mode="edge"), k, mode="valid") >= VOCAL_REL_DB


def _file_vocal(features: list[BarFeatures], base: np.ndarray | None, sung, cover) -> np.ndarray | None:
    """The vocal mask with the tracks' own files where they speak: a bar inside `cover` is sung when
    half of it is in a `sung` stretch; elsewhere the set's own guess (`base`; none: not sung)."""
    if not cover:
        return base
    out = base.copy() if base is not None else np.zeros(len(features), bool)
    for i, f in enumerate(features):
        if any(a - 1e-6 <= f.start and f.end <= b + 1e-6 for a, b in cover) or any(
                min(f.end, b) - max(f.start, a) > 0.5 * (f.end - f.start) for a, b in cover):
            out[i] = any(min(f.end, b) - max(f.start, a) >= 0.5 * (f.end - f.start) for a, b in sung or [])
    return out


def _sections(label: np.ndarray, features: list[BarFeatures], song_of: list, energy: np.ndarray,
              sung: list | None = None, sung_cover: list | None = None) -> np.ndarray:
    """The song-section names over the energy labels (calm / groove / build / drop / mix), song by
    song: calm or groove before a song's first build or drop is its intro, after its last drop its
    outro (a song with no drop: a calm start / end); calm anywhere else is a breakdown; in the
    groove that is left, a sung stretch (VOCAL_REL_DB, at least VOCAL_MIN_BARS) is a verse, and a
    sung stretch that sounds like another one in its song (tone, HOOK_SIM) at no less than the
    song's groove energy is its hook. Builds, drops and mixes stay. Without vocal levels (an
    analysis before 3.0) the groove stays groove; without tone there are no hooks."""
    n = len(label)
    out = label.copy()
    vocal = _file_vocal(features, _vocal_mask(features), sung, sung_cover)
    sim = _tone(features) if vocal is not None else None
    ids = list(dict.fromkeys(song_of))
    for sid in ids:
        idx = np.array([i for i in range(n) if song_of[i] == sid])
        lab = label[idx]
        peak = np.flatnonzero(np.isin(lab, ["build", "drop"]))
        soft = np.isin(lab, ["calm", "groove"])
        if len(peak):
            first, last_drop = peak[0], np.flatnonzero(lab == "drop")
            last = last_drop[-1] if len(last_drop) else peak[-1]
            k = np.arange(len(idx))
            out[idx[soft & (k < min(first, INTRO_MAX_BARS))]] = "intro"
            out[idx[soft & (k > max(last, len(idx) - 1 - OUTRO_MAX_BARS))]] = "outro"
        else:
            calm = lab == "calm"
            j = 0
            while j < min(len(lab), INTRO_MAX_BARS) and calm[j]:
                out[idx[j]] = "intro"
                j += 1
            j = len(lab) - 1
            while j >= max(0, len(lab) - OUTRO_MAX_BARS) and calm[j] and out[idx[j]] != "intro":
                out[idx[j]] = "outro"
                j -= 1
        rest = idx[out[idx] == "calm"]
        out[rest] = "breakdown"
        if vocal is None:
            continue
        groove = idx[out[idx] == "groove"]
        if not len(groove):
            continue
        sung = np.zeros(n, bool)
        sung[groove] = vocal[groove]
        runs = [(a, z) for a, z in _segments(sung) if z - a >= VOCAL_MIN_BARS]
        gmed = float(np.median(energy[groove]))
        for a, z in runs:
            hook = False
            if sim is not None:
                others = [(a2, z2) for a2, z2 in runs if (a2, z2) != (a, z)]
                hook = any(sim.mean(a, z, a2, z2) >= HOOK_SIM for a2, z2 in others) \
                    and float(energy[a:z].mean()) >= gmed + HOOK_ENERGY
            out[a:z] = "hook" if hook else "verse"
    # a sliver (an outro of one bar between a drop and the next song) joins the run before it in
    # its own song, else the one after; alone in its song, it stays
    soft = {"intro", "verse", "hook", "groove", "breakdown", "outro"}
    runs = _runs(out, song_of)
    for j, (a, z) in enumerate(runs):
        if z - a < MIN_PART_BARS and out[a] in soft:
            if j > 0 and song_of[runs[j - 1][0]] == song_of[a]:
                out[a:z] = out[runs[j - 1][0]]
            elif j + 1 < len(runs) and song_of[runs[j + 1][0]] == song_of[a]:
                out[a:z] = out[runs[j + 1][0]]
    return out


def _runs(lab: np.ndarray, song_of: list | None = None) -> list[tuple[int, int]]:
    """Runs of one label (and one song, when `song_of` is given)."""
    cuts = [0] + [i for i in range(1, len(lab)) if lab[i] != lab[i - 1]
                  or (song_of is not None and song_of[i] != song_of[i - 1])] + [len(lab)]
    return list(zip(cuts[:-1], cuts[1:]))


# ------------------------------------------------------------------ music span

def music_span(audio: np.ndarray, sr: int) -> tuple[float, float]:
    """(start, end) in seconds of the music in a mono master (any rate; 8 kHz is plenty):
    from a quarter beat before the first beat of the first sustained regular low-band pulse to a
    beat after the last beat of the last one. (0, 0) if there is none."""
    x = np.asarray(audio, dtype=np.float32)
    dur = len(x) / sr
    hop = int(SPAN_HOP * sr)
    nf = len(x) // hop
    if nf < 4:
        return (0.0, 0.0)
    pw = np.square(x[: nf * hop]).reshape(nf, hop).mean(axis=1, dtype=np.float64)
    lvl = 10 * np.log10(pw + 1e-12)
    ref = float(np.percentile(lvl, 95))
    if ref < -80:
        return (0.0, 0.0)
    loud = lvl >= ref - SPAN_LEVEL_DB
    env = band_onset_from_signal(x, sr, LOW_BAND, ENV_RATE).astype(np.float64)
    w = int(SPAN_WIN * ENV_RATE)
    lag_lo, lag_hi = int(0.25 * ENV_RATE), int(1.0 * ENV_RATE)
    pulse = np.zeros(nf)
    lag = np.zeros(nf, dtype=int)
    fe = int(SPAN_HOP * ENV_RATE)
    for i in range(nf):
        c = i * fe + fe // 2
        seg = env[max(0, c - w // 2) : c + w // 2]
        if len(seg) < w // 2 or seg.max() <= 0:
            continue
        seg = seg - seg.mean()
        f = np.fft.rfft(seg, 2 * len(seg))
        ac = np.fft.irfft(np.abs(f) ** 2)[: len(seg)]
        if ac[0] <= 0:
            continue
        ac = ac / ac[0] * len(seg) / np.maximum(len(seg) - np.arange(len(seg)), 1)  # unbiased
        k = lag_lo + int(np.argmax(ac[lag_lo:lag_hi]))
        pulse[i], lag[i] = ac[k], k
    music = loud & (pulse >= SPAN_PULSE)
    runs = [(a, z) for a, z in _segments(music) if (z - a) * SPAN_HOP >= SPAN_MIN_RUN]
    if not runs:
        return (0.0, 0.0)
    (a0, _), (_, z1) = runs[0], runs[-1]

    def period(i):  # the beat period inside the run (median lag of its frames), seconds
        return float(np.median(lag[i])) / ENV_RATE

    p0 = period(slice(a0, a0 + int(SPAN_MIN_RUN / SPAN_HOP)))
    p1 = period(slice(z1 - int(SPAN_MIN_RUN / SPAN_HOP), z1))
    start = _chain_edge(env, (a0 * SPAN_HOP - SPAN_WIN / 2, a0 * SPAN_HOP + SPAN_WIN), p0, first=True)
    end = _chain_edge(env, (z1 * SPAN_HOP - SPAN_WIN, z1 * SPAN_HOP + SPAN_WIN / 2), p1, first=False)
    s = a0 * SPAN_HOP if start is None else max(0.0, start - p0 / 4)
    e = z1 * SPAN_HOP if end is None else min(dur, end + p1)
    return (round(s, 3), round(e, 3))


def _chain_edge(env: np.ndarray, win: tuple[float, float], p: float, first: bool) -> float | None:
    """First (or last) low-band onset peak in `win` with SPAN_CHAIN - 1 more peaks at the beat
    period after (before) it."""
    a, z = max(1, int(win[0] * ENV_RATE)), min(len(env) - 1, int(win[1] * ENV_RATE))
    if z - a < 3 or p <= 0:
        return None
    seg = env[a:z]
    pk = a + np.flatnonzero((seg > env[a - 1 : z - 1]) & (seg >= env[a + 1 : z + 1]))
    if not len(pk):
        return None
    h = 0.3 * float(np.percentile(env[pk], 90))
    pk = pk[env[pk] >= h]
    tp = pk / ENV_RATE
    tol = max(0.03, 0.08 * p)
    order = tp if first else tp[::-1]
    sign = 1.0 if first else -1.0
    for x in order:
        if all(np.min(np.abs(tp - (x + sign * j * p))) <= tol for j in range(1, SPAN_CHAIN)):
            return float(x)
    return None
