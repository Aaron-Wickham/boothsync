"""A song's key, as DJs write it (Camelot: 8A = A minor), from the stored per-bar chroma.

The stored tone (boothsync.analysis.features) starts with TONE_CHROMA chroma bins of the harmonic stems
(vocals, other, half the bass: no drums) per bar, C first. A song's chroma is the mean over its bars
that have harmony (the bar's chroma not flat: CHROMA_FLAT), and its key the major or minor key whose
profile (Krumhansl-Kessler, rotated to each tonic) it correlates with best. `confidence` is how much
better that is than the best key that is not its relative major / minor (the two share every note,
so telling them apart is the weakest part of any key read): 0 = a toss-up, KEY_SURE or more = clear.
"""
from __future__ import annotations

import numpy as np
from pydantic import BaseModel

from boothsync.analysis.features import TONE_CHROMA, BarFeatures

NOTES = ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
# Camelot number of each tonic (C = 8B for major, A = 8A for minor)
CAMELOT_MAJOR = {0: 8, 7: 9, 2: 10, 9: 11, 4: 12, 11: 1, 6: 2, 1: 3, 8: 4, 3: 5, 10: 6, 5: 7}
CAMELOT_MINOR = {9: 8, 4: 9, 11: 10, 6: 11, 1: 12, 8: 1, 3: 2, 10: 3, 5: 4, 0: 5, 7: 6, 2: 7}
CHROMA_FLAT = 0.08  # a bar whose chroma spread (std over the 12 bins) is under this has no harmony to read
MIN_BARS = 8
KEY_SURE = 0.1


class SongKey(BaseModel):
    camelot: str  # "8A"
    name: str  # "A minor"
    confidence: float  # 0-1 (module docstring)


def _profiles() -> np.ndarray:
    rows = [np.roll(MAJOR, k) for k in range(12)] + [np.roll(MINOR, k) for k in range(12)]
    p = np.array(rows, dtype=float)
    p = p - p.mean(1, keepdims=True)
    return p / np.linalg.norm(p, axis=1, keepdims=True)


_P = _profiles()


def key_of_chroma(chroma: np.ndarray) -> SongKey | None:
    c = np.asarray(chroma, float)
    if c.shape != (12,) or c.std() < 1e-9:
        return None
    z = (c - c.mean()) / np.linalg.norm(c - c.mean())
    r = _P @ z
    k = int(np.argmax(r))
    major, tonic = k < 12, k % 12
    rel = (tonic + 9) % 12 + 12 if major else (tonic + 3) % 12  # its relative minor / major
    others = [r[j] for j in range(24) if j not in (k, rel)]
    conf = float(np.clip((r[k] - max(others)) / (2 * KEY_SURE), 0.0, 1.0))
    if major:
        return SongKey(camelot=f"{CAMELOT_MAJOR[tonic]}B", name=f"{NOTES[tonic]} major", confidence=round(conf, 2))
    return SongKey(camelot=f"{CAMELOT_MINOR[tonic]}A", name=f"{NOTES[tonic]} minor", confidence=round(conf, 2))


def chroma_of(features: list[BarFeatures], start: float, end: float) -> np.ndarray | None:
    """The mean chroma of the bars in [start, end) that have harmony; None with fewer than MIN_BARS."""
    rows = [f.tone[:TONE_CHROMA] for f in features
            if len(f.tone) >= TONE_CHROMA and start - 1e-6 <= f.start < end - 1e-6]
    if not rows:
        return None
    x = np.array(rows, dtype=float)
    x = x[x.std(axis=1) >= CHROMA_FLAT]
    return x.mean(0) if len(x) >= MIN_BARS else None


def song_key(features: list[BarFeatures], start: float, end: float) -> SongKey | None:
    c = chroma_of(features, start, end)
    return None if c is None else key_of_chroma(c)


def camelot_distance(a: str, b: str) -> int:
    """Steps around the Camelot wheel (same number, other letter = 1; a perfect mix is 0 or 1)."""
    na, la, nb, lb = int(a[:-1]), a[-1], int(b[:-1]), b[-1]
    d = min((na - nb) % 12, (nb - na) % 12)
    return d + (la != lb)
