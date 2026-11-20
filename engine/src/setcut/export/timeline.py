"""A sequence description the XML writer can render. Knows nothing about MultiCut projects.

All times are integer frames at the sequence rate.
"""

from typing import Literal

from pydantic import BaseModel

from setcut.project.models import Fps


class Rate(BaseModel):
    timebase: int
    ntsc: bool


def rate_of(fps: Fps) -> Rate:
    """30000/1001 -> 30 NTSC; 25/1 -> 25 straight."""
    ntsc = fps.den == 1001
    return Rate(timebase=round(fps.value * (1.001 if ntsc else 1)), ntsc=ntsc)


class Media(BaseModel):
    """One file; `id` is unique per file in the document."""

    id: str
    path: str
    duration: int
    width: int | None = None
    height: int | None = None
    audio_channels: int = 0


class Keyframe(BaseModel):
    """`point` (dx, dy) is used instead of `value` for position keys."""

    frame: int
    value: float = 0.0
    point: tuple[float, float] | None = None


class Param(BaseModel):
    """scale in %, opacity 0-100, level linear gain (1.0 = 0 dB). `value` is used when no keys.

    position is the offset from the frame's centre in sequence pixels, (dx, dy); it uses
    `point` (and the keys' `point`) instead of `value`."""

    name: Literal["scale", "opacity", "level", "position"]
    value: float = 0.0
    point: tuple[float, float] | None = None
    keys: list[Keyframe] = []


class Lumetri(BaseModel):
    """A Lumetri Color's Basic Correction, as Premiere imports it from XML: Temperature and Tint
    (-300..300, the panel shows -100..100) and Exposure (stops, -7..7)."""

    temperature: float = 0.0
    tint: float = 0.0
    exposure: float = 0.0


class ClipItem(BaseModel):
    """`end` is exclusive; `src_out - src_in == end - start`. `rec_id`: the recording a video item
    shows (for per-camera colour); `lumetri`: its colour correction."""

    name: str
    media_id: str
    start: int
    end: int
    src_in: int
    src_out: int
    params: list[Param] = []
    rec_id: str | None = None
    lumetri: Lumetri | None = None


# Premiere's clip Level goes no higher than this (+12 dB)
LEVEL_MAX = 3.98109


class Marker(BaseModel):
    frame: int
    name: str
    comment: str = ""
    # what the marker stands for; never written to the XML, it lets the export say what it carries
    kind: Literal["colour", "song", "drop", "section", "gap", ""] = ""


class ExportSequence(BaseModel):
    name: str
    width: int
    height: int
    rate: Rate
    duration: int
    video: list[list[ClipItem]] = []
    audio: list[list[ClipItem]] = []
    media: list[Media] = []
    markers: list[Marker] = []
