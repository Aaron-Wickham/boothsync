"""Poster frames: a JPEG per chapter of the full set and per clip, the best frame just after the drop.

A few frames after the moment (CANDIDATES_S) are drawn small as the render draws them
(export/render.item_graph: the cut on V1 there, its scale, position and colour) and scored for sharpness
(the variance of its Laplacian) and light (neither near black nor blown out); the best is then written
JPEG_W wide from the original file. The candidates are read from the recording's proxy when it has one
(a 960 px H.264 file with the camera's LUT already in it: a few hundredths of a second a frame, against
a third of a second for a 5K original), each straight to raw grey on a pipe; the posters are made in
parallel. The moment: a chapter's first shown drop, else 30 s into the song (its middle when shorter);
a clip's drop, else its middle.
"""
from __future__ import annotations

import logging
import os
import tempfile
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

import numpy as np

from boothsync.export.mixdown import seq_fps
from boothsync.export.recipe import Spec
from boothsync.media.turning import Feeds, TurnFailed
from boothsync.export.render import Looks, frame_command, is_still, item_at, item_graph, item_input, scaled_size
from boothsync.export.timeline import ClipItem, ExportSequence, Media
from boothsync.media.ffmpeg import FFmpegError, one_shot
from boothsync.set_clock import within_set

log = logging.getLogger(__name__)

CANDIDATES_S = (0.4, 1.0, 1.6, 2.4)
SCORE_W = 240
JPEG_W = 1920
WORKERS = max(2, min(6, (os.cpu_count() or 4) // 2))

# Where an item's picture can be read small: (the proxy's path, where the item's file starts in it, s, whether
# its picture is as filmed, still without the camera's colour);
# None: read the original
Proxies = Callable[[ClipItem, Media], tuple[str, float, bool] | None]


def no_proxies(_item: ClipItem, _media: Media) -> None:
    return None


def frame_score(img: np.ndarray) -> float:
    """Sharpness (Laplacian variance) times how far the frame's light is from black or white."""
    g = img.astype(np.float64)
    if g.ndim == 3:
        g = g.mean(axis=2)
    lap = (-4 * g[1:-1, 1:-1] + g[:-2, 1:-1] + g[2:, 1:-1] + g[1:-1, :-2] + g[1:-1, 2:])
    mean = g.mean() / 255
    light = min(1.0, max(0.0, (mean - 0.04) / 0.16)) * min(1.0, max(0.0, (0.97 - mean) / 0.1))
    return float(lap.var()) * light


def score_command(seq: ExportSequence, frame: int, looks: Looks, folder: Path,
                  proxies: Proxies = no_proxies) -> list[str] | None:
    """ffmpeg arguments writing sequence frame `frame`, SCORE_W wide, as raw grey bytes to stdout;
    None where V1 is empty."""
    item = item_at(seq, frame)
    media = {m.id: m for m in seq.media}
    if item is None or item.media_id not in media:
        return None
    m = media[item.media_id]
    off = frame - item.start
    look = looks(item)
    small = None if is_still(m) else proxies(item, m)
    if small is not None:
        path, at, as_filmed = small
        fps = seq_fps(seq.rate)
        args = ["-ss", f"{at + (item.src_in + off) / fps:.6f}", "-t", f"{1 / fps + 1.0:.6f}", "-i", path]
        if look is not None and not as_filmed:  # the proxy has the camera's LUT in it already
            look = replace(look, lut=None, profile=None, was=look.profile)
    elif m.lenses is not None:  # two lenses' pictures: only its preview is looked through
        return None
    else:
        args = item_input(item, m, seq, 1, 0 if is_still(m) else off)
    graph = item_graph(item, m, seq, look, 1, folder, "[0:v]", "[c]", off, SCORE_W / seq.width)
    return [*args, "-filter_complex", f"{graph};[c]format=gray[out]", "-map", "[out]", "-frames:v", "1",
            "-f", "rawvideo", "-pix_fmt", "gray", "-"]


def _read_small(seq: ExportSequence, frame: int, looks: Looks, folder: Path, proxies: Proxies) -> np.ndarray | None:
    cmd = score_command(seq, frame, looks, folder, proxies)
    if cmd is None:
        return None
    proc = one_shot(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", *cmd])
    w, h = scaled_size(seq, SCORE_W / seq.width)
    if proc.returncode != 0 or len(proc.stdout) < w * h or h < 3:
        return None
    return np.frombuffer(proc.stdout[: w * h], dtype=np.uint8).reshape(h, w)


def best_frame(seq: ExportSequence, around: int, looks: Looks, folder: Path,
               proxies: Proxies = no_proxies) -> int | None:
    """The best-scoring candidate frame after `around`; None when V1 has no picture at any of them."""
    fps = seq_fps(seq.rate)
    best, best_score = None, -1.0
    for s in CANDIDATES_S:
        f = min(max(0, around + round(s * fps)), seq.duration - 1)
        if item_at(seq, f) is None:
            continue
        img = _read_small(seq, f, looks, folder, proxies)
        if img is None:
            continue
        sc = frame_score(img)
        if sc > best_score:
            best, best_score = f, sc
    return best


def picked_frame(seq: ExportSequence, frame: int, looks: Looks, folder: Path, width: int | None = None, spec: Spec | None = None) -> bytes | None:
    """Sequence frame `frame` as a JPEG, full size (or `width` px wide), as the export `spec` has it; None where there is no picture."""
    if not 0 <= frame < seq.duration or item_at(seq, frame) is None:
        return None
    with tempfile.TemporaryDirectory(prefix="boothsync-poster-") as tmp:
        out = Path(tmp) / "poster.jpg"
        try:
            with Feeds() as feeds:
                cmd = frame_command(seq, frame, looks, folder, out, width, spec, feeds)
                if cmd is None:
                    return None
                proc = one_shot(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y", *cmd])
        except (TurnFailed, FFmpegError, OSError) as exc:
            log.warning("couldn't draw the poster: %s", exc)
            return None
        if proc.returncode != 0 or not out.is_file():
            log.warning("couldn't draw the poster: %s", proc.stderr[-500:])
            return None
        return out.read_bytes()


def write_poster(seq: ExportSequence, around: int, looks: Looks, dest: Path, folder: Path,
                 proxies: Proxies = no_proxies, exact: bool = False) -> Path | None:
    """The best frame after `around` (`exact`: that very frame) as a JPEG at `dest` (at most JPEG_W wide); None when none could be made."""
    f = around if exact else best_frame(seq, around, looks, folder, proxies)
    if f is None:
        return None
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(f".{dest.stem}.part{dest.suffix}")
    try:
        with Feeds() as feeds:
            cmd = frame_command(seq, f, looks, folder, part, min(JPEG_W, seq.width), feeds=feeds)
            if cmd is None:
                return None
            proc = one_shot(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y", *cmd])
        if proc.returncode != 0 or not part.is_file():
            log.warning("couldn't write the poster %s: %s", dest, proc.stderr[-500:])
            return None
        os.replace(part, dest)
    finally:
        part.unlink(missing_ok=True)
    return dest


def write_posters(jobs: Sequence[tuple[ExportSequence, int, Path]], looks: Looks, folder: Path,
                  proxies: Proxies = no_proxies, done: Callable[[], None] | None = None,
                  exact: set[int] = frozenset()) -> list[Path | None]:
    """write_poster for each (sequence, moment, dest), WORKERS at a time; in the order given. `done` is
    called once per poster as it is finished (written or not). `exact`: the jobs (by place) whose moment is
    the frame itself."""
    def one(k: int) -> Path | None:
        seq, around, dest = jobs[k]
        try:
            return write_poster(seq, around, looks, dest, folder, proxies, k in exact)
        except (OSError, TurnFailed, FFmpegError):
            log.warning("couldn't write the poster %s", dest, exc_info=True)
            return None
        finally:
            if done is not None:
                done()

    if len(jobs) <= 1:
        return [one(k) for k in range(len(jobs))]
    with ThreadPoolExecutor(max_workers=min(WORKERS, len(jobs)), thread_name_prefix="poster") as pool:
        return list(pool.map(one, range(len(jobs))))


def chapter_moments(a, start: float, fps: float, duration: int) -> list[tuple[int, str]]:
    """(sequence frame, song title) of each song's poster moment inside the sequence."""
    from boothsync.export.common import song_title

    out = []
    drops = sorted(d.t for d in within_set(a).drops if d.visible)
    for n, song in enumerate(sorted(within_set(a).songs, key=lambda s: s.start), start=1):
        d = next((t for t in drops if song.start <= t < song.end), None)
        t = d if d is not None else song.start + min(30.0, (song.end - song.start) / 2)
        f = round((t - start) * fps)
        if 0 <= f < duration:
            out.append((f, song_title(song, n)))
    return out
