"""The clock and the edges of a set that was made from an event (boothsync.event).

Its music is a piece of the night with a few minutes of its neighbours on each side, so its first second is not the set's.
Inside BoothSync every time stays seconds of that file. What is shown, typed, pasted or said to an AI counts from where the
set starts, and what is shown or counted leaves the neighbours' songs and drops out. The cuts are made from the whole file,
so moving an edge never changes one.
"""
from __future__ import annotations

from typing import TYPE_CHECKING

from boothsync.project.models import Project

if TYPE_CHECKING:
    from boothsync.analysis.effective import EffectiveAnalysis

EDGE_S = 8.0  # a song with less than this inside the set is the neighbour's, still fading


def zero_of(p: Project) -> float:
    """The second of the project's music its clock starts at."""
    return p.from_event.zero_s if p.from_event is not None else 0.0


def clock(t: float, zero: float = 0.0) -> str:
    """12:30 or 1:02:30; −1:30 before the set starts."""
    at = t - zero
    s = int(at + (1e-6 if at >= 0 else -1e-6))  # the fraction dropped: half a second before the set is 0:00
    sign, s = ("−", -s) if s < 0 and zero else ("", max(0, s))
    return f"{sign}{s // 3600}:{s // 60 % 60:02d}:{s % 60:02d}" if s >= 3600 else f"{sign}{s // 60}:{s % 60:02d}"


def inside(items: list, span: tuple[float, float], least: float) -> list:
    """Those of `items` (start, end) with at least `least` seconds in the span, or all of a shorter one."""
    lo, hi = span
    return [x for x in items if min(x.end, hi) - max(x.start, lo) >= min(least, x.end - x.start) - 1e-6]


def within_set(a: EffectiveAnalysis) -> EffectiveAnalysis:
    """What is the set's own; `a` itself for a project that isn't one of an event's sets."""
    if a.zero_s is None:
        return a
    lo, hi = a.music_span
    at = lambda t: lo - 1e-3 <= t < hi  # noqa: E731
    return a.model_copy(update={
        # where a project opens, and what the editor and exports call the music
        "grid_stats": a.grid_stats.model_copy(update={"music_start": lo, "music_end": hi}),
        "drops": [d for d in a.drops if at(d.t)], "songs": inside(a.songs, a.music_span, EDGE_S) or a.songs,
        "parts": inside(a.parts, a.music_span, 1.0), "missed": [m for m in a.missed if at(m.t)],
        "song_maybes": [t for t in a.song_maybes if at(t)]})
