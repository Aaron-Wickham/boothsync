import mimetypes
from pathlib import Path

from fastapi import APIRouter, Depends, Query
from fastapi.responses import FileResponse, Response

from setcut.api.services import ApiError, Services, find_recording, get_services
from setcut.media.ffmpeg import FFmpegError
from setcut.media.audio_clip import CLIP_SR, MAX_CLIP_S, clip_samples, to_wav
from setcut.media.envelope import MAX_ENV_S, window_envelope
from setcut.media.waveform import peaks, peaks_with_bands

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


def _audio_source(svc: Services, project_id: str, source: str) -> Path:
    """The file whose audio `source` names: the master, or a recording's proxy (or its only
    source file while the proxy is not ready). 404 when missing."""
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
    return path


@router.get("/audio")
def audio_clip(project_id: str, source: str, start: float, end: float, svc: Services = Depends(get_services)) -> Response:
    """16-bit PCM mono WAV (48 kHz) of exactly [start, end] seconds, at most 30 s.

    Same time convention as /waveform: MASTER time for `source=master`, the recording's own
    time for `source=<rec_id>`. Times outside the media (including a negative start) are
    silence, so the clip's first sample is always `start`.
    """
    if end <= start:
        raise ApiError(400, {"error": "bad_range", "detail": "end must be greater than start"})
    if end - start > MAX_CLIP_S + 1e-9:
        raise ApiError(400, {"error": "bad_range", "detail": f"at most {MAX_CLIP_S:g} s per clip"})
    path = _audio_source(svc, project_id, source)
    try:
        samples = clip_samples(path, start, end, CLIP_SR)
    except FFmpegError as exc:
        raise ApiError(422, {"error": "audio_failed", "detail": exc.stderr_tail}) from None
    return Response(to_wav(samples, CLIP_SR), media_type="audio/wav")


@router.get("/waveform")
def waveform(
    project_id: str,
    source: str,
    start: float = Query(ge=0),
    end: float = Query(gt=0),
    points: int = Query(default=1000, ge=1, le=4000),
    bands: bool = False,
    svc: Services = Depends(get_services),
) -> dict:
    """Min/max peaks (`peaks` = 2*points floats: min0, max0, min1, ...) for [start, end] seconds.

    `bands=1` adds `bands: {low, mid, high}`, `points` floats each in [0, 1]: the bucket's RMS of
    that band (< 150 Hz, 150-2000 Hz, > 2000 Hz) normalised by the request's loudest bucket
    across all bands. Without it the response is `{"peaks"}` only.

    `source=master`: times are MASTER time (the master file's own timeline).
    `source=<rec_id>`: times are RECORDING time, i.e. the recording's own timeline. The UI
    maps master time with `to_recording(sync, master_t)` first. Decoded from the proxy
    when it exists, else from the recording's file when it is a single file.
    """
    if end <= start:
        raise ApiError(400, {"error": "bad_range", "detail": "end must be greater than start"})
    path = _audio_source(svc, project_id, source)
    try:
        if not bands:
            return {"peaks": peaks(path, start, end, points)}
        pk, by_band = peaks_with_bands(path, start, end, points)
        return {"peaks": pk, "bands": by_band}
    except FFmpegError as exc:
        raise ApiError(422, {"error": "waveform_failed", "detail": exc.stderr_tail}) from None


@router.get("/envelope")
def beat_envelope(
    project_id: str,
    source: str,
    start: float,
    end: float,
    points: int = Query(ge=2, le=4000),
    svc: Services = Depends(get_services),
) -> dict:
    """Onset envelope (kick/snare transients) of [start, end] as `points` values in 0..1, at most 60 s.

    Same sources and time convention as /waveform and /audio: MASTER time for `source=master`,
    RECORDING time for `source=<rec_id>`; outside the media is silence. Kick-band onset,
    normalised by max(window peak, half a typical kick) so each trace is scaled on its own but a
    kick-less window stays low; `peak_abs` is the raw kick-band peak before scaling (0 for
    silence); `full_peak_abs` is the window's full-band sample peak, for "is there audio" checks.
    """
    if end <= start:
        raise ApiError(400, {"error": "bad_range", "detail": "end must be greater than start"})
    if end - start > MAX_ENV_S + 1e-9:
        raise ApiError(400, {"error": "bad_range", "detail": f"at most {MAX_ENV_S:g} s per request"})
    path = _audio_source(svc, project_id, source)
    try:
        values, peak_abs, full_peak_abs = window_envelope(path, start, end, points)
        return {"values": values, "peak_abs": peak_abs, "full_peak_abs": full_peak_abs}
    except FFmpegError as exc:
        raise ApiError(422, {"error": "envelope_failed", "detail": exc.stderr_tail}) from None
