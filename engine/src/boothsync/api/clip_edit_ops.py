"""A clip's edit behind the edit service: finding the clip, its view, the ops only a clip has
(set_span, set_framing), copying the set's cuts into it, and the footage refit those share with
the edge ops.

Never writes: `EditService` reads and saves the clip's edit and the project under its project lock.
Refusals raise `Refused(reason)`; the service turns them into `InvalidOp` with the op's index.
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING, Literal

import numpy as np
from pydantic import BaseModel

from boothsync.analysis.effective import _containing
from boothsync.api.services import ApiError
from boothsync.clips import CLIP_MAX_S, CLIP_MIN_S
from boothsync.edit import guard, store
from boothsync.edit.clip_edit import copy_span, trim_or_extend
from boothsync.edit.footage import CamTrack, covers, most_overlap, recording_owner
from boothsync.edit.generate import alive_over, generate, restat
from boothsync.edit.models import Edit, EditNote, Shot
from boothsync.project.models import Clip, Framing, Project

if TYPE_CHECKING:
    from boothsync.api.edit_service import Ctx

EPS = 1e-6
GROUP_FLAGS = {"no_footage", "held_ratio", "only_footage"}
SPAN_LIMITS = "A clip is 15 to 60 seconds."
NO_BEAT = "There's no beat there."
FRESH = EditNote(code="fresh_not_copied", text="Your full set has no cuts here yet, so these cuts are fresh.")


class Refused(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


class SetSpanOp(BaseModel):
    """A clip's edit gets a new span: both ends snap to the nearest grid beat."""
    op: Literal["set_span"]
    start: float
    end: float


class SetFramingOp(BaseModel):
    """The shot at `t` gets its own vertical crop (None: the camera's); it is locked."""
    op: Literal["set_framing"]
    t: float
    framing: Framing | None


# ------------------------------------------------------------------ the clip

def find_clip(project: Project, clip_id: str) -> Clip:
    """The clip, or 404 unknown_clip."""
    clip = next((c for c in project.clips if c.id == clip_id), None)
    if clip is None:
        raise ApiError(404, {"error": "unknown_clip", "detail": "That clip is no longer in the bank."})
    return clip


def own_settings(project: Project, clip_id: str) -> Clip:
    """The clip, its settings made its own (copied from the project's) when not yet set."""
    clip = find_clip(project, clip_id)
    if clip.edit_settings is None:
        clip.edit_settings = project.edit_settings.model_copy(deep=True)
    if clip.effect_settings is None:
        clip.effect_settings = project.effect_settings.model_copy(deep=True)
    return clip


def clip_json(clip_id: str, span: tuple[float, float]) -> dict:
    seconds = span[1] - span[0]
    return {"id": clip_id, "start": span[0], "end": span[1], "seconds": seconds,
            "in_range": CLIP_MIN_S - EPS <= seconds <= CLIP_MAX_S + EPS}


def edit_span(edit: Edit) -> tuple[float, float]:
    return edit.shots[0].start, edit.shots[-1].end


def same_span(x: tuple[float, float], y: tuple[float, float]) -> bool:
    return abs(x[0] - y[0]) <= EPS and abs(x[1] - y[1]) <= EPS


# ------------------------------------------------------------------ footage

def fit_footage(s: Shot, start: float, end: float, c: Ctx, by_cam: dict[str, CamTrack]) -> Shot:
    """`s` over [start, end): its camera's covering recording (no_footage when none covers it),
    alive and held_unsure for the new span. Lock, cut and part are left as they are."""
    flags = [f for f in s.flags if f not in GROUP_FLAGS and f != "held_unsure"]
    rid, alive = s.recording_id, 0.0
    track = by_cam.get(s.camera_id) if s.camera_id is not None else None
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
                                "stand_in": False,
                                "flags": flags})


def refit_changed(shots: list[Shot], originals: list[Shot], c: Ctx, by_cam: dict[str, CamTrack]) -> list[Shot]:
    """Each shot whose edges are not an original's, refitted for its new span (a trimmed or
    stretched shot may have lost picture: flagged, never hidden); one whose start moved also takes
    the part it now starts in."""
    starts = [o.start for o in originals]
    edges = {(o.start, o.end) for o in originals}
    out = []
    for s in shots:
        if not any(abs(a - s.start) <= EPS and abs(b - s.end) <= EPS for a, b in edges):
            s = fit_footage(s, s.start, s.end, c, by_cam)
            if not any(abs(x - s.start) <= EPS for x in starts):
                part = _containing(c.a.parts, s.start)
                s = s.model_copy(update={"part_id": part.id if part else None})
        out.append(s)
    return out


def _by_cam(tracks: list[CamTrack]) -> dict[str, CamTrack]:
    return {t.camera_id: t for t in tracks}


# ------------------------------------------------------------------ the automatic cuts

def picture_recs(c: Ctx, shots=()) -> dict[str, tuple[float, float]]:
    """The recordings an edit's picture may come from: the automatic edit's (boothsync.edit.guard), plus
    any a locked cut (a hand pick) is on."""
    out = dict(c.auto)
    for s in shots:
        if s.locked and s.recording_id in c.recs:
            out[s.recording_id] = c.recs[s.recording_id]
    return out


def beat_times(c: Ctx) -> np.ndarray:
    return np.array([b.t for b in c.a.grid.beats], float)


def make_cuts(c: Ctx, tracks: list[CamTrack], seed: int, fixed=(), *, span=None, inputs_hash: str = "") -> Edit:
    """The automatic edit (`generate`) from the recordings it may use, off start-up, stop and bad frames."""
    recs = picture_recs(c, fixed)
    return generate(c.a, tracks, recs, c.settings, seed, c.a.duration_s, fixed, inputs_hash=inputs_hash,
                    span=span, owner=recording_owner(c.project), bars=c.bars, bad=c.bad,
                    cut_recs=guard.trimmed(c.project, recs), edges=guard.edges(c.project, c.recs))


# ------------------------------------------------------------------ copy from the set

def current_set_edit(c: Ctx) -> Edit | None:
    """The full set's edit when it is current (made from what the set is now), else None."""
    edit, _ = store.read_edit(c.project_dir)
    if edit is None or not store.is_current(edit.inputs_hash, store.inputs_hash(c.a, c.project, c.videos, people=c.people),
                                            (store.inputs_hash(c.a, c.project, c.videos),
                                             store.inputs_hash(c.a, c.project, c.videos, legacy=True))):
        return None
    return edit


def copied(set_edit: Edit, start: float, end: float, c: Ctx, tracks: list[CamTrack]) -> list[Shot] | None:
    """The set's shots over [start, end), refitted where trimmed or stretched; None when none overlap."""
    shots = copy_span(set_edit, start, end, c.a)
    return refit_changed(shots, set_edit.shots, c, _by_cam(tracks)) if shots is not None else None


def copy_or_fresh(c: Ctx, tracks: list[CamTrack], seed: int, gen_tracks: list[CamTrack] | None = None) -> Edit:
    """A clip's edit copied from the set's current cuts over its span; fresh cuts (with a note
    saying so) when the set has none there yet. Effects are left to the caller."""
    set_edit = current_set_edit(c)
    shots = copied(set_edit, *c.span, c, tracks) if set_edit is not None else None
    if shots is None:
        # the project's own recordings, as the set's edit is made with: a recording too short to be
        # on air at a beat can still take over where the picture ends
        edit = make_cuts(c, gen_tracks if gen_tracks is not None else tracks, seed, inputs_hash=c.hash, span=c.span)
        edit.notes.append(FRESH)
        return edit
    stats, notes = restat(c.a, tracks, c.recs, c.settings, c.a.duration_s, shots, span=c.span)
    return Edit(created_at=datetime.now(UTC), seed=set_edit.seed, inputs_hash=c.hash, settings=c.settings,
                shots=shots, stats=stats, notes=notes)


# ------------------------------------------------------------------ ops

def set_framing(op: SetFramingOp, cur: Edit) -> Edit:
    idx = next((k for k, s in enumerate(cur.shots) if s.start - EPS <= op.t < s.end - EPS), None)
    if idx is None:
        raise Refused("There's no cut there.")
    shots = list(cur.shots)
    shots[idx] = shots[idx].model_copy(update={"framing": op.framing,
                                               "locked": shots[idx].locked or op.framing is not None})
    return cur.model_copy(update={"shots": shots})


def _nearest_beat(bt: np.ndarray, x: float) -> float:
    k = int(np.clip(np.searchsorted(bt, x), 0, len(bt) - 1))
    if k > 0 and abs(bt[k - 1] - x) <= abs(bt[k] - x):
        k -= 1
    return float(bt[k])


def span_allowed(new: float, old: float) -> bool:
    """15 to 60 s, or a clip outside that range moving toward it without passing it."""
    if CLIP_MIN_S - EPS <= new <= CLIP_MAX_S + EPS:
        return True
    return (old > CLIP_MAX_S and CLIP_MIN_S - EPS <= new < old - EPS) or (
        old < CLIP_MIN_S and old + EPS < new <= CLIP_MAX_S + EPS)


def set_span(op: SetSpanOp, cur: Edit, c: Ctx, tracks: list[CamTrack], gen_tracks: list[CamTrack] | None = None) -> Edit:
    """The clip's edit over a new span (ends on the nearest grid beats): shots outside it dropped,
    those crossing it trimmed (refitted), added time filled with the set's cuts where the set's
    edit is current, else with fresh cuts around the kept ones. A dropped locked cut gets a note."""
    a = c.a
    bt = np.array([b.t for b in a.grid.beats], float)
    if not len(bt):
        raise Refused(NO_BEAT)
    s, e = max(0.0, _nearest_beat(bt, op.start)), min(a.duration_s, _nearest_beat(bt, op.end))
    old0, old1 = edit_span(cur)
    if e <= s + EPS or not span_allowed(e - s, old1 - old0):
        raise Refused(SPAN_LIMITS)
    if abs(s - old0) <= EPS and abs(e - old1) <= EPS:
        return cur
    kept, dropped = trim_or_extend(cur, s, e, a)
    kept = refit_changed(kept, cur.shots, c, _by_cam(tracks))
    shots, from_set = _fill(kept, s, e, c, tracks, cur.seed, gen_tracks)
    notes = [n for n in cur.notes if not (from_set and n.code == FRESH.code)]  # no longer true
    notes += [cut_dropped(cur.shots.index(d) + 1) for d in dropped if d.locked]
    return cur.model_copy(update={"shots": shots, "notes": notes})


def cut_dropped(n: int) -> EditNote:
    """Cut `n` (1-based, in the clip's edit before the change) was locked and is now outside the clip."""
    return EditNote(code="cut_dropped", text=f"Cut {n} was set by hand and is now outside the clip. Undo to keep it.")


def _fill(kept: list[Shot], s: float, e: float, c: Ctx, tracks: list[CamTrack],
          seed: int, gen_tracks: list[CamTrack] | None = None) -> tuple[list[Shot], bool]:
    """(the shots over [s, e) around `kept`, whether the added time was copied from the set)."""
    set_edit = current_set_edit(c)
    if set_edit is not None:
        head_end = kept[0].start if kept else e
        head = copied(set_edit, s, head_end, c, tracks) if head_end > s + EPS else []
        tail = copied(set_edit, kept[-1].end, e, c, tracks) if kept and e > kept[-1].end + EPS else []
        if head is not None and tail is not None:
            return [*head, *kept, *tail], bool(head or tail)
    return make_cuts(c, gen_tracks if gen_tracks is not None else tracks, seed, kept, span=(s, e)).shots, False
