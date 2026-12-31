"""A sequence rendered straight to an MP4 (or a ProRes .mov) with ffmpeg, from the original files: no Premiere needed.

What the XML tells Premiere is what is drawn here, item by item from the same `ExportSequence`:
- each picture item from its file at its in-point (held frames from their still), at the sequence's rate;
- its Scale (% of the source's own pixels) and Position (offset of its centre, in sequence px), keyed
  per frame the way Premiere draws them (straight between keys): `scale` with per-frame sizes, then a
  `crop` of the frame size whose corner follows the position (clips_framing's window);
- the camera's colour: its log / HDR conversion, its match and the set's look, as the one table the app's
  preview draws with too (boothsync.grade), over a 10-bit picture where log footage is stretched out;
- picture fades (Opacity keys) as fades from black;
- Motion's lights (the flash into a drop, a flash or strobe on it, the colour split), over the finished picture;
- the watermark, last, on every frame with a picture (export/watermark.py);
- the sound: the sequence's own mix (export/mixdown.py), with the loudness trim when one is set.

The picture is drawn in chunks of a few items (one ffmpeg each: a two-hour set never opens hundreds of
4K decoders at once), all sent to one encoder (export/encode.py), then muxed with the sound. A chunk whose colour is
tables only has it put on by the graphics chip, on the way there (export/color_chip.py). VideoToolbox
encodes (H.264 in 8 bits, HEVC and ProRes in 10); when it can't, the picture is made again in software. The
render can be stopped between and inside chunks; nothing half-made is left behind.
"""
from __future__ import annotations

import contextlib
import errno
import logging
import math
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from collections import deque
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from fractions import Fraction
from functools import cache
from pathlib import Path

import numpy as np

from boothsync.areas import in_all
from boothsync.export import color_chip
from boothsync.export.bitrate import over_target, read_settled
from boothsync.export.encode import EncoderFailed, OneEncoder, RecordingLost, RenderCancelled, RenderFailed, ThroughFailed, LOST
from boothsync.export.lufs import PEAK_CEILING_DB
from boothsync.export.mixdown import CELL_S, MixCancelled, db, file_peaks, held_down, seq_fps, write_dipped, write_mix
from boothsync.export.recipe import Spec, auto_mbps, encoder_args, sound_args
from boothsync.export.watermark import MarkDraw, mark_graph, scaled
from boothsync.export.timeline import ClipItem, ExportSequence, Light, Media, Param, view_at
from boothsync.grade import Look, camera_look, file_of, look_filters
from boothsync.jobs.failure import JobError, classify
from boothsync.jobs.queue import JobCancelled
from boothsync.media import hdr as hlg
from boothsync.media.as_filmed import SAY_709, as_whole, read_as
from boothsync.media.cut_off import has_picture_at, sound_stops
from boothsync.media.expr import num, piecewise
from boothsync.media.ffmpeg import AS_JPEG, TEXT, FFmpegError, chip_args, lut_filter, one_shot, run_ffprobe
from boothsync.media.sphere import view_filter, files_of
from boothsync.media.working import white_of
from boothsync.paths import app_dir
from boothsync.aim import item_way
from boothsync.export.rate import export_fps
from boothsync.media.turning import Feeds, TurnFailed

log = logging.getLogger(__name__)

CHUNK_ITEMS = 6
NEAR_END_S = 0.25


@dataclass
class RenderResult:
    path: Path
    encoder: str
    seconds: float
    frames: int
    notes: list[str] = field(default_factory=list)


def rate_str(seq: ExportSequence) -> str:
    return f"{seq.rate.timebase * 1000}/1001" if seq.rate.ntsc else str(seq.rate.timebase)


# -- per-item geometry ----------------------------------------------------------


def _param(item: ClipItem, name: str) -> Param | None:
    return next((p for p in item.params if p.name == name), None)


def _points(item: ClipItem, p: Param | None, default, point: bool = False) -> list[tuple[int, object]]:
    """(item-local frame, value) of a parameter: its keys, else its one value."""
    if p is None:
        return [(0, default)]
    if not p.keys:
        return [(0, p.point if point else p.value)]
    return [(k.frame - item.start, k.point if point else k.value) for k in p.keys]


def value_at(points: list[tuple[int, float]], n: float) -> float:
    """The same straight-line reading in Python (tests, posters)."""
    fs = [f for f, _ in points]
    return float(np.interp(n, fs, [v for _, v in points]))


def geometry(item: ClipItem, media: Media, w: int, h: int, off: int = 0, k: float = 1.0,
             rate: str = "30") -> tuple[str, str]:
    """(scale, overlay): the item's picture sized by its Scale per frame (`scale` with per-frame sizes),
    then laid on a w x h black frame with its centre at the frame's centre plus its Position (`overlay`,
    which takes a picture of any size, frame by frame). The scaled size is worked out the same way in
    both, from the file's own size. `k`: the whole picture drawn k times its size (w x h is then the
    sequence's frame times k: a small poster or a frame to score). `rate`: the sequence's. The frame is read
    off the picture's own time: ffmpeg's `n` is 1 on the first frame in these two filters (0 in others), which
    drew every move a frame early."""
    now = f"round(t*{rate})"
    scale = _points(item, _param(item, "scale"), 100.0)
    pos = _points(item, _param(item, "position"), (0.0, 0.0), point=True)
    dx = piecewise([(f, (v or (0.0, 0.0))[0]) for f, v in pos], off, now)
    dy = piecewise([(f, (v or (0.0, 0.0))[1]) for f, v in pos], off, now)
    sw, sh = media.width or w, media.height or h
    if k != 1.0:
        sw, sh = num((media.width or w / k) * k), num((media.height or h / k) * k)
        dx, dy = f"{num(k)}*({dx})", f"{num(k)}*({dy})"
    s = piecewise(scale, off, now)
    width = f"2*trunc({sw}*({s})/200+0.5)"
    height = f"2*trunc({sh}*({s})/200+0.5)"
    keyed = len(scale) > 1
    sc = f"scale=w='{width}':h='{height}'" + (":eval=frame" if keyed else "") + ":flags=bicubic"
    ov = f"overlay=x='{w / 2}+({dx})-({width})/2':y='{h / 2}+({dy})-({height})/2':eval=frame:shortest=1"
    return sc, ov


def fades(item: ClipItem, rate: str) -> list[str]:
    """The item's Opacity over black, straight from key to key as Premiere and Resolve draw it, so the fade has the same
    curve everywhere and goes on as it was over a cut. The filters need the picture's frames in order from its first."""
    p = _param(item, "opacity")
    if p is None or not p.keys:
        return []
    pts = _points(item, p, 100.0)
    if min(v for _, v in pts) > 99.99:
        return []
    # ffmpeg's fade goes evenly with the picture's time: each frame is given the time at which it is as far as the keys say,
    # and then its own time back. Just short of the end, which is no change at all: after it the fade would be over for good
    level = piecewise([(f, 1 + min(0.99999, max(0.0, v / 100))) for f, v in pts], 0, "N")
    return ["settb=AVTB", f"setpts='({level})/TB'", "fade=t=in:st=1:d=1", f"setpts='N/({rate})/TB'"]


SPLIT_WIDTH = 0.011  # a full colour split pulls red and blue this share of the picture apart, each way
SPLIT_STEPS = 6


def light_filters(lights: list[Light], width: int, frames: int, pix: str = "yuv420p", hdr: bool = False) -> list[str]:
    """`lights` (frames counted from the picture's first; one may have begun before it) drawn over `frames` frames of
    `pix`. A flash is mixed with white frame by frame, already on its way down when it is weaker than full white: ffmpeg's
    own fade from white works in 8-bit RGB, which shifts the whole cut. `hdr`: normal white is less than the most there is."""
    out, white = [], []
    k8 = 1 if pix == "yuv420p" else 4
    for x in lights:
        a, b = max(0, x.frame), min(frames, x.frame + x.frames) - 1
        if b < a or x.amount <= 0:
            continue
        if x.kind == "split":
            for k in range(SPLIT_STEPS):
                f0 = max(0, x.frame + round(k * x.frames / SPLIT_STEPS))
                f1 = min(frames, x.frame + round((k + 1) * x.frames / SPLIT_STEPS)) - 1
                px = min(255, round(width / 2 * SPLIT_WIDTH * x.amount * (1 - k / SPLIT_STEPS) ** 2))  # chroma is half size
                if f1 >= f0 and px > 0:
                    out.append(f"chromashift=cbh={-px}:crh={px}:enable='between(n,{f0},{f1})'")
            continue
        whole = x.frames / min(1.0, x.amount)  # how long it would take from full white
        for n in range(a, b + 1):
            w = min(1.0, (x.frame + x.frames - n) / whole)
            y, c = (f"val*{1 - w:.5f}+{v * k8 * w:.3f}" for v in (16 + 219 * (hlg.WHITE if hdr else 1), 128))
            white.append(f"lutyuv=y='{y}':u='{c}':v='{c}':enable='eq(n,{n})'")
    return out + white


def is_still(media: Media) -> bool:
    return media.path.lower().endswith((".png", ".jpg", ".jpeg", ".tif", ".tiff"))


def drawn_on(look: Look | None, media: Media) -> Look | None:
    """The look as this file has it: on a held frame an area that follows the DJ stands still with them, and on a 360 view
    made in the frame's shape every area is where it is on the 16:9 one the screens show."""
    if look is None:
        return None
    if look.round and media.width and media.height:
        look = look.framed(media.width / media.height)
    return look.at(media.starts) if is_still(media) else look


def scaled_size(seq: ExportSequence, k: float = 1.0) -> tuple[int, int]:
    """The sequence's frame size times `k`, in even pixels."""
    if k == 1.0:
        return seq.width, seq.height
    return max(2, 2 * round(seq.width * k / 2)), max(2, 2 * round(seq.height * k / 2))


def item_input(item: ClipItem, media: Media, seq: ExportSequence, frames: int, off: int = 0) -> list[str]:
    """The ffmpeg input arguments for `frames` of the item from its frame `off`."""
    fps = seq_fps(seq.rate)
    if is_still(media):
        return ["-loop", "1", "-framerate", rate_str(seq), "-t", f"{frames / fps + 0.5:.6f}", "-i", media.path]
    start = (item.src_in + off) / fps
    return [*chip_args(media.path), "-ss", f"{start:.6f}", "-t", f"{frames / fps + 1.0:.6f}", "-i", media.path]


def turning_input(feeds: Feeds, item: ClipItem, media: Media, seq: ExportSequence, frames: int, size: tuple[int, int] | None = None, off: int = 0) -> tuple[list[str], str]:
    """The same for a 360 item whose view turns, or whose file has two pictures to put together, as `size` (the media's) pictures of it: (the arguments, what to say of them first)."""
    rate = rate_str(seq)
    filters = [*as_whole(media), f"fps={rate}:start_time=0", f"tpad=stop_mode=clone:stop={frames}", f"trim=end_frame={frames}", "setpts=PTS-STARTPTS"]
    return feeds.add(media.path, item_input(item, media, seq, frames, off)[:-2], filters, size or (media.width or 1920, media.height or 1080), rate, frames,
                     lambda n: view_at(item, item.src_in + off + n), media.lenses)


def needs_feed(item: ClipItem, media: Media) -> bool:
    """Whether ffmpeg can't make the item's picture from its file by itself."""
    return media.sphere and bool(item.turns or media.lenses)


@contextlib.contextmanager
def feeding() -> Iterator[Feeds]:
    """The pipes for one run of ffmpeg. What went wrong with a view is what is said, not what ffmpeg made of its end."""
    with Feeds() as feeds:
        try:
            yield feeds
        except (EncoderFailed, RenderCancelled):
            raise
        except RenderFailed:
            _of_feeds(feeds)
            raise
        _of_feeds(feeds)


def _of_feeds(feeds: Feeds) -> None:
    try:
        feeds.check()
    except TurnFailed as exc:
        raise (RecordingLost if any(x in str(exc).lower() for x in LOST) else RenderFailed)(str(exc)) from exc


def item_graph(item: ClipItem, media: Media, seq: ExportSequence, look: Look | None, frames: int, folder: Path,
               src: str, out: str, off: int = 0, k: float = 1.0, lights: list[Light] = (), pix: str = "yuv420p",
               frame: tuple[int, int] | None = None, within: tuple[int, int] | None = None, hdr: bool = False, turned: str | None = None) -> str:
    """Filtergraph lines from the item's decoded input `[src]` to `[out]`: `frames` frames of finished
    picture (from the item's frame `off` on), `k` times the sequence's frame size (geometry), in `pix`. `frame`: another size to
    lay that picture in the middle of (another shape: its sides cut off, or black beside it).
    `turned`: `[src]` is `turning_input`'s, whose view is made already; what it said to put first.
    `within`: a bigger frame still, black around that. `hdr`: with the light over white given back (media/hdr.py)."""
    look = drawn_on(look, media)
    fps = seq_fps(seq.rate)
    tag = out.strip("[]")
    # the seek leaves each frame its distance from the time asked for: counting from the first frame instead
    # would put footage of another frame rate up to a frame ahead of its sound
    pre = [f"fps={rate_str(seq)}:start_time=0", f"tpad=stop_mode=clone:stop={frames}",
           f"trim=end_frame={frames}", "setpts=PTS-STARTPTS"]
    if media.matrix is not None:
        pre.insert(0, read_as(media.matrix))
    pre = as_whole(media) + pre
    if turned is not None:
        pre = [*([turned] if turned else []), *([read_as(media.matrix)] if media.matrix is not None else []), "setpts=PTS-STARTPTS"]
    elif media.sphere:
        pre.append(view_filter(view_at(item, item.src_in + off), media.width or 1920, media.height or 1080))
    w, h = frame or scaled_size(seq, k)
    sc, ov = geometry(item, media, w, h, off, k, rate_str(seq))
    laid = ov
    moves = any(len(_points(item, _param(item, name), None)) > 1 for name in ("scale", "position"))

    def place(t: str, goes: bool) -> str:
        """An area's mask, where the picture is in the frame on every frame. `goes`: it has as many pictures as the cut."""
        n = frames if moves or goes else 1  # a picture that stands still needs its areas drawn once
        again = "" if goes else f"loop=loop=-1:size=1,settb=AVTB,setpts=N/({rate_str(seq)})/TB,"
        # made brightness (16 to 235) before it is sized: a change of format after that would hold it at its first size
        return (f"format=gray,scale=out_range=tv,format=yuv420p,{again}trim=end_frame={n},{sc}[{t}s];"
                f"color=c=black:s={w}x{h}:r={rate_str(seq)},trim=end_frame={n}[{t}b];[{t}b][{t}s]{laid}:format=yuv420,"
                f"extractplanes=y,lut=c0='clip((val-16)*255/219,0,255)',{in_all()}")

    if pix != "yuv420p":
        ov += f":format={pix}"
    elif look is not None and not look.plain:
        ov += ":format=yuv420p10"  # stretching a picture out of 8 bits leaves bands in a dark wall
    # how far it is into its cut, for a colour that changes over it
    ease = (f"(N+{item.start + off - look.over[0]})/{look.over[1] - look.over[0]}", frames) if look is not None and look.over is not None else None
    post = look_filters(look, folder, w, h, rate_str(seq), tag, ease=ease, picture=(media.width or w, media.height or h), place=place,
                        since=media.starts + (item.src_in + off) / fps, frames=frames)
    if hdr:
        white = white_of(look.profile or look.was, look.full_range) if look is not None else 1.0
        # 16 bits between the tables: the last one stretches the steps near white
        post = ["format=gbrp16le", *post, lut_filter(hlg.cube_file(folder, white)), hlg.IN_YUV, f"format={pix}", hlg.SAY]
    if off == 0:
        post += fades(item, rate_str(seq))
    post += [f"format={pix}", hlg.SAY if hdr else SAY_709, "setsar=1", *light_filters(list(lights), w, frames, pix, hdr)]
    if within is not None and within != (w, h):
        W, H = within
        post.append(f"pad=w={W}:h={H}:x={2 * ((W - w) // 4)}:y={2 * ((H - h) // 4)}:color=black")
    return (f"{src}{','.join(pre)},{sc}[{tag}s];"
            f"color=c=black:s={w}x{h}:r={rate_str(seq)},trim=end_frame={frames}[{tag}b];"
            f"[{tag}b][{tag}s]{ov},{','.join(post)}{out}")


# -- the timeline as pieces -----------------------------------------------------


@dataclass(frozen=True)
class _Piece:
    start: int
    end: int
    item: ClipItem | None  # None: black


def pieces(seq: ExportSequence) -> list[_Piece]:
    """V1 from frame 0 to the end: its items, and black wherever it is empty."""
    items = sorted(seq.video[0] if seq.video else [], key=lambda i: i.start)
    out: list[_Piece] = []
    at = 0
    for it in items:
        a, b = max(it.start, at), min(it.end, seq.duration)
        if a > at:
            out.append(_Piece(at, a, None))
        if b > a:
            # an item cut short at its head (overlap) starts later in its file
            shifted = it if a == it.start else it.model_copy(update={"start": a, "src_in": it.src_in + (a - it.start)})
            out.append(_Piece(a, b, shifted))
            at = b
    if at < seq.duration:
        out.append(_Piece(at, seq.duration, None))
    return out


def without_picture(seq: ExportSequence) -> int:
    """How many frames no camera has picture for: black, or a still held in its place."""
    media = {m.id: m for m in seq.media}
    return sum(p.end - p.start for p in pieces(seq)
               if p.item is None or p.item.media_id not in media or is_still(media[p.item.media_id]))


# -- encoders and running ffmpeg ------------------------------------------------


def _encoders() -> str:
    try:
        return one_shot(["ffmpeg", "-hide_banner", "-encoders"], **TEXT).stdout
    except OSError:
        return ""


@cache
def aac_args(kbps: int = 320) -> list[str]:
    """The sound of an MP4 or M4A: Apple's encoder where ffmpeg has it (the app's own does). ffmpeg's
    encoder misses loud hits now and then: the 42-minute #014 went from a -1.1 dB peak to +1.7 dB."""
    return ["-c:a", "aac_at" if " aac_at " in _encoders() else "aac", "-b:a", f"{kbps}k"]


SAVED_TRIES = 8  # a 45-minute set has settled in 4 or 5
SAVED_UNDER_DB = 0.5  # how far under the ceiling a moment that came out over it is aimed


# Seconds of work per second of the set (measured on a 43-minute set, M5), so a bar's parts are as long as they take
MIX_S, GOES_S, JOIN_S = 0.006, 0.057, 0.012  # mixing the sound, fitting its peaks (`Goes`), putting it beside the picture


class Goes:
    """How far along `fit_peaks` is. Each go is half writing the file and half listening to it. Nobody knows how
    many it takes: a fifth of the bar each up to the 4 a set usually needs, then half of what is left."""

    def __init__(self, seconds: float, say: Callable[[float], None]):
        self.seconds, self.say, self.n = max(seconds, 1e-6), say, 0

    def _at(self, part: float) -> None:
        k = self.n + part
        self.say(0.2 * k if k <= 4 else 1 - 0.2 * 0.5 ** (k - 4))

    def written(self, seconds: float) -> None:
        self._at(0.5 * min(1.0, seconds / self.seconds))

    def heard(self, seconds: float) -> None:
        self._at(0.5 + 0.5 * min(1.0, seconds / self.seconds))

    def went(self) -> None:
        self.n += 1
        self._at(0.0)


def fit_peaks(wav: Path, work: Path, encode: Callable[[Path], Path], cancel: Callable[[], bool] | None = None,
              goes: Goes | None = None, notes: list[str] | None = None) -> Path:
    """The sound `wav` (its own true peak at -1 dB or under) made into a compressed file by `encode`, whose true peak
    is at -1 dB or under too: an encoder's loudest hits come out up to about 1 dB over the ones it was given. Only those
    moments are held down, by as much as each needs, and the file is made again; the rest keeps its level. Answers the
    sound the last file was made from; one that never came under the ceiling is said in `notes`."""
    dips: dict[int, float] = {}
    top = 10 ** (PEAK_CEILING_DB / 20)
    trim = 0.0
    fits = wav
    for k in range(1, SAVED_TRIES + 1):
        if cancel is not None and cancel():
            raise RenderCancelled()
        peaks = file_peaks(encode(fits), goes.heard if goes is not None else None)
        if goes is not None:
            goes.went()
        if not (peaks > top).any():
            break
        if k == SAVED_TRIES:
            if notes is not None:
                notes.append(f"The loudest moments come out at {db(float(peaks.max())):.1f} dB, a little over the {PEAK_CEILING_DB:.0f} dB they are kept under.")
            break
        # the ones just under it too: the next go moves every peak a little
        near = np.flatnonzero(peaks > top * 10 ** (-SAVED_UNDER_DB / 40))
        if k >= SAVED_TRIES - 3:  # it won't settle: the whole sound comes down by what is left, again if that wasn't enough
            trim -= db(float(peaks.max())) - PEAK_CEILING_DB + SAVED_UNDER_DB
        else:
            was = held_down(dips, (near + 0.5) * CELL_S)
            dips |= {int(c): float(d + db(peaks[c]) - PEAK_CEILING_DB + SAVED_UNDER_DB) for c, d in zip(near, was)}
        fits = write_dipped(wav, work / f"fit-{k % 2}.wav", dips, trim, cancel)
    return fits


def run(cmd: list[str], cancel: Callable[[], bool] | None = None, on_frame: Callable[[int], None] | None = None,
        on_seconds: Callable[[float], None] | None = None) -> None:
    """ffmpeg with `-progress`: `on_frame(frames done)`, `on_seconds(seconds written)`; killed (RenderCancelled) when `cancel()` says so."""
    full = ["ffmpeg", "-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-progress", "pipe:1", "-nostats", *cmd]
    proc = subprocess.Popen(full, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **TEXT)
    tail: deque[str] = deque(maxlen=30)

    def drain() -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            tail.append(line.rstrip())

    t = threading.Thread(target=drain, daemon=True)
    t.start()
    stop = threading.Event()

    def watch() -> None:
        while not stop.wait(0.2):
            if cancel is not None and cancel():
                proc.kill()
                return

    w = threading.Thread(target=watch, daemon=True)
    w.start()
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            key, _, val = line.strip().partition("=")
            if key == "frame" and on_frame is not None:
                try:
                    on_frame(int(val))
                except ValueError:
                    pass
            elif key == "out_time_us" and on_seconds is not None:
                try:
                    on_seconds(max(0, int(val)) / 1e6)
                except ValueError:  # "N/A" before the first packet
                    pass
        rc = proc.wait()
    finally:
        stop.set()
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        t.join(timeout=2)
    if cancel is not None and cancel():
        raise RenderCancelled()
    if rc != 0:
        raise RenderFailed("\n".join(tail))


# -- the render -------------------------------------------------------------------


Looks = Callable[[ClipItem], Look | None]


def _chunk_cmd(seq: ExportSequence, chunk: list[_Piece], looks: Looks, media: dict[str, Media], folder: Path,
               script: Path, size: float = 1.0, pix: str = "yuv420p", frame: tuple[int, int] | None = None, mark: MarkDraw | None = None, box: tuple[int, int] | None = None,
               hdr: bool = False, feeds: Feeds | None = None) -> list[str]:
    """ffmpeg's arguments to draw `chunk`, up to its output; the filtergraph goes in `script`. `box`: the part of `frame` the
    picture has (box_for)."""
    w, h = frame or scaled_size(seq, size)
    box = box or (w, h)
    inputs: list[str] = []
    graph: list[str] = []
    labels: list[str] = []
    k = 0
    for j, p in enumerate(chunk):
        n = p.end - p.start
        if p.item is None or p.item.media_id not in media:
            graph.append(f"color=c=black:s={w}x{h}:r={rate_str(seq)},trim=end_frame={n},"
                         f"setpts=PTS-STARTPTS,format={pix},{hlg.SAY if hdr else SAY_709},setsar=1[p{j}]")
        else:
            m = media[p.item.media_id]
            turned = None
            if feeds is not None and needs_feed(p.item, m):
                more, turned = turning_input(feeds, p.item, m, seq, n)
                inputs += more
            else:
                inputs += item_input(p.item, m, seq, n)
            bare = f"[p{j}]" if mark is None else f"[b{j}]"
            graph.append(item_graph(p.item, m, seq, looks(p.item), n, folder, f"[{k}:v]", bare, k=size, pix=pix, frame=box, within=(w, h), hdr=hdr, turned=turned,
                                    lights=[x.model_copy(update={"frame": x.frame - p.start}) for x in seq.lights
                                            if x.frame < p.end and x.frame + x.frames > p.start]))
            k += 1
            if mark is not None:
                inputs += ["-i", mark.path]
                graph.append(mark_graph(mark, f"[{k}:v]", bare, f"[p{j}]", pix, rate_str(seq), n, fades(p.item, rate_str(seq)),
                                        lut_filter(hlg.cube_file(folder, 1.0)) if hdr else None))
                k += 1
        labels.append(f"[p{j}]")
    graph.append(f"{''.join(labels)}concat=n={len(chunk)}:v=1:a=0[out]")
    script.write_text(";\n".join(graph))
    total = sum(p.end - p.start for p in chunk)
    return [*inputs, "-/filter_complex", str(script), "-map", "[out]", "-frames:v", str(total), "-r", rate_str(seq)]


def _too_big(path: Path, target: float) -> list[str]:
    try:
        said = over_target(read_settled(path), target)
    except (OSError, ValueError) as exc:  # the video itself is fine
        log.warning("couldn't read the bitrate back: %s", exc)
        return []
    return [said] if said else []


def frames_missing(path: Path, wanted: int) -> list[str]:
    """What to say when the saved video's own index counts other than the `wanted` frames. The index is read, not the
    whole file. Said beside the video, not refused: it may still be fine to use. An index without a count says nothing."""
    try:
        got = next((int(s.get("nb_frames") or 0) for s in run_ffprobe(path)["streams"] if s.get("codec_type") == "video"), 0)
    except (FFmpegError, OSError, KeyError, ValueError):
        return []
    if got <= 0 or got == wanted:
        return []
    n = abs(got - wanted)
    log.warning("the saved video has %d frames, the edit %d", got, wanted)
    return [f"The video is {n} frame{'' if n == 1 else 's'} {'shorter' if got < wanted else 'longer'} than your edit. Watch it through before you use it, or save it again."]


def _all_there(seq: ExportSequence, parts: list[_Piece]) -> None:
    """Every file the video shows or plays is there. One gone would be found halfway through, and a lost sound is
    silence to the mix."""
    used = {p.item.media_id for p in parts if p.item is not None}
    used |= {i.media_id for track in seq.audio for i in track if i.enabled}
    gone = [f.name for m in seq.media if m.id in used for f in files_of(m.path, m.lenses) if not f.is_file()]
    if len(gone) == 1:
        raise JobError("said", f"Can't find {gone[0]}. Connect its drive, then save again.")
    if gone:
        raise JobError("said", f"Can't find {gone[0]} and {len(gone) - 1} more. Connect their drive, then save again.")


def cut_short(seq: ExportSequence, parts: list[_Piece]) -> list[str]:
    """A camera's file that is there but stops before the last picture the video takes from it (a copy that was
    interrupted): its index is whole, so ffmpeg holds the last picture it found and says all is well. Said beside the
    saved video, not refused: Import has warned about such a file already, and the part that is there can be used."""
    fps = seq_fps(seq.rate)
    until: dict[str, float] = {}
    for p in parts:
        if p.item is not None:
            m = p.item.media_id
            until[m] = max(until.get(m, 0.0), (p.item.src_in + p.end - p.start) / fps)
    out = []
    for m in seq.media:
        if m.id not in until or is_still(m):
            continue
        # the file's own last moment is let go: a cut may ask for a frame or two more than it has
        t = min(until[m.id], m.duration / fps) - NEAR_END_S
        if t > 0 and (short := next((f for f in files_of(m.path, m.lenses) if not has_picture_at(f, t)), None)):
            out.append(f"{short.name} stops partway, so the picture stands still or is black from there. "
                       "Copy it from the card again, then save again.")
    return out


SOUND_STOPS = "stops partway, so its sound is silent from there. Copy it from the card again, then save again."


def sound_cut_short(seq: ExportSequence) -> list[str]:
    """What to say about files whose sound stops before the last moment the sequence plays of it, though they say it goes
    on: to the mix the rest is silence."""
    fps = seq_fps(seq.rate)
    until: dict[str, float] = {}
    for i in (i for track in seq.audio for i in track if i.enabled):
        until[i.media_id] = max(until.get(i.media_id, 0.0), (i.src_in + i.end - i.start) / fps)
    return [f"{Path(m.path).name} {SOUND_STOPS}" for m in seq.media
            if m.id in until and m.audio_channels > 0 and sound_stops(Path(m.path), min(until[m.id], m.duration / fps))]


def _reads(image: str) -> bool:
    return one_shot(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-i", image, "-frames:v", "1", "-f", "null", "-"]).returncode == 0


def _told(exc: BaseException, dest: Path) -> None:
    """Raises what went wrong at the place it saves to in words, when that is why; else nothing."""
    if isinstance(exc, Exception) and not isinstance(exc, (RenderCancelled, MixCancelled)) and not dest.parent.is_dir():
        raise JobError("said", "The folder it saves to is gone. Connect its drive, then save again.") from exc
    if isinstance(exc, RuntimeError) and type(exc).__name__ == "LibsndfileError" and shutil.disk_usage(dest.parent).free < 64e6:
        raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC)) from exc  # it says only "System error."


def work_places(where: Path) -> list[Path]:
    """Where what is made on the way to a file in `where` can be: BoothSync's own folder, a hidden one in `where`, and
    `where` itself (before the other two were used)."""
    return [app_dir() / "saving", where / ".boothsync-saving", where]


_placing = threading.Lock()  # one save doesn't tidy the hidden folder away as another is about to work in it


def _work_folder(dest: Path, prefix: str) -> Path:
    """A new folder for the gigabytes made on the way to `dest`: out of the folder the user looks in, which may be one
    that is sent to iCloud or Dropbox as it fills. Always on `dest`'s own disk, so the finished file is moved there in
    one step and never half there: BoothSync's own folder when that is on it, else a hidden one beside `dest`."""
    ours, hidden, _ = work_places(dest.parent)
    with _placing:
        try:
            # made first whichever is used: it says now, not after an hour, that nothing can be saved there
            hidden.mkdir(exist_ok=True)
            try:
                ours.mkdir(parents=True, exist_ok=True)
                if os.stat(ours).st_dev == os.stat(hidden).st_dev:
                    made = Path(tempfile.mkdtemp(prefix=prefix, dir=str(ours)))
                    _drop_if_empty(hidden)
                    return made
            except OSError:
                log.warning("can't work in %s, so it is done beside the file", ours, exc_info=True)
            return Path(tempfile.mkdtemp(prefix=prefix, dir=str(hidden)))
        except OSError as exc:
            _told(exc, dest)
            raise


def _drop_if_empty(folder: Path) -> None:
    with contextlib.suppress(OSError):  # another save is in it, or it isn't there
        folder.rmdir()


def _clear_work(work: Path, dest: Path) -> None:
    shutil.rmtree(work, ignore_errors=True)
    with _placing:
        _drop_if_empty(work_places(dest.parent)[1])


SOUND_WORK = "boothsync-sound-"  # …and the program's number: a folder left by one that was cut off is cleared next time


def clear_sound_folders(where: Path) -> None:
    """Remove the working folders (up to 3 GB) that saving a sound in `where` left when BoothSync was cut off."""
    for p in [p for place in work_places(where) for p in place.glob(f"{SOUND_WORK}*")]:
        pid = p.name.removeprefix(SOUND_WORK).split("-")[0]
        try:
            if p.is_symlink() or not p.is_dir() or time.time() - p.stat().st_mtime < (3600 if pid.isdigit() else 86400):
                continue
            if pid.isdigit() and int(pid) != os.getpid():
                try:
                    os.kill(int(pid), 0)
                    continue  # another BoothSync is at it
                except ProcessLookupError:
                    pass
            shutil.rmtree(p, ignore_errors=True)
        except OSError:
            log.warning("could not clear %s", p, exc_info=True)


def sound_bytes(seconds: float) -> int:
    """What saving the sound on its own takes at its fullest: the mix (32-bit float), the two its peaks are fitted in, and the file."""
    return round(4 * 48000 * 2 * 4 * seconds)


def scale_for(seq: ExportSequence, spec: Spec) -> float:
    """What the sequence's picture is multiplied by to fill the export's frame, or to be whole in it."""
    return (min if spec.fit else max)(spec.w / seq.width, spec.h / seq.height)


def box_for(seq: ExportSequence, spec: Spec, frame: tuple[int, int]) -> tuple[int, int]:
    """The part of `frame` the picture has: all of it, unless it is whole with black around it."""
    if not spec.fit:
        return frame
    k = min(frame[0] / seq.width, frame[1] / seq.height)
    return min(frame[0], 2 * math.ceil(seq.width * k / 2 - 1e-6)), min(frame[1], 2 * math.ceil(seq.height * k / 2 - 1e-6))


def room_bytes(spec: Spec, seconds: float) -> int:
    """What saving takes on the disk at its fullest: the picture on its own and the whole beside it, and the mix (32-bit
    float), with the two an AAC's peaks are fitted in."""
    mixes = {"none": 0, "aac": 3}.get(spec.sound, 1)
    return round(2 * spec.bytes(seconds) + mixes * 48000 * 2 * 4 * seconds)


def land(made: Path, dest: Path, over: bool) -> Path:
    """`made` moved to `dest`, or, unless it may go `over` what is there, to its first free name: something can have
    taken the name while it was made."""
    if over:
        os.replace(made, dest)
        return dest
    n = 1
    while True:
        to = dest if n == 1 else dest.with_name(f"{dest.stem} ({n}){dest.suffix}")
        try:
            os.link(made, to)  # fails where a file is, unlike a move
        except FileExistsError:
            n += 1
            continue
        except OSError:  # a disk without links (exFAT)
            if os.path.lexists(to):
                n += 1
                continue
            os.replace(made, to)
            return to
        made.unlink()
        return to


BUSY_S = (3.0, 8.0)  # the encoder is tried again after these: another program may have it


def render_mp4(seq: ExportSequence, dest: Path, looks: Looks, spec: Spec | None = None, *, trim_db: float = 0.0,
               cancel: Callable[[], bool] | None = None, progress: Callable[[float, str], None] | None = None,
               lut_folder: Path | None = None, software: bool = False, picture_s: float = 1.0, tag: str = "", over: bool = True) -> RenderResult:
    """Render `seq` to `dest` (whose suffix is `spec.suffix`) as `spec` says; None: H.264 at the sequence's size.
    `looks(item)`: the item's colour. Writes `dest` only when whole. `picture_s`: how long a second of picture is
    expected to take, for the bar's shares. `tag`: in its working folder's name, to know whose it was.
    `over`: a file that is at `dest` by the end is replaced, else this one takes the next free name."""
    spec = spec or Spec(seq.width, seq.height, mbps=auto_mbps("h264", seq.width, seq.height, seq_fps(seq.rate)))
    began = time.monotonic()
    media = {m.id: m for m in seq.media}
    parts = pieces(seq)
    if seq.duration < 1:
        raise JobError("said", "There's nothing to save: it has no length.")
    _all_there(seq, parts)
    if spec.mark is not None and not _reads(spec.mark.path):
        raise JobError("said", "Can't read your watermark's image. Add it again, then save.")
    chunks = [parts[i: i + CHUNK_ITEMS] for i in range(0, len(parts), CHUNK_ITEMS)]
    total = max(1, seq.duration)
    work = _work_folder(dest, f"boothsync-render-{tag}")
    folder = lut_folder or work
    notes: list[str] = []
    say = progress or (lambda f, m: None)
    length = seq.duration / seq_fps(seq.rate)
    # the sound is made while the picture is drawn, on cores that has no use for: the bar goes by the picture, and by
    # the sound only when that takes longer
    sound_s = MIX_S + GOES_S
    drawing_s = max(picture_s, sound_s)
    mix_at, join_at = min(picture_s, drawing_s) / (drawing_s + JOIN_S), drawing_s / (drawing_s + JOIN_S)
    stop = threading.Event()
    pool = ThreadPoolExecutor(1, "boothsync-sound")
    heard: Future[Path] | None = None
    drawn_all = False
    fps, frame, size = seq_fps(seq.rate), (spec.w, spec.h), scale_for(seq, spec)
    name, enc = encoder_args(spec, fps, software)
    pix, suffix = spec.pix, spec.suffix
    part = work / f"whole{suffix}"
    try:
        picture = work / f"picture{suffix}"
        num = seq.rate.timebase * 1000 if seq.rate.ntsc else seq.rate.timebase

        def feed(one: OneEncoder, *cmd) -> None:
            try:
                one.feed(*cmd)
            except RenderFailed as exc:
                _all_there(seq, parts)
                if isinstance(exc, RecordingLost):
                    raise JobError("said", "A recording stopped being readable partway. Check its drive, then save again.") from exc
                raise
            _all_there(seq, parts)  # a file that went away is no error to ffmpeg: it holds the last frame it had

        box = box_for(seq, spec, frame)
        on_chip = color_chip.usable() and not software and not spec.hdr
        mark: Path | None = None  # the watermark as the chip lays it over

        def drawing(i: int, chunk: list[_Piece], feeds: Feeds) -> tuple:
            """What draws a chunk (OneEncoder.feed)."""
            nonlocal mark
            script = work / f"part-{i:04d}.filter"
            runs = color_chip.tables(chunk, looks, seq, folder, spec.mark is not None) if on_chip else None
            if runs is None:
                return (_chunk_cmd(seq, chunk, looks, media, folder, script, size, pix, frame, spec.mark, box, spec.hdr, feeds),)
            if mark is None and spec.mark is not None:
                mark = color_chip.draw_mark(spec.mark, *frame, pix, work)
            raw = color_chip.DRAWN_IN[pix]
            return (_chunk_cmd(seq, chunk, lambda _: None, media, folder, script, size, raw, frame, None, box, feeds=feeds),
                    color_chip.command(runs, *frame, pix, box, mark), raw)

        def sound() -> Path:
            """The file with the sound that goes beside the picture: an AAC already made, or the mix."""
            def halt() -> bool:
                return stop.is_set() or (cancel is not None and cancel())

            def at(f: float, what: str) -> None:
                if halt():  # listening back to a long set has no other way to stop
                    raise MixCancelled()
                if drawn_all:
                    say(max(mix_at, join_at * f), what)

            _all_there(seq, parts)
            wav = write_mix(seq, work / "mix.wav", trim_db, cancel=halt, progress=lambda f: at(MIX_S / sound_s * f, "Mixing the sound"))
            _all_there(seq, parts)  # (the mix has silence for one that is gone)
            goes = Goes(length, lambda f: at((MIX_S + GOES_S * f) / sound_s, "Mixing the sound"))

            made = work / "sound.m4a"

            def save(src: Path) -> Path:
                run(["-i", str(src), "-map", "0:a:0", *sound_args(spec), str(made)], halt, on_seconds=goes.written)
                return made

            if spec.sound != "aac":
                return wav
            fit_peaks(wav, work, save, halt, goes, notes)
            return made  # the last one made is the one that fits

        def no_sound() -> bool:
            return heard is not None and heard.done() and heard.exception() is not None

        begun = 0  # frames of the picture an encoder has taken so far
        words = "Rendering the picture"

        def drew(n: int) -> None:
            nonlocal begun
            begun = max(begun, n)
            say(mix_at * min(1.0, n / total), words)

        def draw(enc: list[str]) -> None:
            nonlocal words
            if begun:
                words = "Starting the picture again"
                say(0.0, words)
            one = OneEncoder(picture, *frame, rate_str(seq), num, pix, enc, lambda: no_sound() or (cancel is not None and cancel()),
                             drew, spec.hdr)
            try:
                for i, chunk in enumerate(chunks):
                    with feeding() as feeds:
                        feed(one, *drawing(i, chunk, feeds))
                one.finish()
            finally:
                one.stop()

        def drawn(enc: list[str]) -> None:
            nonlocal on_chip
            try:
                draw(enc)
            except ThroughFailed as exc:  # the encoder has part of a piece: only from the start is every frame right
                log.warning("the graphics chip gave up, starting again without it: %s", exc)
                color_chip.give_up()
                on_chip = False
                draw(enc)

        def encoded() -> None:
            """The app's own ffmpeg has only the Mac's encoder, which can be busy for a moment."""
            for wait in BUSY_S if f" {encoder_args(spec, fps, True)[0]} " not in _encoders() else ():
                try:
                    return drawn(enc)
                except EncoderFailed as exc:
                    if software or begun or not dest.parent.is_dir() or classify(exc) not in ("ffmpeg_failed", None):
                        raise  # (one that had begun isn't busy)
                    log.warning("the video encoder didn't start, trying again in %s s: %s", wait, exc)
                until = time.monotonic() + wait
                while time.monotonic() < until:
                    if cancel is not None and cancel():
                        raise RenderCancelled()
                    time.sleep(0.1)
            drawn(enc)

        if spec.sound != "none":
            heard = pool.submit(sound)
        try:
            try:
                encoded()
            except EncoderFailed as exc:
                if software or not dest.parent.is_dir() or classify(exc) not in ("ffmpeg_failed", None):  # nothing an encoder would do
                    raise
                if f" {encoder_args(spec, fps, True)[0]} " not in _encoders():  # the app's own ffmpeg has none
                    raise JobError("said", "This Mac's video encoder couldn't start. Quit other apps that save video, then try again. If it still can't, restart the Mac.") from exc
                log.warning("hardware encode failed, using software: %s", exc)
                notes.append("This Mac's video encoder couldn't make it, so it was made in software (slower).")
                software = True
                name, enc = encoder_args(spec, fps, True)
                drawn(enc)
        except RenderCancelled:
            if heard is not None and no_sound() and not isinstance(heard.exception(), (RenderCancelled, MixCancelled)):
                heard.result()  # what stopped the picture
            raise
        drawn_all = True
        notes += cut_short(seq, parts)
        if spec.sound != "none":
            notes += sound_cut_short(seq)
        wav = heard.result() if heard is not None else None
        say(join_at, "Saving the file")
        run(["-i", str(picture), *(["-i", str(wav), "-map", "0:v:0", "-map", "1:a:0"] if wav else ["-map", "0:v:0"]),
             "-c:v", "copy", *(["-c:a", "copy"] if spec.sound == "aac" else sound_args(spec)), "-movflags", "+faststart", str(part)],
            cancel, on_seconds=lambda t: say(join_at + (0.99 - join_at) * min(1.0, t / max(length, 1e-6)), "Saving the file"))
        if spec.codec != "prores" and not software:  # software goes by how it looks, not by a rate
            notes += _too_big(part, spec.mbps)
        notes += frames_missing(part, seq.duration)
        dest = land(part, dest, over)
    except BaseException as exc:
        _told(exc, dest)
        raise
    finally:
        stop.set()
        pool.shutdown(wait=True)
        _clear_work(work, dest)
    with contextlib.suppress(JobCancelled):  # too late to cancel: it is there
        say(1.0, "Done")
    return RenderResult(dest, name, round(time.monotonic() - began, 2), seq.duration, notes)


@dataclass(frozen=True)
class Tags:
    """What a sound file says about itself. `chapters`: (start, end, title) in seconds."""

    title: str = ""
    artist: str = ""
    chapters: tuple[tuple[float, float, str], ...] = ()


def ffmetadata(tags: Tags, chapters: bool = True) -> str:
    def esc(s: str) -> str:
        return re.sub(r"([=;#\\])", r"\\\1", " ".join(s.split()))

    out = [";FFMETADATA1"]
    out += [f"{k}={esc(v)}" for k, v in (("title", tags.title), ("artist", tags.artist)) if v.strip()]
    for a, b, title in tags.chapters if chapters else ():
        out += ["[CHAPTER]", "TIMEBASE=1/1000", f"START={round(a * 1000)}", f"END={round(b * 1000)}", f"title={esc(title)}"]
    return "\n".join(out) + "\n"


MP3_KBPS = {"standard": 192, "high": 320}


def write_mp3(wav: Path, out: Path, kbps: int, cancel: Callable[[], bool] | None = None,
              progress: Callable[[float], None] | None = None) -> Path:
    """`wav` as an MP3 at a constant rate, by the LAME inside libsndfile: the ffmpeg the app ships has no MP3
    encoder of its own."""
    import soundfile as sf

    with sf.SoundFile(str(wav)) as src:
        # libsndfile takes the rate as a place between LAME's 320 (0) and 32 (1) kbit/s
        with sf.SoundFile(str(out), "w", samplerate=src.samplerate, channels=src.channels, format="MP3",
                          subtype="MPEG_LAYER_III", bitrate_mode="CONSTANT", compression_level=(320 - kbps) / (320 - 32)) as dst:
            done = 0
            for block in src.blocks(blocksize=1 << 16, dtype="float32", always_2d=True):
                if cancel is not None and cancel():
                    raise RenderCancelled()
                dst.write(block)
                done += len(block)
                if progress is not None:
                    progress(done / max(1, src.frames))
    return out


def save_sound(seq: ExportSequence, dest: Path, cancel: Callable[[], bool] | None = None,
               progress: Callable[[float, str], None] | None = None, tags: Tags | None = None,
               quality: str = "high", notes: list[str] | None = None) -> Path:
    """The sequence's mix on its own, as the MP4 has it: a 24-bit .wav, an .m4a at 320 kbit/s, or an .mp3 at
    MP3_KBPS[quality] (by `dest`), with `tags` in it (a .wav has no place for the chapters). Writes `dest` only
    when whole. What there is to say about it goes in `notes`."""
    say = progress or (lambda f, m: None)
    notes = [] if notes is None else notes
    _all_there(seq, [])
    clear_sound_folders(dest.parent)
    work = _work_folder(dest, f"{SOUND_WORK}{os.getpid()}-")
    try:
        length = seq.duration / seq_fps(seq.rate)
        mixed = 0.7 if dest.suffix == ".wav" else MIX_S / (MIX_S + GOES_S)  # a .wav is saved in one go
        wav = write_mix(seq, work / "mix.wav", 0.0, cancel=cancel, progress=lambda f: say(mixed * f, "Mixing the sound"))
        _all_there(seq, [])  # (the mix has silence for one that is gone)
        say(mixed, "Saving the file")
        how = {
            ".wav": ["-c:a", "pcm_s24le", "-rf64", "auto", "-ar", "48000"],
            ".m4a": [*aac_args(), "-movflags", "+faststart", "-ar", "48000"],
            ".mp3": ["-c:a", "copy", "-id3v2_version", "3"],
        }[dest.suffix]
        about = work / "tags.txt"
        about.write_text(ffmetadata(tags or Tags(), chapters=dest.suffix != ".wav"), encoding="utf-8")
        made = work / f"sound{dest.suffix}"
        goes = Goes(length, lambda f: say(mixed + (0.99 - mixed) * f, "Saving the file"))

        def save(source: Path) -> Path:
            if dest.suffix == ".mp3":
                source = write_mp3(source, work / "plain.mp3", MP3_KBPS[quality], cancel, lambda f: goes.written(f * length))
            run(["-i", str(source), "-f", "ffmetadata", "-i", str(about), "-map", "0:a:0", "-map_metadata", "1", "-map_chapters", "1",
                 *how, str(made)], cancel, on_seconds=goes.written if dest.suffix == ".m4a" else None)
            return made

        if dest.suffix == ".wav":
            save(wav)
        else:
            fit_peaks(wav, work, save, cancel, goes, notes)
        notes += sound_cut_short(seq)
        os.replace(made, dest)
    except Exception as exc:
        _told(exc, dest)
        raise
    finally:
        _clear_work(work, dest)
    say(1.0, "Done")
    return dest


# -- one frame (posters) ----------------------------------------------------------


def item_at(seq: ExportSequence, frame: int) -> ClipItem | None:
    return next((i for i in (seq.video[0] if seq.video else []) if i.start <= frame < i.end), None)


def frame_command(seq: ExportSequence, frame: int, looks: Looks, folder: Path, out: Path,
                  width: int | None = None, spec: Spec | None = None, feeds: Feeds | None = None) -> list[str] | None:
    """ffmpeg arguments writing sequence frame `frame` as an image to `out` (drawn `width` px wide:
    composed at that size, not drawn full size and shrunk), as the export `spec` has it; None where V1 is empty."""
    item = item_at(seq, frame)
    media = {m.id: m for m in seq.media}
    if item is None or item.media_id not in media:
        return None
    m = media[item.media_id]
    off = frame - item.start
    full = spec or Spec(seq.width, seq.height)
    small = width / full.w if width and width < full.w else 1.0
    size = (2 * round(full.w * small / 2), 2 * round(full.h * small / 2))
    mark = scaled(full.mark, small) if full.mark is not None else None
    args, turned = item_input(item, m, seq, 1, 0 if is_still(m) else off), None
    if m.lenses is not None and feeds is not None:
        args, turned = turning_input(feeds, item, m, seq, 1, off=off)
    graph = item_graph(item, m, seq, looks(item), 1, folder, "[0:v]", "[out]" if mark is None else "[bare]", off, scale_for(seq, full) * small, frame=box_for(seq, full, size), within=size, turned=turned)
    if mark is not None:
        graph += ";" + mark_graph(mark, "[1:v]", "[bare]", "[out]", "yuv420p", rate_str(seq), 1, [])
    if out.suffix == ".jpg":
        graph = f"{graph[:-len('[out]')]},{AS_JPEG}[out]"
    if mark is not None:
        args += ["-i", mark.path]
    return [*args, "-filter_complex", graph, "-map", "[out]", "-frames:v", "1", "-q:v", "2", str(out)]


def fraction(rate: str) -> Fraction:
    return Fraction(rate)


def project_looks(project, project_dir: Path) -> Looks:
    """Each item's look in a project: its recording's log / HDR conversion, the item's own colour match, the grades
    of its camera, section and cut, and the look over them."""
    recs = {r.id: (c.id, r) for c in project.cameras for r in c.recordings}
    made: dict[tuple[str, str], Look] = {}

    def look(item: ClipItem) -> Look | None:
        if item.rec_id is None:
            return None
        k = (item.rec_id, item.colour.model_dump_json() if item.colour is not None else "")
        if k not in made:
            made[k] = (camera_look(project, project_dir, *recs[item.rec_id], more=item.colour) if item.rec_id in recs
                       else Look(mood=project.colour_look, file=file_of(project, project_dir, project.colour_look)))
        got = made[k]
        if got.way is not None and item.view is not None:  # in the cut's own view of a 360 camera
            way = item_way(got.way, recs[item.rec_id][1], item, export_fps(project).value)
            got = replace(got, way=way, end=got.end and replace(got.end, way=way))
        got = replace(got, round=item.view is not None)
        got = replace(got, lumetri=item.lumetri, end=got.end and replace(got.end, lumetri=item.lumetri))
        return None if got.plain else got

    return look
