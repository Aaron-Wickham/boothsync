"""The edit behind the HTTP routes: generate, settings, shot operations and the view.

Composed with `Services` (project access, jobs, the analysis cache) so services.py does not grow.
Every route answers with the same view (`EditService.view`).
"""
from __future__ import annotations

import secrets
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Literal, Union

import numpy as np
from pydantic import BaseModel, Field

from setcut.analysis.effective import EffectiveAnalysis, effective_analysis
from setcut.analysis.store import is_current
from setcut.api.services import ApiError, Services
from setcut.edit import store
from setcut.edit.footage import CamTrack, covers, footage_tracks, recording_spans
from setcut.edit.generate import alive_over, generate, reroll_range, restat
from setcut.edit.models import Edit, EditNote, Shot
from setcut.edit.video import VideoAnalysis, load_video
from setcut.project.models import EditSettings, Project

EPS = 1e-6
KEPT_NOTES = ("zero_only", "lock_dropped")
UNREADABLE = {"code": "edit_unreadable",
              "text": "The saved edit could not be read. Update the edit to make a new one; the old file is kept."}
GROUP_FLAGS = {"no_footage", "held_ratio", "only_footage"}


class InvalidOp(Exception):
    def __init__(self, index: int, detail: str):
        super().__init__(detail)
        self.index, self.detail = index, detail


class LockOp(BaseModel):
    op: Literal["lock"]
    start: float
    end: float


class UnlockOp(BaseModel):
    op: Literal["unlock"]
    start: float
    end: float


class SetCameraOp(BaseModel):
    op: Literal["set_camera"]
    t: float
    camera_id: str


class RestoreOp(BaseModel):
    op: Literal["restore"]
    edit: Edit


ShotOp = Annotated[Union[LockOp, UnlockOp, SetCameraOp, RestoreOp], Field(discriminator="op")]


class ShotOpsBody(BaseModel):
    ops: list[ShotOp]


class Range(BaseModel):
    start: float
    end: float


class GenerateBody(BaseModel):
    reroll: Range | Literal["all"] | None = None
    keep_seed: bool = False


def _mmss(t: float) -> str:
    t = max(0.0, t)
    return f"{int(t // 60)}:{int(t % 60):02d}"


@dataclass
class Ctx:
    project: Project
    project_dir: Path
    a: EffectiveAnalysis | None
    blocked: str | None
    videos: dict[str, VideoAnalysis | None]
    recs: dict[str, tuple[float, float]]
    hash: str
    settings: EditSettings


class EditService:
    def __init__(self, svc: Services):
        self.svc = svc
        self._locks: dict[str, threading.Lock] = {}
        self._guard = threading.Lock()

    def _lock(self, pid: str) -> threading.Lock:
        with self._guard:
            return self._locks.setdefault(pid, threading.Lock())

    # ------------------------------------------------------------ context

    def _ctx(self, pid: str) -> Ctx:
        svc = self.svc
        project = svc.load(pid)
        pdir = svc.store.project_dir(pid)
        recs = recording_spans(project)
        settings = store.project_settings(project)
        try:
            stored = svc.stored_analysis(pid)
        except ApiError:
            stored = None
        master = project.master_audio
        a = None
        if stored is not None and master is not None and is_current(stored, master):
            a = effective_analysis(stored, project.analysis_overrides)
        videos: dict[str, VideoAnalysis | None] = {}
        for cam in project.cameras:
            for rec in cam.recordings:
                if rec.id in recs:
                    videos[rec.id] = (load_video(pdir, rec.id, Path(rec.proxy_path))
                                      if rec.proxy_path else None)
        blocked = "no_analysis" if a is None else ("no_synced_camera" if not recs else None)
        h = store.inputs_hash(a, project, videos) if a is not None else ""
        return Ctx(project, pdir, a, blocked, videos, recs, h, settings)

    @staticmethod
    def _tracks(c: Ctx) -> list[CamTrack]:
        assert c.a is not None
        return footage_tracks(c.project, c.videos, np.array([b.t for b in c.a.grid.beats], float))

    @staticmethod
    def _require_ready(c: Ctx) -> None:
        if c.blocked == "no_analysis":
            raise ApiError(409, {"error": "no_analysis",
                                 "detail": "Wait for the music analysis to finish, then try again."})
        if c.blocked == "no_synced_camera":
            raise ApiError(409, {"error": "no_synced_camera",
                                 "detail": "Sync at least one camera before making an edit."})

    # ------------------------------------------------------------ footage status

    def _footage(self, pid: str, c: Ctx) -> dict[str, str]:
        jobs = [j for j in self.svc.jobs.list(pid) if j.kind == "video"]
        out: dict[str, str] = {}
        for cam in c.project.cameras:
            for rec in cam.recordings:
                if not rec.proxy_path or not Path(rec.proxy_path).is_file():
                    out[rec.id] = "no_proxy"
                    continue
                if load_video(c.project_dir, rec.id, Path(rec.proxy_path)) is not None:
                    out[rec.id] = "done"
                    continue
                mine = [j for j in jobs if j.target == rec.id]
                last = mine[-1] if mine else None
                if last is not None and last.status == "running":
                    out[rec.id] = "running"
                elif last is not None and last.status == "failed":
                    out[rec.id] = "failed"
                else:
                    out[rec.id] = "pending"
        return out

    def _queue_footage(self, pid: str) -> None:
        """Queue a footage check for each recording that lacks one, like `Services.video_if_needed`,
        except a recording whose newest check failed: polling this route must not retry it forever
        (POST /jobs/{id}/retry does)."""
        project = self.svc.load(pid)
        newest: dict[str, str] = {}
        for j in self.svc.jobs.list(pid):
            if j.kind == "video":
                newest[j.target] = j.status
        for cam in project.cameras:
            for rec in cam.recordings:
                if newest.get(rec.id) != "failed":
                    self.svc._video_if_needed_rec(pid, rec.id)

    # ------------------------------------------------------------ view

    def view(self, pid: str, *, check_footage: bool = False) -> dict:
        """{status, edit, settings, footage, blocked_reason, warning}. `edit` carries notes with
        camera labels, never ids."""
        if check_footage:
            self._queue_footage(pid)
        c = self._ctx(pid)
        edit, unreadable = store.read_edit(c.project_dir)
        if c.blocked:
            status = "blocked"
        elif edit is None:
            status = "none"
        elif edit.inputs_hash != c.hash:
            status = "stale"
        else:
            status = "ready"
        return {
            "status": status,
            "edit": self._edit_json(edit, c.project) if edit is not None else None,
            "settings": c.settings.model_dump(mode="json"),
            "footage": self._footage(pid, c),
            "blocked_reason": c.blocked,
            "warning": UNREADABLE if unreadable else None,
        }

    @staticmethod
    def _edit_json(edit: Edit, project: Project) -> dict:
        labels = {cam.id: cam.label for cam in project.cameras}
        out = edit.model_dump(mode="json")
        for note in out["notes"]:
            cid = note.get("camera_id")
            if cid and cid in note["text"]:
                note["text"] = note["text"].replace(cid, labels.get(cid, "a removed camera"))
        return out

    # ------------------------------------------------------------ generate

    @staticmethod
    def _lock_valid(s: Shot, c: Ctx) -> bool:
        if s.end <= s.start or s.start >= c.a.duration_s - EPS or s.end > c.a.duration_s + EPS:
            return False
        cams = {cam.id: {r.id for r in cam.recordings} for cam in c.project.cameras}
        if s.camera_id is not None and s.camera_id not in cams:
            return False
        if s.recording_id is not None:
            return s.camera_id is not None and s.recording_id in cams[s.camera_id] and s.recording_id in c.recs
        return True

    def _fixed(self, prev: Edit | None, c: Ctx, window: Range | None) -> tuple[list[Shot], list[EditNote]]:
        """Shots kept as they are, and a note for each locked shot that cannot be kept."""
        if prev is None:
            return [], []
        keep = reroll_range(prev, window.start, window.end) if window is not None \
            else [s for s in prev.shots if s.locked]
        fixed, notes = [], []
        for s in keep:
            if self._lock_valid(s, c):
                fixed.append(s)
            elif s.locked:
                notes.append(EditNote(code="lock_dropped", text=(
                    f"The locked shot at {_mmss(s.start)} lost its camera or footage, so it was unlocked "
                    "and cut again. Lock the new shot if you want to keep it.")))
        return fixed, notes

    def generate(self, pid: str, body: GenerateBody) -> dict:
        with self._lock(pid):
            c = self._ctx(pid)
            self._require_ready(c)
            prev, unreadable = store.read_edit(c.project_dir)
            window = body.reroll if isinstance(body.reroll, Range) else None
            if window is not None:
                if prev is None:
                    raise ApiError(409, {"error": "no_edit", "detail": "Make an edit first, then re-roll part of it."})
                if window.end <= window.start:
                    raise ApiError(400, {"error": "invalid_body", "detail": "reroll: end must come after start"})
            fixed, notes = self._fixed(prev, c, window)
            seed = prev.seed if (body.keep_seed and prev is not None and window is None) else secrets.randbits(48)
            self._make(pid, c, seed, fixed, notes, unreadable)
        return self.view(pid, check_footage=True)

    def _make(self, pid: str, c: Ctx, seed: int, fixed: list[Shot], notes: list[EditNote],
              unreadable: bool = False) -> None:
        edit = generate(c.a, self._tracks(c), c.recs, c.settings, seed, c.a.duration_s, fixed, inputs_hash=c.hash)
        edit.notes.extend(notes)
        if unreadable:
            store.set_aside(c.project_dir)
        store.save_edit(c.project_dir, edit)
        self.svc.jobs.publish_project_changed(pid)

    # ------------------------------------------------------------ settings

    def patch_settings(self, pid: str, body: dict) -> dict:
        if not isinstance(body, dict):
            raise ApiError(400, {"error": "invalid_settings", "detail": "Send an object with the settings to change."})
        with self._lock(pid):
            def apply(p: Project) -> None:
                merged = p.edit_settings.model_dump(mode="json") | {
                    k: v for k, v in body.items() if k in EditSettings.model_fields}
                try:
                    p.edit_settings = EditSettings.model_validate(merged)
                except ValueError as exc:
                    err = getattr(exc, "errors", lambda: [{"loc": (), "msg": str(exc)}])()[0]
                    where = ".".join(str(x) for x in err.get("loc", ()))
                    raise ApiError(400, {"error": "invalid_settings", "detail": f"{where}: {err.get('msg')}"}) from None

            self.svc.mutate(pid, apply)
            c = self._ctx(pid)
            prev, _ = store.read_edit(c.project_dir)
            if prev is not None and not c.blocked:
                fixed, notes = self._fixed(prev, c, None)
                self._make(pid, c, prev.seed, fixed, notes)
        return self.view(pid, check_footage=True)

    # ------------------------------------------------------------ shot operations

    def patch_shots(self, pid: str, ops: list) -> dict:
        with self._lock(pid):
            c = self._ctx(pid)
            edit, _ = store.read_edit(c.project_dir)
            if edit is None:
                raise ApiError(409, {"error": "no_edit", "detail": "Make an edit first."})
            self._require_ready(c)
            tracks = self._tracks(c)
            cur = edit.model_copy(deep=True)
            for i, op in enumerate(ops):
                cur = self._apply(i, op, cur, c, tracks)
            settings = store.clean_settings(cur.settings, [cam.id for cam in c.project.cameras])
            stats, gap_notes = restat(c.a, tracks, c.recs, settings, c.a.duration_s, cur.shots)
            kept = [n for n in cur.notes if n.code in KEPT_NOTES]
            cur = cur.model_copy(update={"stats": stats, "notes": gap_notes + kept})
            if cur.settings != c.project.edit_settings:
                restored = cur.settings
                self.svc.mutate(pid, lambda p: setattr(p, "edit_settings", restored))
            store.save_edit(c.project_dir, cur)
            self.svc.jobs.publish_project_changed(pid)
        return self.view(pid, check_footage=True)

    def _apply(self, i: int, op, cur: Edit, c: Ctx, tracks: list[CamTrack]) -> Edit:
        if isinstance(op, (LockOp, UnlockOp)):
            if op.end <= op.start:
                raise InvalidOp(i, "end must come after start")
            hit = False
            shots = []
            for s in cur.shots:
                if s.end > op.start + EPS and s.start < op.end - EPS:
                    hit = True
                    s = s.model_copy(update={"locked": isinstance(op, LockOp)})
                shots.append(s)
            if not hit:
                raise InvalidOp(i, "no shot in that range")
            return cur.model_copy(update={"shots": shots})
        if isinstance(op, SetCameraOp):
            return self._set_camera(i, op, cur, c, tracks)
        return self._restore(i, op.edit, c)

    def _set_camera(self, i: int, op: SetCameraOp, cur: Edit, c: Ctx, tracks: list[CamTrack]) -> Edit:
        track = next((t for t in tracks if t.camera_id == op.camera_id), None)
        if track is None:
            raise InvalidOp(i, "unknown camera")
        idx = next((k for k, s in enumerate(cur.shots) if s.start - EPS <= op.t < s.end - EPS), None)
        if idx is None:
            raise InvalidOp(i, "no shot at that time")
        s = cur.shots[idx]
        rid = covers(track, s.start, s.end, c.recs)
        flags = [f for f in s.flags if f not in GROUP_FLAGS]
        if rid is None:
            flags = ["no_footage", *flags]
            mine = {r.id for cam in c.project.cameras if cam.id == op.camera_id for r in cam.recordings}
            best, best_len = None, 0.0
            for r in sorted(mine & c.recs.keys()):
                lap = min(s.end, c.recs[r][1]) - max(s.start, c.recs[r][0])
                if lap > best_len + EPS:
                    best, best_len = r, lap
            rid = best
        alive = alive_over(track, s.start, s.end) if rid is not None else 0.0
        shots = list(cur.shots)
        shots[idx] = s.model_copy(update={"camera_id": op.camera_id, "recording_id": rid, "locked": True,
                                          "alive": round(alive, 4), "flags": flags})
        return cur.model_copy(update={"shots": shots})

    @staticmethod
    def _restore(i: int, e: Edit, c: Ctx) -> Edit:
        shots = e.shots
        if not shots:
            raise InvalidOp(i, "edit has no shots")
        cams = {cam.id for cam in c.project.cameras}
        recs = {r.id for cam in c.project.cameras for r in cam.recordings}
        if abs(shots[0].start) > EPS or abs(shots[-1].end - c.a.duration_s) > 1e-3:
            raise InvalidOp(i, f"shots must run from 0 to {c.a.duration_s:.3f}")
        for k, s in enumerate(shots):
            if s.end <= s.start:
                raise InvalidOp(i, f"shot {k} ends before it starts")
            if k and abs(s.start - shots[k - 1].end) > EPS:
                raise InvalidOp(i, f"shots {k - 1} and {k} are not contiguous or not sorted")
            if s.camera_id is not None and s.camera_id not in cams:
                raise InvalidOp(i, f"shot {k}: unknown camera")
            if s.recording_id is not None and s.recording_id not in recs:
                raise InvalidOp(i, f"shot {k}: unknown recording")
        return e.model_copy(deep=True)
