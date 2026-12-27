"""Flat (log) camera colour turned back into normal colour (Rec.709), from the makers' published maths.

A log camera squeezes the whole range of light into the file with a curve of its own, in a wide set of
colours of its own. `to_normal` undoes both: the file's value -> linear light -> the wide colours to
Rec.709's -> bright light rolled off instead of clipped -> the normal display curve.

Where each comes from:
- S-Log3 / S-Gamut3.Cine and S-Log2 / S-Gamut (Sony), V-Log / V-Gamut (Panasonic), Canon Log 2 and 3 /
  Cinema Gamut (Canon, v1.2), D-Log / D-Gamut (DJI white paper, 2017), Apple Log / Rec.2020 (Apple): the
  published formulas.
- GP-Log2 (GoPro Labs): the published curve, base 600, with GoPro's own +1.8 stops.
- GP-Log (HERO12 / HERO13): GoPro publishes a LUT, not a formula. `_gp_log` is a small model of our own,
  fitted to how GoPro's "Creative" file for the HERO13 behaves (2026-12). Greys match it. Strongly coloured
  light is eased in on purpose where GoPro's file cuts it to a flat patch, so it is off there: approximate.
- D-Log M (DJI's small cameras): DJI publishes a LUT, not a formula. `_dlog_m` is a small model of our own,
  fitted to how DJI's file for the Osmo Pocket 3 behaves (2026-12). Greys match it, ordinary colours are about
  half a delta E away, the strongest ones up to 10; not yet seen on a real D-Log M recording: approximate.
- Any log curve without a formula here: a gentle generic curve: approximate. The maker's own colour file
  (media/color.py) is better.

A file value `v` is what ffmpeg hands over: 0 to 1 over the file's own range. The makers who give code
values (Sony, Panasonic, Canon, DJI) count them over the whole 0 to 1023, so a video-range file is put back
on that scale first.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

import numpy as np
from scipy.interpolate import PchipInterpolator

D65 = (0.3127, 0.3290)
REC709 = ((0.640, 0.330), (0.300, 0.600), (0.150, 0.060))
REC2020 = ((0.708, 0.292), (0.170, 0.797), (0.131, 0.046))
S_GAMUT = ((0.730, 0.280), (0.140, 0.855), (0.100, -0.050))
S_GAMUT3_CINE = ((0.766, 0.275), (0.225, 0.800), (0.089, -0.087))
V_GAMUT = ((0.730, 0.280), (0.165, 0.840), (0.100, -0.030))
CINEMA_GAMUT = ((0.740, 0.270), (0.170, 1.140), (0.080, -0.100))
D_GAMUT = ((0.710, 0.310), (0.210, 0.880), (0.090, -0.080))
D_GAMUT_2 = ((0.7347, 0.2653), (0.16, 0.84), (0.09, -0.08))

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


def _dlog2(y: np.ndarray) -> np.ndarray:
    """DJI publishes no formula for it: this one was worked out by others from DJI's own files, and not yet checked
    on a clip here."""
    top = 16.285770762
    return np.where(y < 0.148314799, (y - 0.148314799) / 2.960935245 + 0.028961695,
                    np.where(y < 0.304985337, 0.18 * 2 ** ((np.minimum(y, 0.304985337) - 0.304985337) / 0.059439938),
                             475 / (2 ** top - 1) * (2 ** (top * y) - 1)))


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
    # raised when this profile's maths changes: made files carry it in their names, so previews made with
    # the old maths are told apart (and the other cameras' previews stay good)
    version: int = 1


LOG_PROFILES: dict[str, LogProfile] = {p.id: p for p in (
    LogProfile("gp_log", "GP-Log", _gopro(400.0), REC2020, False, approximate=True, version=3),
    LogProfile("gp_log2", "GP-Log2", _gopro(600.0), REC2020, False),
    LogProfile("slog3", "S-Log3", _slog3, S_GAMUT3_CINE, True),
    LogProfile("slog2", "S-Log2", _slog2, S_GAMUT, True),
    LogProfile("apple_log", "Apple Log", _apple, REC2020, False),
    LogProfile("vlog", "V-Log", _vlog, V_GAMUT, True),
    LogProfile("clog3", "C-Log3", _clog3, CINEMA_GAMUT, True),
    LogProfile("clog2", "C-Log2", _clog2, CINEMA_GAMUT, True),
    LogProfile("dlog", "D-Log", _dlog, D_GAMUT, True),
    LogProfile("dlog2", "D-Log 2", _dlog2, D_GAMUT_2, True, approximate=True),
    LogProfile("dlog_m", "D-Log M", _generic, REC2020, False, approximate=True, gamut=0.6, version=3),
    LogProfile("log", "Another log", _generic, REC2020, False, approximate=True, gamut=0.6),
)}


# -- linear light -> the picture --------------------------------------------------------------------


def compress_gamut(lin: np.ndarray, start: float = 0.8, limit: float = 1.25) -> np.ndarray:
    """Colours outside Rec.709 (a channel below zero) eased inside: the closer to the edge, the more, so
    a saturated club light keeps its shape instead of turning into a flat patch. Colours nearer grey than
    `start` stay as they are; `limit` is how far outside still lands inside."""
    top = lin.max(axis=-1, keepdims=True)
    away = np.where(top > 1e-9, (top - lin) / np.maximum(top, 1e-9), 0.0)  # 0 grey, 1 at the edge
    power = 1.2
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


# D-Log M: how its greys look in normal colour (file value * 32 -> picture value), and how its colours open up
_DLOGM_GREYS = PchipInterpolator(
    np.array([0, 1, 2, 3, 4, 6, 8, 12, 13, 16, 20, 24, 28, 31, 32]) / 32,
    [0.0, 0.003, 0.011, 0.028, 0.053, 0.119, 0.193, 0.349, 0.388, 0.487, 0.630, 0.774, 0.904, 0.983, 1.0])
_DLOGM_BASE = 16.3
_DLOGM_LEVELS = np.array([0, 0.3, 0.6, 0.8, 1.0])  # the brightest channel's file value, and how strong each mix is there
_DLOGM_FIRST = np.array([[0.219, -0.212, -0.007], [-0.059, 0.116, -0.057], [-0.048, -0.155, 0.203]])  # rows add to 0
_DLOGM_FIRST_BY = np.array([0.94, 0.7, 1.0, 2.04, 3.45])
_DLOGM_FIRST_EASE = (0.79, 1.09)
_DLOGM_SECOND = np.array([[0.071, -0.078, 0.007], [-0.014, 0.017, -0.003], [-0.029, -0.11, 0.139]])
_DLOGM_SECOND_BY = np.array([-0.17, 1.16, 1.11, 0.48, -1.04])
_DLOGM_SECOND_EASE = (0.91, 2.56)


def _dlog_m(v: np.ndarray) -> np.ndarray:
    """D-Log M file values as a normal picture: greys through their curve, colours opened up twice (in linear
    light, then as the eye sees brightness), by how bright they are."""
    v = np.clip(v, 0.0, 1.0)
    level = v.max(axis=-1, keepdims=True)
    lin = (_DLOGM_BASE ** v - 1) / (_DLOGM_BASE - 1)
    lin = compress_gamut(lin + np.interp(level, _DLOGM_LEVELS, _DLOGM_FIRST_BY) * (lin @ _DLOGM_FIRST.T), *_DLOGM_FIRST_EASE)
    grey = np.log(lin * (_DLOGM_BASE - 1) + 1) / np.log(_DLOGM_BASE)  # the grey as bright as each channel
    grey = compress_gamut(grey + np.interp(level, _DLOGM_LEVELS, _DLOGM_SECOND_BY) * (grey @ _DLOGM_SECOND.T), *_DLOGM_SECOND_EASE)
    return np.clip(_DLOGM_GREYS(np.clip(grey, 0.0, 1.0)), 0.0, 1.0)


# GP-Log: how its greys look in normal colour (file value * 32 -> picture value), and how its colours open up.
# Two mixes with a curve between them, as GoPro's own picture behaves.
_GPLOG_GREYS = PchipInterpolator(
    np.array([0, 1, 2, 5, 8, 11, 14, 18, 22, 26, 29, 32]) / 32,
    [0.0, 0.02, 0.032, 0.063, 0.102, 0.168, 0.28, 0.456, 0.652, 0.825, 0.914, 1.0])
_GPLOG_BASE = 975.0
_GPLOG_FIRST = np.array([[1.686, -0.466, -0.22], [-0.108, 1.347, -0.239], [0.027, -0.501, 1.474]])  # rows add to 1
_GPLOG_SECOND = np.array([[1.216, -0.155, -0.061], [-0.061, 1.14, -0.079], [-0.008, -0.164, 1.172]])
_GPLOG_BETWEEN = (np.array([0, 0.01, 0.04, 0.1, 0.2, 0.4, 0.7, 1.0, 1.5]),
                  np.array([0, 0.082, 0.137, 0.204, 0.25, 0.383, 0.729, 1.0, 1.252]))
# a channel the first mix pushes below zero (deep club light) also changes how bright the other two are
_GPLOG_UNDER = np.array([[0.0, -0.184, -0.039], [-0.006, 0.0, -0.038], [0.143, -0.375, 0.0]])
_GPLOG_UNDER_FULL = 0.456
_GPLOG_EASE = (0.9, 1.35)  # club light on a wall keeps its texture (compress_gamut's start and limit)


def _gp_log(v: np.ndarray) -> np.ndarray:
    """GP-Log file values as a normal picture."""
    steps, heights = _GPLOG_BETWEEN
    lin = ((_GPLOG_BASE ** np.clip(v, 0.0, 1.0) - 1) / (_GPLOG_BASE - 1)) @ _GPLOG_FIRST.T
    most = np.abs(lin).max(axis=-1, keepdims=True) + 1e-3
    under = np.clip(-lin / most / _GPLOG_UNDER_FULL, 0.0, 1.0)
    lin = compress_gamut(lin, *_GPLOG_EASE)
    coded = np.log(lin * (_GPLOG_BASE - 1) + 1) / np.log(_GPLOG_BASE)
    out = compress_gamut(np.interp(coded, steps, heights) @ _GPLOG_SECOND.T * (1 + under @ _GPLOG_UNDER.T))
    grey = np.interp(out, heights, steps)  # the grey as bright as each channel
    return np.clip(_GPLOG_GREYS(np.clip(grey, 0.0, 1.0)), 0.0, 1.0)


def to_normal(profile: str, v: np.ndarray, full_range: bool = False) -> np.ndarray:
    """(…, 3) file values (0-1) of a log camera as normal Rec.709 picture values (0-1)."""
    if profile == "dlog_m":
        return _dlog_m(np.asarray(v, dtype=np.float64))
    if profile == "gp_log":
        return _gp_log(np.asarray(v, dtype=np.float64))
    p = LOG_PROFILES[profile]
    m = np.eye(3) + p.gamut * (to_709(p.primaries) - np.eye(3))
    lin = compress_gamut(to_linear_light(profile, v, full_range) @ m.T)
    white = float(to_linear_light(profile, np.ones(1), full_range)[0])
    return np.clip(oetf_709(shoulder(lin, white)), 0.0, 1.0)
