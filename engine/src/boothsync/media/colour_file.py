"""Colour files (LUTs) as people have them: .cube with colour, brightness curves or both, for any range; .3dl, .csp, .clf,
.look and the picture kind (Hald). Each is read into one function, and kept as a plain .cube over 0 to 1, the only kind
the rest of BoothSync meets."""
from __future__ import annotations

import re
import subprocess
import xml.etree.ElementTree as ET
from collections.abc import Callable
from pathlib import Path

import numpy as np

from boothsync.media.color import apply_cube, read_cube, write_cube

EXTENSIONS = ("cube", "3dl", "csp", "clf", "look", "png")
_MAX_BYTES = 64 * 1024 * 1024
_KEPT = 65  # points a side for a file that isn't a plain cube already
_BROKEN = "it isn't a complete colour file"
Fn = Callable[[np.ndarray], np.ndarray]


def _scaled(lo: np.ndarray, hi: np.ndarray) -> Fn:
    if not (np.isfinite(lo).all() and np.isfinite(hi).all() and (hi > lo).all()):
        raise ValueError(_BROKEN)
    return lambda v: np.clip((v - lo) / (hi - lo), 0.0, 1.0)


def _curves(table: np.ndarray, lo=0.0, hi=1.0) -> Fn:
    """(n, 3) values at evenly spaced places from `lo` to `hi`."""
    if table.ndim != 2 or table.shape[1] != 3 or not 2 <= len(table) <= 65536 or not np.isfinite(table).all():
        raise ValueError(_BROKEN)
    at = _scaled(np.broadcast_to(np.asarray(lo, float), 3), np.broadcast_to(np.asarray(hi, float), 3))
    x = np.linspace(0.0, 1.0, len(table))
    return lambda v: np.stack([np.interp(at(v)[..., c], x, table[:, c]) for c in range(3)], axis=-1)


def _cube(cube: np.ndarray, lo=0.0, hi=1.0) -> Fn:
    """(n, n, n, 3) indexed [r, g, b]."""
    if not np.isfinite(cube).all():
        raise ValueError(_BROKEN)
    at = _scaled(np.broadcast_to(np.asarray(lo, float), 3), np.broadcast_to(np.asarray(hi, float), 3))
    return lambda v: apply_cube(cube, at(v))


def _box(rows: np.ndarray, n: int, red_first: bool) -> np.ndarray:
    """Rows in file order as [r, g, b]. `red_first`: red changes from row to row, or blue does."""
    if not 2 <= n <= 129 or rows.shape != (n ** 3, 3):
        raise ValueError(_BROKEN)
    box = rows.reshape(n, n, n, 3)
    return box.transpose(2, 1, 0, 3) if red_first else box


def _chain(fns: list[Fn]) -> Fn:
    def through(v: np.ndarray) -> np.ndarray:
        for fn in fns:
            v = fn(v)
        return v
    return through


def _numbers(lines: list[str]) -> np.ndarray:
    return np.array([[float(x) for x in line.split()[:3]] for line in lines], dtype=np.float64).reshape(-1, 3)


def _read_cube(path: Path) -> Fn:
    sizes: dict[str, int] = {}
    ranges: dict[str, tuple] = {}
    lo, hi = [0.0] * 3, [1.0] * 3
    rows: list[str] = []
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip().lstrip("\ufeff")
        if not line or line.startswith("#"):
            continue
        key, *rest = line.split()
        key = key.upper()
        if key in ("LUT_1D_SIZE", "LUT_3D_SIZE"):
            sizes[key[4:6]] = int(rest[0])
        elif key in ("LUT_1D_INPUT_RANGE", "LUT_3D_INPUT_RANGE"):
            ranges[key[4:6]] = (float(rest[0]), float(rest[1]))
        elif key == "DOMAIN_MIN":
            lo = [float(x) for x in rest[:3]]
        elif key == "DOMAIN_MAX":
            hi = [float(x) for x in rest[:3]]
        elif re.match(r"[-+.\d]", key):
            rows.append(line)
    n1, n3 = sizes.get("1D", 0), sizes.get("3D", 0)
    if not (n1 or n3) or n1 < 0 or not 0 <= n3 <= 129 or len(rows) != n1 + n3 ** 3 or len(lo) != 3 or len(hi) != 3:
        raise ValueError(_BROKEN)
    values = _numbers(rows)
    fns: list[Fn] = []
    if n1:  # the curves come first, as Resolve writes the two
        fns.append(_curves(values[:n1], *ranges.get("1D", (lo, hi))))
    if n3:
        fns.append(_cube(_box(values[n1:], n3, True), *ranges.get("3D", ((0.0, 1.0) if n1 else (lo, hi)))))
    return _chain(fns)


def _whole(top: float) -> float:
    """The largest value whole numbers up to `top` count to: 8, 10, 12 or 16 bits. Some files go one over."""
    return next((m for m in (255.0, 1023.0, 4095.0) if top <= m * 1.01), 65535.0)


def _read_3dl(path: Path) -> Fn:
    lines = [x.strip() for x in path.read_text(encoding="utf-8", errors="replace").splitlines()]
    rows = [x.split() for x in lines if re.match(r"[-+.\d]", x)]
    mesh = next((x.split() for x in lines if x.upper().startswith("MESH")), [])  # "Mesh 4 12": the values are 12-bit
    places = next((r for r in rows if len(r) > 3), None)
    values = np.array([[float(x) for x in r] for r in rows if len(r) == 3], dtype=np.float64).reshape(-1, 3)
    n = round(len(values) ** (1 / 3))
    if places is None or len(places) != n or not len(values):
        raise ValueError(_BROKEN)
    x = np.array([float(p) for p in places])
    if (np.diff(x) <= 0).any():
        raise ValueError(_BROKEN)
    # the places may be uneven: each value finds its own place first
    x = (x - x[0]) / (x[-1] - x[0])
    top = 2.0 ** int(mesh[2]) - 1 if len(mesh) == 3 and mesh[2] in ("8", "10", "12", "16") else _whole(float(values.max()))
    box = _box(values / top, n, False)
    even = np.linspace(0.0, 1.0, n)
    return lambda v: apply_cube(box, np.interp(v, x, even))


def _read_csp(path: Path) -> Fn:
    lines = [x.strip() for x in path.read_text(encoding="utf-8", errors="replace").splitlines()]
    lines = [x for x in lines if x]
    if len(lines) < 12 or not lines[0].upper().startswith("CSPLUTV100"):
        raise ValueError(_BROKEN)
    kind, at = lines[1].upper(), 2
    if lines[at].upper().startswith("BEGIN METADATA"):
        at = next(i for i, x in enumerate(lines) if x.upper().startswith("END METADATA")) + 1
    shapers = []
    for _ in range(3):
        n = int(lines[at])
        x, y = ([float(v) for v in lines[at + k].split()] for k in (1, 2))
        if len(x) != n or len(y) != n or n < 2 or not np.isfinite(x + y).all() or (np.diff(x) <= 0).any():
            raise ValueError(_BROKEN)
        shapers.append((x, y))
        at += 3
    size = [int(v) for v in lines[at].split()]
    values = _numbers(lines[at + 1:])
    shape: Fn = lambda v: np.stack([np.interp(v[..., c], *shapers[c]) for c in range(3)], axis=-1)  # noqa: E731
    if kind == "1D" and len(values) == size[0]:
        return _chain([shape, _curves(values)])
    if kind == "3D" and len(size) == 3 and len(set(size)) == 1:
        return _chain([shape, _cube(_box(values, size[0], True))])
    raise ValueError(_BROKEN)


_DEPTHS = {"8i": 255.0, "10i": 1023.0, "12i": 4095.0, "16i": 65535.0, "16f": 1.0, "32f": 1.0}


def _xml(path: Path) -> ET.Element:
    text = path.read_bytes()
    if b"<!DOCTYPE" in text or b"<!ENTITY" in text:  # nothing a colour file needs
        raise ValueError(_BROKEN)
    try:
        return ET.fromstring(text)
    except ET.ParseError as exc:
        raise ValueError(_BROKEN) from exc


def _read_clf(path: Path) -> Fn:
    root = _xml(path)
    name = lambda el: el.tag.rsplit("}", 1)[-1]  # noqa: E731
    if name(root) != "ProcessList":
        raise ValueError(_BROKEN)
    fns: list[Fn] = []
    for el in root:
        kind = name(el)
        if kind in ("Info", "Description", "InputDescriptor", "OutputDescriptor") or el.get("bypass") == "true":
            continue
        a, b = _DEPTHS.get(el.get("inBitDepth", "32f")), _DEPTHS.get(el.get("outBitDepth", "32f"))
        array = next((x for x in el if name(x) == "Array"), None)
        if (a is None or b is None or "true" in (el.get("halfDomain"), el.get("rawHalfs"))
                or any(name(x) == "IndexMap" for x in el)):
            raise ValueError("it uses a kind of step BoothSync can't read")
        if kind in ("LUT1D", "LUT3D", "Matrix") and array is not None:
            dim = [int(x) for x in array.get("dim", "").split()]
            values = np.array((array.text or "").split(), dtype=np.float64)
            if values.size != np.prod(dim[:2] if kind == "Matrix" else dim) or not np.isfinite(values).all():
                raise ValueError(_BROKEN)
            if kind == "LUT1D" and len(dim) == 2 and dim[1] in (1, 3):
                fns.append(_curves(np.broadcast_to(values.reshape(dim) / b, (dim[0], 3))))
            elif kind == "LUT3D" and len(dim) == 4 and len(set(dim[:3])) == 1 and dim[3] == 3:
                fns.append(_cube(_box(values.reshape(-1, 3) / b, dim[0], False)))
            elif kind == "Matrix" and dim[0] == 3 and dim[1] in (3, 4):
                m = values.reshape(dim[:2])
                turn, add = m[:, :3] * a / b, m[:, 3] / b if dim[1] == 4 else np.zeros(3)
                fns.append(lambda v, t=turn, o=add: v @ t.T + o)
            else:
                raise ValueError(_BROKEN)
        elif kind == "Range":
            got = {name(x): float(x.text or "nan") for x in el if name(x) != "Description"}
            i0, i1, o0, o1 = (got.get(k) for k in ("minInValue", "maxInValue", "minOutValue", "maxOutValue"))
            if None in (i0, i1, o0, o1) or not np.isfinite([i0, i1, o0, o1]).all() or i1 <= i0:
                raise ValueError("it uses a kind of step BoothSync can't read")
            fns.append(lambda v, p=(i0 / a, i1 / a, o0 / b, o1 / b), hold=el.get("style") != "noClamp":
                       _range(v, *p, hold))
        else:
            raise ValueError("it uses a kind of step BoothSync can't read")
    if not fns:
        raise ValueError(_BROKEN)
    return _chain(fns)


def _range(v: np.ndarray, i0: float, i1: float, o0: float, o1: float, hold: bool) -> np.ndarray:
    out = (v - i0) * (o1 - o0) / (i1 - i0) + o0
    return np.clip(out, min(o0, o1), max(o0, o1)) if hold else out


def _read_look(path: Path) -> Fn:
    """Adobe's .look holds its table as the bytes of 32-bit numbers, written out in hex."""
    lut = next((el for el in _xml(path).iter() if el.tag.rsplit("}", 1)[-1].upper() == "LUT"), None)
    if lut is None:
        raise ValueError("it holds settings, not a colour table")
    size, data = ((lut.findtext(k) or "").replace('"', "").strip() for k in ("size", "data"))
    try:
        values = np.frombuffer(bytes.fromhex("".join(data.split())), dtype="<f4").astype(np.float64)
        return _cube(_box(values.reshape(-1, 3), int(size), True))
    except ValueError as exc:
        raise ValueError(_BROKEN) from exc


def _read_hald(path: Path) -> Fn:
    """A picture of every colour, graded: a square whose side is a whole number cubed."""
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0",
                            str(path)], capture_output=True, text=True, timeout=30).stdout.strip().split(",")
    if len(probe) < 2 or probe[0] != probe[1] or not probe[0].isdigit():
        raise ValueError("that picture isn't a colour file")
    level = round(int(probe[0]) ** (1 / 3))
    if level ** 3 != int(probe[0]) or not 2 <= level <= 11:
        raise ValueError("that picture isn't a colour file")
    raw = subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-v", "error", "-i", str(path), "-frames:v", "1", "-f", "rawvideo",
                          "-pix_fmt", "rgb48le", "-"], capture_output=True, timeout=30).stdout
    box = _box(np.frombuffer(raw, "<u2").astype(np.float64).reshape(-1, 3) / 65535, level ** 2, True)
    # any square picture could be this size: a graded one still goes from dark to light, and has no jumps
    jumps = max(float(np.abs(np.diff(box, axis=a)).mean()) for a in range(3))
    if box[-1, -1, -1].mean() - box[0, 0, 0].mean() < 0.2 or jumps * (level ** 2 - 1) > 2.0:
        raise ValueError("that picture isn't a colour file")
    return _cube(box)


_READERS = {".cube": _read_cube, ".3dl": _read_3dl, ".csp": _read_csp, ".clf": _read_clf, ".look": _read_look, ".png": _read_hald}


def read_colour_file(path: Path) -> Fn:
    """(..., 3) picture values -> as the file colours them. ValueError, in words, when it can't be used."""
    path = Path(path)
    reader = _READERS.get(path.suffix.lower())
    if reader is None:
        raise ValueError("it isn't a kind of colour file BoothSync reads")
    if path.stat().st_size > _MAX_BYTES:
        raise ValueError("the file is too big for a colour file")
    try:
        return reader(path)
    except ValueError as exc:
        # a number that isn't one, or a table of the wrong shape: Python's words are no use to anyone
        raise exc if str(exc).startswith(("it ", "that ", "the ")) else ValueError(_BROKEN) from exc
    except (IndexError, OverflowError, StopIteration, TypeError, subprocess.SubprocessError) as exc:
        raise ValueError(_BROKEN) from exc


def keep(source: Path, dest: Path) -> None:
    """Keep `source` at `dest` as a plain .cube: the same bytes when it is one, else worked out at _KEPT points a side."""
    fn = read_colour_file(source)
    try:
        if source.suffix.lower() == ".cube":
            read_cube(source)
            data = source.read_bytes()
            tmp = dest.with_name(f".{dest.name}.tmp")
            dest.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_bytes(data)
            tmp.replace(dest)
            return
    except (ValueError, IndexError):
        pass
    write_cube(dest, fn, _KEPT)
