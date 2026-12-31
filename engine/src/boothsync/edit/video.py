"""Footage check: per-recording video analysis of the proxy (analysis/video/<rec_id>.json).

One ffmpeg pipe decodes the proxy at 4 fps, 64x36 grey. Per frame: luma mean `m`, spatial std
`s` (both 0-1), centre-weighted mean abs difference to the previous frame (`motion`) and the
global shift magnitude from FFT phase correlation (`shake`, px per frame at 64 px wide). Each
0.5 s of recording time (proxy time = recording time) averages its frames into one sample;
`usable` says whether the shot is worth cutting to (not black, not blown out, not flat, not
shaking). The thresholds are constants checked against real sets.

Two picture-quality scores per sample, from the same frames at no extra decode: `sharp`, the mean
absolute Laplacian over the spatial std (detail against contrast, so a dim but focused picture is
not marked soft; only comparable within one camera), and `exposure` 0-1 (1 = well exposed: luma
near the middle, few clipped pixels). Analyses saved before them carry None (no opinion).
"""
from __future__ import annotations

import logging
import os
import subprocess
import tempfile
import threading
from collections import deque
from collections.abc import Callable
from pathlib import Path
from typing import Literal

import numpy as np
from pydantic import BaseModel, ValidationError

from boothsync.media.ffmpeg import FFmpegError, lut_filter, run_ffprobe
from boothsync.media.sphere import small_view
from boothsync.project.models import View
from boothsync.project.store import real_numbers_only

log = logging.getLogger(__name__)

SCHEMA_VERSION = 1
RATE = 2.0  # samples per second of recording time
FPS = 4  # frames analysed per second (RATE samples of FPS / RATE frames each)
W, H = 64, 36

BLACK_MEAN, BLACK_STD = 0.06, 0.04
WHITE_MEAN, WHITE_STD = 0.92, 0.05
FLAT_STD = 0.03
SHAKE_MAX = 6.0

ProgressFn = Callable[[float, str], None]


class VideoAnalysis(BaseModel):
    schema_version: Literal[1] = 1
    rec_id: str
    proxy_mtime_ns: int
    picture_ns: int | None = None  # `proxy_mtime_ns` of the preview it was made from, when only colour changed since
    rate: float = RATE
    usable: list[bool]
    motion: list[float]
    shake: list[float]
    sharp: list[float] | None = None  # see the module docstring; None = analysed before the scores existed
    exposure: list[float] | None = None

    @property
    def picture(self) -> int:
        """Which picture this is, for an edit's hash: a preview made again only in other colour is the same one."""
        return self.picture_ns or self.proxy_mtime_ns


def video_path(project_dir: Path, rec_id: str) -> Path:
    return Path(project_dir) / "analysis" / "video" / f"{rec_id}.json"


def save_video(project_dir: Path, va: VideoAnalysis) -> Path:
    """Atomic write (temp file + rename): a failed job leaves no partial file."""
    path = video_path(project_dir, va.rec_id)
    real_numbers_only(va, "the footage check")
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".video.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(va.model_dump_json())
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return path


def load_video(project_dir: Path, rec_id: str, proxy: Path) -> VideoAnalysis | None:
    """The stored analysis, or None when it is missing, unreadable, of another recording, or
    not of this proxy file (the proxy was replaced: its mtime differs)."""
    try:
        va = VideoAnalysis.model_validate_json(video_path(project_dir, rec_id).read_text(encoding="utf-8"))
        mtime = Path(proxy).stat().st_mtime_ns
    except (OSError, ValueError, ValidationError):
        return None
    if va.rec_id != rec_id or va.proxy_mtime_ns != mtime:
        return None
    return va


def _centre_weights() -> np.ndarray:
    y = (np.arange(H) - (H - 1) / 2) / (H / 3)
    x = (np.arange(W) - (W - 1) / 2) / (W / 3)
    w = np.exp(-0.5 * (y[:, None] ** 2 + x[None, :] ** 2))
    return w / w.sum()


_WEIGHTS = _centre_weights()
_WINDOW = np.hanning(H)[:, None] * np.hanning(W)[None, :]


def _shift(prev: np.ndarray, cur: np.ndarray) -> float:
    """Global shift magnitude in px between two frames (FFT phase correlation)."""
    a, b = (prev - prev.mean()) * _WINDOW, (cur - cur.mean()) * _WINDOW
    if a.std() < 1e-4 or b.std() < 1e-4:
        return 0.0  # flat frame: no structure to correlate
    cross = np.fft.fft2(a) * np.conj(np.fft.fft2(b))
    cross /= np.abs(cross) + 1e-9
    corr = np.fft.ifft2(cross).real
    dy, dx = np.unravel_index(int(np.argmax(corr)), corr.shape)
    dy = dy - H if dy > H // 2 else dy
    dx = dx - W if dx > W // 2 else dx
    return float(np.hypot(dx, dy))


def _sharp(f: np.ndarray) -> float:
    """Mean absolute Laplacian over the frame's std: focus, independent of contrast."""
    lap = 4 * f[1:-1, 1:-1] - f[:-2, 1:-1] - f[2:, 1:-1] - f[1:-1, :-2] - f[1:-1, 2:]
    sd = float(f.std())
    return float(np.abs(lap).mean()) / sd if sd > 1e-3 else 0.0


def _exposure(f: np.ndarray) -> float:
    """1 for a well exposed frame; less for one far from mid grey or with clipped shadows / highlights."""
    off = min(abs(float(f.mean()) - 0.45) / 0.4, 1.0)
    clipped = float(((f > 0.97) | (f < 0.02)).mean())
    return float(np.clip(1.0 - 0.5 * off - 1.5 * clipped, 0.0, 1.0))


def _frames(proc: subprocess.Popen):
    size = W * H
    assert proc.stdout is not None
    while True:
        buf = proc.stdout.read(size)
        if len(buf) < size:
            return
        yield np.frombuffer(buf, np.uint8).reshape(H, W).astype(np.float32) / 255.0


def _duration(proxy: Path) -> float:
    try:
        return float(run_ffprobe(proxy)["format"]["duration"])
    except (KeyError, ValueError):
        return 0.0


def analyze_video(proxy: Path, rec_id: str, on_progress: ProgressFn, lut: Path | None = None, view: View | None = None) -> VideoAnalysis:
    """`lut`: the .cube the proxy's picture still needs (camera_colour.preview_lut). `view`: where an angle of a 360 one looks."""
    proxy = Path(proxy)
    mtime = proxy.stat().st_mtime_ns  # taken first: a proxy replaced mid-run then reads stale
    duration = _duration(proxy)
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(proxy), "-an",
           "-vf", ",".join([f"fps={FPS}", *small_view(view, W), f"scale={W}:{H}", *([lut_filter(lut)] if lut else []), "format=gray"]), "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]
    err: deque[str] = deque(maxlen=40)
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def drain() -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            err.append(line.decode(errors="replace").rstrip())

    t = threading.Thread(target=drain, daemon=True)
    t.start()
    per = int(FPS / RATE)
    lum, spread, motion, shake, sharp, expo = [], [], [], [], [], []
    prev: np.ndarray | None = None
    n = 0
    try:
        on_progress(0.0, "Checking footage")
        for f in _frames(proc):
            lum.append(float(f.mean()))
            spread.append(float(f.std()))
            sharp.append(_sharp(f))
            expo.append(_exposure(f))
            if prev is None:
                motion.append(np.nan)
                shake.append(np.nan)
            else:
                motion.append(float((np.abs(f - prev) * _WEIGHTS).sum()))
                shake.append(_shift(prev, f))
            prev = f
            n += 1
            if n % 40 == 0 and duration > 0:
                on_progress(min(0.99, n / FPS / duration), "Checking footage")
        proc.wait()
        if proc.returncode != 0:
            t.join(2)
            raise FFmpegError("\n".join(err) or f"ffmpeg exited with {proc.returncode}")
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        t.join(2)
    if n == 0:
        raise FFmpegError("no video frames decoded")

    usable, mot, shk, shp, exq = [], [], [], [], []
    for i in range(0, n, per):
        sl = slice(i, i + per)
        m, s = float(np.mean(lum[sl])), float(np.mean(spread[sl]))
        mo = float(np.nanmean(motion[sl])) if not np.all(np.isnan(motion[sl])) else 0.0
        sh = float(np.nanmean(shake[sl])) if not np.all(np.isnan(shake[sl])) else 0.0
        ok = (not (m < BLACK_MEAN and s < BLACK_STD) and not (m > WHITE_MEAN and s < WHITE_STD)
              and s >= FLAT_STD and sh < SHAKE_MAX)
        usable.append(bool(ok))
        mot.append(round(mo, 5))
        shk.append(round(sh, 4))
        shp.append(round(float(np.mean(sharp[sl])), 4))
        exq.append(round(float(np.mean(expo[sl])), 4))
    on_progress(1.0, "Footage checked")
    return VideoAnalysis(rec_id=rec_id, proxy_mtime_ns=mtime, usable=usable, motion=mot, shake=shk,
                         sharp=shp, exposure=exq)
