"""Old crowd stems go once no export uses them.

With the crowd on, every export renders the room camera's sound to `<project>/exports/crowd/` (about
11.5 MB a minute of set; export/crowd_stem.py) and its XML plays that file. A stem is named after what it
was made from, so a changed edit or level makes a new one and the old one stays behind. Here, a stem
that no XML still in the project's `exports/` names (their `<pathurl>`s) is deleted: after each export
(boothsync.api.export_watch) and for every project when the engine starts (boothsync.app).

Careful on purpose:
  - a stem is matched by its name under `crowd/`, not its full path, so a project folder that moved
    (its XMLs still name the old place) keeps its stems;
  - an XML that can't be read stops the pruning of that project: nothing is deleted on a guess;
  - a stem named in `crowd/used.json` is in use: exports saved in another folder, and FCPXMLs, are
    listed there (boothsync.api.export_saving.note_stems), and stay listed when they can't be found;
  - a file younger than GRACE_S is left alone (a render or an export may be about to name it);
  - only `*.wav` stems, and render leftovers (`*.part`) older than a day, are ever deleted.
"""
from __future__ import annotations

import html
import json
import logging
import re
import time
from pathlib import Path
from urllib.parse import unquote

log = logging.getLogger(__name__)

GRACE_S = 10 * 60
PART_AGE_S = 24 * 3600
_PATHURL = re.compile(r"<pathurl>(.*?)</pathurl>", re.S)


def referenced_stems(exports: Path) -> set[str] | None:
    """Names of the files under a `crowd/` folder that the XMLs in `exports` (and its subfolders) play;
    None when one of those XMLs couldn't be read."""
    names: set[str] = set()
    for xml in Path(exports).rglob("*.xml"):
        try:
            text = xml.read_text(encoding="utf-8", errors="replace")
        except OSError:
            log.warning("crowd stems kept: %s couldn't be read", xml)
            return None
        for raw in _PATHURL.findall(text):
            parts = unquote(html.unescape(raw.strip())).rstrip("/").rsplit("/", 2)
            if len(parts) == 3 and parts[1] == "crowd":
                names.add(parts[2])
    return names


def listed_stems(crowd: Path) -> set[str] | None:
    """The stems `crowd/used.json` lists, but for an export in this project's own folder that was deleted; None
    when it can't be read."""
    try:
        used = json.loads((crowd / "used.json").read_text(encoding="utf-8"))
        return {s for path, stems in used.items() for s in stems
                if not Path(path).is_relative_to(crowd.parent) or Path(path).exists()}
    except FileNotFoundError:
        return set()
    except (OSError, ValueError, AttributeError, TypeError):
        log.warning("crowd stems kept: %s couldn't be read", crowd / "used.json")
        return None


def prune_crowd_stems(project_dir: Path, now: float | None = None) -> int:
    """Delete the stems in `<project_dir>/exports/crowd/` that no XML in `exports/` uses. Returns how many
    files went (0 when there is no crowd folder or an XML couldn't be read). Never raises for a file."""
    crowd = Path(project_dir) / "exports" / "crowd"
    if not crowd.is_dir():
        return 0
    try:
        used = referenced_stems(crowd.parent)
    except OSError:  # the folder itself went away mid-walk (a drive unplugged)
        used = None
    listed = listed_stems(crowd)
    if used is None or listed is None:
        return 0
    used = used | listed
    now = time.time() if now is None else now
    gone = 0
    for f in crowd.iterdir():
        try:
            if not f.is_file():
                continue
            age = now - f.stat().st_mtime
            if f.suffix == ".part":
                doomed = age > PART_AGE_S
            else:
                doomed = f.suffix.lower() == ".wav" and f.name not in used and age > GRACE_S
            if doomed:
                f.unlink()
                gone += 1
        except OSError:
            continue
    if gone:
        log.info("deleted %d crowd stem(s) no export uses in %s", gone, crowd)
    return gone
