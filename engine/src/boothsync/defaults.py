"""What a new project starts from: a Look's six cut settings and the effect settings, kept in `paths.app_dir()/defaults.json`.

Part overrides and shot-size ratios belong to one song map and one set of cameras, so they never
carry over: `parts` (and Motion's `songs` and `kinds`: only the whole set's Motion carries over) is
always empty here. A missing or unreadable file is the built-ins, never an error.
"""
from __future__ import annotations

import json
import logging
import threading
from collections.abc import Callable
from typing import Literal

from pydantic import BaseModel, Field, ValidationError, field_validator

from boothsync.paths import app_dir
from boothsync.project.models import EffectSettings

log = logging.getLogger(__name__)
_changing = threading.Lock()


class ProjectDefaults(BaseModel):
    energy: Literal[0.5, 1, 2] = 1
    plan: Literal["club", "crowd", "dj", "even"] = "club"  # roles, not cameras: it carries over
    # the rest of a Look (boothsync.edit.looks.LookSettings, with its defaults)
    hero_drops: bool = True
    strobe: bool = False
    pace_from_energy: bool = True
    role_rules: bool = True
    effects: EffectSettings = Field(default_factory=EffectSettings)
    # for every project that hasn't its own (never copied into one)
    export_folder: str | None = None  # where exports are saved; None: each project's own exports/ folder
    description_note: str = ""  # the end of the YouTube description, as last written
    artist: str = ""  # in the sound files' tags, as last written

    @field_validator("effects")
    @classmethod
    def _no_part_overrides(cls, v: EffectSettings) -> EffectSettings:
        return v.model_copy(update={"parts": [], "kinds": {}, "songs": []}) if v.parts or v.kinds or v.songs else v


LOOK_KEYS = ("energy", "plan", "hero_drops", "strobe", "pace_from_energy", "role_rules")


def _on_a_preset(fx: EffectSettings) -> EffectSettings:
    """Motion saved as a strength (Off / Low / Medium / High, before the presets) as the preset nearest to it, so
    Settings has one to show and new projects start on it. Numbers set by hand stay as they are."""
    from boothsync.edit.motion_presets import nearest_builtin, preset_of, with_motion  # lazy: they import the models

    if fx.motion.params is not None or preset_of(fx) != "custom":
        return fx
    return with_motion(fx, nearest_builtin(fx).setting)


def defaults_path():
    return app_dir() / "defaults.json"


def _read(data: bytes) -> tuple[ProjectDefaults, bool]:
    """(what the file says, whether all of it could be read). A setting that can't be, one a newer BoothSync knows say,
    is the built-in; the others hold."""
    try:
        return ProjectDefaults.model_validate_json(data), True
    except ValidationError as exc:
        wrong = {e["loc"][0] for e in exc.errors() if e["loc"]}
    try:
        return ProjectDefaults.model_validate({k: v for k, v in json.loads(data).items() if k not in wrong}), False
    except (ValueError, AttributeError, RecursionError):
        return ProjectDefaults(), False


def load_defaults() -> ProjectDefaults:
    try:
        d, whole = _read(defaults_path().read_bytes())
    except FileNotFoundError:
        return ProjectDefaults()
    except OSError as exc:
        log.warning("ignoring unreadable %s: %s", defaults_path(), exc)
        return ProjectDefaults()
    if not whole:
        log.warning("some of %s can't be read; the built-in is used for it", defaults_path())
    return d.model_copy(update={"effects": _on_a_preset(d.effects)})


def change_defaults(change: Callable[[ProjectDefaults], dict]) -> ProjectDefaults:
    """`change(what they are now)` put in them, one change after the other: two at once both hold."""
    with _changing:
        d = load_defaults()
        save_defaults(d.model_copy(update=change(d)))
        return load_defaults()


def save_defaults(d: ProjectDefaults) -> None:
    """A file that can't be read, or not all of it, is copied to defaults.json.unread first: what it held is still there.
    OSError when it is there and can't be opened: then it isn't replaced."""
    from boothsync.project.store import _atomic_write  # lazy: project.store imports this module

    try:
        data = defaults_path().read_bytes()
        if not _read(data)[1]:
            defaults_path().with_name("defaults.json.unread").write_bytes(data)
    except FileNotFoundError:
        pass
    d = ProjectDefaults.model_validate(d.model_dump())  # parts emptied by the validator
    _atomic_write(defaults_path(), json.dumps(d.model_dump(mode="json"), indent=2))
