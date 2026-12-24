"""The colour files (.cube) the user meets: the maker's own, chosen once, and the ones saved beside an
export for the editor, so nothing is ever baked into what Premiere, Resolve or Final Cut are handed."""
from __future__ import annotations

import json
import logging
import re
import shutil
import uuid
from pathlib import Path

from boothsync import paths
from boothsync.camera_colour import log_cameras, profile_of, rec_lut
from boothsync.export.render import Look, grade_values
from boothsync.export.timeline import Lumetri
from boothsync.looks import LOOKS, is_plain
from boothsync.media.color import own_cube_path, read_cube, write_cube
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.project.models import Project

log = logging.getLogger(__name__)


def _names_path() -> Path:
    return paths.app_dir() / "colour.json"


def own_names() -> dict[str, str]:
    """{log profile: the name of the file the user chose for it}, only for files that are there."""
    try:
        got = json.loads(_names_path().read_text(encoding="utf-8")).get("files", {})
    except (OSError, ValueError, AttributeError):
        got = {}
    return {k: str(got.get(k) or own_cube_path(k).name) for k in LOG_PROFILES if own_cube_path(k).is_file()}


def _save_names(names: dict[str, str]) -> None:
    from boothsync.project.store import _atomic_write  # lazy: project.store imports the models

    _names_path().parent.mkdir(parents=True, exist_ok=True)
    _atomic_write(_names_path(), json.dumps({"files": names}, indent=2))


def choose_file(profile: str, source: Path | None) -> None:
    """Use the .cube at `source` for every camera filmed in `profile`, from now on and in every project (a copy
    is kept in BoothSync's folder); None goes back to BoothSync's own maths. ValueError when it can't be used."""
    if profile not in LOG_PROFILES:
        raise ValueError("that isn't a log curve")
    names = own_names()
    dest = own_cube_path(profile)
    if source is None:
        dest.unlink(missing_ok=True)
        names.pop(profile, None)
    else:
        try:
            read_cube(source)
        except (IndexError, OverflowError) as exc:
            raise ValueError("it isn't a complete 3D colour file (.cube)") from exc
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(f"{dest.name}.{uuid.uuid4().hex[:8]}.tmp")
        shutil.copyfile(source, tmp)
        tmp.replace(dest)
        names[profile] = source.name
    _save_names(names)


def _file_name(text: str) -> str:
    return (re.sub(r'[\\/:*?"<>|\x00-\x1f]', "-", text).strip(" .") or "Camera")[:80]


def save_beside(project: Project, folder: Path, match: dict[str, Lumetri], every_camera: bool = False) -> list[Path]:
    """Write in `folder` one .cube per camera filmed in log (its normal colour, then its match) and one for
    the set's look. `every_camera`: also one per matched camera that wasn't, for editors the match can't be
    written for. Nothing to add: no folder, []."""
    jobs: list[tuple[str, Look]] = []
    flat = {cam.id: rec for cam, rec in log_cameras(project)}
    for cam in project.cameras:
        lum = match.get(cam.id)
        if cam.id in flat:
            jobs.append((f"{cam.label} colour", Look(lut=rec_lut(flat[cam.id]), lumetri=lum)))
        elif every_camera and lum is not None and all(profile_of(r) == "standard" for r in cam.recordings):
            jobs.append((f"{cam.label} colour match", Look(lumetri=lum)))
    if not is_plain(project.colour_look):
        jobs.append((f"Look - {LOOKS[project.colour_look.name].name}", Look(mood=project.colour_look)))
    out: list[Path] = []
    for name, look in jobs:
        base, n = _file_name(name), 1
        path = folder / f"{base}.cube"
        while path in out:  # two cameras with one name
            n += 1
            path = folder / f"{base} ({n}).cube"
        write_cube(path, lambda g, x=look: grade_values(x, g))
        out.append(path)
    return out


def editor_notes(project: Project) -> list[str]:
    """What to say after an export for an editor about colour that is left to do there."""
    notes = []
    names = [cam.label for cam, _ in log_cameras(project)]
    if names:
        who = names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"
        one = len(names) == 1
        notes.append(f"{who} {'was' if one else 'were'} filmed flat (log). In your editor, add "
                     f"{'its colour file' if one else 'their colour files'}, saved beside this export.")
    if not is_plain(project.colour_look):
        notes.append(f"The {LOOKS[project.colour_look.name].name} look is in the MP4. For your editor, it is saved "
                     "as a colour file beside this export.")
    return notes
