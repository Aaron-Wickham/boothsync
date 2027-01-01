"""The edit behind the HTTP routes: generate, settings, shot operations and the view.

Composed with `Services` (project access, jobs, the analysis cache) so services.py does not grow.
Every route answers with the same view (`EditService.view`).
"""
from __future__ import annotations

import gc
import secrets
import threading
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Annotated, Any, Literal, Union

import numpy as np
from pydantic import BaseModel, Field

from boothsync.paths import env
from boothsync.analysis.effective import EffectiveAnalysis, _containing
from boothsync.analysis.features import BarFeatures
from boothsync.analysis.store import is_current
from boothsync.api import clip_edit_ops as clip_ops
from boothsync.api.clip_edit_ops import GROUP_FLAGS, Refused, SetFramingOp, SetSpanOp, fit_footage
from boothsync.api.services import ApiError, Services
from boothsync.edit import before, guard, motion_presets, store
from boothsync.edit import people as people_mod
from boothsync.edit.continuity import check_edit
from boothsync.edit.clip_edit import clip_inputs_hash
from boothsync.edit.effects import anchors_of, effects_hash, place_effects
from boothsync.edit.picture import ensure_picture
from boothsync.edit.footage import PERSON_ROLES, CamTrack, covers, footage_tracks, most_overlap, recording_spans, recording_owner
from boothsync.edit.generate import BeatGrid, alive_over, reroll_range, reroll_window, rescored, restat, same_cut
from boothsync.edit.models import Edit, EditNote, Reroll, Shot
from boothsync.edit.video import VideoAnalysis, load_video, video_path
from boothsync.export.common import not_carried
from boothsync.project.grading import Grade
from boothsync.project.models import Clip, ColourLook, EditSettings, EffectSetting, EffectSettings, Project, camera_zoom, framing_for, Aim
from boothsync.set_clock import clock, within_set, zero_of
from boothsync.angles import is_360

EPS = 1e-6
KEPT_NOTES = ("zero_only", "lock_dropped", "fresh_not_copied", "cut_dropped")
UNREADABLE = {"code": "edit_unreadable",
              "text": "The saved edit could not be read. Update the edit to make a new one; the old file is kept."}
REROLL_TRIES = 8  # seeds a range re-cut goes through until the range comes out different


# A recording's analysis, parsed: every route here reads each one several times over (the context,
# the footage status, the view after a change) and the files are megabytes of JSON. Kept per file
# and read again only when the file or its proxy changed.
_parsed: dict[tuple[str, str], tuple[tuple, Any]] = {}
# recording id -> (its people check, who the user said the DJ is, where the DJ stands)
_anchor_of: dict[str, tuple[Any, tuple, tuple[float, float] | None]] = {}
_parsed_guard = threading.Lock()
_reading: dict[tuple[str, str], threading.Lock] = {}  # held while a file is being parsed


def _stamp(path: Path, proxy: Path) -> tuple | None:
    """What a parsed analysis depends on: the file as written and the proxy it was made from."""
    try:
        st = path.stat()
        return st.st_mtime_ns, st.st_size, str(proxy), Path(proxy).stat().st_mtime_ns
    except OSError:
        return None


def _cached(kind: str, path: Path, proxy: Path, load):
    """`load()` unless this file was already parsed as it is now."""
    stamp = _stamp(path, proxy)
    if stamp is None:
        return load()  # missing: nothing to parse, and nothing worth keeping
    key = (kind, str(path))
    with _parsed_guard:
        hit = _parsed.get(key)
        reading = _reading.setdefault(key, threading.Lock())
    if hit is not None and hit[0] == stamp:
        return hit[1]
    with reading:  # asked for from several places at once (a project opening): read once, the others wait for it
        with _parsed_guard:
            hit = _parsed.get(key)
        if hit is not None and hit[0] == stamp:
            return hit[1]
        value = load()
        with _parsed_guard:
            _parsed[key] = (stamp, value)
        # A people check is a hundred thousand small objects that stay for good: left to Python's garbage
        # collector, it walks them all every few answers and an undo now and then takes twice as long.
        # Set aside from it here (they are still freed when a newer check replaces them).
        gc.freeze()
    return value


def cached_video(project_dir: Path, rec_id: str, proxy: Path) -> VideoAnalysis | None:
    """`load_video`, parsed once per file."""
    return _cached("video", video_path(project_dir, rec_id), proxy, lambda: load_video(project_dir, rec_id, proxy))


def _dj_picks(project: Project) -> dict[str, tuple[str, tuple]]:
    """Recording id -> (its camera's role, the clicks that say who the DJ is), where there are any."""
    out = {}
    for cam in project.cameras:
        dj = framing_for(project, cam.id).dj
        for rec in cam.recordings:
            pins = tuple((p.t, p.x, p.y) for p in dj if p.rec_id == rec.id)
            if pins:
                out[rec.id] = (cam.role, pins)
    return out


def _anchors(c) -> dict[str, tuple[float, float]]:
    """`anchors_of` the project's people checks, worked out once per check (a check already parsed is one object)
    and choice of who the DJ is (Clips' framing)."""
    out = {}
    picks = _dj_picks(c.project)
    for rid, pa in _people(c).items():
        role, pins = picks.get(rid, ("", ()))
        with _parsed_guard:
            hit = _anchor_of.get(rid)
        if hit is None or hit[0] is not pa or hit[1] != (role, pins):
            hit = (pa, (role, pins), anchors_of({rid: pa}, {rid: pa.track(role, pins)} if pins else None).get(rid))
            with _parsed_guard:
                _anchor_of[rid] = hit
        if hit[2] is not None:
            out[rid] = hit[2]
    return out


def cached_people(project_dir: Path, rec_id: str, proxy: Path):
    """`people.load_people`, parsed once per file."""
    return _cached("people", people_mod.people_path(project_dir, rec_id), proxy,
                   lambda: people_mod.load_people(project_dir, rec_id, proxy))



def _people_prints(project: Project, project_dir: Path, recs) -> dict[str, str]:
    """`people_print` of the people check of each of `recs` that has one."""
    out = {}
    for cam in project.cameras:
        for rec in cam.recordings:
            if rec.id in recs and rec.proxy_path:
                pa = cached_people(project_dir, rec.id, Path(rec.proxy_path))
                if pa is not None:
                    out[rec.id] = people_mod.people_print(pa)
    return out


def _people(c) -> dict:
    """The people checks already made for the recordings (a person camera's alive reads them, every
    camera's drop-opener presence and Motion's aim at the DJ do too)."""
    out = {}
    for cam in c.project.cameras:
        for rec in cam.recordings:
            if rec.id in c.recs and rec.proxy_path:
                pa = cached_people(c.project_dir, rec.id, Path(rec.proxy_path))
                if pa is not None:
                    out[rec.id] = pa
    return out

def _look(c) -> dict:
    """What Motion's styles read besides the settings: where the DJ stands per recording, each camera's role,
    and each camera's zoom cap (never past its own pixels in the sequence: boothsync.edit.guard; none when
    the settings ask for the zoom whatever it costs: EffectSettings.keep_sharp)."""
    return {"dj": _anchors(c), "roles": {cam.id: cam.role for cam in c.project.cameras},
            "caps": _caps(c)}


def _caps(c) -> dict[str, float]:
    return guard.zoom_caps(c.project, guard.SEQ_SIZE_CLIP if c.clip_id is not None else None) if c.fx.keep_sharp else {}


def _motion_info(c, edit: Edit | None) -> dict:
    """What the Motion panel shows besides the settings themselves (view's `motion`)."""
    fx, project = c.fx, c.project
    pid = motion_presets.preset_of(fx)
    name = next((p.name for p in motion_presets.all_presets() if p.id == pid), "Custom")
    sharp = guard.zoom_caps(project, guard.SEQ_SIZE_CLIP if c.clip_id is not None else None)
    factor = camera_zoom(project.cameras)
    return {
        "preset": {"id": pid, "name": name},
        "numbers": motion_presets.numbers_of(fx),
        "overrides": {"kinds": len(fx.kinds), "sections": sum(1 for o in fx.parts if "motion" in o.effects),
                      "songs": len(fx.songs), "cuts": sum(1 for s in edit.shots if s.motion is not None) if edit else 0},
        "cameras": [{"id": cam.id, "motion_pct": round(factor[cam.id] * 100),
                     "sharp_zoom_pct": round((sharp[cam.id] - 1) * 100, 1) if cam.id in sharp else None}
                    for cam in project.cameras],
        "not_carried": not_carried(edit.shots) if edit else [],
    }


class InvalidOp(Exception):
    """`reason`: a plain-words refusal the UI can show as it is (None for a malformed op)."""

    def __init__(self, index: int, detail: str, reason: str | None = None):
        super().__init__(detail)
        self.index, self.detail, self.reason = index, detail, reason


LAST_CUT = "That's the last cut."
NEXT_SHORT = "The next cut would be shorter than 2 beats."
PREV_SHORT = "The cut before would be shorter than 2 beats."
MIN_HAND = 2  # beats: a cut set by hand is at least this long (boothsync.edit.picture: no slivers)
LENGTH_SHORT = "A cut is at least 2 beats."
CROSS_SONG = "A cut can't cross into the next song."
SPLIT_SHORT = "Too short to split."
SPLIT_ONE_CAMERA = "Only this camera has picture there: a cut would jump the same camera."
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


class SetAimOp(BaseModel):
    """The cut at `t` of a 360 angle looks its own way (None: as its angle does), and is locked. `all`: so does every cut of that
    angle in the edit (a clip's)."""
    op: Literal["set_aim"]
    t: float
    aim: Aim | None
    all: bool = False


class SetColourOp(BaseModel):
    """The cut at `t` gets this grade and look of its own (null: none), and is locked. `locked`: as it was before, for undo."""
    op: Literal["set_colour"]
    t: float
    grade: Grade | None
    look: ColourLook | None
    grade_to: Grade | None = None  # what the grade has become at the cut's end
    locked: bool | None = None


ShotOp = Annotated[Union[LockOp, UnlockOp, SetCameraOp, RestoreOp, SetLengthOp, MoveEdgeOp, SplitOp, MergeNextOp,
                         SetMotionOp, SetAimOp, SetColourOp, SetSpanOp, SetFramingOp],
                   Field(discriminator="op")]
CLIP_ONLY = (SetSpanOp, SetFramingOp)


class ShotOpsBody(BaseModel):
    ops: list[ShotOp]


class Range(BaseModel):
    start: float
    end: float


class GenerateBody(BaseModel):
    reroll: Range | Literal["all"] | None = None
    keep_seed: bool = False
    # "copy" in the body (a BaseModel attribute name): a clip's edit copied from the set's current cuts
    copy_from_set: bool = Field(False, alias="copy")




@dataclass
class Ctx:
    """What an edit is made from: the full set's (`clip_id` None, `span` [0, duration]) or a clip's
    (its span, its own settings and effects, `hash` over what the span touches)."""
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
    span: tuple[float, float] = (0.0, 0.0)
    clip_id: str | None = None
    legacy: tuple[str, ...] = ()  # `hash` as earlier versions made it: before the people checks were in it, and
    # before the drop, part and song ids left it (store.is_current)
    people: dict[str, str] = field(default_factory=dict)  # recording id -> `people_print` of its people check
    # what the automatic edit may use (boothsync.edit.guard): the confirmed recordings (the full set's leave
    # odd-shaped cameras out), and every recording's bad picture (start-up and stop frames, unusable footage)
    auto: dict[str, tuple[float, float]] = field(default_factory=dict)
    bad: dict[str, list[tuple[float, float]]] = field(default_factory=dict)

    @property
    def shown(self) -> EffectiveAnalysis | None:
        """The analysis as it is shown and counted: an event's set without its neighbours' songs and drops."""
        return within_set(self.a) if self.a is not None else None


class EditService:
    def __init__(self, svc: Services):
        self.svc = svc
        self._locks: dict[str, threading.Lock] = {}
        self._guard = threading.Lock()

    def _lock(self, pid: str) -> threading.Lock:
        with self._guard:
            return self._locks.setdefault(pid, threading.Lock())

    def project_lock(self, pid: str) -> threading.Lock:
        """The project's edit lock, for routes that move edit files (taken before the Services lock, as here)."""
        return self._lock(pid)

    def keep_cuts(self, pid: str, change: Callable[[], object]) -> None:
        """Run `change`, which moves something edits are made from but not enough to cut any differently (a camera
        lined up a few ms closer: boothsync.api.tighten). Every edit that was up to date, the set's and each clip's,
        is up to date after it with the cuts it had, instead of being made again."""
        with self._lock(pid):
            fresh = []
            for clip in [None, *(cl.id for cl in self.svc.load(pid).clips)]:
                c = self._ctx(pid, clip)
                edit, _ = self._read(c)
                if edit is not None and c.a is not None and edit.inputs_hash == c.hash:
                    fresh.append(clip)
            try:
                change()
            finally:  # one that failed half way can have changed it all the same
                for clip in fresh:
                    c = self._ctx(pid, clip)
                    edit, _ = self._read(c)
                    if edit is not None and c.hash and edit.inputs_hash != c.hash:
                        self._save(pid, c, edit.model_copy(update={"inputs_hash": c.hash}))
        self.svc.jobs.publish_project_changed(pid)  # a screen that read a clip's edit in between reads it again

    def cuts(self, pid: str) -> Edit | None:
        """The full set's edit as it is saved."""
        return self._read(self._ctx(pid, load_videos=False))[0]

    def put_back_cuts(self, pid: str, was: Edit, made: str) -> None:
        """`was` in place of the full set's edit, when that is still the one with the print `made`."""
        with self._lock(pid):
            c = self._ctx(pid, load_videos=False)
            now, _ = self._read(c)
            if now is not None and before.cut_print(now) == made:
                self._save(pid, c, was)

    # ------------------------------------------------------------ context

    def _ctx(self, pid: str, clip: str | None = None, *, load_videos: bool = True) -> Ctx:
        """`load_videos` False leaves `videos` empty (the caller loads what it hashes)."""
        svc = self.svc
        project = svc.load(pid)
        pdir = svc.store.project_dir(pid)
        cl = clip_ops.find_clip(project, clip) if clip is not None else None  # 404 unknown_clip
        recs = recording_spans(project)
        try:
            stored = svc.stored_analysis(pid)
        except ApiError:
            stored = None
        master = project.master_audio
        a = None
        if stored is not None and master is not None and is_current(stored, master):
            a = svc.effective(pid, stored, project)  # kept: read-only
        videos: dict[str, VideoAnalysis | None] = {}
        if load_videos:
            for cam in project.cameras:
                for rec in cam.recordings:
                    if rec.id in recs:
                        videos[rec.id] = (cached_video(pdir, rec.id, Path(rec.proxy_path))
                                          if rec.proxy_path else None)
        people = _people_prints(project, pdir, recs) if load_videos else {}
        # a camera that only filmed before or after the music has nothing to cut to: one held frame would be the edit
        there = a is not None and any(start < a.duration_s and end > 0 for start, end in recs.values())
        blocked = "no_analysis" if a is None else (None if there else "no_synced_camera")
        bars = list(stored.features) if stored is not None else []
        allowed = guard.auto_recordings(project, full_set=cl is None)
        c = Ctx(project, pdir, a, blocked, videos, recs, "", store.project_settings(project),
                bars, project.effect_settings,
                span=(0.0, a.duration_s) if a is not None else (0.0, 0.0), clip_id=clip,
                auto={r: v for r, v in recs.items() if r in allowed}, bad=guard.bad_spans(project, videos, recs), people=people)
        if cl is not None:
            return self._for_clip(c, cl)
        if a is None:
            return c
        return replace(c, hash=store.inputs_hash(a, project, videos, people=people),
                       legacy=(store.inputs_hash(a, project, videos), store.inputs_hash(a, project, videos, legacy=True)))

    def _for_clip(self, c: Ctx, cl: Clip) -> Ctx:
        """`c` (the set's context) as the clip's: its own settings and effects, span and hash."""
        settings, fx = c.settings, c.fx
        if cl.edit_settings is not None:
            settings = store.clean_settings(cl.edit_settings, [cam.id for cam in c.project.cameras])
        if cl.effect_settings is not None:
            fx = cl.effect_settings
        return self._respan(replace(c, settings=settings, fx=fx), (cl.start, cl.end))

    def clip_edit_states(self, pid: str) -> dict[str, tuple[bool, bool]]:
        """{clip id: (has_edit, stale)} for every clip that has an edit file, for the clip list.
        Reads and hashes only (never generates; saves only an edit carrying the legacy hash, with the
        current one: `_upgrade`), and loads video analyses only for the recordings a clip's hash
        reads, once each however many clips share them."""
        c = self._ctx(pid, load_videos=False)
        out: dict[str, tuple[bool, bool]] = {}
        videos: dict[str, VideoAnalysis | None] = {}
        recs_by_id = {rec.id: rec for cam in c.project.cameras for rec in cam.recordings}
        for cl in c.project.clips:
            edit, unreadable = store.read_edit(c.project_dir, cl.id)
            if edit is None and not unreadable:
                continue
            if edit is None or c.a is None:
                out[cl.id] = (True, False)
                continue
            window = (cl.start - BeatGrid(c.a).period, cl.end + BeatGrid(c.a).period)  # as clip_inputs_hash
            for rid, (lo, hi) in c.recs.items():
                if rid not in videos and hi > window[0] and lo < window[1]:
                    rec = recs_by_id[rid]
                    videos[rid] = cached_video(c.project_dir, rid, Path(rec.proxy_path)) if rec.proxy_path else None
            people = _people_prints(c.project, c.project_dir, videos)
            cc = replace(self._for_clip(replace(c, videos=videos, people=people), cl), clip_id=cl.id)
            if edit.inputs_hash in cc.legacy:
                self._upgrade(pid, cc)
            out[cl.id] = (True, not store.is_current(edit.inputs_hash, cc.hash, cc.legacy))
        return out

    @staticmethod
    def _respan(c: Ctx, span: tuple[float, float]) -> Ctx:
        """A clip's context over `span`: its hash is of what that span touches."""
        if c.a is None:
            return replace(c, span=span, hash="", legacy=())
        return replace(c, span=span, hash=clip_inputs_hash(c.a, c.project, c.videos, span, c.settings, people=c.people),
                       legacy=(clip_inputs_hash(c.a, c.project, c.videos, span, c.settings),
                               clip_inputs_hash(c.a, c.project, c.videos, span, c.settings, legacy=True)))

    @staticmethod
    def _read(c: Ctx) -> tuple[Edit | None, bool]:
        """`store.read_edit` for `c`, an edit saved with the legacy hash read as carrying the current one."""
        edit, unreadable = store.read_edit(c.project_dir, c.clip_id)
        if edit is not None and edit.inputs_hash in c.legacy:
            edit = edit.model_copy(update={"inputs_hash": c.hash})
        return edit, unreadable

    def _save(self, pid: str, c: Ctx, edit: Edit) -> None:
        """`store.save_edit`, with a disk that is away, full or read-only said as that (as a project's own save does)."""
        try:
            store.save_edit(c.project_dir, edit, c.clip_id)
        except OSError as exc:
            raise self.svc.no_disk(pid, exc, saving=True) from None

    def _upgrade(self, pid: str, c: Ctx) -> None:
        """Save the edit with the current hash when it carries the legacy one, so it stops depending
        on drop, part and song ids from here on. Under the project lock; nothing else moves."""
        if not c.legacy:
            return
        with self._lock(pid):
            edit, _ = store.read_edit(c.project_dir, c.clip_id)
            if edit is not None and edit.inputs_hash != c.hash and edit.inputs_hash in c.legacy:
                self._save(pid, c, edit.model_copy(update={"inputs_hash": c.hash}))

    def context(self, pid: str, clip: str | None = None) -> Ctx:
        """The project, its current analysis and the inputs hash, whatever the edit's state."""
        return self._ctx(pid, clip)

    def _keep_current(self, pid: str, clip: str | None, c: Ctx, edit: Edit | None) -> tuple[Edit | None, Ctx]:
        """The set's edit brought up to date when its inputs changed (songs, drops, sync, settings):
        made again from its own seed, locked cuts kept, as Update edit does. A clip's edit keeps its
        own rules (its range may have moved). Inputs that go back to what they were (an undo in the song map)
        bring back the edit they had (boothsync.edit.before): making it again would not do, since locked
        cuts steer the cuts around them and the same inputs can give a cut or two more or fewer. Off with BOOTHSYNC_AUTO_UPDATE=0."""
        if (clip is not None or edit is None or c.blocked or c.a is None or edit.inputs_hash == c.hash
                or env("AUTO_UPDATE", "1") == "0"):
            return edit, c
        with self._lock(pid):
            c = self._ctx(pid, clip)
            prev, unreadable = self._read(c)
            if prev is not None and not c.blocked and c.a is not None and prev.inputs_hash != c.hash and not unreadable:
                back = before.take_back(c.project_dir, prev, c.hash)
                if back is not None:
                    self._save_made(pid, c, back, False)
                else:
                    fixed, notes = self._fixed(prev, c, None)
                    self._make(pid, c, prev.seed, fixed, notes, rerolls=prev.rerolls)
                    made, _ = self._read(c)
                    if made is not None:
                        before.keep(c.project_dir, prev, made)
            edit, _ = self._read(c)
        return edit, c

    def current(self, pid: str, clip: str | None = None) -> tuple[Edit, Ctx]:
        """The edit as the view shows it (effects placed again when out of date; the set's brought up
        to date, _keep_current), with its context. 409 no_analysis / no_synced_camera / no_edit /
        edit_stale otherwise."""
        c = self._ctx(pid, clip)
        self.require_ready(c)
        self._upgrade(pid, c)
        edit, _ = self._read(c)
        edit, c = self._keep_current(pid, clip, c, edit)
        if edit is None:
            raise ApiError(409, {"error": "no_edit", "detail": "Make an edit first, then export."})
        if self._picture_stale(edit, c):
            edit, c = self._replace_picture(pid, edit, c)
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
        cams = camera_zoom(c.project.cameras)
        look = _look(c)
        if keep_matching and edit.effects_hash == effects_hash(c.a, c.bars, c.fx, edit.shots, cams, **look):
            return edit
        shots = place_effects(edit.shots, c.a, c.bars, c.fx, cams, **look)
        # hashed as placed: placement sets the direction a locked cut keeps
        return edit.model_copy(update={"shots": shots, "effects_hash": effects_hash(c.a, c.bars, c.fx, shots, cams, **look)})

    @staticmethod
    def _gen_tracks(c: Ctx) -> list[CamTrack]:
        """The footage tracks of the recordings the automatic edit may use."""
        assert c.a is not None
        return footage_tracks(c.project, c.videos, np.array([b.t for b in c.a.grid.beats], float), _people(c),
                              allowed=set(c.auto))

    @staticmethod
    def issues(edit: Edit, c: Ctx) -> list[dict]:
        """What the continuity check finds in the edit (boothsync.edit.continuity), as the view sends it."""
        return [i.json() for i in check_edit(edit, c.project, c.a, videos=c.videos, clip=c.clip_id is not None, caps=_caps(c))]

    @staticmethod
    def _tracks(c: Ctx) -> list[CamTrack]:
        assert c.a is not None
        return footage_tracks(c.project, c.videos, np.array([b.t for b in c.a.grid.beats], float), _people(c))

    def require_ready(self, c: Ctx) -> None:
        if c.blocked == "no_analysis":
            raise self.svc.no_analysis(c.project)
        if c.blocked == "no_synced_camera":
            raise ApiError(409, {"error": "no_synced_camera",
                                 "detail": "No camera is in time with the music yet. Sync one, then try again."})

    def for_sound(self, pid: str) -> tuple[Edit | None, Ctx]:
        """What the set's sound on its own is saved from: `current`, or no edit when no camera is in time with the music.
        There is nothing to cut then, and the music can be saved without it."""
        c = self._ctx(pid)
        return (None, c) if c.blocked == "no_synced_camera" else self.current(pid)

    # ------------------------------------------------------------ footage status

    def _footage(self, pid: str, c: Ctx) -> dict[str, str]:
        jobs = [j for j in self.svc.jobs.list(pid) if j.kind == "video"]
        out: dict[str, str] = {}
        for cam in c.project.cameras:
            for rec in cam.recordings:
                if not rec.proxy_path or not Path(rec.proxy_path).is_file():
                    out[rec.id] = "no_proxy"
                    continue
                if cached_video(c.project_dir, rec.id, Path(rec.proxy_path)) is not None:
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

    def view(self, pid: str, clip: str | None = None, *, check_footage: bool = False) -> dict:
        """{status, edit, settings, footage, blocked_reason, warning}, plus `clip` {id, start, end,
        seconds, in_range} for a clip's edit. `edit` carries notes with camera labels, never ids."""
        if clip is not None:
            clip_ops.find_clip(self.svc.load(pid), clip)  # 404 unknown_clip before any job starts
        if check_footage:
            self.svc.video_if_needed(pid, skip_failed=True)
        c = self._ctx(pid, clip)
        self._upgrade(pid, c)
        edit, unreadable = self._read(c)
        if not unreadable:
            edit, c = self._keep_current(pid, clip, c, edit)
        if edit is not None and c.a is not None and self._picture_stale(edit, c):
            edit, c = self._replace_picture(pid, edit, c)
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
        out = {
            "status": status,
            "edit": self._edit_json(edit, c.project) if edit is not None else None,
            "settings": c.settings.model_dump(mode="json"),
            "effects": c.fx.model_dump(mode="json"),
            "motion": _motion_info(c, edit),
            "footage": self._footage(pid, c),
            "blocked_reason": c.blocked,
            "warning": UNREADABLE if unreadable else None,
        }
        if c.clip_id is not None:
            out["clip"] = clip_ops.clip_json(c.clip_id, c.span)
        out["issues"] = self.issues(edit, c) if edit is not None and c.a is not None else []
        out["waiting_sync"] = guard.waiting(c.project)
        return out

    @staticmethod
    def _pictured(shots: list[Shot], c: Ctx) -> list[Shot]:
        """`shots` with picture at every moment (boothsync.edit.picture)."""
        bt = np.array([b.t for b in c.a.grid.beats], float) if c.a is not None else None
        return ensure_picture(shots, clip_ops.picture_recs(c, shots), recording_owner(c.project), bad=c.bad, beats=bt,
                              edges=guard.edges(c.project, c.recs))

    @classmethod
    def _picture_stale(cls, edit: Edit, c: Ctx) -> bool:
        """A cut runs past its camera's picture (an edit made before every cut was checked, or footage that
        moved since): it would show black."""
        # only a current edit: a stale one is made again (its locks then dropped with a note), never patched
        return bool(c.recs) and edit.inputs_hash == c.hash and cls._pictured(edit.shots, c) != edit.shots

    def _replace_picture(self, pid: str, edit: Edit, c: Ctx) -> tuple[Edit | None, Ctx]:
        """Hand the dark stretches over (or hold a frame) and save, under the project lock, with the stats,
        notes and effects for the new cuts. Never touches `inputs_hash`: a current edit stays current."""
        with self._lock(pid):
            c = self._ctx(pid, c.clip_id)
            cur, _ = self._read(c)
            if cur is not None and c.a is not None and self._picture_stale(cur, c):
                tracks = self._tracks(c)
                shots = rescored(self._pictured(cur.shots, c), tracks)
                stats, gap_notes = restat(c.a, tracks, c.recs, cur.settings, c.a.duration_s, shots,
                                          span=c.span if c.clip_id is not None else None)
                kept = [n for n in cur.notes if n.code in KEPT_NOTES]
                cur = self._with_effects(cur.model_copy(update={"shots": shots, "stats": stats, "notes": gap_notes + kept}), c)
                self._save(pid, c, cur)
            return cur, c

    @staticmethod
    def _effects_stale(edit: Edit, c: Ctx) -> bool:
        return edit.effects_hash != effects_hash(c.a, c.bars, c.fx, edit.shots, camera_zoom(c.project.cameras), **_look(c))

    def _replace_effects(self, pid: str, edit: Edit, c: Ctx) -> tuple[Edit | None, Ctx]:
        """The song map or effect settings moved since the effects were placed: place them again and
        save, under the project lock, whatever the edit's status. Never touches the cut or `inputs_hash`."""
        with self._lock(pid):
            c = self._ctx(pid, c.clip_id)
            cur, _ = self._read(c)
            if cur is not None and c.a is not None and self._effects_stale(cur, c):
                cur = self._with_effects(cur, c)
                self._save(pid, c, cur)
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

    @staticmethod
    def _lost(s: Shot, c: Ctx) -> bool:
        """Whether the shot's recording no longer spans it (its sync moved since the shot was made)."""
        if s.recording_id is None:
            return False
        span = c.recs.get(s.recording_id)
        return span is None or s.start < span[0] - EPS or s.end > span[1] + EPS

    def _fixed(self, prev: Edit | None, c: Ctx, window: Range | None) -> tuple[list[Shot], list[EditNote]]:
        """Shots kept as they are, and a note for each locked shot that cannot be kept. One whose
        recording no longer spans it (a sync change) goes through the footage check as a new cut
        does: its camera's covering recording, else flagged no_footage (and noted with the gaps)."""
        if prev is None:
            return [], []
        keep = reroll_range(prev, window.start, window.end) if window is not None \
            else [s for s in prev.shots if s.locked]
        fixed, notes = [], []
        by_cam: dict[str, CamTrack] | None = None
        for s in keep:
            if c.clip_id is not None and (s.start < c.span[0] - EPS or s.end > c.span[1] + EPS):  # outside the clip
                if s.locked:
                    notes.append(clip_ops.cut_dropped(prev.shots.index(s) + 1))
            elif self._lock_valid(s, c):
                if self._lost(s, c):
                    by_cam = by_cam if by_cam is not None else {t.camera_id: t for t in self._tracks(c)}
                    s = fit_footage(s, s.start, s.end, c, by_cam)
                fixed.append(s)
            elif s.locked:
                notes.append(EditNote(code="lock_dropped", text=(
                    f"The locked cut at {clock(s.start, zero_of(c.project))} lost its camera or footage, so it was unlocked "
                    "and cut again. Lock the new cut if you want to keep it.")))
        return fixed, notes

    def _own(self, pid: str, c: Ctx) -> Ctx:
        """A clip's settings and effects become its own (copied from the project's) on first make."""
        if c.clip_id is None:
            return c
        cl = clip_ops.find_clip(c.project, c.clip_id)
        if cl.edit_settings is not None and cl.effect_settings is not None:
            return c
        self.svc.mutate(pid, lambda p: clip_ops.own_settings(p, c.clip_id))
        return self._ctx(pid, c.clip_id)

    def generate(self, pid: str, body: GenerateBody, clip: str | None = None) -> dict:
        """Body as `GenerateBody`. For a clip, `copy` makes its edit from the set's current cuts."""
        if body.copy_from_set and clip is None:
            raise ApiError(400, {"error": "invalid_body", "detail": "copy: only a clip's edit is copied from the set"})
        with self._lock(pid):
            c = self._ctx(pid, clip)
            self.require_ready(c)
            prev, unreadable = self._read(c)
            window = body.reroll if isinstance(body.reroll, Range) else None
            if window is not None:
                if prev is None:
                    raise ApiError(409, {"error": "no_edit", "detail": "Make an edit first, then re-cut part of it."})
                if window.end <= window.start:
                    raise ApiError(400, {"error": "invalid_body", "detail": "reroll: end must come after start"})
            c = self._own(pid, c)  # only once the request is valid: a refused one leaves the clip as it was
            keep = body.keep_seed and prev is not None and window is None
            seed = prev.seed if keep else secrets.randbits(48)
            if body.copy_from_set and window is None:
                self._save_made(pid, c, clip_ops.copy_or_fresh(c, self._tracks(c), seed, self._gen_tracks(c)), unreadable)
            elif window is not None:
                # the range from a fresh seed, the rest as it is; the edit keeps its own seed and
                # remembers the range, so making it again (an update) makes the same pick
                tracks = self._gen_tracks(c)
                wide = reroll_window(prev, window.start, window.end)
                # an earlier re-cut inside this one's range is made over by it: forgotten, so an
                # update doesn't replay cuts that no longer show
                older = [r for r in prev.rerolls if wide is None
                         or not (r.start >= wide[0] - EPS and r.end <= wide[1] + EPS)]
                base, notes = prev, []
                if len(older) < len(prev.rerolls):
                    # a forgotten re-cut can reach past this range (it was widened to the shots of its
                    # own day) and the ones after it were cut beside it: the range is re-cut over the
                    # edit as an update makes it without them, so an update makes this very edit again
                    locks, notes = self._fixed(prev, c, None)
                    base, more = self._replay(c, tracks, prev.seed, locks, older)
                    notes = [*notes, *more]
                fixed, more = self._fixed(base, c, window)
                notes = [*notes, *more]
                # a re-cut that changes nothing reads as a button that does nothing: the next seeds
                # are tried until the range differs (a range with a single way to cut it stays)
                tries = []
                for k in range(REROLL_TRIES):
                    tries.append(((seed + k) % (1 << 48), None))
                    tries[-1] = (tries[-1][0], self._generate(c, tracks, tries[-1][0], fixed))
                    if wide is None or not same_cut(tries[-1][1].shots, prev.shots, *wide):
                        break
                else:
                    del tries[1:]  # every seed cut it the same way: the first stands
                seed, edit = tries[-1]
                edit = edit.model_copy(update={
                    "seed": prev.seed, "rerolls": [*older, Reroll(start=window.start, end=window.end, seed=seed)]})
                edit.notes.extend(notes)
                self._save_made(pid, c, edit, unreadable)
            else:
                fixed, notes = self._fixed(prev, c, None)
                self._make(pid, c, seed, fixed, notes, unreadable, rerolls=prev.rerolls if keep else ())
        self._queue_people(pid)
        return self.view(pid, clip, check_footage=True)

    def _queue_people(self, pid: str) -> None:
        """Start the people check (in the background) for every person camera that hasn't had one:
        the next Generate, Update or Re-cut keeps the DJ in frame. Best effort: never fails the edit."""
        try:
            failed = {j.target for j in self.svc.jobs.list(pid) if j.kind == "people" and j.status == "failed"}
            for cam in self.svc.load(pid).cameras:
                # a check that failed is not retried on every Generate (Follow the DJ can still run it by hand)
                if cam.role in PERSON_ROLES and not any(r.id in failed for r in cam.recordings):
                    self.svc.find_people(pid, cam.id)
        except (ApiError, OSError):
            pass

    @staticmethod
    def _generate(c: Ctx, tracks: list[CamTrack], seed: int, fixed: list[Shot]) -> Edit:
        assert c.a is not None
        return clip_ops.make_cuts(c, tracks, seed, fixed, inputs_hash=c.hash,
                                  span=c.span if c.clip_id is not None else None)

    def _make(self, pid: str, c: Ctx, seed: int, fixed: list[Shot], notes: list[EditNote],
              unreadable: bool = False, *, rerolls: Sequence[Reroll] = ()) -> None:
        """The edit made from `seed` around `fixed`, then each of `rerolls` (the edit's re-cut
        ranges) made again in order over those cuts from its own seed, as when it was re-cut."""
        edit, more = self._replay(c, self._gen_tracks(c), seed, fixed, rerolls)
        edit = edit.model_copy(update={"seed": seed, "rerolls": list(rerolls)})
        edit.notes.extend([*notes, *more])
        self._save_made(pid, c, edit, unreadable)

    def _replay(self, c: Ctx, tracks: list[CamTrack], seed: int, fixed: list[Shot],
                rerolls: Sequence[Reroll]) -> tuple[Edit, list[EditNote]]:
        """The edit made from `seed` around `fixed`, then each of `rerolls` made again in order over
        those cuts from its own seed; and the notes of the locks the re-cuts could not keep."""
        edit, notes = self._generate(c, tracks, seed, fixed), []
        for r in rerolls:
            kept, more = self._fixed(edit, c, Range(start=r.start, end=r.end))
            notes = [*notes, *more]
            edit = self._generate(c, tracks, r.seed, kept)
        return edit, notes

    def _save_made(self, pid: str, c: Ctx, edit: Edit, unreadable: bool) -> None:
        edit = self._with_effects(edit, c)
        if unreadable:
            store.set_aside(c.project_dir, c.clip_id)
        self._save(pid, c, edit)
        self.svc.jobs.publish_project_changed(pid)

    # ------------------------------------------------------------ settings

    def patch_settings(self, pid: str, body: dict, clip: str | None = None) -> dict:
        """A partial EditSettings, saved to the project (or to the clip, made its own); an existing
        edit is regenerated with the same seed (locked shots kept)."""
        if not isinstance(body, dict):
            raise ApiError(400, {"error": "invalid_settings", "detail": "Send an object with the settings to change."})
        with self._lock(pid):
            def apply(p: Project) -> None:
                owner = clip_ops.own_settings(p, clip) if clip is not None else p
                merged = owner.edit_settings.model_dump(mode="json") | {
                    k: v for k, v in body.items() if k in EditSettings.model_fields}
                try:
                    owner.edit_settings = EditSettings.model_validate(merged)
                except ValueError as exc:
                    said = str(exc)
                    err = getattr(exc, "errors", lambda: [{"loc": (), "msg": said}])()[0]
                    where = ".".join(str(x) for x in err.get("loc", ()))
                    raise ApiError(400, {"error": "invalid_settings", "detail": f"{where}: {err.get('msg')}"}) from None
                for kind, o in owner.edit_settings.kind_overrides.items():
                    if o.ramp is not None and kind != "build":
                        raise ApiError(400, {"error": "invalid_settings",
                                             "detail": f"kind_overrides.{kind}.ramp: only a build has a ramp"})

            self.svc.mutate(pid, apply)  # 404 unknown_clip from own_settings
            c = self._ctx(pid, clip)
            prev, _ = self._read(c)
            if prev is not None and not c.blocked:
                fixed, notes = self._fixed(prev, c, None)
                self._make(pid, c, prev.seed, fixed, notes, rerolls=prev.rerolls)
        return self.view(pid, clip, check_footage=True)

    # ------------------------------------------------------------ effects

    def patch_effects(self, pid: str, body: Any, clip: str | None = None) -> dict:
        """Save a partial EffectSettings (any kind; `parts`, `songs` replace the list, `kinds` the dict) and re-place the effects
        on the current edit. The cut, its status and `inputs_hash` are untouched. For a clip, its own
        settings (made its own) and its edit. One of the older switches (aim_at_dj, pan_wides, snap_on_drop,
        beat_pulse, drop_in) set on its own takes over from the whole set's numbers for the same thing; numbers
        set on `motion` move the switches along."""
        if not isinstance(body, dict):
            raise ApiError(400, {"error": "invalid_body", "detail": "Send an object with the effect settings to change."})
        with self._lock(pid):
            def apply(p: Project) -> None:
                owner = clip_ops.own_settings(p, clip) if clip is not None else p
                merged = owner.effect_settings.model_dump(mode="json") | {
                    k: v for k, v in body.items() if k in EffectSettings.model_fields}
                try:
                    fx = EffectSettings.model_validate(merged)
                    fx = (motion_presets.with_motion(fx, fx.motion) if "motion" in body
                          else motion_presets.switched(fx, body))
                    owner.effect_settings = fx
                except ValueError as exc:
                    said = str(exc)
                    err = getattr(exc, "errors", lambda: [{"loc": (), "msg": said}])()[0]
                    where = ".".join(str(x) for x in err.get("loc", ()))
                    raise ApiError(400, {"error": "invalid_body", "detail": f"{where}: {err.get('msg')}"}) from None

            self._save_effects(pid, apply, clip)
        return self.view(pid, clip, check_footage=True)

    def _save_effects(self, pid: str, apply: Callable[[Project], None], clip: str | None) -> None:
        self.svc.mutate(pid, apply)  # 404 unknown_clip from own_settings
        c = self._ctx(pid, clip)
        prev, _ = self._read(c)
        if prev is not None and c.a is not None:
            self._save(pid, c, self._with_effects(prev, c))

    def apply_preset(self, pid: str, body: Any, clip: str | None = None) -> dict:
        """{preset_id, clear_overrides?}: the whole set's (or the clip's) Motion becomes the preset's. The settings of
        their own on songs, section types and sections stay, unless `clear_overrides`; a cut's own always stays."""
        if not isinstance(body, dict) or not isinstance(body.get("preset_id"), str) or not isinstance(
                body.get("clear_overrides", False), bool):
            raise ApiError(400, {"error": "invalid_body", "detail": "Send {preset_id, clear_overrides?}."})
        preset = motion_presets.find(body["preset_id"])
        if preset is None:
            raise ApiError(404, {"error": "unknown_preset", "detail": "That preset is no longer there."})

        def apply(p: Project) -> None:
            owner = clip_ops.own_settings(p, clip) if clip is not None else p
            fx = motion_presets.with_motion(owner.effect_settings, preset.setting.model_copy(deep=True))
            if body.get("clear_overrides"):
                fx = fx.model_copy(update={"kinds": {}, "songs": [], "parts": []})
            owner.effect_settings = fx

        with self._lock(pid):
            self._save_effects(pid, apply, clip)
        return self.view(pid, clip, check_footage=True)

    # ------------------------------------------------------------ shot operations

    def patch_shots(self, pid: str, ops: list | Callable[[list[Shot]], list], clip: str | None = None) -> dict:
        """`ops`, or what makes them of the shots as they are when they are changed."""
        with self._lock(pid):
            c = self._ctx(pid, clip)
            edit, unreadable = self._read(c)
            if edit is None:
                if unreadable:
                    raise ApiError(409, {"error": "edit_unreadable",
                                         "detail": "The saved edit couldn't be read. Generate edit to make a new one."})
                raise ApiError(409, {"error": "no_edit", "detail": "Make an edit first."})
            self.require_ready(c)
            if c.clip_id is not None and not clip_ops.same_span(clip_ops.edit_span(edit), c.span) and not all(
                    isinstance(op, (RestoreOp, SetSpanOp)) for op in ops):
                raise ApiError(409, {"error": "edit_stale",
                                     "detail": "This clip's range changed since its edit was made. Update the edit first."})
            if callable(ops):
                ops = ops(edit.shots)
            span0 = c.span
            tracks = self._tracks(c)
            cur = edit  # read from disk just now, and every op builds new shots: nothing else holds it, no copy needed
            for i, op in enumerate(ops):
                # a cut_dropped note names a cut by its number: true only on the op that made it
                cur = cur.model_copy(update={"notes": [n for n in cur.notes if n.code != "cut_dropped"]})
                cur = self._apply(i, op, cur, c, tracks)
                if c.clip_id is not None and not clip_ops.same_span(clip_ops.edit_span(cur), c.span):
                    old = c.hash
                    c = self._respan(c, clip_ops.edit_span(cur))
                    if isinstance(op, SetSpanOp) and cur.inputs_hash == old:  # a current edit stays current
                        cur = cur.model_copy(update={"inputs_hash": c.hash})
            # a cut moved, re-cameraed, merged, restored... never shows black (boothsync.edit.picture)
            cur = cur.model_copy(update={"shots": rescored(self._pictured(cur.shots, c), tracks)})
            settings = store.clean_settings(cur.settings, [cam.id for cam in c.project.cameras])
            stats, gap_notes = restat(c.a, tracks, c.recs, settings, c.a.duration_s, cur.shots,
                                      span=c.span if c.clip_id is not None else None)
            kept = [n for n in cur.notes if n.code in KEPT_NOTES]
            cur = cur.model_copy(update={"stats": stats, "notes": gap_notes + kept})
            cur = self._with_effects(cur, c, keep_matching=True)  # a restored edit keeps its effects only if current
            restoring = any(isinstance(op, RestoreOp) for op in ops)
            if c.clip_id is None and restoring and cur.settings != c.project.edit_settings:
                restored = cur.settings  # undo / redo carries its settings; other ops never touch them
                self.svc.mutate(pid, lambda p: setattr(p, "edit_settings", restored))
            self._save(pid, c, cur)
            if c.clip_id is not None:  # after the edit: a failed save leaves the clip matching its old edit
                self._save_clip(pid, c, cur, span0, restoring)
            self.svc.jobs.publish_project_changed(pid)
        if any(isinstance(op, (SetAimOp, RestoreOp)) for op in ops):
            self.svc.find_djs(pid, cur.shots)
        return self.view(pid, clip, check_footage=True)

    def _save_clip(self, pid: str, c: Ctx, cur: Edit, span0: tuple[float, float], restored: bool) -> None:
        """A clip's span (set_span, restore) and, after undo / redo, its settings, onto the clip."""
        cl = clip_ops.find_clip(c.project, c.clip_id)
        settings = cl.edit_settings if cl.edit_settings is not None else c.project.edit_settings
        new_settings = cur.settings if restored and cur.settings != settings else None
        if clip_ops.same_span(c.span, span0) and new_settings is None:
            return

        def apply(p: Project) -> None:
            mine = clip_ops.own_settings(p, c.clip_id)
            mine.start, mine.end = c.span
            if new_settings is not None:
                mine.edit_settings = new_settings

        self.svc.mutate(pid, apply)

    def _apply(self, i: int, op, cur: Edit, c: Ctx, tracks: list[CamTrack]) -> Edit:
        if isinstance(op, CLIP_ONLY):
            if c.clip_id is None:
                raise InvalidOp(i, f"{op.op}: only a clip's edit has this operation")
            try:
                if isinstance(op, SetSpanOp):
                    return clip_ops.set_span(op, cur, c, tracks, self._gen_tracks(c))
                return clip_ops.set_framing(op, cur)
            except Refused as exc:
                raise InvalidOp(i, exc.reason, exc.reason) from None
        if isinstance(op, (LockOp, UnlockOp)):
            if op.end <= op.start:
                raise InvalidOp(i, "end must come after start")
            hit = set()
            for k, s in enumerate(cur.shots):
                if s.end > op.start + EPS and s.start < op.end - EPS:
                    a, b = _run_of(cur.shots, k)  # a camera's next file is the same shot: locked with it
                    hit.update(range(a, b))
            if not hit:
                raise InvalidOp(i, "no shot in that range")
            shots = [s.model_copy(update={"locked": isinstance(op, LockOp)}) if k in hit else s
                     for k, s in enumerate(cur.shots)]
            return cur.model_copy(update={"shots": shots})
        if isinstance(op, SetCameraOp):
            return self._set_camera(i, op, cur, c, tracks)
        if isinstance(op, SetMotionOp):
            idx = next((k for k, s in enumerate(cur.shots) if s.start - EPS <= op.t < s.end - EPS), None)
            if idx is None:
                raise InvalidOp(i, "no shot at that time", NO_CUT)
            shots = list(cur.shots)
            a, b = _run_of(shots, idx)  # the whole shot, over every file of it
            for k in range(a, b):
                shots[k] = shots[k].model_copy(update={"motion": op.motion, "locked": shots[k].locked or op.motion is not None})
            return cur.model_copy(update={"shots": shots})
        if isinstance(op, SetAimOp):
            idx = next((k for k, s in enumerate(cur.shots) if s.start - EPS <= op.t < s.end - EPS), None)
            if idx is None:
                raise InvalidOp(i, "no shot at that time", NO_CUT)
            shots = list(cur.shots)
            cam = next((x for x in c.project.cameras if x.id == shots[idx].camera_id), None)
            if cam is None or not is_360(cam) or shots[idx].hold is not None:
                raise InvalidOp(i, "not a 360 camera's cut", "Only a cut of a 360 camera can be aimed.")
            hit = [k for k, s in enumerate(shots) if s.camera_id == cam.id and s.hold is None] if op.all else range(*_run_of(shots, idx))
            for k in hit:
                shots[k] = shots[k].model_copy(update={"aim": op.aim, "locked": shots[k].locked or op.aim is not None})
            return cur.model_copy(update={"shots": shots})
        if isinstance(op, SetColourOp):
            idx = next((k for k, s in enumerate(cur.shots) if s.start - EPS <= op.t < s.end - EPS), None)
            if idx is None:
                raise InvalidOp(i, "no shot at that time", NO_CUT)
            shots = list(cur.shots)
            grade = op.grade if op.grade is not None and not op.grade.plain else None
            for k in range(*_run_of(shots, idx)):
                locked = op.locked if op.locked is not None else shots[k].locked or grade is not None or op.grade_to is not None or op.look is not None
                shots[k] = shots[k].model_copy(update={"grade": grade, "grade_to": op.grade_to, "look": op.look, "locked": locked})
            return cur.model_copy(update={"shots": shots})
        if isinstance(op, (SetLengthOp, MoveEdgeOp, SplitOp, MergeNextOp)):
            out = _Edges(i, cur, c, tracks).apply(op)
            _check_contiguous(out, c)
            return out
        return self._restore(i, op.edit, c, tracks)

    def _set_camera(self, i: int, op: SetCameraOp, cur: Edit, c: Ctx, tracks: list[CamTrack]) -> Edit:
        track = next((t for t in tracks if t.camera_id == op.camera_id), None)
        if track is None:
            raise InvalidOp(i, "unknown camera")
        idx = next((k for k, s in enumerate(cur.shots) if s.start - EPS <= op.t < s.end - EPS), None)
        if idx is None:
            raise InvalidOp(i, "no shot at that time")
        # the whole shot (over every file of its camera) takes the camera; a neighbour already on it becomes
        # part of it when the edit is checked (boothsync.edit.picture.one_camera_shots): the same camera never jumps
        a, b = _run_of(cur.shots, idx)
        s = cur.shots[a].model_copy(update={"end": cur.shots[b - 1].end})
        rid = covers(track, s.start, s.end, c.recs)
        flags = [f for f in s.flags if f not in GROUP_FLAGS]
        if rid is None:
            flags = ["no_footage", *flags]
            mine = [r.id for cam in c.project.cameras if cam.id == op.camera_id for r in cam.recordings]
            rid = most_overlap(mine, c.recs, s.start, s.end)
        alive = alive_over(track, s.start, s.end) if rid is not None else 0.0
        shots = list(cur.shots)
        shots[a:b] = [s.model_copy(update={"camera_id": op.camera_id, "recording_id": rid, "locked": True,
                                           "alive": round(alive, 4), "stand_in": False, "flags": flags, "aim": None if op.camera_id != s.camera_id else s.aim,
                                           "cut": s.cut if s.cut != "continue" else "hand"})]
        return cur.model_copy(update={"shots": shots})

    @classmethod
    def _restore(cls, i: int, e: Edit, c: Ctx, tracks: list[CamTrack]) -> Edit:
        """The edit as sent (undo / redo), checked; a shot whose recording no longer spans it (the
        sync moved since) goes through the footage check, as `_fixed` does."""
        shots = e.shots
        if not shots:
            raise InvalidOp(i, "edit has no shots")
        cams = {cam.id for cam in c.project.cameras}
        owned = {cam.id: {r.id for r in cam.recordings} for cam in c.project.cameras}
        recs = set().union(*owned.values()) if owned else set()
        if c.clip_id is None and (abs(shots[0].start) > EPS or abs(shots[-1].end - c.a.duration_s) > 1e-3):
            raise InvalidOp(i, f"shots must run from 0 to {c.a.duration_s:.3f}")
        if c.clip_id is not None and (shots[0].start < -EPS or shots[-1].end > c.a.duration_s + 1e-3):
            raise InvalidOp(i, "shots must lie inside the set")  # a clip's span comes from its shots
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
        out = e.model_copy()  # its shots are the request's own, and are replaced, never changed
        if any(cls._lost(s, c) for s in out.shots):
            by_cam = {t.camera_id: t for t in tracks}
            out.shots = [fit_footage(s, s.start, s.end, c, by_cam) if cls._lost(s, c) else s
                         for s in out.shots]
        return out


def _run_of(shots: Sequence[Shot], k: int) -> tuple[int, int]:
    """[a, b): the records of the shot holding record k, as the viewer sees it (it and its "continue" records)."""
    a = k
    while a > 0 and shots[a].cut == "continue":
        a -= 1
    b = k + 1
    while b < len(shots) and shots[b].cut == "continue":
        b += 1
    return a, b


def _check_contiguous(e: Edit, c: Ctx) -> None:
    """An edge op must leave the edit contiguous over its span (0 to the set's end, or the clip's):
    a bug otherwise (500)."""
    sh = e.shots
    ok = bool(sh) and abs(sh[0].start - c.span[0]) <= EPS and abs(sh[-1].end - c.span[1]) <= 1e-3 and all(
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
        return fit_footage(s, start, end, self.c, self.by_cam).model_copy(update={"locked": True, **update})

    def hand(self, s: Shot, start: float, end: float) -> Shot:
        """`s` with a new start edge the user placed."""
        part = _containing(self.c.a.parts, start)
        return self.refit(s, start, end, cut="hand", rate=None, level=None, part_id=part.id if part else None)

    def other_camera(self, cam: str | None, t0: float, t1: float) -> str | None:
        """The camera, not `cam`, with a recording covering [t0, t1) and the most alive picture there (track order
        on a tie); None when no other camera has picture all through it."""
        best, key = None, -1.0
        for cid, track in self.by_cam.items():
            if cid == cam or covers(track, t0, t1, self.c.recs) is None:
                continue
            k = alive_over(track, t0, t1)
            if k > key + 1e-12:
                best, key = cid, k
        return best

    def done(self, shots: list[Shot]) -> Edit:
        return self.cur.model_copy(update={"shots": shots})

    def move(self, k: int, e1: float) -> Edit:
        """The edge between shots k and k+1 moves to e1 (a grid beat)."""
        shots = list(self.cur.shots)
        left, right = shots[k], shots[k + 1]
        if self.crosses_song(left.end, e1):
            raise self.refuse(CROSS_SONG)
        if e1 >= right.end - EPS or self.count(e1, right.end) < MIN_HAND:
            raise self.refuse(NEXT_SHORT)
        if e1 <= left.start + EPS or self.count(left.start, e1) < MIN_HAND:
            raise self.refuse(PREV_SHORT)
        if abs(e1 - left.end) <= EPS:
            return self.cur
        shots[k] = self.refit(left, left.start, e1)
        shots[k + 1] = self.hand(right, e1, right.end)
        return self.done(shots)

    # ---------------------------------------------------------------- ops

    def apply(self, op) -> Edit:
        if isinstance(op, SetLengthOp):
            ra, rb = _run_of(self.cur.shots, self.at(op.t))  # the shot over every file of it
            k = rb - 1
            if k == len(self.cur.shots) - 1:
                raise self.refuse(LAST_CUT)
            if op.beats < MIN_HAND:
                raise self.refuse(LENGTH_SHORT)
            s = self.cur.shots[k]
            j = self.first_beat(self.cur.shots[ra].start) + op.beats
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
            # the shot as the viewer sees it (over every file of its camera); the part after the split goes to
            # another camera with picture there: the same camera never jumps
            ra, rb = _run_of(self.cur.shots, self.at(op.t))
            run = self.cur.shots[ra:rb]
            s0, s1 = run[0].start, run[-1].end
            if self.count(s0, s1) < 2 * MIN_HAND:
                raise self.refuse(SPLIT_SHORT)
            b = self.nearest_beat(op.t)
            if b <= s0 + EPS or b >= s1 - EPS or self.count(s0, b) < MIN_HAND or self.count(b, s1) < MIN_HAND:
                raise self.refuse(NO_BEAT)  # the nearest beat is this shot's own edge
            other = self.other_camera(run[0].camera_id, b, s1)
            if other is None:
                raise self.refuse(SPLIT_ONE_CAMERA)
            left = [self.refit(x, x.start, min(x.end, b)) for x in run if x.start < b - EPS]
            right = run[-1].model_copy(update={"camera_id": other, "motion": None, "zoom_dir": None, "grade": None, "grade_to": None, "look": None, "aim": None, "framing": None,
                                               "effects": [], "flags": []})
            shots = list(self.cur.shots)
            shots[ra:rb] = [*left, self.hand(right, b, s1)]
            return self.done(shots)
        k = _run_of(self.cur.shots, self.at(op.t))[1] - 1  # merge_next: from the shot's last file
        if k == len(self.cur.shots) - 1:
            raise self.refuse(LAST_CUT)
        shots = list(self.cur.shots)
        s, nxt = shots[k], shots[k + 1]
        if any(abs(x - nxt.start) <= EPS for x in self.song_starts):
            raise self.refuse(CROSS_SONG)  # the edge it would remove is a song's start
        shots[k:k + 2] = [self.refit(s, s.start, nxt.end)]
        return self.done(shots)
