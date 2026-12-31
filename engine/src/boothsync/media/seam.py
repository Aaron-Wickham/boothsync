"""The join between a 360 camera's two lenses, made to meet.

The camera's notes say how its lenses bend the picture as they left the factory. Guards over the lenses, and differences
between cameras, change the size of both pictures by a few percent, which shows as a double join. Both lenses see the ring
around the join, so `fitted` looks at it in a few frames, piece by piece, for the size at which they agree.

Something close to the camera is seen from two places, 3 cm apart, and doesn't meet either: that looks like another size,
too, but only where it stands. So most pieces have to say the same, all the way round, and by more than what things two
metres away would. If not, the notes stay as they are."""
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
_SIZES = np.linspace(-0.05, 0.05, 51)  # how much larger both pictures may be than the notes say
_PIECES = 24  # of the ring
_LEAST = 0.01  # a smaller change is left: things two metres away look like half of it
_AGREE = 0.004  # pieces within this of each other say the same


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


def _alike(pair: Sequence[Lens], frames: list[np.ndarray]) -> np.ndarray:
    """How alike the two pictures are (-1 to 1) for each frame, piece of the ring and size; nan where there is too little to see."""
    around = np.arange(_AROUND) / _AROUND * 2 * math.pi
    off = np.radians(_RINGS)[:, None]
    first = np.stack([np.sin(off) * np.cos(around), np.sin(off) * np.sin(around), np.broadcast_to(np.cos(off), (len(_RINGS), _AROUND))], -1)
    one, two = (np.array(p.turn).reshape(3, 3) for p in pair)
    second = first @ one @ two.T  # the same directions, as the second lens has them
    out = np.full((len(frames), _PIECES, len(_SIZES)), np.nan)
    for k, size in enumerate(1 + _SIZES):
        at = [place(pair[0], first, size), place(pair[1], second, size)]
        ok = np.logical_and.reduce([(u > 0.002) & (u < 0.998) & (v > 0.002) & (v < 0.998) for u, v in at])
        ok = ok.reshape(len(_RINGS), _PIECES, -1)
        for n, frame in enumerate(frames):
            a, b = (_shapes(_read(frame, i, *at[i])).reshape(ok.shape) * ok for i in (0, 1))
            seen = ok.sum((0, 2))
            aa, bb, ab = (a * a).sum((0, 2)), (b * b).sum((0, 2)), (a * b).sum((0, 2))
            fine = (seen > 0.5 * ok.shape[0] * ok.shape[2]) & (np.minimum(aa, bb) > 4.0 * seen)  # not a dark or an empty piece
            out[n, fine, k] = ab[fine] / np.sqrt(aa[fine] * bb[fine])
    return out


def size_of(pair: Sequence[Lens], frames: list[np.ndarray]) -> float:
    """How much larger the pictures are than the notes say, 0 when these frames don't clearly say so."""
    alike = _alike(pair, frames)
    says = np.full(alike.shape[:2], np.nan)
    for n, m in np.ndindex(says.shape):
        a = alike[n, m]
        there = np.flatnonzero(~np.isnan(a))  # (at some sizes the ring is past the edge of the picture)
        if len(there) < len(a) / 2 or np.nanmax(a) < 0.6 or 1 - np.nanmax(a) > 0.6 * (1 - np.nanmin(a)):  # none is better than the others
            continue
        k = int(np.nanargmax(a))
        if there[0] < k < there[-1]:  # (at an end it may be anything past it)
            says[n, m] = _SIZES[k]
    told = says[~np.isnan(says)]
    if len(told) == 0:
        return 0.0
    size = float(np.median(told))
    same = np.abs(says - size) <= _AGREE
    if abs(size) < _LEAST or same.sum() < 0.6 * len(told) or same.any(0).sum() < 0.5 * _PIECES:
        return 0.0
    return float(says[same].mean())


def fitted(path: str, lenses: Lenses, seconds: float) -> Lenses:
    """`lenses` with the size at which their pictures meet; as they are when that isn't clear."""
    side = min(SIDE, lenses.side)
    with ThreadPoolExecutor(3) as pool:
        frames = [f for f in pool.map(lambda x: _frame(path, lenses, x * seconds, side), _AT) if f is not None]
    size = size_of(lenses.pair, frames) if frames else 0.0
    if not size:
        return lenses
    log.info("%s: both lenses' pictures are %.1f%% larger than its notes say", path, 100 * size)
    return lenses.model_copy(update={"pair": [p.model_copy(update={"fx": p.fx * (1 + size), "fy": p.fy * (1 + size)}) for p in lenses.pair]})
