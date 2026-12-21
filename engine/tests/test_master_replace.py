"""A sync result belongs to the master it was computed against (final review #2)."""

from __future__ import annotations

import json
import os
import shutil
import threading
import time

import boothsync.api.services as services_mod
from conftest import make_wav, noise_bursts
from boothsync.project.models import Project, SyncResult

from test_api import (  # noqa: F401  (fixtures + helpers)
    all_recs, client, import_and_wait_proxies, media, new_camera, new_project, project, wait_for,
)


def _summary(client, pid):
    return next(p for p in client.get("/api/projects").json() if p["id"] == pid)["sync_summary"]


def _put_sync(client, pid, rec_id, **fields):
    base = dict(offset_s=1.0, drift_ppm=0.0, confidence=0.9, status="ok")
    base.update(fields)

    def fn(p: Project) -> None:
        p.sync[rec_id] = SyncResult(**base)

    client.app.state.services.mutate(pid, fn)


def _synced(client, media, tmp_path):
    master, clip = media
    clip = shutil.copy(clip, tmp_path / "cam_clip.mp4")
    pid = new_project(client)
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(master)}).status_code == 200
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    (rec,) = all_recs(project(client, pid))
    wait_for(lambda: project(client, pid)["sync"].get(rec["id"]), "first sync")
    return pid, rec["id"], master, clip


def test_sync_result_records_its_master(client, media, tmp_path):
    pid, rec_id, master, _ = _synced(client, media, tmp_path)
    res = project(client, pid)["sync"][rec_id]
    assert res["master_path"] == str(master)
    assert res["master_mtime_ns"] == os.stat(master).st_mtime_ns
    r = client.put(f"/api/projects/{pid}/sync/{rec_id}", json={"offset_s": 4.0})
    assert r.status_code == 200
    assert (r.json()["master_path"], r.json()["master_mtime_ns"]) == (str(master), os.stat(master).st_mtime_ns)


def test_replacing_master_with_an_offline_recording_leaves_it_pending(client, media, tmp_path):
    pid, rec_id, master, clip = _synced(client, media, tmp_path)
    assert client.put(f"/api/projects/{pid}/sync/{rec_id}", json={"offset_s": 4.0}).status_code == 200
    assert client.post(f"/api/projects/{pid}/sync/{rec_id}/nudge", json={"delta_s": 0.1}).status_code == 200
    os.unlink(clip)  # recording offline: replacing the master cannot re-sync it
    new_master = shutil.copy(master, tmp_path / "master_v2.wav")
    r = client.put(f"/api/projects/{pid}/master", json={"path": str(new_master)})
    assert r.status_code == 200
    for res in (r.json()["sync"][rec_id], project(client, pid)["sync"][rec_id]):
        assert res["status"] == "pending"
        assert res["nudge_s"] == 0.0 and res["offset_s"] == 0.0
    # nothing stale is kept on disk either
    stored = json.loads((client.app.state.store.project_dir(pid) / "project.json").read_text())
    assert stored["sync"][rec_id]["status"] == "pending" and stored["sync"][rec_id]["nudge_s"] == 0.0
    assert _summary(client, pid) == {"ok": 0, "review": 0, "manual_required": 0, "pending": 1}


def test_result_against_another_master_reads_as_pending(client, media, tmp_path):
    pid, rec_id, master, _ = _synced(client, media, tmp_path)
    mtime = os.stat(master).st_mtime_ns
    # computed against a different file
    _put_sync(client, pid, rec_id, status="manual", master_path=str(tmp_path / "old.wav"), master_mtime_ns=mtime)
    assert project(client, pid)["sync"][rec_id]["status"] == "pending"
    assert _summary(client, pid)["pending"] == 1
    # same path, but the file was replaced in place since
    _put_sync(client, pid, rec_id, status="needs_review", master_path=str(master), master_mtime_ns=mtime - 10**9)
    assert project(client, pid)["sync"][rec_id]["status"] == "pending"
    assert client.post(f"/api/projects/{pid}/sync/{rec_id}/accept").status_code == 409
    # current master: reported as stored
    _put_sync(client, pid, rec_id, status="ok", master_path=str(master), master_mtime_ns=mtime)
    assert project(client, pid)["sync"][rec_id]["status"] == "ok"
    assert _summary(client, pid)["ok"] == 1


def test_project_json_without_master_fields_still_loads(client, media, tmp_path):
    pid, rec_id, _, _ = _synced(client, media, tmp_path)
    pj = client.app.state.store.project_dir(pid) / "project.json"
    data = json.loads(pj.read_text())
    data["sync"][rec_id] = {"offset_s": 2.0, "drift_ppm": 0.0, "confidence": 1.0, "status": "manual"}
    pj.write_text(json.dumps(data))
    res = project(client, pid)["sync"][rec_id]
    assert res["status"] == "manual" and res["master_path"] is None and res["master_mtime_ns"] is None


def test_same_path_master_reexported_mid_sync_is_not_left_pending(client, media, monkeypatch):
    # The DJ re-exports the master to the same file and sets it again while the first sync
    # runs. The first job (same path, older mtime) must not store its result, or the second
    # job's "unchanged since submit" check drops the fresh one and the recording stays
    # pending for good.
    master, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    (rec,) = all_recs(project(client, pid))

    gates = [threading.Event(), threading.Event()]
    calls: list[int] = []
    real = services_mod.sync_recording

    def gated(*a, **k):
        i = len(calls)
        calls.append(i)
        if i < 2:
            gates[i].wait(30)
        return real(*a, **k)

    monkeypatch.setattr(services_mod, "sync_recording", gated)

    def sync_jobs():
        return [j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["kind"] == "sync"]

    try:
        client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
        wait_for(lambda: len(calls) >= 1, "first sync running")
        make_wav(master.parent, master.name, noise_bursts(12, 48000, seed=3) * 0.9)
        os.utime(master, ns=(time.time_ns(), time.time_ns() + 10**9))
        client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
        gates[0].set()  # the old master's job finishes first
        wait_for(lambda: any(j["status"] == "done" for j in sync_jobs()), "first sync done")
        gates[1].set()
        wait_for(lambda: len(sync_jobs()) == 2 and all(j["status"] in ("done", "failed") for j in sync_jobs()),
                 "both syncs done")
    finally:
        for g in gates:
            g.set()
    res = project(client, pid)["sync"][rec["id"]]
    assert res["status"] != "pending"
    assert res["master_mtime_ns"] == master.stat().st_mtime_ns


def test_setting_the_same_unchanged_master_again_keeps_every_sync_decision(client, media, tmp_path):
    pid, rec_id, master, _ = _synced(client, media, tmp_path)
    assert client.put(f"/api/projects/{pid}/sync/{rec_id}", json={"offset_s": 4.0}).status_code == 200
    assert client.post(f"/api/projects/{pid}/sync/{rec_id}/nudge", json={"delta_s": 0.1}).status_code == 200
    before = project(client, pid)["sync"][rec_id]
    r = client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    assert r.status_code == 200
    after = project(client, pid)["sync"][rec_id]
    assert (after["status"], after["offset_s"], after["nudge_s"]) == (before["status"], before["offset_s"], before["nudge_s"])
    # re-exported (the file changed on disk): every camera is synced again
    os.utime(master, ns=(time.time_ns(), time.time_ns() + 10**9))
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(master)}).status_code == 200
    wait_for(lambda: project(client, pid)["sync"][rec_id]["nudge_s"] == 0.0, "re-sync after a re-export")
