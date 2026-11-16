"""Beat envelope for the UI: the sync's onset envelope over one window, max-pooled to `points`."""

from __future__ import annotations

from pathlib import Path

import numpy as np

from setcut.media.audio_clip import clip_samples
from setcut.sync.audio import envelope

ENV_SR = 16000  # decode rate (same as sync)
ENV_RATE = 1000  # envelope rate: 1 ms resolution, enough to see a one-frame offset
SMOOTH_HZ = 150.0  # sharper than sync's 50 Hz so the displayed onset sits on the transient
MAX_ENV_S = 60.0


def window_envelope(path: Path, start: float, end: float, points: int) -> list[float]:
    """`points` values in [0, 1]: `sync.audio.envelope` of [start, end] (the file's own
    timeline; outside the file is silence), max-pooled per point and divided by the window's
    maximum (a 250 ms window holds 0-1 kicks, so a percentile would clip the peak into a plateau).
    A silent window is all zeros.

    Point convention is left-edge: point k covers [start + k*span/points, start + (k+1)*span/points),
    so a transient at time t lands on point floor((t - start) * points / span)."""
    if points < 1 or end <= start:
        raise ValueError("need points >= 1 and end > start")
    env = envelope(clip_samples(path, start, end, ENV_SR), ENV_SR, ENV_RATE, smooth_hz=SMOOTH_HZ)
    n = len(env)
    if n == 0:
        return [0.0] * points
    starts = (np.arange(points, dtype=np.int64) * n) // points
    if n >= points:
        pooled = np.maximum.reduceat(env, starts)
    else:
        pooled = env[starts]
    scale = float(pooled.max())
    if not np.isfinite(scale) or scale <= 1e-9:
        return [0.0] * points
    return [float(v) for v in pooled / scale]
