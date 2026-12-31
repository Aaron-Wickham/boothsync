"""Projects synced by an older BoothSync get today's closer sync when they are opened, without being asked for.

A quiet background thread, not a job: nothing shows, nothing waits for it, and it stands back while the project is
being synced, imported to or exported (the project is looked at again the next time it is read). Only cameras placed
by BoothSync are touched, never one the user placed, nudged or accepted, and by MAX_MOVE_S at most (sync.closer).
The cuts stay: every edit that was up to date is still up to date after it. It isn't in the undo history, which holds
cuts and settings, not where cameras are.
"""
from __future__ import annotations

import logging
import threading
from pathlib import Path

from boothsync.api.edit_service import EditService
from boothsync.api.services import ApiError, Services, _sync_stamp
from boothsync.jobs.queue import JobCancelled
from boothsync.media.ffmpeg import FFmpegError
from boothsync.project.models import SYNC_VERSION, Project, Recording, SyncResult
from boothsync.project.sync_state import current_result, master_stamp
from boothsync.sync.audio import cancel_with
from boothsync.sync.closer import line_up_closer
from boothsync.sync.service import SYNC_SR, _load_master, clear_master_cache, default_project_fps, load_recording

log = logging.getLogger(__name__)

WAIT_S = 5.0  # after the project was read: opening it comes first
STAND_BACK = ("sync", "place", "import", "render")


def due(project: Project) -> list[Recording]:
    """The recordings an older sync placed on its own that can be lined up again now (their files are there)."""
    if project.master_audio is None or project.master_offline:
        return []
    out = []
    for cam in project.cameras:
        # an accepted overlap is known by its length: moving either side would ask about it again
        if any(r.id in project.sync and project.sync[r.id].accepted_overlaps for r in cam.recordings):
            continue
        for rec in cam.recordings:
            res = project.sync.get(rec.id)
            if (res is not None and rec.angle_of is None and res.sync_version < SYNC_VERSION and res.status in ("ok", "needs_review")
                    and res.decision_rev == 0 and res.nudge_s == 0 and any(w.inlier for w in res.windows)
                    and current_result(project, rec.id) is res
                    and rec.media and all(m.has_audio for m in rec.media) and not rec.offline):
                out.append(rec)
    return out


class Tightener:
    def __init__(self, svc: Services, edit: EditService, exports, wait: float = WAIT_S):
        self.svc, self.edit, self.exports, self.wait = svc, edit, exports, wait
        self._guard = threading.Lock()
        self._one = threading.Lock()  # one project at a time
        self._pending: dict[str, threading.Timer] = {}
        self._failed: set[tuple] = set()  # (project, recording, its result): not tried again until the app restarts
        self._stopped = threading.Event()

    def look(self, project: Project) -> None:
        """Called whenever the project is read: starts the work once, when there is any. Never blocks."""
        if not self._due(project) or self._busy(project.id):
            return
        with self._guard:
            if self._stopped.is_set() or project.id in self._pending:
                return
            timer = threading.Timer(self.wait, self._fire, (project.id,))
            timer.daemon = True
            self._pending[project.id] = timer
            timer.start()

    def pending(self, project_id: str) -> bool:
        with self._guard:
            return project_id in self._pending

    def stop(self) -> None:
        self._stopped.set()
        with self._guard:
            for t in self._pending.values():
                t.cancel()
            self._pending.clear()

    def _due(self, project: Project) -> list[Recording]:
        return [r for r in due(project) if (project.id, r.id, _sync_stamp(project.sync[r.id])) not in self._failed]

    def _busy(self, project_id: str) -> bool:
        return (any(j.project_id == project_id and j.kind in STAND_BACK for j in self.svc.jobs.active())
                or any(e.project_id == project_id for e in self.exports.active()))

    def _fire(self, project_id: str) -> None:
        try:
            with self._one:
                self.run(project_id)
        except JobCancelled:
            pass  # closing, or the project is busy: the next read of it asks again
        except (ApiError, KeyError, OSError, ValueError):
            log.info("could not line up %s again", project_id, exc_info=True)  # removed, or its drive went away
        except Exception:  # noqa: BLE001 - an extra: never more than a line in the log
            log.exception("lining up %s again failed", project_id)
        finally:
            with self._guard:
                self._pending.pop(project_id, None)

    def _check(self, project_id: str) -> None:
        if self._stopped.is_set() or self._busy(project_id):
            raise JobCancelled()

    def run(self, project_id: str) -> list[str]:
        """Line up what is due; the ids of the recordings that moved."""
        project = self.svc.load(project_id)
        recs = self._due(project)
        if not recs or project.master_audio is None:
            return []
        stamp = master_stamp(project.master_audio)
        fps = (project.settings.fps or default_project_fps(project)).value
        check = lambda *_a: self._check(project_id)  # noqa: E731
        found: dict[str, tuple[tuple | None, SyncResult]] = {}
        check()
        try:
            with cancel_with(check):
                master = _load_master(Path(project.master_audio.path), SYNC_SR)
                for rec in recs:
                    res = project.sync[rec.id]
                    try:
                        found[rec.id] = (_sync_stamp(res), line_up_closer(master, load_recording(rec), SYNC_SR, res, fps, check))
                    except (FFmpegError, OSError):  # unplugged, or its sound can't be read: it stays as it is
                        log.info("could not read %s to line it up again", rec.id, exc_info=True)
                        if all(Path(f).exists() for f in rec.files):
                            self._failed.add((project_id, rec.id, _sync_stamp(res)))
                del master
        finally:
            if not self.svc.jobs.any_live(("sync", "place")):
                clear_master_cache()
        if not found:
            return []
        moved: list[str] = []

        def store(p: Project) -> None:
            if p.master_audio is None or master_stamp(p.master_audio) != stamp:
                return  # other music since: a sync of its own is on the way
            still = {r.id for r in due(p)}
            for rid, (before, res) in found.items():
                if rid in still and _sync_stamp(p.sync[rid]) == before:  # else the user, or a sync, got there first
                    if res.offset_s != p.sync[rid].offset_s:
                        moved.append(rid)
                    p.sync[rid] = p.sync[rid].model_copy(update={
                        "offset_s": res.offset_s, "drift_ppm": res.drift_ppm, "windows": res.windows,
                        "sync_version": res.sync_version, "reasons": res.reasons if rid in moved else p.sync[rid].reasons})

        check()
        self.edit.keep_cuts(project_id, lambda: self.svc.mutate(project_id, store))
        log.info("lined up %d of %d recordings of %s closer", len(moved), len(found), project_id)
        return moved
