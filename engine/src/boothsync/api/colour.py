"""Colour: how each camera was filmed, the look over the set, and what the app needs to show both live.

Routes under /api/projects/{project_id}/colour:
- GET  ""                      -> {cameras, profiles, looks, look, match}: each camera's state
                                  (camera_colour.camera_state), the log curves to choose from, the looks'
                                  numbers (boothsync.looks) and, with Match colour on, a curve per channel for
                                  each camera, and per recording the name of the table the app draws it with (/cube)
- PUT  /cameras/{camera_id}    {profile: a ColorProfile | null (Auto), match?: true (Match colour on too),
                                  asked?: true (only the clips whose files don't say)} -> the same view; the camera's files are
                                  read again, and its previews remade only when its colour changed
- PATCH /look                  {name, strength, file, camera_id} -> the same view
- PUT  /grade                  {camera_id | null, grade} -> the same view: a level's grade (project/grading.py)
- POST /draft                  a grade that isn't saved -> the table to draw it with, small
- POST /pick                   a spot in the picture -> the white balance that makes it grey, and its hue
- POST /files, PATCH and DELETE /files/{id}: the user's colour files, as looks (boothsync.look_files)
- GET  /export.cube            the grade as a colour file
- POST /file                   {profile, path | null}: the maker's own .cube for a log curve (null: BoothSync's)
- GET  /cube/{rec_id}          -> the table the app draws the recording with (boothsync.grade.packed): its colour, match and
                                  look. ?of=preview (its proxy) or original (its own files); ?v= is its key (a camera's
                                  `live`), so it may be kept; ?before=true for its own colour alone
- GET  /frame                  -> a JPEG of the set's best-known moment, for the look tiles
"""
from __future__ import annotations

from dataclasses import replace
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import numpy as np
from fastapi import APIRouter, Body, Depends
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, ValidationError

from boothsync import look_files
from boothsync.api import export as ex
from boothsync.api.edit_service import EditService
from boothsync.api.services import ApiError, Services, find_recording, get_services
from boothsync.camera_colour import camera_state, log_cameras, profile_of
from boothsync.colour_files import choose_file, own_names
from boothsync.colour_match import apply as apply_match, decode_frame
from boothsync.edit.footage import recording_spans
from boothsync.grade import (
    Look, by_name, camera_look, converted, cube_of, grade_alone, mood_of, named, packed, picked, shown_look, values,
)
from boothsync.looks import LOOKS
from boothsync.media.color import apply_cube, cube_text
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.project.grading import ColourFile, Grade, OneColour
from boothsync.project.models import ColourLook, Project, Recording
from boothsync.sync.service import to_recording

router = APIRouter(prefix="/api/projects/{project_id}/colour")

CURVE_POINTS = 65
DRAFT_POINTS = 33  # a table made while a control is dragged


def set_shots(es: EditService, project_id: str) -> list:
    """The full set's cuts, [] before there are any."""
    try:
        return es.current(project_id)[0].shots
    except ApiError:
        return []


def _match_curves(es: EditService, project_id: str, project: Project) -> dict[str, list[list[float]]]:
    """{camera id: [red, green, blue]}: where the match puts CURVE_POINTS evenly spaced values. {} when it
    is off, or before the music is analysed."""
    if not project.colour_match.on:
        return {}
    c = es.context(project_id)
    if c.a is None:
        return {}
    x = np.repeat(np.linspace(0.0, 1.0, CURVE_POINTS)[:, None], 3, axis=1)
    return {cam: np.round(apply_match(x, lum), 4).T.tolist()
            for cam, lum in ex.colour_lumetri(project, set_shots(es, project_id), c.a.music_span).items()}


def _view(es: EditService, svc: Services, project_id: str) -> dict:
    p = svc.load(project_id)
    own = own_names()
    live = _live(looks_now(es, project_id, p), p)
    return {
        "cameras": [camera_state(c) | {"live": {r.id: live[r.id] for r in c.recordings if r.id in live}} for c in p.cameras],
        "profiles": [{"id": k, "name": v.name, "approximate": v.approximate, "own_file": own.get(k),
                      "maker": v.maker, "tested": v.tested}
                     for k, v in LOG_PROFILES.items()],
        "looks": [{"name": k, "label": v.name, "saturation": v.saturation, "bend": list(v.bend), "contrast": v.contrast}
                  for k, v in LOOKS.items()],
        "look": p.colour_look.model_dump(mode="json"),
        "match": {"on": p.colour_match.on, "curves": _match_curves(es, project_id, p)},
        "grade": {"all": p.grade.all.model_dump(mode="json"),
                  "cameras": {k: v.model_dump(mode="json") for k, v in p.grade.cameras.items()},
                  "looks": {k: v.model_dump(mode="json") for k, v in p.grade.looks.items()}},
        "files": [f.model_dump(mode="json") | {"missing": look_files.missing(svc.store.project_dir(project_id), f.id)} for f in p.colour_files],
    }


@router.get("")
def get_colour(project_id: str, es: EditService = Depends(ex.get_edit_service),
               svc: Services = Depends(get_services)) -> dict:
    return _view(es, svc, project_id)


def _bad(detail: str) -> ApiError:
    return ApiError(400, {"error": "invalid_body", "detail": detail})


@router.put("/cameras/{camera_id}")
def set_camera(project_id: str, camera_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service),
               svc: Services = Depends(get_services)) -> dict:
    """Body {profile}: how the camera was filmed; null for Auto (what its files say). {match: true} matches the
    cameras as well, in the one change; {asked: true} sets only the clips whose files don't say."""
    if (not isinstance(body, dict) or set(body) - {"match", "asked"} != {"profile"}
            or not all(isinstance(body.get(k, False), bool) for k in ("match", "asked"))):
        raise _bad("Send {profile}, with match or asked if they apply.")
    try:
        profile = Recording.model_validate({"id": "x", "files": [], "media": [], "duration_s": 0,
                                            "color_override": body["profile"]}).color_override
    except ValidationError:
        raise _bad("profile: not one BoothSync knows") from None
    svc.set_camera_colour(project_id, camera_id, profile, body.get("match", False), body.get("asked", False))
    return _view(es, svc, project_id)


def _camera(project: Project, camera_id: Any) -> str | None:
    if camera_id is not None and camera_id not in {c.id for c in project.cameras}:
        raise ApiError(404, {"error": "unknown_camera", "detail": "That camera isn't in the project any more."})
    return camera_id


def _said(exc: ValidationError) -> ApiError:
    first = exc.errors()[0]
    return _bad(f"{'.'.join(str(x) for x in first.get('loc', ()))}: {first.get('msg')}")


@router.patch("/look")
def patch_look(project_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service),
               svc: Services = Depends(get_services)) -> dict:
    """Body: any of name, strength, file; `camera_id` for one camera's own. {camera_id, name: null}: back to the set's."""
    if not isinstance(body, dict) or not set(body) - {"camera_id"} or set(body) - {"name", "strength", "file", "camera_id"}:
        raise _bad("Send any of: name, strength, file, camera_id.")
    change = {k: v for k, v in body.items() if k != "camera_id"}

    def apply(p: Project) -> None:
        cam = _camera(p, body.get("camera_id"))
        if cam is not None and change == {"name": None}:
            p.grade.looks.pop(cam, None)
            return
        had = mood_of(p, cam) if cam is not None else p.colour_look
        if "name" in change and change["name"] != "file":
            change["file"] = None
        try:
            look = ColourLook.model_validate(had.model_dump() | change)
        except ValidationError as exc:
            raise _said(exc) from None
        if look.file is not None and look.file not in {f.id for f in p.colour_files}:
            raise _bad("file: not in this project")
        if cam is None:
            p.colour_look = look
        else:
            p.grade.looks[cam] = look

    svc.mutate(project_id, apply)
    return _view(es, svc, project_id)


def _grade(value: Any) -> Grade:
    try:
        return Grade.model_validate(value)
    except ValidationError as exc:
        raise _said(exc) from None


@router.put("/grade")
def put_grade(project_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service),
              svc: Services = Depends(get_services)) -> dict:
    """Body {camera_id: a camera, or null for the whole set; grade}: that level's grade, all of it."""
    if not isinstance(body, dict) or set(body) != {"camera_id", "grade"}:
        raise _bad("Send {camera_id, grade}.")
    grade = _grade(body["grade"])

    def apply(p: Project) -> None:
        cam = _camera(p, body["camera_id"])
        if cam is None:
            p.grade.all = grade
        elif grade.plain:
            p.grade.cameras.pop(cam, None)
        else:
            p.grade.cameras[cam] = grade

    svc.mutate(project_id, apply)
    return _view(es, svc, project_id)


def _as_if(project: Project, camera_id: str | None, grade: Grade, look: ColourLook | None) -> Project:
    """The project with that level's grade (and look), saved nowhere."""
    had = project.grade
    new = had.model_copy(update={"all": grade} if camera_id is None else {"cameras": had.cameras | {camera_id: grade}})
    if look is None:
        return project.model_copy(update={"grade": new})
    if camera_id is None:
        return project.model_copy(update={"grade": new, "colour_look": look})
    return project.model_copy(update={"grade": new.model_copy(update={"looks": had.looks | {camera_id: look}})})


class Draft(BaseModel):
    """A control being moved: the recording on screen, the level it is moved on, and that level's grade as it is now.
    `only`: show nothing but this colour."""

    model_config = ConfigDict(extra="forbid")
    rec_id: str
    of: Literal["preview", "original"] = "preview"
    camera_id: str | None = None
    grade: Grade
    only: OneColour | None = None
    look: ColourLook | None = None  # the level's look while its strength is moved


def _draft_look(es: EditService, project_id: str, project: Project, d: Draft) -> tuple[Recording, Look]:
    rec = find_recording(project, d.rec_id)
    now = looks_now(es, project_id, _as_if(project, _camera(project, d.camera_id), d.grade, d.look)).get(rec.id)
    if now is None:
        raise ApiError(404, {"error": "no_picture", "detail": "That recording has no picture."})
    return rec, replace(now, only=d.only)


@router.post("/draft")
def draft(project_id: str, body: Draft, es: EditService = Depends(ex.get_edit_service),
          svc: Services = Depends(get_services)) -> Response:
    """The table for a grade that isn't saved, small enough to be drawn while a control is dragged."""
    rec, look = _draft_look(es, project_id, svc.load(project_id), body)
    shown = shown_look(rec, look, body.of == "original") or Look()
    return Response(packed(shown, DRAFT_POINTS, keep=False), media_type="application/octet-stream", headers={"Cache-Control": "no-store"})


class Pick(Draft):
    """`rgb`: the colour picked out of the picture, as the recording has it before any table (0 to 1)."""

    rgb: tuple[float, float, float]


@router.post("/pick")
def pick(project_id: str, body: Pick, es: EditService = Depends(ex.get_edit_service),
         svc: Services = Depends(get_services)) -> dict:
    """A spot picked in the picture: {white: the temperature and tint that make it grey, or null where there is too
    little light or colour to tell; hue: where it is round the colours, null for a grey}."""
    if not all(0 <= x <= 1 for x in body.rgb):
        raise _bad("rgb: 0 to 1")
    rec, look = _draft_look(es, project_id, svc.load(project_id), body)
    shown = shown_look(rec, look, body.of == "original") or Look()
    return picked(shown, np.array(body.rgb), body.grade)


# -- the user's colour files as looks


def _filmed(project: Project) -> str | None:
    """The one log the project's cameras filmed in, None with none or several."""
    logs = {profile_of(r) for _, r in log_cameras(project)}
    return next(iter(logs)) if len(logs) == 1 else None


@router.post("/files")
def add_files(project_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service),
              svc: Services = Depends(get_services)) -> dict:
    """Body {paths}: colour files, or folders of them, copied into the project. {file}: one taken off the list, back
    as it was. The view, with `added` (ids) and `failed` ([{name, why}])."""
    if not isinstance(body, dict) or len(body) != 1 or not set(body) <= {"paths", "file"}:
        raise _bad("Send {paths} or {file}.")
    project, folder = svc.load(project_id), svc.store.project_dir(project_id)
    new: list[ColourFile] = []
    failed: list[dict[str, str]] = []
    if "file" in body:
        try:
            back = ColourFile.model_validate(body["file"])
        except ValidationError as exc:
            raise _said(exc) from None
        if look_files.missing(folder, back.id):
            raise ApiError(404, {"error": "file_gone", "detail": "That colour file's copy is gone. Add it again."})
        new.append(back)
    else:
        if not isinstance(body["paths"], list) or not body["paths"] or not all(isinstance(x, str) for x in body["paths"]):
            raise _bad("paths: files or folders")
        picked_paths = [Path(x).expanduser() for x in body["paths"]]
        sources = [s for x in picked_paths for s in (look_files.in_folder(x) if x.is_dir() else [x])]
        if not sources:
            raise ApiError(400, {"error": "bad_colour_file", "detail": "There are no colour files in that folder."})
        for source in sources:
            try:
                got = look_files.add(folder, source, _filmed(project))
                new.append(ColourFile(id=got.id, name=got.name, made_for=got.made_for.profile, sure=got.made_for.sure))
            except ValueError as exc:
                failed.append({"name": source.name, "why": f"{exc}"})
            except OSError as exc:
                failed.append({"name": source.name, "why": exc.strerror or str(exc)})
        if not new:
            one = failed[0]
            detail = f"{one['name']} can't be used: {one['why']}." if len(failed) == 1 else f"None of the {len(failed)} files can be used."
            raise ApiError(400, {"error": "bad_colour_file", "detail": detail})

    def apply(p: Project) -> None:
        have = {f.id for f in p.colour_files}
        p.colour_files = [*p.colour_files, *(f for f in {f.id: f for f in new}.values() if f.id not in have)]

    svc.mutate(project_id, apply)
    return _view(es, svc, project_id) | {"added": [f.id for f in new], "failed": failed}


@router.patch("/files/{file_id}")
def patch_file(project_id: str, file_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service),
               svc: Services = Depends(get_services)) -> dict:
    """Body {made_for}: what the file expects to be given, a log curve or null for normal colour."""
    if not isinstance(body, dict) or set(body) != {"made_for"} or body["made_for"] not in (None, *LOG_PROFILES):
        raise _bad("Send {made_for}: a log curve, or null.")

    def apply(p: Project) -> None:
        if file_id not in {f.id for f in p.colour_files}:
            raise ApiError(404, {"error": "unknown_file", "detail": "That colour file isn't in the project any more."})
        p.colour_files = [f.model_copy(update={"made_for": body["made_for"], "sure": True}) if f.id == file_id else f for f in p.colour_files]

    svc.mutate(project_id, apply)
    return _view(es, svc, project_id)


@router.delete("/files/{file_id}")
def remove_file(project_id: str, file_id: str, es: EditService = Depends(ex.get_edit_service),
                svc: Services = Depends(get_services)) -> dict:
    """Off the list, and off every level it was the look of. Its copy stays in the project's folder, for undo."""
    def apply(p: Project) -> None:
        p.colour_files = [f for f in p.colour_files if f.id != file_id]
        if p.colour_look.file == file_id:
            p.colour_look = ColourLook()
        p.grade.looks = {k: v for k, v in p.grade.looks.items() if v.file != file_id}

    svc.mutate(project_id, apply)
    return _view(es, svc, project_id)


@router.get("/export.cube")
def export_cube(project_id: str, camera_id: str | None = None, es: EditService = Depends(ex.get_edit_service),
                svc: Services = Depends(get_services)) -> Response:
    """What was done on the Colour step as a colour file for normal colour: the whole set's, or a camera's with it."""
    project = svc.load(project_id)
    look = grade_alone(project, svc.store.project_dir(project_id), _camera(project, camera_id))
    if look.plain:
        raise ApiError(409, {"error": "no_grade", "detail": "There's nothing to save yet."})
    return Response(cube_text(lambda g: values(look, g)), media_type="application/octet-stream")


@router.post("/file")
def set_file(project_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service),
             svc: Services = Depends(get_services)) -> dict:
    if not isinstance(body, dict) or set(body) != {"profile", "path"} or body["profile"] not in LOG_PROFILES:
        raise _bad("Send {profile, path}.")
    path = body["path"]
    if path is not None and not isinstance(path, str):
        raise _bad("path: a file, or null")
    p = svc.load(project_id)  # 404 early
    try:
        choose_file(body["profile"], Path(path) if path is not None else None)
    except ValueError as exc:
        raise ApiError(400, {"error": "bad_colour_file", "detail": f"That file can't be used: {exc}."}) from None
    except OSError as exc:
        raise ApiError(409, {"error": "cannot_read", "detail": f"Couldn't use that file: {exc.strerror or exc}."}) from None
    for cam in p.cameras:
        if any(profile_of(r) == body["profile"] for r in cam.recordings):
            svc.remake_stale_previews(project_id, cam.id)
    return _view(es, svc, project_id)


# -- colour while playing -----------------------------------------------------------------------------


def looks_now(es: EditService, project_id: str, project: Project) -> dict[str, Look]:
    """{recording id: how its picture is coloured now}."""
    lum: dict = {}
    if project.colour_match.on:
        c = es.context(project_id)
        if c.a is not None:
            lum = ex.colour_lumetri(project, set_shots(es, project_id), c.a.music_span)
    folder = es.svc.store.project_dir(project_id)
    return {rec.id: camera_look(project, folder, cam.id, rec, lum.get(cam.id)) for cam in project.cameras for rec in cam.recordings}


def _live(looks: dict[str, Look], project: Project) -> dict[str, dict[str, Any]]:
    """What the app draws over each recording: `preview` on its proxy, `original` on its own files (a table's key);
    `before` the same with nothing but the camera's own conversion."""
    def tag(rec: Recording, look: Look, original: bool) -> str | None:
        shown = shown_look(rec, look, original)
        return named(shown) if shown is not None else None

    def both(rec: Recording, look: Look) -> dict[str, str | None]:
        return {"preview": tag(rec, look, False) if rec.proxy_path else None, "original": tag(rec, look, True)}

    return {r.id: both(r, looks[r.id]) | {"before": both(r, converted(looks[r.id]))}
            for c in project.cameras for r in c.recordings if r.media}


@router.get("/cube/{rec_id}")
def cube(project_id: str, rec_id: str, v: str | None = None, of: Literal["preview", "original"] = "preview", before: bool = False,
         es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> Response:
    project = svc.load(project_id)
    rec = find_recording(project, rec_id)
    look = by_name(v)
    kept = "private, max-age=31536000, immutable" if look is not None else "no-store"
    if look is None:  # a name from before the engine started again: the colour it has now, not to be kept under that name
        now = looks_now(es, project_id, project).get(rec.id)
        look = shown_look(rec, converted(now) if before else now, of == "original") if now is not None else None
    if look is None:
        raise ApiError(404, {"error": "not_found", "detail": "this recording's colour is right already"})
    return Response(packed(look), media_type="application/octet-stream", headers={"Cache-Control": kept})


# -- the look tiles' picture -----------------------------------------------------------------------


@lru_cache(maxsize=16)
def _decoded(path: str, _mtime_ns: int, t: float) -> np.ndarray | None:
    return decode_frame(Path(path), t, 480)


def _file_at(rec: Recording, t: float) -> tuple[Path, float] | None:
    """The file with the recording's picture at `t`, and the time in it: its preview, else the camera's own file."""
    if rec.proxy_path and Path(rec.proxy_path).is_file():
        return Path(rec.proxy_path), t
    for path, m in zip(rec.files, rec.media):
        if t < m.duration_s:
            return (Path(path), t) if Path(path).is_file() else None
        t -= m.duration_s
    return None


def _shown_at(project: Project, shots: list, t: float) -> tuple[str, Recording] | None:
    """(camera id, recording) on screen at master `t`; with no cut there, any camera that filmed then."""
    spans = recording_spans(project)
    there = {r.id: (c.id, r) for c in project.cameras for r in c.recordings
             if r.id in project.sync and _file_at(r, 0) is not None
             and spans.get(r.id, (1.0, 0.0))[0] <= t <= spans.get(r.id, (1.0, 0.0))[1] - 0.5}
    shot = next((s for s in shots if s.start <= t < s.end and s.recording_id in there), None)
    return there[shot.recording_id] if shot else next(iter(there.values()), None)


def _moment(project: Project, shots: list, a, camera_id: str | None) -> tuple[str, Recording, np.ndarray] | None:
    """(camera id, recording, picture as its file has it) of the set's best-known moment, on `camera_id` when given."""
    m0, m1 = a.music_span
    spans = recording_spans(project)
    for t in (ex.crowd_moment(a)[0] + 1.0, (m0 + m1) / 2, m0 + (m1 - m0) * 0.25):
        if camera_id is None:
            got = _shown_at(project, shots, t)
        else:
            got = next(((c.id, r) for c in project.cameras if c.id == camera_id for r in c.recordings
                        if r.id in project.sync and _file_at(r, 0) is not None
                        and spans.get(r.id, (1.0, 0.0))[0] <= t <= spans.get(r.id, (1.0, 0.0))[1] - 0.5), None)
        if got is None:
            continue
        cam_id, rec = got
        at = _file_at(rec, to_recording(project.sync[rec.id], t))
        img = _decoded(str(at[0]), at[0].stat().st_mtime_ns, round(at[1], 3)) if at else None
        if img is not None:
            return cam_id, rec, img
    return None


@router.get("/frame")
def frame(project_id: str, camera_id: str | None = None, name: str = "natural", file: str | None = None,
          es: EditService = Depends(ex.get_edit_service)) -> Response:
    """The picture for a look's tile: everything done to the camera, with that look at full strength in place of its own."""
    c = es.context(project_id)
    if c.a is None:
        raise ApiError(409, {"error": "no_analysis", "detail": "Wait for the music analysis to finish, then try again."})
    project, shots = c.project, set_shots(es, project_id)
    try:
        mood = ColourLook.model_validate({"name": name, "file": file})
    except ValidationError as exc:
        raise _said(exc) from None
    got = _moment(project, shots, c.a, _camera(project, camera_id)) or (_moment(project, shots, c.a, None) if camera_id else None)
    if got is None:
        raise ApiError(404, {"error": "no_picture", "detail": "No picture to show yet."})
    cam_id, rec, img = got
    as_if = project.model_copy(update={"colour_look": mood, "grade": project.grade.model_copy(update={"looks": {}})})
    look = looks_now(es, project_id, as_if)[rec.id]
    if rec.proxy_path and Path(rec.proxy_path).is_file():  # a preview may have its normal colour already
        look = shown_look(rec, look)
    elif look.plain:
        look = None
    return ex.jpeg(apply_cube(cube_of(look, DRAFT_POINTS), img) if look is not None else img)
