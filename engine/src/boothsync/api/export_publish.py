"""What goes with a published set: the poster (YouTube's thumbnail, a Reel's cover) and the description.

Routes under /api/projects/{project_id}/export:
- GET  /poster?t=&clip_id=   the picture at master `t` as the video has it (JPEG, small, for the panel)
- POST /poster               {clip_id?, exists?} -> {path}: the picked poster, full size, on its own
- POST /description          {exists?} -> {path}: the YouTube description as a text file

The frame itself is picked in the settings (`poster_t`) or, for a clip, by the op set_poster.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, Query
from fastapi.responses import Response

from boothsync.api import export as ex, export_saving as saving
from boothsync.api.edit_service import Ctx, EditService, GenerateBody
from boothsync.api.media import DAY_S
from boothsync.api.services import ApiError, Services, get_services
from boothsync.clips import clip_views
from boothsync.export.clip import ClipExtras, clip_sequence, clip_window
from boothsync.export.full_set import full_set_sequence, sequence_window
from boothsync.export.posters import picked_frame
from boothsync.export.render import project_looks
from boothsync.export.timeline import ExportSequence
from boothsync.export.video import at_video_rate, cut_frame

router = APIRouter(prefix="/api/projects/{project_id}/export")

PREVIEW_W = 640  # px, the longer side


def picture_cut(es: EditService, pid: str, clip_id: str | None, video: bool = False) -> tuple[ExportSequence, Ctx, str, float]:
    """(the sequence without its sound, the edit's context, what it is of, the master time of its frame 0). `video`: at
    the saved video's frame rate."""
    try:
        edit, c = es.current(pid, clip_id)
    except ApiError as exc:
        if clip_id is None or exc.body["error"] != "no_edit":
            raise
        # a clip with no cuts of its own yet: made from the set's, as saving its video does
        es.generate(pid, GenerateBody.model_validate({"copy": True}), clip_id)
        edit, c = es.current(pid, clip_id)
    project = at_video_rate(c.project, "set" if clip_id is None else "clip") if video else c.project
    stills = saving.own_exports(c.project_dir) / "stills"
    if clip_id is None:
        s = project.export_settings
        colour = ex.colour_lumetri(project, edit.shots, c.a.music_span)
        try:
            seq = full_set_sequence(project, edit.shots, c.a, s, colour=colour, stills=stills, framed=ex.framed_for(project, c.project_dir))
            start = sequence_window(project, s, c.a.music_span)[0]
        except ValueError as exc:
            raise ex._too_short(exc) from None
        name = project.name
    else:
        try:
            set_shots = es.current(pid)[0].shots
        except ApiError:
            set_shots = []
        clip = next(x for x in project.clips if x.id == clip_id)
        extras = ClipExtras(colour=ex.colour_lumetri(project, set_shots, c.a.music_span))
        seq = clip_sequence(project, clip, edit, c.a, ex.people_of(project, c.project_dir), extras=extras, stills=stills, set_shots=set_shots,
                            frame=cut_frame(project, "clip"))
        start = clip_window(project, clip)[0]
        name = clip_views([clip], c.shown)[0].name
    return seq, c, name, start


def _picture(es: EditService, pid: str, t: float, clip_id: str | None, small: bool) -> tuple[bytes, Any, str]:
    """(the JPEG, the edit's context, what it is of)."""
    seq, c, name, start = picture_cut(es, pid, clip_id)
    project = c.project
    frame = round((t - start) * ex.fps_of(project))
    if not 0 <= frame < seq.duration:
        raise ApiError(400, {"error": "outside_video", "detail": "That moment isn't in the video."})
    width = round(PREVIEW_W * min(1.0, seq.width / seq.height)) if small else None
    img = picked_frame(seq, frame, project_looks(project, c.project_dir), ex.looks_folder(c.project_dir), width)
    if img is None:
        raise ApiError(409, {"error": "no_picture", "detail": "There's no picture at that moment. Is the camera's drive connected?"})
    return img, c, name


@router.get("/poster")
def poster(project_id: str, t: float = Query(ge=-DAY_S, le=DAY_S), clip_id: str | None = Query(None),
           es: EditService = Depends(ex.get_edit_service)) -> Response:
    img, _, _ = _picture(es, project_id, t, clip_id, True)
    return Response(img, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.post("/poster")
def save_poster(project_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service),
                svc: Services = Depends(get_services)) -> dict:
    pdir, project = svc.store.project_dir(project_id), svc.load(project_id)
    exists, clip_id = saving.exists_of(body), body.get("clip_id") if isinstance(body, dict) else None
    folder = saving.save_folder(project, pdir)
    if clip_id is None:
        t = project.export_settings.poster_t
    else:
        clip = next((x for x in project.clips if x.id == clip_id), None)
        if clip is None:
            raise ApiError(404, {"error": "unknown_clip", "detail": "That clip is no longer in the bank."})
        t = clip.poster_t
    if t is None:
        raise ApiError(409, {"error": "no_poster", "detail": "Pick a frame first."})
    if clip_id is None:
        saving.check_name(project, folder, f"{saving.stem_of(project)} poster.jpg", exists)
    img, _, name = _picture(es, project_id, t, clip_id, False)
    stem = (saving.stem_of(project) if clip_id is None
            else f"{saving.fit(saving.safe_name(project.name))} · {saving.fit(saving.safe_name(name))}")
    file = f"{stem} poster.jpg"
    if clip_id is not None:
        saving.check_name(project, folder, file, exists)
    return {"path": _write(project_id, project, folder, file, img, exists)}


@router.post("/description")
def save_description(project_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service),
                     svc: Services = Depends(get_services)) -> dict:
    exists = saving.exists_of(body)
    c = es.context(project_id)
    es.require_ready(c)
    try:
        chapters = ex.chapter_list(c.project, c.a, c.project.export_settings)
    except ValueError as exc:
        raise ex._too_short(exc) from None
    folder = saving.save_folder(c.project, svc.store.project_dir(project_id))
    file = f"{saving.stem_of(c.project)} description.txt"
    saving.check_name(c.project, folder, file, exists)
    text = ex.describe_set(c.project, chapters.text)["text"]
    return {"path": _write(project_id, c.project, folder, file, text.encode(), exists)}


def _write(pid: str, project, folder, file: str, data: bytes, exists: str) -> str:
    path = saving.target(project, folder, file, exists)
    try:
        if exists == "replace":
            saving.write_over(path, data)
        else:
            path = saving.write_new(path, data)
    except OSError as exc:
        raise saving.cannot_write(folder, exc) from None
    saving.remember(pid, path)
    return str(path)
