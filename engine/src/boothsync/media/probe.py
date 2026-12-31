from __future__ import annotations

import logging
import math
import re
from datetime import datetime
from fractions import Fraction
from pathlib import Path

from boothsync.media import insv, seam, sphere
from boothsync.media.camera_notes import camera_notes
from boothsync.media.color import colour_facts, dolby_vision
from boothsync.media.ffmpeg import FFmpegError, run_ffprobe
from boothsync.media.gopro import parse_gopro_name
from boothsync.project.models import Fps, MediaInfo

log = logging.getLogger(__name__)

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


def _color_tag(video: dict | None, key: str) -> str | None:
    """A colour tag, or None when the file leaves it out ("unknown", "reserved")."""
    v = (video or {}).get(key)
    return v if isinstance(v, str) and v not in ("", "unknown", "reserved", "unspecified") else None


def _duration(*values: object) -> float:
    """The first value that reads as a finite, positive number of seconds, else 0: ffprobe writes
    "N/A" for a length it does not know (a stream copy cut short, some live recordings)."""
    for v in values:
        try:
            x = float(v)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        if math.isfinite(x) and x > 0:
            return x
    return 0.0


class CantUse(FFmpegError):
    """A video BoothSync can't use as it is. `why`: what to say after the file's name, with what to do."""

    def __init__(self, why: str):
        super().__init__(why)
        self.why = why


def _refuse(video: dict) -> None:
    """Raise CantUse for a picture that would come out wrong or not at all."""
    codec = video.get("codec_name")
    if codec == "prores_raw":
        raise CantUse("is ProRes RAW. Export it as ProRes 422 HQ from Final Cut Pro, then add that")
    if codec in (None, "unknown", "none"):  # ffprobe has no reader for it
        raise CantUse("is in a format BoothSync can't read. Convert it to MP4, then add that")
    dovi = dolby_vision(video)
    # its picture is in Dolby's own colours, with no ordinary video inside
    if dovi is not None and dovi[0] == 5:
        raise CantUse("is Dolby Vision only. Export it as HDR10, HLG or normal video, then add that")


def _pixel_aspect(video: dict) -> Fraction:
    """How much wider than tall a stored pixel is shown; 1 when the file doesn't say."""
    try:
        num, den = (int(x) for x in str(video.get("sample_aspect_ratio") or "").split(":"))
        shape = Fraction(num, den)
    except (ValueError, ZeroDivisionError):
        return Fraction(1)
    # beyond these it is a broken note, not a lens; within a hair of square is square
    return shape if Fraction(1, 4) <= shape <= 4 and abs(shape - 1) > Fraction(1, 200) else Fraction(1)


_FIRST_HALF = {"tt": "top", "bt": "top", "bb": "bottom", "tb": "bottom"}  # ffprobe: stored first, then shown first


def _rotation(video: dict) -> int:
    """Degrees the picture is turned for display (0, 90, 180 or 270), from the stream's display
    matrix (phones) or the older `rotate` tag."""
    raw: object = None
    for side in video.get("side_data_list") or []:
        if "rotation" in side:
            raw = side["rotation"]
            break
    if raw is None:
        raw = {k.lower(): v for k, v in (video.get("tags") or {}).items()}.get("rotate")
    try:
        deg = round(float(raw))  # type: ignore[arg-type]
    except (TypeError, ValueError, OverflowError):
        return 0
    return deg % 360 if deg % 90 == 0 else 0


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

    duration = _duration(fmt.get("duration"), (video or {}).get("duration"), (audio or {}).get("duration"))
    width = int(video["width"]) if video else 0
    height = int(video["height"]) if video else 0
    shape = Fraction(1)
    stored = None
    if video:
        _refuse(video)
        shape = _pixel_aspect(video)
        if shape != 1:
            stored = (width, height)
            width = max(2, 2 * round(width * shape / 2))
    if video and _rotation(video) in (90, 270):
        # Portrait phone footage is stored lying down with a turn in its metadata: report the size
        # it is shown at (ffmpeg and Premiere both apply the turn), so every user sizes it upright.
        width, height = height, width
        shape = 1 / shape
        stored = stored and (stored[1], stored[0])
    pix_fmt = (video or {}).get("pix_fmt") or ""
    bit_depth = _bit_depth(pix_fmt) if video else (_audio_bit_depth(audio) if audio else None)

    fps = None
    variable = False
    halves = None
    if video:
        fps = _parse_rate(video.get("r_frame_rate"))
        r = _fraction(video.get("r_frame_rate"))
        a = _fraction(video.get("avg_frame_rate"))
        halves = _FIRST_HALF.get(video.get("field_order") or "")
        if halves and r is not None and a is not None and a > 0 and r == 2 * a:
            fps, r = _parse_rate(video.get("avg_frame_rate")), a  # it counts the halves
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
        else:
            camera_model = camera_notes(path).gopro_model

    channels = (audio or {}).get("channels")

    info = MediaInfo(
        path=str(path),
        duration_s=duration,
        width=width,
        height=height,
        fps=fps,
        video_codec=video.get("codec_name") if video else None,
        bit_depth=bit_depth,
        aspect_label=aspect_label(width, height),
        **colour_facts(path, data),
        has_audio=audio is not None,
        audio_sample_rate=int(audio["sample_rate"]) if audio and audio.get("sample_rate") else None,
        creation_time=_parse_time(tags.get("creation_time") or vtags.get("creation_time") or tags.get("modification_date")),
        camera_model=camera_model,
        is_gopro=is_gopro,
        variable_fps=variable,
        audio_channels=channels if isinstance(channels, int) and channels > 0 else None,
        color_transfer=_color_tag(video, "color_transfer"),
        color_primaries=_color_tag(video, "color_primaries"),
        pixel_aspect=None if shape == 1 else f"{shape.numerator}:{shape.denominator}",
        stored_size=stored,
        interlaced=halves,
    )
    if video is not None and path.suffix.lower() == ".insv":
        both = [s for s in streams if s.get("codec_type") == "video" and (s.get("disposition") or {}).get("attached_pic") != 1]
        return _two_lenses(info, [(int(s["width"]), int(s["height"])) for s in both], [float(s["duration"]) for s in both if s.get("duration")])
    round_it = video is not None and shape == 1 and sphere.looks_like_sphere(path, video, width, height, duration)
    return sphere.as_sphere(info) if round_it else info


def _two_lenses(info: MediaInfo, sizes: list[tuple[int, int]], lengths: list[float]) -> MediaInfo:
    """Insta360's own file, as the 360 picture its two lenses make: as long as both have one."""
    path = Path(info.path)
    half = insv.other_half(path)
    try:
        lenses, name = insv.lenses_of(path, sizes)
    except insv.NotReadable as exc:
        log.info("%s: its lenses can't be read: %s", path, exc)
        if half is not None and len(sizes) == 1 and sizes[0][0] == sizes[0][1] and not half[1].is_file():
            raise CantUse(f"is one lens of two. Put {half[1].name} in the same folder, then add it again") from exc
        raise CantUse("is 360 footage BoothSync can't put together. Export it as MP4 from Insta360's app, then add that") from exc
    if lenses.other is not None:  # the other lens's picture has to be there, and as long
        other = path.with_name(lenses.other)
        try:
            there = run_ffprobe(other)
            v = next(s for s in there["streams"] if s.get("codec_type") == "video")
            lengths = [*lengths, float(v.get("duration") or there["format"]["duration"])]
            ok = (int(v["width"]), int(v["height"])) == sizes[0] and abs(float(there["format"]["duration"]) - info.duration_s) <= 2.0
        except (FFmpegError, OSError, KeyError, ValueError, StopIteration):
            ok = False
        if not ok:
            raise CantUse(f"needs {other.name}, and that one can't be read or isn't as long. Copy both from the card again")
    short = min(lengths, default=info.duration_s)
    if short < info.duration_s - 0.2:
        info = info.model_copy(update={"duration_s": short})
    lenses = seam.fitted(str(path), lenses, info.duration_s)
    return sphere.as_sphere(info.model_copy(update={"width": 2 * lenses.side, "height": lenses.side, "lenses": lenses, "camera_model": name or info.camera_model,
                                                    "pixel_aspect": None, "stored_size": None}))


_CHANNELS: dict[tuple[str, int], int] = {}


def audio_channels(path: str | Path, default: int = 2) -> int:
    """Channel count of the first audio stream, cached by path and modification time (successful
    probes only). `default` when the file cannot be read or has no audio."""
    p = Path(path)
    try:
        key = (str(p), p.stat().st_mtime_ns)
    except OSError:
        return default
    if key not in _CHANNELS:
        try:
            streams = run_ffprobe(p)["streams"]
        except (FFmpegError, KeyError, ValueError):
            return default
        audio = next((st for st in streams if st.get("codec_type") == "audio"), None)
        if audio is None or not isinstance(audio.get("channels"), int):
            return default
        _CHANNELS[key] = audio["channels"]
    return _CHANNELS[key]


_PICTURE_S: dict[tuple[str, int], float] = {}


def picture_seconds(path: str | Path) -> float:
    """How long the file's picture runs, cached by path and modification time (successful probes only). The file's own
    length (MediaInfo.duration_s) counts its sound too, which often runs on for a moment. 0: not known."""
    p = Path(path)
    try:
        key = (str(p), p.stat().st_mtime_ns)
        if key not in _PICTURE_S:
            video = next((s for s in run_ffprobe(p)["streams"] if s.get("codec_type") == "video"
                          and (s.get("disposition") or {}).get("attached_pic") != 1), {})
            _PICTURE_S[key] = _duration(video.get("duration"))
        return _PICTURE_S[key]
    except (OSError, FFmpegError, KeyError, ValueError):
        return 0.0
