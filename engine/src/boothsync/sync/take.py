"""Syncing a recorder's take: several files written side by side by one clock (boothsync.room).

Each track is matched to the music on its own, which also says what it is: one that carries the music itself
(the mixer plugged into the recorder, or the recorder's mix with that in it) follows the music's waveform almost
exactly, where a mic in the room hears it off every wall. Measured on real takes: the mixer's track and the mix
0.99, a room mic 0.25 to 0.29, camera mics 0.24 to 0.40.

The take then has one place, the one that puts what is heard of it on the music. When that is a mic too quiet or
too noisy to be sure of, the clock comes from the track that is surest, and only the time the sound took to reach
the mic is its own.
"""
from __future__ import annotations

from collections import OrderedDict
from pathlib import Path

import numpy as np

from boothsync.late import late
from boothsync.jobs.queue import ProgressFn, cancel_check
from boothsync.project.models import Project, Recording, RoomTrack, SyncResult
from boothsync.room import DEAD_DB, choose_tracks
from boothsync.sync.audio import cancel_with

butter = late("scipy.signal", "butter")
sosfiltfilt = late("scipy.signal", "sosfiltfilt")
irfft = late("scipy.fft", "irfft")
next_fast_len = late("scipy.fft", "next_fast_len")
rfft = late("scipy.fft", "rfft")

MUSIC_LIKE = 0.75
LIKE_BAND_HZ = (200.0, 3000.0)
LIKE_WINDOWS = 24
LIKE_WINDOW_S = 4.0
LIKE_REACH_S = 0.004
QUIET = 1e-3  # a stretch of the music under this says nothing
LATE_S = 0.25  # the furthest a mic in the same room hears the music after the mixer (86 m)
EARLY_S = 0.003

# what was heard of a track against a music: turning tracks on and off asks again (files by their time on disk)
_HEARD: OrderedDict[str, tuple[SyncResult | None, bool]] = OrderedDict()
_HEARD_MAX = 64


def _heard_as(master: Path, files: list[str], fps: float) -> str:
    return repr([(str(p), Path(p).stat().st_mtime_ns, Path(p).stat().st_size) for p in (master, *files)] + [fps])


def likeness(master: np.ndarray, x: np.ndarray, sync: SyncResult, sr: int) -> float:
    """0..1: how exactly `x`, lined up by `sync`, follows the music's own waveform (the middle of many moments)."""
    k = 1.0 + sync.drift_ppm * 1e-6
    off = sync.offset_s + sync.nudge_s
    lo, hi = max(0.0, off), min(len(master) / sr, off + len(x) / sr * k)
    n, pad = int(LIKE_WINDOW_S * sr), int(LIKE_REACH_S * sr)
    if hi - lo < LIKE_WINDOW_S * 2:
        return 0.0
    sos = butter(4, LIKE_BAND_HZ, "band", fs=sr, output="sos")
    size = next_fast_len(2 * n + 2 * pad)
    got = []
    edge = min(10.0, (hi - lo - LIKE_WINDOW_S) / 4)
    for t in np.linspace(lo + edge, hi - edge - LIKE_WINDOW_S, LIKE_WINDOWS):
        i, j = int(t * sr), int(round((t - off) / k * sr)) - pad
        if j < 0 or j + n + 2 * pad > len(x) or i + n > len(master):
            continue
        a, b = (sosfiltfilt(sos, np.asarray(y, dtype=np.float64)) for y in (master[i : i + n], x[j : j + n + 2 * pad]))
        ea, eb = float(a @ a), float(b[pad : pad + n] @ b[pad : pad + n])
        if np.sqrt(ea / n) < QUIET or eb <= 0:
            continue
        c = irfft(rfft(b, size) * np.conj(rfft(a, size)), size)[: 2 * pad + 1]
        got.append(min(1.0, float(np.abs(c).max()) / np.sqrt(ea * eb)))
    return float(np.median(got)) if len(got) >= 3 else 0.0


def _remember(key: str, res: SyncResult | None, music: bool) -> None:
    _HEARD[key] = (res, music)
    while len(_HEARD) > _HEARD_MAX:
        _HEARD.popitem(last=False)


def _dead(x: np.ndarray) -> bool:
    return not len(x) or float(np.nanmax(np.abs(x))) <= 10 ** (DEAD_DB / 20)


def sync_take(project: Project, rec: Recording, master_path: Path, on_progress: ProgressFn) -> tuple[SyncResult, list[RoomTrack]]:
    """(the take's place on the music, its tracks with what they are and which are heard)."""
    from boothsync.sync import service

    rec = rec.model_copy(deep=True)
    fps = (project.settings.fps or service.default_project_fps(project)).value
    results: dict[int, SyncResult] = {}
    with cancel_with(cancel_check(on_progress)):
        on_progress(0.0, "loading the music")
        master = service._load_master(master_path, service.SYNC_SR)
        steps = len(rec.tracks) + 1
        for i, track in enumerate(rec.tracks):
            if not all(Path(f).is_file() for f in track.files):
                continue  # it is away: what was known of it stands
            key = _heard_as(master_path, track.files, fps)
            if key in _HEARD:
                res, track.music = _HEARD[key]
                track.silent = res is None
                if res is not None:
                    results[i] = res.model_copy(deep=True)
                continue
            alone = rec.model_copy(update={"files": track.files, "media": track.media, "tracks": []})
            x = service.load_recording(alone, service.SYNC_SR, room=True,
                                       on_progress=lambda f, i=i: on_progress((i + 0.5 * f) / steps, "loading recording audio"))
            track.silent = _dead(x)
            if track.silent:
                track.music = False
                _remember(key, None, False)
                continue
            res = service.sync_arrays(master, x, service.SYNC_SR, fps, lambda f, m="", i=i: on_progress((i + 0.5 + 0.5 * f) / steps, m))
            track.music = res.status != "manual_required" and likeness(master, x, res, service.SYNC_SR) >= MUSIC_LIKE
            _remember(key, res, track.music)
            results[i] = res.model_copy(deep=True)
            del x
        choose_tracks(rec)
        on = [i for i, t in enumerate(rec.tracks) if t.on]
        if len(on) == 1 and on[0] in results:
            mine = results[on[0]]
        else:
            x = service.load_recording(rec, service.SYNC_SR, room=True)
            mine = service.sync_arrays(master, x, service.SYNC_SR, fps, lambda f, m="": on_progress((steps - 1 + f) / steps, m))
    on_progress(1.0, "done")
    return _one_clock(mine, [r for i, r in results.items() if r is not mine]), rec.tracks


def _one_clock(mine: SyncResult, others: list[SyncResult]) -> SyncResult:
    """`mine`, unless it is unsure and another track of the take is not: then that one's clock, at the distance
    `mine` heard, or on the music as that track is when it heard none that is possible."""
    if mine.status == "ok":
        return mine
    sure = max((r for r in others if r.status == "ok"), key=lambda r: r.confidence, default=None)
    if sure is None:
        return mine
    # how much later than the sure track the music got here, by the check points that could be right
    d = sure.drift_ppm * 1e-6
    late = [sure.offset_s + w.rec_t * d - w.offset_s for w in mine.windows if w.score > 0]
    late = [x for x in late if -EARLY_S <= x <= LATE_S]
    offset = sure.offset_s
    if len(late) >= 5:
        mid = float(np.median(late))
        if np.mean([abs(x - mid) < 0.002 for x in late]) >= 0.5:
            offset -= mid
    return sure.model_copy(update={"offset_s": offset})


