"""What each camera saw at the same moments of a set, for Auto grade (boothsync.auto_grade).

A moment is a few hundred pixels as filmed, with those of the nearest faces and of grey walls in ordinary room light. Black, blown-out
and strobing moments are left out. Reading them takes seconds, so they are kept in the project (`analysis/colour`), one
file per camera, for as long as its files, its sync and how it was filmed stay the same."""
from __future__ import annotations

import hashlib
import logging
import os
import threading
import zipfile
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np

from boothsync.auto_grade import Moment
from boothsync.camera_colour import picture_at
from boothsync.colour_match import ROOM_LIT, edge_moments, moments, to_lab
from boothsync.grade import Look, converted, key, look_of, shown_look, values
from boothsync.media.ffmpeg import one_shot, read_args
from boothsync.project.models import Camera, Project
from boothsync.sync.service import to_recording

log = logging.getLogger(__name__)

VERSION = 3  # raised when what is kept changes
WIDTH, FRAMES = 480, 4  # a few frames of each moment: a strobe shows as a jump between them
MOMENTS = 32
FEWEST, CLEAR_S = 10, 3.0  # moments in a stretch of light, and how far they stay from its ends
TOGETHER, TOGETHER_S = 8, 20.0  # moments two cameras share at least, when they filmed together this long
EVERY = 97  # one pixel in this many is kept
BLACK, BLOWN, STROBE = 0.06, 0.35, 1.35
NEAR = 0.4  # a face this much the size of the largest one is as near the camera: the others are the crowd behind
WARM_WALL = (12.0, 0.45)  # a warm white: how far from it a wall's own shades are, and the least share of the picture in them
_LUMA = np.array([0.2126, 0.7152, 0.0722])
_guard = threading.Lock()

Faces = Callable[[np.ndarray], list[tuple[float, float, float, float]]]


@dataclass(frozen=True)
class At:
    """Where one moment is read."""

    t: float  # master time
    path: Path
    at: float  # time in the file
    look: Look  # how a picture read from it becomes normal colour
    rec: str = ""  # the recording it is from


def read_frames(path: Path, t: float) -> np.ndarray | None:
    """FRAMES pictures from `t` on, as (n, h, WIDTH, 3) values from 0 to 1."""
    p = one_shot(["ffmpeg", "-v", "error", "-nostdin", *read_args(path), "-ss", f"{max(0.0, t):.3f}", "-i", str(path), "-frames:v", str(FRAMES),
                        "-vf", f"scale={WIDTH}:-2,format=rgb24", "-f", "image2pipe", "-c:v", "ppm", "-"])
    if p.returncode != 0:
        return None
    out, data = [], p.stdout
    while data.startswith(b"P6"):
        _, size, _, rest = data.split(b"\n", 3)
        w, h = map(int, size.split())
        if len(rest) < w * h * 3:
            break
        out.append(np.frombuffer(rest[: w * h * 3], dtype=np.uint8).reshape(h, w, 3))
        data = rest[w * h * 3:]
    return np.stack(out).astype(np.float64) / 255 if out else None


_first = threading.Lock()
_ready = False


def find_faces(rgb: np.ndarray) -> list[tuple[float, float, float, float]]:
    """(left, top, width, height) of each face, as shares of the picture. None found where Apple Vision isn't there."""
    global _ready
    with _first:  # PyObjC looks each name up on its first use, and two threads doing that at once fail (KeyError)
        if not _ready:
            _faces_in(np.zeros((64, 64, 3)))
            _ready = True
    return _faces_in(rgb)


def _faces_in(rgb: np.ndarray) -> list[tuple[float, float, float, float]]:
    try:
        import objc
        import Quartz
        import Vision
        from Foundation import NSData
    except ImportError:
        return []
    h, w = rgb.shape[:2]
    buf = np.dstack([np.clip(rgb * 255, 0, 255), np.full((h, w), 255.0)]).astype(np.uint8).tobytes()
    with objc.autorelease_pool():
        provider = Quartz.CGDataProviderCreateWithCFData(NSData.dataWithBytes_length_(buf, len(buf)))
        img = Quartz.CGImageCreate(w, h, 8, 32, w * 4, Quartz.CGColorSpaceCreateDeviceRGB(), Quartz.kCGImageAlphaNoneSkipLast,
                                   provider, None, False, Quartz.kCGRenderingIntentDefault)
        req = Vision.VNDetectFaceRectanglesRequest.alloc().init()
        ok, err = Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(img, None).performRequests_error_([req], None)
        if not ok:
            log.warning("no faces: %s", err)
            return []
        boxes = [f.boundingBox() for f in req.results() or [] if f.confidence() > 0.5]
        return [(b.origin.x, 1 - b.origin.y - b.size.height, b.size.width, b.size.height) for b in boxes]


def _some(px: np.ndarray, n: int) -> np.ndarray:
    return px[np.linspace(0, len(px) - 1, min(len(px), n)).astype(int)] if len(px) else px


def _warm_white(lab: np.ndarray, greys: np.ndarray, seen: np.ndarray) -> bool:
    """Most of the lit picture is one warm near-white: a white wall in ordinary light, as a camera set too warm shows it.
    (#014: 0.56 to 0.62 of the Pocket 3's picture, #013: 0.74 to 0.91; none of any camera's in club light.)"""
    light, tint = lab[:, 0], lab[:, 1:]
    bright = greys & (light > np.median(light[greys]))
    if not bright.any():
        return False
    a, b = np.median(tint[bright], axis=0)
    if b <= 0 or abs(a) > b / 2:  # pale pink, green or blue: a club light, not white
        return False
    shade = np.clip(light / np.median(light[bright]), 0, 1)[:, None]  # in the shade a colour is weaker too
    far, share = WARM_WALL
    return bool((np.hypot(*(tint - shade * [a, b])[seen].T) < far).mean() >= share)


def grey_walls(raw: np.ndarray, normal: np.ndarray) -> np.ndarray:
    """The pixels of bright greys (a wall, a shirt) when the room is in ordinary light, none in club light."""
    lab = to_lab(normal)
    light, chroma = lab[:, 0], np.hypot(lab[:, 1], lab[:, 2])
    seen = light > 20
    greys = (chroma < 25) & (light > 40) & (light < 96)
    if seen.sum() < 200 or greys.sum() < max(200, len(raw) // 12):
        return raw[:0]
    if (chroma[seen] < 12).mean() < ROOM_LIT and not _warm_white(lab, greys, seen):
        return raw[:0]
    return raw[greys & (light > np.median(light[greys]))]


def seen_in(frames: np.ndarray, look: Look, faces: Faces = find_faces) -> Moment | None:
    """The moment in these frames; None when it says nothing about the camera: too dark, blown out or strobing."""
    first = frames[0]
    raw = first.reshape(-1, 3)
    normal = values(look, raw)
    luma = normal @ _LUMA
    then = values(look, frames[-1].reshape(-1, 3)) @ _LUMA
    if np.percentile(luma, 95) < BLACK or (normal.max(axis=1) >= 0.985).mean() > BLOWN:
        return None
    if max(luma.mean(), then.mean()) > STROBE * max(min(luma.mean(), then.mean()), 0.02):
        return None
    h, w = first.shape[:2]
    skin = []
    found = faces(normal.reshape(h, w, 3))
    near = max((fw * fh for _, _, fw, fh in found), default=0.0) * NEAR
    for x, y, fw, fh in found:  # the cheeks and nose: no hair, hat or background
        if fw * fh < near:  # someone in the dark at the back is meant to be dark
            continue
        rows, cols = slice(max(int((y + 0.35 * fh) * h), 0), int((y + 0.8 * fh) * h)), slice(max(int((x + 0.25 * fw) * w), 0), int((x + 0.75 * fw) * w))
        px = first[rows, cols].reshape(-1, 3)
        if len(px) >= 6:
            skin.append(_some(px, 40))
    return Moment(raw[::EVERY].copy(), np.concatenate(skin) if skin else raw[:0], _some(grey_walls(raw, normal), 200))


def places(project: Project, cam: Camera, times: list[float], spans: dict[str, tuple[float, float]]) -> list[At]:
    """Where the camera's picture is at each of the times it filmed."""
    out = []
    for t in times:
        for rec in cam.recordings:
            lo, hi = spans.get(rec.id, (1.0, 0.0))
            if not (lo <= t <= hi - 0.5 and rec.id in project.sync and rec.media):
                continue
            got = picture_at(rec, to_recording(project.sync[rec.id], t))
            if got is not None:
                path, at, preview = got
                own = converted(look_of(rec))
                out.append(At(t, path, at, (shown_look(rec, own) or Look(was=own.profile)) if preview else own, rec.id))
                break
    return out


def _name(at: list[At]) -> str:
    said = [(round(a.t, 3), str(a.path), a.path.stat().st_mtime_ns, round(a.at, 3), key(a.look), a.look.was) for a in at]
    return hashlib.sha256(repr((VERSION, WIDTH, EVERY, said)).encode()).hexdigest()[:16]


def _load(path: Path) -> dict[float, Moment] | None:
    try:
        with np.load(path, allow_pickle=False) as z:
            ends = z["ends"]
            starts = np.vstack([np.zeros((1, 3), dtype=int), ends[:-1]]) if len(ends) else ends
            parts = [z[k].astype(np.float64) for k in ("raw", "face", "wall")]
            return {float(t): Moment(*(p[a:b] for p, a, b in zip(parts, lo, hi, strict=True))) for t, lo, hi in zip(z["times"], starts, ends, strict=True)}
    except (OSError, ValueError, KeyError, EOFError, zipfile.BadZipFile):
        return None


def kept(folder: Path, camera_id: str, lights: bool) -> dict[float, Moment]:
    """The camera's moments as they were last read (of each stretch of light, where there are `lights`), without reading
    any; {} before Auto grade has looked. They are as filmed, so what is done to the colour since doesn't matter."""
    where = folder / "analysis" / "colour"
    for kind in ("light-", "") if lights else ("", "light-"):
        for path in where.glob(f"{kind}{camera_id}-*.npz"):
            if seen := _load(path):
                return seen
    return {}


def _keep(path: Path, seen: dict[float, Moment]) -> None:
    tmp = path.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp.npz")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        ms = list(seen.values())
        columns = {k: np.concatenate([getattr(m, k) for m in ms] or [np.zeros((0, 3))]).astype(np.float32) for k in ("raw", "face", "wall")}
        ends = np.cumsum([[len(m.raw), len(m.face), len(m.wall)] for m in ms], axis=0) if ms else np.zeros((0, 3), dtype=int)
        np.savez(tmp, times=np.array(list(seen)), ends=ends, **columns)
        tmp.replace(path)
    except OSError as exc:  # no room, or the drive is read-only: read again next time
        log.warning("color samples not kept: %s", exc)
        tmp.unlink(missing_ok=True)


@dataclass
class Sampled:
    look: Look
    moments: dict[float, Moment]


def _one_look(at: list[At], seen: dict[float, Moment]) -> Sampled:
    """A camera's clips filmed in different ways are judged as normal pictures."""
    looks = {key(a.look) + str(a.look.was): a.look for a in at if a.t in seen}
    if len(looks) <= 1:
        return Sampled(next(iter(looks.values()), Look()), seen)
    by = {a.t: a.look for a in at}
    return Sampled(Look(), {t: replace(m, raw=values(by[t], m.raw), face=values(by[t], m.face), wall=values(by[t], m.wall)) for t, m in seen.items()})


def together(project: Project, times: list[float], span: tuple[float, float], spans: dict[str, tuple[float, float]]) -> list[float]:
    """More moments for two cameras that filmed together for only a part of the music, so that part can be judged."""
    out: list[float] = []
    cams = [[(max(lo, span[0]), min(hi - 0.5, span[1])) for lo, hi in (spans.get(r.id, (1.0, 0.0)) for r in c.recordings)] for c in project.cameras]
    for i, one in enumerate(cams):
        for other in cams[i + 1:]:
            both = sorted((max(a, c), min(b, d)) for a, b in one for c, d in other if min(b, d) > max(a, c))
            long = sum(b - a for a, b in both)
            if long < TOGETHER_S or sum(any(a <= t <= b for a, b in both) for t in times) >= TOGETHER:
                continue
            for k in range(TOGETHER):
                at = (k + 0.5) / TOGETHER * long
                for a, b in both:
                    if at <= b - a:
                        out.append(a + at)
                        break
                    at -= b - a
    return out


def sample(project: Project, folder: Path, span: tuple[float, float], spans: dict[str, tuple[float, float]],
           faces: Faces = find_faces) -> dict[str, Sampled]:
    """{camera id: what it saw}, at moments of the music (`span`). Those before and after it only say what white is."""
    edges = set(edge_moments(span, spans))
    times = sorted({*(even := moments(span, MOMENTS)), *together(project, even, span, spans), *edges})
    return _read(project, folder, times, edges, spans, faces, "")


def sample_stretches(project: Project, folder: Path, stretches: list[tuple[float, float]], spans: dict[str, tuple[float, float]],
                     faces: Faces = find_faces) -> list[dict[str, Sampled]]:
    """`sample` for each stretch of light by itself: a long one gets more moments, a short one enough to judge by."""
    whole = sum(b - a for a, b in stretches)
    each = []
    for a, b in stretches:
        inside = (a + min(CLEAR_S, (b - a) / 8), b - min(CLEAR_S, (b - a) / 8))
        even = moments(inside, round(min(max(MOMENTS * (b - a) / whole, FEWEST), MOMENTS)))
        each.append({*even, *together(project, even, inside, spans)})
    seen = _read(project, folder, sorted(set().union(*each)), set(), spans, faces, "light-")
    return [{cam: Sampled(got.look, {t: m for t, m in got.moments.items() if t in times}) for cam, got in seen.items()} for times in each]


def _read(project: Project, folder: Path, times: list[float], edges: set[float], spans: dict[str, tuple[float, float]], faces: Faces,
          kind: str) -> dict[str, Sampled]:
    out: dict[str, Sampled] = {}
    with _guard:  # two askers at once: read once
        for cam in project.cameras:
            at = places(project, cam, times, spans)
            path = folder / "analysis" / "colour" / f"{kind}{cam.id}-{_name(at)}.npz"
            seen = _load(path)
            if seen is None:
                def one(a: At) -> tuple[bool, Moment | None]:
                    frames = read_frames(a.path, a.at)
                    return frames is not None, seen_in(frames, a.look, faces) if frames is not None else None

                with ThreadPoolExecutor(6) as pool:
                    got = list(pool.map(one, at))
                seen = {a.t: m for a, (_, m) in zip(at, got, strict=True) if m is not None}
                if all(ok for ok, _ in got):  # a drive that dropped out is no reason to remember seeing nothing
                    for old in path.parent.glob(f"{kind}{cam.id}-*.npz"):
                        old.unlink(missing_ok=True)
                    _keep(path, seen)
            none = np.zeros((0, 3))
            judged = {t: Moment(none, none, m.wall) if t in edges else m for t, m in seen.items() if t not in edges or len(m.wall)}
            out[cam.id] = _one_look(at, judged)
    return out
