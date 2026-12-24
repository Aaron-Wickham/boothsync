"""How each camera was filmed (normal, flat log, HDR) and whether its preview already shows normal colour.

A recording's setting is `color_override` (what the user chose), else what was read from its file. A camera's
recordings share one setting on screen; they are stored one by one.
"""
from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path

import numpy as np

from boothsync.media.color import converter, lut_for, named_log_profile, own_cube_path, profile_named
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.project.models import Camera, ColorProfile, Project, Recording


def file_profile(rec: Recording) -> ColorProfile:
    """What the recording's file was read as."""
    return rec.media[0].color_profile if rec.media else "unknown"


def profile_of(rec: Recording) -> ColorProfile:
    return rec.color_override if rec.color_override is not None else file_profile(rec)


def full_range(rec: Recording) -> bool:
    return bool(rec.media) and rec.media[0].color_range == "pc"


def is_log(profile: str | None) -> bool:
    return profile in LOG_PROFILES


def rec_lut(rec: Recording) -> Path | None:
    """The .cube that gives the recording normal colour; None when its picture is already normal."""
    return lut_for(profile_of(rec), full_range(rec))


def rec_converter(rec: Recording) -> Callable[[np.ndarray], np.ndarray] | None:
    return converter(profile_of(rec), full_range(rec))


def preview_is_normal(rec: Recording) -> bool:
    """Whether the recording's proxy was made with the colour it has now (its sidecar says what it was
    made with). True with nothing to convert and nothing converted; a proxy without a sidecar was made
    without any conversion."""
    lut = rec_lut(rec)
    try:
        made = json.loads(Path(f"{rec.proxy_path}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return lut is None
    if lut is None:
        return made.get("lut_path") is None
    try:
        return made.get("lut_path") == str(lut) and made.get("lut_mtime_ns") == lut.stat().st_mtime_ns
    except OSError:
        return False


def as_normal(rec: Recording, frame: np.ndarray) -> np.ndarray:
    """A frame read from the recording's proxy, in normal colour: converted here when the proxy was made
    before its colour was known."""
    if preview_is_normal(rec):
        return frame
    fn = rec_converter(rec)
    return fn(frame) if fn is not None else frame


def found_log(rec: Recording) -> ColorProfile | None:
    """A log curve the file names that the project doesn't know of: it was added before BoothSync read
    the cameras' own notes, and nothing was chosen by hand."""
    if rec.color_override is not None or not rec.media or file_profile(rec) not in ("standard", "unknown"):
        return None
    name = named_log_profile({}, {}, Path(rec.media[0].path))
    return profile_named(name) if name else None


def camera_state(cam: Camera) -> dict:
    """The camera's colour for the screens: `choice` what was picked (null: Auto), `profile` what it is
    treated as, `auto` what its file says, `found` a log curve its file names that isn't used yet,
    `stale` when its preview was made with other colour, `approximate` / `own_file` how it is converted."""
    recs = [r for r in cam.recordings if r.media]
    first = recs[0] if recs else None
    profile = profile_of(first) if first else "standard"
    found = next((f for f in (found_log(r) for r in recs) if f), None)
    log = LOG_PROFILES.get(profile)
    own = log is not None and converter(profile) is not None and lut_for(profile) == own_cube_path(profile)
    return {
        "camera_id": cam.id,
        "choice": first.color_override if first else None,
        "profile": profile,
        "auto": found or (file_profile(first) if first else "standard"),
        "name": log.name if log else None,
        "approximate": bool(log and log.approximate and not own),
        "own_file": own,
        "found": found,
        "stale": any(r.proxy_path and Path(r.proxy_path).is_file() and not preview_is_normal(r) for r in recs),
    }


def log_cameras(project: Project) -> list[tuple[Camera, Recording]]:
    """The cameras filmed in log, each with a recording that is."""
    out = []
    for cam in project.cameras:
        rec = next((r for r in cam.recordings if r.media and is_log(profile_of(r))), None)
        if rec is not None:
            out.append((cam, rec))
    return out
