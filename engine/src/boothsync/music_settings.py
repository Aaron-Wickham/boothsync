"""App-wide music settings (boothsync.project.models.MusicSettings), kept in `paths.app_dir()/music.json`.

A missing or unreadable file is the defaults (learning on, no library folder, no AcoustID key), never
an error. The AcoustID key is the user's own and stays on this Mac: it is only ever sent to AcoustID,
with a lookup the user started (boothsync.acoustid).
"""
from __future__ import annotations

import json
import logging
import threading

from pydantic import ValidationError

from boothsync.paths import app_dir
from boothsync.project.models import MusicSettings

log = logging.getLogger(__name__)
_lock = threading.RLock()


def settings_path():
    return app_dir() / "music.json"


def load_settings(path=None) -> MusicSettings:
    """The settings (from `path`, default settings_path())."""
    path = path or settings_path()
    try:
        return MusicSettings.model_validate_json(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return MusicSettings()
    except (OSError, ValueError, ValidationError) as exc:
        log.warning("ignoring unreadable %s: %s", path, exc)
        return MusicSettings()


def save_settings(s: MusicSettings) -> MusicSettings:
    from boothsync.project.store import _atomic_write  # lazy: project.store imports the models

    s = MusicSettings.model_validate(s.model_dump())
    with _lock:
        settings_path().parent.mkdir(parents=True, exist_ok=True)
        _atomic_write(settings_path(), json.dumps(s.model_dump(mode="json"), indent=2))
    return s


def update_settings(**changes) -> MusicSettings:
    """The settings with `changes` (only the fields given) saved."""
    with _lock:  # read and written in one go: of two changes at once, both hold
        current = load_settings()
        return save_settings(current.model_copy(update={k: v for k, v in changes.items() if k in MusicSettings.model_fields}))


def public(s: MusicSettings) -> dict:
    """What the settings screen shows: the key is never handed back, only whether there is one."""
    out = s.model_dump(mode="json")
    key = out.pop("acoustid_key", "")
    out["acoustid_key_set"] = bool(key)
    return out
