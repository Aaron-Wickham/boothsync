"""The user's own colour files as looks. Each is copied into the project (the original, and the plain table made from it),
so a file that is moved or deleted later changes nothing."""
from __future__ import annotations

import hashlib
import re
import shutil
import uuid
from pathlib import Path
from typing import NamedTuple

import numpy as np

from boothsync.media.colour_file import EXTENSIONS, Fn, keep, read_colour_file

MOST = 200  # colour files taken from one folder
FOLDER = "colour"


class MadeFor(NamedTuple):
    profile: str | None  # a log curve; None: normal colour
    sure: bool


# as file names write them, the longer names first: "S-Log3 S-Gamut3" before "S-Log3", "C-Log2" before "C-Log"
_NAMES = {"gp_log2": "gp log ?2", "gp_log": "gp log", "dlog_m": "d log ?m", "dlog2": "d log ?2", "dlog": "d log",
          "slog3_sg3": r"(s log ?3.*(s gamut ?3|sg ?3)(?! ?\.?c)|(s gamut ?3|sg ?3)(?! ?\.?c).*s log ?3)", "slog3": "s log ?3", "slog2": "s log ?2",
          "clog2": "(c|canon) log ?2", "clog3": "(c|canon) log ?3", "clog": "(c|canon) log", "nlog": "n log", "vlog": "v log",
          "flog2c": "f log ?2 ?c", "flog2": "f log ?2", "flog": "f log", "apple_log2": "apple log ?2", "apple_log": "apple log",
          "samsung_log": "samsung log", "ilog": "i log", "bmd5": "(film gen ?5|gen ?5 film|bmd ?film)", "llog": "l log", "omlog": "om log",
          "logc4": "log ?c ?4", "logc3": "log ?c( ?3)?", "log3g10": "log ?3 ?g ?10"}


def named_log(text: str) -> str | None:
    """The log a file's name or title speaks of: "DJI_DLogM_to_Rec709" -> dlog_m."""
    if not re.search(r"panasonic|lumix|varicam|v[ _-]?gamut|709", text, re.I):
        text = re.sub(r"(?<![A-Za-z])[Vv]log(?![A-Za-z])", " ", text)  # a vlog is a video blog: V-Log is written with its L
    words = re.sub(r"[\s_\-–]+", " ", re.sub(r"(?<=[a-z])(?=[A-Z])", " ", text)).lower()
    words = re.sub(r"\b(gp|d|s|c|n|v|f|i|l|om) ?log", r"\1 log", words)
    words = re.sub(r"(log ?\d)(?=s ?gamut)", r"\1 ", words)
    return next((k for k, pattern in _NAMES.items() if re.search(rf"(?<![a-z]){pattern}(?![a-z])", words)), None)


def made_for(fn: Fn, text: str, filmed: str | None = None) -> MadeFor:
    """What the file expects to be given. Its name says, when it names a log and the greys don't speak against it. If not,
    the greys: a file for log pulls a flat picture apart, so it is steep somewhere. The gentlest logs are no steeper than
    a strong look, so what lies between is not sure, and is asked. `filmed`: the log this project's cameras use."""
    x = np.linspace(0.0, 1.0, 101)
    y = np.asarray(fn(np.repeat(x[:, None], 3, axis=1))).mean(axis=1)
    steepest = float(((y[20:] - y[:-20]) / 0.2).max())
    flat = steepest < 1.32 and y[10] > 0.045  # leaves the greys about where they are
    named = named_log(text)
    if named is not None:
        return MadeFor(None, False) if flat else MadeFor(named, True)
    if steepest > 1.5:
        return MadeFor(filmed or "log", False)
    return MadeFor(None, flat)


def title_of(path: Path) -> str:
    """The TITLE line of a .cube, "" without one."""
    if path.suffix.lower() != ".cube":
        return ""
    with path.open(encoding="utf-8", errors="replace") as f:
        for line in (next(f, "") for _ in range(40)):
            if line.strip().upper().startswith("TITLE"):
                return line.strip()[5:].strip().strip('"')
    return ""


def in_folder(folder: Path) -> list[Path]:
    """The colour files in a folder and those in it. A .png there is a picture until it is picked by itself."""
    kinds = {f".{e}" for e in EXTENSIONS} - {".png"}
    return sorted((f for f in folder.rglob("*") if f.suffix.lower() in kinds and not f.name.startswith(".") and f.is_file()),
                  key=lambda f: str(f).lower())


def table_path(project_dir: Path, file_id: str) -> Path:
    return project_dir / FOLDER / f"{file_id}.cube"


class Added(NamedTuple):
    id: str
    name: str
    made_for: MadeFor


def add(project_dir: Path, source: Path, filmed: str | None = None) -> Added:
    """Copy one in. ValueError, in words, when it can't be used; OSError when it can't be read or there is no room."""
    source = Path(source)
    fn = read_colour_file(source)
    file_id = hashlib.sha256(source.read_bytes()).hexdigest()[:12]
    folder = project_dir / FOLDER
    folder.mkdir(parents=True, exist_ok=True)
    original = folder / f"{file_id}-original{source.suffix.lower()}"
    if not original.is_file():
        tmp = folder / f".{uuid.uuid4().hex}.tmp"
        try:
            shutil.copyfile(source, tmp)
            tmp.replace(original)
        finally:
            tmp.unlink(missing_ok=True)
    if not table_path(project_dir, file_id).is_file():
        keep(source, table_path(project_dir, file_id))
    return Added(file_id, source.stem, made_for(fn, f"{source.stem} {title_of(source)}", filmed))


def missing(project_dir: Path, file_id: str) -> bool:
    """Its table is gone and can't be made again from the original kept beside it."""
    table = table_path(project_dir, file_id)
    if table.is_file():
        return False
    for original in table.parent.glob(f"{file_id}-original.*"):
        try:
            keep(original, table)
            return False
        except (OSError, ValueError):
            pass
    return True


