"""Lining a camera up again, closely, where an older BoothSync left it a few ms off (see boothsync.sync.arrival).

Only the last step of a sync is done over, about the place the recording already has: it is never looked for anywhere
else, and one that would move further than MAX_MOVE_S is left where it is.
"""
from __future__ import annotations

from collections.abc import Callable

import numpy as np

from boothsync.project.models import SYNC_VERSION, SyncReason, SyncResult, SyncWindow
from boothsync.sync.arrival import clip_arrival
from boothsync.sync.drift import fit_drift
from boothsync.sync.service import CLIP_S, LOCK_MIN_WINDOWS, MIN_CONFIDENCE, steady_windows

MAX_MOVE_S = 0.04  # further than this at any point is another match, not a closer one
MIN_MOVE_S = 0.001  # less than this isn't worth touching the project for


def line_up_closer(master: np.ndarray, rec: np.ndarray, sr: int, res: SyncResult, fps: float,
                   on_progress: Callable[[float], None] = lambda f: None) -> SyncResult:
    """`res` on the first sound to reach the mic and marked as made by today's sync; only marked when nothing better
    is found, or the recording would move less than MIN_MOVE_S or more than MAX_MOVE_S. `offset_s` is moved, so this
    is for results without a nudge of the user's."""
    same = res.model_copy(update={"sync_version": SYNC_VERSION})
    length, old = len(rec) / sr, res.drift_ppm * 1e-6
    if length < CLIP_S:
        found = clip_arrival(master, rec, sr, res.offset_s, old)
        if found is None:
            return same
        offset, drift = found
        windows = [w.model_copy(update={"offset_s": offset + w.rec_t * drift}) if w.inlier else w for w in res.windows]
    else:
        points = steady_windows(master, rec, sr, [(w.rec_t, w.offset_s, w.score) for w in res.windows], fps, on_progress)
        offset, ppm, confidence, inliers = fit_drift(points, fps)
        if sum(inliers) < LOCK_MIN_WINDOWS or confidence < MIN_CONFIDENCE:
            return same
        drift = ppm * 1e-6
        windows = [SyncWindow(rec_t=t, offset_s=o, score=s, inlier=ok) for (t, o, s), ok in zip(points, inliers)]
    move = max(abs(offset - res.offset_s + t * (drift - old)) for t in (0.0, length))  # a line: furthest at an end
    if not MIN_MOVE_S <= move <= MAX_MOVE_S:
        return same
    reasons = [r for r in res.reasons if r.code != "lined_up_closer"]
    if res.status == "ok":
        reasons.append(SyncReason(code="lined_up_closer", short="Lined up closer, cuts unchanged", level="info",
                                  detail=f"Moved by {move * 1000:.0f} ms to sit closer to the music."))
    return same.model_copy(update={"offset_s": float(offset), "drift_ppm": float(drift * 1e6), "windows": windows,
                                   "reasons": reasons})
