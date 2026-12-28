"""What a fixed camera looks at, told from a few small frames: whether two files were filmed from the same place.

A camera on a tripod sees the same edges all night (the booth, the wall, the ceiling) while the light, the DJ and
the crowd change. So a view is the direction of the edges over a few frames, whatever their brightness, and two
views are compared by how well those edges lie on each other, a few pixels of slip allowed.

Measured on sets #013 and #014 (four GoPros on stands, a Pocket 3): two files of one camera 0.32 to 0.86, two
cameras 0.01 to 0.08, also the two GoPros of one room.
"""
from __future__ import annotations

import subprocess
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np

from boothsync.media.ffmpeg import chip_args
from boothsync.late import late

gaussian_filter = late("scipy.ndimage", "gaussian_filter")
irfft2 = late("scipy.fft", "irfft2")
rfft2 = late("scipy.fft", "rfft2")

SAME = 0.2  # at least this alike: the same place
OTHER = 0.12  # at most this alike: another place (between the two: no word)
STEADY_MIN_S = 60.0  # a shorter file looks steady because it is short
_W, _H = 320, 180
_SLIP = 16  # pixels: a stand that was knocked
_AT_S = (5.0, 12.0, 20.0, 30.0)  # from the end of the file, past the hand that pressed record ...
_AT_SHARE = (0.1, 0.2, 0.3, 0.4)  # ... and never past this share of a short one


def _frame(path: str, t: float) -> np.ndarray | None:
    """The key frame at or before `t`, small and grey."""
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", *chip_args(path), "-skip_frame", "nokey",
           "-ss", f"{t:.3f}", "-i", path, "-map", "0:v:0", "-frames:v", "1",
           "-vf", f"scale={_W}:{_H}:flags=area,format=gray", "-f", "rawvideo", "pipe:1"]
    try:
        out = subprocess.run(cmd, capture_output=True, timeout=20).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    return np.frombuffer(out, np.uint8).reshape(_H, _W).astype(np.float64) if len(out) == _W * _H else None


def _edges(frame: np.ndarray) -> np.ndarray:
    """Which way the edge at each pixel runs (a light turning from bright to dark doesn't turn it), and how clear it
    is beside those around it."""
    dy, dx = np.gradient(gaussian_filter(np.log1p(frame), 1.0))
    z = dx + 1j * dy
    size = np.abs(z)
    around = np.sqrt(gaussian_filter(size**2, 12.0)) + 0.01
    return z * z / np.maximum(size, 1e-9) / around


def view_of(frames: list[np.ndarray]) -> np.ndarray | None:
    """One view of a few frames: what moves between them fades, what stays adds up. None from nothing but black."""
    if not frames:
        return None
    v = np.mean([_edges(f) for f in frames], axis=0)
    v = v - v.mean()
    size = float(np.linalg.norm(v))
    return (v / size).astype(np.complex64) if size > 1e-6 else None


def alike(a: np.ndarray, b: np.ndarray) -> float:
    """How well two views lie on each other, 0 to 1."""
    pad = (2 * _H, 2 * _W)
    # the real part of a complex correlation: its two halves added up
    cc = irfft2(rfft2(a.real, pad) * np.conj(rfft2(b.real, pad)) + rfft2(a.imag, pad) * np.conj(rfft2(b.imag, pad)), pad)
    near = np.roll(cc, (_SLIP, _SLIP), axis=(0, 1))[: 2 * _SLIP + 1, : 2 * _SLIP + 1]
    return max(0.0, float(near.max()))


@dataclass(frozen=True)
class Views:
    """A recording's view where it starts and where it ends (None: nothing to see there)."""
    start: np.ndarray | None
    end: np.ndarray | None
    seconds: float

    @property
    def steady(self) -> bool:
        """Filmed from one place all through."""
        return (self.seconds >= STEADY_MIN_S and self.start is not None and self.end is not None
                and alike(self.start, self.end) >= SAME)


def same_place(a: Views, b: Views) -> bool | None:
    """Whether two recordings were filmed from one place. None when that can't be told: a camera that moves, the dark."""
    pairs = [alike(x, y) for x in (a.start, a.end) for y in (b.start, b.end) if x is not None and y is not None]
    best = max(pairs, default=None)
    if best is None:
        return None
    if best >= SAME:
        return True
    return False if best <= OTHER and a.steady and b.steady else None


@lru_cache(maxsize=64)
def _views(first: str, last: str, first_s: float, last_s: float, seconds: float, _mtime_ns: tuple[int, int]) -> Views:
    at = lambda d: [min(t, d * s) for t, s in zip(_AT_S, _AT_SHARE)]  # noqa: E731
    look = lambda path, ts: view_of([f for t in ts if (f := _frame(path, max(0.0, t))) is not None])  # noqa: E731
    return Views(look(first, at(first_s)), look(last, [last_s - t for t in at(last_s)]), seconds)


def views(files: list[tuple[Path, float]]) -> Views:
    """The views of a recording's files (path, seconds), in order. Kept while the files are unchanged."""
    (first, first_s), (last, last_s) = files[0], files[-1]
    try:
        stamp = (first.stat().st_mtime_ns, last.stat().st_mtime_ns)
    except OSError:
        return Views(None, None, 0.0)
    return _views(str(first), str(last), first_s, last_s, sum(s for _, s in files), stamp)
