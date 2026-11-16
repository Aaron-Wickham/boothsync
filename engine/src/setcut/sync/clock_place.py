"""Same-camera clock placement pass.

A camera's clock is wrong in absolute terms but continuous across its own recordings, so
the creation_time deltas between recordings of one camera predict their master offsets
(to about a second: creation_time has 1 s resolution). After a camera's recordings sync,
every weak, ambiguous or impossible recording is re-placed: predict its start from the
camera's trusted recordings ("anchors"), then fine-search +/-SEARCH_S around the
prediction. Only recordings of the same camera are ever trusted.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timezone
from typing import Callable, Literal

import numpy as np

from setcut.jobs.queue import ProgressFn
from setcut.project.models import Camera, Project, Recording, SyncReason, SyncResult, SyncWindow
from setcut.project.sync_state import current_sync
from setcut.sync.correlate import fine_offset
from setcut.sync.drift import fit_drift
from setcut.sync.review import _name, review_camera
from setcut.sync.service import (
    MIN_CONFIDENCE,
    MIN_INLIER_WINDOWS,
    SYNC_SR,
    default_project_fps,
)

Convention = Literal["start", "end"]

ANCHOR_MIN_WINDOWS = 5
ANCHOR_MIN_CONFIDENCE = 0.9
CONVENTION_SPREAD_S = 1.0  # anchor residuals must fit within this (1 s clock resolution)
CONVENTION_MARGIN_S = 0.5  # one convention must fit this much better to be chosen
AGREE_S = 0.5  # clock prediction vs audio counts as agreeing within this
SEARCH_S = 1.5  # fine search around the clock prediction
WIN_S = 8.0
STEP_S = 8.0
MAX_WINDOWS = 40
SHORT_CLIP_S = 10.0  # below this: one centred window
SHORT_MIN_WIN_S = 1.2
SHORT_EDGE_S = 0.6
MIN_WINDOW_SCORE = 0.2  # weaker windows are not evidence (unrelated audio scores ~0)
SINGLE_MIN_SCORE = 0.3
SINGLE_SURE_SCORE = 0.6

# Reasons this pass settles itself (the clock resolves them, or review re-adds them).
_SETTLED = ("few_check_points", "ambiguous_match", "overlaps_recording", "clock_disagrees",
            "clock_estimate_only", "placed_by_clock")


def _clock_s(rec: Recording) -> float | None:
    if not rec.media or rec.media[0].creation_time is None:
        return None
    ct = rec.media[0].creation_time
    if ct.tzinfo is None:
        ct = ct.replace(tzinfo=timezone.utc)
    return ct.timestamp()


def _clock_start(rec: Recording, convention: Convention) -> float | None:
    """The recording's start on the camera clock under `convention`."""
    t = _clock_s(rec)
    if t is None:
        return None
    # creation_time names the first file; under "end" it is that file's end.
    return t - rec.media[0].duration_s if convention == "end" else t


def _is_anchor(res: SyncResult | None) -> bool:
    return (
        res is not None
        and res.status in ("ok", "manual")
        and sum(w.inlier for w in res.windows) >= ANCHOR_MIN_WINDOWS
        and res.confidence >= ANCHOR_MIN_CONFIDENCE
    )


@dataclass(frozen=True)
class ClockModel:
    convention: Convention
    correction: float  # master start = camera-clock start + correction
    anchors: tuple[str, ...]
    spread_s: float

    def predict(self, rec: Recording) -> float:
        """Master time at which `rec` starts, by the camera clock."""
        t = _clock_start(rec, self.convention)
        if t is None:
            raise ValueError(f"recording {rec.id} has no creation_time")
        return t + self.correction


def clock_starts(camera: Camera, sync: dict[str, SyncResult], fps: float) -> ClockModel | None:
    """Fit the camera's clock to its trusted recordings, or None if it can't be trusted.

    Anchors: this camera's ok/manual results with >= 5 inlier windows, confidence >= 0.9
    and a creation_time. Both conventions (creation_time = start, or = end of the first
    file) are tested; one fits when its anchor residuals spread <= 1 s. If both fit and
    neither is clearly better, GoPro footage uses "start" (GoPro writes the start), any
    other camera is skipped rather than risk a wrong placement.
    """
    anchors = [r for r in camera.recordings if _is_anchor(sync.get(r.id)) and _clock_s(r) is not None]
    if not anchors:
        return None
    fits: dict[Convention, tuple[float, float]] = {}
    for conv in ("start", "end"):
        resid = np.array([
            sync[r.id].offset_s + sync[r.id].nudge_s - _clock_start(r, conv)  # type: ignore[operator]
            for r in anchors
        ])
        spread = float(np.ptp(resid))
        if spread <= CONVENTION_SPREAD_S:
            fits[conv] = (float(np.median(resid)), spread)
    if not fits:
        return None
    if len(fits) == 2:
        s, e = fits["start"][1], fits["end"][1]
        if abs(s - e) >= CONVENTION_MARGIN_S:
            conv = "start" if s < e else "end"
        elif all(m.is_gopro for r in camera.recordings for m in r.media[:1]):
            conv = "start"
        else:
            return None
    else:
        (conv,) = fits
    corr, spread = fits[conv]
    return ClockModel(conv, corr, tuple(r.id for r in anchors), spread)


# -- placing ---------------------------------------------------------------


def _reason(code: str, short: str, detail: str, level: str) -> SyncReason:
    return SyncReason(code=code, short=short, detail=detail, level=level)  # type: ignore[arg-type]


def _windows(master: np.ndarray, audio: np.ndarray, p: float) -> list[tuple[float, float, float]]:
    dur = len(audio) / SYNC_SR
    if dur < SHORT_CLIP_S:
        win = max(SHORT_MIN_WIN_S, dur - SHORT_EDGE_S)
        return [(dur / 2, *fine_offset(master, audio, SYNC_SR, dur / 2, p, win, SEARCH_S))]
    centres = list(np.arange(WIN_S / 2, dur - WIN_S / 2 + 1e-9, STEP_S))
    if len(centres) > MAX_WINDOWS:
        centres = list(np.linspace(centres[0], centres[-1], MAX_WINDOWS))
    return [(float(t), *fine_offset(master, audio, SYNC_SR, float(t), p, WIN_S, SEARCH_S)) for t in centres]


def _fit(windows: list[tuple[float, float, float]], fps: float):
    """(offset_at_0, drift_ppm, inlier flags over all windows) of the audio evidence, or
    None when it doesn't confirm a placement (>= 2 agreeing windows, or one clear window
    for a very short clip)."""
    thr = 0.5 / fps
    if len(windows) == 1:
        _, off, score = windows[0]
        return (off, 0.0, [True]) if score >= SINGLE_MIN_SCORE else None
    good = [i for i, w in enumerate(windows) if w[2] >= MIN_WINDOW_SCORE]
    if len(good) < 2:
        return None
    pts = [windows[i] for i in good]
    if len(pts) >= 3:
        a, d_ppm, _, inl = fit_drift(pts, fps)
    else:  # two windows: no drift, they must agree on the offset itself
        (_, y0, s0), (_, y1, s1) = pts
        if abs(y0 - y1) > thr:
            return None
        a, d_ppm, inl = (y0 * s0 + y1 * s1) / max(s0 + s1, 1e-9), 0.0, [True, True]
    if sum(inl) < 2:
        return None
    flags = [False] * len(windows)
    for i, ok in zip(good, inl):
        flags[i] = ok
    return a, d_ppm, flags


def _strong(res: SyncResult) -> bool:
    """The result passes its own audio rules (overlaps aside)."""
    return (
        not any(x.level == "warn" and x.code != "overlaps_recording" for x in res.reasons)
        and res.confidence >= MIN_CONFIDENCE
        and sum(w.inlier for w in res.windows) >= MIN_INLIER_WINDOWS
    )


def _place_one(
    rec: Recording,
    res: SyncResult,
    p: float,
    master: np.ndarray,
    load: Callable[[Recording], np.ndarray],
    fps: float,
) -> SyncResult | None:
    start = res.offset_s + res.nudge_s
    agreeing = sum(w.inlier for w in res.windows)
    if abs(start - p) <= AGREE_S and agreeing >= 2:
        # Audio agrees with itself and with the clock: short or repetitive is no longer a doubt.
        kept = [x for x in res.reasons if x.code not in _SETTLED]
        status = "needs_review" if any(x.level == "warn" for x in kept) else "ok"
        if kept == res.reasons and status == res.status:
            return None
        return res.model_copy(update={"reasons": kept, "status": status})

    audio = load(rec)
    dur = len(audio) / SYNC_SR
    windows = _windows(master, audio, p)
    fit = _fit(windows, fps)
    keep = {"master_path": res.master_path, "master_mtime_ns": res.master_mtime_ns,
            "decision_rev": res.decision_rev}
    if fit is not None:
        a, d_ppm, flags = fit
        inl_scores = [w[2] for w, ok in zip(windows, flags) if ok]
        confidence = sum(flags) / len(windows) * float(np.median(inl_scores))
        reasons = [_reason(
            "placed_by_clock", "Placed using camera clock",
            f"Matched near where this camera's clock puts it, {a - start:+.1f} s from the first guess.",
            "info",
        )]
        if len(windows) == 1 and windows[0][2] < SINGLE_SURE_SCORE:
            reasons.append(_reason(
                "clock_estimate_only", "Very short; placed by clock",
                f"Only {dur:.1f} s of sound to check it against, and it matches weakly.",
                "info",
            ))
        return SyncResult(
            offset_s=float(a), drift_ppm=float(d_ppm), confidence=float(confidence), status="ok",
            reasons=reasons,
            windows=[SyncWindow(rec_t=t, offset_s=o, score=s, inlier=ok)
                     for (t, o, s), ok in zip(windows, flags)],
            **keep,
        )

    others = [x for x in res.reasons if x.code not in _SETTLED]
    if _strong(res) and abs(start - p) > AGREE_S:
        # The audio is sure of somewhere else: leave it there, but say the clock disagrees.
        reasons = others + [_reason(
            "clock_disagrees", "Camera clock disagrees",
            f"This camera's clock puts it {p - start:+.1f} s from where the sound matched.",
            "warn",
        )]
        return res.model_copy(update={"reasons": reasons, "status": "needs_review"})
    at = start if abs(start - p) <= AGREE_S else p
    reasons = [x for x in others if x.code != "low_agreement"] + [_reason(
        "clock_estimate_only", "Placed by clock; unconfirmed",
        f"The sound couldn't confirm it, so it sits where this camera's clock puts it, "
        f"{at - start:+.1f} s from the first guess.",
        "warn",
    )]
    return SyncResult(
        offset_s=float(at), drift_ppm=0.0, confidence=0.0, status="needs_review", reasons=reasons,
        windows=[SyncWindow(rec_t=t, offset_s=o, score=s, inlier=False) for t, o, s in windows],
        **keep,
    )


def place_camera(
    project: Project,
    camera: Camera,
    master_audio: np.ndarray,
    rec_audio_loader: Callable[[Recording], np.ndarray],
    on_progress: ProgressFn,
) -> dict[str, SyncResult]:
    """Re-place this camera's non-anchor, non-manual recordings by its clock, then review
    the camera. Returns the results that changed (rec id -> new result); recordings the
    user has decided on (manual, nudged, accepted) are never touched. `master_audio` and the
    loader's audio are mono at SYNC_SR."""
    cur = current_sync(project)
    fps = (project.settings.fps or default_project_fps(project)).value
    model = clock_starts(camera, cur, fps)
    if model is None:
        return {}
    targets = [
        r for r in camera.recordings
        if r.id in cur
        and r.id not in model.anchors
        and cur[r.id].status in ("ok", "needs_review")
        and cur[r.id].decision_rev == 0
        and not r.offline
        and r.media
        and all(m.has_audio for m in r.media)
        and _clock_s(r) is not None
    ]
    new = dict(cur)
    for i, rec in enumerate(targets):
        on_progress(i / max(1, len(targets)), f"Placing {_name(rec)}")
        placed = _place_one(rec, cur[rec.id], model.predict(rec), master_audio, rec_audio_loader, fps)
        if placed is not None:
            new[rec.id] = placed
    on_progress(1.0, "done")
    reviewed = review_camera(camera, new)
    ids = {r.id for r in camera.recordings}
    return {rid: res for rid, res in reviewed.items() if rid in ids and res != cur.get(rid)}
