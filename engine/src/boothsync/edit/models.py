"""The edit: an ordered, contiguous list of shots over the master, plus stats and notes."""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from boothsync.project.models import EFFECT_KINDS, EditSettings, EffectKind, EffectSetting, ColourLook, Framing, Aim
from boothsync.project.grading import Grade

# hand: an edge the user placed; song: a song's start; handover: the camera on screen ran out of picture
# (between beats too: a cut off the beat beats a black screen); hold: no camera has picture, a frame holds;
# continue: not a cut. The camera before carries on into its next file (a GoPro chapter): one shot to the
# viewer, kept as its own record only because every clip of the export is cut from one file
CutKind = Literal["start", "beat", "kick", "drop", "lock", "hand", "song", "handover", "hold", "continue"]
RateLevel = Literal["section", "kind", "song", "set"]  # the settings level a cut's rate came from
ShotFlag = Literal["no_footage", "only_footage", "held_ratio", "held_unsure", "held_frame"]


MotionStyle = Literal["aim", "pan", "snap", "pulse", "whip", "flash", "shake", "light", "split"]
# events that change the light or colour, not the framing: no scale, no window
NO_ZOOM_STYLES = ("flash", "light", "split")


class MotionKey(BaseModel):
    t: float  # master seconds
    scale: float
    x: float = 0.5  # the window's centre across the picture (0 = left edge)
    y: float = 0.5  # ... and down it (0 = top edge)


class ShotEffect(BaseModel):
    """One effect event on a shot, clipped to it. The UI evaluates the shape (ui/src/lib/effects.ts).
    A cut holding a drop past its start carries two Motion events (before the drop, from the drop)."""

    kind: EffectKind
    start: float
    end: float
    amount: float  # motion: z, the zoom amount (the scale difference)
    scale_from: float | None = None  # scale at the shot's start (1.0 or 1 + amount)
    scale_to: float | None = None  # scale at the shot's end
    # what shapes the event beyond a straight zoom about the middle (None = that plain zoom): "aim" (zoom toward the DJ), "pan" (a wide drifting sideways), "snap" (a quick
    # zoom on a drop's hit), "pulse" (a push on every beat), "whip" (a fast move into or out of a drop),
    # "flash" (a white flash into a drop: no Motion, scale_from / scale_to None, `amount` its peak 0-1),
    # "shake" (handheld), "light" (a flash on a drop or one of a strobe's: as "flash"), "split" (the colours
    # pulled apart on a drop's hit, back together by the event's end; only the MP4 draws it)
    style: MotionStyle | None = None
    # the event's path when it is more than one straight line, or the window moves: straight lines
    # through these (time, scale, window centre x / y as fractions of the picture, 0.5 = the middle).
    # Interpolate scale and x / y linearly; scale >= 1 and the window stays inside the picture at every key
    keys: list[MotionKey] | None = None
    # the export draws this event's keys as one unbroken line (placed from MotionParams); without it each
    # stretch between two keys ends a frame early, as edits from before were exported
    joined: bool = Field(default=False, exclude_if=lambda v: not v)


class Shot(BaseModel):
    start: float
    end: float
    # a no_footage shot may carry a camera without (all of its) picture, and may repeat a neighbour's camera
    camera_id: str | None
    recording_id: str | None
    locked: bool = False
    part_id: str | None = None
    cut: CutKind
    # the beats per shot that placed this shot's start (a beat cut, or one nudged onto a kick) and
    # the level it came from; None for a forced, start, lock or hand cut, and for every shot of an
    # edit saved before Phase 4b
    rate: int | None = None
    level: RateLevel | None = None
    alive: float = 0.0  # time-weighted alive of the camera over the shot (0 for no_footage)
    # a stretch handed over to this camera because the cut's own had no picture there (boothsync.edit.picture)
    stand_in: bool = Field(default=False, exclude_if=lambda v: not v)
    flags: list[ShotFlag] = Field(default_factory=list)
    effects: list[ShotEffect] = Field(default_factory=list)
    motion: EffectSetting | None = None  # this cut's own Motion (set_motion); None = from the settings
    # the zoom direction a locked cut or one with its own Motion keeps (set when effects are placed), so a
    # re-cut around it never flips it; None for every other cut (its direction follows the drops)
    zoom_dir: Literal["in", "out"] | None = None
    # this cut's own colour, over its section's and camera's (set_colour); None = nothing of its own
    grade: Grade | None = Field(default=None, exclude_if=lambda v: v is None)
    grade_to: Grade | None = Field(default=None, exclude_if=lambda v: v is None)  # what `grade` has become at its end; None = the same all through
    look: ColourLook | None = Field(default=None, exclude_if=lambda v: v is None)
    aim: Aim | None = Field(default=None, exclude_if=lambda v: v is None)  # where this cut of a 360 angle looks; None = as its angle does
    framing: Framing | None = None  # this shot's own vertical crop; None = the camera's (vertical edits only)
    # a held frame (flag held_frame): where no camera has picture, the recording's frame at this many seconds
    # in holds still for the whole shot; None for every shot with picture
    hold: float | None = None

    @property
    def coloured(self) -> bool:
        """It has a colour of its own."""
        return self.grade is not None or self.grade_to is not None or self.look is not None

    @field_validator("effects", mode="before")
    @classmethod
    def _drop_removed_kinds(cls, v):
        """An edit saved by 2c may carry flash, punch_in / pulse / stutter / push_in events: dropped (re-placed on view).
        An event saved with the punch-ins' "punch" style reads as a plain zoom."""
        if isinstance(v, list):
            v = [e for e in v if not isinstance(e, dict) or e.get("kind") in EFFECT_KINDS]
            return [{**e, "style": None} if isinstance(e, dict) and e.get("style") == "punch" else e for e in v]
        return v


class CameraShare(BaseModel):
    camera_id: str
    target: float  # fraction 0-1
    actual: float  # fraction 0-1 of the set's duration
    no_footage_s: float = 0.0


class EditStats(BaseModel):
    alive: int  # 0-100
    shots: int
    median_shot_beats: float
    shares: list[CameraShare]


class EditNote(BaseModel):
    code: str
    text: str
    camera_id: str | None = None


class Reroll(BaseModel):
    """A range the user re-cut, and the seed it was made again from."""

    start: float
    end: float
    seed: int


class Edit(BaseModel):
    schema_version: Literal[1] = 1
    created_at: datetime
    seed: int
    # the ranges re-cut since the edit was made, in order: made again over the seed's cuts (each
    # from its own seed) whenever the edit is, so an update keeps the picks (`seed` stays the edit's)
    rerolls: list[Reroll] = Field(default_factory=list)
    inputs_hash: str
    effects_hash: str = ""
    settings: EditSettings
    shots: list[Shot]
    stats: EditStats
    notes: list[EditNote]
