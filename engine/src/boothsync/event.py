"""A night with several sets in one recording: which cameras filmed each set, whether it can be made, and which piece of
the music it gets. Pure; boothsync.event_split makes the projects.

Nothing here looks for where a set starts: the DJs mix straight into each other, so the user marks it.
"""
from __future__ import annotations

from boothsync.project.models import Camera, EventSet, Project, RoomSound
from boothsync.project.sync_state import current_result
from boothsync.sync.service import to_master

SPARE_S = 300.0  # of the music kept before and after a set, so that its edges can still be moved
ON_FROM = 0.1  # a camera that filmed this much of a set starts on
LONG_MUSIC_S = 9000.0  # music longer than this may hold more than one set: Import asks
MIN_SET_S = 10.0  # as the music of any project (analysis.effective.MIN_MUSIC_S)
PLACED = ("ok", "manual", "needs_review")


def filmed(project: Project, row: Camera | RoomSound, start: float, end: float) -> list[tuple[float, float]]:
    """The stretches of [start, end] the row was recording, in order, where two recordings overlap counted once."""
    spans = []
    for rec in row.recordings:
        sync = current_result(project, rec.id)
        if sync is None or sync.status not in PLACED:
            continue
        a, b = max(start, to_master(sync, 0.0)), min(end, to_master(sync, rec.duration_s))
        if b > a:
            spans.append((a, b))
    out: list[tuple[float, float]] = []
    for a, b in sorted(spans):
        if out and a <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return out


def filmed_s(project: Project, row: Camera | RoomSound, start: float, end: float) -> float:
    return sum(b - a for a, b in filmed(project, row, start, end))


def cameras_on(project: Project, s: EventSet) -> list[str]:
    """The cameras this set gets: as the user set them, else those that filmed enough of it. Never one that filmed none."""
    on = []
    for cam in project.cameras:
        got = filmed_s(project, cam, s.start, s.end)
        if got > 0 and s.cameras.get(cam.id, got >= ON_FROM * (s.end - s.start)):
            on.append(cam.id)
    return on


def not_ready(project: Project, s: EventSet) -> str | None:
    """What this set still needs before its project can be made; None when it is ready."""
    length = project.master_audio.duration_s if project.master_audio is not None else 0.0
    if not s.name.strip():
        return "Name this set"
    if s.end - s.start < MIN_SET_S:
        return "Make it at least 10 seconds"
    if s.start < 0 or s.end > length + 0.05:
        return "Keep it inside the music"
    if not cameras_on(project, s):
        return "Turn on a camera"
    return None


def piece(project: Project, s: EventSet) -> tuple[float, float]:
    """The part of the event's music the set's project gets: its own, and the spare minutes around it."""
    length = project.master_audio.duration_s if project.master_audio is not None else s.end
    return max(0.0, s.start - SPARE_S), min(length, s.end + SPARE_S)
