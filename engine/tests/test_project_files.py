"""project.json, the list of projects and the preset files, kept whole: numbers that aren't numbers, damaged
entries, a full or read-only disk, and files a newer BoothSync wrote."""
from __future__ import annotations

import errno
import json
import math
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from boothsync import export_presets, grade_presets
from boothsync.app import create_app
from boothsync.edit import looks, motion_presets
from boothsync.project import store as store_mod
from boothsync.project.grading import Grade
from boothsync.project.models import Camera, ColourLook, EffectSetting, Fps, MediaInfo, Recipe, Recording, SyncResult
from boothsync.project.store import NotFound, ProjectOpenError, ProjectStore


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    return tmp_path / "home"


@pytest.fixture
def store(tmp_path):
    return ProjectStore(tmp_path / "projects")


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(data_dir=tmp_path / "projects", ui_dist=tmp_path / "none", allowed_hosts=TEST_HOSTS)) as c:
        yield c


def _file(store, pid) -> Path:
    return store.project_dir(pid) / "project.json"


def _with_a_recording(store, **sync) -> str:
    p = store.create("Gig")
    m = MediaInfo(path="/x/a.mp4", duration_s=100.0, width=1920, height=1080, fps=Fps(num=30, den=1), video_codec="h264", bit_depth=8,
                  aspect_label="16:9", color_profile="standard", color_confidence=1.0, has_audio=True, audio_sample_rate=48000,
                  creation_time=None, camera_model=None, is_gopro=False, variable_fps=False)
    p.cameras = [Camera(id="c", label="Cam", recordings=[Recording(id="r1", files=[m.path], media=[m], duration_s=100.0)])]
    p.sync["r1"] = SyncResult(**{"offset_s": 1.0, "drift_ppm": 0.0, "confidence": 1.0, "status": "ok", **sync})
    store.save(p)
    return p.id


# -- numbers that aren't numbers ----------------------------------------------


@pytest.mark.parametrize("bad", [math.nan, math.inf, -math.inf])
def test_a_project_with_a_number_that_isnt_one_is_not_saved(store, bad):
    pid = _with_a_recording(store)
    before = _file(store, pid).read_bytes()
    p = store.load(pid)
    p.sync["r1"].nudge_s = bad
    with pytest.raises(ValueError, match="nothing was saved"):
        store.save(p)
    assert _file(store, pid).read_bytes() == before
    assert store.load(pid).sync["r1"].nudge_s == 0.0


def test_a_change_that_makes_one_is_answered_and_the_project_still_opens(client):
    svc = client.app.state.services
    pid = _with_a_recording(svc.store)

    def spoil(p):
        p.sync["r1"].nudge_s = math.inf

    from boothsync.api.services import ApiError

    with pytest.raises(ApiError) as e:
        svc.mutate(pid, spoil)
    assert e.value.status == 422 and "nothing was saved" in e.value.body["detail"]
    assert client.get(f"/api/projects/{pid}").status_code == 200


@pytest.mark.parametrize("method, path, body", [
    ("POST", "sync/r1/nudge", '{"delta_s": Infinity}'),
    ("POST", "sync/r1/nudge", '{"delta_s": 1e308}'),
    ("POST", "sync/r1/nudge", '{"delta_s": NaN}'),
    ("PUT", "sync/r1", '{"offset_s": -Infinity}'),
    ("PUT", "sync/r1", '{"offset_s": 1e999}'),
    ("PUT", "sync/r1", '{"offset_s": "\\ud800"}'),
])
def test_a_body_with_no_real_number_is_refused_with_a_reason(client, method, path, body):
    pid = _with_a_recording(client.app.state.store)
    r = client.request(method, f"/api/projects/{pid}/{path}", content=body, headers={"content-type": "application/json"})
    assert r.status_code == 422, r.text
    assert r.json()["detail"][0]["msg"] and r.json()["detail"][0]["loc"][0] == "body"
    assert client.get(f"/api/projects/{pid}").json()["sync"]["r1"]["offset_s"] == 1.0


def test_text_with_half_a_character_is_refused_with_a_reason(client):
    def send(method, path, body):
        r = client.request(method, path, content=body, headers={"content-type": "application/json"})
        assert r.status_code == 422, (path, r.text)
        assert "can't be saved" in r.json()["detail"]

    send("POST", "/api/projects", '{"name": "\\ud83d"}')
    assert client.get("/api/projects").json() == []
    pid = client.post("/api/projects", json={"name": "Gig"}).json()["id"]
    send("PATCH", f"/api/projects/{pid}", '{"name": "\\ud83d"}')
    send("POST", f"/api/projects/{pid}/cameras", '{"label": "\\ud83d"}')
    p = client.get(f"/api/projects/{pid}").json()
    assert (p["name"], p["cameras"]) == ("Gig", [])


@pytest.mark.parametrize("settings", [
    {"parts": [{"t": math.inf, "effects": {}}]},
    {"parts": [{"t": math.nan, "effects": {}}]},
    {"songs": [{"t": math.inf, "motion": {"on": True}}]},
    {"motion": {"on": True, "params": {"zoom_pct": math.inf}}},
    {"motion": {"on": True, "params": {"zoom_pct": math.nan}}},
    {"motion": {"on": True, "params": {"zoom": {"drop": -math.inf}}}},
    {"motion": {"on": True, "params": {"zoom_pct": 10**400}}},
])
def test_effect_settings_take_real_numbers_only(settings):
    from pydantic import ValidationError

    from boothsync.project.models import EffectSettings

    with pytest.raises(ValidationError):
        EffectSettings.model_validate(settings)


# -- the list of projects -------------------------------------------------------


def _entries(home, change) -> None:
    f = home / "projects.json"
    raw = json.loads(f.read_text())
    change(raw)
    f.write_text(json.dumps(raw))


@pytest.mark.parametrize("entry", [None, 5, [], "", {}, {"folder": None}, {"folder": 7, "name": 3}, {"folder": "", "created_at": 12}])
def test_one_bad_entry_is_listed_as_offline_and_breaks_nothing(store, home, entry):
    good = store.create("Good")
    _entries(home, lambda raw: raw.update(bad=entry))
    by_id = {s.id: s for s in store.list()}
    assert by_id[good.id].offline is False and by_id["bad"].offline is True
    assert set(store.names()) == {good.id, "bad"} and store.names()[good.id] == "Good"
    assert store.load(good.id).name == "Good"
    with pytest.raises(NotFound):
        store.project_dir("bad")
    another = store.create("Another")  # and it stays on the list when the list is written again
    assert {s.id for s in store.list()} == {good.id, "bad", another.id}
    copy = store.root.parent / "elsewhere"
    store.project_dir(another.id).rename(copy)
    assert store.open(copy)[1] is True
    store.forget("bad")
    assert {s.id for s in store.list()} == {good.id, another.id}


def test_an_entry_that_lost_its_folder_can_be_removed_in_the_app(client, home):
    client.post("/api/projects", json={"name": "Good"})
    _entries(home, lambda raw: raw.update(bad=None))
    assert [p["offline"] for p in client.get("/api/projects").json()] == [False, True]
    assert client.get("/api/projects/bad").status_code == 404
    assert client.delete("/api/projects/bad").status_code == 200
    assert client.delete("/api/projects/bad").status_code == 404
    assert len(client.get("/api/projects").json()) == 1


def test_an_entry_with_no_date_or_one_without_a_time_zone_still_sorts(store, home):
    a, b, c = store.create("A"), store.create("B"), store.create("C")
    _file(store, b.id).unlink()  # offline: its date is the list's
    _file(store, c.id).unlink()

    def change(raw):
        raw[b.id]["created_at"] = "2024-05-01T10:00:00"
        raw[c.id]["created_at"] = None

    _entries(home, change)
    assert [s.id for s in store.list()] == [a.id, b.id, c.id]


def test_a_project_whose_own_date_has_no_time_zone_still_sorts(store):
    a, b = store.create("A"), store.create("B")
    f = _file(store, b.id)
    f.write_text(json.dumps({**json.loads(f.read_text()), "created_at": "2024-05-01T10:00:00"}))
    assert [s.id for s in store.list()] == [a.id, b.id]


@pytest.mark.parametrize("text", ["[]", "null", "5", '"x"', "", "{", "true"])
def test_a_project_file_that_holds_something_else_is_damaged_and_breaks_nothing(client, text):
    store = client.app.state.store
    good, bad = store.create("Good"), store.create("Bad")
    _file(store, bad.id).write_text(text)
    assert {s.id: s.offline for s in store.list()} == {good.id: False, bad.id: True}
    assert len(client.get("/api/projects").json()) == 2
    r = client.get(f"/api/projects/{bad.id}")
    assert r.status_code == 409 and r.json()["error"] == "project_unreadable"
    assert r.json()["detail"].startswith("This project's file can't be read: it's damaged.")
    folder = store.project_dir(bad.id)
    store.forget(bad.id)
    with pytest.raises(ProjectOpenError) as e:
        store.open(folder)
    assert e.value.code == "project_unreadable"


def test_a_list_that_went_missing_comes_back_from_its_backup(store, home):
    a = store.create("A")
    (home / "projects.json").unlink()
    assert [s.id for s in store.list()] == [a.id]
    b = store.create("B")
    for name in ("projects.json", "projects.json.bak"):
        assert set(json.loads((home / name).read_text())) == {a.id, b.id}


def test_an_empty_list_never_replaces_a_good_backup(store, home):
    a = store.create("A")
    store.forget(a.id)
    assert store.list() == []
    assert a.id in json.loads((home / "projects.json.bak").read_text())


# -- a copy of the last good project file, and files from a newer BoothSync ----------------


def test_a_save_leaves_a_copy_of_the_project_beside_it(store):
    p = store.create("Gig")
    p.name = "Gig 2"
    store.save(p)
    f = _file(store, p.id)
    assert json.loads(f.with_name("project.json.bak").read_text())["name"] == "Gig 2"
    f.write_text("{")
    with pytest.raises(ValueError, match="project.json.bak"):  # and says so when the file itself is damaged
        store.load(p.id)
    assert json.loads(f.with_name("project.json.bak").read_text())["name"] == "Gig 2"


def test_a_save_that_cannot_keep_its_copy_is_still_a_save(store, monkeypatch):
    p = store.create("Gig")
    real = store_mod._atomic_write

    def write(path, text):
        if path.name == "project.json.bak":
            raise OSError(errno.ENOSPC, "full")
        real(path, text)

    monkeypatch.setattr(store_mod, "_atomic_write", write)
    p.name = "Gig 2"
    store.save(p)
    assert store.load(p.id).name == "Gig 2"


def test_a_setting_only_a_newer_boothsync_has_is_said_to_be_that(client):
    store = client.app.state.store
    p = store.create("Gig")
    f = _file(store, p.id)
    raw = json.loads(f.read_text())
    raw["export_settings"]["video"] = {"sparkle": 3}
    f.write_text(json.dumps(raw))
    r = client.get(f"/api/projects/{p.id}")
    assert r.status_code == 409 and r.json()["error"] == "project_unreadable"
    assert "made by a newer BoothSync" in r.json()["detail"] and "damaged" not in r.json()["detail"]
    store.forget(p.id)
    with pytest.raises(ProjectOpenError, match="made by a newer BoothSync"):
        store.open(f.parent)


NEWER = {"id": "new-1", "name": "From the future", "sparkle": {"x": 1}}


def _save_grade(name, tmp_path):
    return grade_presets.save(name, Grade(), ColourLook(name="mono"), None, tmp_path)


KEPT = {
    "looks": (looks.looks_path, lambda t: looks.save_look("Mine", looks.LookSettings.model_validate({**looks.BUILTIN[0].settings.model_dump(), "energy": 2})),
              lambda x: looks.rename_look(x.id, "Ours"), lambda x: looks.delete_look(x.id)),
    "motion": (motion_presets.presets_path, lambda t: motion_presets.save_preset("Mine", EffectSetting(on=True)),
               lambda x: motion_presets.rename_preset(x.id, "Ours"), lambda x: motion_presets.delete_preset(x.id)),
    "export": (export_presets._path, lambda t: export_presets.save("Mine", Recipe()),
               lambda x: export_presets.change(x.id, name="Ours"), lambda x: export_presets.remove(x.id)),
    "grade": (grade_presets._path, lambda t: _save_grade("Mine", t),
              lambda x: grade_presets.rename(x.id, "Ours"), lambda x: grade_presets.remove(x.id)),
}


@pytest.mark.parametrize("kind", KEPT)
def test_presets_this_version_cannot_read_are_kept(kind, tmp_path):
    path, save, rename, remove = KEPT[kind]
    path().parent.mkdir(parents=True, exist_ok=True)
    path().write_text(json.dumps([NEWER, 5]))
    x = save(tmp_path)
    assert rename(x).name == "Ours"
    assert [e for e in json.loads(path().read_text()) if e in (NEWER, 5)] == [NEWER, 5]
    assert remove(x) is True
    assert json.loads(path().read_text()) == [NEWER, 5]


@pytest.mark.parametrize("kind", KEPT)
@pytest.mark.parametrize("text", ["[{", '{"version": 2, "presets": []}'])
def test_a_preset_file_this_version_cannot_read_at_all_is_put_aside(kind, text, tmp_path):
    path, save, _rename, _remove = KEPT[kind]
    path().parent.mkdir(parents=True, exist_ok=True)
    path().write_text(text)
    save(tmp_path)
    assert len(json.loads(path().read_text())) == 1
    assert path().with_name(path().name + ".unread").read_text() == text


def test_a_colour_file_a_newer_preset_uses_stays():
    folder = grade_presets.files_folder() / grade_presets.FOLDER
    folder.mkdir(parents=True)
    kept, gone = (folder / f"{i}.cube" for i in ("0123456789ab", "ba9876543210"))
    for f in (kept, gone):
        f.write_text("x")
    mine = [{"id": f"g{k}", "name": f"Mine {k}", "grade": {}, "file": {"id": f.stem, "name": "Night"}} for k, f in enumerate((kept, gone))]
    grade_presets._path().write_text(json.dumps([*mine, {**NEWER, "file": mine[0]["file"]}]))
    assert grade_presets.remove("g0") is True and grade_presets.remove("g1") is True
    assert kept.is_file() and not gone.exists()


# -- a full disk, a read-only one, a folder it may not write in -----------------------------


SAID = {
    errno.ENOSPC: (507, "disk_full", "full"),
    errno.EDQUOT: (507, "disk_full", "full"),
    errno.EROFS: (403, "read_only", "read-only"),
    errno.EACCES: (403, "no_access", "isn't allowed"),
    errno.EPERM: (403, "no_access", "isn't allowed"),
    errno.EIO: (500, "not_saved", "couldn't be saved"),
}


@pytest.mark.parametrize("no", SAID)
def test_a_save_the_disk_refuses_says_why(client, monkeypatch, no):
    pid = client.post("/api/projects", json={"name": "Gig"}).json()["id"]

    def write(path, text):
        raise OSError(no, "no")

    monkeypatch.setattr(store_mod, "_atomic_write", write)
    r = client.patch(f"/api/projects/{pid}/settings", json={"width": 1920})
    status, code, words = SAID[no]
    assert (r.status_code, r.json()["error"]) == (status, code)
    assert words in r.json()["detail"] and r.json()["detail"].endswith(".")


def test_a_save_into_a_folder_that_went_away_is_offline(client, monkeypatch, tmp_path):
    r = client.post("/api/projects", json={"name": "Gig", "folder": str(tmp_path / "drive")})
    pid = r.json()["id"]

    def write(path, text):
        (tmp_path / "drive").rename(tmp_path / "unplugged")
        raise PermissionError(errno.EACCES, "no")  # what macOS says when /Volumes/X itself is gone

    monkeypatch.setattr(store_mod, "_atomic_write", write)
    r = client.patch(f"/api/projects/{pid}/settings", json={"width": 1920})
    assert (r.status_code, r.json()["error"]) == (404, "project_offline")


def test_a_project_it_may_not_read_is_not_called_offline(client):
    store = client.app.state.store
    p = store.create("Gig")
    f = _file(store, p.id)
    f.chmod(0)
    try:
        r = client.get(f"/api/projects/{p.id}")
        s = client.patch(f"/api/projects/{p.id}/settings", json={"width": 1920})
    finally:
        f.chmod(0o644)
    assert (r.status_code, r.json()["error"]) == (403, "no_access") == (s.status_code, s.json()["error"])


# -- making a project where it can't be ------------------------------------------------------


def test_a_project_that_cannot_be_made_leaves_nothing_on_the_list(client, tmp_path):
    closed = tmp_path / "closed"
    closed.mkdir()
    closed.chmod(0o555)
    try:
        r = client.post("/api/projects", json={"name": "Gig", "folder": str(closed)})
    finally:
        closed.chmod(0o755)
    assert (r.status_code, r.json()["error"]) == (403, "no_access")
    assert "Choose another" in r.json()["detail"]
    assert client.get("/api/projects").json() == [] and list(closed.iterdir()) == []


def test_a_disk_that_fills_while_a_project_is_made_leaves_nothing(client, tmp_path, monkeypatch):
    real = store_mod._atomic_write

    def write(path, text):
        if path.name == "project.json":
            raise OSError(errno.ENOSPC, "full")
        real(path, text)

    monkeypatch.setattr(store_mod, "_atomic_write", write)
    r = client.post("/api/projects", json={"name": "Gig", "folder": str(tmp_path / "new")})
    assert (r.status_code, r.json()["error"]) == (507, "disk_full")
    assert client.get("/api/projects").json() == []
    assert not (tmp_path / "new" / "Gig").exists()  # so the same name works once there's room
