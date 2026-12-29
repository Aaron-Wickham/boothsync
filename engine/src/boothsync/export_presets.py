"""The user's own export presets, for any project: `paths.app_dir()/export-presets.json`. A missing or unreadable file
is no presets, never an error."""
from __future__ import annotations

import json
import logging
import threading
import uuid
from pathlib import Path

from pydantic import BaseModel, Field, ValidationError, field_validator

from boothsync.export.recipe import FORMATS, PRESETS, SIZES, Preset
from boothsync.kept_entries import unread_entries
from boothsync.paths import app_dir
from boothsync.project.models import Recipe

log = logging.getLogger(__name__)
_lock = threading.Lock()
NAME_MAX = 40
MOST = 100


class Own(BaseModel):
    id: str
    name: str = Field(min_length=1, max_length=NAME_MAX)
    recipe: Recipe

    @field_validator("name", mode="before")
    @classmethod
    def _tidy(cls, v):
        return " ".join(v.split()) if isinstance(v, str) else v


def _path() -> Path:
    return app_dir() / "export-presets.json"


def _all() -> list[Own]:
    try:
        raw = json.loads(_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as exc:
        log.warning("ignoring unreadable %s: %s", _path(), exc)
        return []
    out = []
    for x in raw if isinstance(raw, list) else []:
        try:
            out.append(Own.model_validate(x))
        except ValidationError as exc:
            log.warning("ignoring a preset in %s: %s", _path(), exc)
    return out


def _write(presets: list[Own]) -> None:
    from boothsync.project.store import _atomic_write  # lazy: project.store imports the models

    _path().parent.mkdir(parents=True, exist_ok=True)
    kept = unread_entries(_path(), Own)
    _atomic_write(_path(), json.dumps([*(x.model_dump(mode="json") for x in presets), *kept], indent=2))


def _named(name: str, but: str | None, have: list[Own]) -> str:
    try:
        tidy = Own(id="x", name=name, recipe=Recipe()).name
    except ValidationError:
        raise ValueError(f"Give the preset a name of up to {NAME_MAX} letters.") from None
    taken = {x.name.casefold() for x in have if x.id != but} | {p.name.casefold() for p in PRESETS}
    if tidy.casefold() in taken:
        raise ValueError(f"There's already a preset named {tidy}.")
    return tidy


def mine() -> list[Preset]:
    """As the built-in ones are listed."""
    def what(r: Recipe) -> str:
        size = f"{r.width} × {r.height}" if r.size == "custom" else SIZES.get(r.size, "Full size")
        return f"{size} · {FORMATS[r.codec]}"

    return [Preset(x.id, x.name, what(x.recipe), False, x.recipe, checked="") for x in _all()]


def save(name: str, recipe: Recipe) -> Own:
    with _lock:
        have = _all()
        if len(have) >= MOST:
            raise ValueError(f"You can keep {MOST} presets. Delete one first.")
        pid = f"mine-{uuid.uuid4().hex[:8]}"
        new = Own(id=pid, name=_named(name, None, have), recipe=recipe.model_copy(update={"preset": pid}))
        _write([*have, new])
    return new


def change(pid: str, name: str | None = None, recipe: Recipe | None = None) -> Own | None:
    """Renamed, or given other settings. None when it is gone."""
    with _lock:
        have = _all()
        old = next((x for x in have if x.id == pid), None)
        if old is None:
            return None
        new = Own(id=pid, name=old.name if name is None else _named(name, pid, have),
                  recipe=old.recipe if recipe is None else recipe.model_copy(update={"preset": pid}))
        _write([new if x is old else x for x in have])
    return new


def remove(pid: str) -> bool:
    with _lock:
        have = _all()
        if not any(x.id == pid for x in have):
            return False
        _write([x for x in have if x.id != pid])
    return True
