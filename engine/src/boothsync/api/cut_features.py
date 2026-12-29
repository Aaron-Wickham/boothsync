"""Shuffle with choices: a few different ways to cut a range, shown before one is kept.

POST .../edit/shuffle {start, end} makes up to CHOICES different cuts of the range (the shots it
touches, widened to whole shots; locks and everything outside kept) without saving anything, each
from its own seed, none the same as the cut there now or as another choice. Each carries the seed and
its shots over the range (camera, recording, edges, Motion), so the app can show a
frame of every shot. POST .../edit/shuffle/apply {start, end, seed} keeps one: made exactly as a
range re-cut from that seed (remembered with the edit, so an update makes the same cut again).
The same two routes sit under a clip's edit (.../clips/{clip_id}/edit/shuffle).

The cut features themselves (hero drops, strobe, pace, role rules and the Motion styles)
are fields of the edit and effect settings, set through the existing PATCH .../edit/settings and
PATCH .../edit/effects routes.
"""
from __future__ import annotations

import secrets
from typing import Any

from fastapi import APIRouter, Body, Depends
from pydantic import BaseModel, Field, ValidationError

from boothsync.api.edit import get_edit_service
from boothsync.api.edit_service import EPS, EditService, Range
from boothsync.api.services import ApiError, Services, get_services
from boothsync.edit.generate import reroll_window
from boothsync.edit.models import Reroll

router = APIRouter(prefix="/api/projects/{project_id}")

CHOICES = 3
TRIES = 24  # seeds tried for CHOICES different cuts (a range with few ways to cut it may give fewer)
SEED_MAX = 1 << 48


class ShuffleBody(BaseModel):
    start: float
    end: float


class ApplyBody(ShuffleBody):
    seed: int = Field(ge=0, lt=SEED_MAX)


def _parse(model: type[BaseModel], body: Any) -> Any:
    try:
        out = model.model_validate(body if body is not None else {})
    except ValidationError as exc:
        err = exc.errors()[0]
        raise ApiError(400, {"error": "invalid_body",
                             "detail": f"{'.'.join(str(x) for x in err.get('loc', ()))}: {err.get('msg')}"}) from None
    if out.end <= out.start:
        raise ApiError(400, {"error": "invalid_body", "detail": "end must come after start"})
    return out


def _key(shots, w0: float, w1: float) -> tuple:
    return tuple((round(s.start, 6), round(s.end, 6), s.camera_id, s.cut == "continue") for s in shots
                 if s.end > w0 + EPS and s.start < w1 - EPS)


def shuffle(es: EditService, pid: str, body: ShuffleBody, clip: str | None = None) -> dict:
    """{start, end (the range widened to whole shots), choices: [{seed, shots}]}; nothing is saved.
    409 no_analysis / no_synced_camera / no_edit."""
    with es.project_lock(pid):
        c = es.context(pid, clip)
        es.require_ready(c)
        prev, _ = es._read(c)
        if prev is None:
            raise ApiError(409, {"error": "no_edit", "detail": "Make an edit first, then shuffle part of it."})
        wide = reroll_window(prev, body.start, body.end)
        if wide is None:
            return {"start": body.start, "end": body.end, "choices": []}
        fixed, _notes = es._fixed(prev, c, Range(start=body.start, end=body.end))
        tracks = es._gen_tracks(c)
        seen = {_key(prev.shots, *wide)}
        choices = []
        first = secrets.randbits(48)
        for k in range(TRIES):
            seed = (first + k) % SEED_MAX
            e = es._generate(c, tracks, seed, fixed)
            key = _key(e.shots, *wide)
            if key in seen:
                continue
            seen.add(key)
            e = es._with_effects(e, c)
            choices.append({"seed": seed, "shots": [s.model_dump(mode="json") for s in e.shots
                                                    if s.end > wide[0] + EPS and s.start < wide[1] - EPS]})
            if len(choices) == CHOICES:
                break
    return {"start": wide[0], "end": wide[1], "choices": choices}


def apply(es: EditService, pid: str, body: ApplyBody, clip: str | None = None) -> dict:
    """The range cut from `seed` (one of the choices), saved as a re-cut; answers with the edit view."""
    with es.project_lock(pid):
        c = es.context(pid, clip)
        es.require_ready(c)
        prev, unreadable = es._read(c)
        if prev is None:
            raise ApiError(409, {"error": "no_edit", "detail": "Make an edit first, then shuffle part of it."})
        c = es._own(pid, c)
        fixed, notes = es._fixed(prev, c, Range(start=body.start, end=body.end))
        wide = reroll_window(prev, body.start, body.end)
        edit = es._generate(c, es._gen_tracks(c), body.seed, fixed)
        older = [r for r in prev.rerolls if wide is None
                 or not (r.start >= wide[0] - EPS and r.end <= wide[1] + EPS)]
        edit = edit.model_copy(update={
            "seed": prev.seed, "rerolls": [*older, Reroll(start=body.start, end=body.end, seed=body.seed)]})
        edit.notes.extend(notes)
        es._save_made(pid, c, edit, unreadable)
    return es.view(pid, clip, check_footage=True)


def _known(project_id: str, svc: Services) -> None:
    svc.store.project_dir(project_id)  # 404 for unknown projects


@router.post("/edit/shuffle")
def shuffle_route(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                  svc: Services = Depends(get_services)) -> dict:
    """Body {start, end}: up to three different cuts of the range, not saved. 400 invalid_body; 409 no_edit."""
    _known(project_id, svc)
    return shuffle(es, project_id, _parse(ShuffleBody, body))


@router.post("/edit/shuffle/apply")
def apply_route(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                svc: Services = Depends(get_services)) -> dict:
    """Body {start, end, seed}: keeps that choice; answers with the edit view."""
    _known(project_id, svc)
    return apply(es, project_id, _parse(ApplyBody, body))


@router.post("/clips/{clip_id}/edit/shuffle")
def clip_shuffle_route(project_id: str, clip_id: str, body: Any = Body(None),
                       es: EditService = Depends(get_edit_service), svc: Services = Depends(get_services)) -> dict:
    _known(project_id, svc)
    return shuffle(es, project_id, _parse(ShuffleBody, body), clip_id)


@router.post("/clips/{clip_id}/edit/shuffle/apply")
def clip_apply_route(project_id: str, clip_id: str, body: Any = Body(None),
                     es: EditService = Depends(get_edit_service), svc: Services = Depends(get_services)) -> dict:
    _known(project_id, svc)
    return apply(es, project_id, _parse(ApplyBody, body), clip_id)
