"""How ffmpeg is to read a file whose colour tags are missing, and which files a preview must be marked for.

A file that doesn't name its YUV matrix is read as Rec.709 when it is HD or larger and as Rec.601 when smaller, in
the preview and the export alike: left to themselves, ffmpeg and the browser each guess, and not the same.
"""
from __future__ import annotations

from boothsync.project.models import MediaInfo

WIDE = ("bt2020", "smpte432", "smpte431")
HDR = ("arib-std-b67", "smpte2084")
# the picture's values are left as they are, and every player takes them as normal video
SAY_709 = "setparams=color_primaries=bt709:color_trc=bt709"


def assumed_matrix(m: MediaInfo) -> str | None:
    """The matrix to read the file with when it names none; None when it does (or was never asked: an older project)."""
    if m.color_space != "untagged":
        return None
    return "bt709" if max(m.width, m.height) >= 1280 or min(m.width, m.height) >= 720 else "smpte170m"


def read_as(matrix: str) -> str:
    """The filter that says it."""
    return f"setparams=colorspace={matrix}:color_primaries=bt709:color_trc=bt709"


def as_whole(m) -> list[str]:
    """The filter that makes whole frames of half pictures, one for one (MediaInfo or the export's Media)."""
    return ["bwdif=mode=send_frame:deint=interlaced"] if m.interlaced else []


def unsqueezed(m: MediaInfo) -> list[str]:
    """The filters that give a squeezed picture square pixels, at the size it is shown."""
    return [f"scale={m.width}:{m.height}:flags=bicubic", "setsar=1"] if m.pixel_aspect else []


def browser_converts(m: MediaInfo) -> bool:
    """Whether a player changes the file's colours by its tags, so a preview must not carry them."""
    return m.color_transfer in HDR or m.color_primaries in WIDE or m.color_profile in ("hdr_hlg", "hdr_pq", "sdr_2020", "sdr_p3")


def is_plain(m: MediaInfo) -> bool:
    """Tagged as ordinary HD video, or read before the tags were: its preview can carry them as they are."""
    return m.color_space in (None, "bt709") and not browser_converts(m)
