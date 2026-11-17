"""Set structure from the grid and the per-bar features: music span, drops, energy, parts, songs.

All pure (numpy in, models out); the only audio this module reads is what `music_span` is given.

- `music_span(audio, sr)`: where the music is -- from the first to the last beat of a sustained,
  regular low-band (kick) pulse. Silence, talking and a beatless intro/outro are outside it, so no
  beats or drops are invented there.
- `find_drops(features, grid, kick_env=None, env_rate=100)`: a drop is a downbeat where kick
  and/or bass come back after >= 4 bars of low/absent kick or bass, as a step (not a fade-in),
  sustained >= 4 bars; returns within MERGE_BARS of each other are one (staged) drop, timed at
  the biggest step. `kind`: "full" (both return), "bass_only", "kick_only". `confidence`:
  "high" needs a full return with a big jump in both stems after a long absence (>= HIGH_RUN
  bars), the rest of the mix falling with it or a riser before it (a real breakdown, not a DJ
  killing the lows for a few bars), outside every tempo glide (a blend), and trustworthy timing
  (below). Visible drop = full + high (`Drop.visible`); the rest are possible drops.
  Timing (ruling R5): a drop whose downbeat is in a grid `unsure` span is timed at its own kick
  return onset (the strongest drums-stem kick-onset peak within half a beat of the grid downbeat:
  a real hit, on-beat by construction) and flagged `beat_unsure`; with no such peak (or no
  `kick_env`) it keeps the grid time and is never "high". A drop in a `contested` span (bar phase
  uncertain, beat timing trusted) takes its bar phase from the onset: of the grid beats within
  +-2 beats of the downbeat, the first with a strong kick after a beat without one is the drop,
  flagged `phase_contested`; unresolved, it is never "high".
- `energy_curve(features)`: per bar, 0.6 low band + 0.4 loudness, smoothed over SMOOTH_BARS.
- `mix_spans(grid, features)`: tempo glides / steps (a blend between two tracks): bars where the
  median tempo of the first vs last GLIDE_END bars of a +-GLIDE_HALF-bar window differs by >=
  GLIDE_BPM, using only bars outside unsure spans where the kick plays (a kickless breakdown's
  tempo is barely measured).
- `parts(features, grid, drops, songs=None)`: contiguous parts covering every feature bar.
  `build` = the 8..16 bars before each drop given (the drop's absence run, clamped); `drop` =
  from a drop until energy falls, and any other sustained high-energy stretch (sets with no
  drops get energy parts only); `calm` = low-energy stretches >= CALM_MIN_BARS not ending in a
  drop; `mix` = `mix_spans`. Priority: build and the first DROP_HOLD bars of a drop > mix > the
  rest. Pass the drops to show (visible + promoted). With `songs`, parts are split at song
  boundaries and carry `song_id`.
- `songs(grid, features, mix_spans, novelty=None)`: songs only at confident boundaries, erring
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
from pydantic import BaseModel

from setcut.analysis.features import BarFeatures
from setcut.analysis.grid import LOW_BAND, Grid, band_onset_from_signal

# drops
ABSENT = 0.35  # a stem below this is low/absent
PRESENT = 0.55  # mean of the 4 bars from the drop must reach this ...
SUSTAIN = 0.4  # ... and none of them fall below this
JUMP = 0.3  # returning stem: drop bar vs mean of the 4 bars before
STEP = 0.25  # ... and vs the bar right before (a step, not a fade-in)
MIN_ABSENT_BARS = 3  # of the 4 bars before
MERGE_BARS = 4  # candidates this close are one drop (the biggest step wins)
HIGH_RUN = 6  # bars of absence for "high"
HIGH_JUMP = 0.45  # low band, 4 bars after vs 4 before, for "high" ...
HIGH_STEM_JUMP = 0.35  # ... and each of kick and bass
BREAKDOWN_FALL = 0.25  # loudness of the 4 bars after vs the absence: the whole mix fell
RISER_BUILD = 0.5  # or a riser this strong in the 8 bars before
MEDIUM_RUN = 8  # a single-stem return this long and big is "medium", else "low"
ONSET_FRAC = 0.3  # a kick-onset peak this strong (vs the typical post-drop peak) is a hit
# energy / parts
SMOOTH_BARS = 4
CALM_E = 0.45
CALM_MIN_BARS = 8
BUILD_MIN, BUILD_MAX = 8, 16
DROP_HOLD = 4
GLIDE_BPM = 1.0  # tempo moving this much across a +-GLIDE_HALF-bar window is a blend
GLIDE_HALF = 12
GLIDE_END = 6
# songs
SONG_BPM = 1.5
SONG_WIN = 32
MIN_SONG_BARS = 32
NOVELTY_STRONG = 0.6
NOVELTY_MIX_BARS = 8  # a novelty peak this close to a mix span coincides with it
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

    @property
    def visible(self) -> bool:
        return self.kind == "full" and self.confidence == "high"


class Part(BaseModel):
    id: str
    kind: Literal["calm", "build", "drop", "mix"]
    start: float
    end: float
    song_id: str | None = None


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


def _onset_time(env: np.ndarray, rate: int, t: float, p: float, h: float) -> float | None:
    """Strongest kick-onset peak within half a beat of t (sub-frame), or None."""
    a, b = max(1, int(round((t - 0.5 * p) * rate))), min(len(env) - 1, int(round((t + 0.5 * p) * rate)) + 1)
    if b <= a:
        return None
    seg = env[a:b]
    pk = a + np.flatnonzero((seg >= env[a - 1 : b - 1]) & (seg >= env[a + 1 : b + 1]) & (seg >= h) & (seg > 0))
    if not len(pk):
        return None
    f = int(pk[np.argmax(env[pk])])
    y0, y1, y2 = float(env[f - 1]), float(env[f]), float(env[f + 1])
    den = y0 - 2 * y1 + y2
    return (f + (float(np.clip(0.5 * (y0 - y2) / den, -0.5, 0.5)) if den < 0 else 0.0)) / rate


def _phase_from_onset(grid: Grid, env: np.ndarray, rate: int, t: float, p: float, h: float):
    """In a contested span: the first grid beat within +-2 beats of t with a kick hit after a beat
    without one -> (t, bar) of that beat, or None."""
    beats = [b for b in grid.beats if abs(b.t - t) <= 2.2 * p]
    for b in beats:
        if (_env_max(env, rate, b.t, 0.08 * p) >= h and _env_max(env, rate, b.t - p, 0.08 * p) < h
                and all(_env_max(env, rate, b.t + k * p, 0.08 * p) >= h for k in (1, 2, 3))):
            return b.t, b.bar
    return None


# ------------------------------------------------------------------ drops

def find_drops(features: list[BarFeatures], grid: Grid, kick_env: np.ndarray | None = None,
               env_rate: int = ENV_RATE) -> list[Drop]:
    n = len(features)
    if n < 8:
        return []
    k, b, low = _col(features, "kick"), _col(features, "bass"), _col(features, "low")
    loud, riser = _col(features, "loudness"), _col(features, "riser")
    mix = mix_spans(grid, features)
    gone = (k < ABSENT) | (b < ABSENT)
    cands = []  # (bar index, kick back, bass back, step, kick jump, bass jump)
    for i in range(4, n - 3):
        if int(np.sum(gone[i - 4 : i])) < MIN_ABSENT_BARS:
            continue
        ks, bs = _steps(k, i), _steps(b, i)
        if not (ks or bs):
            continue
        ku, bu = _back(k, i), _back(b, i)
        step = max(k[i] - k[i - 1] if ks else 0.0, b[i] - b[i - 1] if bs else 0.0)
        cands.append((i, ku, bu, step, k[i : i + 4].mean() - k[i - 4 : i].mean(),
                      b[i : i + 4].mean() - b[i - 4 : i].mean(), i))
    # candidates within MERGE_BARS are one drop (a staged return: kick first, bass a few bars
    # later): timed at the biggest step; each stem counts as back with its own jump
    merged: list[list] = []
    for c in cands:
        if merged and c[0] - merged[-1][0] <= MERGE_BARS:
            m = merged[-1]
            ku, bu = m[1] or c[1], m[2] or c[2]
            kj = max(m[4] if m[1] else -1.0, c[4] if c[1] else -1.0)
            bj = max(m[5] if m[2] else -1.0, c[5] if c[2] else -1.0)
            best = c if c[3] > m[3] else m
            merged[-1] = [best[0], ku, bu, best[3], kj, bj, m[6]]
        else:
            merged.append(list(c))
    drops = []
    for i, ku, bu, _, kj, bj, first in merged:
        f = features[i]
        kind = "full" if ku and bu else ("kick_only" if ku else "bass_only")
        run = _absence_run(k, b, i)
        post = slice(i, i + 4)
        lj = low[post].mean() - low[first - 4 : first].mean()  # from before a staged return
        absent = slice(max(0, i - max(run, 1)), i)
        breakdown = (loud[post].mean() - loud[absent].mean() >= BREAKDOWN_FALL
                     or riser[max(0, i - 8) : i].max(initial=0.0) >= RISER_BUILD)
        in_mix = _in(f.start, mix) or _in(features[min(n - 1, i - 1)].start, mix)
        t, bar = f.start, f.bar
        beat_unsure = _in(t, grid.unsure)
        contested = f.contested or _in(t, grid.contested)
        timed = not (beat_unsure or contested)
        if kick_env is not None and (beat_unsure or contested):
            p = _beat_period(grid, t)
            h = ONSET_FRAC * _typical_hit(kick_env, env_rate, t, p)
            if h > 0 and beat_unsure:
                x = _onset_time(kick_env, env_rate, t, p, h)
                if x is not None:
                    t, timed = round(x, 4), True
            elif h > 0:
                r = _phase_from_onset(grid, kick_env, env_rate, t, p, h)
                if r is not None:
                    (t, bar), timed = r, True
        if kind == "full":
            strong = lj >= HIGH_JUMP and kj >= HIGH_STEM_JUMP and bj >= HIGH_STEM_JUMP
            if strong and run >= HIGH_RUN and breakdown and not in_mix and timed:
                conf = "high"
            elif strong or run >= HIGH_RUN:
                conf = "medium"
            else:
                conf = "low"
        else:
            j = kj if kind == "kick_only" else bj
            conf = "medium" if run >= MEDIUM_RUN and j >= HIGH_STEM_JUMP and not in_mix else "low"
        drops.append(Drop(id="", t=float(t), bar=int(bar), confidence=conf, kind=kind,
                          beat_unsure=beat_unsure, phase_contested=contested, absence_bars=run))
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

def songs(grid: Grid, features: list[BarFeatures], mix_spans: list[tuple[float, float]],
          novelty: np.ndarray | None = None) -> list[Song]:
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
                if any(a <= hi and b >= lo for a, b in mix_spans):
                    cands.append((i, float(nov[i])))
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


# ------------------------------------------------------------------ parts

def parts(features: list[BarFeatures], grid: Grid, drops: list[Drop], songs: list[Song] | None = None,
          mix: list[tuple[float, float]] | None = None) -> list[Part]:
    n = len(features)
    if not n:
        return []
    e = _energy(features)
    starts = np.array([f.start for f in features])
    label = np.where(e < CALM_E, "calm", "drop").astype(object)
    # calm only when long enough; short dips belong to the surrounding music
    for a, z in _segments(label == "calm"):
        if z - a < CALM_MIN_BARS:
            label[a:z] = "drop"
    if mix is None:
        mix = mix_spans(grid, features)
    for a, b in mix:
        label[(starts >= a - 1e-6) & (starts < b - 1e-6)] = "mix"
    for d in sorted(drops, key=lambda d: d.t):
        i = int(np.clip(np.searchsorted(starts, d.t + 1e-6) - 1, 0, n - 1))
        if d.t > features[i].start + 1e-6 and i + 1 < n and features[i + 1].start - d.t < d.t - features[i].start:
            i += 1  # a drop timed between downbeats belongs to the nearer bar line
        label[i : i + DROP_HOLD] = "drop"
        # the drop runs on while energy stays up (until calm, mix or the next build)
        j = i + DROP_HOLD
        while j < n and label[j] not in ("mix", "build") and e[j] >= CALM_E:
            label[j] = "drop"
            j += 1
        blen = int(np.clip(d.absence_bars, BUILD_MIN, BUILD_MAX))
        label[max(0, i - blen) : i] = "build"
    # boundaries: kind changes and song starts
    cuts = [0] + [i for i in range(1, n) if label[i] != label[i - 1]]
    song_of = [None] * n
    if songs:
        for i, f in enumerate(features):
            s = next((s for s in songs if s.start - 1e-6 <= f.start < s.end - 1e-6), songs[-1])
            song_of[i] = s.id
        cuts += [i for i in range(1, n) if song_of[i] != song_of[i - 1]]
    cuts = sorted(set(cuts)) + [n]
    out = []
    for a, z in zip(cuts[:-1], cuts[1:]):
        out.append(Part(id=f"p{len(out) + 1}", kind=label[a], start=features[a].start,
                        end=features[z].start if z < n else features[-1].end, song_id=song_of[a]))
    return out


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
