"""Where a 360 angle looks at every moment of a cut: the angle's own way (`Camera.view`, still or following the DJ), or the
cut's (`Shot.aim`): held still, following the DJ, or going from one view to another over the cut.

The screens work out the same views in ui/src/lib/aim.ts: change both together."""
from __future__ import annotations

import hashlib
import math
import os
from collections import OrderedDict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from threading import Lock
from typing import TYPE_CHECKING

from boothsync.angles import camera_view, is_360, lead_recording
from boothsync.export.timeline import ClipItem, Turn, view_at
from boothsync.media.sphere import look_at, view_of, where
from boothsync.project.models import PICKED, Aim, Camera, DjPick, Project, Recording, View
from boothsync.sphere_follow import AREAS, Path360, path_through, region_id, turn
from boothsync.sync.service import to_recording

if TYPE_CHECKING:
    from boothsync.edit.dj_track import Seen
    from boothsync.edit.models import Shot
    from boothsync.edit.people import PeopleAnalysis
    from boothsync.export.common import Builder, Piece
    from boothsync.follow import Way
    from boothsync.grade import Look

MOVE_STEPS = 64  # straight lines a move is drawn with
_PAD_S = 1.5  # keys go on this long past the cut, for a file with room at its ends
_STILL = 0.02  # degrees: less than this is no move


def camera_of(p: Project, rec_id: str) -> Camera | None:
    return next((c for c in p.cameras if any(r.id == rec_id for r in c.recordings)), None)


def aim_of(cam: Camera, shot: Shot | None = None) -> Aim | None:
    """How the cut's 360 angle is aimed; None for a camera that isn't 360."""
    if not is_360(cam):
        return None
    if shot is not None and shot.aim is not None:
        return shot.aim
    return Aim(mode="follow" if cam.follow else "hold", view=camera_view(cam))


def moved(aim: Aim, u: float) -> View:
    """The view `u` (0 to 1) of the way through a move: off gently, and to a stop the same way."""
    a, z = aim.view, aim.end or aim.view
    u = min(max(u, 0.0), 1.0)
    k = u * u * (3 - 2 * u)
    return View(yaw=turn(a.yaw + turn(z.yaw - a.yaw) * k), pitch=a.pitch + (z.pitch - a.pitch) * k, roll=a.roll + (z.roll - a.roll) * k, fov=a.fov + (z.fov - a.fov) * k)


@dataclass(frozen=True)
class Turning:
    """An aim over one recording. `t0`, `t1`: the whole cut, in the recording's time; `late`: how much later its sound is
    than its picture (the path is the picture's)."""

    aim: Aim
    path: Path360 | None
    t0: float
    t1: float
    late: float = 0.0

    def at(self, t: float) -> View:
        """The view at `t` of the picture."""
        if self.aim.mode == "follow" and self.path is not None:
            return self.path.turned(self.aim.view, t)
        if self.aim.mode == "move" and self.t1 > self.t0:
            return moved(self.aim, (t + self.late - self.t0) / (self.t1 - self.t0))
        return self.aim.view

    def corners(self, a: float, b: float) -> list[float]:
        """The times from a to b the view has to be told at for straight lines between them to say it all."""
        if self.aim.mode == "follow" and self.path is not None:
            return sorted({a, b, *(t for line in (self.path.yaw, self.path.pitch) for t, _ in line if a < t < b)})
        if self.aim.mode == "move" and self.t1 > self.t0:
            step = (self.t1 - self.t0) / MOVE_STEPS
            return sorted({a, b, *(t for k in range(MOVE_STEPS + 1) if a < (t := self.t0 - self.late + k * step) < b)})
        return [a]


# -- where the DJ was found -----------------------------------------------------------------

_NEAR = 35.0  # degrees: people found around a place this close to where a view looks do for it too
_found: OrderedDict[tuple, tuple[bool, Path360 | None]] = OrderedDict()
_guard = Lock()


@dataclass(frozen=True)
class Found:
    """People were looked for around `area`. `path`: the DJ's way there; None when nobody was seen."""

    area: View
    path: Path360 | None


def _apart(a: View, b: View) -> float:
    return max(abs(turn(a.yaw - b.yaw)) * math.cos(math.radians(a.pitch)), abs(a.pitch - b.pitch))


def _dj_in(people: PeopleAnalysis, role: str, pins: tuple[tuple[float, float, float], ...]) -> list[Seen | None]:
    """The DJ among the people found. In dark, colored light it can be that only their body poses were seen, all night long:
    on a flat camera that is nobody to go by, but here the user aimed at someone and asked to follow them."""
    from boothsync.edit.people import PeopleAnalysis

    got = people.track(role, pins)
    if any(got) or not people.poses or not any(people.poses):
        return got
    return PeopleAnalysis(rec_id=people.rec_id, proxy_mtime_ns=people.proxy_mtime_ns, rate=people.rate, samples=people.poses).track(role, pins)


def found_for(p: Project, rec: Recording, view: View) -> Found | None:
    """What was found around where `view` looks, in the preview as it is now; None when nobody has looked. A view near one
    that was looked around already uses that: aiming a little to the side must not mean minutes of looking again."""
    from boothsync.edit.people import load_people, people_path

    cam = camera_of(p, rec.id)
    if cam is None or not rec.proxy_path:
        return None
    lead, folder = lead_recording(p, rec.id), Path(rec.proxy_path).parent.parent  # <project>/proxies/<recording>.mp4
    try:
        there = {f.name for f in os.scandir(people_path(folder, lead).parent)}
        made = Path(rec.proxy_path).stat().st_mtime_ns
    except OSError:
        return None
    close = sorted((_apart(view, area), region_id(lead, area), area) for area in AREAS)
    for off, name, area in ((o, n, a) for o, n, a in close if o <= _NEAR and f"{n}.json" in there):
        file, pins = people_path(folder, name), pins_in(p, lead, area)
        try:
            key = (str(file), file.stat().st_mtime_ns, made, cam.role, pins)
        except OSError:
            continue
        with _guard:
            hit = _found.get(key)
        if hit is None:
            people = load_people(folder, name, Path(rec.proxy_path))
            hit = (people is not None, path_through(_dj_in(people, cam.role, pins), people.rate, area) if people is not None else None)
            with _guard:
                _found[key] = hit
                while len(_found) > 64:
                    _found.popitem(last=False)
        if hit[0]:
            return Found(area, hit[1])
    return None


def path_of(p: Project, rec: Recording, view: View) -> Path360 | None:
    """The DJ's way around the picture, for a view that looks about there; None while nobody has looked for them, or they weren't seen."""
    got = found_for(p, rec, view)
    return got.path if got is not None else None


def follows(p: Project, rec: Recording, shot: Shot | None = None) -> View | None:
    """The view a cut follows the DJ from, if it does."""
    cam = camera_of(p, rec.id)
    aim = aim_of(cam, shot) if cam is not None else None
    return aim.view if aim is not None and aim.mode == "follow" else None


def held_still(p: Project, shots: Iterable[Shot]) -> list[str]:
    """What to say of the 360 angles whose cuts should follow the DJ, but hold still: nobody was found there (yet)."""
    recs = {r.id: (c, r) for c in p.cameras for r in c.recordings}
    out: list[str] = []
    for shot in shots:
        cam, rec = recs.get(shot.recording_id or "", (None, None))
        if cam is None or rec is None or shot.hold is not None or (view := follows(p, rec, shot)) is None:
            continue
        got = found_for(p, rec, view)
        if got is None:
            out.append(f"{cam.label} holds still where it should follow the DJ: BoothSync hasn't finished finding them.")
        elif got.path is None:
            out.append(f"{cam.label} holds still where it should follow the DJ: nobody was found there.")
    return list(dict.fromkeys(out))


def picks_in(p: Project, lead: str, area: View) -> list[tuple[DjPick, tuple[float, float]]]:
    """The picks of who the DJ is that fall in `area`, each with its place in the area's picture. They are kept as places in
    the whole one, for whichever of the camera's angles they were made on."""
    out = []
    for framing in p.vertical_framing.values():
        for pick in framing.dj:
            if pick.y is None or not pick.rec_id.endswith(PICKED) or lead_recording(p, pick.rec_id.removesuffix(PICKED)) != lead:
                continue
            at = where(area, 16, 9, pick.x * 360 - 180, 90 - pick.y * 180)
            if at is not None and 0 <= at[0] <= 1 and 0 <= at[1] <= 1:
                out.append((pick, at))
    return out


def pins_in(p: Project, lead: str, area: View) -> tuple[tuple[float, float, float], ...]:
    return tuple((pick.t, *at) for pick, at in picks_in(p, lead, area))


def turning_of(p: Project, rec: Recording, shot: Shot | None = None, span: tuple[float, float] | None = None, late: float = 0.0) -> Turning | None:
    """How the recording's view goes over a cut (`span`: the whole of it, in master time), or as its angle does by itself."""
    cam = camera_of(p, rec.id)
    aim = aim_of(cam, shot) if cam is not None and view_of(rec) is not None else None
    if aim is None:
        return None
    sync = p.sync.get(rec.id)
    t0, t1 = (to_recording(sync, t) for t in span) if span is not None and sync is not None else (0.0, 0.0)
    return Turning(aim, path_of(p, rec, aim.view) if aim.mode == "follow" else None, t0, t1, late)


def aim_item(b: Builder, item: ClipItem, p: Piece, shot: Shot | None = None, span: tuple[float, float] | None = None) -> None:
    """Say on the item where it looks: one view, or corners it goes along in a straight line (`ClipItem.turns`)."""
    tr = turning_of(b.project, p.rec, shot, span, b.delay.get(p.rec.id, 0.0))
    if tr is None:
        return
    before = sum(m.duration_s for m in p.rec.media[:p.file])
    first, last = max(0.0, p.src_in - _PAD_S * b.fps), p.src_out + _PAD_S * b.fps
    times = tr.corners(before + first / b.fps, before + last / b.fps)
    turns: list[Turn] = []
    for t in times:
        v = tr.at(t)
        yaw = v.yaw if not turns else turns[-1].yaw + turn(v.yaw - turns[-1].yaw)  # never the long way round
        turns.append(Turn(at=round((t - before) * b.fps, 3), yaw=round(yaw, 4), pitch=round(v.pitch, 4), roll=round(v.roll, 4), fov=round(v.fov, 4)))
    item.view = tr.at(before + p.src_in / b.fps)
    same = all(max(abs(x.yaw - turns[0].yaw), abs(x.pitch - turns[0].pitch), abs(x.roll - turns[0].roll), abs(x.fov - turns[0].fov)) < _STILL for x in turns)
    item.turns = [] if same else turns


def view_then(p: Project, rec: Recording, t: float, shot: Shot | None = None, span: tuple[float, float] | None = None) -> View | None:
    """The view at `t` of the recording's picture; None for a camera that isn't 360."""
    tr = turning_of(p, rec, shot, span)
    return tr.at(t) if tr is not None else None


def turns_name(view: View | None, turns: Sequence[Turn]) -> str:
    """A short name for where an item looks, for a file made of it."""
    from boothsync.media.sphere import view_name

    if not turns:
        return view_name(view or View())
    return hashlib.sha256(repr([(x.at, x.yaw, x.pitch, x.roll, x.fov) for x in turns]).encode()).hexdigest()[:10]


def way_in(way: Way, static: View, view: View) -> Way:
    """The DJ's way across the angle's own still picture, as places in another view, both 16:9."""
    from boothsync.follow import Way

    return Way(way.rate, tuple(tuple(round(v, 4) for v in where(view, 16, 9, *look_at(static, 16, 9, *p)) or (-1.0, -1.0)) for p in way.points))


def look_in(look: Look, rec: Recording, view: View | None) -> Look:
    """The colour of the recording for one picture of it, taken in `view`: an area that follows the DJ is where they are there."""
    static = view_of(rec)
    if view is None or static is None or view == static or look.way is None:
        return look
    way = way_in(look.way, static, view)
    return replace(look, way=way, end=look.end and replace(look.end, way=way))


def item_way(way: Way, rec: Recording, item: ClipItem, fps: float) -> Way:
    """The DJ's way across an angle's own still picture, as places in the view the item has of them."""
    from boothsync.follow import Way

    static = view_of(rec)
    if static is None or (not item.turns and item.view == static):
        return way
    before = 0.0
    for m in rec.media:
        if Path(m.path).name == item.name:
            break
        before += m.duration_s
    if not any(Path(m.path).name == item.name for m in rec.media):  # a held frame: one view, whatever the time
        return way_in(way, static, item.view or static)
    first = max(0, int((before + item.src_in / fps) * way.rate) - 1)
    last = min(len(way.points), int((before + item.src_out / fps) * way.rate) + 3)
    out = list(way.points)
    for i in range(first, last):
        x, y = where(view_at(item, (i / way.rate - before) * fps), 16, 9, *look_at(static, 16, 9, *way.points[i])) or (-1.0, -1.0)
        out[i] = (round(x, 4), round(y, 4))
    return Way(way.rate, tuple(out))
