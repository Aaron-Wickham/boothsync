"""One set's project, made from the event it was part of: its piece of the music, each recording's place on that piece,
and the event's previews and footage checks, shared so that nothing is made or looked at twice.

The recordings themselves are only pointed at, as in any project, and the event is never changed by what happens in a set.
"""
from __future__ import annotations

import ctypes
import json
import os
import shutil
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Literal

from boothsync import angles
from boothsync.event import PLACED, cameras_on
from boothsync.media.ffmpeg import run_ffmpeg, run_ffprobe
from boothsync.project.models import EventSet, FromEvent, MediaInfo, Project, Recording, SyncResult
from boothsync.project.sync_state import current_result, master_stamp
from boothsync.sync.review import review_camera
from boothsync.sync.service import to_master

AS_IT_IS = {"pcm_f32": "pcm_f32le", "pcm_f64": "pcm_f64le", "pcm_s32": "pcm_s32le"}  # more than a FLAC holds: kept as a WAV


class NeedsSpace(Exception):
    """This drive can't share a file between two folders: a copy takes as much room again, so the user is asked first."""


# -- the music -------------------------------------------------------------------


def lossless(src: Path) -> tuple[str, list[str]]:
    """(extension, how ffmpeg writes it) for a file that loses nothing of `src`."""
    audio = next(s for s in run_ffprobe(src)["streams"] if s.get("codec_type") == "audio")
    codec = str(audio.get("codec_name", ""))
    for starts, same in AS_IT_IS.items():
        if codec.startswith(starts):
            return ".wav", ["-c:a", same, "-rf64", "auto", "-f", "wav"]
    if str(audio.get("sample_fmt", "")).startswith(("s16", "u8")):
        return ".flac", ["-c:a", "flac", "-sample_fmt", "s16", "-f", "flac"]
    return ".flac", ["-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24", "-f", "flac"]


def cut_music(src: Path, info: MediaInfo, a: float, b: float, dest_stem: Path,
              progress: Callable[[float, str], None]) -> tuple[Path, float]:
    """[a, b] of the music as a file of its own, sample for sample, and where it really starts (on a sample)."""
    sr = info.audio_sample_rate or 48000
    first, last = round(a * sr), round(b * sr)
    ext, how = lossless(src)
    final = dest_stem.with_name(dest_stem.name + ext)
    final.parent.mkdir(parents=True, exist_ok=True)
    part = final.with_name(f".{uuid.uuid4().hex[:8]}{ext}.part")
    # a WAV can be opened in the middle; the others count their samples from the start
    jump = first // sr - 1 if src.suffix.lower() in (".wav", ".bwf") else 0
    if jump > 0:
        seek, trim = ["-copyts", "-ss", str(jump)], f"atrim=start_pts={first}:end_pts={last}"
    else:
        seek, trim = [], f"atrim=start_sample={first}:end_sample={last}"
    try:
        run_ffmpeg([*seek, "-i", str(src), "-map", "0:a:0", "-map_metadata", "-1", "-af", f"{trim},asetpts=PTS-STARTPTS", *how, str(part)],
                   (last - first) / sr, lambda f: progress(f, "Cutting the music"))
        os.replace(part, final)
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    return final, first / sr


# -- the sync --------------------------------------------------------------------


def shifted(res: SyncResult, by: float, master: MediaInfo) -> SyncResult:
    """The same placing on music that starts `by` seconds into the event's. Its drift, the user's nudge and what was
    said about it stay."""
    return res.model_copy(deep=True, update={
        "offset_s": res.offset_s - by,
        "windows": [w.model_copy(update={"offset_s": w.offset_s - by}) for w in res.windows],
        **master_stamp(master),
    })


# -- the project -----------------------------------------------------------------


def _inside(event: Project, recs: list[Recording], a: float, b: float) -> list[Recording]:
    """The recordings with something in [a, b] of the music."""
    out = []
    for rec in recs:
        sync = current_result(event, rec.id)
        if sync is not None and sync.status in PLACED and to_master(sync, 0.0) < b and to_master(sync, rec.duration_s) > a:
            out.append(rec.model_copy(deep=True))
    return out


def set_project(event: Project, s: EventSet, master: MediaInfo, a: float, base: Project) -> Project:
    """`base` (a new, empty project) as this set: `master` is its music, which starts at `a` of the event's."""
    b = a + master.duration_s
    on = cameras_on(event, s)
    cams = [c.model_copy(deep=True, update={"recordings": _inside(event, c.recordings, a, b)}) for c in event.cameras if c.id in on]
    rooms = [r.model_copy(deep=True, update={"recordings": recs}) for r in event.room_sounds if (recs := _inside(event, r.recordings, a, b))]
    here = [rec.id for row in [*cams, *rooms] for rec in row.recordings]
    sets = sorted(event.event.sets, key=lambda x: (x.start, x.end)) if event.event is not None else []
    sync = {rid: shifted(current_result(event, rid), a, master) for rid in here}
    out = base.model_copy(deep=True, update={
        "master_audio": master,
        "settings": event.settings.model_copy(deep=True),
        "cameras": cams,
        "room_sounds": rooms,
        "sync": sync,
        "vertical_framing": {k: v.model_copy(deep=True) for k, v in event.vertical_framing.items() if k in on},
        "from_event": FromEvent(event_id=event.id, event_name=event.name, set_id=s.id,
                                order=next((i for i, x in enumerate(sets) if x.id == s.id), 0), zero_s=s.start - a, end_s=s.end - a, from_s=a,
                                placed={rid: (r.offset_s, r.nudge_s, r.drift_ppm) for rid, r in sync.items()}),
    })
    for row in [*out.cameras, *out.room_sounds]:  # a clip that overlapped one this set hasn't got no longer does
        out.sync.update(review_camera(row, out.sync))
    angles.settle(out)  # a 360 camera whose first angle isn't in this set: the next one takes its place
    return out


# -- previews and footage checks -------------------------------------------------


def _clone(src: Path, dest: Path) -> None:
    """A copy that shares the file's room on the drive until one of them changes (APFS)."""
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.clonefile(os.fsencode(src), os.fsencode(dest), 0) != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), str(dest))


def share(src: Path, dest: Path, copy_ok: bool) -> Literal["clone", "link", "copy"]:
    """`src` at `dest` too, without taking its room again where the drive can do that. Removing or replacing one leaves
    the other as it was."""
    src.stat()  # a file that isn't there is said as that
    try:
        _clone(src, dest)
        return "clone"
    except (OSError, AttributeError):
        pass
    try:
        os.link(src, dest)
        return "link"
    except OSError:
        pass
    if not copy_ok:
        raise NeedsSpace(str(dest))
    shutil.copy2(src, dest)
    return "copy"


def _bring_check(src: Path, dest: Path, was_ns: int, now_ns: int, rec_id: str) -> None:
    """A footage or people check of the event's preview, as one of the shared preview. One of an older preview stays behind."""
    try:
        doc = json.loads(src.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    if doc.get("proxy_mtime_ns") != was_ns:
        return
    if "motion" in doc:  # the footage check says which picture it saw: it is still that one
        doc["picture_ns"] = doc.get("picture_ns") or (was_ns if was_ns != now_ns else None)
    doc |= {"proxy_mtime_ns": now_ns, "rec_id": rec_id}
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(doc), encoding="utf-8")


def bring_files(out: Project, event: Project, event_dir: Path, set_dir: Path, copy_ok: bool) -> None:
    """Every preview the set uses in its own folder, with what was found in it. A preview that isn't there yet is
    left out, and made when the set is opened."""
    (set_dir / "proxies").mkdir(parents=True, exist_ok=True)
    times: dict[str, tuple[int, int]] = {}
    for row in [*out.cameras, *out.room_sounds]:
        for rec in row.recordings:
            if not rec.proxy_path:
                continue
            src = Path(rec.proxy_path)
            dest = set_dir / "proxies" / src.name
            if src.name not in times:  # the angles of a 360 camera have one between them
                if not src.is_file():
                    rec.proxy_path = None
                    continue
                share(src, dest, copy_ok)
                side = src.with_name(src.name + ".json")
                if side.is_file():
                    shutil.copy2(side, dest.with_name(side.name))
                times[src.name] = (src.stat().st_mtime_ns, dest.stat().st_mtime_ns)
            was, now = times[src.name]
            rec.proxy_path = str(dest)
            for kind in ("video", "people"):
                folder = Path("analysis") / kind
                _bring_check(event_dir / folder / f"{rec.id}.json", set_dir / folder / f"{rec.id}.json", was, now, rec.id)
            if rec.angle_of is None:  # where people are around a 360 camera is kept under its first angle's name
                lead = angles.lead_recording(event, rec.id)
                people = Path("analysis") / "people"
                for f in (event_dir / people).glob(f"{lead}-around*.json"):
                    name = rec.id + f.stem[len(lead):]
                    _bring_check(f, set_dir / people / f"{name}.json", was, now, name)
