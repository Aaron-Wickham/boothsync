"""Connect an AI: what the screens can do, the tools can do too, and it can be taken back."""
from __future__ import annotations

import base64
import subprocess

import numpy as np
import pytest

from boothsync.media.color import own_cube_path, write_cube
from boothsync.project.grading import Grade
from boothsync.project.models import LightStretch, Recording, RoomSound, RoomTrack
from test_ai_tools import Ai, ai, cuts, project  # noqa: F401
from test_analysis_effective import bar_t
from test_api import client, media, new_project, wait_idle  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import add_recording, rig  # noqa: F401
from test_watermark import image, needs_sips


def undo(ai, pid):  # noqa: F811
    return ai("undo_last_change", project_id=pid)["undone"]


def change(client, pid, apply):  # noqa: F811
    client.app.state.services.mutate(pid, apply)


def songs(ai, pid):  # noqa: F811
    return ai("list_drops_and_songs", project_id=pid)["songs"]


def with_room(client, pid):  # noqa: F811
    change(client, pid, lambda p: p.room_sounds.append(RoomSound(id="room1", label="Recorder")))
    return "room1"


@pytest.fixture
def filmed(client, media, ai):  # noqa: F811
    """A project with a picture that can be looked at."""
    pid = new_project(client)
    ai("import_media", project_id=pid, music=str(media[0]), cameras=[{"name": "Wide", "files": [str(media[1])]}])
    wait_idle(client, pid)
    return pid, project(client, pid)["cameras"][0]["id"]


# -- the project ------------------------------------------------------------------------


def test_a_room_sound_has_a_name_and_a_distance(client, rig, ai):  # noqa: F811
    pid, (wide, _) = rig
    room = with_room(client, pid)
    got = ai("set_camera", project_id=pid, camera_id=room, name="Balcony", meters_from_speakers=12)
    assert got["name"] == "Balcony" and got["meters_from_speakers"] == 12
    assert "no picture" in ai.no("set_camera", project_id=pid, camera_id=room, role="wide")
    undo(ai, pid)
    assert project(client, pid)["room_sounds"][0]["label"] == "Recorder" and not project(client, pid)["room_sounds"][0]["mic_distance_m"]
    assert ai("set_camera", project_id=pid, camera_id=wide, meters_from_speakers=20)["meters_from_speakers"] == 20
    undo(ai, pid)
    assert not next(c for c in project(client, pid)["cameras"] if c["id"] == wide)["mic_distance_m"]


def test_which_tracks_of_a_room_sound_are_heard(client, rig, ai):  # noqa: F811
    pid, _ = rig

    def recorder(p):
        tracks = [RoomTrack(name=n, label=n, files=[f"/away/{n}.wav"], media=[], on=n == "Mic") for n in ("Mic", "Tr1_2")]
        p.room_sounds.append(RoomSound(id="room1", label="Recorder", recordings=[Recording(id="room1-r", files=["/away/Mic.wav"], media=[], duration_s=400.0, tracks=tracks)]))

    change(client, pid, recorder)
    heard = lambda: [t["name"] for r in ai("project_status", project_id=pid)["cameras"] if r["id"] == "room1" for t in r["tracks"] if t["heard"]]  # noqa: E731
    assert heard() == ["Mic"]
    ai("set_camera", project_id=pid, camera_id="room1", heard_tracks=["Tr1_2"])
    assert heard() == ["Tr1_2"]
    assert "no such track" in ai.no("set_camera", project_id=pid, camera_id="room1", heard_tracks=["Mix"])


def test_background_work_is_repeated_and_stopped(client, rig, ai):  # noqa: F811
    pid, _ = rig
    work = ai("change_work", project_id=pid, do="analyze_again")["work"]
    assert work["status"] in ("queued", "running", "done")
    ai("change_work", project_id=pid, do="stop", id=work["id"])
    wait_idle(client, pid)
    assert "no such work" in ai.no("change_work", project_id=pid, do="retry", id="nope")


def test_the_projects_name_and_size(client, rig, ai):  # noqa: F811
    pid, _ = rig
    was = ai("project_status", project_id=pid)
    got = ai("set_project", project_id=pid, name="Night Two", width=1280, height=720, fps="25")
    assert got["name"] == "Night Two" and got["cut_as"] == {"width": 1280, "height": 720, "fps": 25}
    undo(ai, pid)
    now = ai("project_status", project_id=pid)
    assert now["name"] == was["name"] and now["cut_as"] == was["cut_as"]
    assert [p["name"] for p in ai("list_projects")["projects"] if p["id"] == pid] == [was["name"]]


def test_what_is_taken_out_stays_on_the_disk_and_comes_back(client, filmed, media, ai):  # noqa: F811
    pid, cam = filmed
    rec = ai("project_status", project_id=pid)["cameras"][0]["recordings"][0]
    assert rec["files"] == [media[1].name]
    for what in (rec["id"], cam):
        before = project(client, pid)["cameras"]
        ai("take_out", project_id=pid, id=what)
        assert project(client, pid)["cameras"] != before and media[1].is_file()
        undo(ai, pid)
        assert [(c["id"], c["label"], [r["id"] for r in c["recordings"]]) for c in project(client, pid)["cameras"]] == [(c["id"], c["label"], [r["id"] for r in c["recordings"]]) for c in before]
    assert "no camera, room sound or recording" in ai.no("take_out", project_id=pid, id="nope")


def test_a_project_off_the_list_keeps_its_folder_and_opens_again(client, rig, ai):  # noqa: F811
    pid, _ = rig
    folder = client.app.state.services.store.project_dir(pid)
    got = ai("take_project_off_list", project_id=pid)
    assert got["folder"] == str(folder) and (folder / "project.json").is_file()
    assert pid not in [p["id"] for p in ai("list_projects")["projects"]]
    ai("open_project", folder=got["folder"])
    assert pid in [p["id"] for p in ai("list_projects")["projects"]]


def test_a_recording_goes_to_another_camera(client, rig, ai):  # noqa: F811
    pid, (wide, crowd) = rig

    def files(p):  # when each was filmed is told from its files
        for c in p.cameras:
            c.recordings[0].files = [f"/away/{c.label}.mov"]

    change(client, pid, files)
    ai("move_recording", project_id=pid, recording_id=f"{crowd}-r", camera_id=wide)
    cams = {c["id"]: [r["id"] for r in c["recordings"]] for c in project(client, pid)["cameras"]}
    assert set(cams[wide]) == {f"{wide}-r", f"{crowd}-r"} and not cams.get(crowd)


def test_a_tracklist_is_given_and_taken_back(client, rig, ai):  # noqa: F811
    pid, _ = rig
    was = [s["name"] for s in songs(ai, pid)]
    got = ai("set_tracklist", project_id=pid, text="0:00 Ann Example - First Light\n1:30 Bo Sample - Second Wave")
    assert got["songs_in_it"] == 2
    undo(ai, pid)
    assert not (project(client, pid)["tracklist"] or {}).get("tracks") and [s["name"] for s in songs(ai, pid)] == was


# -- the music --------------------------------------------------------------------------


def test_a_spot_is_described_from_the_analysis(client, rig, ai):  # noqa: F811
    pid, _ = rig
    d = ai("list_drops_and_songs", project_id=pid)["drops"][0]["t"]
    got = ai("hear_spot", project_id=pid, start=max(0, d - 20), end=d + 20)
    assert [x["t"] for x in got["drops"]] == [d] and got["songs"]
    assert all(0 <= x[k] <= 100 for x in got["lines"] for k in ("loudness", "kick", "bass", "vocals", "rising"))
    assert len(ai("hear_spot", project_id=pid, start=0, end=9999)["lines"]) <= 48
    assert "after start" in ai.no("hear_spot", project_id=pid, start=9, end=9)
    assert "no analyzed music" in ai.no("hear_spot", project_id=pid, start=90000, end=90001)


def test_single_drops_change_and_are_never_called_checked(client, rig, ai):  # noqa: F811
    pid, _ = rig
    was = ai("list_drops_and_songs", project_id=pid)["drops"]
    got = ai("change_drops", project_id=pid, changes=[{"do": "add", "t": bar_t(50)}, {"do": "remove", "t": was[0]["t"]}])
    ts = [d["t"] for d in got["drops"]]
    assert was[0]["t"] not in ts and any(abs(t - bar_t(50)) < 0.05 for t in ts) and "listen" in got["next"]
    new = next(d["t"] for d in got["drops"] if abs(d["t"] - bar_t(50)) < 0.05)
    moved = [d["t"] for d in ai("change_drops", project_id=pid, changes=[{"do": "move", "t": new, "to": bar_t(52)}])["drops"]]
    assert any(abs(t - bar_t(52)) < 0.05 for t in moved) and new not in moved
    undo(ai, pid), undo(ai, pid)
    assert ai("list_drops_and_songs", project_id=pid)["drops"] == was
    assert "needs to" in ai.no("change_drops", project_id=pid, changes=[{"do": "move", "t": 3}])


def test_songs_are_renamed_and_their_starts_moved(client, rig, ai):  # noqa: F811
    pid, _ = rig
    if len(songs(ai, pid)) < 2:
        ai("change_songs", project_id=pid, changes=[{"do": "split", "t": bar_t(60)}])
    was = songs(ai, pid)
    first, second = was[0], was[1]
    at = second["start"]["t"]
    got = ai("change_songs", project_id=pid, changes=[{"do": "rename", "t": at + 1, "name": "Second Wave"}, {"do": "rename", "t": first["start"]["t"] + 1, "name": "First Light"}])["songs"]
    assert [s["name"] for s in got[:2]] == ["First Light", "Second Wave"]
    got = ai("change_songs", project_id=pid, changes=[{"do": "move_start", "t": at + 1, "to": at - 16}])["songs"]
    assert len(got) == len(was) and abs(got[1]["start"]["t"] - (at - 16)) < 2.1
    assert [s["name"] for s in got[:2]] == ["First Light", "Second Wave"]
    got = ai("change_songs", project_id=pid, changes=[{"do": "join", "t": got[1]["start"]["t"] + 1}])["songs"]
    assert len(got) == len(was) - 1 and got[0]["name"] == "First Light"
    undo(ai, pid), undo(ai, pid), undo(ai, pid)
    assert songs(ai, pid) == was
    assert "music_start" in ai.no("change_songs", project_id=pid, changes=[{"do": "move_start", "t": first["start"]["t"] + 1, "to": 9}])


def test_a_song_keeps_its_name_when_it_is_split(client, rig, ai):  # noqa: F811
    pid, _ = rig
    one = songs(ai, pid)[0]
    start, end = one["start"]["t"], one["end"]["t"]
    for share in (0.25, 0.75):  # before and after the middle, where its name is kept
        got = ai("change_songs", project_id=pid, changes=[{"do": "rename", "t": start + 1, "name": "First Light"}, {"do": "split", "t": start + share * (end - start)}])["songs"]
        assert got[0]["name"] == "First Light" and got[1]["name"] != "First Light"
        undo(ai, pid)


def test_what_was_made_before_a_change_that_fails_is_said_and_taken_back(client, rig, ai):  # noqa: F811
    pid, _ = rig
    was = songs(ai, pid)
    said = ai.no("change_songs", project_id=pid, changes=[{"do": "rename", "t": was[0]["start"]["t"] + 1, "name": "One"}, {"do": "join", "t": was[0]["start"]["t"] + 1}])
    assert said.startswith("changes[1]:") and "undo_last_change" in said
    assert songs(ai, pid)[0]["name"] == "One"
    undo(ai, pid)
    assert songs(ai, pid) == was


def test_sections_change_kind_and_edges(client, rig, ai):  # noqa: F811
    pid, _ = rig
    parts = lambda: ai("list_drops_and_songs", project_id=pid)["sections"]  # noqa: E731
    was = parts()
    one = was[1]
    kind = next(k for k in ("verse", "groove") if k != one["kind"])
    ai("change_sections", project_id=pid, changes=[{"do": "kind", "t": one["start"] + 0.5, "kind": kind}])
    assert any(p["kind"] == kind and abs(p["start"] - one["start"]) < 0.05 for p in parts())
    undo(ai, pid)
    assert parts() == was
    to = one["end"] - 8
    ai("change_sections", project_id=pid, changes=[{"do": "end", "t": one["start"] + 0.5, "to": to}])
    assert abs(next(p for p in parts() if abs(p["start"] - one["start"]) < 0.05)["end"] - to) < 2.1
    undo(ai, pid)
    assert parts() == was
    assert "needs kind" in ai.no("change_sections", project_id=pid, changes=[{"do": "kind", "t": 3}])


# -- cuts and motion --------------------------------------------------------------------


def test_cut_about_every_for_one_kind_of_section(client, rig, ai):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    ai("set_cut_settings", project_id=pid, cut_every=[{"section_type": "breakdown", "beats": "8"}, {"section_type": "build", "beats": "16", "speed_up_to": "2"}])
    kinds = project(client, pid)["edit_settings"]["kind_overrides"]
    assert kinds["breakdown"]["rate"] == 8 and list(kinds["build"]["ramp"]) == [16, 2]
    said = ai("set_cut_settings", project_id=pid, camera_rules=False, cut_every=[{"song_at": bar_t(20), "beats": "4"}, {"section_type": "breakdown", "beats": "automatic"}])["settings"]
    assert said["role_rules"] is False and [s["rate"] for s in said["by_song"]] == [4]
    assert not (said["by_section_type"].get("breakdown") or {}).get("rate")
    undo(ai, pid), undo(ai, pid)
    assert project(client, pid)["edit_settings"]["kind_overrides"] == {}
    assert "one of section_type" in ai.no("set_cut_settings", project_id=pid, cut_every=[{"beats": "4"}])


def test_a_cut_that_is_joined_or_locked_is_said(client, rig, ai):  # noqa: F811
    pid, cams = rig
    ai("make_cuts", project_id=pid)
    have = cuts(client, pid)
    i = next(i for i in range(1, len(have) - 1) if have[i - 1][1] != have[i][1])
    got = ai("change_cuts", project_id=pid, changes=[{"do": "camera", "t": have[i][0] + 0.1, "camera_id": have[i - 1][1]}])
    (now,) = got["now"]
    assert "joined" in now and now["start"] <= have[i - 1][0] + 1e-3 and now["locked"] and "locked_by_this" in now


def test_a_preset_is_the_panels_own_tile_and_fifty_is_as_it_is_made(client, rig, ai):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    client.post(f"/api/projects/{pid}/edit/effects/preset", json={"preset_id": "cinematic"})
    tile = project(client, pid)["effect_settings"]
    ai("set_motion", project_id=pid, preset="subtle")
    for more in ({}, {"intensity": 50}):
        said = ai("set_motion", project_id=pid, preset="cinematic", **more)["motion"]
        assert project(client, pid)["effect_settings"] == tile and said["preset"] == "cinematic"
    ai("set_motion", project_id=pid, preset="cinematic", intensity=100)
    zoom, twice = tile["motion"]["params"]["zoom"], project(client, pid)["effect_settings"]["motion"]["params"]["zoom"]
    assert all(twice[k] == min(30, zoom[k] * 2) for k in zoom)


def test_keep_sharp_and_the_cameras_it_holds_still(client, rig, ai):  # noqa: F811
    pid, (wide, _) = rig
    ai("make_cuts", project_id=pid)
    ai("set_camera", project_id=pid, camera_id=wide, motion_percent=0)
    said = ai("set_motion", project_id=pid, keep_sharp=False)["motion"]
    assert said["keep_sharp"] is False and [x["camera"] for x in said["held_still"]] == ["Wide"]
    undo(ai, pid)
    assert project(client, pid)["effect_settings"]["keep_sharp"] is True


def test_a_camera_without_spare_pixels_is_said_to_stay_still(client, filmed, ai):  # noqa: F811
    from boothsync.ai.read_tools import motion_said

    v = {"motion": {"preset": {"id": "cinematic"}, "overrides": {}, "cameras": [{"id": "a", "motion_pct": 100, "sharp_zoom_pct": 0}, {"id": "b", "motion_pct": 100, "sharp_zoom_pct": 25}]},
         "effects": {"keep_sharp": True, "motion": {"on": True, "intensity": 50, "params": None}}}
    (still,) = motion_said(v, {"a": "Face", "b": "Wide"})["held_still"]
    assert still["camera"] == "Face" and "no spare pixels" in still["why"]
    v["effects"]["keep_sharp"] = False
    assert "held_still" not in motion_said(v, {})


def test_motion_of_one_level_and_back(client, rig, ai):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    was = project(client, pid)["effect_settings"]
    t = cuts(client, pid)[2][0] + 0.1
    for level in ({"section_type": "drop"}, {"song_at": bar_t(20)}, {"section_at": bar_t(20)}, {"cut_at": t}):
        said = ai("set_motion", project_id=pid, preset="subtle", numbers={"zoom_percent": 4}, **level)["motion"]
        assert sum(n for n in said["set_on_its_own"].values()) == 1, level
        assert "set_on_its_own" not in ai("set_motion", project_id=pid, same_as_rest=True, **level)["motion"]
        undo(ai, pid), undo(ai, pid)
    assert project(client, pid)["effect_settings"] == was
    assert "or none" in ai.no("set_motion", project_id=pid, preset="subtle", section_type="drop", cut_at=t)


# -- color ------------------------------------------------------------------------------


def test_each_stretch_of_room_light_is_listed_and_changed(client, rig, ai):  # noqa: F811
    pid, (wide, crowd) = rig

    def lit(p):
        p.grade.lights = [LightStretch(start=0.0, cameras={wide: Grade(exposure=-1.5)}), LightStretch(start=60.0, cameras={crowd: Grade(contrast=4)})]
        p.grade.unlit = [crowd]

    change(client, pid, lit)
    was = project(client, pid)["grade"]
    said = ai("color_state", project_id=pid)["room_light"]
    assert [x["start"] for x in said] == [0, 60] and said[0]["adds"] == {"Wide": {"exposure": -1.5}} and said[1]["adds"] == {}
    said = ai("set_light", project_id=pid, light_at=10, camera_id=wide, shadows=20)["room_light"]
    assert said[0]["adds"]["Wide"] == {"exposure": -1.5, "shadows": 20} and "Wide" not in said[1]["adds"]
    said = ai("set_light", project_id=pid, light_at=70, exposure=0.5)["room_light"]
    assert said[1]["adds"] == {"Wide": {"exposure": 0.5}, "Crowd": {"exposure": 0.5}} and "Crowd" not in said[0]["adds"]
    undo(ai, pid), undo(ai, pid)
    assert project(client, pid)["grade"] == was
    assert [round(x["start"]) for x in ai("change_room_light", project_id=pid, do="move", start=60, to=90)["room_light"]] == [0, 90]
    undo(ai, pid)
    assert len(ai("change_room_light", project_id=pid, do="join", start=60)["room_light"]) == 1
    undo(ai, pid)
    assert project(client, pid)["grade"] == was


def test_detail_and_the_finer_tools(client, rig, ai):  # noqa: F811
    pid, (wide, _) = rig
    ai("set_detail", project_id=pid, noise=20, grain=5)
    assert ai("set_detail", project_id=pid, vignette=10)["whole_set"]["detail"] == {"noise": 20, "grain": 5, "vignette": 10}
    said = ai("set_color_tools", project_id=pid, camera_id=wide, wheels=[{"tone": "shadows", "hue": 240, "amount": 10}],
              curves=[{"curve": "light", "points": [{"from": 0, "to": 0.05}, {"from": 1, "to": 1}]}], hue_curves=[{"moves": "saturation", "points": [{"hue": 100, "to": 0.4}, {"hue": 268, "to": 0.6}]}],
              one_color=[{"color": "blue", "saturation": -20}], areas=[{"shape": "oval", "x": 0.5, "y": 0.4, "exposure": 0.5}])
    cam = next(c for c in said["cameras"] if c["id"] == wide)
    assert cam["wheels"] == [{"tone": "shadows", "hue": 240, "amount": 10, "level": 0}] and cam["one_color"][0]["hue"] == 267.8 and cam["areas"][0]["exposure"] == 0.5
    assert [round(p["hue"]) for p in cam["hue_curves"][0]["points"]] == [100, 268] and cam["curves"][0]["points"][0]["to"] == 0.05
    cam = next(c for c in ai("set_color_tools", project_id=pid, camera_id=wide, areas=[], reset=["curves", "wheels"])["cameras"] if c["id"] == wide)
    assert not {"areas", "curves", "hue_curves", "wheels"} & set(cam) and cam["one_color"]
    for _ in range(4):
        undo(ai, pid)
    assert ai("color_state", project_id=pid)["whole_set"] == {}
    assert ai("match_color", project_id=pid, on=True, to_camera=wide, strength=70)["match_color"] == {"on": True, "to": "Wide", "strength": 70}
    undo(ai, pid)
    assert ai("color_state", project_id=pid)["match_color"]["on"] is False


def test_a_cameras_color_file_is_chosen_said_and_taken_off(client, filmed, ai, tmp_path):  # noqa: F811
    pid, wide = filmed
    assert "didn't film in a log" in ai.no("set_color_file", project_id=pid, camera_id=wide, remove=True)
    ai("set_how_filmed", project_id=pid, camera_id=wide, filmed="gp_log")
    own = lambda: next(c["conversion"] for c in ai("color_state", project_id=pid)["cameras"] if c["id"] == wide)  # noqa: E731
    first = own()
    assert first.startswith("BoothSync's own")
    write_cube(tmp_path / "maker.cube", lambda x: x * 0.8 + 0.1, 9)
    got = ai("set_color_file", project_id=pid, camera_id=wide, file=str(tmp_path / "maker.cube"))
    assert "maker.cube" in got["cameras"][0]["conversion"] and "every project" in got["applies_to"]
    undo(ai, pid)
    assert own() == first and not own_cube_path("gp_log").is_file()
    ai("set_color_file", project_id=pid, camera_id=wide, file=str(tmp_path / "maker.cube"))
    ai("set_color_file", project_id=pid, camera_id=wide, remove=True)
    assert own() == first and (tmp_path / "maker.cube").is_file()
    undo(ai, pid)
    assert "maker.cube" in own()
    client.post(f"/api/projects/{pid}/colour/file", json={"profile": "gp_log", "path": None})  # by the user
    assert "stays" in ai.no("undo_last_change", project_id=pid)


def test_looks_from_files_and_saved_color(client, rig, ai, tmp_path):  # noqa: F811
    pid, (wide, _) = rig
    write_cube(tmp_path / "Dusk.cube", lambda x: x * 0.9, 5)
    got = ai("change_color_files", project_id=pid, add=[str(tmp_path / "Dusk.cube")])
    (look,) = got["added"]
    assert ai("set_look", project_id=pid, look=look, strength=50)["look"] == {"id": look, "strength": 50}
    ai("set_light", project_id=pid, camera_id=wide, exposure=0.5)
    saved = ai("save_preset", project_id=pid, what="color", name="Dusk room", camera_id=wide)
    assert "already" in ai.no("save_preset", project_id=pid, what="color", name="dusk  ROOM")
    assert saved["id"] in [x["id"] for x in ai("list_choices", project_id=pid)["color_presets"]]
    assert ai("use_color_preset", project_id=pid, preset=saved["id"])["whole_set"]["exposure"] == 0.5
    undo(ai, pid)
    assert ai("change_color_files", project_id=pid, remove=look)["color_files"] == [] and (tmp_path / "Dusk.cube").is_file()


def picture(raw) -> np.ndarray:
    (got,) = [c for c in raw["content"] if c["type"] == "image"]
    data = base64.b64decode(got["data"])
    size = subprocess.run(["ffprobe", "-v", "error", "-f", "mjpeg", "-i", "-", "-show_entries", "stream=width,height", "-of", "csv=p=0"], input=data, capture_output=True, check=True).stdout
    w, h = (int(x) for x in size.split(b"\n")[0].split(b",")[:2])
    raw = subprocess.run(["ffmpeg", "-v", "error", "-f", "mjpeg", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], input=data, capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(h, w, 3)


def test_a_closer_look(client, filmed, ai):  # noqa: F811
    pid, cam = filmed
    offset = project(client, pid)["sync"][project(client, pid)["cameras"][0]["recordings"][0]["id"]]["offset_s"]
    small = picture(ai.raw("see_cameras", project_id=pid, t=offset + 1))
    own = project(client, pid)["cameras"][0]["recordings"][0]["media"][0]["width"]
    whole = picture(ai.raw("see_cameras", project_id=pid, t=offset + 1, width=3840))
    assert whole.shape[1] == own  # as it was filmed, and never made bigger
    part = picture(ai.raw("see_cameras", project_id=pid, t=offset + 1, width=3840, area={"x": 0.5, "y": 0, "w": 0.5, "h": 0.5}))
    assert abs(part.shape[1] - own / 2) <= 2 and abs(part.shape[0] - whole.shape[0] / 2) <= 2
    corner = whole[: part.shape[0], -part.shape[1]:].astype(float)
    assert np.abs(corner - part[: corner.shape[0], : corner.shape[1]]).mean() < 8 and small.size


# -- saving -----------------------------------------------------------------------------


def test_every_export_setting(client, rig, ai):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    was = client.get(f"/api/projects/{pid}/export/video?for=set").json()["recipe"]
    got = ai("set_export", project_id=pid, what="full_set", settings={"format": "prores", "prores_kind": "lt", "size": "720"})
    assert got["settings"]["codec"] == "prores" and got["settings"]["container"] == "mov" and got["settings"]["sound"] == "pcm24"
    got = ai("set_export", project_id=pid, what="full_set", settings={"format": "hevc", "mbps": 20, "fps": "30", "hdr": True})["settings"]
    assert (got["codec"], got["container"], got["sound"], got["mbps"], got["fps"], got["hdr"]) == ("hevc", "mp4", "aac", 20, "30", True)
    got = ai("set_export", project_id=pid, what="full_set", settings={"gigabytes": 2, "width": 1000, "height": 1000})["settings"]
    assert got["fit_gb"] == 2 and "mbps" not in got and (got["size"], got["width"], got["height"]) == ("custom", 1000, 1000)
    assert "HDR needs" in ai.no("set_export", project_id=pid, what="full_set", settings={"format": "h264", "hdr": True})
    assert "need file_type mov" in ai.no("set_export", project_id=pid, what="full_set", settings={"sound": "pcm16", "file_type": "mp4"})
    assert "one of quality" in ai.no("set_export", project_id=pid, what="full_set", settings={"mbps": 3, "gigabytes": 1})
    for _ in range(3):
        undo(ai, pid)
    assert client.get(f"/api/projects/{pid}/export/video?for=set").json()["recipe"] == was


@needs_sips
def test_a_watermark_on_each_kind_of_video(client, rig, ai, tmp_path):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    ai("add_clips", project_id=pid, drops=[bar_t(33)], seconds=30)
    image(tmp_path / "logo.png", 400, 100)
    assert "give an image" in ai.no("set_watermark", project_id=pid, what="full_set", on=True)
    ai("set_export", project_id=pid, what="full_set", settings={"size": "1080"})
    got = ai("set_watermark", project_id=pid, what="full_set", image=str(tmp_path / "logo.png"))["watermark"]
    fw, fh = got["frame"]
    edge = round(min(fw, fh) * 0.04)
    assert got["on"] and got["opacity"] == 100 and abs(got["across"] + got["width"] + edge - fw) <= 1 and abs(got["down"] + got["height"] + edge - fh) <= 1
    got = ai("set_watermark", project_id=pid, what="full_set", percent=50, opacity=70, across=30, down=40)["watermark"]
    assert (got["width"], got["height"], got["across"], got["down"], got["opacity"]) == (200, 50, 30, 40, 70)
    got = ai("set_watermark", project_id=pid, what="full_set", spot="center", width=300)["watermark"]
    assert got["width"] == 300 and abs(got["across"] - (fw - 300) / 2) <= 1
    assert ai("export_settings", project_id=pid)["clips"]["watermark"] is None  # each has its own
    up = ai("set_watermark", project_id=pid, what="clips", image=str(tmp_path / "logo.png"))["watermark"]
    assert up["frame"][0] < up["frame"][1] and up["across"] > up["frame"][0] / 2 and up["down"] < up["frame"][1] / 2  # top right
    assert ai("set_watermark", project_id=pid, what="full_set", on=False)["watermark"]["on"] is False
    assert ai("set_watermark", project_id=pid, what="full_set", remove=True)["watermark"] is None
    undo(ai, pid), undo(ai, pid)
    assert ai("export_settings", project_id=pid)["full_set"]["watermark"]["width"] == 300


def test_where_the_video_starts_its_fades_sound_and_files(client, rig, ai, tmp_path):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    was = project(client, pid)["export_settings"]
    got = ai("set_video_details", project_id=pid, seconds_before_music=7, seconds_after_music=9, picture_fade=1.5, file_name="Night One", posters=False, youtube_note="Thanks for watching")
    assert (got["full_set"]["start_and_end"]["seconds_before_music"], got["full_set"]["start_and_end"]["seconds_after_music"], got["full_set"]["fades"]["picture"]) == (7, 9, 1.5)
    assert got["files"]["name"] == "Night One" and got["files"]["posters"] is False and got["youtube_note"] == "Thanks for watching" and "chapters" in got
    said = ai("set_sound", project_id=pid, what="full_set", room_sound="automatic", room_db=-12, loudness="youtube", follow_the_music=False)
    assert (said["room_sound"], said["room_level"], said["room_db"], said["loudness"], said["follow_the_music"]) == ("picked by BoothSync", "custom", -12, "youtube", False)
    said = ai("set_sound", project_id=pid, what="clips", room_level="low", lufs=-10)
    assert (said["room_level"], said["loudness"], said["lufs"]) == ("low", "custom", -10)
    assert "for the full set" in ai.no("set_sound", project_id=pid, what="clips", how_taken_out="subtract")
    for _ in range(3):
        undo(ai, pid)
    assert project(client, pid)["export_settings"] == was


def test_a_clips_ends_fade_and_poster(client, rig, ai):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    (clip,) = ai("add_clips", project_id=pid, drops=[bar_t(33)], seconds=30)["clips"]
    start, end = clip["start"], clip["end"]
    got = ai("change_clip", project_id=pid, clip_id=clip["id"], start=start - 8, fade_out=1.5, poster_at=start + 4)["clips"][0]
    assert start - 10.1 < got["start"] < start - 5.9 and abs(got["end"] - end) < 0.1 and got["fade_out"] == 1.5 and abs(got["poster_at"] - start - 4) < 0.1
    undo(ai, pid)
    back = ai("list_clips", project_id=pid)["clips"][0]
    assert back["start"] == clip["start"] and back["fade_out"] == clip["fade_out"]
    assert ai.no("change_clip", project_id=pid, clip_id=clip["id"], start=end - 2)
    assert ai("list_clips", project_id=pid)["clips"][0]["start"] == clip["start"]


def test_framing_of_a_camera_and_of_one_cut(client, rig, ai):  # noqa: F811
    pid, (wide, _) = rig
    assert ai("set_framing", project_id=pid, camera_id=wide, across=0.2)["framing"]["x"] == 0.2
    undo(ai, pid)
    ai("make_cuts", project_id=pid)
    (clip,) = ai("add_clips", project_id=pid, drops=[bar_t(33)], seconds=30)["clips"]
    ai("make_cuts", project_id=pid, clip_id=clip["id"])
    assert ai("set_framing", project_id=pid, clip_id=clip["id"], cut_at=clip["start"] + 0.2, across=0.7)["cut_framing"]["x"] == 0.7
    assert ai("set_framing", project_id=pid, clip_id=clip["id"], cut_at=clip["start"] + 0.2, same_as_camera=True)["cut_framing"] is None
    assert "Give camera_id" in ai.no("set_framing", project_id=pid, across=0.7)


def test_other_files_are_saved_and_never_written_over(client, rig, ai, tmp_path):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    out = tmp_path / "out"
    out.mkdir()
    ai("set_video_details", project_id=pid, folder=str(out))
    for what in ("youtube_text", "youtube_text", "final_cut", "premiere"):
        ai("save_files", project_id=pid, what=what)
    assert len(list(out.glob("*.txt"))) >= 2 and list(out.glob("*.fcpxml")) and list(out.glob("*.xml"))
    assert "clip_ids is for" in ai.no("save_files", project_id=pid, what="premiere", clip_ids=[ai("add_clips", project_id=pid, drops=[bar_t(33)], seconds=30)["clips"][0]["id"]])


def test_what_is_saved_for_other_projects(client, rig, ai):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    ai("set_cut_settings", project_id=pid, camera_rules=False)
    ai("set_motion", project_id=pid, preset="cinematic", intensity=70)
    for what, choices in (("cuts", "cut_looks"), ("motion", "motion_presets"), ("full_set_export", None)):
        got = ai("save_preset", project_id=pid, what=what, name="Mine")
        have = ai("list_choices", project_id=pid)
        assert got["id"] in str(have), (what, choices)
        assert "already" in ai.no("save_preset", project_id=pid, what=what, name="Mine")
