"""A sequence description the XML writer can render. Knows nothing about BoothSync projects.

All times are integer frames at the sequence rate.
"""

import bisect
from typing import Literal

from pydantic import BaseModel, Field

from boothsync.project.grading import Grade
from boothsync.project.models import ColourLook, Fps, Lenses, View, standard_fps


class Rate(BaseModel):
    timebase: int
    ntsc: bool


def rate_of(fps: Fps) -> Rate:
    """30000/1001 -> 30 NTSC; 25/1 -> 25 straight. Another spelling of a standard rate
    (2997/100, 5994/100) reads as that rate, so the timebase Premiere plays at is the one the
    frames were counted at."""
    fps = standard_fps(fps) or fps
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
    hdr: Literal["hlg", "pq"] | None = Field(default=None, exclude_if=lambda v: v is None)
    matrix: str | None = Field(default=None, exclude_if=lambda v: v is None)  # to read it with, when it names none
    stored_size: tuple[int, int] | None = Field(default=None, exclude_if=lambda v: v is None)  # squeezed pixels: MediaInfo's
    interlaced: Literal["top", "bottom"] | None = Field(default=None, exclude_if=lambda v: v is None)
    sphere: bool = Field(default=False, exclude_if=lambda v: not v)  # 360: an item shows its `view` of it, width x height
    lenses: Lenses | None = Field(default=None, exclude_if=lambda v: v is None)  # ... which the file has as its two lenses filmed it
    # the time of its recording its first frame is from (a later file of a long one, a held frame): where the DJ is then
    starts: float = Field(default=0.0, exclude_if=lambda v: v == 0.0)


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
    # an S-curve around middle grey (boothsync.looks.s_curve): drawn by BoothSync, never in the XML (Premiere's
    # own Contrast works another way)
    contrast: float = Field(default=0.0, exclude_if=lambda v: v == 0.0)


class CutColour(BaseModel):
    """What a section and a cut add to a camera's colour: their grades, the section's first, and the look over both."""

    grades: list[Grade] = []
    look: ColourLook | None = None
    # what `grades` have become at the cut's end, and the cut's first frame and the one after its last on the timeline
    to: list[Grade] | None = Field(default=None, exclude_if=lambda v: v is None)
    over: tuple[int, int] | None = Field(default=None, exclude_if=lambda v: v is None)


class Turn(BaseModel):
    """Where a 360 item looks at frame `at` of its file (in the sequence's frames); between two, in a straight line. `yaw` goes on
    past 180."""

    at: float
    yaw: float
    pitch: float
    roll: float = 0.0
    fov: float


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
    # the log curve its camera filmed in (the maker's name): an editor gets a note and a colour file for it
    log: str | None = Field(default=None, exclude_if=lambda v: v is None)
    # what its section and its cut add: drawn in the MP4 (boothsync.grade)
    colour: CutColour | None = Field(default=None, exclude_if=lambda v: v is None)
    # the colour file it takes, saved beside the export (its name without ".cube"), and no Lumetri numbers with it
    colour_file: str | None = Field(default=None, exclude_if=lambda v: v is None)
    # it is graded: that file is all of its colour
    graded: bool = Field(default=False, exclude_if=lambda v: not v)
    # sound from this pair of its file's channels (0-based); None: the file as it is
    first_channel: int | None = Field(default=None, exclude_if=lambda v: v is None)
    # where it looks in a 360 file (boothsync.media.sphere)
    view: View | None = Field(default=None, exclude_if=lambda v: v is None)
    # ... and which way it turns, when it doesn't hold still (boothsync.aim); `view` is where it starts
    turns: list[Turn] = Field(default=[], exclude_if=lambda v: not v)
    # False: on the timeline but switched off, for an editor to switch on
    enabled: bool = Field(default=True, exclude_if=lambda v: v)


def view_at(item: ClipItem, frame: float) -> View:
    """Where the item looks at frame `frame` of its file."""
    if not item.turns:
        return item.view or View()
    i = bisect.bisect_right(item.turns, frame, key=lambda x: x.at)
    a, z = item.turns[max(0, i - 1)], item.turns[min(i, len(item.turns) - 1)]
    k = (frame - a.at) / (z.at - a.at) if 0 < i < len(item.turns) else 0.0
    return View(yaw=(a.yaw + (z.yaw - a.yaw) * k + 180) % 360 - 180, pitch=a.pitch + (z.pitch - a.pitch) * k, roll=a.roll + (z.roll - a.roll) * k,
                fov=a.fov + (z.fov - a.fov) * k)


# Premiere's clip Level goes no higher than this (+12 dB)
LEVEL_MAX = 3.98109


class Marker(BaseModel):
    frame: int
    name: str
    comment: str = ""
    # what the marker stands for; never written to the XML, it lets the export say what it carries
    kind: Literal["colour", "song", "drop", "section", "gap", ""] = ""


class Transition(BaseModel):
    """A dip to white centred on the V1 cut at `frame`, up to `frames` each side (a flash into a drop).
    Written where V1 has a cut there and both files have the frames beyond it (shortened to what they
    have; left out without any)."""

    frame: int
    frames: int
    kind: Literal["dip_white"] = "dip_white"


class Light(BaseModel):
    """A light over the picture (Motion's events that aren't a move), at `amount` (0-1) on `frame` and gone
    `frames` later, in a straight line. "drop_in" (the flash into a drop) and "light" (a flash on a drop, one of a
    strobe's) are white; "split" pulls the colours apart. The MP4 draws all of them (export/render.py). The
    editors get the white ones as a white still on the track above, fading out (`flash_items`; a "drop_in" is a
    Dip to White in the XML where the cut has room for one); a "split" is not carried."""

    frame: int
    frames: int
    amount: float
    kind: Literal["drop_in", "light", "split"]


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
    transitions: list[Transition] = []  # on V1
    lights: list[Light] = []
