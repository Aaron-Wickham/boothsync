"""Finding people: per-recording upper-body boxes on the proxy (analysis/people/<rec_id>.json).

On demand only (a camera framed "Follow the DJ"). One ffmpeg pipe decodes the proxy at 4 fps,
640 px wide (the proxy's own aspect), RGBA; Apple Vision's human-rectangles request (upper
body only) finds the people in each frame. Sample i is recording time i / RATE (proxy time =
recording time). Boxes are fractions of the picture: `x` is the box centre across (0 = left
edge), `w` / `h` its width and height. Vision is imported lazily, inside `detect`, so the module
imports anywhere and tests replace `detect` without it.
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

from setcut.media.ffmpeg import FFmpegError, run_ffprobe

log = logging.getLogger(__name__)

RATE = 4.0  # frames (= samples) per second of recording time
W = 640  # decode width in px; the height keeps the proxy's aspect

ProgressFn = Callable[[float, str], None]


class Box(BaseModel):
    x: float  # centre across the picture, 0-1
    w: float  # width, fraction of the picture width
    h: float  # height, fraction of the picture height
    conf: float


class PeopleAnalysis(BaseModel):
    schema_version: Literal[1] = 1
    rec_id: str
    proxy_mtime_ns: int
    rate: float = RATE
    samples: list[list[Box]]


def people_path(project_dir: Path, rec_id: str) -> Path:
    return Path(project_dir) / "analysis" / "people" / f"{rec_id}.json"


def save_people(project_dir: Path, pa: PeopleAnalysis) -> Path:
    """Atomic write (temp file + rename): a failed job leaves no partial file."""
    path = people_path(project_dir, pa.rec_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".people.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(pa.model_dump_json())
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return path


def load_people(project_dir: Path, rec_id: str, proxy: Path) -> PeopleAnalysis | None:
    """The stored boxes, or None when missing, unreadable, of another recording, or not of this
    proxy file (the proxy was replaced: its mtime differs)."""
    try:
        pa = PeopleAnalysis.model_validate_json(people_path(project_dir, rec_id).read_text(encoding="utf-8"))
        mtime = Path(proxy).stat().st_mtime_ns
    except (OSError, ValueError, ValidationError):
        return None
    if pa.rec_id != rec_id or pa.proxy_mtime_ns != mtime:
        return None
    return pa


# -- Vision -----------------------------------------------------------------------------------
_colour_space = None


def detect(frame_rgba: np.ndarray) -> list[Box]:
    """Upper-body boxes in one H x W x 4 uint8 frame, via Apple Vision (macOS only)."""
    global _colour_space
    import objc
    import Quartz
    import Vision
    from Foundation import NSData

    h, w = frame_rgba.shape[:2]
    buf = np.ascontiguousarray(frame_rgba, dtype=np.uint8).tobytes()
    with objc.autorelease_pool():  # job threads have no pool of their own
        if _colour_space is None:
            _colour_space = Quartz.CGColorSpaceCreateDeviceRGB()
        provider = Quartz.CGDataProviderCreateWithCFData(NSData.dataWithBytes_length_(buf, len(buf)))
        img = Quartz.CGImageCreate(w, h, 8, 32, w * 4, _colour_space, Quartz.kCGImageAlphaNoneSkipLast,
                                   provider, None, False, Quartz.kCGRenderingIntentDefault)
        req = Vision.VNDetectHumanRectanglesRequest.alloc().init()
        req.setUpperBodyOnly_(True)
        handler = Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(img, None)
        ok, err = handler.performRequests_error_([req], None)
        if not ok:
            raise RuntimeError(f"Vision failed: {err}")
        out = []
        for r in req.results() or []:
            bb = r.boundingBox()  # normalised, origin bottom-left
            out.append(Box(x=round(bb.origin.x + bb.size.width / 2, 4), w=round(bb.size.width, 4),
                           h=round(bb.size.height, 4), conf=round(float(r.confidence()), 3)))
        return out


# -- decode -----------------------------------------------------------------------------------
def _size(proxy: Path) -> tuple[int, float]:
    """(decode height for W px wide, duration s) of the proxy's first video stream."""
    info = run_ffprobe(proxy)
    v = next((s for s in info.get("streams", []) if s.get("codec_type") == "video"), None)
    if v is None or not v.get("width") or not v.get("height"):
        raise FFmpegError("no video stream")
    h = max(2, int(round(W * int(v["height"]) / int(v["width"]) / 2)) * 2)
    try:
        duration = float(info["format"]["duration"])
    except (KeyError, ValueError):
        duration = 0.0
    return h, duration


def analyze_people(proxy: Path, rec_id: str, on_progress: ProgressFn) -> PeopleAnalysis:
    proxy = Path(proxy)
    mtime = proxy.stat().st_mtime_ns  # taken first: a proxy replaced mid-run then reads stale
    h, duration = _size(proxy)
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(proxy), "-an",
           "-vf", f"fps={RATE:g},scale={W}:{h}", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]
    err: deque[str] = deque(maxlen=40)
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def drain() -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            err.append(line.decode(errors="replace").rstrip())

    t = threading.Thread(target=drain, daemon=True)
    t.start()
    size = W * h * 4
    samples: list[list[Box]] = []
    try:
        on_progress(0.0, "Finding people")
        assert proc.stdout is not None
        while True:
            buf = proc.stdout.read(size)
            if len(buf) < size:
                break
            samples.append(detect(np.frombuffer(buf, np.uint8).reshape(h, W, 4)))
            if len(samples) % 20 == 0 and duration > 0:
                on_progress(min(0.99, len(samples) / RATE / duration), "Finding people")
        proc.wait()
        if proc.returncode != 0:
            t.join(2)
            raise FFmpegError("\n".join(err) or f"ffmpeg exited with {proc.returncode}")
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        t.join(2)
    if not samples:
        raise FFmpegError("no video frames decoded")
    on_progress(1.0, "People found")
    return PeopleAnalysis(rec_id=rec_id, proxy_mtime_ns=mtime, samples=samples)
