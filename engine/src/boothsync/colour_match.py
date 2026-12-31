"""Matched camera colour: each camera's white balance and brightness against a reference camera, as a
Lumetri Color (Temperature, Tint, Exposure) Premiere imports (spec 2026-11-18-multicut-crowd-and-colour).

Measured on the previews (or the camera's own files when it has none), after a log or HDR camera is back to normal colour (camera_colour.as_normal), at
moments spread over the music and just before and after it. The room in ordinary light is the best reading:
the same white wall is the same white on every camera, and most sets start or end that way. With enough of
those moments (`room_lit`) they alone decide. In club light each camera sees other coloured lights, and
making the pictures' averages agree turns white walls green (it did, on #014): there the white balance from
the few neutral pixels goes only half way, and only brightness and contrast follow the whole picture
(`refine`). The Lumetri model (linear-light log2 gain per unit) was measured in Premiere Pro 2026.

Version 2 (`fit_moments`) fits white balance, exposure and contrast together at 32 moments of the music, and is
never further from the reference than no match at all. Version 3 also takes a white wall a camera shows as cream
(`_warm_white`). Projects matched by an earlier version keep it until turned on again.
"""
from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import numpy as np

from boothsync.camera_colour import as_normal, is_graded, picture_at, profile_of
from boothsync.edit.models import Shot
from boothsync.export.timeline import Lumetri
from boothsync.looks import s_curve
from boothsync.media.ffmpeg import one_shot, read_args
from boothsync.media.log_curves import shoulder
from boothsync.media.sphere import small_view, view_of
from boothsync.project.models import Camera, Project, Recording, View
from boothsync.sync.service import to_recording

MOMENTS = 16
FIT_MOMENTS = 32  # what version 2 reads: from the music alone, as nothing else is in the video
PIXEL_STEP = 7
MIN_SHARED = 3
FRAME_W = 320
READERS = 6  # frames read at once
# log2 gain per unit, rows R, G, B; columns Temperature, Tint, Exposure
MODEL = np.array([[0.0072, 0.009, 1.0], [-0.001, -0.0037, 1.0], [-0.0096, 0.009, 1.0]])
LIMITS = (60.0, 40.0, 1.5)
SMALL = (2.0, 2.0, 0.05)
CONTRAST_MAX = 0.25
SMALL_CONTRAST = 0.02
REFINE_STOPS = 0.5  # how far the whole-picture reading may move the brightness from the neutral one
EDGE_MOMENTS = 6  # moments read before the music, and as many after it
EDGE_S = 300.0  # and how far out
ROOM_LIT = 0.25  # share of a picture that is close to grey: 0.26 to 0.66 in room light, under 0.15 in club light
WARM_WALL = (12.0, 0.45)  # a warm white: how far from it a wall's own shades are, and the least share of the picture in them
CLUB_WB = 0.5  # how much of the white balance read in club light to trust
_LUMA = np.array([0.2126, 0.7152, 0.0722])

Status = Literal["reference", "matched", "unchanged", "too_little"]


@dataclass(frozen=True)
class Sample:
    t: float  # master time
    chroma: np.ndarray  # log2 linear mean RGB of the neutral pixels
    luma: float  # log2 median linear luma of the same pixels


@dataclass
class Seen:
    """What a camera showed at the moments: its neutral samples, and a thinned-out share of its pixels."""

    samples: list[Sample]
    lit: list[Sample]  # the same, from the bright greys of the moments in ordinary room light
    pixels: dict[float, np.ndarray]  # master time -> (n, 3) picture values
    missed: bool = False  # a frame that should be there couldn't be read


@dataclass(frozen=True)
class CameraMatch:
    camera_id: str
    status: Status
    lumetri: Lumetri | None = None
    sure: bool = True  # False: some frames couldn't be read, so it may come out another way next time


def to_linear(x: np.ndarray) -> np.ndarray:
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def to_display(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def moments(span: tuple[float, float], n: int = MOMENTS) -> list[float]:
    m0, m1 = span
    return [m0 + (m1 - m0) * (i + 0.5) / n for i in range(n)]


def edge_moments(span: tuple[float, float], spans: dict[str, tuple[float, float]]) -> list[float]:
    """Moments just before and after the music, where the cameras ran: often the room in ordinary light."""
    if not spans:
        return []
    m0, m1 = span
    lo = max(min(a for a, _ in spans.values()), m0 - EDGE_S)
    hi = min(max(b for _, b in spans.values()), m1 + EDGE_S)
    return [t for a, b in ((lo, m0), (m1, hi)) if b - a > EDGE_MOMENTS for t in moments((a, b), EDGE_MOMENTS)]


def decode_frame(path: Path, t: float, width: int = FRAME_W, view: View | None = None) -> np.ndarray | None:
    """The frame at `t` s of `path`, `width` px wide, as (h, w, 3) float RGB in [0, 1]. `view`: what an angle of a 360 file shows."""
    proc = one_shot(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", *read_args(path), "-ss", f"{max(0.0, t):.3f}", "-i", str(path),
         "-frames:v", "1", "-vf", ",".join([*small_view(view, width), f"scale={width}:-2"]), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    )
    row = width * 3
    h = len(proc.stdout) // row
    if proc.returncode != 0 or h == 0:
        return None
    return np.frombuffer(proc.stdout[: h * row], dtype=np.uint8).reshape(h, width, 3).astype(np.float64) / 255.0


def frame_stats(frame: np.ndarray) -> tuple[np.ndarray, float] | None:
    """(log2 mean linear RGB, log2 median linear luma), both of the near-neutral mid-tone pixels, or
    None when too few pixels are neutral.

    The luma is the mid-tones' too, never the whole frame's: in a dark room a wide shot is mostly
    black and a close-up mostly lit skin, so their whole-frame medians sit stops apart at the same
    exposure, and the "match" pushed one of them the full 1.5 stops. What is lit reads the same in
    both; the black around it has no say."""
    px = frame.reshape(-1, 3)
    mx, mn = px.max(axis=1), px.min(axis=1)
    sat = (mx - mn) / np.maximum(mx, 1e-6)
    keep = (px.mean(axis=1) > 0.08) & (mx < 0.95) & (sat < 0.35)
    if keep.sum() < max(200, px.shape[0] // 100):
        return None
    lin = to_linear(px[keep])
    luma = float(np.median(lin @ _LUMA))
    return np.log2(lin.mean(axis=0) + 1e-6), float(np.log2(luma + 1e-6))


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


def white_wall(lab: np.ndarray, warm: bool) -> np.ndarray:
    """Which pixels are bright greys (a wall, a shirt): none in club light, where nothing says what white is.
    `warm`: a wall the camera shows as cream counts too."""
    light, chroma = lab[:, 0], np.hypot(lab[:, 1], lab[:, 2])
    seen = light > 20
    greys = (chroma < 25) & (light > 40) & (light < 96)
    if seen.sum() < 200 or greys.sum() < max(200, len(lab) // 12):
        return np.zeros(len(lab), dtype=bool)
    if (chroma[seen] < 12).mean() < ROOM_LIT and not (warm and _warm_white(lab, greys, seen)):
        return np.zeros(len(lab), dtype=bool)
    return greys & (light > np.median(light[greys]))


def room_lit(frame: np.ndarray, warm: bool = False) -> tuple[np.ndarray, float] | None:
    """`frame_stats` of the white wall when the room is in ordinary light; None in club light."""
    px = frame.reshape(-1, 3)
    wall = white_wall(to_lab(px), warm)
    if not wall.any():
        return None
    lin = to_linear(px[wall])
    return np.median(np.log2(lin + 1e-6), axis=0), float(np.median(np.log2(lin @ _LUMA + 1e-6)))


def _recording_at(project: Project, cam: Camera, t: float, spans: dict[str, tuple[float, float]]) -> Recording | None:
    for rec in cam.recordings:
        lo, hi = spans.get(rec.id, (1.0, 0.0))
        if lo <= t <= hi - 0.5 and (rec.proxy_path or rec.files) and rec.id in project.sync:
            return rec
    return None


Frames = Callable[..., np.ndarray | None]  # (file, time in it), and `view` for a 360 one


def look_at(project: Project, cam: Camera, times: list[float], spans: dict[str, tuple[float, float]],
            frames: Frames = decode_frame, warm: bool = False) -> Seen:
    def read(t: float) -> tuple[float, np.ndarray | None] | None:
        rec = _recording_at(project, cam, t, spans)
        if rec is None:
            return None
        at = to_recording(project.sync[rec.id], t)
        there = picture_at(rec, at)
        if there is None and rec.media and rec.media[0].lenses is not None:  # nothing to look at until its preview is made
            return t, None
        path, at, preview = there or (Path(rec.proxy_path or rec.files[0]), at, bool(rec.proxy_path))
        view = view_of(rec)
        f = frames(path, at) if view is None else frames(path, at, view=view)
        return t, None if f is None else as_normal(rec, f, preview)

    seen = Seen([], [], {})
    with ThreadPoolExecutor(READERS) as pool:
        got = [x for x in pool.map(read, times) if x is not None]
    for t, f in got:
        if f is None:
            seen.missed = True
            continue
        seen.pixels[t] = f.reshape(-1, 3)[::PIXEL_STEP]
        st = frame_stats(f)
        if st is not None:
            seen.samples.append(Sample(t, st[0], st[1]))
        lit = room_lit(f, warm)
        if lit is not None:
            seen.lit.append(Sample(t, lit[0], lit[1]))
    return seen


def camera_samples(project: Project, cam: Camera, times: list[float], spans: dict[str, tuple[float, float]],
                   frames: Frames = decode_frame) -> list[Sample]:
    return look_at(project, cam, times, spans, frames).samples


def solve(ref: list[Sample], cam: list[Sample]) -> Lumetri | None:
    """The Lumetri that takes `cam` to `ref`, from the median difference over the moments both have;
    None with fewer than MIN_SHARED. Clamped to LIMITS."""
    by_t = {s.t: s for s in ref}
    diffs = []
    for s in cam:
        r = by_t.get(s.t)
        if r is None:
            continue
        chroma = (r.chroma - r.chroma.mean()) - (s.chroma - s.chroma.mean())
        diffs.append(np.r_[chroma, r.luma - s.luma])
    if len(diffs) < MIN_SHARED:
        return None
    d = np.median(np.array(diffs), axis=0)
    k = MODEL[:, :2] - MODEL[:, :2].mean(axis=0)  # white balance moves the zero-mean chroma only
    (temp, tint), *_ = np.linalg.lstsq(k, d[:3], rcond=None)
    vals = [float(np.clip(v, -lim, lim)) for v, lim in zip((temp, tint, d[3]), LIMITS)]
    return Lumetri(temperature=round(vals[0], 1), tint=round(vals[1], 1), exposure=round(vals[2], 2))


_XYZ = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])


def to_lab(rgb: np.ndarray) -> np.ndarray:
    """Picture values as CIE L*a*b* (D65), where distance is roughly how different two colours look."""
    x = to_linear(rgb) @ _XYZ.T / np.array([0.9505, 1.0, 1.089])
    g = np.where(x > 0.008856, np.cbrt(x), 7.787 * x + 16 / 116)
    return np.stack([116 * g[..., 1] - 16, 500 * (g[..., 0] - g[..., 1]), 200 * (g[..., 1] - g[..., 2])], axis=-1)


def picture_stats(px: np.ndarray) -> np.ndarray:
    """(mean L, a, b, spread of L) of the pixels that aren't black."""
    lab = to_lab(px)
    lab = lab[lab[:, 0] > 8]
    return np.r_[lab.mean(axis=0), lab[:, 0].std()] if len(lab) >= 200 else np.full(4, np.nan)


def refine(ref: Seen, cam: Seen, start: Lumetri | None) -> Lumetri | None:
    """`start` (the neutral pixels' answer in club light) with half its white balance, and its brightness and a
    contrast moved so the cameras' whole pictures are as light and as contrasty over the moments both have.
    Every step away from `start` has a cost: the cameras also see different things. None when nothing can be
    compared."""
    shared = [t for t in cam.pixels if t in ref.pixels]
    if len(shared) < MIN_SHARED:
        return None
    start = start or Lumetri()  # nothing neutral at all: brightness and contrast only
    temp, tint, ev = start.temperature * CLUB_WB, start.tint * CLUB_WB, start.exposure
    half = Lumetri(temperature=round(temp, 1), tint=round(tint, 1), exposure=ev)
    want = picture_stats(np.concatenate([ref.pixels[t] for t in shared]))[[0, 3]]
    px = np.concatenate([cam.pixels[t] for t in shared])
    cost, step = np.array([3.0, 10.0]), np.array([0.05, 0.02])  # in L*a*b* units: a stop 3, the whole contrast 2.5
    prior = np.array([ev, 0.0])
    lo = np.array([max(ev - REFINE_STOPS, -LIMITS[2]), -CONTRAST_MAX])
    hi = np.array([min(ev + REFINE_STOPS, LIMITS[2]), CONTRAST_MAX])

    def off(p: np.ndarray) -> np.ndarray:
        got = picture_stats(apply(px, Lumetri(temperature=temp, tint=tint, exposure=float(p[0]), contrast=float(p[1]))))
        return np.r_[got[[0, 3]] - want, (p - prior) * cost]

    p = prior.copy()
    for _ in range(6):
        r = off(p)
        if not np.isfinite(r).all():
            return half
        jac = np.stack([(off(p + np.eye(2)[j] * step[j]) - r) / step[j] for j in range(2)], axis=1)
        if not np.isfinite(jac).all():
            return half
        p = np.clip(p - np.linalg.lstsq(jac, r, rcond=None)[0], lo, hi)
    return Lumetri(temperature=half.temperature, tint=half.tint, exposure=round(float(p[0]), 2), contrast=round(float(p[1]), 2) + 0.0)


def match_one(ref: Seen, cam: Seen, version: int = 1, light: bool = False) -> Lumetri | None:
    """What takes `cam` to `ref`. `light`: its brightness only, as its colours are done.
    Version 1, for projects matched before `fit_moments`: from the moments in room
    light when there are enough, else from club light."""
    if version >= 2 or light:
        return fit_moments(ref, cam, light)
    return solve(ref.lit, cam.lit) or refine(ref, cam, solve(ref.samples, cam.samples))


_QUANTILES = np.linspace(0.03, 0.97, 25)


def tones(px: np.ndarray) -> np.ndarray:
    """How a picture's values are spread: each channel, how strong its colours are, and its brightness."""
    return np.concatenate([np.quantile(px, _QUANTILES, axis=0).ravel(),
                           1.5 * np.quantile(px.max(axis=1) - px.min(axis=1), _QUANTILES),
                           np.quantile(px @ _LUMA, _QUANTILES)])


# How far each control goes for one step of the fit, and what a step costs beside how far off the pictures are.
_STEP = np.array([20.0, 15.0, 0.5, 0.15])
_STEP_COST = 0.002
_FIT_ROUNDS = 8
_FEW_OFF = 0.03  # a difference larger than this counts by its size, not its square: cameras see different things


def fit_moments(ref: Seen, cam: Seen, light: bool = False) -> Lumetri | None:
    """The one setting that brings `cam`'s pictures closest to `ref`'s over all the moments both have: how their
    values are spread, not where, as the cameras look from different places. A white wall in room light (`solve` on
    `lit`) decides the white balance where there is one. None with fewer than MIN_SHARED moments, and no change
    when nothing brings them closer."""
    shared = [t for t in cam.pixels if t in ref.pixels]
    if len(shared) < MIN_SHARED:
        return None
    wall = None if light else solve(ref.lit, cam.lit)
    held = np.array([wall.temperature, wall.tint]) / _STEP[:2] if wall else np.zeros(2)
    free = np.array([2, 3]) if wall or light else np.arange(4)
    spread = (lambda p: np.quantile(p @ _LUMA, _QUANTILES)) if light else tones
    px = [cam.pixels[t] for t in shared]
    want = [spread(ref.pixels[t]) for t in shared]
    limit = np.array([*LIMITS, CONTRAST_MAX]) / _STEP

    def lumetri(q: np.ndarray) -> Lumetri:
        v = q * _STEP
        return Lumetri(temperature=float(v[0]), tint=float(v[1]), exposure=float(v[2]), contrast=float(v[3]))

    def off(q: np.ndarray) -> np.ndarray:
        lum = lumetri(q)
        return np.concatenate([spread(apply(p, lum)) - w for p, w in zip(px, want)])

    q = np.r_[held, 0.0, 0.0]
    for _ in range(_FIT_ROUNDS):
        r = off(q)
        weight = 1 / np.maximum(np.abs(r), _FEW_OFF)
        jac = np.stack([(off(q + 0.01 * np.eye(4)[j]) - r) / 0.01 for j in free], axis=1)
        cost = _STEP_COST * len(r)
        move = np.linalg.solve(jac.T @ (jac * weight[:, None]) + cost * np.eye(len(free)), -jac.T @ (r * weight) - cost * q[free])
        q[free] = np.clip(q[free] + move, -limit[free], limit[free])
    lum = lumetri(q)
    if np.abs(off(q)).mean() >= np.abs(off(np.zeros(4))).mean():
        return Lumetri()
    return Lumetri(temperature=round(lum.temperature, 1), tint=round(lum.tint, 1), exposure=round(lum.exposure, 2),
                   contrast=round(lum.contrast, 2) + 0.0)


def at_strength(lum: Lumetri, strength: int) -> Lumetri:
    k = strength / 100
    return lum if strength == 100 else Lumetri(temperature=round(lum.temperature * k, 1), tint=round(lum.tint * k, 1),
                                               exposure=round(lum.exposure * k, 2), contrast=round(lum.contrast * k, 2))


def is_small(lum: Lumetri) -> bool:
    return (abs(lum.contrast) < SMALL_CONTRAST and abs(lum.temperature) < SMALL[0] and abs(lum.tint) < SMALL[1] and abs(lum.exposure) < SMALL[2])


def is_standard(cam: Camera) -> bool:
    return all(not r.media or profile_of(r) in ("standard", "graded") for r in cam.recordings)


def default_reference(project: Project, shots: list[Shot]) -> str | None:
    """The camera with the most picture in the edit (standard colour first), else the first camera."""
    time: dict[str, float] = {}
    for s in shots:
        if s.camera_id and "no_footage" not in s.flags:
            time[s.camera_id] = time.get(s.camera_id, 0.0) + (s.end - s.start)
    cams = sorted(project.cameras, key=lambda c: (not is_standard(c), -time.get(c.id, 0.0)))
    return cams[0].id if cams else None


def match_cameras(project: Project, reference_id: str, span: tuple[float, float],
                  spans: dict[str, tuple[float, float]], frames: Frames = decode_frame,
                  version: int = 1) -> list[CameraMatch]:
    edges = edge_moments(span, spans)
    times = sorted(moments(span, FIT_MOMENTS if version >= 2 else MOMENTS) + edges)

    def look(cam: Camera) -> Seen:
        seen = look_at(project, cam, times, spans, frames, warm=version >= 3)
        if version >= 2:  # room light before and after the music says what white is, and nothing else
            seen = Seen(seen.samples, seen.lit, {t: px for t, px in seen.pixels.items() if t not in edges}, seen.missed)
        return seen

    ref_cam = next((c for c in project.cameras if c.id == reference_id), None)
    ref = look(ref_cam) if ref_cam else Seen([], [], {})
    out: list[CameraMatch] = []
    for cam in project.cameras:
        if cam.id == reference_id:
            out.append(CameraMatch(cam.id, "reference"))
            continue
        seen = look(cam)
        lum = match_one(ref, seen, version, is_graded(cam))
        sure = not (ref.missed or seen.missed)
        if lum is None:
            out.append(CameraMatch(cam.id, "too_little", sure=sure))
        elif is_small(lum):
            out.append(CameraMatch(cam.id, "unchanged", sure=sure))
        else:
            out.append(CameraMatch(cam.id, "matched", lum, sure))
    return out


def apply(frame: np.ndarray, lum: Lumetri) -> np.ndarray:
    """`frame` (picture values, 0 to 1) as the match changes it: a gain per channel in linear light, bright
    light rolled off where the gain would push it past white, then the contrast."""
    gain = 2.0 ** (MODEL @ np.array([lum.temperature, lum.tint, lum.exposure]))
    lin = to_linear(np.clip(frame, 0.0, 1.0)) * gain
    lin = np.stack([shoulder(lin[..., c], float(gain[c]), 0.5) if gain[c] > 1 else lin[..., c] for c in range(3)], axis=-1)
    out = to_display(lin)
    return np.clip(s_curve(out, lum.contrast), 0.0, 1.0) if lum.contrast else out


def describe(m: CameraMatch) -> str:
    """The camera's line on the Export panel."""
    if m.status == "reference":
        return "The reference: unchanged"
    if m.status == "too_little":
        return "Not matched: too little picture at the same moments"
    if m.status == "unchanged" or m.lumetri is None:
        return "Already matches"
    lum = m.lumetri
    words = []
    if abs(lum.temperature) >= SMALL[0]:
        words.append(("a little " if abs(lum.temperature) < 10 else "") + ("warmer" if lum.temperature > 0 else "cooler"))
    if abs(lum.tint) >= SMALL[1]:
        words.append(("a little " if abs(lum.tint) < 10 else "") + ("less green" if lum.tint > 0 else "more green"))
    if abs(lum.exposure) >= SMALL[2]:
        words.append(("a little " if abs(lum.exposure) < 0.3 else "") + ("brighter" if lum.exposure > 0 else "darker"))
    if abs(lum.contrast) >= SMALL_CONTRAST:
        words.append("a little more contrast" if lum.contrast > 0 else "a little softer")
    text = ", ".join(words) or "Already matches"
    return text[:1].upper() + text[1:]
