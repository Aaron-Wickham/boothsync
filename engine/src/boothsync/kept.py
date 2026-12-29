"""Results that take a while to work out, kept on disk so they are there after the app starts again.

Each is a file in <app folder>/cache/<kind>/, named by a hash of everything it was worked out from (the
files' paths, sizes and times, the settings, the version of the math), so a stale one is simply never asked
for. Nothing here is anybody's work: a missing, damaged or unwritable file only means working it out again.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import tempfile
from pathlib import Path
from typing import Any

from boothsync.paths import app_dir

log = logging.getLogger(__name__)

MOST = {"waveform": 150}  # files of one kind (a long set's waveform is about 2 MB); the longest unused go first
MOST_ELSE = 300


def file_mark(path: str | Path) -> tuple[str, int, int] | None:
    """The file as it is now (path, size, time changed); None when it can't be read."""
    try:
        st = os.stat(path)
    except OSError:
        return None
    return str(path), st.st_size, st.st_mtime_ns


def _path(kind: str, key: object) -> Path:
    return app_dir() / "cache" / kind / hashlib.sha256(repr(key).encode()).hexdigest()[:40]


def load(kind: str, key: object) -> bytes | None:
    path = _path(kind, key)
    try:
        data = path.read_bytes()
        os.utime(path)  # used just now: the last to go
    except OSError:
        return None
    return data


def save(kind: str, key: object, data: bytes) -> None:
    path = _path(kind, key)
    tmp = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".", suffix=".tmp")
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
        _trim(path.parent)
    except OSError as exc:
        log.info("could not keep a %s result: %s", kind, exc)
        if tmp is not None:
            Path(tmp).unlink(missing_ok=True)


def _trim(folder: Path) -> None:
    files = [f for f in folder.iterdir() if not f.name.startswith(".")]
    most = MOST.get(folder.name, MOST_ELSE)
    if len(files) > most:
        ages = []
        for f in files:
            try:
                ages.append((f.stat().st_mtime_ns, f))
            except OSError:
                pass
        for _, f in sorted(ages, key=lambda x: x[0])[: len(files) - most]:
            f.unlink(missing_ok=True)


def load_json(kind: str, key: object) -> Any | None:
    data = load(kind, key)
    if data is None:
        return None
    try:
        return json.loads(data)
    except ValueError:
        return None


def save_json(kind: str, key: object, value: Any) -> None:
    save(kind, key, json.dumps(value).encode())
