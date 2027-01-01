"""Shared engine services behind the REST routes: project mutation and the import pipeline.

Pipeline (never blocks a worker on child jobs; follow-up work is chained with
``JobQueue.on_done`` callbacks):

    import job (collect -> probe -> group -> save -> project_changed)
      -> one sync job per new recording, at once, when master audio is set
           -> when every sync job of that batch for a camera is terminal
           -> one place job for the camera (same-camera clock placement + review)
      -> one proxy job per new recording, beside them

Sync reads only the original files' audio, so it never waits for a proxy: sync and place jobs run
on the queue's "sync" lane and imports on its "import" lane, where the proxy encodes (the default
lane, minutes each) cannot hold them up. A second camera's files are read while the first
camera's proxies encode, and sync results arrive while proxies are still being made.

Setting the master audio, re-syncing all and re-syncing one recording queue sync jobs the
same way, each followed by its camera's place job. The decoded master is kept between those
jobs and released once none is left (`_release_master_when_idle`).

Setting / replacing the master also queues one "analyze" job (music analysis, see
boothsync.analysis.pipeline) unless the stored analysis is already of this master. It needs only
the master, so it runs beside the import / proxy / sync pipeline, on the queue's own
"analysis" lane: it never takes a sync or proxy worker and never waits on another job.
"""

from __future__ import annotations

import errno
import itertools
import logging
import math
import re
import threading
import uuid
from collections.abc import Collection, Sequence
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from typing import Any, Callable, TypeVar

from fastapi import Request

from boothsync.paths import env
from boothsync.aim import follows, found_for
from boothsync.analysis import pipeline as analysis_pipeline
from boothsync.analysis.effective import EffectiveAnalysis, InvalidOp, apply_ops, effective_analysis
from boothsync.analysis.stems import delete_stems, stems_dir
from boothsync.analysis.store import (
    ANALYSIS_VERSION, AnalysisStamp, StoredAnalysis, _mtime_ns as _mtime_now, analysis_path, is_current, load_analysis,
    save_analysis, stamp_for,
)
from boothsync import angles, colour_samples
from boothsync import home as home_mod
from boothsync import trackfiles
from boothsync.music_settings import load_settings
from boothsync.analysis import learning
from boothsync.analysis import stems as stems_mod
from boothsync.camera_colour import asked, files_here, marked, preview_lut, preview_usable
from boothsync.clips_framing import NOT_THE_DJ, default_framing
from boothsync.edit import people as people_mod
from boothsync.edit import store as edit_store
from boothsync.edit import video as video_mod
from boothsync.edit.models import Shot
from boothsync.jobs.failure import ErrorCode, JobError
from boothsync.jobs.queue import Job, JobCancelled, JobQueue, ProgressFn, cancel_check
from boothsync.media.color import read_colour
from boothsync.media.cut_off import can_decode, picture_ends_early, picture_until
from boothsync.media.gopro import collect_media_files, group_recordings, left_out
from boothsync.media.probe import CantUse, probe_file
from boothsync.media.proxy import make_proxy
from boothsync.media import insv
from boothsync.media.sphere import as_flat, as_sphere, can_be_sphere, files_of, is_sphere, view_of
from boothsync.media import waveform
from boothsync.project.models import AnalysisOverrides, Camera, ColorProfile, Framing, MediaInfo, PreAccept, Project, Recording, SyncResult, View
from boothsync.api.removed import Removed, put_back, take_out
from boothsync.project.store import NotANumberError, NotFound, ProjectStore, RegistryUnreadableError
from boothsync.project.sync_state import current_result, current_sync, master_stamp
from boothsync.sphere_follow import AREAS, region, region_id
from boothsync.set_clock import within_set
from boothsync.sync.audio import cancel_with, load_audio
from boothsync.sync.clock_place import place_camera
from boothsync.sync.review import review_camera
from boothsync.room import find_room, heard_key, make_room_audio, sound_rows, use_heard
from boothsync.sync.service import SYNC_SR, _load_master, clear_master_cache, default_project_fps, sync_recording
from boothsync.sync.take import sync_take
from boothsync.tracklist import merge_found

T = TypeVar("T")


def _sync_stamp(res: SyncResult | None) -> tuple | None:
    """What a sync job must find unchanged to be allowed to store its result."""
    if res is None:
        return None
    # Never status/reasons: review-driven changes must not invalidate in-flight jobs.
    return (res.offset_s, res.nudge_s, res.decision_rev, res.master_path, res.master_mtime_ns)


log = logging.getLogger(__name__)


def _still_needs(rec: Recording) -> dict:
    """{lut} for a look at a recording's proxy whose picture is as filmed, {view} for an angle of a 360 one; {} for a flat one in normal colour."""
    lut, view = preview_lut(rec), view_of(rec)
    return {**({"lut": lut} if lut is not None else {}), **({"view": view} if view is not None else {})}


def _proxy_unchanged(proxy: Path, before: int) -> bool:
    """False only when the proxy is gone or its mtime differs from `before`; any other
    stat error leaves it True, so the caller's real error is not mistaken for staleness."""
    try:
        return proxy.stat().st_mtime_ns == before
    except FileNotFoundError:
        return False
    except OSError:
        return True


class ApiError(Exception):
    """Carries an HTTP status and a JSON body, rendered by the app's exception handler."""

    def __init__(self, status: int, body: dict):
        super().__init__(body.get("error", ""))
        self.status = status
        self.body = body

    @property
    def job_error_code(self) -> ErrorCode | None:
        """When a job fails with one of these (boothsync.jobs.failure): its `detail` is written for the user."""
        code = self.body.get("error")
        if code == "project_offline":
            return "file_missing"
        if code in ("disk_full", "no_access"):
            return code
        return "said" if self.body.get("detail") else None

    @property
    def job_error_text(self) -> str:
        return str(self.body.get("detail") or self.body.get("error", ""))


def require_path(raw: str) -> Path:
    p = Path(raw).expanduser()
    if not p.exists():
        raise ApiError(400, {"error": "not_found", "path": raw})
    return p


def find_camera(project: Project, cam_id: str) -> Camera:
    for cam in project.cameras:
        if cam.id == cam_id:
            return cam
    raise NotFound(f"unknown camera: {cam_id}")


TRACK_S = 240.0  # a track file's usual length, for the time finding it takes
ROOM_WEIGHT = 0.02  # a room sound's preview has no picture to read: seconds, however long it is


def find_recording(project: Project, rec_id: str) -> Recording:
    """A camera's recording or a room sound's."""
    for cam in sound_rows(project):
        for rec in cam.recordings:
            if rec.id == rec_id:
                return rec
    raise NotFound(f"unknown recording: {rec_id}")


@dataclass
class _Import:
    """What an import added, for its undo (Services.undo_import)."""

    project_id: str
    recs: list[str] = field(default_factory=list)
    undone: bool = False


def _same_colour(p: Project, src: str, dst: str) -> None:
    """Give camera `dst` the color of `src`, in place; one it has already stays."""
    for kept in (p.grade.cameras, p.grade.looks, *(x.cameras for x in p.grade.lights)):
        if src in kept and dst not in kept:
            kept[dst] = kept[src].model_copy(deep=True)
            if kept is p.grade.cameras and p.grade.auto and src in p.grade.auto.cameras:  # and Auto grade knows its own settings there
                p.grade.auto.cameras[dst] = p.grade.auto.cameras[src].model_copy(deep=True)
    if src in p.grade.unlit:
        p.grade.unlit = sorted({*p.grade.unlit, dst})


def review_camera_of(p: Project, rec_id: str) -> None:
    """Re-run same-camera review for the camera (or room sound) holding `rec_id` (in place, on `p`)."""
    for cam in sound_rows(p):
        if any(r.id == rec_id for r in cam.recordings):
            cur = current_sync(p)
            for rid, res in review_camera(cam, cur).items():
                if res != cur[rid]:
                    p.sync[rid] = res


def project_view(project: Project) -> Project:
    """The project as served: settings.fps is filled with the derived default when unset
    (the derived value is never persisted), and sync results computed against another
    master read as pending."""
    update: dict = {"sync": current_sync(project)}
    if project.settings.fps is None:
        update["settings"] = project.settings.model_copy(update={"fps": default_project_fps(project)})
    return project.model_copy(update=update)


def _stamp_key(stamp: AnalysisStamp) -> tuple:
    return (stamp.master_path, stamp.master_mtime_ns, stamp.analysis_version)


def _offline(project_id: str) -> ApiError:
    return ApiError(404, {"error": "project_offline", "project_id": project_id})


def still_there(project: Project, rec_id: str) -> Recording:
    """A job's own recording. Taken out while the job waited (an import undone as it ended): there is nothing left
    to do, and nothing that failed."""
    try:
        return find_recording(project, rec_id)
    except NotFound:
        raise JobCancelled() from None


def new_here(rec: Recording, known: dict[str, Recording]) -> bool:
    """Whether a recording just read isn't one the project has (`known`, by id). An id comes from where the file is, so
    another file where a since moved one was (boothsync.locate) would get that one's: it is given its own."""
    has = known.get(rec.id)
    if has is None:
        return True
    if {Path(f).resolve() for r in (has, *has.tracks) for f in r.files} & {Path(f).resolve() for f in rec.files}:
        return False
    rec.id = uuid.uuid4().hex[:12]
    return True


def disk_refusal(exc: OSError) -> tuple[int, str] | None:
    """(status, code) for a disk that is there and says no: full, read-only, or not BoothSync's to use."""
    if exc.errno in (errno.ENOSPC, errno.EDQUOT):
        return 507, "disk_full"
    if exc.errno == errno.EROFS:
        return 403, "read_only"
    if exc.errno in (errno.EACCES, errno.EPERM):
        return 403, "no_access"
    return None


_DISK_SAID = {
    "disk_full": "The disk this project is on is full. Free some space, then try again.",
    "read_only": "The disk this project is on is read-only, so nothing can be saved there.",
    "no_access": "BoothSync isn't allowed to use this project's folder. Check its permissions in Finder, then try again.",
}


def _unreadable(project_id: str, exc: ValueError) -> ApiError:
    """A project.json that is damaged, or was written by a newer BoothSync: 409, with why."""
    if exc.__cause__ is not None:
        log.warning("project %s can't be read", project_id, exc_info=exc.__cause__)
    return ApiError(409, {"error": "project_unreadable", "project_id": project_id,
                          "detail": f"This project's file can't be read: {exc}"})


def rate_lines(p: Project) -> None:
    """Each recording's frame-rate line (boothsync.edit.guard.rate_warning) against the project's rate as it
    is now: a camera whose rate is neither the set's nor a clean multiple of it says so."""
    from boothsync.edit.guard import RATE_PREFIX, rate_warning
    from boothsync.sync.service import default_project_fps

    pfps = p.settings.fps or default_project_fps(p)
    for c in p.cameras:
        for r in c.recordings:
            line = rate_warning(r, pfps)
            r.warnings = [w for w in r.warnings if not w.startswith(RATE_PREFIX)] + ([line] if line else [])


NOT_ADDED = "Not added: "  # how a camera's line about files left out of an import starts


def _not_added(why: list[str]) -> str:
    """One line for the files an import couldn't take: the first by name, the rest by number."""
    more = len(why) - 1
    return NOT_ADDED + why[0] + (f" And {more} more file{'' if more == 1 else 's'}." if more else "")


def _clock(s: float) -> str:
    return f"{int(s // 3600)}:{int(s % 3600 // 60):02d}:{int(s % 60):02d}" if s >= 3600 else f"{int(s // 60)}:{int(s % 60):02d}"


def _one_size(new: dict[Path, MediaInfo], had: list[MediaInfo]) -> dict[Path, MediaInfo]:
    """A 360 camera's files one after another are read with lenses of one size: each is measured by itself (media/seam.py), and one
    that says nothing would show the same place a little elsewhere. The project's files say it, else the middle one of these."""
    def of(m: MediaInfo) -> tuple | None:
        return (insv.serial_of(Path(m.path)), m.lenses.side, m.lenses.kind) if m.lenses is not None else None

    known: dict[tuple, list[tuple[float, float]]] = {}
    for m in had:
        if (who := of(m)) is not None and who[0]:
            known.setdefault(who, [(p.fx, p.fy) for p in m.lenses.pair])
    mine: dict[tuple, list[MediaInfo]] = {}
    for m in new.values():
        if (who := of(m)) is not None and who[0]:
            mine.setdefault(who, []).append(m)
    for who, files in mine.items():
        sizes = sorted(([(p.fx, p.fy) for p in m.lenses.pair] for m in files), key=lambda x: x[0])
        known.setdefault(who, sizes[len(sizes) // 2])
    out = {}
    for f, m in new.items():
        if (who := of(m)) in known:
            pair = [p.model_copy(update={"fx": fx, "fy": fy}) for p, (fx, fy) in zip(m.lenses.pair, known[who])]
            m = m.model_copy(update={"lenses": m.lenses.model_copy(update={"pair": pair})})
        out[f] = m
    return out


class Services:
    def __init__(self, store: ProjectStore, jobs: JobQueue):
        self.store = store
        self.jobs = jobs
        self._locks: dict[str, threading.Lock] = {}
        self._locks_guard = threading.Lock()
        self._specs: dict[str, dict] = {}
        self._specs_guard = threading.Lock()
        self._proxy_submit = threading.Lock()
        self._previews_checked: set[str] = set()  # projects whose previews from before were looked at (refresh_previews)
        # Its own lock: cancelling a queued proxy under _proxy_submit runs that job's
        # done-callbacks inline, and that chain can reach submit_place on the same thread.
        self._place_submit = threading.Lock()
        self._sync_submit = threading.Lock()
        self._video_submit = threading.Lock()  # scan + submit of video jobs (one live per recording)
        self._people_submit = threading.Lock()  # scan + submit of people jobs (one live per recording)
        # Scan + submit of analyze jobs, and the stems delete that must not race one.
        self._analyze_submit = threading.RLock()
        self._analysed: dict[str, tuple] = {}  # project -> stamp key its newest analyze job targets
        self._analysis_cache: dict[str, tuple] = {}  # project -> (file key, StoredAnalysis | None)
        self._cache_guard = threading.Lock()
        self._rekordbox_read: set[str] = set()  # projects whose tracks were looked up in rekordbox (_read_rekordbox)
        self._effective_cache: dict[str, tuple] = {}  # project -> (stored, inputs key, EffectiveAnalysis)
        self._analysis_reading: dict[str, threading.Lock] = {}  # held while a stored analysis is being read
        self._effective_making: dict[str, threading.Lock] = {}  # held while one is being worked out
        # (project, rec) -> ((people file mtime, proxy path, proxy mtime), current?): status reads parse once
        self._people_cache: dict[tuple[str, str], tuple[tuple, bool]] = {}
        self._imports: dict[str, _Import] = {}  # by job id, for as long as the engine runs
        self._people_refreshed: set[str] = set()  # projects whose older people were looked at (refresh_people)
        self._home_cache: dict[str, tuple[tuple, dict]] = {}  # project -> (files' mtimes, home overview)
        # learns from the drop answers again, in the background, when they change (boothsync.analysis.learning)
        self.learner = learning.AutoLearner(store)

    def forget_project(self, project_id: str) -> None:
        """Drop everything kept in memory for a project taken off the list (DELETE /api/projects/{id}):
        its read caches (analysis, effective analysis, people, home overview), its analyse stamp and its
        lock. Opening its folder again starts it fresh."""
        with self._cache_guard:
            self._analysis_cache.pop(project_id, None)
            self._effective_cache.pop(project_id, None)
            self._home_cache.pop(project_id, None)
            for key in [k for k in self._people_cache if k[0] == project_id]:
                del self._people_cache[key]
            self._people_refreshed.discard(project_id)
        with self._analyze_submit:
            self._analysed.pop(project_id, None)
        # its lock stays: a job of the project may still hold it, and a second one would let two changes in at once

    # -- project access ----------------------------------------------------
    def no_analysis(self, project: Project, then: str = ", then try again") -> ApiError:
        """Why there is no music analysis: nothing to analyze yet, it failed, or it isn't ready."""
        if project.master_audio is None:
            said = "Add the music first."
        else:
            last = next((j for j in reversed(self.jobs.list(project.id)) if j.kind == "analyze"), None)
            said = (f"The music analysis failed. Run it again{then}." if last is not None and last.status == "failed"
                    else f"Wait for the music analysis to finish{then}.")
        return ApiError(409, {"error": "no_analysis", "detail": said})

    def _lock(self, project_id: str) -> threading.Lock:
        with self._locks_guard:
            return self._locks.setdefault(project_id, threading.Lock())

    def load(self, project_id: str) -> Project:
        try:
            return self.store.load(project_id)
        except KeyError:
            raise
        except OSError as exc:
            raise self.no_disk(project_id, exc) from None
        except RegistryUnreadableError:
            raise
        except ValueError as exc:
            raise _unreadable(project_id, exc) from None

    def no_disk(self, project_id: str, exc: OSError, saving: bool = False) -> ApiError:
        """What to say when the project's file couldn't be read or written. A folder that isn't there is a drive that
        is away, whatever the error was: macOS answers "permission denied" for one on a drive that was unplugged."""
        try:
            there = self.store.project_dir(project_id).is_dir()
        except (KeyError, OSError, ValueError):
            there = False
        if not there:
            return _offline(project_id)
        if (no := disk_refusal(exc)) is not None:
            return ApiError(no[0], {"error": no[1], "project_id": project_id, "detail": _DISK_SAID[no[1]]})
        if not saving:
            return _offline(project_id)
        log.warning("project %s could not be saved", project_id, exc_info=exc)
        return ApiError(500, {"error": "not_saved", "project_id": project_id, "detail": "The project couldn't be saved. Try again."})

    def mutate(self, project_id: str, fn: Callable[[Project], T]) -> T:
        """Load-modify-save under the project's lock, then announce project_changed.
        An unreachable project folder (drive unplugged) is 404 project_offline; a disk that is full or
        read-only, or a folder BoothSync may not use, is said as that (no_disk)."""
        with self._lock(project_id):
            try:
                project = self.store.load(project_id)
            except OSError as exc:
                raise self.no_disk(project_id, exc) from None
            except RegistryUnreadableError:
                raise
            except ValueError as exc:
                raise _unreadable(project_id, exc) from None
            result = fn(project)
            angles.settle(project)
            try:
                self.store.save(project)
            except OSError as exc:
                raise self.no_disk(project_id, exc, saving=True) from None
            except NotANumberError as exc:
                log.warning("project %s was not saved: %s", project_id, exc)
                raise ApiError(422, {"error": "not_a_number", "project_id": project_id,
                                     "detail": "One of the numbers isn't a real number, so nothing was saved."}) from None
        self.jobs.publish_project_changed(project_id)
        return result

    # -- job submission ------------------------------------------------------
    # Retryable work is described by a small spec ({"kind", "project_id", "rec_id"}) kept here,
    # never on the Job model; retry rebuilds the work through the same submit_* function.
    def _lead_or_self(self, project_id: str, rec_id: str) -> str:
        try:
            return angles.lead_recording(self.store.load(project_id), rec_id)
        except (KeyError, OSError, ValueError):
            return rec_id  # said by whoever needs the project

    def _register(self, job: Job, spec: dict) -> Job:
        with self._specs_guard:
            self._specs[job.id] = spec
        return job

    def _length(self, project_id: str, rec_id: str) -> float | None:
        """How many seconds a recording is, for the time a job on it takes; None when it can't be read."""
        try:
            return find_recording(self.store.load(project_id), rec_id).duration_s
        except (KeyError, OSError, ValueError):
            return None

    def _picture_weight(self, project_id: str, rec_id: str) -> float:
        """How long a second of this recording takes to make a preview of, against one of 4K at 30 frames:
        reading the pictures is nearly all of it, so it goes by their size and number. 1.0 when unknown."""
        try:
            media = find_recording(self.store.load(project_id), rec_id).media
        except (KeyError, OSError, ValueError):
            return 1.0
        if not media or not media[0].width or not media[0].height:
            return 1.0
        m = media[0]
        fps = m.fps.num / m.fps.den if m.fps and m.fps.num > 0 and m.fps.den > 0 else 30.0
        w, h = m.sphere or (m.width, m.height)
        return w * h * fps / (3840 * 2160 * 30)

    def submit_proxy(self, project_id: str, rec_id: str, same_picture: bool = False) -> Job:
        """The recording's preview: a small picture file, or for room sound its sound ready to play.
        `same_picture`: only its colour changes, so what was found in the old one (people, the footage check)
        still holds and is kept. Looking again finds a hair more or less, and that moved the user's cuts.
        The angles of a 360 recording share one: it is made for the first, and each is then looked at by itself."""
        project_dir = self.store.project_dir(project_id)
        rec_id = self._lead_or_self(project_id, rec_id)

        def room_sound(rec: Recording, progress: ProgressFn) -> None:
            from boothsync.media.audio_health import CLIP_PREFIX, SILENT_PREFIX, health_warnings, measure_recording

            path, gain = make_room_audio(rec, project_dir, progress)
            said = health_warnings(measure_recording([str(path)], [True]), room=True)

            def put(p: Project) -> None:
                r = next((r for room in p.room_sounds for r in room.recordings if r.id == rec_id), None)
                if r is None or heard_key(r) != heard_key(rec):
                    return  # removed, or other channels or tracks picked meanwhile: a newer job makes those
                r.proxy_path, r.audio_gain_db = str(path), gain
                r.warnings = [w for w in r.warnings if not w.startswith((CLIP_PREFIX, SILENT_PREFIX))] + said

            self.mutate(project_id, put)

        def run(progress: ProgressFn) -> None:
            project = self.store.load(project_id)
            rec = still_there(project, rec_id)
            if self._is_room(project, rec_id):
                return room_sound(rec, progress)
            old = Path(rec.proxy_path) if same_picture and rec.proxy_path else None
            found: list[tuple[str, View | None, Any, Callable]] = []
            for rid in angles.all_angles(project, rec_id) if old else ():
                video = video_mod.load_video(project_dir, rid, old)
                if video is not None:
                    video = video.model_copy(update={"picture_ns": video.picture})
                view = view_of(find_recording(project, rid))
                found += [(rid, view, video, video_mod.save_video), (rid, view, people_mod.load_people(project_dir, rid, old), people_mod.save_people)]
            names = [region_id(rec_id, a) for a in AREAS] if old and is_sphere(rec) else []
            around = [pa for n in names if (pa := people_mod.load_people(project_dir, n, old)) is not None]
            path = make_proxy(rec, project_dir, progress)

            def set_proxy(p: Project) -> None:
                now = {r.id: r for cam in p.cameras for r in cam.recordings}
                for rid, view, analysis, save in found:  # not of one aimed elsewhere, or taken out, meanwhile
                    if analysis is not None and rid in now and view_of(now[rid]) == view:
                        save(project_dir, analysis.model_copy(update={"proxy_mtime_ns": path.stat().st_mtime_ns}))
                for pa in around if rec_id in now else ():
                    people_mod.save_people(project_dir, pa.model_copy(update={"proxy_mtime_ns": path.stat().st_mtime_ns}))
                for cam in p.cameras:
                    for r in cam.recordings:
                        if r.id == rec_id:
                            r.proxy_path = str(path)

            self.mutate(project_id, set_proxy)

        with self._proxy_submit:  # scan + submit are atomic: one live proxy job per recording
            for old in self.jobs.list(project_id):
                if old.kind == "proxy" and old.target == rec_id and old.status in ("queued", "running"):
                    self.jobs.cancel(old.id)
            try:
                room = self._is_room(self.store.load(project_id), rec_id)
            except (KeyError, OSError, ValueError):
                room = False
            # its looks (_video_after_proxy): a preview remade for its colour keeps them
            then = [] if room or same_picture else ["video", *self._people_follow()]
            # room sound is a few seconds of work: it never waits behind the cameras' long previews
            job = self.jobs.submit("proxy", project_id, rec_id, run, work_s=self._length(project_id, rec_id),
                                   weight=ROOM_WEIGHT if room else self._picture_weight(project_id, rec_id),
                                   then=then, lane="sync" if room else "default", retryable=True)
        self.jobs.on_done(job.id, self._video_after_proxy(project_id, rec_id))
        return self._register(job, {"kind": "proxy", "project_id": project_id, "rec_id": rec_id, "same_picture": same_picture})

    # -- footage check (video analysis of a proxy) ------------------------------------------
    @staticmethod
    def _is_room(project: Project, rec_id: str) -> bool:
        return any(r.id == rec_id for room in project.room_sounds for r in room.recordings)

    @staticmethod
    def _people_follow() -> list[str]:
        """What follows a new preview's footage check: finding people, unless BOOTHSYNC_AUTO_PEOPLE=0."""
        return [] if env("AUTO_PEOPLE", "1") == "0" else ["people"]

    def _video_after_proxy(self, project_id: str, rec_id: str) -> Callable[[Job], None]:
        def cb(job: Job) -> None:
            try:
                project = self.store.load(project_id)
            except (KeyError, OSError, ValueError):
                return
            if job.status == "done" and not self._is_room(project, rec_id):
                for rid in angles.all_angles(project, rec_id):
                    self._look_through(project_id, rid)
                self.find_djs(project_id, self._aimed(project_id), angles.all_angles(project, rec_id))

        return cb

    def _look_through(self, project_id: str, rec_id: str, again: bool = False) -> None:
        """The footage check, then finding people, last in line (boothsync.edit.people), so Follow the DJ, the drop
        opener and Motion's aim at the DJ are ready without asking. `again`: its picture is a new one, so having failed before says nothing."""
        video = self._video_if_needed_rec(project_id, rec_id, then=self._people_follow())
        if video is not None:
            self.jobs.on_done(video.id, lambda _j: self._people_if_needed_rec(project_id, rec_id, again))
        else:
            self._people_if_needed_rec(project_id, rec_id, again)

    def _aimed(self, project_id: str) -> list[Shot]:
        """The cuts, of the set and its clips, that look their own way."""
        project_dir, out = self.store.project_dir(project_id), []
        for clip in (None, *(c.id for c in self.load(project_id).clips)):
            edit, _ = edit_store.read_edit(project_dir, clip)
            out += [s for s in (edit.shots if edit is not None else ()) if s.aim is not None]
        return out

    # -- angles of a 360 camera (boothsync.angles) ----------------------------------------------
    def lead(self, project_id: str, rec_id: str) -> str:
        """The recording whose files, preview and sync `rec_id` uses: itself, but for another angle's."""
        return angles.lead_recording(self.load(project_id), rec_id)

    def add_angle(self, project_id: str, cam_id: str, label: str | None = None, view: View | None = None) -> Camera:
        def add(p: Project) -> Camera:
            cam = find_camera(p, cam_id)
            if not angles.is_360(cam):
                raise ApiError(409, {"error": "not_360", "detail": "Only a 360 camera has angles."})
            group = angles.family(p, cam)
            if len(group) >= angles.MOST:
                raise ApiError(409, {"error": "too_many_angles", "detail": f"A 360 camera can have {angles.MOST} angles."})
            new = angles.add_angle(p, cam, label or angles.next_name(p, group[0]), view or angles.next_view(group))
            _same_colour(p, group[0].id, new.id)
            return new.model_copy(deep=True)

        new = self.mutate(project_id, add)
        for r in new.recordings:
            self._look_through(project_id, r.id)
        return new

    def aim(self, project_id: str, cam_id: str, view: View, follow: bool | None = None) -> Camera:
        """Point an angle somewhere else, and say whether it turns with the DJ (None: as it did). What was found in its old picture goes, and it is looked through again."""
        project_dir = self.store.project_dir(project_id)

        def apply(p: Project) -> tuple[Camera, list[str]]:
            cam = find_camera(p, cam_id)
            if not angles.is_360(cam):
                raise ApiError(409, {"error": "not_360", "detail": "Only a 360 camera can be aimed."})
            moved = angles.set_view(cam, view)
            cam.follow = cam.follow if follow is None else follow
            if moved:
                colour_samples.forget(project_dir, cam.id)
            self._keep_cuts(p, project_dir, [r for r in cam.recordings if r.id in moved])
            self._forget_seen(project_dir, moved)
            return cam.model_copy(deep=True), moved

        cam, moved = self.mutate(project_id, apply)
        self._look_again(project_id, moved)
        if cam.follow:
            self.find_djs(project_id, rec_ids=[r.id for r in cam.recordings])
        return cam

    @staticmethod
    def _keep_cuts(p: Project, project_dir: Path, recs: list[Recording]) -> None:
        """Before what was found in an angle's old picture goes: to an edit that is there, it stays the picture it was made with."""
        there = any(edit_store.read_edit(project_dir, c)[0] is not None for c in (None, *(x.id for x in p.clips)))
        for r in recs:
            if not there:
                r.picture_was = r.people_was = None
            elif r.proxy_path:
                video, people = video_mod.load_video(project_dir, r.id, Path(r.proxy_path)), people_mod.load_people(project_dir, r.id, Path(r.proxy_path))
                if r.picture_was is None:
                    r.picture_was = video.picture if video is not None else 0
                if r.people_was is None:
                    r.people_was = people_mod.people_print(people) if people is not None else ""

    @staticmethod
    def _forget_seen(project_dir: Path, rec_ids: list[str]) -> None:
        for rid in rec_ids:
            video_mod.video_path(project_dir, rid).unlink(missing_ok=True)
            people_mod.people_path(project_dir, rid).unlink(missing_ok=True)

    def _look_again(self, project_id: str, rec_ids: list[str]) -> None:
        """Look through recordings whose picture is another view now."""
        for job in self.jobs.list(project_id):
            if job.kind in ("video", "people") and job.target in rec_ids and job.status in ("queued", "running"):
                self.jobs.cancel(job.id)
        for rid in rec_ids:
            self._look_through(project_id, rid, again=True)

    def set_360(self, project_id: str, cam_id: str, on: bool) -> Camera:
        """Take a camera's 2:1 files as 360, or as ordinary pictures, whatever BoothSync made of them. Its previews are made again."""

        def apply(p: Project) -> tuple[Camera, list[str]]:
            cam = angles.family(p, find_camera(p, cam_id))[0]
            if not on and any(c.angle_of == cam.id for c in p.cameras):
                raise ApiError(409, {"error": "has_angles", "detail": "Remove its other angles first."})
            if not on and any(m.lenses for r in cam.recordings for m in r.media):
                raise ApiError(409, {"error": "always_360", "detail": "These files are a 360 camera's own: they are never ordinary pictures."})
            changed = []
            for r in cam.recordings:
                if r.media and all(can_be_sphere(m) for m in r.media) and is_sphere(r) != on:
                    r.media = [as_sphere(m) if on else as_flat(m) for m in r.media]
                    r.proxy_path = None  # where it looked stays with the camera, for when it is 360 again
                    changed.append(r.id)
            if on and not angles.is_360(cam):
                raise ApiError(409, {"error": "not_2_1", "detail": "A 360 picture is twice as wide as it is high. This one isn't."})
            return cam.model_copy(deep=True), changed

        cam, changed = self.mutate(project_id, apply)
        for rid in changed:
            self.submit_proxy(project_id, rid)
        return cam

    def _people_if_needed_rec(self, project_id: str, rec_id: str, again: bool = False) -> Job | None:
        """Queue finding people for a recording with a proxy file and no current boxes, unless a job for
        it is live or has failed (Follow the DJ can still ask again). Off with BOOTHSYNC_AUTO_PEOPLE=0."""
        if env("AUTO_PEOPLE", "1") == "0":
            return None
        try:
            rec = find_recording(self.store.load(project_id), rec_id)
        except (KeyError, OSError, ValueError):
            return None
        if not self.has_proxy_file(rec) or self._people_current(project_id, rec):
            return None
        with self._people_submit:
            if self.jobs.working_on(project_id, "people", rec_id) or not again and any(
                    j.kind == "people" and j.target == rec_id and j.status == "failed" for j in self.jobs.list(project_id)):
                return None
        return self.submit_people(project_id, rec_id)

    def refresh_people(self, project: Project) -> None:
        """People found by an older BoothSync carry no body poses, or weren't traced through the moments nothing was
        found of the DJ: Follow the DJ uses both to hold them through a lean or a bend. Once per project and run of
        the engine, in the background, such a recording is looked through again (only the trace, when that is all it lacks); the boxes it has stay in use until the new ones are
        saved (the save replaces the file in one step). Off with BOOTHSYNC_AUTO_PEOPLE=0."""
        if env("AUTO_PEOPLE", "1") == "0":
            return
        with self._cache_guard:
            if project.id in self._people_refreshed:
                return
            self._people_refreshed.add(project.id)
        recs = [r for c in project.cameras for r in c.recordings if self.has_proxy_file(r)]
        if not recs:
            return
        project_id, project_dir = project.id, self.store.project_dir(project.id)

        def look() -> None:
            for rec in recs:
                try:
                    pa = people_mod.load_people(project_dir, rec.id, Path(rec.proxy_path or ""))
                    if pa is None or pa.poses is not None and pa.traced:
                        continue  # none yet (found when asked for), or already with all of it
                    with self._people_submit:
                        if any(j.kind == "people" and j.target == rec.id and j.status in ("queued", "running", "failed")
                               for j in self.jobs.list(project_id)):
                            continue
                    self.submit_people(project_id, rec.id)
                except Exception:
                    log.info("could not refresh the people of %s", rec.id, exc_info=True)

        threading.Thread(target=look, name="people-refresh", daemon=True).start()

    def submit_video(self, project_id: str, rec_id: str, then: list[str] | None = None) -> Job:
        project_dir = self.store.project_dir(project_id)

        def run(progress: ProgressFn) -> None:
            rec = still_there(self.store.load(project_id), rec_id)
            if not rec.proxy_path:
                raise JobError("no_preview", "no proxy to check")
            proxy = Path(rec.proxy_path)
            for _attempt in range(3):
                try:
                    before = proxy.stat().st_mtime_ns
                except FileNotFoundError:
                    return  # gone (mid-replacement by a proxy job, which chains a fresh check)
                try:
                    result = video_mod.analyze_video(proxy, rec_id, progress, **_still_needs(rec))
                except JobCancelled:
                    raise
                except Exception:
                    if _proxy_unchanged(proxy, before):
                        raise
                    continue  # replaced or removed under the decode: look again
                if _proxy_unchanged(proxy, before) and result.proxy_mtime_ns == before:
                    with self._lock(project_id):  # aimed elsewhere meanwhile: a newer job looks there (aim)
                        if view_of(still_there(self.store.load(project_id), rec_id)) == view_of(rec):
                            video_mod.save_video(project_dir, result)  # atomic; a failure leaves no file
                    break
                # replaced while decoding (ffmpeg kept the old inode): the result is stale
            else:
                raise JobError("no_preview", "proxy kept changing during the footage check")
            self.jobs.publish_project_changed(project_id)

        with self._video_submit:
            for old in self.jobs.list(project_id):
                if old.kind == "video" and old.target == rec_id and old.status in ("queued", "running"):
                    self.jobs.cancel(old.id)
            job = self.jobs.submit("video", project_id, rec_id, run, work_s=self._length(project_id, rec_id), then=then, retryable=True)
        return self._register(job, {"kind": "video", "project_id": project_id, "rec_id": rec_id})

    def _video_if_needed_rec(self, project_id: str, rec_id: str, then: list[str] | None = None) -> Job | None:
        try:
            project = self.store.load(project_id)
            rec = find_recording(project, rec_id)
        except (KeyError, OSError, ValueError):
            return None
        if not rec.proxy_path or not Path(rec.proxy_path).is_file():
            return None
        if video_mod.load_video(self.store.project_dir(project_id), rec_id, Path(rec.proxy_path)) is not None:
            return None
        with self._video_submit:
            if self.jobs.working_on(project_id, "video", rec_id):
                return None
        return self.submit_video(project_id, rec_id, then)

    def video_if_needed(self, project_id: str, skip_failed: bool = False) -> list[Job]:
        """Queue a footage check for every recording that has a proxy and no current analysis.
        `skip_failed` leaves out recordings whose newest check failed (so polling never retries)."""
        project = self.load(project_id)
        newest: dict[str | None, str] = {}
        if skip_failed:
            for j in self.jobs.list(project_id):
                if j.kind == "video":
                    newest[j.target] = j.status
        jobs = [self._video_if_needed_rec(project_id, rec.id)
                for cam in project.cameras for rec in cam.recordings
                if newest.get(rec.id) != "failed"]
        return [j for j in jobs if j is not None]

    # -- finding people (on demand, for cameras framed Follow the DJ) --------------------------
    def submit_people(self, project_id: str, rec_id: str) -> Job:
        project_dir = self.store.project_dir(project_id)

        def run(progress: ProgressFn) -> None:
            rec = still_there(self.store.load(project_id), rec_id)
            if not rec.proxy_path:
                raise JobError("no_preview", "no proxy to look at")
            proxy = Path(rec.proxy_path)
            for _attempt in range(3):
                try:
                    before = proxy.stat().st_mtime_ns
                except FileNotFoundError:
                    raise JobError("no_preview", "the proxy is gone") from None
                try:
                    # people found before the gaps were traced only need that
                    result = people_mod.load_people(project_dir, rec_id, proxy)
                    if result is None or result.poses is None or result.traced:
                        result = people_mod.analyze_people(proxy, rec_id, lambda f, msg: progress(0.95 * f, msg), **_still_needs(rec))
                    if not result.traced:
                        role = next((c.role for c in self.store.load(project_id).cameras if any(r.id == rec_id for r in c.recordings)), "")
                        result = people_mod.trace_gaps(result, proxy, role, lambda f, msg: progress(0.95 + 0.05 * f, msg), **_still_needs(rec))
                except JobCancelled:
                    raise
                except Exception:
                    if _proxy_unchanged(proxy, before):
                        raise
                    continue  # replaced or removed under the decode: look again
                if _proxy_unchanged(proxy, before) and result.proxy_mtime_ns == before:
                    with self._lock(project_id):
                        if view_of(still_there(self.store.load(project_id), rec_id)) == view_of(rec):
                            people_mod.save_people(project_dir, result)  # atomic; a failure leaves no file
                    break
            else:
                raise JobError("no_preview", "proxy kept changing while finding people")
            self.jobs.publish_project_changed(project_id)

        with self._people_submit:
            for old in self.jobs.list(project_id):
                if old.kind == "people" and old.target == rec_id and old.status in ("queued", "running"):
                    self.jobs.cancel(old.id)
            job = self.jobs.submit("people", project_id, rec_id, run, work_s=self._length(project_id, rec_id), retryable=True)
        return self._register(job, {"kind": "people", "project_id": project_id, "rec_id": rec_id})

    # -- finding the DJ around a 360 picture (boothsync.sphere_follow) ------------------------------
    def find_dj(self, project_id: str, rec_id: str, view: View, *, again: bool = False) -> Job | None:
        """Look for the DJ around where `view` looks, unless that is done or under way (or failed or was stopped before: `again` tries once more).
        The live, failed or stopped job; None when there is nothing to do."""
        project = self.load(project_id)
        rec = find_recording(project, rec_id)
        if not is_sphere(rec) or not self.has_proxy_file(rec) or found_for(project, rec, view) is not None:
            return None
        lead, area = angles.lead_recording(project, rec_id), region(view)
        name = region_id(lead, area)
        with self._people_submit:
            for old in reversed(self.jobs.list(project_id)):
                if old.kind == "follow" and self._spec(old.id).get("name") == name:
                    stopped = old.status == "cancelled" and self._spec(old.id).get("stopped", False)
                    if old.status in ("queued", "running") or (old.status == "failed" or stopped) and not again:
                        return old
                    break
            job = self.jobs.submit("follow", project_id, lead, self._finding(project_id, lead, area), work_s=self._length(project_id, lead), retryable=True)
            return self._register(job, {"kind": "follow", "project_id": project_id, "rec_id": lead, "view": area, "name": name})

    def stop_job(self, job_id: str) -> None:
        """The user stops a job: what starts by itself doesn't start again."""
        with self._specs_guard:
            if job_id in self._specs:
                self._specs[job_id]["stopped"] = True
        self.jobs.cancel(job_id)

    def _spec(self, job_id: str) -> dict:
        with self._specs_guard:
            return self._specs.get(job_id) or {}

    def _finding(self, project_id: str, lead: str, area: View) -> Callable[[ProgressFn], None]:
        project_dir, name = self.store.project_dir(project_id), region_id(lead, area)

        def run(progress: ProgressFn) -> None:
            for _attempt in range(3):
                project = self.store.load(project_id)
                rec = still_there(project, lead)
                proxy = Path(rec.proxy_path) if rec.proxy_path else None
                if proxy is None or not proxy.is_file() or not is_sphere(rec):
                    raise JobError("no_preview", "no proxy to look at")
                needs = {**_still_needs(rec), "view": area}
                role = next((c.role for c in project.cameras if any(r.id == lead for r in c.recordings)), "")
                try:
                    before = proxy.stat().st_mtime_ns
                    found = people_mod.analyze_people(proxy, name, lambda f, _m: progress(0.95 * f, "Finding the DJ"), **needs)
                    found = people_mod.trace_gaps(found, proxy, role, lambda f, _m: progress(0.95 + 0.05 * f, "Finding the DJ"), **needs)
                except JobCancelled:
                    raise
                except Exception:
                    if _proxy_unchanged(proxy, before):
                        raise
                    continue  # replaced under the decode: look again
                if _proxy_unchanged(proxy, before):
                    people_mod.save_people(project_dir, found)
                    self.jobs.publish_project_changed(project_id)
                    return
            raise JobError("no_preview", "proxy kept changing while finding the DJ")

        return run

    def find_djs(self, project_id: str, shots: Sequence[Shot] = (), rec_ids: Collection[str] | None = None) -> None:
        """Look for the DJ wherever an angle, or one of these cuts, follows them. `rec_ids`: only in these recordings."""
        try:
            project = self.load(project_id)
            recs = {r.id: r for c in project.cameras for r in c.recordings if is_sphere(r) and (rec_ids is None or r.id in rec_ids)}
            asked = {(r.id, v.model_dump_json()): v for r in recs.values() if (v := follows(project, r)) is not None}
            asked |= {(s.recording_id, v.model_dump_json()): v for s in shots
                      if s.aim is not None and s.recording_id in recs and (v := follows(project, recs[s.recording_id], s)) is not None}
            for (rec_id, _), view in asked.items():
                self.find_dj(project_id, rec_id, view)
        except (ApiError, KeyError, OSError, ValueError):
            log.info("could not look for the DJ in %s", project_id, exc_info=True)

    # -- the set's own track files (boothsync.trackfiles) ------------------------------------------
    def submit_track_files(self, project_id: str, paths: list[str]) -> Job:
        """Find each of the user's track files in the set and keep it on the tracklist (one live job
        per project: a newer one cancels the older and finds its files too). It needs a current analysis (its beats): while
        the master's analysis runs, the job waits behind it on the analysis lane (a set folder sets
        the master and gives the track files at once), else 409 analysis_not_ready."""
        project = self.load(project_id)
        if project.master_audio is None:
            raise ApiError(409, {"error": "no_master", "detail": "Add the music first."})
        if not trackfiles.audio_files(paths):
            raise ApiError(400, {"error": "no_audio_files", "detail": "No audio files there. Pick the tracks you played (MP3, WAV, AIFF, FLAC or M4A)."})

        project_dir = self.store.project_dir(project_id)
        todo = list(paths)  # these, after the files of the job this one replaces

        def beats_of(p: Project) -> np.ndarray | None:
            stored = self.stored_analysis(project_id)
            if p.master_audio is None or stored is None or not is_current(stored, p.master_audio) or not stored.grid.beats:
                return None
            # the user's bar edits renumber bars; they never move a beat: the stored times are the effective ones
            return np.array([b.t for b in stored.grid.beats])

        def run(progress: ProgressFn) -> None:
            project = self.load(project_id)
            beats = beats_of(project)
            if beats is None:
                if self.analysis_running(project_id):  # a newer analysis (another master): wait behind it
                    self.submit_track_files(project_id, todo)
                    return
                raise JobError("said", "The music analysis didn't finish. Add the track files again once it has.")
            current = project.tracklist
            found: list = []
            # 1: place each track and find its drops (seconds): saved at once, the song map updates
            tl = trackfiles.match_files(current, todo, Path(project.master_audio.path), beats,
                                        lambda f, m: progress(0.4 * f, m), found)

            def put(p: Project) -> bool:
                if p.tracklist == current:
                    p.tracklist = tl
                elif p.tracklist is None:
                    return False  # the list was removed meanwhile: it stays removed
                else:  # the list changed meanwhile: the finding goes onto it as it is now
                    p.tracklist = merge_found(p.tracklist, tl)
                return True

            if not self.mutate(project_id, put):
                return
            # 2: where each is sung, from its own vocals (about 15 s a track; separated once, then cached)
            trackfiles.sing_pass(found, project_dir / "analysis" / "trackstems", stems_mod.separate,
                                 lambda f, m: progress(0.4 + 0.6 * f, m))
            sung = {str(tr.file): (tr.sung, tr.vocals_checked) for tr, *_ in found}

            def put_sung(p: Project) -> None:
                if p.tracklist is None:
                    return
                for t in p.tracklist.tracks:
                    if t.file in sung and t.found_by == "file":
                        t.sung, t.vocals_checked = sung[t.file]

            self.mutate(project_id, put_sung)

        with self._analyze_submit:  # decided atomically with any analyze submit
            if beats_of(project) is None and not self.analysis_running(project_id):
                raise ApiError(409, {"error": "analysis_not_ready", "detail": "Wait for the music analysis to finish, then add the track files."})
            for old in self.jobs.list(project_id):
                if old.kind == "tracks" and old.status in ("queued", "running"):
                    self.jobs.cancel(old.id)
                    # files added while others are found join them: the older ones are found here
                    with self._specs_guard:
                        before = self._specs.get(old.id, {}).get("paths", [])
                    todo[:] = list(dict.fromkeys([*before, *todo]))
            # the analysis's own worker: after an analysis that is still running, and never behind the cameras' long previews
            job = self.jobs.submit("tracks", project_id, None, run, work_s=TRACK_S * len(todo), lane="analysis", retryable=True)
            return self._register(job, {"kind": "tracks", "project_id": project_id, "paths": list(todo)})  # seen by the next submit

    def rekordbox_again(self) -> None:
        """The user turned rekordbox's phrases on: look for them in every project opened from now."""
        with self._cache_guard:
            self._rekordbox_read.clear()

    def _read_rekordbox(self, project_id: str, tracklist) -> None:
        """Start reading rekordbox's phrases for the tracks found before the user turned them on (a job "tracks",
        in the background; once a project while the app runs)."""
        if tracklist is None or not any(t.found_by == "file" and t.rekordbox is None for t in tracklist.tracks):
            return
        with self._cache_guard:
            if project_id in self._rekordbox_read:
                return
            if any(j.kind == "tracks" and j.status in ("queued", "running") for j in self.jobs.list(project_id)):
                return  # the tracks are being found right now, phrases with them
            self._rekordbox_read.add(project_id)

        def run(progress: ProgressFn) -> None:
            project = self.load(project_id)
            stored = self.stored_analysis(project_id)
            master = project.master_audio
            if master is None or project.tracklist is None or stored is None or not is_current(stored, master):
                return
            if not Path(master.path).is_file():  # its drive isn't connected: the next start of the app looks again
                return
            tl = project.tracklist.model_copy(deep=True)
            trackfiles.add_rekordbox(tl.tracks, Path(master.path), np.array([b.t for b in stored.grid.beats]), progress)
            read = {(t.file, t.found_t): t.rekordbox for t in tl.tracks if t.rekordbox is not None}

            def put(p: Project) -> None:
                for t in p.tracklist.tracks if p.tracklist else []:
                    if t.found_by == "file" and t.rekordbox is None:
                        t.rekordbox = read.get((t.file, t.found_t))

            self.mutate(project_id, put)

        self.jobs.submit("tracks", project_id, None, run, lane="music")

    def submit_music(self, project_id: str, kind: str, run: Callable[[ProgressFn], None]) -> Job:
        """A music-features job (boothsync.api.music_features: "library", "history", "lookup") on the queue's
        "music" lane: one live per kind and project, a newer one cancelling the older. Not retryable (the
        route is simply called again)."""
        for old in self.jobs.list(project_id):
            if old.kind == kind and old.status in ("queued", "running"):
                self.jobs.cancel(old.id)
        return self.jobs.submit(kind, project_id, None, run, lane="music")

    def _people_current(self, project_id: str, rec: Recording) -> bool:
        """Whether the recording has boxes of its current proxy. The file is parsed only when it
        or the proxy changed since the last look (the status is read on every framing call)."""
        if not rec.proxy_path:
            return False
        project_dir = self.store.project_dir(project_id)
        proxy = Path(rec.proxy_path)
        try:
            key = (people_mod.people_path(project_dir, rec.id).stat().st_mtime_ns, str(proxy),
                   proxy.stat().st_mtime_ns)
        except OSError:
            return False
        with self._cache_guard:
            hit = self._people_cache.get((project_id, rec.id))
        if hit is not None and hit[0] == key:
            return hit[1]
        current = people_mod.load_people(project_dir, rec.id, proxy) is not None
        with self._cache_guard:
            self._people_cache[(project_id, rec.id)] = (key, current)
        return current

    @staticmethod
    def has_proxy_file(rec: Recording) -> bool:
        """Whether people can be found in the recording: its proxy file is there."""
        return bool(rec.proxy_path) and Path(rec.proxy_path).is_file()

    def find_people(self, project_id: str, camera_id: str) -> tuple[list[Job], list[str]]:
        """(jobs, ids of recordings without a proxy file): a people job is queued for each
        recording of the camera that has a proxy file, no current boxes and no live job.
        404 unknown_camera."""
        project = self.load(project_id)
        cam = next((c for c in project.cameras if c.id == camera_id), None)
        if cam is None:
            raise ApiError(404, {"error": "unknown_camera", "camera_id": camera_id})
        out = []
        no_proxy = [rec.id for rec in cam.recordings if not self.has_proxy_file(rec)]
        for rec in cam.recordings:
            if rec.id in no_proxy or self._people_current(project_id, rec):
                continue
            with self._people_submit:
                if any(j.kind == "people" and j.target == rec.id and j.status in ("queued", "running")
                       for j in self.jobs.list(project_id)):
                    continue
            out.append(self.submit_people(project_id, rec.id))
        return out, no_proxy

    # -- the framing new vertical clips start with ---------------------------------------------
    def frame_new_clips(self, project_id: str, *, ask: bool = True) -> None:
        """Give each camera without a framing of its own the one its footage suggests
        (clips_framing.default_framing: Follow the DJ, mostly), now that the project has a new clip. A camera
        someone framed keeps it. One whose people aren't found yet has them found first (`ask`; not again after
        a failed look) and is framed when that ends; until then, or if it fails, it stays Fixed in the middle.
        Best effort: never fails the clip."""
        try:
            project = self.load(project_id)
            project_dir = self.store.project_dir(project_id)
        except (ApiError, KeyError, OSError):
            return
        found: dict[str, Framing] = {}
        for cam in project.cameras:
            recs = [r for r in cam.recordings if self.has_proxy_file(r)]
            if cam.id in project.vertical_framing or cam.role in NOT_THE_DJ or not recs or angles.is_360(cam):
                continue
            missing = [r for r in recs if not self._people_current(project_id, r)]
            if missing and ask:
                self._frame_once_found(project_id, missing)
            if self._finding_people(project_id, missing):
                continue  # framed when that ends
            # a recording whose look failed doesn't hold back the ones that were looked through
            looked = [people_mod.load_people(project_dir, r.id, Path(r.proxy_path or "")) for r in recs if r not in missing]
            takes = [p.track(cam.role) for p in looked if p is not None]
            if takes:
                found[cam.id] = default_framing(takes, cam.role)
        if not found:
            return

        def put(p: Project) -> None:
            for cam_id, framing in found.items():
                if any(c.id == cam_id for c in p.cameras):
                    p.vertical_framing.setdefault(cam_id, framing)  # framed by hand meanwhile: that stays

        try:
            self.mutate(project_id, put)
        except ApiError:
            log.info("could not save the clips' framing of %s", project_id, exc_info=True)

    def _finding_people(self, project_id: str, recs: list[Recording]) -> list[Job]:
        """The live people jobs of these recordings."""
        ids = {r.id for r in recs}
        return [j for j in self.jobs.list(project_id)
                if j.kind == "people" and j.target in ids and j.status in ("queued", "running")]

    def _frame_once_found(self, project_id: str, recs: list[Recording]) -> None:
        """Find people in `recs` (joining a look already under way) and frame their camera when that ends."""
        for rec in recs:
            self._people_if_needed_rec(project_id, rec.id)
        for job in self._finding_people(project_id, recs):
            self.jobs.on_done(job.id, lambda _j: self.frame_new_clips(project_id, ask=False))

    def people_status(self, project: Project) -> dict[str, str]:
        """Per camera: "running" (a job is live), "done" (every recording with a proxy file has
        current boxes: the ones `find_people` can work on), "failed" (a recording's newest job
        failed), else "none"."""
        newest: dict[str | None, str] = {}
        for j in self.jobs.list(project.id):
            if j.kind == "people":
                newest[j.target] = j.status
        out = {}
        for cam in project.cameras:
            ids = [r.id for r in cam.recordings]
            with_proxy = [r for r in cam.recordings if self.has_proxy_file(r)]
            # current boxes come first: while they are being refreshed (refresh_people) they still serve
            if with_proxy and all(self._people_current(project.id, r) for r in with_proxy):
                out[cam.id] = "done"
            elif any(newest.get(i) in ("queued", "running") for i in ids):
                out[cam.id] = "running"
            elif any(newest.get(i) == "failed" for i in ids):
                out[cam.id] = "failed"
            else:
                out[cam.id] = "none"
        return out

    def submit_sync(self, project_id: str, rec_id: str, listen_only: bool = False) -> Job:
        """`listen_only`: a take whose tracks are only to be told apart; the place it was given by hand stays."""
        rec_id = self._lead_or_self(project_id, rec_id)
        # Snapshot of what this job is about to replace; if the user changed it (manual offset,
        # nudge, accept) while the job ran, the result is discarded rather than clobbering them.
        try:
            before = _sync_stamp(self.store.load(project_id).sync.get(rec_id))
        except (KeyError, OSError, ValueError):
            before = None

        def run(progress: ProgressFn) -> None:
            project = self.store.load(project_id)
            rec = still_there(project, rec_id)
            if project.master_audio is None:
                raise JobError("no_music", "no master audio set")
            master_path = project.master_audio.path
            stamp = master_stamp(project.master_audio)
            tracks = None
            if rec.tracks:  # room sound: which of its tracks are the music is heard on the way
                result, tracks = sync_take(project, rec, Path(master_path), progress)
            else:
                result = sync_recording(project, rec, Path(master_path), progress)
            result = result.model_copy(update=stamp)
            other_sound = False

            def store_result(p: Project) -> None:
                try:
                    now = find_recording(p, rec_id)
                except KeyError:
                    return  # removed while syncing
                if heard_key(now) != heard_key(rec) or [t.name for t in now.tracks] != [t.name for t in rec.tracks]:
                    return  # other channels or tracks were picked while syncing: they have their own sync job
                if p.master_audio is None or master_stamp(p.master_audio) != stamp:
                    # master changed (another file, or the same one re-exported): a newer job
                    # owns this recording
                    return
                if tracks is not None:
                    nonlocal other_sound
                    now.tracks = tracks
                    use_heard(now)
                    if heard_key(now) != heard_key(rec):  # not what was being prepared
                        other_sound = True
                        now.proxy_path, now.audio_gain_db = None, 0.0
                if listen_only or _sync_stamp(p.sync.get(rec_id)) != before:
                    return  # user decision (or newer result) since submit
                p.sync[rec_id] = result
                review_camera_of(p, rec_id)  # re-evaluate the camera: overlaps show up at once

            self.mutate(project_id, store_result)
            if other_sound:
                self.submit_proxy(project_id, rec_id)

        # One waiting sync per recording: turning a take's tracks on and off queues one, not six. A running one is
        # left to finish: `store_result` keeps nothing that is out of date by then.
        with self._sync_submit:
            for old in self.jobs.list(project_id):
                if old.kind == "sync" and old.target == rec_id and old.status == "queued":
                    with self._specs_guard:
                        places = not self._specs.get(old.id, {}).get("listen_only", False)
                    if not (listen_only and places):  # one that only listens never replaces one that finds the place
                        self.jobs.cancel(old.id)
            job = self.jobs.submit("sync", project_id, rec_id, run, work_s=self._length(project_id, rec_id), lane="sync", retryable=True)
            return self._register(job, {"kind": "sync", "project_id": project_id, "rec_id": rec_id, "listen_only": listen_only})

    def _release_master_when_idle(self, jobs: list[Job]) -> None:
        """Drop the decoded master (hundreds of MB on a long set) once no sync or place job is
        queued or running in any project. Registered after the batch's place chaining, so the
        place job a last sync queues is already there when this looks."""

        def cb(_job: Job) -> None:
            if not self.jobs.any_live(("sync", "place")):
                clear_master_cache()

        for j in jobs:
            self.jobs.on_done(j.id, cb)

    def resync(self, project_id: str, rec_id: str) -> Job:
        """Re-sync one recording, then re-place its camera."""
        rec_id = self._lead_or_self(project_id, rec_id)
        job = self.submit_sync(project_id, rec_id)
        try:
            cam = self._camera_of(self.store.load(project_id), rec_id)
        except (KeyError, OSError, ValueError):
            self._release_master_when_idle([job])
            return job
        if cam is not None:
            self._place_after(project_id, {cam: [job]})
        self._release_master_when_idle([job])
        return job

    @staticmethod
    def _camera_of(project: Project, rec_id: str) -> str | None:
        """The camera a recording is from; None for room sound (no clock pass: its parts are joined already)."""
        for cam in sound_rows(project):
            if any(r.id == rec_id for r in cam.recordings):
                return None if find_room(project, cam.id) else cam.id
        raise NotFound(f"unknown recording: {rec_id}")

    def submit_place(self, project_id: str, cam_id: str) -> Job:
        """Same-camera clock placement for one camera (see boothsync.sync.clock_place).

        Results are written only where the recording's sync result is unchanged since the
        pass read it (offset, nudge, decision_rev, master), so user decisions always win."""

        def run(progress: ProgressFn) -> None:
            project = self.store.load(project_id)
            cam = find_camera(project, cam_id)
            if project.master_audio is None or project.master_offline:
                return
            master_path = project.master_audio.path
            stamp = master_stamp(project.master_audio)
            before = {r.id: _sync_stamp(project.sync.get(r.id)) for r in cam.recordings}
            def load(rec: Recording):
                return load_audio([Path(f) for f in rec.files], SYNC_SR)

            with cancel_with(cancel_check(progress)):  # a cancel ends a decode under way
                progress(0.0, "loading the music")
                master = _load_master(Path(master_path), SYNC_SR)
                changes = place_camera(project, cam, master, load, progress)
            if not changes:
                return

            def store_results(p: Project) -> None:
                if p.master_audio is None or master_stamp(p.master_audio) != stamp:
                    return  # master changed: a newer batch owns this camera
                present = {r.id for c in p.cameras if c.id == cam_id for r in c.recordings}
                applied = None
                for rid, res in changes.items():
                    if rid not in present:
                        continue  # the recording or its camera was removed while this ran
                    if rid in before and _sync_stamp(p.sync.get(rid)) == before[rid]:
                        p.sync[rid] = res
                        applied = rid
                if applied is not None:
                    review_camera_of(p, applied)

            self.mutate(project_id, store_results)

        with self._place_submit:  # one live place job per camera: a newer pass supersedes
            for old in self.jobs.list(project_id):
                if old.kind == "place" and old.target == cam_id and old.status in ("queued", "running"):
                    self.jobs.cancel(old.id)
            job = self.jobs.submit("place", project_id, cam_id, run, lane="sync", retryable=True)
        self._release_master_when_idle([job])
        return self._register(job, {"kind": "place", "project_id": project_id, "cam_id": cam_id})

    def _place_after(self, project_id: str, by_camera: dict[str, list[Job]]) -> None:
        """Submit each camera's place job once every sync job of this batch for it is
        terminal (chained with on_done; never blocks a worker). A camera whose batch was
        entirely cancelled is left alone: whatever cancelled it owns the camera now."""
        for cam_id, jobs in by_camera.items():
            if not jobs:
                continue
            pending = {j.id for j in jobs}
            finished: list[Job] = []
            guard = threading.Lock()

            def cb(job: Job, cam_id=cam_id, pending=pending, finished=finished, guard=guard) -> None:
                with guard:
                    if job.id not in pending:
                        return
                    pending.discard(job.id)
                    finished.append(job)
                    last = not pending
                if last and any(j.status != "cancelled" for j in finished):
                    self.submit_place(project_id, cam_id)

            for j in jobs:
                self.jobs.on_done(j.id, cb)

    def job(self, job_id: str) -> Job:
        """The job by its id (any project's); NotFound (404) for an id the queue doesn't know."""
        try:
            return self.jobs.get(job_id)
        except KeyError:
            raise NotFound(f"unknown job: {job_id}") from None

    def retry(self, job_id: str) -> Job:
        old = self.job(job_id)  # NotFound -> 404
        with self._specs_guard:
            spec = self._specs.get(job_id)
        if spec is None or old.status not in ("failed", "cancelled"):
            raise ApiError(409, {"error": "not_retryable"})
        if spec["kind"] == "proxy":
            return self.submit_proxy(spec["project_id"], spec["rec_id"], spec.get("same_picture", False))
        if spec["kind"] == "video":
            return self.submit_video(spec["project_id"], spec["rec_id"])
        if spec["kind"] == "people":
            return self.submit_people(spec["project_id"], spec["rec_id"])
        if spec["kind"] == "follow":
            again = self.find_dj(spec["project_id"], spec["rec_id"], spec["view"], again=True)
            return again if again is not None else old  # found meanwhile
        if spec["kind"] == "place":
            return self.submit_place(spec["project_id"], spec["cam_id"])
        if spec["kind"] == "analyze":
            return self.reanalyze(spec["project_id"])  # 409 while another analysis runs
        if spec["kind"] == "tracks":
            return self.submit_track_files(spec["project_id"], spec["paths"])
        if spec.get("listen_only"):
            return self.submit_sync(spec["project_id"], spec["rec_id"], listen_only=True)
        return self.resync(spec["project_id"], spec["rec_id"])

    def sync_recordings(
        self, project: Project, rec_ids: list[str] | None = None, skip_manual: bool = False
    ) -> list[Job]:
        """Queue a sync job per recording (all with media, or just `rec_ids`), then a place
        job per camera once that camera's sync jobs are all terminal."""
        out = []
        by_camera: dict[str, list[Job]] = {}
        for cam in sound_rows(project):
            for rec in cam.recordings:
                if not rec.media or rec.offline or rec.angle_of or (rec_ids is not None and rec.id not in rec_ids):
                    continue
                cur = current_result(project, rec.id)
                if skip_manual and cur is not None and cur.status == "manual":
                    continue
                job = self.submit_sync(project.id, rec.id)
                out.append(job)
                if find_room(project, cam.id) is None:
                    by_camera.setdefault(cam.id, []).append(job)
        self._place_after(project.id, by_camera)
        self._release_master_when_idle(out)
        return out

    # -- colour override ------------------------------------------------------
    def set_color_override(self, project_id: str, rec_id: str, profile: ColorProfile | None) -> Recording:
        """Set/clear the colour override: drop the stale proxy, re-encode, and sync afterwards
        only if the recording had no sync result. In-flight proxy jobs are cancelled by submit_proxy."""
        find_recording(self.load(project_id), rec_id)  # 404 early
        rec_id = self.lead(project_id, rec_id)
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
        self.submit_proxy(project_id, rec_id)
        if not had_sync:
            self._sync_missing(project_id, [rec_id])
        return rec

    def set_camera_colour(self, project_id: str, cam_id: str, profile: ColorProfile | None, match: bool = False,
                          asked_only: bool = False) -> None:
        """How a camera was filmed, for all its recordings (None: Auto, what its files say); `match` turns Match
        colour on with it, as its new colour can sit further from the other cameras' than the old. `asked_only`:
        the answer to "how was this filmed?", for the clips that don't say (`asked`), not those that do. The files' own
        notes are read again first, so a project from before BoothSync read them catches up. The previews
        there are stay on screen until the new ones are made, and only previews whose colour changed are."""
        project = self.load(project_id)
        cam = angles.family(project, find_camera(project, cam_id))[0]
        cam_id = cam.id
        facts = {m.path: read_colour(Path(m.path)) for r in cam.recordings for m in r.media}

        def apply(p: Project) -> None:
            for rec in find_camera(p, cam_id).recordings:
                if asked_only and asked(rec) is None:
                    continue
                rec.color_override = profile
                for m in rec.media:
                    for key, value in (facts.get(m.path) or {}).items():
                        setattr(m, key, value)
            if match and any(facts.values()):  # its files away: no new colour, so no other match
                p.colour_match = p.colour_match.turned_on()

        self.mutate(project_id, apply)
        self.remake_stale_previews(project_id, cam_id)

    def refresh_previews(self, project: Project) -> None:
        """HDR and wide-colour previews from an older BoothSync show the wrong colour, whatever the project says: made
        again in the background, once per project and run of the engine (one whose files are away waits for them).
        The export was right and doesn't change."""
        with self._cache_guard:
            if project.id in self._previews_checked:
                return
        old = [r for cam in project.cameras for r in cam.recordings
               if not r.angle_of and marked(r) and self.has_proxy_file(r) and not preview_usable(r)]
        here = [r for r in old if files_here(r)]
        with self._cache_guard:
            if project.id in self._previews_checked:
                return
            if len(here) == len(old):
                self._previews_checked.add(project.id)
        live = {j.target for j in self.jobs.list(project.id) if j.kind == "proxy" and j.status in ("queued", "running")}
        for r in here:
            if r.id not in live:
                self.submit_proxy(project.id, r.id, same_picture=True)

    def remake_stale_previews(self, project_id: str, cam_id: str) -> list[Job]:
        """Queue a new preview for each of the camera's recordings whose preview shows other colour than it
        has now (one with no preview yet is already waiting for its first). A preview that already shows
        it stays: one still being made with another colour (changed, then changed back) is stopped, or it
        would take its place."""
        jobs = []
        for r in find_camera(self.load(project_id), cam_id).recordings:
            if not r.proxy_path or not files_here(r):
                continue
            live = [j for j in self.jobs.list(project_id)
                    if j.kind == "proxy" and j.target == r.id and j.status in ("queued", "running")]
            if not preview_usable(r):
                if not live:  # the one being made is as filmed: as good for the new colour
                    jobs.append(self.submit_proxy(project_id, r.id, same_picture=True))
                continue
            with self._proxy_submit:
                for job in live:
                    self.jobs.cancel(job.id)
        return jobs

    def take_out(self, project_id: str, row_id: str | None = None, rec_id: str | None = None) -> Removed:
        """Remove a camera or a room sound (`row_id`), or one recording, from the project; the answer is what `put_back`
        takes. Files stay on disk; jobs still working on what goes are cancelled (a running one's result is dropped by
        its own checks)."""

        if rec_id is not None:  # one file is in every angle of its camera, or in none
            rec_id = self._lead_or_self(project_id, rec_id)

        def apply(p: Project) -> Removed:
            row = row_id or next((c.id for c in sound_rows(p) if any(r.id == rec_id for r in c.recordings)), None)
            if row is None:
                raise NotFound(f"unknown recording: {rec_id}")
            return take_out(p, row, rec_id, review_camera_of)

        out = self.mutate(project_id, apply)
        self._cancel_for(project_id, {*out.recs, *([row_id] if row_id else [])})
        if row_id and out.angles:  # another angle is the first one now: what was being made for all of them starts again
            project = self.store.load(project_id)
            for r in (r for c in project.cameras if c.id in out.angles and c.angle_of is None for r in c.recordings):
                self.process_recording(project_id, r.id)
        return out

    def _cancel_for(self, project_id: str, targets: set[str]) -> None:
        with self._proxy_submit:
            for job in self.jobs.list(project_id):
                if job.target in targets and job.status in ("queued", "running"):
                    self.jobs.cancel(job.id)

    def put_back(self, project_id: str, removed: list[Removed]) -> list[str]:
        """Undo of `take_out`: the last one taken out goes back first. What was being made of them then starts again."""

        def apply(p: Project) -> list[str]:
            back = [rid for r in reversed(removed) for rid in put_back(p, r, review_camera_of)]
            for cam in sound_rows(p):
                for rec in cam.recordings:
                    if rec.id in back and rec.proxy_path and not Path(rec.proxy_path).is_file():
                        rec.proxy_path = None
            return back

        back = self.mutate(project_id, apply)
        for rid in back:
            try:
                self.process_recording(project_id, rid)
            except (ApiError, NotFound, OSError):
                pass  # it is back; what can't start now is offered on its row
            self._look_through(project_id, rid)  # stopped when it went, and an angle's own: its preview is another's
        return back

    def undo_import(self, project_id: str, job_id: str) -> list[Removed]:
        """Take back what an import added, or stop it before it adds anything."""
        batch = self._imports.get(job_id)
        if batch is None or batch.project_id != project_id:
            raise NotFound(f"unknown import: {job_id}")
        self.jobs.cancel(job_id)

        def apply(p: Project) -> list[Removed]:
            batch.undone = True
            here = [(c.id, r.id) for c in sound_rows(p) for r in c.recordings if r.id in batch.recs]
            return [take_out(p, row, rid, review_camera_of) for row, rid in here]

        out = self.mutate(project_id, apply)
        self._cancel_for(project_id, {rid for r in out for rid in r.recs})
        return out

    def move_recording(self, project_id: str, rec_id: str, camera_id: str | None = None, camera: Camera | None = None,
                       at: int | None = None, camera_at: int | None = None) -> Camera:
        """Put a recording under another camera, or under one of its own (`camera` says which, else one is made and
        named after the camera it leaves). Its start time stays; one that rested on its old camera's clock is synced
        again. A camera left with nothing goes: moving back with it as `camera` makes it again. `at` and `camera_at` are
        places in their lists, for an undo that puts everything back where it was; without them, by filming time."""

        rec_id = self._lead_or_self(project_id, rec_id)

        def filmed(r: Recording) -> tuple[float, str]:
            when = r.media[0].creation_time if r.media else None
            return when.timestamp() if when else math.inf, r.files[0]

        def apply(p: Project) -> tuple[Camera, bool]:
            src = next((c for c in p.cameras if any(r.id == rec_id for r in c.recordings)), None)
            if src is None:
                raise NotFound(f"unknown recording: {rec_id}")
            if camera_id is not None:
                dst = find_camera(p, camera_id)
            elif camera is not None and any(c.id == camera.id for c in p.cameras):
                dst = find_camera(p, camera.id)
            else:
                stem = re.sub(r"\s+\d+$", "", src.label) or src.label
                taken = {c.label for c in p.cameras}
                label = next(f"{stem} {n}" for n in itertools.count(2) if f"{stem} {n}" not in taken)
                dst = (camera or Camera(id=uuid.uuid4().hex[:8], label=label, motion=src.motion)).model_copy(update={"recordings": [], "angle_of": None})
                p.cameras.insert(p.cameras.index(src) + 1 if camera_at is None else camera_at, dst)
                _same_colour(p, src.id, dst.id)  # a clip looks the same under its new camera
            dst = angles.family(p, dst)[0]
            if dst is src:
                return dst, False
            rec = next(r for r in src.recordings if r.id == rec_id)
            src.recordings.remove(rec)
            by_time = next((i for i, r in enumerate(dst.recordings) if filmed(r) > filmed(rec)), len(dst.recordings))
            dst.recordings.insert(by_time if at is None else at, rec)
            importing = any(j.kind == "import" and j.target == src.id and j.status in ("queued", "running") for j in self.jobs.list(project_id))
            if not src.recordings and not importing:
                p.cameras.remove(src)
            else:
                for r in src.recordings[:1]:
                    review_camera_of(p, r.id)
            review_camera_of(p, rec_id)
            res = p.sync.get(rec_id)
            by_clock = res is not None and res.status == "ok" and any(x.code == "placed_by_clock" for x in res.reasons)
            return dst, by_clock

        views = {r.id: view_of(r) for c in self.store.load(project_id).cameras for r in c.recordings}
        dst, by_clock = self.mutate(project_id, apply)
        # into a 360 camera that looks elsewhere: its angle's view is the recording's now
        moved = [r.id for c in self.store.load(project_id).cameras for r in c.recordings if r.id in views and view_of(r) != views[r.id]]
        if moved:
            self._forget_seen(self.store.project_dir(project_id), moved)
            self._look_again(project_id, moved)
        if by_clock:
            project = self.store.load(project_id)
            if project.master_audio is not None and not project.master_offline:
                self.sync_recordings(project, [rec_id])
        return dst

    def process_recording(self, project_id: str, rec_id: str) -> list[Job]:
        """Queue whatever a recording is missing (its proxy, its sync, or both: neither waits for
        the other); [] when nothing is."""
        project = self.load(project_id)
        rec_id = angles.lead_recording(project, rec_id)
        rec = find_recording(project, rec_id)
        if any(self.jobs.working_on(project_id, kind, rec_id) for kind in ("proxy", "sync")):
            return []
        out = []
        if rec.proxy_path is None and not rec.offline:
            out.append(self.submit_proxy(project_id, rec_id))
        cur = current_result(project, rec_id)
        if (project.master_audio is not None and not project.master_offline and not rec.offline
                and (cur is None or cur.status == "pending")):
            out.append(self.resync(project_id, rec_id))
        return out

    def accept_sync(self, project_id: str, rec_id: str) -> SyncResult:
        rec_id = self._lead_or_self(project_id, rec_id)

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
                    "pre_accept": PreAccept(status=cur.status, accepted_overlaps=list(cur.accepted_overlaps)),
                    "decision_rev": cur.decision_rev + 1,
                    "accepted_overlaps": [r.detail for r in cur.reasons if r.code == "overlaps_recording"],
                }
            )
            review_camera_of(p, rec_id)
            return p.sync[rec_id]

        return self.mutate(project_id, apply)

    def unaccept_sync(self, project_id: str, rec_id: str) -> SyncResult:
        rec_id = self._lead_or_self(project_id, rec_id)

        def apply(p: Project) -> SyncResult:
            find_recording(p, rec_id)
            cur = current_result(p, rec_id)
            if cur is None:
                raise KeyError(f"recording {rec_id} has no sync result yet")
            if cur.pre_accept is None:
                raise ApiError(409, {"error": "not_undoable"})
            p.sync[rec_id] = cur.model_copy(
                update={
                    "status": cur.pre_accept.status,
                    "accepted_overlaps": list(cur.pre_accept.accepted_overlaps),
                    "pre_accept": None,
                    "decision_rev": cur.decision_rev + 1,
                }
            )
            review_camera_of(p, rec_id)
            return p.sync[rec_id]

        return self.mutate(project_id, apply)

    # -- import pipeline -----------------------------------------------------
    def submit_import(self, project_id: str, cam_id: str, paths: list[Path]) -> Job:
        batch = _Import(project_id)

        def run(progress: ProgressFn) -> None:
            self._run_import(project_id, cam_id, paths, progress, batch)

        job = self.jobs.submit("import", project_id, cam_id, run, lane="import")
        self._imports[job.id] = batch
        return job

    def _run_import(self, project_id: str, cam_id: str, paths: list[Path], progress: ProgressFn, batch: _Import) -> None:
        files = collect_media_files(paths)
        failures = [f"{f.name} {why}." for f, why in left_out(paths)]
        if not files:
            raise JobError("said", _not_added(failures)) if failures else JobError("no_media", "no media files found")
        # a recording's later parts, picked again with ones the project has: only the new ones are looked at
        had = {str(Path(f).resolve()) for c in sound_rows(self.load(project_id)) for r in c.recordings for f in r.files}
        infos: dict[Path, MediaInfo] = {}
        cut: dict[str, str] = {}  # file -> what to say about a picture that stops before its end
        for i, f in enumerate(files):
            progress(0.9 * i / len(files), f"Reading {f.name}")
            try:
                info = probe_file(f)
                if info.video_codec == "av1" and not can_decode(f):
                    raise CantUse("is AV1, which this Mac can't play. Convert it to HEVC or H.264, then add that")
                if not info.width:
                    raise CantUse("has sound and no picture, so it can't be a camera. Add it as room sound")
            except CantUse as exc:
                failures.append(f"{f.name} {exc.why}.")
                continue
            except Exception as exc:  # noqa: BLE001 - one unreadable file must not sink the batch
                log.warning("import: %s can't be read: %s", f, exc)
                failures.append(f"{f.name} can't be read. Copy it from the card again.")
                continue
            both = files_of(str(f), info.lenses)
            stops = [x for x in map(picture_until, both) if x is not None]
            until = min(stops, default=None)
            if until == 0:
                failures.append(f"{f.name} has no picture that can be read. Copy it from the card again.")
                continue
            if until is not None:
                cut[str(f)] = f"{f.name} is cut short: its picture stops at about {_clock(until)}. Copy it from the card again."
            elif (ends := min((x for x in map(picture_ends_early, both) if x is not None), default=None)) is not None:
                cut[str(f)] = f"{f.name}'s picture stops at about {_clock(ends)} and its sound goes on: cuts to it after that are black."
            infos[f] = info
        if not infos:
            raise JobError("said", _not_added(failures))
        infos = _one_size(infos, [m for c in self.load(project_id).cameras for r in c.recordings for m in r.media])
        recordings = group_recordings([f for f in files if f in infos and str(f.resolve()) not in had], infos,
                                      [Path(f) for f in had])
        for rec in recordings:
            rec.warnings += [cut[f] for f in rec.files if f in cut]

        def add(p: Project) -> list[Recording]:
            if batch.undone:
                raise JobCancelled()
            cam = angles.family(p, find_camera(p, cam_id))[0]
            known = {r.id: r for c in sound_rows(p) for r in c.recordings}
            new = [r for r in recordings if new_here(r, known)]
            for r in cam.recordings:  # said about an earlier import
                r.warnings = [w for w in r.warnings if not w.startswith(NOT_ADDED)]
            cam.recordings.extend(new)
            if failures:  # on a clip of this camera: every file picked may be in the project already
                if not cam.recordings:
                    raise JobError("said", _not_added(failures))
                (new or cam.recordings)[0].warnings.append(_not_added(failures))
            rate_lines(p)
            batch.recs = [r.id for r in new]
            return new

        progress(0.95, "Saving project")
        new_recs = self.mutate(project_id, add)
        # Sync first (it reads only the originals' audio, on its own lane), proxies beside it.
        self._sync_missing(project_id, [r.id for r in new_recs])
        for rec in new_recs:
            self.submit_proxy(project_id, rec.id)
        from boothsync.media.audio_health import submit_audio_check  # clipped / silent sound, on the recording

        submit_audio_check(self, project_id, [r.id for r in new_recs if any(m.has_audio for m in r.media)])
        progress(1.0, f"Imported {len(new_recs)} recording(s)")

    def _sync_missing(self, project_id: str, rec_ids: list[str]) -> list[Job]:
        """Queue a sync (then its camera's place) for each of `rec_ids` that has no result against
        the current master and no sync job under way; nothing without an online master."""
        try:
            project = self.store.load(project_id)
        except (KeyError, OSError, ValueError):
            return []
        if project.master_audio is None or project.master_offline:
            return []
        live = {j.target for j in self.jobs.list(project_id)
                if j.kind == "sync" and j.status in ("queued", "running")}
        todo = []
        for rid in rec_ids:
            cur = current_result(project, rid)
            if rid not in live and (cur is None or cur.status == "pending"):
                todo.append(rid)
        return self.sync_recordings(project, todo) if todo else []

    # -- music analysis --------------------------------------------------------
    # Analysis is not bit-reproducible run to run, so a job is never queued twice for the same
    # master stamp in one engine process: `_analysed` remembers, per project, the stamp (master
    # path, mtime, analysis version) the newest job set out to analyse. A read queues a job only
    # when the master's stamp differs from it and no analyze job is live (checked under
    # `_analyze_submit`), so a read racing a finishing job, or an analysis.json that will not
    # load, never loops into re-runs.
    def analyze_job(self, project_id: str) -> Job | None:
        """The project's newest analyze job (this engine process), if any."""
        jobs = [j for j in self.jobs.list(project_id) if j.kind == "analyze"]
        return jobs[-1] if jobs else None

    def analysis_running(self, project_id: str) -> bool:
        return any(j.kind == "analyze" and j.status in ("queued", "running") for j in self.jobs.list(project_id))

    def _read_analysis(self, project_id: str) -> tuple[StoredAnalysis | None, bool]:
        """(stored analysis or None, unreadable). Parsed once per file version: cached by the
        file's (mtime_ns, size). A read error raises ApiError 503 `analysis_load_failed` and is
        never cached: the next read tries the file again."""
        try:
            path = analysis_path(self.store.project_dir(project_id))
            st = path.stat()
        except OSError:
            return None, False
        key = (str(path), st.st_mtime_ns, st.st_size)
        with self._cache_guard:
            hit = self._analysis_cache.get(project_id)
            reading = self._analysis_reading.setdefault(project_id, threading.Lock())
        if hit is not None and hit[0] == key:
            return hit[1], hit[1] is None
        with reading:  # several places ask at once as a project opens: read once, and one object for all (`effective`)
            with self._cache_guard:
                hit = self._analysis_cache.get(project_id)
            if hit is not None and hit[0] == key:
                return hit[1], hit[1] is None
            try:
                stored = load_analysis(path.parent.parent)
            except OSError as exc:
                log.warning("could not read %s: %s", path, exc)
                raise ApiError(503, {"error": "analysis_load_failed", "detail": str(exc)}) from None
            with self._cache_guard:
                self._analysis_cache[project_id] = (key, stored)
        return stored, stored is None

    def home_overview(self, project_id: str, offline: str | None = None) -> dict | None:
        """boothsync.home.overview for the Projects home, cached by the files it reads (project, analysis,
        edit, exports) and by what is `offline` now. None when the project can't be read (offline)."""
        pdir = self.store.project_dir(project_id)

        def mt(p: Path) -> float | None:
            try:
                return p.stat().st_mtime_ns
            except OSError:
                return None

        try:
            exports = max((e.stat().st_mtime_ns for e in (pdir / "exports").iterdir()), default=None)
        except OSError:
            exports = None
        key = (mt(pdir / "project.json"), mt(pdir / "analysis" / "analysis.json"), mt(pdir / "edit" / "edit.json"), exports, offline)
        hit = self._home_cache.get(project_id)
        if hit is not None and hit[0] == key:
            return hit[1]
        try:
            project = self.store.load(project_id)
            stored = self.stored_analysis(project_id)
        except (OSError, ValueError, ApiError):
            return None
        out = home_mod.overview(project, pdir, stored)
        self._home_cache[project_id] = (key, out)
        return out

    def stored_analysis(self, project_id: str) -> StoredAnalysis | None:
        return self._read_analysis(project_id)[0]

    def submit_analyze(self, project_id: str) -> Job:
        """Queue the analysis of the project's master (one live analyze job per project: a newer
        one cancels the older). The result is stored only if the master is still the one it
        analysed; otherwise it is dropped (the newer job owns the project)."""
        project_dir = self.store.project_dir(project_id)
        try:
            master = self.store.load(project_id).master_audio
        except (OSError, ValueError):
            master = None

        def run(progress: ProgressFn) -> None:
            project = self.store.load(project_id)
            if project.master_audio is None:
                raise JobError("no_music", "no master audio set")
            if project.master_offline:
                raise JobError("file_missing", f"master audio is offline: {project.master_audio.path}")
            stamp = stamp_for(project.master_audio)
            with self._analyze_submit:
                self._analysed[project_id] = _stamp_key(stamp)
            result = analysis_pipeline.analyze_project(Path(stamp.master_path), project_dir, progress, stamp)
            with self._lock(project_id):
                try:
                    now = self.store.load(project_id).master_audio
                except OSError:
                    raise _offline(project_id) from None
                if now is None or now.path != stamp.master_path or not is_current(result, now):
                    return  # master replaced or edited meanwhile: this result is stale on arrival
                save_analysis(project_dir, result)
            try:
                waveform.summary(Path(stamp.master_path))  # the timeline's music row, there when it opens
            except Exception:  # noqa: BLE001 - only a head start: the row reads it itself
                log.info("could not read the music for its waveform", exc_info=True)
            self.jobs.publish_project_changed(project_id)

        with self._analyze_submit:
            for old in self.jobs.list(project_id):
                if old.kind == "analyze" and old.status in ("queued", "running"):
                    self.jobs.cancel(old.id)
            if master is not None:
                self._analysed[project_id] = _stamp_key(stamp_for(master))
            job = self.jobs.submit("analyze", project_id, "master", run,
                                   work_s=master.duration_s if master is not None else None, lane="analysis", retryable=True)
        return self._register(job, {"kind": "analyze", "project_id": project_id})

    def analyze_if_needed(self, project_id: str) -> Job | None:
        """After the master is set: analyse unless the stored analysis is of this very master
        (analysis is not bit-reproducible, so a valid one is never silently recomputed)."""
        project = self.load(project_id)
        if project.master_audio is None or project.master_offline or project.event is not None:  # an event's sets are, each by itself
            return None
        try:
            stored = self.stored_analysis(project_id)
        except ApiError:
            return None  # analysis.json could not be read just now: never analyse over it
        if stored is not None and is_current(stored, project.master_audio):
            return None
        return self.submit_analyze(project_id)

    def reanalyze(self, project_id: str) -> Job:
        project = self.load(project_id)
        if project.master_audio is None:
            raise ApiError(400, {"error": "no_master"})
        if project.event is not None:
            raise ApiError(409, {"error": "event", "detail": "Each set of an event is analyzed by itself."})
        if project.master_offline:
            raise ApiError(400, {"error": "master_offline", "path": project.master_audio.path})
        with self._analyze_submit:
            if self.analysis_running(project_id):
                raise ApiError(409, {"error": "analysis_running"})
            return self.submit_analyze(project_id)

    def delete_stems(self, project_id: str) -> dict:
        """Free the stem cache (regenerated by the next analysis). Refused while one runs."""
        project_dir = self.store.project_dir(project_id)
        with self._analyze_submit:
            if self.analysis_running(project_id):
                raise ApiError(409, {"error": "analysis_running"})
            d = stems_dir(project_dir)
            freed = sum(f.stat().st_size for f in d.rglob("*") if f.is_file()) if d.exists() else 0
            deleted = delete_stems(project_dir)
        return {"deleted": deleted, "freed_bytes": freed}

    @staticmethod
    def _job_state(job: Job) -> dict:
        out: dict = {"job_id": job.id}
        if job.status in ("queued", "running"):
            out.update(progress=job.progress, message=job.message)
        if job.status == "failed":
            out["detail"] = job.error or "analysis failed"
            if (job.error or "").startswith("ModelDownloadFailed"):
                out["code"] = "model_download_failed"
            elif (job.error or "").startswith("ModelUnavailable"):
                out["code"] = "model_unavailable"
        return out

    def analysis_view(self, project_id: str) -> dict:
        """GET /analysis: the effective analysis (stored + overrides) with a `status`, or just
        {status: pending|running|failed|stale, progress?, message?, detail?, code?}.

        - ready: a current analysis, no job running
        - running: a job is analysing (with the current analysis, if any, while it re-runs)
        - failed: the newest job failed (code "model_unavailable" when models are missing,
          "model_download_failed" when the stem model's one-time download failed), or
          analysis.json will not parse (code "unreadable_analysis"; POST re-runs). A read error
          on it raises 503 `analysis_load_failed` instead (retry the GET; nothing is re-run)
        - stale: the stored analysis is not of the current master. Same master path (edited in
          place, or a newer ANALYSIS_VERSION): the previous effective analysis is returned with
          this status (read-only: PATCH is 409 until the re-run lands). Another path: status only.
        - pending: nothing yet (no master, or the job is queued)
        A response with data carries `current`: true when it is an analysis of the current master
        (PATCH works), false for the previous analysis of an edited master (read-only).
        A job is queued here only when the master's stamp differs from the one this process last
        set out to analyse and none is live (see `_analysed`); failed or cancelled runs wait for
        POST /analysis."""
        project = self.load(project_id)
        master = project.master_audio
        if master is None:
            return {"status": "pending", "detail": "no_master"}
        if project.event is not None:
            return {"status": "pending", "detail": "event"}
        with self._analyze_submit:  # decide on a fresh read, atomically with any submit
            stored, unreadable = self._read_analysis(project_id)
            current = stored is not None and is_current(stored, master)
            due = (not current and not unreadable and not project.master_offline
                   and not self.analysis_running(project_id)
                   and self._analysed.get(project_id) != _stamp_key(stamp_for(master)))
            if due:
                self.submit_analyze(project_id)
            job = self.analyze_job(project_id)
        state = self._job_state(job) if job is not None else {}
        live = job is not None and job.status in ("queued", "running")
        failed = job is not None and job.status == "failed"
        if unreadable and not live:
            return {"status": "failed", "code": "unreadable_analysis",
                    "detail": "analysis.json could not be read; re-run the analysis"}
        same_master = stored is not None and stored.stamp.master_path == master.path
        if current or same_master:
            out = within_set(self.effective(project_id, stored, project)).model_dump(mode="json")
            if not current:
                status = "failed" if failed else "stale"
            else:
                status = "running" if live else ("failed" if failed else "ready")
            # `current`: the data is of the current master (editable, even when a re-run failed);
            # `stale_reason`: "version" when only BoothSync's analysis changed (same master file), else "master"
            reason = None
            if not current:
                same_file = stored.stamp.master_mtime_ns is None or _mtime_now(master.path) in (None, stored.stamp.master_mtime_ns)
                reason = "version" if same_file and stored.stamp.analysis_version != ANALYSIS_VERSION else "master"
            return {**out, "status": status, "current": current, "stale_reason": reason, **state}
        if failed:
            status = "failed"
        elif stored is not None:
            status = "stale"
        elif job is not None and job.status == "running":
            status = "running"
        else:
            status = "pending"
        if job is None and project.master_offline:
            state["detail"] = "master_offline"
        return {"status": status, **state}

    def effective(self, project_id: str, stored: StoredAnalysis, project: Project, ov: AnalysisOverrides | None = None) -> EffectiveAnalysis:
        """`effective_analysis` of the project (with `ov`, those overrides and not its own), kept per project for the inputs it was last
        worked out from (the stored analysis object, the overrides, the tracklist), so a song-map
        edit and the reads around it build the sections once each, not once per caller; and for the
        learned drop model it scores with (its file and the learning switch, learning.model_stamp) and the
        rekordbox switch, so a retrain, a forget or a switch refreshes it. Treat the result as read-only."""
        ov, tracklist = ov if ov is not None else project.analysis_overrides, project.tracklist
        of_set = project.from_event
        use_rekordbox = load_settings().rekordbox_phrases
        if use_rekordbox:
            self._read_rekordbox(project_id, tracklist)
        key = (ov.model_dump_json(), tracklist.model_dump_json() if tracklist is not None else None,
               learning.model_stamp(), use_rekordbox, of_set.model_dump_json() if of_set is not None else None)

        def kept() -> EffectiveAnalysis | None:
            with self._cache_guard:
                hit = self._effective_cache.get(project_id)
            return hit[2] if hit is not None and hit[0] is stored and hit[1] == key else None

        out = kept()
        if out is not None:
            return out
        with self._cache_guard:
            making = self._effective_making.setdefault(project_id, threading.Lock())
        # opening a project asks from several places at once: the first works it out, the others wait for it
        # (each on its own, they would take turns and all be as late as the last)
        with making:
            out = kept()
            if out is None:
                out = effective_analysis(stored, ov, tracklist, of_set=of_set)
                with self._cache_guard:
                    self._effective_cache[project_id] = (stored, key, out)
        return out

    def patch_overrides(self, project_id: str, ops: list) -> EffectiveAnalysis:
        """Apply PATCH ops to the project's overrides against the current analysis (all or
        nothing; InvalidOp -> 400 by the route). 409 `stale` while the analysis is being redone
        for an edited master / newer version, 409 `no_analysis` without one."""

        def apply(p: Project) -> EffectiveAnalysis:
            stored = self.stored_analysis(project_id)
            if stored is None or p.master_audio is None or stored.stamp.master_path != p.master_audio.path:
                raise ApiError(409, {"error": "no_analysis"})
            if not is_current(stored, p.master_audio):
                raise ApiError(409, {"error": "stale"})
            ov = p.analysis_overrides
            # Each effective analysis is worked out once and kept (`effective`): the one before the
            # first op is the one the last GET showed, each op's result is the next op's start, and
            # the last is what is returned and what the GET after this PATCH reads.
            eff = self.effective(project_id, stored, p, ov)
            moved: list[tuple[list, list]] = []
            for i, op in enumerate(ops):  # one at a time: each op's sections keep their own settings
                try:
                    ov = apply_ops(stored, ov, [op], p.tracklist, p.from_event)
                except InvalidOp as exc:
                    raise InvalidOp(i, exc.detail) from None
                after = self.effective(project_id, stored, p, ov)
                moved.append((eff.parts, after.parts))
                eff = after
            p.analysis_overrides = ov  # all or nothing: only once every op applied
            for before, after_parts in moved:
                keep_sections(p, before, after_parts)
            return eff

        out = self.mutate(project_id, apply)
        self.learner.schedule()  # an answer may have changed: learn again once things are quiet
        return out


def keep_sections(p: Project, before: list, after: list) -> None:
    """A section's own settings (its rate, mix and Motion, each kept by a time inside it) stay with
    that section when a song map edit moves its edges: a time the section no longer holds moves to
    the section's middle (so it never lands in a neighbour). Only while the sections are the same ones
    (as many as before); a split or a join leaves every time inside a piece of its own section."""
    if len(before) != len(after):
        return

    def fix(t: float) -> float:
        i = next((i for i, x in enumerate(before) if x.start - 1e-6 <= t < x.end - 1e-6), None)
        if i is None:
            return t
        new = after[i]
        return t if new.start - 1e-6 <= t < new.end - 1e-6 else (new.start + new.end) / 2

    settings = [p.edit_settings, *(cl.edit_settings for cl in p.clips if cl.edit_settings is not None)]
    effects = [p.effect_settings, *(cl.effect_settings for cl in p.clips if cl.effect_settings is not None)]
    for s in settings:
        for o in s.part_overrides:
            o.t = fix(o.t)
    for fx in effects:
        for e in fx.parts:
            e.t = fix(e.t)


def get_services(request: Request) -> Services:
    return request.app.state.services
