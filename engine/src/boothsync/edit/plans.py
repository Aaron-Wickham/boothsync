"""Shot plans: which kind of camera each section of a song favours (pure).

A plan is a weight per camera role for each part kind. The generator multiplies a camera's ratio
target by its role's weight in the part it is cutting (then renormalises), so a plan steers the
mix without overriding the user: a camera set to 0 % stays at 0 %, and a ratio the user set for a
section or for every part of a kind replaces the plan there (boothsync.edit.generate.MixTargets).
The first shot of a drop goes, when it can, to the DJ (hero drops), else to the camera the plan favours most in drops.

"even" is no plan: every role weighs the same (the mix is the ratios alone). A custom role
weighs like "other".
"""
from __future__ import annotations

from typing import Literal

Plan = Literal["even", "club", "crowd", "dj"]
PLANS: tuple[str, ...] = ("club", "crowd", "dj", "even")

ROLES = ("dj_face", "decks", "booth", "behind_dj", "crowd", "wide", "other")

# per kind: weights in ROLES order (dj_face, decks, booth, behind_dj, crowd, wide, other)
_CLUB: dict[str, tuple[float, ...]] = {
    "intro": (2, 2, 3, 2, 1, 3, 2),  # set the scene: the room and the booth
    "verse": (3, 2, 2, 2, 2, 1, 2),
    "hook": (3, 1, 2, 2, 3, 2, 2),
    "groove": (3, 3, 2, 2, 2, 1, 2),
    "build": (4, 3, 2, 2, 1, 1, 2),  # the DJ working the build
    "drop": (2, 1, 2, 3, 4, 3, 2),  # the room going off
    "breakdown": (3, 1, 2, 2, 1, 3, 2),
    "outro": (2, 1, 3, 2, 2, 3, 2),
    "mix": (3, 4, 2, 2, 1, 1, 2),  # hands on the decks while the tracks blend
}
_SCALE = {
    "club": dict.fromkeys(ROLES, 1.0),
    "crowd": {"dj_face": 0.6, "decks": 0.5, "booth": 0.8, "behind_dj": 1.4, "crowd": 2.0, "wide": 1.6, "other": 1.0},
    "dj": {"dj_face": 2.0, "decks": 1.6, "booth": 1.3, "behind_dj": 1.0, "crowd": 0.5, "wide": 0.6, "other": 1.0},
}
OPENER_GAIN = 2.0  # the first cut of a drop: the camera it should open on scores this much more


def role_key(role: str) -> str:
    return role if role in ROLES else "other"


def weight(plan: str, kind: str | None, role: str) -> float:
    """A role's weight in a part kind under `plan` (1 for "even", outside every part, or an unknown kind)."""
    if plan == "even" or plan not in _SCALE or kind not in _CLUB:
        return 1.0
    r = role_key(role)
    return float(_CLUB[kind][ROLES.index(r)]) * _SCALE[plan][r]


def apply(targets: dict[str, float], roles: dict[str, str], plan: str, kind: str | None) -> dict[str, float]:
    """Ratio targets (camera -> fraction) weighted by the plan for `kind`, renormalised. All zero stays all zero."""
    raw = {c: v * weight(plan, kind, roles.get(c, "other")) for c, v in targets.items()}
    tot = sum(raw.values())
    return {c: (v / tot if tot > 0 else 0.0) for c, v in raw.items()}
