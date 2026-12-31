from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from boothsync.api.services import ApiError, Services, find_recording, get_services, review_camera_of
from boothsync.jobs.queue import Job
from boothsync.project.models import Project, SyncResult
from boothsync.project.sync_state import current_result, master_stamp
from boothsync.sync.service import apply_nudge, set_manual_offset

router = APIRouter(prefix="/api/projects/{project_id}/sync")

# No recording sits further than this from the music. A bound also keeps nudges, which add up, from running to infinity.
FURTHEST_S = 7 * 24 * 3600.0


class Nudge(BaseModel):
    delta_s: float = Field(ge=-FURTHEST_S, le=FURTHEST_S, allow_inf_nan=False)


class ManualOffset(BaseModel):
    offset_s: float = Field(ge=-FURTHEST_S, le=FURTHEST_S, allow_inf_nan=False)


def _require_master(project: Project) -> None:
    """400 unless the master is set and on disk: a job without it can only fail, and a failed
    job turns a good row into "couldn't sync"."""
    if project.master_audio is None:
        raise ApiError(400, {"error": "no_master"})
    if project.master_offline:
        raise ApiError(400, {"error": "master_offline", "path": project.master_audio.path})


@router.post("")
def resync_all(project_id: str, svc: Services = Depends(get_services)) -> list[Job]:
    """Offline recordings are skipped (sync_recordings); the rest are queued."""
    project = svc.load(project_id)
    _require_master(project)
    return svc.sync_recordings(project, skip_manual=True)


@router.post("/{rec_id}")
def resync_one(project_id: str, rec_id: str, svc: Services = Depends(get_services)) -> Job:
    project = svc.load(project_id)
    rec = find_recording(project, rec_id)
    _require_master(project)
    if rec.offline:
        raise ApiError(400, {"error": "recording_offline", "rec_id": rec_id})
    return svc.resync(project_id, rec_id)


@router.post("/{rec_id}/accept")
def accept(project_id: str, rec_id: str, svc: Services = Depends(get_services)) -> SyncResult:
    return svc.accept_sync(project_id, rec_id)


@router.post("/{rec_id}/unaccept")
def unaccept(project_id: str, rec_id: str, svc: Services = Depends(get_services)) -> SyncResult:
    return svc.unaccept_sync(project_id, rec_id)


@router.post("/{rec_id}/nudge")
def nudge(project_id: str, rec_id: str, body: Nudge, svc: Services = Depends(get_services)) -> SyncResult:
    rec_id = svc.lead(project_id, rec_id)

    def apply(p: Project) -> SyncResult:
        find_recording(p, rec_id)
        current = current_result(p, rec_id)
        if current is None or current is not p.sync.get(rec_id):  # stale: nothing to nudge
            raise KeyError(f"recording {rec_id} has no sync result yet")
        p.sync[rec_id] = apply_nudge(current, body.delta_s)
        review_camera_of(p, rec_id)
        return p.sync[rec_id]

    return svc.mutate(project_id, apply)


@router.put("/{rec_id}")
def manual(project_id: str, rec_id: str, body: ManualOffset, svc: Services = Depends(get_services)) -> SyncResult:
    rec_id = svc.lead(project_id, rec_id)

    def apply(p: Project) -> SyncResult:
        find_recording(p, rec_id)
        p.sync[rec_id] = set_manual_offset(
            body.offset_s, p.sync[rec_id].decision_rev if rec_id in p.sync else 0
        ).model_copy(update=master_stamp(p.master_audio))
        review_camera_of(p, rec_id)
        return p.sync[rec_id]

    return svc.mutate(project_id, apply)
