"""Where a camera's strong coloured light comes out as one flat patch: two channels or more pushed to their edge by the
camera's conversion and its grade, so its detail is gone. Worked out from the moments Auto grade has read already
(boothsync.colour_samples), so nothing is decoded: a camera without any says nothing."""
from __future__ import annotations

import colorsys
from collections.abc import Sequence
from dataclasses import replace
from pathlib import Path

import numpy as np

from boothsync.colour_samples import kept, places
from boothsync.grade import Look, as_drawn, camera_look, cut_colour, values
from boothsync.project.models import Project

LIT, STRONG = 0.15, 0.3  # the brightest channel, and how far the weakest is under it: coloured light, not a dark or grey corner
LOW, HIGH = 0.01, 0.99
FLAT = 0.25  # this much of a moment's strong colour is flat
SEEN = 0.05  # and it is this much of the picture
FEWEST, SHARE = 2, 0.25  # moments like that: this many, or this much of a camera's when it has few
_HUES = ((20, "red"), (45, "orange"), (70, "yellow"), (165, "green"), (195, "teal"), (255, "blue"), (290, "purple"), (340, "pink"), (361, "red"))


def flat(raw: np.ndarray, out: np.ndarray) -> np.ndarray:
    """Which pixels of strong colour have two channels or more at an edge they were not at as filmed."""
    top = out.max(axis=1)
    strong = (top > LIT) & (top - out.min(axis=1) > STRONG)
    gone = ((out <= LOW) & (raw > LOW * 2)) | ((out >= HIGH) & (raw < HIGH - 0.005))
    return strong & (gone.sum(axis=1) >= 2)


def lost_in(raw: np.ndarray, out: np.ndarray) -> str | None:
    """The colour a moment loses detail in, None when it is fine."""
    if not len(raw):
        return None
    top = out.max(axis=1)
    strong = (top > LIT) & (top - out.min(axis=1) > STRONG)
    bad = flat(raw, out)
    if bad.mean() < SEEN or bad.sum() < FLAT * strong.sum():
        return None
    hue = colorsys.rgb_to_hsv(*out[bad].mean(axis=0))[0] * 360
    return next(name for end, name in _HUES if hue < end)


def flat_cameras(project: Project, folder: Path, parts: Sequence, spans: dict[str, tuple[float, float]], looks: dict[str, Look]) -> list[dict]:
    """[{camera_id, colour, t}] for each camera that loses detail, `t` the first moment it does. `looks`: how each
    recording is coloured now (its match with the other cameras is in it)."""
    p = as_drawn(project, folder)
    out = []
    for cam in p.cameras:
        seen = kept(folder, cam.id, bool(p.grade.lights))
        recs = {r.id: r for r in cam.recordings}
        found, judged = [], 0
        for at in places(p, cam, sorted(seen), spans):
            raw = seen[at.t].raw
            if not len(raw):
                continue
            judged += 1
            more = cut_colour(p, parts, at.t, at.t, None, None, cam.id)
            whole = camera_look(p, folder, cam.id, recs[at.rec], looks[at.rec].lumetri if at.rec in looks else None, more)
            look = replace(whole, lut=at.look.lut, profile=at.look.profile, full_range=at.look.full_range, was=at.look.was)
            if colour := lost_in(raw, values(look, raw)):
                found.append((at.t, colour))
        if found and (len(found) >= FEWEST or len(found) >= SHARE * judged):
            names = [c for _, c in found]
            most = max(names, key=names.count)
            out.append({"camera_id": cam.id, "color": most, "t": next(t for t, c in found if c == most)})
    return out
