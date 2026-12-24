"""Vertical framing maths: where the 1080-wide 9:16 window sits on a wider camera picture.

The picture is scaled by `fit` (it covers 1080 x 1920) times the clip's zoom; the window is the
middle 1080 sequence px of the frame. `x` is the window's centre across the picture (0 = left
edge, 1 = right edge). Pure functions: the export (Task 8) and the UI's TypeScript twin use the
same constants and steps, so the preview and the render agree.

Follow the DJ (`follow_path`), in steps of one sample (1 / rate s) from t0 to t1:
- The DJ's spot is `footage.dj_spot` over the whole recording: where the largest person stands
  all set long, and how tall they are. Only boxes at least PRESENT_CONF sure (the same bar the
  cut uses for "someone is there") and at least DJ_SIZE of the DJ's height count at all: someone
  further back (a friend leaning in at the side, the crowd behind) is never followed.
- The DJ is, of those boxes, the one nearest the spot (not the one nearest the slider or the window).
- At t0 the window starts on the DJ; with no such box at t0 it starts at the slider (`start_x`)
  and takes the DJ as soon as they are seen.
- Each step the tracked person is the box nearest the last one (|dx| + |dw|) within MATCH.
  With none within MATCH the window follows them for up to LOST_S; after that it starts no new
  move, finishes the one under way at where they were last seen and holds there, and takes the DJ
  again (the box nearest their spot, as above) as soon as they are seen.
- The window follows the person's head: their face (or, without one, the head point of their
  body pose) where the people check found it, else their box's centre.
- The window starts moving only when the person's head leaves the middle DEAD_ZONE of the
  window (measured in the window's own width at that time's zoom), then heads for them on an
  eased path until it is centred on them (or as close as the clamp allows), and stops: from rest
  it speeds up by ACCEL picture widths per second each second, never past MAX_SPEED, and slows
  as it closes in (never faster than the distance left over EASE_S), settling once it is within
  SETTLE of the target. Turning back starts again from rest.
- Every x is clamped with `clamp_x`.
The path keeps the first and last step, every step where the window's speed changes (each start
and stop, a reversal, a shorter last step, a clamp moving it as the zoom changes) and one point
every POINT_S while moving. Straight lines between the points therefore pass through every
simulated step, so the app and the export, which both interpolate linearly, draw the same path.
"""
from __future__ import annotations

import math
import statistics
from collections.abc import Callable, Sequence
from types import SimpleNamespace
from typing import Protocol

from boothsync.edit.footage import DJ_SIZE, PRESENT_CONF, dj_spot
from boothsync.project.models import Framing

WINDOW_W, WINDOW_H = 1080, 1920
MATCH = 0.15  # |dx| + |dw| (picture fractions) for a box to still be the same person
LOST_S = 1.0  # seconds the person may be missing before the window holds
DEAD_ZONE = 0.4  # middle fraction of the window the person may move in without the window following
MAX_SPEED = 0.15  # picture widths per second
ACCEL = 0.3  # picture widths per second, per second: from rest to MAX_SPEED in half a second
EASE_S = 0.5  # closing in, the window moves no faster than the distance left over this many seconds
SETTLE = 0.002  # picture widths: this close, the window is on the target
POINT_S = 0.5  # one path point this often while moving

FOLLOW_SEEN = 0.5  # the DJ seen in this share of a camera's footage: its clips follow them ...
FIXED_SEEN = 0.1  # ... in at least this share: a window held where they usually are; less: the middle
NOT_THE_DJ = frozenset({"crowd", "decks"})  # cameras whose people are not the DJ to follow

_EPS = 1e-9


class BoxLike(Protocol):
    x: float
    w: float
    h: float
    conf: float


def head_x(b: BoxLike) -> float:
    """Where across the picture the person's head is: the face's (or body pose's head) centre, else the box's."""
    fx = getattr(b, "fx", None)
    return fx if fx is not None else b.x


def fit(src_w: float, src_h: float) -> float:
    """Scale that makes the picture cover the 1080 x 1920 frame."""
    return max(WINDOW_W / src_w, WINDOW_H / src_h)


def _half_window(src_w: float, src_h: float, zoom: float) -> float:
    """Half the window's width as a fraction of the (scaled, zoomed) picture's width."""
    return 0.5 * WINDOW_W / (src_w * fit(src_w, src_h) * zoom)


def clamp_x(x: float, src_w: float, src_h: float, zoom: float) -> float:
    """The window centre, kept so the 1080-wide window stays inside the picture."""
    half = _half_window(src_w, src_h, zoom)
    if half >= 0.5:
        return 0.5
    return min(max(x, half), 1.0 - half)


def offset_px(x: float, src_w: float, src_h: float, zoom: float) -> float:
    """The picture's horizontal Position offset in sequence px (dy is always 0)."""
    return (0.5 - clamp_x(x, src_w, src_h, zoom)) * src_w * fit(src_w, src_h) * zoom


def _people(boxes: Sequence[BoxLike], spot: tuple[float, float] | None) -> list[BoxLike]:
    """The boxes that can be the DJ's at all: sure ones, at least DJ_SIZE of the DJ's height."""
    if spot is None:
        return []
    return [b for b in boxes if b.conf >= PRESENT_CONF and b.h >= DJ_SIZE * spot[1]]


def _dj(boxes: Sequence[BoxLike], spot: tuple[float, float] | None) -> BoxLike | None:
    """The DJ among `boxes` (`_people`): the one nearest their spot."""
    if spot is None:
        return None
    return min(boxes, key=lambda b: abs(b.x - spot[0]), default=None)


def default_framing(takes: Sequence[Sequence[Sequence[BoxLike]]], role: str) -> Framing:
    """The framing a camera's vertical clips start with, from the people found in its recordings (`takes`:
    each one's samples): Follow the DJ where they are seen most of the time, with `x` where their head usually
    is (the window's place while they are out of sight); held there when they are seen less; the middle for a
    camera that isn't on the DJ, or without anyone."""
    total = sum(len(t) for t in takes)
    if role in NOT_THE_DJ or not total:
        return Framing()
    heads: list[float] = []
    for samples in takes:
        spot = dj_spot(SimpleNamespace(samples=samples))
        for boxes in samples:
            b = _dj(_people(boxes, spot), spot)
            if b is not None:
                heads.append(head_x(b))
    seen = len(heads) / total
    if seen < FIXED_SEEN:
        return Framing()
    x = round(min(max(statistics.median(heads), 0.0), 1.0), 3)
    return Framing(mode="follow" if seen >= FOLLOW_SEEN else "fixed", x=x)


def follow_x(samples: Sequence[Sequence[BoxLike]], rate: float, t: float, start_x: float) -> float:
    """Where a window following the DJ starts at recording time `t` (as `follow_path`): on their head, or at
    `start_x` when they aren't there. Not clamped."""
    spot = dj_spot(SimpleNamespace(samples=samples))
    i = math.floor(t * rate + 0.5)
    b = _dj(_people(samples[i], spot), spot) if 0 <= i < len(samples) else None
    return head_x(b) if b is not None else start_x


def follow_path(samples: Sequence[Sequence[BoxLike]], rate: float, t0: float, t1: float, start_x: float,
                src_w: float, src_h: float, zooms: Callable[[float], float]) -> list[tuple[float, float]]:
    """(time, x) points of the window following the DJ from t0 to t1, starting at `start_x` when the DJ
    isn't there. `samples[i]` are the boxes seen at time i / rate over the whole recording (the DJ's
    spot is read from all of them); `zooms(t)` is the clip's zoom at t."""
    return _compress(*_simulate(samples, rate, t0, t1, start_x, src_w, src_h, zooms))


def _simulate(samples: Sequence[Sequence[BoxLike]], rate: float, t0: float, t1: float, start_x: float,
              src_w: float, src_h: float, zooms: Callable[[float], float]) -> tuple[list[float], list[float]]:
    """The window's x at every step (t0, t0 + 1 / rate, ..., t1)."""
    dt = 1.0 / rate
    spot = dj_spot(SimpleNamespace(samples=samples))

    def boxes_at(t: float) -> Sequence[BoxLike]:
        i = math.floor(t * rate + 0.5)
        return _people(samples[i], spot) if 0 <= i < len(samples) else ()

    def clamp(x: float, t: float) -> float:
        return clamp_x(x, src_w, src_h, zooms(t))

    first = _dj(boxes_at(t0), spot)
    tracked: tuple[float, float, float] | None = (first.x, first.w, head_x(first)) if first else None  # (x, w, head) last seen
    seen_at = t0
    x = clamp(head_x(first) if first else start_x, t0)
    moving = False
    speed, heading = 0.0, 0.0
    times, xs = [t0], [x]
    n = max(1, math.ceil((t1 - t0) * rate - _EPS))
    for k in range(1, n + 1):
        t = t1 if k == n else t0 + k * dt
        step = t - times[-1]
        boxes = boxes_at(t)
        hit = None
        if tracked is not None and boxes:
            b = min(boxes, key=lambda b: abs(b.x - tracked[0]) + abs(b.w - tracked[1]))
            if abs(b.x - tracked[0]) + abs(b.w - tracked[1]) <= MATCH:
                hit = b
        if hit is None and (tracked is None or t - seen_at > LOST_S + _EPS):
            hit = _dj(boxes, spot)  # (re)acquire: the DJ, the box nearest their spot (not whoever is nearest the window)
            if tracked is not None and hit is not None:
                moving = False  # found again after a long loss: a new move starts from rest
        if hit is not None:
            tracked, seen_at = (hit.x, hit.w, head_x(hit)), t
        zoom = zooms(t)
        following = tracked is not None and (hit is not None or t - seen_at <= LOST_S + _EPS)
        if tracked is not None and (following or moving):  # lost: the move under way ends where they were last seen
            target = clamp_x(tracked[2], src_w, src_h, zoom)
            window = 2 * _half_window(src_w, src_h, zoom)
            if following and abs(tracked[2] - x) / window > DEAD_ZONE / 2:
                moving = True
            if moving:
                d = target - x
                if math.copysign(1.0, d) != heading:
                    speed, heading = 0.0, math.copysign(1.0, d)  # a turn starts from rest
                speed = min(speed + ACCEL * step, MAX_SPEED, abs(d) / EASE_S)
                if abs(d) - speed * step <= SETTLE:
                    x = target
                else:
                    x = x + math.copysign(speed * step, d)
                if x == target:
                    moving, speed, heading = False, 0.0, 0.0
        else:
            moving, speed, heading = False, 0.0, 0.0
        if not moving:
            speed, heading = 0.0, 0.0
        x = clamp_x(x, src_w, src_h, zoom)
        times.append(t)
        xs.append(x)
    return times, xs


def _compress(times: list[float], xs: list[float]) -> list[tuple[float, float]]:
    """First and last, every step where the speed changes, and a point every POINT_S while moving."""
    out = [(times[0], xs[0])]
    last = len(times) - 1

    def speed(k: int) -> float:  # over the step ending at k
        return (xs[k] - xs[k - 1]) / (times[k] - times[k - 1])

    for k in range(1, last):
        into, out_of = speed(k), speed(k + 1)
        moving = into != 0
        if abs(into - out_of) > _EPS or (moving and times[k] - out[-1][0] >= POINT_S - _EPS):
            out.append((times[k], xs[k]))
    if last > 0:
        out.append((times[last], xs[last]))
    return out
