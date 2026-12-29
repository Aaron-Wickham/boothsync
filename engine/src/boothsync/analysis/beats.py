"""Raw beat and downbeat tracking with beat_this (MPS; the CPU when the GPU itself fails, logged).

Output is the model's raw beats; grid cleanup happens downstream. The result is cached in
<project>/analysis/beats_raw.json keyed by the master stamp (resolved path + mtime_ns + model
version), so a replaced or edited master invalidates it.
"""
from __future__ import annotations

import json
import logging
import math
import os
import subprocess
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Callable

import numpy as np
from pydantic import BaseModel

from boothsync.late import late
from boothsync.analysis import models
from boothsync.media.ffmpeg import FFmpegError

resample_poly = late("scipy.signal", "resample_poly")

ProgressFn = Callable[[float, str], None]
log = logging.getLogger(__name__)

BEAT_SR = 22050  # beat_this resamples to this internally; decode straight to it
MODEL_VERSION = f"beat_this:{models.BEAT_CHECKPOINT}"
CACHE_NAME = "beats_raw.json"


class RawBeats(BaseModel):
    beats: list[float]
    downbeats: list[float]
    model: str = MODEL_VERSION
    device: str = "cpu"


def master_stamp(master_path: Path) -> str:
    p = Path(master_path).resolve()
    return f"{p}|{p.stat().st_mtime_ns}|{MODEL_VERSION}"


_run = threading.local()  # .kept: {file: (rate, samples)} while an analysis run shares its decodes


@contextmanager
def shared_decodes():
    """While this is open (one analysis run, on its own thread), `decode_mono` keeps what it decodes
    and answers a later call for the same file from it -- at the same rate as it is, at a lower one
    resampled from it -- so the master and the drums stem are each decoded once, not once per
    stage. `forget(path)` lets a file go early (the master, before the stems need the memory).
    Callers get the kept array itself and must not write to it."""
    _run.kept = {}
    try:
        yield
    finally:
        _run.kept = None


def forget(path: Path) -> None:
    kept = getattr(_run, "kept", None)
    if kept is not None:
        kept.pop(str(Path(path)), None)


def to_rate(x: np.ndarray, sr: int, to: int) -> np.ndarray:
    """`x` (mono, at `sr`) at the lower rate `to` (polyphase, anti-aliased), float32."""
    if to == sr:
        return x
    g = math.gcd(sr, to)
    return resample_poly(x, to // g, sr // g).astype(np.float32)


def decode_mono(path: Path, sr: int = BEAT_SR) -> np.ndarray:
    """Whole file to mono float32 at `sr` via ffmpeg (handles 24-bit / 48 kHz WAV quirks). Inside
    `shared_decodes` a file already decoded at this rate or a higher one is not decoded again."""
    kept = getattr(_run, "kept", None)
    have = kept.get(str(Path(path))) if kept is not None else None
    if have is not None and have[0] >= sr:
        return to_rate(have[1], have[0], sr)
    x = _decode(path, sr)
    if kept is not None:
        kept[str(Path(path))] = (sr, x)
    return x


def _decode(path: Path, sr: int) -> np.ndarray:
    proc = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(path),
         "-vn", "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
        capture_output=True,
    )
    if proc.returncode != 0 or not proc.stdout:
        raise FFmpegError(proc.stderr.decode("utf-8", "replace")[-2000:] or "no audio decoded")
    raw = proc.stdout[: len(proc.stdout) - len(proc.stdout) % 4]
    # a float file may hold a sample that is no number: silence, or one would spoil everything measured from it
    return np.nan_to_num(np.frombuffer(raw, dtype="<f4"), nan=0.0, posinf=0.0, neginf=0.0)


def _load_model(dev: str):
    """Build the beat_this tracker on `dev`. Separate so tests can replace it."""
    from beat_this.inference import Audio2Beats

    return Audio2Beats(checkpoint_path=models.BEAT_CHECKPOINT, device=dev, dbn=False)


def _infer(signal: np.ndarray, dev: str) -> tuple[list[float], list[float]]:
    beats, downbeats = _load_model(dev)(signal, BEAT_SR)
    return [float(b) for b in beats], [float(d) for d in downbeats]


def _read_cache(cache: Path, stamp: str) -> RawBeats | None:
    try:
        data = json.loads(cache.read_text())
        if data.get("stamp") != stamp:
            return None
        return RawBeats(**data["raw"])
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _write_cache(cache: Path, stamp: str, raw: RawBeats) -> None:
    cache.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=cache.parent, prefix=".beats_raw.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            json.dump({"stamp": stamp, "raw": raw.model_dump()}, f)
        os.replace(tmp, cache)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def track_beats(master_path: Path, project_dir: Path, on_progress: ProgressFn) -> RawBeats:
    master_path = Path(master_path)
    cache = Path(project_dir) / "analysis" / CACHE_NAME
    stamp = master_stamp(master_path)
    cached = _read_cache(cache, stamp)
    if cached is not None:
        on_progress(1.0, "Beats cached")
        return cached

    on_progress(0.0, "Getting ready")
    models.ensure_beat_model()  # also configures the cache dirs
    on_progress(0.05, "Reading the music")
    signal = decode_mono(master_path)
    on_progress(0.2, "Finding beats")
    dev = models.device()
    try:
        beats, downbeats = _infer(signal, dev)
    except Exception as exc:
        if dev == "cpu" or not models.gpu_error(exc):  # only the GPU's own failure is worth the CPU
            raise
        log.warning("beats on %s failed (%s: %s); tracking on the CPU", dev, type(exc).__name__, exc)
        dev = "cpu"
        on_progress(0.2, "Finding beats")
        beats, downbeats = _infer(signal, dev)
    raw = RawBeats(beats=beats, downbeats=downbeats, device=dev)
    on_progress(0.95, "Saving beats")
    _write_cache(cache, stamp, raw)
    on_progress(1.0, "Beats done")
    return raw
