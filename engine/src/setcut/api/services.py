"""Shared engine services behind the REST routes: project mutation and the import pipeline.

Pipeline (never blocks a worker on child jobs; follow-up work is chained with
``JobQueue.on_done`` callbacks):

    import job (collect -> probe -> group -> save -> project_changed)
      -> one proxy job per new recording
      -> when every proxy of that import is terminal and master audio is set
      -> one sync job per new recording

Setting the master audio also queues sync jobs for every recording that has media.
"""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Callable, TypeVar

from fastapi import Request

from setcut.jobs.queue import Job, JobQueue, ProgressFn
from setcut.media.gopro import collect_media_files, group_recordings
from setcut.media.probe import probe_file
from setcut.media.proxy import make_proxy
from setcut.project.models import Camera, MediaInfo, Project, Recording
from setcut.project.store import ProjectStore
from setcut.sync.service import default_project_fps, sync_recording

T = TypeVar("T")


class ApiError(Exception):
    """Carries an HTTP status and a JSON body, rendered by the app's exception handler."""

    def __init__(self, status: int, body: dict):
        super().__init__(body.get("error", ""))
        self.status = status
        self.body = body


def require_path(raw: str) -> Path:
    p = Path(raw).expanduser()
    if not p.exists():
        raise ApiError(400, {"error": "not_found", "path": raw})
    return p


def find_camera(project: Project, cam_id: str) -> Camera:
    for cam in project.cameras:
        if cam.id == cam_id:
            return cam
    raise KeyError(f"unknown camera: {cam_id}")


def find_recording(project: Project, rec_id: str) -> Recording:
    for cam in project.cameras:
        for rec in cam.recordings:
            if rec.id == rec_id:
                return rec
    raise KeyError(f"unknown recording: {rec_id}")


def project_view(project: Project) -> Project:
    """The project as served: settings.fps is filled with the derived default when unset
    (the derived value is never persisted)."""
    if project.settings.fps is not None:
        return project
    settings = project.settings.model_copy(update={"fps": default_project_fps(project)})
    return project.model_copy(update={"settings": settings})


class Services:
    def __init__(self, store: ProjectStore, jobs: JobQueue):
        self.store = store
        self.jobs = jobs
        self._locks: dict[str, threading.Lock] = {}
        self._locks_guard = threading.Lock()

    # -- project access ----------------------------------------------------
    def _lock(self, project_id: str) -> threading.Lock:
        with self._locks_guard:
            return self._locks.setdefault(project_id, threading.Lock())

    def load(self, project_id: str) -> Project:
        try:
            return self.store.load(project_id)
        except KeyError:
            raise
        except OSError:
            raise ApiError(404, {"error": "project_offline", "project_id": project_id}) from None

    def mutate(self, project_id: str, fn: Callable[[Project], T]) -> T:
        """Load-modify-save under the project's lock, then announce project_changed."""
        with self._lock(project_id):
            project = self.store.load(project_id)
            result = fn(project)
            self.store.save(project)
        self.jobs.publish_project_changed(project_id)
        return result

    # -- job submission ------------------------------------------------------
    def submit_proxy(self, project_id: str, rec: Recording) -> Job:
        project_dir = self.store.project_dir(project_id)

        def run(progress: ProgressFn) -> None:
            path = make_proxy(rec, project_dir, progress)

            def set_proxy(p: Project) -> None:
                for cam in p.cameras:
                    for r in cam.recordings:
                        if r.id == rec.id:
                            r.proxy_path = str(path)

            self.mutate(project_id, set_proxy)

        return self.jobs.submit("proxy", project_id, rec.id, run)

    def submit_sync(self, project_id: str, rec_id: str) -> Job:
        def run(progress: ProgressFn) -> None:
            project = self.store.load(project_id)
            rec = find_recording(project, rec_id)
            if project.master_audio is None:
                raise RuntimeError("no master audio set")
            result = sync_recording(project, rec, Path(project.master_audio.path), progress)

            def store_result(p: Project) -> None:
                try:
                    find_recording(p, rec_id)
                except KeyError:
                    return  # removed while syncing
                p.sync[rec_id] = result

            self.mutate(project_id, store_result)

        return self.jobs.submit("sync", project_id, rec_id, run)

    def sync_recordings(self, project: Project, rec_ids: list[str] | None = None) -> list[Job]:
        """Queue a sync job per recording (all with media, or just `rec_ids`)."""
        out = []
        for cam in project.cameras:
            for rec in cam.recordings:
                if rec.media and not rec.offline and (rec_ids is None or rec.id in rec_ids):
                    out.append(self.submit_sync(project.id, rec.id))
        return out

    # -- import pipeline -----------------------------------------------------
    def submit_import(self, project_id: str, cam_id: str, paths: list[Path]) -> Job:
        def run(progress: ProgressFn) -> None:
            self._run_import(project_id, cam_id, paths, progress)

        return self.jobs.submit("import", project_id, cam_id, run)

    def _run_import(self, project_id: str, cam_id: str, paths: list[Path], progress: ProgressFn) -> None:
        files = collect_media_files(paths)
        if not files:
            raise ValueError("no media files found")
        infos: dict[Path, MediaInfo] = {}
        failures: list[str] = []
        for i, f in enumerate(files):
            progress(0.9 * i / len(files), f"Probing {f.name}")
            try:
                infos[f] = probe_file(f)
            except Exception as exc:  # noqa: BLE001 - one unreadable file must not sink the batch
                failures.append(f"{f.name}: {exc}")
        if not infos:
            raise ValueError("no readable media files: " + "; ".join(failures))
        recordings = group_recordings([f for f in files if f in infos], infos)
        if failures:
            for rec in recordings:
                rec.warnings.append(f"{len(failures)} file(s) in the import could not be read")

        def add(p: Project) -> list[Recording]:
            cam = find_camera(p, cam_id)
            known = {r.id for c in p.cameras for r in c.recordings}
            new = [r for r in recordings if r.id not in known]
            cam.recordings.extend(new)
            return new

        progress(0.95, "Saving project")
        new_recs = self.mutate(project_id, add)
        self._queue_proxies(project_id, new_recs)
        progress(1.0, f"Imported {len(new_recs)} recording(s)")

    def _queue_proxies(self, project_id: str, recs: list[Recording]) -> None:
        pending = {r.id for r in recs}
        guard = threading.Lock()

        def proxy_finished(rec_id: str) -> Callable[[Job], None]:
            def cb(_job: Job) -> None:
                with guard:
                    pending.discard(rec_id)
                    last = not pending
                if last:
                    self._after_proxies(project_id, [r.id for r in recs])

            return cb

        for rec in recs:
            job = self.submit_proxy(project_id, rec)
            self.jobs.on_done(job.id, proxy_finished(rec.id))

    def _after_proxies(self, project_id: str, rec_ids: list[str]) -> None:
        try:
            project = self.store.load(project_id)
        except (KeyError, OSError, ValueError):
            return
        if project.master_audio is not None and not project.master_offline:
            self.sync_recordings(project, rec_ids)


def get_services(request: Request) -> Services:
    return request.app.state.services
