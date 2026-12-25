"""What a camera wrote in its file about how it filmed, beyond what ffprobe shows.

Read from the file's header boxes only (a few reads, no video decoded, never written to):
- GoPro: `moov/udta/GPMF`, GoPro's own key-value notes. `PTCL` is the colour setting ("LOG", "FLAT",
  "NATURAL", "GOPRO"), `MINF` the camera's name, `CASN` its serial number (only compared, never saved or shown);
- Sony and others with an XML note in a `meta` box: `CaptureGammaEquation` ("s-log3-cine");
- iPhone: "com.apple.log.apple-log" in the picture's sample description.
DJI's Osmo Pocket 3 writes nothing about D-Log M (checked on real files): that one is chosen by hand.
"""
from __future__ import annotations

import re
import struct
from collections.abc import Iterator
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import BinaryIO

_NOTE_MAX = 512 * 1024  # a note box is a few KB; a cover picture beside it needn't be read
_BOXES_MAX = 4000


@dataclass(frozen=True)
class CameraNotes:
    gopro_colour: str | None = None  # PTCL, upper case
    gopro_model: str | None = None  # MINF
    serial: str | None = None  # CASN: which camera it is, when two are the same model
    gamma: str | None = None  # the curve's name as another maker wrote it


def _boxes(f: BinaryIO, start: int, end: int) -> Iterator[tuple[bytes, int, int]]:
    """(type, where its content starts, where it ends) of the MP4 boxes in [start, end)."""
    at = start
    for _ in range(_BOXES_MAX):
        if at + 8 > end:
            return
        f.seek(at)
        head = f.read(16)
        if len(head) < 8:
            return
        size, kind = struct.unpack(">I4s", head[:8])
        body = at + 8
        if size == 1 and len(head) == 16:
            size, body = struct.unpack(">Q", head[8:])[0], at + 16
        elif size == 0:
            size = end - at
        if size < body - at or at + size > end:
            return
        yield kind, body, at + size
        at += size


def _read(f: BinaryIO, a: int, b: int) -> bytes:
    f.seek(a)
    return f.read(min(b - a, _NOTE_MAX))


def gpmf_text(data: bytes, wanted: set[bytes], depth: int = 0) -> dict[str, str]:
    """The text values of `wanted` keys in GPMF data (key, type, size, repeat; nested when type is 0)."""
    out: dict[str, str] = {}
    at = 0
    while at + 8 <= len(data):
        key, kind, size, repeat = struct.unpack(">4sBBH", data[at:at + 8])
        n = size * repeat
        body = data[at + 8: at + 8 + n]
        if key == b"\0\0\0\0" or len(body) < n:
            break
        if kind == 0 and depth < 6:
            out = gpmf_text(body, wanted, depth + 1) | out
        elif kind == ord("c") and key in wanted:
            text = body.split(b"\0")[0].decode("latin-1").strip()
            if text:
                out.setdefault(key.decode("latin-1"), text)
        at += 8 + (n + 3) // 4 * 4
    return out


_GAMMA = re.compile(rb'(?:CaptureGammaEquation|GammaEquation|CaptureGamma)"?[^>]{0,40}?value="([^"]{1,60})"', re.IGNORECASE)
_GAMMA_TAG = re.compile(rb"<(?:\w+:)?(?:CaptureGamma|Gamma)>([^<]{1,60})<", re.IGNORECASE)


def _gamma_in(data: bytes) -> str | None:
    m = _GAMMA.search(data) or _GAMMA_TAG.search(data)
    return m.group(1).decode("latin-1").strip() if m else None


def _sample_descriptions(f: BinaryIO, a: int, b: int) -> bytes:
    """The bytes of a track's `stsd` (mdia/minf/stbl/stsd)."""
    for want in (b"mdia", b"minf", b"stbl", b"stsd"):
        found = next(((x, y) for kind, x, y in _boxes(f, a, b) if kind == want), None)
        if found is None:
            return b""
        a, b = found
    return _read(f, a, b)


def _scan(f: BinaryIO, end: int) -> CameraNotes:
    gopro: dict[str, str] = {}
    gamma: str | None = None
    for kind, a, b in _boxes(f, 0, end):
        if kind in (b"meta", b"uuid"):
            gamma = gamma or _gamma_in(_read(f, a, b))
        if kind != b"moov":
            continue
        for k2, a2, b2 in _boxes(f, a, b):
            if k2 in (b"meta", b"uuid"):
                gamma = gamma or _gamma_in(_read(f, a2, b2))
            elif k2 == b"trak":
                if re.search(rb"com\.apple\.log\.apple-log(?![-\w])", _sample_descriptions(f, a2, b2)):
                    gamma = gamma or "Apple Log"
            elif k2 == b"udta":
                for k3, a3, b3 in _boxes(f, a2, b2):
                    if k3 == b"GPMF":
                        gopro = gpmf_text(_read(f, a3, b3), {b"PTCL", b"MINF", b"CASN"})
                    elif k3 != b"free":
                        gamma = gamma or _gamma_in(_read(f, a3, b3))
    return CameraNotes((gopro.get("PTCL") or "").upper() or None, gopro.get("MINF"), gopro.get("CASN"), gamma)


@lru_cache(maxsize=512)
def _notes(path: str, _mtime_ns: int, size: int) -> CameraNotes:
    try:
        with open(path, "rb") as f:
            return _scan(f, size)
    except (OSError, struct.error, ValueError):
        return CameraNotes()


def camera_notes(path: str | Path) -> CameraNotes:
    """The file's notes (kept while the file is unchanged); empty when it is away or has none."""
    try:
        st = Path(path).stat()
    except OSError:
        return CameraNotes()
    return _notes(str(path), st.st_mtime_ns, st.st_size)
