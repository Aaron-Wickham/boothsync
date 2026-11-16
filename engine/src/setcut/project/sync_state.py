"""Which master a sync result belongs to.

A SyncResult records the master file it was computed against (path + mtime). A result whose
master is not the project's current master is stale: it is reported as "pending" and never
used for playback mapping. Results from before this was recorded (no master_path) are
trusted as current.
"""

from __future__ import annotations

from pathlib import Path

from .models import MediaInfo, Project, SyncResult


def _mtime_ns(path: str) -> int | None:
    try:
        return Path(path).stat().st_mtime_ns
    except OSError:
        return None


def master_stamp(master: MediaInfo | None) -> dict:
    """SyncResult fields naming `master` (as it is on disk now)."""
    if master is None:
        return {"master_path": None, "master_mtime_ns": None}
    return {"master_path": master.path, "master_mtime_ns": _mtime_ns(master.path)}


def pending_result() -> SyncResult:
    return SyncResult(offset_s=0.0, drift_ppm=0.0, confidence=0.0, status="pending")


def is_stale(res: SyncResult, master: MediaInfo | None) -> bool:
    if res.master_path is None:
        return False  # recorded before results named their master
    if master is None or res.master_path != master.path:
        return True
    if res.master_mtime_ns is None:
        return False
    now = _mtime_ns(master.path)
    return now is not None and now != res.master_mtime_ns  # offline master: path decides


def current_result(project: Project, rec_id: str) -> SyncResult | None:
    """The recording's result as it should be reported: stale results read as pending."""
    res = project.sync.get(rec_id)
    if res is None or not is_stale(res, project.master_audio):
        return res
    return pending_result().model_copy(
        update={"master_path": res.master_path, "master_mtime_ns": res.master_mtime_ns}
    )


def current_sync(project: Project) -> dict[str, SyncResult]:
    return {rid: current_result(project, rid) for rid in project.sync}  # type: ignore[misc]
