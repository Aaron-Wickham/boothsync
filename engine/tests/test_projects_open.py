"""Projects can be re-opened, relocated and removed from the list (audit G2), and a removed
tracklist can be put back (U22)."""
from __future__ import annotations

import json
import shutil

import pytest

from boothsync.project.store import NotFound, ProjectOpenError, ProjectStore

from test_api import client, new_project, project  # noqa: F401


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    return tmp_path / "home"


@pytest.fixture
def store(tmp_path):
    return ProjectStore(tmp_path / "projects")


# -- the store ---------------------------------------------------------------------------------


def test_forget_takes_it_off_the_list_and_leaves_every_file(store):
    p = store.create("Gig")
    folder = store.project_dir(p.id)
    (folder / "exports" / "cut.xml").write_text("x")
    store.forget(p.id)
    assert store.list() == []
    assert (folder / "project.json").is_file() and (folder / "exports" / "cut.xml").is_file()
    with pytest.raises(NotFound):
        store.project_dir(p.id)
    with pytest.raises(KeyError):  # NotFound is a KeyError: older callers still catch it
        store.forget(p.id)


def test_open_puts_a_forgotten_project_back_with_its_name_and_date(store):
    p = store.create("Gig")
    folder = store.project_dir(p.id)
    store.forget(p.id)
    opened, moved = store.open(folder)
    assert (opened.id, opened.name, moved) == (p.id, "Gig", False)
    (s,) = store.list()
    assert (s.id, s.name, s.folder, s.created_at, s.offline) == (p.id, "Gig", str(folder), p.created_at, False)


def test_open_relocates_a_project_whose_folder_moved(store, tmp_path):
    p = store.create("Gig")
    old = store.project_dir(p.id)
    new = tmp_path / "drive" / "Gig moved"
    new.parent.mkdir()
    shutil.move(str(old), str(new))
    assert store.list()[0].offline is True
    opened, moved = store.open(new)
    assert (opened.id, moved) == (p.id, True)
    (s,) = store.list()  # the same project, not a second one
    assert (s.id, s.folder, s.offline) == (p.id, str(new), False)


def test_open_refuses_what_is_not_a_project_or_is_already_there(store, tmp_path):
    p = store.create("Gig")
    folder = store.project_dir(p.id)
    cases = {}
    for name, target in (("missing", tmp_path / "nowhere"), ("plain", tmp_path), ("listed", folder)):
        with pytest.raises(ProjectOpenError) as e:
            store.open(target)
        cases[name] = e.value.code
    copy = tmp_path / "copy"
    shutil.copytree(folder, copy)
    with pytest.raises(ProjectOpenError) as e:
        store.open(copy)
    cases["copy"] = e.value.code
    (copy / "project.json").write_text("{not json")
    with pytest.raises(ProjectOpenError) as e:
        store.open(copy)
    cases["damaged"] = e.value.code
    assert cases == {"missing": "folder_not_found", "plain": "not_a_project", "listed": "already_open",
                     "copy": "project_copy", "damaged": "project_unreadable"}
    assert len(store.list()) == 1


# -- the routes --------------------------------------------------------------------------------


def test_remove_forgets_the_project_only(client):
    pid = new_project(client)
    folder = client.app.state.store.project_dir(pid)
    r = client.delete(f"/api/projects/{pid}")
    assert r.status_code == 200 and r.json() == {"ok": True, "folder": str(folder)}
    assert client.get("/api/projects").json() == []
    assert client.get(f"/api/projects/{pid}").status_code == 404
    assert (folder / "project.json").is_file()
    assert client.delete(f"/api/projects/{pid}").status_code == 404


def test_open_route_brings_it_back_and_says_no_in_plain_words(client, tmp_path):
    pid = new_project(client)
    folder = client.app.state.store.project_dir(pid)
    r = client.post("/api/projects/open", json={"folder": str(folder)})
    assert r.status_code == 409 and r.json()["error"] == "already_open"
    assert "already in BoothSync" in r.json()["detail"]
    client.delete(f"/api/projects/{pid}")
    r = client.post("/api/projects/open", json={"folder": str(folder)})
    assert r.status_code == 200 and r.json()["id"] == pid
    assert [p["id"] for p in client.get("/api/projects").json()] == [pid]
    r = client.post("/api/projects/open", json={"folder": str(tmp_path)})
    assert r.status_code == 400 and r.json()["error"] == "not_a_project"
    r = client.post("/api/projects/open", json={"folder": str(tmp_path / "gone")})
    assert r.status_code == 400 and r.json()["error"] == "folder_not_found"
    r = client.post("/api/projects/open", json={"folder": "  "})
    assert r.status_code == 400


def test_open_route_relocates_a_moved_project(client, tmp_path):
    pid = new_project(client)
    old = client.app.state.store.project_dir(pid)
    new = tmp_path / "elsewhere"
    shutil.move(str(old), str(new))
    assert client.get("/api/projects").json()[0]["offline"] is True
    r = client.post("/api/projects/open", json={"folder": str(new)})
    assert r.status_code == 200 and r.json()["id"] == pid
    (s,) = client.get("/api/projects").json()
    assert (s["folder"], s["offline"]) == (str(new), False)
    assert project(client, pid)["name"] == "Gig"


def test_open_route_refuses_a_project_from_a_newer_boothsync(client):
    pid = new_project(client)
    f = client.app.state.store.project_dir(pid) / "project.json"
    client.delete(f"/api/projects/{pid}")
    data = json.loads(f.read_text())
    data["schema_version"] = 99
    f.write_text(json.dumps(data))
    r = client.post("/api/projects/open", json={"folder": str(f.parent)})
    assert r.status_code == 409 and r.json()["error"] == "project_unreadable"
    assert "newer BoothSync" in r.json()["detail"]


# -- a removed tracklist can be put back (U22) ---------------------------------------------------


def test_removing_the_tracklist_hands_it_back_and_restore_puts_it_as_it_was(client):
    pid = new_project(client)
    assert client.put(f"/api/projects/{pid}/tracklist", json={"text": "A - One\nB - Two"}).status_code == 200
    before = project(client, pid)["tracklist"]
    r = client.delete(f"/api/projects/{pid}/tracklist")
    assert r.status_code == 200 and r.json()["ok"] is True and r.json()["removed"] == before
    assert project(client, pid)["tracklist"] is None
    r = client.put(f"/api/projects/{pid}/tracklist/restore", json=before)
    assert r.status_code == 200 and r.json() == before
    assert project(client, pid)["tracklist"] == before
    assert client.delete(f"/api/projects/{pid}/tracklist").json()["removed"] == before
    assert client.delete(f"/api/projects/{pid}/tracklist").json()["removed"] is None


def test_a_moved_folder_brings_its_previews(store, tmp_path):
    from boothsync.project.models import Camera, Recording
    p = store.create("Gig")
    old = store.project_dir(p.id)
    (old / "proxies").mkdir(exist_ok=True)
    (old / "proxies" / "r1.mp4").write_bytes(b"x")
    p.cameras.append(Camera(id="c1", label="A", recordings=[
        Recording(id="r1", files=["/gone.mp4"], media=[], duration_s=10.0, proxy_path=str(old / "proxies" / "r1.mp4"))]))
    store.save(p)
    new = tmp_path / "Moved"
    old.rename(new)
    project, moved = store.open(new)
    assert moved and project.cameras[0].recordings[0].proxy_path == str(new / "proxies" / "r1.mp4")
