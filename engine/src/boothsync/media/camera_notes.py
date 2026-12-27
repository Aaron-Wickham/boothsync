"""What a camera wrote in its file about how it filmed, beyond what ffprobe shows.

Read from the file's header boxes only (a few reads, no video decoded, never written to):
- GoPro: `moov/udta/GPMF`, GoPro's own key-value notes. `PTCL` is the colour setting ("LOG", "FLAT",
  "NATURAL", "GOPRO"), `MINF` the camera's name, `CASN` its serial number (only compared, never saved or shown);
- Sony and others with an XML note in a `meta` box: `CaptureGammaEquation` ("s-log3-cine");
- the small XML Sony and Canon leave beside a clip holds the same;
- iPhone: "com.apple.log.apple-log" (or "-2") in the picture's sample description.
- DJI: the `djmd` track, whose first packet says how the clip was filmed (`_dji_mode`). The video's own tags say
  plain Rec.709 whatever the mode was (checked on Pocket 3 files filmed in D-Log M).
"""
from __future__ import annotations

import re
import struct
from collections.abc import Iterator
from dataclasses import dataclass, replace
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
    gamma: str | None = None  # the curve's name as another maker wrote it; "?" for one we don't know
    dji: str | None = None  # "normal", "D-Log M", "HLG"..., or "?" when a DJI file's mode isn't one we know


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


_GAMUT = re.compile(rb'CaptureColorPrimaries"?[^>]{0,40}?value="([^"]{1,60})"', re.IGNORECASE)


def _gamma_in(data: bytes) -> str | None:
    """The curve's name, with the name of its colours after it when the note has that too."""
    m = _GAMMA.search(data) or _GAMMA_TAG.search(data)
    if m is None:
        return None
    wide = _GAMUT.search(data)
    return " / ".join(x.group(1).decode("latin-1").strip() for x in (m, wide) if x)


def _beside(path: Path) -> str | None:
    """The curve named by the small XML a camera leaves beside its clip (C0001.MXF and C0001M01.XML, A001.MXF and A001.XML)."""
    for name in (f"{path.stem}M01.XML", f"{path.stem}.XML", f"{path.stem}M01.xml", f"{path.stem}.xml"):
        try:
            with open(path.with_name(name), "rb") as f:
                gamma = _gamma_in(f.read(_NOTE_MAX))
        except OSError:
            continue
        if gamma:
            return gamma
    return None


def _sample_descriptions(f: BinaryIO, a: int, b: int) -> bytes:
    """The bytes of a track's `stsd` (mdia/minf/stbl/stsd)."""
    for want in (b"mdia", b"minf", b"stbl", b"stsd"):
        found = next(((x, y) for kind, x, y in _boxes(f, a, b) if kind == want), None)
        if found is None:
            return b""
        a, b = found
    return _read(f, a, b)


def _varint(data: bytes, at: int) -> tuple[int, int]:
    value = shift = 0
    while True:
        b = data[at]
        value |= (b & 0x7F) << shift
        at += 1
        if not b & 0x80:
            return value, at
        shift += 7
        if shift > 63:
            raise ValueError("not a number")


def _fields(data: bytes) -> dict[int, int | bytes]:
    """The top-level fields of a protobuf message: numbers, or the bytes of text and nested messages. The first of
    each. ValueError or IndexError when it isn't one."""
    out: dict[int, int | bytes] = {}
    at = 0
    while at < len(data):
        key, at = _varint(data, at)
        kind, value = key & 7, None
        if kind == 0:
            value, at = _varint(data, at)
        elif kind == 2:
            n, at = _varint(data, at)
            value, at = data[at: at + n], at + n
        elif kind in (1, 5):
            at += 8 if kind == 1 else 4
        else:
            raise ValueError("not a message")
        if at > len(data):
            raise ValueError("cut short")
        if value is not None:
            out.setdefault(key >> 3, value)
    return out


# DJI's colour modes by the layout of the note, which differs between its cameras. Only what a real file has shown.
_DJI_MODES = {b"dvtm_PP-101.proto": {0: "normal", 1: "D-Cinelike", 2: "D-Log", 9: "HLG", 19: "D-Log M"}}


def _dji_mode(packet: bytes) -> str:
    """The colour mode in a `djmd` packet (field 2.4.1; left out = normal), "?" when it can't be told."""
    try:
        top = _fields(packet)
        schema = _fields(_fields(top[1])[1])[1]  # type: ignore[arg-type]
        modes = _DJI_MODES.get(schema)  # type: ignore[arg-type]
        if modes is None or not isinstance(top.get(2), bytes):
            return "?"
        colour = _fields(top[2]).get(4, b"")  # type: ignore[arg-type]
        return modes.get(_fields(colour).get(1, 0), "?")  # type: ignore[arg-type]
    except (KeyError, IndexError, ValueError, TypeError):
        return "?"


def _first_sample(f: BinaryIO, a: int, b: int) -> bytes:
    """The first packet of a track, by its sample tables."""
    for want in (b"mdia", b"minf", b"stbl"):
        found = next(((x, y) for kind, x, y in _boxes(f, a, b) if kind == want), None)
        if found is None:
            return b""
        a, b = found
    at = size = None
    for kind, x, y in _boxes(f, a, b):
        if kind == b"stsz":
            f.seek(x)
            _, same, n, first = struct.unpack(">IIII", f.read(16).ljust(16, b"\0"))
            size = (same or first) if n else 0
        elif kind in (b"stco", b"co64"):
            f.seek(x)
            n, at = struct.unpack(">4xIQ", f.read(16)) if kind == b"co64" else struct.unpack(">4xII", f.read(12))
            at = at if n else None
    return _read(f, at, at + size) if at is not None and size else b""


def _scan(f: BinaryIO, end: int) -> CameraNotes:
    gopro: dict[str, str] = {}
    dji: str | None = None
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
                about = _sample_descriptions(f, a2, b2)
                if re.search(rb"com\.apple\.log\.apple-log-?2(?![-\w])", about):
                    gamma = gamma or "Apple Log 2"
                elif re.search(rb"com\.apple\.log\.apple-log(?![-\w])", about):
                    gamma = gamma or "Apple Log"
                elif b"com.apple.log" in about:
                    gamma = gamma or "?"  # a newer one, whose curve we don't have
                if about[12:16] == b"djmd" and dji is None:
                    dji = _dji_mode(_first_sample(f, a2, b2))
            elif k2 == b"udta":
                for k3, a3, b3 in _boxes(f, a2, b2):
                    if k3 == b"GPMF":
                        gopro = gpmf_text(_read(f, a3, b3), {b"PTCL", b"MINF", b"CASN"})
                    elif k3 != b"free":
                        gamma = gamma or _gamma_in(_read(f, a3, b3))
    return CameraNotes((gopro.get("PTCL") or "").upper() or None, gopro.get("MINF"), gopro.get("CASN"), gamma, dji)


@lru_cache(maxsize=512)
def _notes(path: str, _mtime_ns: int, size: int) -> CameraNotes:
    try:
        with open(path, "rb") as f:
            if path.lower().endswith(".mxf"):  # no boxes: its notes, if any, are text near the start
                return CameraNotes(gamma=_gamma_in(_read(f, 0, size)) or _beside(Path(path)))
            notes = _scan(f, size)
        return notes if notes.gamma or notes.gopro_colour or notes.dji else replace(notes, gamma=_beside(Path(path)))
    except (OSError, struct.error, ValueError):
        return CameraNotes()


def camera_notes(path: str | Path) -> CameraNotes:
    """The file's notes (kept while the file is unchanged); empty when it is away or has none."""
    try:
        st = Path(path).stat()
    except OSError:
        return CameraNotes()
    return _notes(str(path), st.st_mtime_ns, st.st_size)
