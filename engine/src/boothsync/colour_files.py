"""The colour files (.cube) the user meets: the maker's own, chosen once, and the ones saved beside an
export for the editor, so nothing is ever baked into what Premiere, Resolve or Final Cut are handed."""
from __future__ import annotations

import json
import logging
import re
import shutil
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path

from boothsync import paths
from boothsync.camera_colour import is_log, profile_of
from boothsync.export.timeline import ClipItem, ExportSequence, Lumetri
from boothsync.detail import detail_of
from boothsync.grade import Look, as_drawn, at_end, camera_look, detailed, file_of, follows_look, graded_cameras, key, mood_of, values
from boothsync.looks import LOOKS, is_file, is_plain
from boothsync.media.color import own_cube_path, write_cube
from boothsync.media.colour_file import keep
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.project.grading import Detail, Grade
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


def _replaced_dir(profile: str) -> Path:
    """Where the files the user stopped using for `profile` wait for an undo, each in a folder named by its id."""
    return paths.app_dir() / "luts" / "replaced" / profile


def forget_replaced() -> None:
    """Delete every file kept for an undo. For the engine's start: the screens' undo history begins again with it."""
    shutil.rmtree(paths.app_dir() / "luts" / "replaced", ignore_errors=True)


def _put_by(profile: str) -> str | None:
    """Keep a copy of the file in use for `profile`, under its own name. Its id, None when there is none."""
    if not own_cube_path(profile).is_file():
        return None
    made = uuid.uuid4().hex
    folder = _replaced_dir(profile) / made
    folder.mkdir(parents=True)
    try:
        shutil.copy2(own_cube_path(profile), folder / Path(own_names()[profile]).name)
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    return made


def _use(profile: str, name: str, put: Callable[[Path], None]) -> str | None:
    """`put` the new file in place of the one in use, which is kept first: its id."""
    was = _put_by(profile)
    try:
        put(own_cube_path(profile))
    except BaseException:
        if was is not None:
            shutil.rmtree(_replaced_dir(profile) / was, ignore_errors=True)
        raise
    _save_names({**own_names(), profile: name})
    return was


def choose_file(profile: str, source: Path | None) -> str | None:
    """Use the colour file at `source` (media/colour_file.py) for every camera filmed in `profile`, from now on and in every project (a copy
    is kept in BoothSync's folder); None goes back to BoothSync's own maths. ValueError when it can't be used.
    Returns the id of the copy it took the place of, for `use_again` until the engine next starts; None when there was none."""
    if profile not in LOG_PROFILES:
        raise ValueError("that isn't a log curve")
    if source is not None:
        return _use(profile, source.name, lambda dest: keep(source, dest))
    was = _put_by(profile)
    own_cube_path(profile).unlink(missing_ok=True)
    _save_names(own_names())
    return was


def use_again(profile: str, replaced: str) -> str | None:
    """Undo of `choose_file`: the copy it kept is the one in use again. Answers as it does; LookupError when the copy is gone."""
    folder = _replaced_dir(profile) / replaced
    kept = next((f for f in folder.iterdir() if f.is_file()), None) if re.fullmatch(r"[0-9a-f]{32}", replaced) and folder.is_dir() else None
    if kept is None:
        raise LookupError(replaced)

    def put(dest: Path) -> None:
        tmp = dest.with_name(f".{dest.name}.tmp")
        shutil.copy2(kept, tmp)
        tmp.replace(dest)

    return _use(profile, kept.name, put)


def _file_name(text: str) -> str:
    return (re.sub(r'[\\/:*?"<>|\x00-\x1f]', "-", text).strip(" .") or "Camera")[:80]


@dataclass
class ColourFiles:
    """The colour files an export's clips take. `look`: the set's look, for a file of its own over clips that aren't graded."""

    files: list[tuple[str, Look]] = field(default_factory=list)
    look: Look | None = None
    graded: list[str] = field(default_factory=list)  # the cameras whose files are all of their colour
    flat: list[str] = field(default_factory=list)  # those with only their normal colour in it
    numbered: bool = False

    @property
    def both(self) -> bool:
        """Whether an editor that already shows normal colour needs files of its own."""
        return bool(self.graded) and any(x.lut is not None for _, x in self.files)


def _drawable(look: Look) -> Look:
    """What a table can hold: how the look starts, no areas, and of Detail only a fade. So two clips that differ in sharpness share a file."""
    grades = (g.model_copy(update={"areas": [], "detail": Detail(fade=g.detail.fade)}) for g in look.grades)
    return replace(look, grades=tuple(g for g in grades if not g.plain), end=None, over=None)


def name_files(project: Project, project_dir: Path, seqs: Sequence[ExportSequence], match: dict[str, Lumetri],
               every_camera: bool = False, spare: bool = True) -> ColourFiles:
    """Give each clip of `seqs` the colour file it takes (`ClipItem.colour_file`), one for each colour there is. A camera's
    most used one has its plain name; a clip with another has that file's name in its own. A clip that is only matched
    keeps its Lumetri numbers, unless `every_camera` (an editor the match can't be written for). `spare`: a camera that
    is never on gets its file too.

    With nothing graded a file is the camera's normal colour and match, and the set's look is one file for all of them.
    Once something is, every file is the whole of its clip's colour."""
    from boothsync.export.common import colour_marker  # lazy, both: they read the sequences this module names
    from boothsync.export.render import project_looks

    project = as_drawn(project, project_dir)
    cams = {r.id: c for c in project.cameras for r in c.recordings}
    drawn, basic = project_looks(project, project_dir), graded_cameras(project)
    shared = project.colour_look

    def graded(cam: Camera, look: Look) -> bool:
        if is_plain(look.mood):  # Natural by itself, where the rest of its camera has a look
            usual = mood_of(project, cam.id)
            own = not is_plain(usual) and (not is_file(usual) or file_of(project, project_dir, usual) is not None)
        else:
            own = look.file is not None if is_file(look.mood) else look.mood != shared
        return look.graded or bool(look.detail.fade) or own

    uses: list[tuple[Camera, Look, ClipItem | None]] = []
    seen: set[int] = set()
    for item in (i for q in seqs for t in q.video for i in t):
        cam = cams.get(item.rec_id or "")
        if cam is not None and id(item) not in seen:  # sequences can share a clip
            seen.add(id(item))
            uses.append((cam, _drawable(drawn(item) or Look()), item))
    shown = {cam.id for cam, *_ in uses}
    for cam in project.cameras:  # one that is never on: its file is there to switch to
        rec = next((r for r in cam.recordings if r.media and is_log(profile_of(r))), next((r for r in cam.recordings if r.media), None))
        if spare and cam.id not in shown and rec is not None:
            uses.append((cam, _drawable(camera_look(project, project_dir, cam.id, rec, match.get(cam.id))), None))
    whole = bool(basic) or any(graded(c, x) for c, x, _ in uses)

    def file_for(look: Look) -> Look | None:
        if not whole:
            look = replace(look, mood=None, file=None)
        if look.table_plain:
            return None
        if replace(look, lut=None, lumetri=None).table_plain:  # normal colour and match, nothing more
            flat = look.profile is not None and is_log(look.profile)
            if not flat and (look.lut is not None or not every_camera):  # HDR: an editor makes it normal itself
                return None
        return look

    found: dict[str, dict[str, tuple[Look, int, list[ClipItem]]]] = {}
    without: set[str] = set()  # cameras with a clip that takes no file
    for cam, look, item in uses:
        if item is not None:
            item.graded = False
        own = file_for(look)
        if own is None:
            if item is not None:
                without.add(cam.id)
            continue
        mine = found.setdefault(cam.id, {})
        was, n, items = mine.get(key(own), (own, 0, []))
        mine[key(own)] = (was, n + (item.end - item.start if item is not None else 0), [*items, *([item] if item is not None else [])])
    out = ColourFiles()
    taken: set[str] = set()
    for cam in project.cameras:
        colours = sorted(found.get(cam.id, {}).values(), key=lambda x: -x[1])  # the same length: the first one stays first
        for i, (look, _, items) in enumerate(colours):
            base = _file_name(f"{cam.label} color") + (f" {i + 1}" if i else "")
            name, n = base, 1
            while name.casefold() in taken:  # two cameras with one name
                n += 1
                name = f"{base} ({n})"
            taken.add(name.casefold())
            out.files.append((name, look))
            more = not replace(look, lut=None, lumetri=None).table_plain
            for item in items:
                item.colour_file, item.graded = name, more
                if i or cam.id in without:
                    item.name = f"{item.name} · {name}"
            out.numbered |= i > 0 or cam.id in without
            labels = out.graded if more else out.flat if look.lut is not None else []
            if cam.label not in labels:
                labels.append(cam.label)
    out.flat = [x for x in out.flat if x not in out.graded]
    if uses and not whole and not is_plain(shared) and not is_file(shared) and any(follows_look(project, c.id) for c in project.cameras):
        out.look = Look(mood=shared)
    coloured = {cam.id for cam in project.cameras if any(not replace(x, lut=None, lumetri=None).table_plain for x, *_ in found.get(cam.id, {}).values())}
    for q in seqs:  # the marker at the start says the same
        q.markers = [colour_marker(project, coloured) if m.kind == "colour" else m for m in q.markers]
    return out


FROM_CAMERA, ON_NORMAL = "From camera original", "On normal color"


def save_beside(files: ColourFiles, folder: Path) -> list[Path]:
    """Write them in `folder`. Graded footage filmed flat or in HDR gets two folders there: files that take it from the
    camera's own colour, and files for an editor that has already made it normal. Nothing to add: no folder, []."""
    out: list[Path] = []
    first = folder / FROM_CAMERA if files.both else folder
    for name, look in files.files:
        out.append(first / f"{name}.cube")
        write_cube(out[-1], lambda g, x=look: values(x, g))
        if files.both:
            normal = replace(look, lut=None, was=look.was or look.profile)
            if not normal.table_plain:
                out.append(folder / ON_NORMAL / f"{name}.cube")
                write_cube(out[-1], lambda g, x=normal: values(x, g))
    if files.look is not None:
        out.append(folder / f"{_file_name(f'Look - {LOOKS[files.look.mood.name].name}')}.cube")
        write_cube(out[-1], lambda g: values(files.look, g))
    return out


def _listed(names: list[str]) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


def files_gone(project: Project, project_dir: Path, shots: Sequence = ()) -> list[str]:
    """What to say about a colour file in use whose copy is missing: the look was left off."""
    looks = [*(mood_of(project, c.id) for c in project.cameras), *(s.look for s in (*project.grade.sections, *shots) if s.look is not None)]
    gone = {m.file for m in looks if is_file(m) and not is_plain(m) and file_of(project, project_dir, m) is None}
    names = {f.id: f.name for f in project.colour_files}
    return [f"The color file {names.get(i, 'you chose')} is missing, so that look was left off. Add the file again." for i in sorted(gone, key=str)]


def editor_notes(project: Project, project_dir: Path, files: ColourFiles, shots: Sequence = (), drawn: bool = False) -> list[str]:
    """What to say after an export for an editor about colour that is left to do there. `drawn`: its clips are graded files."""
    notes = files_gone(project, project_dir, shots)
    project = as_drawn(project, project_dir)
    levels = [project.grade.all, *project.grade.cameras.values(), *(s.grade for s in (*project.grade.sections, *shots) if s.grade is not None), *(s.grade_to for s in shots if getattr(s, "grade_to", None) is not None)]
    if drawn and any(g.live.detail.vignette for g in levels):
        notes.append("The vignette is only in the saved video, not in your editor.")
    if not drawn and (detailed(project) or any(s.grade is not None and any(detail_of([s.grade.live]).drawn) for s in (*project.grade.sections, *shots))):
        notes.append("Sharpen, less noise, grain and vignette are only in the saved video, not in your editor.")
    if not drawn and any(getattr(s, "grade_to", None) is not None and at_end(s.grade, s.grade_to).live != (s.grade or Grade()).live for s in shots):
        notes.append("A color that changes over its cut stays as it starts in your editor. To take it with you, turn on Graded clips.")
    if not drawn and any(g.live.areas for g in levels):
        notes.append("Areas are only in the saved video, not in your editor. To take them with you, turn on Graded clips.")
    for names, was, how in ((files.graded, ("is", "are"), "graded"), (files.flat, ("was", "were"), "filmed flat (log)")):
        if names:
            one = len(names) == 1
            notes.append(f"{_listed(names)} {was[not one]} {how}. {'In the sequence of all cameras' if drawn else 'In your editor'}, add "
                         f"{'its color file' if one else 'their color files'}, saved beside this export.")
    if files.numbered:
        notes.append("Some clips have a color of their own: the clip's name says which file.")
    if files.both:
        notes.append(f'If your editor already shows normal color, use the files in "{ON_NORMAL}".')
    if files.look is not None:
        without = [c.label for c in project.cameras if not follows_look(project, c.id)]
        notes.append(f"The {LOOKS[files.look.mood.name].name} look is in the saved video. For your editor, it is saved "
                     f"as a color file beside this export{f', for every camera but {_listed(without)}' if without else ''}.")
    return notes
