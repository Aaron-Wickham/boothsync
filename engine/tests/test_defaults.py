"""New-project defaults: saved Energy and effects (never part overrides or ratios)."""
from __future__ import annotations

import json
import threading
import time

import pytest

from boothsync import defaults
from boothsync.paths import app_dir
from boothsync.edit.motion_presets import find, preset_of
from boothsync.project.models import EditSettings, EffectSetting, EffectSettings, MotionParams, PartEffects

from test_api import client, new_project  # noqa: F401
from test_api_analysis import EVIL

MINE = EffectSetting(on=True, intensity=70, params=MotionParams(zoom_pct=7))  # numbers of the user's own


def test_missing_or_unreadable_defaults_are_the_built_ins():
    assert defaults.load_defaults() == defaults.ProjectDefaults()
    app_dir().mkdir(parents=True, exist_ok=True)
    for text in ("{not json", json.dumps({"energy": 7}), "[1]", ""):
        (app_dir() / "defaults.json").write_text(text)
        assert defaults.load_defaults() == defaults.ProjectDefaults(), text


def test_a_2c_defaults_file_loads_to_motion_default_and_drops_flash():
    app_dir().mkdir(parents=True, exist_ok=True)
    off = {"on": False, "intensity": 50}
    (app_dir() / "defaults.json").write_text(json.dumps({"energy": 2, "effects": {
        "punch_in": {"on": True, "intensity": 70}, "push_in": off, "pulse": off, "stutter": off,
        "flash": {"on": True, "intensity": 65}, "parts": []}}))
    d = defaults.load_defaults()
    assert d.energy == 2 and d.effects.motion == EffectSetting(on=True, intensity=50)
    assert not hasattr(d.effects, "flash")


def test_an_untouched_2c_defaults_file_gets_the_new_defaults():
    app_dir().mkdir(parents=True, exist_ok=True)
    off, on = {"on": False, "intensity": 50}, {"on": True, "intensity": 50}
    (app_dir() / "defaults.json").write_text(json.dumps({"energy": 1, "effects": {
        "punch_in": on, "push_in": on, "pulse": off, "stutter": off, "flash": off, "parts": []}}))
    assert defaults.load_defaults().effects == EffectSettings()


def test_save_round_trips_and_empties_parts_inside_boothsync_home(tmp_path):
    fx = EffectSettings(motion=MINE,
                        parts=[PartEffects(t=3.0, effects={"motion": EffectSetting(on=False)})])
    defaults.save_defaults(defaults.ProjectDefaults(energy=2, effects=fx))
    path = app_dir() / "defaults.json"
    assert path.is_file() and path.is_relative_to(tmp_path / "home")
    assert json.loads(path.read_text())["effects"]["parts"] == []
    d = defaults.load_defaults()
    assert d.energy == 2 and d.effects.motion == MINE and d.effects.parts == []
    assert [p.name for p in app_dir().iterdir()] == ["defaults.json"]  # no temp files left


def test_new_projects_start_from_the_saved_defaults_without_ratios_or_parts(client):
    defaults.save_defaults(defaults.ProjectDefaults(
        energy=0.5, effects=EffectSettings(motion=MINE)))
    p = client.app.state.store.load(new_project(client))
    assert p.edit_settings == EditSettings(energy=0.5, plan="club")  # the default plan, not the model's "even"
    assert p.edit_settings.ratios == {} and p.edit_settings.part_overrides == []
    assert p.effect_settings.motion == MINE and p.effect_settings.parts == []


def test_new_projects_without_saved_defaults_get_the_built_ins(client):
    p = client.app.state.store.load(new_project(client))
    assert p.edit_settings.energy == 1 and p.effect_settings == EffectSettings()
    assert p.edit_settings.plan == "club"


def test_the_shot_plan_carries_over_to_new_projects(client):
    assert defaults.ProjectDefaults().plan == "club" and EditSettings().plan == "even"
    defaults.save_defaults(defaults.ProjectDefaults(plan="dj"))
    assert client.app.state.store.load(new_project(client)).edit_settings.plan == "dj"
    pid = new_project(client, "Crowd")

    def apply(p):
        p.edit_settings = EditSettings(energy=1, plan="crowd")

    client.app.state.services.mutate(pid, apply)
    r = client.post(f"/api/defaults/from-project/{pid}")
    assert r.status_code == 200 and r.json()["plan"] == "crowd"
    assert defaults.load_defaults().plan == "crowd"
    assert client.app.state.store.load(new_project(client, "Next")).edit_settings.plan == "crowd"


def test_a_defaults_file_without_a_plan_gives_club():
    app_dir().mkdir(parents=True, exist_ok=True)
    (app_dir() / "defaults.json").write_text(json.dumps({"energy": 2}))
    d = defaults.load_defaults()
    assert d.energy == 2 and d.plan == "club"


def test_from_project_copies_energy_and_effects_but_not_part_overrides_or_ratios(client):
    pid = new_project(client)

    def apply(p):
        p.edit_settings = EditSettings(energy=2, ratios={"cam": 60})
        p.effect_settings = EffectSettings(
            motion=MINE,
            parts=[PartEffects(t=9.0, effects={"motion": EffectSetting(on=False)})])

    client.app.state.services.mutate(pid, apply)
    r = client.post(f"/api/defaults/from-project/{pid}")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["energy"] == 2 and body["effects"]["motion"] == MINE.model_dump(mode="json") and "flash" not in body["effects"]
    assert body["effects"]["parts"] == [] and "ratios" not in body
    saved = defaults.load_defaults()
    assert saved.energy == 2 and saved.effects.motion == MINE and saved.effects.parts == []
    nxt = client.app.state.store.load(new_project(client, "Next"))
    assert nxt.edit_settings == EditSettings(energy=2) and nxt.effect_settings.motion == MINE


def test_from_project_refuses_a_foreign_origin_and_unknown_project(client):
    pid = new_project(client)
    r = client.post(f"/api/defaults/from-project/{pid}", headers=EVIL)
    assert r.status_code == 403 and r.json() == {"error": "forbidden_origin"}
    assert not (app_dir() / "defaults.json").exists()
    assert client.post("/api/defaults/from-project/nope").status_code == 404


def test_defaults_keep_whole_set_motion_only_never_kinds_or_songs():
    from boothsync.project.models import SongEffects
    fx = EffectSettings(motion=MINE, kinds={"drop": EffectSetting(on=False)},
                        songs=[SongEffects(t=3.0, motion=EffectSetting(on=True, intensity=90))])
    defaults.save_defaults(defaults.ProjectDefaults(energy=1, effects=fx))
    d = defaults.load_defaults()
    assert d.effects == EffectSettings(motion=MINE)


def test_settings_read_and_change_what_new_projects_start_from(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from conftest import TEST_HOSTS
    from boothsync.app import create_app
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        d = c.get("/api/defaults").json()
        assert d["energy"] == 1 and d["plan"] == "club" and d["effects"]["motion"]["on"] is True
        d = c.patch("/api/defaults", json={"plan": "dj", "energy": 2, "motion": find("hype").setting.model_dump(mode="json")}).json()
        assert (d["plan"], d["energy"]) == ("dj", 2)
        assert preset_of(EffectSettings.model_validate(d["effects"])) == "hype"
        pid = c.post("/api/projects", json={"name": "New"}).json()["id"]
        p = c.get(f"/api/projects/{pid}").json()
        assert p["edit_settings"]["plan"] == "dj" and preset_of(EffectSettings.model_validate(p["effect_settings"])) == "hype"
        assert c.patch("/api/defaults", json={"plan": "nope"}).status_code == 422


def test_an_old_saved_strength_becomes_the_nearest_preset(client):
    """Settings offered Off / Low / Medium / High; the file keeps one of those until it is saved again."""
    app_dir().mkdir(parents=True, exist_ok=True)
    for on, strength, more, want in ((False, 50, {}, "still"), (True, 25, {}, "subtle"), (True, 50, {}, "subtle"), (True, 75, {}, "cinematic"),
                                     (True, 75, {"snap_on_drop": True}, "club")):
        fx = {"motion": {"on": on, "intensity": strength}, **more}
        (app_dir() / "defaults.json").write_text(json.dumps({"energy": 1, "effects": fx}))
        assert preset_of(defaults.load_defaults().effects) == want, fx
        project = client.app.state.store.load(new_project(client, f"{want} {strength}"))
        assert preset_of(project.effect_settings) == want


def test_numbers_set_by_hand_are_nobodys_preset_and_stay():
    defaults.save_defaults(defaults.ProjectDefaults(effects=EffectSettings(motion=MINE)))
    assert defaults.load_defaults().effects.motion == MINE and preset_of(defaults.load_defaults().effects) == "custom"


def test_settings_that_cannot_be_read_are_kept_when_new_ones_are_saved(client):
    app_dir().mkdir(parents=True, exist_ok=True)
    for text in ("{half", json.dumps({"energy": 2, "plan": "a newer plan", "artist": "Me", "export_folder": "/Volumes/Sets"})):
        (app_dir() / "defaults.json").write_text(text)
        assert client.patch("/api/defaults", json={"energy": 0.5}).json()["energy"] == 0.5
        assert (app_dir() / "defaults.json.unread").read_text() == text
    d = defaults.load_defaults()  # what could be read holds
    assert (d.energy, d.plan, d.artist, d.export_folder) == (0.5, "club", "Me", "/Volumes/Sets")
    client.patch("/api/defaults", json={"energy": 1})
    assert "a newer plan" in (app_dir() / "defaults.json.unread").read_text()  # not replaced by a good one


def test_settings_that_cannot_be_opened_are_not_replaced():
    path = app_dir() / "defaults.json"
    app_dir().mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"artist": "Me"}))
    path.chmod(0)
    try:
        with pytest.raises(OSError):
            defaults.save_defaults(defaults.ProjectDefaults(energy=2))
    finally:
        path.chmod(0o600)
    assert json.loads(path.read_text()) == {"artist": "Me"}


def test_two_settings_changed_at_once_both_hold(client, monkeypatch):
    slow, ways = defaults.save_defaults, [{"energy": 2}, {"plan": "dj"}, {"export_folder": None}, {"motion": MINE.model_dump(mode="json")}]
    monkeypatch.setattr(defaults, "save_defaults", lambda d: (time.sleep(0.05), slow(d)))
    monkeypatch.setattr("boothsync.api.defaults.save_defaults", defaults.save_defaults, raising=False)
    ts = [threading.Thread(target=client.patch, args=("/api/defaults",), kwargs={"json": w}) for w in ways]
    [t.start() for t in ts]
    [t.join() for t in ts]
    d = defaults.load_defaults()
    assert (d.energy, d.plan, d.effects.motion) == (2, "dj", MINE)


HYPE = {"energy": 2, "plan": "crowd", "hero_drops": True, "strobe": True, "pace_from_energy": True, "role_rules": True}


def test_a_default_look_sets_all_six_and_new_projects_start_with_it(client):
    r = client.patch("/api/defaults", json={"look": HYPE})
    assert r.status_code == 200 and {k: r.json()[k] for k in HYPE} == HYPE
    s = client.app.state.store.load(new_project(client)).edit_settings.model_dump()
    assert {k: s[k] for k in HYPE} == HYPE
    # the next Look leaves nothing of the last one behind
    client.patch("/api/defaults", json={"look": {"energy": 0.5, "plan": "club", "role_rules": False}})
    s = client.app.state.store.load(new_project(client, "Next")).edit_settings
    assert (s.energy, s.plan, s.strobe, s.role_rules) == (0.5, "club", False, False)
    # an older page still changes one at a time
    client.patch("/api/defaults", json={"plan": "dj"})
    d = defaults.load_defaults()
    assert (d.energy, d.plan, d.role_rules) == (0.5, "dj", False)


def test_a_projects_style_switches_carry_over_with_its_look(client):
    pid = new_project(client)
    mine = {"energy": 1, "plan": "dj", "hero_drops": False, "strobe": True, "pace_from_energy": False, "role_rules": False}
    client.app.state.services.mutate(pid, lambda p: setattr(p, "edit_settings", EditSettings(**mine, ratios={"wide": 3})))
    r = client.post(f"/api/defaults/from-project/{pid}").json()
    assert {k: r[k] for k in mine} == mine
    assert client.app.state.store.load(new_project(client, "Next")).edit_settings == EditSettings(**mine)
