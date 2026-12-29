"""New-project defaults. POST passes the app's Host and Origin guards like every mutating route."""
from __future__ import annotations

from fastapi import APIRouter, Depends

from boothsync.api.export_saving import picked_folder
from boothsync.api.services import Services, get_services
from typing import Literal

from pydantic import BaseModel

from boothsync.defaults import LOOK_KEYS, change_defaults, load_defaults
from boothsync.edit.looks import LookSettings
from boothsync.edit.motion_presets import with_motion
from boothsync.project.models import EffectSetting

router = APIRouter(prefix="/api/defaults")


@router.post("/from-project/{project_id}")
def defaults_from_project(project_id: str, svc: Services = Depends(get_services)) -> dict:
    """Save the project's Look (its six cut settings) and effect settings (not part overrides or ratios) as what
    new projects start from; answers the saved ProjectDefaults. 404 for an unknown project."""
    project = svc.load(project_id)
    return change_defaults(lambda _: {**{k: getattr(project.edit_settings, k) for k in LOOK_KEYS},
                                      "effects": project.effect_settings}).model_dump(mode="json")


@router.get("")
def get_defaults() -> dict:
    """What new projects start from (Settings)."""
    return load_defaults().model_dump(mode="json")


class DefaultsPatch(BaseModel):
    look: LookSettings | None = None  # all six of a Look's settings at once
    energy: Literal[0.5, 1, 2] | None = None
    plan: Literal["club", "crowd", "dj", "even"] | None = None
    motion: EffectSetting | None = None
    export_folder: str | None = None  # null: each project's own folder


@router.patch("")
def patch_defaults(body: DefaultsPatch) -> dict:
    """Change what new projects start from (Settings); answers the saved ProjectDefaults."""
    upd: dict = body.look.model_dump() if body.look is not None else {}
    upd |= {k: v for k, v in (("energy", body.energy), ("plan", body.plan)) if v is not None}
    if "export_folder" in body.model_fields_set:
        upd["export_folder"] = picked_folder(body.export_folder) if body.export_folder else None
    motion = body.motion
    return change_defaults(lambda d: upd if motion is None else upd | {"effects": with_motion(d.effects, motion)}).model_dump(mode="json")
