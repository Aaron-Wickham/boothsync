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
    # for every project that hasn't its own (never copied into one)
    export_folder: str | None = None  # where exports are saved; None: each project's own exports/ folder
    description_note: str = ""  # the end of the YouTube description, as last written
    artist: str = ""  # in the sound files' tags, as last written

    @field_validator("effects")
    @classmethod
    def _no_part_overrides(cls, v: EffectSettings) -> EffectSettings:
        return v.model_copy(update={"parts": [], "kinds": {}, "songs": []}) if v.parts or v.kinds or v.songs else v


def _on_a_preset(fx: EffectSettings) -> EffectSettings:
    """Motion saved as a strength (Off / Low / Medium / High, before the presets) as the preset nearest to it, so
    Settings has one to show and new projects start on it. Numbers set by hand stay as they are."""
    from boothsync.edit.motion_presets import nearest_builtin, preset_of, with_motion  # lazy: they import the models

    if fx.motion.params is not None or preset_of(fx) != "custom":
        return fx
    return with_motion(fx, nearest_builtin(fx).setting)


def defaults_path():
    return app_dir() / "defaults.json"


def load_defaults() -> ProjectDefaults:
    try:
        d = ProjectDefaults.model_validate_json(defaults_path().read_text(encoding="utf-8"))
        return d.model_copy(update={"effects": _on_a_preset(d.effects)})
    except FileNotFoundError:
        return ProjectDefaults()
    except (OSError, ValueError, ValidationError) as exc:
        log.warning("ignoring unreadable %s: %s", defaults_path(), exc)
        return ProjectDefaults()


def save_defaults(d: ProjectDefaults) -> None:
    from boothsync.project.store import _atomic_write  # lazy: project.store imports this module

    d = ProjectDefaults.model_validate(d.model_dump())  # parts emptied by the validator
    _atomic_write(defaults_path(), json.dumps(d.model_dump(mode="json"), indent=2))
