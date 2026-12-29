"""Grades kept under a name, for any project: `paths.app_dir()/grades.json`, and beside it a copy of each colour file
one of them uses. A missing or unreadable file is no presets, never an error."""
from __future__ import annotations

import json
import logging
import shutil
import threading
import uuid
from pathlib import Path

from pydantic import BaseModel, Field, ValidationError, field_validator

from boothsync.kept_entries import unread_entries
from boothsync.look_files import FOLDER, table_path
from boothsync.paths import app_dir
from boothsync.project.grading import ColourFile, Grade
from boothsync.project.models import ColourLook

log = logging.getLogger(__name__)
_lock = threading.Lock()
NAME_MAX = 40
MOST = 100


class Preset(BaseModel):
    id: str
    name: str = Field(min_length=1, max_length=NAME_MAX)
    grade: Grade
    look: ColourLook | None = None  # None: the picture's look is left as it is
    file: ColourFile | None = None  # the colour file the look is

    @field_validator("name", mode="before")
    @classmethod
    def _tidy(cls, v):
        return " ".join(v.split()) if isinstance(v, str) else v


def _path() -> Path:
    return app_dir() / "grades.json"


def files_folder() -> Path:
    """Laid out as a project's folder is, so the colour files in it are found the same way."""
    return app_dir() / "grades"


def all_presets() -> list[Preset]:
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
            out.append(Preset.model_validate(x))
        except ValidationError as exc:
            log.warning("ignoring a preset in %s: %s", _path(), exc)
    return out


def find(preset_id: str) -> Preset | None:
    return next((x for x in all_presets() if x.id == preset_id), None)


def _write(presets: list[Preset]) -> None:
    from boothsync.project.store import _atomic_write  # lazy: project.store imports the models

    _path().parent.mkdir(parents=True, exist_ok=True)
    kept = unread_entries(_path(), Preset)
    _atomic_write(_path(), json.dumps([*(x.model_dump(mode="json") for x in presets), *kept], indent=2))


def _named(preset: dict) -> Preset:
    try:
        return Preset.model_validate(preset)
    except ValidationError:
        raise ValueError(f"Give the preset a name of up to {NAME_MAX} letters.") from None


def _copy(file_id: str, source: Path, dest: Path) -> None:
    """A colour file's plain table, and the original it was made from."""
    to = dest / FOLDER
    to.mkdir(parents=True, exist_ok=True)
    for f in [table_path(source, file_id), *(source / FOLDER).glob(f"{file_id}-original.*")]:
        if not (to / f.name).is_file():
            tmp = to / f".{uuid.uuid4().hex}.tmp"
            try:
                shutil.copyfile(f, tmp)
                tmp.replace(to / f.name)
            finally:
                tmp.unlink(missing_ok=True)


def save(name: str, grade: Grade, look: ColourLook | None, file: ColourFile | None, project_dir: Path) -> Preset:
    """Kept under `name`; one by that name (whatever its case) is replaced. ValueError, in words, when it can't be."""
    if look is not None and look.name == "natural":
        look = None
    if grade.plain and look is None:
        raise ValueError("There's nothing to save yet.")
    new = _named({"id": f"grade-{uuid.uuid4().hex[:8]}", "name": name, "grade": grade.model_dump(), "look": look and look.model_dump(), "file": file and file.model_dump()})
    with _lock:
        have = all_presets()
        old = next((x for x in have if x.name.casefold() == new.name.casefold()), None)
        if old is None and len(have) >= MOST:
            raise ValueError(f"You can keep {MOST} presets. Remove one first.")
        if new.file is not None:
            _copy(new.file.id, project_dir, files_folder())
        if old is not None:
            new = new.model_copy(update={"id": old.id})
        kept = [new if x is old else x for x in have] if old is not None else [*have, new]
        _write(kept)
        if old is not None:
            _drop_file(old, kept)
    return new


def _drop_file(gone: Preset, kept: list[Preset]) -> None:
    """The colour file of a preset that isn't there any more, unless another uses it."""
    others = json.dumps(unread_entries(_path(), Preset))  # one this version can't read may use it too
    if gone.file is not None and gone.file.id not in others and not any(x.file is not None and x.file.id == gone.file.id for x in kept):
        for f in (files_folder() / FOLDER).glob(f"{gone.file.id}*"):
            f.unlink(missing_ok=True)


def give_file(preset: Preset, project_dir: Path) -> None:
    """Its colour file, copied into a project. OSError when the copy kept here is gone."""
    if preset.file is not None and not table_path(project_dir, preset.file.id).is_file():
        _copy(preset.file.id, files_folder(), project_dir)


def rename(preset_id: str, name: str) -> Preset | None:
    """None when it is gone. ValueError for a name another has."""
    with _lock:
        have = all_presets()
        old = next((x for x in have if x.id == preset_id), None)
        if old is None:
            return None
        new = _named(old.model_dump() | {"name": name})
        if any(x is not old and x.name.casefold() == new.name.casefold() for x in have):
            raise ValueError(f"You already have a preset named {new.name}.")
        _write([new if x is old else x for x in have])
    return new


def remove(preset_id: str) -> bool:
    """Its colour file goes with the last preset that uses it; projects have their own copies."""
    with _lock:
        have = all_presets()
        old = next((x for x in have if x.id == preset_id), None)
        if old is None:
            return False
        kept = [x for x in have if x is not old]
        _write(kept)
        _drop_file(old, kept)
    return True
