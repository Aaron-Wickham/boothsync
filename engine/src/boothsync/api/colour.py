"""Colour: how each camera was filmed, the look over the set, and what the app needs to show both live.

Routes under /api/projects/{project_id}/colour:
- GET  ""                      -> {cameras, profiles, looks, look, match}: each camera's state
                                  (camera_colour.camera_state), the log curves to choose from, the looks'
                                  numbers (boothsync.looks) and, with Match colour on, a curve per channel for
                                  each camera, and per recording the name of the table the app draws it with (/cube)
- PUT  /cameras/{camera_id}    {profile: a ColorProfile | null (Auto), match?: true (Match colour on too),
                                  asked?: true (only the clips whose files don't say)} -> the same view; the camera's files are
                                  read again, and its previews remade only when its colour changed
- PATCH /look                  {name, strength} -> the same view
- POST /file                   {profile, path | null}: the maker's own .cube for a log curve (null: BoothSync's)
- GET  /cube/{rec_id}          -> the table the app draws the recording with (boothsync.grade.packed): its colour, match and
                                  look. ?of=preview (its proxy) or original (its own files); ?v= is its key (a camera's
                                  `live`), so it may be kept
- GET  /frame                  -> a JPEG of the set's best-known moment, normal and matched, for the look tiles
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import numpy as np
from fastapi import APIRouter, Body, Depends
from fastapi.responses import Response
from pydantic import ValidationError

from boothsync.api import export as ex
from boothsync.api.edit_service import EditService
from boothsync.api.services import ApiError, Services, find_recording, get_services
from boothsync.camera_colour import as_normal, camera_state, profile_of
from boothsync.colour_files import choose_file, own_names
from boothsync.colour_match import apply as apply_match, decode_frame
from boothsync.edit.footage import recording_spans
from boothsync.grade import Look, by_name, look_of, named, packed, shown_look
from boothsync.looks import LOOKS
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.project.models import ColourLook, Project, Recording
from boothsync.sync.service import to_recording

router = APIRouter(prefix="/api/projects/{project_id}/colour")

CURVE_POINTS = 65


def _shots(es: EditService, project_id: str) -> list:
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
            for cam, lum in ex.colour_lumetri(project, _shots(es, project_id), c.a.music_span).items()}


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


@router.patch("/look")
def patch_look(project_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service),
               svc: Services = Depends(get_services)) -> dict:
    if not isinstance(body, dict) or not body or set(body) - {"name", "strength"}:
        raise _bad("Send any of: name, strength.")

    def apply(p: Project) -> None:
        try:
            p.colour_look = ColourLook.model_validate(p.colour_look.model_dump() | body)
        except ValidationError as exc:
            raise _bad(str(exc.errors()[0].get("msg"))) from None

    svc.mutate(project_id, apply)
    return _view(es, svc, project_id)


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
            lum = ex.colour_lumetri(project, _shots(es, project_id), c.a.music_span)
    out = {}
    for cam in project.cameras:
        for rec in cam.recordings:
            try:
                out[rec.id] = look_of(rec, lum.get(cam.id), project.colour_look)
            except OSError:  # no room for the camera's colour file: the picture as filmed
                out[rec.id] = Look(lumetri=lum.get(cam.id), mood=project.colour_look)
    return out


def _live(looks: dict[str, Look], project: Project) -> dict[str, dict[str, str | None]]:
    """What the app draws over each recording: `preview` on its proxy, `original` on its own files (a table's key)."""
    def tag(rec: Recording, original: bool) -> str | None:
        look = shown_look(rec, looks[rec.id], original)
        return named(look) if look is not None else None

    return {r.id: {"preview": tag(r, False) if r.proxy_path else None, "original": tag(r, True)}
            for c in project.cameras for r in c.recordings if r.media}


@router.get("/cube/{rec_id}")
def cube(project_id: str, rec_id: str, v: str | None = None, of: Literal["preview", "original"] = "preview",
         es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> Response:
    project = svc.load(project_id)
    rec = find_recording(project, rec_id)
    look = by_name(v)
    kept = "private, max-age=31536000, immutable" if look is not None else "no-store"
    if look is None:  # a name from before the engine started again: the colour it has now, not to be kept under that name
        now = looks_now(es, project_id, project).get(rec.id)
        look = shown_look(rec, now, of == "original") if now is not None else None
    if look is None:
        raise ApiError(404, {"error": "not_found", "detail": "this recording's colour is right already"})
    return Response(packed(look), media_type="application/octet-stream", headers={"Cache-Control": kept})


# -- the look tiles' picture -----------------------------------------------------------------------


@lru_cache(maxsize=16)
def _decoded(path: str, _mtime_ns: int, t: float) -> np.ndarray | None:
    return decode_frame(Path(path), t, 480)


def _shown_at(project: Project, shots: list, t: float) -> tuple[str, Recording] | None:
    """(camera id, recording) on screen at master `t`; with no cut there, any camera that filmed then."""
    spans = recording_spans(project)
    there = {r.id: (c.id, r) for c in project.cameras for r in c.recordings
             if r.proxy_path and Path(r.proxy_path).is_file() and r.id in project.sync
             and spans.get(r.id, (1.0, 0.0))[0] <= t <= spans.get(r.id, (1.0, 0.0))[1] - 0.5}
    shot = next((s for s in shots if s.start <= t < s.end and s.recording_id in there), None)
    return there[shot.recording_id] if shot else next(iter(there.values()), None)


@router.get("/frame")
def frame(project_id: str, es: EditService = Depends(ex.get_edit_service)) -> Response:
    c = es.context(project_id)
    if c.a is None:
        raise ApiError(409, {"error": "no_analysis", "detail": "Wait for the music analysis to finish, then try again."})
    project, shots = c.project, _shots(es, project_id)
    m0, m1 = c.a.music_span
    for t in (ex.crowd_moment(c.a)[0] + 1.0, (m0 + m1) / 2, m0 + (m1 - m0) * 0.25):
        got = _shown_at(project, shots, t)
        if got is None:
            continue
        cam_id, rec = got
        proxy = Path(rec.proxy_path or "")
        img = _decoded(str(proxy), proxy.stat().st_mtime_ns, round(to_recording(project.sync[rec.id], t), 3))
        if img is None:
            continue
        img = as_normal(rec, img)
        lum = ex.colour_lumetri(project, shots, c.a.music_span).get(cam_id)
        return ex.jpeg(apply_match(img, lum) if lum is not None else img)
    raise ApiError(404, {"error": "no_picture", "detail": "No picture to show yet."})

