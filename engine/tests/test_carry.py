"""What one set's settings do to another set of its night, and the way back (boothsync.carry). Nothing here touches a file."""
from __future__ import annotations

from datetime import datetime, timezone

import pytest
from pydantic import BaseModel

from boothsync import carry as c
from boothsync.project.grading import AutoCamera, AutoGrade, ColourFile, Grade
from boothsync.project.models import (
    Camera, ClipCrowd, ColourLook, ColourMatch, DjPick, EditSettings, EffectSettings, ExportSettings, Framing, FromEvent, KindOverride, LightStretch,
    PartOverride, Project, ProjectGrade, ProjectSettings, Recording, RoomSound, SongOverride, SyncResult,
)
from boothsync.project.sync_state import current_result, master_stamp
from boothsync.sync.service import to_master

from test_event import media

FILE = "0123456789ab"
ALL = c.GROUPS


def a_set(name: str, cams: str, from_s: float, order: int = 0) -> Project:
    p = Project(id=name.lower(), name=name, created_at=datetime(2027, 1, 1, tzinfo=timezone.utc), master_audio=media(f"/{name}.flac", 3600),
                from_event=FromEvent(event_id="ev", event_name="Night", set_id=name, order=order, zero_s=300, end_s=3300, from_s=from_s))
    for k in cams:
        p.cameras.append(Camera(id=k, label=f"Cam {k}", recordings=[Recording(id=f"{k}0", files=[f"/{k}.mp4"], media=[media(f"/{k}.mp4", 9000)], duration_s=9000)]))
        p.sync[f"{k}0"] = SyncResult(offset_s=10.0 - from_s, drift_ppm=5.0, confidence=0.9, status="ok", **master_stamp(p.master_audio))
    p.room_sounds = [RoomSound(id="room", label="Zoom")]
    return p


@pytest.fixture
def first() -> Project:
    p = a_set("Browny", "abc", 0)
    p.settings = ProjectSettings(width=1920, height=1080)
    p.edit_settings = EditSettings(energy=2, plan="crowd", ratios={"a": 70, "b": 20, "c": 10}, hero_drops=False, strobe=True, pace_from_energy=False, role_rules=False,
                                   kind_overrides={"drop": KindOverride(rate=4, ratios={"a": 50, "c": 50})},
                                   part_overrides=[PartOverride(t=500, rate=8)], song_overrides=[SongOverride(t=600, rate=8)])
    p.effect_settings = EffectSettings(aim_at_dj=not EffectSettings().aim_at_dj, keep_sharp=not EffectSettings().keep_sharp, drop_in="whip")
    p.export_settings = ExportSettings(lead_s=5, tail_s=6, room_camera_id="c", crowd_level="high", loudness="youtube", folder="/Videos", file_name="browny", poster_t=400,
                                       description_note="Filmed by us", artist="Browny", posters=False)
    p.clip_crowd = ClipCrowd(camera_id="room", level="low")
    p.colour_look, p.colour_files = ColourLook(name="file", file=FILE), [ColourFile(id=FILE, name="Night")]
    p.colour_match = ColourMatch(on=True, reference_id="c")
    p.grade = ProjectGrade(all=Grade(contrast=10), cameras={"a": Grade(exposure=0.5), "c": Grade(exposure=-0.5)}, looks={"b": ColourLook(name="mono")},
                           lights=[LightStretch(start=0), LightStretch(start=900, cameras={"a": Grade(exposure=1)})],
                           auto=AutoGrade(reference_id="c", chosen=True, cameras={"a": AutoCamera(state="matched"), "c": AutoCamera(state="leads")}))
    a = p.cameras[0]
    a.label, a.role, a.motion, a.zoom, a.mic_distance_m, a.full_set = "Booth", "booth", "gimbal", "half", 4.0, False
    a.recordings[0].color_override = "gp_log"
    p.room_sounds[0].mic_distance_m = 12
    p.vertical_framing = {"a": Framing(mode="fixed", x=0.3, dj=[DjPick(rec_id="a0", t=5, x=0.5)])}
    p.sync["a0"].nudge_s, p.sync["a0"].decision_rev = 0.08, 1
    return p


@pytest.fixture
def other() -> Project:
    p = a_set("Marisol", "abd", 4000, 1)
    p.edit_settings.part_overrides = [PartOverride(t=700, rate=16)]
    p.export_settings = ExportSettings(file_name="marisol", artist="Marisol", room_camera_id="d")
    p.grade.cameras = {"a": Grade(tint=5), "b": Grade(tint=6), "d": Grade(tint=7)}
    p.vertical_framing = {"a": Framing(x=0.9, dj=[DjPick(rec_id="a0", t=4100, x=0.6)])}
    return p


def _fields(model: type[BaseModel], at: str = ""):
    for k in model.model_fields:
        yield f"{at}{k}"


INSIDE = {"cameras": Camera, "cameras.recordings": Recording, "room_sounds": RoomSound, "edit_settings": EditSettings, "effect_settings": EffectSettings,
          "export_settings": ExportSettings, "clip_crowd": ClipCrowd, "grade": ProjectGrade, "vertical_framing": Framing}


def test_every_setting_is_copied_or_stays():
    """A new field on any of these has to be put in one of the two lists in boothsync/carry.py: does it mean the same in another set?"""
    every = {f for f in _fields(Project) if f not in INSIDE}
    for at, model in INSIDE.items():
        every |= {f for f in _fields(model, f"{at}.") if f not in INSIDE}
    sorted_out = [x for g in c.COPIED.values() for x in g] + list(c.STAYS)
    assert len(sorted_out) == len(set(sorted_out))
    named = set(sorted_out)
    assert every - named == set() and named - every - {"room_sounds.recordings"} == set()


def test_nothing_else_changes(first, other):
    """Every difference is in a field of the group that was asked for."""
    for g in ALL:
        for x in c.changes(other, c.carry(first, other, [g])):
            path = ".".join(k for i, k in enumerate(x.at) if not (x.at[0] in ("cameras", "room_sounds", "vertical_framing") and i == 1)
                            and not (len(x.at) > 3 and x.at[2] == "recordings" and i == 3))
            assert any(path == f or path.startswith(f"{f}.") or f.startswith(f"{path}.") for f in c.COPIED[g]), (g, x.at)


def test_color(first, other):
    new = c.carry(first, other, ["color"])
    assert (new.colour_look.file, [f.id for f in new.colour_files], new.grade.all.contrast) == (FILE, [FILE], 10)
    assert new.grade.cameras == {"a": Grade(exposure=0.5), "d": Grade(tint=7)}  # b was plain there, d isn't in that set, c isn't in this one
    assert set(new.grade.looks) == {"b"} and new.cameras[0].recordings[0].color_override == "gp_log"
    assert new.colour_match.on and new.colour_match.reference_id is None  # its own pick: that camera isn't here
    assert new.grade.auto.reference_id is None and not new.grade.auto.chosen and set(new.grade.auto.cameras) == {"a"}
    assert new.grade.lights == [] and c.wants_own_light(first)
    first.grade.auto.lights_kept, first.grade.lights = True, []
    assert not c.wants_own_light(first)


def test_cuts(first, other):
    s = c.carry(first, other, ["cuts"]).edit_settings
    assert (s.energy, s.plan, s.strobe, s.hero_drops, s.ratios) == (2, "crowd", True, False, {"a": 70, "b": 20})
    assert s.kind_overrides["drop"] == KindOverride(rate=4, ratios={"a": 50})
    assert [o.t for o in s.part_overrides] == [700] and s.song_overrides == []


def test_motion_and_sound(first, other):
    new = c.carry(first, other, ["motion", "sound"])
    assert (new.effect_settings.drop_in, new.effect_settings.keep_sharp) == ("whip", first.effect_settings.keep_sharp)
    e = new.export_settings
    assert (e.lead_s, e.tail_s, e.crowd_level, e.loudness, e.room_camera_id) == (5, 6, "high", "youtube", "d")  # c isn't here
    assert (new.clip_crowd.camera_id, new.clip_crowd.level, e.folder) == ("room", "low", None)


def test_export(first, other):
    e = c.carry(first, other, ["export"])
    assert (e.settings.width, e.export_settings.folder, e.export_settings.posters, e.export_settings.description_note) == (1920, "/Videos", False, "Filmed by us")
    assert (e.export_settings.file_name, e.export_settings.poster_t, e.export_settings.artist) == ("marisol", None, "Marisol")
    other.export_settings.artist = None
    assert c.carry(first, other, ["export"]).export_settings.artist == "Browny"


def test_cameras_and_moves_made_by_hand(first, other):
    new = c.carry(first, other, ["cameras"])
    a = new.cameras[0]
    assert (a.label, a.role, a.motion, a.zoom, a.mic_distance_m, a.full_set) == ("Booth", "booth", "gimbal", "half", 4.0, None)
    assert new.cameras[2] == other.cameras[2] and new.room_sounds[0].mic_distance_m == 12
    crop = new.vertical_framing["a"]
    assert (crop.x, [d.t for d in crop.dj]) == (0.3, [4100])
    there, here = first.sync["a0"], current_result(new, "a0")
    assert to_master(here, 100.0) == pytest.approx(to_master(there, 100.0) - 4000)  # the same moment of the night
    assert new.sync["b0"] == other.sync["b0"]
    first.sync["b0"] = first.sync["b0"].model_copy(update={"status": "manual", "offset_s": 33.0, "decision_rev": 1})
    assert c.carry(first, other, ["cameras"]).sync["b0"].offset_s == pytest.approx(33.0 - 4000)


def _came(p, rid):
    r = p.sync[rid]
    p.from_event.placed = {rid: (r.offset_s, r.nudge_s, r.drift_ppm)}


def test_accepting_a_camera_where_it_was_moves_it_nowhere(first, other):
    for p in (first, other):
        p.sync["a0"].status, p.sync["a0"].nudge_s, p.sync["a0"].decision_rev = "needs_review", 0.0, 0
        _came(p, "a0")
    first.sync["a0"].status, first.sync["a0"].decision_rev = "ok", 1
    new = c.carry(first, other, ["cameras"]).sync["a0"]
    assert (new.status, new.nudge_s) == ("ok", 0.0)  # it waited for the same answer there
    other.sync["a0"].status, other.sync["a0"].nudge_s, other.sync["a0"].decision_rev = "manual", 0.2, 1
    assert c.carry(first, other, ["cameras"]).sync["a0"].nudge_s == 0.2  # the other set's own fix stays


def test_a_move_after_syncing_again_goes_along(first, other):
    """Syncing again starts the count of decisions over."""
    first.sync["a0"].decision_rev = 1
    _came(first, "a0")
    first.sync["a0"].nudge_s += 0.3
    assert c.carry(first, other, ["cameras"]).sync["a0"].nudge_s == first.sync["a0"].nudge_s


def test_only_moves_made_in_the_set_go_along(first, other):
    """Both came with a nudge of 80 ms, made on the whole night."""
    for p in (first, other):
        p.sync["a0"].nudge_s, p.sync["a0"].decision_rev = 0.08, 1
        _came(p, "a0")
    other.sync["a0"].nudge_s, other.sync["a0"].decision_rev = 0.12, 2
    assert c.carry(first, other, ["cameras"]).sync["a0"].nudge_s == 0.12  # never moved in the first: the other's stays
    first.sync["a0"].nudge_s, first.sync["a0"].decision_rev = 0.0, 2
    assert c.carry(first, other, ["cameras"]).sync["a0"].nudge_s == 0.0  # put back to nothing is a move too
    first.from_event.from_s = None  # other music: nobody knows where it is in the night
    assert c.carry(first, other, ["cameras"]).sync["a0"].nudge_s == 0.12


def test_neither_is_changed_and_undo_is_exact(first, other):
    was = first.model_copy(deep=True), other.model_copy(deep=True)
    new = c.carry(first, other, ALL)
    assert (first, other) == was
    had = c.Carried(from_id="x", from_name="x", groups=list(ALL), changes=c.changes(other, new))
    assert not c.changed_since(new, had) and c.put_back(new, had) == other


def test_undo_leaves_what_was_done_since(first, other):
    new = c.carry(first, other, ALL)
    had = c.Carried(from_id="x", from_name="x", groups=list(ALL), changes=c.changes(other, new))
    new.name, new.grade.cameras["b"] = "Renamed", Grade(exposure=1)
    new.cameras = [x for x in new.cameras if x.id != "a"]  # its camera is gone: passed over
    assert c.changed_since(new, had)
    back = c.put_back(new, had, in_use=lambda _id: True)
    assert back.name == "Renamed" and [x.id for x in back.cameras] == ["b", "d"] and [f.id for f in back.colour_files] == [FILE]
    new = c.carry(first, other, ALL)
    new.export_settings.file_name = "mine"  # not something that was copied
    assert not c.changed_since(new, had) and c.put_back(new, had).export_settings.file_name == "mine"
