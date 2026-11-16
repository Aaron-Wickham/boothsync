from fastapi import APIRouter, Depends

from setcut.api.services import Services, get_services
from setcut.jobs.queue import Job

router = APIRouter(prefix="/api/jobs")


@router.post("/{job_id}/cancel")
def cancel_job(job_id: str, svc: Services = Depends(get_services)) -> Job:
    svc.jobs.get(job_id)  # KeyError -> 404
    svc.jobs.cancel(job_id)
    return svc.jobs.get(job_id)


@router.post("/{job_id}/retry")
def retry_job(job_id: str, svc: Services = Depends(get_services)) -> Job:
    return svc.retry(job_id)
