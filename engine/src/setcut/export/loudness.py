"""Match the room camera's sound to the master over the intro and outro windows."""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np

from setcut.media.audio_clip import CLIP_SR, clip_samples
from setcut.project.models import Recording, SyncResult
from setcut.sync.service import to_recording

MIN_DB = -24.0
# Premiere's clip Level goes no higher than 3.98109 (+12 dB, the writer's valuemax)
MAX_DB = 20.0 * math.log10(3.98109)
SILENT_RMS = 1e-4


def recording_audio_source(rec: Recording, t: float) -> tuple[Path, float] | None:
    """The file that holds recording time `t` and the time inside it: the proxy (whole recording)
    when it exists, else the source file by its chapter. None when no file can be named."""
    if rec.proxy_path and Path(rec.proxy_path).is_file():
        return Path(rec.proxy_path), t
    if len(rec.files) == 1:
        return Path(rec.files[0]), t
    if rec.files and len(rec.files) == len(rec.media):
        start = 0.0
        for path, m in zip(rec.files, rec.media):
            if t < start + m.duration_s or path == rec.files[-1]:
                return Path(path), t - start
            start += m.duration_s
    return None


def recording_window(rec: Recording, r0: float, seconds: float, sr: int = CLIP_SR) -> np.ndarray:
    """Mono samples of `seconds` from recording time `r0` (silence where nothing can be read)."""
    src = recording_audio_source(rec, r0)
    n = int(round(seconds * sr))
    if src is None or not src[0].is_file():
        return np.zeros(n, dtype=np.float32)
    path, t = src
    return clip_samples(path, t, t + seconds, sr)


def _rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(x.astype(np.float64))))) if x.size else 0.0


def room_gain_db(master: Path, room_rec: Recording, sync: SyncResult, t0: float, t1: float) -> float:
    """dB to raise the room sound to the master's loudness over master [t0, t1], clamped to
    [MIN_DB, MAX_DB] (MAX_DB is as high as Premiere's Level goes); 0.0 when either is near silent."""
    m = _rms(clip_samples(master, t0, t1, CLIP_SR))
    r = _rms(recording_window(room_rec, to_recording(sync, t0), t1 - t0))
    if m < SILENT_RMS or r < SILENT_RMS:
        return 0.0
    return max(MIN_DB, min(MAX_DB, 20.0 * math.log10(m / r)))
