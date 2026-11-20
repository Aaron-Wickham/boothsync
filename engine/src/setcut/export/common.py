"""What the full-set and the clip sequences share: the frame grid, placing a recording's picture on it
(chapter splits, drift-corrected in-points), a cut's Motion as Scale keys, and the markers.

Sequence time 0 is master time `start`; a master time t is frame round((t - start) * fps), and every cut
edge is rounded once and shared by both neighbours. Source in-points come from the sync model (offset +
nudge + drift), so drift only builds up inside one cut.
"""
from __future__ import annotations

import logging
import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path, PurePath

from setcut.analysis.effective import EffectiveAnalysis
from setcut.edit.footage import recording_spans
from setcut.edit.models import Shot
from setcut.export.timeline import ClipItem, Keyframe, Lumetri, Marker, Media, Param
from setcut.project.models import Fps, MediaInfo, Project, Recording
from setcut.sync.service import to_master, to_recording

log = logging.getLogger(__name__)

NO_FOOTAGE = "No footage here"
HELD_FRAME = "Held frame: no camera has picture"
STILL_FRAMES = 3600 * 30  # a still's own length in the XML: longer than any hold, so its in and out always fit
_LABEL = {"intro": "Intro", "verse": "Verse", "hook": "Hook", "groove": "Groove", "build": "Build",
          "drop": "Drop", "breakdown": "Breakdown", "outro": "Outro", "mix": "Mix"}
_COLOUR = {
    "standard": "no LUT",
    "gp_log": "GP-Log: apply GoPro's Log to Rec.709 LUT",
    "hdr_hlg": "HDR: tone-map to Rec.709",
    "hdr_pq": "HDR: tone-map to Rec.709",
}


def has_sound(rec: Recording) -> bool:
    return any(m.has_audio for m in rec.media)


# -- placing a camera on the timeline -----------------------------------------


@dataclass
class Piece:
    """One clip item's worth of a camera: a file of a recording over sequence frames [start, end)."""

    rec: Recording
    file: int
    start: int
    end: int
    src_in: int
    src_out: int


class Builder:
    def __init__(self, project: Project, fps: Fps, start: float, stills: Path | None = None):
        self.project = project
        self.fps = fps.value
        self.s = start
        self.spans = recording_spans(project)
        self.syncs = project.sync
        # where a held frame's still image is written (the project's exports/stills); None: named, not written
        self.stills = stills

    def still(self, rec: Recording, t: float) -> tuple[str, MediaInfo] | None:
        """The still image of recording time `t` (a held frame): its path, and the file it comes from (for its
        size). Written once, beside the exports; None when the recording has no file."""
        if not rec.media:
            return None
        cum, i = 0.0, 0
        for i, m in enumerate(rec.media):
            if t < cum + m.duration_s or i == len(rec.media) - 1:
                break
            cum += m.duration_s
        m = rec.media[i]
        local = max(0.0, min(t - cum, m.duration_s - 0.05))
        name = f"{rec.id}-{int(round(t * 1000))}.png"
        path = (self.stills / name) if self.stills is not None else Path("stills") / name
        if self.stills is not None and not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            src = m.path if Path(m.path).exists() else (rec.proxy_path or m.path)
            try:
                subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-ss", f"{local:.3f}",
                                "-i", src, "-frames:v", "1", str(path)], check=True, capture_output=True, timeout=60)
            except (OSError, subprocess.SubprocessError) as exc:
                log.warning("couldn't write the held frame %s: %s", path, exc)
        return str(path), m

    def frame(self, t: float) -> int:
        return round((t - self.s) * self.fps)

    def time(self, frame: int) -> float:
        return self.s + frame / self.fps

    def pieces(self, rec: Recording, ta: float, tb: float, fa: int, fb: int) -> list[Piece]:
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
        out: list[Piece] = []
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
            out.append(Piece(rec, i, f0, f1, src_in, src_in + (f1 - f0)))
        return out

    def camera_pieces(self, camera_id: str, ta: float, tb: float, need_sound: bool = False) -> list[Piece]:
        """Pieces of a camera over [ta, tb], taking each of its placed recordings where it has footage."""
        cam = next((c for c in self.project.cameras if c.id == camera_id), None)
        if cam is None:
            return []
        out: list[Piece] = []
        recs = sorted((r for r in cam.recordings if r.id in self.spans), key=lambda r: self.spans[r.id][0])
        for rec in recs:
            if need_sound and not has_sound(rec):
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


class MediaTable:
    """Each file once, numbered file-1, file-2, ... in the order first used."""

    def __init__(self, fps: float, channels: Callable[[str], int] | None = None):
        self.fps = fps
        self.count = channels or (lambda _path: 2)
        self.by_path: dict[str, Media] = {}

    def recording(self, rec: Recording, i: int) -> str:
        """The id of file `i` of `rec`."""
        m = rec.media[i]
        if m.path not in self.by_path:
            self.by_path[m.path] = Media(
                id=f"file-{len(self.by_path) + 1}", path=m.path, duration=round(m.duration_s * self.fps),
                width=m.width, height=m.height, audio_channels=self.count(m.path) if m.has_audio else 0,
            )
        return self.by_path[m.path].id

    def master(self, info: MediaInfo) -> Media:
        return self.by_path.setdefault(info.path, Media(
            id=f"file-{len(self.by_path) + 1}", path=info.path, duration=round(info.duration_s * self.fps),
            audio_channels=self.count(info.path),
        ))

    def still(self, path: str, width: int | None, height: int | None) -> str:
        """The id of a still image (a held frame), with picture only."""
        if path not in self.by_path:
            self.by_path[path] = Media(id=f"file-{len(self.by_path) + 1}", path=path, duration=STILL_FRAMES,
                                       width=width, height=height, audio_channels=0)
        return self.by_path[path].id

    def all(self) -> list[Media]:
        return list(self.by_path.values())


def shot_recording(b: Builder, shot: Shot) -> Recording | None:
    if "no_footage" in shot.flags or shot.hold is not None or shot.camera_id is None or shot.recording_id is None:
        return None
    cam = next((c for c in b.project.cameras if c.id == shot.camera_id), None)
    return next((r for r in (cam.recordings if cam else []) if r.id == shot.recording_id), None)


# -- items and their keys -----------------------------------------------------


def item_name(path: str) -> str:
    return PurePath(path).name


def merge_keys(keys: list[Keyframe]) -> list[Keyframe]:
    """Strictly increasing frames; a later key replaces an earlier one on the same frame."""
    out: list[Keyframe] = []
    for k in keys:
        if out and k.frame <= out[-1].frame:
            out[-1] = k
        else:
            out.append(k)
    return out


MotionSeg = tuple[int, int, float, float]  # sequence frames [fa, fb), scale at fa, scale at fb - 1
Motion = tuple[MotionSeg, ...]


def motion_of(shot: Shot, fa: int, fb: int, frame: Callable[[float], int]) -> Motion | None:
    """The cut's Motion over its sequence frames [fa, fb), as straight-line segments (one per Motion event:
    two when a drop falls inside the cut, split at the drop's frame); None when the cut holds still."""
    ev = sorted((e for e in shot.effects if e.kind == "motion"), key=lambda e: e.start)
    if not ev or all(abs((e.scale_from or 1.0) - (e.scale_to or 1.0)) <= 1e-9 for e in ev):
        return None
    edges = [fa, *(min(max(frame(e.start), fa), fb) for e in ev[1:]), fb]
    segs = tuple((edges[j], edges[j + 1], e.scale_from or 1.0, e.scale_to or 1.0)
                 for j, e in enumerate(ev) if edges[j + 1] > edges[j])
    return segs or None


def zoom_at(motion: Motion | None, frame: float) -> float:
    """The cut's zoom at `frame`: straight from a segment's first frame to its last (fb - 1); a frame before
    the first segment or past the last follows that segment's line."""
    if motion is None:
        return 1.0
    seg = next((s for s in motion if frame < s[1]), motion[-1])
    fa, fb, a, z = seg
    return a + (z - a) * (frame - fa) / max(1, fb - 1 - fa)


def motion_frames(motion: Motion | None, f0: int, f1: int) -> list[int]:
    """The frames in [f0, f1] the Scale is keyed on: f0, f1 and, where a segment starts inside, its frame and the one before."""
    out = {f0, f1}
    for fa, _fb, _a, _z in (motion or ())[1:]:
        if f0 < fa <= f1:
            out |= {fa - 1, fa}
    return sorted(out)


def video_item(p: Piece, mid: str, fit: float, motion: Motion | None) -> ClipItem:
    """The piece as a clip item scaled by `fit` (%), with Scale keys on its first and last frame (and either
    side of a split at a drop) when the cut's Motion zooms."""
    m = p.rec.media[p.file]
    last = p.end - 1
    if motion is None or last <= p.start:
        params = [Param(name="scale", value=fit * zoom_at(motion, p.start))]
    else:
        def at(frame: int) -> float:
            return fit * zoom_at(motion, frame)

        params = [Param(name="scale", value=at(p.start),
                        keys=[Keyframe(frame=f, value=at(f)) for f in motion_frames(motion, p.start, last)])]
    return ClipItem(
        name=item_name(m.path), media_id=mid, start=p.start, end=p.end, src_in=p.src_in,
        src_out=p.src_out, params=params, rec_id=p.rec.id,
    )


def apply_colour(project: Project, video: list[ClipItem], colour: dict[str, Lumetri]) -> None:
    """Each video item of a camera in `colour` (camera id -> Lumetri) gets that camera's Lumetri."""
    owner = {r.id: c.id for c in project.cameras for r in c.recordings}
    for item in video:
        lum = colour.get(owner.get(item.rec_id or "", ""))
        if lum is not None:
            item.lumetri = lum


# -- markers ------------------------------------------------------------------


def colour_marker(project: Project) -> Marker:
    """At frame 0: each camera's colour handling."""
    lines = []
    for cam in project.cameras:
        if not cam.recordings or not cam.recordings[0].media:
            continue
        rec = cam.recordings[0]
        profile = rec.color_override or rec.media[0].color_profile
        lines.append(f"{cam.label}: {_COLOUR.get(profile, 'colour not known, check by eye')}")
    return Marker(frame=0, name="Colour", comment="\n".join(lines), kind="colour")


def drop_names(songs: list, drops: list) -> list[tuple]:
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
        out.append((d, f"{song_title(songs[i], i + 1)} · Drop {count[i]}"))
    return out


def song_title(song, n: int) -> str:
    """The name the app shows for song `n` (1-based, by start): its own, else "Song n"."""
    return song.name or f"Song {n}"


def music_markers(b: Builder, a: EffectiveAnalysis, duration: int, *, songs: bool) -> list[Marker]:
    """Song starts (when `songs`), drops and sections that fall on frames [0, duration], by the names
    the app shows."""
    out: list[Marker] = []

    def add(t: float, name: str, kind: str) -> None:
        fr = b.frame(t)
        if 0 <= fr <= duration:
            out.append(Marker(frame=fr, name=name, kind=kind))

    ordered = sorted(a.songs, key=lambda x: x.start)
    if songs:
        for n, song in enumerate(ordered, start=1):
            add(song.start, song_title(song, n), "song")
    # drops by the name the app shows: "{song} · Drop {k}", k counting the song's visible drops
    # (ui/src/lib/songMap.ts dropNumber / clip names), so names never repeat across the set
    drop_frames: set[int] = set()
    for d, name in drop_names(ordered, a.drops):
        drop_frames.add(b.frame(d.t))
        add(d.t, name, "drop")
    # sections by their own label (the user's name, else the kind); one starting on a drop is that drop's marker
    for part in sorted(a.parts, key=lambda x: x.start):
        if b.frame(part.start) not in drop_frames:
            add(part.start, part.name or _LABEL[part.kind], "section")
    return out


def held_recording(b: Builder, shot: Shot) -> Recording | None:
    """The recording a held frame comes from (a shot with `hold`), else None."""
    if shot.hold is None or shot.recording_id is None:
        return None
    return next((r for c in b.project.cameras for r in c.recordings if r.id == shot.recording_id), None)


def still_item(b: Builder, media: "MediaTable", shot: Shot, fa: int, fb: int, scale: float) -> ClipItem | None:
    """A held frame over sequence frames [fa, fb): the still image of its frame, scaled by `scale` (%) like
    the camera's picture. None when there's nothing to hold."""
    rec = held_recording(b, shot)
    if rec is None or fb <= fa:
        return None
    got = b.still(rec, shot.hold or 0.0)
    if got is None:
        return None
    path, m = got
    return ClipItem(name=PurePath(path).name, media_id=media.still(path, m.width, m.height), start=fa, end=fb,
                    src_in=0, src_out=fb - fa, params=[Param(name="scale", value=scale)], rec_id=rec.id)


def held_markers(b: Builder, shots: list[Shot], duration: int) -> list[Marker]:
    """A marker where each held frame starts: the picture is a still there (no camera has footage)."""
    out = []
    for x in shots:
        if x.hold is not None and 0 <= b.frame(x.start) < duration:
            out.append(Marker(frame=b.frame(x.start), name=HELD_FRAME, kind="gap"))
    return out


def gap_markers(video: list[ClipItem], duration: int) -> list[Marker]:
    """"No footage here" where the picture track is empty."""
    out: list[Marker] = []
    cursor = 0
    for item in sorted(video, key=lambda i: i.start):
        if item.start > cursor:
            out.append(Marker(frame=cursor, name=NO_FOOTAGE, kind="gap"))
        cursor = max(cursor, item.end)
    if cursor < duration:
        out.append(Marker(frame=cursor, name=NO_FOOTAGE, kind="gap"))
    return out
