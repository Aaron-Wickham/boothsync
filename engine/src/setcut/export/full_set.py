"""The full-set export: the edit over the master audio as a neutral `ExportSequence`.

Sequence time 0 is the start handle S; a master time t is frame round((t - S) * fps), and every
cut edge is rounded once and shared by both neighbours. Source in-points come from the sync model
(offset + nudge + drift), so drift only builds up inside one cut. Model audio track 0 is the master,
track 1 the room sound; the writer turns each stereo track into a left/right pair.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import PurePath

from pydantic import BaseModel

from setcut.analysis.effective import EffectiveAnalysis
from setcut.edit.footage import recording_spans
from setcut.edit.models import Shot
from setcut.export.fades import (
    FadePlan, edge_ramp, fade_keys, fade_plan, master_gain, picture_opacity, room_gain,
)
from setcut.export.timeline import ClipItem, ExportSequence, Keyframe, Marker, Media, Param, rate_of
from setcut.project.models import ExportSettings, Fps, MediaInfo, Project, Recording
from setcut.sync.service import default_project_fps, to_master, to_recording

NO_FOOTAGE = "No footage here"
_EPS = 1e-9
# the music must leave this much between the end of the first crossfade and the start of the second:
# at least 3 frames at any rate from 23.976 fps up, so the two room items on one track never overlap
# once each reaches a frame over its inner edge (_reach_fade_key)
MIN_GAP_S = 0.15
_LABEL = {"calm": "Calm", "build": "Build", "groove": "Groove", "drop": "Drop", "mix": "Mix"}
_COLOUR = {
    "standard": "no LUT",
    "gp_log": "GP-Log: apply GoPro's Log to Rec.709 LUT",
    "hdr_hlg": "HDR: tone-map to Rec.709",
    "hdr_pq": "HDR: tone-map to Rec.709",
}


# -- limits ------------------------------------------------------------------


class RoomCamera(BaseModel):
    camera_id: str
    label: str
    has_sound: bool
    lead_max_s: int
    tail_max_s: int


class Limits(BaseModel):
    lead_min: int
    lead_max: int
    tail_min: int
    tail_max: int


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
        raise ValueError("The music is too short for two crossfades; shorten the crossfade or pick longer music.")


def _has_sound(rec: Recording) -> bool:
    return any(m.has_audio for m in rec.media)


def _sound_reach(project: Project, camera_id: str) -> tuple[float, float] | None:
    spans = recording_spans(project)
    cam = next((c for c in project.cameras if c.id == camera_id), None)
    reach = [spans[r.id] for r in (cam.recordings if cam else []) if r.id in spans and _has_sound(r)]
    if not reach:
        return None
    return min(a for a, _ in reach), max(b for _, b in reach)


def room_cameras(project: Project, music_span: tuple[float, float]) -> list[RoomCamera]:
    m0, m1 = music_span
    out = []
    for cam in project.cameras:
        reach = _sound_reach(project, cam.id)
        if reach is None:
            out.append(RoomCamera(camera_id=cam.id, label=cam.label, has_sound=False, lead_max_s=0, tail_max_s=0))
        else:
            out.append(RoomCamera(
                camera_id=cam.id, label=cam.label, has_sound=True,
                lead_max_s=max(0, math.floor(m0 - reach[0] + _EPS)),
                tail_max_s=max(0, math.floor(reach[1] - m1 + _EPS)),
            ))
    return out


def default_room_camera(project: Project, music_span: tuple[float, float]) -> str | None:
    cams = [c for c in room_cameras(project, music_span) if c.has_sound]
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
    reach = _sound_reach(project, room) if room else None
    if reach:
        first, last = max(first, reach[0]), min(last, reach[1])
    return Limits(
        lead_min=lo, tail_min=hi,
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


# -- placing a camera on the timeline -----------------------------------------


@dataclass
class _Piece:
    """One clip item's worth of a camera: a file of a recording over sequence frames [start, end)."""

    rec: Recording
    file: int
    start: int
    end: int
    src_in: int
    src_out: int


class _Builder:
    def __init__(self, project: Project, fps: Fps, start: float):
        self.project = project
        self.fps = fps.value
        self.s = start
        self.spans = recording_spans(project)
        self.syncs = project.sync

    def frame(self, t: float) -> int:
        return round((t - self.s) * self.fps)

    def time(self, frame: int) -> float:
        return self.s + frame / self.fps

    def pieces(self, rec: Recording, ta: float, tb: float, fa: int, fb: int) -> list[_Piece]:
        """The pieces covering master [ta, tb] (frames [fa, fb]) from `rec`, clipped to where it has
        footage and split at chapter (file) boundaries. A boundary is rounded once, shared by both."""
        if rec.id not in self.spans or not rec.media:
            return []
        lo, hi = self.spans[rec.id]
        if ta < lo:
            ta, fa = lo, max(fa, self.frame(lo))
        if tb > hi:
            tb, fb = hi, min(fb, self.frame(hi))
        if fb <= fa or tb <= ta:
            return []
        sync = self.syncs[rec.id]
        cum = [0.0]
        for m in rec.media:
            cum.append(cum[-1] + m.duration_s)
        n = len(rec.media)
        out: list[_Piece] = []
        for i in range(n):
            # file i holds recording time [cum[i], cum[i+1]]; the ends of the recording are not boundaries
            bm0 = to_master(sync, cum[i]) if i > 0 else None
            bm1 = to_master(sync, cum[i + 1]) if i < n - 1 else None
            t0, f0 = (ta, fa) if bm0 is None or bm0 <= ta else (bm0, max(fa, self.frame(bm0)))
            t1, f1 = (tb, fb) if bm1 is None or bm1 >= tb else (bm1, min(fb, self.frame(bm1)))
            if t1 <= t0 or f1 <= f0:
                continue
            # the in-point comes from the rounded start frame, so picture and master share one frame grid
            src_in = max(0, round((to_recording(sync, self.time(f0)) - cum[i]) * self.fps))
            file_frames = round(rec.media[i].duration_s * self.fps)
            if src_in + (f1 - f0) > file_frames:
                # keep the length (speed stays 100%): start earlier in the file; only a file shorter
                # than the item (degenerate input) shortens the item
                src_in = max(0, file_frames - (f1 - f0))
                f1 = min(f1, f0 + file_frames)
                if f1 <= f0:
                    continue
            out.append(_Piece(rec, i, f0, f1, src_in, src_in + (f1 - f0)))
        return out

    def camera_pieces(self, camera_id: str, ta: float, tb: float, need_sound: bool = False) -> list[_Piece]:
        """Pieces of a camera over [ta, tb], taking each of its placed recordings where it has footage."""
        cam = next((c for c in self.project.cameras if c.id == camera_id), None)
        if cam is None:
            return []
        out: list[_Piece] = []
        recs = sorted((r for r in cam.recordings if r.id in self.spans), key=lambda r: self.spans[r.id][0])
        for rec in recs:
            if need_sound and not _has_sound(rec):
                continue
            lo, hi = self.spans[rec.id]
            a, b = max(ta, lo), min(tb, hi)
            if b <= a:
                continue
            for p in self.pieces(rec, a, b, self.frame(a), self.frame(b)):
                if need_sound and not rec.media[p.file].has_audio:
                    continue
                out.append(p)
        return out


# -- items and their keys -----------------------------------------------------


def _name(path: str) -> str:
    return PurePath(path).name


def _merge(keys: list[Keyframe]) -> list[Keyframe]:
    """Strictly increasing frames; a later key replaces an earlier one on the same frame."""
    out: list[Keyframe] = []
    for k in keys:
        if out and k.frame <= out[-1].frame:
            out[-1] = k
        else:
            out.append(k)
    return out


def _zone_keys(
    b: _Builder, item: ClipItem, zones: list[tuple[float, float]], fn: Callable[[float], float], scale: float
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
    return _merge(keys)


def _fit(m: MediaInfo, width: int, height: int) -> float:
    """The scale (%) at which the source fills the frame: wider sources lose the sides."""
    return max(width / m.width, height / m.height) * 100.0


def _motion(shot: Shot) -> tuple[float, float] | None:
    for e in shot.effects:
        if e.kind == "motion":
            a, z = e.scale_from or 1.0, e.scale_to or 1.0
            return (a, z) if abs(a - z) > 1e-9 else None
    return None


def full_set_sequence(
    project: Project,
    shots: list[Shot],
    a: EffectiveAnalysis,
    settings: ExportSettings,
    room_gain_db: tuple[float, float] = (0.0, 0.0),
    channels: Callable[[str], int] | None = None,
) -> ExportSequence:
    m0, m1 = a.music_span
    eff = effective(settings, limits(project, settings, a.music_span), a.music_span)
    fps_obj = project.settings.fps or default_project_fps(project)
    rate = rate_of(fps_obj)
    s, e = eff.start, eff.end
    b = _Builder(project, fps_obj, s)
    duration = b.frame(e)
    width, height = project.settings.width, project.settings.height
    plan = fade_plan(settings, a.music_span, eff.lead_s, eff.tail_s)
    count = channels or (lambda _path: 2)

    media: dict[str, Media] = {}

    def media_id(rec: Recording, i: int) -> str:
        m = rec.media[i]
        if m.path not in media:
            media[m.path] = Media(
                id=f"file-{len(media) + 1}", path=m.path, duration=round(m.duration_s * b.fps),
                width=m.width, height=m.height, audio_channels=count(m.path) if m.has_audio else 0,
            )
        return media[m.path].id

    video = _video_items(b, shots, s, e, width, height, media_id)
    _fade_picture(b, video, plan)
    master = _master_item(b, project, plan, media, count)
    room = _room_items(b, project, settings, a.music_span, plan, room_gain_db, media_id)

    return ExportSequence(
        name=f"{project.name} · full set", width=width, height=height, rate=rate, duration=duration,
        video=[video], audio=[[master] if master else [], room], media=list(media.values()),
        markers=_markers(b, project, video, a, duration),
    )


def _video_items(
    b: _Builder, shots: list[Shot], s: float, e: float, width: int, height: int, media_id
) -> list[ClipItem]:
    live = sorted((x for x in shots if x.end > s and x.start < e), key=lambda x: x.start)
    if not live:
        return []
    edges = [0] + [b.frame(x.start) for x in live[1:]] + [b.frame(e)]
    items: list[ClipItem] = []
    for n, shot in enumerate(live):
        fa, fb = edges[n], edges[n + 1]
        ta, tb = (s if n == 0 else shot.start), (e if n == len(live) - 1 else shot.end)
        if fb <= fa:
            continue
        rec = _shot_recording(b, shot)
        pieces = b.pieces(rec, ta, tb, fa, fb) if rec else []
        # the first cut, stretched back to S, starts where its own picture does (stand-ins before that);
        # without picture of its own (no footage) the stand-ins fill up to the cut itself, which stays black
        first = (pieces[0].start if pieces else max(fa, b.frame(shot.start)))
        last = (pieces[-1].end if pieces else min(fb, b.frame(shot.end)))
        if n == 0:
            items += _lead_in(b, shot.camera_id, first, media_id, width, height)
        # Motion runs over the cut as it lands: a stretched first / last cut from its own first frame to
        # its own last (the app re-spans it the same way, lib/exportPicture.ts)
        ra = min(first, max(fa, b.frame(shot.start))) if n == 0 else fa
        rb = max(last, min(fb, b.frame(shot.end))) if n == len(live) - 1 else fb
        motion = _motion(shot)
        for p in pieces:
            fit = _fit(p.rec.media[p.file], width, height)
            items.append(_video_item(p, media_id(p.rec, p.file), fit, motion, ra, rb))
        if n == len(live) - 1:
            items += _tail_out(b, shot.camera_id, last, fb, media_id, width, height)
    return items


def _shot_recording(b: _Builder, shot: Shot) -> Recording | None:
    if "no_footage" in shot.flags or shot.camera_id is None or shot.recording_id is None:
        return None
    cam = next((c for c in b.project.cameras if c.id == shot.camera_id), None)
    return next((r for r in (cam.recordings if cam else []) if r.id == shot.recording_id), None)


def _video_item(p: _Piece, mid: str, fit: float, motion: tuple[float, float] | None, fa: int, fb: int) -> ClipItem:
    m = p.rec.media[p.file]
    last = p.end - 1
    if motion is None or last <= p.start:
        params = [Param(name="scale", value=fit * (motion[0] if motion else 1.0))]
    else:
        span = max(1, fb - 1 - fa)

        def at(frame: int) -> float:
            return fit * (motion[0] + (motion[1] - motion[0]) * (frame - fa) / span)

        params = [Param(name="scale", value=at(p.start), keys=[
            Keyframe(frame=p.start, value=at(p.start)), Keyframe(frame=last, value=at(last)),
        ])]
    return ClipItem(
        name=_name(m.path), media_id=mid, start=p.start, end=p.end, src_in=p.src_in,
        src_out=p.src_out, params=params,
    )


def _fill(b: _Builder, camera_id: str | None, f0: int, f1: int, media_id, width, height) -> list[ClipItem]:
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
            out.append(_video_item(p, media_id(rec, p.file), _fit(rec.media[p.file], width, height), None, 0, 0))
        cursor = pieces[-1].end
    return out


def _lead_in(b: _Builder, camera_id, first_start: int, media_id, width, height) -> list[ClipItem]:
    """When the first cut's picture starts after S, other footage fills [S, its start]."""
    return _fill(b, camera_id, 0, first_start, media_id, width, height) if first_start > 0 else []


def _tail_out(b: _Builder, camera_id, last_end: int, total: int, media_id, width, height) -> list[ClipItem]:
    return _fill(b, camera_id, last_end, total, media_id, width, height) if total > last_end else []


def _fade_picture(b: _Builder, items: list[ClipItem], plan: FadePlan) -> None:
    zones = [(plan.start, plan.start + plan.picture), (plan.end - plan.picture, plan.end)]
    for item in items:
        keys = _zone_keys(b, item, zones, lambda t: picture_opacity(t, plan), 100.0)
        if keys:
            item.params.append(Param(name="opacity", value=100.0, keys=keys))


def _master_item(
    b: _Builder, project: Project, plan: FadePlan, media: dict[str, Media], count: Callable[[str], int]
) -> ClipItem | None:
    info = project.master_audio
    if info is None:
        return None
    mid = media.setdefault(info.path, Media(
        id=f"file-{len(media) + 1}", path=info.path, duration=round(info.duration_s * b.fps), audio_channels=count(info.path),
    ))
    start = max(0, b.frame(0.0))
    src_in = max(0, round(plan.start * b.fps))
    end = min(b.frame(plan.end), start + mid.duration - src_in)
    if end <= start:
        return None
    item = ClipItem(
        name=_name(info.path), media_id=mid.id, start=start, end=end, src_in=src_in, src_out=src_in + end - start,
    )
    zones = [(plan.music_start, plan.music_start + plan.cross), (plan.music_end - plan.cross, plan.music_end)]
    item.params.append(Param(name="level", value=1.0, keys=_zone_keys(b, item, zones, lambda t: master_gain(t, plan), 1.0)))
    return item


def _reach_fade_key(b: _Builder, p: _Piece, t0: float, t1: float, intro: bool) -> None:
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
    b: _Builder, project: Project, settings: ExportSettings, span: tuple[float, float], plan: FadePlan,
    db: tuple[float, float], media_id,
) -> list[ClipItem]:
    cam_id = room_camera_for(project, settings, span)
    if cam_id is None:
        return []
    out: list[ClipItem] = []
    for intro, (t0, t1), gain_db in ((True, (plan.start, plan.music_start + plan.cross), db[0]),
                                     (False, (plan.music_end - plan.cross, plan.end), db[1])):
        scale = 10 ** (gain_db / 20)
        pieces = b.camera_pieces(cam_id, t0, t1, need_sound=True)
        if not pieces:
            continue
        # sound that starts after S (or ends before E) rises from its own first moment (sinks to its last)
        lo = b.time(pieces[0].start) if intro and pieces[0].start > b.frame(plan.start) else None
        hi = b.time(pieces[-1].end) if not intro and pieces[-1].end < b.frame(plan.end) else None
        zones = [
            (plan.start, plan.start + plan.room), (plan.music_start, plan.music_start + plan.cross),
            (plan.music_end - plan.cross, plan.music_end), (plan.end - plan.room, plan.end),
        ]
        if lo is not None:
            zones.append((lo, lo + plan.room))
        if hi is not None:
            zones.append((hi - plan.room, hi))

        def gain(t: float, lo=lo, hi=hi) -> float:
            return room_gain(t, plan) * edge_ramp(t, lo, hi, plan)

        for p in pieces:
            _reach_fade_key(b, p, t0, t1, intro)
            item = ClipItem(
                name=_name(p.rec.media[p.file].path), media_id=media_id(p.rec, p.file), start=p.start, end=p.end,
                src_in=p.src_in, src_out=p.src_out,
            )
            keys = _zone_keys(b, item, zones, gain, scale)
            level = gain(b.time(item.start)) * scale
            item.params.append(Param(name="level", value=level, keys=keys))
            out.append(item)
    return out


# -- markers ------------------------------------------------------------------


def _colour_comment(project: Project) -> str:
    lines = []
    for cam in project.cameras:
        if not cam.recordings or not cam.recordings[0].media:
            continue
        rec = cam.recordings[0]
        profile = rec.color_override or rec.media[0].color_profile
        lines.append(f"{cam.label}: {_COLOUR.get(profile, 'colour not known, check by eye')}")
    return "\n".join(lines)


def _drop_names(songs: list, drops: list) -> list[tuple]:
    """(drop, name) for each visible drop, in time order."""
    visible = sorted((d for d in drops if d.visible), key=lambda d: d.t)

    def song_of(t: float) -> int | None:
        for i, s in enumerate(songs):
            if s.start - 1e-6 <= t < s.end - 1e-6:
                return i
        if songs and abs(t - songs[-1].end) <= 1e-6:
            return len(songs) - 1
        return None

    out = []
    count: dict[int, int] = {}
    for n, d in enumerate(visible, start=1):
        i = song_of(d.t)
        if i is None:  # outside every song the app counts across the set
            out.append((d, f"Drop {n}"))
            continue
        count[i] = count.get(i, 0) + 1
        out.append((d, f"{songs[i].name or f'Song {i + 1}'} · Drop {count[i]}"))
    return out


def _markers(
    b: _Builder, project: Project, video: list[ClipItem], a: EffectiveAnalysis, duration: int
) -> list[Marker]:
    out = [Marker(frame=0, name="Colour", comment=_colour_comment(project))]

    def add(t: float, name: str, comment: str = "") -> None:
        fr = b.frame(t)
        if 0 <= fr <= duration:
            out.append(Marker(frame=fr, name=name, comment=comment))

    songs = sorted(a.songs, key=lambda x: x.start)
    for n, song in enumerate(songs, start=1):
        add(song.start, song.name or f"Song {n}")
    # drops by the name the app shows: "{song} · Drop {k}", k counting the song's visible drops
    # (ui/src/lib/songMap.ts dropNumber / clip names), so names never repeat across the set
    drop_frames: set[int] = set()
    for d, name in _drop_names(songs, a.drops):
        drop_frames.add(b.frame(d.t))
        add(d.t, name)
    # sections by their own label (the user's name, else the kind); one starting on a drop is that drop's marker
    for part in sorted(a.parts, key=lambda x: x.start):
        if b.frame(part.start) not in drop_frames:
            add(part.start, part.name or _LABEL[part.kind])
    cursor = 0
    for item in sorted(video, key=lambda i: i.start):
        if item.start > cursor:
            out.append(Marker(frame=cursor, name=NO_FOOTAGE))
        cursor = max(cursor, item.end)
    if cursor < duration:
        out.append(Marker(frame=cursor, name=NO_FOOTAGE))
    out.sort(key=lambda m: m.frame)
    return out
