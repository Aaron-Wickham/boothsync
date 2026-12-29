"""The color of a saved video drawn by the graphics chip: boothsync-color (desktop/native/color) sits between the ffmpeg that
draws a piece and the encoder, and puts each cut through its table. ffmpeg's own table filter is most of what a 4K save costs.

It draws tables, the watermark and the black beside a picture, nothing else: a piece with more in it goes ffmpeg's way
(export/render.py), and so does everything on a Mac where the program can't run."""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
from collections.abc import Callable
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING

from boothsync.export.encode import CUT_SHORT, ThroughFailed  # noqa: F401 (CUT_SHORT: its own exit code)
from boothsync.export.watermark import MarkDraw, mark_graph
from boothsync.grade import Look, cube_file
from boothsync.media.ffmpeg import one_shot

if TYPE_CHECKING:
    from boothsync.export.render import _Piece
    from boothsync.export.timeline import ClipItem, ExportSequence

log = logging.getLogger(__name__)

NAME = "boothsync-color"
DRAWN_IN = {"yuv420p": "yuv420p10", "yuv420p10": "yuv420p10", "yuv422p10": "yuv422p10"}  # what it takes for each output
CHECK_S = 20.0


def program() -> str | None:
    """Beside the app's ffmpeg, else built in the source folder."""
    here = Path(__file__).resolve().parents[4] / "desktop" / "build" / "bin" / NAME
    return shutil.which(NAME) or (str(here) if os.access(here, os.X_OK) else None)


@cache
def available() -> bool:
    """It can run on this Mac. Asked once: `give_up` when a save finds otherwise. GitHub's Macs have no graphics chip of
    their own, and asking there can hang."""
    if os.environ.get("CI") or os.environ.get("BOOTHSYNC_COLOR_CHIP") == "0" or (exe := program()) is None:
        return False
    try:
        done = subprocess.run([exe, "--check"], capture_output=True, stdin=subprocess.DEVNULL, timeout=CHECK_S)
    except (OSError, subprocess.TimeoutExpired) as exc:
        log.warning("color stays with ffmpeg: %s", exc)
        return False
    if done.returncode != 0:
        log.warning("color stays with ffmpeg: %s", done.stderr.decode(errors="replace").strip())
    return done.returncode == 0


_given_up = False


def give_up() -> None:
    """It failed in a save: none of this run's others try it."""
    global _given_up
    _given_up = True


def usable() -> bool:
    return not _given_up and available()


def tables(chunk: list[_Piece], looks: Callable[[ClipItem], Look | None], seq: ExportSequence, folder: Path,
           marked: bool = False) -> list[tuple[int, Path | None]] | None:
    """How many frames each cut of `chunk` has and its table (None: as it is); None when some of it isn't a table. A fade or a
    flash lies over the finished color, so it can't be drawn before. `marked`: with a
    watermark, which the program lays on every frame, and a moment no camera filmed has none."""
    if any(x.frame < chunk[-1].end and x.frame + x.frames > chunk[0].start for x in seq.lights):
        return None
    known = {m.id for m in seq.media}
    found: list[tuple[int, Look | None]] = []
    for p in chunk:
        look = None
        if p.item is not None and p.item.media_id in known:
            if any(x.name == "opacity" and x.keys for x in p.item.params):
                return None
            look = looks(p.item)
            if look is not None and (look.areas or look.end is not None or any(look.detail.drawn)):
                return None
        elif marked:
            return None
        found.append((p.end - p.start, None if look is None or look.table_plain else look))
    return [(n, None if look is None else cube_file(look, folder)) for n, look in found]


def draw_mark(mark: MarkDraw, w: int, h: int, pix: str, folder: Path) -> Path:
    """The watermark for `command`'s `over`: laid by today's own filters on a frame of zeros and on one of the most there is,
    which is all it takes to lay it on any other."""
    raw, out = DRAWN_IN[pix], folder / "mark.raw"
    size = w * h * (2 if raw == "yuv422p10" else 1) + (w * h // 2 if raw == "yuv420p10" else 0)
    graph = f"[0:v]setparams=range=tv:colorspace=bt709[b];{mark_graph(mark, '[1:v]', '[b]', '[o]', raw, '30', 2, [])}"
    done = one_shot(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pixel_format", raw, "-video_size", f"{w}x{h}",
                           "-framerate", "30", "-i", "pipe:0", "-i", mark.path, "-filter_complex", graph, "-map", "[o]", "-frames:v", "2",
                           "-f", "rawvideo", str(out)], input=bytes(size * 2) + (1023).to_bytes(2, "little") * size)
    if done.returncode != 0:
        raise ThroughFailed(done.stderr.decode(errors="replace").strip())
    return out


def command(runs: list[tuple[int, Path | None]], w: int, h: int, pix: str, box: tuple[int, int], over: Path | None) -> list[str]:
    """`box`: the part of the frame the picture has, in its middle."""
    exe = program()
    assert exe is not None
    bw, bh = box
    return [exe, "--size", f"{w}x{h}", "--out", pix, "--box", f"{bw}x{bh}+{2 * ((w - bw) // 4)}+{2 * ((h - bh) // 4)}",
            *(["--over", str(over)] if over is not None else []), *(f"{n}:{t if t is not None else '-'}" for n, t in runs)]
