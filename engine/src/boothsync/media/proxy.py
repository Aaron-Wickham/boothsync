from __future__ import annotations

import json
import logging
import math
import os
import threading
import uuid
from pathlib import Path

from boothsync.jobs.queue import ProgressFn
from boothsync.camera_colour import marked, profile_of, rec_lut
from boothsync.media import as_filmed, sphere
from boothsync.media.concat import CHAPTER_TIMELINE_AF, write_concat_list as _write_list
from boothsync.media.ffmpeg import FFmpegError, chip_args, chip_reads_av1, run_ffmpeg
from boothsync.media.sphere import all_files
from boothsync.media.turning import Feeds, TurnFailed
from boothsync.project.models import Fps, Recording

log = logging.getLogger(__name__)

PROXY_WIDTH = 960
_KEY_INTERVAL_S = 0.5
_FALLBACK_FPS = 30.0


def write_concat_list(rec: Recording, concat_list: Path) -> Path:
    return _write_list(rec.files, concat_list)


def _key_interval_frames(rec: Recording) -> int:
    fps = rec.media[0].fps.value if rec.media and rec.media[0].fps else _FALLBACK_FPS
    return max(1, round(fps * _KEY_INTERVAL_S))


_HW_CODECS = ("hevc", "h264")  # what VideoToolbox decodes on every Apple-silicon Mac (AV1: M3 and later)


def hw_decodable(rec: Recording) -> bool:
    """Whether every chapter's picture is a codec VideoToolbox decodes."""
    return bool(rec.media) and all(m.video_codec in _HW_CODECS or m.video_codec == "av1" and chip_reads_av1() for m in rec.media)


def build_proxy_command(rec: Recording, out: Path, concat_list: Path, hw_decode: bool = False) -> list[str]:
    """The picture as filmed, small: its colour is put on when it is shown (camera_colour.preview_lut). One a player
    would convert by its tags, or guess at, is marked as normal video."""
    plain = not rec.media or as_filmed.is_plain(rec.media[0])
    matrix = as_filmed.assumed_matrix(rec.media[0]) if rec.media else None
    first = rec.media[0] if rec.media else None
    vf = as_filmed.as_whole(first) if first else []
    if matrix:
        vf.append(as_filmed.read_as(matrix))
    squeezed = first is not None and first.pixel_aspect
    high = 2 * round(PROXY_WIDTH * first.height / first.width / 2) if squeezed else -2
    # a sphere is kept whole, and big enough for each angle to be cut out of it
    whole = 2 * (min(sphere.PREVIEW_WIDTH, first.sphere[0]) // 2) if first is not None and first.sphere else None
    size = f"{whole}:{2 * (whole // 4)}" if whole else f"{PROXY_WIDTH}:{high}"
    vf.append(f"scale={size}" + ("" if plain else ":out_color_matrix=bt709"))
    if squeezed:
        vf.append("setsar=1")
    vf.append("format=yuv420p")
    if not plain:
        vf.append(as_filmed.SAY_709)
    # The concat demuxer takes its streams from the first chapter: audio only when it has some
    # (a first chapter without audio still builds, as a silent proxy).
    has_audio = bool(rec.media) and rec.media[0].has_audio
    # -copyts + CHAPTER_TIMELINE_AF: audio follows the chapters' video timeline (see concat.py).
    cmd = ["-hwaccel", "videotoolbox"] if hw_decode else []  # frames come back as software frames
    cmd += [
        "-copyts", "-f", "concat", "-safe", "0", "-i", str(concat_list),
        "-map", "0:v:0",
        "-vf", ",".join(vf),
        "-c:v", "h264_videotoolbox", "-b:v", "16M" if first is not None and first.sphere else "4M",
        "-g", str(_key_interval_frames(rec)),
    ]
    if not plain:
        cmd += ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]
    if has_audio:
        cmd += ["-map", "0:a:0", "-af", CHAPTER_TIMELINE_AF, "-c:a", "aac", "-ar", "48000", "-ac", "2"]
    else:
        cmd += ["-an"]
    # No +faststart: it rewrites the whole file (GBs on a long set) to move the index to the front,
    # and the proxy is only read from this disk, where the index at the end costs one seek.
    cmd += ["-f", "mp4", str(out)]
    return cmd


LENS_SIDE = 2160  # a lens's picture is made this small first: it sees 200 of the 360 degrees the preview is wide


def stitch(rec: Recording, out: Path, hw_decode: bool, on_progress) -> None:
    """The preview of a 360 camera's own file: the pictures of its two lenses put together (boothsync.media.turning)."""
    m = rec.media[0]
    assert m.lenses is not None and m.sphere is not None
    fps = m.fps or Fps(num=int(_FALLBACK_FPS), den=1)
    rate, frames = f"{fps.num}/{fps.den}", max(1, math.ceil(rec.duration_s * fps.value))
    wide = 2 * (min(sphere.PREVIEW_WIDTH, m.sphere[0]) // 2)
    matrix, plain = as_filmed.assumed_matrix(m), as_filmed.is_plain(m)
    with Feeds() as feeds:
        # on the file's own clock, so the sound beside it is where it was
        source, says = feeds.add(m.path, chip_args(m.path) if hw_decode else [], [f"fps={rate}:start_time=0", "tpad=stop_mode=clone:stop=-1", f"trim=end_frame={frames}"],
                                 (wide, 2 * (wide // 4)), rate, frames, lambda _: None, m.lenses, min(LENS_SIDE, m.lenses.side), small=True)
        vf = [*([says] if says else []), *([as_filmed.read_as(matrix)] if matrix else []),
              *([] if plain else ["scale=out_color_matrix=bt709"]), "format=yuv420p", *([] if plain else [as_filmed.SAY_709])]
        cmd = [*source, "-i", m.path, "-map", "0:v:0", "-vf", ",".join(vf), "-c:v", "h264_videotoolbox", "-b:v", "16M", "-g", str(_key_interval_frames(rec)),
               *([] if plain else ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]),
               *(["-map", "1:a:0", "-af", CHAPTER_TIMELINE_AF, "-c:a", "aac", "-ar", "48000", "-ac", "2"] if m.has_audio else ["-an"]), "-f", "mp4", str(out)]
        try:
            run_ffmpeg(cmd, rec.duration_s, on_progress)
            feeds.check()
        except FFmpegError:
            feeds.check()  # what went wrong with the picture is what went wrong
            raise


# 2: chapter audio kept on the video timeline. Scaling before the LUT and dropping faststart did
# not raise it: the picture is the same to the eye, and raising it would re-encode every proxy.
PARAMS_VERSION = 2
_commit_locks: dict[str, threading.Lock] = {}
_commit_guard = threading.Lock()


def _commit_lock(path: Path) -> threading.Lock:
    with _commit_guard:
        return _commit_locks.setdefault(str(path), threading.Lock())


def _sidecar(final: Path) -> Path:
    return final.with_name(final.name + ".json")


def _signature(rec: Recording, profile: str, lut: Path | None) -> dict:
    """What the proxy was encoded from: colour, LUT, sources and encode parameters."""
    def mtime(f: str) -> int | None:
        try:
            return Path(f).stat().st_mtime_ns
        except OSError:
            return None

    lut_mtime = None
    if lut is not None:
        try:
            lut_mtime = lut.stat().st_mtime_ns
        except OSError:
            pass
    return {
        "color_profile_used": profile,
        "lut_path": str(lut) if lut is not None else None,
        "lut_mtime_ns": lut_mtime,
        "sources": [[f, mtime(f)] for f in all_files(rec)],
        "params_version": PARAMS_VERSION,
        **({"sphere": True} if sphere.is_sphere(rec) else {}),
        **({"lenses": rec.media[0].lenses.model_dump(mode="json")} if rec.media and rec.media[0].lenses else {}),
        **({"says": "bt709"} if marked(rec) else {}),  # left out for the others, so theirs stay good
    }


def _is_fresh(proxy: Path, rec: Recording, sig: dict) -> bool:
    if not proxy.exists():
        return False
    try:
        made = json.loads(_sidecar(proxy).read_text(encoding="utf-8"))
        # the picture goes by the .cube in it, not by what the colour was called
        if {**made, "color_profile_used": None} != {**sig, "color_profile_used": None}:
            return False
    except (OSError, ValueError, TypeError):
        return False
    # `sig` has each file's own time, so one that changed is told by that. Which of the two is newer says nothing: a camera
    # whose clock runs ahead makes files that stay newer than any preview of them.
    return all(m is not None for _, m in sig["sources"])


def _write_sidecar(final: Path, sig: dict) -> None:
    side = _sidecar(final)
    tmp = side.with_name(f"{side.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        tmp.write_text(json.dumps(sig), encoding="utf-8")
        os.replace(tmp, side)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


_live_parts: set[str] = set()  # part files of encodes running in this process
_live_guard = threading.Lock()


def sweep_parts(proxies: Path) -> int:
    """Delete `*.part` files (pictures, and room sound's .flac) no encode of this process is writing: what a crash or a kill left
    behind (GBs each on a long set). Returns how many went."""
    n = 0
    with _live_guard:
        for part in Path(proxies).glob("*.part"):
            if str(part) not in _live_parts:
                try:
                    part.unlink()
                    n += 1
                except OSError:
                    pass
    return n


def make_proxy(rec: Recording, project_dir: Path, on_progress: ProgressFn) -> Path:
    proxies = Path(project_dir) / "proxies"
    proxies.mkdir(parents=True, exist_ok=True)
    sweep_parts(proxies)
    final = proxies / f"{rec.id}.mp4"
    profile = profile_of(rec)
    sig = _signature(rec, profile, None)
    # one made with its colour in it, as they all once were, is as good while that is still its colour
    if _is_fresh(final, rec, sig) or _is_fresh(final, rec, _signature(rec, profile, rec_lut(rec))):
        return final
    # Unique part name per call: concurrent encodes of one recording never share a file.
    part = proxies / f"{rec.id}.{uuid.uuid4().hex[:8]}.mp4.part"
    with _live_guard:
        _live_parts.add(str(part))
    concat_list = write_concat_list(rec, proxies / f"{rec.id}.concat.txt")

    def encode(hw_decode: bool) -> None:
        if rec.media and rec.media[0].lenses is not None:
            try:
                return stitch(rec, part, hw_decode, lambda f: on_progress(f, "Making the preview"))
            except TurnFailed as exc:
                raise FFmpegError(str(exc)) from exc
        cmd = build_proxy_command(rec, part, concat_list, hw_decode)
        run_ffmpeg(cmd, rec.duration_s, lambda f: on_progress(f, "Making the preview"))

    try:
        if hw_decodable(rec):
            try:
                encode(True)
            except FFmpegError as exc:  # the hardware decoder would not start (or gave up): software
                log.warning("proxy %s: hardware decode failed, encoding in software: %s",
                            rec.id, exc.stderr_tail[-300:])
                encode(False)
        else:
            encode(False)
        # Rename + sidecar are one unit, so the sidecar always describes the file beside it;
        # a crash in between leaves no sidecar, which reads as stale.
        with _commit_lock(final):
            _sidecar(final).unlink(missing_ok=True)
            part.replace(final)
            _write_sidecar(final, sig)
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    finally:
        with _live_guard:
            _live_parts.discard(str(part))
    return final
