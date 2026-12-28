"""Areas: a part of a camera's picture with light of its own. Each has a table (boothsync.grade), mixed in by a mask; where
two cross, the later one is on top. The app's graphics chip draws the same (ui/src/lib/areas.ts): change both.

A place is a share of the camera's whole picture, not of the frame, so an area stays on what it was put on when the
picture is zoomed or cropped. One that follows the DJ moves on the picture as their head does (`placed`)."""
from __future__ import annotations

import hashlib
import math
import os
import tempfile
from collections.abc import Callable, Sequence
from pathlib import Path

import numpy as np

from boothsync.follow import Way
from boothsync.media.expr import piecewise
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


def placed(a: Area, way: Way | None, t: float) -> Area:
    """The area where it is at time `t` of a recording the DJ goes through on `way`."""
    if a.follow is None or way is None:
        return a
    x, y = way.at(t)
    return a.model_copy(update={"x": a.x + x - a.follow[0], "y": a.y + y - a.follow[1], "follow": None})


def mask(a: Area, w: int, h: int) -> np.ndarray:
    """The area's weight at every pixel of a w x h picture."""
    x, y = (np.arange(w) + 0.5) / w, (np.arange(h) + 0.5) / h
    return np.broadcast_to(weight(a, x[None, :], y[:, None], w / h), (h, w))


def _mask_size(picture: tuple[int, int]) -> tuple[int, int]:
    k = min(1.0, MASK_MOST / max(picture))
    return max(2, round(picture[0] * k)), max(2, round(picture[1] * k))


def _mask_file(a: Area, picture: tuple[int, int], folder: Path) -> Path:
    return _drawn(a, *_mask_size(picture), folder)


def _drawn(a: Area, w: int, h: int, folder: Path) -> Path:
    where = (a.shape, a.x, a.y, a.w, a.h, a.angle, a.soft, a.outside, w, h)
    path = folder / f"area-{hashlib.sha256(repr(where).encode()).hexdigest()[:12]}.pgm"
    if not path.is_file():
        px = np.round(mask(a, w, h) * 65535).astype(">u2")
        fd, tmp = tempfile.mkstemp(dir=folder, suffix=".part")
        with os.fdopen(fd, "wb") as f:
            f.write(f"P5\n{w} {h}\n65535\n".encode() + px.tobytes())
        os.replace(tmp, path)
    return path


def _straight(points: list[tuple[float, float]], most: float) -> list[tuple[float, float]]:
    """The points a line needs to stay within `most` of all of them."""
    keep, todo = {0, len(points) - 1}, [(0, len(points) - 1)]
    while todo:
        a, b = todo.pop()
        if b - a < 2:
            continue
        (t0, v0), (t1, v1) = points[a], points[b]
        off = [abs(v - (v0 + (v1 - v0) * (t - t0) / (t1 - t0))) for t, v in points[a + 1:b]]
        i = max(range(len(off)), key=off.__getitem__)
        if off[i] > most:
            keep.add(a + 1 + i)
            todo += [(a, a + 1 + i), (a + 1 + i, b)]
    return [points[i] for i in sorted(keep)]


def _moving(a: Area, way: Way, picture: tuple[int, int], folder: Path, tag: str, since: float, frames: int, rate: str) -> str:
    """ffmpeg filters that make a grey drawing of the whole picture for each of `frames` frames, the first at time `since`
    of the recording: the shape, drawn once, laid where it is by then."""
    assert a.follow is not None
    w, h = _mask_size(picture)
    # as far as the shape reaches from its middle, in heights of the picture
    soft = 1 + max(a.soft / 100, _HARD)
    p, q = a.w * w / h / 2 * soft, a.h / 2 * soft
    c, s = abs(math.cos(math.radians(a.angle))), abs(math.sin(math.radians(a.angle)))
    tw, th = (2 * math.ceil(n * h / 2) + 4 for n in (p * c + q * s, p * s + q * c))
    tw, th = 2 * math.ceil(tw / 2) * 2, 2 * math.ceil(th / 2) * 2
    own = a.model_copy(update={"x": 0.5, "y": 0.5, "w": a.w * w / tw, "h": a.h * h / th})
    num, _, den = rate.partition("/")
    last = since + frames * float(den or 1) / float(num)
    i, j = max(0, math.floor(since * way.rate)), math.ceil(last * way.rate)
    times = [since, *(k / way.rate for k in range(i, j + 1) if since < k / way.rate < last), last]
    x, y = (piecewise(_straight([(round(t - since, 4), way.at(t)[n]) for t in times], 0.0003), frame="t") for n in (0, 1))
    dx, dy = a.x - a.follow[0], a.y - a.follow[1]
    return (f"movie='{filter_path(_drawn(own, tw, th, folder))}',format=gray,scale=out_range=tv,format=yuv444p[{tag}t];"
            f"color=c={'white' if a.outside else 'black'}:s={w}x{h}:r={rate},trim=end_frame={frames},format=yuv444p[{tag}g];"
            f"[{tag}g][{tag}t]overlay=x='round(({x}+({dx:.6f}))*{w})-{tw // 2}':y='round(({y}+({dy:.6f}))*{h})-{th // 2}':eval=frame:format=yuv444,"
            f"extractplanes=y,lut=c0='clip((val-16)*255/219,0,255)',setparams=range=pc")


def in_all() -> str:
    """The filters that put a grey picture in all three colours. Sizing one grey layer and copying it takes a small part
    of the time sizing three does; the copying needs a picture that stays one size."""
    return "format=gray12le,mergeplanes=0x000000:gbrp12le"


def filters(base: str | None, own: Sequence[tuple[Area, str]], picture: tuple[int, int], folder: Path, tag: str, place: Callable[[str, bool], str],
            way: Way | None = None, since: float = 0.0, frames: int = 1, rate: str = "30") -> str:
    """One ffmpeg chain that draws `base` (a table's filter, None for as it is) and mixes each area's table in where the
    area is. `picture`: the size of the camera's whole picture; `place(tag, goes)`: the filters that put a grey drawing of that
    picture where the picture is in the frame, in all three colours; `goes`: there is one for every frame, not one for them
    all. `way`: where the DJ is, for one that follows them, over `frames` frames from time `since` of the recording."""
    n = len(own)
    # each goes over the ones before it: added up, two that take colour out would leave its opposite
    parts = [f"format=gbrp12,split={n + 1}" + "".join(f"[{tag}i{i}]" for i in range(n + 1)), f"[{tag}i0]{base or 'null'},format=gbrp12[{tag}r0]"]
    for i, (a, table) in enumerate(own):
        goes = a.follow is not None and way is not None
        m = _moving(a, way, picture, folder, f"{tag}f{i}", since, frames, rate) if goes else f"movie='{filter_path(_mask_file(a, picture, folder))}'"
        parts += [f"[{tag}i{i + 1}]{table},format=gbrp12[{tag}t{i}]",
                  f"{m},{place(f'{tag}m{i}', goes)},format=gbrp12[{tag}w{i}]",
                  f"[{tag}r{i}][{tag}t{i}][{tag}w{i}]maskedmerge" + (f"[{tag}r{i + 1}]" if i < n - 1 else "")]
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
    out = base
    for a, pic in own:
        out = out + mask(a, w, h)[..., None] * (pic - out)
    return out
