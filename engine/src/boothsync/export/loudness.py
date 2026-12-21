"""Match the room camera's sound to the master over the intro and outro windows, and the master's
own peak (how much room the crowd has above it)."""
from __future__ import annotations

import math
import subprocess
from pathlib import Path

import numpy as np

from boothsync.media.audio_clip import CLIP_SR, clip_samples
from boothsync.media.probe import audio_channels
from boothsync.project.models import Recording, SyncResult
from boothsync.sync.service import to_recording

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
    """Mono samples of `seconds` from recording time `r0` (silence where nothing can be read). A window
    that runs over a chapter boundary is read from each file it touches."""
    n = int(round(seconds * sr))
    out = np.zeros(n, dtype=np.float32)
    whole = rec.proxy_path and Path(rec.proxy_path).is_file()
    if whole or len(rec.files) == 1 or not rec.files or len(rec.files) != len(rec.media):
        src = recording_audio_source(rec, r0)
        if src is None or not src[0].is_file():
            return out
        path, t = src
        return clip_samples(path, t, t + seconds, sr)
    start = 0.0
    for i, (path, m) in enumerate(zip(rec.files, rec.media)):
        last = i == len(rec.files) - 1
        # the part of [r0, r0 + seconds] this chapter holds (the last one also what runs past its end)
        a, b = max(r0, start), r0 + seconds if last else min(r0 + seconds, start + m.duration_s)
        if b > a and Path(path).is_file():
            i0 = int(round((a - r0) * sr))
            part = clip_samples(Path(path), a - start, b - start, sr)[: n - i0]
            out[i0: i0 + len(part)] = part
        start += m.duration_s
    return out


def _rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(x.astype(np.float64))))) if x.size else 0.0


def measured_room_gain_db(master: Path, room_rec: Recording, sync: SyncResult, t0: float, t1: float) -> float | None:
    """dB to raise the room sound to the master's loudness over master [t0, t1], clamped to
    [MIN_DB, MAX_DB] (MAX_DB is as high as Premiere's Level goes); None when either is near
    silent there, so there is nothing to measure."""
    m = _rms(clip_samples(master, t0, t1, CLIP_SR))
    r = _rms(recording_window(room_rec, to_recording(sync, t0), t1 - t0))
    if m < SILENT_RMS or r < SILENT_RMS:
        return None
    return max(MIN_DB, min(MAX_DB, 20.0 * math.log10(m / r)))


def room_gain_db(master: Path, room_rec: Recording, sync: SyncResult, t0: float, t1: float) -> float:
    """measured_room_gain_db, with 0.0 where either is near silent."""
    gain = measured_room_gain_db(master, room_rec, sync, t0, t1)
    return 0.0 if gain is None else gain


# -- the master's peak ----------------------------------------------------------

_PEAK_CHUNK = 1 << 16  # frames read at a time; the loudest moment of each is looked at closely
_PEAK_NEAR = 256  # samples either side of a chunk's loudest sample that are oversampled
_PEAK_KEPT = 24  # how many chunks' loudest moments are oversampled
_MASTER_PEAKS: dict[tuple[str, int, int], float] = {}


def master_peak_db(path: Path) -> float | None:
    """The master's true peak in dBFS: the highest point of the wave between its samples, which is what
    clips on the way out. The file is decoded once (48 kHz); the neighbourhoods of its
    loudest samples are oversampled four times. Kept per file (path, size, time written). None when
    the file can't be read or is silent."""
    try:
        st = Path(path).stat()
    except OSError:
        return None
    key = (str(path), st.st_size, st.st_mtime_ns)
    if key not in _MASTER_PEAKS:
        peak = _measure_peak(Path(path))
        if peak is None:
            return None
        _MASTER_PEAKS[key] = peak
    return _MASTER_PEAKS[key]


def _measure_peak(path: Path) -> float | None:
    from scipy.signal import resample_poly

    # in the file's own channels (up to two): ffmpeg's mono-to-stereo would lower the level by 3 dB
    ch = max(1, min(2, audio_channels(path)))
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-i", str(path), "-map", "0:a:0", "-vn",
           "-ac", str(ch), "-ar", str(CLIP_SR), "-f", "s16le", "pipe:1"]
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except OSError:
        return None
    assert proc.stdout is not None
    near: list[tuple[int, np.ndarray]] = []  # (sample peak, the samples around it), the loudest kept
    size = _PEAK_CHUNK * 2 * ch
    try:
        while True:
            raw = proc.stdout.read(size)
            while 0 < len(raw) < size:
                more = proc.stdout.read(size - len(raw))
                if not more:
                    break
                raw += more
            pcm = np.frombuffer(raw[: len(raw) - len(raw) % (2 * ch)], dtype="<i2").reshape(-1, ch)
            if not len(pcm):
                break
            mag = np.abs(pcm.astype(np.int32))
            at = int(np.argmax(mag.max(axis=1)))
            top = int(mag[at].max())
            if len(near) < _PEAK_KEPT or top > near[-1][0]:
                near.append((top, pcm[max(0, at - _PEAK_NEAR): at + _PEAK_NEAR].copy()))
                near.sort(key=lambda x: -x[0])
                del near[_PEAK_KEPT:]
    finally:
        proc.kill()
        proc.wait()
        proc.stdout.close()
    if not near or near[0][0] == 0:
        return None
    peak = near[0][0] / 32768.0
    for _top, block in near:
        up = resample_poly(block.astype(np.float64) / 32768.0, 4, 1, axis=0)
        peak = max(peak, float(np.max(np.abs(up))))
    return 20.0 * math.log10(peak)
