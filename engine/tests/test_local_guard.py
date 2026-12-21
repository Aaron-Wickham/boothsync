"""The engine's small hardening fixes (audit G3 remainder, G4, G5, N11)."""
from __future__ import annotations

import json
import logging
import subprocess

import pytest
from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from boothsync import local_guard, soundcloud
from boothsync.api import projects as projects_api, system
from boothsync.app import create_app
from boothsync.project import store as store_mod
from boothsync.project.models import Project
from boothsync.project.store import ProjectStore

from test_api import client, new_project, project  # noqa: F401


@pytest.fixture
def keyed(tmp_path, monkeypatch):
    """The engine as the Mac app starts it: with a per-launch key."""
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("BOOTHSYNC_PORT", raising=False)
    monkeypatch.setenv("BOOTHSYNC_TOKEN", "k3y")
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        yield c


# -- G5 ----------------------------------------------------------------------------------------


def test_health_keeps_the_projects_folder_from_callers_without_the_key(keyed, tmp_path):
    open_ = keyed.get("/api/health").json()
    assert open_["ok"] is True and "default_project_dir" not in open_
    assert str(tmp_path) not in json.dumps(open_)
    with_header = keyed.get("/api/health", headers={"x-boothsync-token": "k3y"}).json()
    assert with_header["default_project_dir"] == str(tmp_path / "projects")
    assert "default_project_dir" not in keyed.get("/api/health", headers={"x-boothsync-token": "no"}).json()
    keyed.cookies.set("boothsync_token", "k3y")  # the app's own window
    assert keyed.get("/api/health").json()["default_project_dir"] == str(tmp_path / "projects")


def test_a_key_that_is_not_ascii_is_refused_not_a_crash(keyed):
    r = keyed.get("/api/projects", headers={"x-boothsync-token": "clé".encode("utf-8")})
    assert r.status_code == 403 and r.json()["error"] == "forbidden_token"
    r = keyed.get("/api/projects", headers={"cookie": "boothsync_token=clé".encode("latin-1")})
    assert r.status_code == 403
    assert keyed.get("/api/health", headers={"x-boothsync-token": "clé".encode("utf-8")}).status_code == 200


def test_the_vite_origin_is_allowed_only_outside_the_packaged_app(monkeypatch):
    dev = f"http://localhost:{local_guard.DEV_PORT}"
    monkeypatch.delenv("BOOTHSYNC_BUNDLED_MODELS", raising=False)
    assert local_guard.packaged() is False
    assert dev in local_guard.allowed_origins(8765)
    monkeypatch.setenv("BOOTHSYNC_BUNDLED_MODELS", "/Applications/BoothSync.app/Contents/Resources/models")
    assert local_guard.packaged() is True
    origins = local_guard.allowed_origins(8765)
    assert dev not in origins and origins == {"http://127.0.0.1:8765", "http://localhost:8765"}


def test_the_packaged_app_refuses_a_request_from_the_vite_origin(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("BOOTHSYNC_PORT", raising=False)
    monkeypatch.setenv("BOOTHSYNC_BUNDLED_MODELS", str(tmp_path / "models"))
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        r = c.post("/api/projects", json={"name": "x"}, headers={"Origin": "http://localhost:5173"})
        assert r.status_code == 403 and r.json()["error"] == "forbidden_origin"
        assert c.post("/api/projects", json={"name": "x"}, headers={"Origin": "http://localhost:8765"}).status_code == 200


def test_soundcloud_calls_only_go_to_soundcloud(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    calls = []

    def fake(req, timeout):
        calls.append(req.full_url)
        if req.full_url == soundcloud.TOKEN_URL:
            return {"access_token": "tok", "expires_in": 3599}
        return {"ok": True}

    monkeypatch.setattr(soundcloud, "_request", fake)
    soundcloud.connect("id", "sec")
    calls.clear()
    for bad in ("https://evil.example/x?next=2", "http://api.soundcloud.com/x", "https://api.soundcloud.com.evil.example/x",
                "https://api.soundcloud.com@evil.example/x", "https://evil.example/api.soundcloud.com", "ftp://soundcloud.com/x"):
        with pytest.raises(soundcloud.SoundCloudError):
            soundcloud.get(bad)
    assert calls == []  # nothing was sent, so the key's token went nowhere
    assert soundcloud.get("https://api.soundcloud.com/x?next=2") == {"ok": True}
    assert soundcloud.get("/resolve?url=x") == {"ok": True}
    assert calls == ["https://api.soundcloud.com/x?next=2", "https://api.soundcloud.com/resolve?url=x"]


def test_a_playlist_page_that_points_elsewhere_is_not_followed(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    calls = []

    def fake(req, timeout):
        calls.append(req.full_url)
        if req.full_url == soundcloud.TOKEN_URL:
            return {"access_token": "tok", "expires_in": 3599}
        if "/resolve" in req.full_url:
            return {"kind": "playlist", "urn": "soundcloud:playlists:9"}
        return {"collection": [{"title": "One"}], "next_href": "https://evil.example/steal"}

    monkeypatch.setattr(soundcloud, "_request", fake)
    soundcloud.connect("id", "sec")
    with pytest.raises(soundcloud.SoundCloudError):
        soundcloud.playlist_tracks("https://soundcloud.com/dj/sets/x")
    assert not any("evil.example" in u for u in calls)


# -- G4 ----------------------------------------------------------------------------------------


def test_health_asks_each_tool_for_its_version_once(client, monkeypatch):
    system._versions.clear()
    real, ran = subprocess.run, []

    def counting(cmd, *a, **kw):
        ran.append(cmd[0])
        return real(cmd, *a, **kw)

    monkeypatch.setattr(system.subprocess, "run", counting)
    first = client.get("/api/health").json()
    for _ in range(3):
        assert client.get("/api/health").json() == first
    assert first["ffmpeg"].startswith("ffmpeg version")
    assert sorted(ran) == ["ffmpeg", "ffprobe"]


def test_a_missing_tool_is_looked_for_again(monkeypatch):
    system._versions.clear()
    monkeypatch.setattr(system.shutil, "which", lambda tool: None)
    assert system._tool_version("ffmpeg") == "ffmpeg not found"
    monkeypatch.undo()
    assert system._tool_version("ffmpeg").startswith("ffmpeg version")  # installed since: no restart needed


def test_an_unknown_project_is_a_quiet_404_and_a_stray_keyerror_is_logged_with_its_traceback(tmp_path, monkeypatch, caplog):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    # no built UI: its catch-all route would answer before the route this test adds
    client = TestClient(create_app(data_dir=tmp_path / "projects", ui_dist=tmp_path / "no-ui", allowed_hosts=TEST_HOSTS))
    with caplog.at_level(logging.WARNING, logger="boothsync"):
        r = client.get("/api/projects/nope")
    assert r.status_code == 404 and r.json()["error"] == "not_found" and "nope" in r.json()["detail"]
    assert not caplog.records  # a wrong id is not news

    @client.app.get("/api/boom")
    def boom():
        return {}["missing"]

    with caplog.at_level(logging.WARNING, logger="boothsync"):
        r = client.get("/api/boom")
    assert r.status_code == 404  # still 404: lookups elsewhere raise a bare KeyError too
    (rec,) = [x for x in caplog.records if x.name == "boothsync.app"]
    assert rec.exc_info and "GET /api/boom" in rec.getMessage()


def test_logging_is_set_up_once_with_timestamps_on_stderr(client, capsys):
    create_app(allowed_hosts=TEST_HOSTS)  # a second app adds no second handler
    log = logging.getLogger("boothsync")
    ours = [h for h in log.handlers if getattr(h, "boothsync", False)]
    assert len(ours) == 1 and log.level == logging.INFO
    logging.getLogger("boothsync.test").info("hello from a test")
    err = capsys.readouterr().err
    line = next(ln for ln in err.splitlines() if "hello from a test" in ln)
    assert line[:4].isdigit() and " INFO " in line and "boothsync.test" in line


# -- G3: the project file's format can move on ---------------------------------------------------


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    return ProjectStore(tmp_path / "projects")


def _rewrite(store, pid, **changes) -> None:
    f = store.project_dir(pid) / "project.json"
    data = json.loads(f.read_text())
    data.update(changes)
    f.write_text(json.dumps(data))


def test_todays_format_loads_through_the_migrate_step_unchanged(store):
    p = store.create("Gig")
    raw = json.loads((store.project_dir(p.id) / "project.json").read_text())
    assert store_mod._migrate(dict(raw)) == raw
    assert store.load(p.id).name == "Gig"


def test_an_older_format_is_upgraded_step_by_step_on_load(store, monkeypatch):
    p = store.create("Gig")
    _rewrite(store, p.id, schema_version=0, title="Old name")
    raw = json.loads((store.project_dir(p.id) / "project.json").read_text())
    del raw["name"]
    (store.project_dir(p.id) / "project.json").write_text(json.dumps(raw))

    def from_0(d: dict) -> dict:
        d["name"] = d.pop("title")
        return d

    monkeypatch.setitem(store_mod._MIGRATIONS, 0, from_0)
    loaded = store.load(p.id)
    assert (loaded.name, loaded.schema_version) == ("Old name", 1)
    store.save(loaded)  # the next save writes today's format
    assert json.loads((store.project_dir(p.id) / "project.json").read_text())["schema_version"] == 1


def test_a_newer_or_unknown_format_says_why_in_plain_words(store):
    p = store.create("Gig")
    _rewrite(store, p.id, schema_version=7)
    with pytest.raises(ValueError, match="newer BoothSync"):
        store.load(p.id)
    for bad in (0, None, "1", True):
        _rewrite(store, p.id, schema_version=bad)
        with pytest.raises(ValueError, match="format"):
            store.load(p.id)


def test_a_newer_project_is_a_readable_409(client):
    pid = new_project(client)
    _rewrite(client.app.state.store, pid, schema_version=2)
    r = client.get(f"/api/projects/{pid}")
    assert r.status_code == 409 and r.json()["error"] == "project_unreadable"
    assert "newer BoothSync" in r.json()["detail"]


# -- N11 ---------------------------------------------------------------------------------------


def test_saving_the_tracklist_keeps_what_find_tracks_wrote_meanwhile(client, monkeypatch):
    pid = new_project(client)
    assert client.put(f"/api/projects/{pid}/tracklist", json={"text": "A - One\nB - Two"}).status_code == 200
    svc = client.app.state.services

    def job_writes_now(tl, proj):
        """Stands in for the slow part of a save (the SoundCloud read, the waveform search): the
        find-tracks job saves its finding while it runs."""
        def found(p: Project) -> None:
            t = p.tracklist.tracks[0]
            t.file, t.found_t, t.found_end, t.found_by, t.drops = "/music/one.mp3", 12.0, 80.0, "file", [40.0]

        svc.mutate(pid, found)
        return tl

    monkeypatch.setattr(projects_api, "_located", job_writes_now)
    r = client.put(f"/api/projects/{pid}/tracklist", json={"text": "A - One\nB - Two\nC - Three"})
    assert r.status_code == 200
    tracks = project(client, pid)["tracklist"]["tracks"]
    assert [t["title"] for t in tracks] == ["One", "Two", "Three"]
    assert (tracks[0]["file"], tracks[0]["found_t"], tracks[0]["found_by"], tracks[0]["drops"]) == ("/music/one.mp3", 12.0, "file", [40.0])
    assert r.json()["tracks"][0]["found_by"] == "file"  # the answer is what was saved
    assert tracks[1]["found_by"] is None


def test_a_list_removed_while_it_is_being_saved_is_saved_anyway(client, monkeypatch):
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/tracklist", json={"text": "A - One"})

    def removed_now(tl, proj):
        client.app.state.services.mutate(pid, lambda p: setattr(p, "tracklist", None))
        return tl

    monkeypatch.setattr(projects_api, "_located", removed_now)
    assert client.put(f"/api/projects/{pid}/tracklist", json={"text": "A - One\nB - Two"}).status_code == 200
    assert [t["title"] for t in project(client, pid)["tracklist"]["tracks"]] == ["One", "Two"]


def test_a_render_plays_only_for_the_apps_own_windows(keyed):
    keyed.cookies.set("boothsync_token", "k3y")
    pid = keyed.post("/api/projects", json={"name": "Gig"}).json()["id"]
    keyed.cookies.clear()
    assert keyed.get(f"/api/projects/{pid}/export/renders/a.mp4").status_code == 403  # no key: like a proxy
    keyed.cookies.set("boothsync_token", "k3y")
    assert keyed.get(f"/api/projects/{pid}/export/renders/a.mp4").status_code == 404  # its window: not there yet
