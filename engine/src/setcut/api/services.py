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
from setcut.project.models import Camera, ColorProfile, MediaInfo, Project, Recording, SyncResult
from setcut.project.store import ProjectStore
from setcut.project.sync_state import current_result, current_sync, master_stamp
from setcut.sync.review import review_camera
from setcut.sync.service import default_project_fps, sync_recording

T = TypeVar("T")


def _sync_stamp(res: SyncResult | None) -> tuple | None:
    """What a sync job must find unchanged to be allowed to store its result."""
    if res is None:
        return None
    # Never status/reasons: review-driven changes must not invalidate in-flight jobs.
    return (res.offset_s, res.nudge_s, res.decision_rev, res.master_path, res.master_mtime_ns)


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
    (the derived value is never persisted), and sync results computed against another
    master read as pending."""
    update: dict = {"sync": current_sync(project)}
    if project.settings.fps is None:
        update["settings"] = project.settings.model_copy(update={"fps": default_project_fps(project)})
    return project.model_copy(update=update)


def _offline(project_id: str) -> ApiError:
    return ApiError(404, {"error": "project_offline", "project_id": project_id})


class Services:
    def __init__(self, store: ProjectStore, jobs: JobQueue):
        self.store = store
        self.jobs = jobs
        self._locks: dict[str, threading.Lock] = {}
        self._locks_guard = threading.Lock()
        self._specs: dict[str, dict] = {}
        self._specs_guard = threading.Lock()
        self._proxy_submit = threading.Lock()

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
            raise _offline(project_id) from None

    def mutate(self, project_id: str, fn: Callable[[Project], T]) -> T:
        """Load-modify-save under the project's lock, then announce project_changed.
        An unreachable project folder (drive unplugged) is 404 project_offline."""
        with self._lock(project_id):
            try:
                project = self.store.load(project_id)
            except OSError:
                raise _offline(project_id) from None
            result = fn(project)
            try:
                self.store.save(project)
            except OSError:
                raise _offline(project_id) from None
        self.jobs.publish_project_changed(project_id)
        return result

    # -- job submission ------------------------------------------------------
    # Retryable work is described by a small spec ({"kind", "project_id", "rec_id"}) kept here,
    # never on the Job model; retry rebuilds the work through the same submit_* function.
    def _register(self, job: Job, spec: dict) -> Job:
        with self._specs_guard:
            self._specs[job.id] = spec
        return job

    def submit_proxy(self, project_id: str, rec_id: str) -> Job:
        project_dir = self.store.project_dir(project_id)

        def run(progress: ProgressFn) -> None:
            rec = find_recording(self.store.load(project_id), rec_id)
            override = rec.color_override
            path = make_proxy(rec, project_dir, progress)

            def set_proxy(p: Project) -> None:
                for cam in p.cameras:
                    for r in cam.recordings:
                        # Generation check: a colour change meanwhile makes this proxy stale.
                        if r.id == rec_id and r.color_override == override:
                            r.proxy_path = str(path)

            self.mutate(project_id, set_proxy)

        with self._proxy_submit:  # scan + submit are atomic: one live proxy job per recording
            for old in self.jobs.list(project_id):
                if old.kind == "proxy" and old.target == rec_id and old.status in ("queued", "running"):
                    self.jobs.cancel(old.id)
            job = self.jobs.submit("proxy", project_id, rec_id, run)
        return self._register(job, {"kind": "proxy", "project_id": project_id, "rec_id": rec_id})

    def submit_sync(self, project_id: str, rec_id: str) -> Job:
        # Snapshot of what this job is about to replace; if the user changed it (manual offset,
        # nudge, accept) while the job ran, the result is discarded rather than clobbering them.
        try:
            before = _sync_stamp(self.store.load(project_id).sync.get(rec_id))
        except (KeyError, OSError, ValueError):
            before = None

        def run(progress: ProgressFn) -> None:
            project = self.store.load(project_id)
            rec = find_recording(project, rec_id)
            if project.master_audio is None:
                raise RuntimeError("no master audio set")
            master_path = project.master_audio.path
            stamp = master_stamp(project.master_audio)
            result = sync_recording(project, rec, Path(master_path), progress).model_copy(update=stamp)

            def store_result(p: Project) -> None:
                try:
                    find_recording(p, rec_id)
                except KeyError:
                    return  # removed while syncing
                if p.master_audio is None or p.master_audio.path != master_path:
                    return  # master changed: a newer job owns this recording
                if _sync_stamp(p.sync.get(rec_id)) != before:
                    return  # user decision (or newer result) since submit
                p.sync[rec_id] = result
                for cam in p.cameras:  # re-evaluate the camera: overlaps show up at once
                    if any(r.id == rec_id for r in cam.recordings):
                        cur = current_sync(p)
                        for rid, res in review_camera(cam, cur).items():
                            if res != cur[rid]:
                                p.sync[rid] = res

            self.mutate(project_id, store_result)

        job = self.jobs.submit("sync", project_id, rec_id, run)
        return self._register(job, {"kind": "sync", "project_id": project_id, "rec_id": rec_id})

    def retry(self, job_id: str) -> Job:
        old = self.jobs.get(job_id)  # KeyError -> 404
        with self._specs_guard:
            spec = self._specs.get(job_id)
        if spec is None or old.status not in ("failed", "cancelled"):
            raise ApiError(409, {"error": "not_retryable"})
        if spec["kind"] == "proxy":
            return self.submit_proxy(spec["project_id"], spec["rec_id"])
        return self.submit_sync(spec["project_id"], spec["rec_id"])

    def sync_recordings(
        self, project: Project, rec_ids: list[str] | None = None, skip_manual: bool = False
    ) -> list[Job]:
        """Queue a sync job per recording (all with media, or just `rec_ids`)."""
        out = []
        for cam in project.cameras:
            for rec in cam.recordings:
                if not rec.media or rec.offline or (rec_ids is not None and rec.id not in rec_ids):
                    continue
                cur = current_result(project, rec.id)
                if skip_manual and cur is not None and cur.status == "manual":
                    continue
                out.append(self.submit_sync(project.id, rec.id))
        return out

    # -- colour override ------------------------------------------------------
    def set_color_override(self, project_id: str, rec_id: str, profile: ColorProfile | None) -> Recording:
        """Set/clear the colour override: drop the stale proxy, re-encode, and sync afterwards
        only if the recording had no sync result. In-flight proxy jobs are cancelled by submit_proxy."""
        find_recording(self.load(project_id), rec_id)  # 404 early
        proxies = self.store.project_dir(project_id) / "proxies"

        def apply(p: Project) -> tuple[Recording, bool]:
            rec = find_recording(p, rec_id)
            rec.color_override = profile
            rec.proxy_path = None
            cur = current_result(p, rec_id)
            return rec.model_copy(deep=True), cur is not None and cur.status != "pending"

        rec, had_sync = self.mutate(project_id, apply)
        # Best effort: the encode signature (colour, LUT, sources) already makes a stale or
        # late-landing proxy unusable, so a cancelled job racing this is harmless.
        (proxies / f"{rec_id}.mp4").unlink(missing_ok=True)
        (proxies / f"{rec_id}.mp4.json").unlink(missing_ok=True)
        if had_sync:
            self.submit_proxy(project_id, rec_id)
        else:
            self._queue_proxies(project_id, [rec])
        return rec

    def accept_sync(self, project_id: str, rec_id: str) -> SyncResult:
        def apply(p: Project) -> SyncResult:
            find_recording(p, rec_id)
            cur = current_result(p, rec_id)
            if cur is None:
                raise KeyError(f"recording {rec_id} has no sync result yet")
            if cur.status != "needs_review":
                raise ApiError(409, {"error": "not_reviewable"})
            p.sync[rec_id] = cur.model_copy(
                update={
                    "status": "ok",
                    "decision_rev": cur.decision_rev + 1,
                    "accepted_overlaps": [r.detail for r in cur.reasons if r.code == "overlaps_recording"],
                }
            )
            return p.sync[rec_id]

        return self.mutate(project_id, apply)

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
            job = self.submit_proxy(project_id, rec.id)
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
