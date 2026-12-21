"""What a new project starts from: Energy, the shot plan and effect settings, kept in `paths.app_dir()/defaults.json`.

Part overrides and shot-size ratios belong to one song map and one set of cameras, so they never
carry over: `parts` (and Motion's `songs` and `kinds`: only the whole set's Motion carries over) is
always empty here. A missing or unreadable file is the built-ins, never an error.
"""
from __future__ import annotations

import json
import logging
from typing import Literal

from pydantic import BaseModel, Field, ValidationError, field_validator

from boothsync.paths import app_dir
from boothsync.project.models import EffectSettings

log = logging.getLogger(__name__)


class ProjectDefaults(BaseModel):
    energy: Literal[0.5, 1, 2] = 1
    plan: Literal["club", "crowd", "dj", "even"] = "club"  # roles, not cameras: it carries over
    effects: EffectSettings = Field(default_factory=EffectSettings)

    @field_validator("effects")
    @classmethod
    def _no_part_overrides(cls, v: EffectSettings) -> EffectSettings:
        return v.model_copy(update={"parts": [], "kinds": {}, "songs": []}) if v.parts or v.kinds or v.songs else v


def defaults_path():
    return app_dir() / "defaults.json"


def load_defaults() -> ProjectDefaults:
    try:
        return ProjectDefaults.model_validate_json(defaults_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return ProjectDefaults()
    except (OSError, ValueError, ValidationError) as exc:
        log.warning("ignoring unreadable %s: %s", defaults_path(), exc)
        return ProjectDefaults()


def save_defaults(d: ProjectDefaults) -> None:
    from boothsync.project.store import _atomic_write  # lazy: project.store imports this module

    d = ProjectDefaults.model_validate(d.model_dump())  # parts emptied by the validator
    _atomic_write(defaults_path(), json.dumps(d.model_dump(mode="json"), indent=2))
