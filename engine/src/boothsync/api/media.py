import mimetypes
import subprocess
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, Query
from fastapi.responses import FileResponse, Response
from starlette.background import BackgroundTask

from boothsync.api.colour import known, looks_now
from boothsync.api.edit import get_edit_service
from boothsync.api.edit_service import EditService
from boothsync.api.services import ApiError, Services, find_recording, get_services
from boothsync.grade import key, look_filters, shown_look
from boothsync.media.ffmpeg import AS_JPEG, FFmpegError
from boothsync.media.audio_clip import CLIP_SR, MAX_CLIP_S, clip_samples, to_wav
from boothsync.media.envelope import MAX_ENV_S, window_envelope
from boothsync.media.probe import probe_file
from boothsync.aim import look_in, view_then
from boothsync.media.sphere import view_filter, view_name, wide_of
from boothsync.media.waveform import peaks, peaks_with_bands

router = APIRouter(prefix="/api/projects/{project_id}")
STILL_OF_360 = (1920, 1080)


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
    res = _file(path, "audio/flac" if path.suffix == ".flac" else "video/mp4")
    res.headers["Cache-Control"] = "private, no-cache"  # made again under the same address when its colour changes
    return res


@router.get("/originals/{rec_id}/{n}")
def stream_original(project_id: str, rec_id: str, n: int, svc: Services = Depends(get_services)) -> FileResponse:
    """File `n` of a camera's recording as it was filmed, to watch until its preview is made. Only read."""
    rec = next((r for c in svc.load(project_id).cameras for r in c.recordings if r.id == rec_id), None)
    if rec is None or not 0 <= n < len(rec.files):
        raise ApiError(404, {"error": "not_found", "detail": "no such file in this project"})
    path = Path(rec.files[n])
    if not path.is_file():
        raise ApiError(404, {"error": "not_found", "detail": "the file is offline"})
    # a .mov is refused by its own type, and is the same kind of file inside
    res = _file(path, "video/mp4")
    res.headers["Cache-Control"] = "private, no-cache"
    return res


@router.get("/proxies/{rec_id}/still")
def proxy_still(project_id: str, rec_id: str, t: float = Query(..., ge=0.0, le=86400.0), v: str | None = None,
                aspect: float = Query(16 / 9, ge=0.3, le=4.0),
                svc: Services = Depends(get_services), es: EditService = Depends(get_edit_service)) -> FileResponse:
    """The JPEG of recording time `t` (s) from the proxy, in the colour the export gives it: a held frame, where no
    camera has picture (boothsync.edit.picture). Written once under analysis/stills; made again when the proxy is.
    `v`: the name of that colour (a camera's `live`), so nothing has to be worked out for it.
    `aspect`: the shape of the frame a 360 camera's view is made for; the picture is 16:9, with that in its middle."""
    project = svc.load(project_id)
    rec = find_recording(project, rec_id)
    pdir = svc.store.project_dir(project_id)
    proxies = (pdir / "proxies").resolve()
    src = Path(rec.proxy_path).resolve() if rec.proxy_path else None
    if src is None or not src.is_relative_to(proxies) or not src.is_file():
        raise ApiError(404, {"error": "not_found", "detail": "proxy not ready"})
    t = min(t, max(0.0, rec.duration_s - 0.05))
    look = known(es, svc, project_id, v)
    if look is None and v != "as-is":  # as the preview is (ui/src/lib/liveColour.ts AS_IS)
        now = looks_now(es, project_id, project).get(rec.id)
        look = shown_look(rec, now) if now is not None else None
    view = view_then(project, rec, t)
    view = view and wide_of(view, aspect)
    out = pdir / "analysis" / "stills" / f"{rec.id}-{int(round(t * 1000))}{f'-{key(look)}' if look else ''}{f'-{view_name(view)}' if view else ''}-601.jpg"
    # a preview made again (its camera's colour changed) has other frames
    if not out.is_file() or out.stat().st_mtime < src.stat().st_mtime:
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_suffix(".part.jpg")
        try:
            with tempfile.TemporaryDirectory(prefix="boothsync-still-") as made:
                look = look and look_in(look, rec, view).at(t)
                size = probe_file(src) if look and (any(look.detail.drawn) or look.areas) else None
                colour = look_filters(look, Path(made), size.width or 1920, size.height or 1080, grain=False) if size else look_filters(look, Path(made), 1920, 1080)
                subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-ss", f"{t:.3f}", "-i", str(src),
                                "-frames:v", "1", "-vf", ",".join([*([view_filter(view, *STILL_OF_360)] if view else []), *colour, AS_JPEG]), "-q:v", "3", str(tmp)], check=True, capture_output=True, timeout=30)
            tmp.replace(out)
            _keep_newest(out.parent)
        except (OSError, subprocess.SubprocessError) as exc:
            tmp.unlink(missing_ok=True)
            raise ApiError(422, {"error": "still_failed", "detail": str(exc)}) from None
    return FileResponse(out, media_type="image/jpeg", headers={"Cache-Control": "private, no-cache"})


MAX_STILLS = 400  # an edit holds a handful; every colour tried on them made another


def _keep_newest(folder: Path) -> None:
    dated = []
    for f in folder.glob("*.jpg"):
        try:
            dated.append((f.stat().st_mtime_ns, f))
        except OSError:
            pass  # another request's, gone meanwhile
    for _, f in sorted(dated, reverse=True)[MAX_STILLS:]:
        f.unlink(missing_ok=True)


MAX_PART_S = 60.0
DAY_S = 86400.0  # no time asked for is further out; not a number is refused with it


def _picture(svc: Services, project_id: str, rec_id: str) -> Path:
    src = Path(stream_proxy(project_id, rec_id, svc).path)
    if src.suffix != ".mp4":
        raise ApiError(404, {"error": "not_found", "detail": "no picture in this proxy"})
    return src


@router.get("/proxies/{rec_id}/key")
def proxy_key(project_id: str, rec_id: str, t: float = Query(..., ge=0.0, le=86400.0), svc: Services = Depends(get_services)) -> dict:
    """{t}: the key frame of the proxy at or before recording time `t`: where a part of it can begin (/part)."""
    src = _picture(svc, project_id, rec_id)
    try:
        # the seek lands on that key frame, so the first packet read is it
        out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0",
                              "-read_intervals", f"{t:.6f}%+#1", str(src)], check=True, capture_output=True, text=True, timeout=30)
        return {"t": float(out.stdout.split()[0].rstrip(","))}
    except (OSError, ValueError, IndexError, subprocess.SubprocessError) as exc:
        raise ApiError(422, {"error": "part_failed", "detail": str(exc)}) from None


@router.get("/proxies/{rec_id}/part")
def proxy_part(project_id: str, rec_id: str, start: float = Query(..., ge=0.0, le=86400.0), end: float = Query(..., gt=0.0, le=86400.0),
               svc: Services = Depends(get_services)) -> FileResponse:
    """The proxy's picture over [start, end] of recording time, as a small MP4 of its own (copied, not made again; at most
    MAX_PART_S). `start` is a key frame's time (/key); from any other the file begins on the key frame before it.

    For a short preview beside the timeline's own players: small enough to be read whole, so its connection is let go. A
    browser has six per address, and those players hold most of them for as long as they are on screen."""
    if end <= start or end - start > MAX_PART_S + 1e-9:
        raise ApiError(400, {"error": "bad_range", "detail": f"end must be after start, by at most {MAX_PART_S:g} s"})
    src = _picture(svc, project_id, rec_id)
    tmp = tempfile.TemporaryDirectory(prefix="boothsync-part-")
    out = Path(tmp.name) / "part.mp4"
    try:
        # a hair after the key frame, so rounding can't pick the one before
        subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-v", "error", "-y", "-ss", f"{start + 0.0005:.6f}", "-i", str(src),
                        "-t", f"{end - start:.3f}", "-map", "0:v:0", "-c", "copy", "-movflags", "+faststart", str(out)],
                       check=True, capture_output=True, timeout=30)
    except (OSError, subprocess.SubprocessError) as exc:
        tmp.cleanup()
        raise ApiError(422, {"error": "part_failed", "detail": str(exc)}) from None
    return FileResponse(out, media_type="video/mp4", headers={"Cache-Control": "no-store"}, background=BackgroundTask(tmp.cleanup))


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
def audio_clip(project_id: str, source: str, start: float = Query(ge=-DAY_S, le=DAY_S), end: float = Query(ge=-DAY_S, le=DAY_S), svc: Services = Depends(get_services)) -> Response:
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
    start: float = Query(ge=0, le=DAY_S),
    end: float = Query(gt=0, le=DAY_S),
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
    start: float = Query(ge=-DAY_S, le=DAY_S),
    end: float = Query(ge=-DAY_S, le=DAY_S),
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
