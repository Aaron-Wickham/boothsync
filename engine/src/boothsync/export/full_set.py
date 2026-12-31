"""The full-set export: the edit over the master audio as a neutral `ExportSequence`.

Sequence time 0 is the start handle S, moved to the nearest frame of the master (the frame grid and
picture placement: export/common.py). Model audio track 0 is the master, track 1 the room sound (and, for
a room recording with the PA taken out, track 2 the untouched recording, switched off); the
writer turns each stereo track into a left/right pair. With the crowd on, track 1 is one item: the
room camera's sound rendered on the master's clock (export/crowd_stem.py), not the camera's files.
"""

from __future__ import annotations

import math
from pathlib import Path
from collections.abc import Callable

from pydantic import BaseModel

from boothsync.analysis.effective import EffectiveAnalysis
from boothsync.edit.footage import recording_spans
from boothsync.edit.models import Shot
from boothsync.export.fades import (
    FadePlan, edge_ramp, fade_keys, fade_plan, master_gain, picture_opacity, room_level,
)
from boothsync.export.common import (
    CROWD_STEM, Builder, MediaTable, Piece, apply_colour, apply_cuts, colour_marker, flash_items, flash_transitions, gap_markers, has_sound,
    held_markers, held_recording, item_name, lights_of, merge_keys, motion_of, music_markers, shot_recording, snap, still_item,
    still_problems, video_item,
)
from boothsync.export.crowd_ride import Ride
from boothsync.export.framed import Framed, Framer, framing_of, framing_as
from boothsync.export.crowd_stem import Stem, bed_stretches, edge_gain
from boothsync.export.timeline import LEVEL_MAX, ClipItem, ExportSequence, Keyframe, Lumetri, Marker, Param, rate_of
from boothsync.export.rate import export_fps
from boothsync.export.room_file import original_items
from boothsync.jobs.failure import SaidError
from boothsync.project.models import ExportSettings, MediaInfo, Project
from boothsync.room import find_room, only_music, room_ids, row_name, sound_view
from boothsync.aim import aim_item, held_still
from boothsync.edit.picture import run_spans

_EPS = 1e-9
# the music must leave this much between the end of the first crossfade and the start of the second:
# at least 3 frames at any rate from 23.976 fps up, so the two room items on one track never overlap
# once each reaches a frame over its inner edge (_reach_fade_key)
MIN_GAP_S = 0.15


# -- limits ------------------------------------------------------------------


class RoomCamera(BaseModel):
    camera_id: str
    label: str
    has_sound: bool
    kind: str = "camera"  # "room": sound recorded in the room with its own recorder (boothsync.room)
    lead_max_s: int
    tail_max_s: int


class Limits(BaseModel):
    lead_min: int
    lead_max: int
    tail_min: int
    tail_max: int
    # what holds lead_max and tail_max: the room sound's name when it starts later (or stops earlier) than
    # the cameras' picture does, None when the cameras do
    lead_room: str | None = None
    tail_room: str | None = None


class Effective(BaseModel):
    lead_s: int
    tail_s: int
    start: float
    end: float
    lead_clamped: bool
    tail_clamped: bool


def _check_span(settings: ExportSettings, music_span: tuple[float, float]) -> None:
    m0, m1 = music_span
    if (m1 - settings.crossfade_s) - (m0 + settings.crossfade_s) < MIN_GAP_S - _EPS:
        raise SaidError("The music is too short for two crossfades; shorten the crossfade or pick longer music.")


def sound_reach(project: Project, camera_id: str) -> tuple[float, float] | None:
    project = sound_view(project)
    spans = recording_spans(project)
    cam = next((c for c in project.cameras if c.id == camera_id), None)
    reach = [spans[r.id] for r in (cam.recordings if cam else []) if r.id in spans and has_sound(r)]
    if not reach:
        return None
    return min(a for a, _ in reach), max(b for _, b in reach)


def room_cameras(project: Project, music_span: tuple[float, float]) -> list[RoomCamera]:
    """What can be the room sound: the room's own recordings, then the cameras."""
    m0, m1 = music_span
    out = []
    rooms = room_ids(project)
    for cam in sound_view(project).cameras:
        kind = "room" if cam.id in rooms else "camera"
        if not cam.recordings:
            continue  # no footage at all (its only import failed): not a room-sound choice
        if cam.angle_of:
            continue  # the same mic as its first angle
        reach = sound_reach(project, cam.id)
        if reach is None:
            out.append(RoomCamera(camera_id=cam.id, label=row_name(cam), has_sound=False, kind=kind, lead_max_s=0, tail_max_s=0))
        else:
            out.append(RoomCamera(
                camera_id=cam.id, label=row_name(cam), has_sound=True, kind=kind,
                lead_max_s=max(0, math.floor(m0 - reach[0] + _EPS)),
                tail_max_s=max(0, math.floor(reach[1] - m1 + _EPS)),
            ))
    return out


ROOM_MIN = 0.5  # of the music


def _heard(project: Project, cam_id: str, music_span: tuple[float, float]) -> float:
    """How much of the music (0..1) the camera or room sound was recording."""
    m0, m1 = music_span
    got = sum(max(0.0, min(s.b, m1) - max(s.a, m0)) for s in bed_stretches(project, cam_id))
    return got / max(1e-6, m1 - m0)


def default_room_camera(project: Project, music_span: tuple[float, float]) -> str | None:
    """"Auto": the camera whose mic scores best (export/room_mic.py: coverage, clipping, rumble,
    steadiness); when no camera's sound can be read, the first with 15 s handles, else the first with sound.
    A recorder that was put in the room for this comes before any camera's mic, when it heard at least
    ROOM_MIN of the music and has the room on it, not just the music again (a mixer's output)."""
    cams = [c for c in room_cameras(project, music_span) if c.has_sound]
    rooms = [c for c in cams if c.kind == "room" and not only_music(find_room(project, c.camera_id))
             and _heard(project, c.camera_id, music_span) >= ROOM_MIN]
    cams = rooms or [c for c in cams if c.kind != "room"] or cams
    if len(cams) > 1:
        from boothsync.export.room_mic import best_mic, mic_scores

        best = best_mic(mic_scores(project, music_span, [c.camera_id for c in cams]))
        if best is not None:
            return best
    for c in cams:
        if c.lead_max_s >= 15 and c.tail_max_s >= 15:
            return c.camera_id
    return cams[0].camera_id if cams else None


def room_camera_for(project: Project, settings: ExportSettings, music_span: tuple[float, float]) -> str | None:
    """The camera whose sound is the room sound: the chosen one if it has sound, else the default."""
    cams = {c.camera_id: c for c in room_cameras(project, music_span)}
    chosen = cams.get(settings.room_camera_id) if settings.room_camera_id else None
    if chosen is not None and chosen.has_sound:
        return chosen.camera_id
    return default_room_camera(project, music_span)


def limits(project: Project, settings: ExportSettings, music_span: tuple[float, float]) -> Limits:
    _check_span(settings, music_span)
    m0, m1 = music_span
    lo = hi = math.ceil(max(settings.picture_fade_s, settings.room_fade_s) - _EPS)
    spans = recording_spans(project)
    starts = [a for a, _ in spans.values()]
    ends = [b for _, b in spans.values()]
    first = min(starts) if starts else m0
    last = max(ends) if ends else m1
    room = room_camera_for(project, settings, music_span)
    if not starts and room is None:  # only the music: there is no picture or room to fade in before it
        lo = hi = 0
    reach = sound_reach(project, room) if room else None
    lead_room = tail_room = None
    if reach:
        label = next(c.label for c in sound_view(project).cameras if c.id == room)
        lead_room = label if reach[0] > first + _EPS else None
        tail_room = label if reach[1] < last - _EPS else None
        first, last = max(first, reach[0]), min(last, reach[1])
    return Limits(
        lead_min=lo, tail_min=hi, lead_room=lead_room, tail_room=tail_room,
        lead_max=max(lo, math.floor(m0 - first + _EPS)),
        tail_max=max(hi, math.floor(last - m1 + _EPS)),
    )


def effective(settings: ExportSettings, lim: Limits, music_span: tuple[float, float]) -> Effective:
    _check_span(settings, music_span)
    lead = min(max(settings.lead_s, lim.lead_min), lim.lead_max)
    tail = min(max(settings.tail_s, lim.tail_min), lim.tail_max)
    return Effective(
        lead_s=lead, tail_s=tail, start=music_span[0] - lead, end=music_span[1] + tail,
        lead_clamped=lead != settings.lead_s, tail_clamped=tail != settings.tail_s,
    )


def sequence_window(project: Project, settings: ExportSettings, music_span: tuple[float, float]) -> tuple[float, float]:
    """The master moment of the sequence's frame 0 (S on the master's frame grid) and the sequence's
    length in seconds: the stretch a crowd stem must cover."""
    eff = effective(settings, limits(project, settings, music_span), music_span)
    fps = export_fps(project)
    start = snap(eff.start, fps)
    return start, round((eff.end - start) * fps.value) / fps.value


# -- items and their keys -----------------------------------------------------


def _zone_keys(
    b: Builder, item: ClipItem, zones: list[tuple[float, float]], fn: Callable[[float], float], scale: float
) -> list[Keyframe]:
    """Fade keys over the parts of `zones` this item overlaps, clamped into the item's frames.
    Overlapping zones are keyed as one stretch, so frames only ever increase."""
    t0, t1 = b.time(item.start), b.time(item.end)
    last = item.end - 1
    union: list[tuple[float, float]] = []
    for z0, z1 in sorted(zones):
        if union and z0 <= union[-1][1] + _EPS:
            union[-1] = (union[-1][0], max(union[-1][1], z1))
        else:
            union.append((z0, z1))
    keys: list[Keyframe] = []
    for z0, z1 in union:
        w0, w1 = max(z0, t0), min(z1, t1)
        if w1 - w0 < _EPS:
            continue
        keys += fade_keys(fn, w0, w1, lambda t: min(max(b.frame(t), item.start), last), scale)
    return merge_keys(keys)


def _fit(m: MediaInfo, width: int, height: int) -> float:
    """The scale (%) at which the source fills the frame: wider sources lose the sides."""
    return max(width / m.width, height / m.height) * 100.0


def full_set_sequence(
    project: Project,
    shots: list[Shot],
    a: EffectiveAnalysis,
    settings: ExportSettings,
    room_gain_db: tuple[float, float] = (0.0, 0.0),
    channels: Callable[[str], int] | None = None,
    crowd_db: float | None = None,
    colour: dict[str, Lumetri] | None = None,
    stills: Path | None = None,
    crowd_stem: Stem | None = None,
    problems: list[str] | None = None,
    ride: Ride | None = None,
    room_file: bool = False,
    framed: Framed | None = None,
) -> ExportSequence:
    """`framed`: for a video in another shape than the project's: its size, each camera framed as in the clips.
    `room_file`: a room sound is the recorder's own file on the timeline (the XMLs), not the rendered
    bed (the MP4, which is placed to the sample); with the PA taken out the bed plays and the file is
    on a third track, switched off. `crowd_db`: the crowd's gain under the music (None: no crowd); `ride`: the crowd's level riding the
    music (export/crowd_ride.py; None: flat); `colour`: a Lumetri per camera id;
    `stills`: where held frames' still images are written (None: named only, for fingerprints);
    `crowd_stem`: the rendered bed over `sequence_window` (None: named only); `problems`: what went
    wrong that the user should hear about is added to it."""
    m0, m1 = a.music_span
    eff = effective(settings, limits(project, settings, a.music_span), a.music_span)
    fps_obj = export_fps(project)
    rate = rate_of(fps_obj)
    # frame 0 on a frame of the master: its in-point is then that very moment
    s, e = snap(eff.start, fps_obj), eff.end
    width, height = framed.size if framed is not None else (project.settings.width, project.settings.height)
    b = Builder(project, fps_obj, s, stills, (width, height))
    duration = b.frame(e)
    plan = fade_plan(settings, a.music_span, eff.lead_s, eff.tail_s)
    media = MediaTable(b.fps, channels)
    media_id = media.recording

    video = _video_items(b, shots, s, e, width, height, media_id, media, Framer(b, framed) if framed is not None else None)
    _fade_picture(b, video, plan)
    master = _master_item(b, project, plan, media)
    more: list[list[ClipItem]] = []
    cam_id = room_camera_for(project, settings, a.music_span)
    room_sound = find_room(project, cam_id)
    if room_sound is not None and room_file:
        level = _bed_level(b, project, settings, cam_id, plan, room_gain_db, crowd_db, duration, ride)
        tracks = [] if level is None else original_items(b, project, room_sound, media, duration, *level)
        room, more = (tracks[0], tracks[1:]) if tracks else ([], [])
        if crowd_stem is not None and room:
            more = [[i.model_copy(update={"enabled": False}) for i in t] for t in tracks]
            room = _crowd_item(b, project, settings, a.music_span, plan, room_gain_db, crowd_db, crowd_stem,
                               media, duration, ride)
    elif crowd_db is not None or (room_sound is not None and crowd_stem is not None):
        room = _crowd_item(b, project, settings, a.music_span, plan, room_gain_db, crowd_db, crowd_stem or CROWD_STEM,
                           media, duration, ride)
    else:
        room = _room_items(b, project, settings, a.music_span, plan, room_gain_db, media_id)
    apply_cuts(b, project, shots, video, a.parts, shots)
    if colour is not None:
        apply_colour(project, video, colour)
    if problems is not None:
        problems += still_problems(b) + held_still(project, shots)
    lights = lights_of(shots, b.frame, duration)
    white = flash_items(lights, media, stills, width, height)

    return ExportSequence(
        name=f"{project.name} · full set", width=width, height=height, rate=rate, duration=duration,
        video=[video, white] if white else [video], audio=[[master] if master else [], room, *more], media=media.all(),
        markers=_markers(b, project, video, a, duration, shots),
        transitions=flash_transitions(shots, b.frame, duration), lights=lights,
    )


def _video_items(
    b: Builder, shots: list[Shot], s: float, e: float, width: int, height: int, media_id, media: MediaTable | None = None,
    framer: Framer | None = None,
) -> list[ClipItem]:
    live = sorted((x for x in shots if x.end > s and x.start < e), key=lambda x: x.start)
    if not live:
        return []
    edges = [0] + [b.frame(x.start) for x in live[1:]] + [b.frame(e)]
    items: list[ClipItem] = []
    runs = run_spans(shots)
    for n, shot in enumerate(live):
        fa, fb = edges[n], edges[n + 1]
        ta, tb = (s if n == 0 else shot.start), (e if n == len(live) - 1 else shot.end)
        if fb <= fa:
            continue
        held = held_recording(b, shot)
        if held is not None and media is not None and held.media:
            # no camera has picture here: its frame holds as a still (boothsync.edit.picture)
            item = still_item(b, media, shot, fa, fb, _fit(held.media[0], width, height))
            if item is not None:
                if framer is not None:
                    framer.lay_still(item, held, framing_of(b.project, shot), shot.hold or 0.0, held.media[0])
                items.append(item)
                continue
        rec = shot_recording(b, shot)
        pieces = b.pieces(rec, ta, tb, fa, fb) if rec else []
        # the first cut, stretched back to S, starts where its own picture does (stand-ins before that);
        # without picture of its own (no footage) the stand-ins fill up to the cut itself, which stays black
        first = (pieces[0].start if pieces else max(fa, b.frame(shot.start)))
        last = (pieces[-1].end if pieces else min(fb, b.frame(shot.end)))
        if n == 0:
            items += _lead_in(b, shot.camera_id, first, media_id, width, height, framer)
        # Motion runs over the cut as it lands: a stretched first / last cut from its own first frame to
        # its own last (the app re-spans it the same way, lib/exportPicture.ts)
        ra = min(first, max(fa, b.frame(shot.start))) if n == 0 else fa
        rb = max(last, min(fb, b.frame(shot.end))) if n == len(live) - 1 else fb
        motion = motion_of(shot, ra, rb, b.frame)
        for p in pieces:
            fit = _fit(p.rec.media[p.file], width, height)
            item = video_item(p, media_id(p.rec, p.file), fit, motion)
            if framer is not None:
                framer.lay(item, p, framing_of(b.project, shot), motion, ra, rb)
            aim_item(b, item, p, shot, runs[id(shot)])
            items.append(item)
        if n == len(live) - 1:
            items += _tail_out(b, shot.camera_id, last, fb, media_id, width, height, framer)
    return items


def _fill(b: Builder, camera_id: str | None, f0: int, f1: int, media_id, width, height, framer: Framer | None = None) -> list[ClipItem]:
    """Stand-in items covering sequence frames [f0, f1]: the same camera's other recordings first, then
    any camera, chained as each runs out. Where nothing has picture the stretch stays empty."""
    out: list[ClipItem] = []
    cursor = f0
    while cursor < f1:
        t = b.time(cursor)
        live = [
            r for c in b.project.cameras for r in c.recordings
            if r.id in b.spans and r.media and b.spans[r.id][0] <= t + _EPS and b.frame(b.spans[r.id][1]) > cursor
        ]
        if not live:
            ahead = [
                b.frame(b.spans[r.id][0]) for c in b.project.cameras for r in c.recordings
                if r.id in b.spans and r.media and cursor < b.frame(b.spans[r.id][0]) < f1
            ]
            if not ahead:
                break
            cursor = min(ahead)
            continue
        mine = [r for r in live if any(r in c.recordings for c in b.project.cameras if c.id == camera_id)]
        rec = max(mine or live, key=lambda r: b.spans[r.id][1])
        pieces = b.pieces(rec, t, b.time(f1), cursor, f1)
        if not pieces:
            break
        for p in pieces:
            item = video_item(p, media_id(p.rec, p.file), _fit(p.rec.media[p.file], width, height), None)
            if framer is not None:
                cam = next(c for c in b.project.cameras if any(r is rec for r in c.recordings))
                framer.lay(item, p, framing_as(b.project, cam), None, p.start, p.end)
            aim_item(b, item, p)
            out.append(item)
        cursor = pieces[-1].end
    return out


def _lead_in(b: Builder, camera_id, first_start: int, media_id, width, height, framer) -> list[ClipItem]:
    """When the first cut's picture starts after S, other footage fills [S, its start]."""
    return _fill(b, camera_id, 0, first_start, media_id, width, height, framer) if first_start > 0 else []


def _tail_out(b: Builder, camera_id, last_end: int, total: int, media_id, width, height, framer) -> list[ClipItem]:
    return _fill(b, camera_id, last_end, total, media_id, width, height, framer) if total > last_end else []


def _fade_picture(b: Builder, items: list[ClipItem], plan: FadePlan) -> None:
    zones = [(plan.start, plan.start + plan.picture), (plan.end - plan.picture, plan.end)]
    for item in items:
        keys = _zone_keys(b, item, zones, lambda t: picture_opacity(t, plan), 100.0)
        if keys:
            item.params.append(Param(name="opacity", value=100.0, keys=keys))


def _master_item(
    b: Builder, project: Project, plan: FadePlan, media: MediaTable
) -> ClipItem | None:
    info = project.master_audio
    if info is None:
        return None
    mid = media.master(info)
    start = max(0, b.frame(0.0))
    src_in = max(0, round(plan.start * b.fps))
    end = min(b.frame(plan.end), start + mid.duration - src_in)
    if end <= start:
        return None
    item = ClipItem(
        name=item_name(info.path), media_id=mid.id, start=start, end=end, src_in=src_in, src_out=src_in + end - start,
    )
    zones = [(plan.music_start, plan.music_start + plan.cross), (plan.music_end - plan.cross, plan.music_end)]
    item.params.append(Param(name="level", value=1.0, keys=_zone_keys(b, item, zones, lambda t: master_gain(t, plan), 1.0)))
    return item


def _reach_fade_key(b: Builder, p: Piece, t0: float, t1: float, intro: bool) -> None:
    """The intro item ends where the master takes over and the outro starts there; the crossfade's 0
    key sits on that frame, which the exclusive end (or a rounded start) would leave outside the
    item. Extend the item one frame over that inner edge, while the file has the frame."""
    file_frames = round(p.rec.media[p.file].duration_s * b.fps)
    if intro and p.end == b.frame(t1) and p.src_out < file_frames:
        p.end += 1
        p.src_out += 1
    if not intro and p.start == b.frame(t0) and p.start > 0 and p.src_in > 0:
        p.start -= 1
        p.src_in -= 1


def _room_items(
    b: Builder, project: Project, settings: ExportSettings, span: tuple[float, float], plan: FadePlan,
    db: tuple[float, float], media_id,
) -> list[ClipItem]:
    """The room sound on A3/A4 without the crowd: an intro item [S, M0+x] and an outro item [M1-x, E],
    from the camera's own files (a few seconds each: no drift to speak of)."""
    cam_id = room_camera_for(project, settings, span)
    if cam_id is None:
        return []
    intro, outro = 10 ** (db[0] / 20), 10 ** (db[1] / 20)
    windows = [(True, False, (plan.start, plan.music_start + plan.cross)),
               (False, True, (plan.music_end - plan.cross, plan.end))]
    out: list[ClipItem] = []
    for first, last, (t0, t1) in windows:
        pieces = b.camera_pieces(cam_id, t0, t1, need_sound=True)
        if not pieces:
            continue
        # sound that starts after S (or ends before E) rises from its own first moment (sinks to its last)
        lo = b.time(pieces[0].start) if first and pieces[0].start > b.frame(plan.start) else None
        hi = b.time(pieces[-1].end) if last and pieces[-1].end < b.frame(plan.end) else None
        zones = [
            (plan.start, plan.start + plan.room), (plan.music_start, plan.music_start + plan.cross),
            (plan.music_end - plan.cross, plan.music_end), (plan.end - plan.room, plan.end),
        ]
        if lo is not None:
            zones.append((lo, lo + plan.room))
        if hi is not None:
            zones.append((hi - plan.room, hi))

        def gain(t: float, lo=lo, hi=hi) -> float:
            return min(room_level(t, plan, intro, outro) * edge_ramp(t, lo, hi, plan), LEVEL_MAX)

        for p in pieces:
            _reach_fade_key(b, p, t0, t1, first)
            item = ClipItem(
                name=item_name(p.rec.media[p.file].path), media_id=media_id(p.rec, p.file), start=p.start, end=p.end,
                src_in=p.src_in, src_out=p.src_out,
            )
            keys = _zone_keys(b, item, zones, gain, 1.0)
            item.params.append(Param(name="level", value=gain(b.time(item.start)), keys=keys))
            out.append(item)
    return out


def _crowd_item(
    b: Builder, project: Project, settings: ExportSettings, span: tuple[float, float], plan: FadePlan,
    db: tuple[float, float], crowd_db: float | None, stem: Stem, media: MediaTable, duration: int,
    ride: Ride | None = None,
) -> list[ClipItem]:
    """The room track with the crowd on: the rendered bed as one item over the whole sequence, at
    room_level (the louder of room and crowd). Where the camera's sound starts after S, stops before E
    or has a gap mid-set, the level rises from and sinks to those moments over the room fade (the stem
    itself is silent where the camera has nothing). Empty when the camera has no sound in [S, E]."""
    level = _bed_level(b, project, settings, room_camera_for(project, settings, span), plan, db, crowd_db, duration, ride)
    if level is None:
        return []
    gain, keys_of = level
    item = ClipItem(name=item_name(stem.path), media_id=media.stem(stem, duration), start=0, end=duration,
                    src_in=0, src_out=duration)
    item.params.append(Param(name="level", value=gain(b.time(0)), keys=keys_of(item, gain)))
    return [item]


def _bed_level(
    b: Builder, project: Project, settings: ExportSettings, cam_id: str | None, plan: FadePlan,
    db: tuple[float, float], crowd_db: float | None, duration: int, ride: Ride | None = None,
):
    """The room track's level over the whole sequence, as (the level at a master moment, the keys of an
    item that follows a level). `crowd_db` None: silent under the music. None when there is no sound."""
    t0, t1 = b.time(0), b.time(duration)
    stretches = [s for s in bed_stretches(project, cam_id) if s.b > t0 and s.a < t1]
    if not stretches or duration <= 0:
        return None
    intro, outro = 10 ** (db[0] / 20), 10 ** (db[1] / 20)
    crowd = 0.0 if crowd_db is None else 10 ** (crowd_db / 20)
    zones = [
        (plan.start, plan.start + plan.room), (plan.music_start, plan.music_start + plan.cross),
        (plan.music_end - plan.cross, plan.music_end), (plan.end - plan.room, plan.end),
    ]
    for s in stretches:
        if s.a > plan.start + _EPS:
            zones.append((s.a, s.a + plan.room))
        if s.b < plan.end - _EPS:
            zones.append((s.b - plan.room, s.b))

    def gain(t: float) -> float:
        own = edge_gain(stretches, t, plan.room, plan.start, plan.end)
        under = crowd * (ride.gain(t) if ride is not None else 1.0)
        return min(room_level(t, plan, intro, outro, under) * own, LEVEL_MAX)

    def keys_of(item: ClipItem, fn: Callable[[float], float]) -> list[Keyframe]:
        keys = _zone_keys(b, item, zones, fn, 1.0)
        if ride is None:
            return keys
        # one key on each of the ride's points (straight between them, as the ride is)
        have = {k.frame for k in keys}
        for t in ride.times(max(t0, b.time(item.start)), min(t1, b.time(item.end))):
            fr = min(max(b.frame(t), item.start), item.end - 1)
            if fr not in have:
                keys.append(Keyframe(frame=fr, value=fn(b.time(fr))))
                have.add(fr)
        return merge_keys(sorted(keys, key=lambda k: k.frame))

    return gain, keys_of


# -- markers ------------------------------------------------------------------


def _markers(
    b: Builder, project: Project, video: list[ClipItem], a: EffectiveAnalysis, duration: int, shots: list[Shot] = ()
) -> list[Marker]:
    out = [colour_marker(project), *music_markers(b, a, duration, songs=True), *gap_markers(video, duration),
           *held_markers(b, list(shots), duration)]
    out.sort(key=lambda m: m.frame)
    return out
