from __future__ import annotations

import json
import os
import re
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path

from setcut.defaults import load_defaults
from setcut.paths import app_dir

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


def folder_name(name: str) -> str:
    """A project name as a folder name: path and Finder-unsafe characters become "-",
    surrounding spaces and dots go ("" when nothing usable is left)."""
    return _UNSAFE.sub("-", name.strip()).strip(" .")[:_MAX_NAME].strip(" .")


def _registry_path() -> Path:
    return app_dir() / "projects.json"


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


def _sync_summary(p: Project) -> SyncSummary:
    ok = review = manual_required = pending = 0
    for cam in p.cameras:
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
            raw = json.loads(_registry_path().read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        return {pid: ({"folder": v} if isinstance(v, str) else dict(v)) for pid, v in raw.items()}

    def project_dir(self, project_id: str) -> Path:
        try:
            return Path(self._registry()[project_id]["folder"])
        except KeyError:
            raise KeyError(f"unknown project: {project_id}") from None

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
        registry = self._registry()
        registry[project_id] = {
            "folder": str(folder),
            "name": name,
            "created_at": project.created_at.isoformat(),
        }
        _atomic_write(_registry_path(), json.dumps(registry, indent=2))
        self.save(project)
        return project

    def rename_in_registry(self, project_id: str, name: str) -> None:
        """The registry's display name for a project (its folder on disk keeps its name)."""
        registry = self._registry()
        if project_id not in registry:
            raise KeyError(f"unknown project: {project_id}")
        registry[project_id]["name"] = name
        _atomic_write(_registry_path(), json.dumps(registry, indent=2))

    def save(self, p: Project) -> None:
        _atomic_write(self.project_dir(p.id) / "project.json", p.model_dump_json(indent=2))

    def load(self, project_id: str) -> Project:
        raw = json.loads((self.project_dir(project_id) / "project.json").read_text(encoding="utf-8"))
        version = raw.get("schema_version")
        if version != 1:
            raise ValueError(f"unsupported project schema_version: {version!r}")
        p = Project.model_validate(raw)
        # Offline = a referenced file is missing. References are never removed.
        for cam in p.cameras:
            for rec in cam.recordings:
                rec.offline = any(not Path(f).exists() for f in rec.files)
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
                    id=pid, name=name, folder=folder, created_at=created, camera_count=0, offline=True,
                sync_summary=None,
                ))
                continue
            out.append(ProjectSummary(
                id=p.id, name=p.name, folder=folder, created_at=p.created_at,
                camera_count=sum(1 for c in p.cameras if c.recordings),  # cameras with footage (a failed import adds none)
                offline=p.master_offline or any(r.offline for c in p.cameras for r in c.recordings),
                sync_summary=_sync_summary(p),
            ))
        return sorted(out, key=lambda s: s.created_at, reverse=True)
