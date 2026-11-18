"""A clip's own edit over its master-time span (pure): copying the set's cuts into it, trimming it
to a new span, and the hash of what it was made from (only what the span touches).

The edit itself is a normal `Edit` (stored at edit/clips/<clip_id>.json by `store`) whose shots run
contiguously from the clip's start to its end; `generate(..., span=...)` makes or fills one.
"""
from __future__ import annotations

import numpy as np

from setcut.analysis.effective import EffectiveAnalysis, _containing
from setcut.edit import store
from setcut.edit.models import Edit, Shot
from setcut.edit.video import VideoAnalysis
from setcut.project.models import EditSettings, Project

_EPS = 1e-6


class _Grid:
    """Beat position (fractional grid-beat index) at a time, extrapolated past the ends."""

    def __init__(self, a: EffectiveAnalysis):
        self.t = np.array([b.t for b in a.grid.beats], float)
        self.period = float(np.median(np.diff(self.t))) if len(self.t) > 1 else 0.5

    def pos(self, x: float) -> float:
        t, n = self.t, len(self.t)
        if n < 2:
            return x / self.period
        if x <= t[0]:
            return float((x - t[0]) / (t[1] - t[0]))
        if x >= t[-1]:
            return float(n - 1 + (x - t[-1]) / (t[-1] - t[-2]))
        return float(np.interp(x, t, np.arange(n, dtype=float)))

    def beats(self, t0: float, t1: float) -> float:
        return self.pos(t1) - self.pos(t0)


def _overlapping(shots: list[Shot], start: float, end: float) -> tuple[list[Shot], list[Shot]]:
    """(shots overlapping [start, end), the others)."""
    hit, rest = [], []
    for s in shots:
        (hit if s.end > start + _EPS and s.start < end - _EPS else rest).append(s)
    return hit, rest


def _new_start(start: float) -> dict:
    """The update for a shot whose start is now the clip's: a start cut, with no rate reason."""
    return {"start": start, "cut": "start", "rate": None, "level": None}


def _unsure(s: Shot, a: EffectiveAnalysis) -> list:
    """`s.flags` with held_unsure recomputed for its (new) span."""
    flags = [f for f in s.flags if f != "held_unsure"]
    if any(min(s.end, u1) - max(s.start, u0) > _EPS for u0, u1 in a.grid.unsure):
        flags.append("held_unsure")
    return flags


def copy_span(set_edit: Edit, start: float, end: float, a: EffectiveAnalysis) -> list[Shot] | None:
    """The set's shots over [start, end) as a clip's: copied as they are (camera, recording,
    length, lock, the cut's own Motion and framing), the first and last trimmed to the span. A
    trimmed end shot shorter than one grid beat is merged into its neighbour (which then runs to
    the span's edge). Effects are left to be placed with the clip's settings. None when no shot
    overlaps the span."""
    hit, _ = _overlapping(set_edit.shots, start, end)
    if not hit:
        return None
    g = _Grid(a)
    if len(hit) > 1 and hit[0].start < start - _EPS and g.beats(start, hit[0].end) < 1.0 - _EPS:
        hit = hit[1:]
    if len(hit) > 1 and hit[-1].end > end + _EPS and g.beats(hit[-1].start, end) < 1.0 - _EPS:
        hit = hit[:-1]
    out = [s.model_copy(update={"effects": []}) for s in hit]
    if abs(out[0].start - start) > _EPS:
        part = _containing(a.parts, start)
        out[0] = out[0].model_copy(update={**_new_start(start), "part_id": part.id if part else None})
        out[0] = out[0].model_copy(update={"flags": _unsure(out[0], a)})
    if abs(out[-1].end - end) > _EPS:
        out[-1] = out[-1].model_copy(update={"end": end})
        out[-1] = out[-1].model_copy(update={"flags": _unsure(out[-1], a)})
    return out


def trim_or_extend(edit: Edit, new_start: float, new_end: float) -> tuple[list[Shot], list[Shot]]:
    """A clip's edit for a new span: (the shots kept, trimmed to it; the shots dropped, locked ones
    included, as they were). The caller fills any added time (`generate(..., fixed=kept, span=...)`).
    A kept first shot that no longer starts the clip (lengthened at the start) becomes a lock cut."""
    kept, dropped = _overlapping(edit.shots, new_start, new_end)
    if not kept:
        return [], dropped
    if kept[0].start < new_start - _EPS:
        kept[0] = kept[0].model_copy(update=_new_start(new_start))
    elif kept[0].start > new_start + _EPS and kept[0].cut == "start":
        kept[0] = kept[0].model_copy(update={"cut": "lock"})
    if kept[-1].end > new_end + _EPS:
        kept[-1] = kept[-1].model_copy(update={"end": new_end})
    return kept, dropped


def clip_inputs_hash(a: EffectiveAnalysis, project: Project, videos: dict[str, VideoAnalysis | None],
                     span: tuple[float, float], settings: EditSettings) -> str:
    """As `store.inputs_hash`, but over what the clip's edit reads: the drops, parts, songs, kicks,
    unsure stretches and grid beats within one beat of `span`, the recordings placed over it, the
    span itself and the clip's settings. A change elsewhere in the set leaves it equal."""
    beat = _Grid(a).period
    window = (span[0] - beat, span[1] + beat)
    s = store.clean_settings(settings, [c.id for c in project.cameras])
    doc = store.inputs_doc(a, project, videos, s, window)
    doc["span"] = [span[0], span[1]]
    return store.doc_hash(doc)
