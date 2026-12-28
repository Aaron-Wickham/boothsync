from __future__ import annotations

import json
import os
import re
import logging
import tempfile
import threading
import uuid
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

from boothsync.defaults import load_defaults
from boothsync.paths import app_dir

from .models import EditSettings, Project, ProjectSummary, SyncSummary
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
        raise ValueError(f"its format isn't one BoothSync knows ({version!r})")
    if version > SCHEMA_VERSION:
        raise ValueError(f"it was made by a newer BoothSync (format {version}; this one reads up to {SCHEMA_VERSION}). "
                         "Update BoothSync to open it.")
    while version < SCHEMA_VERSION:
        step = _MIGRATIONS.get(version)
        if step is None:
            raise ValueError(f"its format is too old for this BoothSync (format {version})")
        raw = step(raw)
        version += 1
        raw["schema_version"] = version
    return raw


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


class RegistryUnreadableError(ValueError):
    """projects.json and its backup are both unreadable: the list of projects is lost until one is
    put back (the project folders themselves are untouched)."""


def _read_registry(path: Path) -> dict:
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError("the registry is not an object")
    return raw


def _write_registry(registry: dict[str, dict]) -> None:
    """The registry, then the same again as its backup (what _registry falls back to)."""
    text = json.dumps(registry, indent=2)
    _atomic_write(_registry_path(), text)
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


def _same_place(a: Path, b: Path) -> bool:
    """Two paths to one folder (a symlink or a trailing slash apart), whether or not it is there."""
    try:
        return a.resolve() == b.resolve()
    except OSError:
        return a == b


def _missing_folder(p: Project) -> str | None:
    """The folder of the first file a loaded project can't find (its drive is away); None with all there."""
    if p.master_offline and p.master_audio is not None:
        return str(Path(p.master_audio.path).parent)
    for r in (r for c in [*p.cameras, *p.room_sounds] for r in c.recordings if r.offline):
        return str(Path(next((f for f in r.files if not Path(f).exists()), r.files[0] if r.files else "")).parent)
    return None


def _sync_summary(p: Project) -> SyncSummary:
    ok = review = manual_required = pending = 0
    for cam in [*p.room_sounds, *p.cameras]:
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


class ProjectStore:
    """Projects live in their own folder; the registry at app_dir()/projects.json maps id -> folder."""

    def __init__(self, root: Path):
        self.root = Path(root)

    def _registry(self) -> dict[str, dict]:
        """id -> {"folder", "name", "created_at"}.

        Older registries stored a bare folder string per id; those are normalized
        (name/created_at unknown) and rewritten in the new form on the next create.
        """
        try:
            raw = _read_registry(_registry_path())
        except FileNotFoundError:
            return {}
        except ValueError:  # empty or damaged (a crash or a hand edit): the backup is the last good write
            try:
                raw = _read_registry(_registry_backup_path())
            except (OSError, ValueError):
                raise RegistryUnreadableError(str(_registry_path())) from None
            log.warning("the project registry was unreadable; using its backup")
        return {pid: ({"folder": v} if isinstance(v, str) else dict(v)) for pid, v in raw.items()}

    def names(self) -> dict[str, str]:
        """id -> the project's name as the registry has it (no project.json is read)."""
        return {pid: e.get("name") or Path(e["folder"]).name or pid for pid, e in self._registry().items()}

    def project_dir(self, project_id: str) -> Path:
        try:
            return Path(self._registry()[project_id]["folder"])
        except KeyError:
            raise NotFound(f"unknown project: {project_id}") from None

    def create(self, name: str, folder: Path | None = None) -> Project:
        """Create the project in `<folder>/<name>` (folder defaults to the store root).

        Falls back to `<name>-<id>` when `<name>` exists but is not a project. Raises
        ProjectExistsError rather than ever overwriting a project.json: when `folder` itself
        is a project folder, or `<folder>/<name>` already is one."""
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
        folder.mkdir(parents=True, exist_ok=False)
        for sub in SUBDIRS:
            (folder / sub).mkdir(exist_ok=True)
        start = load_defaults()  # Energy, the shot plan and effects only: ratios and part overrides never carry over
        project = Project(id=project_id, name=name, created_at=datetime.now(timezone.utc),
                          edit_settings=EditSettings(energy=start.energy, plan=start.plan), effect_settings=start.effects)
        with _registry_lock:
            registry = self._registry()
            registry[project_id] = {
                "folder": str(folder),
                "name": name,
                "created_at": project.created_at.isoformat(),
            }
            _write_registry(registry)
        self.save(project)
        return project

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
            text = file.read_text(encoding="utf-8")
        except OSError:
            raise ProjectOpenError("folder_not_found", "BoothSync can't read that folder. Check its drive, then try again.") from None
        try:
            project = Project.model_validate(_migrate(json.loads(text)))
        except ValueError as exc:  # damaged JSON, a newer format, fields that don't fit
            why = str(exc) if "BoothSync" in str(exc) else "it's damaged"
            raise ProjectOpenError("project_unreadable", f"This project's file can't be read: {why}") from None
        with _registry_lock:
            registry = self._registry()
            for pid, entry in registry.items():
                if pid != project.id and _same_place(Path(entry["folder"]), folder):
                    raise ProjectOpenError("already_open", f"That folder is already in BoothSync, as {entry.get('name') or pid}.")
            entry = registry.get(project.id)
            moved = False
            if entry is not None:
                if _same_place(Path(entry["folder"]), folder):
                    raise ProjectOpenError("already_open", f"{project.name} is already in BoothSync.")
                if (Path(entry["folder"]) / "project.json").is_file():
                    raise ProjectOpenError("project_copy", f"That's a copy of {entry.get('name') or project.name}, which is already "
                                           "in BoothSync. Remove that one first to use this copy.")
                moved = True
            registry[project.id] = {"folder": str(folder), "name": project.name, "created_at": project.created_at.isoformat()}
            _write_registry(registry)
        return self.load(project.id), moved

    def save(self, p: Project) -> None:
        _atomic_write(self.project_dir(p.id) / "project.json", p.model_dump_json(indent=2))

    def load(self, project_id: str) -> Project:
        folder = self.project_dir(project_id)
        raw = json.loads((folder / "project.json").read_text(encoding="utf-8"))
        raw.setdefault("export_settings", {})  # from before there were any: an old project all the same
        p = Project.model_validate(_migrate(raw))  # an older format is upgraded here; the next save writes today's
        # Offline = a referenced file is missing. References are never removed.
        for cam in [*p.room_sounds, *p.cameras]:
            for rec in cam.recordings:
                heard = [f for t in rec.tracks if t.on for f in t.files]  # room sound: every track that is on
                rec.offline = any(not Path(f).exists() for f in heard or rec.files)
                if rec.proxy_path and not Path(rec.proxy_path).exists():
                    # previews live in the project's own folder: one that moved brings them along
                    here = folder / "proxies" / Path(rec.proxy_path).name
                    if here.exists():
                        rec.proxy_path = str(here)
        p.master_offline = p.master_audio is not None and not Path(p.master_audio.path).exists()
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
                created = datetime.fromisoformat(entry["created_at"])
            except (KeyError, ValueError):
                created = _EPOCH
            try:
                p = self.load(pid)
            except (OSError, ValueError):  # missing/unmounted folder, corrupt JSON, bad schema
                out.append(ProjectSummary(
                    id=pid, name=name, folder=folder, created_at=created, camera_count=0, offline=True, offline_folder=folder,
                    sync_summary=None,
                ))
                continue
            gone = _missing_folder(p)
            out.append(ProjectSummary(
                id=p.id, name=p.name, folder=folder, created_at=p.created_at,
                camera_count=sum(1 for c in p.cameras if c.recordings),  # cameras with footage (a failed import adds none)
                offline=gone is not None, offline_folder=gone,
                sync_summary=_sync_summary(p),
            ))
        return sorted(out, key=lambda s: s.created_at, reverse=True)
