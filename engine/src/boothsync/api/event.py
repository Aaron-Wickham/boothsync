"""A night with several sets: marking them, and making a project of each (boothsync.event, boothsync.event_split).

Every answer is the event as the Sets step shows it. A set that has its project, or whose project is being made, can't be
changed here: it is kept as it was made, whatever the list sent in says.
"""
from __future__ import annotations

import os
import shutil
import threading
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from boothsync.api.services import ApiError, Services, get_services
from boothsync.edit.store import edit_path
from boothsync.event import PLACED, cameras_on, filmed_s, not_ready, piece
from boothsync.event_split import NeedsSpace, bring_files, cut_music, set_project, share
from boothsync.jobs.failure import JobError
from boothsync.jobs.queue import Job, ProgressFn
from boothsync.media.probe import probe_file
from boothsync.project.models import Event, EventSet, FileId, Project, Seconds
from boothsync.project.store import ProjectOpenError, folder_name
from boothsync.project.sync_state import current_result

router = APIRouter(prefix="/api/projects/{project_id}/event")

MOST_SETS = 100
_LIVE = ("queued", "running")
_making = threading.Lock()  # asking twice at once makes each set once


class Sure(BaseModel):
    sure: bool = False


class SetIn(BaseModel):
    id: FileId
    name: str = Field(max_length=120)
    start: Seconds = Field(ge=0)
    end: Seconds = Field(ge=0)
    cameras: dict[str, bool] = Field(default_factory=dict)


class SetsBody(BaseModel):
    sets: list[SetIn] = Field(max_length=MOST_SETS)


class MakeBody(BaseModel):
    copy_ok: bool = False  # this drive can only copy the previews, and the user said yes to the space
    sure: bool = False  # cameras that need a look may come along as they are


def _jobs(svc: Services, pid: str) -> dict[str, Job]:
    """Each set's newest job."""
    return {j.target: j for j in svc.jobs.list(pid) if j.kind == "split" and j.target}


def _event(p: Project) -> Event:
    if p.event is None:
        raise ApiError(409, {"error": "not_an_event"})
    return p.event


def _locked(s: EventSet, jobs: dict[str, Job]) -> bool:
    job = jobs.get(s.id)
    return s.project_id is not None or (job is not None and job.status in _LIVE)


def event_view(svc: Services, pid: str) -> dict:
    p = svc.load(pid)
    jobs, listed = _jobs(svc, pid), svc.store.names()
    out = []
    for s in _event(p).sets:
        job = jobs.get(s.id)
        if s.project_id is not None:
            state = "made" if s.project_id in listed else "removed"
        elif job is not None and job.status in _LIVE:
            state = "making"
        else:
            state = "failed" if job is not None and job.status == "failed" else "none"
        out.append({
            **s.model_dump(mode="json"), "state": state, "on": cameras_on(p, s), "not_ready": not_ready(p, s),
            "filmed_s": {c.id: round(filmed_s(p, c, s.start, s.end), 2) for c in p.cameras},
            "progress": job.progress if state == "making" else None,
            "error": job.error if state == "failed" else None,
            "error_code": job.error_code if state == "failed" else None,
        })
    return {"sets": out}


@router.get("")
def get_event(project_id: str, svc: Services = Depends(get_services)) -> dict:
    return event_view(svc, project_id)


@router.put("")
def make_event(project_id: str, body: Sure, svc: Services = Depends(get_services)) -> dict:
    """Make the project an event. Its files, sync, previews and any cuts stay; the cuts don't come along to the sets."""
    p = svc.load(project_id)
    if p.from_event is not None:
        raise ApiError(409, {"error": "is_a_set", "detail": "This set is from an event. Split the event instead."})
    if p.master_audio is None:
        raise ApiError(400, {"error": "no_master"})
    if p.event is None:
        if not body.sure and (p.clips or edit_path(svc.store.project_dir(project_id)).is_file()):
            raise ApiError(409, {"error": "has_edits"})

        def put(p: Project) -> None:
            p.event, p.one_set = p.event or Event(), False

        svc.mutate(project_id, put)
    for job in svc.jobs.list(project_id):  # a whole night is never analyzed: each of its sets is
        if job.kind in ("analyze", "tracks") and job.status in _LIVE:
            svc.jobs.cancel(job.id)
    return event_view(svc, project_id)


@router.delete("")
def one_set_after_all(project_id: str, svc: Services = Depends(get_services)) -> dict:
    """Back to an ordinary project, while no set has been made."""
    def put(p: Project) -> None:
        jobs = _jobs(svc, project_id)
        if any(_locked(s, jobs) for s in _event(p).sets):
            raise ApiError(409, {"error": "sets_made", "detail": "Some sets already have a project."})
        p.event, p.one_set = None, True

    svc.mutate(project_id, put)
    svc.analyze_if_needed(project_id)
    return {"ok": True}


@router.post("/one-set")
def it_is_one_set(project_id: str, svc: Services = Depends(get_services)) -> dict:
    """The answer to "Is there more than one set in here?", so it isn't asked again."""
    def put(p: Project) -> None:
        p.one_set = True

    svc.mutate(project_id, put)
    return {"ok": True}


@router.put("/sets")
def put_sets(project_id: str, body: SetsBody, svc: Services = Depends(get_services)) -> dict:
    if len({s.id for s in body.sets}) != len(body.sets):
        raise ApiError(422, {"error": "same_id_twice"})

    def put(p: Project) -> None:
        jobs = _jobs(svc, project_id)
        kept = {s.id: s for s in _event(p).sets if _locked(s, jobs)}
        sent = {s.id for s in body.sets}
        sets = [*(s for s in kept.values() if s.id not in sent), *(kept.get(s.id) or EventSet(**s.model_dump()) for s in body.sets)]
        p.event = Event(sets=sorted(sets, key=lambda s: (s.start, s.end)))  # always in the order of the night

    svc.mutate(project_id, put)
    return event_view(svc, project_id)


# -- making the projects ---------------------------------------------------------


def _shares(event_dir: Path, parent: Path) -> bool:
    """Whether a file of the event can be in a folder beside it too without taking its room again."""
    a, b = (d / f".{uuid.uuid4().hex[:8]}.boothsync-try" for d in (event_dir / "proxies", parent))
    try:
        a.write_bytes(b"x")
        share(a, b, copy_ok=False)
        return True
    except NeedsSpace:
        return False
    finally:
        for f in (a, b):
            f.unlink(missing_ok=True)


def _previews(p: Project, sets: list[EventSet]) -> list[Path]:
    """Every preview the sets use, once for each set that uses it."""
    out: list[Path] = []
    for s in sets:
        a, b = piece(p, s)
        on = cameras_on(p, s)
        rows = [*(c for c in p.cameras if c.id in on), *p.room_sounds]
        out += {Path(r.proxy_path) for row in rows if filmed_s(p, row, a, b) for r in row.recordings if r.proxy_path}
    return [f for f in out if f.is_file()]


def _check_ready(svc: Services, pid: str, p: Project, sets: list[EventSet], body: MakeBody) -> None:
    if p.master_audio is None or p.master_offline:
        raise ApiError(409, {"error": "master_offline", "detail": "Connect the drive with the event's music, then try again."})
    for s in sets:
        if (why := not_ready(p, s)) is not None:
            raise ApiError(409, {"error": "not_ready", "set_id": s.id, "detail": why})
    if any(j.kind in ("import", "proxy", "video") and j.status in _LIVE for j in svc.jobs.list(pid)):
        # a set made now would have to make them again for itself
        raise ApiError(409, {"error": "still_working", "detail": "The previews are still being made. Make the projects when they are done."})
    if not body.sure:
        rows = [*(c for c in p.cameras if c.angle_of is None), *p.room_sounds]
        status = [getattr(current_result(p, r.id), "status", "pending") for row in rows for r in row.recordings]
        if count := sum(x not in ("ok", "manual") for x in status):
            raise ApiError(409, {"error": "needs_look", "count": count, "left_out": sum(x not in PLACED for x in status)})
    here = svc.store.project_dir(pid)
    if not _shares(here, here.parent):
        room = sum(f.stat().st_size for f in _previews(p, sets))
        if room and not body.copy_ok:
            raise ApiError(409, {"error": "needs_space", "bytes": room})
        if room > shutil.disk_usage(here.parent).free:
            raise ApiError(507, {"error": "disk_full", "detail": "There isn't enough space on this disk for the sets."})


def _submit(svc: Services, pid: str, set_id: str, name: str, work_s: float, copy_ok: bool) -> Job:
    def run(progress: ProgressFn) -> None:
        event = svc.load(pid)
        s = next((x for x in _event(event).sets if x.id == set_id), None)
        if s is None or s.project_id is not None:
            return
        if event.master_audio is None or event.master_offline:
            raise JobError("file_missing", "the event's music isn't there")
        here = svc.store.project_dir(pid)

        def fill(base: Project, folder: Path) -> Project:
            a, b = piece(event, s)
            path, at = cut_music(Path(event.master_audio.path), event.master_audio, a, b, folder / "music" / (folder_name(s.name) or "Set"),
                                 lambda f, m: progress(f * 0.9, m))
            progress(0.9, "Bringing the cameras")
            out = set_project(event, s, probe_file(path), at, base)
            bring_files(out, event, here, folder, copy_ok)
            return out

        made, folder = svc.store.create_from(s.name.strip(), here.parent, fill)

        def put(p: Project) -> None:
            mine = next(x for x in _event(p).sets if x.id == set_id)
            mine.project_id, mine.folder = made.id, str(folder)

        try:
            svc.mutate(pid, put)
        except BaseException:  # the event can't say it has this set: it would be made a second time
            svc.store.unmake(made.id, folder)
            raise
        svc.analyze_if_needed(made.id)

    # one at a time, in the order of the night: their music is then analyzed in that order too
    return svc.jobs.submit("split", pid, set_id, run, lane="import", label=name, work_s=work_s)


def _make(svc: Services, pid: str, body: MakeBody, only: str | None = None) -> dict:
    with _making:
        p = svc.load(pid)
        jobs = _jobs(svc, pid)
        sets = sorted((s for s in _event(p).sets if not _locked(s, jobs) and only in (None, s.id)), key=lambda s: (s.start, s.end))
        if sets:
            _check_ready(svc, pid, p, sets, body)
        for s in sets:
            _submit(svc, pid, s.id, s.name.strip(), s.end - s.start, body.copy_ok)
    return event_view(svc, pid)


@router.post("/make")
def make(project_id: str, body: MakeBody, svc: Services = Depends(get_services)) -> dict:
    """A project for every set that has none."""
    return _make(svc, project_id, body)


def _removed(svc: Services, p: Project, set_id: str) -> EventSet:
    s = next((x for x in _event(p).sets if x.id == set_id), None)
    if s is None:
        raise ApiError(404, {"error": "no_such_set"})
    if s.project_id is None or s.project_id in svc.store.names():
        raise ApiError(409, {"error": "not_removed"})
    return s


@router.post("/sets/{set_id}/put-back")
def put_back(project_id: str, set_id: str, svc: Services = Depends(get_services)) -> dict:
    """A set taken off the list, back on it with its edits."""
    s = _removed(svc, svc.load(project_id), set_id)
    try:
        project, _ = svc.store.open(Path(s.folder or os.devnull))
    except ProjectOpenError as exc:
        raise ApiError(409, {"error": exc.code, "detail": exc.detail}) from None
    svc.jobs.publish_project_changed(project.id)
    return event_view(svc, project_id)


@router.post("/sets/{set_id}/make-again")
def make_again(project_id: str, set_id: str, body: MakeBody, svc: Services = Depends(get_services)) -> dict:
    """A fresh project for a set taken off the list. The old one's folder stays as it is."""
    p = svc.load(project_id)
    _removed(svc, p, set_id)
    fresh = next(s for s in _event(p).sets if s.id == set_id).model_copy(update={"project_id": None, "folder": None})
    _check_ready(svc, project_id, p, [fresh], body)

    def put(p: Project) -> None:
        s = _removed(svc, p, set_id)
        s.project_id = s.folder = None

    svc.mutate(project_id, put)
    return _make(svc, project_id, body, set_id)
