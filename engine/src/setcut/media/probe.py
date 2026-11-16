from __future__ import annotations

import math
import re
from datetime import datetime
from pathlib import Path

from setcut.media.ffmpeg import run_ffprobe
from setcut.project.models import Fps, MediaInfo

_ASPECTS = {"16:9": 16 / 9, "4:3": 4 / 3, "8:7": 8 / 7, "9:16": 9 / 16, "1:1": 1.0}
_GOPRO_NAME = re.compile(r"^(G[HX]\d{2}\d{4}|GOPR\d{4}|GP\d{2}\d{4})", re.IGNORECASE)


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
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)

    tags = {k.lower(): v for k, v in (fmt.get("tags") or {}).items()}
    vtags = {k.lower(): v for k, v in ((video or {}).get("tags") or {}).items()}

    duration = float(fmt.get("duration") or (video or audio or {}).get("duration") or 0.0)
    width = int(video["width"]) if video else 0
    height = int(video["height"]) if video else 0
    pix_fmt = (video or {}).get("pix_fmt") or ""
    bit_depth = (10 if "10" in pix_fmt else 8) if video else None

    fps = None
    variable = False
    if video:
        fps = _parse_rate(video.get("r_frame_rate"))
        variable = video.get("r_frame_rate") != video.get("avg_frame_rate")

    handler = vtags.get("handler_name", "")
    encoder = tags.get("encoder", "") + " " + vtags.get("encoder", "")
    is_gopro = (
        "gopro" in handler.lower()
        or "gopro" in encoder.lower()
        or bool(_GOPRO_NAME.match(path.name))
    )

    camera_model = tags.get("model") or vtags.get("model")
    if not camera_model:
        firmware = tags.get("firmware") or vtags.get("firmware") or ""
        if firmware.startswith("H24."):
            camera_model = "HERO13 Black"

    return MediaInfo(
        path=str(path),
        duration_s=duration,
        width=width,
        height=height,
        fps=fps,
        video_codec=video.get("codec_name") if video else None,
        bit_depth=bit_depth,
        aspect_label=aspect_label(width, height),
        color_profile="standard",  # Task 4: media.color.detect_color_profile
        color_confidence=0.0,
        has_audio=audio is not None,
        audio_sample_rate=int(audio["sample_rate"]) if audio and audio.get("sample_rate") else None,
        creation_time=_parse_time(tags.get("creation_time") or vtags.get("creation_time")),
        camera_model=camera_model,
        is_gopro=is_gopro,
        variable_fps=variable,
    )
