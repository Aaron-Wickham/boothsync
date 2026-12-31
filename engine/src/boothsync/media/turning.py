"""A 360 picture whose view turns while it plays (a cut that follows the DJ, or goes from one view to another).

ffmpeg's v360 can turn too, but works its whole map out again for every frame: about two frames a second of a 5.7K file.
Here the frames are read as they are, the graphics chip cuts the view out of each (torch, which the analysis brings), and
ffmpeg gets them through a named pipe as if they were a flat file's. Without the chip the processor does the same, slowly.
The view of a frame is the same as `view_filter` gives for it."""
from __future__ import annotations

import errno
import logging
import math
import os
import select
import shutil
import subprocess
import tempfile
import threading
import time
from collections.abc import Callable, Sequence
from functools import lru_cache
from pathlib import Path

import numpy as np

from boothsync.media.ffmpeg import FFmpegError, run_ffprobe
from boothsync.media.sphere import fields
from boothsync.project.models import View

log = logging.getLogger(__name__)

_EDGE = 4  # columns of the other end put beside each end, so nothing shows where the sphere closes
_chip = threading.Lock()  # one picture at a time on the chip: two threads' work on it gets mixed up

_LOST = ("input/output error", "device not configured")  # it holds the last picture it had, and goes on

ViewAt = Callable[[int], View]


class TurnFailed(RuntimeError):
    """The frames of a view that turns couldn't be read or made."""


def _device():
    import torch

    return torch.device("mps" if torch.backends.mps.is_available() else "cpu")


class Turner:
    """Cuts views, w x h, out of whole frames, W x H. Frames are 4:2:0 with 8 bits, or 10 in 16."""

    def __init__(self, W: int, H: int, w: int, h: int, deep: bool):
        import torch

        self.torch, self.on = torch, _device()
        self.size, self.out = (W, H), (w, h)
        self.kind = np.uint16 if deep else np.uint8
        self.most = 1023 if deep else 255
        self.bytes_in = (W * H + 2 * ((W + 1) // 2) * ((H + 1) // 2)) * (2 if deep else 1)
        self._rays = [self._spread(w, h), self._spread((w + 1) // 2, (h + 1) // 2)]

    def _spread(self, w: int, h: int):
        """Where each dot is across and up the frame, -1 to 1, from the middle of the dot."""
        t = self.torch
        x = (t.arange(w, device=self.on, dtype=t.float32) * 2 + 1) / w - 1
        y = 1 - (t.arange(h, device=self.on, dtype=t.float32) * 2 + 1) / h
        return x[None, :].expand(h, w), y[:, None].expand(h, w)

    def _where(self, k: int, view: View, W: int):
        """The place in a plane W wide (with its edges) that each dot of the view shows, as grid_sample has it."""
        t = self.torch
        across, up = (math.tan(math.radians(a) / 2) for a in fields(view, *self.out))
        x, y = self._rays[k]
        x, y = x * across, y * up
        r, p = math.radians(view.roll), math.radians(view.pitch)
        x, y = x * math.cos(r) + y * math.sin(r), y * math.cos(r) - x * math.sin(r)
        y, z = y * math.cos(p) + math.sin(p), math.cos(p) - y * math.sin(p)
        lon = t.atan2(x, z) / math.pi + view.yaw / 180
        lon = t.remainder(lon + 1, 2) - 1
        lat = t.atan2(y, t.sqrt(x * x + z * z)) / (math.pi / 2)
        return t.stack([lon * W / (W + 2 * _EDGE), -lat], -1)[None]

    def cut(self, frame: bytes | bytearray, view: View) -> bytes:
        t = self.torch
        (W, H), n = self.size, 0
        flat = np.frombuffer(frame, self.kind)
        out = []
        with _chip, t.no_grad():
            grids = [self._where(0, view, W), self._where(1, view, (W + 1) // 2)]
            for k, count in ((0, 1), (1, 2)):  # the brightness, then both colours at once: they have the same places
                w, h = (W, H) if k == 0 else ((W + 1) // 2, (H + 1) // 2)
                part = flat[n:n + count * w * h].reshape(1, count, h, w)
                n += count * w * h
                plane = t.from_numpy(part.astype(np.int16) if self.kind is np.uint16 else np.array(part)).to(self.on).float()
                plane = t.cat([plane[..., -_EDGE:], plane, plane[..., :_EDGE]], -1)
                got = t.nn.functional.grid_sample(plane, grids[k], mode="bicubic", padding_mode="border", align_corners=False)
                got = got.round().clamp(0, self.most).to(t.int16 if self.kind is np.uint16 else t.uint8)
                out.append(got.cpu().numpy().tobytes())
        return b"".join(out)


@lru_cache(maxsize=64)
def _filmed(path: str, _mark: tuple) -> tuple[bool, str]:
    """Whether the file has more than 8 bits, and the filter that says of raw frames what the file says of its own."""
    try:
        v = next(s for s in run_ffprobe(Path(path))["streams"] if s.get("codec_type") == "video")
    except (FFmpegError, OSError, KeyError, StopIteration) as exc:
        raise TurnFailed(f"{Path(path).name}: {exc}") from exc
    says = {"range": v.get("color_range"), "colorspace": v.get("color_space"), "color_primaries": v.get("color_primaries"), "color_trc": v.get("color_transfer")}
    said = [f"{k}={x}" for k, x in says.items() if x and x not in ("unknown", "reserved")]
    fmt = str(v.get("pix_fmt") or "")
    return any(x in fmt for x in ("10", "12", "16")), f"setparams={':'.join(said)}" if said else ""


def filmed(path: str | Path) -> tuple[bool, str]:
    s = os.stat(path)
    return _filmed(str(path), (s.st_mtime_ns, s.st_size))


class _Feed:
    """One item's frames, cut on a thread of its own into a pipe ffmpeg reads as a file."""

    def __init__(self, fifo: Path, read: list[str], sphere: tuple[int, int], size: tuple[int, int], deep: bool, frames: int, view_at: ViewAt):
        self.fifo, self.read, self.frames, self.view_at = fifo, read, frames, view_at
        self.sphere, self.size, self.deep = sphere, size, deep
        self.failed: BaseException | None = None
        self.said = ""  # by the ffmpeg that read the file: a drive that went away is no failure to it
        self.stop = threading.Event()
        self.proc: subprocess.Popen | None = None
        self.thread = threading.Thread(target=self._run, name="boothsync-turning", daemon=True)

    def _open(self) -> int | None:
        """The pipe, once ffmpeg reads it: opening one nobody reads would wait for good."""
        while not self.stop.is_set():
            try:
                return os.open(self.fifo, os.O_WRONLY | os.O_NONBLOCK)
            except OSError as exc:
                if exc.errno != errno.ENXIO:
                    raise
                time.sleep(0.01)
        return None

    def _write(self, fd: int, data: bytes) -> bool:
        view = memoryview(data)
        while view:
            if self.stop.is_set():
                return False
            if not select.select([], [fd], [], 0.2)[1]:
                continue
            try:
                view = view[os.write(fd, view):]
            except BlockingIOError:
                continue
            except BrokenPipeError:  # ffmpeg has all it wants, or is gone: it says so itself
                return False
        return True

    def _run(self) -> None:
        fd = None
        try:
            fd = self._open()
            if fd is None:
                return
            turner = Turner(*self.sphere, *self.size, self.deep)
            with tempfile.TemporaryFile() as err:
                self.proc = subprocess.Popen(self.read, stdout=subprocess.PIPE, stderr=err)
                out = self.proc.stdout
                assert out is not None
                for n in range(self.frames):
                    frame = out.read(turner.bytes_in)
                    if len(frame) < turner.bytes_in:
                        if self.stop.is_set():
                            return
                        self.proc.wait()
                        err.seek(0)
                        raise TurnFailed(err.read()[-2000:].decode(errors="replace").strip() or f"it ended after {n} of {self.frames} frames")
                    if not self._write(fd, turner.cut(frame, self.view_at(n))):
                        return
                err.seek(0)
                self.said = err.read()[-2000:].decode(errors="replace").strip()
        except BaseException as exc:  # said by `Feeds`, on the thread that waits for ffmpeg
            if not self.stop.is_set():
                log.warning("a view that turns failed: %s", exc)
                self.failed = exc
        finally:
            if self.proc is not None:
                if self.proc.poll() is None:
                    self.proc.kill()
                self.proc.wait()
                self.proc.stdout.close()
            if fd is not None:
                os.close(fd)


class Feeds:
    """The pipes of one ffmpeg run. `with Feeds() as feeds:` around making its command and running it."""

    def __init__(self) -> None:
        self._dir: Path | None = None
        self._all: list[_Feed] = []

    def __enter__(self) -> Feeds:
        return self

    def add(self, path: str, before: Sequence[str], filters: Sequence[str], size: tuple[int, int], rate: str, frames: int, view_at: ViewAt) -> tuple[list[str], str]:
        """(ffmpeg's input arguments for `frames` frames of the turning view, a filter to put first or ""). `before`: what goes
        before the file's -i; `filters`: what makes its frames the sequence's."""
        if self._dir is None:
            self._dir = Path(tempfile.mkdtemp(prefix="boothsync-turning-"))
        fifo = self._dir / f"{len(self._all)}.raw"
        os.mkfifo(fifo, 0o600)
        deep, says = filmed(path)
        v = next(s for s in run_ffprobe(Path(path))["streams"] if s.get("codec_type") == "video")
        sphere = (int(v["width"]), int(v["height"]))
        # full-range 8-bit video has a format name of its own: under the plain one its brightness would be squeezed
        fmt = "yuv420p10le" if deep else "yuvj420p" if v.get("color_range") == "pc" else "yuv420p"
        read = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", *before, "-i", path, "-an", "-vf", ",".join([*filters, f"format={fmt}"]),
                "-frames:v", str(frames), "-f", "rawvideo", "pipe:1"]
        feed = _Feed(fifo, read, sphere, size, deep, frames, view_at)
        self._all.append(feed)
        feed.thread.start()
        return ["-f", "rawvideo", "-pixel_format", fmt, "-video_size", f"{size[0]}x{size[1]}", "-framerate", rate, "-i", str(fifo)], says

    def check(self) -> None:
        """Raises what went wrong with a view: to ffmpeg it only looked like a short file."""
        for f in self._all:
            if f.failed is not None:
                raise TurnFailed(str(f.failed)) from f.failed
            if any(x in f.said.lower() for x in _LOST):
                raise TurnFailed(f.said)

    def __exit__(self, kind, exc, tb) -> None:
        for f in self._all:
            f.stop.set()
            if f.proc is not None and f.proc.poll() is None:
                f.proc.kill()
        for f in self._all:
            f.thread.join(timeout=10)
        if self._dir is not None:
            shutil.rmtree(self._dir, ignore_errors=True)
        if exc is None:
            self.check()
