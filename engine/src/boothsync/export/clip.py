"""The vertical clip export: a clip's own edit as a 1080 x 1920 `ExportSequence`.

Sequence time 0 is the clip's start (the frame grid and picture placement: export/common.py). V1 has
one item per cut, split at chapter files, and no stand-ins: where a cut has no picture the track
stays empty under a "No footage here" marker. Each item is framed as its camera is (export/framed.py).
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
from boothsync.clips_framing import WINDOW_H, WINDOW_W, fit
from boothsync.edit.models import Edit, Shot
from boothsync.export.common import (
    CROWD_STEM, Builder, MediaTable, apply_colour, apply_cuts, colour_marker, flash_items, flash_transitions, gap_markers, held_markers,
    held_recording, item_name, lights_of, merge_keys, motion_of, music_markers, shot_recording, snap,
    still_item, still_problems, video_item,
)
from boothsync.export.crowd_ride import Ride
from boothsync.export.framed import Framed, Framer, People, framing_of
from boothsync.export.crowd_stem import Stem, bed_stretches, edge_gain
from boothsync.export.rate import export_fps
from boothsync.export.room_file import original_items
from boothsync.room import find_room
from boothsync.export.fades import KEY_STEP_S, fade_keys, rise
from boothsync.export.timeline import LEVEL_MAX, ClipItem, ExportSequence, Keyframe, Lumetri, Param, rate_of
from boothsync.export.xmeml import write_xmeml
from boothsync.project.models import Clip, Project
from boothsync.set_clock import within_set
from boothsync.aim import aim_item, held_still, turns_name
from boothsync.edit.picture import run_spans

FADE_IN_FRAMES = 2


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
                  stills: Path | None = None, problems: list[str] | None = None, set_shots: Sequence[Shot] = (),
                  frame: tuple[int, int] = (WINDOW_W, WINDOW_H)) -> ExportSequence:
    """`frame`: its size, for a video in another shape. `set_shots`: the full set's cuts, for the colour made on one of them. `people(rec_id)`: the recording's people data, or None (Follow is then framed Fixed); `stills`:
    where held frames' still images are written (None: named only); `problems`: what went wrong that
    the user should hear about is added to it."""
    fps = export_fps(project)
    b = Builder(project, fps, snap(clip.start, fps), stills, frame)
    duration = b.frame(clip.end)
    media = MediaTable(b.fps, channels)
    video = _video_items(b, edit.shots, clip, media, Framed(frame, people))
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
        problems += still_problems(b) + held_still(project, [x for x in edit.shots if x.end > clip.start and x.start < clip.end])
    markers = [colour_marker(project), *music_markers(b, a, duration, songs=False), *gap_markers(video, duration),
               *held_markers(b, edit.shots, duration)]
    markers.sort(key=lambda m: m.frame)
    lights = lights_of(edit.shots, b.frame, duration)
    white = flash_items(lights, media, stills, *frame)
    return ExportSequence(
        name=clip_views([clip], within_set(a))[0].name, width=frame[0], height=frame[1], rate=rate_of(fps),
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
    colours += [f"{i.start}{turns_name(i.view, i.turns)}" for t in seq.video for i in t if i.view is not None]
    return hashlib.sha256((write_xmeml([seq.model_copy(update={"media": media})]) + "".join(colours)).encode()).hexdigest()


def unfollowed_cameras(project: Project, edit: Edit, clip: Clip, people: People) -> list[str]:
    """Labels of the cameras a cut inside the clip follows the DJ on without people data (framed Fixed)."""
    out: list[str] = []
    for shot in edit.shots:
        if shot.end <= clip.start or shot.start >= clip.end or shot.camera_id is None or shot.recording_id is None:
            continue
        if "no_footage" in shot.flags or framing_of(project, shot).mode != "follow" or people(shot.recording_id):
            continue
        label = next((c.label for c in project.cameras if c.id == shot.camera_id), None)
        if label is not None and label not in out:
            out.append(label)
    return out


# -- picture --------------------------------------------------------------------


def _video_items(b: Builder, shots: list[Shot], clip: Clip, media: MediaTable, how: Framed) -> list[ClipItem]:
    live = sorted((x for x in shots if x.end > clip.start and x.start < clip.end), key=lambda x: x.start)
    if not live:
        return []
    edges = [0] + [b.frame(x.start) for x in live[1:]] + [b.frame(clip.end)]
    items: list[ClipItem] = []
    framer, runs = Framer(b, how), run_spans(shots)
    for n, shot in enumerate(live):
        fa, fb = edges[n], edges[n + 1]
        held = held_recording(b, shot)
        if held is not None and held.media and fb > fa:
            # no camera has picture here: its frame holds as a still, framed like the camera
            m = held.media[0]
            item = still_item(b, media, shot, fa, fb, fit(m.width, m.height, how.size) * 100)
            if item is not None:
                framer.lay_still(item, held, framing_of(b.project, shot), shot.hold or 0.0, m)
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
        for p in pieces:
            m = rec.media[p.file]
            item = video_item(p, media.recording(rec, p.file), fit(m.width, m.height, how.size) * 100, motion)
            framer.lay(item, p, framing_of(b.project, shot), motion, fa, fb)
            aim_item(b, item, p, shot, runs[id(shot)])
            items.append(item)
    return items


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
