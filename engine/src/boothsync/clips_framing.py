"""Framing maths: where a narrower window sits on a wider camera picture. The window is 1080 x 1920 (a vertical
clip's) unless another `frame` is given: a clip or a full set saved 9:16, 4:5 or 1:1.

The picture is scaled by `fit` (it covers the frame) times the cut's zoom; the window is the middle of it, the
frame's own width. `x` is the window's centre across the picture (0 = left
edge, 1 = right edge). Pure functions: the export and the UI's TypeScript twin (ui/src/lib/framing.ts)
use the same constants and steps, so the preview and the render agree.

Follow the DJ (`follow_path`) films one cut the way a camera operator who has seen it before would.
Who the DJ is comes from `edit.dj_track`: their head at every sample of the recording, None while they
aren't seen. From t0 to t1, in steps of about STEP_S:
- Where the head is known, the window's centre has to stay close to it: within half of ZONE of the
  window's width. Where it isn't, the window may be anywhere.
- If one place works for the whole cut (the head stays within the middle SAFE of the window), the window
  stays there, as near the middle of where the head goes as it can.
- Otherwise it takes the shortest way that keeps to those bounds (a string pulled tight between them):
  still while it can be, then straight and no faster than it has to be, starting before the DJ gets
  there because the whole cut is known. The zone is the narrowest of ZONES that keeps the window under
  MAX_SPEED.
- While they cross the picture, not just sway in place, the zone gets smaller the further they go (TRAVEL), so the
  window sets off sooner and keeps up instead of trailing them with half a head cut off.
- When the DJ leaves by the side of the picture, the window waits at that side instead of drifting over the
  people who are left, and sets off in time to be there, at half of MAX_SPEED, when they are seen again.
- Where it holds still for HOLD_S or more it sits centred on the DJ, not at the edge of the zone.
- The corners are rounded over EASE_S, so it speeds up and slows down instead of jerking.
- Last, whatever the easing did, the head stays within the middle SAFE of the window, and the window
  inside the picture (`clamp_x`). Keeping the head in comes before the speed limit.
- With nobody seen in the whole cut it holds at the nearest place they were seen within NEAR_S of it,
  else at the slider (`start_x`).
The path keeps the points where the window's speed changes. Straight lines between them pass within
TOLERANCE of every step, so the app and the export, which both interpolate linearly, draw the same path.
"""
from __future__ import annotations

import math
import statistics
from collections.abc import Callable, Sequence

from boothsync.edit.dj_track import Seen
from boothsync.edit.people import PeopleAnalysis
from boothsync.project.models import Framing, Project, framing_for

WINDOW_W, WINDOW_H = 1080, 1920
ZONES = (0.3, 0.4, 0.5)  # middle fraction of the window the head may move in without the window following
SAFE = 0.6  # the head never leaves this middle fraction of the window
TRAVEL = (0.05, 0.15)  # picture widths the head goes in TRAVEL_S: past the first the zone gets smaller, down to ...
TRAVEL_ZONE = 0.3  # ... this share of it at the second: someone crossing the picture is kept near the middle
TRAVEL_S = 1.0  # measured over this long around each step
MAX_SPEED = 0.35  # picture widths per second
EASE_S = 0.7  # a change of speed is spread over about this long
HOLD_S = 1.5  # a hold at least this long is centred on the DJ
NEAR_S = 3.0  # nobody seen in the cut: where they were this long before or after it still counts
STEP_S = 0.1  # the path is worked out in steps of about this
TOLERANCE = 0.0004  # picture widths a dropped point may be off the straight line (2 px of a 5.3K picture)

FOLLOW_SEEN = 0.5  # the DJ seen in this share of a camera's footage: its clips follow them ...
FIXED_SEEN = 0.1  # ... in at least this share: a window held where they usually are; less: the middle
NOT_THE_DJ = frozenset({"crowd", "decks"})  # cameras whose people are not the DJ to follow

_EPS = 1e-9

Track = Sequence[Seen | None]


def fit(src_w: float, src_h: float, frame: tuple[int, int] = (WINDOW_W, WINDOW_H)) -> float:
    """Scale that makes the picture cover `frame`: a clip's, or another shape's."""
    return max(frame[0] / src_w, frame[1] / src_h)


def _half_window(src_w: float, src_h: float, zoom: float, frame: tuple[int, int] = (WINDOW_W, WINDOW_H)) -> float:
    """Half the window's width as a fraction of the (scaled, zoomed) picture's width."""
    return 0.5 * frame[0] / (src_w * fit(src_w, src_h, frame) * zoom)


def clamp_x(x: float, src_w: float, src_h: float, zoom: float, frame: tuple[int, int] = (WINDOW_W, WINDOW_H)) -> float:
    """The window centre, kept so the window stays inside the picture."""
    half = _half_window(src_w, src_h, zoom, frame)
    if half >= 0.5:
        return 0.5
    return min(max(x, half), 1.0 - half)


def offset_px(x: float, src_w: float, src_h: float, zoom: float, frame: tuple[int, int] = (WINDOW_W, WINDOW_H)) -> float:
    """The picture's horizontal Position offset in sequence px (dy is always 0)."""
    return (0.5 - clamp_x(x, src_w, src_h, zoom, frame)) * src_w * fit(src_w, src_h, frame) * zoom


def default_framing(tracks: Sequence[Track], role: str) -> Framing:
    """The framing a camera's vertical clips start with, from the DJ's track in each of its recordings:
    Follow the DJ where they are seen most of the time, with `x` where their head usually is (the window's
    place while they are out of sight); held there when they are seen less; the middle for a camera that
    isn't on the DJ, or without anyone."""
    total = sum(len(t) for t in tracks)
    if role in NOT_THE_DJ or not total:
        return Framing()
    heads = [s.hx for t in tracks for s in t if s is not None]
    seen = len(heads) / total
    if seen < FIXED_SEEN:
        return Framing()
    x = round(min(max(statistics.median(heads), 0.0), 1.0), 3)
    return Framing(mode="follow" if seen >= FOLLOW_SEEN else "fixed", x=x)


def dj_of(project: Project, rec_id: str, people: PeopleAnalysis) -> list[Seen | None]:
    """The DJ at every sample of the recording: who they are is told by its camera's role and the user's picks."""
    cam = next((c for c in project.cameras if any(r.id == rec_id for r in c.recordings)), None)
    if cam is None:
        return people.track()
    pins = [(p.t, p.x, p.y) for p in framing_for(project, cam.id).dj if p.rec_id == rec_id]
    return people.track(cam.role, pins)


def head_at(track: Track, rate: float, t: float) -> float | None:
    """Where across the picture the DJ's head is at recording time `t`: straight between the samples around
    it; the one sample when only one of them has it; None when neither does."""
    p = t * rate
    i = math.floor(p + _EPS)
    a = track[i] if 0 <= i < len(track) else None
    b = track[i + 1] if 0 <= i + 1 < len(track) else None
    if a is None:
        return None if b is None or p - i < 0.5 else b[0]
    if b is None:
        return a[0] if p - i < 0.5 + _EPS else None
    return a[0] + (b[0] - a[0]) * max(0.0, p - i)


def follow_x(track: Track, rate: float, t: float, start_x: float) -> float:
    """Where a window following the DJ looks at recording time `t` (the clip's thumbnail): their head, or
    `start_x` when they aren't there. Not clamped."""
    x = head_at(track, rate, t)
    return start_x if x is None else x


def follow_path(track: Track, rate: float, t0: float, t1: float, start_x: float,
                src_w: float, src_h: float, zooms: Callable[[float], float],
                frame: tuple[int, int] = (WINDOW_W, WINDOW_H)) -> list[tuple[float, float]]:
    """(time, x) points of the window following the DJ from t0 to t1. `track[i]` is the DJ at time i / rate
    over the whole recording (dj_track); `zooms(t)` is the clip's zoom at t."""
    return _compress(*_plan(track, rate, t0, t1, start_x, src_w, src_h, zooms, frame))


def _plan(track: Track, rate: float, t0: float, t1: float, start_x: float,
          src_w: float, src_h: float, zooms: Callable[[float], float], frame: tuple[int, int]) -> tuple[list[float], list[float]]:
    """The window's x at every step from t0 to t1."""
    n = max(1, math.ceil((t1 - t0) / STEP_S - _EPS))
    dt = (t1 - t0) / n
    times = [t0 + k * dt for k in range(n)] + [t1]
    halves = [min(0.5, _half_window(src_w, src_h, zooms(t), frame)) for t in times]
    heads = [head_at(track, rate, t) for t in times]

    def keep(x: float, k: int) -> float:  # inside the picture
        return min(max(x, halves[k]), 1.0 - halves[k])

    def bounds(zone: float, rooms: list[float]) -> tuple[list[float], list[float]]:
        lo, hi = [], []
        for k, h in enumerate(heads):
            room = zone * halves[k] * rooms[k]
            lo.append(keep(h - room, k) if h is not None else halves[k])
            hi.append(keep(h + room, k) if h is not None else 1.0 - halves[k])
        return lo, hi

    seen = [h for h in heads if h is not None]
    if not seen:
        x = _near(track, rate, t0, t1)
        return times, [keep(start_x if x is None else x, k) for k in range(n + 1)]
    safe_lo, safe_hi = bounds(SAFE, [1.0] * (n + 1))
    if max(safe_lo) <= min(safe_hi):  # one place does for the whole cut
        x = min(max((min(seen) + max(seen)) / 2, max(safe_lo)), min(safe_hi))
        return times, [x] * (n + 1)
    rooms = _rooms(heads, dt)
    waits = _waits(heads, halves, dt)
    xs: list[float] = []
    for zone in ZONES:
        lo, hi = bounds(zone, rooms)
        for k, x in waits.items():
            lo[k], hi[k] = keep(x - zone * halves[k], k), keep(x + zone * halves[k], k)
        xs = _centred(_taut(lo, hi), lo, hi, heads, dt)
        if _speed(xs, dt) <= MAX_SPEED:
            break
    xs = _eased(xs, max(1, math.floor(EASE_S / dt / 2 + 0.5)))
    return times, [min(max(x, safe_lo[k]), safe_hi[k]) for k, x in enumerate(xs)]


def _rooms(heads: list[float | None], dt: float) -> list[float]:
    """The share of the zone the head may use at every step: all of it, less the further it goes in the TRAVEL_S
    around the step. Someone who sways or nods stays under TRAVEL; someone crossing the picture doesn't."""
    r = max(1, math.floor(TRAVEL_S / dt / 2 + 0.5))
    n = len(heads) - 1
    out = []
    for k in range(n + 1):
        a, b = heads[max(0, k - r)], heads[min(n, k + r)]
        far = 0.0 if a is None or b is None else abs(b - a)
        out.append(1.0 - (1.0 - TRAVEL_ZONE) * min(max((far - TRAVEL[0]) / (TRAVEL[1] - TRAVEL[0]), 0.0), 1.0))
    return out


def _waits(heads: list[float | None], halves: list[float], dt: float) -> dict[int, float]:
    """{step: x} of where the DJ is taken to be while nobody sees them, until the window has to set off for where
    they are seen again: where they were (they ducked, or something hides them), or past the side they left the
    picture by (their head was nearer to it than the window's middle can get)."""
    out: dict[int, float] = {}
    last = -1
    for k, h in enumerate(heads):
        if h is None:
            continue
        was = heads[last] if last >= 0 else None
        if was is not None and k - last > 1:
            place = 0.0 if was < halves[last] else 1.0 if was > 1.0 - halves[last] else was
            there = min(max(h, halves[k]), 1.0 - halves[k])
            for j in range(last + 1, k):
                x = min(max(place, halves[j]), 1.0 - halves[j])
                if (k - j) * dt < abs(there - x) / (MAX_SPEED / 2) + EASE_S:
                    break
                out[j] = place
        last = k
    return out


def _near(track: Track, rate: float, t0: float, t1: float) -> float | None:
    """The head seen nearest the cut, within NEAR_S before or after it."""
    a, b = math.floor(t0 * rate), math.ceil(t1 * rate)
    for d in range(1, math.floor(NEAR_S * rate) + 1):
        for i in (a - d, b + d):
            if 0 <= i < len(track):
                s = track[i]
                if s is not None:
                    return s[0]
    return None


def _speed(xs: list[float], dt: float) -> float:
    return max((abs(b - a) for a, b in zip(xs, xs[1:])), default=0.0) / dt if dt > 0 else 0.0


def _start(lo: list[float], hi: list[float]) -> float:
    """Where a string free to start anywhere starts: it holds still as long as it can, at the side it leaves by."""
    a, b = lo[0], hi[0]
    for low, high in zip(lo, hi):
        if low > b:
            return b
        if high < a:
            return a
        a, b = max(a, low), min(b, high)
    return (a + b) / 2


def _taut(lo: list[float], hi: list[float]) -> list[float]:
    """The shortest way from the first step to the last with lo[k] <= x[k] <= hi[k]: straight lines that
    only bend where they touch a bound."""
    n = len(lo) - 1
    end = _start(lo[::-1], hi[::-1])
    out = [_start(lo, hi)]
    i, x = 0, out[0]
    while i < n:
        low, high = -math.inf, math.inf  # the slopes that still clear every bound so far
        at_low = at_high = i
        j = i + 1
        bend = n
        slope = 0.0
        while j <= n:
            a = ((end if j == n else lo[j]) - x) / (j - i)
            b = ((end if j == n else hi[j]) - x) / (j - i)
            if a > high:
                bend, slope = at_high, high
                break
            if b < low:
                bend, slope = at_low, low
                break
            if a >= low:
                low, at_low = a, j
            if b <= high:
                high, at_high = b, j
            j += 1
        else:
            slope = (end - x) / (n - i)
        for k in range(i + 1, bend + 1):
            out.append(x + slope * (k - i))
        i, x = bend, out[bend]
    return out


def _centred(xs: list[float], lo: list[float], hi: list[float], heads: list[float | None], dt: float) -> list[float]:
    """The same way with every hold of HOLD_S or more moved to the middle of where the DJ is during it, and
    the moves in between pulled tight again."""
    lo, hi = list(lo), list(hi)
    n = len(xs) - 1
    ease = math.ceil(EASE_S / dt)
    moved = False
    a = 0
    while a < n:
        b = a
        while b < n and abs(xs[b + 1] - xs[b]) <= 1e-7:
            b += 1
        if (b - a) * dt >= HOLD_S:
            i = a if a == 0 else a + ease  # leave room for the move into it, and out of it
            j = b if b == n else b - ease
            inside = [h for h in heads[i:j + 1] if h is not None]
            low, high = max(lo[i:j + 1], default=1.0), min(hi[i:j + 1], default=0.0)
            if inside and i <= j and low <= high:
                x = min(max((min(inside) + max(inside)) / 2, low), high)
                lo[i:j + 1] = hi[i:j + 1] = [x] * (j + 1 - i)
                moved = True
        a = max(b, a + 1)
    return _taut(lo, hi) if moved else xs


def _eased(xs: list[float], r: int) -> list[float]:
    """Two passes of a running mean over 2r + 1 steps, the ends carried on straight: corners become curves."""
    n = len(xs) - 1

    def at(v: list[float], k: int) -> float:
        if k < 0:
            return 2 * v[0] - v[min(n, -k)]
        if k > n:
            return 2 * v[n] - v[max(0, 2 * n - k)]
        return v[k]

    for _ in range(2):
        xs = [sum(at(xs, k + d) for d in range(-r, r + 1)) / (2 * r + 1) for k in range(n + 1)]
    return xs


def _compress(times: list[float], xs: list[float]) -> list[tuple[float, float]]:
    """The first and last step, and as few between as keep every step within TOLERANCE of the straight line."""
    out = [(times[0], xs[0])]
    a, last = 0, len(times) - 1
    while a < last:
        b = a + 1
        low, high = -math.inf, math.inf  # the slopes from a that pass near enough to every step so far
        while b < last:
            low = max(low, (xs[b] - TOLERANCE - xs[a]) / (times[b] - times[a]))
            high = min(high, (xs[b] + TOLERANCE - xs[a]) / (times[b] - times[a]))
            slope = (xs[b + 1] - xs[a]) / (times[b + 1] - times[a])
            if slope < low or slope > high:
                break
            b += 1
        out.append((times[b], xs[b]))
        a = b
    return out
