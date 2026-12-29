"""Beat-grid repair: raw beat_this output -> a continuous 4/4 grid with honest per-beat confidence.

Every cut snaps to this grid, so the rule is "never confident-and-wrong": anything that cannot be
made trustworthy is reported as an `unsure` span instead.

Pipeline (all pure numpy; the only I/O is `low_onset_envelope` / `kick_onset_envelope` /
`band_onset_envelopes`). Memory: those three decode the whole file at once (ffmpeg, mono float32:
a 35-min set is ~67 MB at ENV_SR, ~185 MB at ALIGN_SR) and work on it in 60 s blocks, so what they
add to it grows with the frames of the envelope only, not with the samples.
1. Period prior: robust local mode of raw inter-beat intervals (never the plain median, which the
   50 fps frame quantisation of beat_this biases). The local prior (+-60 s) is confined to +-15% of
   the set-wide mode, so a long lock-up or a stretch of half-beat extras cannot drag it to x1.25 /
   x2. A stretch further off than that (a set going from 128 to 174 BPM) is followed at its own tempo
   when it lasts a minute or more, keeps that tempo, and the low-band onsets sit on its raw beats and not
   between them (`_Prior._zones`); without that evidence it is never tracked (its music ends unsure). The
   +-60 s prior also lags an *instant* tempo step: after a step of more than ~6-7% (the run
   tolerance), runs near the step on the minority side are rejected, so up to tens of seconds
   around it are bridged and come out onset-confirmed per beat or unsure (never
   confident-and-wrong); the shorter the clip, the larger that share. Gradual DJ tempo moves are
   followed normally.
2. Runs: a tracker walks the raw beats predicting each next beat from a linear regression of beat
   time vs beat index over the last 16 matches, taking the nearest raw beat within ~7% of a period
   and ignoring spurious extras. Runs whose tempo is > 6% off the local prior (x1.25 / x1.5 / x2 /
   x0.75 lock-ups) are rejected; overlaps are resolved in favour of the longer run; runs are
   split where under half the beats matched (sparse stretches are bridged, not tracked). The
   kept chain maximises matched beats minus a penalty per phase discontinuity, which drops short
   runs sitting half a beat off (offbeat tracking, the other deck during a transition).
3. Smoothing: grid times are a local (tricube-weighted, +-8 beat; the 17 nearest matches at a run
   edge) linear fit of time vs index, so the output is sub-frame and not +-10 ms jittery, and
   follows gradual tempo glides. Where two runs meet with edge tempi > 2% apart (an instant
   step), the 2 beats either side of the junction are treated as made up: a run tends to
   carry a beat or two past a step at its old tempo. A streak of >= 3 run indices without a raw match is *made up*
   by the fit (1-2 misses between raw matches are pinned by the regression and stay tracked).
4. Gaps between runs are bridged with an interpolated tempo (edge periods from 32-match fits)
   when the beat count across the gap is unambiguous (|n - round(n)| <= 0.2); otherwise the gap
   is a phase discontinuity, filled by extrapolation from both sides. Bridged and fill beats are
   made up. Nothing ever moves a made-up beat to fit the onsets.
5. Confidence per beat = 0.2 + 0.6 * raw-beat support + 0.5 * low-band onset agreement (onset
   energy on the beat vs between beats). Tracked beats use raw support over +-4 beats and
   agreement over +-8. Made-up beats use only their own raw beat and their own agreement, and
   are capped at DISC_CONF (never confident) unless `_made_up_ok` holds for the beat as placed:
   its nearest significant onset peak sits where real beats' peaks of similar strength sit
   (centre within +-6 ms, half-width <= SNAP_TOL = 10 ms, and narrowed so the beat is
   at most ERR_MAX = 18 ms off whichever sound made the peak), no competing peak >= 30% as strong
   within +-0.3 beat (ghost
   kicks, bass stabs, bodied claps make it ambiguous), both intervals within +-3% of the anchor
   tempo -- and no significant peak at all means unsure. Discontinuity-seam beats get the same
   test. A bridged beat is also capped unless its worst-case interpolation drift
   (`_drift_bound`: beat k of an N-beat bridge may be off by k (N - k) / N * |pa - pb| if the
   tempo stepped anywhere in the gap) is <= DRIFT_MAX (10 ms): across a step the bridge can put a
   beat half a beat off, onto an off-beat hit whose peak would otherwise vouch for it. A
   discontinuity fill beat extrapolated k beats from its anchor gets the bound k |pa - pb| (the
   tempo may have stepped right after the anchor), so the span backstop is not the only defence
   on that path. A tempo
   change of more than TEMPO_JUMP (15%) between confident stretches is never bridged
   confidently (judged in BPM, on both the local beat interval and the reported tempo): from a
   bar before the last confident old-tempo beat to a bar past the first confident new-tempo beat
   is unsure. < 0.5 -> unsure. Finally, every beat inside a merged unsure span is
   capped too (the output-contract backstop below).
5b. `refine_grid` (optional, after Demucs): the same per-beat made-up test (`_confirm_made_up`)
   re-run on the drums stem's kick-onset envelope (`kick_onset_envelope`), learning peak height and
   offsets from that envelope. Only beat confidences change, only upwards; unsure spans are
   recomputed with the same backstop, so they can only shrink.
5c. `align_grid` (optional, after Demucs; ruling R11): a stretch-level kick alignment guard. Where
   the drums stem's kick sits consistently 25 ms..0.2 beat off the grid for >= 2 bars (beat_this
   itself was seen 50-65 ms off for minutes on real masters), the master's hats and mids onset
   folds are asked to corroborate the same shift: if they do, the whole stretch moves by one
   offset (never per-beat snapping, ruling R6) and is recorded in `Grid.shifted`; if not, the
   stretch becomes unsure. A pure function of the stored Grid; never raises a confidence.
6. (No onset-envelope re-tracking: an earlier DP re-track could follow ghost hits and was removed;
   `Grid.repaired` is therefore always empty and kept only for schema stability.)
7. Bar phase: Viterbi over the 4 phases with a high switching cost; emissions are raw downbeats
   weighted by the low-band onset strength at that beat, so short wrong stretches (breakdowns)
   inherit the phase of the confident music around them while a sustained re-phase still wins.
   Ties break toward the latest switch, so a re-phase lands right before the first raw downbeat
   of the new phase (no invented short bar after the last old-phase vote).

Output contract (`Grid`):
- `beats`: every grid beat in time order. `bar` counts downbeats from 1; beats before the first
  downbeat have `bar` 0. Bars are 4 beats except at a bar-phase change, where one bar is shorter or
  longer (1..7 beats). `confidence` is about beat *timing*: >= CONF_THRESHOLD means "safe to cut
  here, on the beat".
- `unsure`: (start, end) spans in seconds covering every beat with confidence < CONF_THRESHOLD,
  each extended half a beat either side, clipped to `music_span`, sorted and non-overlapping;
  spans less than 2 bars apart are merged into one. Music not covered by any beat for more than a
  bar at either end of `music_span` is unsure too. Downstream code never places a cut inside one.
  Backstop: every beat inside a final (merged) span is reported below CONF_THRESHOLD (capped at
  DISC_CONF), so per-beat confidence and the spans never disagree -- confidence >= CONF_THRESHOLD
  always means "outside every unsure span".
- `repaired`: always empty (no re-tracking; kept so the stored schema stays stable).
- `contested`: spans where the *bar phase* is uncertain while beat timing is trusted (per-beat
  confidence still applies): (a) >= 4 consecutive raw downbeats agree on a beat other than the
  grid's beat 1 (the grid kept the surrounding phase), and (b) at a bar-phase change, the
  vote-free stretch between the last raw downbeat of the old phase and the first of the new.
  For (a), consecutive disagreeing votes more than CONTEST_MAX_BARS (16) bars apart never chain
  into one span; (b) covers the whole vote-free stretch however long. Spans < 2 bars apart
  merge. Inside one, cutting on a beat is fine, but "beat 1" may be beat 3 (or 2/4): drop
  detection should not promote a drop there to high confidence on bar phase alone, and bar-
  aligned edits should prefer bar lines outside it.
- `tempo`: (t, bpm) at each downbeat, from a +-16 beat fit within continuous stretches.
- `shifted`: (start, end, offset_ms) per stretch `align_grid` moved: the times of its first and
  last beat after the move, and the one offset (ms, + = later) every beat in it was moved by.
  Bars, beat_in_bar, confidences and bpm are unchanged by a move (tempo entries keep following
  their downbeats). Empty unless `align_grid` ran; for information (the beats already carry it).
"""
from __future__ import annotations

from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from pydantic import BaseModel, PrivateAttr

from boothsync.late import late
from boothsync.analysis.beats import RawBeats, decode_mono

butter = late("scipy.signal", "butter")
hilbert = late("scipy.signal", "hilbert")
sosfilt = late("scipy.signal", "sosfilt")
sosfiltfilt = late("scipy.signal", "sosfiltfilt")
maximum_filter1d = late("scipy.ndimage", "maximum_filter1d")
next_fast_len = late("scipy.fft", "next_fast_len")

ENV_RATE = 100  # onset envelope frames per second
ENV_SR = 8000  # decode rate for the low-band envelope (band tops out at 200 Hz)
LOW_BAND = (40.0, 200.0)
KICK_LP = 150.0  # Hz: kick-onset envelope of the drums stem (`refine_grid`) is below this
KICK_WIN = 0.015  # s: energy windows either side of a frame in the kick-onset envelope
BEATS_PER_BAR = 4
CONF_THRESHOLD = 0.5

FIT_HALF = 8  # +-beats in the smoothing fit (~16-beat window)
TRACK_FIT = 16  # matches in the tracker's running regression
MAX_MISS = 8  # consecutive predicted beats without a raw beat before a run ends
MIN_RUN = 8  # matched beats for a run to count
TEMPO_DEV = 0.06  # run tempo vs local prior
SWITCH_COST = 10.0  # Viterbi cost of a bar-phase change (in vote-weight units)
CONTEST_MAX_BARS = 16  # disagreeing votes further apart than this never chain into one span
DISC_PEN = 24.0  # run-chain cost of a phase discontinuity (in matched beats)
DISC_CONF = 0.3  # confidence cap for made-up / seam beats that fail `_made_up_ok`
PEAK_WIN = 0.06  # s: onset peaks this close to a made-up beat are evidence for/against it
SNAP_TOL = 0.010  # s: cap on the half-width of where a made-up beat's onset peak may sit
COMPETE_FRAC = 0.3  # a second onset peak this strong (vs the nearest) makes a made-up beat ambiguous
CENTRE_MAX = 0.006  # s: clamp on the learned centre of where real beats' onset peaks sit
ERR_MAX = 0.018  # s: worst-case error a confident made-up beat may have (under the 20 ms bar)
COMPETE_BEATS = 0.3  # ... searched within this fraction of a beat either side
ANCHOR_DEV = 0.03  # made-up beat intervals must stay this close to the anchor tempo
ZONE_MIN_S = 60.0  # s: a tempo more than 15% from the set's own must last this long to be another track's (`_Prior`)
ZONE_STEP = 0.03  # ... with no jump of more than this in 5 s
ZONE_STEADY = 0.6  # ... kept by at least this share of its raw intervals
ZONE_AGREE = 0.3  # ... with its low-band onsets this much more on its raw beats than between them (-1..1)
ZONE_REPEATS = 1.25  # ... and repeating this much more after its beat than after a beat of the set's tempo
TEMPO_JUMP = 0.15  # confident tempi either side of a transition may differ by at most this
JUNCTION_DEV = 0.02  # runs whose edge tempi differ more than this meet at a tempo kink
RUN_MISS_MADE_UP = 3  # unmatched run indices count as made up from a streak this long
SYNTH_RAW_TOL = 0.015  # s: raw-beat support tolerance for made-up beats
DRIFT_MAX = 0.010  # s: a bridged beat whose worst-case interpolation drift exceeds this is capped

# `align_grid` (ruling R11): stretch-level kick alignment guard
ALIGN_RATE = 1000  # frames/s of the envelopes `align_grid` measures on (1 ms)
ALIGN_SR = 22050  # master decode rate for the band envelopes (hats band tops out at 11 kHz)
HATS_HZ = 4000.0  # master "hats" band: above this
MIDS_BAND = (300.0, 2000.0)  # master "mids" band
ALIGN_SMOOTH = 0.005  # s: box smoothing of the band amplitude envelope and of its onset slope
ALIGN_FLOOR = 0.01  # log floor of the band envelopes (x the block's mean amplitude): no near-silence wiggles
ALIGN_WIN = 8  # beats per window ...
ALIGN_MIN_PEAKS = 6  # ... of which at least this many have a significant kick peak
ALIGN_IQR = 0.012  # s: their offsets' IQR must be below this
ALIGN_MIN = 0.025  # s: |median offset| at least this ...
ALIGN_SHIFT_MAX = 0.2  # ... and at most this fraction of a beat (real masters: <= ~0.16). A
#   consistent 1/4-beat offset is a 16th-note kick, not a late grid, and on the 8th-note folds it
#   would alias onto 16th hats / mids
ALIGN_MAX_BEATS = 0.3  # kick-peak search window (fraction of a beat either side)
ALIGN_PEAK_SEP = 0.010  # s: a kick-envelope peak is the maximum over at least this either side
ALIGN_PEAK_FRAC = 0.3  # a kick peak is significant at this fraction of the typical per-beat peak
ALIGN_CORROB = 0.015  # s: a master band's folded onset peak must sit this close to the kick shift
ALIGN_REF_BEATS = 64  # clean beats this close to a stretch give its bands' reference folds
ALIGN_REF_MAX = 0.015  # s: a band reference beyond this is not trusted: no corroboration (fail closed)
FOLD_CONTRAST = 1.5  # a band fold whose peak is under this x its median says nothing
FOLD_REF_CONTRAST = 1.2  # ... for a reference fold (many beats, several tracks: broader)


class GridBeat(BaseModel):
    t: float
    bar: int  # 1-based count of downbeats; 0 before the first downbeat
    beat_in_bar: int  # 1..4
    confidence: float


class Grid(BaseModel):
    beats: list[GridBeat] = []
    tempo: list[tuple[float, float]] = []  # (t, bpm) at each downbeat
    unsure: list[tuple[float, float]] = []
    repaired: list[tuple[float, float]] = []  # always empty (schema stability; see module doc)
    contested: list[tuple[float, float]] = []  # bar phase uncertain, beat timing trusted
    shifted: list[tuple[float, float, float]] = []  # (start, end, offset_ms): moved by `align_grid`
    # contracts for all fields: module docstring, "Output contract"

    # per-beat working state of `build_grid` (not serialised), needed by `refine_grid`
    _state: "_State | None" = PrivateAttr(default=None)

    def __eq__(self, other: object) -> bool:  # the stored fields only, never the working state
        return isinstance(other, Grid) and self.model_dump() == other.model_dump()

    __hash__ = None  # mutable model


@dataclass(eq=False)
class _State:
    """What `build_grid` knew about each beat, kept so `refine_grid` can re-judge made-up beats
    with another envelope. Arrays with suffix `_all` cover every assembled beat (before the
    music-span cut, `keep`); the rest cover the output beats."""

    t_all: np.ndarray
    p_all: np.ndarray
    synth_all: np.ndarray  # made up by the fit (bridge, fill, unmatched run indices)
    made_all: np.ndarray  # synth | discontinuity seam: judged by `_made_up_ok`
    drift_all: np.ndarray  # worst-case placement drift (bridges and discontinuity fills)
    conf_own_all: np.ndarray  # `_confidence` before any cap (made-up beats: own evidence only)
    keep: np.ndarray
    per: np.ndarray  # tempo periods of the output beats
    conf: np.ndarray  # output beats' confidence after every cap except the span backstop
    bib: np.ndarray
    b: np.ndarray  # raw beats inside the music span
    span: tuple[float, float]


# ---------------------------------------------------------------------------------- envelope

BLOCK_S = 60  # the low-band and kick envelopes take this much of the signal at a time ...
BLOCK_PAD_S = 2  # ... the low band with this much more either side: its filter's ringing is long gone by then


def _energies(blocks: Iterable[np.ndarray], size: int, centres: np.ndarray,
              windows: list[tuple[int, int]]) -> tuple[list[np.ndarray], float]:
    """The energy of a signal of `size` samples, given in `blocks`, in each window (from, to) of samples
    around each of `centres` (ascending), and in all of it. Read off one running sum that goes on from
    block to block, so it is the same number however the signal is cut up."""
    out = [np.zeros(len(centres)) for _ in windows]
    a, total = 0, 0.0
    for y in blocks:
        b = a + len(y)
        c = np.cumsum(np.concatenate([[total], np.square(y)]))  # c[i]: the energy before sample a + i
        for e, (d0, d1) in zip(out, windows):
            for d, sign in ((d1, 1.0), (d0, -1.0)):
                i = int(np.searchsorted(centres, a - d, "right")) if a > 0 else 0
                j = int(np.searchsorted(centres, b - d, "right")) if b < size else len(centres)
                e[i:j] += sign * c[np.clip(centres[i:j] + d, 0, size) - a]
        a, total = b, float(c[-1])
    return out, total


def low_onset_from_signal(x: np.ndarray, sr: int, rate: int = ENV_RATE) -> np.ndarray:
    """Low-band (40-200 Hz) onset strength at `rate` frames/s; frame i is time i / rate."""
    return band_onset_from_signal(x, sr, LOW_BAND, rate)


def kick_onset_from_signal(x: np.ndarray, sr: int, rate: int = ENV_RATE) -> np.ndarray:
    """Kick-onset strength of a drums stem at `rate` frames/s: the stem below KICK_LP (no
    bass-line sustain, so sharp transients), as the log-energy rise from the KICK_WIN before each
    frame to the KICK_WIN after it. Causal filter and split windows: a zero-phase band-pass
    rings ahead of the attack and a centred-window slope (`band_onset_from_signal`) peaks half a
    window early (together ~9 ms early on a clean kick). This one peaks within a few ms of the
    attack, the exact offset depending on the kick (about -3..+8 ms: -3 ms on the synthetic test
    kick, +5 ms on a Demucs-separated synthetic techno kick, ~0 on clean real stretches), so its
    users learn the offset from the data (`_onset_window`, `align_grid`'s set-wide bias)."""
    x = np.asarray(x, dtype=np.float32)  # float32 signal (a whole set's drums stem), float64 sums
    n = int(len(x) * rate / sr)
    if len(x) < sr // 10:
        return np.zeros(max(1, n), dtype=np.float32)
    sos = butter(4, KICK_LP, btype="lowpass", fs=sr, output="sos").astype(np.float32)

    def low() -> Iterator[np.ndarray]:
        state = np.zeros((len(sos), 2), dtype=np.float32)
        for a in range(0, len(x), BLOCK_S * sr):
            y, state = sosfilt(sos, x[a : a + BLOCK_S * sr], zi=state)
            yield y

    w = max(1, int(round(KICK_WIN * sr)))
    centres = np.round(np.arange(n) * sr / rate).astype(np.int64)
    (pre, post), total = _energies(low(), len(x), centres, [(-w, 0), (0, w)])
    floor = 0.01 * (total / len(x)) + 1e-12
    for e in (pre, post):  # in place: a frame a millisecond is many
        e /= w
        e += floor
        np.log10(e, out=e)
    post -= pre
    return np.maximum(post, 0.0, out=post).astype(np.float32)


def band_onset_from_signal(x: np.ndarray, sr: int, band: tuple[float, float], rate: int = ENV_RATE) -> np.ndarray:
    """Onset strength (positive log-energy slope, 20 ms windows) of `band` at `rate` frames/s."""
    x = np.asarray(x)
    if len(x) < sr // 10:
        return np.zeros(max(1, int(len(x) * rate / sr)), dtype=np.float32)
    sos = butter(4, band, btype="bandpass", fs=sr, output="sos")

    def in_band() -> Iterator[np.ndarray]:
        block, pad = BLOCK_S * sr, BLOCK_PAD_S * sr
        for a in range(0, len(x), block):
            lo = max(0, a - pad)
            y = sosfiltfilt(sos, np.asarray(x[lo : a + block + pad], dtype=np.float64))
            yield y[a - lo : a - lo + block]

    hop = sr / rate
    n = int(len(x) / hop)
    half = int(round(hop))  # 20 ms energy window centred on the frame
    centres = np.round(np.arange(n) * hop).astype(np.int64)
    (e,), _ = _energies(in_band(), len(x), centres, [(-half, half)])
    e /= 2 * half
    le = np.log10(e + 0.01 * float(np.mean(e)) + 1e-12)
    d = np.zeros(n)
    d[1:-1] = (le[2:] - le[:-2]) / 2
    return np.maximum(d, 0.0).astype(np.float32)


def low_onset_envelope(master_path: Path) -> tuple[np.ndarray, int]:
    """Decode the master (ffmpeg) and return its low-band onset envelope and frame rate."""
    return low_onset_from_signal(decode_mono(Path(master_path), ENV_SR), ENV_SR, ENV_RATE), ENV_RATE


def kick_onset_envelope(drums_path: Path, rate: int = ENV_RATE) -> tuple[np.ndarray, int]:
    """Decode a drums stem (ffmpeg) and return its kick-onset envelope and frame rate
    (`refine_grid` uses ENV_RATE, `align_grid` ALIGN_RATE)."""
    return kick_onset_from_signal(decode_mono(Path(drums_path), ENV_SR), ENV_SR, rate), rate


def _box(x: np.ndarray, k: int) -> np.ndarray:
    """Centred moving average over k samples (shrinking at the ends)."""
    c = np.concatenate([[0.0], np.cumsum(x)])
    i = np.arange(len(x))
    lo = np.clip(i - k // 2, 0, len(x))
    hi = np.clip(i - k // 2 + k, 0, len(x))
    return (c[hi] - c[lo]) / np.maximum(hi - lo, 1)


def band_onsets_from_signal(x: np.ndarray, sr: int, rate: int = ALIGN_RATE) -> dict[str, np.ndarray]:
    """Master "hats" (> HATS_HZ) and "mids" (MIDS_BAND) onset functions at `rate` frames/s, for
    `align_grid`'s corroboration folds. Zero-phase all the way (no timing bias): 4th-order
    Butterworth run forwards and backwards; the amplitude envelope (hats: rectified, many cycles
    per smoothing window; mids: Hilbert magnitude on the band decimated to ~5.5 kHz, since a
    rectified 300 Hz tone ripples) smoothed by an ALIGN_SMOOTH centred box and kept at ~4-5.5 kHz;
    the positive slope of its log (floor ALIGN_FLOOR x the block's mean); ALIGN_SMOOTH box again.
    Processed in 60 s blocks (1 s of context either side), so memory stays bounded on a full set."""
    x = np.asarray(x)
    n_out = int(len(x) * rate / sr)
    out = {"hats": np.zeros(n_out, dtype=np.float32), "mids": np.zeros(n_out, dtype=np.float32)}
    if len(x) < sr // 10:
        return out
    bands = {"hats": (butter(4, HATS_HZ, btype="highpass", fs=sr, output="sos"), max(1, sr // 4000), False),
             "mids": (butter(4, MIDS_BAND, btype="bandpass", fs=sr, output="sos"), max(1, sr // 5500), True)}
    block, pad = int(60 * sr), int(sr)
    for a in range(0, len(x), block):
        lo, hi = max(0, a - pad), min(len(x), a + block + pad)
        f0 = int(np.ceil(a * rate / sr))
        f1 = min(n_out, int(np.ceil(min(len(x), a + block) * rate / sr)))
        seg = np.asarray(x[lo:hi], dtype=np.float64)
        for name, (sos, q, analytic) in bands.items():
            y = sosfiltfilt(sos, seg)
            k = max(1, int(round(ALIGN_SMOOTH * sr / q)))
            if analytic:
                y = y[::q]
                e = _box(np.abs(hilbert(y, N=next_fast_len(len(y)))[: len(y)]), k)
            else:
                e = _box(np.abs(y), k * q)[::q]
            le = np.log10(e + ALIGN_FLOOR * float(e.mean()) + 1e-12)
            d = _box(np.maximum(np.diff(le, prepend=le[0]), 0.0), k)
            idx = np.clip(np.round((np.arange(f0, f1) * sr / rate - lo) / q).astype(np.int64), 0, len(d) - 1)
            out[name][f0:f1] = d[idx]
    return out


def band_onset_envelopes(master_path: Path, rate: int = ALIGN_RATE) -> tuple[dict[str, np.ndarray], int]:
    """Decode the master (ffmpeg, mono ALIGN_SR) and return its `band_onsets_from_signal` and rate."""
    return band_onsets_from_signal(decode_mono(Path(master_path), ALIGN_SR), ALIGN_SR, rate), rate


# ---------------------------------------------------------------------------------- helpers


def _linfit(x: np.ndarray, y: np.ndarray, w: np.ndarray | None = None) -> tuple[float, float]:
    """Weighted least squares y = a*x + b -> (a, b)."""
    if w is None:
        w = np.ones(len(x))
    sw = w.sum()
    mx = (w * x).sum() / sw
    my = (w * y).sum() / sw
    vx = (w * (x - mx) ** 2).sum()
    a = (w * (x - mx) * (y - my)).sum() / vx if vx > 0 else 0.0
    return float(a), float(my - a * mx)


def _mode(vals: np.ndarray) -> float:
    """Robust mode of interval values (1 ms histogram, smoothed), refined by a local mean so
    frame-quantised values (e.g. 0.42 / 0.44 s for a 0.4286 s beat) average out."""
    # pad the range by more than the kernel half-width so a narrow (steady-tempo) range never
    # yields fewer bins than the kernel; 'full' convolution sliced back keeps bins aligned
    lo, hi = float(vals.min()) - 0.03, float(vals.max()) + 0.03
    nb = int((hi - lo) / 0.001) + 1
    h, edges = np.histogram(vals, bins=nb, range=(lo, lo + nb * 0.001))
    k = np.exp(-0.5 * (np.arange(-24, 25) / 8.0) ** 2)
    hs = np.convolve(h.astype(float), k, mode="full")[24 : 24 + nb]
    m = edges[int(np.argmax(hs))] + 0.0005
    for _ in range(3):  # re-centre: the window must span both neighbouring frame values
        near = vals[np.abs(vals - m) <= max(0.03, 0.05 * m)]
        if not len(near):
            break
        m = float(near.mean())
    return float(m)


def _repeats(x: np.ndarray, rate: int, period: float) -> float:
    """How strongly an onset envelope repeats after one and two beats of `period` (each -1..1, the best lag within
    3%, summed): the correlation of the envelope with itself that much later."""
    x = np.asarray(x, float) - float(np.mean(x)) if len(x) else np.zeros(0)
    power = float(np.dot(x, x))
    if power <= 0:
        return 0.0
    out = 0.0
    for beats in (1, 2):
        lag = beats * period * rate
        lags = range(max(1, int(round(0.97 * lag))), int(round(1.03 * lag)) + 1)
        out += max((float(np.dot(x[k:], x[:-k])) / power for k in lags if k < len(x)), default=0.0)
    return out


class _Prior:
    """Local beat-period prior: mode of raw IBIs in +-60 s, kept within 15% of the global mode, except over a
    zone where the raw beats keep another tempo for long and the onsets say it is real (`_zones`)."""

    def __init__(self, b: np.ndarray, env: np.ndarray | None = None, rate: int = ENV_RATE):
        ibi = np.diff(b)
        mid = (b[1:] + b[:-1]) / 2
        ok = (ibi > 0.2) & (ibi < 1.5)
        at, ibi, mid = b[:-1][ok], ibi[ok], mid[ok]
        self.global_p = _mode(ibi) if len(ibi) else 0.5
        g = self.global_p
        self.ts = np.arange(b[0], b[-1] + 5.0, 5.0)
        band = (ibi > 0.85 * g) & (ibi < 1.15 * g)
        self.ps = self._local(ibi[band], mid[band], g)
        if env is not None and not band.all():
            free = self._local(ibi, mid, g)
            for i, j in self._zones(free, at, ibi, mid, env, rate):
                self.ps[i:j] = free[i:j]

    def _local(self, ibi: np.ndarray, mid: np.ndarray, g: float) -> np.ndarray:
        """The mode of the intervals within 60 s of each of `ts` (`g` where there are too few)."""
        lo, hi = np.searchsorted(mid, self.ts - 60.0, "right"), np.searchsorted(mid, self.ts + 60.0, "left")
        return np.array([_mode(ibi[i:j]) if j - i >= 8 else g for i, j in zip(lo, hi)])

    def _zones(self, free: np.ndarray, at: np.ndarray, ibi: np.ndarray, mid: np.ndarray, env: np.ndarray,
               rate: int) -> list[tuple[int, int]]:
        """Index ranges of `ts` whose own tempo (`free`) is outside the 15% band and still the music's: it runs on
        without a jump for ZONE_MIN_S, most raw intervals there keep it, the low-band onsets sit on its raw beats
        and not between them, and they repeat at its beat more than at the set's. Under a tracker locked onto x1.25 /
        x1.5 / x0.75 of the tempo the music still repeats at the set's beat, however long it lasts. Twice or half the set's tempo
        isn't one either: the tracker follows those at the set's own tempo."""
        g = self.global_p
        octave = [np.abs(free / (k * g) - 1) <= TEMPO_DEV for k in (0.5, 2.0)]
        out_of_band = (np.abs(free / g - 1) >= 0.15) & ~octave[0] & ~octave[1]
        zones = []
        for i, j in _segments(out_of_band):
            jumps = np.flatnonzero(np.abs(np.diff(np.log(free[i:j]))) > ZONE_STEP) + i + 1
            edges = [i, *jumps, j]
            for lo, hi in zip(edges[:-1], edges[1:]):
                if (hi - lo) * 5.0 < ZONE_MIN_S:
                    continue
                here = (mid >= self.ts[lo] - 2.5) & (mid < self.ts[hi - 1] + 2.5)
                p = np.interp(mid[here], self.ts[lo:hi], free[lo:hi])
                steady = np.abs(ibi[here] / p - 1) <= 0.08
                if not len(steady) or steady.mean() < ZONE_STEADY:
                    continue
                a, bb = _onsets(env, rate, at[here][steady], p[steady], _env_bias(env, rate, at[here], steady))
                if not a.sum() - bb.sum() >= ZONE_AGREE * (a.sum() + bb.sum()) > 0:
                    continue
                x = env[max(0, int(self.ts[lo] * rate)) : int(self.ts[hi - 1] * rate)]
                if _repeats(x, rate, float(np.median(p))) > ZONE_REPEATS * max(_repeats(x, rate, g), 0.0):
                    zones.append((lo, hi))
        return zones

    def __call__(self, t: float) -> float:
        return float(np.interp(t, self.ts, self.ps))


# ---------------------------------------------------------------------------------- tracking


def _track_runs(b: np.ndarray, prior: _Prior) -> list[tuple[np.ndarray, np.ndarray]]:
    """Greedy runs over the raw beats: list of (beat index k, raw time t) per run."""
    n = len(b)
    used = np.zeros(n, dtype=bool)
    runs = []
    for s in range(n):
        if used[s]:
            continue
        ks, ts, ids = [0], [float(b[s])], [s]
        k, misses = 0, 0
        while True:
            k += 1
            p0 = prior(ts[-1])
            pred, p = ts[-1] + (k - ks[-1]) * p0, p0
            if len(ks) >= 6:
                a, c = _linfit(np.array(ks[-TRACK_FIT:], float), np.array(ts[-TRACK_FIT:]))
                if 0.92 * p0 <= a <= 1.08 * p0:
                    pred, p = c + a * k, a
            tol = max(0.025, 0.07 * p)
            if pred > b[-1] + tol:
                break
            lo = max(int(np.searchsorted(b, pred - tol)), ids[-1] + 1)
            hi = int(np.searchsorted(b, pred + tol, side="right"))
            best, bd = -1, tol
            for j in range(lo, hi):
                if not used[j] and abs(b[j] - pred) <= bd:
                    best, bd = j, abs(b[j] - pred)
            if best >= 0:
                ks.append(k)
                ts.append(float(b[best]))
                ids.append(best)
                misses = 0
            else:
                misses += 1
                if misses > MAX_MISS:
                    break
        used[ids] = True
        runs.append((np.array(ks), np.array(ts)))
    return runs


def _dense_pieces(ks: np.ndarray, ts: np.ndarray):
    """Split a run where fewer than half the beats around a match were matched: sparse stretches
    (lock-ups, coincidental hits) are better bridged from both sides than tracked through."""
    full = np.zeros(ks[-1] - ks[0] + 1)
    full[ks - ks[0]] = 1.0
    dense = _window_mean(full, 4)[ks - ks[0]] >= 0.5
    out, start = [], None
    for i in range(len(ks) + 1):
        if i < len(ks) and dense[i]:
            start = i if start is None else start
            continue
        if start is not None and i - start >= MIN_RUN:
            out.append((ks[start:i], ts[start:i]))
        start = None
    return out


def _select_runs(runs, prior: _Prior) -> list[tuple[np.ndarray, np.ndarray]]:
    cands = []
    for ks, ts in runs:
        if len(ks) < MIN_RUN or len(ks) / (ks[-1] - ks[0] + 1) < 0.4:
            continue
        a, _ = _linfit(ks.astype(float), ts)
        if abs(a / prior(float(ts.mean())) - 1) > TEMPO_DEV:
            continue  # x1.25 / x1.5 / x2 / x0.75 lock-ups and other tempo outliers
        for pk, pt in _dense_pieces(ks, ts):
            cands.append((pk, pt, a))
    cands.sort(key=lambda r: -len(r[0]))
    taken: list[tuple[float, float]] = []
    out = []
    for ks, ts, a in cands:
        free = np.array([not any(lo - 0.5 * a <= t <= hi + 0.5 * a for lo, hi in taken) for t in ts])
        # split the free matches into contiguous pieces
        start = None
        for i in range(len(ts) + 1):
            if i < len(ts) and free[i]:
                if start is None:
                    start = i
                continue
            if start is not None:
                pk, pt = ks[start:i], ts[start:i]
                if len(pk) >= MIN_RUN:
                    out.append((pk - pk[0], pt))
                    taken.append((float(pt[0]), float(pt[-1])))
                start = None
    out.sort(key=lambda r: r[1][0])
    return out


def _smooth(ks: np.ndarray, ts: np.ndarray, kq: np.ndarray, half: int = FIT_HALF, edge: bool = True):
    """Local linear fit of t vs k evaluated at kq -> (times, periods). Uses the matches within
    +-half; near an edge, where that window is one-sided, the 2*half+1 nearest matches instead, so
    edge beats (which anchor bridged gaps) average as many quantised beats as interior ones
    (`edge=False` keeps the plain window, e.g. for tempo, where a wider edge fit would lag)."""
    ks = ks.astype(float)
    out_t, out_p = np.empty(len(kq)), np.empty(len(kq))
    n_want = min(len(ks), 2 * half + 1) if edge else 0
    for i, k in enumerate(kq):
        dist = np.abs(ks - k)
        m = dist <= half
        if m.sum() < n_want:
            m = np.zeros(len(ks), dtype=bool)
            m[np.argsort(dist, kind="stable")[:n_want]] = True
        if m.sum() >= 4:
            scale = max(half, float(dist[m].max())) + 1
            w = (1 - (dist[m] / scale) ** 3) ** 3
            a, c = _linfit(ks[m], ts[m], w)
        else:
            a, c = _linfit(ks[m], ts[m]) if m.sum() >= 2 else (0.5, float(ts[m][0]) - 0.5 * k)
        out_t[i], out_p[i] = c + a * k, a
    return out_t, out_p


def _smooth_run(ks: np.ndarray, ts: np.ndarray):
    kq = np.arange(ks[0], ks[-1] + 1)
    t, p = _smooth(ks, ts, kq)
    res = ts - t[ks - ks[0]]
    good = np.abs(res) < 0.02  # drop matches that were a nearby spurious beat
    if good.sum() >= MIN_RUN and not good.all():
        t, p = _smooth(ks[good], ts[good], kq)
    else:
        good = np.ones(len(ks), dtype=bool)
    matched = np.zeros(len(kq), dtype=bool)
    matched[ks[good] - ks[0]] = True
    # a streak of >= RUN_MISS_MADE_UP indices without a raw match is made up by the fit; 1-2
    # misses between raw matches are pinned by the run's regression on both sides and stay tracked
    for i, j in _segments(~matched):
        if j - i < RUN_MISS_MADE_UP:
            matched[i:j] = True
    return t, p, matched


# ---------------------------------------------------------------------------------- onsets


def _env_max(env: np.ndarray, rate: int, t: np.ndarray, half_s: float) -> np.ndarray:
    h = max(1, int(round(half_s * rate)))
    f = np.round(np.asarray(t) * rate).astype(np.int64)
    out = np.zeros(len(f))
    for i, c in enumerate(f):
        lo, hi = max(0, c - h), min(len(env), c + h + 1)
        out[i] = env[lo:hi].max() if hi > lo else 0.0
    return out


def _onsets(env, rate, t, p, bias=0.0):
    """Per beat: onset strength on the beat (A) and mean strength between beats (B). Tight
    (+-15 ms) windows around the bias-corrected beat, so a grid 20+ ms off loses its agreement."""
    t = np.asarray(t) + bias
    a = _env_max(env, rate, t, 0.015)
    b = np.mean([_env_max(env, rate, t + f * p, 0.015) for f in (0.25, 0.5, 0.75)], axis=0)
    return a, b


def _window_sum(x: np.ndarray, half: int) -> np.ndarray:
    c = np.concatenate([[0.0], np.cumsum(x)])
    i = np.arange(len(x))
    return c[np.minimum(len(x), i + half + 1)] - c[np.maximum(0, i - half)]


def _window_mean(x: np.ndarray, half: int) -> np.ndarray:
    ones = _window_sum(np.ones(len(x)), half)
    return _window_sum(x, half) / ones


def _agreement(a: np.ndarray, b: np.ndarray, floor: float, half: int = FIT_HALF) -> np.ndarray:
    """Onset agreement in [-1, 1]: on-beat vs between-beat low-band onsets; ~0 with no evidence."""
    sa, sb = _window_sum(a, half), _window_sum(b, half)
    n = _window_sum(np.ones(len(a)), half)
    return (sa - sb) / (sa + sb + n * floor)


def _onset_peaks(env, rate, x, h_min: float, half: float = PEAK_WIN) -> np.ndarray:
    """Strongest local onset-envelope peak (>= h_min) within +-half of each time in x, at sub-frame
    precision (parabolic interpolation); NaN where there is none."""
    out = np.full(len(x), np.nan)
    h = int(round(half * rate))
    n = len(env)
    for i, xi in enumerate(np.asarray(x)):
        c = int(round(xi * rate))
        lo, hi = max(1, c - h), min(n - 1, c + h + 1)
        if hi <= lo:
            continue
        seg = env[lo:hi]
        f = lo + np.flatnonzero((seg >= env[lo - 1 : hi - 1]) & (seg >= env[lo + 1 : hi + 1])
                                & (seg > 0) & (seg >= h_min))
        if not len(f):
            continue
        f = int(f[np.argmax(env[f])])
        y0, y1, y2 = float(env[f - 1]), float(env[f]), float(env[f + 1])
        den = y0 - 2 * y1 + y2
        d = 0.5 * (y0 - y2) / den if den < 0 else 0.0
        out[i] = (f + float(np.clip(d, -0.5, 0.5))) / rate
    return out


def _env_bias(env, rate, t, mask) -> float:
    """Systematic offset of envelope peaks vs grid beats (from well-supported beats)."""
    x = t[mask][:: max(1, int(mask.sum() // 2000))]
    pk = _onset_peaks(env, rate, x, 0.0, half=0.04)
    offs = (pk - x)[~np.isnan(pk)]
    return float(np.clip(np.median(offs), -0.03, 0.03)) if len(offs) >= 16 else 0.0


def _peaks_in(env, rate, x: float, h_min: float, half: float = PEAK_WIN):
    """All local onset-envelope maxima >= h_min within +-half of x: (times sub-frame, heights)."""
    n = len(env)
    c = int(round(x * rate))
    h = int(round(half * rate))
    lo, hi = max(1, c - h), min(n - 1, c + h + 1)
    if hi <= lo:
        return np.zeros(0), np.zeros(0)
    seg = env[lo:hi]
    f = lo + np.flatnonzero((seg >= env[lo - 1 : hi - 1]) & (seg > env[lo + 1 : hi + 1])
                            & (seg > 0) & (seg >= h_min))
    ts = []
    for k in f:
        y0, y1, y2 = float(env[k - 1]), float(env[k]), float(env[k + 1])
        den = y0 - 2 * y1 + y2
        d = 0.5 * (y0 - y2) / den if den < 0 else 0.0
        ts.append((k + float(np.clip(d, -0.5, 0.5))) / rate)
    return np.array(ts), env[f].astype(float)


def _onset_window(t, tracked, env, rate, h_min) -> tuple[np.ndarray, np.ndarray]:
    """Where real (tracked, raw-backed) beats find their nearest significant onset peak:
    (offsets peak - beat, peak heights). The low-band envelope's peak timing depends on the sound
    (a kick peaks earlier than a slow bass note, and louder), so a made-up beat is compared with
    real beats whose peaks are of similar strength (see `_made_up_ok`)."""
    x = t[tracked][:: max(1, int(tracked.sum() // 2000))]
    offs, hs = [], []
    for xi in x:
        pt, ph = _peaks_in(env, rate, xi, h_min)
        if len(pt):
            k = int(np.argmin(np.abs(pt - xi)))
            offs.append(float(pt[k] - xi))
            hs.append(float(ph[k]))
    return np.array(offs), np.array(hs)


def _expected_offset(window, h: float) -> tuple[float, float]:
    """(centre, half-width) of where a real beat with an onset peak of height h has that peak:
    the 5-95% offset range of real beats with peaks within x1.5 of h (all real beats if fewer than
    16), plus 4 ms, half-width capped at SNAP_TOL, centre clamped to +-CENTRE_MAX -- and then
    narrowed so that whatever sound made the peak (any offset real beats show), the beat is at most
    ERR_MAX off. A negative half-width means no offset qualifies."""
    offs, hs = window
    if len(offs) < 16:
        return 0.0, SNAP_TOL / 2
    sel = np.abs(np.log(hs / h)) <= np.log(1.5)
    o = offs[sel] if sel.sum() >= 16 else offs
    lo, hi = np.percentile(o, [5, 95])
    # the centre is clamped: where real beats' nearest peak is often an off-beat hit (ghost kicks
    # everywhere), the learned offset drifts towards it and must not credit beats placed there
    centre = float(np.clip((lo + hi) / 2, -CENTRE_MAX, CENTRE_MAX))
    half = float(min(SNAP_TOL, (hi - lo) / 2 + 0.004))
    # error guarantee: a peak at offset x may come from any sound real beats show (5-95% of ALL
    # real beats' offsets, [lo_all, hi_all]), so the beat could be off by x - lo_all or hi_all - x;
    # keep only offsets where both stay <= ERR_MAX
    lo_all, hi_all = np.percentile(offs, [5, 95])
    w_lo = max(centre - half, hi_all - ERR_MAX)
    w_hi = min(centre + half, lo_all + ERR_MAX)
    if w_hi < w_lo:
        return 0.0, -1.0  # the envelope cannot place beats this precisely: nothing passes
    return (w_lo + w_hi) / 2, (w_hi - w_lo) / 2


def _made_up_ok(t, mask, env, rate, window, h_min) -> np.ndarray:
    """Per-beat test for beats the grid made up (never moved to fit): True only if ALL hold:
    (1) the nearest significant onset peak (>= h_min, within +-PEAK_WIN) sits, relative to the
        beat as placed, where real beats' peaks of similar strength sit (`_expected_offset`:
        centre +- half-width, half-width <= SNAP_TOL);
    (2) no competing peak >= COMPETE_FRAC of that peak's height elsewhere within +-COMPETE_BEATS beat (a ghost
        kick / bass stab / bodied clap there makes the beat ambiguous);
    (3) both intervals to the neighbouring beats are within +-ANCHOR_DEV of the anchor tempo (the
        median beat period of the tracked beats just before or just after the made-up stretch).
    No significant peak at all -> False. Nothing here moves a beat, so nothing confirms itself."""
    ok = np.zeros(len(t), dtype=bool)
    tracked = ~mask
    for i0, j0 in _segments(mask):
        before = [k for k in range(max(0, i0 - 9), i0) if tracked[k]]
        after = [k for k in range(j0, min(len(t), j0 + 9)) if tracked[k]]
        anchors = []
        if len(before) >= 3:
            anchors.append(float(np.median(np.diff(t[before]))))
        if len(after) >= 3:
            anchors.append(float(np.median(np.diff(t[after]))))
        if not anchors:
            continue
        cw = max(PEAK_WIN, COMPETE_BEATS * float(np.mean(anchors)))
        for i in range(i0, j0):
            pt, ph = _peaks_in(env, rate, t[i], h_min, half=cw)
            near = np.abs(pt - t[i]) <= PEAK_WIN
            if not near.any():
                continue  # B-2: no evidence -> not confident
            k = int(np.flatnonzero(near)[np.argmin(np.abs(pt[near] - t[i]))])
            centre, half = _expected_offset(window, float(ph[k]))
            if abs(pt[k] - t[i] - centre) > half:
                continue
            if ((np.abs(pt - pt[k]) > 0.015) & (ph >= COMPETE_FRAC * ph[k])).any():
                continue
            ivs = [t[i] - t[i - 1]] if i > 0 else []
            ivs += [t[i + 1] - t[i]] if i + 1 < len(t) else []
            if all(any(abs(v / a_ - 1) <= ANCHOR_DEV for a_ in anchors) for v in ivs):
                ok[i] = True
    return ok


# ---------------------------------------------------------------------------------- assembly


def _edge_period(ks, ts, fallback):
    """Period at a run edge from a wide (32-match) fit: a 16-beat one-sided fit is ~0.3% off
    under 20 ms quantisation, which drifts a long bridged gap by tens of ms."""
    return _linfit(ks.astype(float), ts)[0] if len(ks) >= MIN_RUN else fallback


def _drift_bound(k: int, n: int, pa: float, pb: float) -> float:
    """Worst-case timing error of beat k (0..n) of an n-beat bridge whose period is interpolated
    linearly from pa to pb: if the true tempo stepped instantly anywhere in the gap, the bridged beat
    can be off by up to k (n - k) / n * |pa - pb| (both ends are pinned, the middle is not)."""
    return k * (n - k) / n * abs(pa - pb) if n > 0 else 0.0


def _bridge(ta, pa, tb, pb):
    """Beats across a gap: (n beats, |n - round(n)|)."""
    n = (tb - ta) / ((pa + pb) / 2)
    return int(round(n)), abs(n - round(n))


def _consistent(nn: int, frac: float) -> bool:
    return nn >= 1 and frac <= 0.2


def _chain(sm) -> list[int]:
    """Choose the runs to keep: maximise matched beats minus DISC_PEN per phase discontinuity.
    Drops short runs that sit half a beat off between two runs that agree with each other
    (offbeat tracking, or the other deck during a transition)."""
    n = len(sm)
    score, back = np.zeros(n), np.full(n, -1)
    for j in range(n):
        best, arg = 0.0, -1
        for i in range(j):
            nn, frac = _bridge(sm[i]["t"][-1], sm[i]["p_end"], sm[j]["t"][0], sm[j]["p_start"])
            v = score[i] - (0.0 if _consistent(nn, frac) else DISC_PEN)
            if v > best:
                best, arg = v, i
        score[j], back[j] = sm[j]["n"] + best, arg
    j = int(np.argmax(score))
    out = []
    while j >= 0:
        out.append(j)
        j = int(back[j])
    return out[::-1]


def _assemble(runs):
    """Smoothed runs joined by bridged gaps -> (t, made-up marker, switch-cost scale,
    discontinuity flag, drift bound) per beat. The marker is NaN for beats with their own raw match
    and 0 for beats the grid made up (bridges, discontinuity fills, run indices the tracker missed).
    The drift bound is non-zero only for bridged beats (`_drift_bound`) and discontinuity fill
    beats (k |pa - pb| for the k-th beat extrapolated from its anchor)."""
    sm = []
    for ks, rt in runs:
        t, p, matched = _smooth_run(ks, rt)
        sm.append({"t": t, "p": p, "m": matched, "n": len(ks), "p_start": _edge_period(ks[:32], rt[:32], p[0]),
                   "p_end": _edge_period(ks[-32:], rt[-32:], p[-1])})
    ts, sup, sw, disc, drift = [], [], [], [], []
    prev = None
    for r in (sm[i] for i in _chain(sm)):
        t = r["t"]
        mk = np.where(r["m"], np.nan, 0.0)
        if prev is not None:
            ta, pa = prev["t"][-1], prev["p_end"]
            tb, pb = t[0], r["p_start"]
            d = tb - ta
            nn, frac = _bridge(ta, pa, tb, pb)
            if abs(pa / pb - 1) > JUNCTION_DEV:  # tempo kink: edge beats are extrapolated
                for q_ in range(1, min(2, len(sup)) + 1):
                    if np.isnan(sup[-q_]):
                        sup[-q_] = 0.0
                mk = mk.copy()
                mk[:2] = np.where(np.isnan(mk[:2]), 0.0, mk[:2])
            if _consistent(nn, frac):
                per = pa + (pb - pa) * (np.arange(nn) + 0.5) / nn
                per *= d / per.sum()
                fill = ta + np.cumsum(per)[:-1]
                drift.extend(_drift_bound(k, nn, pa, pb) for k in range(1, len(fill) + 1))
                ts.extend(fill), sup.extend([0.0] * len(fill))
                sw.extend([1.0] * len(fill)), disc.extend([False] * len(fill))
            else:  # beat count across the gap is ambiguous: a phase discontinuity
                k = np.arange(1, 64)
                fwd = ta + pa * k
                kf = k[fwd < ta + d / 2 - 0.25 * pa]
                bwd = tb - pb * k
                kb = k[bwd > ta + d / 2 + 0.25 * pb][::-1]
                fill = np.concatenate([ta + pa * kf, tb - pb * kb])
                ts.extend(fill), sup.extend([0.0] * len(fill)), sw.extend([0.1] * len(fill))
                # extrapolated k beats from its anchor: off by up to k |pa - pb| if the tempo
                # stepped to the other side's right after the anchor (the seam beat is tracked)
                drift.extend(np.concatenate([kf, kb]) * abs(pa - pb)), drift.append(0.0)
                disc[-1] = True  # the seam's neighbours are not safe cut points either
                disc.extend([True] * len(fill))
                if len(fill) == 0:
                    sw[-1] = 0.1
                ts.extend(t[:1]), sup.extend(mk[:1]), sw.extend([1.0]), disc.append(True)
                t, mk = t[1:], mk[1:]
        ts.extend(t), sup.extend(mk), sw.extend([1.0] * len(t))
        disc.extend([False] * len(t)), drift.extend([0.0] * len(t))
        prev = r
    return np.array(ts), np.array(sup), np.array(sw), np.array(disc, dtype=bool), np.array(drift)


def _tempo_periods(t: np.ndarray, disc: np.ndarray) -> np.ndarray:
    """Beat period per beat from a +-16 beat fit within each continuous stretch (never across a
    phase discontinuity, where the interval is not a beat)."""
    out = _periods(t).astype(float)
    cuts = [0] + [i for i in range(1, len(t)) if disc[i] != disc[i - 1] or disc[i]] + [len(t)]
    for lo, hi in zip(cuts[:-1], cuts[1:]):
        if hi - lo >= 4 and not disc[lo]:
            k = np.arange(lo, hi)
            _, out[lo:hi] = _smooth(k, t[lo:hi], k, half=16, edge=False)
    good = np.flatnonzero(~disc)
    if len(good):  # a seam interval is not a beat: report the nearest real tempo there
        bad = np.flatnonzero(disc)
        out[bad] = out[good[np.clip(np.searchsorted(good, bad), 0, len(good) - 1)]]
    return out


def _tempo_jump_guard(pers: list[np.ndarray], conf: np.ndarray) -> np.ndarray:
    """A tempo change larger than TEMPO_JUMP between confident stretches is not followed (see the
    module doc): every beat from one bar before the last confident beat at the old tempo (a run
    tends to carry matches past a step, which bends the smoothed fit of its last beats) to one bar
    past the first confident beat at the new tempo is capped below the threshold. The change is
    judged in BPM, symmetrically (max / min), not as a period ratio (140 -> 162 BPM is +15.7%, but
    the period only shrinks 13.6%). It is a jump if it is one in ANY of `pers` (per-beat period
    estimates: the local beat interval, which sees an instant step at once, and the reported +-16
    beat tempo fit, which smears it but is what downstream reads as the tempo). "The last confident
    beat at the old tempo" walks back over confident beats already more than ANCHOR_DEV off the old
    tempo in either estimate: the bent tail of the old run, and a first new-tempo beat whose
    smoothed period is only part-way there (under the jump on its own), which would otherwise
    become the anchor and leave the bent tail confident (seen 46 ms off at 0.82)."""
    conf = conf.copy()
    good = np.flatnonzero(conf >= CONF_THRESHOLD)
    refs, seen = [[] for _ in pers], []  # confident beats since the last reset

    def off_tempo(j, meds) -> bool:  # already more than ANCHOR_DEV from the old tempo
        return any(max(per[j], r) / min(per[j], r) - 1 > ANCHOR_DEV for per, r in zip(pers, meds))

    for k in good:
        meds = [float(np.median(ref[-16:])) for ref in refs] if refs[0] else []
        if len(refs[0]) >= 4 and any(max(per[k], r) / min(per[k], r) - 1 > TEMPO_JUMP for per, r in zip(pers, meds)):
            # the last confident beat still at the old tempo: walk back over beats already
            # bending towards the new one (a run's smoothed tail, a half-transitioned first beat
            # of the new run whose period alone is under the jump), which are capped too
            back = len(seen) - 1
            while back >= 0 and off_tempo(seen[back], meds):
                back -= 1
            lo = max(0, seen[back] - BEATS_PER_BAR) if back >= 0 else (seen[0] if seen else k)
            hi = min(len(conf), k + BEATS_PER_BAR + 1)
            conf[lo:hi] = np.minimum(conf[lo:hi], DISC_CONF)
            refs, seen = [[] for _ in pers], []
            continue
        for per, ref in zip(pers, refs):
            ref.append(per[k])
        seen.append(k)
    return conf


def _raw_support(t: np.ndarray, p: np.ndarray, b: np.ndarray, tol: float = 0.025) -> np.ndarray:
    if len(t) == 0:
        return np.zeros(0)
    idx = np.clip(np.searchsorted(b, t), 1, len(b) - 1)
    near = np.minimum(np.abs(b[idx] - t), np.abs(b[idx - 1] - t))
    return (near <= np.maximum(tol, 0.06 * p)).astype(float)


def _periods(t: np.ndarray) -> np.ndarray:
    if len(t) < 2:
        return np.full(len(t), 0.5)
    return np.gradient(t)


def _confidence(t, p, synth, b, env, rate, bias):
    """Per-beat confidence = 0.2 + 0.6 * raw support + 0.5 * onset agreement.

    Tracked beats use raw support over +-4 beats and onset agreement over +-8 beats. Beats the grid
    made up (`synth`: bridged gaps, discontinuity fills, unmatched run indices) use only their own evidence --
    their own raw beat (within SYNTH_RAW_TOL) and their own on/off-beat onset ratio -- never
    anything pooled from neighbours; `build_grid` further caps them unless `_made_up_ok` holds.
    """
    r = _raw_support(t, p, b)
    r[synth] = _raw_support(t[synth], np.zeros(int(synth.sum())), b, tol=SYNTH_RAW_TOL)
    r_loc = _window_mean(r, 4)
    a, bb = _onsets(env, rate, t, p, bias)
    base = a[(r_loc >= 0.75) & ~synth]
    floor = 0.1 * float(np.median(base if len(base) >= 16 else a)) + 1e-9
    o = _agreement(a, bb, floor)
    conf = np.clip(0.2 + 0.6 * r_loc + 0.5 * o, 0.0, 1.0)
    o1 = _agreement(a, bb, floor, half=0)
    conf[synth] = np.clip(0.2 + 0.6 * r[synth] + 0.5 * o1[synth], 0.0, 1.0)
    r_loc[synth] = r[synth]
    return conf, r_loc, a, bb, floor


def _segments(mask: np.ndarray) -> list[tuple[int, int]]:
    """Half-open [i, j) index ranges of consecutive True values."""
    out, i, n = [], 0, len(mask)
    while i < n:
        if not mask[i]:
            i += 1
            continue
        j = i
        while j < n and mask[j]:
            j += 1
        out.append((i, j))
        i = j
    return out


def _phase(t, conf, a, sw, d):
    """Viterbi bar phase (0..3) per beat from raw downbeat votes."""
    n = len(t)
    votes = np.zeros(n)
    if len(d):
        p = _periods(t)
        idx = np.clip(np.searchsorted(t, d), 0, n - 1)
        for x, i in zip(d, idx):
            j = i if i == 0 or abs(t[i] - x) < abs(t[i - 1] - x) else i - 1
            if abs(t[j] - x) <= max(0.035, 0.1 * p[j]):
                votes[j] += 1
    meda = float(np.median(a[conf >= CONF_THRESHOLD])) if (conf >= CONF_THRESHOLD).any() else 0.0
    accent = np.minimum(a / meda, 2.0) if meda > 0 else np.zeros(n)
    w = np.minimum(votes, 1) * (0.5 + accent) * (conf >= CONF_THRESHOLD)
    score = np.zeros(BEATS_PER_BAR)
    back = np.zeros((n, BEATS_PER_BAR), dtype=np.int64)
    k = np.arange(BEATS_PER_BAR)
    for i in range(n):
        cost = SWITCH_COST * sw[i]
        best = int(np.argmax(score))
        stay = score
        move = score[best] - cost
        # ties go to the switch: scores only tie across vote-free beats, and backtracking then
        # places the change right before the first vote of the new phase, not after the last
        # vote of the old one (which would invent a short bar and a wrong downbeat)
        back[i] = np.where(stay > move, k, best)
        score = np.maximum(stay, move) + np.where((i - k) % BEATS_PER_BAR == 0, w[i], 0.0)
    ph = np.zeros(n, dtype=np.int64)
    ph[-1] = int(np.argmax(score))
    for i in range(n - 1, 0, -1):
        ph[i - 1] = back[i, ph[i]]
    return ph, (votes > 0) & (conf >= CONF_THRESHOLD)


def _contested(t, p, bib, ph, voted) -> list[tuple[float, float]]:
    """Spans where the grid's bar phase is uncertain (see module doc, "contested"):
    (a) >= 4 consecutive raw downbeats agree with each other on a beat other than the grid's
        beat 1 (the grid kept the surrounding phase);
    (b) at a bar-phase change, the WHOLE vote-free stretch between the last raw downbeat of the
        old phase and the first one of the new phase (the change could be anywhere in it).
    A run of (a) breaks when two consecutive votes are more than CONTEST_MAX_BARS apart, so (a)
    never chains across a long vote-free stretch; (b) is not capped. Spans < 2 bars apart merge."""
    bar_s = BEATS_PER_BAR * float(np.median(p))
    cap = CONTEST_MAX_BARS * bar_s
    idx = np.flatnonzero(voted)
    spans, i = [], 0
    while i < len(idx):
        j = i
        while (j + 1 < len(idx) and bib[idx[j + 1]] == bib[idx[i]] != 1
               and t[idx[j + 1]] - t[idx[j]] <= cap):
            j += 1
        if bib[idx[i]] != 1 and j - i + 1 >= 4:
            spans.append((float(t[idx[i]]), float(t[idx[j]] + p[idx[j]])))
        i = j + 1
    for c in np.flatnonzero(np.diff(ph) != 0) + 1:  # beat c starts the new phase
        before = idx[idx < c]
        after = idx[idx >= c]
        end = float(t[after[0]]) if len(after) else float(t[c])
        start = float(t[before[-1]]) if len(before) else float(t[0])
        spans.append((start, end))
    return _merge(spans, 2 * bar_s)


def _spans(t, p, bad, lo, hi):
    spans = []
    i, n = 0, len(t)
    while i < n:
        if not bad[i]:
            i += 1
            continue
        j = i
        while j + 1 < n and bad[j + 1]:
            j += 1
        s, e = max(lo, t[i] - p[i] / 2), min(hi, t[j] + p[j] / 2)
        if spans and s - spans[-1][1] < 2 * BEATS_PER_BAR * p[i]:
            spans[-1] = (spans[-1][0], e)
        else:
            spans.append((s, e))
        i = j + 1
    return spans


def _confirm_made_up(t, made, synth, r_loc, a, env, rate) -> np.ndarray:
    """`_made_up_ok` with everything it learns taken from `env`: the significant-peak height
    (0.3 x the median on-beat onset `a` of raw-supported beats) and where real (tracked,
    raw-supported) beats find their nearest peak in this envelope."""
    sup_ok = (r_loc >= 0.75) & ~synth
    h_min = 0.3 * float(np.median(a[sup_ok] if sup_ok.sum() >= 16 else a))  # significant onset peak
    window = _onset_window(t, ~made & (r_loc >= 0.75), env, rate, h_min)
    return _made_up_ok(t, made, env, rate, window, h_min)


def _capped(conf, made, ok, drift) -> np.ndarray:
    """Made-up beats are capped unless confirmed (`ok`), and whenever their worst-case placement
    drift exceeds DRIFT_MAX: across a tempo step the bridge / extrapolation can put a beat half a
    beat off, onto an off-beat hit whose peak would otherwise vouch for it."""
    conf = np.where(made & ~ok, np.minimum(conf, DISC_CONF), conf)
    return np.where(drift > DRIFT_MAX, np.minimum(conf, DISC_CONF), conf)


def build_grid(raw: RawBeats, onset_env: np.ndarray, env_rate: int, music_span: tuple[float, float]) -> Grid:
    s0, s1 = float(music_span[0]), float(music_span[1])
    env = np.asarray(onset_env, dtype=np.float64)
    b = np.sort(np.asarray(raw.beats, dtype=float))
    b = b[(b >= s0 - 0.02) & (b <= s1)]
    d = np.sort(np.asarray(raw.downbeats, dtype=float))
    d = d[(d >= s0 - 0.02) & (d <= s1)]
    whole = [(s0, s1)] if s1 > s0 else []
    if len(b) < MIN_RUN:
        return Grid(unsure=whole)
    prior = _Prior(b, env, env_rate)
    runs = _select_runs(_track_runs(b, prior), prior)
    if not runs:
        return Grid(unsure=whole)
    t, sup, sw, disc, drift = _assemble(runs)
    p = _periods(t)
    bias = _env_bias(env, env_rate, t, _window_mean(_raw_support(t, p, b), 4) >= 0.75)

    # every made-up beat (bridged or discontinuity fill) is judged on its own, as placed by the
    # anchor-interpolated tempo: confident only if its own onset peak, uncontested, sits on it
    synth = ~np.isnan(sup)
    made = synth | disc
    conf_own, r_loc, a, bb, floor = _confidence(t, p, synth, b, env, env_rate, bias)
    ok = _confirm_made_up(t, made, synth, r_loc, a, env, env_rate)
    conf = _capped(conf_own, made, ok, drift)

    keep = (t >= s0 - 0.02) & (t <= s1)
    state = dict(t_all=t, p_all=p, synth_all=synth, made_all=made, drift_all=drift, conf_own_all=conf_own,
                 keep=keep, b=b, span=(s0, s1))
    t, p, conf, a, sw, disc = t[keep], p[keep], conf[keep], a[keep], sw[keep], disc[keep]
    if len(t) == 0:
        return Grid(unsure=whole)
    per = _tempo_periods(t, disc)
    conf = _tempo_jump_guard([p, per], conf)
    ph, voted = _phase(t, conf, a, sw, d)
    bib = (np.arange(len(t)) - ph) % BEATS_PER_BAR + 1
    contested = _contested(t, p, bib, ph, voted)
    return _finish(_State(**state, per=per, conf=conf, bib=bib), contested)


def _finish(st: _State, contested) -> Grid:
    """Unsure spans from the per-beat confidence, the span backstop, and the output Grid."""
    s0, s1 = st.span
    t, p, per, bib = st.t_all[st.keep], st.p_all[st.keep], st.per, st.bib
    conf = st.conf.copy()
    unsure = _spans(t, p, conf < CONF_THRESHOLD, s0, s1)
    bar_s = BEATS_PER_BAR * float(np.median(p))
    if t[0] - s0 > bar_s:
        unsure.insert(0, (s0, float(t[0] - p[0] / 2)))
    if s1 - t[-1] > bar_s:
        unsure.append((float(t[-1] + p[-1] / 2), s1))
    unsure = [(round(float(s), 3), round(float(e), 3)) for s, e in _merge(unsure, 2 * bar_s)]
    # contract backstop: no beat inside a final (merged) unsure span is reported as confident
    for s, e in unsure:
        inside = (t >= s) & (t <= e)
        conf[inside] = np.minimum(conf[inside], DISC_CONF)

    beats, tempo, bar = [], [], 0
    for i in range(len(t)):
        if bib[i] == 1:
            bar += 1
            tempo.append((round(float(t[i]), 4), round(60.0 / float(per[i]), 2)))
        beats.append(GridBeat(t=round(float(t[i]), 4), bar=bar, beat_in_bar=int(bib[i]),
                              confidence=round(float(conf[i]), 3)))

    g = Grid(beats=beats, tempo=tempo, unsure=unsure,
             contested=[(round(float(s), 3), round(float(e), 3)) for s, e in contested])
    g._state = st
    return g


def refine_grid(grid: Grid, raw: RawBeats, kick_env: np.ndarray, env_rate: int) -> Grid:
    """Re-judge the grid's made-up beats against a kick-onset envelope (the drums stem's low band,
    `kick_onset_envelope`), whose transients are far sharper than the master's low band.

    The SAME strict test as `build_grid` (`_made_up_ok`, never moving a beat): the nearest
    significant kick peak sits where real beats' kick peaks sit (learned from this envelope),
    within the ERR_MAX bound, with no competing peak and both intervals within ANCHOR_DEV of
    the anchor tempo; plus the drift cap and the >15% tempo-jump guard. A made-up beat that
    passes gets the better of its own-evidence confidence on either envelope. Nothing else
    changes: beat times, bar phase, tempo and contested spans are kept, a beat can only move
    from unsure to confident, and the unsure spans are recomputed (so they only shrink) with the
    same backstop. `grid` must come from `build_grid` in this process (it carries the per-beat
    working state); `raw` is the RawBeats it was built from."""
    st = grid._state
    if not grid.beats:
        return grid
    if st is None:
        raise ValueError("refine_grid needs a grid returned by build_grid in this process")
    s0, s1 = st.span
    b = np.sort(np.asarray(raw.beats, dtype=float))
    b = b[(b >= s0 - 0.02) & (b <= s1)]
    if len(b) != len(st.b) or not np.allclose(b, st.b):
        raise ValueError("refine_grid: raw beats differ from the ones the grid was built from")
    env = np.asarray(kick_env, dtype=np.float64)
    t, p, synth, made = st.t_all, st.p_all, st.synth_all, st.made_all
    bias = _env_bias(env, env_rate, t, _window_mean(_raw_support(t, p, b), 4) >= 0.75)
    conf_k, r_loc, a, _, _ = _confidence(t, p, synth, b, env, env_rate, bias)
    ok = _confirm_made_up(t, made, synth, r_loc, a, env, env_rate)
    lifted = _capped(np.maximum(st.conf_own_all, conf_k), made, ok, st.drift_all)
    cand = (made & ok)[st.keep]
    new = np.where(cand, np.maximum(st.conf, lifted[st.keep]), st.conf)
    guarded = _tempo_jump_guard([p[st.keep], st.per], new)
    # only lifted beats take new values: nothing confident before can become unsure here
    conf = np.where(cand & (guarded >= CONF_THRESHOLD), guarded, st.conf)
    out = _State(**{**st.__dict__, "conf": conf})
    return _finish(out, grid.contested)


FOLD_PH = np.arange(-0.25, 0.25, 0.005)  # 8th-note phases (beats) of the corroboration folds


def _kick_offsets(t: np.ndarray, p: np.ndarray, env: np.ndarray, rate: int) -> np.ndarray:
    """Per beat: offset (s) of the nearest significant kick peak within +-ALIGN_MAX_BEATS of a beat
    (NaN if none). A peak is a maximum over +-ALIGN_PEAK_SEP (a sub-bass kick's energy ripples
    every few ms on a fine envelope; those wiggles on its rising edge are not onsets), at sub-frame
    precision; significant: >= ALIGN_PEAK_FRAC x the median per-beat strongest peak."""
    off = np.full(len(t), np.nan)
    h = max(1, int(round(ALIGN_PEAK_SEP * rate)))
    if len(env) < 3:
        return off
    f = np.flatnonzero((env == maximum_filter1d(env, 2 * h + 1, mode="constant")) & (env > 0))
    f = f[(f > 0) & (f < len(env) - 1)]
    if len(f) > 1:  # a flat top: keep its first frame
        f = f[np.concatenate([[True], np.diff(f) > h])]
    y0, y1, y2 = env[f - 1], env[f], env[f + 1]
    den = y0 - 2 * y1 + y2
    d = np.where(den < 0, 0.5 * (y0 - y2) / np.where(den < 0, den, -1.0), 0.0)
    pt, ph = (f + np.clip(d, -0.5, 0.5)) / rate, env[f]
    lo = np.searchsorted(pt, t - ALIGN_MAX_BEATS * p)
    hi = np.searchsorted(pt, t + ALIGN_MAX_BEATS * p, side="right")
    tops = np.array([ph[a:b].max() for a, b in zip(lo, hi) if b > a])
    if len(tops) < ALIGN_WIN:
        return off
    h_min = ALIGN_PEAK_FRAC * float(np.median(tops))
    for i, (a, b) in enumerate(zip(lo, hi)):
        sel = np.flatnonzero(ph[a:b] >= h_min)
        if len(sel):
            dd = pt[a + sel] - t[i]
            off[i] = dd[int(np.argmin(np.abs(dd)))]
    return off


def _kick_stretches(o: np.ndarray, p: np.ndarray) -> list[tuple[int, int, int, int, float]]:
    """Stretches of >= ALIGN_WIN beats (2 bars) whose kick sits consistently off the grid: every
    ALIGN_WIN-beat window in them has >= ALIGN_MIN_PEAKS significant kick peaks with offset IQR <
    ALIGN_IQR and |median| in [ALIGN_MIN, ALIGN_SHIFT_MAX beat]. Overlapping windows with medians
    within ALIGN_IQR of each other chain into one group [i0, j0) (never overlapping the previous
    one, so no beat is moved twice); its core [i, j) is trimmed to the beats whose own offset agrees
    with the group's median (a window reaches a beat or two past a shift; the offset may glide).
    -> (i0, j0, i, j, median offset of the core); a core under ALIGN_WIN beats has i == j."""
    groups: list[list] = []
    for s in range(len(o) - ALIGN_WIN + 1):
        v = o[s : s + ALIGN_WIN]
        v = v[~np.isnan(v)]
        if len(v) < ALIGN_MIN_PEAKS:
            continue
        q1, med, q3 = np.percentile(v, [25, 50, 75])
        top = ALIGN_SHIFT_MAX * float(np.median(p[s : s + ALIGN_WIN]))
        if not (q3 - q1 < ALIGN_IQR and ALIGN_MIN <= abs(med) <= top):
            continue
        if groups and s <= groups[-1][1] and abs(med - groups[-1][2]) < ALIGN_IQR:
            groups[-1][1], groups[-1][2] = s + ALIGN_WIN, med
        else:
            groups.append([max(s, groups[-1][1]) if groups else s, s + ALIGN_WIN, med])
    out = []
    for i0, j0, _ in groups:
        v = o[i0:j0]
        m = float(np.nanmedian(v))
        idx = np.flatnonzero(~np.isnan(v) & (np.abs(v - m) <= ALIGN_IQR))
        i, j = (i0 + int(idx[0]), i0 + int(idx[-1]) + 1) if len(idx) else (i0, i0)
        if j - i < ALIGN_WIN:
            out.append((i0, j0, i0, i0, m))
        else:
            out.append((i0, j0, i, j, float(np.nanmedian(o[i:j]))))
    return out


def _fold(env: np.ndarray, rate: int, t: np.ndarray, p: np.ndarray) -> np.ndarray:
    """Mean of `env` over one 8th note (phases FOLD_PH) around each beat in t (periods p) and around
    the 8th after it: hits on the 8th-note grid (on-beat claps, closed and open off-beat hats) all
    land on one peak, so a strong off-beat hat cannot hide where the beat is."""
    x = (t[:, None, None] + (FOLD_PH[None, None, :] + np.array([0.0, 0.5])[None, :, None]) * p[:, None, None]) * rate
    return np.interp(x.ravel(), np.arange(len(env)), env).reshape(x.shape).mean(axis=(0, 1))


def _fold_peak(fold: np.ndarray, per: float, contrast: float = FOLD_CONTRAST) -> float | None:
    """Offset (s, within +-1/4 beat) of a fold's strongest point, or None when the fold is too
    flat to say anything (peak < `contrast` x its median)."""
    k = int(np.argmax(fold))
    if not fold[k] > 0 or fold[k] < contrast * float(np.median(fold)):
        return None
    return float(FOLD_PH[k]) * per


def _wrap8(d: float, per: float) -> float:
    """d (s) wrapped to the nearest 8th-note multiple: [-per/4, per/4)."""
    return (d + per / 4) % (per / 2) - per / 4


def align_grid(grid: Grid, kick_env: np.ndarray, env_rate: int, band_envs: dict[str, np.ndarray]) -> Grid:
    """Stretch-level kick alignment guard (ruling R11), after `build_grid` / `refine_grid`.

    Where beat_this -- and so the grid's confident beats -- sits consistently off the real drum
    hits for a while (seen on real masters: 50-65 ms, ~0.14 beat), the grid would be
    confident-and-wrong. Per beat, the offset of the nearest significant kick peak
    (`kick_env`, normally `kick_onset_envelope(drums, ALIGN_RATE)`) is measured, minus the
    set-wide envelope bias (median offset of confident beats within 20 ms). Stretches of >= 2 bars
    with a consistent offset (`_kick_stretches`) are checked against the master: the 8th-note
    folds (`_fold`) of the "hats" and "mids" onset functions (`band_envs`, `band_onset_envelopes`,
    all envelopes at `env_rate`) over the stretch must both peak within ALIGN_CORROB of the same
    shift, modulo an 8th note, measured from where that band's fold peaks on the clean beats of the
    same continuous stretch (each band's own timing bias, which varies from track to track: about
    -30..+5 ms on the real masters). No such reference within ALIGN_REF_MAX: not corroborated. Corroborated: every beat of the stretch moves by the stretch's median offset (one value
    for the stretch, never per-beat snapping, ruling R6); confidences, bars and tempo stay, the
    tempo entries keep following their downbeats, and the stretch is recorded in `Grid.shifted`.
    Not corroborated (the kick alone disagrees: a different kick pattern, a second deck): the
    stretch is capped below CONF_THRESHOLD. What one shift cannot fix is capped too: the beats a
    corroborated group was trimmed off (unless their own kick is within 20 ms of the grid), shifted
    beats whose own kick is > 20 ms from the shift (the offset glides), and the run of beats just
    outside a group whose own kick is still > 20 ms off on the same side (a ramp into it, or a
    glide past ALIGN_SHIFT_MAX). The applied shift makes one beat interval at each end of a
    shifted stretch longer / shorter by the shift (up to ALIGN_SHIFT_MAX beat): read the tempo from
    `tempo`, not from single beat intervals.
    Unsure spans are extended accordingly (same half-beat padding, 2-bar merging and backstop as
    `build_grid`); nothing becomes more confident. A pure function of the stored Grid fields (works
    on a grid reloaded from JSON); the result carries no `build_grid` working state."""
    out = Grid.model_validate(grid.model_dump())
    if len(grid.beats) < ALIGN_WIN:
        return out
    rate = env_rate
    t = np.array([b.t for b in grid.beats], dtype=float)
    conf = np.array([b.confidence for b in grid.beats], dtype=float)
    p = _periods(t)
    off = _kick_offsets(t, p, np.asarray(kick_env, dtype=np.float64), rate)
    clean = (conf >= CONF_THRESHOLD) & (np.abs(np.nan_to_num(off, nan=1.0)) <= 0.020)
    bias = float(np.clip(np.median(off[clean]), -0.015, 0.015)) if clean.sum() >= 16 else 0.0
    o = off - bias
    groups = _kick_stretches(o, p)
    if not groups:
        return out

    inside = np.zeros(len(t), dtype=bool)
    for i0, j0, _, _, _ in groups:
        inside[i0:j0] = True
    clean &= ~inside
    envs = {name: np.asarray(band_envs[name], dtype=np.float64) for name in ("hats", "mids") if name in band_envs}
    iv = np.diff(t)
    # a break between beats k and k + 1: the interval jumps (tempo step, phase seam, gap)
    brk = np.zeros(max(0, len(t) - 1), dtype=bool)
    if len(iv) > 1:
        r = np.abs(iv[1:] / iv[:-1] - 1) > JUNCTION_DEV
        brk[1:] |= r
        brk[:-1] |= r

    def ref_peak(env: np.ndarray, i0: int, j0: int) -> float | None:
        """The band's own timing bias: where its fold peaks on the clean beats (confident, kick on
        the grid) of the same continuous stretch as [i0, j0) -- walking out from it, up to
        ALIGN_REF_BEATS each side, stopping at an unsure beat, another group or an interval
        break. Fails closed: fewer than 16 such beats, no clear peak, or a bias over
        ALIGN_REF_MAX (it may come from the previous track of a seamless mix, or the bands of this
        track sit that far off its kick, so a kick-only move of about that much would look
        corroborated) -> None, and the stretch is not corroborated."""
        sel = []
        for ks, step in ((range(i0 - 1, -1, -1), 1), (range(j0, len(t)), -1)):
            for n, k in enumerate(ks):
                nb = k + step  # the neighbour towards the group
                if n >= ALIGN_REF_BEATS or conf[k] < CONF_THRESHOLD or inside[k] or brk[min(k, nb)]:
                    break
                if clean[k]:
                    sel.append(k)
        if len(sel) < 16:
            return None
        sel = np.array(sorted(sel))
        pk = _fold_peak(_fold(env, rate, t[sel], p[sel]), float(np.median(p[sel])), FOLD_REF_CONTRAST)
        return pk if pk is not None and abs(pk) <= ALIGN_REF_MAX else None

    new_t, new_c = t.copy(), conf.copy()
    shifted = list(grid.shifted)
    for i0, j0, i, j, m in groups:
        ok = j > i
        if ok:
            per = float(np.median(p[i:j]))
            for name in ("hats", "mids"):
                if name not in envs:
                    ok = False
                    break
                pk = _fold_peak(_fold(envs[name], rate, t[i:j], p[i:j]), per)
                ref = ref_peak(envs[name], i0, j0)
                ok = ok and pk is not None and ref is not None and abs(_wrap8(pk - ref - m, per)) <= ALIGN_CORROB
        if ok:
            new_t[i:j] = t[i:j] + m
            shifted.append((round(float(new_t[i]), 4), round(float(new_t[j - 1]), 4), round(m * 1e3, 1)))
            # what one shift cannot fix stays below the threshold: the group's trimmed ends (unless
            # their own kick is on the grid) and shifted beats whose own kick is > 20 ms from the
            # shift (the offset glides inside the stretch)
            for k in [*range(i0, i), *range(j, j0)]:
                if np.isnan(o[k]) or abs(o[k]) > 0.020:
                    new_c[k] = min(new_c[k], DISC_CONF)
            far = np.flatnonzero(~np.isnan(o[i:j]) & (np.abs(o[i:j] - m) > 0.020)) + i
            new_c[far] = np.minimum(new_c[far], DISC_CONF)
        else:
            new_c[i0:j0] = np.minimum(new_c[i0:j0], DISC_CONF)
        for ks in (range(i0 - 1, -1, -1), range(j0, len(t))):
            for k in ks:  # a ramp into / glide out of the group: beats still > 20 ms off, same side
                if inside[k] or np.isnan(o[k]) or abs(o[k]) <= 0.020 or np.sign(o[k]) != np.sign(m):
                    break
                new_c[k] = min(new_c[k], DISC_CONF)

    capped = new_c < conf
    unsure = list(grid.unsure)
    if capped.any():
        pn = _periods(new_t)
        lo = min([float(new_t[0])] + [s for s, _ in unsure])
        hi = max([float(new_t[-1])] + [e for _, e in unsure])
        bar_s = BEATS_PER_BAR * float(np.median(pn))
        unsure = [(round(float(s), 3), round(float(e), 3))
                  for s, e in _merge(unsure + _spans(new_t, pn, capped, lo, hi), 2 * bar_s)]
    for s, e in unsure:  # contract backstop, as in `_finish`
        sel = (new_t >= s) & (new_t <= e)
        new_c[sel] = np.minimum(new_c[sel], DISC_CONF)

    moved = {b.t: round(float(x), 4) for b, x in zip(grid.beats, new_t)}
    out.beats = [GridBeat(t=round(float(x), 4), bar=b.bar, beat_in_bar=b.beat_in_bar, confidence=round(float(c), 3))
                 for b, x, c in zip(grid.beats, new_t, new_c)]
    out.tempo = [(moved.get(x, x), bpm) for x, bpm in grid.tempo]
    out.unsure = unsure
    out.shifted = shifted
    return out


def _merge(spans, gap):
    out = []
    for s, e in sorted(spans):
        if out and s - out[-1][1] < gap:
            out[-1] = (out[-1][0], max(out[-1][1], e))
        else:
            out.append((s, e))
    return out


# ---------------------------------------------------------------------------------- stats


def grid_stats(grid: Grid, raw: RawBeats) -> dict:
    """Summary numbers for reports / UI: downbeat agreement, unsure share, tempo range."""
    spans = {"unsure_seconds": round(sum(e - s for s, e in grid.unsure), 2),
             "contested_seconds": round(sum(e - s for s, e in grid.contested), 2)}
    if not grid.beats:
        return {"n_beats": 0, "n_bars": 0, "downbeat_agreement": None, "downbeat_agreement_all": None,
                "pct_unsure": 100.0, "tempo_min": None, "tempo_max": None, "tempo_median": None,
                "beat_support": None, "phase_changes": [], **spans}
    t = np.array([x.t for x in grid.beats])
    conf = np.array([x.confidence for x in grid.beats])
    bib = np.array([x.beat_in_bar for x in grid.beats])
    p = _periods(t)
    ok = conf >= CONF_THRESHOLD
    d = np.asarray(raw.downbeats, dtype=float)
    d = d[(d >= t[0] - 0.05) & (d <= t[-1] + 0.05)]
    agree_c = n_c = agree_a = n_a = 0
    for x in d:
        j = int(np.argmin(np.abs(t - x)))
        if abs(t[j] - x) > max(0.035, 0.1 * p[j]):
            continue
        n_a += 1
        agree_a += bib[j] == 1
        if ok[j]:
            n_c += 1
            agree_c += bib[j] == 1
    rb = np.sort(np.asarray(raw.beats, dtype=float))
    support = _raw_support(t, p, rb) if len(rb) >= 2 else np.zeros(len(t))
    downs = np.flatnonzero(bib == 1)
    changes = [round(float(t[j]), 2) for i, j in zip(downs[:-1], downs[1:]) if j - i != BEATS_PER_BAR]
    conf_at = dict(zip(t.tolist(), conf.tolist()))
    bpm = np.array([x[1] for x in grid.tempo if conf_at.get(x[0], 0.0) >= CONF_THRESHOLD])
    tempo = {"tempo_min": None, "tempo_max": None, "tempo_median": None}
    if len(bpm):  # over confident downbeats only
        tempo = {"tempo_min": round(float(bpm.min()), 2), "tempo_max": round(float(bpm.max()), 2),
                 "tempo_median": round(float(np.median(bpm)), 2)}
    return {
        "n_beats": len(t),
        "n_bars": int(len(downs)),
        "downbeat_agreement": round(agree_c / n_c, 4) if n_c else None,
        "downbeat_agreement_all": round(agree_a / n_a, 4) if n_a else None,
        "pct_unsure": round(100.0 * float((~ok).mean()), 2),
        **tempo,
        "beat_support": round(float(support[ok].mean()), 4) if ok.any() else None,
        "phase_changes": changes,
        **spans,
    }
