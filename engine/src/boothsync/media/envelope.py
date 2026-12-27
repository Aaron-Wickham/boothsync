"""Beat view for the UI: a kick-focused onset envelope over one window, max-pooled to `points`.

This is a display envelope, separate from the sync's (`sync.audio.envelope`), which is unchanged.
It differs in two ways that matter for judging a one-frame offset by eye:

* kick band: 40-250 Hz band-pass before rectifying, so hi-hats and vocals do not add spikes.
  On #013 (250 ms windows, master vs camera) the top onset of the two traces agreed within 8 ms in
  24% of windows with the band, 13% without (chance is ~6%).
* linear, not log-compressed: the sync's onset log-compresses against the window's mean level, which
  makes crowd noise look as tall as a kick. Here the onset is the positive first difference of the
  smoothed rectified signal, so 20x less amplitude is 20x lower, and a noise-only window stays low.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

from boothsync.late import late
from boothsync.media.audio_clip import clip_samples

butter = late("scipy.signal", "butter")
sosfiltfilt = late("scipy.signal", "sosfiltfilt")

ENV_SR = 16000  # decode rate (same as sync)
ENV_RATE = 1000  # envelope rate: 1 ms resolution, enough to see a one-frame offset
SMOOTH_HZ = 150.0  # sharper than sync's 50 Hz so the displayed onset sits on the transient
BAND_HZ = (40.0, 250.0)  # kick band
MAX_ENV_S = 60.0
CONTEXT_S = 8.0  # the scale is learnt from at least this much audio around the window
BLOCK_S = 0.25  # per-block maxima used to find a "typical kick"
FLOOR_FRAC = 0.5  # window scale is never below this fraction of the 95th-percentile block peak
SILENT = 1e-9


def _onset(x: np.ndarray) -> np.ndarray:
    """Linear onset strength at ENV_RATE from mono samples at ENV_SR (len = len(x) // 16)."""
    f = ENV_SR // ENV_RATE
    n = len(x) // f
    if n < 16:
        return np.zeros(n, dtype=np.float32)
    x = sosfiltfilt(butter(4, BAND_HZ, btype="band", fs=ENV_SR, output="sos"), x.astype(np.float32, copy=False))
    env = np.abs(x[: n * f]).reshape(n, f).mean(axis=1)
    env = sosfiltfilt(butter(2, SMOOTH_HZ, fs=ENV_RATE, output="sos"), env)
    onset = np.zeros(n, dtype=np.float32)
    np.maximum(np.diff(env), 0, out=onset[1:])
    return onset


def window_envelope(path: Path, start: float, end: float, points: int) -> tuple[list[float], float, float]:
    """(`values`, `peak_abs`, `full_peak_abs`): `points` values in [0, 1] for [start, end] (the
    file's own timeline; outside the file is silence), max-pooled per point, the window's raw
    kick-band onset peak, and its full-band sample peak (max |sample|).

    Scale = max(window peak, FLOOR_FRAC * the 95th-percentile 250 ms peak over a >= 8 s context),
    so a 250 ms window holding one kick reaches 1.0 on its peak (no percentile plateau), while a
    window with no kick (crowd, breakdown) is divided by the typical kick level and stays low.
    `peak_abs` is the raw kick-band peak before scaling: a weak-bass mic can read ~0 here while
    recording plenty, so "is there audio here" checks use `full_peak_abs` instead. Silent: zeros.

    Point convention is left-edge: point k covers [start + k*span/points, start + (k+1)*span/points),
    so a transient at time t lands on point floor((t - start) * points / span)."""
    if points < 1 or end <= start:
        raise ValueError("need points >= 1 and end > start")
    span = end - start
    pad = max(0.0, (CONTEXT_S - span) / 2)
    x = clip_samples(path, start - pad, end + pad, ENV_SR)
    a = int(round(pad * ENV_SR))
    raw = x[a : a + int(round(span * ENV_SR))]
    full = float(np.abs(raw).max()) if len(raw) else 0.0
    onset = _onset(x)
    lead = int(round(pad * ENV_RATE))
    n = max(0, min(len(onset) - lead, int(round(span * ENV_RATE))))
    env = onset[lead : lead + n]
    if n == 0:
        return [0.0] * points, 0.0, full
    peak = float(env.max())
    b = int(BLOCK_S * ENV_RATE)
    nb = len(onset) // b
    typical = float(np.percentile(onset[: nb * b].reshape(nb, b).max(axis=1), 95)) if nb else 0.0
    scale = max(peak, FLOOR_FRAC * typical)
    if not np.isfinite(scale) or scale <= SILENT:
        return [0.0] * points, 0.0, full
    starts = (np.arange(points, dtype=np.int64) * n) // points
    pooled = np.maximum.reduceat(env, starts) if n >= points else env[starts]
    return [float(v) for v in pooled / scale], peak, full
