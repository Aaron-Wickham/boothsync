from __future__ import annotations

import re
from dataclasses import dataclass
from hashlib import sha1
from pathlib import Path

from boothsync.project.models import MediaInfo, Recording

_NAME = re.compile(r"^(GX|GH|GS)(\d{2})(\d{4})\.MP4$", re.IGNORECASE)
# Legacy HERO numbering: GOPR0024 = chapter 1, GP010024 = chapter 2, GP020024 = chapter 3.
_LEGACY_FIRST = re.compile(r"^GOPR(\d{4})\.MP4$", re.IGNORECASE)
_LEGACY_NEXT = re.compile(r"^GP(\d{2})(\d{4})\.MP4$", re.IGNORECASE)
_VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".mkv", ".mts", ".m2ts", ".avi"}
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


def _is_media(p: Path) -> bool:
    name = p.name
    if name.startswith("."):
        return False
    return p.suffix.lower() in _VIDEO_EXTS


def _expand(p: Path) -> list[Path]:
    if not p.is_dir():
        return [p]
    by_name = lambda c: natural_key(c.name)  # noqa: E731
    dcim = p if p.name.upper() == "DCIM" else next(
        (c for c in p.iterdir() if c.is_dir() and c.name.upper() == "DCIM"), None
    )
    if dcim is None:
        return sorted(p.iterdir(), key=by_name)
    out: list[Path] = []
    for sub in sorted(dcim.iterdir(), key=by_name):
        if sub.is_dir():
            out.extend(sorted(sub.iterdir(), key=by_name))
        else:
            out.append(sub)
    return out


def collect_media_files(paths: list[Path]) -> list[Path]:
    """Expand folders (non-recursively), drop ignored files, keep videos only."""
    out: list[Path] = []
    seen: set[Path] = set()
    for raw in paths:
        p = Path(raw)
        candidates = _expand(p)
        for c in candidates:
            if c.is_file() and _is_media(c) and c not in seen:
                seen.add(c)
                out.append(c)
    return out


def _recording(files: list[Path], infos: dict[Path, MediaInfo], warnings: list[str]) -> Recording:
    return Recording(
        id=sha1(str(Path(files[0]).resolve()).encode()).hexdigest()[:12],
        files=[str(f) for f in files],
        media=[infos[f] for f in files],
        duration_s=sum(infos[f].duration_s for f in files),
        warnings=list(warnings),
    )


def group_recordings(files: list[Path], infos: dict[Path, MediaInfo]) -> list[Recording]:
    groups: dict[tuple[Path, str, int], list[tuple[int, Path]]] = {}
    singles: list[Path] = []
    for f in files:
        n = parse_gopro_name(f.name)
        if n is None:
            singles.append(f)
        else:
            groups.setdefault((f.parent, n.prefix, n.file_no), []).append((n.chapter, f))

    recordings: list[Recording] = []
    for chapters in groups.values():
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
                gaps.append(f"Chapter {prev[0] + 1} missing between {prev[1].name} and {cur[1].name}")
            else:
                runs[-1].append(cur)
        for i, run in enumerate(runs):
            warns = [w for w in (gaps[i], gaps[i + 1] if i + 1 < len(runs) else None) if w]
            warns += dup_warnings
            recordings.append(_recording([f for _, f in run], infos, warns))
    for f in singles:
        recordings.append(_recording([f], infos, []))

    def key(r: Recording):
        ct = r.media[0].creation_time
        p = Path(r.files[0])
        return (ct is None, ct.timestamp() if ct else 0.0, natural_key(p.name), natural_key(str(p)))

    recordings.sort(key=key)
    return recordings
