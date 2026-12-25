"""Finding people: per-recording upper-body boxes on the proxy (analysis/people/<rec_id>.json).

On demand only (a camera framed "Follow the DJ"). One ffmpeg pipe decodes the proxy at 4 fps,
640 px wide (the proxy's own aspect), RGBA; Apple Vision's human-rectangles request (upper
body only) finds the people in each frame. Sample i is recording time i / RATE (proxy time =
recording time). Boxes are fractions of the picture: `x` is the box centre across (0 = left
edge), `y` down (0 = top), `w` / `h` its width and height. In the same pass Vision's face-rectangles
and body-pose requests find heads: each box takes the centre of the face inside it (`fx`, `fy`),
else of its body pose's head points (nose, eyes, ears; the neck at worst), so the vertical window
can follow the face rather than the torso. Boxes saved before carry None for those. Vision is
imported lazily, inside `detect`, so the module imports anywhere and tests replace `detect` without it.
"""
from __future__ import annotations

import logging
import os
import subprocess
import tempfile
import threading
from collections import deque
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Literal

import numpy as np
from pydantic import BaseModel, PrivateAttr, ValidationError, model_serializer

from boothsync import aside
from boothsync.edit.dj_track import Pin, Seen, dj_track
from boothsync.media.ffmpeg import FFmpegError, run_ffprobe

log = logging.getLogger(__name__)

RATE = 4.0  # frames (= samples) per second of recording time
POSE_CONF = 0.3  # a body-pose head point at least this sure counts
LAG_S = 0.11  # sample i is taken this long after i / RATE: ffmpeg's fps filter hands over the newest frame (measured)
W = 640  # decode width in px; the height keeps the proxy's aspect

ASIDE_FROM = 1200  # samples (5 minutes): following the DJ through more than this is done beside the engine (aside.run)

ProgressFn = Callable[[float, str], None]

_track_lock = threading.Lock()  # one track worked out at a time: who asks for the same one waits for it


class Box(BaseModel):
    x: float  # centre across the picture, 0-1
    w: float  # width, fraction of the picture width
    h: float  # height, fraction of the picture height
    conf: float
    y: float | None = None  # centre down the picture, 0 = top (None: found before it was kept)
    fx: float | None = None  # the head's centre across (face, else body pose), None = not found
    fy: float | None = None  # ... and down

    @model_serializer(mode="wrap")
    def _no_unfound(self, handler):
        """y / fx / fy left out when not found: the boxes read as they did before they existed."""
        return {k: v for k, v in handler(self).items() if not (k in ("y", "fx", "fy") and v is None)}


def attach_heads(boxes: list[Box], heads: list[tuple[float, float]]) -> list[Box]:
    """Each box with the centre (x, y top-down) of the first head inside it, nearest its top-middle
    first; a head is given to one box only. Pure: `detect` feeds it Vision's faces, then body poses."""
    left = list(heads)
    out = list(boxes)
    for i in sorted(range(len(boxes)), key=lambda i: -boxes[i].w * boxes[i].h):  # the largest (the DJ) chooses first
        b = boxes[i]
        if b.fx is not None:
            continue
        top = (b.y if b.y is not None else 0.5) - b.h / 2
        inside = [hd for hd in left if abs(hd[0] - b.x) <= b.w / 2 + 1e-9
                  and (b.y is None or top - 0.05 <= hd[1] <= b.y + b.h / 2)]
        if inside:
            hd = min(inside, key=lambda hd: abs(hd[0] - b.x) + abs(hd[1] - top))
            left.remove(hd)
            out[i] = b.model_copy(update={"fx": round(hd[0], 4), "fy": round(hd[1], 4)})
    return out


class PeopleAnalysis(BaseModel):
    schema_version: Literal[1] = 1
    rec_id: str
    proxy_mtime_ns: int
    rate: float = RATE
    samples: list[list[Box]]
    _tracks: dict = PrivateAttr(default_factory=dict)
    _file: tuple[Path, Path] | None = PrivateAttr(default=None)  # (the check's file, its proxy) it was read from
    _memo: dict = PrivateAttr(default_factory=dict)  # what others work out from the samples once (footage._dj_there)

    def __eq__(self, other: object) -> bool:
        """The same check, whatever has been worked out from it since."""
        return isinstance(other, PeopleAnalysis) and self.model_dump() == other.model_dump()

    def track(self, role: str = "", pins: Sequence[Pin] = ()) -> list[Seen | None]:
        """The DJ in each sample (`dj_track`), worked out once per role and pins. A long recording's takes a
        good part of a second of solid work: that is done beside the engine, which keeps answering."""
        key = (role, tuple(pins))
        hit = self._tracks.get(key)
        if hit is not None:
            return hit
        with _track_lock:
            hit = self._tracks.get(key)
            if hit is not None:
                return hit
            got = None
            if self._file is not None and len(self.samples) >= ASIDE_FROM:
                got = aside.run(_track_of, *self._file, self.rec_id, len(self.samples), role, key[1])
            if got is None:
                got = dj_track(self.samples, self.rate, role, pins, LAG_S)
            if len(self._tracks) >= 4:  # pins being placed one after the other
                self._tracks.clear()
            self._tracks[key] = got
            return got


def _track_of(path: Path, proxy: Path, rec_id: str, n: int, role: str, pins: Sequence[Pin]) -> list[Seen | None] | None:
    """`track` from the check's own file (run in the helper process). None when the file is no longer the
    check that was asked about."""
    pa = _read_people(path, proxy, rec_id)
    return dj_track(pa.samples, pa.rate, role, pins, LAG_S) if pa is not None and len(pa.samples) == n else None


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
    path = people_path(project_dir, rec_id)
    pa = _read_people(path, Path(proxy), rec_id)
    if pa is not None:
        pa._file = (path, Path(proxy))
    return pa


def _read_people(path: Path, proxy: Path, rec_id: str) -> PeopleAnalysis | None:
    try:
        pa = PeopleAnalysis.model_validate_json(path.read_text(encoding="utf-8"))
        mtime = proxy.stat().st_mtime_ns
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
        faces = Vision.VNDetectFaceRectanglesRequest.alloc().init()
        pose = Vision.VNDetectHumanBodyPoseRequest.alloc().init()
        handler = Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(img, None)
        ok, err = handler.performRequests_error_([req, faces, pose], None)
        if not ok:
            raise RuntimeError(f"Vision failed: {err}")
        out = []
        for r in req.results() or []:
            bb = r.boundingBox()  # normalised, origin bottom-left
            out.append(Box(x=round(bb.origin.x + bb.size.width / 2, 4), w=round(bb.size.width, 4),
                           h=round(bb.size.height, 4), conf=round(float(r.confidence()), 3),
                           y=round(1.0 - (bb.origin.y + bb.size.height / 2), 4)))
        heads = []
        for f in faces.results() or []:
            bb = f.boundingBox()
            heads.append((bb.origin.x + bb.size.width / 2, 1.0 - (bb.origin.y + bb.size.height / 2)))
        names = [getattr(Vision, n, None) for n in (
            "VNHumanBodyPoseObservationJointNameNose", "VNHumanBodyPoseObservationJointNameLeftEye",
            "VNHumanBodyPoseObservationJointNameRightEye", "VNHumanBodyPoseObservationJointNameLeftEar",
            "VNHumanBodyPoseObservationJointNameRightEar", "VNHumanBodyPoseObservationJointNameNeck")]
        poses = []
        for p in pose.results() or []:
            pts = []
            for n in (n for n in names if n is not None):
                try:
                    got = p.recognizedPointForJointName_error_(n, None)
                except Exception:  # noqa: BLE001 - a pose point Vision cannot give is a head not found, never a failed job
                    continue
                pt = got[0] if isinstance(got, tuple) else got
                if pt is not None and float(pt.confidence()) >= POSE_CONF:
                    loc = pt.location()
                    pts.append((float(loc.x), 1.0 - float(loc.y)))
                    if len(pts) >= 3:
                        break
            if pts:
                poses.append((sum(x for x, _ in pts) / len(pts), sum(y for _, y in pts) / len(pts)))
        return attach_heads(attach_heads(out, heads), poses)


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
