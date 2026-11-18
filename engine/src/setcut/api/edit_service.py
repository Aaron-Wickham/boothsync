"""The edit behind the HTTP routes: generate, settings, shot operations and the view.

Composed with `Services` (project access, jobs, the analysis cache) so services.py does not grow.
Every route answers with the same view (`EditService.view`).
"""
from __future__ import annotations

import secrets
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any, Literal, Union

import numpy as np
from pydantic import BaseModel, Field

from setcut.analysis.effective import EffectiveAnalysis, _containing, effective_analysis
from setcut.analysis.features import BarFeatures
from setcut.analysis.store import is_current
from setcut.api.services import ApiError, Services
from setcut.edit import store
from setcut.edit.effects import effects_hash, place_effects
from setcut.edit.footage import CamTrack, covers, footage_tracks, most_overlap, recording_spans
from setcut.edit.generate import alive_over, generate, reroll_range, restat
from setcut.edit.models import Edit, EditNote, Shot
from setcut.edit.video import VideoAnalysis, load_video
from setcut.project.models import EditSettings, EffectSetting, EffectSettings, Project

EPS = 1e-6
KEPT_NOTES = ("zero_only", "lock_dropped")
UNREADABLE = {"code": "edit_unreadable",
              "text": "The saved edit could not be read. Update the edit to make a new one; the old file is kept."}
GROUP_FLAGS = {"no_footage", "held_ratio", "only_footage"}


class InvalidOp(Exception):
    """`reason`: a plain-words refusal the UI can show as it is (None for a malformed op)."""

    def __init__(self, index: int, detail: str, reason: str | None = None):
        super().__init__(detail)
        self.index, self.detail, self.reason = index, detail, reason


LAST_CUT = "That's the last cut."
NEXT_SHORT = "The next cut would be shorter than a beat."
PREV_SHORT = "The cut before would be shorter than a beat."
CROSS_SONG = "A cut can't cross into the next song."
SPLIT_SHORT = "Too short to split."
NO_BEAT = "There's no beat there."
NO_CUT = "There's no cut there."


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


class SetLengthOp(BaseModel):
    """The shot at `t` gets exactly `beats` grid beats: its end edge moves, the next shot absorbs it."""
    op: Literal["set_length"]
    t: float
    beats: int = Field(ge=1)


class MoveEdgeOp(BaseModel):
    """The cut edge within half a beat of `t` moves to the beat nearest `to`."""
    op: Literal["move_edge"]
    t: float
    to: float


class SplitOp(BaseModel):
    """The shot at `t` splits at the beat nearest `t`."""
    op: Literal["split"]
    t: float


class MergeNextOp(BaseModel):
    """The shot at `t` absorbs the next one, keeping its own camera."""
    op: Literal["merge_next"]
    t: float


class SetMotionOp(BaseModel):
    """The shot at `t` gets its own Motion (None clears it: the settings apply again); it is locked."""
    op: Literal["set_motion"]
    t: float
    motion: EffectSetting | None


ShotOp = Annotated[Union[LockOp, UnlockOp, SetCameraOp, RestoreOp, SetLengthOp, MoveEdgeOp, SplitOp, MergeNextOp,
                         SetMotionOp],
                   Field(discriminator="op")]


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
    bars: list[BarFeatures]
    fx: EffectSettings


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
        bars = list(stored.features) if stored is not None else []
        return Ctx(project, pdir, a, blocked, videos, recs, h, settings, bars, project.effect_settings)

    def context(self, pid: str) -> Ctx:
        """The project, its current analysis and the inputs hash, whatever the edit's state."""
        return self._ctx(pid)

    def current(self, pid: str) -> tuple[Edit, Ctx]:
        """The edit as the view shows it (effects placed again when out of date), with its context.
        409 no_analysis / no_synced_camera / no_edit / edit_stale otherwise."""
        c = self._ctx(pid)
        self._require_ready(c)
        edit, _ = store.read_edit(c.project_dir)
        if edit is None:
            raise ApiError(409, {"error": "no_edit", "detail": "Make an edit first, then export."})
        if self._effects_stale(edit, c):
            edit, c = self._replace_effects(pid, edit, c)
        if edit is None or edit.inputs_hash != c.hash:
            raise ApiError(409, {"error": "edit_stale",
                                 "detail": "The edit is out of date. Update the edit, then export."})
        return edit, c

    @staticmethod
    def _with_effects(edit: Edit, c: Ctx, *, keep_matching: bool = False) -> Edit:
        """The edit with its effects placed for the current song map and effect settings. Pure on the
        cut (camera, edges, lock, flags) and on `inputs_hash`: only `effects` and `effects_hash` move.
        With `keep_matching`, effects that already carry the current hash are kept as they are."""
        assert c.a is not None
        h = effects_hash(c.a, c.bars, c.fx, edit.shots)
        if keep_matching and edit.effects_hash == h:
            return edit
        return edit.model_copy(update={"shots": place_effects(edit.shots, c.a, c.bars, c.fx), "effects_hash": h})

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

    # ------------------------------------------------------------ view

    def view(self, pid: str, *, check_footage: bool = False) -> dict:
        """{status, edit, settings, footage, blocked_reason, warning}. `edit` carries notes with
        camera labels, never ids."""
        if check_footage:
            self.svc.video_if_needed(pid, skip_failed=True)
        c = self._ctx(pid)
        edit, unreadable = store.read_edit(c.project_dir)
        if edit is not None and c.a is not None and self._effects_stale(edit, c):
            edit, c = self._replace_effects(pid, edit, c)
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
            "effects": c.fx.model_dump(mode="json"),
            "footage": self._footage(pid, c),
            "blocked_reason": c.blocked,
            "warning": UNREADABLE if unreadable else None,
        }

    @staticmethod
    def _effects_stale(edit: Edit, c: Ctx) -> bool:
        return edit.effects_hash != effects_hash(c.a, c.bars, c.fx, edit.shots)

    def _replace_effects(self, pid: str, edit: Edit, c: Ctx) -> tuple[Edit | None, Ctx]:
        """The song map or effect settings moved since the effects were placed: place them again and
        save, under the project lock, whatever the edit's status. Never touches the cut or `inputs_hash`."""
        with self._lock(pid):
            c = self._ctx(pid)
            cur, _ = store.read_edit(c.project_dir)
            if cur is not None and c.a is not None and self._effects_stale(cur, c):
                cur = self._with_effects(cur, c)
                store.save_edit(c.project_dir, cur)
            return cur, c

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
                    f"The locked cut at {_mmss(s.start)} lost its camera or footage, so it was unlocked "
                    "and cut again. Lock the new cut if you want to keep it.")))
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
        edit = self._with_effects(edit, c)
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
                for kind, o in p.edit_settings.kind_overrides.items():
                    if o.ramp is not None and kind != "build":
                        raise ApiError(400, {"error": "invalid_settings",
                                             "detail": f"kind_overrides.{kind}.ramp: only a build has a ramp"})

            self.svc.mutate(pid, apply)
            c = self._ctx(pid)
            prev, _ = store.read_edit(c.project_dir)
            if prev is not None and not c.blocked:
                fixed, notes = self._fixed(prev, c, None)
                self._make(pid, c, prev.seed, fixed, notes)
        return self.view(pid, check_footage=True)

    # ------------------------------------------------------------ effects

    def patch_effects(self, pid: str, body: Any) -> dict:
        """Save a partial EffectSettings (any kind; `parts`, `songs` replace the list, `kinds` the dict) and re-place the effects
        on the current edit. The cut, its status and `inputs_hash` are untouched."""
        if not isinstance(body, dict):
            raise ApiError(400, {"error": "invalid_body", "detail": "Send an object with the effect settings to change."})
        with self._lock(pid):
            def apply(p: Project) -> None:
                merged = p.effect_settings.model_dump(mode="json") | {
                    k: v for k, v in body.items() if k in EffectSettings.model_fields}
                try:
                    p.effect_settings = EffectSettings.model_validate(merged)
                except ValueError as exc:
                    err = getattr(exc, "errors", lambda: [{"loc": (), "msg": str(exc)}])()[0]
                    where = ".".join(str(x) for x in err.get("loc", ()))
                    raise ApiError(400, {"error": "invalid_body", "detail": f"{where}: {err.get('msg')}"}) from None

            self.svc.mutate(pid, apply)
            c = self._ctx(pid)
            prev, _ = store.read_edit(c.project_dir)
            if prev is not None and c.a is not None:
                store.save_edit(c.project_dir, self._with_effects(prev, c))
        return self.view(pid, check_footage=True)

    # ------------------------------------------------------------ shot operations

    def patch_shots(self, pid: str, ops: list) -> dict:
        with self._lock(pid):
            c = self._ctx(pid)
            edit, unreadable = store.read_edit(c.project_dir)
            if edit is None:
                if unreadable:
                    raise ApiError(409, {"error": "edit_unreadable",
                                         "detail": "The saved edit couldn't be read. Generate edit to make a new one."})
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
            cur = self._with_effects(cur, c, keep_matching=True)  # a restored edit keeps its effects only if current
            if any(isinstance(op, RestoreOp) for op in ops) and cur.settings != c.project.edit_settings:
                restored = cur.settings  # undo / redo carries its settings; other ops never touch them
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
        if isinstance(op, SetMotionOp):
            idx = next((k for k, s in enumerate(cur.shots) if s.start - EPS <= op.t < s.end - EPS), None)
            if idx is None:
                raise InvalidOp(i, "no shot at that time", NO_CUT)
            shots = list(cur.shots)
            shots[idx] = shots[idx].model_copy(update={"motion": op.motion, "locked": shots[idx].locked or op.motion is not None})
            return cur.model_copy(update={"shots": shots})
        if isinstance(op, (SetLengthOp, MoveEdgeOp, SplitOp, MergeNextOp)):
            out = _Edges(i, cur, c, tracks).apply(op)
            _check_contiguous(out, c)
            return out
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
            mine = [r.id for cam in c.project.cameras if cam.id == op.camera_id for r in cam.recordings]
            rid = most_overlap(mine, c.recs, s.start, s.end)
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
        owned = {cam.id: {r.id for r in cam.recordings} for cam in c.project.cameras}
        recs = set().union(*owned.values()) if owned else set()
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
            if s.recording_id is not None and s.recording_id not in owned.get(s.camera_id, ()):
                raise InvalidOp(i, f"shot {k}: recording does not belong to its camera")
        return e.model_copy(deep=True)


def _check_contiguous(e: Edit, c: Ctx) -> None:
    """An edge op must leave the edit contiguous from 0 to the set's end: a bug otherwise (500)."""
    sh = e.shots
    ok = bool(sh) and abs(sh[0].start) <= EPS and abs(sh[-1].end - c.a.duration_s) <= 1e-3 and all(
        s.end > s.start for s in sh) and all(abs(x.end - y.start) <= EPS for x, y in zip(sh, sh[1:]))
    if not ok:
        raise RuntimeError("shot op left the edit non-contiguous")


class _Edges:
    """Hand edits of a shot's edges (set_length, move_edge, split, merge_next). Every edge lands on
    a grid beat (any confidence: the user places it); a shot's length is the grid beats in
    [start, end). Each op locks the shots whose start or end it changes; a moved or new edge is a
    "hand" cut with no rate reason. The result stays contiguous from 0 to the set's end."""

    def __init__(self, i: int, cur: Edit, c: Ctx, tracks: list[CamTrack]):
        assert c.a is not None
        self.i, self.cur, self.c = i, cur, c
        self.by_cam = {t.camera_id: t for t in tracks}
        self.bt = np.array([b.t for b in c.a.grid.beats], float)
        # the songs after the first: an edge may sit on one, never pass over or leave one
        self.song_starts = [s.start for s in c.a.songs[1:]]

    def refuse(self, reason: str):
        return InvalidOp(self.i, reason, reason)

    # ---------------------------------------------------------------- beats

    def first_beat(self, x: float) -> int:
        """Index of the first grid beat at or after x."""
        return int(np.searchsorted(self.bt, x - EPS, "left"))

    def count(self, a: float, b: float) -> int:
        """Grid beats in [a, b)."""
        return max(0, self.first_beat(b) - self.first_beat(a))

    def half_beat(self, k: int) -> float:
        bt = self.bt
        if len(bt) < 2:
            return 0.25
        lo, hi = max(0, k - 1), min(len(bt) - 1, k + 1)
        return float(bt[hi] - bt[lo]) / (2 * (hi - lo))

    def nearest_beat(self, x: float) -> float:
        """The grid beat nearest x, refused when none is within half a beat."""
        bt = self.bt
        if not len(bt):
            raise self.refuse(NO_BEAT)
        k = int(np.clip(np.searchsorted(bt, x), 0, len(bt) - 1))
        if k > 0 and abs(bt[k - 1] - x) <= abs(bt[k] - x):
            k -= 1
        if abs(bt[k] - x) > self.half_beat(k) + EPS:
            raise self.refuse(NO_BEAT)
        return float(bt[k])

    def crosses_song(self, e0: float, e1: float) -> bool:
        """Whether an edge moving from e0 to e1 passes over or leaves a song's start."""
        lo, hi = min(e0, e1), max(e0, e1)
        return any(lo - EPS <= x <= hi + EPS and abs(x - e1) > EPS for x in self.song_starts)

    # ---------------------------------------------------------------- shots

    def at(self, t: float) -> int:
        shots = self.cur.shots
        k = next((k for k, s in enumerate(shots) if s.start - EPS <= t < s.end - EPS), None)
        if k is None and shots and abs(t - shots[-1].end) <= EPS:
            k = len(shots) - 1
        if k is None:
            raise InvalidOp(self.i, "no shot at that time")
        return k

    def refit(self, s: Shot, start: float, end: float, **update) -> Shot:
        """`s` over [start, end), locked: its camera's covering recording, alive and flags for the new span."""
        c = self.c
        flags = [f for f in s.flags if f not in GROUP_FLAGS and f != "held_unsure"]
        rid, alive = s.recording_id, 0.0
        track = self.by_cam.get(s.camera_id) if s.camera_id is not None else None
        if track is None:  # no camera (black), or one with no footage track: no picture
            flags = ["no_footage", *flags]
        else:
            rid = covers(track, start, end, c.recs)
            if rid is None:
                flags = ["no_footage", *flags]
                mine = [r.id for cam in c.project.cameras if cam.id == s.camera_id for r in cam.recordings]
                rid = most_overlap(mine, c.recs, start, end)
            alive = alive_over(track, start, end) if rid is not None and "no_footage" not in flags else 0.0
        if any(min(end, u1) - max(start, u0) > EPS for u0, u1 in c.a.grid.unsure):
            flags.append("held_unsure")
        return s.model_copy(update={"start": start, "end": end, "recording_id": rid, "alive": round(alive, 4),
                                    "flags": flags, "locked": True, **update})

    def hand(self, s: Shot, start: float, end: float) -> Shot:
        """`s` with a new start edge the user placed."""
        part = _containing(self.c.a.parts, start)
        return self.refit(s, start, end, cut="hand", rate=None, level=None, part_id=part.id if part else None)

    def done(self, shots: list[Shot]) -> Edit:
        return self.cur.model_copy(update={"shots": shots})

    def move(self, k: int, e1: float) -> Edit:
        """The edge between shots k and k+1 moves to e1 (a grid beat)."""
        shots = list(self.cur.shots)
        left, right = shots[k], shots[k + 1]
        if self.crosses_song(left.end, e1):
            raise self.refuse(CROSS_SONG)
        if e1 >= right.end - EPS or self.count(e1, right.end) < 1:
            raise self.refuse(NEXT_SHORT)
        if e1 <= left.start + EPS or self.count(left.start, e1) < 1:
            raise self.refuse(PREV_SHORT)
        if abs(e1 - left.end) <= EPS:
            return self.cur
        shots[k] = self.refit(left, left.start, e1)
        shots[k + 1] = self.hand(right, e1, right.end)
        return self.done(shots)

    # ---------------------------------------------------------------- ops

    def apply(self, op) -> Edit:
        if isinstance(op, SetLengthOp):
            k = self.at(op.t)
            if k == len(self.cur.shots) - 1:
                raise self.refuse(LAST_CUT)
            s = self.cur.shots[k]
            j = self.first_beat(s.start) + op.beats
            if j >= len(self.bt):
                nxt = self.cur.shots[k + 1]
                if self.crosses_song(s.end, nxt.end):
                    raise self.refuse(CROSS_SONG)
                raise self.refuse(NEXT_SHORT)
            return self.move(k, float(self.bt[j]))
        if isinstance(op, MoveEdgeOp):
            shots = self.cur.shots
            edges = [(abs(shots[k + 1].start - op.t), k) for k in range(len(shots) - 1)]
            near = min(edges, default=None)
            kb = self.first_beat(op.t)
            if near is None or near[0] > self.half_beat(min(kb, max(0, len(self.bt) - 1))) + EPS:
                raise self.refuse(NO_CUT)
            return self.move(near[1], self.nearest_beat(op.to))
        if isinstance(op, SplitOp):
            k = self.at(op.t)
            s = self.cur.shots[k]
            if self.count(s.start, s.end) < 2:
                raise self.refuse(SPLIT_SHORT)
            b = self.nearest_beat(op.t)
            if b <= s.start + EPS or b >= s.end - EPS or self.count(s.start, b) < 1 or self.count(b, s.end) < 1:
                raise self.refuse(NO_BEAT)  # the nearest beat is this shot's own edge
            shots = list(self.cur.shots)
            shots[k:k + 1] = [self.refit(s, s.start, b), self.hand(s, b, s.end)]
            return self.done(shots)
        k = self.at(op.t)  # merge_next
        if k == len(self.cur.shots) - 1:
            raise self.refuse(LAST_CUT)
        shots = list(self.cur.shots)
        s, nxt = shots[k], shots[k + 1]
        if any(abs(x - nxt.start) <= EPS for x in self.song_starts):
            raise self.refuse(CROSS_SONG)  # the edge it would remove is a song's start
        shots[k:k + 2] = [self.refit(s, s.start, nxt.end)]
        return self.done(shots)
