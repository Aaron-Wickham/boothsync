"""Insta360's own files (.insv): both lenses as the camera filmed them, and at the end of the file what it knows of itself.

A trailer after the video holds records: how each lens of this very camera bends the picture (measured at the factory), and
how the camera was held. `lenses_of` reads them into `Lenses`; boothsync.media.turning puts the pictures together by that.
Nobody publishes the format. It is as others found it, with files of the X3, X4 and X5: freeKC/raw360-formats (MIT),
telemetry-parser (MIT) and GyroView (MIT)."""
from __future__ import annotations

import math
import re
import struct
from collections.abc import Iterator
from pathlib import Path

import numpy as np

from boothsync.project.models import Lens, Lenses

_MAGIC = b"8db42d694ccc418790edff439fe026bf"
_TAIL, _FOOT, _ENTRY = 72, 6, 10
_ABOUT, _MOVED = 1, 3  # the records read: about the camera, and its motion sensor
_MOST = 8 << 20  # bytes of the record about the camera: it is a few hundred
_SAMPLES = 4000  # of the motion sensor, spread over the recording: enough to know which way is down
_PART = re.compile(r"^((?:VID|PRO_VID)_\d{8}_\d{6}_)([01])0(_\d+\.insv)$", re.IGNORECASE)


class NotReadable(ValueError):
    """The file isn't one whose lenses are known."""


def other_half(path: Path) -> tuple[int, Path] | None:
    """(which lens this file is, the file of the other one) by its name: some cameras write a file for each lens. A
    name like that is given to files that hold both, too."""
    m = _PART.match(path.name)
    return (int(m.group(2)), path.with_name(f"{m.group(1)}{1 - int(m.group(2))}0{m.group(3)}")) if m else None


# -- the trailer ----------------------------------------------------------------------------


def _records(f, size: int) -> dict[int, tuple[int, int]]:
    """id -> (where its bytes start, how many)."""
    if size < _TAIL:
        raise NotReadable("too short")
    f.seek(size - _TAIL)
    tail = f.read(_TAIL)
    if tail[-32:] != _MAGIC:
        raise NotReadable("no trailer")
    long = struct.unpack_from("<I", tail, _TAIL - 40)[0]
    first, at = size - long, size - _TAIL
    if not _TAIL <= long <= size:
        raise NotReadable("a trailer longer than the file")

    def foot(end: int) -> tuple[int, int, int]:
        f.seek(end - _FOOT)
        return struct.unpack("<BBI", f.read(_FOOT))

    out: dict[int, tuple[int, int]] = {}
    if at - _FOOT >= first:
        form, kind, n = foot(at)
        if form == 0 and kind == 0 and n and n % _ENTRY == 0 and at - _FOOT - n >= first:  # a list of the others
            f.seek(at - _FOOT - n)
            for kind, _form, n, off in struct.iter_unpack("<BBII", f.read(n)):
                if n and first + off + n <= at:
                    out.setdefault(kind, (first + off, n))
            return out
    while at - _FOOT >= first and len(out) < 256:  # each one ends with what it is
        _form, kind, n = foot(at)
        start = at - _FOOT - n
        if start < first:
            break
        out.setdefault(kind, (start, n))
        at = start
    return out


def _fields(data: bytes) -> Iterator[tuple[int, int | float | bytes]]:
    """(number, value) of a protobuf message, without its description."""
    at, end = 0, len(data)

    def number() -> int:
        nonlocal at
        out = shift = 0
        while at < end and shift < 70:
            b = data[at]
            at += 1
            out |= (b & 0x7F) << shift
            if b < 0x80:
                return out
            shift += 7
        raise NotReadable("broken notes")

    while at < end:
        tag = number()
        kind, no = tag & 7, tag >> 3
        if kind == 0:
            yield no, number()
        elif kind == 2:
            n = number()
            if at + n > end:
                raise NotReadable("broken notes")
            yield no, data[at:at + n]
            at += n
        elif kind in (1, 5):
            n = 8 if kind == 1 else 4
            if at + n > end:
                raise NotReadable("broken notes")
            yield no, struct.unpack_from("<d" if kind == 1 else "<f", data, at)[0]
            at += n
        else:
            raise NotReadable("broken notes")


def _first(data: bytes) -> dict[int, int | float | bytes]:
    out: dict[int, int | float | bytes] = {}
    for no, value in _fields(data):
        out.setdefault(no, value)
    return out


def _down(f, at: int, n: int, about: dict) -> tuple[float, float, float]:
    """Which way is down for the camera (x right, y down, z out of its first lens). On its side, as these sensors are
    mounted, when it doesn't say."""
    raw = bool(about.get(62))
    each = 20 if raw else 56
    count = n // each
    got = []
    for k in range(0, count, max(1, count // _SAMPLES)):
        f.seek(at + k * each)
        b = f.read(each)
        if len(b) == each:
            got.append(struct.unpack_from("<3H", b, 8) if raw else struct.unpack_from("<3d", b, 8))
    if not got:
        return 1.0, 0.0, 0.0
    a = np.array(got, float) - (32768 if raw else 0)
    a = np.median(a[np.isfinite(a).all(axis=1)], axis=0) if np.isfinite(a).all(axis=1).any() else np.zeros(3)
    long = float(np.linalg.norm(a))
    # at rest it feels what holds it up. x is the sensor's x, y its z, and z its y the other way
    return (-a[0] / long, -a[2] / long, a[1] / long) if long > 1e-6 else (1.0, 0.0, 0.0)


# -- the lenses -----------------------------------------------------------------------------


def _numbers(said: object) -> list[float] | None:
    try:
        out = [float(x) for x in bytes(said).decode("ascii").strip("\0 ").split("_")]  # type: ignore[arg-type]
    except (TypeError, ValueError, UnicodeDecodeError):
        return None
    return out if len(out) > 1 and out[0] == 2 and all(math.isfinite(x) for x in out) else None


def _rot(axis: int, degrees: float) -> np.ndarray:
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    a, b = [(1, 2), (2, 0), (0, 1)][axis]
    m = np.eye(3)
    m[a, a] = m[b, b] = c
    m[a, b], m[b, a] = -s, s
    return m


def _level(down: tuple[float, float, float]) -> np.ndarray:
    """From the view (x right, y down, z ahead) to the camera: level, and ahead where its second lens looks, the one on the
    side of its screen."""
    d = np.array(down, float)
    ahead = np.array([0.0, 0.0, -1.0])
    ahead -= d * (ahead @ d)
    if np.linalg.norm(ahead) < 1e-6:  # that lens looks straight up or down
        ahead = np.array([1.0, 0.0, 0.0])
        ahead -= d * (ahead @ d)
    ahead /= np.linalg.norm(ahead)
    return np.stack([np.cross(d, ahead), d, ahead], axis=1)


def _posed(i: int, yaw: float, pitch: float, roll: float) -> np.ndarray:
    """From the camera to its lens `i`. The roll is written mirrored about the nearest quarter turn."""
    return _rot(2, 2 * round(roll / 90) * 90 - roll) @ _rot(0, 180.0 * i) @ _rot(0, pitch) @ _rot(1, yaw)


def _pair(about: dict, down: tuple[float, float, float]) -> list[Lens]:
    """Both lenses, from the best description there is (fields 54 and 111: a lens model; 5: only how wide it is)."""
    got: list[tuple[float, float, float, float, float, list[float], list[float], tuple[float, float, float], float | None]] = []
    size = (0.0, 0.0)
    for field, each, ks in ((54, 19, 3), (111, 27, 5)):
        n = _numbers(about.get(field))
        if n is None or len(n) != 2 + 2 * each:
            continue
        for i in (0, 1):
            t = n[1 + i * each:1 + (i + 1) * each]
            k = [*t[11:11 + ks], *([0.0] * (5 - ks))]
            got.append((t[1], t[2], t[3], t[4], 0.0, k, t[11 + ks:13 + ks], (t[5], t[6], t[7]), t[0]))
        size = (n[1 + each - 3], n[1 + each - 2])
        break
    else:
        n = _numbers(about.get(5))
        if n is None or len(n) != 16:
            raise NotReadable("the lenses aren't described")
        for i in (0, 1):
            t = n[1 + i * 6:7 + i * 6]
            got.append((t[0], t[0], t[1], t[2], 0.0, [0.0] * 5, [0.0, 0.0], (t[3], t[4], t[5]), None))
        size = (n[13], n[14])
    # the drawing the numbers are in: a part for each lens, side by side. The picture is a square in the middle of it
    wide, high = size[0] / 2, size[1]
    if not (wide > 0 and high > 0):
        raise NotReadable("the lenses have no size")
    side = min(wide, high)
    window = _first(bytes(about[27])) if isinstance(about.get(27), bytes) else {}
    src, dst = float(window.get(2) or 0), float(window.get(4) or 0)
    if 0 < dst <= src:
        side = min(dst * high / src, side)
    level = _level(down)
    out = []
    for i, (fx, fy, cx, cy, _, k, p, turn, xi) in enumerate(got):
        out.append(Lens(
            xi=xi, fx=fx / side, fy=fy / side, cx=(cx - i * wide - (wide - side) / 2) / side, cy=(cy - (high - side) / 2) / side,
            k=k, p=p, turn=[float(v) for v in (_posed(i, *turn) @ level).ravel()],
        ))
    if any(not (0.2 < x.fx < 2 and 0.2 < x.fy < 2 and 0.3 < x.cx < 0.7 and 0.3 < x.cy < 0.7) for x in out):
        raise NotReadable("the lenses' numbers make no picture")
    return out


def _about(f, path: Path) -> tuple[dict[int, tuple[int, int]], dict[int, int | float | bytes]]:
    """(where the trailer's records are, what it says about the camera)."""
    records = _records(f, path.stat().st_size)
    at, n = records.get(_ABOUT, (0, 0))
    if not 0 < n <= _MOST:
        raise NotReadable("no notes about the camera")
    f.seek(at)
    return records, _first(f.read(n))


def serial_of(path: Path) -> str | None:
    """Which camera it is, when two are the same model: only compared, never saved or shown."""
    try:
        with open(path, "rb") as f:
            said = _about(f, Path(path))[1].get(1)
    except (NotReadable, OSError):
        return None
    return said.decode("utf-8", "replace") if isinstance(said, bytes) and said else None


def lenses_of(path: Path, sizes: list[tuple[int, int]]) -> tuple[Lenses, str | None]:
    """(how to read the file's two lenses, the camera's name). `sizes`: of its video tracks, in order. NotReadable when it
    can't be told."""
    path = Path(path)
    if not sizes:
        raise NotReadable("no picture")
    half = other_half(path)
    w, h = sizes[0]
    beside = abs(w - 2 * h) <= 2
    two = len(sizes) > 1 and sizes[1] == sizes[0] and abs(w - h) <= 2
    apart = not beside and not two and abs(w - h) <= 2 and half is not None and half[1].is_file()
    if not (beside or two or apart):
        raise NotReadable("not the picture of two lenses")
    # of two files, the first lens's has the notes
    notes = [path, half[1]] if apart and half is not None else [path]
    why: Exception = NotReadable("no notes")
    for p in sorted(notes, key=lambda p: (other_half(p) or (0,))[0]):
        try:
            with open(p, "rb") as f:
                records, about = _about(f, p)
                pair = _pair(about, _down(f, *records[_MOVED], about) if _MOVED in records else (1.0, 0.0, 0.0))
        except NotReadable as exc:
            why = exc
            continue
        name = about.get(2)
        order = [0, 1]
        if two:  # the later cameras write their second lens first
            order = [0, 1] if about.get(80) == 2 or about.get(80) != 1 and about.get(131) == 3 else [1, 0]
        elif apart and half is not None:
            order = [half[0], 1 - half[0]]  # this file, then the other
        return (Lenses(kind="beside" if beside else "tracks" if two else "files", order=order, other=half[1].name if apart and half is not None else None,
                       side=h, pair=pair), name.decode("utf-8", "replace") if isinstance(name, bytes) else None)
    raise why
