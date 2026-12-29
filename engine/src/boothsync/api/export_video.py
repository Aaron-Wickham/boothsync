"""What a project's saved videos are made as: the full set's recipe and the one all its clips share.

Routes under /api/projects/{project_id}/export:
- GET  /video?for=set|clip      -> the recipe, what it comes to, what can't be picked here and why (export/video.py)
- PUT  /video                   {for, recipe} -> the same; `recipe` null: back to the one a new project starts with
- GET  /video/frame?for=&clip_id=&t=&w=&mark=   one finished frame, `t` seconds into the video, at its size (or `w` px
                                wide); `mark=false`: without its watermark;
                                `whole=true`: all the camera filmed, in its own shape
- POST /video/test              {for, clip_id?, t} -> a job: the 10 seconds from there, saved with the same settings

And the user's own presets, for every project, under /api/export-presets: POST {name, recipe}, PATCH and DELETE /{id}.
A watermark's images: POST /api/watermarks {path} -> {id, name, width, height}, GET /api/watermarks/{id} -> the PNG.
"""
from __future__ import annotations

import dataclasses
import threading
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Body, Depends, Query
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from boothsync import export_presets, watermarks
from boothsync.api import export as ex, export_features as features, export_saving as saving
from boothsync.api.edit_service import Ctx, EditService
from boothsync.api.export_framing import whole_picture
from boothsync.api.export_publish import picture_cut
from boothsync.api.media import DAY_S
from boothsync.api.services import ApiError, Services, get_services
from boothsync.api.steps import _stamp
from boothsync.export.clip import clip_window
from boothsync.export.extras import slice_sequence
from boothsync.export.mixdown import MixCancelled, seq_fps
from boothsync.export.posters import picked_frame
from boothsync.export.render import RenderCancelled, project_looks, render_mp4
from boothsync.export.video import shape_word, spec_of, video_view
from boothsync.jobs.queue import JobCancelled
from boothsync.project.models import Project, Recipe, framing_for

router = APIRouter(prefix="/api/projects/{project_id}/export/video")
presets = APIRouter(prefix="/api/export-presets")
images = APIRouter(prefix="/api/watermarks")

TEST_S = 10.0
Which = Literal["set", "clip"]


def _lengths(es: EditService, c: Ctx, which: str) -> list[float]:
    """How long each video would be; none yet without a song map."""
    if which == "clip":
        lengths = [clip_window(c.project, x)[1] for x in c.project.clips]
        return [s for s in lengths if ex._length_reason(s) is None]
    if c.a is None:
        return []
    s = c.project.export_settings
    try:
        eff = ex.effective(s, ex.limits(c.project, s, c.a.music_span), c.a.music_span)
    except ValueError:
        return []
    return [max(0.0, eff.end - eff.start)]


def _view(es: EditService, pid: str, which: str) -> dict:
    c = es.context(pid)
    v = video_view(c.project, which, _lengths(es, c, which), lambda s: ex.render_seconds(c.project, s.w, s.h, 1.0, s.hdr), export_presets.mine())
    if which == "set" and v["crops"]:
        found = es.svc.people_status(c.project)
        still = [x.label for x in c.project.cameras if framing_for(c.project, x.id).mode == "follow" and found.get(x.id) != "done"]
        if still:
            v["notes"].append(f"{still[0]} can't follow the DJ yet, so it holds still." if len(still) == 1 else f"{len(still)} cameras can't follow the DJ yet, so they hold still.")
    return v


@router.get("")
def get_video(project_id: str, which: Which = Query("set", alias="for"), es: EditService = Depends(ex.get_edit_service)) -> dict:
    return _view(es, project_id, which)


def _recipe(raw: Any) -> Recipe:
    try:
        return Recipe.model_validate(raw)
    except ValidationError as exc:
        err = exc.errors()[0]
        where = ".".join(str(x) for x in err.get("loc", ()))
        raise ApiError(400, {"error": "invalid_body", "detail": f"{where}: {err.get('msg')}"}) from None


@router.put("")
def put_video(project_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service),
              svc: Services = Depends(get_services)) -> dict:
    if not isinstance(body, dict) or set(body) != {"for", "recipe"} or body["for"] not in ("set", "clip"):
        raise ApiError(400, {"error": "invalid_body", "detail": 'Send {for: "set" | "clip", recipe}.'})
    recipe = None if body["recipe"] is None else _recipe(body["recipe"])

    def store(p: Project) -> None:
        if body["for"] == "set":
            p.export_settings = p.export_settings.model_copy(update={"video": recipe})
        else:
            p.clip_video = recipe

    svc.mutate(project_id, store)
    watermarks.remember(recipe and recipe.watermark)
    return _view(es, project_id, body["for"])


_CUTS: dict[tuple, tuple] = {}  # the last cut drawn from, for the next frame of it
_cuts_lock = threading.Lock()  # many frames are asked for at once: the first makes the cut, the others wait for it


def cut_for(es: EditService, pid: str, clip_id: str | None) -> tuple:
    folder = es.svc.store.project_dir(pid)
    with _cuts_lock:
        made = _CUTS.get((pid, clip_id, _stamp(folder)))
        if made is None:
            made = picture_cut(es, pid, clip_id, video=True)
            _CUTS.clear()
            _CUTS[(pid, clip_id, _stamp(folder))] = made  # (a clip's first cuts are made just now)
        return made


@router.get("/frame")
def frame(project_id: str, t: float = Query(ge=0, le=DAY_S), which: Which = Query("set", alias="for"), clip_id: str | None = Query(None),
          w: int | None = Query(None, ge=64, le=8192), mark: bool = Query(True), whole: bool = Query(False),
          es: EditService = Depends(ex.get_edit_service)) -> Response:
    seq, c, *_ = cut_for(es, project_id, clip_id if which == "clip" else None)
    n = min(round(t * seq_fps(seq.rate)), seq.duration - 1 if t <= seq.duration / seq_fps(seq.rate) + 0.5 else seq.duration)
    if n >= seq.duration:
        raise ApiError(400, {"error": "outside_video", "detail": "That moment isn't in the video."})
    if whole:  # all the camera filmed, for the framing to be set on
        seq = whole_picture(seq, n)
        spec = None
    else:
        spec = spec_of(c.project, which, seq.duration / seq_fps(seq.rate))
    if spec is not None and not mark:  # the window lays it over by itself while it is placed
        spec = dataclasses.replace(spec, mark=None)
    img = picked_frame(seq, n, project_looks(c.project, c.project_dir), ex.looks_folder(c.project_dir), w, spec)
    if img is None:
        raise ApiError(409, {"error": "no_picture", "detail": "There's no picture at that moment. Is the camera's drive connected?"})
    return Response(img, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


class Test(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    which: Which = Field(alias="for")
    clip_id: str | None = None
    t: float = Field(default=0.0, ge=0, le=DAY_S)


@router.post("/test")
def test(project_id: str, body: Test, es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> dict:
    """The 10 seconds from `t` (the last 10 near the end), saved as "<name> test" beside the exports."""
    c = es.context(project_id)
    es.require_ready(c)
    if body.which == "clip" and not any(x.id == body.clip_id for x in c.project.clips):
        raise ApiError(404, {"error": "unknown_clip", "detail": "That clip is no longer in the bank."})
    ex._master_path(c.project)
    features.can_make(c.project, body.which)
    folder = saving.save_folder(c.project, c.project_dir)
    ex.room_for(2 * spec_of(c.project, body.which, TEST_S).bytes(TEST_S), folder)
    if body.which == "set":
        es.current(project_id)  # 409 no_edit / edit_stale before a job is queued

    def run(progress) -> dict:
        progress(0.0, "Getting ready")
        cancelled = features.stopped(progress)
        if body.which == "set":
            built = ex._sequence(es, project_id, render=True, video=True, steps=features.getting(progress), cancel=cancelled)
            seq, ctx = built.seq, built.ctx
        else:
            seqs, _notes, ctx = features._clip_seqs(es, project_id, [body.clip_id], video=True, cancel=cancelled)
            if not seqs:
                raise features.JobError("said", "This clip can't be saved yet: it is too short or too long, or its cuts are out of date.")
            seq = seqs[0]
        fps = seq_fps(seq.rate)
        n = min(round(TEST_S * fps), seq.duration)
        a = min(round(body.t * fps), seq.duration - n)
        spec = spec_of(ctx.project, body.which, seq.duration / fps)  # as the whole video would be: a typed file size is the whole one's
        dest = saving.free(folder / f"{saving.stem_of(ctx.project)}{shape_word(ctx.project) if body.which == 'set' else ''} test{spec.suffix}")
        try:
            res = render_mp4(slice_sequence(seq, a, a + n, f"{seq.name} test"), dest, project_looks(ctx.project, ctx.project_dir), spec,
                             cancel=cancelled, progress=progress, lut_folder=ex.looks_folder(ctx.project_dir),
                             picture_s=ex.render_seconds(ctx.project, spec.w, spec.h, 1.0, spec.hdr))
        except (RenderCancelled, MixCancelled):
            raise JobCancelled() from None
        saving.remember(project_id, dest)
        return {"path": str(res.path), "seconds": res.seconds, "encoder": res.encoder, "frames": res.frames, "notes": res.notes, "poster": None}

    return features.submit_render(svc, project_id, "test", features.stoppable(run), lane="quick").model_dump(mode="json")


# -- the user's own presets ------------------------------------------------------

_GONE = {"error": "unknown_preset", "detail": "That preset is no longer there."}


def _said(fn, *a):
    try:
        got = fn(*a)
    except ValueError as exc:
        raise ApiError(400, {"error": "invalid_name", "detail": str(exc)}) from None
    if got is None:
        raise ApiError(404, _GONE)
    return got.model_dump(mode="json")


@presets.post("")
def add_preset(body: dict = Body()) -> dict:
    if set(body) != {"name", "recipe"} or not isinstance(body["name"], str):
        raise ApiError(400, {"error": "invalid_body", "detail": "Send {name, recipe}."})
    return _said(export_presets.save, body["name"], _recipe(body["recipe"]))


@presets.patch("/{preset_id}")
def change_preset(preset_id: str, body: dict = Body()) -> dict:
    if not body or set(body) - {"name", "recipe"} or not isinstance(body.get("name", ""), str):
        raise ApiError(400, {"error": "invalid_body", "detail": "Send {name} or {recipe}."})
    return _said(export_presets.change, preset_id, body.get("name"), _recipe(body["recipe"]) if "recipe" in body else None)


@presets.delete("/{preset_id}")
def remove_preset(preset_id: str) -> dict:
    if not export_presets.remove(preset_id):
        raise ApiError(404, _GONE)
    return {"ok": True}


# -- the watermark's images --------------------------------------------------------


@images.post("")
def add_image(body: dict = Body()) -> dict:
    if set(body) != {"path"} or not isinstance(body["path"], str):
        raise ApiError(400, {"error": "invalid_body", "detail": "Send {path}."})
    try:
        return watermarks.add(Path(body["path"]).expanduser())
    except ValueError as exc:
        raise ApiError(400, {"error": "bad_image", "detail": str(exc)}) from None


@images.get("/{image}")
def get_image(image: str) -> FileResponse:
    try:
        path = watermarks.path_of(image)
    except ValueError:
        path = None
    if path is None or not path.is_file():
        raise ApiError(404, {"error": "image_gone", "detail": "That image is gone. Add it again."})
    return FileResponse(path, media_type="image/png")
