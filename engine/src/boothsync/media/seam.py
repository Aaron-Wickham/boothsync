"""The join between a 360 camera's two lenses, made to meet.

The camera's notes say how its lenses bend the picture as they left the factory. Guards over the lenses, and small
differences between cameras, move the edges of both pictures by a degree or two, which shows as a double join. Both lenses
see the ring around the join, so `fitted` looks at it in a few frames, and changes the scale of both pictures and how the
second lens is turned until they agree. The notes stay as they are unless that is clearly better."""
from __future__ import annotations

import logging
import math
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from boothsync.media.ffmpeg import one_shot
from boothsync.media.turning import both
from boothsync.project.models import Lens, Lenses

log = logging.getLogger(__name__)

SIDE = 1080  # of one lens's picture, as it is looked at
_AT = (0.1, 0.3, 0.5, 0.7, 0.9)  # of the file
_RINGS, _AROUND = np.linspace(86.0, 94.0, 9), 1440  # degrees off the first lens's middle, and places on each ring
_SCALE, _TURN = 0.05, 2.0  # the most it is changed: of 1, and degrees
_BETTER, _LEFT, _AGREE = 0.008, 0.85, 0.5  # how much more alike they have to be than before, how much of the difference may be left, and at least


def _frame(path: str, lenses: Lenses, t: float, side: int) -> np.ndarray | None:
    seek = ["-ss", f"{t:.3f}"]
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-noautorotate", *seek, *both(path, seek, [], "gray", lenses, side),
           "-frames:v", "1", "-f", "rawvideo", "-"]
    proc = one_shot(cmd)
    if proc.returncode != 0 or len(proc.stdout) < 2 * side * side:
        return None
    return np.frombuffer(proc.stdout[:2 * side * side], np.uint8).reshape(side, 2 * side).astype(np.float32)


def place(lens: Lens, d: np.ndarray, scale: float = 1.0) -> tuple[np.ndarray, np.ndarray]:
    """Where in the lens's picture (0 to 1) the directions `d` (..., 3) of its own are: as Turner._in_lenses has it."""
    x, y, z = d[..., 0], d[..., 1], d[..., 2]
    fx, fy = lens.fx * scale, lens.fy * scale
    if lens.xi is None:
        flat = np.hypot(x, y)
        far = np.degrees(np.arctan2(flat, z)) / 100 / np.maximum(flat, 1e-9)
        return lens.cx + fx * far * x, lens.cy + fy * far * y
    deep = np.maximum(z + lens.xi, 0.05)
    mx, my = x / deep, y / deep
    r2 = mx * mx + my * my
    bent = 1 + r2 * (lens.k[0] + r2 * (lens.k[1] + r2 * (lens.k[2] + r2 * (lens.k[3] + r2 * lens.k[4]))))
    p1, p2 = lens.p
    return (lens.cx + fx * (bent * mx + 2 * p1 * mx * my + p2 * (r2 + 2 * mx * mx)),
            lens.cy + fy * (bent * my + p1 * (r2 + 2 * my * my) + 2 * p2 * mx * my))


def _small_turn(degrees: Sequence[float]) -> np.ndarray:
    v = np.radians(np.asarray(degrees, float))
    a = float(np.linalg.norm(v))
    if a < 1e-12:
        return np.eye(3)
    x, y, z = v / a
    k = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    return np.eye(3) + math.sin(a) * k + (1 - math.cos(a)) * (k @ k)


def _read(frame: np.ndarray, i: int, u: np.ndarray, v: np.ndarray) -> np.ndarray:
    side = frame.shape[0]
    x, y = np.clip(u * side - 0.5, 0, side - 1.001), np.clip(v * side - 0.5, 0, side - 1.001)
    x0, y0 = x.astype(int), y.astype(int)
    fx, fy = x - x0, y - y0
    x0 = x0 + i * side
    return ((frame[y0, x0] * (1 - fx) + frame[y0, x0 + 1] * fx) * (1 - fy) + (frame[y0 + 1, x0] * (1 - fx) + frame[y0 + 1, x0 + 1] * fx) * fy)


def _shapes(ring: np.ndarray) -> np.ndarray:
    """What is in the ring, without how bright it is: the two lenses are exposed a little differently."""
    n = 61
    pad = np.concatenate([ring[..., -(n // 2):], ring, ring[..., :n // 2]], -1)
    sums = np.cumsum(np.concatenate([np.zeros((*ring.shape[:-1], 1)), pad], -1), -1)
    return ring - (sums[..., n:] - sums[..., :-n]) / n


class _Ring:
    def __init__(self, lenses: Lenses, frames: list[np.ndarray]):
        self.pair, self.frames = lenses.pair, frames
        a = np.arange(_AROUND) / _AROUND * 2 * math.pi
        off = np.radians(_RINGS)[:, None]
        first = np.stack([np.sin(off) * np.cos(a), np.sin(off) * np.sin(a), np.broadcast_to(np.cos(off), (len(_RINGS), _AROUND))], -1)
        one, two = (np.array(p.turn).reshape(3, 3) for p in self.pair)
        self.first, self.second = first, first @ one @ two.T  # the same directions, as each lens has them

    def alike(self, change: Sequence[float]) -> float:
        """How alike the two pictures are around the join, -1 to 1. `change`: how much larger both are, and the second one's turn."""
        size = 1 + change[0]
        at = [place(self.pair[0], self.first, size), place(self.pair[1], self.second @ _small_turn(change[1:]).T, size)]
        ok = np.logical_and.reduce([(u > 0.002) & (u < 0.998) & (v > 0.002) & (v < 0.998) for u, v in at])
        if ok.mean() < 0.3:
            return -1.0
        top = low1 = low2 = 0.0
        for f in self.frames:
            a, b = (_shapes(_read(f, i, *at[i])) for i in (0, 1))
            top += float((a * b)[ok].sum())
            low1 += float((a * a)[ok].sum())
            low2 += float((b * b)[ok].sum())
        # a picture with nothing in it (a dark room) says nothing
        if min(low1, low2) < 4.0 * ok.sum() * len(self.frames):
            return -1.0
        return top / math.sqrt(low1 * low2)


def fitted(path: str, lenses: Lenses, seconds: float) -> Lenses:
    """`lenses`, changed so that their pictures meet; as they are when these frames don't clearly say how."""
    side = min(SIDE, lenses.side)
    with ThreadPoolExecutor(3) as pool:
        frames = [f for f in pool.map(lambda x: _frame(path, lenses, x * seconds, side), _AT) if f is not None]
    if not frames:
        return lenses
    ring = _Ring(lenses, frames)
    before = ring.alike((0, 0, 0, 0))
    if before < -0.99:
        return lenses
    # the size first, over all it can be: it is what guards change. Then all four, in smaller and smaller steps
    best = [max(np.linspace(-_SCALE, _SCALE, 41), key=lambda s: (round(ring.alike((s, 0, 0, 0)), 9), -abs(s))), 0.0, 0.0, 0.0]
    now = ring.alike(best)
    step = 0.5
    while step > 0.02:
        moved = False
        for k in range(4):
            for way in (-1, 1):
                tried = list(best)
                tried[k] += way * step * (0.01 if k == 0 else 1.0)
                if abs(tried[k]) > (_SCALE if k == 0 else _TURN):
                    continue
                if (got := ring.alike(tried)) > now + 1e-6:
                    best, now, moved = tried, got, True
        if not moved:
            step /= 2
    log.info("%s: the join was %.3f alike, now %.3f, by %s", path, before, now, [round(float(x), 4) for x in best])
    if now < _AGREE or now - before < _BETTER or 1 - now > _LEFT * (1 - before):
        return lenses
    size, turn = 1 + float(best[0]), _small_turn(best[1:])
    one, two = (p.model_copy(update={"fx": p.fx * size, "fy": p.fy * size}) for p in lenses.pair)
    two = two.model_copy(update={"turn": [float(x) for x in (turn @ np.array(two.turn).reshape(3, 3)).ravel()]})
    return lenses.model_copy(update={"pair": [one, two]})
