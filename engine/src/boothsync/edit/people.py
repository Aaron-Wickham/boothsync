"""Finding people: per-recording upper-body boxes on the proxy (analysis/people/<rec_id>.json).

On demand only (a camera framed "Follow the DJ"). One ffmpeg pipe decodes the proxy at 4 fps,
640 px wide (the proxy's own aspect), RGBA; Apple Vision's human-rectangles request (upper
body only) finds the people in each frame. Sample i is recording time i / RATE (proxy time =
recording time). Boxes are fractions of the picture: `x` is the box centre across (0 = left
edge), `y` down (0 = top), `w` / `h` its width and height. In the same pass Vision's face-rectangles
and body-pose requests find heads: each box takes the centre of the face inside it (`fx`, `fy`),
else of its body pose's head points (nose, eyes, ears; the neck at worst), so the vertical window
can follow the face rather than the torso. Boxes saved before carry None for those. The body poses are
kept too (`poses`): they often find someone bent over or turned away whom the rectangles miss, and their
head and shoulders tell whose head is whose. Vision is imported lazily, inside `detect`, so the module
imports anywhere and tests replace `detect` without it.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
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

from boothsync import aside, kept
from boothsync.edit.dj_track import TRACK_VERSION, Pin, Seen, dj_gaps, dj_track
from boothsync.media.ffmpeg import FFmpegError, lut_filter, run_ffprobe
from boothsync.media.sphere import small_view
from boothsync.project.models import View
from boothsync.project.store import real_numbers_only

log = logging.getLogger(__name__)

RATE = 4.0  # frames (= samples) per second of recording time
POSE_CONF = 0.3  # a body-pose head point at least this sure counts
BODY_CONF = 0.1  # ... and one at least this sure for `poses`, where who it can be is checked against the samples around it
NECK_CONF = 0.3  # without both shoulders, the neck has to be this sure to tell how big someone is
NECK_MAX = 0.15  # picture widths from head to neck: more is a pose gone wrong
LAG_S = 0.11  # sample i is taken this long after i / RATE: ffmpeg's fps filter hands over the newest frame (measured)
TRACE_RATE = 16  # frames a second a gap is traced at: a multiple of RATE
TRACE_W = 960  # ... and how wide
TRACE_SURE = 0.2  # a trace less sure than this has lost them ...
TRACE_AGREE = 0.25  # ... and so have two, on from before the gap and back from after it, this many box widths apart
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


class Found(list):
    """The boxes of one frame, with the people its body poses found (`poses`)."""

    poses: list[Box]


def pose_box(head: list[tuple[float, float, float]], neck: tuple[float, float, float] | None,
             shoulders: list[tuple[float, float, float]], aspect: float) -> Box | None:
    """The upper-body box of a body pose, from its (across, down, sure) points: around the head (nose, eyes, ears),
    as big as the shoulders are wide or, side on, as the neck is long. `aspect`: the picture's width / height.
    None when the points don't tell where the head is or how big they are."""
    head = [p for p in head if p[2] >= BODY_CONF]
    if not head:
        return None
    sure = sum(p[2] for p in head)
    x, y = (sum(p[k] * p[2] for p in head) / sure for k in (0, 1))
    size = 0.0
    if len(shoulders) == 2 and min(p[2] for p in shoulders) >= BODY_CONF:
        (ax, ay, _), (bx, by, _) = shoulders
        size = math.hypot(ax - bx, (ay - by) / aspect)
    if neck is not None and neck[2] >= (BODY_CONF if size else NECK_CONF):
        long = math.hypot(neck[0] - x, (neck[1] - y) / aspect)
        if long <= NECK_MAX:
            size = max(size, 1.7 * long)
    if size <= 0:
        return None
    w, h = 1.4 * size, 2.4 * size * aspect  # as the rectangles are around people standing upright
    low = min(1.0, y + 0.78 * h)
    h = max(low - (y - 0.22 * h), 0.0)
    return Box(x=round(x, 4), w=round(w, 4), h=round(h, 4), conf=round(min(1.0, max(p[2] for p in head)), 3),
               y=round(low - h / 2, 4), fx=round(x, 4), fy=round(y, 4))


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
    poses: list[list[Box]] | None = None  # the people each sample's body poses found (None: found before they were kept)
    traced: bool = False  # the gaps were traced (`trace_gaps`); what that found is among the poses
    _tracks: dict = PrivateAttr(default_factory=dict)
    _file: tuple[Path, Path] | None = PrivateAttr(default=None)  # (the check's file, its proxy) it was read from
    _mark: tuple | None = PrivateAttr(default=None)  # the check's file as it was read (kept.file_mark)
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
            # only this very check's file: its boxes are what the path is worked out from
            disk = (TRACK_VERSION, LAG_S, self.rate, len(self.samples), self._mark, key) if self._mark is not None else None
            if disk is not None:
                got = _kept_track(disk, len(self.samples))
                if got is not None:
                    self._tracks[key] = got
                    return got
            if self._file is not None and len(self.samples) >= ASIDE_FROM:
                got = aside.run(_track_of, *self._file, self.rec_id, len(self.samples), role, key[1])
            if got is None:
                got = dj_track(self.samples, self.rate, role, pins, LAG_S, self.poses)
            if len(self._tracks) >= 4:  # pins being placed one after the other
                self._tracks.clear()
            self._tracks[key] = got
            if disk is not None:
                kept.save_json("dj-track", disk, got)
            return got


def _kept_track(disk: tuple, n: int) -> list[Seen | None] | None:
    was = kept.load_json("dj-track", disk)
    try:
        return [None if s is None else Seen(*s) for s in was] if was is not None and len(was) == n else None
    except TypeError:
        return None


def _track_of(path: Path, proxy: Path, rec_id: str, n: int, role: str, pins: Sequence[Pin]) -> list[Seen | None] | None:
    """`track` from the check's own file (run in the helper process). None when the file is no longer the
    check that was asked about."""
    pa = _read_people(path, proxy, rec_id)
    return dj_track(pa.samples, pa.rate, role, pins, LAG_S, pa.poses) if pa is not None and len(pa.samples) == n else None


def people_path(project_dir: Path, rec_id: str) -> Path:
    return Path(project_dir) / "analysis" / "people" / f"{rec_id}.json"


def save_people(project_dir: Path, pa: PeopleAnalysis) -> Path:
    """Atomic write (temp file + rename): a failed job leaves no partial file."""
    path = people_path(project_dir, pa.rec_id)
    real_numbers_only(pa, "the people check")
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


def people_print(pa: PeopleAnalysis) -> str:
    """The same for two checks that found the same people (what the cuts read: the samples, not the poses)."""
    if "print" not in pa._memo:
        doc = [[[b.x, b.y, b.w, b.h, b.conf] for b in s] for s in pa.samples]
        pa._memo["print"] = hashlib.sha1(json.dumps([pa.rate, doc]).encode()).hexdigest()
    return pa._memo["print"]


def load_people(project_dir: Path, rec_id: str, proxy: Path) -> PeopleAnalysis | None:
    """The stored boxes, or None when missing, unreadable, of another recording, or not of this
    proxy file (the proxy was replaced: its mtime differs)."""
    path = people_path(project_dir, rec_id)
    mark = kept.file_mark(path)
    pa = _read_people(path, Path(proxy), rec_id)
    if pa is not None:
        pa._file = (path, Path(proxy))
        pa._mark = mark if mark == kept.file_mark(path) else None  # not one written while it was read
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
_JOINTS = ("Nose", "LeftEye", "RightEye", "LeftEar", "RightEar", "Neck", "LeftShoulder", "RightShoulder")


_warm = False
_warm_lock = threading.Lock()


def detect(frame_rgba: np.ndarray) -> list[Box]:
    """Upper-body boxes in one H x W x 4 uint8 frame, via Apple Vision (macOS only). The first call
    runs alone: PyObjC looks each Quartz and Vision name up on first use, and two job threads doing
    that at once could fail with a KeyError for a name that is there."""
    global _warm
    if _warm:
        return _detect(frame_rgba)
    with _warm_lock:
        out = _detect(frame_rgba)
        _warm = True
    return out


def _image(frame_rgba: np.ndarray):
    global _colour_space
    import Quartz
    from Foundation import NSData

    h, w = frame_rgba.shape[:2]
    buf = np.ascontiguousarray(frame_rgba, dtype=np.uint8).tobytes()
    if _colour_space is None:
        _colour_space = Quartz.CGColorSpaceCreateDeviceRGB()
    provider = Quartz.CGDataProviderCreateWithCFData(NSData.dataWithBytes_length_(buf, len(buf)))
    return Quartz.CGImageCreate(w, h, 8, 32, w * 4, _colour_space, Quartz.kCGImageAlphaNoneSkipLast,
                                provider, None, False, Quartz.kCGRenderingIntentDefault)


def track_head(frames: Sequence[np.ndarray], head: tuple[float, float, float, float]) -> list[tuple[float, float, float]]:
    """(across, down, how sure) of what is at `head` (its centre, width and height) in the first frame, in every
    frame, followed from picture to picture by Apple Vision (macOS only). Shorter than `frames` when it is lost."""
    import objc
    import Quartz
    import Vision

    x, y, w, h = head
    seen = Vision.VNDetectedObjectObservation.observationWithBoundingBox_(Quartz.CGRectMake(x - w / 2, 1 - y - h / 2, w, h))
    handler = Vision.VNSequenceRequestHandler.alloc().init()
    out: list[tuple[float, float, float]] = []
    for frame in frames:
        with objc.autorelease_pool():
            req = Vision.VNTrackObjectRequest.alloc().initWithDetectedObjectObservation_(seen)
            req.setTrackingLevel_(Vision.VNRequestTrackingLevelAccurate)
            ok, _err = handler.performRequests_onCGImage_error_([req], _image(frame), None)
            if not ok or not req.results():
                break
            seen = req.results()[0]
            bb = seen.boundingBox()
            out.append((bb.origin.x + bb.size.width / 2, 1.0 - (bb.origin.y + bb.size.height / 2), float(seen.confidence())))
    return out


def _detect(frame_rgba: np.ndarray) -> list[Box]:
    import objc
    import Vision

    h, w = frame_rgba.shape[:2]
    with objc.autorelease_pool():  # job threads have no pool of their own
        img = _image(frame_rgba)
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
        names = [getattr(Vision, "VNHumanBodyPoseObservationJointName" + n, None) for n in _JOINTS]
        poses = []
        bodies = []
        for p in pose.results() or []:
            points: dict[str, tuple[float, float, float]] = {}
            for joint, n in zip(_JOINTS, names):
                if n is None:
                    continue
                try:
                    got = p.recognizedPointForJointName_error_(n, None)
                except Exception:  # noqa: BLE001 - a pose point Vision cannot give is a head not found, never a failed job
                    continue
                pt = got[0] if isinstance(got, tuple) else got
                if pt is not None and float(pt.confidence()) >= BODY_CONF:
                    loc = pt.location()
                    points[joint] = (float(loc.x), 1.0 - float(loc.y), float(pt.confidence()))
            pts = [points[j] for j in _JOINTS[:6] if j in points and points[j][2] >= POSE_CONF][:3]
            if pts:
                poses.append((sum(q[0] for q in pts) / len(pts), sum(q[1] for q in pts) / len(pts)))
            body = pose_box([points[j] for j in _JOINTS[:5] if j in points], points.get("Neck"),
                            [points[j] for j in _JOINTS[6:] if j in points], w / h)
            if body is not None:
                bodies.append(body)
        found = Found(attach_heads(attach_heads(out, heads), poses))
        found.poses = bodies
        return found


# -- decode -----------------------------------------------------------------------------------
def _size(proxy: Path, view: View | None = None) -> tuple[int, float]:
    """(decode height for W px wide, duration s) of the proxy's first video stream."""
    info = run_ffprobe(proxy)
    v = next((s for s in info.get("streams", []) if s.get("codec_type") == "video"), None)
    if v is None or not v.get("width") or not v.get("height"):
        raise FFmpegError("no video stream")
    h = max(2, int(round(W * (9 / 16 if view is not None else int(v["height"]) / int(v["width"])) / 2)) * 2)
    try:
        duration = float(info["format"]["duration"])
    except (KeyError, ValueError):
        duration = 0.0
    return h, duration


def analyze_people(proxy: Path, rec_id: str, on_progress: ProgressFn, lut: Path | None = None, view: View | None = None) -> PeopleAnalysis:
    """`lut`: the .cube the proxy's picture still needs (camera_colour.preview_lut). `view`: where an angle of a 360 one looks."""
    proxy = Path(proxy)
    mtime = proxy.stat().st_mtime_ns  # taken first: a proxy replaced mid-run then reads stale
    h, duration = _size(proxy, view)
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(proxy), "-an",
           "-vf", ",".join([f"fps={RATE:g}", *small_view(view, W), f"scale={W}:{h}", *([lut_filter(lut)] if lut else [])]), "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]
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
    poses: list[list[Box]] = []
    try:
        on_progress(0.0, "Finding people")
        assert proc.stdout is not None
        while True:
            buf = proc.stdout.read(size)
            if len(buf) < size:
                break
            found = detect(np.frombuffer(buf, np.uint8).reshape(h, W, 4))
            samples.append(list(found))
            poses.append(getattr(found, "poses", []))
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
    return PeopleAnalysis(rec_id=rec_id, proxy_mtime_ns=mtime, samples=samples, poses=poses)


def _trace(proxy: Path, size: tuple[int, int], gap: tuple[int, int, Seen, Seen], rate: float, lut: Path | None, view: View | None = None) -> dict[int, Box]:
    """{sample: the DJ} through a gap, where there is telling. Their head is followed on from the last sighting and
    back from the next: a trace that slips off them (onto a friend behind, or the wall) does so in one of the two,
    so only where both say the same is it them."""
    a, b, s, e = gap
    w, h = size
    step = round(TRACE_RATE / rate)
    n = (b - a) * step + 1
    got = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-ss", f"{a / rate + LAG_S:.3f}", "-i", str(proxy), "-an",
         "-vf", ",".join([f"fps={TRACE_RATE}", *small_view(view, w), f"scale={w}:{h}", *([lut_filter(lut)] if lut else [])]), "-frames:v", str(n),
         "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], capture_output=True, check=True, timeout=300).stdout
    frames = np.frombuffer(got, np.uint8).reshape(-1, h, w, 4)
    if len(frames) < n:
        return {}

    def head(p: Seen) -> tuple[float, float, float, float]:
        wide = max(0.05, 0.42 * p.w)
        return p.hx, p.hy, wide, 1.15 * wide * w / h

    on = dict(enumerate(track_head(frames, head(s))))
    back = {n - 1 - k: p for k, p in enumerate(track_head(frames[::-1], head(e)))}
    out = {}
    for i in range(1, b - a):
        if i * step not in on or i * step not in back:
            continue
        (x, y, sure), (x2, y2, sure2) = on[i * step], back[i * step]
        u = i / (b - a)
        bw, bh, drop = (p + (q - p) * u for p, q in ((s.w, e.w), (s.h, e.h), (s.y - s.hy, e.y - e.hy)))
        if min(sure, sure2) < TRACE_SURE or abs(x - x2) > TRACE_AGREE * bw or abs(y - y2) > 2 * TRACE_AGREE * bw:
            continue
        x, y = (x + x2) / 2, (y + y2) / 2
        out[a + i] = Box(x=round(x, 4), w=round(bw, 4), h=round(bh, 4), conf=round(min(sure, sure2), 3), y=round(y + drop, 4),
                         fx=round(x, 4), fy=round(y, 4))
    return out


def trace_gaps(pa: PeopleAnalysis, proxy: Path, role: str, on_progress: ProgressFn, lut: Path | None = None, view: View | None = None) -> PeopleAnalysis:
    """`pa` with the DJ traced through the moments nothing was found of them, kept as one more body pose: `dj_track`
    takes it when it could be them. A gap that can't be traced stays as it was (bridged straight)."""
    out = PeopleAnalysis(rec_id=pa.rec_id, proxy_mtime_ns=pa.proxy_mtime_ns, rate=pa.rate, samples=pa.samples,
                         poses=[list(p) for p in pa.poses or [[] for _ in pa.samples]], traced=True)
    gaps = dj_gaps(pa.samples, pa.rate, role, pa.poses)
    if not gaps:
        return out
    h = max(2, round(_size(Path(proxy), view)[0] * TRACE_W / W / 2) * 2)
    for k, gap in enumerate(gaps):
        on_progress(k / len(gaps), "Finding people")
        try:
            found = _trace(Path(proxy), (TRACE_W, h), gap, pa.rate, lut, view)
        except Exception:  # noqa: BLE001 - a gap left as it was is no failed job
            log.info("could not trace a gap of %s", pa.rec_id, exc_info=True)
            continue
        for i, box in found.items():
            out.poses[i].append(box)
    return out
