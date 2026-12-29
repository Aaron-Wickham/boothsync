"""Detail: what a colour table can't hold, drawn on the finished picture in this order: less noise, sharpen, vignette,
grain (fade is in the table, boothsync.grade). The app's graphics chip draws the same (ui/src/lib/detail.ts): change both.

Sizes are shares of the frame's short side, so a 4K file, a vertical clip and a small preview look alike."""
from __future__ import annotations

import os
import tempfile
from collections.abc import Iterable
from dataclasses import astuple, dataclass
from pathlib import Path

import numpy as np

from boothsync.media.ffmpeg import filter_path
from boothsync.project.grading import Grade

SHORT = 1080  # the short side the sizes below are for
NOISE_SPREAD = 2.0  # pixels
NOISE_RANGE = 0.08  # how far apart two neighbours may be and still be blended at 100: a share of black to white
SHARPEN_SPREAD = 0.8  # pixels
SHARPEN_MOST = 1.5
VIGNETTE_FROM = 0.35  # of the way from the middle to a corner
VIGNETTE_MOST = 0.85
GRAIN_MOST = 0.06  # how far a grain is from the picture at 100 (one standard deviation)
_FFMPEG_GRAIN = 0.567  # what ffmpeg's noise makes of a strength of 1, in steps
# after a colour table the picture is RGB: left to itself ffmpeg may make it Rec.601 again, and the colours shift
_AS_709 = "scale=out_color_matrix=bt709:out_range=tv"
_FADE_BLACK, _FADE_WHITE = 0.2, 0.06


@dataclass(frozen=True)
class Detail:
    """What every level's Detail comes to, each 0 to 1 (sharpen below 0 softens)."""

    noise: float = 0.0
    sharpen: float = 0.0
    vignette: float = 0.0
    grain: float = 0.0
    fade: float = 0.0

    @property
    def drawn(self) -> tuple[float, float, float, float]:
        """What is left for a filter to draw, as the app is sent it."""
        return astuple(self)[:4]


NONE = Detail()


def detail_of(grades: Iterable[Grade]) -> Detail:
    """The levels add up, as the other tools do."""
    own = [g.detail for g in grades]
    total = {k: sum(getattr(d, k) for d in own) / 100 for k in ("noise", "sharpen", "vignette", "grain", "fade")}
    return Detail(**{k: float(min(1.0, max(-1.0 if k == "sharpen" else 0.0, v))) for k, v in total.items()})


def faded(rgb: np.ndarray, fade: float) -> np.ndarray:
    """Black lifted to grey and white a little down, as an old print has them."""
    black = _FADE_BLACK * fade
    return black + rgb * (1.0 - _FADE_WHITE * fade - black) if fade else rgb


def darkening(x: np.ndarray, y: np.ndarray, amount: float) -> np.ndarray:
    """How much of the light the vignette takes at a place in the frame (0 to 1 each way)."""
    r = np.hypot(2 * x - 1, 2 * y - 1) / np.sqrt(2)
    s = np.clip((r - VIGNETTE_FROM) / (1 - VIGNETTE_FROM), 0, 1)
    return VIGNETTE_MOST * amount * s * s * (3 - 2 * s)


def _mask(amount: float, folder: Path) -> Path:
    """The vignette as a small black picture that is see-through where it takes nothing; ffmpeg makes it the frame's size."""
    n = 256
    path = folder / f"vignette-{round(amount * 1000)}.pam"
    if not path.is_file():
        at = (np.arange(n) + 0.5) / n
        px = np.zeros((n, n, 4), dtype=">u2")
        px[..., 3] = np.round(darkening(at[None, :], at[:, None], amount) * 65535)
        fd, tmp = tempfile.mkstemp(dir=folder, suffix=".part")
        with os.fdopen(fd, "wb") as f:
            f.write(f"P7\nWIDTH {n}\nHEIGHT {n}\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n".encode() + px.tobytes())
        os.replace(tmp, path)
    return path


def filters(d: Detail, w: int, h: int, rate: str, folder: Path, tag: str = "d", grain: bool = True) -> list[str]:
    """ffmpeg filters for a finished w x h picture of `rate` frames a second. `tag`: its own in the graph.
    `grain`: False for a still, which would freeze it."""
    out: list[str] = []
    k = min(w, h) / SHORT
    if d.noise or d.sharpen or d.vignette:
        out.append(f"{_AS_709},format=yuv420p10")
    if d.noise:
        out.append(f"bilateral=sigmaS={NOISE_SPREAD * k:.4f}:sigmaR={NOISE_RANGE * d.noise:.5f}:planes=7")
    if d.sharpen:
        # ffmpeg's is as wide as its size says: (size - 1) / 4 is the spread squared. Past 11 its sums overflow in 10 bits
        size = min(11, max(3, 2 * round(2 * (SHARPEN_SPREAD * k) ** 2) + 1))
        out.append(f"unsharp={size}:{size}:{d.sharpen * (SHARPEN_MOST if d.sharpen > 0 else 1.0):.4f}:3:3:0")
    if d.vignette:
        out.append(f"null[{tag}n];movie='{filter_path(_mask(d.vignette, folder))}',scale={w}:{h}:flags=bicubic:out_color_matrix=bt709:out_range=tv,format=yuva420p10[{tag}v];"
                   f"[{tag}n][{tag}v]overlay=format=yuv420p10")
    if d.grain and grain:
        gw, gh = (w, h) if k <= 1 else (2 * round(w / k / 2), 2 * round(h / k / 2))
        strength = round(d.grain * GRAIN_MOST * 219 / _FFMPEG_GRAIN)  # brightness is 219 steps in a video
        # ffmpeg's noise is made in 8 bits; the picture it goes on keeps its 10. Said to be Rec.709 as that is: turned into it, grey came out darker
        size = "" if (gw, gh) == (w, h) else f",scale={w}:{h}:flags=neighbor"
        out.append(f"{_AS_709},format=yuv420p10[{tag}p];color=c=gray:s={gw}x{gh}:r={rate},format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709,lutyuv=128:128:128,noise=c0s={max(1, strength)}:c0f=t{size},format=yuv420p10[{tag}g];"
                   f"[{tag}p][{tag}g]blend=all_mode=grainmerge:shortest=1")
    return out
