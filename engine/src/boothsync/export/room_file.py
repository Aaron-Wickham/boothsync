"""A room sound on an editor's timeline: the recorder's own file, named, never copied or changed.

An editor plays a file at its own speed and starts it on a frame, so a recorder whose clock runs a little
fast or slow is followed in pieces: each starts on the nearest frame, and the next one begins where the
sound would be more than half a frame out. The chosen pair of a file with more channels is named on each
item (`ClipItem.first_channel`), and the level that the sound was prepared with (a 32-bit float file can
be far too quiet or too loud) is part of the item's Level. A take with several of its tracks on is that many
tracks on the timeline, side by side.
"""
from __future__ import annotations

from collections.abc import Callable

from boothsync.edit.footage import recording_spans
from boothsync.export.common import Builder, MediaTable, item_name
from boothsync.export.timeline import LEVEL_MAX, ClipItem, Keyframe, Param
from boothsync.project.models import Project, Recording, RoomSound
from boothsync.room import heard_tracks, sound_view
from boothsync.sync.service import to_recording

HALF = 0.5 + 1e-6  # frames


def original_items(
    b: Builder, project: Project, room: RoomSound, media: MediaTable, duration: int,
    gain: Callable[[float], float], keys_of: Callable[[ClipItem, Callable[[float], float]], list[Keyframe]],
) -> list[list[ClipItem]]:
    """The room sound's files over sequence frames [0, duration) at `gain` (the level at a master moment): a
    list for each track that is on."""
    view = sound_view(project, originals=True)  # the recorder's distance is in its sync here
    spans = recording_spans(view)
    recs = sorted((r for c in view.cameras if c.id == room.id for r in c.recordings if r.id in spans),
                  key=lambda r: spans[r.id][0])
    count = max((len(heard_tracks(r)) for r in recs), default=0)
    out = [_track_items(b, view, [heard_tracks(r)[k] for r in recs if k < len(heard_tracks(r))], media, duration, gain, keys_of)
           for k in range(count)]
    return [items for items in out if items]


def _track_items(b: Builder, view: Project, recs: list[Recording], media: MediaTable, duration: int,
                 gain: Callable[[float], float], keys_of) -> list[ClipItem]:
    out: list[ClipItem] = []
    cursor = 0
    for rec in recs:
        sync = view.sync[rec.id]
        own = 10 ** (rec.audio_gain_db / 20)

        def level(t: float, own: float = own) -> float:
            return min(gain(t) * own, LEVEL_MAX)

        channels = (rec.media[0].audio_channels if rec.media else None) or 2
        start_s = 0.0
        for i, m in enumerate(rec.media):
            def at(frame: int, start_s: float = start_s) -> float:
                """The file's own frame (with its fraction) that belongs on sequence frame `frame`."""
                return (to_recording(sync, b.time(frame)) - start_s) * b.fps

            last = int(m.duration_s * b.fps + 1e-6)
            start_s += m.duration_s
            f = cursor
            if at(f) < -HALF:  # the file starts later on
                f = _first(at, f, duration)
            while f < duration:
                src = max(0, round(at(f)))
                if src >= last:
                    break
                end = _until(at, f, src, min(duration, f + last - src))
                item = ClipItem(name=item_name(m.path), media_id=media.recording(rec, i), start=f, end=end,
                                src_in=src, src_out=src + end - f,
                                first_channel=rec.audio_pair if channels > 2 else None)
                item.params.append(Param(name="level", value=level(b.time(f)), keys=keys_of(item, level)))
                out.append(item)
                f = end
            cursor = max(cursor, f)
    return out


def _first(at: Callable[[int], float], lo: int, hi: int) -> int:
    """The first frame in [lo, hi] at which the file has begun."""
    while lo < hi:
        mid = (lo + hi) // 2
        if at(mid) >= -HALF:
            hi = mid
        else:
            lo = mid + 1
    return lo


def _until(at: Callable[[int], float], f: int, src: int, limit: int) -> int:
    """The frame a piece placed with file frame `src` on `f` is good until: half a frame out, or `limit`."""
    def off(frame: int) -> float:
        return abs(at(frame) - (src + frame - f))

    if off(limit) <= HALF:
        return limit
    lo, hi = f + 1, limit
    while lo < hi:
        mid = (lo + hi) // 2
        if off(mid) > HALF:
            hi = mid
        else:
            lo = mid + 1
    return lo
