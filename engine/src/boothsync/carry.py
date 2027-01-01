"""One set's settings on the other sets of its night: what goes along, what each set keeps, and the way back.

`carry` is pure. Only what is listed in COPIED goes along, and every setting a project has is in COPIED or in STAYS
(tests/test_carry.py fails for one that is in neither): a time of one set means nothing in another, so nothing that is
kept by its time is ever copied. Cameras and recordings are the same ones in every set of a night, and go by their ids.
"""
from __future__ import annotations

import json
import os
import shutil
from collections.abc import Callable, Collection, Iterable
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel

from boothsync import angles
from boothsync.edit.models import Edit
from boothsync.event import PLACED
from boothsync.event_split import shifted
from boothsync.look_files import FOLDER, table_path
from boothsync.project.models import Camera, EditSettings, Framing, FromEvent, KindOverride, Project, ProjectGrade, RoomSound, SyncResult
from boothsync.project.sync_state import current_result
from boothsync.sync.review import review_camera

Group = Literal["color", "cuts", "motion", "sound", "export", "cameras"]
GROUPS: tuple[Group, ...] = ("color", "cuts", "motion", "sound", "export", "cameras")

_MIX = ("camera_id", "level", "custom_db", "remove_pa", "ride", "loudness", "loudness_custom_lufs")
_SOUND = ("lead_s", "tail_s", "room_camera_id", "crowd_level", "crowd_custom_db", "picture_fade_s", "room_fade_s", "crossfade_s",
          "crowd_remove_pa", "crowd_pa_method", "crowd_ride", "loudness", "loudness_custom_lufs")
_EXPORT = ("song_sequences", "multicam_sequence", "graded_clips", "posters", "video", "folder", "description_note", "fps", "mp3_quality")
_CUTS = ("energy", "plan", "ratios", "kind_overrides", "hero_drops", "strobe", "pace_from_energy", "role_rules")
_MOTION = ("motion", "kinds", "aim_at_dj", "pan_wides", "snap_on_drop", "beat_pulse", "drop_in", "keep_sharp")
_CAMERA = ("label", "role", "motion", "zoom", "motion_pct", "mic_distance_m", "source")

COPIED: dict[Group, tuple[str, ...]] = {
    "color": ("colour_match", "colour_look", "colour_files", "grade.all", "grade.cameras", "grade.looks", "grade.unlit", "grade.auto",
              "grade.lights",  # not copied: they are times. Cleared, and looked for again in the set itself (api/carry.py)
              "cameras.recordings.color_override"),
    "cuts": tuple(f"edit_settings.{k}" for k in _CUTS),
    "motion": tuple(f"effect_settings.{k}" for k in _MOTION),
    "sound": (*(f"export_settings.{k}" for k in _SOUND), *(f"clip_crowd.{k}" for k in _MIX)),
    "export": ("settings", *(f"export_settings.{k}" for k in _EXPORT), "export_settings.artist", "clip_video"),
    "cameras": (*(f"cameras.{k}" for k in _CAMERA), "vertical_framing.mode", "vertical_framing.x", "room_sounds.label", "room_sounds.mic_distance_m", "sync"),
}
STAYS: tuple[str, ...] = (
    "schema_version", "id", "name", "created_at", "master_audio", "master_offline", "master_drive_away", "analysis_overrides",
    "analysis_overrides_by_master", "clips", "tracklist", "checked", "event", "from_event", "one_set",
    "edit_settings.part_overrides", "edit_settings.song_overrides", "effect_settings.parts", "effect_settings.songs",
    "export_settings.last_export", "export_settings.last_video", "export_settings.last_editor", "export_settings.file_name", "export_settings.poster_t",
    "grade.version", "grade.sections", "vertical_framing.dj",
    "cameras.id", "cameras.full_set", "cameras.angle_of", "cameras.view", "cameras.follow",
    "room_sounds.id", "room_sounds.channels",
    *(f"cameras.recordings.{k}" for k in ("id", "files", "media", "duration_s", "offline", "missing", "drive_away", "proxy_path", "view", "angle_of",
                                          "picture_was", "people_was", "warnings", "audio_pair", "audio_gain_db", "tracks", "tracks_set")),
    "room_sounds.recordings",
)


# -- copying ---------------------------------------------------------------------


def _color(src: Project, out: Project, both: set[str]) -> None:
    here = {c.id for c in out.cameras}
    out.colour_look = src.colour_look.model_copy(deep=True)
    out.colour_match = src.colour_match.model_copy(deep=True)
    if out.colour_match.reference_id not in here:
        out.colour_match.reference_id = None  # the set picks its own
    have = {f.id for f in out.colour_files}
    used = {x.file for x in (src.colour_look, *(src.grade.looks[k] for k in both if k in src.grade.looks))}
    out.colour_files = [*out.colour_files, *(f.model_copy() for f in src.colour_files if f.id in used and f.id not in have)]
    old, new = out.grade, src.grade.model_copy(deep=True)

    def of_both(mine: dict, theirs: dict) -> dict:
        return {k: v for k, v in mine.items() if k not in both} | {k: v for k, v in theirs.items() if k in both}

    auto = new.auto
    if auto is not None:
        auto = auto.model_copy(update={"cameras": {k: v for k, v in auto.cameras.items() if k in both}, "lights_kept": False,
                                       "reference_id": auto.reference_id if auto.reference_id in here else None,
                                       "chosen": auto.chosen and auto.reference_id in here})
    out.grade = ProjectGrade(all=new.all, cameras=of_both(old.cameras, new.cameras), looks=of_both(old.looks, new.looks),
                             sections=old.sections, lights=[], auto=auto,
                             unlit=sorted({k for k in old.unlit if k not in both} | {k for k in new.unlit if k in both}))
    filmed = {r.id: r.color_override for c in src.cameras for r in c.recordings}
    for cam in out.cameras:  # how it was filmed is what the grade is laid over
        for r in cam.recordings:
            if r.id in filmed:
                r.color_override = filmed[r.id]


def _cuts(src: Project, out: Project) -> None:
    here = {c.id for c in out.cameras}

    def mine(ratios: dict[str, int] | None) -> dict[str, int] | None:
        return None if ratios is None else {k: v for k, v in ratios.items() if k in here} or None  # a camera it doesn't name gets a fair share

    s = src.edit_settings
    kinds = {k: o.model_copy(update={"ratios": mine(o.ratios)}) for k, o in s.kind_overrides.items()}
    out.edit_settings = EditSettings.model_validate(out.edit_settings.model_dump() | s.model_dump(include=set(_CUTS)) | {
        "ratios": mine(s.ratios) or {}, "kind_overrides": {k: o.model_dump() for k, o in kinds.items() if o != KindOverride()}})


def _sound(src: Project, out: Project) -> None:
    here = {row.id for row in (*out.cameras, *out.room_sounds)}

    def heard(theirs: str | None, mine: str | None) -> str | None:
        return theirs if theirs is None or theirs in here else mine

    a, b, c, d = src.export_settings, out.export_settings, src.clip_crowd, out.clip_crowd
    out.export_settings = b.model_copy(update={k: getattr(a, k) for k in _SOUND} | {"room_camera_id": heard(a.room_camera_id, b.room_camera_id)})
    out.clip_crowd = d.model_copy(update={k: getattr(c, k) for k in _MIX} | {"camera_id": heard(c.camera_id, d.camera_id)})


def _export(src: Project, out: Project) -> None:
    a, b = src.export_settings.model_copy(deep=True), out.export_settings
    out.export_settings = b.model_copy(update={k: getattr(a, k) for k in _EXPORT} | {"artist": b.artist or a.artist})  # each set has its own DJ
    out.settings = src.settings.model_copy(deep=True)
    out.clip_video = src.clip_video.model_copy(deep=True) if src.clip_video is not None else None


def _as_it_came(s: FromEvent, rid: str, res: SyncResult) -> bool:
    """Still at the place the whole night gave it: accepting it there is no move."""
    came = s.placed.get(rid)
    return came is not None and all(abs(x - y) <= 1e-6 for x, y in zip(came, (res.offset_s, res.nudge_s, res.drift_ppm)))


def _placed_by_hand(src: Project, out: Project) -> None:
    """Each move made by hand in the set (not one the whole night came with), for the same recording, at the same moment
    of the night. One that was only accepted where it was is accepted in the other set too, if it still waits there."""
    a, b = src.from_event, out.from_event
    if a is None or b is None or a.from_s is None or b.from_s is None or out.master_audio is None:  # None: it has other music by now
        return
    for row in (*out.cameras, *out.room_sounds):
        moved = False
        for r in row.recordings:
            theirs, mine = current_result(src, r.id), current_result(out, r.id)
            if theirs is None or theirs.status not in PLACED or theirs.decision_rev == 0:
                continue
            if _as_it_came(a, r.id, theirs) and (mine is None or mine.status != "needs_review" or not _as_it_came(b, r.id, mine)):
                continue
            new = shifted(theirs, b.from_s - a.from_s, out.master_audio)
            if mine is None or (mine.status, mine.drift_ppm, mine.nudge_s) != (new.status, new.drift_ppm, new.nudge_s) or abs(mine.offset_s - new.offset_s) > 1e-6:
                out.sync[r.id], moved = new, True
        if moved:
            out.sync.update(review_camera(row, out.sync))


def _cameras(src: Project, out: Project) -> None:
    theirs: dict[str, Camera | RoomSound] = {x.id: x for x in (*src.cameras, *src.room_sounds)}
    for cam in out.cameras:
        if isinstance(a := theirs.get(cam.id), Camera):
            for k in _CAMERA:
                setattr(cam, k, getattr(a, k))
            was, now = out.vertical_framing.get(cam.id), src.vertical_framing.get(cam.id)
            if was is not None or now is not None:
                crop = now or Framing()
                out.vertical_framing[cam.id] = Framing(mode=crop.mode, x=crop.x, dj=was.dj if was is not None else [])
    for room in out.room_sounds:
        if isinstance(a := theirs.get(room.id), RoomSound):
            room.label, room.mic_distance_m = a.label, a.mic_distance_m
    _placed_by_hand(src, out)


def carry(src: Project, dst: Project, groups: Collection[str]) -> Project:
    """`dst` with `src`'s settings of those groups. Neither is changed."""
    out = dst.model_copy(deep=True)
    both = {c.id for c in src.cameras} & {c.id for c in dst.cameras}
    steps: dict[str, Callable[[], None]] = {
        "color": lambda: _color(src, out, both), "cuts": lambda: _cuts(src, out),
        "motion": lambda: setattr(out, "effect_settings", out.effect_settings.model_copy(
            update={k: getattr(src.effect_settings.model_copy(deep=True), k) for k in _MOTION})),
        "sound": lambda: _sound(src, out), "export": lambda: _export(src, out), "cameras": lambda: _cameras(src, out)}
    for g in GROUPS:
        if g in groups:
            steps[g]()
    angles.settle(out)
    return out


def wants_own_light(src: Project) -> bool:
    """Whether the set looked for where its room's light changes, and its user didn't put that aside."""
    auto = src.grade.auto
    return auto is not None and (bool(src.grade.lights) or not auto.lights_kept)


def bring_color_files(src: Project, src_dir: Path, out: Project, dst_dir: Path) -> None:
    """The tables and originals of the color files `out` uses and doesn't have yet."""
    for f in out.colour_files:
        if not any(f.id == x.id for x in src.colour_files):
            continue
        for path in [table_path(src_dir, f.id), *(src_dir / FOLDER).glob(f"{f.id}-original.*")]:
            dest = dst_dir / FOLDER / path.name
            if path.is_file() and not dest.exists():
                dest.parent.mkdir(parents=True, exist_ok=True)
                tmp = dest.with_name(f".{dest.name}.part")
                try:
                    shutil.copyfile(path, tmp)
                    os.replace(tmp, dest)
                finally:
                    tmp.unlink(missing_ok=True)


# -- the way back ----------------------------------------------------------------

Key = tuple[str, ...]
# what is looked into, "*" for any key of it; everything else is one value, put back whole
_INTO = {(), ("cameras",), ("cameras", "*"), ("cameras", "*", "recordings"), ("cameras", "*", "recordings", "*"), ("room_sounds",), ("room_sounds", "*"),
         ("edit_settings",), ("effect_settings",), ("export_settings",), ("clip_crowd",), ("grade",), ("grade", "cameras"), ("grade", "looks"),
         ("vertical_framing",), ("vertical_framing", "*"), ("sync",), ("colour_files",)}
# what reading a project works out again by itself: never a change somebody made
_READ = {"offline", "missing", "drive_away", "master_offline", "master_drive_away"}


class Change(BaseModel):
    at: list[str]
    had: bool  # False: it wasn't there
    was: Any = None
    has: bool
    now: Any = None


class Recut(BaseModel):
    """The full set's cuts before they were made again with the copied settings."""

    made: str  # cut_print of the cuts that were made: others by now are somebody's work, and stay
    before: Edit


class Carried(BaseModel):
    """What the last copying changed in a set (<project>/edit/carried.json)."""

    from_id: str
    from_name: str
    groups: list[str]
    changes: list[Change]
    recut: Recut | None = None


def _items(x: Any) -> dict[str, Any]:
    return {str(i["id"]): i for i in x} if isinstance(x, list) else x or {}


def _looked_into(at: Key) -> bool:
    return any(len(p) == len(at) and all(a in ("*", b) for a, b in zip(p, at, strict=True)) for p in _INTO)


def _differences(a: Any, b: Any, at: Key = ()) -> Iterable[Change]:
    a, b = _items(a), _items(b)
    for k in dict.fromkeys([*a, *b]):
        if k in _READ:
            continue
        here = (*at, k)
        if k in a and k in b and a[k] is not None and b[k] is not None and _looked_into(here):
            yield from _differences(a[k], b[k], here)
        elif (k in a) != (k in b) or a.get(k) != b.get(k):
            yield Change(at=list(here), had=k in a, was=a.get(k), has=k in b, now=b.get(k))


def _doc(p: Project) -> dict:
    """The project as it is saved, with what is left out there while there is nothing in it."""
    return {"colour_files": [], "grade": ProjectGrade().model_dump(mode="json"), **p.model_dump(mode="json")}


def changes(before: Project, after: Project) -> list[Change]:
    return list(_differences(_doc(before), _doc(after)))


def _parent(doc: dict, at: list[str]) -> Any:
    """What holds the value, a dict or a list of things with ids; None when that is gone."""
    x: Any = doc
    for k in at[:-1]:
        x = next((i for i in x if str(i["id"]) == k), None) if isinstance(x, list) else x.get(k)
        if x is None:
            return None
    return x


def _value(doc: dict, at: list[str]) -> tuple[bool, Any]:
    holds = _items(_parent(doc, at))
    return at[-1] in holds, holds.get(at[-1])


def changed_since(p: Project, c: Carried) -> bool:
    """Whether something that was copied says something else by now."""
    doc = _doc(p)
    return any(_value(doc, x.at) != (x.has, x.now) for x in c.changes if x.at[0] != "colour_files")


def put_back(p: Project, c: Carried, in_use: Callable[[str], bool] = lambda _id: False) -> Project:
    """`p` with what was copied as it was before. What has gone since (a camera) is passed over, and a color file somebody
    uses by now stays."""
    doc = _doc(p)
    files = [x for x in c.changes if x.at[0] == "colour_files"]
    for x in [x for x in c.changes if x.at[0] != "colour_files"]:
        holds = _parent(doc, x.at)
        if not isinstance(holds, dict):
            continue
        if x.had:
            holds[x.at[-1]] = x.was
        else:
            holds.pop(x.at[-1], None)
    rest = json.dumps({k: v for k, v in doc.items() if k != "colour_files"})
    gone = {x.at[-1] for x in files if not x.had and f'"{x.at[-1]}"' not in rest and not in_use(x.at[-1])}
    doc["colour_files"] = [f for f in doc.get("colour_files") or [] if f["id"] not in gone]
    return Project.model_validate(doc)


def become(p: Project, new: Project) -> None:
    for k in Project.model_fields:
        setattr(p, k, getattr(new, k))


def _path(project_dir: Path) -> Path:
    return project_dir / "edit" / "carried.json"


def remember(project_dir: Path, c: Carried) -> None:
    path = _path(project_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.part")
    tmp.write_text(c.model_dump_json(), encoding="utf-8")
    os.replace(tmp, path)


def remembered(project_dir: Path) -> Carried | None:
    try:
        return Carried.model_validate_json(_path(project_dir).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def forget(project_dir: Path) -> None:
    _path(project_dir).unlink(missing_ok=True)
