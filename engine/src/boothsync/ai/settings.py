"""Whether an AI may connect, and the key it connects with: `paths.app_dir()/ai.json`, readable by the user only.

The key is its own: nothing else in BoothSync takes it, and the app's own key (BOOTHSYNC_TOKEN) doesn't open /mcp. A
missing or unreadable file means off. The key is never logged.
"""
from __future__ import annotations

import hmac
import json
import logging
import secrets
import threading

from pydantic import BaseModel, ValidationError

from boothsync.paths import app_dir

log = logging.getLogger(__name__)
_lock = threading.RLock()


class AiSettings(BaseModel):
    on: bool = False
    key: str = ""


def settings_path():
    return app_dir() / "ai.json"


def load() -> AiSettings:
    path = settings_path()
    try:
        return AiSettings.model_validate_json(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return AiSettings()
    except (OSError, ValueError, ValidationError) as exc:
        # only what kind of failure: pydantic's own words repeat what was in the file, the key too
        log.warning("ignoring unreadable %s (%s)", path, type(exc).__name__)
        return AiSettings()


def _save(s: AiSettings) -> AiSettings:
    from boothsync.project.store import _atomic_write  # lazy: project.store imports the models

    _atomic_write(settings_path(), json.dumps(s.model_dump()))  # made by mkstemp: only the user can read it
    return s


def _new_key() -> str:
    return "bsync_" + secrets.token_urlsafe(32)


def switch(on: bool) -> AiSettings:
    """On or off. The key is made the first time, and stays: an AI app set up before works again."""
    with _lock:
        s = load()
        return _save(AiSettings(on=on, key=s.key or (_new_key() if on else "")))


def replace_key() -> AiSettings:
    """A new key: whatever has the old one is shut out from now on."""
    with _lock:
        return _save(AiSettings(on=load().on, key=_new_key()))


def fits(given: bytes, s: AiSettings) -> bool:
    """Whether `given` is the key (compared in constant time, as bytes: a header may hold any)."""
    return bool(s.key) and hmac.compare_digest(given, s.key.encode("ascii", "replace"))
