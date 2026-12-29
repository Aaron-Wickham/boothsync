"""The user's own presets and Looks are lists in small JSON files. An entry this version can't read (a newer BoothSync
wrote it, or it is damaged) isn't shown, and it isn't lost either: every save carries it along."""
from __future__ import annotations

import json
from pathlib import Path

from pydantic import BaseModel, ValidationError


def unread_entries(path: Path, model: type[BaseModel]) -> list:
    """What is in the list at `path` that `model` can't read, as it stands there. A file that isn't a list at all is
    copied to `<name>.unread` first, since the save that asks is about to replace it. OSError when it is there and
    can't be opened: then it must not be replaced."""
    try:
        data = path.read_bytes()
    except FileNotFoundError:
        return []
    try:
        raw = json.loads(data)
    except (ValueError, RecursionError):
        raw = None
    if not isinstance(raw, list):
        path.with_name(path.name + ".unread").write_bytes(data)
        return []

    def reads(x) -> bool:
        try:
            model.model_validate(x)
        except ValidationError:
            return False
        return True

    return [x for x in raw if not reads(x)]
