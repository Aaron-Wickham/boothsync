"""Sort a dropped set folder: the master audio, a camera per device, and the track files.

`sort_folder(root)` reads the folder (and its subfolders, skipping hidden ones and BoothSync's own
project folders), probes every audio and video file, and answers a plan for Import to show and
then carry out with the usual routes (master, cameras, their files, track files). Nothing is
changed here.

- Videos are grouped into cameras by the subfolder they sit in (relative to the dropped folder),
  then, within one folder, by the device that filmed them (its model, else GoPro or not) and its
  picture (size and frame rate). A camera is named after its subfolder, unless that is the dropped
  folder itself or a memory card's own (DCIM, 100GOPRO): then after its device ("GoPro 1", "iPhone").
- The master is the audio file whose name says so (master, mix, set, rec; not in brackets, as in a
  track's "(Extended Mix)") among those at least NAMED_SHARE as long as the longest audio, else the
  longest audio of at least MASTER_MIN_S. A video's own sound is never the master.
- A camera from a folder of finished videos (clips, exports, renders, ...) or from files lying beside
  the camera folders starts with `include` false: Import lists it unticked.
- Every other audio file shorter than TRACK_MAX_S is a track file (the user's own copy of a song
  played in the set); longer ones, and any a recorder named (122326_163110_Mic), are room sound (`rooms`),
  recorded in the room on its own recorder, and never the master while another audio file could be.
- A subfolder with nothing to import is named in `skipped`, with why ("empty", "no audio or video",
  or "not read": a name BoothSync leaves out, like proxies or exports).
"""
from __future__ import annotations

import os
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from boothsync.media.ffmpeg import FFmpegError
from boothsync.media.gopro import _VIDEO_EXTS, natural_key
from boothsync.media.probe import probe_file
from boothsync.project.models import MediaInfo
from boothsync.room import is_recorder_name
from boothsync.trackfiles import AUDIO_EXT

MAX_FILES = 400  # read of each kind (audio, video): a big tracks folder never pushes the cameras out
MASTER_MIN_S = 10 * 60
NAMED_SHARE = 0.7  # a name wins the master only on audio at least this share of the longest one's length
TRACK_MAX_S = 15 * 60
_AUDIO_EXT = AUDIO_EXT - _VIDEO_EXTS
_MASTER_NAME = re.compile(r"master|mix|(^|[^a-z])set([^a-z]|$)|rec(ording)?([^a-z]|$)", re.IGNORECASE)
_BRACKETED = re.compile(r"\([^)]*\)|\[[^\]]*\]")  # "(Extended Mix)", "[Free DL]"
# folders of finished videos, not camera footage: shown, but not ticked. Whole words ("Edits",
# "final_export"), not parts of one ("Credit cam", "Shortcut")
_OUTPUT_DIR = re.compile(r"(?<![a-z])(clip|export|render|final|edit|output|reel|short)(s|ed)?(?![a-z])", re.IGNORECASE)
_CARD_DIR = re.compile(r"^(DCIM|\d{3}[A-Z_]+|MISC|100MEDIA)$", re.IGNORECASE)
_SKIP_DIRS = {"proxies", "analysis", "exports", "node_modules"}


class FolderError(Exception):
    pass


def _walk(root: Path) -> tuple[list[Path], list[Path], int, list[dict]]:
    """(audio files, video files, files past MAX_FILES of their kind, the subfolders skipped and why)."""
    audio: list[Path] = []
    video: list[Path] = []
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
                continue
            with_media.update([here, *here.parents])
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
    return audio, video, over, sorted(skipped, key=lambda s: natural_key(s["folder"]))


def _pick(files: list[Path]) -> tuple[list[Path], list[Path], int, list[dict]]:
    """_walk's answer for files dropped by themselves: those, and nothing else in their folder."""
    seen = sorted({f for f in files if f.is_file()}, key=lambda f: natural_key(f.name))
    video = [f for f in seen if f.suffix.lower() in _VIDEO_EXTS]
    audio = [f for f in seen if f.suffix.lower() in _AUDIO_EXT]
    over = max(0, len(video) - MAX_FILES) + max(0, len(audio) - MAX_FILES)
    return audio[:MAX_FILES], video[:MAX_FILES], over, []


def _probe_all(files: list[Path]) -> dict[Path, MediaInfo]:
    def one(f: Path) -> tuple[Path, MediaInfo | None]:
        try:
            return f, probe_file(f)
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


def sort_folder(root: Path, files: list[Path] | None = None) -> dict:
    """The plan for a dropped folder (see the module docstring), or for `files` in it alone when files
    were dropped, not their folder. FolderError when it is not a folder or holds no media."""
    root = Path(root)
    if not root.is_dir():
        raise FolderError("That isn't a folder.")
    audio, video, over, skipped = _walk(root) if files is None else _pick(files)
    infos = _probe_all(audio + video)
    unreadable = [f for f in audio + video if f not in infos]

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
    for (rel, device, _pic), files in groups.items():
        if named_dir(rel):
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
            "_base": None if named_dir(rel) or (len(files) == 1 and rel == "." and sub_cams) else _short_device(device),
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
    room = lambda f: infos[f].duration_s >= TRACK_MAX_S or is_recorder_name(f)  # noqa: E731
    tracks = [f for f in sounds if f != master and not room(f)]
    long_left = [f for f in sounds if f != master and room(f)]

    if master is None and not cameras and not tracks:
        raise FolderError("No audio or video BoothSync reads in that folder." if files is None
                          else "BoothSync can't use that. Drop videos, sound files or a folder.")
    return {
        "folder": str(root),
        "master": {"path": str(master), "duration_s": round(infos[master].duration_s, 1)} if master else None,
        "cameras": cameras,
        "tracks": [str(f) for f in tracks],
        # a long recording beside the music is the room's: a recorder left running (boothsync.room)
        "rooms": [str(f) for f in long_left] if master else [],
        "left_out": {"long_audio": 0 if master else len(long_left), "unreadable": len(unreadable), "over_limit": over},
        "skipped": skipped,
    }
