"""A finished normal picture with its bright parts given back, as HLG (ITU-R BT.2100) in BT.2020 colors: what an HDR save holds.

A normal picture is the light with everything over white rolled off (`working.out_of`), so that can be undone: every
match, grade, curve and look counts as it is on screen, and up to white the two look alike. Normal white is put at 75%
of the signal (203 nits on a 1,000 nit screen), as ITU-R BT.2408 has it. What a camera never held isn't made up: one that
films in normal color ends at that white."""
from __future__ import annotations

from pathlib import Path

import numpy as np

from boothsync.media.color import write_cube
from boothsync.media.log_curves import rgb_to_xyz, shoulder
from boothsync.media.working import WIDE, from_picture

BT2020 = ((0.708, 0.292), (0.170, 0.797), (0.131, 0.046))
TO_2020 = np.linalg.solve(rgb_to_xyz(BT2020), rgb_to_xyz(WIDE))
_A, _B, _C = 0.17883277, 0.28466892, 0.55991073
WHITE = 0.75  # the signal normal white is given
MOST = float(12 / (np.exp((WHITE - _C) / _A) + _B))  # the brightest the signal holds, normal white being 1
POINTS = 65
VERSION = 1  # raised when the maths here changes

SAY = "setparams=range=tv:colorspace=bt2020nc:color_primaries=bt2020:color_trc=arib-std-b67"
TAGS = ["-color_range", "tv", "-colorspace", "bt2020nc"]
IN_YUV = "scale=out_color_matrix=bt2020nc:out_range=tv"


def signal(x: np.ndarray) -> np.ndarray:
    """Light, 1 being the most there is, as HLG."""
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 1 / 12, np.sqrt(3 * x), _A * np.log(np.maximum(12 * x - _B, 1e-9)) + _C)


def light(v: np.ndarray) -> np.ndarray:
    """`signal` undone."""
    return np.where(v <= 0.5, v * v / 3, (np.exp((v - _C) / _A) + _B) / 12)


def from_normal(picture: np.ndarray, white: float) -> np.ndarray:
    """A normal picture whose bright parts were rolled off from `white`, as HLG. Light the signal can't hold bends into its top."""
    lit = np.maximum(from_picture(picture, white).rgb @ TO_2020.T, 0.0) / MOST
    return signal(shoulder(lit, max(1.0, white / MOST)) if white > MOST else lit)


def cube_file(folder: Path, white: float) -> Path:
    """`from_normal` as a .cube in `folder`."""
    path = folder / f"hdr-{VERSION}-{round(white * 1000)}.cube"
    if not path.is_file():
        write_cube(path, lambda v: from_normal(v, white), POINTS)
    return path
