"""Post-sync review: reasons helpers and same-camera overlap detection (pure)."""

from __future__ import annotations

from setcut.project.models import Camera, SyncReason, SyncResult

OVERLAP_S = 0.5


def fmt_mss(seconds: float) -> str:
    s = max(0, int(round(seconds)))
    return f"{s // 60}:{s % 60:02d}"


def _span(sync: SyncResult, duration_s: float) -> tuple[float, float]:
    from setcut.sync.service import to_master  # service imports this module

    return to_master(sync, 0.0), to_master(sync, duration_s)


def _name(rec) -> str:
    return rec.files[0].replace("\\", "/").rsplit("/", 1)[-1] if rec.files else rec.id


def review_camera(camera: Camera, sync: dict[str, SyncResult]) -> dict[str, SyncResult]:
    """Re-evaluate one camera: flag the lower-confidence of any two recordings that overlap
    in master time (if one side is manual, the other side). Returns a new dict; untouched
    results are the same objects. Manual results are never changed."""
    out = dict(sync)
    live = [
        r for r in camera.recordings
        if r.id in sync and sync[r.id].status in ("ok", "needs_review", "manual")
    ]
    spans = {r.id: _span(sync[r.id], r.duration_s) for r in live}
    found: dict[str, list[SyncReason]] = {r.id: [] for r in live}
    for i, a in enumerate(live):
        for b in live[i + 1 :]:
            (a0, a1), (b0, b1) = spans[a.id], spans[b.id]
            overlap = min(a1, b1) - max(a0, b0)
            if overlap <= OVERLAP_S:
                continue
            ma, mb = sync[a.id].status == "manual", sync[b.id].status == "manual"
            if ma and mb:
                continue  # the user placed both: their call
            if ma or mb:
                # The user's placement wins: flag the other side, whatever its score.
                loser, other = (b, a) if ma else (a, b)
            else:
                ca, cb = sync[a.id].confidence, sync[b.id].confidence
                loser, other = (a, b) if (ca, a.duration_s) < (cb, b.duration_s) else (b, a)
            found[loser.id].append(
                SyncReason(
                    code="overlaps_recording",
                    short="Overlaps another clip",
                    detail=(
                        f"This camera can't record two clips at once; {_name(loser)} "
                        f"overlaps {_name(other)} by {overlap:.1f} s."
                    ),
                    level="warn",
                    ref_recording_id=other.id,
                )
            )
    for r in live:
        cur = sync[r.id]
        if cur.status == "manual":
            continue
        kept = [x for x in cur.reasons if x.code != "overlaps_recording"]
        mine = found[r.id]
        accepted = [x.detail for x in mine if x.detail in cur.accepted_overlaps]
        fresh = [x for x in mine if x.detail not in cur.accepted_overlaps]
        status = cur.status
        if fresh:
            status = "needs_review"
        elif len(kept) != len(cur.reasons) and status == "needs_review" and _clean(cur, kept):
            status = "ok"  # the overlap was the only thing wrong with it
        reasons = kept + mine
        if reasons != cur.reasons or status != cur.status or accepted != cur.accepted_overlaps:
            out[r.id] = cur.model_copy(
                update={"reasons": reasons, "status": status, "accepted_overlaps": accepted}
            )
    return out


def _clean(res: SyncResult, kept: list[SyncReason]) -> bool:
    """True when the result passes its own rules without the overlap."""
    from setcut.sync.service import MIN_CONFIDENCE, MIN_INLIER_WINDOWS

    return (
        not any(x.level == "warn" for x in kept)
        and res.confidence >= MIN_CONFIDENCE
        and sum(w.inlier for w in res.windows) >= MIN_INLIER_WINDOWS
    )
