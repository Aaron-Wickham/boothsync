"""More sequences in the same XML: one per song (cut out of the full set), and every camera stacked on
its own track over the master (to re-switch the cuts in Premiere's multicam)."""
from __future__ import annotations

import numpy as np

from boothsync.edit.footage import recording_spans
from boothsync.export.common import Builder, MediaTable, Piece, apply_colour, song_title, video_item
from boothsync.export.room_file import until
from boothsync.export.timeline import ClipItem, ExportSequence, Keyframe, Lumetri, Marker, Param
from boothsync.project.models import Fps, Project
from boothsync.set_clock import within_set
from boothsync.sync.service import to_recording
from boothsync.aim import aim_item


def _cut_param(p: Param, item: ClipItem, f0: int, f1: int, shift: int) -> Param:
    """`p` on the part of the item over sequence frames [f0, f1): keys outside dropped, a key made on
    each new edge from the straight line between its neighbours; frames moved by -shift."""
    if not p.keys:
        return p.model_copy()
    frames = [k.frame for k in p.keys]
    last = f1 - 1

    def at(fr: int) -> Keyframe:
        if p.name == "position":
            xs = np.interp(fr, frames, [(k.point or (0, 0))[0] for k in p.keys])
            ys = np.interp(fr, frames, [(k.point or (0, 0))[1] for k in p.keys])
            return Keyframe(frame=fr - shift, point=(float(xs), float(ys)))
        return Keyframe(frame=fr - shift, value=float(np.interp(fr, frames, [k.value for k in p.keys])))

    keys = [at(f0)] + [k.model_copy(update={"frame": k.frame - shift}) for k in p.keys if f0 < k.frame < last]
    if last > f0:
        keys.append(at(last))
    first = keys[0]
    return p.model_copy(update={"keys": keys, "value": first.value, "point": first.point if p.name == "position" else p.point})


def slice_sequence(seq: ExportSequence, f0: int, f1: int, name: str) -> ExportSequence:
    """Frames [f0, f1) of `seq` as a sequence of their own: items cut at the edges (their in-points and
    keys kept in step), markers inside moved, only the files still used."""
    f0 = min(max(0, f0), seq.duration)
    f1 = max(f0, min(seq.duration, f1))

    def cut(tracks: list[list[ClipItem]]) -> list[list[ClipItem]]:
        out = []
        for track in tracks:
            items = []
            for it in track:
                a, b = max(it.start, f0), min(it.end, f1)
                if b <= a:
                    continue
                params = [_cut_param(p, it, a, b, f0) for p in it.params]
                over = it.colour.over if it.colour is not None else None  # the cut its colour changes over moves with it
                colour = it.colour if over is None else it.colour.model_copy(update={"over": (over[0] - f0, over[1] - f0)})
                items.append(it.model_copy(update={
                    "start": a - f0, "end": b - f0, "src_in": it.src_in + (a - it.start),
                    "src_out": it.src_in + (a - it.start) + (b - a), "params": params, "colour": colour}))
            out.append(items)
        return out

    video, audio = cut(seq.video), cut(seq.audio)
    while len(audio) > 1 and not audio[-1]:  # no crowd or room sound in this stretch: no empty track for it
        audio.pop()
    used = {i.media_id for t in [*video, *audio] for i in t}
    markers = [m.model_copy(update={"frame": m.frame - f0}) for m in seq.markers if f0 <= m.frame < f1 and m.kind != "colour"]
    colour = [m.model_copy(update={"frame": 0}) for m in seq.markers if m.kind == "colour"]
    transitions = [tr.model_copy(update={"frame": tr.frame - f0}) for tr in seq.transitions if f0 < tr.frame < f1]
    lights = []
    for x in seq.lights:
        a, b = max(x.frame, f0), min(x.frame + x.frames, f1)
        if b > a:  # one cut into starts at what is left of it
            left = x.frames - (a - x.frame)
            lights.append(x.model_copy(update={"frame": a - f0, "frames": left, "amount": x.amount * left / x.frames}))
    return seq.model_copy(update={"name": name, "lights": lights, "duration": f1 - f0, "video": video, "audio": audio,
                                  "media": [m for m in seq.media if m.id in used], "markers": colour + markers,
                                  "transitions": transitions})


def song_sequences(seq: ExportSequence, a, start: float, fps: Fps) -> list[ExportSequence]:
    """One sequence per song of the full set `seq` (whose frame 0 is master `start`), by the names the
    app shows; a song before frame 0 or after the end is left out."""
    out = []
    to_frame = (lambda t: round((t - start) * fps.value))
    for n, song in enumerate(sorted(within_set(a).songs, key=lambda s: s.start), start=1):
        f0, f1 = max(0, to_frame(song.start)), min(seq.duration, to_frame(song.end))
        if f1 - f0 < 1:
            continue
        base = seq.name.rsplit(" · ", 1)[0]
        out.append(slice_sequence(seq, f0, f1, f"{base} · {n:02d} {song_title(song, n)}"))
    return out


def _on_time(b: Builder, p: Piece) -> list[Piece]:
    """`p` in as many pieces as keep its picture within half a frame of the music. A whole chapter or file runs at
    its camera's own clock (27 ppm is 21 ms by the end of a GoPro's 13 minutes, a 2 h file 200 ms) and an editor
    plays it at its own speed, so where it would be more than half a frame out it goes on from the next frame."""
    sync, late = b.syncs[p.rec.id], b.delay.get(p.rec.id, 0.0)
    start_s = sum(m.duration_s for m in p.rec.media[: p.file])

    def at(frame: int) -> float:
        return (to_recording(sync, b.time(frame)) - late - start_s) * b.fps

    file_frames = round(p.rec.media[p.file].duration_s * b.fps)
    out: list[Piece] = []
    f = p.start
    while f < p.end:  # `p.src_in` may have been moved to fit the file: each piece finds its own
        src = max(0, round(at(f)))
        if src < file_frames:
            end = min(until(at, f, src, p.end), f + file_frames - src)
        else:  # the file is a frame short of the join: its last frame once more
            src, end = max(0, file_frames - (p.end - f)), p.end
        out.append(Piece(p.rec, p.file, f, end, src, src + end - f))
        f = end
    return out


def stacked_sequence(project: Project, full: ExportSequence, a, start: float, fps: Fps,
                     colour: dict[str, Lumetri] | None = None, channels=None) -> ExportSequence:
    """Every camera with picture on its own video track (V1 the first camera) over the full set's own
    sound, on the full set's frame grid: each recording where it is placed, at its own fit, no Motion."""
    b = Builder(project, fps, start, shape=(full.width, full.height))
    media = MediaTable(b.fps, channels)
    for m in full.media:  # the full set's files keep their ids (the sound items point at them)
        media.by_path[m.path] = m
    spans = recording_spans(project)
    tracks: list[list[ClipItem]] = []
    for cam in project.cameras:
        items: list[ClipItem] = []
        for rec in sorted((r for r in cam.recordings if r.id in spans and r.media), key=lambda r: spans[r.id][0]):
            lo, hi = spans[rec.id]
            t0, t1 = max(lo, start), min(hi, b.time(full.duration))
            if t1 <= t0:
                continue
            whole = b.pieces(rec, t0, t1, max(0, b.frame(t0)), min(full.duration, b.frame(t1)))
            for p in (q for w in whole for q in _on_time(b, w)):
                m = p.rec.media[p.file]
                fit = max(full.width / m.width, full.height / m.height) * 100.0
                item = video_item(p, media.recording(p.rec, p.file), fit, None)
                aim_item(b, item, p)
                items.append(item)
        if items:
            if colour is not None:
                apply_colour(project, items, colour)
            tracks.append(items)
    shown = [c.label for c in project.cameras if any(r.id in spans and r.media for r in c.recordings)]
    markers: list[Marker] = [Marker(frame=0, name="Cameras", comment="\n".join(f"V{i + 1}: {label}" for i, label in
                                                                         enumerate(shown)))]
    markers += [m for m in full.markers if m.kind in ("song", "drop")]
    markers.sort(key=lambda m: m.frame)
    base = full.name.rsplit(" · ", 1)[0]
    return full.model_copy(update={"name": f"{base} · all cameras", "video": tracks,
                                   "audio": [full.audio[0]] if full.audio else [], "media": media.all(),
                                   "markers": markers, "transitions": [], "lights": []})
