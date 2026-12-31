from __future__ import annotations

import re
from collections.abc import Collection
from dataclasses import dataclass
from fnmatch import fnmatch
from hashlib import sha1
from pathlib import Path

from boothsync.media.insv import other_half
from boothsync.project.models import MediaInfo, Recording

_NAME = re.compile(r"^(GX|GH|GS)(\d{2})(\d{4})\.MP4$", re.IGNORECASE)
# Legacy HERO numbering: GOPR0024 = chapter 1, GP010024 = chapter 2, GP020024 = chapter 3.
_LEGACY_FIRST = re.compile(r"^GOPR(\d{4})\.MP4$", re.IGNORECASE)
_LEGACY_NEXT = re.compile(r"^GP(\d{2})(\d{4})\.MP4$", re.IGNORECASE)
_VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".mkv", ".mts", ".m2ts", ".avi", ".mxf", ".insv"}
_NATURAL_SPLIT = re.compile(r"([0-9]+)")


def natural_key(name: str) -> tuple:
    """Case-insensitive natural sort key: digit runs compare numerically."""
    return tuple(
        (0, int(part), "") if part.isdecimal() and part.isascii() else (1, 0, part.lower())
        for part in _NATURAL_SPLIT.split(name)
        if part != ""
    )


@dataclass(frozen=True)
class GoProName:
    prefix: str
    chapter: int
    file_no: int


def parse_gopro_name(filename: str) -> GoProName | None:
    m = _NAME.match(filename)
    if m:
        return GoProName(m.group(1).upper(), int(m.group(2)), int(m.group(3)))
    m = _LEGACY_FIRST.match(filename)
    if m:
        return GoProName("GOPR", 1, int(m.group(1)))
    m = _LEGACY_NEXT.match(filename)
    if m:
        return GoProName("GOPR", int(m.group(1)) + 1, int(m.group(2)))
    return None


def _is_small_copy(p: Path) -> bool:
    """The small copy an Insta360 writes beside each recording, under the same ending."""
    return p.suffix.lower() == ".insv" and p.name.upper().startswith("LRV_")


def main_file(p: Path) -> Path | None:
    """The file a recording goes by: `p`, or for the second lens of a 360 camera the first one's. None for a small copy."""
    half = other_half(p)
    return None if _is_small_copy(p) else half[1] if half is not None and half[0] == 1 and half[1].is_file() else p


def _is_media(p: Path) -> bool:
    name = p.name
    if name.startswith(".") or _is_small_copy(p):
        return False
    return p.suffix.lower() in _VIDEO_EXTS


def _expand(p: Path) -> list[Path]:
    if not p.is_dir():
        return [p]
    by_name = lambda c: natural_key(c.name)  # noqa: E731
    out: list[Path] = []
    for found in (p, *p.iterdir()) if p.name.upper() != "DCIM" else (p,):
        if found.name.upper() != "DCIM" or not found.is_dir():
            continue
        for sub in sorted(found.iterdir(), key=by_name):
            if sub.is_dir():
                out.extend(sorted(sub.iterdir(), key=by_name))
            else:
                out.append(sub)
    for way in _CARDS:
        # the card itself, or any folder on the way to its clips
        for k in range(len(way)):
            if k == 0 or p.name.upper() == way[k - 1]:
                for folder in _down(p, way[k:]):
                    out.extend(c for c in sorted(folder.iterdir(), key=by_name) if c not in out)
    return out or sorted(p.iterdir(), key=by_name)


# where cameras other than DCIM ones keep their clips on a card: Sony (XAVC S, XAVC), AVCHD, Canon and Panasonic (MXF)
_CARDS = (("PRIVATE", "M4ROOT", "CLIP"), ("XDROOT", "CLIP"), ("PRIVATE", "AVCHD", "BDMV", "STREAM"), ("AVCHD", "BDMV", "STREAM"),
          ("CONTENTS", "CLIPS*"), ("CONTENTS", "VIDEO"))


def _down(folder: Path, way: tuple[str, ...]) -> list[Path]:
    """The folders found by going down `way` from `folder`, whatever their case."""
    at = [folder]
    for name in way:
        at = [c for f in at for c in sorted(f.iterdir()) if c.is_dir() and fnmatch(c.name.upper(), name)]
    return at


def collect_media_files(paths: list[Path]) -> list[Path]:
    """Expand folders (non-recursively), drop ignored files, keep videos only."""
    out: list[Path] = []
    seen: set[Path] = set()
    for raw in paths:
        p = Path(raw)
        candidates = _expand(p)
        for c in candidates:
            c = main_file(c) or c
            if c.is_file() and _is_media(c) and c not in seen:
                seen.add(c)
                out.append(c)
    return out


# What to do with a camera's own file that BoothSync can't read: the words after its name.
_ELSEWHERE = {
    ".360": "is 360 footage. Export it as MP4 from GoPro's app, then add that",
    ".insp": "is a 360 photo, not a video",
    ".braw": "is Blackmagic RAW. Export it as ProRes from DaVinci Resolve, then add that",
    ".r3d": "is RED RAW. Export it as ProRes from REDCINE-X or DaVinci Resolve, then add that",
    ".nev": "is Nikon RAW. Export it as ProRes from DaVinci Resolve, then add that",
    ".crm": "is Canon RAW. Export it as ProRes from Canon's app or DaVinci Resolve, then add that",
    ".ari": "is ARRI RAW. Export it as ProRes from DaVinci Resolve, then add that",
    ".dng": "is CinemaDNG RAW. Export it as ProRes from DaVinci Resolve, then add that",
    ".webm": "is WebM. Convert it to MP4, then add that",
}
# Small files cameras write beside their videos: nobody misses them, even when picked with the rest.
_BESIDE = {".lrv", ".lrf", ".thm", ".xml", ".srt", ".aac", ".wav", ".jpg", ".jpeg", ".json", ".txt", ".ini", ".dat", ".cpi", ".bdm", ".mpl"}


def elsewhere(path: Path) -> str | None:
    """What to do with a camera's own file of a kind BoothSync can't read, as a sentence; None for any other file."""
    why = _ELSEWHERE.get(path.suffix.lower())
    return f"{path.name} {why}." if why else None


def _frames_dir(path: Path) -> Path | None:
    """The folder of a clip kept as one file per frame (CinemaDNG): it is named once, not a file at a time."""
    return path.parent if path.suffix.lower() == ".dng" else None


def left_out(paths: list[Path]) -> list[tuple[Path, str]]:
    """(file, what to say after its name) of the picked files that `collect_media_files` doesn't take. In a folder
    only video that was filmed counts, not whatever else is there."""
    out: list[tuple[Path, str]] = []
    said: set[Path] = set()
    for raw in paths:
        p = Path(raw)
        for c in _expand(p):
            ext = c.suffix.lower()
            if c.name.startswith(".") or not c.is_file() or ext in _VIDEO_EXTS or c in [x for x, _ in out]:
                continue
            if (d := _frames_dir(c)) is not None:
                if d in said:
                    continue
                said.add(d)
            if ext in _ELSEWHERE:
                out.append((c, _ELSEWHERE[ext]))
            elif c == p and ext not in _BESIDE:
                out.append((c, "isn't a video BoothSync can read. Convert it to MP4, then add that"))
    return out


# DJI splits a long recording by size: "DJI_20261223163006_0001_D.MP4", then "..._0002_D.MP4" (older: DJI_0001.MP4)
_DJI = re.compile(r"^DJI_(?:\d{14}_)?(\d{4})(?:_([A-Z]+))?\.(?:MP4|MOV)$", re.IGNORECASE)
_DJI_FULL = 3_500_000_000  # bytes: a part that isn't the last is about 4 or 16 GB
_DJI_SLACK_S = 2.0  # its clock tells whole seconds


def _goes_on(a: Path, b: Path, infos: dict[Path, MediaInfo]) -> bool:
    """Whether DJI file `b` is the next part of the recording `a` is a part of: numbered next, filmed the same way,
    begun as `a` ended, and `a` as big as DJI lets a file get. Measured on #014: 5 ms between its two parts."""
    na, nb = _DJI.match(a.name), _DJI.match(b.name)
    if not na or not nb or a.parent != b.parent or (na.group(2) or "").upper() != (nb.group(2) or "").upper():
        return False
    ia, ib = infos[a], infos[b]
    same = lambda m: (m.width, m.height, m.fps, m.video_codec, m.color_profile, m.has_audio)  # noqa: E731
    if int(nb.group(1)) != int(na.group(1)) + 1 or same(ia) != same(ib) or not ia.creation_time or not ib.creation_time:
        return False
    try:
        if a.stat().st_size < _DJI_FULL:
            return False
        return abs((ib.creation_time - ia.creation_time).total_seconds() - ia.duration_s) <= _DJI_SLACK_S
    except (OSError, TypeError):  # TypeError: one clock names its zone and the other doesn't
        return False


def _recording(files: list[Path], infos: dict[Path, MediaInfo], warnings: list[str]) -> Recording:
    return Recording(
        id=sha1(str(Path(files[0]).resolve()).encode()).hexdigest()[:12],
        files=[str(f) for f in files],
        media=[infos[f] for f in files],
        duration_s=sum(infos[f].duration_s for f in files),
        warnings=list(warnings),
    )


def group_recordings(files: list[Path], infos: dict[Path, MediaInfo], had: Collection[Path] = ()) -> list[Recording]:
    """The recordings `files` make. `had`: the project's own files, so a chapter it has isn't said to be missing."""
    there = {(f.parent, n.prefix, n.file_no, n.chapter) for f in had if (n := parse_gopro_name(f.name))}
    groups: dict[tuple[Path, str, int], list[tuple[int, Path]]] = {}
    singles: list[Path] = []
    for f in files:
        n = parse_gopro_name(f.name)
        if n is None:
            singles.append(f)
        else:
            groups.setdefault((f.parent, n.prefix, n.file_no), []).append((n.chapter, f))

    recordings: list[Recording] = []
    for group, chapters in groups.items():
        chapters.sort(key=lambda cf: (cf[0], natural_key(cf[1].name)))
        dup_warnings: list[str] = []
        unique: list[tuple[int, Path]] = []
        for cf in chapters:
            if unique and unique[-1][0] == cf[0]:
                dup_warnings.append(f"Duplicate chapter {cf[0]} ignored: {cf[1].name}")
            else:
                unique.append(cf)
        chapters = unique
        runs: list[list[tuple[int, Path]]] = [[chapters[0]]]
        gaps: list[str | None] = [None]  # warning that links run i-1 to run i
        for prev, cur in zip(chapters, chapters[1:]):
            if cur[0] > prev[0] + 1:
                runs.append([cur])
                gone = next((c for c in range(prev[0] + 1, cur[0]) if (*group, c) not in there), None)
                gaps.append(f"Chapter {gone} missing between {prev[1].name} and {cur[1].name}" if gone else None)
            else:
                runs[-1].append(cur)
        for i, run in enumerate(runs):
            warns = [w for w in (gaps[i], gaps[i + 1] if i + 1 < len(runs) else None) if w]
            warns += dup_warnings
            recordings.append(_recording([f for _, f in run], infos, warns))
    parts: list[list[Path]] = []
    for f in sorted(singles, key=lambda f: natural_key(str(f))):
        if parts and _goes_on(parts[-1][-1], f, infos):
            parts[-1].append(f)
        else:
            parts.append([f])
    recordings += [_recording(files, infos, []) for files in parts]

    def key(r: Recording):
        ct = r.media[0].creation_time
        p = Path(r.files[0])
        return (ct is None, ct.timestamp() if ct else 0.0, natural_key(p.name), natural_key(str(p)))

    recordings.sort(key=key)
    return recordings
