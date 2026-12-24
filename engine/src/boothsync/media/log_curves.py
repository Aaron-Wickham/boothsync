"""Flat (log) camera colour turned back into normal colour (Rec.709), from the makers' published maths.

A log camera squeezes the whole range of light into the file with a curve of its own, in a wide set of
colours of its own. `to_normal` undoes both: the file's value -> linear light -> the wide colours to
Rec.709's -> bright light rolled off instead of clipped -> the normal display curve.

Where each comes from:
- S-Log3 / S-Gamut3.Cine and S-Log2 / S-Gamut (Sony), V-Log / V-Gamut (Panasonic), Canon Log 2 and 3 /
  Cinema Gamut (Canon, v1.2), D-Log / D-Gamut (DJI white paper, 2017), Apple Log / Rec.2020 (Apple): the
  published formulas.
- GP-Log2 (GoPro Labs): the published curve, base 600, with GoPro's own +1.8 stops.
- GP-Log (HERO12 / HERO13): GoPro publishes a LUT, not a formula. Base 400 with the same +1.8 stops looks
  right on real HERO13 footage: approximate.
- D-Log M, and any log curve without a formula here: a gentle generic curve: approximate. The maker's own
  colour file (media/color.py) is better.

A file value `v` is what ffmpeg hands over: 0 to 1 over the file's own range. The makers who give code
values (Sony, Panasonic, Canon, DJI) count them over the whole 0 to 1023, so a video-range file is put back
on that scale first.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

VERSION = 1  # raised when the maths changes: made files carry it in their names

D65 = (0.3127, 0.3290)
REC709 = ((0.640, 0.330), (0.300, 0.600), (0.150, 0.060))
REC2020 = ((0.708, 0.292), (0.170, 0.797), (0.131, 0.046))
S_GAMUT = ((0.730, 0.280), (0.140, 0.855), (0.100, -0.050))
S_GAMUT3_CINE = ((0.766, 0.275), (0.225, 0.800), (0.089, -0.087))
V_GAMUT = ((0.730, 0.280), (0.165, 0.840), (0.100, -0.030))
CINEMA_GAMUT = ((0.740, 0.270), (0.170, 1.140), (0.080, -0.100))
D_GAMUT = ((0.710, 0.310), (0.210, 0.880), (0.090, -0.080))

Primaries = tuple[tuple[float, float], tuple[float, float], tuple[float, float]]
Curve = Callable[[np.ndarray], np.ndarray]


def rgb_to_xyz(primaries: Primaries) -> np.ndarray:
    """The matrix from linear RGB with these primaries and a D65 white to XYZ."""
    p = np.array([[x / y, 1.0, (1 - x - y) / y] for x, y in primaries]).T
    wx, wy = D65
    white = np.array([wx / wy, 1.0, (1 - wx - wy) / wy])
    return p * np.linalg.solve(p, white)


def to_709(primaries: Primaries) -> np.ndarray:
    return np.linalg.solve(rgb_to_xyz(REC709), rgb_to_xyz(primaries))


# -- curves: the maker's value (0-1) -> linear light, 0.18 = middle grey ---------------------------


def _slog3(y: np.ndarray) -> np.ndarray:
    cut = 171.2102946929 / 1023
    return np.where(y >= cut, 10 ** ((y * 1023 - 420) / 261.5) * 0.19 - 0.01,
                    (y * 1023 - 95) * 0.01125 / (171.2102946929 - 95))


def _slog2(cv: np.ndarray) -> np.ndarray:
    y = (cv * 1023 - 64) / 876
    lin = np.where(y >= 0.030001222851889303, 10 ** ((y - 0.616596 - 0.03) / 0.432699) - 0.037584,
                   (y - 0.030001222851889303) / 5)
    return lin * 219 / 155 * 0.9


def _vlog(y: np.ndarray) -> np.ndarray:
    return np.where(y < 0.181, (y - 0.125) / 5.6, 10 ** ((y - 0.598206) / 0.241514) - 0.00873)


def _clog2(y: np.ndarray) -> np.ndarray:
    d = y - 0.092864125
    return np.sign(d) * (10 ** (np.abs(d) / 0.24136077) - 1) / 87.09937546 * 0.9


def _clog3(y: np.ndarray) -> np.ndarray:
    low = -(10 ** ((0.12783901 - y) / 0.36726845) - 1) / 14.98325
    mid = (y - 0.12512219) / 1.9754798
    high = (10 ** ((y - 0.12240537) / 0.36726845) - 1) / 14.98325
    return np.where(y < 0.097465473, low, np.where(y <= 0.15277891, mid, high)) * 0.9


def _dlog(y: np.ndarray) -> np.ndarray:
    return np.where(y <= 0.14, (y - 0.0929) / 6.025, (10 ** (3.89616 * y - 2.27752) - 0.0108) / 0.9892)


_APPLE_CUT = 47.28711236 * (0.01 + 0.05641088) ** 2


def _apple(p: np.ndarray) -> np.ndarray:
    return np.where(p >= _APPLE_CUT, 2 ** ((p - 0.69336945) / 0.08550479) - 0.00964052,
                    np.sqrt(np.maximum(p, 0.0) / 47.28711236) - 0.05641088)


def _gopro(base: float) -> Curve:
    return lambda v: (base ** v - 1) / (base - 1) * 2 ** 1.8


def _generic(v: np.ndarray) -> np.ndarray:
    """No maker's formula: black at 6 %, middle grey at 42 %, about 5 stops over it at the top."""
    x = (v - 0.06) / 0.94
    return 6.0 * (400.0 ** x - 1) / 399.0 * _GENERIC_FIT


_GENERIC_FIT = 0.18 / (6.0 * (400.0 ** ((0.42 - 0.06) / 0.94) - 1) / 399.0)


@dataclass(frozen=True)
class LogProfile:
    id: str
    name: str  # as the maker writes it
    curve: Curve
    primaries: Primaries
    codes: bool  # the curve takes code values over 0-1023 (else the file's own 0-1)
    approximate: bool = False
    # how much of the way from the wide colours to Rec.709 (a curve without a formula: only part, so
    # colours that were milder than guessed don't come out loud)
    gamut: float = 1.0


LOG_PROFILES: dict[str, LogProfile] = {p.id: p for p in (
    LogProfile("gp_log", "GP-Log", _gopro(400.0), REC2020, False, approximate=True),
    LogProfile("gp_log2", "GP-Log2", _gopro(600.0), REC2020, False),
    LogProfile("slog3", "S-Log3", _slog3, S_GAMUT3_CINE, True),
    LogProfile("slog2", "S-Log2", _slog2, S_GAMUT, True),
    LogProfile("apple_log", "Apple Log", _apple, REC2020, False),
    LogProfile("vlog", "V-Log", _vlog, V_GAMUT, True),
    LogProfile("clog3", "C-Log3", _clog3, CINEMA_GAMUT, True),
    LogProfile("clog2", "C-Log2", _clog2, CINEMA_GAMUT, True),
    LogProfile("dlog", "D-Log", _dlog, D_GAMUT, True),
    LogProfile("dlog_m", "D-Log M", _generic, REC2020, False, approximate=True, gamut=0.6),
    LogProfile("log", "Another log", _generic, REC2020, False, approximate=True, gamut=0.6),
)}


# -- linear light -> the picture --------------------------------------------------------------------


def compress_gamut(lin: np.ndarray) -> np.ndarray:
    """Colours outside Rec.709 (a channel below zero) eased inside: the closer to the edge, the more, so
    a saturated club light keeps its shape instead of turning into a flat patch."""
    top = lin.max(axis=-1, keepdims=True)
    away = np.where(top > 1e-9, (top - lin) / np.maximum(top, 1e-9), 0.0)  # 0 grey, 1 at the edge
    start, limit, power = 0.8, 1.25, 1.2
    s = (limit - start) / (((1 - start) / (limit - start)) ** -power - 1) ** (1 / power)
    x = np.maximum(away - start, 0.0) / s
    eased = np.where(away < start, away, start + s * x / (1 + x ** power) ** (1 / power))
    return np.maximum(top - eased * top, 0.0)


def shoulder(x: np.ndarray, white: float, knee: float = 0.4) -> np.ndarray:
    """Straight up to `knee`, then bending so that `white` lands on 1 (nothing clips below it)."""
    if white <= 1.0:
        return np.clip(x, 0.0, 1.0)
    a = (white - knee) / (1 - knee)
    u = np.clip((x - knee) / (white - knee), 0.0, 1.0)
    return np.where(x <= knee, x, knee + (1 - knee) * a * u / (1 + (a - 1) * u))


def oetf_709(lin: np.ndarray) -> np.ndarray:
    return np.where(lin < 0.018, 4.5 * lin, 1.099 * np.power(np.maximum(lin, 1e-9), 0.45) - 0.099)


def to_linear_light(profile: str, v: np.ndarray, full_range: bool = False) -> np.ndarray:
    """The file's values as linear light in the camera's own colours (0.18 = middle grey)."""
    p = LOG_PROFILES[profile]
    v = np.asarray(v, dtype=np.float64)
    return p.curve(v * 876 / 1023 + 64 / 1023 if p.codes and not full_range else v)


def to_normal(profile: str, v: np.ndarray, full_range: bool = False) -> np.ndarray:
    """(…, 3) file values (0-1) of a log camera as normal Rec.709 picture values (0-1)."""
    p = LOG_PROFILES[profile]
    m = np.eye(3) + p.gamut * (to_709(p.primaries) - np.eye(3))
    lin = compress_gamut(to_linear_light(profile, v, full_range) @ m.T)
    white = float(to_linear_light(profile, np.ones(1), full_range)[0])
    return np.clip(oetf_709(shoulder(lin, white)), 0.0, 1.0)
