"""What the full-set and the clip sequences share: the frame grid, placing a recording's picture on it
(chapter splits, drift-corrected in-points), a cut's Motion as Scale keys, and the markers.

Sequence time 0 is master time `start`; a master time t is frame round((t - start) * fps), and every cut
edge is rounded once and shared by both neighbours. Source in-points come from the sync model (offset +
nudge + drift), so drift only builds up inside one cut. `start` itself sits on the master's frame grid
(`snap`), so the master audio's in-point is that very moment, not up to half a frame beside it.
"""
from __future__ import annotations

import logging
import os
import subprocess
import zlib
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path, PurePath

from boothsync.analysis.effective import EffectiveAnalysis
from boothsync.camera_colour import is_log, profile_of
from boothsync.edit.footage import recording_spans
from boothsync.edit.models import NO_ZOOM_STYLES, Shot
from boothsync.edit.picture import whole_shots
from boothsync.export.crowd_stem import Stem
from boothsync.export.mixdown import seq_fps
from boothsync.export.timeline import ClipItem, CutColour, ExportSequence, Keyframe, Light, Lumetri, Marker, Media, Param, Transition
from boothsync.grade import cut_colour, graded_cameras
from boothsync.media.as_filmed import as_whole, assumed_matrix, read_as, unsqueezed
from boothsync.media.ffmpeg import FFmpegError, read_args
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.media.probe import picture_seconds
from boothsync.media.turning import Feeds, TurnFailed
from boothsync.media.sphere import files_of, view_filter, view_name, view_of, flat_size, is_sphere, shaped
from boothsync.project.models import Fps, MediaInfo, Project, Recording, View
from boothsync.set_clock import within_set
from boothsync.sync.service import to_master, to_recording
from boothsync.aim import view_then

log = logging.getLogger(__name__)

NO_FOOTAGE = "No footage here"
HELD_FRAME = "Held frame: no camera has picture"
STILL_FRAMES = 3600 * 30  # a still's own length in the XML: longer than any hold, so its in and out always fit
_LABEL = {"intro": "Intro", "verse": "Verse", "hook": "Hook", "groove": "Groove", "build": "Build",
          "drop": "Drop", "breakdown": "Breakdown", "outro": "Outro", "mix": "Mix"}
_COLOUR = {
    "standard": "no LUT",
    "graded": "already graded: no LUT",
    "hdr_hlg": "HDR: tone-map to Rec.709",
    "hdr_pq": "HDR: tone-map to Rec.709",
    "sdr_2020": "Rec.2020 color: convert to Rec.709",
    "sdr_p3": "P3 color: convert to Rec.709",
}


SPEED_OF_SOUND = 343.0  # m/s, in a warm room

# the bed's name when it is only named, not rendered (fingerprints, tests): like a held frame's still
CROWD_STEM = Stem(path="crowd/crowd.wav")


def has_sound(rec: Recording) -> bool:
    return any(m.has_audio for m in rec.media)


def snap(t: float, fps: Fps) -> float:
    """`t` moved to the nearest frame of the master (frames counted from master time 0)."""
    return round(t * fps.value) / fps.value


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
    def __init__(self, project: Project, fps: Fps, start: float, stills: Path | None = None, shape: tuple[int, int] | None = None):
        self.project = project
        self.fps = fps.value
        self.s = start
        self.spans = recording_spans(project)
        self.syncs = project.sync
        # where a held frame's still image is written (the project's exports/stills); None: named, not written
        self.stills = stills
        # (recording id, its time) of each held frame whose still could not be written
        self.failed_stills: list[tuple[str, float]] = []
        # per recording: how late its camera's sound is against its picture (Camera.mic_distance_m)
        self.delay = {r.id: c.mic_distance_m / SPEED_OF_SOUND for c in project.cameras for r in c.recordings
                      if c.mic_distance_m > 0}

        self.shape = shape  # the frame's size: a 360 camera's view is made in its shape
        self._shaped: dict[str, Recording] = {}

    def shaped(self, rec: Recording) -> Recording:
        """The recording as this frame shows it (another one only for a 360 camera in a frame of another shape than 16:9)."""
        if self.shape is None or not is_sphere(rec):
            return rec
        if rec.id not in self._shaped:
            self._shaped[rec.id] = rec.model_copy(update={"media": [shaped(m, self.shape) for m in rec.media]})
        return self._shaped[rec.id]

    def still(self, rec: Recording, t: float, view: View | None = None) -> tuple[str, MediaInfo] | None:
        """The still image of recording time `t` (a held frame): its path, and the file it comes from (for its
        size). Written once, beside the exports; None when the recording has no file, or the still
        could not be written (noted in `failed_stills`: the XML must not name a file that isn't there)."""
        if not rec.media:
            return None
        cum, i = 0.0, 0
        for i, m in enumerate(rec.media):
            if t < cum + m.duration_s or i == len(rec.media) - 1:
                break
            cum += m.duration_s
        m = rec.media[i]
        local = max(0.0, min(t - cum - self.delay.get(rec.id, 0.0), m.duration_s - 0.05))
        late = self.delay.get(rec.id, 0.0)
        name = f"{rec.id}-{int(round(t * 1000))}" + (f"-{int(round(late * 1000))}" if late else "")
        matrix = assumed_matrix(m)  # read as the moving picture is, or the colour jumps as the frame holds
        view = view or view_of(rec)
        shape = f"-{m.width}x{m.height}" if m.sphere is not None and (m.width, m.height) != flat_size(m.sphere) else ""
        name += (f"-{matrix}" if matrix else "") + (f"-{view_name(view)}" if view else "") + shape + ".png"
        path = (self.stills / name) if self.stills is not None else Path("stills") / name
        if self.stills is not None and not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            src = m.path if all(f.exists() for f in files_of(m.path, m.lenses)) else (rec.proxy_path or m.path)
            if src != m.path:  # smaller, from the preview: under a name of its own, so the real one is made once its drive is back
                path = path.with_name(f"{path.stem}-preview.png")
                local = max(0.0, t - self.delay.get(rec.id, 0.0))  # the preview is the whole recording
            fix = [*as_whole(m), *([read_as(matrix)] if matrix else []), *unsqueezed(m)] if src == m.path else []
            if view is not None:
                fix.append(view_filter(view, m.width, m.height))
            vf = ["-vf", ",".join(fix)] if fix else []
            part = path.with_name(f".{path.stem}.part.png")
            before = [*read_args(src), "-ss", f"{local:.3f}"]
            try:
                with Feeds() as feeds:
                    source = [*before, "-i", src]
                    if m.lenses is not None and src == m.path:  # its two pictures are put together first
                        source, says = feeds.add(src, before, [], (m.width, m.height), "30", 1, lambda _: view or View(), m.lenses)
                        fix = [*([says] if says else []), *([read_as(matrix)] if matrix else [])]
                        vf = ["-vf", ",".join(fix)] if fix else []
                    subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y", *source, *vf, "-frames:v", "1", str(part)],
                                   check=True, capture_output=True, timeout=60)
                os.replace(part, path)
            except (OSError, subprocess.SubprocessError, TurnFailed, FFmpegError) as exc:
                log.warning("couldn't write the held frame %s: %s", path, exc)
                part.unlink(missing_ok=True)
            if not path.exists():
                if (rec.id, t) not in self.failed_stills:
                    self.failed_stills.append((rec.id, t))
                return None
        return str(path), m

    def frame(self, t: float) -> int:
        return round((t - self.s) * self.fps)

    def time(self, frame: int) -> float:
        return self.s + frame / self.fps

    def pieces(self, rec: Recording, ta: float, tb: float, fa: int, fb: int, picture: bool = True) -> list[Piece]:
        """The pieces covering master [ta, tb] (frames [fa, fb]) from `rec`, clipped to where it has
        footage and split at chapter (file) boundaries. A boundary is rounded once, shared by both.
        `picture`: the in-points are the picture's, `delay` s before the sound's (the mic's distance)."""
        if rec.id not in self.spans or not rec.media:
            return []
        rec = self.shaped(rec)
        lo, hi = self.spans[rec.id]
        if ta < lo:
            ta, fa = lo, max(fa, self.frame(lo))
        if tb > hi:
            tb, fb = hi, min(fb, self.frame(hi))
        if fb <= fa or tb <= ta:
            return []
        sync = self.syncs[rec.id]
        d = self.delay.get(rec.id, 0.0) if picture else 0.0
        cum = [0.0]
        for m in rec.media:
            cum.append(cum[-1] + m.duration_s)
        n = len(rec.media)
        out: list[Piece] = []
        for i in range(n):
            # file i holds recording time [cum[i], cum[i+1]]; the ends of the recording are not boundaries
            bm0 = to_master(sync, cum[i] + d) if i > 0 else None
            bm1 = to_master(sync, cum[i + 1] + d) if i < n - 1 else None
            t0, f0 = (ta, fa) if bm0 is None or bm0 <= ta else (bm0, max(fa, self.frame(bm0)))
            t1, f1 = (tb, fb) if bm1 is None or bm1 >= tb else (bm1, min(fb, self.frame(bm1)))
            if t1 <= t0 or f1 <= f0:
                continue
            # the in-point comes from the rounded start frame, so picture and master share one frame grid
            src_in = max(0, round((to_recording(sync, self.time(f0)) - d - cum[i]) * self.fps))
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
            for p in self.pieces(rec, a, b, self.frame(a), self.frame(b), picture=not need_sound):
                if need_sound and not rec.media[p.file].has_audio:
                    continue
                out.append(p)
        return out


def picture_lengths(seqs: list[ExportSequence]) -> list[ExportSequence]:
    """`seqs` as an editor's file has them: each camera file as long as its picture, where its sound runs on for a frame or
    two and made it look longer. Never shorter than what the sequences take from it: an editor refuses that."""
    used: dict[str, int] = {}
    for q in seqs:
        path = {m.id: m.path for m in q.media}
        for i in (i for track in [*q.video, *q.audio] for i in track):
            if i.media_id in path:
                used[path[i.media_id]] = max(used.get(path[i.media_id], 0), i.src_out)

    def own(m: Media, fps: float) -> Media:
        frames = round(picture_seconds(m.path) * fps) if m.width and m.duration != STILL_FRAMES else 0
        return m.model_copy(update={"duration": max(frames, used.get(m.path, 0))}) if 0 < m.duration - frames <= 2 else m

    return [q.model_copy(update={"media": [own(m, seq_fps(q.rate)) for m in q.media]}) for q in seqs]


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
                hdr={"hdr_hlg": "hlg", "hdr_pq": "pq"}.get(profile_of(rec)),
                matrix=assumed_matrix(m), stored_size=m.stored_size, interlaced=m.interlaced, sphere=m.sphere is not None, lenses=m.lenses,
                starts=sum(x.duration_s for x in rec.media[:i]),
            )
        return self.by_path[m.path].id

    def master(self, info: MediaInfo) -> Media:
        return self.by_path.setdefault(info.path, Media(
            id=f"file-{len(self.by_path) + 1}", path=info.path, duration=round(info.duration_s * self.fps),
            audio_channels=self.count(info.path),
        ))

    def still(self, path: str, width: int | None, height: int | None, t: float = 0.0) -> str:
        """The id of a still image (a held frame), with picture only. `t`: the time of the recording it is."""
        if path not in self.by_path:
            self.by_path[path] = Media(id=f"file-{len(self.by_path) + 1}", path=path, duration=STILL_FRAMES,
                                       width=width, height=height, audio_channels=0, starts=t)
        return self.by_path[path].id

    def stem(self, stem: Stem, frames: int) -> str:
        """The id of a rendered crowd bed, `frames` long: sound only."""
        if stem.path not in self.by_path:
            self.by_path[stem.path] = Media(id=f"file-{len(self.by_path) + 1}", path=stem.path, duration=frames,
                                            audio_channels=stem.channels)
        return self.by_path[stem.path].id

    def all(self) -> list[Media]:
        return list(self.by_path.values())


def shot_recording(b: Builder, shot: Shot) -> Recording | None:
    if "no_footage" in shot.flags or shot.hold is not None or shot.camera_id is None or shot.recording_id is None:
        return None
    cam = next((c for c in b.project.cameras if c.id == shot.camera_id), None)
    return next((b.shaped(r) for r in (cam.recordings if cam else []) if r.id == shot.recording_id), None)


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


# sequence frames [fa, fb), scale at fa, scale at fb - 1 and, from a Motion event that moves the window
# (ShotEffect.keys), the window's centre (x, y as fractions of the picture) at fa and at fb - 1
MotionSeg = tuple[int, int, float, float] | tuple[int, int, float, float, float, float, float, float]
Motion = tuple[MotionSeg, ...]
_MIDDLE = (0.5, 0.5)


def motion_of(shot: Shot, fa: int, fb: int, frame: Callable[[float], int]) -> Motion | None:
    """The cut's Motion over its sequence frames [fa, fb), as straight-line segments (one per Motion event:
    two when a drop falls inside the cut, split at the drop's frame; a keyed event, one per pair of its keys);
    None when the cut holds still at full picture. A flash is no Motion (not here). A `joined` event's keys are
    one line: each segment ends where the next begins, so the Scale is keyed once per key."""
    ev = sorted((e for e in shot.effects if e.kind == "motion" and e.style not in NO_ZOOM_STYLES), key=lambda e: e.start)
    if not ev or all(abs((e.scale_from or 1.0) - 1.0) <= 1e-9 and abs((e.scale_to or 1.0) - 1.0) <= 1e-9
                     and not e.keys for e in ev):
        return None
    edges = [fa, *(min(max(frame(e.start), fa), fb) for e in ev[1:]), fb]
    segs: list[MotionSeg] = []
    for j, e in enumerate(ev):
        ea, eb = edges[j], edges[j + 1]
        if eb <= ea:
            continue
        if not e.keys or len(e.keys) < 2:
            segs.append((ea, eb, e.scale_from or 1.0, e.scale_to or 1.0))
            continue
        ks = e.keys
        frames = [ea, *(min(max(frame(k.t), ea), eb) for k in ks[1:-1]), eb]
        for k0, k1, f0, f1 in zip(ks, ks[1:], frames, frames[1:]):
            if f1 <= f0:
                continue
            a, z = (k0.scale, k0.x, k0.y), (k1.scale, k1.x, k1.y)
            if e.joined and k1 is not ks[-1]:  # at f1 - 1 the line is one frame short of the key on f1
                z = tuple(p + (q - p) * (f1 - 1 - f0) / (f1 - f0) for p, q in zip(a, z))
            segs.append((f0, f1, a[0], z[0], a[1], a[2], z[1], z[2]))
    return tuple(segs) or None


def _seg_at(motion: Motion, frame: float) -> tuple[MotionSeg, float]:
    seg = next((s for s in motion if frame < s[1]), motion[-1])
    return seg, (frame - seg[0]) / max(1, seg[1] - 1 - seg[0])


def zoom_at(motion: Motion | None, frame: float) -> float:
    """The cut's zoom at `frame`: straight from a segment's first frame to its last (fb - 1); a frame before
    the first segment or past the last follows that segment's line."""
    if motion is None:
        return 1.0
    seg, u = _seg_at(motion, frame)
    a, z = seg[2], seg[3]
    return a + (z - a) * u


def centre_at(motion: Motion | None, frame: float) -> tuple[float, float]:
    """The window's centre at `frame` (fractions of the picture; the middle for a plain zoom), on the same lines as `zoom_at`."""
    if motion is None:
        return _MIDDLE
    seg, u = _seg_at(motion, frame)
    if len(seg) < 8:
        return _MIDDLE
    return seg[4] + (seg[6] - seg[4]) * u, seg[5] + (seg[7] - seg[5]) * u


def motion_frames(motion: Motion | None, f0: int, f1: int) -> list[int]:
    """The frames in [f0, f1] the Scale is keyed on: f0, f1 and, where a segment starts inside, its frame and the one before."""
    out = {f0, f1}
    segs = motion or ()
    for prev, seg in zip(segs, segs[1:]):
        fa = seg[0]
        if f0 < fa <= f1:
            out |= {fa} if _runs_on(prev, seg) else {fa - 1, fa}
    return sorted(out)


def _runs_on(a: MotionSeg, b: MotionSeg) -> bool:
    """Whether `b` takes up `a`'s own moving line on its first frame: one key says it all."""
    n = a[1] - 1 - a[0]
    if len(a) < 8 or len(b) < 8 or a[1] != b[0]:
        return False
    if n < 1:  # one frame long: its key is its start, and the next key is the next frame
        return True
    v0, v1, w = (a[2], a[4], a[5]), (a[3], a[6], a[7]), (b[2], b[4], b[5])
    return v0 != v1 and all(abs(p + (q - p) * (n + 1) / n - r) < 1e-7 for p, q, r in zip(v0, v1, w))


def _moves_window(motion: Motion | None) -> bool:
    return any(len(s) == 8 and any(abs(v - 0.5) > 1e-9 for v in s[4:]) for s in (motion or ()))


def video_item(p: Piece, mid: str, fit: float, motion: Motion | None) -> ClipItem:
    """The piece as a clip item scaled by `fit` (%), with Scale keys on its first and last frame (and either
    side of a split at a drop, and on every key of a keyed event) when the cut's Motion zooms. When the Motion
    moves the window off the middle (aim at the DJ, a pan, a whip), a Basic Motion Position keyed on the same
    frames: the picture's offset from the frame's centre in sequence px, (0.5 - x) x the scaled picture's width
    across and (0.5 - y) x its height down, so the window's centre (x, y) sits in the middle of the frame."""
    m = p.rec.media[p.file]
    last = p.end - 1
    if motion is None or last <= p.start:
        params = [Param(name="scale", value=fit * zoom_at(motion, p.start))]
        frames = [p.start]
    else:
        def at(frame: int) -> float:
            return fit * zoom_at(motion, frame)

        frames = motion_frames(motion, p.start, last)
        params = [Param(name="scale", value=at(p.start), keys=[Keyframe(frame=f, value=at(f)) for f in frames])]
    if _moves_window(motion) and m.width and m.height:
        def point(frame: int) -> tuple[float, float]:
            x, y = centre_at(motion, frame)
            z = fit / 100 * zoom_at(motion, frame)
            return round((0.5 - x) * m.width * z, 3), round((0.5 - y) * m.height * z, 3)

        if len(frames) > 1:
            keys = [Keyframe(frame=f, point=point(f)) for f in frames]
            params.append(Param(name="position", point=keys[0].point, keys=keys))
        else:
            params.append(Param(name="position", point=point(frames[0])))
    return ClipItem(
        name=item_name(m.path), media_id=mid, start=p.start, end=p.end, src_in=p.src_in,
        src_out=p.src_out, params=params, rec_id=p.rec.id, view=view_of(p.rec),
    )


def flash_transitions(shots: list[Shot], frame: Callable[[float], int], duration: int) -> list[Transition]:
    """A dip to white for each flash into a drop (a "flash" Motion event: white at the cut, gone by its
    end): centred on the cut, as long each side as the flash lasts after it."""
    out = []
    for shot in shots:
        for e in shot.effects:
            if e.kind == "motion" and e.style == "flash":
                f = frame(e.start)
                if 0 < f < duration:
                    out.append(Transition(frame=f, frames=max(1, frame(e.end) - f)))
    return out


_LIGHTS = {"flash": "drop_in", "light": "light", "split": "split"}


def lights_of(shots: list[Shot], frame: Callable[[float], int], duration: int) -> list[Light]:
    """The lights of the cuts inside sequence frames [0, duration), in order."""
    out = []
    for shot in shots:
        for e in shot.effects:
            if e.kind == "motion" and e.style in _LIGHTS and e.amount > 0:
                f = frame(e.start)
                n = min(max(1, frame(e.end) - f), duration - f)
                if f >= 0 and n > 0:
                    out.append(Light(frame=f, frames=n, amount=min(1.0, e.amount), kind=_LIGHTS[e.style]))
    return sorted(out, key=lambda x: x.frame)


WHITE = "Flash"  # the white still's name on the track above the cuts


def write_white(path: Path, width: int, height: int) -> None:
    """A white PNG."""
    def chunk(tag: bytes, data: bytes) -> bytes:
        return len(data).to_bytes(4, "big") + tag + data + zlib.crc32(tag + data).to_bytes(4, "big")

    head = width.to_bytes(4, "big") + height.to_bytes(4, "big") + bytes((8, 0, 0, 0, 0))  # 8-bit grey
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head)
                     + chunk(b"IDAT", zlib.compress((b"\0" + b"\xff" * width) * height, 9)) + chunk(b"IEND", b""))


def flash_items(lights: list[Light], media: "MediaTable", stills: Path | None, width: int, height: int) -> list[ClipItem]:
    """The white lights as the editors draw them: a white still over the picture for each, its Opacity falling
    from the light's strength to nothing. One ends where the next begins. Empty when the still can't be written."""
    white = [x for x in lights if x.kind != "split"]
    if not white:
        return []
    name = f"white-{width}x{height}.png"
    path = stills / name if stills is not None else Path("stills") / name
    if stills is not None and not path.exists():
        try:
            write_white(path, width, height)
        except OSError as exc:
            log.warning("couldn't write %s: %s", path, exc)
            return []
    mid = media.still(str(path), width, height)
    out: list[ClipItem] = []
    for x, after in zip(white, [*white[1:], None]):
        n = x.frames if after is None else min(x.frames, after.frame - x.frame)
        if n < 1:
            continue
        keys = [Keyframe(frame=x.frame + i, value=round(100 * x.amount * (1 - i / x.frames), 3)) for i in ((0, n - 1) if n > 1 else (0,))]
        out.append(ClipItem(name=WHITE, media_id=mid, start=x.frame, end=x.frame + n, src_in=0, src_out=n, params=[
            Param(name="scale", value=100.0), Param(name="opacity", value=keys[0].value, keys=keys if n > 1 else [])]))
    return out


def not_carried(shots: list[Shot]) -> list[dict]:
    """What Motion draws that Premiere, Resolve and Final Cut can't be handed (only the MP4 has it)."""
    n = sum(1 for s in shots for e in s.effects if e.kind == "motion" and e.style == "split")
    return [{"effect": "split", "name": "Color split", "count": n}] if n else []


def not_carried_notes(items: list[dict]) -> list[str]:
    return [f"{x['name']} is only in the MP4, not in Premiere, Resolve or Final Cut." for x in items]


def apply_colour(project: Project, video: list[ClipItem], colour: dict[str, Lumetri]) -> None:
    """Each video item of a camera in `colour` (camera id -> Lumetri) gets that camera's Lumetri, and one
    of a camera filmed in log says so (its editor gets a note instead: the match only fits normal colour)."""
    owner = {r.id: c.id for c in project.cameras for r in c.recordings}
    flat = {r.id: LOG_PROFILES[profile_of(r)].name for c in project.cameras for r in c.recordings if is_log(profile_of(r))}
    graded = graded_cameras(project)
    for item in video:
        item.log = flat.get(item.rec_id or "")
        item.graded = owner.get(item.rec_id or "", "") in graded
        lum = colour.get(owner.get(item.rec_id or "", ""))
        if lum is not None:
            item.lumetri = lum


def apply_cuts(b: Builder, project: Project, shots: Sequence[Shot], video: list[ClipItem], parts: Sequence, set_shots: Sequence[Shot]) -> None:
    """Each video item gets what the light, its section and its cut add to its camera's colour. A cut over several files of its
    camera is one cut; an item before the first cut is the first's, one past the last the last's. The colour is made on
    the set's cuts (`set_shots`): a clip's cut has the light and the section of the set's cut its middle is in, and that
    cut's own colour when it shows the same camera, as far on its way as it is there. Another camera standing in where a graded cut's has no picture has only its own."""
    own = [s for s in set_shots if s.coloured]
    if not project.grade.sections and not project.grade.lights and not own:
        return
    graded = [(start, end, next(s for s in own if s.start == start)) for start, end in whole_shots(sorted(set_shots, key=lambda s: s.start))
              if any(s.start == start for s in own)]
    spans = whole_shots(sorted(set_shots, key=lambda s: s.start))
    cuts: list[tuple[int, Callable[[str | None], CutColour | None]]] = []
    camera = {r.id: c.id for c in project.cameras for r in c.recordings}
    ordered = sorted(shots, key=lambda s: s.start)
    first = {s.start: s for s in reversed(ordered)}
    for start, end in whole_shots(ordered):
        mid = (start + end) / 2
        # the set's cut its middle is in gives it its section and its light, graded or not and whatever camera it shows:
        # a clip's first cut, trimmed to the clip's start, is in the section the main video shows that cut in
        x, y = next(((a, z) for a, z in spans if a - 1e-6 <= mid < z - 1e-6), (start, end))
        cut = next((g[2] for g in graded if g[0] == x and g[2].camera_id == first[start].camera_id), None)

        def made_of(cam: str | None, x=x, y=y, cut=cut, over=(b.frame(x), b.frame(y))) -> CutColour | None:
            own_ = cut if cut is not None and cut.camera_id == cam else None
            made = cut_colour(project, parts, x, y, own_ and own_.grade, own_ and own_.look, cam, own_ and own_.grade_to)
            return made.model_copy(update={"over": over}) if made is not None and made.to is not None and over[1] > over[0] else made

        cuts.append((b.frame(start), made_of))
    for item in video:
        if item.rec_id is not None:
            made = next((c for f, c in reversed(cuts) if f <= item.start), cuts[0][1] if cuts else None)
            item.colour = made(camera.get(item.rec_id)) if made is not None else None


# -- markers ------------------------------------------------------------------


def colour_marker(project: Project, coloured: set[str] | None = None) -> Marker:
    """At frame 0: each camera's colour handling. `coloured`: the cameras whose colour file holds a grade or a look, once known."""
    lines, graded = [], graded_cameras(project) if coloured is None else coloured
    for cam in project.cameras:
        if not cam.recordings or not cam.recordings[0].media:
            continue
        rec = cam.recordings[0]
        profile = profile_of(rec)
        if cam.id in graded:
            lines.append(f"{cam.label}: graded in BoothSync, add its color file (saved beside this export)")
        elif is_log(profile):
            curve = LOG_PROFILES[profile].name if profile != "log" else "log"
            lines.append(f"{cam.label}: filmed in {curve}, add its color file (saved beside this export)")
        else:
            lines.append(f"{cam.label}: {_COLOUR.get(profile, 'color not known, check by eye')}")
    return Marker(frame=0, name="Color", comment="\n".join(lines), kind="colour")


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
    """Song starts (when `songs`), drops and sections that fall on frames [0, duration), by the names
    the app shows."""
    out: list[Marker] = []

    def add(t: float, name: str, kind: str) -> None:
        fr = b.frame(t)
        if 0 <= fr < duration:
            out.append(Marker(frame=fr, name=name, kind=kind))

    ordered = sorted(within_set(a).songs, key=lambda x: x.start)
    if songs:
        for n, song in enumerate(ordered, start=1):
            add(song.start, song_title(song, n), "song")
    # drops by the name the app shows: "{song} · Drop {k}", k counting the song's visible drops
    # (ui/src/lib/songMap.ts dropNumber / clip names), so names never repeat across the set
    drop_frames: set[int] = set()
    for d, name in drop_names(ordered, within_set(a).drops):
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
    return next((b.shaped(r) for c in b.project.cameras for r in c.recordings if r.id == shot.recording_id), None)


def still_item(b: Builder, media: "MediaTable", shot: Shot, fa: int, fb: int, scale: float) -> ClipItem | None:
    """A held frame over sequence frames [fa, fb): the still image of its frame, scaled by `scale` (%) like
    the camera's picture. None when there's nothing to hold."""
    rec = held_recording(b, shot)
    if rec is None or fb <= fa:
        return None
    view = view_then(b.project, rec, max(0.0, (shot.hold or 0.0) - b.delay.get(rec.id, 0.0)), shot)
    got = b.still(rec, shot.hold or 0.0, view)
    if got is None:
        return None
    path, m = got
    return ClipItem(name=PurePath(path).name, media_id=media.still(path, m.width, m.height, max(0.0, (shot.hold or 0.0) - b.delay.get(rec.id, 0.0))), start=fa, end=fb,
                    src_in=0, src_out=fb - fa, params=[Param(name="scale", value=scale)], rec_id=rec.id, view=view)


def held_markers(b: Builder, shots: list[Shot], duration: int) -> list[Marker]:
    """A marker where each held frame starts: the picture is a still there (no camera has footage).
    None for a still that could not be written: that stretch is empty and marked "No footage here"."""
    out = []
    for x in shots:
        if x.hold is not None and (x.recording_id, x.hold) in b.failed_stills:
            continue
        if x.hold is not None and 0 <= b.frame(x.start) < duration:
            out.append(Marker(frame=b.frame(x.start), name=HELD_FRAME, kind="gap"))
    return out


SEE_MARKERS = f' Look for "{NO_FOOTAGE}" markers in Premiere.'


def still_problems(b: Builder) -> list[str]:
    """What to tell the user about held frames whose still could not be written."""
    n = len(b.failed_stills)
    if n == 0:
        return []
    what = "A held frame's picture" if n == 1 else f"{n} held frames' pictures"
    return [f"{what} couldn't be saved, so the picture is empty there.{SEE_MARKERS}"]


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
