"""Room sound from its own recorder: a Zoom (or any audio recorder) left in the room.

A `RoomSound` (project/models.py) is a row beside the cameras, sound only. This module holds everything
that is particular to one:

- reading the files: which can be room sound (`room_files`), which are parts of one take (`join_parts`:
  recorders start a new file at 2 or 4 GB), which are its tracks (`group_takes`: a Zoom writes its own mics,
  its inputs and its mix as files side by side, by one clock), and which pairs of channels there are to pick
  from (`channel_choices`, named from the file's own track names where it has them);
- which of a take's tracks are heard (`choose_tracks`): the room mics, never the music again. Whether a track
  is the music is heard against it when the take is synced (boothsync.sync.take);
- the sound itself (`make_room_audio`): the picked pair or the tracks that are on, the parts joined, brought
  to just under full scale and written as `proxies/<id>.flac`. The preview, the waveform, the MP4 and the crowd bed play this
  file; the XMLs point at the original (export/room_file.py). The original is only ever read;
- `sound_view(project)`: the project as the sound code sees it, each room sound standing among the cameras
  as a camera with sound and no picture, first in line. Only code about sound asks for it: the edit, the
  picture and the colours read `project.cameras` and never meet one.
"""
from __future__ import annotations

import json
import logging
import math
import os
import re
import struct
import subprocess
import tempfile
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from hashlib import sha1
from pathlib import Path
from xml.etree import ElementTree as ET

import numpy as np

from boothsync.media import proxy as proxy_mod
from boothsync.media.concat import CHAPTER_TIMELINE_AF, write_concat_list
from boothsync.media.ffmpeg import FFmpegError, run_ffprobe
from boothsync.media.gopro import natural_key
from boothsync.media.probe import probe_file
from boothsync.project.models import Camera, ChannelChoice, MediaInfo, Project, Recording, RoomSound, RoomTrack

log = logging.getLogger(__name__)

AUDIO_EXTS = frozenset({".wav", ".bwf", ".mp3", ".m4a", ".aac", ".aif", ".aiff", ".flac"})
SPEED_OF_SOUND = 343.0
SOUND_SR = 48000
PEAK_DB = -1.0  # where the loudest moment is brought to
KEEP_DB = -12.0  # ... only when it is under this, or over full scale (32-bit float): else the file's own level
MAX_GAIN_DB = 80.0
DEAD_DB = -90.0  # a file whose loudest sample is under this has nothing on it: not turned up
AUDIO_VERSION = 1  # part of the derived file's signature: raise it when the same input would sound different

# Recorders start a new file when one reaches 2 or 4 GB (each maker rounds its own way).
SPLIT_SIZES = (2_000_000_000, 2**31, 4_000_000_000, 2**32)
SPLIT_NEAR = 0.03
CLOCK_NEAR_S = 0.1  # by the file's own sample clock (BWF time reference): the next part starts where the last ended


# -- the project as the sound code sees it --------------------------------------


def room_ids(project: Project) -> set[str]:
    return {r.id for r in project.room_sounds}


def find_room(project: Project, room_id: str | None) -> RoomSound | None:
    return next((r for r in project.room_sounds if r.id == room_id), None)


def sound_rows(project: Project) -> list[Camera | RoomSound]:
    """Every row whose recordings are synced to the music: the room sounds, then the cameras."""
    return [*project.room_sounds, *project.cameras]


def own_rows(project: Project) -> list[Camera | RoomSound]:
    """The rows with files of their own: another angle of a 360 camera has its first one's."""
    return [r for r in sound_rows(project) if getattr(r, "angle_of", None) is None]


def row_name(row: Camera | RoomSound) -> str:
    """What a row's sound and files go by: a 360 camera's own name, not its first angle's."""
    return getattr(row, "source", None) or row.label


def has_audio_file(rec: Recording) -> bool:
    return bool(rec.proxy_path) and Path(rec.proxy_path).is_file()


def sound_view(project: Project, originals: bool = False) -> Project:
    """The project with each room sound among its cameras, first: what code about sound reads. A room
    recording's file is the one made from it (`make_room_audio`) once that is there, or with `originals`
    always the recorder's own. Its distance is in its place on the master. The same project comes back
    when it has no room sound, or is such a view already."""
    ids = room_ids(project)
    if not ids or any(c.id in ids for c in project.cameras):
        return project
    sync = dict(project.sync)
    cams = []
    for room in project.room_sounds:
        late = room.mic_distance_m / SPEED_OF_SOUND
        recs = []
        for rec in room.recordings:
            if late and rec.id in sync:
                sync[rec.id] = sync[rec.id].model_copy(update={"nudge_s": sync[rec.id].nudge_s + late})
            if not originals and has_audio_file(rec) and rec.media:
                info = rec.media[0].model_copy(update={
                    "path": rec.proxy_path, "duration_s": rec.duration_s, "audio_channels": pair_count(rec),
                    "audio_sample_rate": SOUND_SR})
                rec = rec.model_copy(update={"files": [rec.proxy_path], "media": [info]})
            recs.append(rec)
        cams.append(Camera(id=room.id, label=room.label, recordings=recs))
    return project.model_copy(update={"cameras": [*cams, *project.cameras], "sync": sync})


# -- reading files ---------------------------------------------------------------


def room_files(paths: list[Path]) -> list[Path]:
    """The audio files at `paths` (folders looked through), each once, in the order a person counts them."""
    out: list[Path] = []
    for p in paths:
        if p.is_dir():
            out += sorted((f for f in p.rglob("*") if f.is_file() and f.suffix.lower() in AUDIO_EXTS
                           and not any(part.startswith(".") for part in f.relative_to(p).parts)),
                          key=lambda f: natural_key(str(f)))
        elif p.suffix.lower() in AUDIO_EXTS and not p.name.startswith("."):
            out.append(p)
    return list({f.resolve(): f for f in out}.values())


@dataclass
class RoomFile:
    path: Path
    info: MediaInfo
    size: int = 0
    # the file's own clock, in samples since midnight (BWF); None when it doesn't say
    clock: int | None = None
    started: datetime | None = None
    tracks: list[str] = field(default_factory=list)  # the names of its channels, "" where it has none


def read_room_file(path: Path) -> RoomFile:
    """FFmpegError when it can't be read or has no sound."""
    info = probe_file(path)
    if not info.has_audio or info.duration_s <= 0:
        raise FFmpegError(f"{path.name} has no sound.")
    data = run_ffprobe(path)
    audio = next(s for s in data["streams"] if s.get("codec_type") == "audio")
    tags = {k.lower(): v for d in (data.get("format", {}), audio) for k, v in (d.get("tags") or {}).items()}
    # a picture in the file (album art, or a video that was picked by mistake) is no part of a room sound
    info = info.model_copy(update={
        "width": 0, "height": 0, "fps": None, "video_codec": None, "variable_fps": False, "is_gopro": False,
        "audio_float": str(audio.get("sample_fmt", "")).startswith(("flt", "dbl")) and str(audio.get("codec_name", "")).startswith("pcm_f"),
    })
    try:
        clock = int(tags["time_reference"]) or None
    except (KeyError, ValueError):
        clock = None
    started = None
    try:
        started = datetime.fromisoformat(f"{tags['date']}T{tags['creation_time']}")
    except (KeyError, ValueError):
        pass
    return RoomFile(path, info, path.stat().st_size, clock, started, track_names(path, info.audio_channels or 0))


def track_names(path: Path, channels: int) -> list[str]:
    """The names the recorder gave the file's channels (the iXML chunk of a WAV), "" for one without."""
    names = [""] * channels
    raw = _ixml(path) if channels > 2 else None
    if raw is None:
        return names
    try:
        root = ET.fromstring(raw.rstrip(b"\x00 \r\n").decode("utf-8", "replace"))
    except ET.ParseError:
        return names
    for tr in root.iter("TRACK"):
        try:
            i = int(tr.findtext("INTERLEAVE_INDEX") or tr.findtext("CHANNEL_INDEX") or "") - 1
        except ValueError:
            continue
        if 0 <= i < channels:
            names[i] = (tr.findtext("NAME") or "").strip()
    return names


def _ixml(path: Path) -> bytes | None:
    """The iXML chunk of a WAV (RIFF, or RF64 / BW64 past 4 GB)."""
    try:
        with open(path, "rb") as fh:
            head = fh.read(12)
            if head[:4] not in (b"RIFF", b"RF64", b"BW64") or head[8:12] != b"WAVE":
                return None
            data_size = None
            while len(h := fh.read(8)) == 8:
                name, size = h[:4], struct.unpack("<I", h[4:])[0]
                if name == b"iXML":
                    return fh.read(min(size, 1 << 20))
                if name == b"ds64":
                    body = fh.read(size + size % 2)
                    data_size = struct.unpack("<Q", body[8:16])[0]
                    continue
                if name == b"data" and size == 0xFFFFFFFF and data_size is not None:
                    size = data_size
                fh.seek(size + size % 2, os.SEEK_CUR)
    except (OSError, struct.error):
        pass
    return None


_SIDE = re.compile(r"(?:^|[^a-z])(?:tr|mix|st|stereo)?[ _-]*([lr])$", re.IGNORECASE)
_NUMBER = re.compile(r"(\d+)$")


def _pair_label(a: str, b: str | None, first: int) -> str:
    if b is None:
        n = _NUMBER.search(a)
        return f"Mic {n.group(1) if n else first + 1}"
    sa, sb = _SIDE.search(a), _SIDE.search(b)
    if sa and sb and (sa.group(1) + sb.group(1)).lower() == "lr":
        return "Stereo mix"
    na, nb = _NUMBER.search(a), _NUMBER.search(b)
    if na and nb:
        return f"Mics {na.group(1)}\u2013{nb.group(1)}"
    return f"Mics {first + 1}\u2013{first + 2}"


def channel_choices(tracks: list[str]) -> list[ChannelChoice]:
    """The pairs to pick from in a file with these channels; [] for one or two (nothing to pick)."""
    if len(tracks) <= 2:
        return []
    out = []
    for i in range(0, len(tracks), 2):
        b = tracks[i + 1] if i + 1 < len(tracks) else None
        out.append(ChannelChoice(first=i, count=1 if b is None else 2, label=_pair_label(tracks[i], b, i)))
    labels = [c.label for c in out]
    if len(set(labels)) < len(labels):  # two with one name: by their place in the file
        out = [c.model_copy(update={"label": _pair_label("", "" if c.count == 2 else None, c.first)}) for c in out]
    return out


# -- parts of one take ------------------------------------------------------------


def _shape(name: str) -> str:
    return re.sub(r"\d+", "#", Path(name).stem.lower())


def part_folders(a: Path, b: Path) -> bool:
    """Whether two files' folders hold parts of one recording: the same one, or the folders a recorder makes beside each
    other, one for each part (a Zoom H5studio's 261231_210000 and 261231_210000_001)."""
    if a.parent == b.parent:
        return True
    x, y = _RECORDER.match(a.parent.name), _RECORDER.match(b.parent.name)
    return bool(a.parent.parent == b.parent.parent and x and y and x["take"].lower() == y["take"].lower())


def _same_kind(a: RoomFile, b: RoomFile) -> bool:
    return (track_token(a.path) == track_token(b.path) and part_folders(a.path, b.path) and a.path.suffix.lower() == b.path.suffix.lower()
            and a.info.audio_sample_rate == b.info.audio_sample_rate
            and a.info.audio_channels == b.info.audio_channels and a.info.bit_depth == b.info.bit_depth)


def _next_name(a: str, b: str) -> bool:
    """Whether `b` counts on from `a`: the same name, with one of its numbers one higher (or a first part
    without a number: REC.WAV, REC_2.WAV)."""
    na, nb = natural_key(Path(a).stem), natural_key(Path(b).stem)
    if len(na) == len(nb):
        diff = [(x, y) for x, y in zip(na, nb) if x != y]
        return len(diff) == 1 and diff[0][0][0] == 0 == diff[0][1][0] and diff[0][1][1] - diff[0][0][1] == 1
    m = re.fullmatch(re.escape(Path(a).stem) + r"[ _\-.(]*0*[12]\)?", Path(b).stem, re.IGNORECASE)
    return m is not None


def is_full(size: int) -> bool:
    """Whether a file is as big as recorders let one get."""
    return any(abs(size - s) <= SPLIT_NEAR * s for s in SPLIT_SIZES)


def follows(a: RoomFile, b: RoomFile) -> bool:
    """Whether `b` is the next part of the take `a` is from. By the files' own clock when both say;
    else `a` is as big as a file gets and `b`'s name counts on from it. Two separate takes (a stop, then
    a start) are never joined: their gap would put the second one out of time."""
    if not _same_kind(a, b):
        return False
    if a.clock is not None and b.clock is not None and a.info.audio_sample_rate:
        gap = (b.clock - a.clock) / a.info.audio_sample_rate - a.info.duration_s
        day = 86400.0
        return abs((gap + day / 2) % day - day / 2) <= CLOCK_NEAR_S
    if a.path.parent != b.path.parent:
        return is_full(a.size) and _next_name(a.path.parent.name, b.path.parent.name)
    return is_full(a.size) and _next_name(a.path.name, b.path.name)


def join_parts(files: list[RoomFile]) -> list[list[RoomFile]]:
    """The files as takes, each a list of its parts in order."""
    left = sorted(files, key=lambda f: natural_key(str(f.path)))
    takes: list[list[RoomFile]] = []
    while left:
        take = [left.pop(0)]
        while (nxt := next((f for f in left if follows(take[-1], f)), None)) is not None:
            left.remove(nxt)
            take.append(nxt)
        while (prev := next((f for f in left if follows(f, take[0])), None)) is not None:
            left.remove(prev)
            take.insert(0, prev)
        takes.append(take)
    return takes


# -- tracks of one take -------------------------------------------------------------

# how recorders end the name of a take's file: 122326_163110_Mic, 122326_163110_Tr1_2, 122326_163110_TrLR, ZOOM0001_LR,
# with a part's number after it when a long take was cut (_0002)
_TRACK = re.compile(r"^(?P<base>.+)[ _-](?P<track>(?:tr(?:ack)?[ _-]?)?(?:lr|mic|ms|xy|bu)|tr(?:ack)?[ _-]?\d{1,2}(?:[_-]\d{1,2})?)"
                    r"(?:[ _-]\d{3,4})?$", re.IGNORECASE)
TAKE_NEAR_S = 0.05  # a take's files start and stop together


def _split_name(path: str | Path) -> tuple[str, str]:
    """(the take's name, the track's) in a file's name; the track is "" when the name has none."""
    stem = Path(path).stem
    m = _TRACK.match(stem)
    return (m["base"], m["track"]) if m else (stem, "")


def take_name(path: str | Path) -> str:
    return _split_name(path)[0]


def track_token(path: str | Path) -> str:
    return _split_name(path)[1].lower()


# a take named by the recorder itself: a date and time (Zoom H5studio), ZOOM0001 (Zoom), TASCAM_0001 (Tascam)
# with a part's number after it when a long take was cut (ZOOM0001-0002)
_RECORDER = re.compile(r"^(?P<take>\d{6}[ _-]\d{6}|(?:zoom|tascam)[ _-]?\d{4})(?:[ _-]\d{3,4})?$", re.IGNORECASE)


def is_recorder_name(path: str | Path) -> bool:
    """A name only a sound recorder gives, never a song's: that file is the room, however short."""
    return bool(_RECORDER.match(take_name(path)))


def _kind(name: str) -> str:
    """mic (the recorder's own), lr (its left and right, or its mix), backup, input."""
    t = re.sub(r"^tr(ack)?[ _-]?", "", name.lower())
    return {"mic": "mic", "ms": "mic", "xy": "mic", "lr": "lr", "bu": "backup"}.get(t, "input")


def _track_label(track: RoomTrack, has_mic: bool) -> str:
    kind = _kind(track.name)
    if kind == "mic":
        return "Room mics"
    if kind == "backup":
        return "Backup"
    if kind == "lr":
        return "Recorder's mix" if has_mic else "Left and right"
    n = re.findall(r"\d+", track.name)
    if len(n) == 1 and len(n[0]) == 2 and n[0][0] != "0" and (track.media[0].audio_channels or 2) == 2:
        n = list(n[0])  # Tr12: inputs 1 and 2 on a Zoom H6
    return f"Inputs {int(n[0])}\u2013{int(n[1])}" if len(n) == 2 else f"Input {int(n[0])}" if n else "Sound"


def same_take(a: list[RoomFile], b: list[RoomFile]) -> bool:
    """Whether two takes' files are tracks of one: the same name but for the track's, in one folder, started
    and stopped together."""
    x, y = a[0], b[0]
    (base_a, ta), (base_b, tb) = _split_name(x.path), _split_name(y.path)
    if not ta or not tb or ta.lower() == tb.lower() or base_a.lower() != base_b.lower() or x.path.parent != y.path.parent:
        return False
    if any((f.info.audio_channels or 2) > 2 for f in (x, y)):  # its own channels to pick from
        return False
    rate = x.info.audio_sample_rate
    if x.clock is not None and y.clock is not None and rate and rate == y.info.audio_sample_rate:
        if abs(x.clock - y.clock) / rate > TAKE_NEAR_S:
            return False
    return abs(sum(f.info.duration_s for f in a) - sum(f.info.duration_s for f in b)) <= TAKE_NEAR_S


def group_takes(takes: list[list[RoomFile]]) -> list[list[list[RoomFile]]]:
    """Takes (each its parts in order) put together where they are the tracks of one."""
    out: list[list[list[RoomFile]]] = []
    for take in takes:
        home = next((g for g in out if same_take(g[0], take)), None)
        if home is None:
            out.append([take])
        else:
            home.append(take)
    return out


def choose_tracks(rec: Recording) -> None:
    """Names the take's tracks and, until the user chose, turns on the ones to hear: the recorder's own mics;
    without them what else heard the room. Never one that is the music, unless there is nothing else."""
    kinds = [_kind(t.name) for t in rec.tracks]
    has_mic = "mic" in kinds or ("input" in kinds and any(t.music for t in rec.tracks if _kind(t.name) == "lr"))
    for t in rec.tracks:
        t.label = _track_label(t, has_mic)
    by_kind = {k: [t for t in rec.tracks if _kind(t.name) == k and not t.music and not t.silent]
               for k in ("mic", "lr", "input", "backup")}
    if not rec.tracks_set or not any(t.on for t in rec.tracks):
        # with mics of its own, a recorder's left and right is its mix: the mics and the inputs together
        order = ("mic", "input", "lr", "backup") if has_mic else ("lr", "mic", "input", "backup")
        on = next((by_kind[k] for k in order if by_kind[k]), None)
        if on is None:  # only the music, or nothing: the mix has what little of the room there is
            alive = [t for t in rec.tracks if not t.silent] or rec.tracks
            on = [next((t for t in alive if _kind(t.name) == "lr"), alive[0])]
        elif _kind(on[0].name) != "input":
            on = on[:1]
        for t in rec.tracks:
            t.on = any(t is x for x in on)
    use_heard(rec)


def use_heard(rec: Recording) -> None:
    """`files` and `media` follow the first track that is on."""
    first = next((t for t in rec.tracks if t.on), None)
    if first is not None:
        rec.files, rec.media = list(first.files), list(first.media)


def _as_track(take: list[RoomFile]) -> RoomTrack:
    return RoomTrack(name=_split_name(take[0].path)[1], label="", files=[str(f.path) for f in take],
                     media=[f.info for f in take])


def _as_take(rec: Recording) -> list[RoomFile]:
    """A recording that is in the project already, to compare new files with (its files may be away)."""
    files, media = (rec.tracks[0].files, rec.tracks[0].media) if rec.tracks else (rec.files, rec.media)
    return [RoomFile(Path(f), m) for f, m in zip(files, media)]


def add_tracks(rec: Recording, takes: list[list[RoomFile]]) -> bool:
    """More tracks of the take `rec` is, added to it. False when it had them all."""
    if not rec.tracks:
        rec.tracks = [RoomTrack(name=_split_name(rec.files[0])[1], label="", files=list(rec.files), media=list(rec.media), on=True)]
    had = {t.name.lower() for t in rec.tracks}
    fresh = [_as_track(t) for t in takes if track_token(t[0].path) not in had]
    rec.tracks = sorted([*rec.tracks, *fresh], key=lambda t: natural_key(t.name))
    choose_tracks(rec)
    return bool(fresh)


def home_of(project: Project, takes: list[list[RoomFile]]) -> tuple[RoomSound, Recording] | None:
    """The recording in the project that `takes` are more tracks of."""
    return next(((room, rec) for room in project.room_sounds for rec in room.recordings
                 if rec.media and any(same_take(_as_take(rec), t) for t in takes)), None)


def heard_tracks(rec: Recording) -> list[Recording]:
    """What is heard of a recording, each track as a recording of its own; the recording itself when it has
    no tracks to choose from."""
    on = [t for t in rec.tracks if t.on]
    return [rec.model_copy(update={"files": t.files, "media": t.media, "tracks": []}) for t in on] or [rec]


def heard_key(rec: Recording) -> tuple:
    """Changes when other sound of it is heard."""
    return (rec.audio_pair, [h.files for h in heard_tracks(rec)])


def only_music(room: RoomSound | None) -> bool:
    """Whether all that is heard of a room sound is the music itself."""
    return room is not None and bool(room.recordings) and all(
        r.tracks and all(t.music for t in r.tracks if t.on) for r in room.recordings)


def rec_id(path: str | Path) -> str:
    return sha1(str(Path(path).resolve()).encode()).hexdigest()[:12]


def take_recording(*takes: list[RoomFile]) -> Recording:
    """A take as a recording: its parts, or with several takes its tracks side by side."""
    take = takes[0]
    rec = Recording(id=rec_id(take[0].path), files=[str(f.path) for f in take], media=[f.info for f in take],
                    duration_s=sum(f.info.duration_s for f in take))
    if (take[0].info.audio_channels or 2) <= 2:
        rec.tracks = sorted((_as_track(t) for t in takes), key=lambda t: natural_key(t.name))
        choose_tracks(rec)
    return rec


def new_room(take: list[RoomFile], taken: set[str], *tracks: list[RoomFile]) -> RoomSound:
    """A row for a take (`tracks`: its other tracks), named after its file."""
    base = (_split_name(take[0].path)[0] if tracks else take[0].path.stem).strip() or "Room"
    label, n = base, 2
    while label in taken:
        label, n = f"{base} ({n})", n + 1
    return RoomSound(id=uuid.uuid4().hex[:8], label=label, recordings=[take_recording(take, *tracks)],
                     channels=channel_choices(take[0].tracks))


# -- its sound, ready to play ------------------------------------------------------


def pair_count(rec: Recording) -> int:
    """Channels in the picked pair: 2, or 1 (a mono file, or a lone last channel). Of several tracks, the most."""
    if any(t.on for t in rec.tracks):
        return max(min(2, t.media[0].audio_channels or 2) for t in rec.tracks if t.on)
    total = (rec.media[0].audio_channels if rec.media else None) or 2
    return max(1, min(2, total - rec.audio_pair))


def pair_filter(rec: Recording, mono: bool = False) -> str | None:
    """ffmpeg's `pan` for the picked pair of a file with more than two channels (None: the file as it is)."""
    total = (rec.media[0].audio_channels if rec.media else None) or 2
    if total <= 2:
        return None
    p = rec.audio_pair
    if pair_count(rec) == 1:
        return f"pan=mono|c0=c{p}"
    return f"pan=mono|c0=0.5*c{p}+0.5*c{p + 1}" if mono else f"pan=stereo|c0=c{p}|c1=c{p + 1}"


def _read_command(rec: Recording, tmp: Path, gain: float = 0.0) -> list[str]:
    """ffmpeg reading what is heard of the recording: its parts joined, its tracks added together."""
    heard = heard_tracks(rec)
    count = pair_count(rec)
    volume = [f"volume={gain}dB:precision=float"] if gain else []
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-copyts"]
    for i, h in enumerate(heard):
        lst = write_concat_list((Path(f).resolve() for f in h.files), tmp / f"concat{i}.txt")
        cmd += ["-f", "concat", "-safe", "0", "-i", str(lst)]
    if len(heard) == 1:
        af = [x for x in (pair_filter(rec), CHAPTER_TIMELINE_AF, *volume) if x]
        cmd += ["-map", "0:a:0", "-vn", "-af", ",".join(af)]
    else:
        legs = []
        for i, h in enumerate(heard):
            mono = (h.media[0].audio_channels or 2) == 1
            pan = "pan=stereo|c0=c0|c1=c0" if mono else "pan=stereo|c0=c0|c1=c1"
            af = [CHAPTER_TIMELINE_AF, f"aresample={SOUND_SR}", "aformat=sample_fmts=fltp", *([pan] if count == 2 else [])]
            legs.append(f"[{i}:a:0]{','.join(af)}[t{i}]")
        mix = [f"amix=inputs={len(heard)}:duration=longest:normalize=0", *volume]
        cmd += ["-filter_complex", ";".join([*legs, "".join(f"[t{i}]" for i in range(len(heard))) + ",".join(mix) + "[out]"]),
                "-map", "[out]"]
    return [*cmd, "-ac", str(count), "-ar", str(SOUND_SR)]


def _stream(cmd: list[str], each: Callable[[bytes], None]) -> None:
    with tempfile.TemporaryFile() as err:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=err)
        assert proc.stdout is not None
        try:
            while chunk := proc.stdout.read(1 << 20):
                each(chunk)
        except BaseException:
            proc.kill()
            proc.wait()
            raise
        finally:
            proc.stdout.close()
        if proc.wait() != 0:
            err.seek(0)
            raise FFmpegError(err.read().decode("utf-8", "replace")[-2000:])


def gain_for(peak: float) -> float:
    """The gain (dB) that brings a peak (linear) to PEAK_DB; 0 where the file's own level will do."""
    if not math.isfinite(peak) or peak <= 10 ** (DEAD_DB / 20):
        return 0.0
    db = 20 * math.log10(peak)
    if KEEP_DB <= db <= 0.0:
        return 0.0
    return round(min(MAX_GAIN_DB, PEAK_DB - db), 2)


def audio_path(project_dir: Path, rec: Recording) -> Path:
    return Path(project_dir) / "proxies" / f"{rec.id}.flac"


def make_room_audio(rec: Recording, project_dir: Path, on_progress: Callable[[float, str], None]) -> tuple[Path, float]:
    """The recording's sound as one file (module docstring): (its path, the gain it was given, dB). Kept
    as it is when it was already made from these files and this pair."""
    final = audio_path(project_dir, rec)
    final.parent.mkdir(parents=True, exist_ok=True)
    side = final.with_name(final.name + ".json")
    sig = {"sources": [[f, Path(f).stat().st_mtime_ns, Path(f).stat().st_size] for h in heard_tracks(rec) for f in h.files],
           "pair": rec.audio_pair, "version": AUDIO_VERSION}
    try:
        kept = json.loads(side.read_text(encoding="utf-8"))
        if final.is_file() and kept.get("sig") == sig and math.isfinite(kept["gain_db"]):
            return final, float(kept["gain_db"])
    except (OSError, ValueError, KeyError, TypeError):
        pass
    part = final.with_name(f"{rec.id}.{uuid.uuid4().hex[:8]}.flac.part")
    total = max(1.0, rec.duration_s * SOUND_SR * pair_count(rec) * 4)
    done = 0
    peak = 0.0

    def tell(n: int, base: float) -> None:
        nonlocal done
        done += n
        on_progress(base + 0.5 * min(1.0, done / total), "Preparing the sound")

    def hear(chunk: bytes) -> None:
        nonlocal peak
        # chunks are whole samples but for a short read at the end of the pipe: the odd bytes carry on
        buf = hear.rest + chunk
        usable = len(buf) - len(buf) % 4
        hear.rest = buf[usable:]
        x = np.frombuffer(buf[:usable], dtype="<f4")
        x = x[np.isfinite(x)]  # a float file can hold a broken sample: one infinity isn't how loud it is
        if len(x):
            peak = max(peak, float(np.abs(x).max()))
        tell(len(chunk), 0.0)

    hear.rest = b""
    with proxy_mod._live_guard:
        proxy_mod._live_parts.add(str(part))
    try:
        with tempfile.TemporaryDirectory(prefix="boothsync-room-") as tmp:
            _stream([*_read_command(rec, Path(tmp)), "-f", "f32le", "pipe:1"], hear)
            gain = gain_for(peak)
            done = 0
            cmd = _read_command(rec, Path(tmp), gain)
            # -progress on the pipe: the file itself goes to disk
            _stream([*cmd, "-c:a", "flac", "-sample_fmt", "s16", "-f", "flac", "-progress", "pipe:1", str(part)],
                    lambda chunk: _said(chunk, rec.duration_s, on_progress))
        side.unlink(missing_ok=True)
        os.replace(part, final)
        tmp_side = side.with_name(f"{side.name}.{uuid.uuid4().hex[:8]}.tmp")
        tmp_side.write_text(json.dumps({"sig": sig, "gain_db": gain}), encoding="utf-8")
        os.replace(tmp_side, side)
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    finally:
        with proxy_mod._live_guard:
            proxy_mod._live_parts.discard(str(part))
    on_progress(1.0, "Preparing the sound")
    return final, gain


def with_room_audio(project: Project, project_dir: Path, room_id: str | None) -> Project:
    """The project with the sound file of room sound `room_id` there to read: the job that makes it on
    import may not be done, or its file may have been cleared. A file that can't be read is left as it is
    (the export says so)."""
    room = find_room(project, room_id)
    if room is None or all(has_audio_file(r) for r in room.recordings):
        return project
    recs = []
    for rec in room.recordings:
        if not has_audio_file(rec):
            try:
                path, gain = make_room_audio(rec, project_dir, lambda _f, _m="": None)
                rec = rec.model_copy(update={"proxy_path": str(path), "audio_gain_db": gain})
            except (FFmpegError, OSError):
                log.warning("couldn't prepare the room sound %s", room.label, exc_info=True)
        recs.append(rec)
    mine = room.model_copy(update={"recordings": recs})
    return project.model_copy(update={"room_sounds": [mine if r.id == room.id else r for r in project.room_sounds]})


def _said(chunk: bytes, seconds: float, on_progress: Callable[[float, str], None]) -> None:
    at = re.findall(rb"out_time_us=(\d+)", chunk)
    if at:
        on_progress(0.5 + 0.5 * min(1.0, int(at[-1]) / 1e6 / max(1e-6, seconds)), "Preparing the sound")
