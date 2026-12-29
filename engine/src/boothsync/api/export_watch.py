"""Exports as work in progress, and what follows one.

An export (POST /api/projects/{id}/export/premiere, /clips or /fcpxml) is a plain request, not a queued job: it
writes the XML before it answers (a full set takes several seconds with the crowd on). Two things need
to know about it without the export routes (api/export.py) having to say so:

  - GET /api/jobs (the desktop app's question before quitting) counts an export that is under way as
    active work, from the registry here (`ACTIVE`);
  - once an export has written its file, the crowd stems no XML uses any more are deleted
    (boothsync.crowd_prune), off the event loop.

Both come from one ASGI middleware around those routes (`ExportWatch`, added in boothsync.app).
"""
from __future__ import annotations

import itertools
import logging
import re
import threading
import time
from dataclasses import dataclass, field

import anyio

from boothsync.crowd_prune import prune_crowd_stems

log = logging.getLogger(__name__)

_ROUTE = re.compile(r"^/api/projects/([^/]+)/export/(premiere|clips|fcpxml)/?$")
TITLES = {"premiere": "Exporting to Premiere", "clips": "Exporting clips", "fcpxml": "Exporting for your editor"}


@dataclass
class ActiveExport:
    id: str
    project_id: str
    what: str  # "premiere" | "clips" | "fcpxml"
    started: float = field(default_factory=time.time)
    step: str = ""  # what it is doing now, in a word or two ("Crowd sound"); "" before the first
    progress: float = 0.0  # 0..1 over the whole export

    @property
    def title(self) -> str:
        return TITLES.get(self.what, "Exporting")


class ExportRegistry:
    """The exports under way in this engine, by a made-up id ("export-3")."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._live: dict[str, ActiveExport] = {}
        self._ids = itertools.count(1)

    def start(self, project_id: str, what: str) -> ActiveExport:
        with self._lock:
            e = ActiveExport(id=f"export-{next(self._ids)}", project_id=project_id, what=what)
            self._live[e.id] = e
            return e

    def finish(self, export_id: str) -> None:
        with self._lock:
            self._live.pop(export_id, None)

    def report(self, project_id: str, what: str, step: str, progress: float) -> None:
        """What a running export of the project is doing (GET .../export/progress reads it)."""
        with self._lock:
            for e in self._live.values():
                if e.project_id == project_id and e.what == what:
                    e.step, e.progress = step, max(e.progress, min(1.0, max(0.0, progress)))

    def active(self, project_id: str | None = None) -> list[ActiveExport]:
        with self._lock:
            return [e for e in self._live.values() if project_id is None or e.project_id == project_id]


ACTIVE = ExportRegistry()


def prune_after_export(app, project_id: str, registry: ExportRegistry = ACTIVE) -> int:
    """The project's unused crowd stems, unless another export of it is still under way (its new stem
    isn't in an XML yet). Never raises: housekeeping must not turn a written export into an error."""
    if registry.active(project_id):
        return 0
    try:
        return prune_crowd_stems(app.state.store.project_dir(project_id))
    except Exception:  # an unknown or offline project, a registry that can't be read
        log.warning("crowd stems not pruned for %s", project_id, exc_info=True)
        return 0


class ExportWatch:
    """Pure ASGI: registers an export while its request runs; after a 2xx answer prunes the stems."""

    def __init__(self, app, registry: ExportRegistry = ACTIVE):
        self.app = app
        self.registry = registry

    async def __call__(self, scope, receive, send):
        m = _ROUTE.match(scope.get("path", "")) if scope.get("type") == "http" and scope.get("method") == "POST" else None
        if m is None:
            return await self.app(scope, receive, send)
        project_id, what = m.group(1), m.group(2)
        status: list[int] = []

        async def send_watch(message):
            if message["type"] == "http.response.start":
                status.append(message["status"])
            await send(message)

        entry = self.registry.start(project_id, what)
        try:
            await self.app(scope, receive, send_watch)
        finally:
            self.registry.finish(entry.id)
        if status and 200 <= status[0] < 300:
            await anyio.to_thread.run_sync(prune_after_export, scope["app"], project_id, self.registry)
