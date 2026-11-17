"""The edit: an ordered, contiguous list of shots over the master, plus stats and notes."""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from setcut.project.models import EditSettings, EffectKind

CutKind = Literal["start", "beat", "kick", "drop", "lock"]
ShotFlag = Literal["no_footage", "only_footage", "held_ratio", "held_unsure"]


class ShotEffect(BaseModel):
    """One effect event on a shot, clipped to it. The UI evaluates the shape (ui/src/lib/effects.ts)."""

    kind: EffectKind
    start: float
    end: float
    amount: float  # intensity / 100
    ramp: tuple[float, float] | None = None  # push_in only: (build start, drop t), the full ramp
    slice_s: float | None = None  # stutter only: the looped slice of the beat
    decay_s: float | None = None  # punch_in / pulse / flash: the UNCLIPPED decay length in seconds (end may be clipped)


class Shot(BaseModel):
    start: float
    end: float
    # a no_footage shot may carry a camera without (all of its) picture, and may repeat a neighbour's camera
    camera_id: str | None
    recording_id: str | None
    locked: bool = False
    part_id: str | None = None
    cut: CutKind
    alive: float = 0.0  # time-weighted alive of the camera over the shot (0 for no_footage)
    flags: list[ShotFlag] = Field(default_factory=list)
    effects: list[ShotEffect] = Field(default_factory=list)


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


class Edit(BaseModel):
    schema_version: Literal[1] = 1
    created_at: datetime
    seed: int
    inputs_hash: str
    effects_hash: str = ""
    settings: EditSettings
    shots: list[Shot]
    stats: EditStats
    notes: list[EditNote]
