"""The edit on disk (<project>/edit/edit.json) and the hash of what it was made from.

Written atomically. A file that cannot be read is reported (`read_edit` says so) and never
overwritten silently: `set_aside` keeps it next to the new one before a regenerate.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import tempfile
from pathlib import Path

from pydantic import ValidationError

from setcut.analysis.effective import EffectiveAnalysis
from setcut.edit.cadence import confirmed_matters
from setcut.edit.footage import PLACED
from setcut.edit.models import Edit
from setcut.edit.video import VideoAnalysis
from setcut.project.models import EditSettings, KindOverride, PartOverride, Project, SongOverride

log = logging.getLogger(__name__)


def edit_path(project_dir: Path) -> Path:
    return Path(project_dir) / "edit" / "edit.json"


def save_edit(project_dir: Path, edit: Edit) -> Path:
    path = edit_path(project_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".edit.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(edit.model_dump_json())
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return path


def read_edit(project_dir: Path) -> tuple[Edit | None, bool]:
    """(edit or None, unreadable). A missing file is (None, False); a file that will not parse
    or cannot be read is (None, True)."""
    path = edit_path(project_dir)
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None, False
    except OSError as exc:
        log.warning("could not read %s: %s", path, exc)
        return None, True
    try:
        return Edit.model_validate_json(text), False
    except (ValueError, ValidationError) as exc:
        log.warning("could not parse %s: %s", path, exc)
        return None, True


def load_edit(project_dir: Path) -> Edit | None:
    return read_edit(project_dir)[0]


def set_aside(project_dir: Path) -> None:
    """Keep an unreadable edit.json as edit.unreadable.json (replacing an older one)."""
    path = edit_path(project_dir)
    try:
        os.replace(path, path.with_name("edit.unreadable.json"))
    except OSError as exc:
        log.warning("could not set aside %s: %s", path, exc)


def clean_settings(s: EditSettings, camera_ids) -> EditSettings:
    """Ratio entries for cameras that no longer exist are dropped (at read time, not on disk). An
    override mix left empty is not set (the next level applies), a ramp on a kind that is not a
    build is dropped (PATCH refuses one; a saved project still loads), and a kind override with
    nothing set is dropped, so a reset leaves the settings (and the hash) as if never set."""
    ids = set(camera_ids)

    def keep(r: dict[str, int] | None) -> dict[str, int] | None:
        return ({k: v for k, v in r.items() if k in ids} or None) if r is not None else None

    kinds = {k: KindOverride(rate=o.rate, ramp=o.ramp if k == "build" else None, ratios=keep(o.ratios))
             for k, o in s.kind_overrides.items()}
    return EditSettings(
        energy=s.energy, ratios={k: v for k, v in s.ratios.items() if k in ids},
        part_overrides=[PartOverride(t=o.t, rate=o.rate, ratios=keep(o.ratios)) for o in s.part_overrides],
        kind_overrides={k: o for k, o in kinds.items() if (o.rate, o.ramp, o.ratios) != (None, None, None)},
        song_overrides=[SongOverride(t=o.t, rate=o.rate, ratios=keep(o.ratios)) for o in s.song_overrides])


def _settings_doc(s: EditSettings) -> dict:
    """Settings as hashed: the kind and song levels (Phase 4b) only when set, so an edit made
    before they existed keeps its hash and does not go stale."""
    doc = s.model_dump(mode="json")
    for key in ("kind_overrides", "song_overrides"):
        if not doc[key]:
            del doc[key]
    return doc


def project_settings(project: Project) -> EditSettings:
    return clean_settings(project.edit_settings, [c.id for c in project.cameras])


def inputs_hash(a: EffectiveAnalysis, project: Project, videos: dict[str, VideoAnalysis | None]) -> str:
    """sha256 of everything an edit is generated from: the analysis stamp, the effective drops,
    parts and grid, the sync mapping and duration of every placed recording, camera ids (and what
    they are), the footage-check versions and the settings."""
    grid = [(round(b.t, 4), b.bar, b.beat_in_bar, round(b.confidence, 2)) for b in a.grid.beats]
    placed = []
    for cam in project.cameras:
        for rec in cam.recordings:
            sync = project.sync.get(rec.id)
            if sync is None or sync.status not in PLACED:
                continue
            va = videos.get(rec.id)
            placed.append([cam.id, rec.id, rec.duration_s, sync.offset_s, sync.drift_ppm, sync.nudge_s,
                           va.proxy_mtime_ns if va is not None else None])
    doc = {
        "stamp": a.stamp.model_dump(mode="json"),
        "duration": a.duration_s,
        # timing and kind only: renaming a song or part must not make the edit stale; `confirmed`
        # only where the cut generator reads it (a drop in an unsure stretch)
        "drops": [[d.id, d.t, d.timed, d.visible, d.beat_unsure, d.off_downbeat,
                   d.confirmed and confirmed_matters(d, a.grid.unsure)] for d in a.drops],
        "parts": [[p.id, p.kind, p.start, p.end, p.song_id] for p in a.parts],
        "songs": [[s.id, s.start, s.end, s.bpm] for s in a.songs],
        "kicks": a.kick_cuts,
        "grid": hashlib.sha256(json.dumps(grid).encode()).hexdigest(),
        "unsure": a.grid.unsure,
        "cameras": [[c.id, c.role, c.motion] for c in project.cameras],
        "recordings": placed,
        "settings": _settings_doc(project_settings(project)),
    }
    return hashlib.sha256(json.dumps(doc, sort_keys=True, default=str).encode()).hexdigest()
