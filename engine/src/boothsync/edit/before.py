"""The cuts a set had before automatic updates moved them on, so an undo gives the very same ones back.

Kept in the project's own folder (<project>/edit/before/<number>.json.gz, the oldest the lowest), so closing the
app doesn't lose them: at most KEEP, tens of KB each, the oldest removed first. A file that can't be read or
written is only a way back less: the cuts are then made again, as they are without one.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
import re
import tempfile
from dataclasses import dataclass
from pathlib import Path

from boothsync.edit.models import Edit

log = logging.getLogger(__name__)

KEEP = 8  # per project
_NAME = re.compile(r"(\d+)\.json\.gz")


@dataclass(frozen=True)
class Kept:
    edit: Edit  # as it was before the update
    made: str  # `cut_print` of the edit the update made


def cut_print(edit: Edit) -> str:
    """The same for two edits nobody changed in between (their effects aside: those are placed again freely)."""
    doc = edit.model_dump_json(include={"seed", "rerolls", "settings", "shots"}, exclude={"shots": {"__all__": {"effects"}}})
    return hashlib.sha1(doc.encode()).hexdigest()


def _dir(project_dir: Path) -> Path:
    return Path(project_dir) / "edit" / "before"


def _files(project_dir: Path) -> list[Path]:
    """Oldest first."""
    try:
        found = [(int(m[1]), f) for f in _dir(project_dir).iterdir() if (m := _NAME.fullmatch(f.name))]
    except OSError:
        return []
    return [f for _, f in sorted(found)]


def _remove(files: list[Path]) -> None:
    for f in files:
        try:
            f.unlink(missing_ok=True)
        except OSError as exc:
            log.warning("could not remove %s: %s", f, exc)


def keep(project_dir: Path, before: Edit, made: Edit) -> None:
    """`before` was brought up to date and became `made`."""
    folder = _dir(project_dir)
    files = _files(project_dir)
    n = int(files[-1].name.split(".")[0]) + 1 if files else 1
    tmp = None
    try:
        folder.mkdir(parents=True, exist_ok=True)
        _remove([f for f in folder.glob(".before.*")])  # left by an app that was closed while writing
        fd, tmp = tempfile.mkstemp(dir=folder, prefix=".before.")
        with os.fdopen(fd, "wb") as f:
            doc = {"made": cut_print(made), "edit": before.model_dump(mode="json")}
            f.write(gzip.compress(json.dumps(doc).encode(), compresslevel=5))
        os.replace(tmp, folder / f"{n:06d}.json.gz")
    except OSError as exc:  # a full disk: the update itself is saved, only its undo isn't
        log.warning("could not keep the cuts before an update in %s: %s", folder, exc)
        if tmp:
            _remove([Path(tmp)])
        # the ones before it lead nowhere without it
        _remove(files)
        return
    _remove([*files][: max(0, len(files) + 1 - KEEP)])


def _read(path: Path) -> Kept | None:
    try:
        doc = json.loads(gzip.decompress(path.read_bytes()))
        return Kept(Edit.model_validate(doc["edit"]), str(doc["made"]))
    except (OSError, EOFError, ValueError, KeyError, TypeError) as exc:
        log.warning("could not read %s: %s", path, exc)
        return None


def take_back(project_dir: Path, now: Edit, inputs_hash: str) -> Edit | None:
    """The edit made from `inputs_hash` before automatic updates moved it on to `now`, when nothing was changed by
    hand in between; None otherwise. It and what was kept after it are then let go."""
    files = _files(project_dir)
    for k in range(len(files) - 1, -1, -1):
        got = _read(files[k])
        if got is None or got.made != cut_print(now):
            return None
        if got.edit.inputs_hash == inputs_hash:
            _remove(files[k:])
            return got.edit
        now = got.edit
    return None
