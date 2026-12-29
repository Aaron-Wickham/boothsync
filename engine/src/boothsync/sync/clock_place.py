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

from boothsync.jobs.queue import ProgressFn
from boothsync.project.models import SYNC_VERSION, Camera, Project, Recording, SyncReason, SyncResult, SyncWindow
from boothsync.project.sync_state import current_sync
from boothsync.sync.arrival import clip_arrival, one_arrival
from boothsync.sync.correlate import fine_offset
from boothsync.sync.drift import fit_drift
from boothsync.sync.review import _name, fmt_mss, review_camera
from boothsync.sync.service import (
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
SAME_SOUND_S = 0.05  # how far about that place the sounds of one room are looked for
WIN_S = 8.0
STEP_S = 8.0
MAX_WINDOWS = 40
SHORT_CLIP_S = 10.0  # below this: one centred window
MID_CLIP_S = 16.0  # below this: two centred windows
SHORT_MIN_WIN_S = 1.2
SHORT_EDGE_S = 0.6
MIN_WINDOW_SCORE = 0.2  # weaker windows are not evidence (unrelated audio scores ~0)
MIN_INLIERS = 3  # with >= 3 usable windows, at least this many must agree...
MIN_INLIER_FRACTION = 0.5  # ...and at least this share of the usable windows
FIT_DRIFT_MIN_INLIERS = 5  # fewer: use the anchors' drift instead of fitting one
MAX_DRIFT_PPM = 200.0  # a camera clock never drifts more than this
AGREE_MIN_SCORE = 0.3  # existing inliers below this don't count towards agreement
SINGLE_MIN_SCORE = 0.45  # one short window: score needed...
SINGLE_MIN_RATIO = 1.5  # every ok placement: median peak ratio of its inlier windows
MIN_INLIER_SHARE_ALL = 0.3  # inliers must also be this share of all windows

# Reasons this pass settles itself (the clock resolves them, or review re-adds them).
_SETTLED = ("few_check_points", "overlaps_recording", "clock_disagrees",
            "clock_estimate_only", "placed_by_clock")

Window = tuple[float, float, float]  # (rec_t, local offset, score)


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
    drift_ppm: float = 0.0  # median drift of the anchors: the prior for few-window fits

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
    file) are tested; one fits when its anchor residuals spread <= 1 s. GoPro cameras (every
    anchor is GoPro footage) only use "start": GoPro writes the start. If both fit and
    neither is clearly better, the camera is skipped rather than risk a wrong placement.
    """
    anchors = [r for r in camera.recordings if _is_anchor(sync.get(r.id)) and _clock_s(r) is not None]
    if not anchors:
        return None
    gopro = all(r.media[0].is_gopro for r in anchors)
    fits: dict[Convention, tuple[float, float]] = {}
    for conv in (("start",) if gopro else ("start", "end")):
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
        if abs(s - e) < CONVENTION_MARGIN_S:
            return None
        conv: Convention = "start" if s < e else "end"
    else:
        (conv,) = fits
    corr, spread = fits[conv]
    drift = float(np.median([sync[r.id].drift_ppm for r in anchors]))
    return ClockModel(conv, corr, tuple(r.id for r in anchors), spread, drift)


# -- placing ---------------------------------------------------------------


def _reason(code: str, short: str, detail: str, level: str) -> SyncReason:
    return SyncReason(code=code, short=short, detail=detail, level=level)  # type: ignore[arg-type]


def _windows(master: np.ndarray, audio: np.ndarray, p: float) -> list[tuple[float, float, float, float]]:
    """Fine windows around the clock prediction `p`: (rec_t, offset, score, peak ratio)."""
    dur = len(audio) / SYNC_SR
    if dur < SHORT_CLIP_S:
        spec = [(dur / 2, max(SHORT_MIN_WIN_S, dur - SHORT_EDGE_S))]
    elif dur < MID_CLIP_S:
        win = min(WIN_S, dur / 2 - 0.3)
        spec = [(dur / 4, win), (3 * dur / 4, win)]
    else:
        centres = list(np.arange(WIN_S / 2, dur - WIN_S / 2 + 1e-9, STEP_S))
        if len(centres) > MAX_WINDOWS:
            centres = list(np.linspace(centres[0], centres[-1], MAX_WINDOWS))
        spec = [(float(t), WIN_S) for t in centres]
    return [
        (t, *fine_offset(master, audio, SYNC_SR, t, p, w, SEARCH_S, return_ratio=True))  # type: ignore[misc]
        for t, w in spec
    ]


def _cluster(pts: list[Window], fps: float, drift_ppm: float) -> tuple[float, list[bool]]:
    """Offset at rec t=0 with the drift fixed: the largest group of windows agreeing within
    half a frame (ties: higher total score), weighted by score."""
    thr = 0.5 / fps
    at0 = np.array([y - t * drift_ppm * 1e-6 for t, y, _ in pts])
    sc = np.array([w[2] for w in pts])
    best_key, best = (-1, -1.0), np.zeros(len(pts), bool)
    for c in at0:
        inl = np.abs(at0 - c) <= thr
        key = (int(inl.sum()), float(sc[inl].sum()))
        if key > best_key:
            best_key, best = key, inl
    a = float(np.average(at0[best], weights=np.maximum(sc[best], 1e-9)))
    return a, [bool(v) for v in np.abs(at0 - a) <= thr]


def _fit(windows: list[Window], fps: float, prior_drift_ppm: float):
    """(offset_at_0, drift_ppm, inlier flags over all windows) when several windows
    confirm one placement, else None.

    Usable windows score >= MIN_WINDOW_SCORE. A two-window clip needs both to agree; a clip
    with >= 3 windows needs >= 3 agreeing, at least half of the usable windows and at least
    30% of all windows. Drift is fitted only with >= 5 agreeing windows (and must stay
    within +/-200 ppm); fewer use the anchors' drift.
    """
    good = [i for i, w in enumerate(windows) if w[2] >= MIN_WINDOW_SCORE]
    if len(good) < 2:
        return None
    pts = [windows[i] for i in good]
    need = 2 if len(windows) == 2 else MIN_INLIERS
    a, d_ppm, _, inl = fit_drift(pts, fps) if len(pts) >= FIT_DRIFT_MIN_INLIERS else (0, 0, 0, [])
    if sum(inl) >= FIT_DRIFT_MIN_INLIERS:
        if abs(d_ppm) > MAX_DRIFT_PPM:
            return None
    else:
        a, inl = _cluster(pts, fps, prior_drift_ppm)
        d_ppm = prior_drift_ppm
    if (
        sum(inl) < need
        or sum(inl) / len(pts) < MIN_INLIER_FRACTION
        or sum(inl) / len(windows) < MIN_INLIER_SHARE_ALL
    ):
        return None
    flags = [False] * len(windows)
    for i, ok in zip(good, inl):
        flags[i] = ok
    return float(a), float(d_ppm), flags


def _strong(res: SyncResult) -> bool:
    """The result passes its own audio rules (overlaps aside)."""
    return (
        res.status in ("ok", "needs_review")
        and not any(x.level == "warn" and x.code != "overlaps_recording" for x in res.reasons)
        and res.confidence >= MIN_CONFIDENCE
        # a short recording can be ok on 3 or 4 check points (service.points_needed)
        and (sum(w.inlier for w in res.windows) >= MIN_INLIER_WINDOWS
             or (res.status == "ok" and not any(x.code == "placed_by_clock" for x in res.reasons)))
    )


def _signed(x: float) -> str:
    if abs(x) < 0.05:
        return "0.0"
    return f"{x:+.1f}".replace("-", "\u2212")


def _placed_by_clock_reason(delta: float):
    if abs(delta) < 0.05:
        return _reason(
            "placed_by_clock", "Matches camera clock",
            "Audio match agrees with where this camera's clock puts it.", "info",
        )
    return _reason(
        "placed_by_clock", "Placed using camera clock",
        f"Matched near where this camera's clock puts it, {_signed(delta)} s from the first guess.",
        "info",
    )


def _fmt_dur(seconds: float) -> str:
    return f"{seconds:.1f} s" if seconds < 60 else fmt_mss(seconds)


def _place_one(
    rec: Recording,
    res: SyncResult,
    model: ClockModel,
    master: np.ndarray,
    load: Callable[[Recording], np.ndarray],
    fps: float,
) -> SyncResult | None:
    p = model.predict(rec)
    start = res.offset_s + res.nudge_s
    sure = [w.score for w in res.windows if w.inlier and w.score >= AGREE_MIN_SCORE]
    ambiguous = any(x.code == "ambiguous_match" for x in res.reasons)
    all_agree = all(w.inlier for w in res.windows if w.score >= MIN_WINDOW_SCORE)
    if abs(start - p) <= AGREE_S and len(sure) >= 2 and all_agree and not ambiguous:
        # Audio agrees with itself and with the clock: being short is no longer a doubt.
        # Every usable window must agree: a dissenting one sends it to the fresh search.
        # A result flagged "music repeats" never takes this path: its windows may all sit on
        # the same wrong repeat (their peak ratios aren't stored), so fresh windows with the
        # repeat guard below decide instead.
        kept = [x for x in res.reasons if x.code not in _SETTLED]
        status = "needs_review" if any(x.level == "warn" for x in kept) else "ok"
        if kept == res.reasons and status == res.status:
            return None
        return res.model_copy(update={"reasons": kept, "status": status})

    if len(model.anchors) < 2:
        return None  # one anchor may confirm a placement, never move one
    others = [x for x in res.reasons if x.code not in _SETTLED]
    disagrees = res.model_copy(update={
        "status": "needs_review",
        "reasons": others + [_reason(
            "clock_disagrees", "Camera clock disagrees",
            f"Audio match is {_signed(start - p)} s from where this camera's clock puts it; "
            "the clock may have jumped.",
            "warn",
        )],
    })
    if _strong(res) and abs(start - p) > SEARCH_S:
        return disagrees  # the audio is sure of somewhere else: never move it

    audio = load(rec)
    dur = len(audio) / SYNC_SR
    found = _windows(master, audio, p)
    windows: list[Window] = [(t, o, sc) for t, o, sc, _ in found]
    keep = {"master_path": res.master_path, "master_mtime_ns": res.master_mtime_ns,
            "decision_rev": res.decision_rev}

    if len(found) == 1:
        _, off, score, _ = found[0]
        fit = (off, 0.0, [True]) if score >= SINGLE_MIN_SCORE else None
    else:
        fit = _fit(windows, fps, model.drift_ppm)

    repeat_ratio: float | None = None
    if fit is not None:
        # Every ok placement must pick one lag clearly: in music that repeats within the
        # search range, all windows can agree on the wrong repeat.
        ratio = float(np.median([w[3] for w, ok in zip(found, fit[2]) if ok]))
        if ratio < SINGLE_MIN_RATIO:
            repeat_ratio, fit = ratio, None

    if fit is not None and _strong(res) and not any(x.code == "overlaps_recording" for x in res.reasons):
        # Two audio analyses must agree on the whole line, not just its start: compare the old
        # and fresh lines at both ends of the recording. Disagreement: never move a strong result
        # quietly (e.g. the clock's lag vs a competing repeat, or the same start with another
        # drift). An overlapping one may be re-placed (spec goal 4).
        d_off = fit[0] - start
        d_end = d_off + (fit[1] - res.drift_ppm) * 1e-6 * dur
        if max(abs(d_off), abs(d_end)) > 0.5 / fps:
            return disagrees
        # Agreement: keep the old result's own offset and drift; only the reasons change.
        kept = [x for x in res.reasons if x.code not in _SETTLED]
        reasons = kept + [_placed_by_clock_reason(0.0)]
        status = "needs_review" if any(x.level == "warn" for x in kept) else "ok"
        return res.model_copy(update={"reasons": reasons, "status": status})

    if fit is not None:
        # on the first sound to reach the mic, as the camera's other recordings are
        if len(windows) >= 3:
            same = one_arrival(master, audio, SYNC_SR, windows, fit[0], fit[1] * 1e-6, WIN_S, SAME_SOUND_S, MIN_WINDOW_SCORE)
            if same is not windows and (again := _fit(same, fps, model.drift_ppm)) is not None:
                windows, fit = same, again
        elif (direct := clip_arrival(master, audio, SYNC_SR, fit[0], fit[1] * 1e-6, find_drift=False)) is not None:
            windows = [(t, direct[0] + t * direct[1] if ok else o, sc) for (t, o, sc), ok in zip(windows, fit[2])]
            fit = (direct[0], fit[1], fit[2])
        a, d_ppm, flags = fit
        inl_scores = [w[2] for w, ok in zip(windows, flags) if ok]
        confidence = sum(flags) / len(windows) * float(np.median(inl_scores))
        return SyncResult(
            offset_s=a, drift_ppm=d_ppm, confidence=float(confidence), status="ok",
            reasons=[_placed_by_clock_reason(a - start)],
            windows=[SyncWindow(rec_t=t, offset_s=o, score=sc, inlier=ok)
                     for (t, o, sc), ok in zip(windows, flags)],
            sync_version=SYNC_VERSION,
            **keep,
        )

    if _strong(res):
        return disagrees
    reasons = [x for x in others if x.code not in ("low_agreement", "ambiguous_match")]
    if repeat_ratio is not None or any(x.code == "ambiguous_match" for x in res.reasons):
        old = [x for x in res.reasons if x.code == "ambiguous_match"]
        reasons += old or [_reason(
            "ambiguous_match", "Music repeats; match unsure",
            f"The best match is only {repeat_ratio:.1f}\u00d7 stronger than the next.",
            "warn",
        )]
    evidence = any(w.inlier and w.score >= MIN_WINDOW_SCORE for w in res.windows)
    if abs(start - p) <= AGREE_S and evidence:
        # Weak audio that agrees with the clock: keep the audio's offset, ask for a look.
        at = start
        why = _reason(
            "clock_estimate_only", "Weak match; clock agrees",
            "Weak sound match, consistent with the camera clock; check it by eye.",
            "warn",
        )
    elif len(found) == 1:
        at = p
        why = _reason(
            "clock_estimate_only", "Very short; placed by clock",
            f"Only {_fmt_dur(dur)} of audio; placed where the camera clock puts it (\u00b10.5 s). "
            "Check it by eye.",
            "warn",
        )
    else:
        at = p
        why = _reason(
            "clock_estimate_only", "Placed by clock; unconfirmed",
            f"The audio couldn't confirm it, so it sits where this camera's clock puts it "
            f"(\u00b10.5 s), {_signed(p - start)} s from the first guess.",
            "warn",
        )
    kept_old = at == start
    return SyncResult(
        offset_s=res.offset_s if kept_old else float(p),
        drift_ppm=res.drift_ppm if kept_old else 0.0,
        confidence=res.confidence if kept_old else 0.0,
        status="needs_review",
        reasons=reasons + [why],
        windows=res.windows if kept_old else
        [SyncWindow(rec_t=t, offset_s=o, score=sc, inlier=False) for t, o, sc in windows],
        nudge_s=res.nudge_s if kept_old else 0.0,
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
        and (cur[r.id].status in ("ok", "needs_review") or any(x.code == "music_not_heard" for x in cur[r.id].reasons))
        and cur[r.id].decision_rev == 0
        and not r.offline
        and r.media
        and all(m.has_audio for m in r.media)
        and _clock_s(r) is not None
    ]
    new = dict(cur)
    for i, rec in enumerate(targets):
        on_progress(i / max(1, len(targets)), f"Placing {_name(rec)}")
        placed = _place_one(rec, cur[rec.id], model, master_audio, rec_audio_loader, fps)
        if placed is not None:
            new[rec.id] = placed
    on_progress(1.0, "done")
    reviewed = review_camera(camera, new)
    ids = {r.id for r in camera.recordings}
    return {rid: res for rid, res in reviewed.items() if rid in ids and res != cur.get(rid)}
