"""Edit routes: the generated cut, its settings and hand changes to shots.

Mutating routes (POST / PATCH) pass the app's Host and Origin guards like every other mutating
route (boothsync.local_guard). Every route answers with the same view:
{status: none|ready|stale|blocked, edit, settings, footage, blocked_reason, warning}."""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, Body, Depends, Request
from pydantic import ValidationError

from boothsync.api.edit_service import EditService, GenerateBody, InvalidOp, ShotOpsBody
from boothsync.api.services import ApiError, Services, get_services

router = APIRouter(prefix="/api/projects/{project_id}/edit")


def get_edit_service(request: Request) -> EditService:
    return request.app.state.edit


def _known(project_id: str, svc: Services) -> None:
    svc.store.project_dir(project_id)  # 404 for unknown projects


@router.get("")
def get_edit(project_id: str, es: EditService = Depends(get_edit_service)) -> dict:
    return es.view(project_id, check_footage=True)


@router.post("/generate")
def generate_edit(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                  svc: Services = Depends(get_services)) -> dict:
    """Body: {reroll?: {start, end} | "all", keep_seed?: bool}. A first generate and "all" use a
    fresh seed; keep_seed (Update edit) keeps the seed; a range re-cuts only the shots it touches.
    Locked shots are kept. 409 no_analysis / no_synced_camera / no_edit (range without an edit)."""
    _known(project_id, svc)
    return es.generate(project_id, parse_generate(body))


@router.patch("/settings")
def patch_settings(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                   svc: Services = Depends(get_services)) -> dict:
    """Body: a partial EditSettings {energy?, ratios?, part_overrides?}. Saved; an existing edit
    is regenerated with the same seed (locked shots kept)."""
    _known(project_id, svc)
    return es.patch_settings(project_id, body)


@router.patch("/effects")
def patch_effects(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                  svc: Services = Depends(get_services)) -> dict:
    """Body: a partial EffectSettings {motion?, parts?}; the Motion setting is
    {on, intensity 0-100}, `parts` replaces the whole override list. Saved to the project; the current
    edit's effects are placed again (never its cut, status or hash). 400 invalid_body."""
    _known(project_id, svc)
    return es.patch_effects(project_id, body)


@router.post("/effects/preset")
def apply_preset(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                 svc: Services = Depends(get_services)) -> dict:
    """Body {preset_id, clear_overrides?}: the whole set's Motion becomes the preset's (boothsync.api.motion lists
    them); the edit's effects are placed again. Answers the edit view. 404 unknown_preset."""
    _known(project_id, svc)
    return es.apply_preset(project_id, body)


@router.patch("/shots")
def patch_shots(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                svc: Services = Depends(get_services)) -> dict:
    """Body: {"ops": [...]}, applied in order, all or nothing. Ops: lock {start, end},
    unlock {start, end} (every shot overlapping), set_camera {t, camera_id} (the shot at t; locks
    it; flagged no_footage when that camera has no picture there), restore {edit} (undo / redo).
    400 invalid_op with the failing op's index; 409 no_edit before a first generate."""
    _known(project_id, svc)
    return run_shot_ops(body, lambda ops: es.patch_shots(project_id, ops))


def parse_generate(body: Any) -> GenerateBody:
    try:
        return GenerateBody.model_validate(body if body is not None else {})
    except ValidationError as exc:
        raise ApiError(400, {"error": "invalid_body", "detail": _detail(exc)}) from None


def run_shot_ops(body: Any, patch: Callable[[list], dict]) -> dict:
    """Parse {"ops": [...]} and run `patch` on them; 400 invalid_op with the failing op's index."""
    try:
        ops = ShotOpsBody.model_validate(body).ops
    except ValidationError as exc:
        err = exc.errors()[0]
        loc = list(err.get("loc", ()))
        index = loc[1] if len(loc) > 1 and loc[0] == "ops" and isinstance(loc[1], int) else None
        raise ApiError(400, {"error": "invalid_op", "index": index, "detail": _detail(exc)}) from None
    if not ops:
        raise ApiError(400, {"error": "invalid_op", "index": None, "detail": "ops: send at least one operation"})
    try:
        return patch(ops)
    except InvalidOp as exc:
        raise ApiError(400, {"error": "invalid_op", "index": exc.index, "detail": exc.detail,
                             "reason": exc.reason}) from None


def _detail(exc: ValidationError) -> str:
    err = exc.errors()[0]
    return f"{'.'.join(str(x) for x in err.get('loc', ()))}: {err.get('msg', 'invalid')}"
