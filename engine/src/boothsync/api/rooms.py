"""Room sound routes: sound recorded in the room with its own recorder (boothsync.room).

- POST   /sounds           {paths, room_id?}  -> {project, music, rooms}: audio files added. The first one is the
                           music while the project has none; every other take is a room sound (parts of one take
                           joined). With `room_id` they join that row, each take synced on its own.
- PUT    /sound-kind       {id, kind}  -> the project: a file is the music or room sound. `id`: a room
                           sound's, or "music". The two trade places.
- PATCH  /rooms/{id}       {label?, audio_pair?, mic_distance_m?}  -> the room sound
- DELETE /rooms/{id}       -> {ok}; the files stay where they are
"""
from __future__ import annotations

from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from boothsync.api.projects import after_master, use_master
from boothsync.api.services import ApiError, Services, get_services, project_view, require_path
from boothsync.media.ffmpeg import FFmpegError
from boothsync.media.probe import probe_file
from boothsync.project.models import Project, RoomSound
from boothsync.project.store import NotFound
from boothsync.room import RoomFile, channel_choices, find_room, join_parts, new_room, read_room_file, room_files, sound_rows, take_recording

router = APIRouter(prefix="/api/projects/{project_id}")

MUSIC = "music"


class SoundsBody(BaseModel):
    paths: list[str]
    room_id: str | None = None


class KindBody(BaseModel):
    id: str  # a room sound's id, or "music"
    kind: Literal["music", "room"]


class RoomPatch(BaseModel):
    label: str | None = Field(default=None, max_length=120)
    audio_pair: int | None = Field(default=None, ge=0)
    mic_distance_m: float | None = Field(default=None, ge=0.0, le=80.0)


def _room(p: Project, room_id: str) -> RoomSound:
    room = find_room(p, room_id)
    if room is None:
        raise NotFound(f"unknown room sound: {room_id}")
    return room


def _read(files: list[Path]) -> tuple[list[RoomFile], list[str]]:
    """(the readable ones, the names of the others)."""
    good, bad = [], []
    for f in files:
        try:
            good.append(read_room_file(f))
        except (FFmpegError, OSError, StopIteration):
            bad.append(f.name)
    return good, bad


def _start(svc: Services, project_id: str, rec_ids: list[str]) -> None:
    svc._sync_missing(project_id, rec_ids)  # reads the originals: beside the preview, not after it
    for rid in rec_ids:
        svc.submit_proxy(project_id, rid)


def _same(a: str, b: str) -> bool:
    return Path(a).resolve() == Path(b).resolve()


@router.post("/sounds")
def add_sounds(project_id: str, body: SoundsBody, svc: Services = Depends(get_services)) -> dict:
    """400 no_paths / not_found / no_audio (nothing there is a sound file BoothSync reads) / already_added."""
    current = svc.load(project_id)
    if body.room_id is not None:
        _room(current, body.room_id)
    if not body.paths:
        raise ApiError(400, {"error": "no_paths"})
    files, bad = _read(room_files([require_path(p) for p in body.paths]))
    if not files:
        what = f"{bad[0]} can't be read as sound." if bad else "No sound files there. Add a WAV, MP3, M4A, AIFF or FLAC file."
        raise ApiError(400, {"error": "no_audio", "detail": what})

    have = {str(Path(f).resolve()) for c in sound_rows(current) for r in c.recordings for f in r.files}
    if current.master_audio is not None:
        have.add(str(Path(current.master_audio.path).resolve()))
    fresh = [f for f in files if str(f.path.resolve()) not in have]
    if not fresh:
        raise ApiError(400, {"error": "already_added", "detail": f"{files[0].path.name} is in this project already."})

    music: RoomFile | None = None
    if current.master_audio is None and body.room_id is None:
        music, fresh = fresh[0], fresh[1:]
    takes = join_parts(fresh)

    def add(p: Project) -> tuple[list[str], list[str]]:
        if music is not None and p.master_audio is None:
            use_master(p, probe_file(music.path))
        known = {r.id for c in sound_rows(p) for r in c.recordings}
        rooms, recs = [], []
        for take in takes:
            rec = take_recording(take)
            if rec.id in known:
                continue
            recs.append(rec.id)
            if body.room_id is not None:
                room = _room(p, body.room_id)
                # the row's channels are picked once: a file without them keeps its first
                if [c.first for c in channel_choices(take[0].tracks)] == [c.first for c in room.channels] and room.recordings:
                    rec.audio_pair = room.recordings[0].audio_pair
                room.recordings.append(rec)
            else:
                room = new_room(take, {c.label for c in sound_rows(p)})
                p.room_sounds.append(room)
            rooms.append(room.id)
        return rooms, recs

    rooms, recs = svc.mutate(project_id, add)
    if music is not None:
        after_master(project_id, None, svc)
    _start(svc, project_id, recs)
    return {"project": project_view(svc.load(project_id)), "music": music is not None,
            "rooms": list(dict.fromkeys(rooms)), "unreadable": bad}


@router.put("/sound-kind")
def set_kind(project_id: str, body: KindBody, svc: Services = Depends(get_services)) -> Project:
    """A room sound becomes the music (the music then becomes a room sound), or the music becomes a room
    sound (the project's only other room sound then becomes the music; with none, or several to choose
    from, the project waits for its music). 409 joined_parts: the music has to be one file."""
    p0 = svc.load(project_id)
    before = p0.master_audio
    if body.id == MUSIC:
        if body.kind == "music":
            return project_view(p0)
        if before is None:
            raise ApiError(400, {"error": "no_master", "detail": "There is no music yet."})
        single = [r for r in p0.room_sounds if len(r.recordings) == 1 and len(r.recordings[0].files) == 1]
        rise = single[0] if len(p0.room_sounds) == 1 and single else None
    else:
        rise = _room(p0, body.id)
        if body.kind == "room":
            return project_view(p0)
        if sum(len(r.files) for r in rise.recordings) != 1:
            raise ApiError(409, {"error": "joined_parts",
                                 "detail": f"{rise.label} is made of several files. The music has to be one file."})

    def info_of(path: str, read):
        try:
            return read(require_path(path))
        except FFmpegError as exc:
            raise ApiError(400, {"error": "unreadable_media", "path": path, "detail": exc.stderr_tail}) from None

    # both files are read before anything changes: one that is away changes nothing
    music = info_of(rise.recordings[0].files[0], probe_file) if rise is not None else None
    down = info_of(before.path, read_room_file) if before is not None else None
    rise_id = rise.id if rise is not None else None

    def swap(p: Project) -> list[str]:
        if (p.master_audio.path if p.master_audio else None) != (before.path if before else None):
            raise ApiError(409, {"error": "changed", "detail": "The music changed meanwhile. Try again."})
        if rise_id is not None:
            room = _room(p, rise_id)
            for r in room.recordings:
                p.sync.pop(r.id, None)
            svc._drop_room(p, room)
        use_master(p, music)
        if down is None:
            return []
        room = new_room([down], {c.label for c in sound_rows(p)})
        p.room_sounds.append(room)
        return [r.id for r in room.recordings]

    recs = svc.mutate(project_id, swap)
    if rise is not None:
        gone = {r.id for r in rise.recordings}
        for job in svc.jobs.list(project_id):
            if job.target in gone and job.status in ("queued", "running"):
                svc.jobs.cancel(job.id)
    after_master(project_id, before, svc)
    _start(svc, project_id, recs)
    return project_view(svc.load(project_id))


@router.patch("/rooms/{room_id}")
def patch_room(project_id: str, room_id: str, body: RoomPatch, svc: Services = Depends(get_services)) -> RoomSound:
    """Other channels are prepared again, and synced again unless the recording is in time already: they
    were recorded by the same clock."""

    def patch(p: Project) -> tuple[RoomSound, list[str], list[str]]:
        room = _room(p, room_id)
        redo: list[str] = []
        if body.label is not None and body.label.strip():
            room.label = " ".join(body.label.split())
        if body.mic_distance_m is not None:
            room.mic_distance_m = body.mic_distance_m
        if body.audio_pair is not None:
            if body.audio_pair not in [c.first for c in room.channels]:
                raise ApiError(400, {"error": "invalid_body", "detail": "audio_pair: this recording has no such channels"})
            for rec in room.recordings:
                total = (rec.media[0].audio_channels if rec.media else None) or 2
                if rec.audio_pair != body.audio_pair and body.audio_pair < total:
                    rec.audio_pair, rec.proxy_path, rec.audio_gain_db = body.audio_pair, None, 0.0
                    redo.append(rec.id)
        placed = {rid for rid, s in p.sync.items() if s.status in ("ok", "manual")}
        again = [rid for rid in redo if rid not in placed] if p.master_audio is not None else []
        for rid in again:
            p.sync.pop(rid, None)
        return room.model_copy(deep=True), redo, again

    room, redo, again = svc.mutate(project_id, patch)
    for rid in redo:
        svc.submit_proxy(project_id, rid)
    for rid in again:
        svc.resync(project_id, rid)
    return room


@router.delete("/rooms/{room_id}")
def delete_room(project_id: str, room_id: str, svc: Services = Depends(get_services)) -> dict:
    _room(svc.load(project_id), room_id)
    svc.remove_camera(project_id, room_id)
    return {"ok": True}
