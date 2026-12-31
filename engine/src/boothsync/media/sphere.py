"""360 footage: a picture that holds the whole room, and the flat view of it an angle shows.

An angle is a camera like any other whose recordings carry a `View`. Its MediaInfo gives the flat size (`flat_size`), so
everything that goes by a camera's shape or pixels works as it does for the others; what decodes its picture puts
`view_filter` first. All the angles of one recording share its preview, which holds the whole sphere.

Yaw turns right, pitch tilts up, roll leans the camera clockwise, in degrees. `fov` is how much the longer side of the
frame takes in, so a vertical clip and a wide one of the same view are as close. The screens draw the same view in
ui/src/lib/sphere.ts: change both together."""
from __future__ import annotations

import hashlib
import math
import subprocess
from pathlib import Path

import numpy as np

from boothsync.media.ffmpeg import one_shot
from boothsync.project.models import Lenses, MediaInfo, Recording, View

PREVIEW_WIDTH = 3840  # of the whole sphere: a 90 degree view has about 1,200 of them
FOV_MIN, FOV_MAX = 30.0, 130.0  # past it a flat picture is mostly stretched corners


def flat_size(sphere: tuple[int, int]) -> tuple[int, int]:
    """The 16:9 picture an angle of a sphere this big is made as: half as wide as the sphere."""
    w = 16 * max(1, round(sphere[0] / 2 / 16))
    return w, 2 * round(w * 9 / 16 / 2)


def fields(view: View, w: float, h: float) -> tuple[float, float]:
    """(across, up) in degrees for a frame of this shape."""
    half = math.tan(math.radians(view.fov) / 2)
    long = max(w, h)
    return tuple(math.degrees(2 * math.atan(half * side / long)) for side in (w, h))


def view_filter(view: View, w: int, h: int, smooth: bool = True) -> str:
    """ffmpeg's filter from the whole sphere to the view, w x h."""
    across, up = fields(view, w, h)
    return (f"v360=input=e:output=flat:w={w}:h={h}:h_fov={across:.4f}:v_fov={up:.4f}:yaw={view.yaw:.4f}:pitch={view.pitch:.4f}"
            f":roll={view.roll:.4f}:rorder=ypr:interp={'cubic' if smooth else 'linear'},setsar=1")


def wide_of(view: View, aspect: float) -> View:
    """A view in a frame of another shape (`aspect`: across / up), as the 16:9 picture it is the middle of (ui/src/lib/aim.ts wideOf)."""
    across, up = (math.tan(math.radians(x) / 2) for x in fields(view, 1000 * aspect, 1000))
    return view if abs(aspect - 16 / 9) < 0.01 else view.model_copy(update={"fov": min(math.degrees(2 * math.atan(max(up * 16 / 9, across))), 175.0)})


def view_name(view: View) -> str:
    """A short name for the view, for a file made of it."""
    return hashlib.sha256(repr((round(view.yaw, 3), round(view.pitch, 3), round(view.roll, 3), round(view.fov, 3))).encode()).hexdigest()[:8]


def look_at(view: View, w: int, h: int, x: float, y: float) -> tuple[float, float]:
    """(longitude, latitude) in degrees of the sphere at x, y (0..1) of the view."""
    half = math.tan(math.radians(view.fov) / 2)
    long = max(w, h)
    px, py, pz = (2 * x - 1) * half * w / long, (1 - 2 * y) * half * h / long, 1.0
    r, p = math.radians(view.roll), math.radians(view.pitch)
    px, py = px * math.cos(r) + py * math.sin(r), py * math.cos(r) - px * math.sin(r)
    py, pz = py * math.cos(p) + pz * math.sin(p), pz * math.cos(p) - py * math.sin(p)
    lon = math.degrees(math.atan2(px, pz)) + view.yaw
    return (lon + 180) % 360 - 180, math.degrees(math.asin(py / math.sqrt(px * px + py * py + pz * pz)))


def where(view: View, w: int, h: int, lon: float, lat: float) -> tuple[float, float] | None:
    """x, y (0..1 inside the frame) of a direction in the view: `look_at` the other way. None for one behind it."""
    a, b = math.radians(lon - view.yaw), math.radians(lat)
    px, py, pz = math.cos(b) * math.sin(a), math.sin(b), math.cos(b) * math.cos(a)
    r, p = math.radians(view.roll), math.radians(view.pitch)
    py, pz = py * math.cos(p) - pz * math.sin(p), pz * math.cos(p) + py * math.sin(p)
    if pz <= 1e-6:
        return None
    px, py = (px * math.cos(r) - py * math.sin(r)) / pz, (py * math.cos(r) + px * math.sin(r)) / pz
    half, long = math.tan(math.radians(view.fov) / 2), max(w, h)
    return (px * long / (half * w) + 1) / 2, (1 - py * long / (half * h)) / 2


def files_of(path: str, lenses: Lenses | None) -> list[Path]:
    """The file, and the one with its other lens's picture when the camera wrote two."""
    return [Path(path), *([Path(path).with_name(lenses.other)] if lenses is not None and lenses.other else [])]


def all_files(rec: Recording) -> list[str]:
    """Every file of the recording, the second lens's too: `files` has the ones that are read by name."""
    second = {m.path: m.lenses for m in rec.media if m.lenses is not None}
    return [str(p) for f in rec.files for p in files_of(f, second.get(f))]


def shaped(m: MediaInfo, frame: tuple[int, int]) -> MediaInfo:
    """A 360 file as a frame of this shape shows it: its view is made in that shape, so nothing is cut off its sides."""
    if m.sphere is None:
        return m
    long, (w, h) = flat_size(m.sphere)[0], frame
    size = (long, 2 * round(long * h / w / 2)) if w >= h else (2 * round(long * w / h / 2), long)
    return m if size == (m.width, m.height) else m.model_copy(update={"width": size[0], "height": size[1]})


def is_sphere(rec: Recording) -> bool:
    return bool(rec.media) and rec.media[0].sphere is not None


def view_of(rec: Recording) -> View | None:
    """Where the recording looks; None for a camera that isn't 360."""
    return (rec.view or View()) if is_sphere(rec) else None


def small_view(view: View | None, width: int) -> list[str]:
    """The filters that go before a reader's own, for a picture it reads about `width` wide: [] for a flat camera."""
    if view is None:
        return []
    w = 16 * max(1, math.ceil(width / 16))
    return [view_filter(view, w, 2 * round(w * 9 / 32), smooth=False)]


# -- telling a 360 file -------------------------------------------------------------------

_W, _H = 256, 128
_SEAM = 1.6  # the left and right edges are neighbours: about as alike as two columns side by side
_POLE = 0.35  # the top and bottom rows are one point each, so they hardly change along the way


def wraps(frame: np.ndarray) -> bool | None:
    """Whether a small 2:1 grey picture (0..255) is a whole sphere; None when it is too dark or plain to tell."""
    f = frame.astype(np.float64)
    spread = float(f.std())
    if spread < 6:
        return None
    # the middle row's: the edge of something standing right there breaks some of the rows, not most of them
    seam = float(np.median(np.abs(f[:, 0] - f[:, -1])))
    beside = float(np.median(np.abs(np.diff(f, axis=1)).mean(axis=0)))
    poles = max(float(f[0].std()), float(f[-1].std()))
    return seam <= _SEAM * max(beside, 1.5) and poles <= _POLE * spread


def tagged(video: dict) -> bool:
    """Whether the file says it holds a whole sphere."""
    return any(d.get("side_data_type") == "Spherical Mapping" and str(d.get("projection") or "").startswith("equirectangular")
               for d in video.get("side_data_list") or [])


def looks_like_sphere(path: Path, video: dict, width: int, height: int, seconds: float) -> bool:
    """A tagged 360 file, or a 2:1 one whose picture goes all the way round. Phones film flat 2:1 pictures too."""
    if height <= 0 or abs(width / height - 2) > 0.01:
        return False
    if tagged(video):
        return True
    said = []
    for part in (0.15, 0.4, 0.65, 0.9):
        try:
            got = one_shot(["ffmpeg", "-hide_banner", "-nostdin", "-v", "error", "-ss", f"{seconds * part:.2f}", "-i", str(path), "-an", "-frames:v", "1",
                            "-vf", f"scale={_W}:{_H}:flags=area,format=gray", "-f", "rawvideo", "-"])
        except (OSError, subprocess.SubprocessError):
            continue
        if len(got.stdout) == _W * _H:
            answer = wraps(np.frombuffer(got.stdout, np.uint8).reshape(_H, _W))
            if answer is not None:
                said.append(answer)
    return bool(said) and sum(said) * 2 > len(said)


def can_be_sphere(m: MediaInfo) -> bool:
    """Whether the picture has the shape of a whole sphere: twice as wide as it is high."""
    return m.sphere is not None or m.height > 0 and abs(m.width / m.height - 2) <= 0.01


def as_sphere(m: MediaInfo) -> MediaInfo:
    """The same file, taken as 360."""
    if m.sphere is not None:
        return m
    w, h = flat_size((m.width, m.height))
    return m.model_copy(update={"sphere": (m.width, m.height), "width": w, "height": h, "aspect_label": "16:9"})


def as_flat(m: MediaInfo) -> MediaInfo:
    """The same file, taken as an ordinary camera's."""
    if m.sphere is None or m.lenses is not None:  # two lenses' pictures are no ordinary one
        return m
    return m.model_copy(update={"sphere": None, "width": m.sphere[0], "height": m.sphere[1], "aspect_label": "2:1"})
