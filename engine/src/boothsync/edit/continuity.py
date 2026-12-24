"""The continuity check: the safety net over the final timeline.

`check_edit(edit, project, analysis)` is pure: it reads the shots (and their placed effects) against every
rule the edit is made by and lists what still breaks one, in time order, each with where it is and one
short line:

- same_camera: two shots in a row on one camera (a camera's next file carrying on is one shot, not two)
- jump: the zoom or the window jumps inside a shot (between two Motion events, or across a camera's files)
- sliver: a shot under 2 beats or 0.5 s (the strobe's one-beat shots excepted)
- edge_frames: a shot on a recording's first or last 0.5 s (start-up and stop frames)
- bad_frames: a shot on picture the footage check found unusable (black, blown, flat, blocked, shaking)
- held_frame: a frozen frame (no camera has picture there), and any stretch with no picture at all
- unsynced: an automatic shot on a recording whose sync isn't done or confirmed (a hand pick may be)
- soft_zoom: a zoom past the camera's own pixels
- odd_aspect: an automatic shot in the full set on a camera whose shape doesn't fit the set
- frame_rate: a recording in the edit whose rate doesn't fit the project's
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import asdict, dataclass

import numpy as np

from boothsync.edit import guard
from boothsync.edit.footage import recording_spans
from boothsync.edit.models import Edit, Shot, ShotEffect
from boothsync.edit.picture import BAD_MIN, is_sliver
from boothsync.project.models import Project

JUMP_TOL = 0.003  # scale, and window centre (picture fractions)

TEXT = {
    "same_camera": "{cam} twice in a row",
    "jump": "Zoom jumps inside a shot",
    "sliver": "Shot under 2 beats",
    "edge_frames": "{cam}: start-up or stop frames",
    "bad_frames": "{cam}: unusable picture",
    "held_frame": "Frozen frame: no camera has picture",
    "unsynced": "{cam}: not synced yet",
    "soft_zoom": "{cam}: zoomed past its sharpness",
    "odd_aspect": "{cam}: its shape doesn't fit the set",
    "frame_rate": "{cam}: {fps} fps in a {set_fps} fps set",
}


@dataclass(frozen=True)
class Issue:
    kind: str
    t: float
    end: float
    text: str
    camera_id: str | None = None

    def json(self) -> dict:
        return asdict(self)


def _camera_shot(s: Shot) -> bool:
    return s.camera_id is not None and s.recording_id is not None and s.hold is None and "no_footage" not in s.flags


def _runs(shots: list[Shot]) -> list[list[Shot]]:
    out: list[list[Shot]] = []
    for s in shots:
        if s.cut == "continue" and out:
            out[-1].append(s)
        else:
            out.append([s])
    return out


def _at(e: ShotEffect, t: float) -> tuple[float, float, float]:
    """(scale, x, y) of a Motion event at `t`."""
    if e.keys:
        ks = e.keys
        if t <= ks[0].t:
            return ks[0].scale, ks[0].x, ks[0].y
        for k0, k1 in zip(ks, ks[1:]):
            if t <= k1.t:
                u = (t - k0.t) / (k1.t - k0.t) if k1.t > k0.t else 0.0
                return (k0.scale + (k1.scale - k0.scale) * u, k0.x + (k1.x - k0.x) * u, k0.y + (k1.y - k0.y) * u)
        return ks[-1].scale, ks[-1].x, ks[-1].y
    d = e.end - e.start
    u = (t - e.start) / d if d > 0 else 0.0
    return e.scale_from + (e.scale_to - e.scale_from) * u, 0.5, 0.5


def _motion(run: list[Shot]) -> list[ShotEffect]:
    return sorted((e for s in run for e in s.effects if e.kind == "motion" and e.scale_from is not None
                   and e.scale_to is not None), key=lambda e: e.start)


def _jumps(run: list[Shot]) -> list[float]:
    """Times inside the shot where the picture's scale or window jumps (no event = the picture at rest)."""
    t1 = run[-1].end
    rest = (1.0, 0.5, 0.5)

    def far(u, v) -> bool:
        return max(abs(x - y) for x, y in zip(u, v)) > JUMP_TOL

    out: list[float] = []
    prev_v, prev_t = None, run[0].start  # None: the shot's own start, where anything may begin
    for e in _motion(run):
        if e.start > prev_t + 1e-6:
            if prev_v is not None and far(prev_v, rest):
                out.append(prev_t)
            prev_v = rest
        if prev_v is not None and far(prev_v, _at(e, e.start)):
            out.append(e.start)
        prev_v, prev_t = _at(e, e.end), e.end
    if prev_v is not None and prev_t < t1 - 1e-6 and far(prev_v, rest):
        out.append(prev_t)
    return out


def _overlaps(runs: list[tuple[float, float]], t0: float, t1: float) -> list[tuple[float, float]]:
    return [(max(a, t0), min(b, t1)) for a, b in runs if min(b, t1) - max(a, t0) > BAD_MIN]


def _video_bad(project: Project, videos: Mapping[str, object] | None,
               recs: Mapping[str, tuple[float, float]]) -> dict[str, list[tuple[float, float]]]:
    """The footage check's unusable stretches alone (no start-up or stop frames)."""
    allbad = guard.bad_spans(project, videos, recs)
    edge = guard.edge_runs(project, recs)
    out = {}
    for rid, runs in allbad.items():
        e = edge.get(rid, [])
        out[rid] = [x for r in runs for x in _minus(r, e)]
    return out


def _minus(r: tuple[float, float], cut: list[tuple[float, float]]) -> list[tuple[float, float]]:
    out = [r]
    for a, b in cut:
        nxt = []
        for x, y in out:
            if b <= x or a >= y:
                nxt.append((x, y))
                continue
            if a > x:
                nxt.append((x, a))
            if b < y:
                nxt.append((b, y))
        out = nxt
    return out


def check_edit(edit: Edit, project: Project, analysis, *, videos: Mapping[str, object] | None = None,
               clip: bool = False, caps: Mapping[str, float] | None = None) -> list[Issue]:
    """Everything in `edit` that breaks a rule (see the module docstring). `analysis`: the effective
    analysis (its beat grid measures slivers; None: 0.5 s beats). `videos`: recording id -> VideoAnalysis
    (missing: no unusable stretches known). `clip`: a vertical clip's edit (odd-shaped cameras are fine
    there; zoom caps against the 1080 x 1920 sequence). `caps`: the zoom caps (default from the project)."""
    shots = edit.shots
    labels = {c.id: c.label for c in project.cameras}
    owner = {r.id: c.id for c in project.cameras for r in c.recordings}
    recs = recording_spans(project)
    edges = guard.edge_runs(project, recs)
    vbad = _video_bad(project, videos, recs)
    auto = guard.auto_recordings(project, full_set=False)
    caps = caps if caps is not None else guard.zoom_caps(project, guard.SEQ_SIZE_CLIP if clip else None)
    bt = np.array([b.t for b in analysis.grid.beats], float) if analysis is not None else np.zeros(0)
    out: list[Issue] = []

    def add(kind: str, t0: float, t1: float, cam: str | None = None, **kw) -> None:
        text = TEXT[kind].format(cam=labels.get(cam, "A camera"), **kw)
        if out and out[-1].kind == kind and out[-1].camera_id == cam and abs(out[-1].end - t0) <= 1e-6:
            out[-1] = Issue(kind, out[-1].t, t1, text, cam)
            return
        out.append(Issue(kind, t0, t1, text, cam))

    runs = _runs(shots)
    for prev, run in zip([None, *runs], runs):
        head = run[0]
        t0, t1 = head.start, run[-1].end
        cam = head.camera_id
        if prev is not None and _camera_shot(prev[-1]) and _camera_shot(head) and prev[-1].camera_id == cam:
            add("same_camera", t0, t0, cam)
        if all(_camera_shot(x) for x in run) and head.rate != 1 and is_sliver(bt, t0, t1):
            add("sliver", t0, t1, cam)
        for t in _jumps(run):
            add("jump", t, t, cam)
        for s in run:
            if not _camera_shot(s):
                if s.hold is not None or "held_frame" in s.flags or "no_footage" in s.flags:
                    add("held_frame", s.start, s.end)
                continue
            rid = s.recording_id
            for a, b in _overlaps(edges.get(rid, []), s.start, s.end):
                add("edge_frames", a, b, s.camera_id)
            for a, b in _overlaps(vbad.get(rid, []), s.start, s.end):
                add("bad_frames", a, b, s.camera_id)
            if not s.locked and rid in recs and rid not in auto:
                add("unsynced", s.start, s.end, s.camera_id)
            cap = caps.get(s.camera_id)
            if cap is not None and any(max([e.scale_from or 1.0, e.scale_to or 1.0, *(k.scale for k in e.keys or [])])
                                       > cap + 1e-3 for e in s.effects if e.kind == "motion"):
                add("soft_zoom", s.start, s.end, s.camera_id)
            if not clip and not s.locked:
                c = next((c for c in project.cameras if c.id == s.camera_id), None)
                if c is not None and not guard.in_full_set(project, c):
                    add("odd_aspect", s.start, s.end, s.camera_id)
    out.sort(key=lambda i: (i.t, i.kind))
    out += _rates(project, shots, labels, owner)
    return sorted(out, key=lambda i: (i.t, i.kind))


def _rates(project: Project, shots: list[Shot], labels, owner) -> list[Issue]:
    from boothsync.export.rate import export_fps

    # a rate picked on Export is no camera's fault: the panel says what it does to the motion
    if project.export_settings.fps != "source":
        return []
    pfps = export_fps(project) if project.cameras else None
    recs = {r.id: r for c in project.cameras for r in c.recordings}
    out, seen = [], set()
    for s in shots:
        rid = s.recording_id
        if not _camera_shot(s) or rid in seen or rid not in recs:
            continue
        seen.add(rid)
        fps = next((m.fps for m in recs[rid].media if m.fps is not None), None)
        if guard.rate_mismatch(fps, pfps):
            cam = owner.get(rid)
            out.append(Issue("frame_rate", s.start, s.end, TEXT["frame_rate"].format(
                cam=labels.get(cam, "A camera"), fps=guard.fps_text(fps), set_fps=guard.fps_text(pfps)), cam))
    return out
