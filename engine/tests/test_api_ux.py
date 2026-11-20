"""Engine additions required by the UX design (Task 10b)."""

from __future__ import annotations

import threading
import time

import pytest

from setcut.api import services as services_mod
from setcut.media import proxy as proxy_mod
from setcut.media.color import write_cube
from setcut.project.models import Project, SyncResult

from test_api import (  # noqa: F401  (fixtures + helpers)
    all_recs, client, import_and_wait_proxies, media, new_camera, new_project, project, wait_for,
)


def _setup(client, media, *, master: bool = False):
    master_path, clip = media
    pid = new_project(client)
    if master:
        assert client.put(f"/api/projects/{pid}/master", json={"path": str(master_path)}).status_code == 200
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    (rec,) = all_recs(project(client, pid))
    return pid, cam, rec["id"]


def _store(client):
    return client.app.state.store


def _put_sync(client, pid, rec_id, **fields):
    """Write a SyncResult straight into project.json."""
    base = dict(offset_s=1.0, drift_ppm=0.0, confidence=0.9, status="ok")
    base.update(fields)

    def fn(p: Project) -> None:
        p.sync[rec_id] = SyncResult(**base)

    client.app.state.services.mutate(pid, fn)


def _job_done(client, job_id):
    client.app.state.jobs.wait(job_id, 60)
    return client.app.state.jobs.get(job_id)


# -- sync_summary ----------------------------------------------------------


def test_sync_summary_counts(client, media):
    pid, cam, rec_id = _setup(client, media)
    summary = lambda: client.get("/api/projects").json()[0]["sync_summary"]  # noqa: E731
    assert summary() == {"ok": 0, "review": 0, "manual_required": 0, "pending": 1}
    _put_sync(client, pid, rec_id, status="needs_review")
    assert summary() == {"ok": 0, "review": 1, "manual_required": 0, "pending": 0}
    _put_sync(client, pid, rec_id, status="manual")
    assert summary() == {"ok": 1, "review": 0, "manual_required": 0, "pending": 0}
    _put_sync(client, pid, rec_id, status="ok")
    assert summary()["ok"] == 1
    _put_sync(client, pid, rec_id, status="manual_required")
    assert summary() == {"ok": 0, "review": 0, "manual_required": 1, "pending": 0}
    _put_sync(client, pid, rec_id, status="pending")
    assert summary()["pending"] == 1


def test_sync_summary_none_for_offline_project(client, tmp_path):
    pid = new_project(client)
    assert client.get("/api/projects").json()[0]["sync_summary"] == {
        "ok": 0, "review": 0, "manual_required": 0, "pending": 0}
    (client.app.state.store.project_dir(pid) / "project.json").write_text("{not json")
    (row,) = client.get("/api/projects").json()
    assert row["offline"] is True and row["sync_summary"] is None


# -- health ----------------------------------------------------------------


def test_health_default_project_dir(client, tmp_path):
    assert client.get("/api/health").json()["default_project_dir"] == str(tmp_path / "projects")


# -- color override --------------------------------------------------------


def test_color_override_requeues_proxy_with_lut(client, media, tmp_path, monkeypatch):
    lut = tmp_path / "home" / "luts" / "gplog_to_rec709.cube"
    write_cube(lut, lambda rgb: rgb, size=2)
    pid, cam, rec_id = _setup(client, media)
    old_proxy = project(client, pid)["cameras"][0]["recordings"][0]["proxy_path"]
    assert old_proxy

    cmds: list[list[str]] = []
    real = proxy_mod.run_ffmpeg
    monkeypatch.setattr(proxy_mod, "run_ffmpeg", lambda cmd, *a, **k: (cmds.append(cmd), real(cmd, *a, **k))[1])
    r = client.put(f"/api/projects/{pid}/recordings/{rec_id}/color", json={"profile": "gp_log"})
    assert r.status_code == 200, r.text
    assert r.json()["color_override"] == "gp_log"
    wait_for(lambda: cmds, "proxy re-encode")
    assert "lut3d" in " ".join(cmds[0])
    wait_for(lambda: project(client, pid)["cameras"][0]["recordings"][0]["proxy_path"], "new proxy path")
    assert project(client, pid)["cameras"][0]["recordings"][0]["color_override"] == "gp_log"

    # clearing the override goes back to the detected profile (standard: no lut)
    cmds.clear()
    r = client.put(f"/api/projects/{pid}/recordings/{rec_id}/color", json={"profile": None})
    assert r.status_code == 200 and r.json()["color_override"] is None
    wait_for(lambda: cmds, "proxy re-encode 2")
    assert "lut3d" not in " ".join(cmds[0])


def test_color_override_syncs_only_if_it_had_none(client, media):
    master, _clip = media
    # no sync yet: sync is queued after the proxy
    pid, cam, rec_id = _setup(client, media)
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(master)}).status_code == 200
    wait_for(lambda: project(client, pid)["sync"].get(rec_id), "initial sync")
    n_sync = lambda: len([j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["kind"] == "sync"])  # noqa: E731
    before = n_sync()
    client.put(f"/api/projects/{pid}/recordings/{rec_id}/color", json={"profile": "hdr_hlg"})
    wait_for(lambda: all(j["status"] == "done" for j in client.get(f"/api/projects/{pid}/jobs").json()), "jobs")
    assert n_sync() == before  # had a result: no new sync


def test_color_override_requeue_chains_sync_when_none(client, media):
    master, _clip = media
    pid, cam, rec_id = _setup(client, media)
    # master set directly in the project so no sync job is auto-queued
    from setcut.media.probe import probe_file
    mi = probe_file(master)

    def fn(p: Project) -> None:
        p.master_audio = mi

    client.app.state.services.mutate(pid, fn)
    assert project(client, pid)["sync"] == {}
    client.put(f"/api/projects/{pid}/recordings/{rec_id}/color", json={"profile": "standard"})
    wait_for(lambda: project(client, pid)["sync"].get(rec_id), "sync after override")


def test_stale_old_colour_proxy_is_not_reused(tmp_path, monkeypatch):
    """An old-colour proxy that lands after the override (late write) has a mismatching
    signature, so make_proxy re-encodes instead of reusing it."""
    import shutil
    from conftest import make_video
    from setcut.media.probe import probe_file
    from setcut.project.models import Recording

    monkeypatch.setenv("SETCUT_HOME", str(tmp_path / "home"))
    write_cube(tmp_path / "home" / "luts" / "gplog_to_rec709.cube", lambda rgb: rgb, size=2)
    a = make_video(tmp_path, "a.mp4", seconds=1.0)
    m = probe_file(a)
    rec = Recording(id="r1", files=[str(a)], media=[m], duration_s=m.duration_s)
    proj = tmp_path / "proj"
    cmds: list[list[str]] = []
    real = proxy_mod.run_ffmpeg
    monkeypatch.setattr(proxy_mod, "run_ffmpeg", lambda cmd, *a_, **k: (cmds.append(cmd), real(cmd, *a_, **k))[1])
    out = proxy_mod.make_proxy(rec, proj, lambda f, m_: None)
    old_side = (proj / "proxies" / "r1.mp4.json").read_text()
    old_bytes = tmp_path / "old.mp4"
    shutil.copy(out, old_bytes)
    assert len(cmds) == 1
    proxy_mod.make_proxy(rec, proj, lambda f, m_: None)
    assert len(cmds) == 1  # same signature: reused

    rec2 = rec.model_copy(update={"color_override": "gp_log"})
    proxy_mod.make_proxy(rec2, proj, lambda f, m_: None)
    assert len(cmds) == 2 and "lut3d" in " ".join(cmds[1])
    # the old encode lands late: its file and sidecar replace the new ones
    shutil.copy(old_bytes, out)
    (proj / "proxies" / "r1.mp4.json").write_text(old_side)
    proxy_mod.make_proxy(rec2, proj, lambda f, m_: None)
    assert len(cmds) == 3 and "lut3d" in " ".join(cmds[2])
    # file without a sidecar is never fresh
    (proj / "proxies" / "r1.mp4.json").unlink()
    proxy_mod.make_proxy(rec2, proj, lambda f, m_: None)
    assert len(cmds) == 4


def test_double_click_color_change_leaves_valid_proxy(client, media, tmp_path):
    import json
    import subprocess
    lut = tmp_path / "home" / "luts" / "gplog_to_rec709.cube"
    write_cube(lut, lambda rgb: rgb, size=2)
    pid, cam, rec_id = _setup(client, media)
    url = f"/api/projects/{pid}/recordings/{rec_id}/color"
    assert client.put(url, json={"profile": "gp_log"}).status_code == 200
    assert client.put(url, json={"profile": "standard"}).status_code == 200
    wait_for(lambda: all(j["status"] in ("done", "cancelled", "failed")
                         for j in client.get(f"/api/projects/{pid}/jobs").json()), "jobs settle")
    jobs = client.get(f"/api/projects/{pid}/jobs").json()
    assert not [j for j in jobs if j["status"] == "failed"]
    rec = project(client, pid)["cameras"][0]["recordings"][0]
    assert rec["color_override"] == "standard" and rec["proxy_path"]
    side = json.loads((client.app.state.store.project_dir(pid) / "proxies" / f"{rec_id}.mp4.json").read_text())
    assert side["color_profile_used"] == "standard" and side["lut_path"] is None
    subprocess.run(["ffprobe", "-v", "error", rec["proxy_path"]], check=True)
    assert not list((client.app.state.store.project_dir(pid) / "proxies").glob("*.part"))


def test_color_override_unknown_recording_404(client, media):
    pid, cam, rec_id = _setup(client, media)
    r = client.put(f"/api/projects/{pid}/recordings/nope/color", json={"profile": "gp_log"})
    assert r.status_code == 404


# -- cancel / retry --------------------------------------------------------


def test_cancel_running_job(client):
    jobs = client.app.state.jobs
    started = threading.Event()

    def work(progress):
        started.set()
        while True:
            progress(0.1, "working")
            time.sleep(0.01)

    job = jobs.submit("sync", "p1", "r1", work)
    assert started.wait(10)
    r = client.post(f"/api/jobs/{job.id}/cancel")
    assert r.status_code == 200 and r.json()["id"] == job.id
    assert _job_done(client, job.id).status == "cancelled"
    assert client.post("/api/jobs/nope/cancel").status_code == 404


def test_retry_failed_proxy_succeeds(client, media, monkeypatch):
    pid = new_project(client)
    cam = new_camera(client, pid)
    real = services_mod.make_proxy
    calls = {"n": 0}

    def flaky(*a, **k):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("boom")
        return real(*a, **k)

    monkeypatch.setattr(services_mod, "make_proxy", flaky)
    _m, clip = media
    client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [str(clip)]})
    failed = wait_for(lambda: next((j for j in client.get(f"/api/projects/{pid}/jobs").json()
                                    if j["kind"] == "proxy" and j["status"] == "failed"), None), "failed proxy")
    r = client.post(f"/api/jobs/{failed['id']}/retry")
    assert r.status_code == 200, r.text
    new = r.json()
    assert new["id"] != failed["id"] and new["kind"] == "proxy" and new["target"] == failed["target"]
    assert _job_done(client, new["id"]).status == "done"
    assert project(client, pid)["cameras"][0]["recordings"][0]["proxy_path"]


def test_retry_not_retryable(client, media):
    pid, cam, rec_id = _setup(client, media)
    done = next(j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["kind"] == "proxy")
    r = client.post(f"/api/jobs/{done['id']}/retry")
    assert r.status_code == 409 and r.json() == {"error": "not_retryable"}
    imp = next(j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["kind"] == "import")
    assert client.post(f"/api/jobs/{imp['id']}/retry").status_code == 409
    assert client.post("/api/jobs/nope/retry").status_code == 404


def test_retry_cancelled_sync(client, media):
    master, _ = media
    pid, cam, rec_id = _setup(client, media)
    jobs = client.app.state.jobs
    release = threading.Event()
    started = threading.Event()

    def blocked(project_, rec, master_path, progress):
        started.set()
        while not release.is_set():
            progress(0.1, "x")
            time.sleep(0.01)
        return SyncResult(offset_s=2.0, drift_ppm=0.0, confidence=0.9, status="ok")

    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})  # real sync, finishes
    wait_for(lambda: project(client, pid)["sync"].get(rec_id), "sync")
    mp = pytest.MonkeyPatch()
    mp.setattr(services_mod, "sync_recording", blocked)
    try:
        job = client.post(f"/api/projects/{pid}/sync/{rec_id}").json()
        assert started.wait(10)
        client.post(f"/api/jobs/{job['id']}/cancel")
        assert _job_done(client, job["id"]).status == "cancelled"
    finally:
        release.set()
        mp.undo()
    r = client.post(f"/api/jobs/{job['id']}/retry")
    assert r.status_code == 200 and r.json()["kind"] == "sync" and r.json()["target"] == rec_id
    assert _job_done(client, r.json()["id"]).status == "done"


# -- accept / resync -------------------------------------------------------


def test_accept_review(client, media):
    pid, cam, rec_id = _setup(client, media)
    _put_sync(client, pid, rec_id, status="needs_review", offset_s=3.5, drift_ppm=12.0, confidence=0.4, nudge_s=0.1)
    r = client.post(f"/api/projects/{pid}/sync/{rec_id}/accept")
    assert r.status_code == 200
    body = r.json()
    assert (body["status"], body["offset_s"], body["drift_ppm"], body["confidence"], body["nudge_s"]) == (
        "ok", 3.5, 12.0, 0.4, 0.1)
    assert project(client, pid)["sync"][rec_id]["status"] == "ok"


def test_accept_409_when_not_reviewable(client, media):
    pid, cam, rec_id = _setup(client, media)
    _put_sync(client, pid, rec_id, status="ok")
    r = client.post(f"/api/projects/{pid}/sync/{rec_id}/accept")
    assert r.status_code == 409 and r.json() == {"error": "not_reviewable"}
    assert client.post(f"/api/projects/{pid}/sync/nope/accept").status_code == 404


def _flagged_overlap(client, pid, rec_id):
    from setcut.project.models import SyncReason

    _put_sync(client, pid, rec_id, status="needs_review", nudge_s=0.2, reasons=[
        SyncReason(code="overlaps_recording", short="Overlaps another", detail="overlaps clip b", level="warn")])


def test_unaccept_restores_pre_accept_state(client, media, monkeypatch):
    # The flagged overlap is hand-written, so keep review from re-deriving (and dropping) it.
    monkeypatch.setattr(services_mod, "review_camera", lambda cam, cur: {})
    pid, cam, rec_id = _setup(client, media)
    _flagged_overlap(client, pid, rec_id)
    before = project(client, pid)["sync"][rec_id]
    acc = client.post(f"/api/projects/{pid}/sync/{rec_id}/accept").json()
    assert acc["status"] == "ok" and acc["accepted_overlaps"] == ["overlaps clip b"]
    assert acc["pre_accept"] == {"status": "needs_review", "accepted_overlaps": []}
    r = client.post(f"/api/projects/{pid}/sync/{rec_id}/unaccept")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "needs_review" and body["accepted_overlaps"] == []
    assert body["pre_accept"] is None
    assert (body["offset_s"], body["nudge_s"]) == (before["offset_s"], 0.2)
    assert body["decision_rev"] == before["decision_rev"] + 2
    assert project(client, pid)["sync"][rec_id]["status"] == "needs_review"


def test_unaccept_twice_is_409(client, media):
    pid, cam, rec_id = _setup(client, media)
    _flagged_overlap(client, pid, rec_id)
    client.post(f"/api/projects/{pid}/sync/{rec_id}/accept")
    assert client.post(f"/api/projects/{pid}/sync/{rec_id}/unaccept").status_code == 200
    r = client.post(f"/api/projects/{pid}/sync/{rec_id}/unaccept")
    assert r.status_code == 409 and r.json() == {"error": "not_undoable"}


def test_unaccept_after_nudge_is_409(client, media):
    pid, cam, rec_id = _setup(client, media)
    _flagged_overlap(client, pid, rec_id)
    client.post(f"/api/projects/{pid}/sync/{rec_id}/accept")
    client.post(f"/api/projects/{pid}/sync/{rec_id}/nudge", json={"delta_s": 0.1})
    r = client.post(f"/api/projects/{pid}/sync/{rec_id}/unaccept")
    assert r.status_code == 409 and r.json() == {"error": "not_undoable"}


def test_unaccept_unknown_recording_is_404(client, media):
    pid, cam, rec_id = _setup(client, media)
    assert client.post(f"/api/projects/{pid}/sync/nope/unaccept").status_code == 404


def test_resync_one_recording(client, media):
    master, _ = media
    pid, cam, rec_id = _setup(client, media)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    wait_for(lambda: project(client, pid)["sync"].get(rec_id), "sync")
    client.post(f"/api/projects/{pid}/sync/{rec_id}/nudge", json={"delta_s": 0.5})
    assert project(client, pid)["sync"][rec_id]["nudge_s"] == 0.5
    r = client.post(f"/api/projects/{pid}/sync/{rec_id}")
    assert r.status_code == 200 and (r.json()["kind"], r.json()["target"]) == ("sync", rec_id)
    assert _job_done(client, r.json()["id"]).status == "done"
    res = project(client, pid)["sync"][rec_id]
    assert res["nudge_s"] == 0.0 and res["offset_s"] == pytest.approx(2.0, abs=0.05)
    assert client.post(f"/api/projects/{pid}/sync/nope").status_code == 404


def test_resync_one_without_master_400(client, media):
    pid, cam, rec_id = _setup(client, media)
    r = client.post(f"/api/projects/{pid}/sync/{rec_id}")
    assert r.status_code == 400 and r.json()["error"] == "no_master"


def _synced_idle(client, media):
    master, _ = media
    pid, cam, rec_id = _setup(client, media)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    wait_for(lambda: project(client, pid)["sync"].get(rec_id), "sync")
    jobs = lambda: client.get(f"/api/projects/{pid}/jobs").json()  # noqa: E731
    wait_for(lambda: all(j["status"] in ("done", "failed") for j in jobs()), "jobs")
    return pid, rec_id, jobs


def test_resync_with_master_offline_is_400(client, media, tmp_path):
    # A job without the master can only fail, and a failed job reads "couldn't sync" on a good row.
    pid, rec_id, jobs = _synced_idle(client, media)
    media[0].rename(tmp_path / "unplugged.wav")
    n = len(jobs())
    for url in (f"/api/projects/{pid}/sync", f"/api/projects/{pid}/sync/{rec_id}"):
        r = client.post(url)
        assert r.status_code == 400 and r.json()["error"] == "master_offline"
    assert len(jobs()) == n


def test_resync_offline_recording_is_400_and_sync_all_skips_it(client, media, tmp_path):
    pid, rec_id, jobs = _synced_idle(client, media)
    media[1].rename(tmp_path / "unplugged.mp4")
    r = client.post(f"/api/projects/{pid}/sync/{rec_id}")
    assert r.status_code == 400 and r.json() == {"error": "recording_offline", "rec_id": rec_id}
    assert client.post(f"/api/projects/{pid}/sync").json() == []


def test_undo_accept_never_leaves_needs_review_without_a_reason(client, media):
    # Accepted on an overlap that has since gone (the other clip moved back): Undo restores
    # needs_review, but nothing is left to listen for, so it reads ok.
    from setcut.project.models import PreAccept, SyncReason

    pid, cam, rec_id = _setup(client, media)
    clock = SyncReason(code="placed_by_clock", short="Placed using camera clock", detail="d", level="info")
    _put_sync(client, pid, rec_id, status="ok", decision_rev=1, reasons=[clock],
              pre_accept=PreAccept(status="needs_review"))
    body = client.post(f"/api/projects/{pid}/sync/{rec_id}/unaccept").json()
    assert body["status"] == "ok" and body["pre_accept"] is None
    assert project(client, pid)["sync"][rec_id]["status"] == "ok"


def test_resync_all_skips_manual(client, media):
    master, _ = media
    pid, cam, rec_id = _setup(client, media)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    wait_for(lambda: project(client, pid)["sync"].get(rec_id), "sync")
    assert [j["target"] for j in client.post(f"/api/projects/{pid}/sync").json()] == [rec_id]
    wait_for(lambda: all(j["status"] == "done" for j in client.get(f"/api/projects/{pid}/jobs").json()), "jobs")
    client.put(f"/api/projects/{pid}/sync/{rec_id}", json={"offset_s": 4.0})
    assert client.post(f"/api/projects/{pid}/sync").json() == []


# -- no clobbering ---------------------------------------------------------


def _blocking_sync(monkeypatch, results):
    """Patch sync_recording: call n blocks until released[n] set (if registered), returns results[n]."""
    calls: list[int] = []
    gates: dict[int, threading.Event] = {}
    started: dict[int, threading.Event] = {}
    lock = threading.Lock()

    def fake(project_, rec, master_path, progress):
        with lock:
            n = len(calls)
            calls.append(n)
            gate = gates.setdefault(n, threading.Event())
            started.setdefault(n, threading.Event()).set()
        if n in blocked:
            gate.wait(30)
        return results[n]

    blocked: set[int] = set()
    monkeypatch.setattr(services_mod, "sync_recording", fake)
    return blocked, gates, started


def _res(offset):
    return SyncResult(offset_s=offset, drift_ppm=0.0, confidence=0.9, status="ok")


def test_manual_offset_during_running_sync_is_preserved(client, media, monkeypatch):
    master, _ = media
    pid, cam, rec_id = _setup(client, media)
    blocked, gates, started = _blocking_sync(monkeypatch, {0: _res(99.0)})
    blocked.add(0)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    job = wait_for(lambda: next((j for j in client.get(f"/api/projects/{pid}/jobs").json()
                                 if j["kind"] == "sync"), None), "sync job")
    assert wait_for(lambda: 0 in started and started[0].is_set(), "sync started")
    assert client.put(f"/api/projects/{pid}/sync/{rec_id}", json={"offset_s": 5.0}).status_code == 200
    gates[0].set()
    assert _job_done(client, job["id"]).status == "done"
    res = project(client, pid)["sync"][rec_id]
    assert (res["status"], res["offset_s"]) == ("manual", 5.0)


def test_nudge_during_running_sync_is_preserved(client, media, monkeypatch):
    master, _ = media
    pid, cam, rec_id = _setup(client, media)
    # Master set directly (PUT master would reset results to pending), then a re-sync.
    from setcut.media.probe import probe_file
    mi = probe_file(master)
    client.app.state.services.mutate(pid, lambda p: setattr(p, "master_audio", mi))
    _put_sync(client, pid, rec_id, status="ok", offset_s=1.0)
    blocked, gates, started = _blocking_sync(monkeypatch, {0: _res(99.0)})
    blocked.add(0)
    assert client.post(f"/api/projects/{pid}/sync/{rec_id}").status_code == 200
    job = wait_for(lambda: next((j for j in client.get(f"/api/projects/{pid}/jobs").json()
                                 if j["kind"] == "sync"), None), "sync job")
    wait_for(lambda: 0 in started and started[0].is_set(), "sync started")
    client.post(f"/api/projects/{pid}/sync/{rec_id}/nudge", json={"delta_s": 0.2})
    gates[0].set()
    _job_done(client, job["id"])
    res = project(client, pid)["sync"][rec_id]
    assert (res["offset_s"], res["nudge_s"]) == (1.0, 0.2)


def test_stale_master_sync_result_is_dropped(client, media, tmp_path, monkeypatch):
    from conftest import make_wav, noise_bursts
    master, _ = media
    master2 = make_wav(tmp_path, "master2.wav", noise_bursts(12, 48000, seed=11))
    pid, cam, rec_id = _setup(client, media)
    blocked, gates, started = _blocking_sync(monkeypatch, {0: _res(111.0), 1: _res(22.0)})
    blocked.add(0)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    wait_for(lambda: 0 in started and started[0].is_set(), "first sync started")
    client.put(f"/api/projects/{pid}/master", json={"path": str(master2)})  # queues the second job
    wait_for(lambda: project(client, pid)["sync"].get(rec_id), "second sync stored")
    assert project(client, pid)["sync"][rec_id]["offset_s"] == 22.0
    gates[0].set()
    jobs = client.get(f"/api/projects/{pid}/jobs").json()
    for j in jobs:
        _job_done(client, j["id"])
    assert project(client, pid)["sync"][rec_id]["offset_s"] == 22.0
