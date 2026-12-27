"""Light written the way a log camera would have filmed it: what a colour file made for log footage expects, whatever the
footage in front of it was filmed in. The other way round from media/log_curves.py, found from its curves themselves."""
from __future__ import annotations

from functools import lru_cache

import numpy as np

from boothsync.media.log_curves import LOG_PROFILES, to_709, to_normal
from boothsync.media.working import LUMA, TO_709, Light, into, to_log

_STEPS = 8193


@lru_cache(maxsize=32)
def _greys(profile: str) -> tuple[np.ndarray, np.ndarray]:
    """(the light of evenly spaced greys filmed in the log, as `to_log` has it; their file values)."""
    v = np.linspace(0.0, 1.0, _STEPS)
    light = into(np.repeat(v[:, None], 3, axis=1), profile, convert=lambda x: to_normal(profile, x)).rgb @ LUMA
    y = np.maximum.accumulate(to_log(light))
    keep = np.concatenate([[True], np.diff(y) > 1e-9])
    return y[keep], v[keep]


def written_in(light: Light, profile: str) -> np.ndarray:
    """(..., 3) the file values a camera filming in `profile` would have for this light. Greys are exact for every log,
    colours for each with a published formula."""
    p = LOG_PROFILES[profile]
    m = np.eye(3) + p.gamut * (to_709(p.primaries) - np.eye(3))
    camera = light.rgb @ TO_709.T @ np.linalg.inv(m).T
    y, v = _greys(profile)
    return np.interp(to_log(camera), y, v)
