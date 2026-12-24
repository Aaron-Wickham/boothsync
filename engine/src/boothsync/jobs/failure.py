"""Why a job failed, as a short code the screens have words for (ui/src/lib/errors.ts, JOB_ERRORS).

`Job.error` stays the raw text, for a Details line. ffmpeg only says why in words, so its words are read here,
once, next to the errors the engine raises itself.
"""

from __future__ import annotations

import errno
from typing import Iterator, Literal

ErrorCode = Literal[
    "file_missing",    # a file isn't where it was (a drive unplugged, a file moved)
    "disk_full",
    "no_access",       # macOS or the folder's permissions said no
    "cut_short",       # an MP4/MOV with no index: a copy that never finished
    "unreadable",      # ffmpeg can't read the file
    "ffmpeg_failed",   # ffmpeg stopped, for a reason of its own
    "no_ffmpeg",       # ffmpeg itself isn't there
    "no_memory",
    "no_music",        # there's no music in the project
    "no_media",        # nothing to import where the user pointed
    "no_preview",      # the recording's preview isn't made (or was being remade)
    "download_failed",  # a model couldn't be downloaded
    "model_missing",   # a model or its library couldn't be loaded
    "said",            # the message itself was written for the user: show it
    "closing",         # cancelled because BoothSync is closing
]


class JobError(RuntimeError):
    """A failure the engine knows the reason of."""

    def __init__(self, code: ErrorCode, message: str):
        super().__init__(message)
        self.job_error_code: ErrorCode = code


class SaidError(ValueError):
    """A refusal whose message is written for the user."""

    job_error_code: ErrorCode = "said"


_FFMPEG_WORDS: tuple[tuple[str, ErrorCode], ...] = (  # first hit wins
    ("no space left", "disk_full"),
    ("moov atom not found", "cut_short"),
    ("no such file or directory", "file_missing"),
    ("permission denied", "no_access"),
    ("operation not permitted", "no_access"),
    ("cannot allocate memory", "no_memory"),
    ("invalid data found", "unreadable"),
    ("could not find codec", "unreadable"),
    ("unsupported codec", "unreadable"),
    ("no video stream", "unreadable"),
    ("no audio decoded", "unreadable"),
    ("no video frames decoded", "unreadable"),
)


def ffmpeg_code(text: str) -> ErrorCode:
    low = text.lower()
    return next((code for words, code in _FFMPEG_WORDS if words in low), "ffmpeg_failed")


def _chain(exc: BaseException) -> Iterator[BaseException]:
    seen: set[int] = set()
    cur: BaseException | None = exc
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        yield cur
        cur = cur.__cause__ or (None if cur.__suppress_context__ else cur.__context__)


def classify(exc: BaseException) -> ErrorCode | None:
    """The code of a job's exception (or of what caused it); None when nothing known fits."""
    from boothsync.export.render import RenderFailed
    from boothsync.media.ffmpeg import FFmpegError

    chain = list(_chain(exc))
    # a full disk explains whatever else went wrong because of it
    if any(isinstance(e, OSError) and e.errno in (errno.ENOSPC, errno.EDQUOT) for e in chain):
        return "disk_full"
    for e in chain:
        code = getattr(e, "job_error_code", None)
        if code is not None:
            return code
        if isinstance(e, MemoryError):
            return "no_memory"
        if isinstance(e, FileNotFoundError):
            return "no_ffmpeg" if str(e.filename) in ("ffmpeg", "ffprobe") else "file_missing"
        if isinstance(e, PermissionError):
            return "no_access"
        if isinstance(e, (FFmpegError, RenderFailed)):
            return ffmpeg_code(str(e))
    return None
