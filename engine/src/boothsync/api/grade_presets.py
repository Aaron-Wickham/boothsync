"""The user's saved grades, app-wide (boothsync.grade_presets). Saving one and using one are a project's: api/colour.py."""
from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from boothsync import grade_presets
from boothsync.api.services import ApiError

router = APIRouter(prefix="/api/grade-presets")
_GONE = {"error": "unknown_preset", "detail": "That preset is no longer there."}


class Name(BaseModel):
    name: str


@router.get("")
def presets() -> dict:
    return {"presets": [x.model_dump(mode="json") for x in grade_presets.all_presets()]}


@router.patch("/{preset_id}")
def rename(preset_id: str, body: Name) -> dict:
    try:
        new = grade_presets.rename(preset_id, body.name)
    except ValueError as exc:
        raise ApiError(400, {"error": "invalid_name", "detail": str(exc)}) from None
    if new is None:
        raise ApiError(404, _GONE)
    return new.model_dump(mode="json")


@router.delete("/{preset_id}")
def remove(preset_id: str) -> dict:
    if not grade_presets.remove(preset_id):
        raise ApiError(404, _GONE)
    return {"ok": True}
