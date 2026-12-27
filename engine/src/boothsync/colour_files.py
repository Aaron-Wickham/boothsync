"""The colour files (.cube) the user meets: the maker's own, chosen once, and the ones saved beside an
export for the editor, so nothing is ever baked into what Premiere, Resolve or Final Cut are handed."""
from __future__ import annotations

import json
import logging
import re
from collections.abc import Sequence
from pathlib import Path

from boothsync import paths
from boothsync.camera_colour import log_cameras, profile_of
from boothsync.export.timeline import Lumetri
from boothsync.grade import Look, as_drawn, camera_look, detailed, file_of, follows_look, graded_cameras, key, look_of, mood_of, saved_state, values
from boothsync.looks import LOOKS, is_file, is_plain
from boothsync.media.color import own_cube_path, write_cube
from boothsync.media.colour_file import keep
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.project.models import Camera, Project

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
    """Use the colour file at `source` (media/colour_file.py) for every camera filmed in `profile`, from now on and in every project (a copy
    is kept in BoothSync's folder); None goes back to BoothSync's own maths. ValueError when it can't be used."""
    if profile not in LOG_PROFILES:
        raise ValueError("that isn't a log curve")
    names = own_names()
    dest = own_cube_path(profile)
    if source is None:
        dest.unlink(missing_ok=True)
        names.pop(profile, None)
    else:
        keep(source, dest)
        names[profile] = source.name
    _save_names(names)


def _file_name(text: str) -> str:
    return (re.sub(r'[\\/:*?"<>|\x00-\x1f]', "-", text).strip(" .") or "Camera")[:80]


def _colours(project: Project, project_dir: Path, cam: Camera, lumetri: Lumetri | None) -> list[tuple[str, Look]]:
    """A graded camera's whole colour. Its clips can be filmed in different ways: then each way has its own file, named after a clip."""
    out: dict[str, tuple[str, Look]] = {}
    for rec in cam.recordings:
        if rec.media:
            look = camera_look(project, project_dir, cam.id, rec, lumetri)
            if not look.table_plain:
                out.setdefault(key(look), (f"{cam.label} colour" + (f" - {Path(rec.media[0].path).stem}" if out else ""), look))
    return list(out.values())


def save_beside(project: Project, project_dir: Path, folder: Path, match: dict[str, Lumetri], every_camera: bool = False) -> list[Path]:
    """Write in `folder` one .cube per camera filmed in log (its normal colour, then its match) and one for
    the set's look; a graded camera's holds everything done to it. `every_camera`: also one per matched camera
    that wasn't, for editors the match can't be written for. Nothing to add: no folder, []."""
    project = as_drawn(project, project_dir)
    jobs: list[tuple[str, Look]] = []
    flat = {cam.id: rec for cam, rec in log_cameras(project)}
    graded = graded_cameras(project)
    for cam in project.cameras:
        lum = match.get(cam.id)
        if cam.id in graded:
            jobs += _colours(project, project_dir, cam, lum)
        elif cam.id in flat:
            jobs.append((f"{cam.label} colour", look_of(flat[cam.id], lum)))
        elif every_camera and lum is not None and all(profile_of(r) in ("standard", "graded") for r in cam.recordings):
            jobs.append((f"{cam.label} colour match", Look(lumetri=lum)))
    if _look_beside(project, graded):
        jobs.append((f"Look - {LOOKS[project.colour_look.name].name}", Look(mood=project.colour_look)))
    out: list[Path] = []
    for name, look in jobs:
        base, n = _file_name(name), 1
        path = folder / f"{base}.cube"
        while path in out:  # two cameras with one name
            n += 1
            path = folder / f"{base} ({n}).cube"
        write_cube(path, lambda g, x=look: values(x, g))
        out.append(path)
    return out


def _listed(names: list[str]) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


def files_gone(project: Project, project_dir: Path, shots: Sequence = ()) -> list[str]:
    """What to say about a colour file in use whose copy is missing: the look was left off."""
    looks = [*(mood_of(project, c.id) for c in project.cameras), *(s.look for s in (*project.grade.sections, *shots) if s.look is not None)]
    gone = {m.file for m in looks if is_file(m) and not is_plain(m) and file_of(project, project_dir, m) is None}
    names = {f.id: f.name for f in project.colour_files}
    return [f"The colour file {names.get(i, 'you chose')} is missing, so that look was left off. Add the file again." for i in sorted(gone, key=str)]


def _look_beside(project: Project, graded: set[str]) -> bool:
    """Whether some camera needs the set's look as a file of its own."""
    return (not is_plain(project.colour_look) and not is_file(project.colour_look)
            and any(c.id not in graded and follows_look(project, c.id) for c in project.cameras))


def editor_notes(project: Project, project_dir: Path, shots: Sequence = ()) -> list[str]:
    """What to say after an export for an editor about colour that is left to do there."""
    notes = files_gone(project, project_dir, shots)
    project = as_drawn(project, project_dir)
    graded = saved_state(project).get("grade", {})
    if graded.get("lights"):
        notes.append("Where the light changes, the second grade is only in the MP4, not in your editor.")
    if graded.get("sections") or any(s.grade is not None or s.look is not None for s in shots):
        notes.append("Colour made on a section or a single cut is only in the MP4, not in your editor.")
    if detailed(project):
        notes.append("Sharpen, less noise, grain and vignette are only in the MP4, not in your editor.")
    graded = graded_cameras(project)
    done = [c.label for c in project.cameras if c.id in graded]
    if done:
        notes.append(f"{_listed(done)} {'is' if len(done) == 1 else 'are'} graded. In your editor, add "
                     f"{'its colour file' if len(done) == 1 else 'their colour files'}, saved beside this export.")
    names = [cam.label for cam, _ in log_cameras(project) if cam.id not in graded]
    if names:
        one = len(names) == 1
        notes.append(f"{_listed(names)} {'was' if one else 'were'} filmed flat (log). In your editor, add "
                     f"{'its colour file' if one else 'their colour files'}, saved beside this export.")
    if _look_beside(project, graded):
        without = [c.label for c in project.cameras if c.id not in graded and not follows_look(project, c.id)]
        notes.append(f"The {LOOKS[project.colour_look.name].name} look is in the MP4. For your editor, it is saved "
                     f"as a colour file beside this export{f', for every camera but {_listed(without)}' if without else ''}.")
    return notes
