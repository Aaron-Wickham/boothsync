"""Areas: a part of a camera's picture with light of its own. Each has a table (boothsync.grade), mixed in by a mask. The
app's graphics chip draws the same (ui/src/lib/areas.ts): change both.

A place is a share of the camera's whole picture, not of the frame, so an area stays on what it was put on when the
picture is zoomed or cropped."""
from __future__ import annotations

import hashlib
import math
import os
import tempfile
from collections.abc import Callable, Sequence
from pathlib import Path

import numpy as np

from boothsync.media.ffmpeg import filter_path
from boothsync.project.grading import Area

SHAPES = ("oval", "rectangle", "gradient")  # by the number the app is sent
MASK_MOST = 1920  # the longest side a mask is drawn at
_HARD = 0.01  # the softest edge still called hard: a share of the shape


def _ease(v: np.ndarray, a: float, b: float) -> np.ndarray:
    t = np.clip((v - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def weight(a: Area, x: np.ndarray, y: np.ndarray, aspect: float) -> np.ndarray:
    """How much of the area is at a place (0 to 1 each way, from the top left) of a picture `aspect` times as wide as high."""
    u, v = (x - a.x) * aspect, y - a.y
    c, s = math.cos(math.radians(a.angle)), math.sin(math.radians(a.angle))
    across, down = u * c + v * s, v * c - u * s
    soft = max(a.soft / 100, _HARD)
    if a.shape == "gradient":  # all of it above, none below
        m = 1 - _ease(down / a.h, -0.5, 0.5)
    else:
        across, down = np.abs(across) / (a.w * aspect / 2), np.abs(down) / (a.h / 2)
        m = 1 - _ease(np.hypot(across, down), 1 - soft, 1 + soft) if a.shape == "oval" else (1 - _ease(across, 1 - soft, 1 + soft)) * (1 - _ease(down, 1 - soft, 1 + soft))
    return 1 - m if a.outside else m


def mask(a: Area, w: int, h: int) -> np.ndarray:
    """The area's weight at every pixel of a w x h picture."""
    x, y = (np.arange(w) + 0.5) / w, (np.arange(h) + 0.5) / h
    return np.broadcast_to(weight(a, x[None, :], y[:, None], w / h), (h, w))


def _mask_file(a: Area, picture: tuple[int, int], folder: Path) -> Path:
    k = min(1.0, MASK_MOST / max(picture))
    w, h = (max(2, round(n * k)) for n in picture)
    where = (a.shape, a.x, a.y, a.w, a.h, a.angle, a.soft, a.outside, w, h)
    path = folder / f"area-{hashlib.sha256(repr(where).encode()).hexdigest()[:12]}.ppm"
    if not path.is_file():
        px = np.repeat(np.round(mask(a, w, h) * 65535).astype(">u2")[..., None], 3, axis=2)
        fd, tmp = tempfile.mkstemp(dir=folder, suffix=".part")
        with os.fdopen(fd, "wb") as f:
            f.write(f"P6\n{w} {h}\n65535\n".encode() + px.tobytes())
        os.replace(tmp, path)
    return path


def filters(base: str | None, own: Sequence[tuple[Area, str]], picture: tuple[int, int], folder: Path, tag: str, place: Callable[[str], str]) -> str:
    """One ffmpeg chain that draws `base` (a table's filter, None for as it is) and mixes each area's table in where the
    area is. `picture`: the size of the camera's whole picture; `place(tag)`: the filters that put a drawing of that
    picture where the picture is in the frame."""
    n = len(own)
    parts = [f"format=gbrp12,split={n + 1}" + "".join(f"[{tag}i{i}]" for i in range(n + 1)),
             f"[{tag}i0]{base or 'null'},format=gbrp12" + (f",split={n + 1}" if n > 1 else "") + "".join(f"[{tag}b{i}]" for i in range(n + 1 if n > 1 else 1))]
    for i, (a, table) in enumerate(own):
        parts += [f"[{tag}i{i + 1}]{table},format=gbrp12[{tag}t{i}]",
                  f"movie='{filter_path(_mask_file(a, picture, folder))}',{place(f'{tag}m{i}')},format=gbrp12[{tag}w{i}]",
                  f"[{tag}b{i}][{tag}t{i}][{tag}w{i}]maskedmerge" + (f"[{tag}r{i}]" if n > 1 else "")]
    if n > 1:  # each is base + its own change: together, less the bases counted twice
        parts.append("".join(f"[{tag}r{i}]" for i in range(n)) + f"[{tag}b{n}]mix=inputs={n + 1}:weights='{'1 ' * n}{1 - n}':scale=1")
    return ";".join(parts)


def eased(start: Sequence[str], end: Sequence[str], by: str, frames: int, w: int, h: int, rate: str, tag: str) -> str:
    """One ffmpeg chain that draws a w x h picture through `start` and through `end`, and mixes them: `by` is the share of
    `end` on frame `N` of `frames`."""
    way = f"4095*clip({by},0,1)"
    return ";".join([
        f"format=gbrp12,split[{tag}a][{tag}b]",
        f"[{tag}a]{','.join([*start, 'format=gbrp12'])}[{tag}s]",
        f"[{tag}b]{','.join([*end, 'format=gbrp12'])}[{tag}t]",
        f"color=c=black:s=2x2:r={rate},format=gbrp12,geq=r='{way}':g='{way}':b='{way}',trim=end_frame={frames},scale={w}:{h}:flags=neighbor,format=gbrp12[{tag}w]",
        f"[{tag}s][{tag}t][{tag}w]maskedmerge"])


def mixed(base: np.ndarray, own: Sequence[tuple[Area, np.ndarray]]) -> np.ndarray:
    """The same on finished pictures (h, w, 3), 0 to 1."""
    h, w = base.shape[:2]
    return np.clip(base + sum((mask(a, w, h)[..., None] * (pic - base) for a, pic in own), np.zeros_like(base)), 0.0, 1.0)
