"""Music a recorder cut into several files: a WAV is ended at 2 or 4 GB, and a whole night is longer than that.

The parts are found as a room recorder's are (boothsync.room.join_parts) and put together, sample for sample, as one file
in the project's `music` folder, because everything else reads the music as one file. The parts themselves are only read.
"""
from __future__ import annotations

import json
import os
import tempfile
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from boothsync.event_split import lossless
from boothsync.media.concat import write_concat_list
from boothsync.media.ffmpeg import FFmpegError, run_ffmpeg, run_ffprobe
from boothsync.media.probe import probe_file
from boothsync.room import RoomFile, is_full, join_parts, part_folders, read_room_file

COPIED = ("pcm_s16le", "pcm_s24le", "pcm_s32le", "pcm_f32le", "pcm_f64le")  # a WAV holds these as they are


def take_of(file: Path, files: list[Path]) -> list[Path]:
    """The parts of the recording `file` is from, in order, out of `files`; itself alone when it was never cut."""
    near = [f for f in files if f != file and part_folders(file, f) and f.suffix.lower() == file.suffix.lower()]
    # only a WAV carries a clock to follow; any other file was cut because it was full
    if file.suffix.lower() not in (".wav", ".bwf", ".rf64", ".w64") and not any(is_full(f.stat().st_size) for f in [file, *near]):
        return [file]

    def one(f: Path) -> RoomFile | None:
        try:
            return read_room_file(f)
        except (FFmpegError, OSError, StopIteration):
            return None

    with ThreadPoolExecutor(max_workers=6) as pool:
        read = [x for x in pool.map(one, [file, *near] if near else []) if x is not None]
    return next(([x.path for x in take] for take in join_parts(read) if any(x.path == file for x in take)), [file])


def _sources(parts: list[Path]) -> list[list]:
    return [[str(f), f.stat().st_mtime_ns, f.stat().st_size] for f in parts]


def _side(joined: Path) -> Path:
    return joined.with_name(joined.name + ".json")


def sources_of(music: str) -> list[str]:
    """The files a project's music was joined from; [] for music that is one file of its own."""
    try:
        return [str(s[0]) for s in json.loads(_side(Path(music)).read_text(encoding="utf-8"))["sources"]]
    except (OSError, ValueError, KeyError, TypeError, IndexError):
        return []


def join(parts: list[Path], folder: Path, progress: Callable[[float, str], None]) -> Path:
    """The parts as one file in `folder`, kept as it is when it was already made from these very files."""
    codec = next(s for s in run_ffprobe(parts[0])["streams"] if s.get("codec_type") == "audio")["codec_name"]
    ext, how = (".wav", ["-c:a", "copy", "-rf64", "auto", "-f", "wav"]) if codec in COPIED else lossless(parts[0])
    final, sources = folder / f"{parts[0].stem}{ext}", _sources(parts)
    try:
        if final.is_file() and json.loads(_side(final).read_text(encoding="utf-8"))["sources"] == sources:
            return final
    except (OSError, ValueError, KeyError, TypeError):
        pass
    folder.mkdir(parents=True, exist_ok=True)
    part = folder / f".{uuid.uuid4().hex[:8]}{ext}.part"
    length = sum(probe_file(f).duration_s for f in parts)
    try:
        with tempfile.TemporaryDirectory(prefix="boothsync-music-") as tmp:
            files = write_concat_list(parts, Path(tmp) / "parts.txt")
            run_ffmpeg(["-f", "concat", "-safe", "0", "-i", str(files), "-map", "0:a:0", "-map_metadata", "-1", *how, str(part)],
                       length, lambda f: progress(f, "Joining the music"))
        _side(final).unlink(missing_ok=True)
        os.replace(part, final)
        _side(final).write_text(json.dumps({"sources": sources}), encoding="utf-8")
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    return final
