"""In-process background job queue with progress events.

Work runs on a ThreadPoolExecutor (ffmpeg subprocesses and GIL-releasing numpy). Jobs
submitted with ``lane="analysis"`` run on their own single worker instead: a multi-minute music
analysis (ML models, GBs of memory) never takes a sync / proxy worker, and two analyses never
run at once. ``lane="import"`` (one worker: reading the files of a camera) and ``lane="sync"``
(sync and place, and a room sound's preview: they read only the originals' audio) are their own workers too, so neither waits
behind the proxy encodes on the default lane.
Events are appended to a log (``events_since`` for sync inspection) and pushed
to async subscribers via ``loop.call_soon_threadsafe``.
"""

from __future__ import annotations

import asyncio
import logging
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Literal

from pydantic import BaseModel, Field

from boothsync.jobs.failure import ErrorCode, classify

ProgressFn = Callable[[float, str], None]

log = logging.getLogger(__name__)

MAX_FINISHED = 2000  # finished jobs kept; the oldest go first
MAX_EVENTS = 5000  # in-memory event log is a ring buffer of this many entries
_PROGRESS_MIN_INTERVAL_S = 0.1  # ~10 progress events/second per job


class JobCancelled(Exception):
    """Raised from a job's ProgressFn once the job has been cancelled."""


JobKind = Literal["probe", "proxy", "sync", "import", "place", "analyze", "video", "people", "follow", "tracks", "render",
                  "library", "history", "lookup", "split", "join", "light"]


class Job(BaseModel):
    id: str
    kind: JobKind
    project_id: str
    target: str | None = None
    label: str | None = None  # what it works on, in words, when `target` alone doesn't say (a clip's name)
    status: Literal["queued", "running", "done", "failed", "cancelled"] = "queued"
    progress: float = 0.0
    message: str = ""
    error: str | None = None  # the raw text of a failure, for a Details line
    error_code: ErrorCode | None = None  # why it failed, when that is known (boothsync.jobs.failure)
    # what the app works out the time left from: when it was asked for, began and ended (epoch seconds), and how
    # many seconds of footage or music it goes through (None: not known)
    created_at: float | None = None
    started_at: float | None = None
    ended_at: float | None = None
    work_s: float | None = None
    weight: float = 1.0  # how heavy each of those seconds is: a preview of 5.3K takes about twice one of 4K
    then: list[JobKind] = Field(default_factory=list)  # the kinds of job this one starts for the same recording when it is done
    export: str | None = None  # the export of the queue it saves (boothsync.api.export_queue)
    later: bool = False  # it was added to that queue, not saved right away
    retryable: bool = False  # POST /api/jobs/{id}/retry can run it again


_TERMINAL = ("done", "failed", "cancelled")


def cancel_check(progress: ProgressFn) -> Callable[[], None]:
    """A call that raises JobCancelled once the job behind `progress` is cancelled, without
    reporting progress: for long steps (an audio decode) that have no fraction to report.
    A plain function passed as `progress` (tests, scripts) gives a no-op."""
    return getattr(progress, "check", lambda: None)


class Subscription:
    """Async iterator of events. Registered at creation; call aclose() to remove."""

    def __init__(self, queue: JobQueue, loop: asyncio.AbstractEventLoop):
        self._owner = queue
        self.loop = loop
        self.q: asyncio.Queue[dict] = asyncio.Queue()
        self._closed = False

    def __aiter__(self) -> Subscription:
        return self

    async def __anext__(self) -> dict:
        if self._closed:
            raise StopAsyncIteration
        return await self.q.get()

    async def aclose(self) -> None:
        self._closed = True
        self._owner._unsubscribe(self)


class JobQueue:
    def __init__(self, max_workers: int = 2):
        self._executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="boothsync-job")
        self._lanes = {
            "default": self._executor,
            "analysis": ThreadPoolExecutor(max_workers=1, thread_name_prefix="boothsync-analysis"),
            "import": ThreadPoolExecutor(max_workers=1, thread_name_prefix="boothsync-import"),
            "sync": ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="boothsync-sync"),
            # music library index, DJ history, online lookup (boothsync.api.music_features): an hour-long
            # library read never holds up a proxy, a sync or the analysis
            "music": ThreadPoolExecutor(max_workers=1, thread_name_prefix="boothsync-music"),
            # videos and graded clips: one at a time, started in the order boothsync.api.export_queue keeps
            "export": ThreadPoolExecutor(max_workers=1, thread_name_prefix="boothsync-export"),
            # a 10 s test of an export: beside whatever else is being saved
            "quick": ThreadPoolExecutor(max_workers=1, thread_name_prefix="boothsync-quick"),
        }
        self._lock = threading.RLock()
        self._jobs: dict[str, Job] = {}
        self._order: list[str] = []
        self._held: dict[str, tuple[ThreadPoolExecutor, Callable[[ProgressFn], Any]]] = {}  # waiting for `start`
        self._cancel_flags: dict[str, threading.Event] = {}
        self._done_events: dict[str, threading.Event] = {}
        self._events: list[dict] = []
        self._events_base = 0  # absolute index of self._events[0]
        self._done_callbacks: dict[str, list[Callable[[Job], None]]] = {}
        # jobs terminal but whose done callbacks are still running (they may queue the next job: a
        # proxy's footage check); `settled` waits for those too
        self._settling: dict[str, int] = {}
        self._subs: list[Subscription] = []
        # set when shutdown starts: a job submitted after that (e.g. a sync queued by a proxy that just
        # finished) is recorded as cancelled instead of reaching an executor that no longer takes work
        self._closing = False

    # -- public API -------------------------------------------------------
    def submit(self, kind: str, project_id: str, target: str | None, fn: Callable[[ProgressFn], Any],
               lane: str = "default", retryable: bool = False, label: str | None = None,
               work_s: float | None = None, then: list[JobKind] | None = None, weight: float = 1.0,
               held: bool = False, export: str | None = None, later: bool = False) -> Job:
        """`held`: it waits, as queued, until `start`."""
        executor = self._lanes[lane]
        job = Job(id=uuid.uuid4().hex, kind=kind, project_id=project_id, target=target, label=label, retryable=retryable,
                  created_at=time.time(), work_s=work_s, weight=weight, then=then or [], export=export, later=later)  # type: ignore[arg-type]
        with self._lock:
            self._drop_oldest()
            self._jobs[job.id] = job
            self._order.append(job.id)
            self._cancel_flags[job.id] = threading.Event()
            self._done_events[job.id] = threading.Event()
            self._publish_job(job)
            snapshot = job.model_copy()
            closing = self._closing
            if held and not closing:
                self._held[job.id] = (executor, fn)
                return snapshot
        if not closing:
            try:
                executor.submit(self._run, job.id, fn)
                return snapshot
            except RuntimeError:  # the executor shut down between the check and the submit
                pass
        return self._cancel_unscheduled(job.id)

    def _drop_oldest(self) -> None:
        """Forget the oldest finished jobs past MAX_FINISHED (lock held by caller)."""
        if len(self._order) < MAX_FINISHED:
            return
        over = len([i for i in self._order if self._jobs[i].status in _TERMINAL]) - MAX_FINISHED + 1
        for job_id in [i for i in self._order if self._jobs[i].status in _TERMINAL and i not in self._settling][:max(0, over)]:
            for kept in (self._jobs, self._cancel_flags, self._done_events):
                kept.pop(job_id, None)
            self._order.remove(job_id)

    def start(self, job_id: str) -> bool:
        """Let a held job run. False when it was cancelled meanwhile."""
        with self._lock:
            held = self._held.pop(job_id, None)
            if held is None or self._jobs[job_id].status != "queued":
                return False
        try:
            held[0].submit(self._run, job_id, held[1])
        except RuntimeError:  # closing
            self._cancel_unscheduled(job_id)
        return True

    def announce(self, event: dict) -> None:
        self._publish(event)

    def _cancel_unscheduled(self, job_id: str) -> Job:
        """A job that never ran because BoothSync is closing: cancelled, with its done callbacks fired."""
        with self._lock:
            job = self._jobs[job_id]
            job.status = "cancelled"
            job.message = "BoothSync is closing"
            job.error_code = "closing"
            self._finish(job)
            snapshot = job.model_copy()
        self._fire_done(snapshot)
        return snapshot

    def get(self, job_id: str) -> Job:
        with self._lock:
            return self._jobs[job_id].model_copy()

    def list(self, project_id: str) -> list[Job]:
        with self._lock:
            return [self._jobs[i].model_copy() for i in self._order if self._jobs[i].project_id == project_id]

    def active(self) -> list[Job]:
        """Every queued or running job, in any project, oldest first."""
        with self._lock:
            return [self._jobs[i].model_copy() for i in self._order if self._jobs[i].status not in _TERMINAL]

    def settled(self, project_id: str | None = None, kinds: tuple[str, ...] | None = None) -> bool:
        """No job (of `kinds`, in `project_id`; None: any) is queued or running, and no finished one is
        still running the callbacks that may queue the next. A job shows as done a moment before its
        callbacks queue what follows it, so "every job is done" alone can be read in that gap."""
        with self._lock:
            def mine(j: Job) -> bool:
                return (project_id is None or j.project_id == project_id) and (kinds is None or j.kind in kinds)

            if any(mine(self._jobs[i]) for i in self._settling):
                return False
            return not any(mine(j) and j.status not in _TERMINAL for j in self._jobs.values())

    def any_live(self, kinds: tuple[str, ...]) -> bool:
        """Whether a job of one of `kinds` is queued or running, in any project."""
        with self._lock:
            return any(j.kind in kinds and j.status not in _TERMINAL for j in self._jobs.values())

    def working_on(self, project_id: str, kind: str, target: str | None) -> bool:
        """Whether a job of `kind` for `target` is queued or running and will finish: one told to stop runs on until its
        next progress call, and what it would have made has to be asked for again."""
        with self._lock:
            return any(j.project_id == project_id and j.kind == kind and j.target == target and j.status not in _TERMINAL
                       and not self._cancel_flags[j.id].is_set() for j in self._jobs.values())

    def cancel(self, job_id: str) -> None:
        with self._lock:
            job = self._jobs[job_id]
            if job.status in _TERMINAL:
                return
            self._cancel_flags[job_id].set()
            self._held.pop(job_id, None)
            if job.status == "queued":
                job.status = "cancelled"
                job.message = "cancelled"
                self._finish(job)
                snapshot = job.model_copy()
            else:
                return  # running: the next ProgressFn call raises JobCancelled
        self._fire_done(snapshot)

    def on_done(self, job_id: str, cb: Callable[[Job], None]) -> None:
        """Run ``cb(job)`` once the job is terminal (done/failed/cancelled).

        Runs on the thread that finished the job (a worker, or the caller of cancel()),
        outside the queue lock, so it may submit more jobs. If the job is already
        terminal, ``cb`` runs immediately on the calling thread. Exceptions in ``cb``
        are logged and swallowed. Never block on other jobs inside ``cb`` or a job body.
        """
        with self._lock:
            job = self._jobs[job_id]
            if job.status not in _TERMINAL:
                self._done_callbacks.setdefault(job_id, []).append(cb)
                return
            snapshot = job.model_copy()
        self._call(cb, snapshot)

    def wait(self, job_id: str, timeout: float | None = None) -> bool:
        """Block until the job reaches a terminal state (sync helper)."""
        return self._done_events[job_id].wait(timeout)

    def subscribe(self) -> Subscription:
        """Must be called from a running event loop. Removed on aclose()."""
        sub = Subscription(self, asyncio.get_running_loop())
        with self._lock:
            self._subs.append(sub)
        return sub

    def subscriber_count(self) -> int:
        with self._lock:
            return len(self._subs)

    def events_since(self, index: int) -> list[dict]:
        """Recorded events from absolute position ``index`` on (sync inspection).

        Indices are absolute: the Nth event ever published has index N-1, forever. Only
        the newest MAX_EVENTS are retained, so once the log has wrapped, an ``index``
        older than the oldest retained event returns everything still retained (the
        dropped events are simply gone). Callers can resume with
        ``index + len(result)`` only while nothing was dropped; ``event_count()`` is the
        next index to ask for.
        """
        with self._lock:
            return list(self._events[max(0, index - self._events_base):])

    def event_count(self) -> int:
        """Absolute index the next published event will get."""
        with self._lock:
            return self._events_base + len(self._events)

    def publish_project_changed(self, project_id: str) -> None:
        self._publish({"type": "project_changed", "project_id": project_id})

    def shutdown(self) -> None:
        """Cancel everything outstanding and wait for worker threads to exit."""
        with self._lock:
            self._closing = True
            ids = [i for i, j in self._jobs.items() if j.status not in _TERMINAL]
        for i in ids:
            self.cancel(i)
        for ex in self._lanes.values():
            ex.shutdown(wait=True, cancel_futures=True)

    # -- internals --------------------------------------------------------
    def _unsubscribe(self, sub: Subscription) -> None:
        with self._lock:
            if sub in self._subs:
                self._subs.remove(sub)

    def _publish(self, event: dict) -> None:
        with self._lock:
            self._events.append(event)
            if len(self._events) > MAX_EVENTS:
                drop = len(self._events) - MAX_EVENTS
                del self._events[:drop]
                self._events_base += drop
            subs = list(self._subs)
        for sub in subs:
            try:
                sub.loop.call_soon_threadsafe(sub.q.put_nowait, event)
            except RuntimeError:  # loop already closed
                self._unsubscribe(sub)

    def _publish_job(self, job: Job) -> None:
        self._publish({"type": "job", "job": job.model_copy()})

    def _finish(self, job: Job) -> None:
        """Emit the terminal state (lock held by caller) and release waiters."""
        job.ended_at = time.time()
        self._publish_job(job)
        if self._done_callbacks.get(job.id):  # settling from now (still under the lock) until they've run
            self._settling[job.id] = self._settling.get(job.id, 0) + 1
        self._done_events[job.id].set()

    def _run(self, job_id: str, fn: Callable[[ProgressFn], Any]) -> None:
        flag = self._cancel_flags[job_id]
        with self._lock:
            job = self._jobs[job_id]
            if job.status != "queued":  # cancelled while waiting
                return
            job.status = "running"
            job.started_at = time.time()
            self._publish_job(job)

        last_emit = 0.0

        def progress(value: float, message: str = "") -> None:
            nonlocal last_emit
            if flag.is_set():
                raise JobCancelled()
            now = time.monotonic()
            with self._lock:
                job.progress = max(0.0, min(1.0, value))
                job.message = message
                if now - last_emit >= _PROGRESS_MIN_INTERVAL_S:
                    last_emit = now
                    self._publish_job(job)

        def check() -> None:
            if flag.is_set():
                raise JobCancelled()

        progress.check = check  # type: ignore[attr-defined]  # see cancel_check

        try:
            fn(progress)
        except JobCancelled:
            self._finalize(job_id, "cancelled", None)
        except Exception as exc:  # noqa: BLE001 - job failures are data
            if classify(exc) != "said":  # one with words for the user explains itself
                log.error("%s job %s (project %s) failed", job.kind, job_id, job.project_id, exc_info=exc)
            self._finalize(job_id, "failed", f"{type(exc).__name__}: {getattr(exc, 'job_error_text', exc)}", classify(exc))
        else:
            self._finalize(job_id, "done", None)

    def _finalize(self, job_id: str, status: str, error: str | None, code: ErrorCode | None = None) -> None:
        with self._lock:
            job = self._jobs[job_id]
            job.status = status  # type: ignore[assignment]
            job.error = error
            job.error_code = code
            if status == "done":
                job.progress = 1.0
            self._finish(job)
            snapshot = job.model_copy()
        self._fire_done(snapshot)

    def _fire_done(self, job: Job) -> None:
        with self._lock:
            cbs = self._done_callbacks.pop(job.id, [])
            if not cbs:
                return
        try:
            for cb in cbs:
                self._call(cb, job)
        finally:
            with self._lock:
                n = self._settling.pop(job.id) - 1
                if n:
                    self._settling[job.id] = n

    @staticmethod
    def _call(cb: Callable[[Job], None], job: Job) -> None:
        try:
            cb(job)
        except Exception:  # noqa: BLE001 - a bad callback must not kill the worker
            log.exception("on_done callback failed for job %s", job.id)
