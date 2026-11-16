from fastapi import APIRouter, Depends
from pydantic import BaseModel

from setcut.api.services import ApiError, Services, find_recording, get_services
from setcut.jobs.queue import Job
from setcut.project.models import Project, SyncResult
from setcut.sync.service import apply_nudge, set_manual_offset

router = APIRouter(prefix="/api/projects/{project_id}/sync")



class Nudge(BaseModel):
    delta_s: float


class ManualOffset(BaseModel):
    offset_s: float


@router.post("")
def resync_all(project_id: str, svc: Services = Depends(get_services)) -> list[Job]:
    project = svc.load(project_id)
    if project.master_audio is None:
        raise ApiError(400, {"error": "no_master"})
    return svc.sync_recordings(project)


@router.post("/{rec_id}/nudge")
def nudge(project_id: str, rec_id: str, body: Nudge, svc: Services = Depends(get_services)) -> SyncResult:
    def apply(p: Project) -> SyncResult:
        find_recording(p, rec_id)
        current = p.sync.get(rec_id)
        if current is None:
            raise KeyError(f"recording {rec_id} has no sync result yet")
        p.sync[rec_id] = apply_nudge(current, body.delta_s)
        return p.sync[rec_id]

    return svc.mutate(project_id, apply)


@router.put("/{rec_id}")
def manual(project_id: str, rec_id: str, body: ManualOffset, svc: Services = Depends(get_services)) -> SyncResult:
    def apply(p: Project) -> SyncResult:
        find_recording(p, rec_id)
        p.sync[rec_id] = set_manual_offset(body.offset_s)
        return p.sync[rec_id]

    return svc.mutate(project_id, apply)
