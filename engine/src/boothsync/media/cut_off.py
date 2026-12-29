"""Whether a file's picture is there all the way to its end.

A camera that lost power, or a copy that was stopped, can leave a file whose index is whole and whose picture isn't:
it opens, says its full length, and is black from where it stops. Found by reading a key frame at a few places."""
from __future__ import annotations

import subprocess
from pathlib import Path

from boothsync.media.ffmpeg import FFmpegError, one_shot, read_args, run_ffprobe

_PLACES = (0.0, 0.25, 0.5, 0.75, 0.93)
SOUND_ON_S = 2.0  # sound that goes on this much longer than the picture is worth saying
_SHORT_S = 2.0  # one key frame, or little more: only its start is read
_NEAR_S = 0.25  # how near the place where the picture stops is found


def _reads(path: Path, t: float, quick: bool) -> bool:
    key = ["-skip_frame", "nokey", "-noaccurate_seek"] if quick else []
    # passthrough: the key frame before `t` counts as before the start, and would be dropped
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", *key, *read_args(path), "-ss", f"{t:.3f}", "-i", str(path),
           "-map", "0:v:0", "-frames:v", "1", "-fps_mode", "passthrough", "-vf", "scale=32:32,format=gray",
           "-f", "rawvideo", "pipe:1"]
    try:
        return len(subprocess.run(cmd, capture_output=True, timeout=30).stdout) == 32 * 32
    except (subprocess.TimeoutExpired, OSError):
        return True  # a slow disk is no broken file


def _shows(path: Path, t: float) -> bool:
    """Whether there is picture at `t`: the key frame before it, and when that can't be read, the frame itself."""
    return _reads(path, t, True) or _reads(path, t, False)


def can_decode(path: Path) -> bool:
    """Whether this Mac can read the file's first picture."""
    return _reads(path, 0.0, False)


def has_picture_at(path: Path, t: float) -> bool:
    """Whether the file has a picture at `t` seconds or after it. True when that can't be told in time."""
    return _reads(path, t, False)


def sound_stops(path: Path, until: float) -> bool:
    """Whether a file's sound is gone a second before `until` though the file says it goes on: a copy that was
    interrupted. False when it says itself that its sound ends before that, or it can't be told in time."""
    try:
        streams = run_ffprobe(path).get("streams", [])
    except (FFmpegError, OSError, ValueError):
        return False
    sound = next((s for s in streams if s.get("codec_type") == "audio"), None)
    filmed = any(s.get("codec_type") == "video" and (s.get("disposition") or {}).get("attached_pic") != 1 for s in streams)
    try:
        # a camera's sound may end before its picture; a file of sound only is asked for no more than it had when it was added
        length = float(sound["duration"]) if sound is not None and filmed else until
    except (KeyError, TypeError, ValueError):
        length = until
    t = min(until, length) - 1.0
    if sound is None or t <= 0:
        return False
    try:
        got = one_shot(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-ss", f"{t:.3f}", "-i", str(path), "-map", "0:a:0",
                        "-t", "0.5", "-ac", "1", "-f", "s16le", "pipe:1"], timeout=30)
    except OSError:
        return False
    return got.returncode != -9 and not got.stdout


def picture_ends_early(path: Path) -> float | None:
    """The second at which the picture of a whole file ends when its sound goes on well past it; None for any other file."""
    length = _length(path)
    try:
        whole = float(run_ffprobe(path)["format"]["duration"])
    except (FFmpegError, OSError, ValueError, KeyError, TypeError):
        return None
    return length if length is not None and 0 < length < whole - SOUND_ON_S else None


def _length(path: Path) -> float | None:
    """The picture's own length: the sound can run on after it."""
    try:
        streams = run_ffprobe(path).get("streams", [])
    except (FFmpegError, OSError, ValueError):
        return None
    video = next((s for s in streams if s.get("codec_type") == "video" and (s.get("disposition") or {}).get("attached_pic") != 1), None)
    try:
        return float((video or {}).get("duration"))  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None


def picture_until(path: Path) -> float | None:
    """The seconds of picture a cut-off file has (0 for none at all); None when it is whole, or can't be told."""
    length = _length(path)
    if length is None or length <= 0:
        return None
    if not _shows(path, 0.0):
        return 0.0
    if length <= _SHORT_S:
        return None
    good = 0.0
    for t in (length * x for x in _PLACES[1:]):
        # at the last place the picture itself is asked for: the key frame before it may be there and nothing after it
        if _shows(path, t) and (t < length * _PLACES[-1] or has_picture_at(path, t)):
            good = t
            continue
        bad = t
        good = good if has_picture_at(path, good) else 0.0  # (only the key frame before it was known to be there)
        while bad - good > _NEAR_S:
            mid = (good + bad) / 2
            good, bad = (mid, bad) if has_picture_at(path, mid) else (good, mid)
        return good
    return None
