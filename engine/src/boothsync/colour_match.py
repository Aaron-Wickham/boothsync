"""Matched camera colour: each camera's white balance and brightness against a reference camera, as a
Lumetri Color (Temperature, Tint, Exposure) Premiere imports (spec 2026-11-18-multicut-crowd-and-colour).

Measured on the proxies (already Rec.709) at moments spread over the music, using only near-neutral
mid-tone pixels. The Lumetri model (linear-light log2 gain per unit) was measured in Premiere Pro 2026.
"""
from __future__ import annotations

import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import numpy as np

from boothsync.edit.models import Shot
from boothsync.export.timeline import Lumetri
from boothsync.project.models import Camera, Project, Recording
from boothsync.sync.service import to_recording

MOMENTS = 16
MIN_SHARED = 3
FRAME_W = 320
# log2 gain per unit, rows R, G, B; columns Temperature, Tint, Exposure
MODEL = np.array([[0.0072, 0.009, 1.0], [-0.001, -0.0037, 1.0], [-0.0096, 0.009, 1.0]])
LIMITS = (60.0, 40.0, 1.5)
SMALL = (2.0, 2.0, 0.05)
_LUMA = np.array([0.2126, 0.7152, 0.0722])

Status = Literal["reference", "matched", "unchanged", "log", "too_little"]


@dataclass(frozen=True)
class Sample:
    t: float  # master time
    chroma: np.ndarray  # log2 linear mean RGB of the neutral pixels
    luma: float  # log2 median linear luma of the same pixels


@dataclass(frozen=True)
class CameraMatch:
    camera_id: str
    status: Status
    lumetri: Lumetri | None = None


def to_linear(x: np.ndarray) -> np.ndarray:
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def to_display(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def moments(span: tuple[float, float], n: int = MOMENTS) -> list[float]:
    m0, m1 = span
    return [m0 + (m1 - m0) * (i + 0.5) / n for i in range(n)]


def decode_frame(path: Path, t: float, width: int = FRAME_W) -> np.ndarray | None:
    """The frame at `t` s of `path`, `width` px wide, as (h, w, 3) float RGB in [0, 1]."""
    proc = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-ss", f"{max(0.0, t):.3f}", "-i", str(path),
         "-frames:v", "1", "-vf", f"scale={width}:-2", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True,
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


def _recording_at(project: Project, cam: Camera, t: float, spans: dict[str, tuple[float, float]]) -> Recording | None:
    for rec in cam.recordings:
        lo, hi = spans.get(rec.id, (1.0, 0.0))
        if lo <= t <= hi - 0.5 and rec.proxy_path and rec.id in project.sync:
            return rec
    return None


Frames = Callable[[Path, float], np.ndarray | None]


def camera_samples(project: Project, cam: Camera, times: list[float], spans: dict[str, tuple[float, float]],
                   frames: Frames = decode_frame) -> list[Sample]:
    out: list[Sample] = []
    for t in times:
        rec = _recording_at(project, cam, t, spans)
        if rec is None:
            continue
        f = frames(Path(rec.proxy_path or ""), to_recording(project.sync[rec.id], t))
        st = frame_stats(f) if f is not None else None
        if st is not None:
            out.append(Sample(t, st[0], st[1]))
    return out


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


def is_small(lum: Lumetri) -> bool:
    return (abs(lum.temperature) < SMALL[0] and abs(lum.tint) < SMALL[1] and abs(lum.exposure) < SMALL[2])


def is_standard(cam: Camera) -> bool:
    return all((r.color_override or (r.media[0].color_profile if r.media else "standard")) == "standard"
               for r in cam.recordings)


def default_reference(project: Project, shots: list[Shot]) -> str | None:
    """The camera with the most picture in the edit (standard colour first), else the first camera."""
    time: dict[str, float] = {}
    for s in shots:
        if s.camera_id and "no_footage" not in s.flags:
            time[s.camera_id] = time.get(s.camera_id, 0.0) + (s.end - s.start)
    cams = sorted(project.cameras, key=lambda c: (not is_standard(c), -time.get(c.id, 0.0)))
    return cams[0].id if cams else None


def match_cameras(project: Project, reference_id: str, span: tuple[float, float],
                  spans: dict[str, tuple[float, float]], frames: Frames = decode_frame) -> list[CameraMatch]:
    times = moments(span)
    ref_cam = next((c for c in project.cameras if c.id == reference_id), None)
    ref = camera_samples(project, ref_cam, times, spans, frames) if ref_cam else []
    out: list[CameraMatch] = []
    for cam in project.cameras:
        if cam.id == reference_id:
            out.append(CameraMatch(cam.id, "reference"))
        elif not is_standard(cam):
            out.append(CameraMatch(cam.id, "log"))
        else:
            lum = solve(ref, camera_samples(project, cam, times, spans, frames))
            if lum is None:
                out.append(CameraMatch(cam.id, "too_little"))
            elif is_small(lum):
                out.append(CameraMatch(cam.id, "unchanged"))
            else:
                out.append(CameraMatch(cam.id, "matched", lum))
    return out


def apply(frame: np.ndarray, lum: Lumetri) -> np.ndarray:
    """`frame` (display RGB in [0, 1]) as the Lumetri model changes it, for the Compare view."""
    gain = 2.0 ** (MODEL @ np.array([lum.temperature, lum.tint, lum.exposure]))
    return to_display(to_linear(frame) * gain)


def describe(m: CameraMatch) -> str:
    """The camera's line on the Export panel."""
    if m.status == "reference":
        return "The reference: unchanged"
    if m.status == "log":
        return "Not matched: set its LUT in Premiere first"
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
    text = ", ".join(words)
    return text[:1].upper() + text[1:]
