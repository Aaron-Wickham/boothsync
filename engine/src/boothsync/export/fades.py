"""The fade curves and the intro/outro fade plan. Pure maths.

Times are master-audio seconds (negative when the video starts before the master file).
Premiere ignores keyframe easing, so every fade is written as linear keys sampled from the curve.
"""

import math
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal, TypeVar

import numpy as np

from boothsync.export.timeline import Keyframe
from boothsync.project.models import ExportSettings

Curve = Literal["equal_power", "equal_gain"]
CROSSFADE_CURVE: Curve = "equal_power"  # Task 9's #012 measurement may change this

T = TypeVar("T", float, np.ndarray)

KEY_STEP_S = 0.1


def rise(u: T, curve: Curve) -> T:
    """0 -> 1 as u goes 0 -> 1 (clamped). Falling is rise(1 - u)."""
    c = np.clip(u, 0.0, 1.0)
    s = np.sin(math.pi / 2 * c)
    out = s if curve == "equal_power" else s * s
    return float(out) if np.isscalar(u) else out  # type: ignore[return-value]


def along(v: float, curve: Curve) -> float:
    """How far (0..1) into its rise a fade is when it has reached `v` (0..1): `rise` the other way round."""
    s = min(1.0, max(0.0, v))
    return math.asin(s if curve == "equal_power" else math.sqrt(s)) / (math.pi / 2)


@dataclass(frozen=True)
class FadePlan:
    start: float  # S
    end: float  # E
    music_start: float  # M0
    music_end: float  # M1
    picture: float  # p
    room: float  # r
    cross: float  # x


def fade_plan(settings: ExportSettings, music_span: tuple[float, float], lead_s: int, tail_s: int) -> FadePlan:
    m0, m1 = music_span
    return FadePlan(
        start=m0 - lead_s,
        end=m1 + tail_s,
        music_start=m0,
        music_end=m1,
        picture=settings.picture_fade_s,
        room=settings.room_fade_s,
        cross=settings.crossfade_s,
    )


def _ramp_up(t: T, a: float, b: float, curve: Curve) -> T:
    return rise((np.asarray(t, dtype=float) - a) / (b - a) if not np.isscalar(t) else (t - a) / (b - a), curve)


def picture_opacity(t: T, p: FadePlan) -> T:
    up = _ramp_up(t, p.start, p.start + p.picture, CROSSFADE_CURVE)
    down = _ramp_up(t, p.end, p.end - p.picture, CROSSFADE_CURVE)  # 1 at E-p, 0 at E
    return np.minimum(up, down) if not np.isscalar(t) else min(up, down)


def room_gain(t: T, p: FadePlan) -> T:
    scalar = np.isscalar(t)
    c = CROSSFADE_CURVE
    tt = t if scalar else np.asarray(t, dtype=float)
    intro = np.minimum(
        _ramp_up(tt, p.start, p.start + p.room, c),
        _ramp_up(tt, p.music_start + p.cross, p.music_start, c),
    )
    outro = np.minimum(
        _ramp_up(tt, p.music_end - p.cross, p.music_end, c),
        _ramp_up(tt, p.end, p.end - p.room, c),
    )
    # intro window ends where the master takes over; outro window starts at M1 - x
    out = np.where(np.asarray(tt) < p.music_end - p.cross, intro, outro)
    return float(out) if scalar else out


def edge_ramp(t: T, sound_start: float | None, sound_end: float | None, p: FadePlan) -> T:
    """The room sound's own ramps where it starts after S or ends before E (the camera's sound doesn't
    reach the handle): up from silence over the room fade from its first moment, down to silence over
    the room fade to its last, on the same curve. 1 elsewhere, and when the sound reaches the handle (None)."""
    scalar = np.isscalar(t)
    c = CROSSFADE_CURVE
    tt = t if scalar else np.asarray(t, dtype=float)
    out = np.ones_like(tt, dtype=float) if not scalar else 1.0
    if sound_start is not None:
        out = np.minimum(out, _ramp_up(tt, sound_start, sound_start + p.room, c))
    if sound_end is not None:
        out = np.minimum(out, _ramp_up(tt, sound_end, sound_end - p.room, c))
    return float(out) if scalar else out


def master_gain(t: T, p: FadePlan) -> T:
    scalar = np.isscalar(t)
    c = CROSSFADE_CURVE
    tt = t if scalar else np.asarray(t, dtype=float)
    up = _ramp_up(tt, p.music_start, p.music_start + p.cross, c)
    down = _ramp_up(tt, p.music_end, p.music_end - p.cross, c)
    out = np.minimum(up, down)
    return float(out) if scalar else out


def fade_keys(
    fn: Callable[[float], float],
    t0: float,
    t1: float,
    to_frame: Callable[[float], int],
    scale: float = 1.0,
) -> list[Keyframe]:
    """Linear keys every 0.1 s from t0 to t1 inclusive, frames in sequence frames.

    Samples landing on an already-used frame are dropped, except the last, which replaces its
    predecessor so the end value is always present.
    """
    n = max(1, math.ceil((t1 - t0) / KEY_STEP_S - 1e-9))
    times = [t0 + i * KEY_STEP_S for i in range(n)] + [t1]
    keys: list[Keyframe] = []
    for i, t in enumerate(times):
        k = Keyframe(frame=to_frame(t), value=scale * float(fn(t)))
        if keys and k.frame == keys[-1].frame:
            if i == len(times) - 1:
                keys[-1] = k
            continue
        keys.append(k)
    return keys


def room_level(t: T, p: FadePlan, intro: float, outro: float, crowd: float = 0.0) -> T:
    """The room track's linear level: the room sound at the intro's matched gain before M1 - x and the
    outro's from there (room_gain), or the crowd under the music (crowd gain, rising and falling with
    the master over the crossfades), whichever is louder. crowd 0 = the room sound alone."""
    scalar = np.isscalar(t)
    tt = t if scalar else np.asarray(t, dtype=float)
    scale = np.where(np.asarray(tt) < p.music_end - p.cross, intro, outro)
    out = np.maximum(room_gain(tt, p) * scale, master_gain(tt, p) * crowd)
    return float(out) if scalar else out
