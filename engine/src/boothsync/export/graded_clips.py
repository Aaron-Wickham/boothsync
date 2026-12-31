"""Graded clips: each cut of the full set saved as a ProRes file that already has its colour, for the editors' files
to point at in place of the camera's own. A file covers its cut and half a second each side, so an edge can still be moved.
Where the picture sits (Scale, Position, Motion, fades) stays in the editor's timeline and is never drawn in. Neither is a
vignette: it belongs to the frame, and here it would be cropped and zoomed with the camera's picture.

An angle of a 360 camera always gets such a file, as an editor would show the whole sphere: with Graded clips off, or in the
sequence of all cameras, in HEVC and as filmed, its colour left to the editor like any camera's (`plan(graded=False)`).

A file is named after its camera and a key of all that made it, so exporting again makes only what changed."""
from __future__ import annotations

import hashlib
import logging
import math
import os
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from pathlib import Path

from boothsync.export.mixdown import seq_fps
from boothsync.export.render import (
    Looks, RenderCancelled, RenderFailed, _encoders, _param, drawn_on, is_still, item_input, rate_str, run,
)
from boothsync.export.recipe import PRORES, Spec, auto_mbps, encoder_args
from boothsync.export.timeline import ClipItem, ExportSequence, Media, Turn
from boothsync.grade import Look, key, look_filters
from boothsync.jobs.failure import JobError, classify
from boothsync.media.as_filmed import SAY_709, as_whole, read_as
from boothsync.media.sphere import files_of, view_filter
from boothsync.project.models import View
from boothsync.aim import turns_name
from boothsync.export.render import feeding, turning_input
from boothsync.media.turning import Feeds

log = logging.getLogger(__name__)

PLAIN_422 = Spec(0, 0, "prores", prores="422")

HANDLE_S = 0.5
VERSION = 1  # raise it when a file would come out differently
AT_ONCE = 2


@dataclass(frozen=True)
class GradedClip:
    """One file to make: `frames` of `media` from its frame `first`, at `w` x `h`, as `look` draws it."""

    path: Path
    media: Media
    look: Look
    first: int
    frames: int
    w: int
    h: int
    ease: tuple[int, int] | None = None  # how many frames its first is into its cut, and the cut's length, for a colour that changes over it
    view: View | None = None  # where it looks in a 360 file
    turns: tuple[Turn, ...] = ()  # ... and which way it turns
    graded: bool = True  # False: a 360 angle as filmed

    @property
    def made(self) -> bool:
        return self.path.is_file()

    @property
    def away(self) -> bool:
        """It can't be made now: its camera's file isn't there."""
        return not self.made and not is_still(self.media) and not all(f.is_file() for f in files_of(self.media.path, self.media.lenses))


def _colour(look: Look | None) -> Look | None:
    if look is None:
        return None
    grades = (g.model_copy(update={"detail": g.detail.model_copy(update={"vignette": 0.0})}) for g in look.grades)
    look = replace(look, grades=tuple(g for g in grades if not g.plain), end=_colour(look.end) if look.end is not None else None)
    if look.over is not None and look.end is None:  # it ends as it was filmed
        look = replace(look, end=Look(lut=look.lut, lumetri=look.lumetri, profile=look.profile, full_range=look.full_range, was=look.was))
    return None if look.plain else look


def _share(item: ClipItem) -> float:
    """How much of its own size the picture is shown at, at its closest: a file that big holds all the detail the set
    shows (5.3K in a 4K set: 0.75, half the space). In eighths, so a small change of zoom needs no new file."""
    p = _param(item, "scale")
    return 1.0 if p is None else min(1.0, max(1, math.ceil(max([k.value for k in p.keys] or [p.value]) / 100 * 8 - 1e-6)) / 8)


def _key(m: Media, look: Look, known: dict[str, list[int]], *more) -> str:
    file: tuple = (Path(m.path).name,)
    if not is_still(m):  # a held frame is written just before it is needed, under a name of its own
        try:
            st = os.stat(m.path)
            known[m.path] = [st.st_size, st.st_mtime_ns]
        except OSError:  # its drive is away: as it was when last seen
            pass
        file = (m.path, *known.get(m.path, ()))
        if m.lenses is not None:
            file = (*file, m.lenses.model_dump_json())
    what = (VERSION, *file, m.matrix, m.stored_size, m.interlaced, key(look), *more)
    return hashlib.sha256(repr(what).encode()).hexdigest()[:10]


def has_360(seq: ExportSequence) -> bool:
    ids = {m.id for m in seq.media if m.sphere}
    return bool(ids) and any(i.media_id in ids for t in seq.video for i in t)


def _spec(c: GradedClip, fps: float) -> Spec:
    # twice what a finished video needs: this one is graded and saved again
    return PLAIN_422 if c.graded else Spec(c.w, c.h, "hevc", mbps=2 * auto_mbps("hevc", c.w, c.h, fps))


def plan(seq: ExportSequence, looks: Looks, folder: Path, name_of: Callable[[str], str],
         known: dict[str, list[int]] | None = None, graded: bool = True) -> tuple[list[GradedClip], ExportSequence]:
    """The files `seq`'s picture needs in `folder` (`name_of(recording id)`: its camera), and the sequence with them in
    place of the camera's own. A clip with no colour to add keeps its own file. `known`: {a camera's file: its size and
    time}, brought up to date here, so files made earlier are found while the camera's drive is away. Not `graded`: only
    the 360 ones, without their colour."""
    known = {} if known is None else known
    media = {m.id: m for m in seq.media}
    hz = seq_fps(seq.rate)
    handle = round(HANDLE_S * hz)
    clips: dict[Path, GradedClip] = {}
    new: dict[Path, Media] = {}
    tracks: list[list[ClipItem]] = []
    for track in seq.video:
        out = []
        for item in track:
            m, look = media.get(item.media_id), _colour(looks(item)) if graded else None
            # an editor can't show a 360 file's view: that always gets a file, with or without colour
            if m is None or (look is None and not m.sphere) or not m.width or not m.height:
                out.append(item)
                continue
            look = drawn_on(look, m) if look is not None else Look()
            still = is_still(m)
            first = 0 if still else max(0, item.src_in - handle)
            last = 1 if still else max(item.src_out, min(m.duration, item.src_out + handle))
            share = 1.0 if still else _share(item)
            w, h = (2 * round(x * share / 2) for x in (m.width, m.height))
            ease = (item.start - (item.src_in - first) - look.over[0], look.over[1] - look.over[0]) if look.over is not None and look.end is not None else None
            k = _key(m, look, known, first, last, w, h, rate_str(seq), *((ease, key(look.end)) if ease else ()), *((turns_name(item.view, item.turns),) if m.sphere else ()), *(() if graded else ("plain",)))
            path = folder / f"{name_of(item.rec_id or '')} {k}{'.png' if still else '.mov'}"
            clips.setdefault(path, GradedClip(path, m, look, first, last - first, w, h, ease, item.view if m.sphere else None, tuple(item.turns) if m.sphere else (), graded))
            mine = new.setdefault(path, Media(id=f"graded-{len(new) + 1}", path=str(path), duration=m.duration if still else last - first, width=w, height=h,
                                               **({} if graded else {"hdr": m.hdr})))
            grow = m.width / w
            params = [p if p.name != "scale" or grow == 1 else p.model_copy(update={
                "value": p.value * grow, "keys": [x.model_copy(update={"value": x.value * grow}) for x in p.keys]}) for p in item.params]
            out.append(item.model_copy(update={
                "media_id": mine.id, "src_in": item.src_in - first, "src_out": item.src_out - first, "params": params, "view": None, "turns": [],
                **({"name": name_of(item.rec_id)} if m.sphere and item.rec_id else {}),  # its file's name is on every angle of it
                **({"rec_id": None, "lumetri": None, "log": None, "colour": None, "colour_file": None, "graded": False} if graded else {})}))
        tracks.append(out)
    markers = [x for x in seq.markers if not graded or x.kind != "colour"]  # nothing is left to add
    return list(clips.values()), seq.model_copy(update={"video": tracks, "media": [*seq.media, *new.values()], "markers": markers})


def size_of(clips: Sequence[GradedClip], fps: float) -> int:
    """About how many bytes they take."""
    def rate(c: GradedClip) -> float:
        return c.w * c.h * fps * PRORES["422"][1] if c.graded else _spec(c, fps).mbps * 1e6

    return round(sum(rate(c) / 8 * c.frames / fps for c in clips if c.path.suffix == ".mov"))


def _command(c: GradedClip, seq: ExportSequence, luts: Path, enc: list[str], out: Path, feeds: Feeds) -> list[str]:
    """ffmpeg's arguments for one file: its frames on the sequence's rate as the finished video reads them, then its colour."""
    item = ClipItem(name="", media_id=c.media.id, start=0, end=c.frames, src_in=c.first, src_out=c.first + c.frames, view=c.view, turns=list(c.turns))
    still = c.path.suffix == ".png"
    pre = as_whole(c.media) + ([read_as(c.media.matrix)] if c.media.matrix is not None else [])
    if not still:
        pre += [f"fps={rate_str(seq)}:start_time=0", f"tpad=stop_mode=clone:stop={c.frames}", f"trim=end_frame={c.frames}", "setpts=PTS-STARTPTS"]
    source = None
    if c.turns or c.media.lenses:
        source, says = turning_input(feeds, item, c.media, seq, c.frames)
        pre = [*([says] if says else []), *([read_as(c.media.matrix)] if c.media.matrix is not None else []), "setpts=PTS-STARTPTS"]
    elif c.media.sphere:
        pre.append(view_filter(c.view or View(), c.media.width or c.w, c.media.height or c.h))
    size = f"scale=w={c.w}:h={c.h}:flags=bicubic:out_range=tv"  # a full-range camera's too
    look = look_filters(c.look, luts, c.w, c.h, rate_str(seq), "g", grain=not still, ease=(f"(N+{c.ease[0]})/{c.ease[1]}", c.frames) if c.ease else None,
                        since=c.media.starts + c.first / seq_fps(seq.rate), frames=c.frames)
    end = ["format=rgb24"] if still else ["format=yuv422p10" if c.graded else "format=yuv420p10", SAY_709]
    if c.graded:
        graph = ",".join([*pre, size, "format=gbrp10", *look, *end, "setsar=1"])
    else:  # as filmed
        graph = ",".join([*pre, size, *([] if c.media.hdr else end), "setsar=1"])
    if still:
        return ["-i", c.media.path, "-filter_complex", f"[0:v]{graph}[out]", "-map", "[out]", "-frames:v", "1", str(out)]
    num = seq.rate.timebase * 1000 if seq.rate.ntsc else seq.rate.timebase
    return [*(source or item_input(item, c.media, seq, c.frames)), "-filter_complex", f"[0:v]{graph}[out]", "-map", "[out]", "-frames:v", str(c.frames), "-an",
            "-r", rate_str(seq), "-video_track_timescale", str(num), *enc, *(["-color_range", "tv", "-colorspace", "bt709"] if c.graded or not c.media.hdr else ["-pix_fmt", "p010le"]), str(out)]


def make(clips: Sequence[GradedClip], seq: ExportSequence, luts: Path, cancel: Callable[[], bool] | None = None,
         progress: Callable[[float, str], None] | None = None) -> list[str]:
    """Make the ones that aren't there. Each is written whole or not at all; stopped or failed, those made now go again (they
    are big). Answers what to say about how it went."""
    todo = [c for c in clips if not c.made]
    total = max(1, sum(c.frames for c in todo))
    fps = seq_fps(seq.rate)
    called = "graded clips" if any(c.graded for c in clips) else "360 clips"
    done: dict[Path, int] = {}
    made: list[Path] = []
    notes: list[str] = []
    failed: list[BaseException] = []
    soft = False
    say = progress or (lambda f, m: None)

    def stop() -> bool:
        return bool(failed) or (cancel is not None and cancel())

    def one(c: GradedClip) -> None:
        nonlocal soft
        if stop():
            raise RenderCancelled()
        part = c.path.with_name(f".{c.path.stem}.part{c.path.suffix}")
        was_soft = soft

        def tick(n: int) -> None:
            done[c.path] = min(n, c.frames)
            say(sum(done.values()) / total, f"Making {called}")

        try:
            try:
                with feeding() as feeds:
                    run(_command(c, seq, luts, encoder_args(_spec(c, fps), fps, was_soft)[1], part, feeds), stop, tick)
            except RenderFailed as exc:
                if was_soft or classify(exc) not in ("ffmpeg_failed", None) or (" prores_ks " if c.graded else " libx265 ") not in _encoders():
                    raise
                log.warning("the encoder in hardware failed, using software: %s", exc)
                soft = True
                with feeding() as feeds:
                    run(_command(c, seq, luts, encoder_args(_spec(c, fps), fps, True)[1], part, feeds), stop, tick)
            if gone := next((f for f in files_of(c.media.path, c.media.lenses) if not f.is_file()), None):  # to ffmpeg that is no error: it holds the last picture it had
                raise JobError("said", f"Can't find {gone.name}. Connect its drive, then try again.")
            os.replace(part, c.path)
            made.append(c.path)
            tick(c.frames)
        except BaseException as exc:
            if not isinstance(exc, RenderCancelled):
                failed.append(exc)
            raise
        finally:
            part.unlink(missing_ok=True)

    if not todo:
        return notes
    folder = todo[0].path.parent
    fresh = not folder.exists()
    folder.mkdir(parents=True, exist_ok=True)
    for p in folder.glob(".*.part.*"):  # half a file from a run that was cut off (one job at a time makes these)
        p.unlink(missing_ok=True)
    try:
        with ThreadPoolExecutor(AT_ONCE) as pool:
            jobs = [pool.submit(one, c) for c in todo]
        if failed:
            raise failed[0]
        for j in jobs:
            j.result()
    except BaseException:
        for p in made:
            p.unlink(missing_ok=True)
        if fresh:
            try:
                folder.rmdir()
            except OSError:  # something else is in it by now
                pass
        raise
    if soft:
        notes.append(f"This Mac's video encoder couldn't make the {called}, so they were made in software (slower).")
    say(1.0, "Done")
    return notes


def older(clips: Sequence[GradedClip], folder: Path) -> tuple[int, int]:
    """(how many files, their bytes) in `folder` that this export doesn't use: an earlier one may, so they are left."""
    used = {c.path.name for c in clips}
    try:
        rest = [p for p in folder.iterdir() if p.suffix in (".mov", ".png") and not p.name.startswith(".") and p.name not in used]
        return len(rest), sum(p.stat().st_size for p in rest)
    except OSError:
        return 0, 0
