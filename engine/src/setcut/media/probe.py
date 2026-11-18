from __future__ import annotations

import math
import re
import subprocess
from datetime import datetime
from fractions import Fraction
from pathlib import Path

from setcut.media.color import detect_color_profile
from setcut.media.ffmpeg import run_ffprobe
from setcut.media.gopro import parse_gopro_name
from setcut.project.models import Fps, MediaInfo

_ASPECTS = {"16:9": 16 / 9, "4:3": 4 / 3, "8:7": 8 / 7, "9:16": 9 / 16, "1:1": 1.0}


def aspect_label(w: int, h: int) -> str:
    if w <= 0 or h <= 0:
        return ""
    ratio = w / h
    for label, target in _ASPECTS.items():
        if abs(ratio - target) / target <= 0.02:
            return label
    g = math.gcd(w, h)
    return f"{w // g}:{h // g}"


def _parse_rate(s: str | None) -> Fps | None:
    if not s or "/" not in s:
        return None
    num, den = (int(x) for x in s.split("/", 1))
    return Fps(num=num, den=den) if num > 0 and den > 0 else None


def _fraction(s: str | None) -> Fraction | None:
    try:
        return Fraction(s) if s else None
    except (ValueError, ZeroDivisionError):
        return None


_DEPTH = re.compile(r"p0?(10|12)(?:le|be)?$")


def _bit_depth(pix_fmt: str) -> int:
    m = _DEPTH.search(pix_fmt)
    return int(m.group(1)) if m else 8


def _audio_bit_depth(audio: dict) -> int | None:
    """Bits of an audio stream: raw sample bits, else container bits, else a 16-bit sample format; None if unknown."""
    for key in ("bits_per_raw_sample", "bits_per_sample"):
        try:
            n = int(audio.get(key) or 0)
        except (TypeError, ValueError):
            n = 0
        if n > 0:
            return n
    return 16 if audio.get("sample_fmt") in ("s16", "s16p") else None


def _parse_time(s: str | None) -> datetime | None:
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None


def probe_file(path: Path) -> MediaInfo:
    path = Path(path)
    data = run_ffprobe(path)
    streams = data.get("streams", [])
    fmt = data.get("format", {})
    video = next(
        (
            s
            for s in streams
            if s.get("codec_type") == "video"
            and (s.get("disposition") or {}).get("attached_pic") != 1
        ),
        None,
    )
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)

    tags = {k.lower(): v for k, v in (fmt.get("tags") or {}).items()}
    vtags = {k.lower(): v for k, v in ((video or {}).get("tags") or {}).items()}

    duration = float(fmt.get("duration") or (video or audio or {}).get("duration") or 0.0)
    width = int(video["width"]) if video else 0
    height = int(video["height"]) if video else 0
    pix_fmt = (video or {}).get("pix_fmt") or ""
    bit_depth = _bit_depth(pix_fmt) if video else (_audio_bit_depth(audio) if audio else None)

    fps = None
    variable = False
    if video:
        fps = _parse_rate(video.get("r_frame_rate"))
        r = _fraction(video.get("r_frame_rate"))
        a = _fraction(video.get("avg_frame_rate"))
        variable = r is not None and a is not None and r > 0 and a > 0 and r != a

    handler = vtags.get("handler_name", "")
    encoder = tags.get("encoder", "") + " " + vtags.get("encoder", "")
    is_gopro = (
        "gopro" in handler.lower()
        or "gopro" in encoder.lower()
        or parse_gopro_name(path.name) is not None
    )

    camera_model = tags.get("model") or vtags.get("model")
    if not camera_model:
        firmware = tags.get("firmware") or vtags.get("firmware") or ""
        if firmware.startswith("H24."):
            camera_model = "HERO13 Black"

    profile, confidence = detect_color_profile(path, data) if video else ("standard", 0.0)

    return MediaInfo(
        path=str(path),
        duration_s=duration,
        width=width,
        height=height,
        fps=fps,
        video_codec=video.get("codec_name") if video else None,
        bit_depth=bit_depth,
        aspect_label=aspect_label(width, height),
        color_profile=profile,
        color_confidence=confidence,
        has_audio=audio is not None,
        audio_sample_rate=int(audio["sample_rate"]) if audio and audio.get("sample_rate") else None,
        creation_time=_parse_time(tags.get("creation_time") or vtags.get("creation_time")),
        camera_model=camera_model,
        is_gopro=is_gopro,
        variable_fps=variable,
    )


_CHANNELS: dict[tuple[str, int], int] = {}


def audio_channels(path: str | Path, default: int = 2) -> int:
    """Channel count of the first audio stream (ffprobe), cached by path and modification time.
    `default` when the file cannot be read or has no audio."""
    p = Path(path)
    try:
        key = (str(p), p.stat().st_mtime_ns)
    except OSError:
        return default
    if key not in _CHANNELS:
        proc = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=channels",
             "-of", "csv=p=0", str(p)],
            capture_output=True, text=True,
        )
        text = proc.stdout.strip().splitlines()
        _CHANNELS[key] = int(text[0]) if proc.returncode == 0 and text and text[0].isdigit() else default
    return _CHANNELS[key]
