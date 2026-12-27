"""The space colour is graded in: linear light in one set of primaries wide enough for every camera (DaVinci Wide Gamut,
published by Blackmagic Design), whatever the footage was filmed in. `into` and `out_of` undo each other: a picture
nobody has graded comes back as it was."""
from __future__ import annotations

from collections.abc import Callable
from typing import NamedTuple

import numpy as np

from boothsync.media.log_curves import (
    LOG_PROFILES, REC709, compress_gamut, oetf_709, rgb_to_xyz, shoulder, to_709, to_linear_light,
)

WIDE = ((0.8000, 0.3130), (0.1682, 0.9877), (0.0790, -0.1155))
FROM_709 = np.linalg.solve(rgb_to_xyz(WIDE), rgb_to_xyz(REC709))
TO_709 = np.linalg.inv(FROM_709)
LUMA = rgb_to_xyz(WIDE)[1]  # how bright each primary is
GREY = 0.18

_FITTED = ("gp_log", "dlog_m")  # fitted to the makers' normal pictures, not to light
_HDR_WHITE = 3.0  # how far over white the bright parts of HDR footage are taken to reach
_START, LIMIT, _POWER = 0.8, 1.25, 1.2  # compress_gamut's own
_KNEE = 0.4  # shoulder's own


class Light(NamedTuple):
    rgb: np.ndarray  # linear light, WIDE primaries, 0.18 middle grey
    white: float  # the brightest the footage can hold


# -- the log shape of it, for the controls that work as the eye sees: DaVinci Intermediate

_A, _B, _C, _M = 0.0075, 7.0, 0.07329248, 10.44426855
_LIN_CUT, _LOG_CUT = 0.00262409, 0.02740668


def to_log(x: np.ndarray) -> np.ndarray:
    return np.where(x > _LIN_CUT, (np.log2(np.maximum(x, _LIN_CUT) + _A) + _B) * _C, x * _M)


def from_log(y: np.ndarray) -> np.ndarray:
    return np.where(y > _LOG_CUT, 2.0 ** (y / _C - _B) - _A, y / _M)


# -- in and out


def _undo_oetf(v: np.ndarray) -> np.ndarray:
    return np.where(v < 0.081, v / 4.5, ((np.maximum(v, 0.081) + 0.099) / 1.099) ** (1 / 0.45))


def _undo_shoulder(y: np.ndarray, white: float) -> np.ndarray:
    if white <= 1.0:
        return y
    a = (white - _KNEE) / (1 - _KNEE)
    t = np.clip((y - _KNEE) / (1 - _KNEE), 0.0, 1.0)
    return np.where(y <= _KNEE, y, _KNEE + (white - _KNEE) * t / (a - (a - 1) * t))


def _undo_compress(lin: np.ndarray) -> np.ndarray:
    top = lin.max(axis=-1, keepdims=True)
    eased = np.where(top > 1e-9, (top - lin) / np.maximum(top, 1e-9), 0.0)
    s = (LIMIT - _START) / (((1 - _START) / (LIMIT - _START)) ** -_POWER - 1) ** (1 / _POWER)
    y = np.maximum(eased - _START, 0.0) / s
    away = np.where(eased < _START, eased, _START + s * y / (1 - y ** _POWER) ** (1 / _POWER))
    return top - away * top


def _by_formula(profile: str | None) -> bool:
    return profile in LOG_PROFILES and profile not in _FITTED


def white_of(profile: str | None, full_range: bool = False) -> float:
    """The brightest light footage filmed in `profile` can hold, once it is a normal picture."""
    if profile in LOG_PROFILES:
        return max(1.0, float(to_linear_light(profile, np.ones(1), full_range)[0]))
    return _HDR_WHITE if profile in ("hdr_hlg", "hdr_pq") else 1.0


def from_picture(picture: np.ndarray, white: float) -> Light:
    """The light behind a normal picture whose bright parts were rolled off from `white`: `out_of` undone."""
    picture = np.clip(np.asarray(picture, dtype=np.float64), 0.0, 1.0)
    return Light(behind_seen(_undo_oetf(picture), white) @ FROM_709.T, white)


def behind_seen(shown: np.ndarray, white: float) -> np.ndarray:
    """`seen_light` undone: linear Rec.709 from 0 to 1 -> the light, in Rec.709, that is shown as it."""
    return _undo_compress(_undo_shoulder(shown, white))


def into(v: np.ndarray, profile: str | None = None, full_range: bool = False,
         convert: Callable[[np.ndarray], np.ndarray] | None = None, own_file: bool = False) -> Light:
    """(..., 3) picture values as filmed in `profile` (None: normal colour). `convert`: the footage's own conversion to
    a normal picture, used where no formula says what light its values are (`own_file`: the user's file, over the formula)."""
    v = np.asarray(v, dtype=np.float64)
    if _by_formula(profile) and not own_file:
        p = LOG_PROFILES[profile]
        m = np.eye(3) + p.gamut * (to_709(p.primaries) - np.eye(3))
        top = float(to_linear_light(profile, np.ones(1), full_range)[0])
        return Light(to_linear_light(profile, v, full_range) @ m.T @ FROM_709.T, top)
    return from_picture(convert(v) if convert is not None else v, white_of(profile, full_range))


def seen_light(light: Light) -> np.ndarray:
    """What the screen shows of it, in linear Rec.709: strong colours eased in, bright light rolled off so that `white` is white."""
    return np.clip(shoulder(compress_gamut(light.rgb @ TO_709.T), light.white), 0.0, 1.0)


def out_of(light: Light) -> np.ndarray:
    """Light as a normal picture."""
    return np.clip(oetf_709(seen_light(light)), 0.0, 1.0)
