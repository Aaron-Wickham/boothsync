"""What the Colour step saves: a grade is a set of moves from "as it is", so an empty one changes nothing. The whole
set's and a camera's add up (boothsync.grade_tools.stack)."""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Amount = Annotated[float, Field(ge=-100, le=100, allow_inf_nan=False)]
Share = Annotated[float, Field(ge=0, le=100, allow_inf_nan=False)]
Unit = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]

WHEELS = ("shadows", "midtones", "highlights", "everything")
CURVES = ("light", "red", "green", "blue")


Tool = Literal["light", "wheels", "curves", "colours", "areas", "detail"]
AREAS_MOST = 4
_LIGHT = ("exposure", "contrast", "highlights", "shadows", "whites", "blacks", "temperature", "tint", "saturation", "vibrance")


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _keys(tool: Tool) -> tuple[str, ...]:
    return _LIGHT if tool == "light" else ("curves", "hues") if tool == "curves" else (tool,)


class Wheel(Strict):
    """How far the dot is from the middle (1: the edge; right is red, and hue goes round against the clock), and the level."""

    x: float = Field(default=0.0, ge=-1, le=1, allow_inf_nan=False)
    y: float = Field(default=0.0, ge=-1, le=1, allow_inf_nan=False)
    level: Amount = 0.0


class OneColour(Strict):
    """A colour picked out of the picture and moved. `hue`: degrees round Oklab."""

    hue: float = Field(ge=0, lt=360, allow_inf_nan=False)
    shade: Amount = 0.0
    saturation: Amount = 0.0
    brightness: Amount = 0.0
    range: Share = 40.0


class Detail(Strict):
    """Drawn on the finished picture (boothsync.detail). Sharpen below 0 softens."""

    sharpen: Amount = 0.0
    noise: Share = 0.0
    grain: Share = 0.0
    fade: Share = 0.0
    vignette: Share = 0.0


class LightMoves(Strict):
    """The Light tool's controls."""

    exposure: float = Field(default=0.0, ge=-3, le=3, allow_inf_nan=False)  # stops
    contrast: Amount = 0.0
    highlights: Amount = 0.0
    shadows: Amount = 0.0
    whites: Amount = 0.0
    blacks: Amount = 0.0
    temperature: Amount = 0.0
    tint: Amount = 0.0
    saturation: float = Field(default=100.0, ge=0, le=200, allow_inf_nan=False)
    vibrance: Amount = 0.0

    @property
    def light_plain(self) -> bool:
        """They are as on a new camera."""
        return all(getattr(self, n) == type(self).model_fields[n].default for n in _LIGHT)


class Area(LightMoves):
    """A part of the camera's picture with light of its own, added to the grade's (boothsync.areas). Places and sizes are
    shares of the picture's width and height; a gradient is all there above its middle and gone `h` further down."""

    shape: Literal["oval", "rectangle", "gradient"]
    x: float = Field(default=0.5, ge=-0.5, le=1.5, allow_inf_nan=False)
    y: float = Field(default=0.5, ge=-0.5, le=1.5, allow_inf_nan=False)
    w: float = Field(default=0.4, ge=0.02, le=3, allow_inf_nan=False)
    h: float = Field(default=0.4, ge=0.02, le=3, allow_inf_nan=False)
    angle: float = Field(default=0.0, ge=-180, le=180, allow_inf_nan=False)  # degrees, with the clock
    soft: Share = 50.0
    outside: bool = False  # everything but the shape
    # where the DJ's head was with the area here: it goes as far as they do (boothsync.follow). Left out when it doesn't:
    # what was saved with an area before there was this must not read as changed
    follow: tuple[Unit, Unit] | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def _goes(self):
        if self.shape == "gradient":  # it has no spot to be on somebody
            self.follow = None
        return self

    @property
    def grade(self) -> Grade:
        return Grade(**{n: getattr(self, n) for n in _LIGHT})


class Grade(LightMoves):
    wheels: dict[Literal["shadows", "midtones", "highlights", "everything"], Wheel] = Field(default_factory=dict)
    # points (from, to) in the picture's own values; none: a straight line
    curves: dict[Literal["light", "red", "green", "blue"], list[tuple[Unit, Unit]]] = Field(default_factory=dict)
    # the same over the hues, which go round: (hue, move), 0.5 leaves a colour as it is
    hues: dict[Literal["shade", "saturation", "brightness"], list[tuple[Unit, Unit]]] = Field(default_factory=dict)
    colours: dict[Literal["red", "skin", "yellow", "green", "blue", "purple", "picked"], OneColour] = Field(default_factory=dict)
    areas: list[Area] = Field(default_factory=list, max_length=AREAS_MOST)
    detail: Detail = Field(default_factory=Detail)
    off: list[Tool] = Field(default_factory=list)  # tools switched off to compare: kept, and drawn nowhere

    @field_validator("curves")
    @classmethod
    def _curves(cls, curves):
        for points in curves.values():
            if not 2 <= len(points) <= 16:
                raise ValueError("a curve has 2 to 16 points")
            if any(b[0] - a[0] < 0.004 for a, b in zip(points, points[1:], strict=False)):
                raise ValueError("a curve's points go left to right")
        return {k: v for k, v in curves.items() if list(v) != [(0.0, 0.0), (1.0, 1.0)]}

    @field_validator("hues")
    @classmethod
    def _hues(cls, hues):
        for points in hues.values():
            if not 2 <= len(points) <= 16:
                raise ValueError("a curve has 2 to 16 points")
            if any(b[0] - a[0] < 0.004 for a, b in zip(points, [*points[1:], (points[0][0] + 1, 0)], strict=True)):
                raise ValueError("a curve's points go left to right")
        return {k: v for k, v in hues.items() if any(y != 0.5 for _, y in v)}

    @field_validator("wheels")
    @classmethod
    def _wheels(cls, wheels):
        return {k: v for k, v in wheels.items() if v != Wheel()}

    @field_validator("colours")
    @classmethod
    def _colours(cls, colours):
        return {k: v for k, v in colours.items() if v.shade or v.saturation or v.brightness}

    @model_validator(mode="after")
    def _off(self) -> Grade:
        """Only a tool that does something can be off."""
        new = Grade.model_construct()
        used = [t for t in dict.fromkeys(self.off) if any(getattr(self, k) != getattr(new, k) for k in _keys(t))]
        if used != self.off:
            self.off = used
        return self

    @property
    def plain(self) -> bool:
        return self == Grade()

    @property
    def moves_colour(self) -> bool:
        """It does something to the whole picture besides Detail."""
        new = Grade()
        return any(getattr(self, k) != getattr(new, k) for k in type(self).model_fields if k not in ("areas", "detail", "off"))

    @property
    def live(self) -> Grade:
        """Without the tools that are off, and the areas nothing was done in yet."""
        g = Grade.model_validate(self.model_dump(exclude={"off", *(k for t in self.off for k in _keys(t))})) if self.off else self
        return g.model_copy(update={"areas": [a for a in g.areas if not a.light_plain]}) if any(a.light_plain for a in g.areas) else g


AutoState = Literal["leads", "matched", "light_only", "alone", "needs_look"]


class AutoCamera(Strict):
    """What Auto grade wrote on a camera: a control that says something else since was changed by hand."""

    state: AutoState
    wrote: Grade = Field(default_factory=Grade)
    held_dark: bool = False  # its darks were lifted as far as its 8-bit log allows


class AutoGrade(Strict):
    version: Literal[1] = 1
    reference_id: str | None = None  # the camera the others were brought to
    chosen: bool = False  # picked by the user, not by the app
    matched: bool = False  # Match colour was on before it: it comes back when Auto grade is removed
    cameras: dict[str, AutoCamera] = Field(default_factory=dict)
    lights_kept: bool = Field(default=False, exclude_if=lambda v: not v)  # the user moved or joined the stretches of light: they aren't looked for again


class ColourFile(Strict):
    """A colour file of the user's, kept in the project's `colour` folder (boothsync.look_files)."""

    id: str = Field(pattern="^[0-9a-f]{12}$")
    name: str
    # what the file expects to be given: a log curve, or null for normal colour; and whether that was certain
    made_for: str | None = None
    sure: bool = True
