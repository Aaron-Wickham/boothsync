"""Chapter concatenation shared by sync decoding and proxy encoding.

Chapters are joined with ffmpeg's concat demuxer, which places chapter N+1 at the end of
chapter N (its container duration, i.e. its video). A chapter whose audio is shorter than
its video therefore leaves a timestamp gap in the audio. Raw PCM and a plain audio encode
drop such gaps, sliding every later chapter's audio early against the picture; decoding with
``-copyts`` plus ``CHAPTER_TIMELINE_AF`` keeps the audio on the video timeline instead
(gaps padded with silence, overlaps trimmed, sample 0 at t=0).
"""

from __future__ import annotations

from collections.abc import Iterable
from pathlib import Path

# Pad/trim to the stream timestamps whenever audio and timestamps disagree by > 1 ms.
CHAPTER_TIMELINE_AF = "aresample=async=1:min_hard_comp=0.001:first_pts=0"


def concat_quote(path: str) -> str:
    """A path for a concat-demuxer `file` line: single-quoted, with ' written as '\\''."""
    return "'" + path.replace("'", "'\\''") + "'"


def write_concat_list(paths: Iterable[str | Path], dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text("".join(f"file {concat_quote(str(p))}\n" for p in paths), encoding="utf-8")
    return dest
