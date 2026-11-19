"""Per-bar features from the stems, for drop / breakdown / song detection.

Bars run from one grid downbeat (bar >= 1) to the next; bar-0 lead-in beats are skipped. Level
features are per-bar levels in dB (RMS over the bar), robustly normalised over the whole set to
0-1 (`_normalise`: (x - p5) / (p95 - p5), clipped, with a minimum range so a nearly constant
feature is not blown up into noise). Features:
- kick: drums stem below 150 Hz; bass: bass stem below 150 Hz; low: drums + bass below 150 Hz
- vocal: vocals stem; loudness: all stems summed (~ the master)
- other: the "other" stem, broadband (synths, pads, leads, fx): the arrangement layer a DJ
  low-cut leaves alone, so a breakdown shows here and a lows kill does not
- vocal_rel: the vocals stem's level against the whole mix, in dB (not normalised): Demucs leaks
  leads into the vocals stem at about -15 dB, so a sung part is the bars well above that
  (VOCAL_REL_DB in structure), whatever the set's own spread
- tone: TONE_CHROMA chroma bins of the harmonic stems (vocals + other + half the bass) then
  TONE_MFCC MFCCs of the whole mix, each a mean over the bar: what the bar sounds like, for telling
  songs apart and finding sections that repeat (structure.song_bounds / parts)
- riser: how steeply the "other" stem's 2-5 kHz band rose over the 4 bars ending at this bar
  (dB per bar, only rises count; 0 = no rise, 1 = the set's p95 or more, at least
  RISER_MIN_RANGE): noise sweeps and builds before a drop
Flags: `unsure` (the bar overlaps a grid unsure span: no cut, no drop there) and `contested` (it
overlaps a contested span: bar phase uncertain, so a drop there is not "high" on phase alone).
Memory: the four stems are decoded whole at FEAT_SR as float32 (~370 MB for a 35-min set) plus
one or two filtered float32 copies at a time.
"""
from __future__ import annotations

import numpy as np
from pydantic import BaseModel, Field
from scipy.signal import butter, sosfiltfilt

from setcut.analysis.beats import decode_mono
from setcut.analysis.grid import Grid
from setcut.analysis.stems import Stems

FEAT_SR = 11025
LOW_HZ = 150.0
RISER_BAND = (2000.0, 5000.0)
RISER_BARS = 4
LEVEL_MIN_RANGE = 6.0  # dB: a level spread smaller than this is treated as flat
FLOOR_DB = 30.0  # dB below the set's p95: quieter is "absent" (filter tails, bleed)
RISER_MIN_RANGE = 1.5  # dB per bar
SILENT_DB = -60.0
TONE_CHROMA = 12
TONE_MFCC = 13
TONE_HOP = 512  # a flat feature this quiet (dBFS) is "absent" (0), otherwise "present" (1)


class BarFeatures(BaseModel):
    bar: int
    start: float
    end: float
    kick: float
    bass: float
    low: float
    riser: float
    vocal: float
    loudness: float
    other: float = 0.0
    vocal_rel: float | None = None  # dB; None = analysed before 3.0
    tone: list[float] = Field(default_factory=list)  # chroma then MFCC; empty = analysed before 3.0
    unsure: bool = False
    contested: bool = False


def _bars(grid: Grid, dur: float) -> list[tuple[int, float, float]]:
    beats = grid.beats
    downs = [(b.bar, b.t) for b in beats if b.beat_in_bar == 1 and b.bar >= 1]
    if not downs:
        return []
    t = np.array([b.t for b in beats])
    period = float(np.median(np.diff(t[-9:]))) if len(t) >= 2 else 0.5
    out = []
    for i, (bar, start) in enumerate(downs):
        end = downs[i + 1][1] if i + 1 < len(downs) else min(dur, float(t[-1]) + period)
        if end > start:
            out.append((bar, start, end))
    return out


def _bar_db(x: np.ndarray, edges: list[tuple[int, float, float]], sr: int) -> np.ndarray:
    """RMS level (dB) of x over each bar; sums in float64 per bar, no full-length float64 copy."""
    sq = np.square(np.asarray(x, dtype=np.float32))
    out = np.empty(len(edges))
    for i, (_, s, e) in enumerate(edges):
        a, b = min(len(x), int(s * sr)), min(len(x), int(e * sr))
        out[i] = 10 * np.log10(float(np.sum(sq[a:b], dtype=np.float64)) / (b - a) + 1e-10) if b > a else -100.0
    return out


def _normalise(v: np.ndarray) -> np.ndarray:
    """dB levels -> 0-1 over the set: (v - p5) / (p95 - p5), clipped. A spread under
    LEVEL_MIN_RANGE is flat: all 0 if it is silent (median <= SILENT_DB), else the top
    LEVEL_MIN_RANGE dB below p95 maps to 0-1 (present everywhere ~ 1). Levels more than FLOOR_DB
    below p95 are floored there first, so near-silence is 0 however silent."""
    v = np.maximum(v, np.percentile(v, 95) - FLOOR_DB)
    lo, hi = np.percentile(v, [5, 95])
    if hi - lo < LEVEL_MIN_RANGE:
        if np.median(v) <= SILENT_DB:
            return np.zeros(len(v))
        lo = hi - LEVEL_MIN_RANGE
    return np.clip((v - lo) / (hi - lo), 0.0, 1.0)


def _riser(db: np.ndarray) -> np.ndarray:
    out = np.zeros(len(db))
    k = np.arange(RISER_BARS, dtype=float)
    for i in range(RISER_BARS - 1, len(db)):
        out[i] = max(0.0, float(np.polyfit(k, db[i - RISER_BARS + 1 : i + 1], 1)[0]))
    return out


def _bar_tone(harm: np.ndarray, total: np.ndarray, edges: list[tuple[int, float, float]], sr: int) -> np.ndarray:
    """Per bar: mean chroma of `harm` and mean MFCC of `total` (n_bars x 25). Lazy librosa import."""
    import librosa

    chroma = librosa.feature.chroma_stft(y=harm, sr=sr, hop_length=TONE_HOP, n_fft=4096, n_chroma=TONE_CHROMA)
    mfcc = librosa.feature.mfcc(y=total, sr=sr, hop_length=TONE_HOP, n_mfcc=TONE_MFCC)
    m = min(chroma.shape[1], mfcc.shape[1])
    x = np.vstack([chroma[:, :m], mfcc[:, :m]])
    cs = np.concatenate([np.zeros((x.shape[0], 1)), np.cumsum(x, axis=1, dtype=np.float64)], axis=1)
    out = np.zeros((len(edges), x.shape[0]))
    for i, (_, s, e) in enumerate(edges):
        a, b = min(m, int(s * sr / TONE_HOP)), min(m, int(e * sr / TONE_HOP))
        if b > a:
            out[i] = (cs[:, b] - cs[:, a]) / (b - a)
    return out


def _overlaps(s: float, e: float, spans) -> bool:
    return any(a < e and b > s for a, b in spans)


def bar_features(stems: Stems, grid: Grid) -> list[BarFeatures]:
    # float32 throughout (decoded stems at FEAT_SR, filtered bands); each is freed once measured
    sig = {n: decode_mono(p, FEAT_SR) for n, p in stems.paths.items()}
    n = min(len(x) for x in sig.values())
    sig = {k: x[:n] for k, x in sig.items()}
    edges = _bars(grid, n / FEAT_SR)
    if not edges:
        return []
    levels = {"vocal": _bar_db(sig["vocals"], edges, FEAT_SR)}
    harm = sig["vocals"] + sig["other"] + 0.5 * sig["bass"]
    total = sig.pop("vocals")
    for x in sig.values():
        total = total + x
    levels["loudness"] = _bar_db(total, edges, FEAT_SR)
    vocal_rel = levels["vocal"] - levels["loudness"]
    tone = _bar_tone(harm, total, edges, FEAT_SR)
    del total, harm
    low = butter(4, LOW_HZ, "low", fs=FEAT_SR, output="sos")
    kick_lp = sosfiltfilt(low, sig.pop("drums")).astype(np.float32)
    bass_lp = sosfiltfilt(low, sig.pop("bass")).astype(np.float32)
    levels["kick"] = _bar_db(kick_lp, edges, FEAT_SR)
    levels["bass"] = _bar_db(bass_lp, edges, FEAT_SR)
    kick_lp += bass_lp
    del bass_lp
    levels["low"] = _bar_db(kick_lp, edges, FEAT_SR)
    del kick_lp
    levels["other"] = _bar_db(sig["other"], edges, FEAT_SR)
    hi = sosfiltfilt(butter(4, RISER_BAND, "bandpass", fs=FEAT_SR, output="sos"), sig.pop("other")).astype(np.float32)
    hi_db = _bar_db(hi, edges, FEAT_SR)
    del hi
    norm = {k: _normalise(levels[k]) for k in ("kick", "bass", "low", "vocal", "loudness", "other")}
    rise = _riser(hi_db)  # >= 0; 0 = no rise
    norm["riser"] = np.clip(rise / max(float(np.percentile(rise, 95)), RISER_MIN_RANGE), 0.0, 1.0)
    return [
        BarFeatures(bar=bar, start=round(s, 4), end=round(e, 4),
                    **{k: round(float(v[i]), 4) for k, v in norm.items()},
                    vocal_rel=round(float(vocal_rel[i]), 2), tone=[round(float(x), 4) for x in tone[i]],
                    unsure=_overlaps(s, e, grid.unsure), contested=_overlaps(s, e, grid.contested))
        for i, (bar, s, e) in enumerate(edges)
    ]
