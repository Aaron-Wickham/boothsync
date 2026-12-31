"""Where the DJ is through a recording, for what follows them on the picture: a colour area (boothsync.areas). Clips have a
window of their own that follows (boothsync.clips_framing): that one lags and holds on purpose, this one stays on them."""
from __future__ import annotations

import hashlib
import math
from collections import OrderedDict
from collections.abc import Sequence
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path
from threading import Lock
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from boothsync.edit.dj_track import Seen
    from boothsync.project.models import Project, Recording

GAP_S = 2.0  # not seen for longer than this: it waits where they were
BACK_S = 1.0  # and is on its way for this long when they come back


@dataclass(frozen=True)
class Way:
    """The DJ's head (shares of the picture, from the top left) at every 1 / `rate` s of the recording, no gaps in it."""

    rate: float
    points: tuple[tuple[float, float], ...]

    def at(self, t: float) -> tuple[float, float]:
        p = min(max(t * self.rate, 0.0), len(self.points) - 1.0)
        i = min(math.floor(p), len(self.points) - 1)
        (ax, ay), (bx, by) = self.points[i], self.points[min(i + 1, len(self.points) - 1)]
        return ax + (bx - ax) * (p - i), ay + (by - ay) * (p - i)

    @cached_property
    def name(self) -> str:
        return hashlib.sha256(repr((self.rate, self.points)).encode()).hexdigest()[:12]


def way_through(track: Sequence[Seen | None], rate: float) -> Way | None:
    """The way through what was seen of them; None when they never were."""
    seen = [i for i, s in enumerate(track) if s is not None]
    if not seen:
        return None
    out = [(0.0, 0.0)] * len(track)
    for i in seen:
        out[i] = (round(float(track[i][0]), 4), round(float(track[i][1]), 4))
    out[:seen[0]] = [out[seen[0]]] * seen[0]
    out[seen[-1]:] = [out[seen[-1]]] * (len(track) - seen[-1])
    for a, b in zip(seen, seen[1:]):
        go = a if (b - a) / rate <= GAP_S else b - round(BACK_S * rate)
        for i in range(a + 1, b):
            k = max(0.0, (i - go) / (b - go))
            out[i] = (round(out[a][0] + (out[b][0] - out[a][0]) * k, 4), round(out[a][1] + (out[b][1] - out[a][1]) * k, 4))
    return Way(rate, tuple(out))


_ways: OrderedDict[tuple, Way | None] = OrderedDict()
_guard = Lock()


def way_of(project: Project, project_dir: Path, rec: Recording) -> Way | None:
    """The DJ's way through a recording; None while nobody has been looked for in it, or nobody was found."""
    from boothsync.aim import pins_in
    from boothsync.angles import lead_recording
    from boothsync.clips_framing import framing_for
    from boothsync.media.sphere import view_of
    from boothsync.edit.people import load_people, people_path

    if not rec.proxy_path:
        return None
    cam = next((c for c in project.cameras if any(r.id == rec.id for r in c.recordings)), None)
    path, proxy = people_path(project_dir, rec.id), Path(rec.proxy_path)
    try:
        files = (path.stat().st_mtime_ns, path.stat().st_size, proxy.stat().st_mtime_ns)
    except OSError:
        return None
    pins = tuple((p.t, p.x, p.y) for p in framing_for(project, cam.id).dj if p.rec_id == rec.id) if cam is not None else ()
    if (view := view_of(rec)) is not None:
        pins += pins_in(project, lead_recording(project, rec.id), view)
    k = (str(path), files, cam.role if cam is not None else "", pins)
    with _guard:
        if k in _ways:
            _ways.move_to_end(k)
            return _ways[k]
    found = load_people(project_dir, rec.id, proxy)
    way = way_through(found.track(cam.role if cam is not None else "", pins), found.rate) if found is not None else None
    with _guard:
        _ways[k] = way
        while len(_ways) > 32:
            _ways.popitem(last=False)
    return way
