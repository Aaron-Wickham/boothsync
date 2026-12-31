"""Where an export is saved and what its files are called.

The folder: the project's own choice, else the default folder in Settings, else `<project>/exports/`. The
name: the project's own choice, else the project's name. A full set's files are all called that (`Name.xml`,
`Name.mp4`, `Name tracklist.txt`). Nothing is ever written over without being asked for: a request says
what to do when the name is taken (`exists`): "ask" (409 file_exists), "replace", or "both" (" (2)"; what a
request that says nothing gets). One of the project's own recordings is never replaced, whatever is asked.

What XMLs point at (the crowd's sound, stills, looks) stays in `<project>/exports/`.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shutil
import threading
from pathlib import Path
from typing import Any

from boothsync.api.services import ApiError
from boothsync.defaults import load_defaults
from boothsync.media.sphere import all_files
from boothsync.project.models import Project

log = logging.getLogger(__name__)

NAME_BYTES = 90  # the project name and the clip name each, in a stamped file name: with the stamp, " (n)" and
# " YouTube chapters.txt" a name stays well inside the 255 bytes a file system allows
STEM_BYTES = 150  # a full set's whole name, before " YouTube chapters (2).txt"
EXISTS = ("ask", "replace", "both")
_EXT = re.compile(r"\.(xml|fcpxml|mp4|mov|wav|m4a|mp3)$", re.I)


def safe_name(name: str) -> str:
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]', "-", name).strip() or "BoothSync"


def fit(text: str, limit: int = NAME_BYTES) -> str:
    """`text` cut to at most `limit` UTF-8 bytes, at a whole character, with "…" when cut."""
    if len(text.encode()) <= limit:
        return text
    out = text.encode()[:limit - len("…".encode())].decode("utf-8", "ignore").rstrip()
    return f"{out}…"


def clean_stem(name: str) -> str:
    """A name as it can be a file's: no path, no hidden file, no extension typed along with it."""
    return fit(safe_name(_EXT.sub("", name.strip()).strip().lstrip(". ")), STEM_BYTES)


def default_stem(project: Project) -> str:
    return clean_stem(project.name)


def stem_of(project: Project) -> str:
    return clean_stem(project.export_settings.file_name) if project.export_settings.file_name else default_stem(project)


def own_exports(project_dir: Path) -> Path:
    return Path(project_dir) / "exports"


def folder_of(project: Project, project_dir: Path) -> tuple[Path, str]:
    """(the folder exports go in, whose choice it is: "picked", "default" (Settings) or "project")."""
    if project.export_settings.folder:
        return Path(project.export_settings.folder), "picked"
    d = load_defaults().export_folder
    if d:
        return Path(d), "default"
    return own_exports(project_dir), "project"


def saves_view(project: Project, project_dir: Path) -> dict:
    folder, source = folder_of(project, project_dir)
    return {"folder": str(folder), "source": source, "missing": source != "project" and not folder.is_dir(),
            "name": stem_of(project), "default_name": default_stem(project), "free": _free(folder if source != "project" else project_dir)}


def _free(folder: Path) -> int | None:
    """Bytes free on `folder`'s disk; None when it can't be asked (its drive is away)."""
    try:
        return shutil.disk_usage(folder).free
    except OSError:
        return None


def save_folder(project: Project, project_dir: Path) -> Path:
    """The folder, ready to write in. Only the project's own exports/ is ever made: a picked folder that isn't
    there is a drive that is away, and must not be made up in its place."""
    folder, source = folder_of(project, project_dir)
    if source == "project":
        try:
            folder.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise cannot_write(folder, exc) from None
    elif not folder.is_dir():
        raise ApiError(409, {"error": "folder_missing", "path": str(folder),
                             "detail": "The folder isn't there. Connect its drive, or change where it saves."})
    return folder


def picked_folder(raw: str) -> str:
    """A folder sent by the app, checked: an absolute path to a folder that is there and can be written in."""
    path = Path(raw).expanduser()
    if not path.is_absolute() or not path.is_dir():
        raise ApiError(400, {"error": "not_a_folder", "detail": "That folder isn't there."})
    if not os.access(path, os.W_OK):
        raise ApiError(400, {"error": "read_only", "detail": "That folder can't be written in. Pick another one."})
    return str(path)


def cannot_write(where: Path, exc: OSError) -> ApiError:
    log.warning("could not write %s: %s", where, exc)
    return ApiError(409, {"error": "cannot_write", "detail": f"Couldn't save the export in {where}: {exc.strerror or exc}."})


# ------------------------------------------------------------------ a name that is taken


def exists_of(body: Any) -> str:
    """The `exists` of a request; 400 when it is none of EXISTS."""
    how = body.get("exists", "both") if isinstance(body, dict) else "both"
    if how not in EXISTS:
        raise ApiError(400, {"error": "invalid_body", "detail": 'exists: "ask", "replace" or "both".'})
    return how


def is_original(project: Project, path: Path) -> bool:
    """Whether `path` is one of the project's own recordings or its music."""
    files = [m.path for cam in [*project.cameras, *project.room_sounds] for r in cam.recordings for m in r.media]
    files += [f for cam in [*project.cameras, *project.room_sounds] for r in cam.recordings for f in all_files(r)]
    files += [f for room in project.room_sounds for r in room.recordings for t in r.tracks for f in t.files]
    if project.master_audio is not None:
        files.append(project.master_audio.path)
    for f in files:
        try:
            if os.path.samefile(f, path):
                return True
        except OSError:
            if str(f).lower() == str(path).lower():
                return True
    return False


def check_name(project: Project, folder: Path, name: str, exists: str) -> None:
    """409 file_exists for "ask" when `name` is taken in `folder`; 409 is_original for "replace" on a recording."""
    path = folder / name
    if exists == "both" or not os.path.lexists(path):
        return
    original = is_original(project, path)
    if exists == "ask":
        raise ApiError(409, {"error": "file_exists", "name": name, "path": str(path), "original": original or path.is_dir(),
                             "detail": "A file with this name is already there."})
    if original:
        raise ApiError(409, {"error": "is_original", "name": name,
                             "detail": "That file is one of your recordings, so it stays. Change the name."})


def numbered(path: Path, n: int) -> Path:
    return path if n == 1 else path.with_name(f"{path.stem} ({n}){path.suffix}")


def free(path: Path) -> Path:
    """`path`, or the first " (n)" of it that isn't taken."""
    n = 1
    while os.path.lexists(numbered(path, n)):
        n += 1
    return numbered(path, n)


def target(project: Project, folder: Path, name: str, exists: str) -> Path:
    """Where to write `name`: over the one there only when asked to, and never over a recording."""
    path = folder / name
    if exists == "replace" and not path.is_dir() and not is_original(project, path):
        return path
    return free(path)


def write_over(path: Path, data: bytes) -> None:
    """`data` at `path`, whole or not at all (what was there stays until the new one is complete)."""
    part = path.with_name(f".{path.name}.part")
    try:
        part.write_bytes(data)
        os.replace(part, path)
    finally:
        part.unlink(missing_ok=True)


def write_new(path: Path, data: bytes) -> Path:
    """`data` at `path`, or at the first free " (n)" of it; never over a file, never half written."""
    while True:
        path = free(path)
        try:
            with open(path, "xb") as fh:
                fh.write(data)
            return path
        except FileExistsError:
            continue
        except OSError:
            path.unlink(missing_ok=True)
            raise


def write_main(project: Project, folder: Path, name: str, text: str, exists: str) -> Path:
    """The export's own file. 409 cannot_write when it can't be written (a full or read-only drive)."""
    path = target(project, folder, name, exists)
    try:
        if exists == "replace":
            write_over(path, text.encode())
            return path
        return write_new(folder / name, text.encode())
    except OSError as exc:
        raise cannot_write(folder, exc) from None


SIDES = "side-files.json"  # in the project's folder: {a tracklist, chapters file or poster an export wrote: its hash}


def write_side(path: Path, data: bytes, replace: bool, project_dir: Path) -> Path:
    """A file that goes with an export: one already there with the same content is kept as it is, another is
    replaced only when the export itself was and it is still as the project's last export wrote it (SIDES): one that was
    changed by hand, or that something else wrote, stays, and this one is saved as " (2)"."""
    try:
        there = path.read_bytes() if path.is_file() else None
    except OSError:
        there = b""
    if there != data:
        with _LOCK:
            ours = _side_book(project_dir).get(str(path))
        if replace and not path.is_dir() and (not os.path.lexists(path) or there is not None and hashlib.sha256(there).hexdigest() == ours):
            write_over(path, data)
        else:
            path = write_new(path, data)
    with _LOCK:
        book = _side_book(project_dir)
        if book.get(str(path)) != (now := hashlib.sha256(data).hexdigest()):
            book[str(path)] = now
            try:
                write_over(Path(project_dir) / SIDES, json.dumps(book, indent=1, ensure_ascii=False).encode())
            except OSError as exc:  # the next Replace leaves this one be
                log.warning("could not note %s: %s", path, exc)
    return path


def _side_book(project_dir: Path) -> dict[str, str]:
    try:
        book = json.loads((Path(project_dir) / SIDES).read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in book.items() if isinstance(v, str)} if isinstance(book, dict) else {}


def stayed(asked: Path, made: Path) -> list[str]:
    """What to say when Replace left a file as it was."""
    return [f"{asked.name} isn't as BoothSync saved it, so it stays. The new one is {made.name}."] if made != asked else []


def side_folder(path: Path, replace: bool) -> Path:
    """The folder of an export's posters or colour files: its own, unless the export is replaced."""
    return path if replace else free(path)


def same_files(a: Path, b: Path) -> bool:
    """Two folders hold the same files, byte for byte (and nothing else)."""
    try:
        def names(d: Path) -> list[Path]:
            return sorted(p.relative_to(d) for p in d.rglob("*") if p.is_file())

        return a.is_dir() and b.is_dir() and names(a) == names(b) and all((a / n).read_bytes() == (b / n).read_bytes() for n in names(a))
    except OSError:
        return False


# ------------------------------------------------------------------ what this engine wrote

_LOCK = threading.Lock()
_WRITTEN: dict[str, list[Path]] = {}


def remember(project_id: str, path: Path | str) -> None:
    """A file or folder written for the project: Show in Finder, Open in Premiere and the player take it
    wherever it was saved."""
    p = Path(path).resolve()
    with _LOCK:
        seen = _WRITTEN.setdefault(project_id, [])
        if p in seen:
            seen.remove(p)
        seen.append(p)


def written(project: Project | None, project_id: str) -> list[Path]:
    """What was saved for the project, newest first: this run of the engine's, then each last export."""
    with _LOCK:
        out = list(reversed(_WRITTEN.get(project_id, [])))
    if project is not None:
        lasts = [project.export_settings.last_video, project.export_settings.last_export, project.export_settings.last_editor, *(c.last_export for c in project.clips)]
        out += [Path(x.path).resolve() for x in lasts if x is not None]
    return out


# ------------------------------------------------------------------ the posters and colour files an export wrote

POSTERS = "posters.json"  # in the project's folder: {an export's path: {a poster beside it ("Name posters/01 Song.jpg"): its hash}}
COLOURS = "colour-files.json"  # the same, for "Name colour/…"


def _book(project_dir: Path, name: str) -> dict[str, dict[str, str]]:
    try:
        book = json.loads((Path(project_dir) / name).read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in book.items() if isinstance(v, dict)} if isinstance(book, dict) else {}


def _digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def settle_posters(project_dir: Path, path: Path, made: list[Path], replaced: bool, wanted: bool = True,
                   book_name: str = POSTERS) -> list[Path]:
    """Note which posters the export at `path` wrote. When it `replaced` an earlier export, that one's posters
    which weren't written again go: only files this project's export wrote, and only while they are still as it
    wrote them. Anything else in their folder stays. None could be made though they were `wanted` (a camera's
    drive is away): the old ones stay too. COLOURS does the same for its colour files. Returns what was removed."""
    if replaced and wanted and not made:
        return []
    removed: list[Path] = []
    with _LOCK:
        book = _book(project_dir, book_name)
        old = book.pop(str(path), {})
        now = {str(p.relative_to(path.parent)): _digest(p) for p in made}
        keep = {k.casefold() for k in now}
        # the Premiere and the Resolve file of one name share a folder
        keep |= {k.casefold() for other, names in book.items() if Path(other).parent == path.parent and Path(other).exists() for k in names}
        for name, digest in old.items() if replaced else ():
            f = path.parent / name
            # in a folder beside it, by name: a book edited by hand can't point anywhere else
            if len(Path(name).parts) not in (2, 3) or Path(name).is_absolute() or ".." in Path(name).parts or name.casefold() in keep or f.is_symlink():
                continue
            try:
                if f.is_file() and _digest(f) == digest:
                    f.unlink()
                    removed.append(f)
            except OSError as exc:
                log.warning("could not remove the old file %s: %s", f, exc)
        for folder in {f.parent for f in removed}:
            try:
                folder.rmdir()  # only when nothing is left in it
            except OSError:
                pass
        if now:
            book[str(path)] = now
        if old or now:
            write_over(Path(project_dir) / book_name, json.dumps(book, indent=1, ensure_ascii=False).encode())
    return removed


# ------------------------------------------------------------------ crowd sound used from elsewhere

USED = "used.json"  # in exports/crowd/: {an export's path: the stems it plays}, for exports crowd_prune can't read


def note_stems(project_dir: Path, path: Path, seqs) -> None:
    """Say which crowd stems the export at `path` plays, so they aren't deleted as unused."""
    crowd = own_exports(project_dir) / "crowd"
    stems = sorted({Path(m.path).name for s in seqs for m in s.media if Path(m.path).parent == crowd})
    book = crowd / USED
    with _LOCK:
        try:
            used = json.loads(book.read_text("utf-8"))
        except (OSError, ValueError):
            used = {}
        if not stems and str(path) not in used:
            return
        used.pop(str(path), None)
        if stems:
            used[str(path)] = stems
        write_over(book, json.dumps(used, indent=1, ensure_ascii=False).encode())
