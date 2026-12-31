"""Take back what an AI changed, the way the app's own ⌘Z takes back what the user changed.

The engine keeps no history of its own: each screen remembers how to take its changes back. An AI has no screen, so what
its change touched is kept here, as it was before and after. The Timeline hears of each step ("ai_step") and puts it in
its own undo line; `undo_last_change` is the same for the AI. Kept until BoothSync closes.

Covered: the drops and songs, the cuts of the set and of every clip, Motion, color, clips and the export settings, a
camera's name, role, mount and Motion, a room sound's name and distance, the project's name and size, the tracklist, and
what was taken out of the project. Not covered: importing, syncing, how a camera was filmed, and saved files.
"""
from __future__ import annotations

import itertools
import json
import threading
from collections import deque
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, TypeVar

from boothsync.api.edit_service import EditService
from boothsync.api.services import ApiError
from boothsync.edit import store as edit_store
from boothsync.edit.models import Edit
from boothsync.project.models import Project

T = TypeVar("T")
MOST = 50  # steps kept for a project
FIELDS = ("analysis_overrides", "edit_settings", "effect_settings", "export_settings", "clips", "vertical_framing", "clip_crowd",
          "clip_video", "colour_match", "colour_look", "grade", "colour_files")
MORE = ("name", "settings", "tracklist")  # read only for a step that changes them: the app's own work writes them too
CAMERA = ("label", "role", "motion", "zoom", "motion_pct", "full_set", "mic_distance_m")
ROOM = ("label", "mic_distance_m")

# "p:<field>", "c:<camera id>", "r:<room sound id>", "e:" (the set's cuts) or "e:<clip id>" -> what it holds
State = dict[str, Any]


def gone(detail: str) -> ApiError:
    return ApiError(404, {"error": "step_gone", "detail": detail})


@dataclass
class Own:
    """A change with a way back of its own (something taken out and put back), in place of what the project held."""

    undo: Callable[[], None]
    redo: Callable[[], None]


@dataclass
class Step:
    n: int
    label: str
    before: State
    after: State
    undone: bool = False
    own: Own | None = None

    def said(self) -> dict:
        return {"n": self.n, "label": self.label, "undone": self.undone}


@dataclass
class Steps:
    """Every project's steps. One for the app (app.state.ai_steps)."""

    es: EditService
    _kept: dict[str, deque[Step]] = field(default_factory=dict)
    _locks: dict[str, threading.RLock] = field(default_factory=dict)
    _guard: threading.Lock = field(default_factory=threading.Lock)
    _count: Any = field(default_factory=lambda: itertools.count(1))

    def lock(self, pid: str) -> threading.RLock:
        """One change by an AI at a time in a project: what one touched is told apart from what the next did."""
        with self._guard:
            return self._locks.setdefault(pid, threading.RLock())

    def list(self, pid: str) -> list[dict]:
        with self._guard:
            return [s.said() for s in self._kept.get(pid, ())]

    def change(self, pid: str, label: str, run: Callable[[], T], more: tuple[str, ...] = ()) -> T:
        """`more`: which of MORE it may change."""
        with self.recording(pid, label, more):
            return run()

    def add(self, pid: str, label: str, own: Own) -> None:
        """A change made already, with a way back of its own."""
        self._keep(pid, Step(next(self._count), label, {}, {}, own=own))

    def _keep(self, pid: str, step: Step) -> None:
        with self._guard:
            self._kept.setdefault(pid, deque(maxlen=MOST)).append(step)
        self._tell(pid, step)

    @contextmanager
    def recording(self, pid: str, label: str, more: tuple[str, ...] = ()):
        with self.lock(pid):
            before = self._read(pid, more)
            try:
                yield
            finally:  # one that failed half way may have changed something all the same
                after = self._read(pid, more)
                keys = [k for k in {*before, *after} if before.get(k) != after.get(k)]
                if keys:
                    self._keep(pid, Step(next(self._count), label, {k: before.get(k) for k in keys}, {k: after.get(k) for k in keys}))

    def last(self, pid: str) -> Step | None:
        with self._guard:
            return next((s for s in reversed(self._kept.get(pid, ())) if not s.undone), None)

    def move(self, pid: str, n: int, undo: bool) -> dict:
        """Take step `n` back, or make it again. 404 step_gone when it is already so, or something it touched was
        changed since: the later change isn't written over."""
        with self.lock(pid):
            with self._guard:
                step = next((s for s in self._kept.get(pid, ()) if s.n == n), None)
            if step is None or step.undone is undo:
                raise gone("That change can't be taken back any more." if undo else "That change can't be made again any more.")
            if step.own is not None:
                (step.own.undo if undo else step.own.redo)()
                return self._moved(pid, step, undo)
            have, want = (step.after, step.before) if undo else (step.before, step.after)
            with self.es.project_lock(pid):
                now = self._read(pid, tuple(f for f in MORE if f"p:{f}" in have))
                if any(_plain(k, now.get(k)) != _plain(k, have.get(k)) for k in have):
                    raise gone(f"{step.label}: something it changed was changed again since, so it stays.")
                self._write(pid, want)
            return self._moved(pid, step, undo)

    def _moved(self, pid: str, step: Step, undo: bool) -> dict:
        step.undone = undo
        self.es.svc.jobs.publish_project_changed(pid)
        self._tell(pid, step)
        return step.said()

    def _tell(self, pid: str, step: Step) -> None:
        self.es.svc.jobs.announce({"type": "ai_step", "project_id": pid, **step.said()})

    # -- what a project holds ------------------------------------------------------

    def _read(self, pid: str, more: tuple[str, ...] = ()) -> State:
        p = self.es.svc.load(pid)
        out: State = {f"p:{f}": p.__dict__[f] if p.__dict__[f] is None else _dump(p.__dict__[f]) for f in (*FIELDS, *more)}
        out |= {f"c:{c.id}": {f: getattr(c, f) for f in CAMERA} for c in p.cameras}
        out |= {f"r:{x.id}": {f: getattr(x, f) for f in ROOM} for x in p.room_sounds}
        folder = self.es.svc.store.project_dir(pid)
        for key, path in [("e:", edit_store.edit_path(folder)), *((f"e:{c.id}", edit_store.clip_edit_path(folder, c.id)) for c in p.clips)]:
            text = _text(path)
            if text is not None:
                out[key] = text
        return out

    def _write(self, pid: str, state: State) -> None:
        folder = self.es.svc.store.project_dir(pid)
        fields = {k[2:]: v for k, v in state.items() if k.startswith("p:")}

        def put(p: Project) -> None:
            if fields:
                new = Project.model_validate(p.model_dump(mode="json") | fields)
                saved = {c.id: c.last_export for c in p.clips}
                for c in new.clips:  # what was saved since was saved
                    c.last_export = saved.get(c.id, c.last_export)
                lasts = {f: getattr(p.export_settings, f) for f in type(p.export_settings).model_fields if f.startswith("last_")}
                new.export_settings = new.export_settings.model_copy(update=lasts)
                for f in fields:
                    setattr(p, f, getattr(new, f))
            for cam in p.cameras:  # one taken out since is left out
                for f, v in (state.get(f"c:{cam.id}") or {}).items():
                    setattr(cam, f, v)
            for room in p.room_sounds:
                for f, v in (state.get(f"r:{room.id}") or {}).items():
                    setattr(room, f, v)

        self.es.svc.mutate(pid, put)
        if "name" in fields:
            self.es.svc.store.rename_in_registry(pid, fields["name"])
        for key, text in state.items():
            if not key.startswith("e:"):
                continue
            clip = key[2:] or None
            if text is not None:
                edit_store.save_edit(folder, Edit.model_validate_json(text), clip)
            elif clip is not None:
                edit_store.move_clip_edit_aside(folder, clip)
            else:
                edit_store.edit_path(folder).unlink(missing_ok=True)  # there were no cuts yet; a redo has them


def _dump(v: Any) -> Any:
    if isinstance(v, list):
        return [_dump(x) for x in v]
    if isinstance(v, dict):
        return {k: _dump(x) for k, x in v.items()}
    return v.model_dump(mode="json") if hasattr(v, "model_dump") else v


def _text(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return None


def _plain(key: str, value: Any) -> Any:
    """What counts as the user's or the AI's own: not what the engine works out again by itself (where the zooms
    land, a clip's last save)."""
    if value is None:
        return None
    if key.startswith("e:"):
        return [[s.get(k) for k in ("start", "end", "camera_id", "locked", "motion", "grade", "grade_to", "look", "aim", "framing")]
                for s in json.loads(value)["shots"]]
    if key == "p:clips":
        return [{k: v for k, v in c.items() if k != "last_export"} for c in value]
    if key == "p:export_settings":
        return {k: v for k, v in value.items() if not k.startswith("last_")}
    if key == "p:tracklist":  # where each track plays is found afterwards
        return [[t.get(k) for k in ("title", "artist")] for t in value["tracks"]]
    return value
