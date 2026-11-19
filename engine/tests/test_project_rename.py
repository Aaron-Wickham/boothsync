"""Renaming a project: the display name changes, the folder on disk doesn't."""
from __future__ import annotations

from test_api import client, new_project  # noqa: F401


def test_rename_changes_the_name_not_the_folder(client):
    pid = new_project(client, "Gig")
    folder = client.app.state.store.project_dir(pid)
    r = client.patch(f"/api/projects/{pid}", json={"name": "  SET   014 "})
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "SET 014"
    assert client.get(f"/api/projects/{pid}").json()["name"] == "SET 014"
    listed = {p["id"]: p for p in client.get("/api/projects").json()}
    assert listed[pid]["name"] == "SET 014"
    assert client.app.state.store.project_dir(pid) == folder and folder.exists()


def test_rename_refuses_an_empty_name_and_unknown_projects(client):
    pid = new_project(client, "Gig")
    r = client.patch(f"/api/projects/{pid}", json={"name": "   "})
    assert r.status_code == 400 and r.json()["error"] == "invalid_name"
    assert client.get(f"/api/projects/{pid}").json()["name"] == "Gig"
    assert client.patch("/api/projects/nope", json={"name": "X"}).status_code == 404
