"""The line of videos to save: one at a time, from every project, each as it was when it was added.

An item is a folder in the app's own folder (`export-queue/<id>/`): a copy of the project, its cuts, song map and
checks, without its previews and sound files. The video is rendered from that copy alone, so a change made while it waits
isn't in it. The line itself is one file beside them, `line.json`, written whole or not at all.

- Save now goes behind only what is being saved (and other saves asked for now); Add to queue goes last.
- After a restart what was left waits (`paused`) for Continue, an export that was cut off from its beginning. A save
  asked for then still runs, and doesn't wake the rest.
- One that fails keeps its copy, for Retry. The others go on.

Routes: GET /api/exports -> {paused, items}; POST /continue, /order {ids}, /{id}/retry, /{id}/reveal; DELETE /{id}
(cancel it, or take a finished one off the list). A change is announced as {"type": "exports"}; how far one is, by its job.
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import threading
import time
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Body, Depends, Request, Response
from pydantic import BaseModel, Field, ValidationError

from boothsync.api import export as ex, export_saving as saving
from boothsync.api.edit_service import EditService
from boothsync.api.services import ApiError, Services
from boothsync.export.render import work_places
from boothsync.jobs.queue import Job, JobQueue
from boothsync.paths import app_dir
from boothsync.project.store import ProjectStore

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/exports")

LANE = "export"
KEEP_DONE = 10
# not needed to render, and most of a project's size: previews (linked), what exports made, separated stems, pictures
_LEAVE = {".", "proxies", "exports", "tracks"}
_LEAVE_IN = {"analysis": {"stems", "trackstems", "thumbs"}, "edit": {"before"}}


class Item(BaseModel):
    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:12])
    project_id: str
    project_name: str
    clip_id: str | None = None
    label: str | None = None  # a clip's name; None: the full set
    preset: str | None = None  # the preset's name, when it is as the preset has it
    made: dict = Field(default_factory=dict)  # size, format… as the Export screen says them
    dest: str
    asked: str | None = None  # the name asked for, when `dest` is a " (n)" of it
    exists: str = "both"
    bytes: int = 0
    now: bool = False  # Save, not Add to queue
    batch: str | None = None  # the ones asked for in one go (Export): the same word on each
    status: Literal["waiting", "running", "done", "failed"] = "waiting"
    error: str | None = None
    error_code: str | None = None
    path: str | None = None
    notes: list[str] = Field(default_factory=list)  # what to know about the saved file
    added_at: float = Field(default_factory=time.time)
    ended_at: float | None = None


class CopyStore(ProjectStore):
    """The one project of a queue item, read from and written to its own copy."""

    def __init__(self, folder: Path):
        super().__init__(folder)
        self.folder = folder

    def project_dir(self, project_id: str) -> Path:
        return self.folder


class CopyEdits(EditService):
    def current(self, pid: str, clip: str | None = None):
        """The cuts as they were added, also when an update of BoothSync since would make them anew."""
        try:
            return super().current(pid, clip)
        except ApiError as exc:
            if exc.body["error"] != "edit_stale":
                raise
            c = self._ctx(pid, clip)
            return self._read(c)[0], c


def copy_edits(folder: Path) -> CopyEdits:
    quiet = JobQueue(1)
    quiet.shutdown()  # nothing a read would start in the background runs for a copy
    return CopyEdits(Services(CopyStore(folder), quiet))


def copy_project(project_dir: Path, to: Path) -> None:
    """What a render reads of a project. Its previews are linked (a room sound's file is among them), its crowd
    stems hard linked where they can be: one deleted from the project meanwhile is still here."""
    to.mkdir(parents=True)
    for p in sorted(project_dir.iterdir()):
        if p.name in _LEAVE or p.name.startswith("."):
            continue
        if p.is_dir():
            skip = _LEAVE_IN.get(p.name, set())
            shutil.copytree(p, to / p.name, ignore=lambda d, names, top=p: [n for n in names if n.startswith(".") or (Path(d) == top and n in skip)])
        elif p.is_file():
            shutil.copy2(p, to / p.name)
    if (project_dir / "proxies").is_dir():
        (to / "proxies").symlink_to((project_dir / "proxies").resolve(), target_is_directory=True)
    crowd = saving.own_exports(to) / "crowd"
    crowd.mkdir(parents=True)
    for stem in (saving.own_exports(project_dir) / "crowd").glob("*.wav"):
        try:
            os.link(stem, crowd / stem.name)
        except OSError:  # another disk: it is made again
            break


class ExportQueue:
    """`run(item, folder, progress) -> path` saves one; set by the routes that know how (export_features)."""

    def __init__(self, svc: Services, run: Callable[[Item, Path, Any], dict] | None = None):
        self.svc = svc
        self.run = run
        self.root = app_dir() / "export-queue"
        self._lock = threading.RLock()
        self.line: list[Item] = []  # what is being saved, then what waits, in order
        self.past: list[Item] = []  # done and failed, newest last
        self._unread: list = []  # what a newer BoothSync wrote, or is damaged: carried along, its copy kept
        self.paused = False
        self._jobs: dict[str, str] = {}  # item -> its job
        self._loose: list[str] = []  # jobs of the same lane that aren't exports to keep (graded clips)
        self._busy: str | None = None  # the job under way
        self._closing = False
        self._awake: subprocess.Popen | None = None
        self._load()

    # -- kept ------------------------------------------------------------

    def folder(self, item: Item) -> Path:
        return self.root / item.id

    def _save(self) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        saving.write_over(self.root / "line.json", json.dumps({"items": [i.model_dump(mode="json") for i in [*self.past, *self.line]] + self._unread}, indent=1).encode())

    def _changed(self) -> None:
        try:
            self._save()
        except OSError:
            log.warning("could not keep the export queue", exc_info=True)
        self.svc.jobs.announce({"type": "exports"})

    def _load(self) -> None:
        file = self.root / "line.json"
        try:
            listed = json.loads(file.read_text("utf-8"))["items"]
            if not isinstance(listed, list):
                raise TypeError("items is no list")
        except FileNotFoundError:
            return
        except (OSError, ValueError, KeyError, TypeError):
            log.warning("the export queue can't be read; starting an empty one", exc_info=True)
            try:
                shutil.copy2(file, file.with_name("line.json.unread"))
            except OSError:
                log.warning("could not keep the queue that can't be read", exc_info=True)
            return
        items: list[Item] = []
        for x in listed:
            try:
                items.append(Item.model_validate(x))
            except ValidationError:
                log.warning("an export in the queue can't be read; it is left as it is", exc_info=True)
                self._unread.append(x)
        for i in items:
            if i.status == "running":  # cut off: nothing half-made stays
                clear_parts(i)
            if i.status in ("waiting", "running"):
                i.now = False
                if self.folder(i).is_dir():
                    self.line.append(i.model_copy(update={"status": "waiting"}))
                else:
                    self.past.append(i.model_copy(update={"status": "failed", "error": "Its copy is gone. Add it again.", "error_code": "said"}))
            else:
                self.past.append(i)
        self.paused = bool(self.line)
        kept = {i.id for i in items if i.status != "done"} | {str(x.get("id")) for x in self._unread if isinstance(x, dict)}
        for p in self.root.iterdir():  # a copy whose item was never written, or is done
            if p.is_dir() and not p.is_symlink() and p.name not in kept:
                shutil.rmtree(p, ignore_errors=True)

    # -- the line --------------------------------------------------------

    def claimed(self, path: Path) -> Item | None:
        """The export that will be saved as `path`, waiting or under way."""
        key = str(path).casefold()
        with self._lock:
            return next((i for i in self.line if i.dest.casefold() == key), None)

    def owed(self, folder: Path) -> int:
        """Bytes the ones in line will take on `folder`'s disk."""
        def disk(p: Path) -> int | None:
            try:
                return os.stat(p).st_dev
            except OSError:
                return None

        here = disk(folder)
        with self._lock:
            return sum(i.bytes for i in self.line if here is not None and disk(Path(i.dest).parent) == here)

    def add(self, item: Item, project_dir: Path) -> tuple[Item, Job | None]:
        """Copy the project and put `item` in line. Its job is None while the line waits for Continue."""
        folder = self.folder(item)
        try:
            copy_project(project_dir, folder)
        except OSError as exc:
            shutil.rmtree(folder, ignore_errors=True)
            raise ApiError(409, {"error": "cannot_queue", "detail": f"Couldn't add it: {exc.strerror or exc}."}) from None
        with self._lock:
            if item.exists != "replace" and (self.claimed(Path(item.dest)) is not None or os.path.lexists(item.dest)):
                item.dest = str(self.free(Path(item.asked or item.dest)))  # another save took the name while this one's copy was made
            elif item.exists == "replace" and (other := self.claimed(Path(item.dest))) is not None:
                shutil.rmtree(folder, ignore_errors=True)
                raise ApiError(409, {"error": "name_queued", "name": Path(item.dest).name,
                                     "detail": f"{other.project_name} is in line with this name. Change the name, or keep both."})
            self._put(item)
            job = self._submit(item) if item.now or not self.paused else None
            self._changed()
        self._next()
        return item, self.svc.jobs.get(job.id) if job else None

    def _put(self, item: Item) -> None:
        at = len(self.line)
        if item.now:
            at = next((n for n, i in enumerate(self.line) if i.status == "waiting" and not i.now), at)
        self.line.insert(at, item)

    def _submit(self, item: Item) -> Job:
        from boothsync.api.export_features import submit_render

        def work(progress) -> dict:
            assert self.run is not None
            got = self.run(item, self.folder(item), progress)
            item.path = got["path"]
            item.notes = list(got.get("notes") or [])
            return got

        job = submit_render(self.svc, item.project_id, item.clip_id or "full_set", work, label=item.label, lane=LANE, held=True, export=item.id, later=not item.now)
        self._jobs[item.id] = job.id
        self.svc.jobs.on_done(job.id, lambda j: self._ended(item, j))
        return job

    def loose(self, job: Job) -> None:
        """A held job of this lane that isn't an export of its own: it goes first, and isn't kept."""
        with self._lock:
            self._loose.append(job.id)
        self.svc.jobs.on_done(job.id, lambda j: self._ended(None, j))
        self._next()

    def _next(self) -> None:
        with self._lock:
            if self._closing or self._busy is not None:
                return
            if self._loose:
                self._busy = self._loose.pop(0)
            else:
                item = next((i for i in self.line if i.status == "waiting" and i.id in self._jobs), None)
                if item is None:
                    self._sleep_ok()
                    return
                self._busy = self._jobs[item.id]
                item.status = "running"
                self.line.remove(item)
                self.line.insert(0, item)
                self._changed()
            job = self._busy
            self._stay_awake()
        if not self.svc.jobs.start(job):  # cancelled in between: its end was told already
            with self._lock:
                if self._busy == job:
                    self._busy = None
            self._next()

    def _ended(self, item: Item | None, job: Job) -> None:
        with self._lock:
            if self._closing and job.status != "done":  # it comes back after the restart
                return
            if self._busy == job.id:
                self._busy = None
            if job.id in self._loose:
                self._loose.remove(job.id)
            if item is not None:
                self._jobs.pop(item.id, None)
                if item in self.line:
                    self.line.remove(item)
                if job.status != "cancelled":
                    item.status = "done" if job.status == "done" else "failed"
                    item.error, item.error_code, item.ended_at = job.error, job.error_code, job.ended_at
                    self.past.append(item)
                    self._forget_old()
                if job.status != "failed":
                    shutil.rmtree(self.folder(item), ignore_errors=True)
                if not self.line:  # nothing is left from last time
                    self.paused = False
                self._changed()
        self._next()

    def _forget_old(self) -> None:
        """The last KEEP_DONE saved stay on the list, and all of the last batch or of one still going: Export counts them."""
        done = [i for i in self.past if i.status == "done"]
        whole = {i.batch for i in [*self.line, *done[-1:]]} - {None}
        self.past = [i for i in self.past if i not in done[:-KEEP_DONE] or i.batch in whole]

    # -- asked for -------------------------------------------------------

    def view(self) -> dict:
        with self._lock:
            out = []
            for i in [*self.line, *reversed(self.past)]:
                job = self._jobs.get(i.id)
                out.append(i.model_dump(mode="json", exclude={"exists", "now", "asked"}) | {"file": Path(i.path or i.dest).name, "job": self.svc.jobs.get(job).model_dump(mode="json") if job else None})
            return {"paused": self.paused, "items": out}

    def go_on(self) -> None:
        with self._lock:
            self.paused = False
            for i in self.line:
                if i.status == "waiting" and i.id not in self._jobs:
                    self._submit(i)
            self._changed()
        self._next()

    def order(self, ids: list[str]) -> None:
        with self._lock:
            waiting = [i for i in self.line if i.status == "waiting"]
            if sorted(ids) != sorted(i.id for i in waiting):
                raise ApiError(409, {"error": "line_changed", "detail": "The line changed. Try again."})
            waiting.sort(key=lambda i: ids.index(i.id))
            ahead = True  # one put behind another that waits its turn does too
            for i in waiting:
                ahead = i.now = ahead and i.now
            self.line = [i for i in self.line if i.status == "running"] + waiting
            self._changed()

    def _find(self, item_id: str) -> Item:
        with self._lock:
            item = next((i for i in [*self.line, *self.past] if i.id == item_id), None)
        if item is None:
            raise ApiError(404, {"error": "unknown_export", "detail": "That export is no longer in the list."})
        return item

    def retry(self, item_id: str) -> None:
        item = self._find(item_id)
        with self._lock:
            if item.status != "failed":
                return
            if not self.folder(item).is_dir():
                raise ApiError(409, {"error": "copy_gone", "detail": "Its copy is gone. Add it again."})
            if self.claimed(Path(item.dest)) is not None:
                item.dest = str(self.free(Path(item.asked or item.dest)))
            self.past.remove(item)
            item.status, item.error, item.error_code, item.ended_at, item.now = "waiting", None, None, None, True
            self._put(item)
            self._submit(item)
            self._changed()
        self._next()

    def free(self, path: Path) -> Path:
        """`path`, or the first " (n)" of it that is neither there nor claimed."""
        n = 1
        while os.path.lexists(p := saving.numbered(path, n)) or self.claimed(p) is not None:
            n += 1
        return p

    def remove(self, item_id: str) -> None:
        item = self._find(item_id)
        with self._lock:
            job = self._jobs.get(item.id)
            if job is None:
                for where in (self.line, self.past):
                    if item in where:
                        where.remove(item)
                shutil.rmtree(self.folder(item), ignore_errors=True)
                if not self.line:
                    self.paused = False
                self._changed()
                return
        self.svc.jobs.cancel(job)

    def close(self) -> None:
        """BoothSync is closing: what is left stays as it is written."""
        with self._lock:
            self._closing = True
            self._sleep_ok()

    # -- the Mac stays awake while it saves ----------------------------------

    def _stay_awake(self) -> None:
        if self._awake is None and os.path.exists("/usr/bin/caffeinate"):
            try:
                self._awake = subprocess.Popen(["/usr/bin/caffeinate", "-i", "-w", str(os.getpid())])
            except OSError:
                log.warning("could not keep the Mac awake", exc_info=True)

    def _sleep_ok(self) -> None:
        if self._awake is not None:
            self._awake.terminate()
            self._awake.wait()
            self._awake = None


def clear_parts(item: Item) -> None:
    """The half-made files of an export that was cut off (by their own names: nobody else's)."""
    dest = Path(item.dest)
    try:
        ours, hidden, beside = work_places(dest.parent)
        for p in [p for place in (ours, hidden, beside) for p in place.glob(f"boothsync-render-{item.id}-*")]:
            shutil.rmtree(p, ignore_errors=True)
        if hidden.is_dir() and not any(hidden.iterdir()):
            hidden.rmdir()
        dest.with_name(f"{dest.name}.part{dest.suffix}").unlink(missing_ok=True)
    except OSError:
        log.warning("could not clear what was left of %s", dest.name, exc_info=True)


# -- routes ------------------------------------------------------------------


def get_queue(request: Request) -> ExportQueue:
    return request.app.state.export_queue


@router.get("")
def exports(q: ExportQueue = Depends(get_queue)) -> dict:
    return q.view()


@router.post("/continue")
def go_on(q: ExportQueue = Depends(get_queue)) -> dict:
    q.go_on()
    return q.view()


@router.post("/order")
def order(body: Any = Body(None), q: ExportQueue = Depends(get_queue)) -> dict:
    ids = body.get("ids") if isinstance(body, dict) and set(body) == {"ids"} else None
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        raise ApiError(400, {"error": "invalid_body", "detail": "Send {ids: [...]}."})
    q.order(ids)
    return q.view()


@router.post("/{item_id}/retry")
def retry(item_id: str, q: ExportQueue = Depends(get_queue)) -> dict:
    q.retry(item_id)
    return q.view()


@router.post("/{item_id}/reveal")
def reveal(item_id: str, q: ExportQueue = Depends(get_queue)) -> Response:
    path = q._find(item_id).path
    if path is None or not Path(path).exists():
        raise ApiError(404, {"error": "not_found", "detail": "That file is gone. It may have been moved or deleted."})
    ex.run_reveal(Path(path))
    return Response(status_code=204)


@router.delete("/{item_id}")
def remove(item_id: str, q: ExportQueue = Depends(get_queue)) -> dict:
    q.remove(item_id)
    return q.view()
