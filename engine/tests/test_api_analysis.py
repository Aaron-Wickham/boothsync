"""Analyze job (chained on master set), GET / POST / PATCH / DELETE analysis routes."""
from __future__ import annotations

import json
import os
import shutil
import threading

import pytest

from boothsync.analysis import pipeline
from boothsync.analysis.models import ModelUnavailable
from boothsync.analysis.stem_model import ModelDownloadFailed
from boothsync.analysis.stems import stems_dir
from boothsync.analysis.structure import Drop
from boothsync.jobs.queue import Job

from test_analysis_effective import bar_t, make_stored
from test_api import (  # noqa: F401  (fixtures + helpers)
    all_recs, client, import_and_wait_proxies, media, new_camera, new_project, project, wait_for,
)

EVIL = {"Origin": "http://evil.example"}


class FakeAnalyzer:
    """Stands in for pipeline.analyze_project: returns `make()` stamped for the master it was
    given; holds at a cancellable progress loop while `gate` is set and not yet released."""

    def __init__(self):
        self.make = make_stored
        self.gate: threading.Event | None = None
        self.started = threading.Event()
        self.error: Exception | None = None
        self.calls = 0

    def __call__(self, master, project_dir, progress, stamp, steps=None):
        self.calls += 1
        progress(0.0, "Finding beats")
        self.started.set()
        if self.gate is not None:
            while not self.gate.wait(0.02):
                progress(0.3, "Separating stems")  # a stage boundary: cancel lands here
        if self.error is not None:
            raise self.error
        return self.make().model_copy(update={"stamp": stamp})


@pytest.fixture
def fake(monkeypatch):
    f = FakeAnalyzer()
    monkeypatch.setattr(pipeline, "analyze_project", f)
    return f


def analysis(client, pid) -> dict:
    r = client.get(f"/api/projects/{pid}/analysis")
    assert r.status_code == 200, r.text
    return r.json()


def wait_status(client, pid, status) -> dict:
    return wait_for(lambda: (a := analysis(client, pid))["status"] == status and a, f"analysis {status}")


def analyze_jobs(client, pid) -> list[dict]:
    return [j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["kind"] == "analyze"]


def with_master(client, master, name="Gig") -> str:
    pid = new_project(client, name)
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(master)}).status_code == 200
    return pid


def patch(client, pid, *ops, headers=None):
    return client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": list(ops)}, headers=headers)


def test_no_master_is_pending(client, fake):
    pid = new_project(client)
    assert analysis(client, pid) == {"status": "pending", "detail": "no_master"}
    assert analyze_jobs(client, pid) == [] and fake.calls == 0
    assert client.post(f"/api/projects/{pid}/analysis").json()["error"] == "no_master"


def test_setting_master_queues_one_analysis_and_stores_it(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    (job,) = analyze_jobs(client, pid)
    assert (job["kind"], job["target"]) == ("analyze", "master")
    a = wait_status(client, pid, "ready")
    assert a["stamp"]["master_path"] == str(master) and a["stamp"]["master_mtime_ns"] == os.stat(master).st_mtime_ns
    assert [d["t"] for d in a["drops"] if d["visible"]] == [bar_t(33)]
    assert {"grid", "grid_stats", "songs", "parts", "energy", "overrides", "timings"} <= set(a)
    stored = json.loads((client.app.state.store.project_dir(pid) / "analysis" / "analysis.json").read_text())
    assert stored["schema_version"] == 1
    # the same master again: the stored analysis is current, nothing is recomputed
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(master)}).status_code == 200
    assert len(analyze_jobs(client, pid)) == 1 and fake.calls == 1
    assert analysis(client, pid)["status"] == "ready"


def test_replacing_the_master_makes_the_analysis_stale_until_rerun(client, media, fake, tmp_path):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    fake.gate = threading.Event()
    fake.started.clear()
    new_master = shutil.copy(master, tmp_path / "master_v2.wav")
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(new_master)}).status_code == 200
    fake.started.wait(30)
    a = analysis(client, pid)
    assert a["status"] == "stale" and "grid" not in a and 0 <= a["progress"] <= 1
    fake.gate.set()
    a = wait_status(client, pid, "ready")
    assert a["stamp"]["master_path"] == str(new_master)


def test_master_edited_in_place_is_reanalysed_on_next_read(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    st = os.stat(master)
    fake.gate = threading.Event()
    os.utime(master, ns=(st.st_atime_ns, st.st_mtime_ns + 10**9))
    a = analysis(client, pid)
    # same path, edited: the previous analysis stays readable, marked stale, edits refused
    assert a["status"] == "stale" and "grid" in a and "progress" in a
    r = patch(client, pid, {"op": "reset"})
    assert r.status_code == 409 and r.json()["error"] == "stale"
    fake.gate.set()
    a = wait_status(client, pid, "ready")
    assert a["stamp"]["master_mtime_ns"] == st.st_mtime_ns + 10**9 and fake.calls == 2


def test_overrides_survive_reanalysis(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    r = patch(client, pid, {"op": "move_drop", "t": bar_t(33), "to": bar_t(36)},
              {"op": "add_drop", "t": bar_t(100) + 0.2}, {"op": "rename_song", "t": 5.0, "name": "Opener"},
              {"op": "promote_drop", "t": bar_t(81)})
    assert r.status_code == 200, r.text
    assert [(d["t"], d["source"]) for d in r.json()["drops"] if d["visible"]] == [
        (bar_t(36), "auto"), (bar_t(81), "auto"), (bar_t(100), "user")]
    # re-analysis: a grid 23 ms later, the drop 30 ms later, the possible drop gone
    fake.make = lambda: make_stored(offset=0.023, drops=[
        Drop(id="d1", t=bar_t(33, 0.053), bar=33, confidence="high", kind="full", absence_bars=8)])
    job = client.post(f"/api/projects/{pid}/analysis")
    assert job.status_code == 200 and job.json()["kind"] == "analyze"
    a = wait_for(lambda: (x := analysis(client, pid))["status"] == "ready" and x["grid"]["beats"][0]["t"] == 0.023
                 and x, "re-analysis")
    assert [(d["t"], d["source"]) for d in a["drops"] if d["visible"]] == [
        (bar_t(36, 0.023), "auto"), (bar_t(100, 0.023), "user")]
    assert a["songs"][0]["name"] == "Opener"
    assert [e["orphaned"] for e in a["overrides"]["drops_promoted"]] == [True]
    assert client.app.state.store.load(pid).analysis_overrides.drops_promoted  # kept in project.json


def test_patch_validation(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    for body, index, needle in [
        ({"ops": [{"op": "add_drop", "t": bar_t(97)}, {"op": "remove_drop", "t": bar_t(120)}]}, 1, "no drop"),
        ({"ops": [{"op": "explode"}]}, 0, "ops.0"),
        ({"ops": [{"op": "shift_bars", "start": 1, "end": 5, "shift": 3}]}, 0, "shift"),
        ({"ops": []}, None, "ops"),
        ([1, 2], None, ""),
        (None, None, ""),
    ]:
        r = client.patch(f"/api/projects/{pid}/analysis/overrides", json=body)
        assert r.status_code == 400, (body, r.text)
        assert r.json()["error"] == "invalid_op" and r.json()["index"] == index and needle in r.json()["detail"]
    assert client.app.state.store.load(pid).analysis_overrides.drops_added == []  # all or nothing
    assert patch(client, "nope", {"op": "reset"}).status_code == 404


def test_a_refused_song_map_edit_is_logged_with_its_index_and_reason(client, media, fake, caplog):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    body = {"ops": [{"op": "add_drop", "t": bar_t(97)}, {"op": "remove_drop", "t": bar_t(120)}]}
    with caplog.at_level("WARNING", logger="boothsync.api.analysis"):
        assert client.patch(f"/api/projects/{pid}/analysis/overrides", json=body).status_code == 400
        assert client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": [{"op": "explode"}]}).status_code == 400
    lines = [r.getMessage() for r in caplog.records if r.name == "boothsync.api.analysis" and r.levelname == "WARNING"]
    assert len(lines) == 2
    assert "op 1 (remove_drop)" in lines[0] and "no drop" in lines[0]
    assert "op 0" in lines[1] and "ops.0" in lines[1]


def test_patch_without_a_current_analysis_is_409(client, media, fake):
    pid = new_project(client)
    r = patch(client, pid, {"op": "reset"})
    assert r.status_code == 409 and r.json()["error"] == "no_analysis"


def test_rerun_and_stems_delete_refused_while_analysing(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    d = stems_dir(client.app.state.store.project_dir(pid))
    d.mkdir(parents=True)
    (d / "drums.wav").write_bytes(b"x" * 1000)
    fake.gate = threading.Event()
    fake.started.clear()
    assert client.post(f"/api/projects/{pid}/analysis").status_code == 200
    fake.started.wait(30)
    a = analysis(client, pid)
    assert a["status"] == "running" and "grid" in a  # the current analysis stays readable meanwhile
    assert patch(client, pid, {"op": "add_drop", "t": bar_t(97)}).status_code == 200  # edits still allowed
    r = client.post(f"/api/projects/{pid}/analysis")
    assert r.status_code == 409 and r.json()["error"] == "analysis_running"
    r = client.delete(f"/api/projects/{pid}/analysis/stems")
    assert r.status_code == 409 and r.json()["error"] == "analysis_running"
    assert (d / "drums.wav").exists()
    fake.gate.set()
    wait_status(client, pid, "ready")
    r = client.delete(f"/api/projects/{pid}/analysis/stems")
    assert r.status_code == 200 and r.json() == {"deleted": True, "freed_bytes": 1000}
    assert not d.exists()
    assert client.delete(f"/api/projects/{pid}/analysis/stems").json() == {"deleted": False, "freed_bytes": 0}
    assert analysis(client, pid)["status"] == "ready"  # the analysis outlives its stems


def test_model_unavailable_is_reported_and_retryable(client, media, fake):
    master, _ = media
    fake.error = ModelUnavailable("Could not load the demucs model: offline")
    pid = with_master(client, master)
    a = wait_status(client, pid, "failed")
    assert a["code"] == "model_unavailable" and "demucs" in a["detail"] and "grid" not in a
    assert analysis(client, pid)["status"] == "failed" and fake.calls == 1  # a failure is not retried on read
    fake.error = None
    (job,) = analyze_jobs(client, pid)
    r = client.post(f"/api/jobs/{job['id']}/retry")
    assert r.status_code == 200 and r.json()["kind"] == "analyze"
    wait_status(client, pid, "ready")


def test_stem_model_download_failure_has_its_own_code_and_try_again(client, media, fake):
    master, _ = media
    fake.error = ModelDownloadFailed("Couldn't download the song splitter (84 MB) from https://huggingface.co/"
                                     "adefossez/HTDemucs: huggingface.co couldn't be reached. Try again.")
    pid = with_master(client, master)
    a = wait_status(client, pid, "failed")
    assert a["code"] == "model_download_failed"
    assert a["detail"].startswith("ModelDownloadFailed: Couldn't download the song splitter")
    fake.error = None
    (job,) = analyze_jobs(client, pid)
    assert client.post(f"/api/jobs/{job['id']}/retry").status_code == 200
    wait_status(client, pid, "ready")


def test_cancelled_analysis_waits_for_post(client, media, fake):
    master, _ = media
    fake.gate = threading.Event()
    pid = with_master(client, master)
    fake.started.wait(30)
    (job,) = analyze_jobs(client, pid)
    assert client.post(f"/api/jobs/{job['id']}/cancel").status_code == 200
    wait_for(lambda: analyze_jobs(client, pid)[0]["status"] == "cancelled", "cancelled")
    assert analysis(client, pid)["status"] == "pending" and len(analyze_jobs(client, pid)) == 1
    fake.gate.set()
    assert client.post(f"/api/projects/{pid}/analysis").status_code == 200
    wait_status(client, pid, "ready")


def test_restart_without_a_job_queues_one_on_read(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    (client.app.state.store.project_dir(pid) / "analysis" / "analysis.json").unlink()
    svc = client.app.state.services
    svc.jobs._order = [i for i in svc.jobs._order if svc.jobs._jobs[i].kind != "analyze"]  # a fresh process ...
    svc._analysed.clear()  # ... remembers no analysed stamps
    assert analyze_jobs(client, pid) == []
    analysis(client, pid)
    assert len(analyze_jobs(client, pid)) == 1
    wait_status(client, pid, "ready")


def test_mutating_analysis_routes_need_same_origin(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    for r in (client.post(f"/api/projects/{pid}/analysis", headers=EVIL),
              patch(client, pid, {"op": "reset"}, headers=EVIL),
              client.delete(f"/api/projects/{pid}/analysis/stems", headers=EVIL)):
        assert r.status_code == 403 and r.json() == {"error": "forbidden_origin"}
    assert client.get(f"/api/projects/{pid}/analysis", headers={"Host": "evil.example"}).status_code == 400
    ok = {"Origin": "http://127.0.0.1:8765"}
    assert patch(client, pid, {"op": "reset"}, headers=ok).status_code == 200


def test_analysis_runs_beside_sync_without_blocking_it(client, media, fake):
    """Two default workers: a long analysis (own lane) never holds up import -> proxy -> sync -> place."""
    master, clip = media
    fake.gate = threading.Event()
    pid = with_master(client, master)
    fake.started.wait(30)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    (rec,) = all_recs(project(client, pid))
    wait_for(lambda: project(client, pid)["sync"].get(rec["id"], {}).get("status") not in (None, "pending"), "sync")
    kinds = lambda: {j["kind"]: j["status"] for j in client.get(f"/api/projects/{pid}/jobs").json()}  # noqa: E731
    wait_for(lambda: kinds().get("place") == "done", "place")
    assert kinds()["analyze"] == "running"
    # and a second project's analysis queues behind it rather than taking a sync worker
    pid2 = with_master(client, master, "Gig 2")
    assert analyze_jobs(client, pid2)[0]["status"] == "queued"
    fake.gate.set()
    wait_status(client, pid, "ready")
    wait_status(client, pid2, "ready")


def test_transient_read_error_is_a_retryable_load_error_never_cached(client, media, fake, monkeypatch):
    from boothsync.api import services as services_mod

    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    real = services_mod.load_analysis
    fail = {"on": True}

    def flaky(project_dir):
        if fail["on"]:
            raise OSError(5, "Input/output error")
        return real(project_dir)

    monkeypatch.setattr(services_mod, "load_analysis", flaky)
    client.app.state.services._analysis_cache.clear()
    r = client.get(f"/api/projects/{pid}/analysis")
    assert r.status_code == 503
    assert r.json()["error"] == "analysis_load_failed"
    assert "unreadable_analysis" not in r.text
    assert patch(client, pid, {"op": "add_drop", "t": bar_t(97)}).status_code == 503
    assert len(analyze_jobs(client, pid)) == 1 and fake.calls == 1  # never re-analysed over it
    fail["on"] = False
    assert analysis(client, pid)["status"] == "ready"  # the next read works: nothing was cached


# ------------------------------------------------------------------ fix round 1

def test_read_racing_a_finishing_job_queues_nothing(client, media, fake, monkeypatch):
    """GET read analysis.json just before the job saved it: it must not queue a second run."""
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    svc = client.app.state.services
    real, calls = svc._read_analysis, []

    def stale_first_read(project_id):  # the read that lost the race: the job had not saved yet
        calls.append(1)
        return (None, False) if len(calls) == 1 else real(project_id)

    monkeypatch.setattr(svc, "_read_analysis", stale_first_read)
    analysis(client, pid)
    assert calls and len(analyze_jobs(client, pid)) == 1 and fake.calls == 1
    assert analysis(client, pid)["status"] == "ready"


def test_unreadable_analysis_reports_failed_without_requeueing(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    (client.app.state.store.project_dir(pid) / "analysis" / "analysis.json").write_text("{broken")
    for _ in range(3):
        a = analysis(client, pid)
        assert a["status"] == "failed" and a["code"] == "unreadable_analysis"
    assert len(analyze_jobs(client, pid)) == 1 and fake.calls == 1
    assert client.post(f"/api/projects/{pid}/analysis").status_code == 200  # an explicit re-run repairs it
    wait_status(client, pid, "ready")


def test_version_bump_shows_previous_analysis_as_stale(client, media, fake, monkeypatch):
    from boothsync.analysis import store

    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    fake.gate = threading.Event()
    monkeypatch.setattr(store, "ANALYSIS_VERSION", "next")
    a = analysis(client, pid)
    assert a["status"] == "stale" and "grid" in a
    assert len(analyze_jobs(client, pid)) == 2  # the bump is a new stamp: re-run queued
    fake.gate.set()
    a = wait_status(client, pid, "ready")
    assert a["stamp"]["analysis_version"] == "next"


def test_master_path_change_clears_overrides_same_path_keeps_them(client, media, fake, tmp_path):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    assert patch(client, pid, {"op": "add_drop", "t": bar_t(97)}).status_code == 200
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(master)}).status_code == 200
    assert client.app.state.store.load(pid).analysis_overrides.drops_added  # same path: kept
    new_master = shutil.copy(master, tmp_path / "other_set.wav")
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(new_master)}).status_code == 200
    assert client.app.state.store.load(pid).analysis_overrides.drops_added == []  # another set: cleared


def test_master_path_change_stashes_overrides_and_switching_back_restores_them(client, media, fake, tmp_path):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    assert patch(client, pid, {"op": "add_drop", "t": bar_t(97)}).status_code == 200
    old_key = client.app.state.store.load(pid).master_audio.path
    other = shutil.copy(master, tmp_path / "other_set.wav")
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(other)}).status_code == 200
    p = client.app.state.store.load(pid)
    other_key = p.master_audio.path
    assert p.analysis_overrides.drops_added == []
    assert p.analysis_overrides_by_master[old_key].drops_added  # kept with the old master
    # Edits on the other set are kept with it in turn.
    wait_status(client, pid, "ready")
    assert patch(client, pid, {"op": "add_drop", "t": bar_t(101)}).status_code == 200
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(master)}).status_code == 200
    p = client.app.state.store.load(pid)
    assert [d.t for d in p.analysis_overrides.drops_added] == pytest.approx([bar_t(97)], abs=0.5)
    assert old_key not in p.analysis_overrides_by_master  # restored, not duplicated
    assert p.analysis_overrides_by_master[other_key].drops_added
    assert client.get(f"/api/projects/{pid}").json()["analysis_overrides"]["drops_added"]


def test_empty_overrides_are_not_stashed(client, media, fake, tmp_path):
    master, _ = media
    pid = with_master(client, master)
    other = shutil.copy(master, tmp_path / "other_set.wav")
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(other)}).status_code == 200
    assert client.app.state.store.load(pid).analysis_overrides_by_master == {}


def test_old_project_json_without_stash_loads(tmp_path):
    from boothsync.project.models import Project

    p = Project.model_validate({"id": "x", "name": "n", "created_at": "2026-01-01T00:00:00Z"})
    assert p.analysis_overrides_by_master == {}


def test_analysis_running_sees_any_live_analyze_job(client, media, fake, monkeypatch):
    from boothsync.jobs.queue import Job

    pid = new_project(client)
    svc = client.app.state.services
    jobs = [Job(id="a", kind="analyze", project_id=pid, status="running"),
            Job(id="b", kind="analyze", project_id=pid, status="done")]
    monkeypatch.setattr(svc.jobs, "list", lambda project_id: list(jobs))
    assert svc.analysis_running(pid)


def test_retrying_an_old_analyze_job_while_one_runs_is_409(client, media, fake):
    master, _ = media
    fake.error = RuntimeError("boom")
    pid = with_master(client, master)
    wait_status(client, pid, "failed")
    (old,) = analyze_jobs(client, pid)
    fake.error = None
    fake.gate = threading.Event()
    fake.started.clear()
    assert client.post(f"/api/projects/{pid}/analysis").status_code == 200
    fake.started.wait(30)
    r = client.post(f"/api/jobs/{old['id']}/retry")
    assert r.status_code == 409 and r.json()["error"] == "analysis_running"
    fake.gate.set()
    wait_status(client, pid, "ready")


def test_patch_caps_ops_and_rejects_nan(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    r = patch(client, pid, *[{"op": "reset"}] * 101)
    assert r.status_code == 400 and r.json()["error"] == "invalid_op"
    r = client.patch(f"/api/projects/{pid}/analysis/overrides", content='{"ops":[{"op":"add_drop","t":NaN}]}',
                     headers={"content-type": "application/json"})
    assert r.status_code == 400 and r.json()["error"] == "invalid_op"
    r = patch(client, pid, {"op": "add_drop", "t": -5})
    assert r.status_code == 400 and "outside the master" in r.json()["detail"]


def test_stored_analysis_is_cached_until_the_file_changes(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    svc = client.app.state.services
    a = svc.stored_analysis(pid)
    assert svc.stored_analysis(pid) is a
    path = client.app.state.store.project_dir(pid) / "analysis" / "analysis.json"
    from boothsync.analysis.store import save_analysis

    save_analysis(path.parent.parent, a.model_copy(update={"duration_s": a.duration_s + 1}))
    b = svc.stored_analysis(pid)
    assert b is not a and b.duration_s == a.duration_s + 1


# ------------------------------------------------------------------ Task 9

def test_views_with_data_say_whether_they_are_current(client, media, fake):
    master, _ = media
    fake.error = RuntimeError("boom")
    pid = with_master(client, master)
    a = wait_status(client, pid, "failed")
    assert "current" not in a  # no data, no flag
    fake.error = None
    assert client.post(f"/api/projects/{pid}/analysis").status_code == 200
    a = wait_status(client, pid, "ready")
    assert a["current"] is True
    # a re-run of the same master that fails: the map is still the current one
    fake.error = RuntimeError("boom again")
    assert client.post(f"/api/projects/{pid}/analysis").status_code == 200
    a = wait_status(client, pid, "failed")
    assert a["current"] is True and "grid" in a
    assert patch(client, pid, {"op": "add_drop", "t": bar_t(97)}).status_code == 200  # still editable
    # the master edited in place: the previous map is shown, not current
    fake.gate = threading.Event()
    st = os.stat(master)
    os.utime(master, ns=(st.st_atime_ns, st.st_mtime_ns + 10**9))
    a = analysis(client, pid)
    assert a["status"] == "stale" and a["current"] is False
    fake.error = None
    fake.gate.set()


def test_patch_restore_and_confirm_ops(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    a = wait_status(client, pid, "ready")
    before = a["overrides"]
    r = patch(client, pid, {"op": "add_drop", "t": bar_t(97)}, {"op": "confirm_bars", "start": bar_t(60), "end": bar_t(64)},
              {"op": "promote_drop", "t": bar_t(81)}, {"op": "confirm_drop", "t": bar_t(81)})
    assert r.status_code == 200, r.text
    a = r.json()
    assert a["grid"]["contested"] == [] and a["current"] is True
    d81 = next(d for d in a["drops"] if d["t"] == bar_t(81))
    assert d81["timed"] and d81["confirmed"]
    snap = a["overrides"]  # GET shape, with `orphaned` flags
    assert [e["orphaned"] for e in snap["bars_confirmed"]] == [False]
    # undo: restore the earlier snapshot; redo: restore the later one
    r = patch(client, pid, {"op": "restore", "overrides": before})
    assert r.status_code == 200 and all(v == [] for v in r.json()["overrides"].values())
    r = patch(client, pid, {"op": "restore", "overrides": snap})
    assert r.status_code == 200 and r.json()["grid"]["contested"] == []
    assert client.app.state.store.load(pid).analysis_overrides.drops_confirmed
    r = patch(client, pid, {"op": "restore", "overrides": {"drops_added": [{"t": -4}]}})
    assert r.status_code == 400 and r.json()["error"] == "invalid_op" and "outside the master" in r.json()["detail"]
    r = patch(client, pid, {"op": "restore", "overrides": {"nonsense": []}})
    assert r.status_code == 400 and r.json()["index"] == 0
    assert client.app.state.store.load(pid).analysis_overrides.drops_confirmed  # all or nothing


def test_patch_dismiss_possible_and_undo(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    a = wait_status(client, pid, "ready")
    assert a["missed"] == [] and all(d["dismissed"] is False for d in a["drops"])
    before = a["overrides"]
    assert before["drops_dismissed"] == []
    r = patch(client, pid, {"op": "dismiss_possible", "t": bar_t(81)})
    assert r.status_code == 200, r.text
    d81 = next(d for d in r.json()["drops"] if d["t"] == bar_t(81))
    assert d81["dismissed"] is True and d81["visible"] is False
    assert client.app.state.store.load(pid).analysis_overrides.drops_dismissed
    r = patch(client, pid, {"op": "restore", "overrides": before})
    assert r.status_code == 200
    assert next(d for d in r.json()["drops"] if d["t"] == bar_t(81))["dismissed"] is False
    r = patch(client, pid, {"op": "dismiss_possible", "t": bar_t(33)})
    assert r.status_code == 400 and r.json()["error"] == "invalid_op"


def test_a_song_map_edit_builds_the_sections_once_in_the_service(client, media, fake, monkeypatch):
    # one op used to work the effective analysis out four times here (before, after, the result,
    # the view the route returns) on top of the op's own: now once, the rest are reused (audit N7)
    from boothsync.api import services as services_mod

    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    calls = []
    real = services_mod.effective_analysis

    def counted(stored, ov, tracklist=None, **kw):
        calls.append(1)
        return real(stored, ov, tracklist, **kw)

    monkeypatch.setattr(services_mod, "effective_analysis", counted)
    assert analysis(client, pid)["status"] == "ready"
    assert len(calls) <= 1  # the read (nothing if the wait above already built it)
    calls.clear()
    r = patch(client, pid, {"op": "move_drop", "t": bar_t(33), "to": bar_t(36)})
    assert r.status_code == 200, r.text
    assert len(calls) == 1  # the analysis after the op; before it and the returned view are reused
    assert bar_t(36) in [d["t"] for d in r.json()["drops"] if d["visible"]]
    calls.clear()
    again = analysis(client, pid)
    assert calls == [] and again["drops"] == r.json()["drops"]
    # a different edit is never served the kept one
    r2 = patch(client, pid, {"op": "rename_song", "t": 5.0, "name": "Opener"})
    assert r2.json()["songs"][0]["name"] == "Opener" and analysis(client, pid)["songs"][0]["name"] == "Opener"


def test_an_analysis_that_failed_isnt_waited_for(client, media, fake):  # noqa: F811
    svc = client.app.state.services
    pid = with_master(client, media[0])
    project = svc.load(pid)
    now = Job(id="j", kind="analyze", project_id=pid, target="master")
    said = {}
    for status in ("running", "failed"):
        svc.jobs.list = lambda _pid, status=status: [now.model_copy(update={"status": status})]
        said[status] = svc.no_analysis(project).body["detail"]
    assert said == {"running": "Wait for the music analysis to finish, then try again.",
                    "failed": "The music analysis failed. Run it again, then try again."}
