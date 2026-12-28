"""Where a watermark goes on an export, and how it is drawn: the one place for the save, the 10 second test and the frame
in All settings.

A place is kept as shares, so the mark covers the same part of the picture at every size: its center across and down the
frame, and its width as a share of the frame's shorter side. Its percent (100: one of its pixels is one of the export's) is
worked out from that. Each shape of frame has its own place; a new one starts from the last one set, in the same corner."""
from __future__ import annotations

import math
from dataclasses import dataclass

from boothsync.media.hdr import IN_YUV
from boothsync.project.models import Watermark, WatermarkPlace

SEEN_PX = 8  # at least this much of it, or a tenth, stays in the picture


@dataclass(frozen=True)
class MarkDraw:
    """A watermark on one export, in its pixels: the top left corner and the size."""

    path: str
    x: int
    y: int
    w: int
    h: int
    opacity: int = 100
    percent: float = 100.0

    @property
    def enlarged(self) -> bool:
        return self.percent > 100.5


def shape_of(w: int, h: int) -> str:
    return f"{w / h:.2f}"


def _carried(p: WatermarkPlace, was: float, now: float, tall: float) -> WatermarkPlace:
    """`p`, made for a frame `was` wide for its height, on one `now` wide: the same distance from the nearest edges, at the
    same share of the shorter side. `tall`: the image's height for its width. One that was inside stays inside."""
    def sides(r: float) -> tuple[float, float]:  # a frame, its shorter side 1
        return (r, 1.0) if r >= 1 else (1.0, 1 / r)

    (w0, h0), (w1, h1) = sides(was), sides(now)
    size = p.size
    if size <= w0 * 1.001 and size * tall <= h0 * 1.001:
        size = min(size, w1, h1 / tall)

    def along(c: float, a: float, b: float, half0: float, half1: float) -> float:
        if abs(c - 0.5) < 1 / 6 or half0 * 2 > a * 0.95:
            return c
        gap = min(c, 1 - c) * a - half0  # from its edge to the frame's
        near = (gap + half1) / b
        return near if c < 0.5 else 1 - near

    return WatermarkPlace(x=min(4, max(-3, along(p.x, w0, w1, p.size / 2, size / 2))),
                          y=min(4, max(-3, along(p.y, h0, h1, p.size * tall / 2, size * tall / 2))), size=size)


def place_for(mark: Watermark, w: int, h: int) -> WatermarkPlace:
    own = mark.places.get(shape_of(w, h))
    if own is not None:
        return own
    was, p = list(mark.places.items())[-1]  # the one set last
    return _carried(p, float(was), w / h, mark.height / mark.width)


def _in_sight(at: int, size: int, side: int) -> int:
    keep = min(size, max(SEEN_PX, size // 10))
    return max(keep - size, min(side - keep, at))


def _px(v: float) -> int:
    """A whole pixel, halves up: as the screen rounds it (ui/src/lib/watermark.ts), so both say the same place."""
    return math.floor(v + 0.5)


def drawn(mark: Watermark | None, w: int, h: int) -> MarkDraw | None:
    """`mark` on an export of `w` x `h`; None when there is none, or it is off."""
    if mark is None or not mark.on:
        return None
    from boothsync.watermarks import path_of

    p = place_for(mark, w, h)
    mw = max(1, _px(p.size * min(w, h)))
    mh = max(1, _px(mw * mark.height / mark.width))
    x, y = _px(p.x * w - mw / 2), _px(p.y * h - mh / 2)
    return MarkDraw(str(path_of(mark.image)), _in_sight(x, mw, w), _in_sight(y, mh, h), mw, mh, mark.opacity, round(100 * mw / mark.width, 2))


def scaled(m: MarkDraw, k: float) -> MarkDraw:
    """The same on a picture `k` times the size (a small frame to look at)."""
    return MarkDraw(m.path, round(m.x * k), round(m.y * k), max(1, round(m.w * k)), max(1, round(m.h * k)), m.opacity, m.percent)


OVER = {"yuv420p": "yuv420", "yuv420p10": "yuv420p10", "yuv422p10": "yuv422p10"}  # the picture's format, by the overlay filter's name


def mark_graph(m: MarkDraw, src: str, base: str, out: str, pix: str, rate: str, frames: int, fades: list[str], hdr: str | None = None) -> str:
    """Filtergraph lines laying the image's decoded input `[src]` over `[base]` (finished picture in `pix`) to `[out]`.
    `fades`: the picture's own, put on the mark as well, so the two go to black as one. `hdr`: the filter that makes a
    normal picture HDR, for one laid over an HDR picture."""
    tag = out.strip("[]")
    # sized with its colors multiplied by its transparency: the see-through pixels beside an edge have a color too, often
    # black, which would mix into the edge. In 16 bits, so a soft shadow keeps its steps
    chain = ["format=gbrap16le", "premultiply=inplace=1", f"scale={m.w}:{m.h}:flags=lanczos", "unpremultiply=inplace=1"]
    if hdr is not None:
        chain.append(hdr)
    if m.opacity < 100:
        chain.append(f"colorchannelmixer=aa={m.opacity / 100:.4f}")
    if fades:  # (a still one is drawn once and stays.) In RGB: with transparency, ffmpeg's fade takes video's black for 0
        chain += ["format=rgba", "loop=loop=-1:size=1", "settb=AVTB", f"setpts=N/({rate})/TB", f"trim=end_frame={frames}", *fades]
    chain += [IN_YUV if hdr is not None else "scale=out_color_matrix=bt709:out_range=tv", f"format=yuva{pix[3:]}"]
    return f"{src}{','.join(chain)}[{tag}w];{base}[{tag}w]overlay=x={m.x}:y={m.y}:format={OVER[pix]}:eof_action=repeat,format={pix}{out}"
