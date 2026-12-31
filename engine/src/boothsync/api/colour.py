"""Colour: how each camera was filmed, the look over the set, and what the app needs to show both live.

Routes under /api/projects/{project_id}/colour:
- GET  ""                      -> {cameras, profiles, looks, look, match}: each camera's state
                                  (camera_colour.camera_state), the log curves to choose from, the looks'
                                  numbers (boothsync.looks) and, with Match colour on, a curve per channel for
                                  each camera, and per recording the name of the table the app draws it with (/cube)
- PUT  /cameras/{camera_id}    {profile: a ColorProfile | null (Auto), match?: true (Match colour on too),
                                  asked?: true (only the clips whose files don't say)} -> the same view; the camera's files are
                                  read again, and its previews remade only when its colour changed
- PATCH /look                  {name, strength, file, + a level} -> the same view
- PUT  /grade                  {a level, grade} -> the same view: that level's grade (project/grading.py)
                                  A level is camera_id, section_t (a time in a section) or cut_t (a time in a cut of the
                                  set); none of them: the whole set.
- POST, PUT, DELETE /auto       Auto grade (api/auto_colour.py)
- POST /presets               {name, a level}: that level's grade and look kept in the app (boothsync.grade_presets)
- POST /presets/{id}           {a level}: one of them put on it
- POST /draft                  a grade that isn't saved -> the table to draw it with, small
- POST /pick                   a spot in the picture -> the white balance that makes it grey, and its hue
- POST /files, PATCH and DELETE /files/{id}: the user's colour files, as looks (boothsync.look_files)
- GET  /export.cube            the grade as a colour file
- POST /file                   {profile, path | null}: the maker's own .cube for a log curve (null: BoothSync's); {profile, replaced}: back to
                                  the one an earlier answer says it replaced, kept until the engine next starts
- GET  /flat                   -> [{camera_id, color, t}]: the cameras whose strong coloured light comes out flat (boothsync.colour_flat)
- GET  /cube/{rec_id}          -> the table the app draws the recording with (boothsync.grade.packed): its colour, match and
                                  look. ?of=preview (its proxy) or original (its own files); ?v= is its key (a camera's
                                  `live`), so it may be kept; ?before=true for its own colour alone
- GET  /frame                  -> a JPEG of the set's best-known moment, for the look tiles
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from functools import lru_cache
from itertools import pairwise, zip_longest
from pathlib import Path
from typing import Any, Literal

import numpy as np
from fastapi import APIRouter, Body, Depends
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, ValidationError

from boothsync import grade_presets, look_files
from boothsync.api import auto_colour, export as ex
from boothsync.api.edit_service import EditService, SetColourOp
from boothsync.api.services import ApiError, Services, find_recording, get_services
from boothsync.camera_colour import camera_state, log_cameras, picture_at, profile_of
from boothsync.colour_flat import flat_cameras
from boothsync.colour_files import choose_file, own_names, use_again
from boothsync.colour_match import apply as apply_match, decode_frame
from boothsync.edit.footage import recording_spans
from boothsync.edit.models import Shot
from boothsync.edit.picture import whole_shots
from boothsync.export.timeline import CutColour
from boothsync.grade import (
    Look, at_end, by_name, camera_look, converted, cut_colour, draw as draw_look, grade_alone, light_at, mood_of, named, packed, part_at, picked, section_grade, shown_look, values,
)
from boothsync.looks import LOOKS
from boothsync.media.color import cube_text
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.media.sphere import view_of
from boothsync.project.grading import ColourFile, Grade, OneColour
from boothsync.project.models import ColourLook, Project, Recording, SectionGrade, View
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


def _match_curves(es: EditService, project_id: str, project: Project, shots: list) -> dict[str, list[list[float]]]:
    """{camera id: [red, green, blue]}: where the match puts CURVE_POINTS evenly spaced values. {} when it
    is off, or before the music is analysed."""
    if not project.colour_match.on:
        return {}
    c = es.context(project_id)
    if c.a is None:
        return {}
    x = np.repeat(np.linspace(0.0, 1.0, CURVE_POINTS)[:, None], 3, axis=1)
    return {cam: np.round(apply_match(x, lum), 4).T.tolist()
            for cam, lum in ex.colour_lumetri(project, shots, c.a.music_span).items()}


def _view(es: EditService, svc: Services, project_id: str) -> dict:
    p = svc.load(project_id)
    own = own_names()
    shots = set_shots(es, project_id)
    now = looks_now(es, project_id, p, shots=shots)
    live = _live(now, p)
    return {
        "cameras": [camera_state(c) | {"live": {r.id: live[r.id] for r in c.recordings if r.id in live}} for c in p.cameras],
        "profiles": [{"id": k, "name": v.name, "approximate": v.approximate, "own_file": own.get(k),
                      "maker": v.maker, "tested": v.tested}
                     for k, v in LOG_PROFILES.items()],
        "looks": [{"name": k, "label": v.name, "saturation": v.saturation, "bend": list(v.bend), "contrast": v.contrast}
                  for k, v in LOOKS.items()],
        "look": p.colour_look.model_dump(mode="json"),
        "match": {"on": p.colour_match.on, "curves": _match_curves(es, project_id, p, shots)},
        "grade": {"all": p.grade.all.model_dump(mode="json"),
                  "cameras": {k: v.model_dump(mode="json") for k, v in p.grade.cameras.items()},
                  "looks": {k: v.model_dump(mode="json") for k, v in p.grade.looks.items()},
                  **_finer(es, svc, project_id, p, now, shots)},
        "auto": auto_colour.view(p),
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


class At(BaseModel):
    """The level something is done on: a camera, the section `section_t` is in, the set's cut `cut_t` is in, else the whole set."""

    camera_id: str | None = None
    section_t: float | None = None
    cut_t: float | None = None
    end: bool = False  # what the cut's grade has become at its end


LEVEL = set(At.model_fields)


def _at(body: dict) -> At:
    try:
        at = At.model_validate({k: v for k, v in body.items() if k in LEVEL})
    except ValidationError as exc:
        raise _said(exc) from None
    if sum(v is not None for v in (at.camera_id, at.section_t, at.cut_t)) > 1:
        raise _bad("One of camera_id, section_t and cut_t.")
    if at.end and at.cut_t is None:
        raise _bad("end: only of a cut")
    return at


def _no_section() -> ApiError:
    return ApiError(404, {"error": "no_section", "detail": "There's no section there."})


def _parts(es: EditService, project_id: str) -> list:
    a = es.context(project_id).a
    return a.parts if a is not None else []


def _in_section(p: Project, parts: list, t: float, grade: Grade | None = None, look: ColourLook | None = None, clear_look: bool = False) -> None:
    """The section's own grade or look changed; one with neither is forgotten."""
    part = part_at(parts, t)
    if part is None:
        raise _no_section()
    had = section_grade(p, parts, t) or SectionGrade(t=(part.start + part.end) / 2)
    new = SectionGrade(t=had.t, grade=grade if grade is not None else had.grade, look=None if clear_look else look or had.look)
    rest = [s for s in p.grade.sections if part_at(parts, s.t) is not part]
    p.grade.sections = sorted(rest + ([new] if new.look is not None or not new.grade.plain else []), key=lambda s: s.t)


def _cut_at(shots: list, t: float):
    """(the first record of the cut `t` is in, its end)."""
    span = next(((a, b) for a, b in whole_shots(shots) if a - 1e-6 <= t < b - 1e-6), None)
    if span is None:
        raise ApiError(404, {"error": "no_cut", "detail": "There's no cut there any more."})
    return next(s for s in shots if s.start == span[0]), span[1]


def _set_cut(es: EditService, project_id: str, t: float, change: Callable[[Shot, float], dict], locked: bool | None = None) -> None:
    """`change(the cut, its end)` in its colour, the rest of it left as it is by then: two changes at once both hold."""
    def op(shots: list[Shot]) -> list:
        shot, end = _cut_at(shots, t)
        return [SetColourOp(**({"op": "set_colour", "t": shot.start, "grade": shot.grade, "grade_to": shot.grade_to, "look": shot.look, "locked": locked} | change(shot, end)))]

    es.patch_shots(project_id, op)


def _finer(es: EditService, svc: Services, project_id: str, p: Project, now: dict[str, Look], shots: list) -> dict:
    """The sections' and the set's cuts' own colour. `recs`: what the app draws over each recording there: every
    recording in a section, a cut's own in a cut (its section's colour under it)."""
    own = {s.start: s for s in reversed(shots) if s.cut != "continue" and s.coloured}
    if not p.grade.sections and not p.grade.lights and not own:
        return {"sections": [], "cuts": [], "lights": [], "spans": [], "unlit": p.grade.unlit}
    parts, folder = _parts(es, project_id), svc.store.project_dir(project_id)
    recs = {r.id: (c.id, r) for c in p.cameras for r in c.recordings if r.media}

    def drawn(ids, *cut, to: Grade | None = None) -> dict:
        out = {}
        for r in ids:
            if r in recs:
                look = camera_look(p, folder, *recs[r], now[r].lumetri, cut_colour(p, parts, *cut, recs[r][0], to))
                out[r] = _shown(recs[r][1], replace(look, end=None, over=None)) | ({"to": _shown(recs[r][1], look.end)} if look.end is not None else {})
        return out

    sections = []
    for s in p.grade.sections:
        part = part_at(parts, s.t)
        if part is not None and section_grade(p, parts, s.t) is s:
            sections.append(s.model_dump(mode="json") | {
                "start": part.start, "end": part.end, "recs": drawn(recs, s.t, s.t, None, None)})
    cuts = []
    for start, end in whole_shots(shots):
        if (s := own.get(start)) is not None:
            # all of its camera's: an export holds the first and the last cut on another one where its own has no picture
            shown = sorted(r for r, (cam, _) in recs.items() if cam == s.camera_id)
            cuts.append({"start": start, "end": end, "locked": s.locked, "grade": (s.grade or Grade()).model_dump(mode="json"),
                         "look": s.look and s.look.model_dump(mode="json"), "recs": drawn(shown, start, end, s.grade, s.look, to=s.grade_to),
                         **({"grade_to": s.grade_to.model_dump(mode="json")} if s.grade_to is not None else {})})
    lights = [x.model_dump(mode="json") | {"end": after.start if after else None} for x, after in zip_longest(p.grade.lights, p.grade.lights[1:])]
    return {"sections": sections, "cuts": cuts, "lights": lights, "spans": _spans(p, sections, recs, drawn), "unlit": p.grade.unlit}


def _spans(p: Project, sections: list[dict], recs: dict, drawn) -> list[dict]:
    """What is drawn over each recording outside the graded cuts, where the light and the sections cross each other;
    [] when the light never changes: the sections say it all."""
    if not p.grade.lights:
        return []
    far = 1e6  # before the first and after the last
    lights = [(-far if i == 0 else x.start, p.grade.lights[i + 1].start if i + 1 < len(p.grade.lights) else far) for i, x in enumerate(p.grade.lights)]
    edges = sorted({e for a, b in [*lights, *((s["start"], s["end"]) for s in sections)] for e in (a, b)})
    return [{"start": a, "end": b, "recs": drawn(recs, (a + b) / 2, (a + b) / 2, None, None)} for a, b in pairwise(edges) if b - a > 1e-6]


def _a_lock(body: dict) -> bool:
    return body.get("locked") is None or isinstance(body["locked"], bool)


@router.patch("/look")
def patch_look(project_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service),
               svc: Services = Depends(get_services)) -> dict:
    """Body: any of name, strength, file; with a level for its own. {a level, name: null}: back to the wider one's.
    `locked`: for a cut, as in put_grade."""
    if (not isinstance(body, dict) or not set(body) - LEVEL - {"locked"} or set(body) - LEVEL - {"name", "strength", "file", "locked"}
            or not _a_lock(body)):
        raise _bad("Send any of: name, strength, file, and a level.")
    at, change = _at(body), {k: v for k, v in body.items() if k not in LEVEL | {"locked"}}
    follow = change == {"name": None}

    def new(p: Project, had: ColourLook) -> ColourLook:
        if "name" in change and change["name"] != "file":
            change["file"] = None
        try:
            look = ColourLook.model_validate(had.model_dump() | change)
        except ValidationError as exc:
            raise _said(exc) from None
        if look.file is not None and look.file not in {f.id for f in p.colour_files}:
            raise _bad("file: not in this project")
        return look

    if at.cut_t is not None:
        p, parts = svc.load(project_id), _parts(es, project_id)

        def own(shot: Shot, end: float) -> dict:
            section = section_grade(p, parts, (shot.start + end) / 2)
            wider = (section and section.look) or (mood_of(p, shot.camera_id) if shot.camera_id else p.colour_look)
            return {"look": None if follow else new(p, shot.look or wider)}

        _cut_at(set_shots(es, project_id), at.cut_t)  # 404 before anything is changed
        _set_cut(es, project_id, at.cut_t, own, body.get("locked"))
        return _view(es, svc, project_id)
    parts = _parts(es, project_id) if at.section_t is not None else []

    def apply(p: Project) -> None:
        cam = _camera(p, at.camera_id)
        if at.section_t is not None:
            had = section_grade(p, parts, at.section_t)
            _in_section(p, parts, at.section_t, look=None if follow else new(p, (had and had.look) or p.colour_look), clear_look=follow)
        elif cam is not None and follow:
            p.grade.looks.pop(cam, None)
        elif cam is not None:
            p.grade.looks[cam] = new(p, mood_of(p, cam))
        else:
            p.colour_look = new(p, p.colour_look)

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
    """Body {a level, grade}: that level's grade, all of it. A cut is locked with it; `locked` puts its lock back, for undo.
    With `end` it is what the cut's grade has become at its end; null there: the cut has one colour all through again.
    `look`: the level's own look in the same change, null for the wider one's. A camera whose Light goes back to nothing
    loses what Auto grade adds to it in each light; `lights` puts that back (or not), for undo."""
    if not isinstance(body, dict) or "grade" not in body or not set(body) & LEVEL or set(body) - LEVEL - {"grade", "look", "locked", "lights"} or not isinstance(body.get("lights", True), bool) or not _a_lock(body):
        raise _bad("Send {grade} and a level.")
    look: dict = {}
    if "look" in body:
        try:
            look["look"] = None if body["look"] is None else ColourLook.model_validate(body["look"])
        except ValidationError as exc:
            raise _said(exc) from None
    _put_grade(es, svc, project_id, _at(body), _grade(body["grade"]) if body["grade"] is not None or not body.get("end") else None, body.get("locked"), lights=body.get("lights"), **look)
    return _view(es, svc, project_id)


def _put_grade(es: EditService, svc: Services, project_id: str, at: At, grade: Grade | None, locked: bool | None = None, new_files: tuple[ColourFile, ...] = (), lights: bool | None = None, **own) -> None:
    """`own`: {look}, the level's own look, None for the wider one's; left as it is without it. `new_files`: colour files it needs."""
    look: ColourLook | None = own.get("look")

    def ready(p: Project) -> None:
        have = {f.id for f in p.colour_files}
        p.colour_files = [*p.colour_files, *(f for f in new_files if f.id not in have)]
        if look is not None and look.file is not None and look.file not in {f.id for f in p.colour_files}:
            raise _bad("look: not in this project")

    if at.cut_t is not None:
        _cut_at(set_shots(es, project_id), at.cut_t)  # 404 before anything is changed
        svc.mutate(project_id, ready)
        _set_cut(es, project_id, at.cut_t, lambda *_: {"grade_to" if at.end else "grade": grade} | own, locked)
        return
    parts = _parts(es, project_id) if at.section_t is not None else []

    def apply(p: Project) -> None:
        cam = _camera(p, at.camera_id)
        ready(p)
        if at.section_t is not None:
            return _in_section(p, parts, at.section_t, grade=grade, look=look, clear_look="look" in own and look is None)
        if "look" in own:
            if cam is None:
                p.colour_look = look or ColourLook()
            elif look is None:
                p.grade.looks.pop(cam, None)
            else:
                p.grade.looks[cam] = look
        if cam is not None:
            reset = grade.light_plain and cam in p.grade.cameras and not p.grade.cameras[cam].light_plain
            on = lights if lights is not None else not reset and cam not in p.grade.unlit
            p.grade.unlit = sorted({*p.grade.unlit} - {cam} | (set() if on or not p.grade.lights else {cam}))
        if cam is None:
            p.grade.all = grade
        elif grade.plain:
            p.grade.cameras.pop(cam, None)
        else:
            p.grade.cameras[cam] = grade

    svc.mutate(project_id, apply)


# -- grades kept in the app, for any project


def _own(es: EditService, svc: Services, project_id: str, at: At) -> tuple[Grade, ColourLook | None]:
    """The level's grade, and its own look (None: it has the wider one's)."""
    p = svc.load(project_id)
    if at.cut_t is not None:
        shot, _ = _cut_at(set_shots(es, project_id), at.cut_t)
        return (at_end(shot.grade, shot.grade_to) if at.end and shot.grade_to is not None else shot.grade) or Grade(), shot.look
    if at.section_t is not None:
        parts = _parts(es, project_id)
        if part_at(parts, at.section_t) is None:
            raise _no_section()
        had = section_grade(p, parts, at.section_t)
        return (had.grade, had.look) if had else (Grade(), None)
    cam = _camera(p, at.camera_id)
    return (p.grade.all, p.colour_look) if cam is None else (p.grade.cameras.get(cam, Grade()), p.grade.looks.get(cam))


@router.post("/presets")
def save_preset(project_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> dict:
    """Body {name, a level}: what is done on it, kept in the app; one of the same name is replaced. Answers the preset."""
    if not isinstance(body, dict) or not isinstance(body.get("name"), str) or set(body) - LEVEL - {"name"}:
        raise _bad("Send {name} and a level.")
    grade, look = _own(es, svc, project_id, _at(body))
    file = next((f for f in svc.load(project_id).colour_files if look is not None and f.id == look.file), None)
    try:
        return grade_presets.save(body["name"], grade.live, look, file, svc.store.project_dir(project_id)).model_dump(mode="json")
    except ValueError as exc:
        raise ApiError(400, {"error": "invalid_name", "detail": str(exc)}) from None
    except OSError as exc:
        raise ApiError(409, {"error": "cannot_read", "detail": f"Couldn't keep its color file: {exc.strerror or exc}."}) from None


@router.post("/presets/{preset_id}")
def use_preset(project_id: str, preset_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> dict:
    """Body: a level. The preset's grade in place of the level's, and its look when it has one. The view, with `added`: its
    colour file's id when the project didn't have it."""
    if not isinstance(body, dict) or set(body) - LEVEL:
        raise _bad("Send a level.")
    preset = grade_presets.find(preset_id)
    if preset is None:
        raise ApiError(404, {"error": "unknown_preset", "detail": "That preset is no longer there."})
    at, files, look = _at(body), (), {} if preset.look is None else {"look": preset.look}
    had = {f.id for f in svc.load(project_id).colour_files}
    if preset.file is not None:
        try:
            grade_presets.give_file(preset, svc.store.project_dir(project_id))
        except OSError:
            raise ApiError(409, {"error": "file_gone", "detail": f"{preset.file.name}, the color file in this preset, is gone."}) from None
        files = (preset.file,)
    _put_grade(es, svc, project_id, at, preset.grade, new_files=files, **look)
    return _view(es, svc, project_id) | {"added": [f.id for f in files if f.id not in had]}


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
    section_t: float | None = None
    cut_t: float | None = None
    end: bool = False
    t: float | None = None  # where the playhead is in the set: the section and cut there are drawn too
    grade: Grade
    only: OneColour | None = None
    look: ColourLook | None = None  # the level's look while its strength is moved


def _draft_look(es: EditService, project_id: str, project: Project, d: Draft, folder: Path | None = None) -> tuple[Recording, Look]:
    rec = find_recording(project, d.rec_id)
    at = _at(d.model_dump(include=LEVEL))
    finer = at.section_t is not None or at.cut_t is not None
    as_if = project if finer else _as_if(project, _camera(project, at.camera_id), d.grade, d.look)
    now = looks_now(es, project_id, as_if, folder).get(rec.id)
    t = next((x for x in (at.cut_t, d.t, at.section_t) if x is not None), None)
    if now is not None and t is not None:
        parts, shots, shot, span = _parts(es, project_id), set_shots(es, project_id), None, (t, t)
        if any(a - 1e-6 <= t < b - 1e-6 for a, b in whole_shots(shots)):
            shot, end = _cut_at(shots, t)
            span = (shot.start, end)
        if at.section_t is not None:
            as_if = project.model_copy(update={"grade": project.grade.model_copy()})
            _in_section(as_if, parts, at.section_t, grade=d.grade, look=d.look)
        cam = next(c.id for c in project.cameras if rec in c.recordings)
        if shot is not None and shot.camera_id != cam:
            shot = None  # the cut's own colour is on the camera it shows, and no other
        late = shot is not None and shot.grade_to is not None and t > (span[0] + span[1]) / 2  # a wider level moved over a cut that changes: the end that is nearer
        own = d.grade if at.cut_t is not None else (shot.grade_to if late else shot.grade) if shot else None
        look = d.look if at.cut_t is not None and d.look is not None else shot.look if shot else None
        more = cut_colour(as_if, parts, *span, own, look, cam)
        now = camera_look(as_if, folder or es.svc.store.project_dir(project_id), cam, rec, now.lumetri, more)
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
            raise ApiError(404, {"error": "file_gone", "detail": "That color file's copy is gone. Add it again."})
        new.append(back)
    else:
        if not isinstance(body["paths"], list) or not body["paths"] or not all(isinstance(x, str) for x in body["paths"]):
            raise _bad("paths: files or folders")
        picked_paths = [Path(x).expanduser() for x in body["paths"]]
        sources: list[Path] = []
        for x in picked_paths:
            inside = look_files.in_folder(x) if x.is_dir() else [x]
            if (more := len(inside) - look_files.MOST) > 0:
                failed.append({"name": f"{more} more in {x.name}", "why": f"only the first {look_files.MOST} of a folder are added at once"})
            sources += inside[:look_files.MOST]
        if not sources:
            raise ApiError(400, {"error": "bad_colour_file", "detail": "There are no color files in that folder."})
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
            raise ApiError(404, {"error": "unknown_file", "detail": "That color file isn't in the project any more."})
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
        sections = [s if s.look is None or s.look.file != file_id else s.model_copy(update={"look": None}) for s in p.grade.sections]
        p.grade.sections = [s for s in sections if s.look is not None or not s.grade.plain]

    svc.mutate(project_id, apply)
    return _view(es, svc, project_id)


def _finer_colour(project: Project, parts: list, shots: list, at: At, look: ColourLook | None = None, camera_id: str | None = None) -> tuple[CutColour | None, str | None, float]:
    """(what a section or a cut adds, the cut's camera, the middle of it). `look`: in place of its own."""
    if at.cut_t is not None:
        shot, end = _cut_at(shots, at.cut_t)
        return cut_colour(project, parts, shot.start, end, shot.grade_to if at.end else shot.grade, look or shot.look, shot.camera_id), shot.camera_id, (shot.start + end) / 2
    part = part_at(parts, at.section_t)
    if part is None:
        raise _no_section()
    t = (part.start + part.end) / 2
    return cut_colour(project, parts, t, t, None, look, camera_id), None, t


@router.get("/export.cube")
def export_cube(project_id: str, camera_id: str | None = None, section_t: float | None = None, cut_t: float | None = None, end: bool = False,
                es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> Response:
    """What was done on the Colour step as a colour file for normal colour: the whole set's, or a level's with it."""
    project = svc.load(project_id)
    at, more = _at({"camera_id": camera_id, "section_t": section_t, "cut_t": cut_t, "end": end}), None
    if (at.section_t, at.cut_t) != (None, None):
        more, camera_id, _ = _finer_colour(project, _parts(es, project_id), set_shots(es, project_id), at)
    look = grade_alone(project, svc.store.project_dir(project_id), _camera(project, camera_id), more)
    if look.table_plain:
        raise ApiError(409, {"error": "no_grade", "detail": "There's nothing to save yet."})
    return Response(cube_text(lambda g: values(look, g)), media_type="application/octet-stream")


@router.post("/file")
def set_file(project_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service),
             svc: Services = Depends(get_services)) -> dict:
    """Body {profile, path}, or {profile, replaced} for an undo: the file an earlier answer's `replaced` names. The view,
    with `replaced`: the id of the file this one took the place of, null when there was none."""
    if (not isinstance(body, dict) or set(body) not in ({"profile", "path"}, {"profile", "replaced"})
            or body["profile"] not in tuple(LOG_PROFILES)):
        raise _bad("Send {profile, path} or {profile, replaced}.")
    path, back = body.get("path"), body.get("replaced")
    if path is not None and not isinstance(path, str):
        raise _bad("path: a file, or null")
    if "replaced" in body and not isinstance(back, str):
        raise _bad("replaced: an earlier file's id")
    p = svc.load(project_id)  # 404 early
    try:
        was = use_again(body["profile"], back) if back is not None else choose_file(body["profile"], Path(path) if path is not None else None)
    except LookupError:
        raise ApiError(404, {"error": "file_gone", "detail": "That color file's copy is gone. Choose the file again."}) from None
    except ValueError as exc:
        raise ApiError(400, {"error": "bad_colour_file", "detail": f"That file can't be used: {exc}."}) from None
    except OSError as exc:
        raise ApiError(409, {"error": "cannot_read", "detail": f"Couldn't use that file: {exc.strerror or exc}."}) from None
    for cam in p.cameras:
        if any(profile_of(r) == body["profile"] for r in cam.recordings):
            svc.remake_stale_previews(project_id, cam.id)
    return _view(es, svc, project_id) | {"replaced": was}


# -- colour while playing -----------------------------------------------------------------------------


def looks_now(es: EditService, project_id: str, project: Project, folder: Path | None = None, shots: list | None = None) -> dict[str, Look]:
    """{recording id: how its picture is coloured now}. `folder`: where its colour files are, when not in the project's.
    `shots`: the set's cuts, when they are known already."""
    lum: dict = {}
    if project.colour_match.on:
        c = es.context(project_id)
        if c.a is not None:
            lum = ex.colour_lumetri(project, set_shots(es, project_id) if shots is None else shots, c.a.music_span)
    folder = folder or es.svc.store.project_dir(project_id)
    return {rec.id: camera_look(project, folder, cam.id, rec, lum.get(cam.id)) for cam in project.cameras for rec in cam.recordings}


@router.get("/flat")
def get_flat(project_id: str, es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> list[dict]:
    p = svc.load(project_id)
    return flat_cameras(p, svc.store.project_dir(project_id), _parts(es, project_id), recording_spans(p), looks_now(es, project_id, p))


def _shown(rec: Recording, look: Look) -> dict[str, str | None]:
    def tag(original: bool) -> str | None:
        shown = shown_look(rec, look, original)
        return named(shown) if shown is not None else None

    return {"preview": tag(False) if rec.proxy_path else None, "original": tag(True)}


def _live(looks: dict[str, Look], project: Project) -> dict[str, dict[str, Any]]:
    """What the app draws over each recording: `preview` on its proxy, `original` on its own files (a table's key);
    `before` the same with nothing but the camera's own conversion."""
    return {r.id: _shown(r, looks[r.id]) | {"before": _shown(r, converted(looks[r.id]))}
            for c in project.cameras for r in c.recordings if r.media}


def known(es: EditService, svc: Services, project_id: str, name: str | None) -> Look | None:
    """The look of that name. One from before the engine started again is found by naming all the project has now."""
    look = by_name(name)
    if look is None and name:
        _view(es, svc, project_id)
        look = by_name(name)
    return look


@router.get("/cube/{rec_id}")
def cube(project_id: str, rec_id: str, v: str | None = None, of: Literal["preview", "original"] = "preview", before: bool = False,
         es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> Response:
    project = svc.load(project_id)
    rec = find_recording(project, rec_id)
    look = known(es, svc, project_id, v)
    kept = "private, max-age=31536000, immutable" if look is not None else "no-store"
    if look is None:  # not a colour of this project any more: the one it has now, not to be kept under that name
        now = looks_now(es, project_id, project).get(rec.id)
        look = shown_look(rec, converted(now) if before else now, of == "original") if now is not None else None
    if look is None:
        raise ApiError(404, {"error": "not_found", "detail": "this recording's color is right already"})
    return Response(packed(look), media_type="application/octet-stream", headers={"Cache-Control": kept})


# -- the look tiles' picture -----------------------------------------------------------------------


@lru_cache(maxsize=16)
def _decoded(path: str, _mtime_ns: int, t: float, view: str | None = None) -> np.ndarray | None:
    return decode_frame(Path(path), t, 480, View.model_validate_json(view) if view else None)


def _shown_at(project: Project, shots: list, t: float) -> tuple[str, Recording] | None:
    """(camera id, recording) on screen at master `t`; with no cut there, any camera that filmed then."""
    spans = recording_spans(project)
    there = {r.id: (c.id, r) for c in project.cameras for r in c.recordings
             if r.id in project.sync and picture_at(r, 0) is not None
             and spans.get(r.id, (1.0, 0.0))[0] <= t <= spans.get(r.id, (1.0, 0.0))[1] - 0.5}
    shot = next((s for s in shots if s.start <= t < s.end and s.recording_id in there), None)
    return there[shot.recording_id] if shot else next(iter(there.values()), None)


def _moment(project: Project, shots: list, a, camera_id: str | None, at: float | None = None) -> tuple[str, Recording, np.ndarray, float] | None:
    """(camera id, recording, picture as its file has it, when) of the set's best-known moment, on `camera_id` when given; or at
    master time `at`."""
    m0, m1 = a.music_span
    spans = recording_spans(project)
    for t in (at,) if at is not None else (ex.crowd_moment(a)[0] + 1.0, (m0 + m1) / 2, m0 + (m1 - m0) * 0.25):
        if camera_id is None:
            got = _shown_at(project, shots, t)
        else:
            got = next(((c.id, r) for c in project.cameras if c.id == camera_id for r in c.recordings
                        if r.id in project.sync and picture_at(r, 0) is not None
                        and spans.get(r.id, (1.0, 0.0))[0] <= t <= spans.get(r.id, (1.0, 0.0))[1] - 0.5), None)
        if got is None:
            continue
        cam_id, rec = got
        pic = picture_at(rec, to_recording(project.sync[rec.id], t))
        img = _decoded(str(pic[0]), pic[0].stat().st_mtime_ns, round(pic[1], 3), view.model_dump_json() if (view := view_of(rec)) else None) if pic else None
        if img is not None:
            return cam_id, rec, img, t
    return None


@router.get("/frame")
def frame(project_id: str, camera_id: str | None = None, section_t: float | None = None, cut_t: float | None = None,
          name: str = "natural", file: str | None = None, preset: str | None = None, es: EditService = Depends(ex.get_edit_service)) -> Response:
    """The picture for a look's tile: everything done to the camera (the section, the cut), with that look at full
    strength in place of its own. `preset`: with one of the app's saved grades in place of the level's, and its look."""
    level = _at({"camera_id": camera_id, "section_t": section_t, "cut_t": cut_t})
    c = es.context(project_id)
    if c.a is None:
        raise es.svc.no_analysis(c.project)
    project, shots = c.project, set_shots(es, project_id)
    try:
        mood = ColourLook.model_validate({"name": name, "file": file})
    except ValidationError as exc:
        raise _said(exc) from None
    saved = grade_presets.find(preset) if preset else None
    if preset and saved is None:
        raise ApiError(404, {"error": "unknown_preset", "detail": "That preset is no longer there."})
    more, at = None, None
    if (level.section_t, level.cut_t) != (None, None):
        more, _, at = _finer_colour(project, c.a.parts, shots, level, mood)
    got = _moment(project, shots, c.a, _camera(project, camera_id), at) or (_moment(project, shots, c.a, None) if camera_id or at is not None else None)
    if got is None:
        raise ApiError(404, {"error": "no_picture", "detail": "No picture to show yet."})
    cam_id, rec, img, when = got
    as_if = project.model_copy(update={"colour_look": mood, "grade": project.grade.model_copy(update={"looks": {}})})
    if saved is not None:
        elsewhere = saved.file is not None and saved.file.id not in {f.id for f in project.colour_files}
        with_file = project.model_copy(update={"colour_files": [*project.colour_files, saved.file]}) if elsewhere else project
        _, look = _draft_look(es, project_id, with_file, Draft(rec_id=rec.id, grade=saved.grade, look=saved.look, t=None if level.cut_t is not None else when, **level.model_dump()),
                              grade_presets.files_folder() if elsewhere else None)
    else:
        look = looks_now(es, project_id, as_if)[rec.id]
        if level.section_t is not None:
            more, *_ = _finer_colour(project, c.a.parts, shots, level, mood, cam_id)
        elif level.cut_t is None and (light := light_at(project, when)) is not None and cam_id in light.cameras:
            more = CutColour(grades=[light.cameras[cam_id]])
    if more is not None and saved is None:
        look = camera_look(as_if, es.svc.store.project_dir(project_id), cam_id, rec, look.lumetri, more)
    if rec.proxy_path and Path(rec.proxy_path).is_file():  # a preview may have its normal colour already
        look = shown_look(rec, look)
    elif look.plain:
        look = None
    return ex.jpeg(draw_look(look, img, DRAFT_POINTS) if look is not None else img)
