"""Post-sync review: reasons helpers and same-camera overlap detection (pure)."""

from __future__ import annotations

import re

from boothsync.project.models import Camera, RoomSound, SyncReason, SyncResult

OVERLAP_S = 0.5


def fmt_mss(seconds: float) -> str:
    s = max(0, int(round(seconds)))
    return f"{s // 60}:{s % 60:02d}"


def _span(sync: SyncResult, duration_s: float) -> tuple[float, float]:
    from boothsync.sync.service import to_master  # service imports this module

    return to_master(sync, 0.0), to_master(sync, duration_s)


def _name(rec) -> str:
    return rec.files[0].replace("\\", "/").rsplit("/", 1)[-1] if rec.files else rec.id


_ORDINALS = ("1st", "2nd", "3rd")


def _stem(rec) -> str:
    return re.sub(r"\.[^.]+$", "", _name(rec))


def _folders(rec) -> list[str]:
    """Parent folders of the first file, nearest first."""
    if not rec.files:
        return []
    return [p for p in rec.files[0].replace("\\", "/").split("/")[:-1] if p][::-1]


def _disambiguate(rec, group: list, sync: dict[str, SyncResult]) -> str:
    """Mirror of the UI's recordingLabel: the shortest folder chain that is unique within the
    group, else a stable ordinal by master start, then id."""
    chains = [_folders(r) for r in group]
    for k in range(1, max(len(c) for c in chains) + 1):
        labels = ["/".join(reversed(c[:k])) for c in chains]
        if all(lab and labels.count(lab) == 1 for lab in labels):
            return labels[group.index(rec)]

    def start(r) -> float:
        from boothsync.sync.service import to_master  # service imports this module

        return to_master(sync[r.id], 0.0) if r.id in sync else float("inf")

    n = sorted(group, key=lambda r: (start(r), r.id)).index(rec)
    return _ORDINALS[n] if n < len(_ORDINALS) else f"{n + 1}th"


def label_in_camera(rec, camera: Camera | RoomSound, sync: dict[str, SyncResult]) -> str:
    """A recording's name in a sentence. When another recording of this camera has the same
    stem (two cards, both GX010001), "GX010001 (Card B)", as the UI's stemText; else the file name."""
    stem = _stem(rec).lower()
    group = [r for r in camera.recordings if _stem(r).lower() == stem]
    if len(group) < 2 or rec not in group:
        return _name(rec)
    return f"{_stem(rec)} ({_disambiguate(rec, group, sync)})"


def review_camera(camera: Camera | RoomSound, sync: dict[str, SyncResult]) -> dict[str, SyncResult]:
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
                        f"This {'recorder' if isinstance(camera, RoomSound) else 'camera'} can't record two clips at once; "
                        f"{label_in_camera(loser, camera, sync)} overlaps "
                        f"{label_in_camera(other, camera, sync)} by {overlap:.1f} s."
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
        had = len(kept) != len(cur.reasons)  # it carried an overlap reason
        status, before = cur.status, cur.pre_overlap_status
        if fresh:
            status = "needs_review"
            if not had:
                before = cur.status  # first flag: remember what to go back to
        elif had and status == "needs_review":
            # The overlap is gone. needs_review is only ever kept with a warn reason left.
            if any(x.level == "warn" for x in kept):
                pass
            elif _clean(cur, kept) or any(x.code == "placed_by_clock" for x in kept):
                status = "ok"  # the overlap was the only thing wrong with it
            elif before is not None:
                status = before  # what it was before the overlap was flagged
        reasons = kept + mine
        if (status == "needs_review" and not any(x.level == "warn" for x in reasons)
                and (reasons or cur.decision_rev > 0)):
            # Nothing left to listen for (e.g. Undo of an Accept restored needs_review after
            # the overlap it was about went away). A reasonless, undecided result is from
            # before reasons were recorded: its doubt stays.
            status = before if before not in (None, "needs_review") else "ok"
        if not mine:
            before = None
        if (reasons != cur.reasons or status != cur.status or accepted != cur.accepted_overlaps
                or before != cur.pre_overlap_status):
            out[r.id] = cur.model_copy(update={
                "reasons": reasons, "status": status, "accepted_overlaps": accepted,
                "pre_overlap_status": before,
            })
    return out


def _clean(res: SyncResult, kept: list[SyncReason]) -> bool:
    """True when the result passes its own rules without the overlap."""
    from boothsync.sync.service import MIN_CONFIDENCE, MIN_INLIER_WINDOWS

    return (
        not any(x.level == "warn" for x in kept)
        and res.confidence >= MIN_CONFIDENCE
        and sum(w.inlier for w in res.windows) >= MIN_INLIER_WINDOWS
    )
