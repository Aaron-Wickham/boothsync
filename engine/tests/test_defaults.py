"""New-project defaults: saved Energy and effects (never part overrides or ratios)."""
from __future__ import annotations

import json

from boothsync import defaults
from boothsync.paths import app_dir
from boothsync.project.models import EditSettings, EffectSetting, EffectSettings, PartEffects

from test_api import client, new_project  # noqa: F401
from test_api_analysis import EVIL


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
    fx = EffectSettings(motion=EffectSetting(on=True, intensity=80),
                        parts=[PartEffects(t=3.0, effects={"motion": EffectSetting(on=False)})])
    defaults.save_defaults(defaults.ProjectDefaults(energy=2, effects=fx))
    path = app_dir() / "defaults.json"
    assert path.is_file() and path.is_relative_to(tmp_path / "home")
    assert json.loads(path.read_text())["effects"]["parts"] == []
    d = defaults.load_defaults()
    assert d.energy == 2 and d.effects.motion == EffectSetting(on=True, intensity=80) and d.effects.parts == []
    assert [p.name for p in app_dir().iterdir()] == ["defaults.json"]  # no temp files left


def test_new_projects_start_from_the_saved_defaults_without_ratios_or_parts(client):
    defaults.save_defaults(defaults.ProjectDefaults(
        energy=0.5, effects=EffectSettings(motion=EffectSetting(on=True, intensity=30))))
    p = client.app.state.store.load(new_project(client))
    assert p.edit_settings == EditSettings(energy=0.5, plan="club")  # the default plan, not the model's "even"
    assert p.edit_settings.ratios == {} and p.edit_settings.part_overrides == []
    assert p.effect_settings.motion == EffectSetting(on=True, intensity=30) and p.effect_settings.parts == []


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
            motion=EffectSetting(on=True, intensity=65),
            parts=[PartEffects(t=9.0, effects={"motion": EffectSetting(on=False)})])

    client.app.state.services.mutate(pid, apply)
    r = client.post(f"/api/defaults/from-project/{pid}")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["energy"] == 2 and body["effects"]["motion"] == {"on": True, "intensity": 65} and "flash" not in body["effects"]
    assert body["effects"]["parts"] == [] and "ratios" not in body
    saved = defaults.load_defaults()
    assert saved.energy == 2 and saved.effects.motion.intensity == 65 and saved.effects.parts == []
    nxt = client.app.state.store.load(new_project(client, "Next"))
    assert nxt.edit_settings == EditSettings(energy=2) and nxt.effect_settings.motion.intensity == 65


def test_from_project_refuses_a_foreign_origin_and_unknown_project(client):
    pid = new_project(client)
    r = client.post(f"/api/defaults/from-project/{pid}", headers=EVIL)
    assert r.status_code == 403 and r.json() == {"error": "forbidden_origin"}
    assert not (app_dir() / "defaults.json").exists()
    assert client.post("/api/defaults/from-project/nope").status_code == 404


def test_defaults_keep_whole_set_motion_only_never_kinds_or_songs():
    from boothsync.project.models import SongEffects
    fx = EffectSettings(motion=EffectSetting(on=True, intensity=70), kinds={"drop": EffectSetting(on=False)},
                        songs=[SongEffects(t=3.0, motion=EffectSetting(on=True, intensity=90))])
    defaults.save_defaults(defaults.ProjectDefaults(energy=1, effects=fx))
    d = defaults.load_defaults()
    assert d.effects == EffectSettings(motion=EffectSetting(on=True, intensity=70))


def test_settings_read_and_change_what_new_projects_start_from(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from conftest import TEST_HOSTS
    from boothsync.app import create_app
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        d = c.get("/api/defaults").json()
        assert d["energy"] == 1 and d["plan"] == "club" and d["effects"]["motion"]["on"] is True
        d = c.patch("/api/defaults", json={"plan": "dj", "energy": 2, "motion": {"on": True, "intensity": 70}}).json()
        assert (d["plan"], d["energy"], d["effects"]["motion"]["intensity"]) == ("dj", 2, 70)
        pid = c.post("/api/projects", json={"name": "New"}).json()["id"]
        p = c.get(f"/api/projects/{pid}").json()
        assert p["edit_settings"]["plan"] == "dj" and p["effect_settings"]["motion"]["intensity"] == 70
        assert c.patch("/api/defaults", json={"plan": "nope"}).status_code == 422
