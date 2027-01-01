"""Room sound routes: sound recorded in the room with its own recorder (boothsync.room).

- POST   /sounds           {paths, room_id?}  -> {project, music, rooms}: audio files added. The first one is the
                           music while the project has none (of a recorder's take, the track with the music on
                           it); every other take is a room sound (parts of one take joined, the files a recorder
                           wrote side by side its tracks). More tracks of a take that is there join it. With
                           `room_id` they join that row, each take synced on its own.
- PUT    /sound-kind       {id, kind}  -> the project: a file is the music or room sound. `id`: a room
                           sound's, or "music". The two trade places.
- PATCH  /rooms/{id}       {label?, audio_pair?, mic_distance_m?, track? + on?}  -> the room sound. `track`: a track's
                           name, turned on or off; 409 last_track: one stays on.
                           `tracks` [{rec, on, chosen}]: every take's tracks as they were (an undo)
- DELETE /rooms/{id}       -> {ok}; the files stay where they are
"""
from __future__ import annotations

from pathlib import Path
from typing import Literal

import numpy as np
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from boothsync.api.projects import after_master, joined_music, use_master
from boothsync.api.services import ApiError, Services, get_services, new_here, project_view, require_path
from boothsync.media.ffmpeg import FFmpegError
from boothsync.media.audio_clip import clip_samples
from boothsync.media.probe import probe_file
from boothsync.music_parts import sources_of, take_of
from boothsync.project.models import Project, Recording, RoomSound
from boothsync.api.removed import drop_room
from boothsync.project.store import NotFound
from boothsync.room import (
    RoomFile, add_tracks, channel_choices, find_room, group_takes, heard_key, home_of, join_parts, new_room, read_room_file,
    room_files, sound_rows, take_name, take_recording, use_heard,
)

router = APIRouter(prefix="/api/projects/{project_id}")

MUSIC = "music"


class SoundsBody(BaseModel):
    paths: list[str]
    room_id: str | None = None


class KindBody(BaseModel):
    id: str  # a room sound's id, or "music"
    kind: Literal["music", "room"]


class TakeTracks(BaseModel):
    rec: str
    on: list[str]  # the names of the tracks that are on
    chosen: bool  # whether the user picked them (Recording.tracks_set)


class RoomPatch(BaseModel):
    label: str | None = Field(default=None, max_length=120)
    audio_pair: int | None = Field(default=None, ge=0)
    mic_distance_m: float | None = Field(default=None, ge=0.0, le=80.0)
    track: str | None = Field(default=None, max_length=120)
    on: bool = True
    tracks: list[TakeTracks] | None = None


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


def _listen(svc: Services, project_id: str, rec_ids: list[str], redo: list[str]) -> None:
    """More tracks came to these recordings: what each one is has to be heard, and `redo` play other sound."""
    for rid in redo:
        svc.submit_proxy(project_id, rid)
    p = svc.load(project_id)
    if p.master_audio is None or p.master_offline:
        return
    for rid in rec_ids:
        if _by_hand(p, rid):
            svc.submit_sync(project_id, rid, listen_only=True)
        else:
            svc.resync(project_id, rid)


def _by_hand(p: Project, rec_id: str) -> bool:
    """Whether the user put this recording where it is, moved it or said it is right."""
    s = p.sync.get(rec_id)
    return s is not None and (s.status == "manual" or s.decision_rev > 0)


def _loudness(path: Path, seconds: float) -> float:
    """How loud a file mostly is (linear, the middle of nine moments); 0 when it can't be read."""
    got = []
    for i in range(9):
        t = seconds * (i + 0.5) / 9
        try:
            x = clip_samples(path, max(0.0, t - 1), t + 1, 8000)
        except (FFmpegError, OSError, ValueError):
            return 0.0
        got.append(float(np.sqrt(np.mean(np.square(x, dtype=np.float64)))) if len(x) else 0.0)
    return float(np.median(got))


def pick_music(fresh: list[RoomFile]) -> RoomFile:
    """Which of the first sounds of a project is its music: the first file; but of a recorder's take, a file
    beside it if there is one, else the input the mixer was plugged into (clearly louder than the room's mics)."""
    takes = group_takes(join_parts(fresh))
    mine = next(g for g in takes if any(fresh[0] in t for t in g))
    if len(mine) < 2:
        return fresh[0]
    other = next((f for f in fresh if any(len(g) == 1 and f in g[0] for g in takes)), None)
    if other is not None:
        return other
    rec = take_recording(*mine)
    level = {t.name: _loudness(Path(t.files[0]), t.media[0].duration_s) for t in rec.tracks if len(t.files) == 1}
    inputs = [t for t in rec.tracks if t.label.startswith("Input") and level.get(t.name)]
    if not inputs:
        return fresh[0]
    best = max(inputs, key=lambda t: level[t.name])
    mics = max((level.get(t.name, 0.0) for t in rec.tracks if t.label == "Room mics"), default=0.0)
    if level[best.name] < 2 * mics:
        return fresh[0]
    return next(f for f in fresh if str(f.path) == best.files[0])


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

    have = {str(Path(f).resolve()) for c in sound_rows(current) for r in c.recordings
            for f in [*r.files, *(x for t in r.tracks for x in t.files)]}
    if current.master_audio is not None:
        have |= {str(Path(f).resolve()) for f in [current.master_audio.path, *sources_of(current.master_audio.path)]}
    fresh = [f for f in files if str(f.path.resolve()) not in have]
    if not fresh:
        raise ApiError(400, {"error": "already_added", "detail": f"{files[0].path.name} is in this project already."})

    music: RoomFile | None = None
    if current.master_audio is None and body.room_id is None:
        music = pick_music(fresh)
    whole = take_of(music.path, [f.path for f in fresh]) if music is not None else []
    fresh = [f for f in fresh if f.path not in whole]
    song = joined_music(svc, project_id, whole) if len(whole) > 1 else music.path if music is not None else None
    takes = group_takes(join_parts(fresh))

    def add(p: Project) -> tuple[list[str], list[str], list[str], list[str]]:
        if music is not None and p.master_audio is None:
            use_master(p, probe_file(song))
        known = {r.id: r for c in sound_rows(p) for r in c.recordings}
        rooms, recs, more, redo = [], [], [], []
        for tracks in takes:
            take = tracks[0]
            home = home_of(p, tracks)
            if home is not None:  # more tracks of a take that is here
                room, rec = home
                was, named = heard_key(rec), room.label == Path(rec.files[0]).stem
                if not add_tracks(rec, tracks):
                    continue
                if named:  # after its only file until now
                    room.label = take_name(take[0].path)
                if heard_key(rec) != was:
                    rec.proxy_path, rec.audio_gain_db = None, 0.0
                    redo.append(rec.id)
                more.append(rec.id)
                rooms.append(room.id)
                continue
            rec = take_recording(*tracks)
            if not new_here(rec, known):
                continue
            recs.append(rec.id)
            if body.room_id is not None:
                room = _room(p, body.room_id)
                # the row's channels are picked once: a file without them keeps its first
                if [c.first for c in channel_choices(take[0].tracks)] == [c.first for c in room.channels] and room.recordings:
                    rec.audio_pair = room.recordings[0].audio_pair
                _same_choice(room, rec)
                room.recordings.append(rec)
            else:
                room = new_room(take, {c.label for c in sound_rows(p)}, *tracks[1:])
                room.recordings[0].id = rec.id
                p.room_sounds.append(room)
            rooms.append(room.id)
        return rooms, recs, more, redo

    rooms, recs, more, redo = svc.mutate(project_id, add)
    if music is not None:
        after_master(project_id, None, svc)
    _start(svc, project_id, recs)
    _listen(svc, project_id, more, redo)
    return {"project": project_view(svc.load(project_id)), "music": music is not None,
            "rooms": list(dict.fromkeys(rooms)), "unreadable": bad,
            "added": [] if music is not None or more else recs}  # what an undo takes out: only when that is all it did


def _same_choice(room: RoomSound, rec: Recording) -> None:
    """The tracks the user chose in this row are the ones to hear in a take that joins it."""
    chosen = next((r for r in room.recordings if r.tracks_set), None)
    if chosen is None:
        return
    on = {t.name.lower() for t in chosen.tracks if t.on}
    if any(t.name.lower() in on for t in rec.tracks):
        for t in rec.tracks:
            t.on = t.name.lower() in on
        rec.tracks_set = True
        use_heard(rec)


def _files(r: Recording) -> int:
    return max(len(r.files), sum(len(t.files) for t in r.tracks))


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
        single = [r for r in p0.room_sounds if len(r.recordings) == 1 and _files(r.recordings[0]) == 1]
        rise = single[0] if len(p0.room_sounds) == 1 and single else None
    else:
        rise = _room(p0, body.id)
        if body.kind == "room":
            return project_view(p0)
        if sum(_files(r) for r in rise.recordings) != 1:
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

    def swap(p: Project) -> tuple[list[str], list[str], list[str]]:
        if (p.master_audio.path if p.master_audio else None) != (before.path if before else None):
            raise ApiError(409, {"error": "changed", "detail": "The music changed meanwhile. Try again."})
        if rise_id is not None:
            room = _room(p, rise_id)
            for r in room.recordings:
                p.sync.pop(r.id, None)
            drop_room(p, room)
        use_master(p, music)
        if down is None:
            return [], [], []
        home = home_of(p, [[down]])
        if home is not None:  # a track of a take that is here
            _, rec = home
            was = heard_key(rec)
            add_tracks(rec, [[down]])
            moved = heard_key(rec) != was
            if moved:
                rec.proxy_path, rec.audio_gain_db = None, 0.0
            return [], [rec.id], [rec.id] if moved else []
        room = new_room([down], {c.label for c in sound_rows(p)})
        p.room_sounds.append(room)
        return [r.id for r in room.recordings], [], []

    recs, more, redo = svc.mutate(project_id, swap)
    if rise is not None:
        gone = {r.id for r in rise.recordings}
        for job in svc.jobs.list(project_id):
            if job.target in gone and job.status in ("queued", "running"):
                svc.jobs.cancel(job.id)
    after_master(project_id, before, svc)
    _start(svc, project_id, recs)
    _listen(svc, project_id, more, redo)
    return project_view(svc.load(project_id))


@router.patch("/rooms/{room_id}")
def patch_room(project_id: str, room_id: str, body: RoomPatch, svc: Services = Depends(get_services)) -> RoomSound:
    """Other channels or tracks are prepared again, and synced again: the clock is the same, but a mic hears the
    music some milliseconds after the mixer does. A place given by hand stays."""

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
        if body.track is not None:
            mine = [(r, t) for r in room.recordings for t in r.tracks if t.name == body.track]
            if not mine:
                raise ApiError(400, {"error": "invalid_body", "detail": "track: this recording has no such track"})
            for rec, track in mine:
                if track.on == body.on:
                    continue
                if track.on and sum(t.on for t in rec.tracks) == 1:
                    raise ApiError(409, {"error": "last_track", "detail": "One track stays on. Turn another on first."})
                track.on, rec.tracks_set = body.on, True
                use_heard(rec)
                rec.proxy_path, rec.audio_gain_db = None, 0.0
                redo.append(rec.id)
        for was in body.tracks or []:
            rec = next((r for r in room.recordings if r.id == was.rec), None)
            if rec is None or not was.on or not set(was.on) <= {t.name for t in rec.tracks}:
                raise ApiError(400, {"error": "invalid_body", "detail": "tracks: this recording has no such tracks"})
            before = heard_key(rec)
            for track in rec.tracks:
                track.on = track.name in was.on
            rec.tracks_set = was.chosen
            use_heard(rec)
            if heard_key(rec) != before:
                rec.proxy_path, rec.audio_gain_db = None, 0.0
                redo.append(rec.id)
        again = [rid for rid in redo if not _by_hand(p, rid)] if p.master_audio is not None else []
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
    return {"ok": True, "removed": svc.take_out(project_id, row_id=room_id)}
