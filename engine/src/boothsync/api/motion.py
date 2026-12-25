"""Motion's numbers and presets, app-wide: /api/motion. (Applying one to a project: /edit/effects/preset.)"""
from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel, Field

from boothsync.api.services import ApiError
from boothsync.edit import motion_presets as mp
from boothsync.project.models import EffectSetting

router = APIRouter(prefix="/api/motion", tags=["motion"])


class PresetBody(BaseModel):
    name: str = Field(min_length=1, max_length=mp.NAME_MAX)
    setting: EffectSetting


class RenameBody(BaseModel):
    name: str = Field(min_length=1, max_length=mp.NAME_MAX)


@router.get("")
def get_motion() -> dict:
    """{fields, presets}: every number (key, label, range, step, default, options, mp4_only) and every preset,
    the app's own first."""
    return {"fields": mp.FIELDS, "presets": [p.model_dump(mode="json") for p in mp.all_presets()]}


@router.get("/presets")
def get_presets() -> dict:
    return {"presets": [p.model_dump(mode="json") for p in mp.all_presets()]}


@router.post("/presets")
def post_preset(body: PresetBody) -> dict:
    """Save the user's own preset {name, setting}; one of theirs by that name is replaced. Answers the preset.
    400 invalid_name: blank, or a built-in's name."""
    if not body.name.strip():
        raise ApiError(400, {"error": "invalid_name", "detail": "Give the preset a name."})
    try:
        return mp.save_preset(body.name, body.setting).model_dump(mode="json")
    except ValueError as exc:
        raise ApiError(400, {"error": "invalid_name", "detail": str(exc)}) from None


@router.patch("/presets/{preset_id}")
def patch_preset(preset_id: str, body: RenameBody) -> dict:
    """Rename one of the user's own {name}. 400 builtin_preset / invalid_name; 404 unknown_preset."""
    if any(p.id == preset_id for p in mp.BUILTIN):
        raise ApiError(400, {"error": "builtin_preset", "detail": "The app's own presets can't be changed."})
    if not body.name.strip():
        raise ApiError(400, {"error": "invalid_name", "detail": "Give the preset a name."})
    try:
        preset = mp.rename_preset(preset_id, body.name)
    except ValueError as exc:
        raise ApiError(400, {"error": "invalid_name", "detail": str(exc)}) from None
    if preset is None:
        raise ApiError(404, {"error": "unknown_preset", "detail": "That preset is no longer there."})
    return preset.model_dump(mode="json")


@router.delete("/presets/{preset_id}")
def remove_preset(preset_id: str) -> dict:
    """Delete one of the user's own. 400 builtin_preset; 404 unknown_preset."""
    if any(p.id == preset_id for p in mp.BUILTIN):
        raise ApiError(400, {"error": "builtin_preset", "detail": "The app's own presets can't be deleted."})
    if not mp.delete_preset(preset_id):
        raise ApiError(404, {"error": "unknown_preset", "detail": "That preset is no longer there."})
    return {"ok": True}
