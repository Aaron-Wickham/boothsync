from fastapi import APIRouter, Depends, Request

from boothsync.api.services import Services, get_services
from boothsync.jobs.queue import Job
from boothsync.room import row_name, sound_rows

router = APIRouter(prefix="/api/jobs")

# what each kind of job is doing, in the screens' words (ui/src/lib/jobs.ts)
TITLES = {
    "import": "Importing footage",
    "proxy": "Making a proxy",
    "sync": "Syncing",
    "probe": "Reading footage",
    "place": "Checking camera clocks",
    "analyze": "Music analysis",
    "video": "Checking footage",
    "people": "Finding people",
    "follow": "Finding the DJ",
    "tracks": "Finding tracks",
    "render": "Saving the video",
    "library": "Indexing your music folder",
    "history": "Importing DJ history",
    "lookup": "Looking up songs online",
    "join": "Joining the music",
    "split": "Making a set's project",
    "light": "Finding light changes",
}


def _targets(svc: Services, project_id: str) -> dict[str, str]:
    """Camera and recording ids -> the camera's label, for the titles ({} when the project can't be read)."""
    try:
        project = svc.store.load(project_id)
    except (OSError, ValueError, KeyError):
        return {}
    out: dict[str, str] = {}
    for cam in sound_rows(project):
        name = cam.label if getattr(cam, "angle_of", None) else row_name(cam)
        out[cam.id] = name
        for rec in cam.recordings:
            out[rec.id] = name
    return out


@router.get("")
def active_jobs(request: Request, svc: Services = Depends(get_services)) -> list[dict]:
    """Work under way in every project: queued and running jobs, and exports being written (a request,
    not a job: `kind` "export"). Each with `project_name` and a `title` in plain words ("Syncing Cam 2"),
    oldest first. The desktop app asks this before quitting."""
    jobs = svc.jobs.active()
    exports = request.app.state.exports.active()
    names = svc.store.names()
    targets: dict[str, dict[str, str]] = {}
    out: list[dict] = []
    for job in jobs:
        if job.project_id not in targets:
            targets[job.project_id] = _targets(svc, job.project_id)
        where = targets[job.project_id].get(job.target or "")
        title = TITLES.get(job.kind, "Working")
        if job.kind == "render":
            title = {"audio": "Saving the sound", "graded": f"Making {job.label or 'graded clips'}"}.get(job.target or "", title)
        out.append({**job.model_dump(), "project_name": names.get(job.project_id, ""),
                    "title": f"{title}: {where}" if where else title})
    for e in exports:
        out.append({"id": e.id, "kind": "export", "project_id": e.project_id, "target": None, "status": "running",
                    "progress": 0.0, "message": "", "error": None,
                    "project_name": names.get(e.project_id, ""), "title": e.title})
    return out


@router.post("/{job_id}/cancel")
def cancel_job(job_id: str, svc: Services = Depends(get_services)) -> Job:
    svc.job(job_id)  # NotFound -> 404
    svc.stop_job(job_id)
    return svc.jobs.get(job_id)


@router.post("/{job_id}/retry")
def retry_job(job_id: str, svc: Services = Depends(get_services)) -> Job:
    return svc.retry(job_id)
