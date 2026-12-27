"""How late a camera's sound is against its own picture, measured where it can be: club lights.

Sync lines each camera's sound up with the master, so a camera far from the speakers has its picture
early by distance / 343 s. Sync alone can't see that (every camera's sound is late by its own distance,
and nothing in the sound says how far). What can: lights driven by the music (strobes, LED bars on the
kick) change with the master itself, with no sound on the way. So the picture's brightness changes are
lined up with the master's beats: where they line up best is how early the picture is.

For each of WINDOWS stretches of the camera's music, its proxy is read small and grey; the frame-to-frame
rise in brightness is compared with the master's onset strength over lags of -0.1..+0.4 s (1 ms steps).
The estimate is given only when every stretch finds a clear peak (correlation >= MIN_CORR, standing
MIN_PROMINENCE over the rest) and they agree within AGREE_S; otherwise there is none, never a guess.
Lights with their own latency (a sound-to-light box, DMX) would add theirs: the estimate is a suggestion.
"""
from __future__ import annotations

import math
import subprocess
from pathlib import Path

import numpy as np
from pydantic import BaseModel

from boothsync import kept
from boothsync.edit.footage import recording_spans
from boothsync.media.audio_clip import clip_samples
from boothsync.project.models import Project
from boothsync.sync.service import to_master, to_recording

WINDOWS = 3
WINDOW_S = 40.0
LAGS_S = (-0.1, 0.4)
MIN_CORR = 0.25
MIN_PROMINENCE = 1.6
AGREE_S = 0.012
SPEED_OF_SOUND = 343.0
ENV_SR = 1000
DELAY_VERSION = 1  # raise it when the same files would measure differently (tests/test_kept.py)


class DelayEstimate(BaseModel):
    camera_id: str
    delay_ms: float | None  # how early the picture is; None: not measurable here
    distance_m: float | None
    windows: list[dict]  # per stretch: {at (master s), lag_ms, corr, prominence}
    reason: str | None = None  # why there is no estimate, in words


def _brightness(path: Path, r0: float, seconds: float) -> tuple[np.ndarray, float] | None:
    """Mean brightness of each frame over recording [r0, r0 + seconds] and the file's frame rate."""
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=avg_frame_rate",
                            "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    try:
        first = next((x for x in probe.stdout.split() if x.strip()), "")  # ffprobe may print the stream twice
        num, _, den = first.partition("/")
        fps = float(num) / float(den or 1)
    except ValueError:
        return None
    if not fps or not math.isfinite(fps):
        return None
    proc = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-ss", f"{max(0.0, r0):.3f}",
                           "-t", f"{seconds:.3f}", "-i", str(path), "-vf", "scale=32:18,format=gray", "-f", "rawvideo",
                           "-"], capture_output=True)
    if proc.returncode != 0 or len(proc.stdout) < 32 * 18 * 10:
        return None
    frames = np.frombuffer(proc.stdout[: len(proc.stdout) // 576 * 576], dtype=np.uint8).reshape(-1, 576)
    return frames.mean(axis=1).astype(np.float64), fps


def _onsets(master: Path, t0: float, seconds: float) -> np.ndarray:
    """The master's onset strength at ENV_SR over [t0, t0 + seconds] (rises in its 50 Hz-8 kHz energy)."""
    x = clip_samples(master, t0, t0 + seconds, 16000).astype(np.float64)
    hop = 16000 // ENV_SR
    n = len(x) // hop
    e = np.sqrt(np.mean(np.square(x[: n * hop]).reshape(n, hop), axis=1))
    loud = np.log1p(100 * e)
    return np.maximum(np.diff(loud, prepend=loud[0]), 0.0)


def _window(project: Project, rec, master: Path, at: float) -> dict | None:
    sync = project.sync[rec.id]
    r0 = to_recording(sync, at)
    got = _brightness(Path(rec.proxy_path), r0, WINDOW_S)
    if got is None:
        return None
    light, fps = got
    rise = np.maximum(np.diff(light, prepend=light[0]), 0.0)
    if rise.std() < 1e-6:
        return None
    lo, hi = LAGS_S
    env = _onsets(master, at + lo - 0.1, WINDOW_S + hi - lo + 0.2)
    base = at + lo - 0.1
    times = np.array([to_master(sync, r0 + k / fps) for k in range(len(rise))])
    lags = np.arange(round(lo * ENV_SR), round(hi * ENV_SR) + 1) / ENV_SR
    per = max(1, int(round(ENV_SR / fps)))
    csum = np.concatenate([[0.0], np.cumsum(env)])
    a = (rise - rise.mean()) / rise.std()
    corr = []
    for lag in lags:
        # the master's onset over each frame's exposure, lag s later
        i0 = np.clip(np.round((times + lag - base) * ENV_SR).astype(int), 0, len(env) - per)
        b = (csum[i0 + per] - csum[i0]) / per
        sd = b.std()
        corr.append(float(np.mean(a * (b - b.mean()) / sd)) if sd > 0 else 0.0)
    corr_a = np.array(corr)
    k = int(np.argmax(corr_a))
    if 0 < k < len(corr_a) - 1:  # parabolic peak between the lags
        y0, y1, y2 = corr_a[k - 1], corr_a[k], corr_a[k + 1]
        d = 0.5 * (y0 - y2) / (y0 - 2 * y1 + y2) if (y0 - 2 * y1 + y2) != 0 else 0.0
    else:
        d = 0.0
    far = np.abs(lags - lags[k]) > 0.05
    rest = float(np.max(corr_a[far])) if far.any() else 0.0
    return {"at": round(at, 2), "lag_ms": round(float(lags[k] + d / ENV_SR) * 1000, 1), "corr": round(float(corr_a[k]), 3),
            "prominence": round(float(corr_a[k]) / max(rest, 1e-6), 2)}


def estimate_delay(project: Project, camera_id: str, span: tuple[float, float]) -> DelayEstimate:
    cam = next(c for c in project.cameras if c.id == camera_id)
    master = Path(project.master_audio.path) if project.master_audio else None
    if master is None or not master.is_file():
        return DelayEstimate(camera_id=camera_id, delay_ms=None, distance_m=None, windows=[],
                             reason="The music is offline.")
    spans = recording_spans(project)
    m0, m1 = span
    recs = [(r, max(spans[r.id][0], m0), min(spans[r.id][1], m1)) for r in cam.recordings
            if r.id in spans and r.proxy_path and Path(r.proxy_path).is_file()]
    recs = [x for x in recs if x[2] - x[1] > WINDOW_S + 1]
    if not recs:
        return DelayEstimate(camera_id=camera_id, delay_ms=None, distance_m=None, windows=[],
                             reason="No preview picture during the music to measure.")
    rec, a, b = max(recs, key=lambda x: x[2] - x[1])
    sync = project.sync[rec.id]
    key = (DELAY_VERSION, kept.file_mark(master), kept.file_mark(rec.proxy_path), a, b, sync.offset_s, sync.drift_ppm, sync.nudge_s)
    try:
        was = kept.load_json("mic-delay", key)
        if was is not None:
            return DelayEstimate.model_validate(was | {"camera_id": camera_id})
    except (TypeError, ValueError):
        pass  # damaged: measured again
    out = _measured(project, camera_id, rec, master, a, b)
    if len(out.windows) == WINDOWS:  # each stretch could be read
        kept.save_json("mic-delay", key, out.model_dump(mode="json"))
    return out


def _measured(project: Project, camera_id: str, rec, master: Path, a: float, b: float) -> DelayEstimate:
    found = []
    for i in range(WINDOWS):
        at = a + (b - a - WINDOW_S) * (i + 1) / (WINDOWS + 1)
        w = _window(project, rec, master, at)
        if w is not None:
            found.append(w)
    clear = [w for w in found if w["corr"] >= MIN_CORR and w["prominence"] >= MIN_PROMINENCE]
    lags = [w["lag_ms"] / 1000 for w in clear]
    if len(clear) < WINDOWS or max(lags) - min(lags) > AGREE_S:
        return DelayEstimate(camera_id=camera_id, delay_ms=None, distance_m=None, windows=found,
                             reason="The lights don't follow the music clearly enough to measure.")
    delay = float(np.median(lags))
    if delay < -0.005:
        return DelayEstimate(camera_id=camera_id, delay_ms=None, distance_m=None, windows=found,
                             reason="The picture looks late, not early: the lights have their own delay.")
    delay = max(0.0, delay)
    return DelayEstimate(camera_id=camera_id, delay_ms=round(delay * 1000, 1),
                         distance_m=round(delay * SPEED_OF_SOUND, 1), windows=found)
