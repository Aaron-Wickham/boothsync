"""The vertical clip export: a clip's own edit as a 1080 x 1920 `ExportSequence`.

Sequence time 0 is the clip's start (the frame grid and picture placement: export/common.py). V1 has
one item per cut, split at chapter files, and no stand-ins: where a cut has no picture the track
stays empty under a "No footage here" marker. Each item is scaled to cover the frame
(clips_framing.fit) times the cut's Motion zoom, and moved across by its framing (the cut's own,
else its camera's):
- Fixed: the window's centre at x. Premiere zooms around the picture's centre, so with Motion the
  item gets two Position keys on the Scale keys' frames, the offset growing with the zoom.
- Follow the DJ: one Position key per point of the follow path (clips_framing.follow_path, in the
  recording's own time), Scale sampled on the same frames when Motion zooms. A camera without people
  data is framed Fixed.
Model audio track 0 is the master over the clip (the writer makes it A1/A2): up from silence over
the first 2 frames, down to silence over the clip's fade out on the equal-power curve. With the crowd
on (`ClipExtras`), track 1 (A3/A4) is the crowd camera's sound at the crowd gain, on the same fades:
one item, the bed rendered on the master's clock over the clip (export/crowd_stem.py), ramped where
the camera's sound starts or stops inside the clip. With colour matching on, each camera's cuts carry
its Lumetri. Frame 0 is the clip's start moved to the nearest frame of the master, so the master's
in-point is that very moment.
"""
from __future__ import annotations

import hashlib
import math
from pathlib import Path
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from boothsync.analysis.effective import EffectiveAnalysis
from boothsync.clips import clip_views
from boothsync.clips_framing import WINDOW_H, WINDOW_W, dj_of, fit, follow_path, offset_px
from boothsync.edit.models import Edit, Shot
from boothsync.edit.people import PeopleAnalysis
from boothsync.export.common import (
    CROWD_STEM, Builder, MediaTable, Piece, apply_colour, apply_cuts, colour_marker, flash_items, flash_transitions, gap_markers, held_markers,
    held_recording, item_name, lights_of, merge_keys, Motion, motion_frames, motion_of, music_markers, shot_recording, snap,
    still_item, still_problems, video_item, zoom_at,
)
from boothsync.export.crowd_ride import Ride
from boothsync.export.crowd_stem import Stem, bed_stretches, edge_gain
from boothsync.export.rate import export_fps
from boothsync.export.room_file import original_items
from boothsync.room import find_room
from boothsync.export.fades import KEY_STEP_S, fade_keys, rise
from boothsync.export.timeline import LEVEL_MAX, ClipItem, ExportSequence, Keyframe, Lumetri, Param, rate_of
from boothsync.export.xmeml import write_xmeml
from boothsync.project.models import Clip, Framing, Project, Recording, framing_for
from boothsync.sync.service import to_master, to_recording

FADE_IN_FRAMES = 2

People = Callable[[str], PeopleAnalysis | None]


@dataclass(frozen=True)
class ClipExtras:
    """What the API measured for every clip: the crowd camera and its gain (dB; None = no crowd), and a
    Lumetri per camera id (empty = no colour matching). `crowd_stem` is this clip's own rendered bed
    over `clip_window` (None: named only)."""

    crowd_camera_id: str | None = None
    crowd_db: float | None = None
    colour: dict[str, Lumetri] = field(default_factory=dict)
    crowd_stem: Stem | None = None
    ride: Ride | None = None  # the crowd's level riding the music (export/crowd_ride.py); None: flat
    room_file: bool = False  # for an XML: a room sound is the recorder's own file (as full_set_sequence's)


def clip_window(project: Project, clip: Clip) -> tuple[float, float]:
    """The master moment of the clip sequence's frame 0 and its length in seconds: what a crowd stem covers."""
    fps = export_fps(project)
    start = snap(clip.start, fps)
    return start, round((clip.end - start) * fps.value) / fps.value


def clip_sequence(project: Project, clip: Clip, edit: Edit, a: EffectiveAnalysis, people: People,
                  channels: Callable[[str], int] | None = None, extras: ClipExtras | None = None,
                  stills: Path | None = None, problems: list[str] | None = None, set_shots: Sequence[Shot] = ()) -> ExportSequence:
    """`set_shots`: the full set's cuts, for the colour made on one of them. `people(rec_id)`: the recording's people data, or None (Follow is then framed Fixed); `stills`:
    where held frames' still images are written (None: named only); `problems`: what went wrong that
    the user should hear about is added to it."""
    fps = export_fps(project)
    b = Builder(project, fps, snap(clip.start, fps), stills)
    duration = b.frame(clip.end)
    media = MediaTable(b.fps, channels)
    video = _video_items(b, edit.shots, clip, media, people)
    apply_cuts(b, project, edit.shots, video, a.parts, set_shots)
    master = _master_item(b, project, clip, duration, media)
    audio = [[master] if master else []]
    if extras is not None:
        apply_colour(project, video, extras.colour)
        if extras.crowd_db is not None and extras.crowd_camera_id and master is not None:
            crowd = _crowd_items(b, clip, master, extras.crowd_camera_id, extras.crowd_db, media, extras.crowd_stem,
                                 project.export_settings.room_fade_s, extras.ride, extras.room_file)
            audio += [t for t in crowd if t]
    if problems is not None:
        problems += still_problems(b)
    markers = [colour_marker(project), *music_markers(b, a, duration, songs=False), *gap_markers(video, duration),
               *held_markers(b, edit.shots, duration)]
    markers.sort(key=lambda m: m.frame)
    lights = lights_of(edit.shots, b.frame, duration)
    white = flash_items(lights, media, stills, WINDOW_W, WINDOW_H)
    return ExportSequence(
        name=clip_views([clip], a)[0].name, width=WINDOW_W, height=WINDOW_H, rate=rate_of(fps),
        duration=duration, video=[video, white] if white else [video], audio=audio, media=media.all(), markers=markers,
        transitions=flash_transitions(edit.shots, b.frame, duration), lights=lights,
    )


def clip_fingerprint(project: Project, clip: Clip, edit: Edit, a: EffectiveAnalysis, people: People,
                     channels: Callable[[str], int] | None = None, set_shots: Sequence[Shot] = ()) -> str:
    """What `last_export.fingerprint` holds: the clip's sequence's fingerprint."""
    return sequence_fingerprint(clip_sequence(project, clip, edit, a, people, channels, set_shots=set_shots))


def sequence_fingerprint(seq: ExportSequence) -> str:
    """sha256 of the sequence written on its own, every file with sound read as stereo: a file's channel
    count is read from the file itself (2 when its drive is offline), so it stays out of the fingerprint
    and an offline drive does not make a clip read "Changed since export"."""
    media = [m.model_copy(update={"audio_channels": 2}) if m.audio_channels > 0 else m for m in seq.media]
    # an editor's file has nothing of a section's or a cut's colour in it
    colours = [f"{i.start}{i.colour.model_dump_json()}" for t in seq.video for i in t if i.colour is not None]
    return hashlib.sha256((write_xmeml([seq.model_copy(update={"media": media})]) + "".join(colours)).encode()).hexdigest()


def unfollowed_cameras(project: Project, edit: Edit, clip: Clip, people: People) -> list[str]:
    """Labels of the cameras a cut inside the clip follows the DJ on without people data (framed Fixed)."""
    out: list[str] = []
    for shot in edit.shots:
        if shot.end <= clip.start or shot.start >= clip.end or shot.camera_id is None or shot.recording_id is None:
            continue
        if "no_footage" in shot.flags or _framing(project, shot).mode != "follow" or people(shot.recording_id):
            continue
        label = next((c.label for c in project.cameras if c.id == shot.camera_id), None)
        if label is not None and label not in out:
            out.append(label)
    return out


def _framing(project: Project, shot: Shot) -> Framing:
    return shot.framing or framing_for(project, shot.camera_id or "")


# -- picture --------------------------------------------------------------------


def _video_items(b: Builder, shots: list[Shot], clip: Clip, media: MediaTable, people: People) -> list[ClipItem]:
    live = sorted((x for x in shots if x.end > clip.start and x.start < clip.end), key=lambda x: x.start)
    if not live:
        return []
    edges = [0] + [b.frame(x.start) for x in live[1:]] + [b.frame(clip.end)]
    items: list[ClipItem] = []
    for n, shot in enumerate(live):
        fa, fb = edges[n], edges[n + 1]
        held = held_recording(b, shot)
        if held is not None and held.media and fb > fa:
            # no camera has picture here: its frame holds as a still, filling the 9:16 frame like the camera
            m = held.media[0]
            item = still_item(b, media, shot, fa, fb, fit(m.width, m.height) * 100)
            if item is not None:
                items.append(item)
            continue
        rec = shot_recording(b, shot)
        if fb <= fa or rec is None:
            continue
        ta, tb = (clip.start if n == 0 else shot.start), (clip.end if n == len(live) - 1 else shot.end)
        pieces = b.pieces(rec, ta, tb, fa, fb)  # none where the recording has no picture (or no place)
        if not pieces:
            continue
        motion = motion_of(shot, fa, fb, b.frame)
        framing = _framing(b.project, shot)
        paths: dict[tuple[int, int], list[tuple[float, float]] | None] = {}  # by picture size
        for p in pieces:
            m = rec.media[p.file]
            path = None
            if framing.mode == "follow":
                size = (m.width, m.height)
                if size not in paths:
                    paths[size] = _follow(b, rec, framing.x, motion, fa, fb, people(rec.id), *size)
                path = paths[size]
            item = video_item(p, media.recording(rec, p.file), fit(m.width, m.height) * 100, motion)
            _place(item, p, framing.x if path is None else path, motion, fa, fb)
            items.append(item)
    return items


def _follow(b: Builder, rec: Recording, start_x: float, motion: Motion | None, fa: int, fb: int,
            pa: PeopleAnalysis | None, src_w: int, src_h: int) -> list[tuple[float, float]] | None:
    """(sequence frame, x) points of the window following the DJ on a src_w x src_h picture, from the
    cut's first frame to its last; None without people data."""
    if pa is None:
        return None
    sync = b.syncs[rec.id]
    last = fb - 1

    def frame_of(rec_t: float) -> float:
        return (to_master(sync, rec_t) - b.s) * b.fps

    def zooms(rec_t: float) -> float:
        return zoom_at(motion, min(max(frame_of(rec_t), fa), last))

    points = follow_path(dj_of(b.project, rec.id, pa), pa.rate, to_recording(sync, b.time(fa)), to_recording(sync, b.time(last)),
                         start_x, src_w, src_h, zooms)
    return [(frame_of(t), x) for t, x in points]


def _x_at(path: list[tuple[float, float]], frame: float) -> float:
    """The path's x at `frame`, straight between its points (held before the first, after the last)."""
    if frame <= path[0][0]:
        return path[0][1]
    for (f0, x0), (f1, x1) in zip(path, path[1:]):
        if frame <= f1:
            return x1 if f1 - f0 <= 0 else x0 + (x1 - x0) * (frame - f0) / (f1 - f0)
    return path[-1][1]


def _place(item: ClipItem, p: Piece, where: float | list[tuple[float, float]], motion: Motion | None,
           fa: int, fb: int) -> None:
    """Add the item's Position: fixed at x (`where` a number), keyed on the Scale keys' frames, or along a
    follow path, keyed on the item's first and last frame and each path point's (Scale, when Motion
    zooms, is then sampled on those frames too). A still picture gets one value."""
    m = p.rec.media[p.file]
    last = p.end - 1
    # the 9:16 window decides where the picture sits: Motion's own sideways moves (aim, pan, whip, shake) stay out
    item.params = [q for q in item.params if q.name != "position"]
    scale = item.params[0]
    fixed = not isinstance(where, list)

    def x_at(frame: float) -> float:
        return where if fixed else _x_at(where, frame)

    # (frame, x): a path point keeps its own x on its rounded frame, so a hold stays still
    if fixed:
        marks = [(k.frame, where) for k in scale.keys]
    elif last > p.start:
        inner = [(round(fr), x) for fr, x in where if p.start < round(fr) < last]
        have = {fr for fr, _ in inner}
        # either side of a Motion split at a drop, so the Scale's jump lands on its frame
        split = [(fr, x_at(fr)) for fr in motion_frames(motion, p.start, last)[1:-1] if fr not in have]
        marks = [(p.start, x_at(p.start)), *sorted(inner + split), (last, x_at(last))]
    else:
        marks = []
    if not marks:  # a still picture: one value
        zoom = zoom_at(motion, p.start)
        item.params.append(Param(name="position", point=(offset_px(x_at(p.start), m.width, m.height, zoom), 0.0)))
        return
    keys = merge_keys([Keyframe(frame=fr, point=(offset_px(x, m.width, m.height, zoom_at(motion, fr)), 0.0))
                       for fr, x in marks])
    item.params.append(Param(name="position", point=keys[0].point, keys=keys))
    if motion is not None and not fixed:
        f = fit(m.width, m.height) * 100
        scale.keys = [Keyframe(frame=k.frame, value=f * zoom_at(motion, k.frame)) for k in keys]
        scale.value = scale.keys[0].value


# -- sound ----------------------------------------------------------------------


def _master_item(b: Builder, project: Project, clip: Clip, duration: int, media: MediaTable) -> ClipItem | None:
    info = project.master_audio
    if info is None:
        return None
    mid = media.master(info)
    src_in = max(0, round(clip.start * b.fps))
    end = min(duration, mid.duration - src_in)
    if end <= 0:
        return None
    last = end - 1
    keys = [Keyframe(frame=0, value=0.0), Keyframe(frame=min(FADE_IN_FRAMES, last), value=1.0)]
    fade = clip.fade_out_s
    if fade > 0:
        t1 = b.time(last)
        t0 = t1 - fade

        def gain(t: float) -> float:
            return float(rise(1 - (t - t0) / fade, "equal_power"))

        keys += fade_keys(gain, t0, t1, lambda t: min(max(b.frame(t), 0), last))
    return ClipItem(name=item_name(info.path), media_id=mid.id, start=0, end=end, src_in=src_in, src_out=src_in + end,
                    params=[Param(name="level", value=1.0, keys=merge_keys(keys))])


def _crowd_items(b: Builder, clip: Clip, master: ClipItem, cam_id: str, db: float, media: MediaTable,
                 stem: Stem | None = None, ramp: float = 1.0, ride: Ride | None = None, room_file: bool = False) -> list[list[ClipItem]]:
    """The crowd over the clip at `db`: the rendered bed as one item under the master, following the
    master's own level (its fade in and fade out), so both end together. Where the camera's sound
    starts or stops inside the clip the level rises from and sinks to that moment over `ramp` seconds
    (the full set's room fade), never a hard cut. As tracks: one, or none when the camera has no sound over the clip. A room sound
    with `room_file` is the recorder's own files, a track for each that is on; with a bed too (the PA taken
    out, or a file too quiet for an editor's Level) they come after it, switched off."""
    t0, t1 = b.time(0), b.time(master.end)
    stretches = [s for s in bed_stretches(b.project, cam_id) if s.b > t0 and s.a < t1]
    if not stretches or master.end <= 0:
        return []
    level = min(10 ** (db / 20), LEVEL_MAX)
    keys = master.params[0].keys
    last = master.end - 1
    frames = {k.frame for k in keys if 0 <= k.frame <= last}
    # a key every 0.1 s through each ramp, as the full set's fades are keyed
    zones = [z for s in stretches for z in ((s.a, s.a + ramp) if s.a > t0 + 1e-9 else None,
                                            (s.b - ramp, s.b) if s.b < t1 - 1e-9 else None) if z is not None]
    for z0, z1 in zones:
        w0, w1 = max(z0, t0), min(z1, t1)
        if ramp <= 0 or w1 <= w0:
            continue
        n = max(1, math.ceil((w1 - w0) / KEY_STEP_S - 1e-9))
        frames |= {min(max(b.frame(w0 + (w1 - w0) * i / n), 0), last) for i in range(n + 1)}
    if ride is not None:
        frames |= {min(max(b.frame(t), 0), last) for t in ride.times(t0, t1)}

    def at(frame: int) -> float:
        rides = ride.gain(b.time(frame)) if ride is not None else 1.0
        return min(_master_level_at(keys, frame) * level * rides * edge_gain(stretches, b.time(frame), ramp, t0, t1),
                   LEVEL_MAX)

    room = find_room(b.project, cam_id)
    own: list[list[ClipItem]] = []
    if room is not None and room_file:
        def keys_of(item: ClipItem, fn) -> list[Keyframe]:
            return [Keyframe(frame=fr, value=fn(b.time(fr))) for fr in sorted(frames) if item.start <= fr < item.end]

        own = original_items(b, b.project, room, media, master.end, lambda t: at(min(max(b.frame(t), 0), last)), keys_of)
        if stem is None:
            return own
        own = [[i.model_copy(update={"enabled": False}) for i in t] for t in own]
    stem = stem or CROWD_STEM
    item = ClipItem(name=item_name(stem.path), media_id=media.stem(stem, master.end), start=0, end=master.end,
                    src_in=0, src_out=master.end)
    item.params.append(Param(name="level", value=at(0), keys=[Keyframe(frame=fr, value=at(fr)) for fr in sorted(frames)]))
    return [[item], *own]


def _master_level_at(keys: list[Keyframe], frame: int) -> float:
    """The master's level at `frame`, read off its keys (linear between them)."""
    if not keys:
        return 1.0
    if frame <= keys[0].frame:
        return keys[0].value
    for k0, k1 in zip(keys, keys[1:]):
        if k0.frame <= frame <= k1.frame:
            u = (frame - k0.frame) / max(1, k1.frame - k0.frame)
            return k0.value + (k1.value - k0.value) * u
    return keys[-1].value
