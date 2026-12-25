"""A clip's own edit: the routes of /edit over the clip's span, with its own settings and effects.

Mutating routes (POST / PATCH) pass the app's Host and Origin guards like every other mutating
route (boothsync.local_guard). Every route answers with the edit view plus
`clip` {id, start, end, seconds, in_range}. They never read-modify-write the full set's edit
(edit/edit.json; `copy` and `set_span` only read it). 404 unknown_clip."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends

from boothsync.api.edit import get_edit_service, parse_generate, run_shot_ops
from boothsync.api.edit_service import EditService
from boothsync.api.services import Services, get_services

router = APIRouter(prefix="/api/projects/{project_id}/clips/{clip_id}/edit")


def _known(project_id: str, svc: Services) -> None:
    svc.store.project_dir(project_id)  # 404 for unknown projects


@router.get("")
def get_clip_edit(project_id: str, clip_id: str, es: EditService = Depends(get_edit_service)) -> dict:
    return es.view(project_id, clip_id, check_footage=True)


@router.post("/generate")
def generate_clip_edit(project_id: str, clip_id: str, body: Any = Body(None),
                       es: EditService = Depends(get_edit_service), svc: Services = Depends(get_services)) -> dict:
    """Body: as /edit/generate, plus copy?: bool (the set's current cuts over the clip's span; fresh
    cuts and a `fresh_not_copied` note when the set has none there yet). The first make copies the
    project's settings and effects into the clip."""
    _known(project_id, svc)
    return es.generate(project_id, parse_generate(body), clip_id)


@router.patch("/settings")
def patch_clip_settings(project_id: str, clip_id: str, body: Any = Body(None),
                        es: EditService = Depends(get_edit_service), svc: Services = Depends(get_services)) -> dict:
    """Body: a partial EditSettings, saved to the clip; its edit is regenerated with the same seed."""
    _known(project_id, svc)
    return es.patch_settings(project_id, body, clip_id)


@router.patch("/effects")
def patch_clip_effects(project_id: str, clip_id: str, body: Any = Body(None),
                       es: EditService = Depends(get_edit_service), svc: Services = Depends(get_services)) -> dict:
    """Body: a partial EffectSettings, saved to the clip; its edit's effects are placed again."""
    _known(project_id, svc)
    return es.patch_effects(project_id, body, clip_id)


@router.post("/effects/preset")
def apply_clip_preset(project_id: str, clip_id: str, body: Any = Body(None),
                      es: EditService = Depends(get_edit_service), svc: Services = Depends(get_services)) -> dict:
    """Body {preset_id, clear_overrides?}, as the full set's route, on the clip's own settings."""
    _known(project_id, svc)
    return es.apply_preset(project_id, body, clip_id)


@router.patch("/shots")
def patch_clip_shots(project_id: str, clip_id: str, body: Any = Body(None),
                     es: EditService = Depends(get_edit_service), svc: Services = Depends(get_services)) -> dict:
    """Body: {"ops": [...]}: the ops of /edit/shots, plus set_span {start, end} (ends snap to the
    nearest grid beats; 15 to 60 s, or toward that range; added time from the set's current cuts,
    else fresh) and set_framing {t, framing | null} (the shot at t; locks it). restore also sets the
    clip's span from the restored shots. 409 edit_stale when the clip's range moved since its edit
    was made (only restore and set_span then)."""
    _known(project_id, svc)
    return run_shot_ops(body, lambda ops: es.patch_shots(project_id, ops, clip_id))
