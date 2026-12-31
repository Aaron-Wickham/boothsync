"""A 360 picture whose view turns while it plays (a cut that follows the DJ, or goes from one view to another), and any view
of one that is still in the two pictures its lenses filmed (boothsync.media.insv).

ffmpeg's v360 can turn too, but works its whole map out again for every frame: about two frames a second of a 5.7K file.
Here the frames are read as they are, the graphics chip cuts the view out of each (torch, which the analysis brings), and
ffmpeg gets them through a named pipe as if they were a flat file's. Without the chip the processor does the same, slowly.
The view of a frame is the same as `view_filter` gives for it.

Of two lenses, each frame comes here with both pictures side by side, the first lens's on the left. Each dot of the view is
looked up in the lens that sees it, or in both near the line between them, where one fades into the other. ffmpeg can't do
that: its v360 knows lenses only roughly, and the two pictures would not meet."""
from __future__ import annotations

import errno
import logging
import math
import os
import queue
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
from boothsync.project.models import Lens, Lenses, View

log = logging.getLogger(__name__)

_EDGE = 4  # columns of the other end put beside each end, so nothing shows where the sphere closes
_chip = threading.Lock()  # one picture at a time on the chip: two threads' work on it gets mixed up

_LOST = ("input/output error", "device not configured")  # it holds the last picture it had, and goes on

_FADE = (85.0, 95.0)  # degrees off its middle over which a lens gives way to the other

ViewAt = Callable[[int], "View | None"]  # None: all of it, twice as wide as high


class TurnFailed(RuntimeError):
    """The frames of a view that turns couldn't be read or made."""


def _device():
    import torch

    return torch.device("mps" if torch.backends.mps.is_available() else "cpu")


class Turner:
    """Cuts views, w x h, out of whole frames, W x H. Frames are 4:2:0 with 8 bits, or 10 in 16. `pair`: they are the pictures
    of these two lenses, side by side."""

    def __init__(self, W: int, H: int, w: int, h: int, deep: bool, pair: Sequence[Lens] | None = None):
        import torch

        self.torch, self.on = torch, _device()
        self.size, self.out = (W, H), (w, h)
        self.kind = np.uint16 if deep else np.uint8
        self.most = 1023 if deep else 255
        self.bytes_in = (W * H + 2 * ((W + 1) // 2) * ((H + 1) // 2)) * (2 if deep else 1)
        self.pair = pair
        self._kept: dict[int, tuple] = {}  # a view that stays is worked out once
        self._rays = [self._spread(w, h), self._spread((w + 1) // 2, (h + 1) // 2)]

    def _spread(self, w: int, h: int):
        """Where each dot is across and up the frame, -1 to 1, from the middle of the dot."""
        t = self.torch
        x = (t.arange(w, device=self.on, dtype=t.float32) * 2 + 1) / w - 1
        y = 1 - (t.arange(h, device=self.on, dtype=t.float32) * 2 + 1) / h
        return x[None, :].expand(h, w), y[:, None].expand(h, w)

    def _ahead(self, k: int, view: View | None):
        """(right, up, ahead) of each dot of the view, turned as it is but for its yaw, and that."""
        t = self.torch
        if view is None:
            x, y = self._rays[k]
            lon, lat = x * math.pi, y * math.pi / 2
            return t.cos(lat) * t.sin(lon), t.sin(lat), t.cos(lat) * t.cos(lon), 0.0
        across, up = (math.tan(math.radians(a) / 2) for a in fields(view, *self.out))
        x, y = self._rays[k]
        x, y = x * across, y * up
        r, p = math.radians(view.roll), math.radians(view.pitch)
        x, y = x * math.cos(r) + y * math.sin(r), y * math.cos(r) - x * math.sin(r)
        y, z = y * math.cos(p) + math.sin(p), math.cos(p) - y * math.sin(p)
        return x, y, z, view.yaw

    def _where(self, k: int, view: View | None, W: int):
        """The place in a plane W wide (with its edges) that each dot of the view shows, as grid_sample has it."""
        t = self.torch
        x, y, z, yaw = self._ahead(k, view)
        lon = t.atan2(x, z) / math.pi + yaw / 180
        lon = t.remainder(lon + 1, 2) - 1
        lat = t.atan2(y, t.sqrt(x * x + z * z)) / (math.pi / 2)
        return t.stack([lon * W / (W + 2 * _EDGE), -lat], -1)[None]

    def _in_lenses(self, k: int, view: View | None, side: int) -> list[tuple]:
        """[(the place in both lenses' pictures, how much it counts)], one for each lens. `side`: of one, in this plane."""
        t = self.torch
        kept = self._kept.get(k)
        if kept is not None and kept[0] == view:
            return kept[1]
        x, y, z, yaw = self._ahead(k, view)
        long, a = t.sqrt(x * x + y * y + z * z), math.radians(yaw)
        x, y, z = (x * math.cos(a) + z * math.sin(a)) / long, -y / long, (z * math.cos(a) - x * math.sin(a)) / long
        edge = 1.5 / side  # a dot is read with the ones around it, and beside this picture is the other lens's
        got = []
        for i, lens in enumerate(self.pair or ()):
            m = lens.turn
            dx, dy, dz = (m[3 * r] * x + m[3 * r + 1] * y + m[3 * r + 2] * z for r in range(3))
            flat = t.sqrt(dx * dx + dy * dy)
            off = t.rad2deg(t.atan2(flat, dz))
            if lens.xi is None:
                far = off / 100 / flat.clamp(min=1e-9)
                u, v = lens.cx + lens.fx * far * dx, lens.cy + lens.fy * far * dy
            else:
                deep = (dz + lens.xi).clamp(min=0.05)
                mx, my = dx / deep, dy / deep
                r2 = mx * mx + my * my
                bent = 1 + r2 * (lens.k[0] + r2 * (lens.k[1] + r2 * (lens.k[2] + r2 * (lens.k[3] + r2 * lens.k[4]))))
                p1, p2 = lens.p
                u = lens.cx + lens.fx * (bent * mx + 2 * p1 * mx * my + p2 * (r2 + 2 * mx * mx))
                v = lens.cy + lens.fy * (bent * my + p1 * (r2 + 2 * my * my) + 2 * p2 * mx * my)
            s = ((off - _FADE[0]) / (_FADE[1] - _FADE[0])).clamp(0, 1)
            seen = (u >= 0) & (u <= 1) & (v >= 0) & (v <= 1)
            got.append((u, v, (1 - s * s * (3 - 2 * s)) * seen, off))
        # where neither counts (a corner of the room off both pictures), the one that looks more that way
        none = got[0][2] + got[1][2] < 1e-6
        first = got[0][3] <= got[1][3]
        a0 = t.where(none, first.float(), got[0][2])
        a1 = t.where(none, 1 - first.float(), got[1][2])
        out = []
        for i, w in enumerate((a0 / (a0 + a1), a1 / (a0 + a1))):
            u, v = got[i][0].clamp(edge, 1 - edge), got[i][1].clamp(edge, 1 - edge)
            out.append((t.stack([u + i - 1, 2 * v - 1], -1)[None], w[None, None]))
        self._kept[k] = (view, out)
        return out

    def black(self) -> bytes:
        w, h = self.out
        most = 4 if self.kind is np.uint16 else 1
        y, c = np.full(w * h, 16 * most, self.kind), np.full(2 * ((w + 1) // 2) * ((h + 1) // 2), 128 * most, self.kind)
        return y.tobytes() + c.tobytes()

    def cut(self, frame: bytes | bytearray, view: View | None) -> bytes:
        t = self.torch
        (W, H), n = self.size, 0
        flat = np.frombuffer(frame, self.kind)
        out = []
        with _chip, t.no_grad():
            grids = [] if self.pair else [self._where(0, view, W), self._where(1, view, (W + 1) // 2)]
            for k, count in ((0, 1), (1, 2)):  # the brightness, then both colours at once: they have the same places
                w, h = (W, H) if k == 0 else ((W + 1) // 2, (H + 1) // 2)
                part = flat[n:n + count * w * h].reshape(1, count, h, w)
                n += count * w * h
                plane = t.from_numpy(part.astype(np.int16) if self.kind is np.uint16 else np.array(part)).to(self.on).float()
                if self.pair:
                    got = sum(t.nn.functional.grid_sample(plane, g, mode="bicubic", padding_mode="border", align_corners=False) * much
                              for g, much in self._in_lenses(k, view, h))
                else:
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


def both(path: str, before: Sequence[str], filters: Sequence[str], fmt: str, lenses: Lenses, side: int) -> list[str]:
    """ffmpeg's arguments, from the file's -i on (`before` is put before the second file's), for the pictures of both lenses
    beside each other, `side` pixels wide each, the first lens's on the left."""
    size = [f"scale={side}:{side}:flags=area"] if side != lenses.side else []
    if lenses.kind == "beside":
        size = [f"scale={2 * side}:{side}:flags=area"] if size else []
        return ["-i", path, "-an", "-vf", ",".join([*filters, *size, f"format={fmt}"])]
    files = ["-i", path]
    if lenses.kind == "files":
        files += ["-noautorotate", *before, "-i", str(Path(path).with_name(lenses.other or ""))]
    at = [f"{n}:v:0" if lenses.kind == "files" else f"0:v:{n}" for n in lenses.order]
    each = ",".join([*filters, *size, f"format={fmt}"])
    return [*files, "-an", "-filter_complex", f"[{at[0]}]{each}[l0];[{at[1]}]{each}[l1];[l0][l1]hstack[both]", "-map", "[both]"]


class _Feed:
    """One item's frames, cut on a thread of its own into a pipe ffmpeg reads as a file."""

    def __init__(self, fifo: Path, read: list[str], sphere: tuple[int, int], size: tuple[int, int], deep: bool, frames: int, view_at: ViewAt, pair: Sequence[Lens] | None = None):
        self.fifo, self.read, self.frames, self.view_at = fifo, read, frames, view_at
        self.sphere, self.size, self.deep, self.pair = sphere, size, deep, pair
        self.failed: BaseException | None = None
        self.said = ""  # by the ffmpeg that read the file: a drive that went away is no failure to it
        self.stop = threading.Event()
        self.over = threading.Event()  # nothing more is wanted of the file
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

    def _read_ahead(self, out, size: int, ahead: queue.Queue[bytes]) -> None:
        """The next frames are read while one is cut. The last thing it hands over is shorter than a frame."""
        for n in range(self.frames + 1):
            try:
                frame = out.read(size) if n < self.frames else b""
            except (OSError, ValueError):  # closed: it was stopped
                frame = b""
            while not self.over.is_set():
                try:
                    ahead.put(frame, timeout=0.2)
                    break
                except queue.Full:
                    continue
            if self.over.is_set() or len(frame) < size:
                break

    def _run(self) -> None:
        fd, reader = None, None
        try:
            fd = self._open()
            if fd is None:
                return
            turner = Turner(*self.sphere, *self.size, self.deep, self.pair)
            with tempfile.TemporaryFile() as err:
                self.proc = subprocess.Popen(self.read, stdout=subprocess.PIPE, stderr=err)
                out = self.proc.stdout
                assert out is not None
                ahead: queue.Queue[bytes] = queue.Queue(maxsize=2)
                reader = threading.Thread(target=self._read_ahead, args=(out, turner.bytes_in, ahead), name="boothsync-reading", daemon=True)
                reader.start()
                last = b""
                for n in range(self.frames):
                    frame = ahead.get()
                    if len(frame) < turner.bytes_in:
                        if self.stop.is_set():
                            return
                        ended = self.proc.wait()
                        err.seek(0)
                        said = err.read()[-2000:].decode(errors="replace").strip()
                        if self.pair is None or ended != 0 or said:
                            raise TurnFailed(said or f"it ended after {n} of {self.frames} frames")
                        # one lens's picture is over before this: its last one stays, as with any file that stops early
                        last = last or turner.black()
                        while n < self.frames and self._write(fd, last):
                            n += 1
                        return
                    last = turner.cut(frame, self.view_at(n))
                    if not self._write(fd, last):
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
                self.over.set()
                if reader is not None:
                    reader.join()  # what it read from has ended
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

    def add(self, path: str, before: Sequence[str], filters: Sequence[str], size: tuple[int, int], rate: str, frames: int, view_at: ViewAt,
            lenses: Lenses | None = None, side: int | None = None, small: bool = False) -> tuple[list[str], str]:
        """(ffmpeg's input arguments for `frames` frames of the turning view, a filter to put first or ""). `before`: what goes
        before the file's -i; `filters`: what makes its frames the sequence's. `lenses`: the file has these two pictures, read `side` pixels wide (as they are).
        `small`: with 8 bits, whatever the file has."""
        if self._dir is None:
            self._dir = Path(tempfile.mkdtemp(prefix="boothsync-turning-"))
        fifo = self._dir / f"{len(self._all)}.raw"
        os.mkfifo(fifo, 0o600)
        deep, says = filmed(path)
        deep = deep and not small
        v = next(s for s in run_ffprobe(Path(path))["streams"] if s.get("codec_type") == "video")
        sphere = (int(v["width"]), int(v["height"]))
        # full-range 8-bit video has a format name of its own: under the plain one its brightness would be squeezed
        fmt = "yuv420p10le" if deep else "yuvj420p" if v.get("color_range") == "pc" else "yuv420p"
        if lenses is None:
            source = ["-i", path, "-an", "-vf", ",".join([*filters, f"format={fmt}"])]
        else:
            across = 2 * ((side or lenses.side) // 2)
            sphere = (2 * across, across)
            source = both(path, before, filters, fmt, lenses, across)
        read = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", *(["-noautorotate"] if lenses else []), *before, *source, "-frames:v", str(frames), "-f", "rawvideo", "pipe:1"]
        feed = _Feed(fifo, read, sphere, size, deep, frames, view_at, lenses.pair if lenses else None)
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
