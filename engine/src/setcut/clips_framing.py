"""Vertical framing maths: where the 1080-wide 9:16 window sits on a wider camera picture.

The picture is scaled by `fit` (it covers 1080 x 1920) times the clip's zoom; the window is the
middle 1080 sequence px of the frame. `x` is the window's centre across the picture (0 = left
edge, 1 = right edge). Pure functions: the export (Task 8) and the UI's TypeScript twin use the
same constants and steps, so the preview and the render agree.

Follow the DJ (`follow_path`), in steps of one sample (1 / rate s) from t0 to t1:
- At t0 the person nearest the slider (`start_x`) is picked and the window starts on them; with
  nobody at t0 it starts at the slider and takes the first person seen nearest the window.
- Each step the tracked person is the box nearest the last one (|dx| + |dw|) within MATCH.
  With none within MATCH the window keeps heading for where they were last seen for up to
  LOST_S; after that it holds, and takes the person nearest the window as soon as anyone is seen.
- The window starts moving only when the person's centre leaves the middle DEAD_ZONE of the
  window (measured in the window's own width at that time's zoom), then heads for them at
  MAX_SPEED picture widths per second until it is centred on them (or as close as the clamp
  allows), and stops.
- Every x is clamped with `clamp_x`.
The path keeps the first and last step, every step where the window's speed changes (each start
and stop, a reversal, a shorter last step, a clamp moving it as the zoom changes) and one point
every POINT_S while moving. Straight lines between the points therefore pass through every
simulated step, so the app and the export, which both interpolate linearly, draw the same path.
"""
from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from typing import Protocol

WINDOW_W, WINDOW_H = 1080, 1920
MATCH = 0.15  # |dx| + |dw| (picture fractions) for a box to still be the same person
LOST_S = 1.0  # seconds the person may be missing before the window holds
DEAD_ZONE = 0.4  # middle fraction of the window the person may move in without the window following
MAX_SPEED = 0.15  # picture widths per second
POINT_S = 0.5  # one path point this often while moving

_EPS = 1e-9


class BoxLike(Protocol):
    x: float
    w: float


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


def _nearest(boxes: Sequence[BoxLike], x: float) -> BoxLike | None:
    return min(boxes, key=lambda b: abs(b.x - x), default=None)


def follow_path(samples: Sequence[Sequence[BoxLike]], rate: float, t0: float, t1: float, start_x: float,
                src_w: float, src_h: float, zooms: Callable[[float], float]) -> list[tuple[float, float]]:
    """(time, x) points of the window following the person nearest `start_x`, from t0 to t1.
    `samples[i]` are the boxes seen at time i / rate; `zooms(t)` is the clip's zoom at t."""
    return _compress(*_simulate(samples, rate, t0, t1, start_x, src_w, src_h, zooms))


def _simulate(samples: Sequence[Sequence[BoxLike]], rate: float, t0: float, t1: float, start_x: float,
              src_w: float, src_h: float, zooms: Callable[[float], float]) -> tuple[list[float], list[float]]:
    """The window's x at every step (t0, t0 + 1 / rate, ..., t1)."""
    dt = 1.0 / rate

    def boxes_at(t: float) -> Sequence[BoxLike]:
        i = math.floor(t * rate + 0.5)
        return samples[i] if 0 <= i < len(samples) else ()

    def clamp(x: float, t: float) -> float:
        return clamp_x(x, src_w, src_h, zooms(t))

    first = _nearest(boxes_at(t0), start_x)
    tracked: tuple[float, float] | None = (first.x, first.w) if first else None  # (x, w) last seen
    seen_at = t0
    x = clamp(first.x if first else start_x, t0)
    moving = False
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
            hit = _nearest(boxes, x)  # (re)acquire: the person nearest the window
            if tracked is not None:
                moving = False  # lost for too long: hold until someone is found
        if hit is not None:
            tracked, seen_at = (hit.x, hit.w), t
        zoom = zooms(t)
        if tracked is not None and (hit is not None or t - seen_at <= LOST_S + _EPS):
            target = clamp_x(tracked[0], src_w, src_h, zoom)
            window = 2 * _half_window(src_w, src_h, zoom)
            if abs(tracked[0] - x) / window > DEAD_ZONE / 2:
                moving = True
            if moving:
                d = target - x
                x = target if abs(d) <= MAX_SPEED * step else x + math.copysign(MAX_SPEED * step, d)
                if x == target:
                    moving = False
        else:
            moving = False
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
