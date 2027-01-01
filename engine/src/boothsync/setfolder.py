"""Sort a dropped set folder: the master audio, a camera per device, and the track files.

`sort_folder(root)` reads the folder (and its subfolders, skipping hidden ones and BoothSync's own
project folders), probes every audio and video file, and answers a plan for Import to show and
then carry out with the usual routes (master, cameras, their files, track files). Nothing is
changed here.

- Videos are grouped into cameras by the subfolder they sit in (relative to the dropped folder),
  then, within one folder, by the device that filmed them (its model, else GoPro or not) and its
  picture (size and frame rate), then by which one of two alike it was (`split_cameras`: its serial number,
  recordings at the same time, file numbers one camera can't have given, and where it stood). A camera is
  named after its subfolder, unless that is the dropped folder itself, a memory card's own (DCIM,
  100GOPRO) or one that holds two alike: then after its device ("GoPro 1", "iPhone").
- The master is the audio file whose name says so (master, mix, set, rec; not in brackets, as in a
  track's "(Extended Mix)") among those at least NAMED_SHARE as long as the longest audio, else the
  longest audio of at least MASTER_MIN_S. A video's own sound is never the master. When its recorder cut it into
  several files they are all in `parts`, and `path` is the first.
- A camera from a folder of finished videos (clips, exports, renders, ...) or from files lying beside
  the camera folders starts with `include` false: Import lists it unticked.
- Every other audio file shorter than TRACK_MAX_S is a track file (the user's own copy of a song
  played in the set); longer ones, and any a recorder named (122326_163110_Mic), are room sound (`rooms`),
  recorded in the room on its own recorder, and never the master while another audio file could be.
  A long file that is the master again is neither (`_master_again`: a shorter version made for an upload),
  and is counted in `left_out`.
  Each of `rooms` is one take: the files a recorder wrote side by side, or one after another, are one.
- A subfolder with nothing to import is named in `skipped`, with why ("empty", "no audio or video",
  or "not read": a name BoothSync leaves out, like proxies or exports).
"""
from __future__ import annotations

import os
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from functools import cached_property
from pathlib import Path

import numpy as np
from scipy.signal import butter, oaconvolve, sosfiltfilt

from boothsync.media.ffmpeg import FFmpegError, one_shot
from boothsync.media.camera_notes import camera_notes
from boothsync.media import insv
from boothsync.media.gopro import _VIDEO_EXTS, elsewhere, left_out, main_file, natural_key, parse_gopro_name
from boothsync.media.probe import CantUse, probe_file
from boothsync.media.view import STEADY_MIN_S, Views, same_place, views
from boothsync.music_parts import take_of
from boothsync.project.models import MediaInfo
from boothsync.room import RoomFile, group_takes, is_recorder_name, join_parts, read_room_file, take_name
from boothsync.trackfiles import AUDIO_EXT

MAX_FILES = 400  # read of each kind (audio, video): a big tracks folder never pushes the cameras out
MASTER_MIN_S = 10 * 60
NAMED_SHARE = 0.7  # a name wins the master only on audio at least this share of the longest one's length
TRACK_MAX_S = 15 * 60
OVERLAP_S = 2.0  # two files filmed at the same time for longer than this are from two cameras (clocks tell whole seconds)
LOOK_MAX = 24  # takes of one model looked at (a few frames of each): a folder of phone clips isn't worth the wait
PLACES_MAX = 4  # more places than this is a camera carried about, not a camera at each
RESTART_MAX = 10  # a later file with a lower number than this may be a new card, its count begun again
_AUDIO_EXT = AUDIO_EXT - _VIDEO_EXTS
# cameras that count every file they make, and the names Finder gives the second of two ("GX010024 2.MP4")
_COUNTED = re.compile(r"^(G[XHSP]\d{6}|GOPR\d{4}|DJI_.*\d{4}(_\w+)?|(IMG|MVI|DSC|DSCF|MAH|C|P|A\d{3}C)_?\d{3,8})$", re.IGNORECASE)
_SECOND = re.compile(r"(?: (?:copy ?)?\d{0,2}| ?\(\d{1,2}\)| copy)$", re.IGNORECASE)
_MASTER_NAME = re.compile(r"master|mix|(^|[^a-z])set([^a-z]|$)|rec(ording)?([^a-z]|$)", re.IGNORECASE)
# a version of the master made to post: "Night 014 - SoundCloud", "Night 014 (YouTube upload)"
_UPLOAD_NAME = re.compile(r"(?:^|[^a-z])(?:soundcloud|mixcloud|youtube|upload)(?:[^a-z]|$)", re.IGNORECASE)
# hearing whether a file is the master again: stretches of it looked for in the master, sample by sample
AGAIN_SR = 2000
AGAIN_BAND = (300.0, 900.0)  # Hz: above the bass, which a room leaves alike; here its echoes pull a mic's sound apart
AGAIN_S = 20.0
AGAIN_AT = (0.2, 0.5, 0.8)  # of its length; two of the three must be in the master
AGAIN_ALIKE = 0.8  # the same recording is ~1 after a limiter or an MP3, a mic in the room well under
AGAIN_ONE_PLACE = 0.99  # as alike somewhere else in the master: a plain tone, which says nothing
_BRACKETED = re.compile(r"\([^)]*\)|\[[^\]]*\]")  # "(Extended Mix)", "[Free DL]"
# folders of finished videos, not camera footage: shown, but not ticked. Whole words ("Edits",
# "final_export"), not parts of one ("Credit cam", "Shortcut")
_OUTPUT_DIR = re.compile(r"(?<![a-z])(clip|export|render|final|edit|output|reel|short)(s|ed)?(?![a-z])", re.IGNORECASE)
_CARD_DIR = re.compile(r"^(DCIM|\d{3}[A-Z_]+|MISC|100MEDIA)$", re.IGNORECASE)
_SKIP_DIRS = {"proxies", "analysis", "exports", "node_modules"}


class FolderError(Exception):
    pass


def _walk(root: Path) -> tuple[list[Path], list[Path], int, list[dict], list[str]]:
    """(audio files, video files, files past MAX_FILES of their kind, the subfolders skipped and why,
    what to do with each camera file of a kind BoothSync can't read)."""
    audio: list[Path] = []
    video: list[Path] = []
    refused: list[str] = []
    frames: set[Path] = set()  # folders of a clip kept as one file per frame, already named
    over = 0
    dirs: list[Path] = []
    not_read: list[Path] = []
    with_files: set[Path] = set()  # the folders holding a file, at any depth
    with_media: set[Path] = set()  # ... an audio or video file
    for dirpath, dirnames, filenames in os.walk(root):
        here = Path(dirpath)
        not_read += [here / d for d in dirnames if not d.startswith(".") and d.lower() in _SKIP_DIRS]
        dirnames[:] = sorted((d for d in dirnames if not d.startswith(".") and d.lower() not in _SKIP_DIRS), key=natural_key)
        dirs += [here / d for d in dirnames]
        for name in sorted(filenames, key=natural_key):
            if name.startswith("."):
                continue
            with_files.update([here, *here.parents])
            ext = Path(name).suffix.lower()
            if ext not in _VIDEO_EXTS and ext not in _AUDIO_EXT:
                if (why := elsewhere(here / name)) and not (ext == ".dng" and here in frames):
                    refused.append(why)
                    if ext == ".dng":
                        frames.add(here)
                continue
            with_media.update([here, *here.parents])
            if main_file(here / name) != here / name:  # read with another one, or a small copy of it
                continue
            kind = video if ext in _VIDEO_EXTS else audio
            if len(kind) >= MAX_FILES:
                over += 1
                continue
            kind.append(here / name)
    # a folder with nothing to import, named once (not each of its own subfolders)
    top = lambda d: d.parent == root or d.parent in with_media  # noqa: E731
    skipped = [{"folder": d.relative_to(root).as_posix(), "reason": "not read"} for d in not_read if top(d)]
    skipped += [{"folder": d.relative_to(root).as_posix(), "reason": "no audio or video" if d in with_files else "empty"}
                for d in dirs if d not in with_media and top(d)]
    return audio, video, over, sorted(skipped, key=lambda s: natural_key(s["folder"])), refused


def _pick(files: list[Path]) -> tuple[list[Path], list[Path], int, list[dict], list[str]]:
    """_walk's answer for files dropped by themselves: those, and nothing else in their folder."""
    seen = sorted({main for f in files if f.is_file() and (main := main_file(f))}, key=lambda f: natural_key(f.name))
    video = [f for f in seen if f.suffix.lower() in _VIDEO_EXTS]
    audio = [f for f in seen if f.suffix.lower() in _AUDIO_EXT]
    over = max(0, len(video) - MAX_FILES) + max(0, len(audio) - MAX_FILES)
    return audio[:MAX_FILES], video[:MAX_FILES], over, [], [
        f"{f.name} {why}." for f, why in left_out(files) if f.suffix.lower() not in _AUDIO_EXT]


def _probe_all(files: list[Path], refused: list[str]) -> dict[Path, MediaInfo]:
    """What each file is; one that can't be used as it is goes in `refused`, with what to do."""
    def one(f: Path) -> tuple[Path, MediaInfo | None]:
        try:
            return f, probe_file(f)
        except CantUse as exc:
            refused.append(f"{f.name} {exc.why}.")
            return f, None
        except (FFmpegError, OSError):
            return f, None

    with ThreadPoolExecutor(max_workers=6) as pool:
        return {f: info for f, info in pool.map(one, files) if info is not None}


def _device(info: MediaInfo) -> str:
    model = (info.camera_model or "").strip()
    if model:
        return model
    return "GoPro" if info.is_gopro else "Camera"


def _fps(info: MediaInfo) -> str:
    return f"{info.fps.num}/{info.fps.den}" if info.fps else "?"


def _short_device(device: str) -> str:
    d = device.lower()
    if "gopro" in d or d.startswith("hero"):
        return "GoPro"
    if "iphone" in d:
        return "iPhone"
    return device if device != "Camera" else "Cam"


@dataclass(eq=False)
class _Take:
    """One press of record: a file, or a GoPro's chapters (each carries the time the first one started)."""

    files: list[Path] = field(default_factory=list)
    serial: str | None = None
    start: float | None = None
    seconds: float = 0.0

    lengths: list[float] = field(default_factory=list)

    @property
    def number(self) -> tuple[str, int]:
        """(its name with the numbers out, the number the camera counts up)."""
        stem = _camera_stem(self.files[0])
        gopro = parse_gopro_name(stem + self.files[0].suffix)
        digits = re.findall(r"\d+", stem)
        return re.sub(r"\d+", "#", stem.lower()), gopro.file_no if gopro else int(digits[-1]) if digits else 0

    @property
    def counted(self) -> bool:
        return bool(_COUNTED.match(_camera_stem(self.files[0])))

    @cached_property
    def views(self) -> Views:
        return views(list(zip(self.files, self.lengths)))


def _camera_stem(f: Path) -> str:
    """The name the camera gave the file: "GX010024" of "GX010024 2.MP4", two cameras' files put in one folder."""
    bare = _SECOND.sub("", f.stem)
    return bare if _COUNTED.match(bare) else f.stem


def _at_once(a: _Take, b: _Take) -> bool:
    """Whether the two were being filmed at the same time, so by two cameras. Some cameras write when a file
    started and some when it ended: it has to hold either way. The same time to the second says nothing (a copy,
    or parts that all carry the first one's time)."""
    if a.start is None or b.start is None or a.start == b.start:
        return False
    from_start = min(a.start + a.seconds, b.start + b.seconds) - max(a.start, b.start)
    to_end = min(a.start, b.start) - max(a.start - a.seconds, b.start - b.seconds)
    return min(from_start, to_end) > OVERLAP_S


def _numbers_differ(a: _Take, b: _Take) -> bool:
    """Whether one camera can't have numbered both: it counts up as it goes, and gives no number twice. Two copies of
    one file (the same start and length) say nothing."""
    if not (a.counted and b.counted) or a.number[0] != b.number[0]:
        return False
    n, m = a.number[1], b.number[1]
    if n == m:
        return n > RESTART_MAX and a.files[0].stem != b.files[0].stem and (a.start != b.start or abs(a.seconds - b.seconds) > 0.5)
    if a.start is None or b.start is None or abs(a.start - b.start) <= OVERLAP_S:
        return False
    later, earlier = (n, m) if a.start > b.start else (m, n)
    return RESTART_MAX < later < earlier


def _follows(a: _Take, b: _Take) -> bool:
    """Whether the camera's very next file after one is the other."""
    return a.number[0] == b.number[0] and abs(a.number[1] - b.number[1]) == 1


def _by_place(todo: list[_Take]) -> list[list[_Take]]:
    """The takes of each fixed place, when what they see says more than one camera filmed them; else one list of all.
    One camera moved to another spot also sees two places, so its next file (by number) from a new one is still its."""
    long = [t for t in todo if t.seconds >= STEADY_MIN_S]
    if not 1 < len(long) <= LOOK_MAX:
        return [todo]
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda t: t.views, long))
    places: list[list[_Take]] = []
    for t in (t for t in long if t.views.steady):
        seen = [p for p in places if any(same_place(t.views, x.views) for x in p)]
        places = [p for p in places if p not in seen] + [[t, *(x for p in seen for x in p)]]
    if not 1 < len(places) <= PLACES_MAX or not all(
            same_place(x.views, y.views) is False for i, p in enumerate(places) for q in places[:i] for x in p for y in q):
        return [todo]
    # left for another place and came back, or two places neither of which leads on to the other: not one camera
    order = sorted((t for p in places for t in p), key=lambda t: t.number[1])
    where = [next(i for i, p in enumerate(places) if t in p) for t in order]
    moves = [(a, b) for a, b, i, j in zip(order, order[1:], where, where[1:]) if i != j]
    if len(moves) < len(places) and all(_follows(a, b) for a, b in moves):
        return [todo]
    return places


def split_cameras(files: list[Path], infos: dict[Path, MediaInfo], own_folder: bool = False) -> list[list[Path]]:
    """Files of one model and picture, a list per camera that filmed them. The serial number in the file says
    which (GoPro writes one). Without it, two files are from different cameras when they were filmed at the same
    time, when one camera can't have numbered both, or when they look out from two fixed places (boothsync.media.view)
    and it isn't one camera that was moved. The rest go with the camera that sees the same, else with the one whose
    file numbers they are nearest to. In a folder of its own (`own_folder`) the files stay one camera unless that
    can't be. Cameras are in the order of their serial numbers, so the same two get the same names every time, then
    of their first file."""
    takes: dict[tuple, _Take] = {}
    for f in files:
        info = infos[f]
        serial = insv.serial_of(f) if info.lenses else camera_notes(f).serial
        name = parse_gopro_name(_camera_stem(f) + f.suffix)
        start = info.creation_time.timestamp() if info.creation_time else None
        second = f.stem[len(_camera_stem(f)):]  # " 2" of a second camera's chapters
        take = takes.setdefault((f.parent, name.prefix, name.file_no, second, serial, start) if name else (f,), _Take(serial=serial, start=start))
        take.files.append(f)
        take.lengths.append(info.duration_s)
        take.seconds += info.duration_s
    todo = list(takes.values())
    if own_folder and not any(_at_once(a, b) for i, a in enumerate(todo) for b in todo[:i]):
        return [files]
    cams = [[t for t in todo if t.serial == s] for s in sorted({t.serial for t in todo if t.serial})]
    todo = sorted((t for t in todo if not t.serial), key=lambda t: (t.start is None, t.start or 0.0))
    if not cams and todo:
        # as many cameras as were filming at one moment, a file of each to start from
        cams = [[t] for t in max((_filming_with(t, todo) for t in todo), key=len)]
        if len(cams) == 1:
            cams = _by_place(todo)
            if len(cams) == 1:
                cams = [todo[:1]]
        todo = [t for t in todo if not any(t is x for c in cams for x in c)]
    look = len(todo) <= LOOK_MAX

    def apart(t: _Take, x: _Take) -> bool:
        if _at_once(t, x):
            return True
        return _numbers_differ(t, x) and not (look and same_place(t.views, x.views))

    for t in todo:
        free = [c for c in cams if not any(apart(t, x) for x in c)]
        if not free:
            cams.append([t])
            continue
        shape, n = t.number
        # looked at only to choose: between two cameras, what it sees comes before its number
        seen = [c for c in free if any(same_place(t.views, x.views) for x in c)] if look and len(free) > 1 else []
        min(seen or free, key=lambda c: min((x.number[0] != shape, abs(x.number[1] - n)) for x in c)).append(t)
    place = {f: i for i, f in enumerate(files)}
    out = [(c[0].serial or "", sorted((f for t in c for f in t.files), key=place.__getitem__)) for c in cams]
    return [fs for _, fs in sorted(out, key=lambda c: (not c[0], c[0], place[c[1][0]]))]


def _filming_with(t: _Take, takes: list[_Take]) -> list[_Take]:
    """`t` and others that were all being filmed at the same time."""
    out = [t]
    for x in takes:
        if all(_at_once(x, y) for y in out):
            out.append(x)
    return out


def _room_takes(files: list[Path], infos: dict[Path, MediaInfo]) -> list[dict]:
    """Room sound as Import adds it (api/rooms.py add_sounds): a recorder's take is one, however many files."""
    def read(f: Path) -> RoomFile:
        try:
            return read_room_file(f)
        except (FFmpegError, OSError, StopIteration):
            return RoomFile(f, infos[f])

    with ThreadPoolExecutor(max_workers=6) as pool:
        takes = group_takes(join_parts(list(pool.map(read, files))))
    out = []
    for tracks in takes:
        paths = [f.path for part in tracks for f in part]
        label = paths[0].name if len(paths) == 1 else take_name(paths[0]) if len(tracks) > 1 else paths[0].stem
        out.append({"label": label, "files": [str(p) for p in paths],
                    "duration_s": round(sum(f.info.duration_s for f in tracks[0]), 1)})
    return out


def _listen(f: Path, start: float = 0.0, seconds: float | None = None) -> np.ndarray:
    """The file's sound at AGAIN_SR, in AGAIN_BAND; empty when it can't be read."""
    cut = ["-ss", f"{start:.3f}"] + (["-t", f"{seconds:.3f}"] if seconds else [])
    try:
        out = one_shot(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", *cut, "-i", str(f), "-vn", "-ac", "1",
                        "-ar", str(AGAIN_SR), "-f", "f32le", "-"], timeout=600).stdout or b""
    except (OSError, subprocess.SubprocessError):
        return np.zeros(0)
    y = np.nan_to_num(np.frombuffer(out[: len(out) - len(out) % 4], dtype="<f4").astype(np.float64))
    if len(y) < AGAIN_SR:
        return np.zeros(0)
    return sosfiltfilt(butter(4, AGAIN_BAND, "bandpass", fs=AGAIN_SR, output="sos"), y)


def _is_in(piece: np.ndarray, whole: np.ndarray) -> bool:
    """Whether `piece` is a stretch of `whole`: the same recording at one place in it."""
    n = len(piece)
    power = float(np.sum(piece ** 2))
    if not n or n > len(whole) or power / n < 1e-8:
        return False
    total = np.concatenate([[0.0], np.cumsum(whole ** 2)])
    level = np.sqrt(np.maximum(total[n:] - total[:-n], 1e-8 * n) * power)
    alike = np.abs(oaconvolve(whole, piece[::-1], mode="valid")) / level
    i = int(np.argmax(alike))
    best = float(alike[i])
    alike[max(0, i - AGAIN_SR): i + AGAIN_SR] = 0.0
    return best >= AGAIN_ALIKE and float(alike.max()) < AGAIN_ONE_PLACE * best


def _master_again(files: list[Path], master: Path, infos: dict[Path, MediaInfo]) -> set[Path]:
    """Those of `files` (long ones, beside the master) that are the master once more, not the room: by a name an
    upload gets, or no longer than it and the same recording. A recorder's own file is always the room's."""
    left = [f for f in files if not is_recorder_name(f)]
    again = {f for f in left if _UPLOAD_NAME.search(f.stem)}
    left = [f for f in left if f not in again and infos[f].duration_s <= infos[master].duration_s + 1.0]
    whole = _listen(master) if left else np.zeros(0)
    if len(whole):
        for f in left:
            d = infos[f].duration_s
            s = min(AGAIN_S, d / 4)
            if sum(_is_in(_listen(f, at * (d - s), s), whole) for at in AGAIN_AT) >= 2:
                again.add(f)
    return again


def sort_folder(root: Path, files: list[Path] | None = None) -> dict:
    """The plan for a dropped folder (see the module docstring), or for `files` in it alone when files
    were dropped, not their folder. FolderError when it is not a folder or holds no media."""
    root = Path(root)
    if not root.is_dir():
        raise FolderError("That isn't a folder.")
    audio, video, over, skipped, refused = _walk(root) if files is None else _pick(files)
    known = len(refused)
    infos = _probe_all(audio + video, refused)
    refused[known:] = sorted(refused[known:], key=natural_key)
    unreadable = max(0, len(audio) + len(video) - len(infos) - (len(refused) - known))

    # cameras: by subfolder, then device and picture
    groups: dict[tuple[str, str, str], list[Path]] = {}
    for f in video:
        info = infos.get(f)
        if info is None or info.width == 0:
            continue
        rel = f.parent.relative_to(root).as_posix()
        groups.setdefault((rel, _device(info), f"{info.width}x{info.height}@{_fps(info)}"), []).append(f)
    # a camera's own folder names it (not a card's DCIM/100GOPRO)
    named_dir = lambda rel: rel != "." and not _CARD_DIR.match(Path(rel).name)  # noqa: E731
    sub_cams = any(k[0] != "." for k in groups)
    seen: dict[str, int] = {}
    cameras = []
    split = []
    for (rel, device, _pic), found in groups.items():
        # finished videos carry the time they were made, one right after another: no word on cameras
        output = any(_OUTPUT_DIR.search(part) for part in Path(rel).parts)
        parts = [found] if output else split_cameras(found, infos, own_folder=named_dir(rel))
        # a folder that turns out to hold two cameras names neither
        split += [(rel, device, part, named_dir(rel) and len(parts) == 1) for part in parts]
    for rel, device, files, named in split:
        if named:
            label = Path(rel).name
        elif len(files) == 1 and rel == "." and sub_cams:
            label = files[0].stem
        else:
            base = _short_device(device)
            seen[base] = seen.get(base, 0) + 1
            label = base
        cameras.append({
            "label": label, "device": device, "files": [str(f) for f in files],
            "clips": len(files), "duration_s": round(sum(infos[f].duration_s for f in files), 1),
            "_base": None if named or (len(files) == 1 and rel == "." and sub_cams) else _short_device(device),
            # a finished video (a clips or export folder, or a file beside the camera folders) starts unticked
            "include": not (any(_OUTPUT_DIR.search(part) for part in Path(rel).parts) or (rel == "." and sub_cams)),
        })
    # number repeated device names ("GoPro 1", "GoPro 2"); a lone one keeps its plain name
    count: dict[str, int] = {}
    for c in cameras:
        base = c.pop("_base")
        if base is not None and seen.get(base, 0) > 1:
            count[base] = count.get(base, 0) + 1
            c["label"] = f"{base} {count[base]}"
    taken: dict[str, int] = {}
    for c in cameras:  # two subfolders with the same name
        n = taken.get(c["label"], 0)
        taken[c["label"]] = n + 1
        if n:
            c["label"] = f"{c['label']} ({n + 1})"

    # master and tracks
    sounds = [f for f in audio if f in infos and infos[f].has_audio]
    longest = max((infos[f].duration_s for f in sounds), default=0.0)
    # a name says master only on audio about as long as the longest (not a track file's "Mix")
    named = [f for f in sounds if _MASTER_NAME.search(_BRACKETED.sub(" ", f.stem))
             and infos[f].duration_s >= max(MASTER_MIN_S / 2, NAMED_SHARE * longest)]
    long = [f for f in sounds if infos[f].duration_s >= MASTER_MIN_S]
    pool = named or [f for f in long if not is_recorder_name(f)] or long
    master = max(pool, key=lambda f: infos[f].duration_s, default=None)
    # a whole night is cut into files of 2 or 4 GB: the ones that go on from the music, or lead up to it, are the music too
    parts = take_of(master, sounds) if master else []
    sounds = [f for f in sounds if f not in parts]
    room = lambda f: infos[f].duration_s >= TRACK_MAX_S or is_recorder_name(f)  # noqa: E731
    tracks = [f for f in sounds if f != master and not room(f)]
    long_left = [f for f in sounds if f != master and room(f)]
    again = _master_again(long_left, master, infos) if master else set()
    long_left = [f for f in long_left if f not in again]

    if master is None and not cameras and not tracks:
        if refused:
            raise FolderError(refused[0])
        raise FolderError("No audio or video BoothSync reads in that folder." if files is None
                          else "BoothSync can't use that. Drop videos, sound files or a folder.")
    return {
        "folder": str(root),
        "master": {"path": str(parts[0]), "duration_s": round(sum(infos[f].duration_s for f in parts), 1),
                   **({"parts": [str(f) for f in parts]} if len(parts) > 1 else {})} if master else None,
        "cameras": cameras,
        "tracks": [str(f) for f in tracks],
        # a long recording beside the music is the room's: a recorder left running (boothsync.room)
        "rooms": _room_takes(long_left, infos) if master else [],
        "left_out": {"long_audio": len(again) if master else len(long_left), "unreadable": unreadable + len(refused), "over_limit": over},
        "refused": refused,
        "skipped": skipped,
    }
