"""Engine housekeeping: the startup sweep (half-written proxies, unused crowd stems), pruning crowd stems
after an export, GET /api/jobs (work under way everywhere, exports included), NotFound from the camera,
recording and job lookups, and a removed project's caches."""
from __future__ import annotations

import logging
import os
import shutil
import threading
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from boothsync.api.export_watch import ExportRegistry, ExportWatch
from boothsync.api.services import find_camera, find_recording
from boothsync.app import create_app
from boothsync.crowd_prune import GRACE_S, PART_AGE_S, prune_crowd_stems, referenced_stems
from boothsync.housekeeping import sweep_projects
from boothsync.project.models import Project
from boothsync.project.store import NotFound, ProjectStore

OLD = time.time() - 2 * GRACE_S


def _xml(path: Path, *stems: Path) -> None:
    urls = "".join(f"<file><pathurl>file://localhost{s.as_posix().replace(' ', '%20')}</pathurl></file>" for s in stems)
    path.write_text(f'<?xml version="1.0"?><xmeml version="5">{urls}</xmeml>', encoding="utf-8")


def _stem(folder: Path, name: str, mtime: float = OLD) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    f = folder / name
    f.write_bytes(b"RIFF....WAVE")
    os.utime(f, (mtime, mtime))
    return f


# ---- crowd stems ---------------------------------------------------------------------------------------


def test_stems_no_xml_names_are_deleted_and_the_rest_kept(tmp_path):
    crowd = tmp_path / "exports" / "crowd"
    used = _stem(crowd, "Gig full set a1b2.wav")
    old = _stem(crowd, "Gig full set 0000.wav")
    young = _stem(crowd, "Gig full set 9999.wav", mtime=time.time())  # a render about to be named
    clip_used = _stem(crowd, "Gig Intro c3d4.wav")
    _xml(tmp_path / "exports" / "Gig full set 2026-11-22.xml", used)
    (tmp_path / "exports" / "older").mkdir()
    _xml(tmp_path / "exports" / "older" / "Gig clips.xml", clip_used)  # an XML moved into a subfolder still counts

    assert prune_crowd_stems(tmp_path) == 1
    assert used.exists() and young.exists() and clip_used.exists()
    assert not old.exists()


def test_a_moved_project_folder_keeps_its_stems(tmp_path):
    crowd = tmp_path / "exports" / "crowd"
    stem = _stem(crowd, "Gig full set a1b2.wav")
    # the XML still names the folder the project was in before it moved
    _xml(tmp_path / "exports" / "Gig.xml", Path("/Volumes/Old drive/Gig/exports/crowd/Gig full set a1b2.wav"))
    assert prune_crowd_stems(tmp_path) == 0
    assert stem.exists()


def test_an_unreadable_xml_deletes_nothing(tmp_path):
    crowd = tmp_path / "exports" / "crowd"
    stem = _stem(crowd, "Gig full set 0000.wav")
    (tmp_path / "exports" / "broken.xml").mkdir()  # can't be read as a file
    assert referenced_stems(tmp_path / "exports") is None
    assert prune_crowd_stems(tmp_path) == 0
    assert stem.exists()


def test_only_stems_and_old_render_leftovers_go(tmp_path):
    crowd = tmp_path / "exports" / "crowd"
    keep = _stem(crowd, "notes.txt")
    stale_part = _stem(crowd, "x.wav.1-2.part", mtime=time.time() - 2 * PART_AGE_S)
    live_part = _stem(crowd, "y.wav.1-2.part")
    assert prune_crowd_stems(tmp_path) == 1
    assert keep.exists() and live_part.exists() and not stale_part.exists()
    assert prune_crowd_stems(tmp_path / "no such project") == 0


# ---- the startup sweep -----------------------------------------------------------------------------------


def _project(store: ProjectStore, name: str) -> Path:
    p = store.create(name)
    return store.project_dir(p.id)


def test_the_startup_sweep_tidies_every_project_there_and_skips_offline_ones(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    store = ProjectStore(tmp_path / "projects")
    a = _project(store, "A")
    b = _project(store, "B")
    gone = _project(store, "Gone")
    part = a / "proxies" / "r1.abcd1234.mp4.part"
    part.write_bytes(b"x")
    stem = _stem(b / "exports" / "crowd", "B full set 0000.wav")
    shutil.rmtree(gone)  # its drive isn't plugged in

    counts = sweep_projects(store)
    assert counts == {"parts": 1, "stems": 1, "skipped": 1}
    assert not part.exists() and not stem.exists()


def test_the_engine_sweeps_in_the_background_when_it_starts(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    store = ProjectStore(tmp_path / "projects")
    part = _project(store, "A") / "proxies" / "r1.abcd1234.mp4.part"
    part.write_bytes(b"x")
    app = create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)
    with TestClient(app):
        app.state.sweep.join(timeout=30)
        assert not part.exists()


def test_the_sweep_ends_with_its_app(tmp_path, monkeypatch):
    """It reads the list of projects as it goes: one still running after its app closed reads whatever list is there then."""
    from boothsync import housekeeping

    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    store = ProjectStore(tmp_path / "projects")
    for name in "ABC":
        _project(store, name)
    begun, seen = threading.Event(), []

    def slow(folder):
        seen.append(folder)
        begun.set()
        time.sleep(0.3)
        return 0

    monkeypatch.setattr(housekeeping, "prune_crowd_stems", slow)
    app = create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)
    with TestClient(app):
        assert begun.wait(10)
    assert not app.state.sweep.is_alive() and len(seen) == 1


# ---- after an export -------------------------------------------------------------------------------------


class _Store:
    def __init__(self, folder: Path):
        self.folder = folder

    def project_dir(self, pid: str) -> Path:
        if pid != "p1":
            raise NotFound(pid)
        return self.folder


def _export_app(folder: Path, status: int, seen: list):
    registry = ExportRegistry()
    app = FastAPI()
    app.state.store = _Store(folder)
    app.add_middleware(ExportWatch, registry=registry)

    @app.post("/api/projects/{pid}/export/premiere")
    def premiere(pid: str):
        seen.append([(e.project_id, e.what, e.title) for e in registry.active()])
        return JSONResponse({"ok": status < 300}, status_code=status)

    @app.post("/api/projects/{pid}/export/preview")
    def other(pid: str):
        seen.append(registry.active())
        return {}

    return app, registry


def test_an_export_counts_as_work_while_it_runs_then_unused_stems_go(tmp_path):
    used = _stem(tmp_path / "exports" / "crowd", "Gig full set new.wav")
    old = _stem(tmp_path / "exports" / "crowd", "Gig full set old.wav")
    _xml(tmp_path / "exports" / "Gig.xml", used)
    seen: list = []
    app, registry = _export_app(tmp_path, 200, seen)
    with TestClient(app) as c:
        assert c.post("/api/projects/p1/export/premiere").status_code == 200
        assert seen == [[("p1", "premiere", "Exporting to Premiere")]]
        assert registry.active() == []
        assert used.exists() and not old.exists()
        c.post("/api/projects/p1/export/preview")  # not an export: not counted
        assert seen[-1] == []


def test_a_failed_export_prunes_nothing(tmp_path):
    old = _stem(tmp_path / "exports" / "crowd", "Gig full set old.wav")
    app, registry = _export_app(tmp_path, 409, [])
    with TestClient(app) as c:
        assert c.post("/api/projects/p1/export/premiere").status_code == 409
    assert old.exists() and registry.active() == []


# ---- GET /api/jobs ---------------------------------------------------------------------------------------


@pytest.fixture
def app_client(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    app = create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)
    with TestClient(app) as c:
        yield app, c


def test_active_jobs_across_projects_with_names_and_titles(app_client):
    app, c = app_client
    a = c.post("/api/projects", json={"name": "Friday set"}).json()["id"]
    b = c.post("/api/projects", json={"name": "Saturday set"}).json()["id"]
    cam = c.post(f"/api/projects/{a}/cameras", json={"label": "Booth"}).json()["id"]
    release = threading.Event()
    jobs = app.state.jobs
    running = jobs.submit("sync", a, cam, lambda progress: release.wait(30), lane="sync")
    queued = jobs.submit("analyze", b, None, lambda progress: release.wait(30), lane="analysis")
    done = jobs.submit("proxy", b, None, lambda progress: None)
    jobs.wait(done.id, 30)
    export = app.state.exports.start(b, "clips")
    try:
        out = c.get("/api/jobs").json()
    finally:
        app.state.exports.finish(export.id)
        release.set()
    rows = {r["id"]: r for r in out}
    assert set(rows) == {running.id, queued.id, export.id}
    assert rows[running.id]["project_name"] == "Friday set"
    assert rows[running.id]["title"] == "Syncing: Booth"
    assert rows[queued.id]["title"] == "Music analysis"
    e = rows[export.id]
    assert (e["kind"], e["status"], e["project_name"], e["title"]) == ("export", "running", "Saturday set", "Exporting clips")
    jobs.wait(running.id, 30)
    jobs.wait(queued.id, 30)
    assert c.get("/api/jobs").json() == []


def test_every_job_kind_has_a_title_in_plain_words():
    from typing import get_args

    from boothsync.api.jobs import TITLES
    from boothsync.jobs.queue import Job

    kinds = get_args(Job.model_fields["kind"].annotation)
    assert set(kinds) <= set(TITLES), set(kinds) - set(TITLES)
    assert TITLES["render"] == "Saving the video"
    assert (TITLES["library"], TITLES["history"], TITLES["lookup"]) == (
        "Indexing your music folder", "Importing DJ history", "Looking up songs online")


# ---- NotFound and a removed project ----------------------------------------------------------------------


def test_camera_recording_and_job_lookups_raise_not_found(app_client, caplog):
    app, c = app_client
    p = Project(id="x", name="x", created_at="2026-01-01T00:00:00Z")
    with pytest.raises(NotFound):
        find_camera(p, "nope")
    with pytest.raises(NotFound):
        find_recording(p, "nope")
    with pytest.raises(NotFound):
        app.state.services.job("nope")
    with caplog.at_level(logging.WARNING, logger="boothsync.app"):
        r = c.post("/api/jobs/nope/cancel")
        assert r.status_code == 404 and r.json()["error"] == "not_found"
        assert c.post("/api/jobs/nope/retry").status_code == 404
    assert "KeyError answered as 404" not in caplog.text  # a lookup that missed, not a bug


def test_removing_a_project_drops_what_was_kept_for_it(app_client):
    app, c = app_client
    pid = c.post("/api/projects", json={"name": "Gig"}).json()["id"]
    other = c.post("/api/projects", json={"name": "Other"}).json()["id"]
    c.get("/api/projects")  # fills the home overview cache
    svc = app.state.services
    svc._people_cache[(pid, "r1")] = ((1,), True)
    svc._people_cache[(other, "r1")] = ((1,), True)
    svc._analysis_cache[pid] = ("k", None)
    svc._effective_cache[pid] = (None, "k", None)
    svc._analysed[pid] = ("m", 1, 1)
    lock = svc._lock(pid)
    assert pid in svc._home_cache
    assert c.delete(f"/api/projects/{pid}").status_code == 200
    assert pid not in svc._home_cache and pid not in svc._analysis_cache and pid not in svc._effective_cache
    assert pid not in svc._analysed
    # its lock stays: a request still holding it and one that comes after must wait for each other
    assert svc._lock(pid) is lock
    assert (pid, "r1") not in svc._people_cache and (other, "r1") in svc._people_cache
