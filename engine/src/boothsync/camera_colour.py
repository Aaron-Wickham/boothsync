"""How each camera was filmed (normal, flat log, HDR) and whether its preview already shows normal colour.

Log footage's preview is made as filmed, and its colour is put on whenever a picture of it is shown or read
(`preview_lut`), so another choice of log shows at once. HDR and wide colour are the same, and their previews say
they are normal video (`marked`), or the browser converts them a second time. Previews from before that have the
colour in them, and are used for as long as it is the right one.

A recording's setting is `color_override` (what the user chose), else what was read from its file. A camera's
recordings share one setting on screen; they are stored one by one.
"""
from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path

import numpy as np

from boothsync.media.as_filmed import HDR, browser_converts
from boothsync.media.color import converter, lut_for, named_log_profile, own_cube_path, own_file_clips, profile_named, wide_profile
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.project.models import Camera, ColorProfile, Project, Recording


def file_profile(rec: Recording) -> ColorProfile:
    """What the recording's file was read as."""
    return rec.media[0].color_profile if rec.media else "unknown"


def profile_of(rec: Recording) -> ColorProfile:
    return rec.color_override if rec.color_override is not None else file_profile(rec)


def is_graded(cam: Camera) -> bool:
    """One of its clips has a look in the picture already: matching and Auto grade leave the camera's colours alone."""
    return any(r.media and profile_of(r) == "graded" for r in cam.recordings)


def full_range(rec: Recording) -> bool:
    return bool(rec.media) and rec.media[0].color_range == "pc"


def is_log(profile: str | None) -> bool:
    return profile in LOG_PROFILES


def rec_lut(rec: Recording) -> Path | None:
    """The .cube that gives the recording normal colour; None when its picture is already normal."""
    return lut_for(profile_of(rec), full_range(rec))


def needs_colour(profile: str | None) -> bool:
    """Whether footage filmed in `profile` isn't normal colour yet."""
    return is_log(profile) or profile in ("hdr_hlg", "hdr_pq", "sdr_2020", "sdr_p3")


def marked(rec: Recording) -> bool:
    """Whether the recording's preview must say it is normal video, as its file says something else."""
    return bool(rec.media) and browser_converts(rec.media[0])


def lut_tag(lut: Path) -> str:
    """A name for the .cube that changes when what is in it does."""
    return f"{lut.stem}-{lut.stat().st_mtime_ns}"


def rec_converter(rec: Recording) -> Callable[[np.ndarray], np.ndarray] | None:
    return converter(profile_of(rec), full_range(rec))


def _made(rec: Recording) -> dict:
    """What the recording's proxy says it was made with; {} for one without a sidecar (made as filmed)."""
    try:
        made = json.loads(Path(f"{rec.proxy_path}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return made if isinstance(made, dict) else {}


def preview_lut(rec: Recording) -> Path | None:
    """The .cube a picture from the recording's proxy still needs to show normal colour; None when it has
    normal colour already, or another colour in it that can't be taken out (`preview_usable`)."""
    lut = rec_lut(rec)
    return lut if lut is not None and _made(rec).get("lut_path") is None else None


def files_here(rec: Recording) -> bool:
    return all(Path(f).is_file() for f in rec.files)


def preview_usable(rec: Recording) -> bool:
    """Whether the proxy can show the recording's colour as it is set now, without being made again."""
    if marked(rec) and _made(rec).get("says") != "bt709":
        return False
    return preview_is_normal(rec) or (needs_colour(profile_of(rec)) and _made(rec).get("lut_path") is None)


def preview_is_normal(rec: Recording) -> bool:
    """Whether the recording's proxy was made with the colour it has now (its sidecar says what it was
    made with). True with nothing to convert and nothing converted; a proxy without a sidecar was made
    without any conversion."""
    lut = rec_lut(rec)
    made = _made(rec)
    if lut is None:
        return made.get("lut_path") is None
    try:
        return made.get("lut_path") == str(lut) and made.get("lut_mtime_ns") == lut.stat().st_mtime_ns
    except OSError:
        return False


def picture_at(rec: Recording, t: float) -> tuple[Path, float, bool] | None:
    """Where the recording's picture at `t` can be read now: (file, time in it, whether that is its preview). The preview
    when there is one, else the camera's own file: a camera the app plays straight from its files has none. None for a 360 camera's own two pictures."""
    if rec.proxy_path and Path(rec.proxy_path).is_file():
        return Path(rec.proxy_path), t, True
    if rec.media and rec.media[0].lenses is not None:  # the pictures of two lenses, not one of the room
        return None
    for path, m in zip(rec.files, rec.media):
        if t < m.duration_s:
            return (Path(path), t, False) if Path(path).is_file() else None
        t -= m.duration_s
    return None


def as_normal(rec: Recording, frame: np.ndarray, preview: bool = True) -> np.ndarray:
    """A frame read from the recording's proxy, in normal colour: converted here when the proxy was made
    before its colour was known. `preview`: False for one from the camera's own file."""
    if preview and preview_lut(rec) is None:
        return frame
    fn = rec_converter(rec)
    return fn(frame) if fn is not None else frame


def found_log(rec: Recording) -> ColorProfile | None:
    """A log curve or wide colour the file names that the project doesn't know of: it was added before BoothSync read
    the cameras' own notes, and nothing was chosen by hand."""
    if rec.color_override is not None or not rec.media or file_profile(rec) not in ("standard", "unknown"):
        return None
    name = named_log_profile({}, {}, Path(rec.media[0].path))
    if name:
        return profile_named(name)
    if rec.media[0].color_transfer in HDR or not Path(rec.media[0].path).is_file():  # away: its notes can't be read now
        return None
    return wide_profile(rec.media[0].color_primaries)


def asked(rec: Recording) -> ColorProfile | None:
    """The likely answer when neither the file nor the user has said how the recording was filmed; None when settled."""
    return rec.media[0].color_ask if rec.media and rec.color_override is None else None


def camera_state(cam: Camera) -> dict:
    """The camera's colour for the screens: `choice` what was picked (null: Auto), `profile` what it is
    treated as, `auto` what its file says, `found` a log curve its file names that isn't used yet,
    `ask` the likely answer when nothing says how a clip was filmed, `stale` when its preview was made with other colour, `approximate` / `own_file` how it is converted, `tested`
    BoothSync's own conversion has been looked at on real clips, `file_clips` the user's file cuts off strong colours ours keeps."""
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
        "tested": bool(log and log.tested and not own),
        "file_clips": own and own_file_clips(profile),
        "found": found,
        "ask": next((a for a in (asked(r) for r in recs) if a), None),
        # its files away: nothing to make another from
        "stale": any(r.proxy_path and Path(r.proxy_path).is_file() and not preview_usable(r) and files_here(r) for r in recs),
    }


def log_cameras(project: Project) -> list[tuple[Camera, Recording]]:
    """The cameras filmed in log, each with a recording that is."""
    out = []
    for cam in project.cameras:
        rec = next((r for r in cam.recordings if r.media and is_log(profile_of(r))), None)
        if rec is not None:
            out.append((cam, rec))
    return out
