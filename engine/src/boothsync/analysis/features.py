"""Per-bar features from the stems, for drop / breakdown / song detection.

Bars run from one grid downbeat (bar >= 1) to the next; bar-0 lead-in beats are skipped. Level
features are per-bar levels in dB (RMS over the bar) read against the level the music around the
bar plays at (`_level`): 1 = at that level, 0 = LEVEL_RANGE_DB or more below it, so a number means
the same dB in every set and in every track of a set. The level a bar is read against is the loud
level (p90) of the REF_BARS bars either side of it -- about the track it belongs to -- and never
more than REF_BELOW_DB under the set's own loud level (p95), so a stem that is silent for minutes
reads absent, not "present" against its own noise. Features:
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
  (dB per bar, only rises count; 0 = no rise, 1 = RISER_FULL_DB per bar or more): noise sweeps and
  builds before a drop
- loud_db / low_db: the whole mix's and the low band's own level (dBFS over the bar, not read
  against anything): how loud a drop really is, set-wide (boothsync.analysis.builds)
- tilt: the "other" stem's 2-5 kHz band against the whole stem (dB): a high-pass sweep or an
  opening low-pass raises it bar by bar through a build
- snare: hits a beat in the drums stem's mid band (SNARE_BAND: snares, claps, toms; not the kick
  nor most of the hats) -- rises of SNARE_RISE_DB or more over 12 ms, at least SNARE_FRAC of the
  bar's strongest; 0 where that band is SNARE_QUIET_DB under its loud level. A snare roll doubles it
  bar on bar (2 a beat, 4, 8) into a drop
  (all four None: analysed before 4.1)
Flags: `unsure` (the bar overlaps a grid unsure span: no cut, no drop there) and `contested` (it
overlaps a contested span: bar phase uncertain, so a drop there is not "high" on phase alone).
Memory: the stems are read and measured in blocks of whole bars (BLOCK_S of audio plus PAD_S either
side for the filters and the spectrogram frames), so memory is a block's -- a few hundred MB,
measured, against 4.5 GB for a 34-minute set measured whole -- however long the set is. A block's numbers are those of the same bars measured on the whole signal: the
tone frames sit on the same sample grid, and nothing is scaled to the block.
"""
from __future__ import annotations

import numpy as np
from pydantic import BaseModel, Field

from boothsync.late import late
from boothsync.analysis.beats import decode_mono
from boothsync.analysis.grid import Grid
from boothsync.analysis.stems import Stems

butter = late("scipy.signal", "butter")
resample_poly = late("scipy.signal", "resample_poly")
sosfiltfilt = late("scipy.signal", "sosfiltfilt")

FEAT_SR = 11025
LOW_HZ = 150.0
RISER_BAND = (2000.0, 5000.0)
SNARE_BAND = (200.0, 2500.0)
SNARE_HOP = 64  # samples at FEAT_SR (5.8 ms): one onset-envelope frame
SNARE_LAG = 2  # frames: a hit is a rise in level over this many frames (12 ms)
SNARE_RISE_DB = 4.0
SNARE_FRAC = 0.35  # a hit at least this strong (its rise) against the bar's strongest
SNARE_GAP = 4  # frames (23 ms) between two hits: 32nd notes at 160 BPM still count
SNARE_QUIET_DB = 30.0
RISER_BARS = 4
LEVEL_RANGE_DB = 20.0  # a level this far below the music around it (or more) is 0
REF_BARS = 64  # the level a bar is read against: the loud level of this many bars either side (~ its track)
REF_PCT = 95
REF_BELOW_DB = 12.0  # ... and at most this far under the set's loud level (p95)
RISER_FULL_DB = 3.0  # dB per bar over RISER_BARS: a riser this steep is 1
SILENT_DB = -60.0  # a stem whose loud level is under this (dBFS) is absent everywhere
TONE_CHROMA = 12
TONE_MFCC = 13
TONE_HOP = 512
TONE_FFT = 4096  # chroma window (2.7 Hz bins at FEAT_SR)
MFCC_FLOOR_DB = -80.0  # mel power under this is silence: one fixed floor, not one per block
BLOCK_S = 60.0  # audio measured at a time
PAD_S = 2.0  # extra audio either side of a block: filter settling and whole spectrogram windows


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
    loud_db: float | None = None  # dBFS; this and the three below: None = analysed before 4.1
    low_db: float | None = None
    tilt: float | None = None  # dB
    snare: float | None = None  # hits a beat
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


def _level(v: np.ndarray) -> np.ndarray:
    """dB levels -> 0-1 against the music around each bar (module docstring): 1 at the local loud
    level, 0 at LEVEL_RANGE_DB below it. All 0 for a stem that is silent throughout."""
    v = np.asarray(v, dtype=float)
    if not len(v):
        return v
    top = float(np.percentile(v, 95))
    if top <= SILENT_DB:
        return np.zeros(len(v))
    ref = np.array([np.percentile(v[max(0, i - REF_BARS): i + REF_BARS + 1], REF_PCT) for i in range(len(v))])
    ref = np.maximum(ref, top - REF_BELOW_DB)
    return np.clip(1.0 - (ref - v) / LEVEL_RANGE_DB, 0.0, 1.0)


def _riser(db: np.ndarray) -> np.ndarray:
    out = np.zeros(len(db))
    k = np.arange(RISER_BARS, dtype=float)
    for i in range(RISER_BARS - 1, len(db)):
        out[i] = max(0.0, float(np.polyfit(k, db[i - RISER_BARS + 1 : i + 1], 1)[0]))
    return out


class _Stem:
    """One stem read a range at a time, as mono float32 at FEAT_SR. A WAV (what `stems.separate`
    writes) is read in place; anything else is decoded whole once."""

    def __init__(self, path):
        import soundfile as sf

        self.whole = None
        try:
            self.f = sf.SoundFile(str(path))
            self.sr = self.f.samplerate
            self.n = int(self.f.frames * FEAT_SR // self.sr)
        except Exception:  # not a format soundfile reads: ffmpeg decodes it
            self.f, self.sr = None, FEAT_SR
            self.whole = decode_mono(path, FEAT_SR)
            self.n = len(self.whole)

    def read(self, a: int, b: int) -> np.ndarray:
        """Samples [a, b) at FEAT_SR (b - a long; zeros past the end)."""
        if self.whole is not None:
            x = self.whole[a:b]
        else:
            g = int(np.gcd(self.sr, FEAT_SR))
            up, down = FEAT_SR // g, self.sr // g
            # a few extra file frames either side so the resampler's edges fall outside [a, b)
            guard = 64 * down
            fa = max(0, a * down // up - guard)
            fb = min(self.f.frames, -(-b * down // up) + guard)
            self.f.seek(fa)
            y = self.f.read(max(0, fb - fa), dtype="float32", always_2d=True).mean(axis=1)
            if up != down:
                y = resample_poly(y, up, down).astype(np.float32)
            off = a - fa * up // down
            x = y[off: off + (b - a)]
        if len(x) < b - a:
            x = np.concatenate([x, np.zeros(b - a - len(x), dtype=np.float32)])
        return np.asarray(x, dtype=np.float32)

    def close(self) -> None:
        if self.f is not None:
            self.f.close()


def _tone_frames(harm: np.ndarray, total: np.ndarray) -> np.ndarray:
    """Chroma of `harm` over MFCCs of `total`, per TONE_HOP frame (25 x frames). The chroma is on
    the fixed A440 grid and the MFCCs on a fixed floor, so a frame's numbers don't depend on what
    else is in the block. Lazy librosa import."""
    import librosa

    chroma = librosa.feature.chroma_stft(y=harm, sr=FEAT_SR, hop_length=TONE_HOP, n_fft=TONE_FFT,
                                         n_chroma=TONE_CHROMA, tuning=0.0)
    mel = librosa.feature.melspectrogram(y=total, sr=FEAT_SR, hop_length=TONE_HOP)
    db = np.maximum(10.0 * np.log10(np.maximum(mel, 1e-10)), MFCC_FLOOR_DB)
    mfcc = librosa.feature.mfcc(S=db, n_mfcc=TONE_MFCC)
    m = min(chroma.shape[1], mfcc.shape[1])
    return np.vstack([chroma[:, :m], mfcc[:, :m]])


def _blocks(edges: list[tuple[int, float, float]]) -> list[tuple[int, int]]:
    """Runs of whole bars [i, j) each spanning at most BLOCK_S (a longer bar is a block alone)."""
    out, i = [], 0
    while i < len(edges):
        j = i + 1
        while j < len(edges) and edges[j][2] - edges[i][1] <= BLOCK_S:
            j += 1
        out.append((i, j))
        i = j
    return out


def _mean_sq_db(sq_cum: np.ndarray, a: int, b: int) -> float:
    return 10 * np.log10(float(sq_cum[b] - sq_cum[a]) / (b - a) + 1e-10) if b > a else -100.0


def _measure(stems: Stems, edges: list[tuple[int, float, float]], n: int, readers: dict) -> tuple[dict, np.ndarray]:
    """Per bar: the dB level of each measured signal, and the tone (bars x 25). Block by block."""
    names = ("vocal", "loudness", "kick", "bass", "low", "other", "hi", "mid")
    levels = {k: np.full(len(edges), -100.0) for k in names}
    levels["snare"] = np.zeros(len(edges))
    tone = np.zeros((len(edges), TONE_CHROMA + TONE_MFCC))
    low = butter(4, LOW_HZ, "low", fs=FEAT_SR, output="sos")
    band = butter(4, RISER_BAND, "bandpass", fs=FEAT_SR, output="sos")
    mid = butter(4, SNARE_BAND, "bandpass", fs=FEAT_SR, output="sos")
    pad = int(PAD_S * FEAT_SR) // TONE_HOP * TONE_HOP
    bar_s = float(np.median([e - s for _, s, e in edges])) if edges else 2.0
    for i0, i1 in _blocks(edges):
        # the block starts on a tone frame, so its frames are the whole signal's frames
        a = max(0, int(edges[i0][1] * FEAT_SR) // TONE_HOP * TONE_HOP - pad)
        b = min(n, int(edges[i1 - 1][2] * FEAT_SR) + pad)
        if b <= a:
            continue
        sig = {k: r.read(a, b) for k, r in readers.items()}
        harm = sig["vocals"] + sig["other"] + 0.5 * sig["bass"]
        total = sig["vocals"] + sig["other"] + sig["bass"] + sig["drums"]
        frames = _tone_frames(harm, total)
        del harm
        fcum = np.concatenate([np.zeros((frames.shape[0], 1)), np.cumsum(frames, axis=1, dtype=np.float64)], axis=1)
        kick_lp = sosfiltfilt(low, sig["drums"]).astype(np.float32)
        bass_lp = sosfiltfilt(low, sig["bass"]).astype(np.float32)
        snare_bp = sosfiltfilt(mid, sig["drums"]).astype(np.float32)
        hits = _snare_hits(snare_bp)  # frames of SNARE_HOP from the block start
        measured = {"vocal": sig["vocals"], "loudness": total, "kick": kick_lp, "bass": bass_lp,
                    "low": kick_lp + bass_lp, "other": sig["other"],
                    "hi": sosfiltfilt(band, sig["other"]).astype(np.float32), "mid": snare_bp}
        cums = {k: np.concatenate([[0.0], np.cumsum(np.square(x, dtype=np.float64))]) for k, x in measured.items()}
        del measured, sig, total, kick_lp, bass_lp
        m = frames.shape[1]
        for i in range(i0, i1):
            _, s, e = edges[i]
            sa, sb = min(b, int(s * FEAT_SR)) - a, min(b, int(e * FEAT_SR)) - a
            for k in names:
                levels[k][i] = _mean_sq_db(cums[k], max(0, sa), max(0, sb))
            beats = max(1, round(4 * (e - s) / bar_s))  # a bar at a phase change is 3 or 5 beats
            levels["snare"][i] = _hits_in(hits, max(0, sa) // SNARE_HOP, max(0, sb) // SNARE_HOP) / beats
            fa, fb = min(m, int(s * FEAT_SR / TONE_HOP) - a // TONE_HOP), min(m, int(e * FEAT_SR / TONE_HOP) - a // TONE_HOP)
            if fb > fa >= 0:
                tone[i] = (fcum[:, fb] - fcum[:, fa]) / (fb - fa)
    return levels, tone


def _snare_hits(x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(frame, rise in dB) of each hit in `x` (frames of SNARE_HOP samples from x's start): a local
    peak of the level's rise over SNARE_LAG frames, at least SNARE_RISE_DB, SNARE_GAP frames from a
    stronger one."""
    n = len(x) // SNARE_HOP
    if n < SNARE_LAG + 3:
        return np.zeros(0, int), np.zeros(0)
    e = np.square(x[: n * SNARE_HOP].astype(np.float64)).reshape(n, SNARE_HOP).mean(axis=1)
    db = 10 * np.log10(e + 1e-10)
    rise = np.zeros(n)
    rise[SNARE_LAG:] = np.maximum(0.0, db[SNARE_LAG:] - db[:-SNARE_LAG])
    from scipy.signal import find_peaks

    pk, _ = find_peaks(rise, height=SNARE_RISE_DB, distance=SNARE_GAP)
    return pk, rise[pk]


def _hits_in(hits: tuple[np.ndarray, np.ndarray], a: int, b: int) -> int:
    """Hits in frames [a, b) at least SNARE_FRAC of the strongest there."""
    f, h = hits
    sel = h[(f >= a) & (f < b)]
    return int(np.sum(sel >= SNARE_FRAC * sel.max())) if len(sel) else 0


def _overlaps(s: float, e: float, spans) -> bool:
    return any(a < e and b > s for a, b in spans)


def bar_features(stems: Stems, grid: Grid) -> list[BarFeatures]:
    readers = {k: _Stem(p) for k, p in stems.paths.items()}
    try:
        n = min(r.n for r in readers.values())
        edges = _bars(grid, n / FEAT_SR)
        if not edges:
            return []
        levels, tone = _measure(stems, edges, n, readers)
    finally:
        for r in readers.values():
            r.close()
    return features_from_levels(levels, tone, edges, grid)


def features_from_levels(levels: dict, tone: np.ndarray, edges: list[tuple[int, float, float]], grid: Grid) -> list[BarFeatures]:
    """The stored features from the measured per-bar dB levels and tone (`_measure`)."""
    vocal_rel = levels["vocal"] - levels["loudness"]
    extra = {}
    if "snare" in levels and "mid" in levels:  # measured by 4.1 or later
        mid = np.asarray(levels["mid"], float)
        top = float(np.percentile(mid, 95)) if len(mid) else 0.0
        snare = np.where(mid >= top - SNARE_QUIET_DB, levels["snare"], 0.0)
        extra = {"loud_db": levels["loudness"], "low_db": levels["low"], "tilt": levels["hi"] - levels["other"],
                 "snare": snare}
    norm = {k: _level(levels[k]) for k in ("kick", "bass", "low", "vocal", "loudness", "other")}
    norm["riser"] = np.clip(_riser(levels["hi"]) / RISER_FULL_DB, 0.0, 1.0)  # >= 0; 0 = no rise
    return [
        BarFeatures(bar=bar, start=round(s, 4), end=round(e, 4),
                    **{k: round(float(v[i]), 4) for k, v in norm.items()},
                    vocal_rel=round(float(vocal_rel[i]), 2), tone=[round(float(x), 4) for x in tone[i]],
                    **{k: round(float(v[i]), 2) for k, v in extra.items()},
                    unsure=_overlaps(s, e, grid.unsure), contested=_overlaps(s, e, grid.contested))
        for i, (bar, s, e) in enumerate(edges)
    ]
