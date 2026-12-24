"""New-project defaults. POST passes the app's Host and Origin guards like every mutating route."""
from __future__ import annotations

from fastapi import APIRouter, Depends

from boothsync.api.export_saving import picked_folder
from boothsync.api.services import Services, get_services
from typing import Literal

from pydantic import BaseModel

from boothsync.defaults import ProjectDefaults, load_defaults, save_defaults
from boothsync.edit.motion_presets import with_motion
from boothsync.project.models import EffectSetting

router = APIRouter(prefix="/api/defaults")


@router.post("/from-project/{project_id}")
def defaults_from_project(project_id: str, svc: Services = Depends(get_services)) -> dict:
    """Save the project's Energy and effect settings (not part overrides or ratios) as what new
    projects start from; answers the saved ProjectDefaults. 404 for an unknown project."""
    project = svc.load(project_id)
    d = load_defaults().model_copy(update={"energy": project.edit_settings.energy, "plan": project.edit_settings.plan,
                                           "effects": project.effect_settings})
    save_defaults(d)
    return load_defaults().model_dump(mode="json")


@router.get("")
def get_defaults() -> dict:
    """What new projects start from (Settings)."""
    return load_defaults().model_dump(mode="json")


class DefaultsPatch(BaseModel):
    energy: Literal[0.5, 1, 2] | None = None
    plan: Literal["club", "crowd", "dj", "even"] | None = None
    motion: EffectSetting | None = None
    export_folder: str | None = None  # null: each project's own folder


@router.patch("")
def patch_defaults(body: DefaultsPatch) -> dict:
    """Change what new projects start from (Settings); answers the saved ProjectDefaults."""
    d = load_defaults()
    upd: dict = {k: v for k, v in (("energy", body.energy), ("plan", body.plan)) if v is not None}
    if body.motion is not None:
        upd["effects"] = with_motion(d.effects, body.motion)
    if "export_folder" in body.model_fields_set:
        upd["export_folder"] = picked_folder(body.export_folder) if body.export_folder else None
    d = d.model_copy(update=upd)
    save_defaults(d)
    return load_defaults().model_dump(mode="json")
