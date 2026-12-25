"""Where a file's own clock starts: the timecode a camera stamps (time of day, "16:29:58;27") or a
recorder's sample count since midnight (a broadcast WAV's time_reference). Resolve and Final Cut look a
clip up in its file by that clock, so an export that says "starts at 0" can be refused by them.
"""
from __future__ import annotations

import re
from fractions import Fraction
from pathlib import Path

from boothsync.media.ffmpeg import run_ffprobe

_TC = re.compile(r"(\d{1,2}):(\d{2}):(\d{2})([:;.])(\d{2,3})")


def timecode_seconds(tc: str, fps: Fraction) -> Fraction | None:
    """The real seconds at `tc`, counted in frames of `fps`. Drop-frame (";" or "."): 2 numbers a minute
    (4 at 59.94) are skipped, except every tenth minute."""
    m = _TC.fullmatch(tc.strip())
    if m is None or fps <= 0:
        return None
    h, mi, s, frame = int(m[1]), int(m[2]), int(m[3]), int(m[5])
    whole = round(fps)
    n = ((h * 60 + mi) * 60 + s) * whole + frame
    if m[4] in ";." and whole % 30 == 0:
        minutes = h * 60 + mi
        n -= whole // 15 * (minutes - minutes // 10)
    return Fraction(n) / fps


def _rate(stream: dict) -> Fraction:
    for k in ("avg_frame_rate", "r_frame_rate"):
        try:
            v = Fraction(stream.get(k) or 0)
        except (ValueError, ZeroDivisionError):
            continue
        if v > 0:
            return v
    return Fraction(0)


def start_from_probe(data: dict) -> Fraction:
    streams = data.get("streams") or []
    video = next((s for s in streams if s.get("codec_type") == "video" and _rate(s)), None)
    # the timecode track counts at its own rate, which a high-speed recording's picture does not share
    track = next((s for s in streams if s.get("codec_tag_string") == "tmcd"), None)
    tags = [(s.get("tags") or {}).get("timecode") for s in (track, video) if s]
    tc = next((t for t in [*tags, (data.get("format", {}).get("tags") or {}).get("timecode")] if t), None)
    if tc:
        fps = (_rate(track) if track else Fraction(0)) or (_rate(video) if video else Fraction(0))
        return timecode_seconds(tc, fps) or Fraction(0)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if video is None and audio is not None:
        try:
            return Fraction(int((data.get("format", {}).get("tags") or {}).get("time_reference") or 0), int(audio["sample_rate"]))
        except (KeyError, ValueError, ZeroDivisionError):
            pass
    return Fraction(0)


def file_start(path: str | Path) -> Fraction:
    """Seconds, 0 when the file says nothing or cannot be read."""
    try:
        return start_from_probe(run_ffprobe(Path(path)))
    except Exception:  # noqa: BLE001 - an unread file exports as it always did
        return Fraction(0)
