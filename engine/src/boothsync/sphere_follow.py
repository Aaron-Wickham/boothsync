"""Follow the DJ around a 360 picture: which way they are from the camera, all through a recording, as a smooth way for a
view to turn along.

People are looked for in a wide view around where an angle looks (`region`), not in the angle's own: a close one loses them
the moment they step aside, and it moves whenever it is aimed. Angles that look about the same way share what was found.
The view keeps the DJ where the user put them in the frame: it is the angle's own view, turned by as much as they are away
from where they mostly are (`Path360.turned`). The screens do the same sum (ui/src/lib/aim.ts): change both together."""
from __future__ import annotations

import bisect
import hashlib
import math
import statistics
from collections.abc import Sequence
from dataclasses import dataclass
from functools import cached_property

from boothsync.clips_framing import _centred, _compress, _eased, _taut
from boothsync.edit.dj_track import Seen
from boothsync.follow import way_through
from boothsync.media.sphere import look_at
from boothsync.project.models import View

REGION_FOV = 120.0
_YAW_STEP, _PITCH_STEP = 45.0, 30.0
STEP_S = 0.1
ROOM = 4.0  # degrees the DJ may sway either way without the view turning
EASE_S = 1.2  # a turn starts and stops over about this long
_UNIT = 100.0  # degrees in the unit the clip framing's sums are made for (a picture's width)
PITCH_MOST = 90.0


def turn(deg: float) -> float:
    """The same direction, -180 to 180."""
    return (deg + 180) % 360 - 180


def region(view: View) -> View:
    """The wide view people are looked for in, for an angle that looks there."""
    pitch = min(max(round(view.pitch / _PITCH_STEP) * _PITCH_STEP, -60.0), 60.0)
    return View(yaw=turn(round(view.yaw / _YAW_STEP) * _YAW_STEP), pitch=pitch, fov=REGION_FOV)


AREAS = tuple(region(View(yaw=y * _YAW_STEP - 180, pitch=p * _PITCH_STEP - 60)) for y in range(8) for p in range(5))  # every one there is


def region_id(lead_rec: str, area: View) -> str:
    """The name its people are kept under (boothsync.edit.people)."""
    return f"{lead_rec}-around{area.yaw:+.0f}{area.pitch:+.0f}"


Line = tuple[tuple[float, float], ...]


@dataclass(frozen=True)
class Path360:
    """Which way the DJ is: (recording time, degrees) corners of straight lines, unwrapped, and where they mostly are."""

    yaw: Line
    pitch: Line
    middle: tuple[float, float]

    @staticmethod
    def _on(line: Line, t: float) -> float:
        i = bisect.bisect_right(line, (t, math.inf))
        if i == 0:
            return line[0][1]
        if i == len(line):
            return line[-1][1]
        (a, x), (b, y) = line[i - 1], line[i]
        return x + (y - x) * (t - a) / (b - a)

    def off(self, t: float) -> tuple[float, float]:
        """How far they are at `t` from where they mostly are (right, up)."""
        return self._on(self.yaw, t) - self.middle[0], self._on(self.pitch, t) - self.middle[1]

    def anchored(self, view: View) -> View:
        """The view, or turned to the DJ where it wouldn't have them in the picture (in whatever shape that is)."""
        room = math.degrees(math.atan(math.tan(math.radians(view.fov) / 2) * 9 / 16))
        if abs(turn(self.middle[0] - view.yaw)) <= room + 0.01 and abs(self.middle[1] - view.pitch) <= room + 0.01:
            return view
        return view.model_copy(update={"yaw": turn(self.middle[0]), "pitch": self.middle[1]})

    def turned(self, view: View, t: float) -> View:
        view = self.anchored(view)
        dy, dp = self.off(t)
        return view.model_copy(update={"yaw": turn(view.yaw + dy), "pitch": min(max(view.pitch + dp, -PITCH_MOST), PITCH_MOST)})

    def base(self, view: View, t: float) -> View:
        """The view to follow with, for it to be `view` at `t`."""
        dy, dp = self.off(t)
        return view.model_copy(update={"yaw": turn(view.yaw - dy), "pitch": min(max(view.pitch - dp, -PITCH_MOST), PITCH_MOST)})

    @cached_property
    def name(self) -> str:
        return hashlib.sha256(repr((self.yaw, self.pitch, self.middle)).encode()).hexdigest()[:12]


def _smooth(times: list[float], degs: list[float]) -> Line:
    xs, room = [d / _UNIT for d in degs], ROOM / _UNIT
    lo, hi = [x - room for x in xs], [x + room for x in xs]
    way = _centred(_taut(lo, hi), lo, hi, list(xs), STEP_S)
    way = _eased(way, max(1, round(EASE_S / STEP_S / 2)))
    return tuple((round(t, 3), round(x * _UNIT, 3)) for t, x in _compress(times, way))


def path_through(track: Sequence[Seen | None], rate: float, area: View) -> Path360 | None:
    """The way a view turns to stay on the DJ seen in `area`; None when they never were."""
    way = way_through(track, rate)
    if way is None or len(way.points) < 2:
        return None
    at = [look_at(area, 16, 9, x, y) for x, y in way.points]
    yaws, pitches = [area.yaw + turn(lon - area.yaw) for lon, _ in at], [lat for _, lat in at]
    n = max(1, math.floor((len(at) - 1) / rate / STEP_S))
    times = [k * STEP_S for k in range(n + 1)]

    def between(v: list[float]) -> list[float]:
        out = []
        for t in times:
            p = min(t * rate, len(v) - 1.0)
            i = min(math.floor(p), len(v) - 2)
            out.append(v[i] + (v[i + 1] - v[i]) * (p - i))
        return out

    seen = [i for i, s in enumerate(track) if s is not None]
    middle = (round(statistics.median(yaws[i] for i in seen), 3), round(statistics.median(pitches[i] for i in seen), 3))
    return Path360(_smooth(times, between(yaws)), _smooth(times, between(pitches)), middle)
