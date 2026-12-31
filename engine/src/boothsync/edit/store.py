"""The edit on disk (<project>/edit/edit.json, a clip's at edit/clips/<clip_id>.json) and the
hash of what it was made from.

Written atomically. A file that cannot be read is reported (`read_edit` says so) and never
overwritten silently: `set_aside` keeps it next to the new one before a regenerate. A deleted
clip's edit is moved aside (`move_clip_edit_aside`), never deleted, so an undo can bring it back.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import tempfile
from collections.abc import Collection, Mapping
from pathlib import Path

from pydantic import ValidationError

from boothsync.analysis.effective import EffectiveAnalysis
from boothsync.edit.cadence import confirmed_matters
from boothsync.edit.footage import PLACED
from boothsync.edit.guard import confirmed, in_full_set
from boothsync.edit.models import Edit
from boothsync.edit.video import VideoAnalysis
from boothsync.project.models import EditSettings, KindOverride, PartOverride, Project, SongOverride
from boothsync.project.store import real_numbers_only
from boothsync.sync.service import to_master

log = logging.getLogger(__name__)


_CLIP_ID = re.compile(r"[A-Za-z0-9_-]+")
GENERATOR_VERSION: int | None = 6  # hashed with the settings (`_settings_doc`)
_FEATURES = ("hero_drops", "strobe", "pace_from_energy", "role_rules")


def edit_path(project_dir: Path) -> Path:
    return Path(project_dir) / "edit" / "edit.json"


def clip_edit_path(project_dir: Path, clip_id: str) -> Path:
    if not _CLIP_ID.fullmatch(clip_id):
        raise ValueError(f"not a clip id: {clip_id!r}")
    return Path(project_dir) / "edit" / "clips" / f"{clip_id}.json"


def _path(project_dir: Path, clip_id: str | None) -> Path:
    return edit_path(project_dir) if clip_id is None else clip_edit_path(project_dir, clip_id)


def save_edit(project_dir: Path, edit: Edit, clip_id: str | None = None) -> Path:
    path = _path(project_dir, clip_id)
    real_numbers_only(edit, "the edit")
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


def read_edit(project_dir: Path, clip_id: str | None = None) -> tuple[Edit | None, bool]:
    """(edit or None, unreadable): the set's, or the clip's when `clip_id` is given. A missing
    file is (None, False); a file that will not parse or cannot be read is (None, True)."""
    path = _path(project_dir, clip_id)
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


def load_edit(project_dir: Path, clip_id: str | None = None) -> Edit | None:
    return read_edit(project_dir, clip_id)[0]


def _move(src: Path, dst: Path) -> None:
    try:
        os.replace(src, dst)
    except FileNotFoundError:
        pass
    except OSError as exc:
        log.warning("could not move %s to %s: %s", src, dst, exc)


def set_aside(project_dir: Path, clip_id: str | None = None) -> None:
    """Keep an unreadable edit as <name>.unreadable.json next to it (replacing an older one)."""
    path = _path(project_dir, clip_id)
    _move(path, path.with_name(f"{path.stem}.unreadable.json"))


def move_clip_edit_aside(project_dir: Path, clip_id: str) -> None:
    """A deleted clip's edit becomes <clip_id>.removed.json (nothing to do when it has none)."""
    path = clip_edit_path(project_dir, clip_id)
    _move(path, path.with_name(f"{clip_id}.removed.json"))


def bring_back_clip_edit(project_dir: Path, clip_id: str) -> bool:
    """Undo of `move_clip_edit_aside`: True when the edit was brought back. False, changing
    nothing, when nothing was moved aside or the clip already has an edit again (never overwritten)."""
    path = clip_edit_path(project_dir, clip_id)
    removed = path.with_name(f"{clip_id}.removed.json")
    if path.exists() or not removed.exists():
        return False
    _move(removed, path)
    return path.exists()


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
    # every other field (the cut features) as it is
    return s.model_copy(update=dict(
        ratios={k: v for k, v in s.ratios.items() if k in ids},
        part_overrides=[PartOverride(t=o.t, rate=o.rate, ratios=keep(o.ratios)) for o in s.part_overrides],
        kind_overrides={k: o for k, o in kinds.items() if (o.rate, o.ramp, o.ratios) != (None, None, None)},
        song_overrides=[SongOverride(t=o.t, rate=o.rate, ratios=keep(o.ratios)) for o in s.song_overrides]))


def _settings_doc(s: EditSettings) -> dict:
    """Settings as hashed: the kind and song levels (Phase 4b) and the plan only when set, so an edit made
    before they existed keeps its hash and does not go stale."""
    doc = s.model_dump(mode="json")
    for key in ("kind_overrides", "song_overrides"):
        if not doc[key]:
            del doc[key]
    if doc.get("plan") == "even":  # no plan, as before plans existed
        del doc["plan"]
    # the cut features at their defaults are hashed as not there, as before they existed ...
    defaults = EditSettings().model_dump(mode="json")
    for key in _FEATURES:
        if doc.get(key) == defaults[key]:
            del doc[key]
    # ... and the generator's own version is: an edit made by an older one is made again (same seed,
    # locks kept). v2: half-rate shots on phrase lines, punch-ins, hero drop openers, strobe, energy
    # pace, role rules. v3: the same camera never jumps (no two shots in a row on one camera, no punch-ins). v4: shot lengths vary around the pace, drops cut at 4 beats and open on a longer shot, less back-and-forth between two cameras.
    # v5: drops open on the DJ (one in a bar-start-unsure stretch too), verses and hooks have their own shot lengths, the
    # people check stands in for a missing role, no strobe on a camera at 0 %, no sliver after a drop at the very end.
    # v6: with one DJ camera it opens every drop (a song's second one too), and the side of the booth stands in for it.
    # (None hashes as before versions existed.)
    if GENERATOR_VERSION is not None:
        doc["generator"] = GENERATOR_VERSION
    return doc


def project_settings(project: Project) -> EditSettings:
    return clean_settings(project.edit_settings, [c.id for c in project.cameras])


def inputs_hash(a: EffectiveAnalysis, project: Project, videos: dict[str, VideoAnalysis | None], *,
                people: Mapping[str, str] | None = None, legacy: bool = False) -> str:
    """sha256 of everything an edit is generated from: the analysis stamp, the effective drops,
    parts and grid, the sync mapping and duration of every placed recording, camera ids (and what
    they are), the footage-check versions, the people checks and the settings. `people` None: as hashed
    before the people checks were in it; `legacy`: and before the drop, part and song ids left it (an edit
    saved then still reads current: `is_current`)."""
    return doc_hash(inputs_doc(a, project, videos, project_settings(project), people=people, legacy=legacy))


def is_current(edit_hash: str, current: str, legacy: Collection[str]) -> bool:
    """An edit's `inputs_hash` against the current one, or one it would have been saved with by an earlier
    BoothSync (`legacy_hashes`; empty when not known)."""
    return edit_hash == current or edit_hash in legacy


def inputs_doc(a: EffectiveAnalysis, project: Project, videos: dict[str, VideoAnalysis | None],
               settings: EditSettings, window: tuple[float, float] | None = None, *,
               people: Mapping[str, str] | None = None, legacy: bool = False) -> dict:
    """What `inputs_hash` hashes. With a `window` (lo, hi) in master time, only what touches it:
    drops and kicks inside it, parts, songs and unsure stretches overlapping it, the grid beats in
    it, and the recordings whose placed span overlaps it (a clip's hash). `people`: recording id ->
    `people_print` of its people check, for those that have one."""
    lo, hi = window if window is not None else (-math.inf, math.inf)

    def inside(t: float) -> bool:
        return lo <= t <= hi

    def overlaps(t0: float, t1: float) -> bool:
        return t1 > lo and t0 < hi

    grid = [(round(b.t, 4), b.bar, b.beat_in_bar, round(b.confidence, 2)) for b in a.grid.beats if inside(b.t)]
    placed = []
    for cam in project.cameras:
        for rec in cam.recordings:
            sync = project.sync.get(rec.id)
            if sync is None or sync.status not in PLACED:
                continue
            if window is not None and not overlaps(to_master(sync, 0.0), to_master(sync, rec.duration_s)):
                continue
            va = videos.get(rec.id)
            placed.append([cam.id, rec.id, rec.duration_s, sync.offset_s, sync.drift_ppm, sync.nudge_s,
                           (rec.picture_was or None) if rec.picture_was is not None else va.picture if va is not None else None])
            # left out of the automatic edit (boothsync.edit.guard): only then, so other edits keep their hash
            if not confirmed(project, rec):
                placed[-1].append("waits")
            elif not in_full_set(project, cam):
                placed[-1].append("not_in_full_set")
    song_start = {s.id: s.start for s in a.songs}
    kicks = a.kick_cuts
    if kicks is not None and window is not None:
        kicks = [t for t in kicks if inside(t)]
    drops = [[d.t, d.timed, d.visible, d.beat_unsure, d.off_downbeat,
              d.confirmed and confirmed_matters(d, a.grid.unsure)] for d in a.drops if inside(d.t)]
    parts = [[p.kind, p.start, p.end, song_start.get(p.song_id)] for p in a.parts if overlaps(p.start, p.end)]
    songs = [[s.start, s.end, s.bpm] for s in a.songs if overlaps(s.start, s.end)]
    if legacy:
        drops = [[d.id, *x] for d, x in zip((d for d in a.drops if inside(d.t)), drops, strict=True)]
        parts = [[p.id, p.kind, p.start, p.end, p.song_id] for p in a.parts if overlaps(p.start, p.end)]
        songs = [[s.id, *x] for s, x in zip((s for s in a.songs if overlaps(s.start, s.end)), songs, strict=True)]
    doc = {
        "stamp": a.stamp.as_made(),
        "duration": a.duration_s,
        # timing and kind only: renaming a song or part must not make the edit stale; `confirmed`
        # only where the cut generator reads it (a drop in an unsure stretch). No ids: a drop, part
        # or song id is its place in the list (d3, p7, s2), so removing one drop would renumber the
        # rest and stale every later edit; a part's song is its song's start
        "drops": drops,
        "parts": parts,
        "songs": songs,
        "kicks": kicks,
        "grid": hashlib.sha256(json.dumps(grid).encode()).hexdigest(),
        "unsure": [u for u in a.grid.unsure if overlaps(*u)],
        "cameras": [[c.id, c.role, c.motion] for c in project.cameras],
        "recordings": placed,
        "settings": _settings_doc(settings),
    }
    if people is not None:  # who is in frame tells the cuts which camera is the DJ's: a check that comes in later moves them
        was = {r.id: r.people_was for c in project.cameras for r in c.recordings if r.people_was is not None}
        doc["people"] = {p[1]: made for p in placed if (made := was.get(p[1], people.get(p[1])))}
    return doc


def doc_hash(doc: dict) -> str:
    return hashlib.sha256(json.dumps(doc, sort_keys=True, default=str).encode()).hexdigest()
