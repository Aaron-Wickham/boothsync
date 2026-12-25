"""Cuts' Looks: the list, app-wide (/api/looks), and what one would cut, tried without saving
(/api/projects/{id}/edit/preview). Applying one is the ordinary PATCH .../edit/settings.

The dry run makes the whole edit exactly as that PATCH would (the edit's own seed, its locked cuts, its
re-cut ranges) and answers the part asked for: a cut depends on the ones before it, so a walk of the span
alone would show cuts the user does not get. Nothing is written. What it read (the project, its analysis,
the edit) is kept until one of those files changes, and so is each Look's edit, so a second Look, or the
same one elsewhere in the set, is quick.
"""
from __future__ import annotations

import threading
from collections import OrderedDict
from dataclasses import replace
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends
from pydantic import BaseModel, Field, ValidationError

from boothsync.api.edit import get_edit_service
from boothsync.api.edit_service import EPS, Ctx, EditService
from boothsync.api.services import ApiError, Services, get_services
from boothsync.edit import looks, store
from boothsync.edit.footage import CamTrack
from boothsync.edit.models import Edit, Shot
from boothsync.project.models import EditSettings

router = APIRouter()

SPAN_MAX_S = 60.0
KEPT = 12  # edits kept, over every Look and project


class SaveBody(BaseModel):
    name: str = Field(min_length=1, max_length=looks.NAME_MAX)
    settings: looks.LookSettings


class RenameBody(BaseModel):
    name: str = Field(min_length=1, max_length=looks.NAME_MAX)


class PreviewBody(BaseModel):
    start: float = Field(ge=0, allow_inf_nan=False)
    end: float = Field(allow_inf_nan=False)
    settings: looks.LookSettings


def _named(name: str) -> str:
    if not name.strip():
        raise ApiError(400, {"error": "invalid_name", "detail": "Give the Look a name."})
    return name


def _no_builtin(look_id: str) -> None:
    if any(x.id == look_id for x in looks.BUILTIN):
        raise ApiError(400, {"error": "builtin_look", "detail": "The app's own Looks can't be changed."})


_GONE = {"error": "unknown_look", "detail": "That Look is no longer there."}


@router.get("/api/looks")
def get_looks() -> dict:
    """{looks: [{id, name, builtin, settings}]}, the app's own first."""
    return {"looks": [x.model_dump(mode="json") for x in looks.all_looks()]}


@router.post("/api/looks")
def post_look(body: SaveBody) -> dict:
    """Save the user's own Look {name, settings}; one of theirs by that name is replaced. Answers the Look.
    400 invalid_name: blank, a built-in's name, settings that already are a Look, or too many."""
    try:
        return looks.save_look(_named(body.name), body.settings).model_dump(mode="json")
    except ValueError as exc:
        raise ApiError(400, {"error": "invalid_name", "detail": str(exc)}) from None


@router.patch("/api/looks/{look_id}")
def patch_look(look_id: str, body: RenameBody) -> dict:
    """Rename one of the user's own {name}. 400 builtin_look / invalid_name; 404 unknown_look."""
    _no_builtin(look_id)
    try:
        look = looks.rename_look(look_id, _named(body.name))
    except ValueError as exc:
        raise ApiError(400, {"error": "invalid_name", "detail": str(exc)}) from None
    if look is None:
        raise ApiError(404, _GONE)
    return look.model_dump(mode="json")


@router.delete("/api/looks/{look_id}")
def remove_look(look_id: str) -> dict:
    """Delete one of the user's own. 400 builtin_look; 404 unknown_look."""
    _no_builtin(look_id)
    if not looks.delete_look(look_id):
        raise ApiError(404, _GONE)
    return {"ok": True}


# ------------------------------------------------------------------ the dry run


def _files_stamp(pdir: Path) -> tuple:
    """Every file the dry run reads, as it is now: the project (settings, sync, song map), the edit, the
    analysis and the footage and people checks (written whole, so their folders' times change with them)."""
    out = []
    for p in (pdir / "project.json", store.edit_path(pdir), pdir / "analysis", pdir / "analysis" / "analysis.json",
              pdir / "analysis" / "video", pdir / "analysis" / "people"):
        try:
            st = p.stat()
            out.append((st.st_mtime_ns, st.st_ino, st.st_size))
        except OSError:
            out.append(None)
    return tuple(out)


_guard = threading.Lock()
_inputs: tuple[tuple, tuple[Ctx, Edit, list[CamTrack]]] | None = None  # the last project previewed
_made: OrderedDict[tuple, list[Shot]] = OrderedDict()


def _read(es: EditService, pid: str, key: tuple) -> tuple[Ctx, Edit, list[CamTrack]]:
    global _inputs
    with _guard:
        if _inputs is not None and _inputs[0] == key:
            return _inputs[1]
    c = es.context(pid)
    es.require_ready(c)
    prev, _ = es._read(c)
    if prev is None:
        raise ApiError(409, {"error": "no_edit", "detail": "Make an edit first, then preview a Look."})
    got = (c, prev, es._gen_tracks(c))
    with _guard:
        _inputs = (key, got)
    return got


def preview(es: EditService, pid: str, body: PreviewBody) -> dict:
    """{start, end, shots}: the cuts over [start, end) with these settings, whole shots, Motion placed.
    409 no_analysis / no_synced_camera / no_edit."""
    key = (pid, *_files_stamp(es.svc.store.project_dir(pid)))
    look_key = (*key, body.settings.model_dump_json())
    with _guard:
        shots = _made.get(look_key)
        if shots is not None:
            _made.move_to_end(look_key)
    if shots is None:
        c, prev, tracks = _read(es, pid, key)
        settings = EditSettings.model_validate(c.settings.model_dump() | body.settings.model_dump())
        c = replace(c, settings=settings)
        fixed, _notes = es._fixed(prev, c, None)
        edit, _notes = es._replay(c, tracks, prev.seed, fixed, prev.rerolls)
        shots = es._with_effects(edit, c).shots
        with _guard:
            _made[look_key] = shots
            while len(_made) > KEPT:
                _made.popitem(last=False)
    return {"start": body.start, "end": body.end,
            "shots": [s.model_dump(mode="json") for s in shots if s.end > body.start + EPS and s.start < body.end - EPS]}


@router.post("/api/projects/{project_id}/edit/preview")
def preview_route(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                  svc: Services = Depends(get_services)) -> dict:
    """Body {start, end, settings: a Look's}: what those settings would cut there (at most a minute). Nothing is
    saved. 400 invalid_body; 409 no_edit."""
    svc.store.project_dir(project_id)  # 404 for unknown projects
    try:
        b = PreviewBody.model_validate(body if body is not None else {})
    except ValidationError as exc:
        err = exc.errors()[0]
        raise ApiError(400, {"error": "invalid_body",
                             "detail": f"{'.'.join(str(x) for x in err.get('loc', ()))}: {err.get('msg')}"}) from None
    if not 0 < b.end - b.start <= SPAN_MAX_S:
        raise ApiError(400, {"error": "invalid_body", "detail": "end must come after start, within a minute"})
    return preview(es, project_id, b)
