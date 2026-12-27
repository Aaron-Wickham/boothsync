"""Colour looks: one restrained mood over the whole set, after each camera is normal and matched.

A look is a colour matrix, then a curve per channel, both on the picture's own values (0 to 1). Kept that
simple on purpose: the same numbers make the MP4's table, the .cube saved for an editor and the look's
tile in the app, so all three show one picture. The curves leave black and white where they are.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from boothsync.project.models import ColourLook

LUMA = np.array([0.2126, 0.7152, 0.0722])
PIVOT = 0.42  # middle grey as the picture stores it


@dataclass(frozen=True)
class Look:
    name: str
    saturation: float = 1.0
    bend: tuple[float, float, float] = (0.0, 0.0, 0.0)  # the mid-tones of R, G, B up or down
    contrast: float = 0.0


LOOKS: dict[str, Look] = {
    "natural": Look("Natural"),
    "warm": Look("Warm club", saturation=1.04, bend=(0.16, 0.02, -0.20), contrast=0.10),
    "cool": Look("Cool", saturation=0.96, bend=(-0.18, 0.0, 0.16), contrast=0.10),
    "punchy": Look("Punchy", saturation=1.14, contrast=0.30),
    "mono": Look("Black and white", saturation=0.0, contrast=0.22),
}


def s_curve(x: np.ndarray, amount: float) -> np.ndarray:
    """More (or less) contrast around middle grey, black and white unmoved."""
    return x + amount * 4 * x * (1 - x) * (x - PIVOT)


def matrix(look: ColourLook) -> np.ndarray:
    s = LOOKS[look.name].saturation
    full = s * np.eye(3) + (1 - s) * np.outer(np.ones(3), LUMA)
    return np.eye(3) + (full - np.eye(3)) * look.strength / 100


def curves(look: ColourLook, x: np.ndarray) -> np.ndarray:
    """(…, 3) values through the look's curves."""
    k = look.strength / 100
    spec = LOOKS[look.name]
    y = x + np.array(spec.bend) * k * x * (1 - x)
    return s_curve(y, spec.contrast * k)


def is_plain(look: ColourLook | None) -> bool:
    return look is None or look.name == "natural" or look.strength == 0


def is_file(look: ColourLook | None) -> bool:
    """Whether the look is one of the user's own colour files (boothsync.grade draws those)."""
    return look is not None and look.name == "file"


def apply_look(rgb: np.ndarray, look: ColourLook | None) -> np.ndarray:
    if is_plain(look):
        return rgb
    return np.clip(curves(look, np.clip(rgb @ matrix(look).T, 0.0, 1.0)), 0.0, 1.0)
