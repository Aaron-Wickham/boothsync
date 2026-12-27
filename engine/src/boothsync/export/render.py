"""A sequence rendered straight to an MP4 with ffmpeg, from the original files: no Premiere needed.

What the XML tells Premiere is what is drawn here, item by item from the same `ExportSequence`:
- each picture item from its file at its in-point (held frames from their still), at the sequence's rate;
- its Scale (% of the source's own pixels) and Position (offset of its centre, in sequence px), keyed
  per frame the way Premiere draws them (straight between keys): `scale` with per-frame sizes, then a
  `crop` of the frame size whose corner follows the position (clips_framing's window);
- the camera's colour: its log / HDR LUT (media/color.lut_for, as the proxies have it), then its colour
  match (colour_match.apply, the same sum the Compare view draws), then the set's look (boothsync.looks):
  one LUT file for all of them together, over a 10-bit picture where log footage is stretched out;
- picture fades (Opacity keys) as fades from black;
- Motion's lights (the flash into a drop, a flash or strobe on it, the colour split), over the finished picture;
- the sound: the sequence's own mix (export/mixdown.py), with the loudness trim when one is set.

The picture is made in chunks of a few items (one ffmpeg each: a two-hour set never opens hundreds of
4K decoders at once), joined without re-encoding, then muxed with the sound. VideoToolbox encodes
(H.264 or HEVC); when it can't, the same chunk is made again in software (libx264 / libx265). The
render can be stopped between and inside chunks; nothing half-made is left behind.
"""
from __future__ import annotations

import hashlib
import logging
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from fractions import Fraction
from functools import cache
from pathlib import Path

import numpy as np

from boothsync.export.lufs import PEAK_CEILING_DB
from boothsync.export.mixdown import CELL_S, db, file_peaks, held_down, seq_fps, write_dipped, write_mix
from boothsync.export.timeline import ClipItem, ExportSequence, Light, Lumetri, Media, Param
from boothsync.jobs.failure import JobError, classify
from boothsync.media.as_filmed import SAY_709, as_whole, read_as
from boothsync.looks import apply_look, is_plain
from boothsync.project.models import ColourLook

log = logging.getLogger(__name__)

CHUNK_ITEMS = 6
LUT_SIZE = 1024
MATCH_VERSION = 2  # raised when the match or look maths changes: the files made from it are kept between exports


class RenderCancelled(Exception):
    """The render was asked to stop; nothing is left behind."""


class RenderFailed(Exception):
    pass


@dataclass(frozen=True)
class Look:
    """How an item's picture is coloured: the camera's log / HDR LUT (3D), its colour match, and the look
    over the whole set."""

    lut: Path | None = None
    lumetri: Lumetri | None = None
    mood: ColourLook | None = None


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


def _num(v: float) -> str:
    return f"{v:.6f}".rstrip("0").rstrip(".") if "." in f"{v:.6f}" else f"{v}"


def piecewise(points: list[tuple[int, float]], off: int = 0, frame: str = "n") -> str:
    """An ffmpeg expression of the frame number `frame` (plus `off`): straight between the points, held
    before the first and after the last."""
    var = f"({frame}+{off})" if off else frame
    if len(points) == 1:
        return _num(points[0][1])
    # (from which frame, what to draw): halved again and again, so hundreds of keys nest a few ifs deep
    # (ffmpeg gives up on an expression nested about a hundred deep: a long shake, a pulse on every beat)
    lines = [(f0, f"{_num(v0)}+({_num(v1 - v0)})*({var}-{f0})/{f1 - f0}")
             for (f0, v0), (f1, v1) in zip(points, points[1:]) if f1 > f0]
    lines.append((points[-1][0], _num(points[-1][1])))

    def tree(a: int, b: int) -> str:
        if b - a == 1:
            return lines[a][1]
        mid = (a + b) // 2
        return f"if(lt({var},{lines[mid][0]}),{tree(a, mid)},{tree(mid, b)})"

    return f"if(lt({var},{points[0][0]}),{_num(points[0][1])},{tree(0, len(lines))})"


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
        sw, sh = _num((media.width or w / k) * k), _num((media.height or h / k) * k)
        dx, dy = f"{_num(k)}*({dx})", f"{_num(k)}*({dy})"
    s = piecewise(scale, off, now)
    width = f"2*trunc({sw}*({s})/200+0.5)"
    height = f"2*trunc({sh}*({s})/200+0.5)"
    keyed = len(scale) > 1
    sc = f"scale=w='{width}':h='{height}'" + (":eval=frame" if keyed else "") + ":flags=bicubic"
    ov = f"overlay=x='{w / 2}+({dx})-({width})/2':y='{h / 2}+({dy})-({height})/2':eval=frame:shortest=1"
    return sc, ov


def fades(item: ClipItem, fps: float) -> list[str]:
    """The item's Opacity ramps as fades from and to black."""
    p = _param(item, "opacity")
    if p is None or not p.keys:
        return []
    pts = _points(item, p, 100.0)
    out = []
    if pts[0][1] < 99.99:
        top = next((f for f, v in pts if v >= 99.99), pts[-1][0])
        out.append(f"fade=t=in:st={pts[0][0] / fps:.6f}:d={max(1, top - pts[0][0]) / fps:.6f}")
    if pts[-1][1] < 99.99:
        top = next((f for f, v in reversed(pts) if v >= 99.99), pts[0][0])
        out.append(f"fade=t=out:st={top / fps:.6f}:d={max(1, pts[-1][0] - top) / fps:.6f}")
    return out


SPLIT_WIDTH = 0.011  # a full colour split pulls red and blue this share of the picture apart, each way
SPLIT_STEPS = 6
_AHEAD = 60  # s: fade takes no start before 0, so the clock is moved on for it


def light_filters(lights: list[Light], fps: float, width: int, frames: int) -> list[str]:
    """`lights` (frames counted from the picture's first; one may have begun before it) drawn over `frames`
    frames. A flash is a fade in from white, already under way when it is weaker than full white."""
    out, white = [], []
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
        start = _AHEAD + (x.frame + x.frames - whole) / fps
        white.append(f"fade=t=in:st={start:.6f}:d={whole / fps:.6f}:color=white:enable='between(n,{a},{b})'")
    if white:
        out += [f"setpts=PTS+{_AHEAD}/TB", *white, f"setpts=PTS-{_AHEAD}/TB"]
    return out


def lumetri_cube(lum: Lumetri, folder: Path) -> Path:
    """The colour match as a 1D .cube (each channel on its own: the Lumetri model is a gain per channel
    in linear light), written once per look."""
    from boothsync.colour_match import apply

    name = hashlib.sha256(repr((MATCH_VERSION, lum.temperature, lum.tint, lum.exposure, lum.contrast, LUT_SIZE)).encode()).hexdigest()[:12]
    path = folder / f"match-{name}.cube"
    if not path.is_file():
        x = np.linspace(0.0, 1.0, LUT_SIZE)
        rgb = apply(np.stack([x, x, x], axis=1)[None], lum)[0]
        folder.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + f".{os.getpid()}.{threading.get_ident()}.tmp")  # posters run in threads
        tmp.write_text(f"LUT_1D_SIZE {LUT_SIZE}\n" + "\n".join(f"{r:.6f} {g:.6f} {b:.6f}" for r, g, b in rgb) + "\n")
        os.replace(tmp, path)
    return path


def _esc(path: Path) -> str:
    return str(path).replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'")


def grade_values(look: Look, rgb: np.ndarray) -> np.ndarray:
    """(…, 3) picture values as filmed -> as the look draws them: normal colour, matched, the set's look."""
    from boothsync.colour_match import apply
    from boothsync.media.color import apply_cube, read_cube

    out = np.asarray(rgb, dtype=np.float64)
    if look.lut is not None:
        out = np.clip(apply_cube(read_cube(look.lut), out), 0.0, 1.0)
    if look.lumetri is not None:
        out = apply(out, look.lumetri)
    return apply_look(out, look.mood)


def grade_cube(look: Look, folder: Path) -> Path:
    """The whole look as one 3D .cube, written once per look."""
    from boothsync.media.color import write_cube

    lut = (str(look.lut), look.lut.stat().st_mtime_ns) if look.lut is not None else None
    lum = tuple(look.lumetri.model_dump().values()) if look.lumetri is not None else None
    mood = (look.mood.name, look.mood.strength) if look.mood is not None and not is_plain(look.mood) else None
    name = hashlib.sha256(repr((MATCH_VERSION, lut, lum, mood)).encode()).hexdigest()[:12]
    path = folder / f"grade-{name}.cube"
    if not path.is_file():
        write_cube(path, lambda g: grade_values(look, g))
    return path


def colour(look: Look | None, folder: Path) -> list[str]:
    """The look as ffmpeg filters: a lone LUT or a lone match on its own, anything more as one 3D LUT."""
    if look is not None and (not is_plain(look.mood) or (look.lut is not None and look.lumetri is not None)):
        return [f"lut3d=file='{_esc(grade_cube(look, folder))}'"]
    out = []
    if look is not None and look.lut is not None:
        out.append(f"lut3d=file='{_esc(look.lut)}'")
    if look is not None and look.lumetri is not None:
        out.append(f"lut1d=file='{_esc(lumetri_cube(look.lumetri, folder))}'")
    return out


# every file says it is normal video colour in the usual range, whatever the first camera's file was: a GoPro's
# full range went through as it was, and a site that ignores that note shows it too dark or too contrasty
COLOUR_TAGS = ["-color_range", "tv", "-colorspace", "bt709"]


def is_still(media: Media) -> bool:
    return media.path.lower().endswith((".png", ".jpg", ".jpeg", ".tif", ".tiff"))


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
    return ["-hwaccel", "videotoolbox", "-ss", f"{start:.6f}", "-t", f"{frames / fps + 1.0:.6f}", "-i", media.path]


def item_graph(item: ClipItem, media: Media, seq: ExportSequence, look: Look | None, frames: int, folder: Path,
               src: str, out: str, off: int = 0, k: float = 1.0, lights: list[Light] = ()) -> str:
    """Filtergraph lines from the item's decoded input `[src]` to `[out]`: `frames` frames of finished
    picture (from the item's frame `off` on), `k` times the sequence's frame size (geometry)."""
    fps = seq_fps(seq.rate)
    tag = out.strip("[]")
    # the seek leaves each frame its distance from the time asked for: counting from the first frame instead
    # would put footage of another frame rate up to a frame ahead of its sound
    pre = [f"fps={rate_str(seq)}:start_time=0", f"tpad=stop_mode=clone:stop={frames}",
           f"trim=end_frame={frames}", "setpts=PTS-STARTPTS"]
    if media.matrix is not None:
        pre.insert(0, read_as(media.matrix))
    pre = as_whole(media) + pre
    w, h = scaled_size(seq, k)
    sc, ov = geometry(item, media, w, h, off, k, rate_str(seq))
    if look is not None and look.lut is not None:
        ov += ":format=yuv420p10"  # stretching log footage out of 8 bits leaves bands in a dark wall
    post = colour(look, folder)
    if off == 0:
        post += fades(item, fps)
    post += ["format=yuv420p", SAY_709, "setsar=1", *light_filters(list(lights), fps, w, frames)]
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


# -- encoders and running ffmpeg ------------------------------------------------


# How much picture data each quality keeps, against "standard"; and what software encoding aims for instead (CRF)
QUALITY = {"small": (0.5, 4), "standard": (1.0, 0), "best": (1.8, -3)}


def video_mbps(codec: str, w: int, h: int, fps: float, quality: str = "standard") -> int:
    """The picture's data rate in Mbit/s."""
    return max(4, round(w * h * fps * (0.25 if codec == "h264" else 0.15) * QUALITY[quality][0] / 1e6))


def encoder_args(codec: str, software: bool, seq: ExportSequence, k: float = 1.0,
                 quality: str = "standard") -> tuple[str, list[str]]:
    rate = f"{video_mbps(codec, *scaled_size(seq, k), seq_fps(seq.rate), quality)}M"
    crf = QUALITY[quality][1]
    if codec == "hevc":
        if software:
            return "libx265", ["-c:v", "libx265", "-preset", "medium", "-crf", str(20 + crf), "-tag:v", "hvc1"]
        return "hevc_videotoolbox", ["-c:v", "hevc_videotoolbox", "-b:v", rate, "-tag:v", "hvc1"]
    if software:
        return "libx264", ["-c:v", "libx264", "-preset", "medium", "-crf", str(18 + crf), "-profile:v", "high"]
    return "h264_videotoolbox", ["-c:v", "h264_videotoolbox", "-b:v", rate, "-profile:v", "high"]


def _encoders() -> str:
    try:
        return subprocess.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True, check=False).stdout
    except OSError:
        return ""


@cache
def aac_args() -> list[str]:
    """The sound of an MP4 or M4A at 320k: Apple's encoder where ffmpeg has it (the app's own does). ffmpeg's
    encoder misses loud hits now and then: the 42-minute #014 went from a -1.1 dB peak to +1.7 dB."""
    return ["-c:a", "aac_at" if " aac_at " in _encoders() else "aac", "-b:a", "320k"]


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
              goes: Goes | None = None) -> Path:
    """The sound `wav` (its own true peak at -1 dB or under) made into a compressed file by `encode`, whose true peak
    is at -1 dB or under too: an encoder's loudest hits come out up to about 1 dB over the ones it was given. Only those
    moments are held down, by as much as each needs, and the file is made again; the rest keeps its level. Answers the
    sound the last file was made from."""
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
        if not (peaks > top).any() or k == SAVED_TRIES:
            break
        # the ones just under it too: the next go moves every peak a little
        near = np.flatnonzero(peaks > top * 10 ** (-SAVED_UNDER_DB / 40))
        if k >= SAVED_TRIES - 3:  # it won't settle: the whole sound comes down by what is left, again if that wasn't enough
            trim -= db(float(peaks.max())) - PEAK_CEILING_DB + SAVED_UNDER_DB
        else:
            was = held_down(dips, (near + 0.5) * CELL_S)
            dips |= {int(c): float(d + db(peaks[c]) - PEAK_CEILING_DB + SAVED_UNDER_DB) for c, d in zip(near, was)}
        fits = write_dipped(wav, work / f"fit-{k % 2}.wav", dips, trim)
    return fits


def run(cmd: list[str], cancel: Callable[[], bool] | None = None, on_frame: Callable[[int], None] | None = None,
        cwd: Path | None = None, on_seconds: Callable[[float], None] | None = None) -> None:
    """ffmpeg with `-progress`: `on_frame(frames done)`, `on_seconds(seconds written)`; killed (RenderCancelled) when `cancel()` says so."""
    full = ["ffmpeg", "-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-progress", "pipe:1", "-nostats", *cmd]
    proc = subprocess.Popen(full, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd=cwd)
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
               out: Path, enc: list[str], size: float = 1.0) -> list[str]:
    w, h = scaled_size(seq, size)
    inputs: list[str] = []
    graph: list[str] = []
    labels: list[str] = []
    k = 0
    for j, p in enumerate(chunk):
        n = p.end - p.start
        if p.item is None or p.item.media_id not in media:
            graph.append(f"color=c=black:s={w}x{h}:r={rate_str(seq)},trim=end_frame={n},"
                         f"setpts=PTS-STARTPTS,format=yuv420p,{SAY_709},setsar=1[p{j}]")
        else:
            m = media[p.item.media_id]
            inputs += item_input(p.item, m, seq, n)
            graph.append(item_graph(p.item, m, seq, looks(p.item), n, folder, f"[{k}:v]", f"[p{j}]", k=size,
                                    lights=[x.model_copy(update={"frame": x.frame - p.start}) for x in seq.lights
                                            if x.frame < p.end and x.frame + x.frames > p.start]))
            k += 1
        labels.append(f"[p{j}]")
    graph.append(f"{''.join(labels)}concat=n={len(chunk)}:v=1:a=0[out]")
    script = out.with_suffix(".filter")
    script.write_text(";\n".join(graph))
    total = sum(p.end - p.start for p in chunk)
    num = seq.rate.timebase * 1000 if seq.rate.ntsc else seq.rate.timebase
    return [*inputs, "-/filter_complex", str(script), "-map", "[out]", "-frames:v", str(total), "-an",
            "-r", rate_str(seq), "-video_track_timescale", str(num), *enc, "-pix_fmt", "yuv420p", *COLOUR_TAGS, str(out)]


def render_mp4(seq: ExportSequence, dest: Path, looks: Looks, *, codec: str = "h264", trim_db: float = 0.0,
               cancel: Callable[[], bool] | None = None, progress: Callable[[float, str], None] | None = None,
               lut_folder: Path | None = None, software: bool = False, size: float = 1.0,
               quality: str = "standard", picture_s: float = 1.0) -> RenderResult:
    """Render `seq` to `dest` (.mp4), `size` times its frame size. `looks(item)`: the item's colour. Writes
    `dest` only when whole. `picture_s`: how long a second of picture is expected to take, for the bar's shares."""
    began = time.monotonic()
    media = {m.id: m for m in seq.media}
    parts = pieces(seq)
    chunks = [parts[i: i + CHUNK_ITEMS] for i in range(0, len(parts), CHUNK_ITEMS)]
    total = max(1, seq.duration)
    work = Path(tempfile.mkdtemp(prefix="boothsync-render-", dir=str(dest.parent)))
    folder = lut_folder or work
    notes: list[str] = []
    done = 0
    say = progress or (lambda f, m: None)
    length = seq.duration / seq_fps(seq.rate)
    whole = picture_s + MIX_S + GOES_S + JOIN_S
    mix_at, goes_at, join_at = picture_s / whole, (picture_s + MIX_S) / whole, (picture_s + MIX_S + GOES_S) / whole
    name, enc = encoder_args(codec, software, seq, size, quality)
    try:
        files: list[Path] = []
        for i, chunk in enumerate(chunks):
            out = work / f"part-{i:04d}.mp4"
            frames = sum(p.end - p.start for p in chunk)

            def tick(n: int, base=done) -> None:
                say(mix_at * min(1.0, (base + n) / total), "Rendering the picture")

            try:
                run(_chunk_cmd(seq, chunk, looks, media, folder, out, enc, size), cancel, tick)
            except RenderFailed as exc:
                if software or classify(exc) not in ("ffmpeg_failed", None):  # nothing an encoder would do
                    raise
                if f" {encoder_args(codec, True, seq, size, quality)[0]} " not in _encoders():  # the app's own ffmpeg has none
                    raise JobError("said", "This Mac's video encoder couldn't start. Restart the Mac, then export again.") from exc
                log.warning("hardware encode failed, using software: %s", exc)
                notes.append("This Mac's video encoder couldn't make it, so it was made in software (slower).")
                software = True
                name, enc = encoder_args(codec, True, seq, size, quality)
                run(_chunk_cmd(seq, chunk, looks, media, folder, out, enc, size), cancel, tick)
            files.append(out)
            done += frames
        say(mix_at, "Mixing the sound")
        wav = write_mix(seq, work / "mix.wav", trim_db, cancel=cancel,
                        progress=lambda f: say(mix_at + (goes_at - mix_at) * f, "Mixing the sound"))
        say(goes_at, "Saving the file")
        goes = Goes(length, lambda f: say(goes_at + (join_at - goes_at) * f, "Saving the file"))

        def trial(src: Path) -> Path:  # the same sound the video gets below, on its own to be measured
            out = work / "trial.m4a"
            run(["-i", str(src), "-map", "0:a:0", *aac_args(), "-ar", "48000", str(out)], cancel, on_seconds=goes.written)
            return out

        wav = fit_peaks(wav, work, trial, cancel, goes)
        say(join_at, "Saving the file")
        listing = work / "parts.txt"
        listing.write_text("".join(f"file '{f.name}'\n" for f in files))
        part = dest.with_name(dest.name + ".part.mp4")
        # run inside the work folder and name the list relatively: the concat demuxer reads its entries as
        # URLs, so a "#" in the project's folder name would cut the path short
        run(["-f", "concat", "-safe", "0", "-i", listing.name, "-i", str(wav), "-map", "0:v:0", "-map", "1:a:0",
             "-c:v", "copy", *aac_args(), "-ar", "48000", "-movflags", "+faststart", str(part)],
            cancel, cwd=work, on_seconds=lambda t: say(join_at + (0.99 - join_at) * min(1.0, t / max(length, 1e-6)), "Saving the file"))
        os.replace(part, dest)
    except BaseException:
        for p in (dest.with_name(dest.name + ".part.mp4"),):
            p.unlink(missing_ok=True)
        raise
    finally:
        shutil.rmtree(work, ignore_errors=True)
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
               quality: str = "high") -> Path:
    """The sequence's mix on its own, as the MP4 has it: a 24-bit .wav, an .m4a at 320 kbit/s, or an .mp3 at
    MP3_KBPS[quality] (by `dest`), with `tags` in it (a .wav has no place for the chapters). Writes `dest` only
    when whole."""
    say = progress or (lambda f, m: None)
    work = Path(tempfile.mkdtemp(prefix="boothsync-sound-", dir=str(dest.parent)))
    try:
        length = seq.duration / seq_fps(seq.rate)
        mixed = 0.7 if dest.suffix == ".wav" else MIX_S / (MIX_S + GOES_S)  # a .wav is saved in one go
        wav = write_mix(seq, work / "mix.wav", 0.0, cancel=cancel, progress=lambda f: say(mixed * f, "Mixing the sound"))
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
            fit_peaks(wav, work, save, cancel, goes)
        os.replace(made, dest)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    say(1.0, "Done")
    return dest


# -- one frame (posters) ----------------------------------------------------------


def item_at(seq: ExportSequence, frame: int) -> ClipItem | None:
    return next((i for i in (seq.video[0] if seq.video else []) if i.start <= frame < i.end), None)


def frame_command(seq: ExportSequence, frame: int, looks: Looks, folder: Path, out: Path,
                  width: int | None = None) -> list[str] | None:
    """ffmpeg arguments writing sequence frame `frame` as an image to `out` (drawn `width` px wide:
    composed at that size, not drawn full size and shrunk); None where V1 is empty."""
    item = item_at(seq, frame)
    media = {m.id: m for m in seq.media}
    if item is None or item.media_id not in media:
        return None
    m = media[item.media_id]
    off = frame - item.start
    k = width / seq.width if width and width < seq.width else 1.0
    graph = item_graph(item, m, seq, looks(item), 1, folder, "[0:v]", "[out]", off, k)
    args = item_input(item, m, seq, 1, 0 if is_still(m) else off)
    return [*args, "-filter_complex", graph, "-map", "[out]", "-frames:v", "1", "-q:v", "2", str(out)]


def fraction(rate: str) -> Fraction:
    return Fraction(rate)


def project_looks(project) -> Looks:
    """Each item's look in a project: its recording's log / HDR LUT (as its proxy has it), the item's own
    colour match and the set's look."""
    from boothsync.camera_colour import rec_lut

    recs = {r.id: r for c in project.cameras for r in c.recordings}
    cache: dict[str, Path | None] = {}
    mood = None if is_plain(project.colour_look) else project.colour_look

    def look(item: ClipItem) -> Look | None:
        rec = recs.get(item.rec_id or "")
        if rec is None or not rec.media:
            lut = None
        elif rec.id in cache:
            lut = cache[rec.id]
        else:
            try:
                lut = cache[rec.id] = rec_lut(rec)
            except OSError as exc:  # no room for the LUT: the picture as filmed
                log.warning("no colour file for %s: %s", rec.id, exc)
                lut = cache[rec.id] = None
        if (lut is None and item.lumetri is None and mood is None) or item.rec_id is None:
            return None
        return Look(lut=lut, lumetri=item.lumetri, mood=mood)

    return look
