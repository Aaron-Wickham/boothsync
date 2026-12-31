"""Where the light of the room changes for good: the house lights go down when the set starts, or up at its end.

A small picture of every camera is read every few seconds of the edit, and times whose pictures look alike become one
stretch. The cameras have to agree, and a change has to last: a strobe, a blackout or one coloured wash is the show, not
the room. One camera alone counts only when its white wanders in ordinary light (Auto grade then steadies it)."""
from __future__ import annotations

import json
import logging
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from boothsync.colour_match import ROOM_LIT, to_lab
from boothsync.colour_samples import At, _name, places
from boothsync.grade import values
from boothsync.media.ffmpeg import one_shot, read_args
from boothsync.media.sphere import small_view
from boothsync.project.models import Project

log = logging.getLogger(__name__)

VERSION = 1  # raised when another answer may come out
EVERY_S = 10.0
LASTS_S = 20.0
SHORT_S = 60.0  # a stretch shorter than this has to be twice as different from the ones beside it
W, H = 96, 54
# what is measured of a picture, and how much of each is another light: how bright its middle and its bright parts are
# (L*), the share of greys among what is lit, and the middle's colour (Lab a and b)
ANOTHER = np.array([7.0, 14.0, 0.25, 9.0, 9.0])
_BRIGHT, _GREY, _COLOUR = [0, 1], 2, [3, 4]
_ONE_MORE, _WEIGHED = 8.0, 40

Read = Callable[[At], "np.ndarray | None"]


def measured(rgb: np.ndarray) -> np.ndarray:
    lab = to_lab(rgb.reshape(-1, 3))
    light, chroma = lab[:, 0], np.hypot(lab[:, 1], lab[:, 2])
    lit = light > 20
    grey = float((chroma[lit] < 12).mean()) if lit.mean() > 0.04 else 0.0
    return np.array([np.median(light), np.percentile(light, 90), grey, np.median(lab[:, 1]), np.median(lab[:, 2])])


class CantRead(Exception):
    """A camera's file could not be read just then: its drive is away, or ffmpeg failed."""


def small_picture(at: At) -> np.ndarray | None:
    """What a camera saw about then, measured. Only whole pictures of the file are read: ten times sooner than the exact one."""
    p = one_shot(["ffmpeg", "-v", "error", "-nostdin", *read_args(at.path), "-noaccurate_seek", "-skip_frame", "nokey",
                        "-ss", f"{max(0.0, at.at):.3f}", "-i", str(at.path), "-frames:v", "1", "-an", "-vf", ",".join([*small_view(at.view, W), f"scale={W}:{H}", "format=rgb24"]),
                        "-f", "rawvideo", "-"])
    if len(p.stdout) != W * H * 3:
        if p.returncode != 0:
            raise CantRead(at.path)
        return None  # no picture there, and there never will be
    return measured(values(at.look, np.frombuffer(p.stdout, dtype=np.uint8).reshape(-1, 3) / 255))


def _middle(x: np.ndarray) -> np.ndarray:
    """The median of each column over the times the camera filmed; NaN where it didn't."""
    seen = x[~np.isnan(x[:, 0])]
    return np.median(seen, axis=0) if len(seen) else np.full(x.shape[1], np.nan)


def _unrest(x: np.ndarray) -> np.ndarray:
    """How far the pictures usually are from the ones around them: a light show moves all the time."""
    seen = x[~np.isnan(x[:, 0])]
    if len(seen) < 5:
        return np.zeros(x.shape[1])
    around = np.array([np.median(seen[max(0, i - 6):i + 7], axis=0) for i in range(len(seen))])
    return 1.48 * np.median(np.abs(seen - around), axis=0)


def _apart(cams: Sequence[tuple[np.ndarray, np.ndarray]], a: slice, b: slice) -> float:
    """How different the light of two stretches is: 1 or more is another light. Between two stretches of a light show
    only how bright they are counts: its colours are left as they are anyway."""
    got = []
    for x, scale in cams:
        one, two = _middle(x[a]), _middle(x[b])
        if np.isnan(one[0]) or np.isnan(two[0]):
            continue
        far = np.abs(one - two) / scale
        room = [m[_GREY] >= ROOM_LIT for m in (one, two)]
        got.append((float(far.max() if any(room) else far[_BRIGHT].max() / 2), float(far[_COLOUR].max() / 2) if all(room) else 0.0))
    if not got:
        return 0.0
    every = sorted((g[0] for g in got), reverse=True)
    return max(every[1] if len(every) > 1 else every[0], *(g[1] for g in got))


def _likely(cams: Sequence[tuple[np.ndarray, np.ndarray]], least: int) -> list[int]:
    """The places where the pictures before and after differ most: only those are weighed as edges."""
    n = len(cams[0][0])
    step = np.zeros(n + 1)
    for x, scale in cams:
        for i in range(least, n - least + 1):
            one, two = _middle(x[max(0, i - 3):i]), _middle(x[i:i + 3])
            step[i] += 0.0 if np.isnan(one[0]) or np.isnan(two[0]) else float((np.abs(one - two) / scale).sum())
    return sorted({0, n, *(int(i) for i in np.argsort(-step)[:_WEIGHED] if step[i] > 0)})


def _best(cams: Sequence[tuple[np.ndarray, np.ndarray]], least: int) -> list[int]:
    """The edges of the stretches that fit best, each one more costing `_ONE_MORE`."""
    at = _likely(cams, least)
    scaled = [x / scale for x, scale in cams]

    def cost(i: int, j: int) -> float:
        """How far the pictures from i to j are from their own middle, in all."""
        return float(sum(np.nansum(np.abs(x[i:j] - _middle(x[i:j]))) for x in scaled))

    best, came = [-_ONE_MORE], [0]
    for k in range(1, len(at)):
        total = [best[h] + cost(at[h], at[k]) + _ONE_MORE if at[k] - at[h] >= least else np.inf for h in range(k)]
        came.append(int(np.argmin(total)))
        best.append(total[came[k]])
    edges, k = [at[-1]], len(at) - 1
    while k > 0:
        k = came[k]
        edges.append(at[k])
    return edges[::-1]


def stretches(seen: Mapping[str, np.ndarray], every: float = EVERY_S) -> list[int]:
    """The indexes where a new light begins, from each camera's measures at evenly spaced times."""
    arrays = [x for x in (np.asarray(x, dtype=np.float64) for x in seen.values()) if not np.isnan(x[:, 0]).all()]
    n = len(arrays[0]) if arrays else 0
    least = max(1, round(LASTS_S / every))
    if n < 2 * least:
        return []
    cams = [(x, np.maximum(ANOTHER, 1.5 * _unrest(x))) for x in arrays]
    edges = _best(cams, least)

    def apart(i: int) -> float:
        a, b = slice(edges[i - 1], edges[i]), slice(edges[i], edges[i + 1])
        short = min(a.stop - a.start, b.stop - b.start) * every < SHORT_S
        return _apart(cams, a, b) / (2 if short else 1)

    while len(edges) > 2:
        far = [apart(i) for i in range(1, len(edges) - 1)]
        i = int(np.argmin(far))
        if far[i] >= 1:
            break
        del edges[i + 1]
    return edges[1:-1]


def _misfit(cams, before, after, k: int) -> float:
    return float(sum(np.nansum(np.abs(x[:k] - m) / s) + np.nansum(np.abs(x[k:] - n) / s) for (x, s), m, n in zip(cams, before, after, strict=True)
                     if not np.isnan(m[0]) and not np.isnan(n[0])))


def _look(project: Project, times: Sequence[float], spans: dict[str, tuple[float, float]], read: Read) -> dict[str, np.ndarray]:
    out = {}
    with ThreadPoolExecutor(8) as pool:
        for cam in project.cameras:
            at = places(project, cam, list(times), spans)
            row = {a.t: m for a, m in zip(at, pool.map(read, at), strict=True) if m is not None}
            if row:
                out[cam.id] = np.array([row.get(t, np.full(len(ANOTHER), np.nan)) for t in times])
    return out


def find(project: Project, span: tuple[float, float], spans: dict[str, tuple[float, float]], read: Read = small_picture) -> list[float]:
    """The times in `span` where another light begins and stays, to about a second."""
    times = [float(t) for t in np.arange(span[0] + 1, span[1] - 1, EVERY_S)]
    seen = _look(project, times, spans, read)
    if not seen:
        return []
    out = []
    at = stretches(seen)
    for j, i in enumerate(at):
        a, b = (at[j - 1] if j else 0), (at[j + 1] if j + 1 < len(at) else len(times))
        close = [float(t) for t in np.arange(times[max(i - 1, 0)] - 3, times[i] + 3.5, 1.0)]
        near = _look(project, close, spans, read)
        cams = [(near[c], np.maximum(ANOTHER, 1.5 * _unrest(x))) for c, x in seen.items() if c in near]
        before, after = ([_middle(seen[c][s]) for c in seen if c in near] for s in (slice(a, i), slice(i, b)))
        k = min(range(1, len(close)), key=lambda k: _misfit(cams, before, after, k)) if cams else 0
        out.append(round(close[k] - 0.5, 2) if k else times[i])
    return out




def find_once(project: Project, folder: Path, span: tuple[float, float], spans: dict[str, tuple[float, float]], read: Read = small_picture) -> list[float]:
    """`find`, kept in the project for as long as its files, its sync and how they were filmed stay the same."""
    times = [float(t) for t in np.arange(span[0] + 1, span[1] - 1, EVERY_S)]
    name = f"{VERSION}-{_name([a for cam in project.cameras for a in places(project, cam, times, spans)])}"
    path = folder / "analysis" / "colour" / "light.json"
    try:
        had = json.loads(path.read_text())
        if had["of"] == name:
            return [float(t) for t in had["changes"]]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    missed = []

    def reading(at: At) -> np.ndarray | None:
        try:
            return read(at)
        except CantRead:
            missed.append(at)
            return None

    got = find(project, span, spans, reading)
    if missed:  # another answer is possible once they can be read: looked for again next time
        log.warning("light changes not kept: %d pictures could not be read, the first in %s", len(missed), missed[0].path)
        return got
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"of": name, "changes": got}))
        tmp.replace(path)
    except OSError as exc:  # no room, or the drive is read-only: looked for again next time
        log.warning("light changes not kept: %s", exc)
    return got
