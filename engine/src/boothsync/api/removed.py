"""Taking a camera, a room sound or one recording out of a project, and putting it back as it was (Undo on Import).

`take_out` answers with a `Removed`: all the project knew about it. The app hands that back to `put_back`. Nothing is
kept here, so it works for as long as the app remembers it. Files on disk are never touched."""
from __future__ import annotations

from collections.abc import Callable

from pydantic import BaseModel, Field

from boothsync.project.models import Camera, ColourLook, Grade, Project, RoomSound, SyncResult
from boothsync.project.store import NotFound
from boothsync.room import find_room, sound_rows


class Removed(BaseModel):
    camera: Camera | None = None  # the row it was in, with every recording it had then (this, or `room`)
    room: RoomSound | None = None
    at: int = Field(ge=0)  # the row's place among the cameras (or the room sounds)
    recs: list[str] = Field(default_factory=list)  # what was taken out ...
    row_too: bool = False  # ... and whether the row went with it
    sync: dict[str, SyncResult] = Field(default_factory=dict)  # their places on the music
    others: dict[str, SyncResult] = Field(default_factory=dict)  # those of the others that it changed, as they were
    grade: Grade | None = None
    look: ColourLook | None = None
    lights: dict[int, Grade] = Field(default_factory=dict)
    unlit: bool = False
    auto: Grade | None = None
    export_room: bool = False  # the export's room sound was this one
    clip_room: bool = False  # ... and the clips'
    angles: list[str] = Field(default_factory=list)  # the other angles of the 360 camera that went


def drop_room(p: Project, room: RoomSound) -> tuple[bool, bool]:
    """Take a room sound's row off; an export or clip setting that named it goes back to automatic (which did)."""
    p.room_sounds.remove(room)
    export, clip = p.export_settings.room_camera_id == room.id, p.clip_crowd.camera_id == room.id
    if export:
        p.export_settings.room_camera_id = None
    if clip:
        p.clip_crowd.camera_id = None
    return export, clip


def take_out(p: Project, row_id: str, rec_id: str | None, review: Callable[[Project, str], None]) -> Removed:
    """One recording out of a row, or (`rec_id` None) the whole row, in place. A room sound is its recordings: with the
    last one its row goes. `review(p, rec_id)` looks at a camera's clips again (services.review_camera_of)."""
    room = find_room(p, row_id)
    rows: list = p.room_sounds if room is not None else p.cameras
    row = room or next((c for c in p.cameras if c.id == row_id), None)
    if row is None:
        raise NotFound(f"unknown camera: {row_id}")
    was = row.model_copy(deep=True)
    recs = [r.id for r in row.recordings if rec_id is None or r.id == rec_id]
    before = {rid: res.model_copy(deep=True) for rid, res in p.sync.items()}
    out = Removed(camera=None if room else was, room=was if room else None, at=rows.index(row), recs=recs,
                  row_too=rec_id is None or room is not None and len(recs) == len(row.recordings),
                  sync={r: before[r] for r in recs if r in before},
                  angles=[c.id for c in p.cameras if c.angle_of == row_id])
    row.recordings = [r for r in row.recordings if r.id not in recs]
    for rid in recs:
        p.sync.pop(rid, None)
    for res in p.sync.values():
        for reason in res.reasons:
            if reason.ref_recording_id in recs:
                reason.ref_recording_id = None
    if out.row_too:
        if room is not None:
            out.export_room, out.clip_room = drop_room(p, room)
        else:
            rows.remove(row)
            g = p.grade
            out.grade, out.look = g.cameras.pop(row_id, None), g.looks.pop(row_id, None)
            out.lights = {i: had for i, light in enumerate(g.lights) if (had := light.cameras.pop(row_id, None)) is not None}
            out.unlit = row_id in g.unlit
            g.unlit = [i for i in g.unlit if i != row_id]
            out.auto = g.auto.cameras.pop(row_id, None) if g.auto else None
    elif row.recordings:
        review(p, row.recordings[0].id)
    out.others = {rid: before[rid] for rid, res in p.sync.items() if rid in before and res != before[rid]}
    return out


def put_back(p: Project, r: Removed, review: Callable[[Project, str], None]) -> list[str]:
    """`r` in its place again, in place on `p`; the ids of the recordings that came back. What was changed since stays:
    a recording that is in the project again already, and a place on the music the others got meanwhile."""
    was = r.room or r.camera
    if was is None:
        return []
    rows: list = p.room_sounds if r.room is not None else p.cameras
    known = {x.id for c in sound_rows(p) for x in c.recordings}
    back = [rid for rid in r.recs if rid not in known]
    row = next((c for c in rows if c.id == was.id), None)
    made = row is None
    if row is None:
        if r.room is not None and not back:
            return []  # its recordings are in the project by another way: no empty row
        row = was.model_copy(update={"recordings": []})
        rows.insert(min(r.at, len(rows)), row)
    for at, rec in enumerate(was.recordings):
        if rec.id in back:
            row.recordings.insert(min(at, len(row.recordings)), rec.model_copy(deep=True))
    p.sync.update({rid: res for rid, res in r.sync.items() if rid in back})
    if made and r.room is not None:
        if r.export_room and p.export_settings.room_camera_id is None:
            p.export_settings.room_camera_id = was.id
        if r.clip_room and p.clip_crowd.camera_id is None:
            p.clip_crowd.camera_id = was.id
    elif made:
        for c in p.cameras:
            if c.id in r.angles and c is not row:
                c.angle_of = row.id
        g = p.grade
        if r.grade is not None:
            g.cameras.setdefault(was.id, r.grade)
        if r.look is not None:
            g.looks.setdefault(was.id, r.look)
        for i, grade in r.lights.items():
            if i < len(g.lights):
                g.lights[i].cameras.setdefault(was.id, grade)
        if r.unlit and was.id not in g.unlit:
            g.unlit = sorted({*g.unlit, was.id})
        if r.auto is not None and g.auto is not None:
            g.auto.cameras.setdefault(was.id, r.auto)
    if back:
        review(p, back[0])
    for rid, res in r.others.items():
        now = p.sync.get(rid)
        if now is not None and (now.decision_rev, now.offset_s, now.master_path) == (res.decision_rev, res.offset_s, res.master_path):
            p.sync[rid] = res
    p.sync.update({rid: res for rid, res in r.sync.items() if rid in back})
    return back
