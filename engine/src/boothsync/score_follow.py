"""Score Follow the DJ against spans labelled by hand.

    uv run python -m boothsync.score_follow "<project folder>" labels.json

`labels.json`: {"spans": [{"rec_id", "t0", "t1", "heads": [{"t", "x", "y", "w"} | {"t", "x": null}]}]}: where
the DJ's head is (its centre and width, picture fractions) at recording time t, and null while the DJ is out
of the picture. Each span is framed as one cut, with the project's stored people analysis. Reads only.

- outside: the DJ is in the picture but the middle of their head is outside the 9:16 window.
- cut off: part of their head is outside it.
- wrong person: the person followed is someone else (their head over WRONG away from the DJ's), or anyone at
  all while the DJ is out of the picture.
- lost: the DJ is in the picture but nobody is followed (the window waits, and may or may not have them in it).
- turns a minute, speed and shake: how the window moves (sampled at the set's 30 frames a second). Shake is
  the root mean square of its acceleration, in picture widths per second, per second.
"""
from __future__ import annotations

import json
import math
import sys
from collections.abc import Callable
from pathlib import Path
from typing import NamedTuple

from boothsync.clips_framing import clamp_x, follow_path
from boothsync.edit.people import PeopleAnalysis, people_path
from boothsync.project.models import Camera, Project, Recording

WRONG = 0.08  # picture widths between two heads that are not the same person's
FPS = 30.0


class Cut(NamedTuple):
    """One span as framed: the window's (time, x) points, and the head followed at a time (None: nobody)."""

    path: list[tuple[float, float]]
    head: Callable[[float], float | None]


class Score(NamedTuple):
    name: str
    labels: int  # with the DJ in the picture
    outside: int
    cut_off: int
    wrong: int
    lost: int
    checked: int  # labels, the DJ in the picture or not
    turns: float  # a minute
    top_speed: float
    shake: float
    seconds: float


Framer = Callable[[Camera, Recording, PeopleAnalysis, float, float, float], Cut]  # (.., t0, t1, start_x)


def frame_now(cam: Camera, rec: Recording, pa: PeopleAnalysis, t0: float, t1: float, start_x: float) -> Cut:
    """As a clip is framed today."""
    m = rec.media[0]
    track = pa.track(cam.role)

    def head(t: float) -> float | None:
        i = math.floor(t * pa.rate + 0.5)
        s = track[i] if 0 <= i < len(track) else None
        return None if s is None else s.hx

    return Cut(follow_path(track, pa.rate, t0, t1, start_x, m.width, m.height, lambda _t: 1.0), head)


def x_at(path: list[tuple[float, float]], t: float) -> float:
    for (ta, xa), (tb, xb) in zip(path, path[1:]):
        if t <= tb:
            return xa if tb <= ta else xa + (xb - xa) * (max(t, ta) - ta) / (tb - ta)
    return path[-1][1]


def _moves(path: list[tuple[float, float]]) -> tuple[int, float, float, int]:
    """(turns, top speed, sum of squared accelerations, frames) of the window at FPS."""
    t0, t1 = path[0][0], path[-1][0]
    xs = [x_at(path, t0 + k / FPS) for k in range(int((t1 - t0) * FPS) + 1)]
    v = [(b - a) * FPS for a, b in zip(xs, xs[1:])]
    acc = [(b - a) * FPS for a, b in zip(v, v[1:])]
    signs = [math.copysign(1, s) for s in v if abs(s) > 0.005]
    turns = sum(1 for a, b in zip(signs, signs[1:]) if a != b)
    return turns, max((abs(s) for s in v), default=0.0), sum(a * a for a in acc), len(acc)


def score_spans(project: Project, project_dir: Path, spans: list[dict], framer: Framer = frame_now) -> list[Score]:
    """Each span's score, then them all together."""
    recs = {r.id: (c, r) for c in project.cameras for r in c.recordings}
    out: list[Score] = []
    squares = frames = turns_all = 0.0
    for span in spans:
        cam, rec = recs[span["rec_id"]]
        pa = PeopleAnalysis.model_validate_json(people_path(project_dir, rec.id).read_text(encoding="utf-8"))
        framing = project.vertical_framing.get(cam.id)
        cut = framer(cam, rec, pa, span["t0"], span["t1"], framing.x if framing else 0.5)
        m = rec.media[0]
        half = clamp_x(0.0, m.width, m.height, 1.0)
        outside = cut_off = wrong = lost = there = 0
        for h in span["heads"]:
            followed = cut.head(h["t"])
            if h["x"] is None:
                wrong += followed is not None
                continue
            there += 1
            off = abs(x_at(cut.path, h["t"]) - h["x"])
            outside += off > half
            cut_off += off + min(h["w"] / 2, h["x"], 1 - h["x"]) > half
            lost += followed is None
            wrong += followed is not None and abs(followed - h["x"]) > WRONG
        turns, top, square, count = _moves(cut.path)
        seconds = span["t1"] - span["t0"]
        squares, frames, turns_all = squares + square, frames + count, turns_all + turns
        out.append(Score(f"{cam.label} {span['t0']:g} s", there, outside, cut_off, wrong, lost, len(span["heads"]),
                         60 * turns / seconds, top, math.sqrt(square / max(1, count)), seconds))
    total = sum(s.seconds for s in out)
    out.append(Score("All", *(sum(getattr(s, k) for s in out) for k in ("labels", "outside", "cut_off", "wrong", "lost", "checked")),
                     60 * turns_all / total, max(s.top_speed for s in out), math.sqrt(squares / max(1, frames)), total))
    return out


def table(scores: list[Score]) -> str:
    rows = [f"{'':<18}{'outside':>9}{'cut off':>9}{'wrong':>8}{'lost':>8}{'turns/min':>11}{'top speed':>11}{'shake':>8}"]
    for s in scores:
        rows.append(f"{s.name:<18}{s.outside / max(1, s.labels):>9.1%}{s.cut_off / max(1, s.labels):>9.1%}"
                    f"{s.wrong / max(1, s.checked):>8.1%}{s.lost / max(1, s.labels):>8.1%}{s.turns:>11.1f}{s.top_speed:>11.2f}{s.shake:>8.2f}")
    return "\n".join(rows)


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__)
        return 2
    folder = Path(argv[0])
    project = Project.model_validate_json((folder / "project.json").read_text(encoding="utf-8"))
    print(table(score_spans(project, folder, json.loads(Path(argv[1]).read_text(encoding="utf-8"))["spans"])))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
