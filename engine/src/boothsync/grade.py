"""How a picture is coloured, as one table. The camera's conversion to normal colour, its match and the look over the
set are worked out together, once, and the app's preview, the held frames, the posters and the MP4 all draw with that
table: 65 points a side, read as tetrahedra everywhere (ffmpeg's lut3d, `media.color.apply_cube`, ui/src/lib/liveColour.ts)."""
from __future__ import annotations

import hashlib
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np

from boothsync.camera_colour import full_range, is_log, preview_lut, profile_of, rec_lut
from boothsync.colour_match import apply as apply_match
from boothsync.export.timeline import Lumetri
from boothsync.looks import apply_look, is_plain
from boothsync.media.color import apply_cube, converter, read_cube, write_cube
from boothsync.project.models import ColourLook, Recording

POINTS = 65
_UNUSED_S = 14 * 86400  # a table file no export has used for this long is thrown away
_guard = threading.Lock()
VERSION = 3  # raised when the maths here changes: files made from it are kept between exports


@dataclass(frozen=True)
class Look:
    """The camera's log / HDR conversion (`lut`, worked out exactly when `profile` says which), its colour match, and
    the look over the whole set."""

    lut: Path | None = None
    lumetri: Lumetri | None = None
    mood: ColourLook | None = None
    profile: str | None = None
    full_range: bool = False

    @property
    def plain(self) -> bool:
        return self.lut is None and self.lumetri is None and is_plain(self.mood)


def key(look: Look) -> str:
    """The same for two looks that draw the same, and new when a colour file changes."""
    lut = (str(look.lut), look.lut.stat().st_mtime_ns) if look.lut is not None else None
    lum = tuple(look.lumetri.model_dump().values()) if look.lumetri is not None else None
    mood = (look.mood.name, look.mood.strength) if not is_plain(look.mood) else None
    return hashlib.sha256(repr((VERSION, lut, lum, mood)).encode()).hexdigest()[:12]


_named: OrderedDict[str, Look] = OrderedDict()


def named(look: Look) -> str:
    """Its key, and the look kept for it: the app asks for a table or a still by that name (`by_name`)."""
    k = key(look)
    with _guard:
        _named[k] = look
        _named.move_to_end(k)
        while len(_named) > 256:
            _named.popitem(last=False)
    return k


def by_name(k: str | None) -> Look | None:
    """The look a key was given for; None when it isn't known (the engine started again) or its colour file changed."""
    with _guard:
        look = _named.get(k) if k else None
    try:
        return look if look is not None and key(look) == k else None
    except OSError:
        return None


def _input(look: Look) -> Callable[[np.ndarray], np.ndarray] | None:
    if look.lut is None:
        return None
    exact = converter(look.profile, look.full_range) if look.profile is not None else None
    if exact is not None:
        return exact
    cube = read_cube(look.lut)
    return lambda v: apply_cube(cube, v)


def values(look: Look, rgb: np.ndarray) -> np.ndarray:
    """(..., 3) picture values as filmed -> as the look draws them."""
    out = np.asarray(rgb, dtype=np.float64)
    fn = _input(look)
    if fn is not None:
        out = np.clip(fn(out), 0.0, 1.0)
    if look.lumetri is not None:
        out = apply_match(out, look.lumetri)
    return np.clip(apply_look(out, look.mood), 0.0, 1.0)


def grid(size: int) -> np.ndarray:
    """(size^3, 3) evenly spaced colours, red varying fastest, as a .cube lists them."""
    x = np.linspace(0.0, 1.0, size)
    b, g, r = np.meshgrid(x, x, x, indexing="ij")
    return np.stack([r.ravel(), g.ravel(), b.ravel()], axis=1)


_tables: OrderedDict[tuple[str, int], np.ndarray] = OrderedDict()
_KEPT = 24


def table(look: Look, size: int = POINTS) -> np.ndarray:
    """The look at `grid(size)`. Shared: not to be written to."""
    k = (key(look), size)
    with _guard:
        if k in _tables:
            _tables.move_to_end(k)
            return _tables[k]
    made = values(look, grid(size)).astype(np.float32)
    with _guard:
        _tables[k] = made
        while len(_tables) > _KEPT:
            _tables.popitem(last=False)
    return made


def packed(look: Look, size: int = POINTS) -> bytes:
    """The table as the app's graphics chip takes it: its size as 4 bytes (little-endian), then RGBA as 16-bit floats."""
    out = np.ones((size ** 3, 4), dtype="<f2")
    out[:, :3] = table(look, size)
    return size.to_bytes(4, "little") + out.tobytes()


def cube_file(look: Look, folder: Path) -> Path:
    """The table as a .cube in `folder`, written once per look. Ones long unused go (7 MB each)."""
    path = folder / f"grade-{key(look)}.cube"
    if path.is_file():
        path.touch()
        return path
    for old in folder.glob("grade-*.cube"):
        try:
            if time.time() - old.stat().st_mtime > _UNUSED_S:
                old.unlink()
        except OSError:
            pass
    write_cube(path, lambda _: table(look), POINTS)
    return path


def look_of(rec: Recording, lumetri: Lumetri | None = None, mood: ColourLook | None = None) -> Look:
    """The look of a recording's own files."""
    has = bool(rec.media)
    return Look(lut=rec_lut(rec) if has else None, lumetri=lumetri, mood=None if is_plain(mood) else mood,
                profile=profile_of(rec) if has else None, full_range=full_range(rec))


def shown_look(rec: Recording, look: Look, original: bool = False) -> Look | None:
    """What the app still has to draw over the recording's preview, or over its own files as the browser plays them
    (which turns HDR and wide colour into normal colour itself). None for nothing."""
    done = look.lut is None or not is_log(profile_of(rec)) if original else preview_lut(rec) is None
    rest = replace(look, lut=None, profile=None) if done else look
    return None if rest.plain else rest
