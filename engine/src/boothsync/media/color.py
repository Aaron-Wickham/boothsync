from __future__ import annotations

import subprocess
from collections.abc import Callable
from pathlib import Path

import numpy as np

from boothsync import paths
from boothsync.project.models import ColorProfile

_SAMPLES = 5
_WIDTH = 160
_SPREAD_MAX = 0.55
_SAT_MAX = 0.12


def _sample_frames(path: Path, duration: float) -> list[np.ndarray]:
    """Decode evenly spaced frames, scaled to 160 px wide, as (h, w, 3) float RGB in [0,1]."""
    frames: list[np.ndarray] = []
    for i in range(_SAMPLES):
        t = max(0.0, duration * (i + 0.5) / _SAMPLES) if duration > 0 else 0.0
        proc = subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
             "-ss", f"{t:.3f}", "-i", str(path), "-frames:v", "1",
             "-vf", f"scale={_WIDTH}:-2", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
            capture_output=True,
        )
        row = _WIDTH * 3
        n = len(proc.stdout) // row
        if proc.returncode != 0 or n == 0:
            continue
        buf = np.frombuffer(proc.stdout[: n * row], dtype=np.uint8)
        frames.append(buf.reshape(n, _WIDTH, 3).astype(np.float64) / 255.0)
    return frames


def detect_color_profile(path: Path, streams: dict) -> tuple[ColorProfile, float]:
    video = next(
        (s for s in streams.get("streams", [])
         if s.get("codec_type") == "video"
         and (s.get("disposition") or {}).get("attached_pic") != 1),
        None,
    )
    if video is None:
        return "standard", 0.0
    trc = video.get("color_transfer")
    if trc == "arib-std-b67":
        return "hdr_hlg", 1.0
    if trc == "smpte2084":
        return "hdr_pq", 1.0

    fmt = streams.get("format") or {}
    duration = float(fmt.get("duration") or video.get("duration") or 0.0)
    frames = _sample_frames(Path(path), duration)
    if not frames:
        return "standard", 0.0
    rgb = np.concatenate([f.reshape(-1, 3) for f in frames])
    luma = rgb @ np.array([0.299, 0.587, 0.114])
    lo, hi = np.percentile(luma, [2, 98])
    spread = float(hi - lo)
    mx, mn = rgb.max(axis=1), rgb.min(axis=1)
    sat = float(np.mean(np.where(mx > 1e-6, (mx - mn) / np.maximum(mx, 1e-6), 0.0)))

    if spread < _SPREAD_MAX and sat < _SAT_MAX:
        margin = min((_SPREAD_MAX - spread) / _SPREAD_MAX, (_SAT_MAX - sat) / _SAT_MAX)
        return "gp_log", 0.55 + 0.3 * float(np.clip(margin, 0.0, 1.0))
    margin = max((spread - _SPREAD_MAX) / _SPREAD_MAX, (sat - _SAT_MAX) / _SAT_MAX)
    return "standard", 0.6 + 0.3 * float(np.clip(margin, 0.0, 1.0))


# --- LUT generation -------------------------------------------------------

_BT2020_TO_709 = np.array(
    [[1.6605, -0.5876, -0.0728],
     [-0.1246, 1.1329, -0.0083],
     [-0.0182, -0.1006, 1.1187]]
)
_HLG_A, _HLG_B, _HLG_C = 0.17883277, 0.28466892, 0.55991073
_HLG_REF_WHITE = 0.2652  # scene-linear value of HLG reference white (signal 0.75)
_PQ_REF_WHITE_NITS = 203.0
_KNEE = 0.8


def _tonemap_to_709(lin2020: np.ndarray) -> np.ndarray:
    """Linear light relative to reference white (1.0) in BT.2020 -> BT.709 signal."""
    lin = np.clip(lin2020 @ _BT2020_TO_709.T, 0.0, None)
    room = 1.0 - _KNEE
    over = np.maximum(lin - _KNEE, 0.0)
    mapped = np.where(lin <= _KNEE, lin, _KNEE + room * over / (room + over))
    mapped = np.clip(mapped, 0.0, 1.0)
    return np.where(
        mapped < 0.018, 4.5 * mapped, 1.099 * np.power(mapped, 0.45) - 0.099
    )


def hlg_to_rec709(rgb: np.ndarray) -> np.ndarray:
    e = np.clip(np.asarray(rgb, dtype=np.float64), 0.0, 1.0)
    scene = np.where(
        e <= 0.5, e * e / 3.0, (np.exp((e - _HLG_C) / _HLG_A) + _HLG_B) / 12.0
    )
    return _tonemap_to_709(scene / _HLG_REF_WHITE)


def pq_to_rec709(rgb: np.ndarray) -> np.ndarray:
    m1, m2 = 2610 / 16384, 2523 / 4096 * 128
    c1, c2, c3 = 3424 / 4096, 2413 / 4096 * 32, 2392 / 4096 * 32
    e = np.clip(np.asarray(rgb, dtype=np.float64), 0.0, 1.0)
    p = np.power(e, 1.0 / m2)
    nits = 10000.0 * np.power(np.maximum(p - c1, 0.0) / (c2 - c3 * p), 1.0 / m1)
    return _tonemap_to_709(nits / _PQ_REF_WHITE_NITS)


def write_cube(path: Path, fn: Callable[[np.ndarray], np.ndarray], size: int = 33) -> None:
    """Write a .cube 3D LUT (red varies fastest) by evaluating fn on an (N, 3) grid."""
    axis = np.linspace(0.0, 1.0, size)
    b, g, r = np.meshgrid(axis, axis, axis, indexing="ij")
    grid = np.stack([r.ravel(), g.ravel(), b.ravel()], axis=1)
    out = np.clip(np.asarray(fn(grid), dtype=np.float64), 0.0, 1.0)
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    body = "\n".join(f"{x:.6f} {y:.6f} {z:.6f}" for x, y, z in out)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(f"LUT_3D_SIZE {size}\n{body}\n")
    tmp.replace(path)


def lut_for(profile: ColorProfile) -> Path | None:
    luts = paths.app_dir() / "luts"
    if profile == "gp_log":
        p = paths.gplog_lut_path()
        return p if p.exists() else None
    fns = {"hdr_hlg": ("hlg_to_rec709.cube", hlg_to_rec709),
           "hdr_pq": ("pq_to_rec709.cube", pq_to_rec709)}
    if profile not in fns:
        return None
    name, fn = fns[profile]
    p = luts / name
    if not p.exists():
        write_cube(p, fn)
    return p
