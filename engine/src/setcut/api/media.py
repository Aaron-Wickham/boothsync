import mimetypes
from pathlib import Path

from fastapi import APIRouter, Depends, Query
from fastapi.responses import FileResponse

from setcut.api.services import ApiError, Services, find_recording, get_services
from setcut.media.ffmpeg import FFmpegError
from setcut.media.waveform import peaks

router = APIRouter(prefix="/api/projects/{project_id}")


def _file(path: Path, media_type: str | None = None) -> FileResponse:
    # FileResponse implements HTTP Range (206) itself.
    return FileResponse(path, media_type=media_type or mimetypes.guess_type(path.name)[0] or "application/octet-stream")


@router.get("/proxies/{rec_id}")
def stream_proxy(project_id: str, rec_id: str, svc: Services = Depends(get_services)) -> FileResponse:
    project = svc.load(project_id)
    rec = find_recording(project, rec_id)
    if not rec.proxy_path:
        raise ApiError(404, {"error": "not_found", "detail": "proxy not ready"})
    proxies = (svc.store.project_dir(project_id) / "proxies").resolve()
    path = Path(rec.proxy_path).resolve()
    if not path.is_relative_to(proxies):
        raise ApiError(403, {"error": "forbidden", "detail": "outside the project's proxies folder"})
    if not path.is_file():
        raise ApiError(404, {"error": "not_found", "detail": "proxy file missing"})
    return _file(path, "video/mp4")


@router.get("/master")
def stream_master(project_id: str, svc: Services = Depends(get_services)) -> FileResponse:
    project = svc.load(project_id)
    if project.master_audio is None:
        raise ApiError(404, {"error": "not_found", "detail": "no master audio"})
    path = Path(project.master_audio.path)
    if not path.is_file():
        raise ApiError(404, {"error": "not_found", "detail": "master audio is offline"})
    return _file(path)


@router.get("/waveform")
def waveform(
    project_id: str,
    source: str,
    start: float = Query(ge=0),
    end: float = Query(gt=0),
    points: int = Query(default=1000, ge=1, le=4000),
    svc: Services = Depends(get_services),
) -> dict:
    """Min/max peaks (`peaks` = 2*points floats: min0, max0, min1, ...) for [start, end] seconds.

    `source=master`: times are MASTER time (the master file's own timeline).
    `source=<rec_id>`: times are RECORDING time, i.e. the recording's own timeline. The UI
    maps master time with `to_recording(sync, master_t)` first. Decoded from the proxy
    when it exists, else from the recording's file when it is a single file.
    """
    if end <= start:
        raise ApiError(400, {"error": "bad_range", "detail": "end must be greater than start"})
    project = svc.load(project_id)
    if source == "master":
        if project.master_audio is None:
            raise ApiError(404, {"error": "not_found", "detail": "no master audio"})
        path = Path(project.master_audio.path)
    else:
        rec = find_recording(project, source)
        if rec.proxy_path and Path(rec.proxy_path).is_file():
            path = Path(rec.proxy_path)
        elif len(rec.files) == 1:
            path = Path(rec.files[0])
        else:
            raise ApiError(404, {"error": "not_found", "detail": "proxy not ready"})
    if not path.is_file():
        raise ApiError(404, {"error": "not_found", "path": str(path)})
    try:
        return {"peaks": peaks(path, start, end, points)}
    except FFmpegError as exc:
        raise ApiError(422, {"error": "waveform_failed", "detail": exc.stderr_tail}) from None
