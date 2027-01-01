from __future__ import annotations

import json
import os
import re
import shutil
import logging
import math
import tempfile
import threading
import uuid
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

from pydantic import BaseModel, ValidationError
from pydantic_core import PydanticSerializationError

from boothsync.defaults import LOOK_KEYS, load_defaults
from boothsync.paths import app_dir

from boothsync.media.sphere import all_files

from .models import EditSettings, Event, Project, ProjectSummary, SyncSummary
from .sync_state import current_result

_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
SUBDIRS = ("analysis", "proxies", "exports")
_UNSAFE = re.compile(r'[/\\:*?"<>|\x00-\x1f\x7f]')
_MAX_NAME = 120


class ProjectExistsError(Exception):
    """The target folder already holds a project.json."""

    def __init__(self, folder: Path):
        super().__init__(str(folder))
        self.folder = folder


class NotFound(KeyError):
    """Nothing is known by that id (a project here; the API answers 404). A KeyError, so code that
    catches KeyError still does; the app tells it from a KeyError nobody meant."""


class ProjectOpenError(ValueError):
    """A folder that can't be opened as a project: `code` for the API, the message in plain words."""

    def __init__(self, code: str, detail: str):
        super().__init__(detail)
        self.code = code
        self.detail = detail


class NotANumberError(ValueError):
    """A project holding a NaN or an infinity: project.json could only say null there, and never open again."""


def _not_a_number(x, at: str = "") -> str | None:
    """Where in a dumped model the first NaN or infinity is ("sync.r1.nudge_s"); None when every number is one."""
    if isinstance(x, float):
        return None if math.isfinite(x) else at
    pairs = x.items() if isinstance(x, dict) else enumerate(x) if isinstance(x, (list, tuple)) else ()
    return next((found for k, v in pairs if (found := _not_a_number(v, f"{at}.{k}" if at else str(k))) is not None), None)


def real_numbers_only(model: BaseModel, what: str) -> None:
    """NotANumberError for a model with a NaN or an infinity in it: JSON has neither, so the file would be
    saved with a null in its place and could not be read again."""
    if (at := _not_a_number(model.model_dump())) is not None:
        raise NotANumberError(f"{at} isn't a real number, so {what} was not saved.")


# The project.json format this BoothSync writes. A format change adds 1 and an entry in
# _MIGRATIONS that turns the previous format's JSON into the new one.
SCHEMA_VERSION = 1
_MIGRATIONS: dict[int, "Callable[[dict], dict]"] = {}  # from version n -> the raw project at n + 1


def _migrate(raw: dict) -> dict:
    """`raw` (a parsed project.json) brought up to SCHEMA_VERSION, one step at a time; today's format
    comes back as it is. ValueError, in words a user can read, for a project written by a newer
    BoothSync or one whose format isn't known."""
    version = raw.get("schema_version") if isinstance(raw, dict) else None
    if isinstance(version, bool) or not isinstance(version, int):
        raise ValueError(f"its format isn't one BoothSync knows ({version!r}).")
    if version > SCHEMA_VERSION:
        raise ValueError(f"it was made by a newer BoothSync (format {version}; this one reads up to {SCHEMA_VERSION}). "
                         "Update BoothSync to open it.")
    while version < SCHEMA_VERSION:
        step = _MIGRATIONS.get(version)
        if step is None:
            raise ValueError(f"its format is too old for this BoothSync (format {version}).")
        raw = step(raw)
        version += 1
        raw["schema_version"] = version
    return raw


def _parse(file: Path) -> Project:
    """The project in `file`. OSError when it can't be reached; ValueError, in words a user can read, when what is in
    it can't be used: damaged, or from a newer BoothSync."""
    data = file.read_bytes()
    try:
        raw = json.loads(data)
        if not isinstance(raw, dict):
            raise ValueError("not an object")
        raw.setdefault("export_settings", {})  # from before there were any: an old project all the same
    except (ValueError, RecursionError) as exc:
        raise _damaged(file) from exc
    raw = _migrate(raw)  # an older format is upgraded here; the next save writes today's
    try:
        return Project.model_validate(raw)
    except ValidationError as exc:
        # The format's number stays the same when a setting is only added, so a setting this version has never heard
        # of is the sign of a newer one.
        if any(e["type"] == "extra_forbidden" for e in exc.errors()):
            raise ValueError("it was made by a newer BoothSync. Update BoothSync to open it.") from exc
        raise _damaged(file) from exc
    except (AttributeError, KeyError, TypeError) as exc:  # a list where an older project's settings are read, and such
        raise _damaged(file) from exc


def _damaged(file: Path) -> ValueError:
    kept = _kept_copy(file)
    return ValueError("it's damaged." + (f" A copy of the last good one is beside it, named {kept.name}." if kept.is_file() else ""))


def _kept_copy(file: Path) -> Path:
    return file.with_name(file.name + ".bak")


def _write_project(folder: Path, p: Project) -> None:
    """project.json, then the same again as the copy to go back to if it is ever damaged. NotANumberError, with
    nothing written, for a number that isn't one."""
    if (at := _not_a_number(p.model_dump())) is not None:
        raise NotANumberError(f"{at} isn't a real number, so nothing was saved.")
    try:
        file, text = folder / "project.json", p.model_dump_json(indent=2)
    except PydanticSerializationError:
        # half a character in a name (a lone surrogate): said as Python's own error for it, which the app answers
        json.dumps(p.model_dump(), default=str, ensure_ascii=False).encode("utf-8")
        raise
    _atomic_write(file, text)
    try:
        _atomic_write(_kept_copy(file), text)
    except OSError:
        log.warning("could not keep a copy of %s", file, exc_info=True)


def folder_name(name: str) -> str:
    """A project name as a folder name: path and Finder-unsafe characters become "-",
    surrounding spaces and dots go ("" when nothing usable is left)."""
    return _UNSAFE.sub("-", name.strip()).strip(" .")[:_MAX_NAME].strip(" .")


def _registry_path() -> Path:
    return app_dir() / "projects.json"


def _registry_backup_path() -> Path:
    return app_dir() / "projects.json.bak"


log = logging.getLogger(__name__)

# One writer at a time: create and rename read the registry, change it and write it back, and two
# at once would each write back without the other's project.
_registry_lock = threading.Lock()
_create_lock = threading.Lock()


class RegistryUnreadableError(ValueError):
    """projects.json and its backup are both unreadable: the list of projects is lost until one is
    put back (the project folders themselves are untouched)."""


def _read_registry(path: Path) -> dict:
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError("the registry is not an object")
    return raw


def _write_registry(registry: dict[str, dict]) -> None:
    """The registry, then the same again as its backup (what _registry falls back to). An empty list is no backup:
    the last one with projects in it stays."""
    text = json.dumps(registry, indent=2)
    _atomic_write(_registry_path(), text)
    if not registry:
        return
    try:
        _atomic_write(_registry_backup_path(), text)
    except OSError:
        log.warning("could not write the project registry's backup", exc_info=True)


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def _entry(v) -> dict:
    """One project's entry in the registry, whatever a hand edit or damage left there: `folder` is always a string,
    "" when it is lost."""
    e = {"folder": v} if isinstance(v, str) else dict(v) if isinstance(v, dict) else {}
    if not isinstance(e.get("folder"), str):
        e["folder"] = ""
    if not isinstance(e.get("name"), str):
        e.pop("name", None)
    return e


def _aware(t: datetime) -> datetime:
    """A date with no time zone is read as UTC, so that all of them can be sorted."""
    return t if t.tzinfo is not None else t.replace(tzinfo=timezone.utc)


def _same_place(a: Path, b: Path) -> bool:
    """Two paths to one folder (a symlink or a trailing slash apart), whether or not it is there."""
    try:
        return a.resolve() == b.resolve()
    except OSError:
        return a == b


def drive_away(path: str) -> bool:
    """Whether the drive a missing file was on is away: its /Volumes/<name>, or the first folder of its path, isn't
    there. False: the drive is here, so the file was moved, renamed or deleted."""
    parts = Path(path).parts
    return not Path(*parts[: 3 if parts[1:2] == ("Volumes",) else 2]).exists()


def _missing_folder(p: Project) -> str | None:
    """The folder of the first file a loaded project can't find (its drive is away); None with all there."""
    if p.master_offline and p.master_audio is not None:
        return str(Path(p.master_audio.path).parent)
    for r in (r for c in [*p.cameras, *p.room_sounds] for r in c.recordings if r.offline):
        return str(Path(r.missing[0]).parent)
    return None


def _sync_summary(p: Project) -> SyncSummary:
    ok = review = manual_required = pending = 0
    for cam in [*p.room_sounds, *(c for c in p.cameras if c.angle_of is None)]:
        for rec in cam.recordings:
            res = current_result(p, rec.id)
            status = res.status if res is not None else "pending"
            if status in ("ok", "manual"):
                ok += 1
            elif status == "needs_review":
                review += 1
            elif status == "manual_required":
                manual_required += 1
            else:
                pending += 1
    return SyncSummary(ok=ok, review=review, manual_required=manual_required, pending=pending)


def _blank(project_id: str, name: str) -> Project:
    start = load_defaults()  # a Look's settings and effects only: ratios and part overrides never carry over
    return Project(id=project_id, name=name, created_at=datetime.now(timezone.utc),
                   edit_settings=EditSettings(**{k: getattr(start, k) for k in LOOK_KEYS}), effect_settings=start.effects)


_MAKING = ".boothsync-making"  # in a folder `create_from` is still filling
_filling: set[Path] = set()  # those this process is filling now


def _new_folder(parent: Path, base: str) -> Path:
    """A new folder in `parent` called `base`, or "base 2" and so on. One that was left half filled (its drive went away,
    BoothSync was closed) has BoothSync's own mark and no project in it: it is emptied and used again."""
    with _create_lock:
        n = 1
        while True:
            folder = parent / (base if n == 1 else f"{base} {n}")
            n += 1
            if folder not in _filling and (folder / _MAKING).is_file() and not (folder / "project.json").exists():
                shutil.rmtree(folder)
            try:
                folder.mkdir()
            except FileExistsError:
                continue
            _filling.add(folder)
            (folder / _MAKING).touch()
            return folder


class ProjectStore:
    """Projects live in their own folder; the registry at app_dir()/projects.json maps id -> folder."""

    def __init__(self, root: Path):
        self.root = Path(root)

    def _registry(self) -> dict[str, dict]:
        """id -> {"folder", "name", "created_at"}.

        Older registries stored a bare folder string per id; those are normalized
        (name/created_at unknown) and rewritten in the new form on the next create. The backup (the last
        good write) is read when the registry itself is missing, empty or damaged.
        """
        try:
            raw = _read_registry(_registry_path())
        except (OSError, ValueError) as exc:
            if isinstance(exc, FileNotFoundError) and not _registry_backup_path().exists():
                return {}  # the first start
            try:
                raw = _read_registry(_registry_backup_path())
            except (OSError, ValueError):
                raise RegistryUnreadableError(str(_registry_path())) from None
            log.warning("the project registry was missing or unreadable; using its backup")
        return {pid: _entry(v) for pid, v in raw.items()}

    def names(self) -> dict[str, str]:
        """id -> the project's name as the registry has it (no project.json is read)."""
        return {pid: e.get("name") or Path(e["folder"]).name or pid for pid, e in self._registry().items()}

    def project_dir(self, project_id: str) -> Path:
        try:
            folder = self._registry()[project_id]["folder"]
        except KeyError:
            raise NotFound(f"unknown project: {project_id}") from None
        if not folder:
            raise NotFound(f"the list doesn't say where this project's folder is: {project_id}")
        return Path(folder)

    def create(self, name: str, folder: Path | None = None, *, event: bool = False) -> Project:
        """Create the project in `<folder>/<name>` (folder defaults to the store root); `event`: as a
        whole event, its sets to be marked.

        Falls back to `<name>-<id>` when `<name>` exists but is not a project. Raises
        ProjectExistsError rather than ever overwriting a project.json: when `folder` itself
        is a project folder, or `<folder>/<name>` already is one. It is on the list only once it is
        saved; when that fails (OSError), nothing of it is left behind. One at a time: of two asked for at once
        under one name, the second finds the first."""
        with _create_lock:
            return self._create(name, folder, event)

    def _create(self, name: str, folder: Path | None, event: bool) -> Project:
        project_id = uuid.uuid4().hex[:12]
        parent = Path(folder) if folder is not None else self.root
        if (parent / "project.json").exists():
            raise ProjectExistsError(parent)
        base = folder_name(name)
        folder = parent / (base or project_id)
        if (folder / "project.json").exists():
            raise ProjectExistsError(folder)
        if folder.exists():
            folder = parent / f"{base}-{project_id}"
        project = _blank(project_id, name)
        project.event = Event() if event else None
        folder.mkdir(parents=True, exist_ok=False)
        try:
            for sub in SUBDIRS:
                (folder / sub).mkdir(exist_ok=True)
            _write_project(folder, project)
            self._list(project, folder)
        except BaseException:
            shutil.rmtree(folder, ignore_errors=True)  # made just above: there is nothing else in it
            raise
        return project

    def _list(self, project: Project, folder: Path) -> None:
        with _registry_lock:
            registry = self._registry()
            registry[project.id] = {"folder": str(folder), "name": project.name, "created_at": project.created_at.isoformat()}
            _write_registry(registry)

    def create_from(self, name: str, parent: Path, fill: Callable[[Project, Path], Project]) -> tuple[Project, Path]:
        """A project that starts with something in it: `fill(a new project, its folder)` puts its files there and gives
        the project to save. In `<parent>/<name>`, or "<name> 2" and so on where that is taken: never in a folder that
        was there. It is on the list once it is whole; when anything fails, nothing of it is left behind."""
        project = _blank(uuid.uuid4().hex[:12], name)
        folder = _new_folder(Path(parent), folder_name(name) or project.id)
        try:
            for sub in SUBDIRS:
                (folder / sub).mkdir()
            project = fill(project, folder)
            _write_project(folder, project)
            (folder / _MAKING).unlink()
            self._list(project, folder)
        except BaseException:
            shutil.rmtree(folder, ignore_errors=True)  # made just above: there is nothing else in it
            raise
        finally:
            with _create_lock:
                _filling.discard(folder)
        return project, folder

    def unmake(self, project_id: str, folder: Path) -> None:
        """Take back a project `create_from` has just made, before anyone has seen it."""
        self.forget(project_id)
        shutil.rmtree(folder, ignore_errors=True)

    def rename_in_registry(self, project_id: str, name: str) -> None:
        """The registry's display name for a project (its folder on disk keeps its name)."""
        with _registry_lock:
            registry = self._registry()
            if project_id not in registry:
                raise NotFound(f"unknown project: {project_id}")
            registry[project_id]["name"] = name
            _write_registry(registry)

    def forget(self, project_id: str) -> Path:
        """Take the project off the list, and nothing else: its folder, project.json, footage and
        exports stay as they are (`open` brings it back). Returns the folder it was at."""
        with _registry_lock:
            registry = self._registry()
            if project_id not in registry:
                raise NotFound(f"unknown project: {project_id}")
            folder = Path(registry.pop(project_id)["folder"])
            _write_registry(registry)
        return folder

    def open(self, folder: Path) -> tuple[Project, bool]:
        """Put the project in `folder` (one that holds a project.json) on the list: one that was
        removed, or made on another Mac. When its id is already listed at a folder that is gone
        (the folder was moved, the drive renamed), the entry moves here instead: (project, True).
        ProjectOpenError when it isn't a readable project, is listed already, or is a copy of one."""
        folder = Path(folder)
        file = folder / "project.json"
        try:
            if not folder.is_dir():
                raise ProjectOpenError("folder_not_found", "That folder isn't there. Connect its drive, or choose another.")
            if not file.is_file():
                raise ProjectOpenError("not_a_project", "That folder has no BoothSync project. Choose the folder with project.json in it.")
            project = _parse(file)
        except ProjectOpenError:
            raise
        except OSError:
            raise ProjectOpenError("folder_not_found", "BoothSync can't read that folder. Check its drive, then try again.") from None
        except ValueError as exc:  # damaged JSON, a newer format, fields that don't fit
            raise ProjectOpenError("project_unreadable", f"This project's file can't be read: {exc}") from None
        with _registry_lock:
            registry = self._registry()
            for pid, entry in registry.items():
                if pid != project.id and entry["folder"] and _same_place(Path(entry["folder"]), folder):
                    raise ProjectOpenError("already_open", f"That folder is already in BoothSync, as {entry.get('name') or pid}.")
            entry = registry.get(project.id)
            moved = False
            if entry is not None:
                moved = True
            if entry is not None and entry["folder"]:
                if _same_place(Path(entry["folder"]), folder):
                    raise ProjectOpenError("already_open", f"{project.name} is already in BoothSync.")
                if (Path(entry["folder"]) / "project.json").is_file():
                    raise ProjectOpenError("project_copy", f"That's a copy of {entry.get('name') or project.name}, which is already "
                                           "in BoothSync. Remove that one first to use this copy.")
            registry[project.id] = {"folder": str(folder), "name": project.name, "created_at": project.created_at.isoformat()}
            _write_registry(registry)
        return self.load(project.id), moved

    def save(self, p: Project) -> None:
        """NotANumberError, with the file as it was, for a project with a NaN or an infinity in it."""
        _write_project(self.project_dir(p.id), p)

    def load(self, project_id: str) -> Project:
        folder = self.project_dir(project_id)
        p = _parse(folder / "project.json")
        # Offline = a referenced file is missing. References are never removed.
        for cam in [*p.room_sounds, *p.cameras]:
            for rec in cam.recordings:
                heard = [f for t in rec.tracks if t.on for f in t.files]  # room sound: every track that is on
                rec.missing = [f for f in dict.fromkeys(heard or all_files(rec)) if not Path(f).exists()]
                rec.offline = bool(rec.missing)
                rec.drive_away = rec.offline and drive_away(rec.missing[0])
                if rec.proxy_path and not Path(rec.proxy_path).exists():
                    # previews live in the project's own folder: one that moved brings them along
                    here = folder / "proxies" / Path(rec.proxy_path).name
                    if here.exists():
                        rec.proxy_path = str(here)
        p.master_offline = p.master_audio is not None and not Path(p.master_audio.path).exists()
        p.master_drive_away = p.master_offline and drive_away(p.master_audio.path)
        return p

    def list(self) -> list[ProjectSummary]:
        """Summaries of every registered project. Never raises for a single bad project:
        an unreachable folder or an unreadable/corrupt project.json yields a summary with
        offline=True, using the name stored in the registry."""
        out: list[ProjectSummary] = []
        for pid, entry in self._registry().items():
            folder = entry["folder"]
            name = entry.get("name") or Path(folder).name or pid
            try:
                created = _aware(datetime.fromisoformat(entry["created_at"]))
            except (KeyError, TypeError, ValueError):
                created = _EPOCH
            try:
                p = self.load(pid)
            except (OSError, ValueError, NotFound):  # missing/unmounted folder, corrupt JSON, bad schema, no folder known
                out.append(ProjectSummary(
                    id=pid, name=name, folder=folder, created_at=created, camera_count=0, offline=True, offline_folder=folder,
                    sync_summary=None,
                ))
                continue
            gone = _missing_folder(p)
            out.append(ProjectSummary(
                id=p.id, name=p.name, folder=folder, created_at=_aware(p.created_at),
                camera_count=sum(1 for c in p.cameras if c.recordings and c.angle_of is None),  # cameras with footage (a failed import adds none)
                offline=gone is not None, offline_folder=gone,
                sync_summary=_sync_summary(p), event=p.event,
            ))
        return sorted(out, key=lambda s: s.created_at, reverse=True)
