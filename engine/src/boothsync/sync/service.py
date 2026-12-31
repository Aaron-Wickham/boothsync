"""Sync service: align one recording to the master audio, plus the mapping helpers.

Mapping (project-wide): master_t = off + rec_t * (1 + drift_ppm * 1e-6) with
off = offset_s + nudge_s; inverse rec_t = (master_t - off) / (1 + drift_ppm * 1e-6).
"""

from __future__ import annotations

import math
import threading
from collections import defaultdict
from collections.abc import Callable
from fractions import Fraction
from pathlib import Path

import numpy as np

from boothsync.jobs.queue import ProgressFn, cancel_check
from boothsync.late import late
from boothsync.project.models import SYNC_VERSION, Fps, Project, ReasonCode, Recording, SyncReason, SyncResult, SyncWindow, standard_fps
from boothsync.sync.review import fmt_mss
from boothsync.sync.arrival import clip_arrival, one_arrival
from boothsync.sync.audio import cancel_with, load_audio
from boothsync.sync.correlate import PEAK_EXCLUDE_S, clip_offset, coarse_offset, fine_offset
from boothsync.sync.drift import fit_drift

fftconvolve = late("scipy.signal", "fftconvolve")

SYNC_SR = 16000
WINDOW_S = 8.0
WINDOW_STEP_S = 30.0
SEED_SEARCH_S = 0.3  # until the running fit has locked on
LOCKED_SEARCH_S = 0.05  # once predicting from the fit
LOCK_MIN_WINDOWS = 3
LOCK_MIN_SCORE = 0.3
REFIT_EVERY = 5
CLIP_S = 70.0  # shorter: too few check points to compare, so the clip is matched whole (`_sync_clip`)
CLIP_MIN_RATIO = 1.2  # the music must explain a clip this much better there than anywhere else (an exact repeat: 1.0 to 1.1)
STEADY_PASSES = 2  # windows measured again with the drift taken out
PEAK_RATIO_CAP = 1e6
MIN_CONFIDENCE = 0.6
MIN_PEAK_RATIO = 2.0
SMEAR_MIN_AGREE = 0.8  # this share of check points agreeing: a smeared whole-recording match is no warning
MIN_INLIER_WINDOWS = 5  # check points that must agree; all of them in a recording with room for only 3 or 4
UNHEARD_CONFIDENCE = 0.3  # fewer than LOCK_MIN_WINDOWS good check points agree, no surer than this together ...
UNHEARD_RATIO = 1.3  # ... and the best place is hardly better than the next: the music isn't in the recording,
ONE_LINE_MIN, ONE_LINE_SHARE, ONE_LINE_PPM = 3, 0.5, 400.0  # unless the check points still fall on one line a clock could make
TONE_WINDOW_S, TONE_SLIP_S = 2.0, 0.005
TONE_AWAY_S = (0.77, 1.31, 3.37)
TONE_ALIKE = 0.98
SILENT_DBFS = -60.0  # loudest second below this: a muted or dead mic, nothing to match

# -- mapping ---------------------------------------------------------------


def _effective(sync: SyncResult) -> tuple[float, float]:
    return sync.offset_s + sync.nudge_s, 1.0 + sync.drift_ppm * 1e-6


def to_master(sync: SyncResult, rec_t: float) -> float:
    off, k = _effective(sync)
    return off + rec_t * k


def to_recording(sync: SyncResult, master_t: float) -> float:
    off, k = _effective(sync)
    return (master_t - off) / k


def apply_nudge(sync: SyncResult, delta_s: float) -> SyncResult:
    return sync.model_copy(
        update={"nudge_s": sync.nudge_s + delta_s, "decision_rev": sync.decision_rev + 1, "pre_accept": None}
    )


def set_manual_offset(offset_s: float, prev_rev: int = 0) -> SyncResult:
    return SyncResult(
        offset_s=offset_s, drift_ppm=0.0, confidence=1.0, status="manual", decision_rev=prev_rev + 1
    )


def default_project_fps(project: Project) -> Fps:
    """Most common frame rate across all recordings, weighted by duration; ties go higher.
    Always a standard rate (models.standard_fps): footage at any other rate has no say."""
    weight: dict[Fraction, float] = defaultdict(float)
    fps_of: dict[Fraction, Fps] = {}
    for cam in project.cameras:
        for rec in (r for r in cam.recordings if r.angle_of is None):
            for m in rec.media:
                fps = standard_fps(m.fps) if m.fps is not None else None
                if fps is None:  # no rate, or none an edit can be built at (variable rate, a tick rate)
                    continue
                key = Fraction(fps.num, fps.den)
                weight[key] += m.duration_s
                fps_of.setdefault(key, fps)
    if not weight:
        return Fps(num=30, den=1)
    best = max(weight, key=lambda k: (round(weight[k], 6), k))
    return fps_of[best]


# -- master cache ----------------------------------------------------------

_cache_lock = threading.Lock()
_cache: tuple[tuple[str, int, int], np.ndarray] | None = None


def clear_master_cache() -> None:
    global _cache
    with _cache_lock:
        _cache = None


# where each step of a sync starts on its bar, by the time each takes (measured on 45-min cameras): the app works
# out the time left from it. First the music, the recording's sound, then the match (sync_arrays), which has steps of its own
LOAD_FROM, MATCH_FROM = 0.1, 0.58
COARSE, CHECK_FROM = 0.08, 0.27
STEADY_SHARE = 0.8  # of the check: measuring again; the rest is the first arrival


def _load_master(path: Path, sr: int) -> np.ndarray:
    """Master audio, cached in-process by (path, mtime, sr); at most one master is held.
    Decoded as the file is (no timeline handling: sample 0 is the master's start, as the music
    analysis reads it). Released by `clear_master_cache` once no sync or place job is left."""
    global _cache
    key = (str(Path(path).resolve()), Path(path).stat().st_mtime_ns, sr)
    with _cache_lock:
        if _cache is not None and _cache[0] == key:
            return _cache[1]
        _cache = None  # drop the old master before decoding the new one
        audio = load_audio([Path(path)], sr, timeline=False)
        _cache = (key, audio)
        return audio


# -- sync ------------------------------------------------------------------


def _finite(x: float, default: float = 0.0) -> float:
    """Finite float for JSON: nan -> default, +/-inf -> +/-PEAK_RATIO_CAP."""
    x = float(x)
    if math.isnan(x):
        return default
    return max(-PEAK_RATIO_CAP, min(PEAK_RATIO_CAP, x))


def _silent(audio: np.ndarray, sr: int) -> bool:
    """True when not even the loudest second reaches SILENT_DBFS (or there is no audio)."""
    block = max(1, sr)
    chunk = block * 60  # a minute at a time: no full-length float64 copy of a long master
    loudest = 0.0
    for i in range(0, len(audio), chunk):
        x = np.nan_to_num(audio[i : i + chunk].astype(np.float64), nan=0.0, posinf=0.0, neginf=0.0)
        n = len(x) // block * block
        blocks = x[:n].reshape(-1, block) if n else x[None, :]
        loudest = max(loudest, float(np.sqrt(np.mean(blocks * blocks, axis=1)).max()))
    return loudest < 10 ** (SILENT_DBFS / 20)


def _one_tone(x: np.ndarray, sr: int) -> bool:
    """True when the sound is one steady tone: the same wherever it is laid on itself, so any place fits as well as
    any other. Tried at three distances no beat has in common, at five spots of it."""
    win, slip = int(TONE_WINDOW_S * sr), int(TONE_SLIP_S * sr)
    room = len(x) - win - 2 * slip - int(max(TONE_AWAY_S) * sr)
    if room <= 0:
        return False
    for at in np.linspace(slip, room, 5).astype(int):
        a = np.nan_to_num(x[at : at + win].astype(np.float64))
        for away in TONE_AWAY_S:
            lo = at + int(away * sr) - slip
            b = np.nan_to_num(x[lo : lo + win + 2 * slip].astype(np.float64))
            fit = fftconvolve(b, a[::-1], "valid") / np.sqrt(np.maximum(_running(b * b, win) * float(a @ a), 1e-20))
            if fit.max() < TONE_ALIKE:
                return False
    return True


def _running(x: np.ndarray, n: int) -> np.ndarray:
    """The sum of each `n` values in a row."""
    total = np.concatenate([[0.0], np.cumsum(x)])
    return total[n:] - total[:-n]


def _no_usable_audio(detail: str) -> SyncResult:
    """manual_required with the reason the row and inspector show (as for no audio track)."""
    return _not_placed("no_audio", "No usable audio", detail)


def _not_placed(code: ReasonCode, short: str, detail: str) -> SyncResult:
    return SyncResult(
        offset_s=0.0,
        drift_ppm=0.0,
        confidence=0.0,
        status="manual_required",
        reasons=[SyncReason(code=code, short=short, detail=detail, level="warn")],
    )


def steady_windows(master: np.ndarray, rec: np.ndarray, sr: int, windows: list[tuple[float, float, float]], fps: float,
                   on_progress: Callable[[float], None]) -> list[tuple[float, float, float]]:
    """Check points already close to one line, measured again with the drift taken out and then put on the first
    arrival (boothsync.sync.arrival). As they were when too few agree on a line."""
    for k in range(STEADY_PASSES):
        a, d_ppm, _, inl = fit_drift(windows, fps)
        if sum(inl) < LOCK_MIN_WINDOWS:
            break
        d = d_ppm * 1e-6
        again = []
        for i, (t, _, _) in enumerate(windows):
            on_progress(STEADY_SHARE * (k + i / len(windows)) / STEADY_PASSES)  # a cancel is heard here too
            again.append((t, *fine_offset(master, rec, sr, t, a + t * d, WINDOW_S, LOCKED_SEARCH_S, drift=d)))
        windows = again
    # each check point has picked its strongest sound, and in a room that is not always the same one
    on_progress(STEADY_SHARE)
    a, d_ppm, _, inl = fit_drift(windows, fps)
    if sum(inl) >= LOCK_MIN_WINDOWS:
        windows = one_arrival(master, rec, sr, windows, a, d_ppm * 1e-6, WINDOW_S, LOCKED_SEARCH_S, LOCK_MIN_SCORE)
    return windows


def points_needed(rec_len: float) -> int:
    """How many check points must agree in a recording this long: MIN_INLIER_WINDOWS, or all it has room for, but
    never under LOCK_MIN_WINDOWS (one or two can't vouch for each other, so a clip that short is always looked at)."""
    room = math.floor((rec_len - WINDOW_S) / WINDOW_STEP_S + 1e-9) + 1
    return max(LOCK_MIN_WINDOWS, min(MIN_INLIER_WINDOWS, room))


def _sync_clip(master: np.ndarray, rec: np.ndarray, sr: int, on_progress: ProgressFn) -> SyncResult:
    """A clip under CLIP_S: its place by its whole sound, on the first arrival in it. When the music isn't heard in it
    (it is silent then, or the crowd drowns it) no place is made up: the clip waits to be lined up, or for its
    camera's clock to place it."""
    at, ratio, heard = clip_offset(master, rec, sr)
    on_progress(0.7, "checking the match")
    if not heard:
        return _not_placed("music_not_heard", "Music not heard in this clip",
                           "The music is too quiet or too short in this clip to find its place. Line it up by hand.")
    direct = clip_arrival(master, rec, sr, at)
    if direct is None:
        direct = (at, 0.0)  # its place is sure, which of the sounds there came first is not
    offset, drift = direct
    rec_len = len(rec) / sr
    win = min(WINDOW_S, rec_len)
    windows, heard = [], []
    for t in np.arange(win / 2, rec_len - win / 2 + 1e-6, WINDOW_STEP_S):
        line = offset + float(t) * drift
        off, score = fine_offset(master, rec, sr, float(t), line, win, LOCKED_SEARCH_S)
        heard.append(score > 0)
        windows.append((float(t), line if score > 0 else off, score))
    confidence = sum(heard) / len(windows) * float(np.median([w[2] for w in windows if w[2] > 0] or [0.0]))
    on_progress(1.0, "done")
    return _result(offset, drift * 1e6, confidence, windows, heard, ratio if ratio < CLIP_MIN_RATIO else None, rec_len)


def sync_arrays(
    master: np.ndarray, rec: np.ndarray, sr: int, fps: float, on_progress: ProgressFn
) -> SyncResult:
    """Coarse + fine sync of decoded `rec` against `master` (mono, `sr`).

    Once the drift is known, every window is measured again with it taken out: a camera's or a recorder's
    clock 70 ppm off smears a window enough for an echo a few ms away to pass for the direct sound. Then all of
    them are put on the same sound, the first to reach the mic (boothsync.sync.arrival).

    Silent audio on either side has nothing to match: any offset found would be made up, so
    the result is manual_required rather than a guess the user could accept."""
    if _silent(rec, sr):
        return _no_usable_audio(
            "This recording's audio is silent, so it can't be matched to the music. "
            "Line it up by hand."
        )
    if _silent(master, sr):
        return _no_usable_audio(
            "The music is silent, so nothing can be matched to it. "
            "Check the music, or line this up by hand."
        )
    if _one_tone(rec, sr):
        return _not_placed("music_not_heard", "Only a steady tone", "This recording is one steady tone, so its place in the music can't be told. Line it up by hand.")
    on_progress(0.0, "coarse alignment")
    if len(rec) / sr < CLIP_S:
        return _sync_clip(master, rec, sr, on_progress)
    coarse, peak_ratio = coarse_offset(master, rec, sr)
    coarse = _finite(coarse)
    peak_ratio = _finite(peak_ratio, 1.0)

    rec_len, master_len = len(rec) / sr, len(master) / sr
    schedule: list[float] = []
    t = WINDOW_S / 2
    while t + WINDOW_S / 2 <= rec_len:
        lo = coarse + t - WINDOW_S / 2 - SEED_SEARCH_S
        hi = coarse + t + WINDOW_S / 2 + SEED_SEARCH_S
        if lo >= 0 and hi <= master_len:
            schedule.append(t)
        t += WINDOW_STEP_S

    # Predict each window from a running fit: seeded with the coarse offset (drift 0)
    # and a wide search, then from the fitted line with a narrow one once >= 3
    # confident windows agree, so ppm-level drift never leaves the search range.
    windows: list[tuple[float, float, float]] = []
    fit: tuple[float, float] | None = None  # (offset_at_0, drift as a ratio)
    seeded = 0  # windows measured around the coarse offset, before the fit locked
    for i, rec_t in enumerate(schedule):
        if fit is None:
            pred, search = coarse, SEED_SEARCH_S
        else:
            pred, search = fit[0] + rec_t * fit[1], LOCKED_SEARCH_S
        off, score = fine_offset(master, rec, sr, rec_t, pred, WINDOW_S, search)
        windows.append((rec_t, off, score))
        if fit is None:
            seeded = i + 1
        if (fit is None or (i + 1) % REFIT_EVERY == 0) and i + 1 >= LOCK_MIN_WINDOWS:
            good = [w for w in windows if w[2] >= LOCK_MIN_SCORE]
            if len(good) >= LOCK_MIN_WINDOWS:
                a, d_ppm, _, inl = fit_drift(good, fps)
                if sum(inl) >= LOCK_MIN_WINDOWS:
                    fit = (a, d_ppm * 1e-6)
        on_progress(COARSE + (CHECK_FROM - COARSE) * (i + 1) / len(schedule), f"window {i + 1}/{len(schedule)}")

    if fit is not None and seeded:
        # The coarse offset is the recording's average: on a long recording with drift its start
        # (and end) sit further from it than the seed search reaches, so the windows measured
        # before the fit locked can all have missed. Measure those again from the fitted line.
        good = [w for w in windows if w[2] >= LOCK_MIN_SCORE]
        if len(good) >= LOCK_MIN_WINDOWS:
            a, d_ppm, _, inl = fit_drift(good, fps)
            if sum(inl) >= LOCK_MIN_WINDOWS:
                fit = (a, d_ppm * 1e-6)
        for i in range(seeded):
            rec_t, off, _score = windows[i]
            pred = fit[0] + rec_t * fit[1]
            if abs(off - pred) > LOCKED_SEARCH_S / 2:
                windows[i] = (rec_t, *fine_offset(master, rec, sr, rec_t, pred, WINDOW_S, LOCKED_SEARCH_S))

    if fit is not None:
        windows = steady_windows(master, rec, sr, windows, fps, lambda f: on_progress(CHECK_FROM + (1 - CHECK_FROM) * f, "checking the match"))

    if windows:
        offset, drift_ppm, confidence, inliers = fit_drift(windows, fps)
    else:
        offset, drift_ppm, confidence, inliers = coarse, 0.0, 0.0, []
    on_progress(1.0, "done")

    n_inliers = sum(inliers)
    n = len(windows)
    if n and max(w[2] for w in windows) <= 0 and peak_ratio <= 1.0:
        # No positive score anywhere, coarse or fine: the "offset" is wherever argmax fell.
        return _no_usable_audio(
            f"None of the {n} spots checked found this sound in the music. "
            "Line it up by hand."
        )
    vouch = sum(ok and w[2] >= LOCK_MIN_SCORE for w, ok in zip(windows, inliers))
    # A loud crowd leaves every check point weak on a real camera of the set, but they still agree on one place, at a
    # clock's few ppm: that place is kept, for a look. Sound from elsewhere puts them anywhere. Two always make a line,
    # so two or fewer say nothing either way.
    one_line = n < ONE_LINE_MIN or (n_inliers >= max(ONE_LINE_MIN, ONE_LINE_SHARE * n) and abs(drift_ppm) <= ONE_LINE_PPM)
    if vouch < LOCK_MIN_WINDOWS and confidence < UNHEARD_CONFIDENCE and peak_ratio < UNHEARD_RATIO and not one_line:
        return _not_placed("music_not_heard", "Music not heard in this recording",
                           "Nothing in this recording's sound matches the music. Line it up by hand, or check it is from this set.")
    # Drift smears the whole-recording match over |drift| x length: once that is wider than the
    # stretch left out around the best match, the "next best" is the same match, not a repeat of
    # the music. The check points then decide (they follow the drift), so no warning from this.
    smeared = (abs(drift_ppm) * 1e-6 * rec_len > PEAK_EXCLUDE_S and confidence >= MIN_CONFIDENCE
               and n_inliers >= SMEAR_MIN_AGREE * n)
    repeats = peak_ratio if peak_ratio < MIN_PEAK_RATIO and not smeared else None
    return _result(offset, drift_ppm, confidence, windows, inliers, repeats, rec_len)


def _result(offset: float, drift_ppm: float, confidence: float, windows: list[tuple[float, float, float]],
            inliers: list[bool], repeats: float | None, rec_len: float) -> SyncResult:
    """The result with every doubt about it. `repeats`: how little the match stands above the next, when too little."""
    n_inliers, n = sum(inliers), len(windows)
    agree = f"{n_inliers} of {n} check points agree"
    reasons: list[SyncReason] = []
    if repeats is not None:
        reasons.append(
            SyncReason(
                code="ambiguous_match",
                short="Music repeats; match unsure",
                detail=f"The best match is only {repeats:.1f}\u00d7 stronger than the next.",
                level="warn",
            )
        )
    if n and confidence < MIN_CONFIDENCE:  # with no check points, few_check_points says it
        # confidence is the share that agrees times how well those match: say which of the two is the low one
        if n_inliers == 0:
            short, detail = "Weak match", "The sound match is weak at every spot checked."
        elif n_inliers >= MIN_CONFIDENCE * n:
            short, detail = "Weak match", f"{agree}, but the sound match is weak."
        else:
            short, detail = "Check points disagree", f"{agree}."
        reasons.append(SyncReason(code="low_agreement", short=short, detail=detail, level="warn"))
    need = points_needed(rec_len)
    if n_inliers < (MIN_INLIER_WINDOWS if rec_len < CLIP_S else need):
        clip = need < MIN_INLIER_WINDOWS
        what = f"{fmt_mss(rec_len)} {'clip' if clip else 'recording'}"
        if n < need or n_inliers >= need:
            detail = f"Only {n} check point{'' if n == 1 else 's'} in a {what}."
        else:
            detail = f"{agree}. A {what} needs {need}."
        reasons.append(SyncReason(code="few_check_points", short="Short clip, few check points" if clip else "Few check points",
                                  detail=detail, level="warn"))
    status = "needs_review" if reasons else "ok"
    return SyncResult(
        offset_s=_finite(offset),
        drift_ppm=_finite(drift_ppm),
        confidence=_finite(confidence),
        status=status,
        reasons=reasons,
        sync_version=SYNC_VERSION,
        windows=[
            SyncWindow(rec_t=_finite(w[0]), offset_s=_finite(w[1]), score=_finite(w[2]), inlier=ok)
            for w, ok in zip(windows, inliers)
        ],
    )


def load_recording(rec: Recording, sr: int = SYNC_SR, room: bool = False,
                   on_progress: Callable[[float], None] = lambda f: None) -> np.ndarray:
    """A recording's sound for matching. Room sound (`room`): its picked pair or tracks, at an even level, since a
    32-bit float recording can sit so low that it would read as silent. `on_progress`: the fraction read so far."""
    from boothsync.room import DEAD_DB, heard_tracks, pair_filter

    length = max(1.0, rec.duration_s)
    if not room:
        return load_audio([Path(f) for f in rec.files], sr, on_seconds=lambda s: on_progress(min(1.0, s / length)))
    x = np.zeros(0, dtype=np.float32)
    heard = list(heard_tracks(rec))
    for i, h in enumerate(heard):  # the tracks that are on, added together as they will be heard
        y = load_audio([Path(f) for f in h.files], sr, pan=pair_filter(h, mono=True),
                       on_seconds=lambda s, i=i: on_progress((i + min(1.0, s / length)) / len(heard)))
        if not len(x):
            x = y
        else:
            n = min(len(x), len(y))
            x = x[:n] + y[:n]
    if len(x):
        peak = float(np.nanmax(np.abs(x)))
        if peak > 10 ** (DEAD_DB / 20):
            x = x * np.float32(0.9 / peak)
    return x


def sync_recording(
    project: Project, rec: Recording, master_path: Path, on_progress: ProgressFn
) -> SyncResult:
    if any(not m.has_audio for m in rec.media):
        return SyncResult(
            offset_s=0.0,
            drift_ppm=0.0,
            confidence=0.0,
            status="manual_required",
            reasons=[SyncReason(code="no_audio", short="No camera audio", detail=(
                "This recording has no audio track, so it can't be matched to the music. "
                "Line it up by hand."
            ), level="warn")],
        )
    with cancel_with(cancel_check(on_progress)):  # a cancel ends the decode, not just the matching after it
        on_progress(0.0, "loading the music")
        master = _load_master(master_path, SYNC_SR)
        on_progress(LOAD_FROM, "loading recording audio")
        room = any(r.id == rec.id for s in project.room_sounds for r in s.recordings)
        rec_audio = load_recording(rec, SYNC_SR, room,
                                   lambda f: on_progress(LOAD_FROM + (MATCH_FROM - LOAD_FROM) * f, "loading recording audio"))
    fps = project.settings.fps or default_project_fps(project)
    return sync_arrays(master, rec_audio, SYNC_SR, fps.value,
                       lambda f, m="": on_progress(MATCH_FROM + (1 - MATCH_FROM) * f, m))
