"""Cuts' Looks: four built in, and the user's own (app-wide, `paths.app_dir()/looks.json`).

A Look is the whole set's cut settings that mean the same on any project: Energy, the shot plan and the four
Style switches. The camera mix (its cameras are one project's) and the settings of section types, songs and
sections are not part of it: applying one leaves them alone. A missing or unreadable file is no Looks of the
user's own, never an error.
"""
from __future__ import annotations

import json
import logging
import threading
import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from boothsync.kept_entries import unread_entries
from boothsync.paths import app_dir
from boothsync.project.models import EditSettings

log = logging.getLogger(__name__)
_lock = threading.Lock()
NAME_MAX = 40
USER_MAX = 50


class LookSettings(BaseModel):
    """The part of EditSettings a Look sets."""

    model_config = ConfigDict(extra="ignore")

    energy: Literal[0.5, 1, 2]
    plan: Literal["club", "crowd", "dj", "even"]
    hero_drops: bool = True
    strobe: bool = False
    pace_from_energy: bool = True
    role_rules: bool = True


class Look(BaseModel):
    id: str
    name: str = Field(min_length=1, max_length=NAME_MAX)
    builtin: bool = False
    settings: LookSettings

    @field_validator("name", mode="before")
    @classmethod
    def _tidy(cls, v):
        return " ".join(v.split()) if isinstance(v, str) else v


def _built(lid: str, name: str, **settings) -> Look:
    return Look(id=lid, name=name, builtin=True, settings=LookSettings(**settings))


# mirrored in ui/src/lib/looks.ts (LOOKS), which draws them before (or without) this list
BUILTIN: tuple[Look, ...] = (
    _built("smooth", "Smooth", energy=0.5, plan="club"),
    _built("club", "Club", energy=1, plan="club"),
    _built("hype", "Hype", energy=2, plan="crowd", strobe=True),
    _built("dj", "DJ focus", energy=1, plan="dj"),
)


def looks_path():
    return app_dir() / "looks.json"


def user_looks() -> list[Look]:
    try:
        raw = json.loads(looks_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as exc:
        log.warning("ignoring unreadable %s: %s", looks_path(), exc)
        return []
    out = []
    for x in raw if isinstance(raw, list) else []:
        try:
            out.append(Look.model_validate(x).model_copy(update={"builtin": False}))
        except ValidationError as exc:
            log.warning("ignoring a Look in %s: %s", looks_path(), exc)
    return out


def all_looks() -> list[Look]:
    return [*BUILTIN, *user_looks()]


def settings_of(s: EditSettings) -> LookSettings:
    return LookSettings.model_validate(s.model_dump())


def look_of(s: EditSettings | LookSettings) -> Look | None:
    """The Look these settings are, or None ("Custom")."""
    want = settings_of(s) if isinstance(s, EditSettings) else s
    return next((x for x in all_looks() if x.settings == want), None)


def _write(looks: list[Look]) -> None:
    from boothsync.project.store import _atomic_write  # lazy: project.store imports the models

    looks_path().parent.mkdir(parents=True, exist_ok=True)
    kept = unread_entries(looks_path(), Look)
    _atomic_write(looks_path(), json.dumps([*(x.model_dump(mode="json") for x in looks), *kept], indent=2))


def _refuse_builtin_name(name: str) -> None:
    if any(x.name.casefold() == name.casefold() for x in BUILTIN):
        raise ValueError(f"{name} is one of the app's own Looks. Pick another name.")


def save_look(name: str, settings: LookSettings) -> Look:
    """Saved under `name`; one of the user's own by that name (whatever its case) is replaced. ValueError for a
    built-in's name, for settings that already are another Look, or past USER_MAX."""
    new = Look(id=f"user-{uuid.uuid4().hex[:8]}", name=name, settings=settings)
    _refuse_builtin_name(new.name)
    with _lock:
        have = user_looks()
        old = next((x for x in have if x.name.casefold() == new.name.casefold()), None)
        same = next((x for x in [*BUILTIN, *have] if x is not old and x.settings == settings), None)
        if same is not None:
            raise ValueError(f"These settings are already saved as {same.name}.")
        if old is not None:
            new = new.model_copy(update={"id": old.id})
            have = [new if x is old else x for x in have]
        elif len(have) >= USER_MAX:
            raise ValueError(f"You can keep {USER_MAX} Looks. Delete one first.")
        else:
            have.append(new)
        _write(have)
    return new


def rename_look(look_id: str, name: str) -> Look | None:
    """The user's own Look under a new name; None when it is gone. ValueError for a name another Look has."""
    with _lock:
        have = user_looks()
        old = next((x for x in have if x.id == look_id), None)
        if old is None:
            return None
        new = Look(id=old.id, name=name, settings=old.settings)
        _refuse_builtin_name(new.name)
        if any(x is not old and x.name.casefold() == new.name.casefold() for x in have):
            raise ValueError(f"You already have a Look named {new.name}.")
        _write([new if x is old else x for x in have])
    return new


def delete_look(look_id: str) -> bool:
    with _lock:
        have = user_looks()
        kept = [x for x in have if x.id != look_id]
        if len(kept) == len(have):
            return False
        _write(kept)
    return True
