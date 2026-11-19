"""Set structure from the grid and the per-bar features: music span, drops, energy, parts, songs.

All pure (numpy in, models out); the only audio this module reads is what `music_span` is given.

- `music_span(audio, sr)`: where the music is -- from the first to the last beat of a sustained,
  regular low-band (kick) pulse. Silence, talking and a beatless intro/outro are outside it, so no
  beats or drops are invented there.
- `find_drops(features, grid, *, kick_env, env_rate)`: a drop candidate is a downbeat after 4
  bars of low/absent kick or bass where kick and/or bass come back as a step (not a fade-in),
  sustained >= 4 bars. Candidates within MERGE_BARS of the first one are one event, and a
  single-stem return is joined by the other stem's return up to STAGED_BARS later if the first
  stem stayed up (>= SUSTAIN) all the way to it. A drop is
  the FULL return: when both stems come back, the drop is at the later of the kick and bass
  return bars; an earlier single-stem stage (kick first, bass a few bars later) is a separate
  possible drop (kick_only / bass_only). `confidence` "high" needs all of: a full return with a
  big low-band jump (from before the first stage) and big kick and bass jumps (each at its own
  return bar); an absence of >= HIGH_RUN bars; an arrangement change a DJ low-cut doesn't make
  (the "other" stem fell by >= OTHER_FALL in the absence, a riser >= RISER_BUILD led into the
  drop, or the whole mix went near-silent, loudness <= QUIET, in some bar of the absence --
  a low-cut leaves the mids and highs playing) -- a loudness fall or the lows alone never count; no tempo glide
  (a blend) overlapping the 4 bars either side; and trustworthy timing (below). Single-stem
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
  phase or timing can't be resolved keeps the grid time, is never "high" and carries
  `timed=False` (promotable, but the generator holds through it).
- `energy_curve(features)`: per bar, 0.6 low band + 0.4 loudness, smoothed over SMOOTH_BARS.
- `mix_spans(grid, features)`: tempo glides / steps (a blend between two tracks): bars where the
  median tempo of the first vs last GLIDE_END bars of a +-GLIDE_HALF-bar window differs by >=
  GLIDE_BPM, using only bars outside unsure spans where the kick plays (a kickless breakdown's
  tempo is barely measured).
- `parts(features, grid, drops, *, song_list=None, mix=None)`: contiguous parts covering every
  feature bar. Base labels from energy: `calm` = energy < CALM_E for >= CALM_MIN_BARS, else
  `groove` (shorter dips are absorbed into the groove); `mix` = `mix_spans` over that. Only
  visible or user-promoted drops make parts (possible drops make none): `drop` = from the drop bar
  for DROP_HOLD bars, then on while the base label stays `groove`, at most DROP_MAX_BARS, stopping
  at a mix, the next build or sustained low energy; `build` = the 8..16 bars before such a drop
  (its absence run, clamped), never starting before the previous drop's hold ends. Build and
  drop hold override mix. With `song_list`, parts are split at song boundaries and carry
  `song_id`.
- `songs(grid, features, mix, novelty=None)`: songs only at confident boundaries, erring
  toward fewer (the user can split): a sustained tempo change > SONG_BPM (median tempo of the
  SONG_WIN bars after vs before, unsure bars ignored), or -- when a per-bar `novelty` curve (0..1,
  e.g. timbre/key novelty computed elsewhere) is given -- a peak >= NOVELTY_STRONG inside a mix
  span. Boundaries sit on a downbeat at the centre of the tempo change (or the novelty peak);
  songs are never shorter than MIN_SONG_BARS.
Levels are the 0-1 set-normalised features from `features.py` (kick/bass/low ~ dB / range).
The `vocal` feature is bleed-normalised in instrumental sets and is not used here.
"""
from __future__ import annotations

from typing import Literal

import numpy as np
from pydantic import BaseModel, field_validator

from setcut.analysis.features import BarFeatures
from setcut.analysis.grid import LOW_BAND, Grid, band_onset_from_signal
from setcut.project.models import PartKind, legacy_kind

# drops
ABSENT = 0.35  # a stem below this is low/absent
PRESENT = 0.55  # mean of the 4 bars from the drop must reach this ...
SUSTAIN = 0.4  # ... and none of them fall below this
JUMP = 0.3  # returning stem: drop bar vs mean of the 4 bars before
STEP = 0.25  # ... and vs the bar right before (a step, not a fade-in)
MIN_ABSENT_BARS = 4  # of the 4 bars before
MERGE_BARS = 4  # candidates this close to the first one are one (staged) event
HIGH_RUN = 6  # bars of absence for "high"
HIGH_JUMP = 0.45  # low band, 4 bars after vs 4 before, for "high" ...
HIGH_STEM_JUMP = 0.35  # ... and each of kick and bass
OTHER_FALL = 0.2  # the "other" stem, 4 bars after vs the absence: the arrangement dropped out
QUIET = 0.15  # or the whole mix (loudness) this quiet in some bar of the absence: not a low-cut
RISER_BUILD = 0.5  # or a riser this strong in the 8 bars before
MEDIUM_RUN = 8  # a single-stem return this long and big is "medium", else "low"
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

    @property
    def visible(self) -> bool:
        return self.kind == "full" and self.confidence == "high"


class Part(BaseModel):
    id: str
    kind: PartKind
    start: float
    end: float
    song_id: str | None = None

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


def _back(x: np.ndarray, i: int) -> bool:
    """x is up and stays up from bar i, clearly above the 4 bars before."""
    pre, post = x[i - 4 : i], x[i : i + 4]
    return post.mean() >= PRESENT and post.min() >= SUSTAIN and x[i] - pre.mean() >= JUMP


def _steps(x: np.ndarray, i: int) -> bool:
    """x comes back at bar i as a step (not a fade-in)."""
    return _back(x, i) and x[i] - x[i - 1] >= STEP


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
    cands = []  # (bar index, kick steps, bass steps, kick back, bass back)
    for i in range(4, n - 3):
        if int(np.sum(gone[i - 4 : i])) < MIN_ABSENT_BARS:
            continue
        ks, bs = _steps(k, i), _steps(b, i)
        if ks or bs:
            cands.append((i, ks, bs, _back(k, i), _back(b, i)))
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
            stays = bool(np.all(x0[g[0][0] : c[0]] >= SUSTAIN))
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

    def drop(i: int, kind: str, first: int, ki, bi) -> Drop:
        f = features[i]
        run = _absence_run(k, b, i)
        absent = slice(max(0, i - max(run, 1)), i)
        arrangement = (other[i : i + 4].mean() - other[absent].mean() >= OTHER_FALL
                       or riser[max(0, i - 8) : i].max(initial=0.0) >= RISER_BUILD
                       or loud[absent].min(initial=1.0) <= QUIET)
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
        if kind == "full":
            lj = low[i : i + 4].mean() - low[first - 4 : first].mean()  # from before any stage
            strong = lj >= HIGH_JUMP and _jump(k, ki) >= HIGH_STEM_JUMP and _jump(b, bi) >= HIGH_STEM_JUMP
            if strong and run >= HIGH_RUN and arrangement and not in_mix and timed:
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
                    phase_contested=contested, absence_bars=run, timed=timed,
                    score=round(float(np.clip(score, 0.0, 1.0)), 3))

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
        elif bi is not None:
            drops.append(drop(bi, "bass_only", first, None, bi))
    drops.sort(key=lambda d: d.t)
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


def _tone_sim(features: list[BarFeatures]) -> np.ndarray | None:
    """Bar-to-bar similarity of the stored tone (chroma, MFCC), centred so unrelated bars are ~0
    and bars of the same track are > 0. None without tone (an analysis before 3.0)."""
    n = len(features)
    if n < 2 * MIN_SONG_BARS or any(not f.tone for f in features):
        return None
    x = np.array([f.tone for f in features], dtype=float)
    k = np.ones(TONE_SMOOTH) / TONE_SMOOTH

    def unit(y: np.ndarray) -> np.ndarray:
        y = (y - y.mean(0)) / (y.std(0) + 1e-9)
        y = np.array([np.convolve(y[:, j], k, mode="same") for j in range(y.shape[1])]).T
        return y / (np.linalg.norm(y, axis=1, keepdims=True) + 1e-9)

    c, m = unit(x[:, :12]), unit(x[:, 12:])
    sim = TONE_CHROMA_W * (c @ c.T) + (1 - TONE_CHROMA_W) * (m @ m.T)
    gap = np.abs(np.subtract.outer(np.arange(n), np.arange(n)))
    # a quarter of a short set: its far pairs mix within- and across-track pairs, so two different
    # tracks still read as unalike (half of it would be across-track pairs only, centred to 0)
    far = gap > min(TONE_FAR_BARS, n // 4)
    return sim - float(np.median(sim[far]))


def song_bounds(features: list[BarFeatures], drops: list[Drop] | None = None) -> list[tuple[int, float]]:
    """Song changes from the tone: (bar index, clarity), clarity = mean similarity inside the two
    songs minus across them (0 = no difference). The set is cut into songs of MIN_SONG_BARS ..
    SONG_MAX_BARS bars maximising the similarity inside each song (dynamic programming over the
    centred similarity: bars of one track, its drops and breakdowns included, are alike; bars of
    two tracks are not). A boundary within SONG_SNAP_BARS of a visible drop moves back to the
    start of that drop's build: a track's first drop belongs to it, and the chapter starts as it
    builds. Empty without tone."""
    sim = _tone_sim(features)
    if sim is None:
        return []
    n = len(features)
    acc = np.zeros((n + 1, n + 1))
    acc[1:, 1:] = sim.cumsum(0).cumsum(1)

    def block(a: int, z: int, a2: int | None = None, z2: int | None = None) -> float:
        a2, z2 = (a, z) if a2 is None else (a2, z2)
        return float(acc[z, z2] - acc[a, z2] - acc[z, a2] + acc[a, a2])

    best = np.full(n + 1, -np.inf)
    best[0] = 0.0
    arg = np.zeros(n + 1, int)
    for z in range(MIN_SONG_BARS, n + 1):
        for a in range(max(0, z - SONG_MAX_BARS), z - MIN_SONG_BARS + 1):
            if best[a] == -np.inf:
                continue
            v = best[a] + block(a, z)
            if v > best[z]:
                best[z], arg[z] = v, a
    if best[n] == -np.inf:  # shorter than a song or no valid cut: one song
        return []
    cuts, z = [], n
    while z > 0:
        cuts.append(z)
        z = arg[z]
    cuts = sorted(cuts)[:-1]
    # snap around drops (bars of the visible drops and their builds)
    starts = np.array([f.start for f in features])
    dbars = []
    for d in drops or []:
        if d.visible or d.promoted:
            i = int(np.clip(np.searchsorted(starts, d.t + 1e-6) - 1, 0, n - 1))
            if d.t > features[i].start + 1e-6 and i + 1 < n and features[i + 1].start - d.t < d.t - features[i].start:
                i += 1  # the nearer bar line, as parts() and the effective snap read it
            dbars.append((i, int(np.clip(d.absence_bars, BUILD_MIN, BUILD_MAX))))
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
        wa, wb = block(a, b) / (b - a) ** 2, block(b, z) / (z - b) ** 2
        cross = block(a, b, b, z) / ((b - a) * (z - b))
        out.append((b, round(0.5 * (wa + wb) - cross, 3)))
    return out


def song_bounds_k(features: list[BarFeatures], k: int) -> list[int] | None:
    """The bar indices where songs 2..k start when the set holds exactly `k` songs (a tracklist
    says so): the same centred-tone objective as `song_bounds`, cut into exactly k songs of at
    least MIN_SONG_BARS (less when the set is too short for that), no upper limit. None without
    tone or when k songs can't fit."""
    sim = _tone_sim(features)
    n = len(features)
    if sim is None or k < 2 or n < 2 * k:
        return None
    lo = min(MIN_SONG_BARS, n // k)
    acc = np.zeros((n + 1, n + 1))
    acc[1:, 1:] = sim.cumsum(0).cumsum(1)
    diag = np.diag(acc)
    best = np.full((k + 1, n + 1), -np.inf)
    best[0, 0] = 0.0
    arg = np.zeros((k + 1, n + 1), int)
    for j in range(1, k + 1):
        prev = best[j - 1]
        for z in range(j * lo, n - (k - j) * lo + 1):
            a = np.arange(0, z - lo + 1)
            # block(a, z) / (z - a) for every a at once: the summed block grows with the square of
            # a song's length, so unscaled it would make one huge song and k - 1 slivers
            v = prev[a] + (diag[z] - acc[a, z] - acc[z, a] + diag[a]) / (z - a)
            i = int(np.argmax(v))
            best[j, z], arg[j, z] = v[i], a[i]
    if best[k, n] == -np.inf:
        return None
    cuts, z = [], n
    for j in range(k, 0, -1):
        z = arg[j, z]
        cuts.append(z)
    return sorted(c for c in cuts if c > 0)


# ------------------------------------------------------------------ parts

def parts(features: list[BarFeatures], grid: Grid, drops: list[Drop], *, song_list: list[Song] | None = None,
          mix: list[tuple[float, float]] | None = None, sung: list[tuple[float, float]] | None = None,
          sung_cover: list[tuple[float, float]] | None = None) -> list[Part]:
    """... `sung` / `sung_cover`: where the set is sung, known from the tracks' own files, and the
    stretches that knowledge covers (there it replaces the guess from the set's own vocals stem)."""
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
    idx = []
    for d in sorted((d for d in drops if d.visible or d.promoted), key=lambda d: d.t):
        i = int(np.clip(np.searchsorted(starts, d.t + 1e-6) - 1, 0, n - 1))
        if d.t > features[i].start + 1e-6 and i + 1 < n and features[i + 1].start - d.t < d.t - features[i].start:
            i += 1  # a drop timed between downbeats belongs to the nearer bar line
        if not idx or i >= idx[-1][0] + 1:
            idx.append((i, int(np.clip(d.absence_bars, BUILD_MIN, BUILD_MAX))))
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
    sim = _tone_sim(features) if vocal is not None else None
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
                hook = any(float(sim[a:z, a2:z2].mean()) >= HOOK_SIM for a2, z2 in others) \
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
