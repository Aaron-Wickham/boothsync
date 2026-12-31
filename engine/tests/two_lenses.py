"""Made-up .insv files. No camera's file is here: a room whose color is known in every direction is drawn as two lenses
would film it, with the notes a camera writes at the end. The steps from the room to the lenses are written out again here,
so a mistake in the reader doesn't hide in its own test."""
from __future__ import annotations

import math
import struct
import subprocess
from functools import lru_cache
from pathlib import Path

import numpy as np

# two lenses, as an X3 describes its own: 2, then for each lens xi fx fy cx cy, yaw pitch roll, 3 shifts, k1-k3, p1 p2, the drawing and a type
LENSES = ("2_1.948170_4627.540_4627.460_2967.480_2999.850_-0.029_-0.038_89.510_0.000000_0.000000_0.000000_0.38808271_1.29547262_-3.96876335_"
          "0.00178320_-0.00158561_11904_5952_71_1.948170_4615.530_4615.530_8933.200_2998.620_-0.030_-0.086_89.487_-0.000275_0.000160_-0.026903_"
          "0.39306432_1.25673521_-3.90715361_-0.00147705_0.00090004_11904_5952_71_199424")
SQUARE = 5952  # of one lens in that drawing
WINDOW = (5952, 5312)  # the part of the square that is filmed
DOWN = (0.95, 0.2, -0.24)  # held upright, a little crooked


def room(lon, lat):
    """The color (0 to 255) of the room in a direction (radians)."""
    r = 127 + 110 * np.sin(3 * lon) * np.cos(lat)
    g = 127 + 110 * np.sin(5 * lat + 1)
    b = 127 + 110 * np.cos(2 * lon + 3 * lat) * np.cos(lat)
    return np.stack([r, g, b], -1)


def _turn(axis: int, degrees: float) -> np.ndarray:
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    return np.array([[[1, 0, 0], [0, c, -s], [0, s, c]], [[c, 0, s], [0, 1, 0], [-s, 0, c]], [[c, -s, 0], [s, c, 0], [0, 0, 1]]][axis])


def _detail(seed: int):
    """A pattern as full of detail as a real room, by direction (..., 3)."""
    rng = np.random.default_rng(seed)
    waves = rng.normal(size=(60, 3))
    waves *= rng.uniform(3, 40, (60, 1)) / np.linalg.norm(waves, axis=1, keepdims=True)
    at = rng.uniform(0, 2 * np.pi, 60)
    return lambda v: np.sin(v @ waves.T + at).sum(-1) / math.sqrt(60) * 1.4


def _close_up(v: np.ndarray, where: np.ndarray, across: np.ndarray, near: tuple[float, float]) -> np.ndarray:
    """A dim room 8 m away and something `near` (metres away, degrees wide), seen in the directions `v` from `where`."""
    def hit(far: float) -> np.ndarray:
        b = v @ where
        return (where + v * (-b + np.sqrt(b * b - where @ where + far * far))[..., None]) / far
    room_, person = hit(8.0), hit(near[0])
    im = 45 + 12 * _detail(1)(room_)
    in_it = np.arccos(np.clip(person @ across, -1, 1)) < math.radians(near[1] / 2)
    im = np.where(in_it, 70 + 40 * _detail(2)(person), im)
    return np.repeat(im[..., None], 3, -1)


@lru_cache(maxsize=8)
def _filmed(side: int, down: tuple[float, float, float], near: tuple[float, float] | None = None) -> tuple[bytes, bytes]:
    """What each lens films of the room (RGB). `near`: of another room, full of detail, with something close in it."""
    said = [float(x) for x in LENSES.split("_")]
    d = np.array(down) / np.linalg.norm(down)
    ahead = np.array([0, 0, -1.0]) + d * d[2]
    ahead /= np.linalg.norm(ahead)
    body = np.stack([np.cross(d, ahead), d, ahead], 1)
    out = []
    for i in (0, 1):
        xi, fx, fy, cx, cy, yaw, pitch, roll, _, _, _, k1, k2, k3, p1, p2 = said[1 + 19 * i:17 + 19 * i]
        to_lens = _turn(2, 2 * round(roll / 90) * 90 - roll) @ _turn(0, 180 * i) @ _turn(0, pitch) @ _turn(1, yaw) @ body
        px = (np.arange(side) + 0.5) * WINDOW[1] / side + (WINDOW[0] - WINDOW[1]) / 2
        x, y = np.meshgrid((px + i * SQUARE - cx) / fx, (px - cy) / fy)
        mx, my = x.copy(), y.copy()
        for _ in range(60):  # back through how the lens bends
            r2 = mx * mx + my * my
            bend = np.maximum(1 + r2 * (k1 + r2 * (k2 + r2 * k3)), 0.3)
            mx, my = (x - 2 * p1 * mx * my - p2 * (r2 + 2 * mx * mx)) / bend, (y - p1 * (r2 + 2 * my * my) - 2 * p2 * mx * my) / bend
            short = np.minimum(1, 0.585 / np.maximum(np.hypot(mx, my), 1e-9))
            mx, my = mx * short, my * short
        r2 = mx * mx + my * my
        far = (xi + np.sqrt(np.maximum(0, 1 + (1 - xi * xi) * r2))) / (1 + r2)
        v = np.stack([far * mx, far * my, far - xi], -1) @ to_lens
        v /= np.linalg.norm(v, axis=-1, keepdims=True)
        if near is not None:  # the lenses are 3 cm apart, back to back
            axis = to_lens[2] * (1 - 2 * i)
            across = np.cross(axis, [0.0, 1.0, 0.0])
            im = _close_up(v, to_lens[2] * 0.015, across / np.linalg.norm(across), near)
        else:
            im = room(np.arctan2(v[..., 0], v[..., 2]), np.arcsin(np.clip(-v[..., 1], -1, 1)))
        im[r2 >= 0.33] = 0
        out.append(im.clip(0, 255).astype(np.uint8).tobytes())
    return out[0], out[1]


def _number(n: int) -> bytes:
    out = b""
    while True:
        out += bytes([n & 127 | (128 if n > 127 else 0)])
        n >>= 7
        if not n:
            return out


def _field(no: int, v: int | str | bytes) -> bytes:
    if isinstance(v, int):
        return _number(no << 3) + _number(v)
    v = v.encode() if isinstance(v, str) else v
    return _number(no << 3 | 2) + _number(len(v)) + v


def trailer(fields: list[tuple[int, int | str | bytes]], felt: tuple[float, float, float], listed: bool) -> bytes:
    """The end of the file: about the camera, and its motion sensor. `listed`: as the X4 writes it, with a list of what is where."""
    about = b"".join(_field(no, v) for no, v in fields)
    moved = b"".join(struct.pack("<Q6H", i * 1000, *(int(32768 + a * 2048) for a in felt), 32768, 32768, 32768) for i in range(300))
    foot = lambda form, kind, n: struct.pack("<BBI", form, kind, n)  # noqa: E731
    if listed:
        body = moved + foot(0, 3, len(moved))
        body += b"\0" * (4096 - len(body) % 4096)
        at = len(body)
        body += about + foot(1, 1, len(about))
        body += b"\0" * (4096 - len(body) % 4096)
        lists = struct.pack("<BBII", 3, 0, len(moved), 0) + struct.pack("<BBII", 1, 1, len(about), at) + b"\0" * 20
        body += lists + foot(0, 0, len(lists))
    else:
        body = moved + foot(0, 3, len(moved)) + about + foot(1, 1, len(about))
    return body + b"\0" * 32 + struct.pack("<II", len(body) + 72, 3) + b"8db42d694ccc418790edff439fe026bf"


def smaller(off: float) -> str:
    said = LENSES.split("_")
    for at in (2, 3, 21, 22):
        said[at] = f"{float(said[at]) * (1 - off):.3f}"
    return "_".join(said)


def make_insv(folder: Path, kind: str = "tracks", seconds: float = 2, side: int = 480, order: int = 1, fps: int = 30, sound: Path | None = None,
              down: tuple[float, float, float] = DOWN, no: int = 1, serial: str = "MADEUP01", notes: bool = True, off: float = 0.0, near: tuple[float, float] | None = None) -> list[Path]:
    """The file(s) of one recording: both lenses `beside` each other, as two `tracks`, or two `files`. `order`: 1 when the
    second lens is the first track, as the X4 says it. `off`: how much smaller the notes have the pictures than they are, as
    with guards on the lenses."""
    folder.mkdir(parents=True, exist_ok=True)
    pics = []
    for i, raw in enumerate(_filmed(side, down, near)):
        pics.append(folder / f".lens{i}.png")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{side}x{side}", "-i", "-", str(pics[i])], input=raw, check=True)
    still = lambda p: ["-loop", "1", "-framerate", str(fps), "-t", str(seconds), "-i", str(p)]  # noqa: E731
    heard = ["-i", str(sound)] if sound else ["-f", "lavfi", "-i", f"sine=440:r=48000:d={seconds}"]
    say = "scale=out_color_matrix=bt709:out_range=tv,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709"
    made = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "8", "-pix_fmt", "yuv420p", "-c:a", "aac", "-t", str(seconds), "-f", "mp4"]
    run = lambda *a: subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, a)], check=True, capture_output=True)  # noqa: E731
    name = f"VID_20261231_230000_%d0_{no:03d}.insv"
    out = [folder / (name % 0)]
    if kind == "beside":
        run(*still(pics[0]), *still(pics[1]), *heard, "-filter_complex", f"[0:v][1:v]hstack,{say}[v]", "-map", "[v]", "-map", "2:a", *made, out[0])
    elif kind == "tracks":
        one, two = pics[::-1] if order == 1 else pics
        run(*still(one), *still(two), *heard, "-filter_complex", f"[0:v]{say}[v];[1:v]{say}[w]", "-map", "[v]", "-map", "[w]", "-map", "2:a", *made, out[0])
    else:
        out.append(folder / (name % 1))
        for pic, p in zip(pics, out):
            run(*still(pic), *heard, "-vf", say, *made, p)
    for p in pics:
        p.unlink()
    if notes:
        up = -np.array(down) / np.linalg.norm(down)
        size = b"".join(_field(i + 1, v) for i, v in enumerate((WINDOW[0], WINDOW[0], WINDOW[1], WINDOW[1], 0, 0)))
        fields = [(1, serial), (2, "Insta360 X4" if kind == "tracks" else "Insta360 X3"), (27, size), (54, smaller(off)), (62, 1)]
        with open(out[0], "ab") as f:
            f.write(trailer([*fields, *([(80, order)] if kind == "tracks" else [])], (up[0], -up[2], up[1]), kind == "tracks"))
    return out
