"""Clip bank routes: save a drop, a part or a range as a named clip (project.json `clips`).

Mutating routes (PATCH) pass the app's Host and Origin guards like every other mutating route
(boothsync.local_guard). Clip routes never read or write the edit (edit/edit.json). Rendering a clip is
Phase 4; this only keeps the bank. GET .../{clip_id}/thumb serves the clip's picture thumbnail
(boothsync.clips_thumb)."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends, Query
from fastapi.responses import FileResponse
from pydantic import ValidationError

from boothsync.analysis.effective import EffectiveAnalysis
from boothsync.analysis.store import is_current
from boothsync.api.edit import get_edit_service
from boothsync.api.edit_service import EditService, cached_people
from boothsync.api.colour import looks_now, set_shots
from boothsync.api.export import clip_fingerprints, colour_state
from boothsync.api.services import ApiError, Services, find_recording, get_services
from boothsync.clips import InvalidOp, OpsBody, apply_ops, clean_edges, clip_views, needs_analysis
from boothsync.clips_thumb import first_cut, render_thumb, thumb_keys, thumb_source
from boothsync.api.clip_edit_ops import find_clip
from boothsync.edit import store as edit_store
from boothsync.grade import as_drawn, camera_look, cut_colour, shown_look
from boothsync.media.ffmpeg import FFmpegError
from boothsync.edit.picture import whole_shots
from boothsync.export.common import has_sound
from boothsync.project.models import ClipCrowd, Project
from boothsync.room import sound_rows

router = APIRouter(prefix="/api/projects/{project_id}/clips")


def _current(svc: Services, pid: str, project: Project) -> EffectiveAnalysis | None:
    """The effective analysis, only when the stored one is of the current master."""
    try:
        stored = svc.stored_analysis(pid)
    except ApiError:
        return None
    master = project.master_audio
    if stored is None or master is None or not is_current(stored, master):
        return None
    return svc.effective(pid, stored, project.analysis_overrides, project.tracklist)  # kept: read-only


def _people(project: Project, project_dir: Path):
    """The people found in a recording, by its id (parsed once per file); None without."""
    proxies = {r.id: r.proxy_path for cam in project.cameras for r in cam.recordings if r.proxy_path}
    return lambda rec_id: cached_people(project_dir, rec_id, Path(proxies[rec_id])) if rec_id in proxies else None


def _colour(es: EditService, project_id: str, project: Project) -> str:
    project = as_drawn(project, es.svc.store.project_dir(project_id))
    shots = set_shots(es, project_id)
    cuts = [(x.start, x.end, x.grade and x.grade.model_dump(mode="json"), x.look and x.look.model_dump(mode="json"))
            for x in shots if x.grade is not None or x.look is not None]
    where = [(x.start, x.end) for x in _parts(es, project_id)] if project.grade.sections else []
    files = [[f.id, f.made_for] for f in project.colour_files if any(x.look is not None and x.look.file == f.id for x in shots)]
    return colour_state(project, shots if project.colour_match.on else []) + (f"{cuts}{where}{files or ''}" if cuts or where else "")


def _parts(es: EditService, project_id: str) -> list:
    a = es.context(project_id).a
    return a.parts if a is not None else []


@router.get("")
def get_clips(project_id: str, svc: Services = Depends(get_services),
              es: EditService = Depends(get_edit_service)) -> dict:
    project = svc.load(project_id)
    a = _current(svc, project_id, project)
    pdir = svc.store.project_dir(project_id)
    # no edit is generated here; a sequence is built only for a clip exported before
    views = clip_views(project.clips, a, edit_states=es.clip_edit_states(project_id),
                       fingerprints=clip_fingerprints(es, project_id, project) if a is not None else None,
                       thumb_keys=thumb_keys(project, pdir, _people(project, pdir), _colour(es, project_id, project)))
    return {"clips": [v.model_dump(mode="json") for v in views], "crowd": project.clip_crowd.model_dump(mode="json")}


_CROWD_KEYS = {"camera_id", "level", "custom_db", "remove_pa", "ride", "loudness", "loudness_custom_lufs"}


@router.patch("/crowd")
def patch_crowd(project_id: str, body: Any = Body(None), svc: Services = Depends(get_services)) -> dict:
    """Body: a partial {camera_id, level, custom_db, remove_pa, ride, loudness, loudness_custom_lufs}: the
    crowd and the sound every clip gets (PATCH .../export/clip-audio still sets the last four on their own).
    400 invalid_body (a camera without sound too). Answers the new setting."""
    svc.store.project_dir(project_id)
    if not isinstance(body, dict) or set(body) - _CROWD_KEYS:
        raise ApiError(400, {"error": "invalid_body",
                             "detail": f"Send an object with any of: {', '.join(sorted(_CROWD_KEYS))}."})
    out: dict = {}

    def apply(p: Project) -> None:
        try:
            new = ClipCrowd.model_validate(p.clip_crowd.model_dump(mode="json") | body)
        except ValidationError as exc:
            err = exc.errors()[0]
            raise ApiError(400, {"error": "invalid_body",
                                 "detail": f"{'.'.join(str(x) for x in err.get('loc', ()))}: {err.get('msg')}"}) from None
        if new.camera_id is not None:
            cam = next((c for c in sound_rows(p) if c.id == new.camera_id), None)
            if cam is None:
                raise ApiError(400, {"error": "invalid_body", "detail": "camera_id: unknown camera"})
            if not any(has_sound(r) for r in cam.recordings):
                raise ApiError(400, {"error": "invalid_body", "detail": f"{cam.label} has no sound."})
        p.clip_crowd = new
        out.update(new.model_dump(mode="json"))

    svc.mutate(project_id, apply)
    return out


_NO_PICTURE = {"error": "no_picture", "detail": "This clip has no picture to show yet."}


@router.get("/{clip_id}/thumb")
def get_clip_thumb(project_id: str, clip_id: str, k: str | None = Query(None),
                   svc: Services = Depends(get_services), es: EditService = Depends(get_edit_service)) -> FileResponse:
    """A 360 x 640 JPEG of the clip's first cut (its proxy frame in the cut's vertical window). With
    ?k= (the list's `thumb_key`, which changes whenever the picture does) it may be cached for long, and a
    `k` that is no longer the current key is 404 stale_thumb; without `k` it is sent no-cache.
    404 unknown_clip; 404 no_picture when the first cut has no picture (or no proxy yet);
    422 thumb_failed when ffmpeg fails (or is missing)."""
    project = svc.load(project_id)
    clip = find_clip(project, clip_id)
    pdir = svc.store.project_dir(project_id)
    shot = first_cut(pdir, clip)
    src = thumb_source(project, pdir, clip, shot, _people(project, pdir), _colour(es, project_id, project))
    if src is None:
        raise ApiError(404, _NO_PICTURE)
    if k is not None and k != src.key:
        raise ApiError(404, {"error": "stale_thumb", "detail": "This picture has changed; reload the clip list."})
    try:
        rec, look = find_recording(project, src.rec_id), looks_now(es, project_id, project).get(src.rec_id)
        if look is not None and shot is not None:
            mid = (shot.start + shot.end) / 2
            shots = set_shots(es, project_id)
            a, b, cut = next(((a, b, s) for a, b in whole_shots(shots) if a - 1e-6 <= mid < b - 1e-6
                              for s in shots if s.start == a and s.camera_id == shot.camera_id and (s.grade is not None or s.look is not None)), (shot.start, shot.end, None))
            more = cut_colour(project, _parts(es, project_id), a, b, cut and cut.grade, cut and cut.look, shot.camera_id)
            look = camera_look(project, pdir, shot.camera_id, rec, look.lumetri, more)
        path = render_thumb(pdir, clip.id, src, shown_look(rec, look) if look is not None else None)
    except FFmpegError as exc:
        raise ApiError(422, {"error": "thumb_failed", "detail": exc.stderr_tail}) from None
    except OSError as exc:  # e.g. no ffmpeg binary
        raise ApiError(422, {"error": "thumb_failed", "detail": str(exc)}) from None
    if path is None:
        raise ApiError(404, _NO_PICTURE)
    cache = "private, max-age=31536000, immutable" if k is not None else "no-cache"
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": cache})


@router.patch("")
def patch_clips(project_id: str, body: Any = Body(None), svc: Services = Depends(get_services),
                es: EditService = Depends(get_edit_service)) -> dict:
    """Body: {"ops": [...]}, applied in order, all or nothing. Ops: add_drop {t} (a visible drop; one that
    already has a clip adds nothing and answers `existing`), add_span {start, end, name?} (ends snap to
    downbeats), rename {id, name | null} (blank = the automatic name), remove {id}, restore {clips}
    (undo / redo), set_fade_out {id, seconds} (0 to 4 in 0.5 steps), set_poster {id, t | null}, add_every_drop (a clip for each visible
    drop without one; `added` is then a list of ids). A new clip also frames each camera nobody has framed yet:
    on the DJ, once people are found in its footage (Services.frame_new_clips). A removed clip's edit file is
    moved aside and brought back by a restore. Answers {clips, added, existing}, the clips in set order with
    their `score` and `rank` (1 = best). 400 invalid_op with the failing op's index; 409 no_analysis for add_drop / add_span without a current analysis."""
    svc.store.project_dir(project_id)  # 404 for unknown projects
    try:
        ops = OpsBody.model_validate(body).ops
    except ValidationError as exc:
        err = exc.errors()[0]
        loc = list(err.get("loc", ()))
        index = loc[1] if len(loc) > 1 and loc[0] == "ops" and isinstance(loc[1], int) else None
        where = ".".join(str(x) for x in loc)
        raise ApiError(400, {"error": "invalid_op", "index": index,
                             "detail": f"{where}: {err.get('msg', 'invalid')}"}) from None

    def apply(p: Project) -> dict:
        a = _current(svc, project_id, p)
        if a is None and needs_analysis(ops):
            raise ApiError(409, {"error": "no_analysis",
                                 "detail": "Wait for the music analysis to finish, then try again."})
        duration = a.duration_s if a is not None else (p.master_audio.duration_s if p.master_audio else None)
        try:
            clips, added, existing = apply_ops(p.clips, a, ops, duration)
        except InvalidOp as exc:
            raise ApiError(400, {"error": "invalid_op", "index": exc.index, "detail": exc.detail}) from None
        before = {c.id for c in p.clips}
        if a is not None and set(c.id for c in clips) - before:
            set_edit, _ = edit_store.read_edit(svc.store.project_dir(project_id))
            if set_edit is not None:  # a new clip's edges go to clean cuts of the full set (boothsync.clips.clean_edges)
                clips = [c.model_copy(update=dict(zip(("start", "end"), clean_edges(a, c.start, c.end, set_edit.shots))))
                         if c.id not in before else c for c in clips]
        p.clips = clips
        return {"added": added, "existing": existing, "before": before, "after": {c.id for c in clips}}

    pdir = svc.store.project_dir(project_id)
    # The save and the edit-file moves are one step under the edit service's project lock, so a remove and
    # its undo sent together can't interleave (the undo's bring-back before the remove's move-aside).
    # The files move only once the bank is saved: a failed save leaves every edit where it was.
    with es.project_lock(project_id):
        result = svc.mutate(project_id, apply)
        before, after = result.pop("before"), result.pop("after")
        for cid in before - after:
            edit_store.move_clip_edit_aside(pdir, cid)
        for cid in after - before:
            edit_store.bring_back_clip_edit(pdir, cid)  # False: no edit was set aside, or it has a newer one
    if result["added"]:
        svc.frame_new_clips(project_id)
    project = svc.load(project_id)
    a = _current(svc, project_id, project)
    # the same facts as the list's own GET: without the fingerprints every saved clip read "Changed since saved"
    views = clip_views(project.clips, a, edit_states=es.clip_edit_states(project_id),
                       fingerprints=clip_fingerprints(es, project_id, project) if a is not None else None,
                       thumb_keys=thumb_keys(project, pdir, _people(project, pdir), _colour(es, project_id, project)))
    return {"clips": [v.model_dump(mode="json") for v in views], **result}
