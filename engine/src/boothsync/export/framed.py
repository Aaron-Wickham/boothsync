"""A camera's picture in a frame of another shape than its own: the vertical clips, and a full set saved 9:16, 4:5 or 1:1.

The picture covers the frame (clips_framing.fit) times the cut's Motion zoom, and is moved across by its framing (the
cut's own, else its camera's):
- Fixed: the window's centre at x. An editor zooms around the picture's centre, so with Motion the item gets two Position
  keys on the Scale keys' frames, the offset growing with the zoom.
- Follow the DJ: one Position key per point of the follow path (clips_framing.follow_path, in the recording's own time),
  Scale sampled on the same frames when Motion zooms. A camera without people data is framed Fixed.
Motion's own sideways moves (aim, pan, whip, shake) stay out: the framing decides where the picture sits.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from boothsync.clips_framing import dj_of, fit, follow_path, follow_x, offset_px
from boothsync.edit.models import Shot
from boothsync.edit.people import PeopleAnalysis
from boothsync.export.common import Builder, Motion, Piece, merge_keys, motion_frames, zoom_at
from boothsync.export.timeline import ClipItem, Keyframe, Param
from boothsync.project.models import Framing, MediaInfo, Project, Recording, framing_for, Camera
from boothsync.sync.service import to_master, to_recording
from boothsync.angles import is_360

People = Callable[[str], PeopleAnalysis | None]
Path = list[tuple[float, float]]


@dataclass(frozen=True)
class Framed:
    """How a sequence is framed: its size, and the people found in each recording (None: Follow is framed Fixed)."""

    size: tuple[int, int]
    people: People


def framing_as(project: Project, cam: Camera) -> Framing:
    """The camera's framing. A 360 angle has none: its view is made in the frame's own shape, and aimed (boothsync.aim)."""
    return Framing() if is_360(cam) else framing_for(project, cam.id)


def framing_of(project: Project, shot: Shot) -> Framing:
    if any(c.id == shot.camera_id and is_360(c) for c in project.cameras):
        return Framing()
    return shot.framing or framing_for(project, shot.camera_id or "")


class Framer:
    def __init__(self, b: Builder, how: Framed):
        self.b, self.how = b, how
        self._paths: dict[tuple, Path | None] = {}

    def lay(self, item: ClipItem, p: Piece, framing: Framing, motion: Motion | None, fa: int, fb: int) -> None:
        """Put the item's picture where `framing` says. `fa`, `fb`: the whole cut's frames, which a follow path is worked out over."""
        m = p.rec.media[p.file]
        path = self._follow(p.rec, framing, motion, fa, fb, m) if framing.mode == "follow" else None
        self._place(item, p, framing.x if path is None else path, motion)

    def lay_still(self, item: ClipItem, rec: Recording, framing: Framing, at: float, m: MediaInfo) -> None:
        """The same for a held frame, `at` seconds into its recording."""
        x, pa = framing.x, self.how.people(rec.id) if framing.mode == "follow" else None
        if pa is not None:
            x = follow_x(dj_of(self.b.project, rec.id, pa), pa.rate, at, x)
        dx = offset_px(x, m.width, m.height, 1.0, self.how.size)
        if abs(dx) > 1e-6:
            item.params.append(Param(name="position", point=(dx, 0.0)))

    def _follow(self, rec: Recording, framing: Framing, motion: Motion | None, fa: int, fb: int, m: MediaInfo) -> Path | None:
        """(sequence frame, x) points of the window following the DJ, from the cut's first frame to its last; None without
        people data."""
        key = (rec.id, m.width, m.height, fa, fb, framing.x)
        if key not in self._paths:
            self._paths[key] = self._path(rec, framing.x, motion, fa, fb, m.width, m.height)
        return self._paths[key]

    def _path(self, rec: Recording, start_x: float, motion: Motion | None, fa: int, fb: int, src_w: int, src_h: int) -> Path | None:
        b, pa = self.b, self.how.people(rec.id)
        if pa is None:
            return None
        sync = b.syncs[rec.id]
        last = max(fa, fb - 1)

        def frame_of(rec_t: float) -> float:
            return (to_master(sync, rec_t) - b.s) * b.fps

        def zooms(rec_t: float) -> float:
            return zoom_at(motion, min(max(frame_of(rec_t), fa), last))

        points = follow_path(dj_of(b.project, rec.id, pa), pa.rate, to_recording(sync, b.time(fa)), to_recording(sync, b.time(last)),
                             start_x, src_w, src_h, zooms, self.how.size)
        return [(frame_of(t), x) for t, x in points]

    def _place(self, item: ClipItem, p: Piece, where: float | Path, motion: Motion | None) -> None:
        """Add the item's Position: fixed at x (`where` a number), keyed on the Scale keys' frames, or along a
        follow path, keyed on the item's first and last frame and each path point's (Scale, when Motion
        zooms, is then sampled on those frames too). A still picture gets one value."""
        m, size = p.rec.media[p.file], self.how.size
        last = p.end - 1
        item.params = [q for q in item.params if q.name != "position"]
        scale = item.params[0]
        fixed = not isinstance(where, list)

        def x_at(frame: float) -> float:
            return where if fixed else _x_at(where, frame)

        # (frame, x): a path point keeps its own x on its rounded frame, so a hold stays still
        if fixed:
            marks = [(k.frame, where) for k in scale.keys]
        elif last > p.start:
            inner = [(round(fr), x) for fr, x in where if p.start < round(fr) < last]
            have = {fr for fr, _ in inner}
            # either side of a Motion split at a drop, so the Scale's jump lands on its frame
            split = [(fr, x_at(fr)) for fr in motion_frames(motion, p.start, last)[1:-1] if fr not in have]
            marks = [(p.start, x_at(p.start)), *sorted(inner + split), (last, x_at(last))]
        else:
            marks = []
        if not marks:  # a still picture: one value
            zoom = zoom_at(motion, p.start)
            item.params.append(Param(name="position", point=(offset_px(x_at(p.start), m.width, m.height, zoom, size), 0.0)))
            return
        keys = merge_keys([Keyframe(frame=fr, point=(offset_px(x, m.width, m.height, zoom_at(motion, fr), size), 0.0))
                           for fr, x in marks])
        item.params.append(Param(name="position", point=keys[0].point, keys=keys))
        if motion is not None and not fixed:
            f = fit(m.width, m.height, size) * 100
            scale.keys = [Keyframe(frame=k.frame, value=f * zoom_at(motion, k.frame)) for k in keys]
            scale.value = scale.keys[0].value


def _x_at(path: Path, frame: float) -> float:
    """The path's x at `frame`, straight between its points (held before the first, after the last)."""
    if frame <= path[0][0]:
        return path[0][1]
    for (f0, x0), (f1, x1) in zip(path, path[1:]):
        if frame <= f1:
            return x1 if f1 - f0 <= 0 else x0 + (x1 - x0) * (frame - f0) / (f1 - f0)
    return path[-1][1]
