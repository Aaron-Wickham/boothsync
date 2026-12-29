from __future__ import annotations

import ctypes
import functools
import json
import logging
import subprocess
import threading
from collections import deque
from collections.abc import Callable
from pathlib import Path
import os
import shutil

# Where ffmpeg and ffprobe usually live on a Mac. An app opened from the Dock or Finder gets the bare
# system PATH (/usr/bin:/bin:/usr/sbin:/sbin), which has neither: without these, every file reads as
# unreadable and setting the master fails.
TOOL_DIRS = ("/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin")


def ensure_tool_path() -> None:
    """Add the usual tool folders to PATH when ffmpeg or ffprobe can't be found on it (idempotent)."""
    if shutil.which("ffprobe") and shutil.which("ffmpeg"):
        return
    parts = [p for p in os.environ.get("PATH", "").split(os.pathsep) if p]
    extra = [d for d in TOOL_DIRS if d not in parts and os.path.isdir(d)]
    if extra:
        os.environ["PATH"] = os.pathsep.join(parts + extra)


log = logging.getLogger(__name__)

# What a program says is mostly UTF-8, but a tag or a file name in it can be in anything: read strictly, one such byte
# ends the thread that empties its pipe, and the program waits for ever on the full pipe.
TEXT = {"text": True, "encoding": "utf-8", "errors": "replace"}
ONE_SHOT_S = 60.0  # a program that reads one frame or a few facts of a file; one that takes longer is on a drive that hangs


def one_shot(cmd: list[str], timeout: float = ONE_SHOT_S, **kw) -> subprocess.CompletedProcess:
    """`subprocess.run` with its output kept, for a program nobody can cancel: one that isn't done after `timeout` seconds
    is ended, and answers as one that failed."""
    try:
        return subprocess.run(cmd, capture_output=True, timeout=timeout, **kw)
    except subprocess.TimeoutExpired:
        said = f"{Path(cmd[0]).name} timed out after {timeout:g} s"
        log.warning("%s: %s", said, " ".join(map(str, cmd))[:500])
        return subprocess.CompletedProcess(cmd, -9, "", said) if kw.get("text") else subprocess.CompletedProcess(cmd, -9, b"", said.encode())


class FFmpegError(RuntimeError):
    def __init__(self, stderr_tail: str):
        super().__init__(stderr_tail)
        self.stderr_tail = stderr_tail


def run_ffprobe(path: Path, timeout: float | None = 60) -> dict:
    try:
        proc = _probe(path, timeout)
    except subprocess.TimeoutExpired:
        raise FFmpegError(f"ffprobe timed out after {timeout:g} s") from None
    if proc.returncode != 0:
        raise FFmpegError(proc.stderr[-2000:])
    return json.loads(proc.stdout)


CHIP = ["-hwaccel", "videotoolbox"]
_AV1: dict[tuple[str, int], bool] = {}


@functools.cache
def chip_reads_av1() -> bool:
    """Whether this Mac's chip decodes AV1 (M3 and later). BOOTHSYNC_AV1_IN_SOFTWARE=1: as if it didn't."""
    if os.environ.get("BOOTHSYNC_AV1_IN_SOFTWARE") == "1":
        return False
    try:
        ask = ctypes.CDLL("/System/Library/Frameworks/VideoToolbox.framework/VideoToolbox").VTIsHardwareDecodeSupported
    except (OSError, AttributeError):
        return False
    ask.argtypes, ask.restype = [ctypes.c_uint32], ctypes.c_bool
    return bool(ask(int.from_bytes(b"av01", "big")))


def _is_av1(path: str | Path) -> bool:
    """Asked of the file once while it is unchanged."""
    p = Path(path)
    try:
        key = (str(p), p.stat().st_mtime_ns)
        if key not in _AV1:
            _AV1[key] = any(s.get("codec_name") == "av1" for s in run_ffprobe(p).get("streams", []))
        return _AV1[key]
    except (FFmpegError, OSError, ValueError):
        return False


def read_args(path: str | Path) -> list[str]:
    """What goes before `-i` to read a little of a file a camera made: the chip for AV1 when it can, else nothing (ffmpeg
    then reads AV1 with dav1d, in software)."""
    return CHIP if _is_av1(path) and chip_reads_av1() else []


def chip_args(path: str | Path) -> list[str]:
    """What goes before `-i` to read a lot of one: the chip, unless this Mac's can't (AV1 before M3)."""
    return [] if _is_av1(path) and not chip_reads_av1() else CHIP


def _probe(path: Path, timeout: float | None) -> subprocess.CompletedProcess:
    return subprocess.run(
        [
            "ffprobe", "-v", "error", "-show_streams", "-show_format",
            "-of", "json", str(path),
        ],
        capture_output=True,
        **TEXT,
        timeout=timeout,
    )


def lut_filter(lut: Path) -> str:
    """The filter that puts a .cube on a picture. Its path is read by the filtergraph: specials are escaped."""
    return f"lut3d=file='{filter_path(lut)}'"


def filter_path(path: Path) -> str:
    """`path` for between single quotes in a filtergraph. It is read twice: the graph takes the quotes off, where nothing
    escapes an apostrophe (the quote ends, one is written, another begins), then the filter reads its own options, where
    a backslash does."""
    return str(path).replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'\\''")


# a JPEG is always read as Rec.601, full range; left to itself ffmpeg writes an HD picture's own Rec.709 into it, and its
# colours shift
AS_JPEG = "scale=out_color_matrix=bt601:out_range=pc,format=yuvj420p"


def run_ffmpeg(
    args: list[str],
    duration_s: float | None = None,
    on_progress: Callable[[float], None] | None = None,
) -> None:
    """Run ffmpeg with `-progress pipe:1`; report fraction done via on_progress."""
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats", *args]
    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **TEXT
    )
    # Drain stderr in a thread so a full pipe can't deadlock ffmpeg.
    tail: deque[str] = deque(maxlen=40)

    def _drain() -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            tail.append(line.rstrip())

    t = threading.Thread(target=_drain, daemon=True)
    t.start()
    assert proc.stdout is not None
    # ffmpeg emits out_time_us and out_time_ms in every block; report once per
    # block (on its closing `progress=` line) using out_time_us.
    secs: float | None = None
    try:
        for line in proc.stdout:
            key, _, val = line.strip().partition("=")
            if key == "out_time_us":
                try:
                    secs = int(val) / 1_000_000
                except ValueError:
                    secs = None
            elif key == "progress" and secs is not None and on_progress and duration_s:
                on_progress(max(0.0, min(1.0, secs / duration_s)))
                secs = None
    except BaseException:
        proc.kill()
        proc.wait()
        t.join(timeout=2)
        raise
    rc = proc.wait()
    t.join(timeout=2)
    if rc != 0:
        raise FFmpegError("\n".join(tail))
    if on_progress:
        on_progress(1.0)
