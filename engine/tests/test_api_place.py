"""Import -> proxies -> sync -> per-camera place job, end to end through the API."""

from __future__ import annotations

from conftest import make_video, make_wav, noise_bursts
from boothsync.sync import service

from test_api import TIMEOUT_S, all_recs, client, new_camera, new_project, project, wait_for  # noqa: F401

SR = 48000


def test_import_ends_with_place_job_and_final_statuses(client, tmp_path, monkeypatch):
    # Check points every 8 s (instead of 30) keep the clips, and the test, short.
    monkeypatch.setattr(service, "WINDOW_STEP_S", 8.0)
    audio = noise_bursts(140, SR, seed=21)
    master = make_wav(tmp_path, "master.wav", audio)
    # One camera, three recordings with gaps; its clock is far off but continuous.
    clips = [("A.mp4", 10.0, 50.0, "2026-03-01T22:00:00Z"),
             ("B.mp4", 70.0, 2.5, "2026-03-01T22:01:00Z"),
             ("C.mp4", 80.0, 44.0, "2026-03-01T22:01:10Z")]
    paths = [
        make_video(tmp_path, name, seconds=dur, w=160, h=90, fps="10",
                   audio=audio[int(start * SR): int((start + dur) * SR)], creation_time=ct)
        for name, start, dur, ct in clips
    ]
    pid = new_project(client)
    cam = new_camera(client, pid)
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(master)}).status_code == 200
    r = client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [str(p) for p in paths]})
    assert r.status_code == 200, r.text

    def place_done():
        jobs = client.get(f"/api/projects/{pid}/jobs").json()
        places = [j for j in jobs if j["kind"] == "place"]
        busy = any(j["status"] in ("queued", "running") for j in jobs)
        return not busy and places and places[-1]["status"] == "done" and places

    places = wait_for(place_done, "place job", TIMEOUT_S)
    assert places[-1]["target"] == cam
    p = project(client, pid)
    by_name = {rec["files"][0].rsplit("/", 1)[-1]: p["sync"][rec["id"]] for rec in all_recs(p)}
    for name, start, _, _ in clips:
        res = by_name[name]
        assert res["status"] == "ok", (name, res)
        assert abs(res["offset_s"] + res["nudge_s"] - start) < 0.02, (name, res["offset_s"])
    assert by_name["B.mp4"]["reasons"][0]["code"] == "placed_by_clock"

    # Ruling R3: a user decision re-runs the camera's review at once (no sync job needed).
    c_id = next(rec["id"] for rec in all_recs(p) if rec["files"][0].endswith("C.mp4"))
    r = client.post(f"/api/projects/{pid}/sync/{c_id}/nudge", json={"delta_s": -60.0})
    assert r.status_code == 200
    after = project(client, pid)["sync"]
    assert any(
        any(x["code"] == "overlaps_recording" for x in res["reasons"]) and res["status"] == "needs_review"
        for res in after.values()
    )


def test_place_never_clobbers_a_decision_made_while_it_ran(tmp_path, monkeypatch):
    import threading

    import numpy as np

    from boothsync.api import services as services_mod
    from boothsync.api.services import Services
    from boothsync.jobs.queue import JobQueue
    from boothsync.project.models import Camera
    from boothsync.project.store import ProjectStore
    from boothsync.project.sync_state import master_stamp
    from boothsync.sync.service import apply_nudge
    from test_sync_pipeline_review import _res
    from test_sync_service import _media, _rec

    master = tmp_path / "master.wav"
    master.write_bytes(b"x")
    store = ProjectStore(tmp_path / "projects")
    jobs = JobQueue(max_workers=2)
    svc = Services(store, jobs)
    try:
        p = store.create("Gig")
        p.master_audio = _media(str(master))
        p.cameras = [Camera(id="c", label="c", recordings=[
            _rec([_media("A.mp4", dur=100.0)], rid="r1"),
            _rec([_media("B.mp4", dur=5.0)], rid="r2"),
        ])]
        stamp = master_stamp(p.master_audio)
        p.sync = {"r1": _res(0.0).model_copy(update=stamp), "r2": _res(500.0, 0.5).model_copy(update=stamp)}
        store.save(p)

        reading = threading.Event()
        release = threading.Event()

        def fake_place(project, cam, master_audio, loader, progress):
            reading.set()
            release.wait(30)
            return {
                "r2": project.sync["r2"].model_copy(update={"offset_s": 200.0, "status": "ok"}),
                "r1": project.sync["r1"].model_copy(update={"status": "ok", "reasons": []}),
            }

        monkeypatch.setattr(services_mod, "place_camera", fake_place)
        monkeypatch.setattr(services_mod, "_load_master", lambda path, sr: np.zeros(10, np.float32))
        job = svc.submit_place(p.id, "c")
        assert reading.wait(30)
        svc.mutate(p.id, lambda q: q.sync.__setitem__("r2", apply_nudge(q.sync["r2"], 0.5)))
        release.set()
        assert jobs.wait(job.id, 30)
        final = store.load(p.id).sync
        assert final["r2"].offset_s == 500.0 and final["r2"].nudge_s == 0.5  # user's nudge kept
        assert jobs.get(job.id).status == "done"
    finally:
        jobs.shutdown()


def test_sync_and_place_do_not_wait_for_a_queued_proxy_and_cancelling_it_does_not_deadlock(tmp_path, monkeypatch):
    # Sync no longer hangs off the proxies (it reads the originals' audio): with the proxy still
    # queued behind other work, the recording's sync batch runs and its place job is there. When
    # the batch's sync jobs are already terminal (a camera with no audio returns at once), on_done
    # fires inline and submit_place must not need the proxy submit lock; submit_proxy cancelling
    # the queued proxy (its done-callbacks run inline) must not deadlock either.
    import threading

    import numpy as np

    from boothsync.api import services as services_mod
    from boothsync.api.services import Services
    from boothsync.jobs.queue import JobQueue
    from boothsync.project.models import Camera
    from boothsync.project.store import ProjectStore
    from test_sync_service import _media, _rec

    master = tmp_path / "master.wav"
    master.write_bytes(b"x")
    clip = tmp_path / "A.mp4"
    clip.write_bytes(b"x")
    store = ProjectStore(tmp_path / "projects")
    jobs = JobQueue(max_workers=1)
    svc = Services(store, jobs)
    release = threading.Event()
    try:
        p = store.create("Gig")
        p.master_audio = _media(str(master))
        p.cameras = [Camera(id="c", label="c", recordings=[_rec([_media(str(clip), dur=10.0)], rid="r1")])]
        store.save(p)
        monkeypatch.setattr(services_mod, "make_proxy", lambda rec, d, progress: tmp_path / "x.mp4")
        monkeypatch.setattr(services_mod, "place_camera", lambda *a: {})
        monkeypatch.setattr(services_mod, "_load_master", lambda path, sr: np.zeros(10, np.float32))

        finished = jobs.submit("sync", p.id, "r1", lambda progress: None)
        assert jobs.wait(finished.id, 30)
        monkeypatch.setattr(svc, "submit_sync", lambda pid, rid: finished)  # already terminal

        blocker = jobs.submit("proxy", p.id, None, lambda progress: release.wait(30))
        first = svc.submit_proxy(p.id, "r1")  # queued behind the blocker
        assert svc._sync_missing(p.id, ["r1"]) == [finished]
        assert any(j.kind == "place" and j.target == "c" for j in jobs.list(p.id))  # no proxy needed
        assert jobs.get(first.id).status == "queued"

        t = threading.Thread(target=svc.submit_proxy, args=(p.id, "r1"), daemon=True)
        t.start()
        t.join(30)
        assert not t.is_alive(), "submit_proxy deadlocked on its own submit lock"
        assert jobs.get(first.id).status == "cancelled"
        release.set()
        assert jobs.wait(blocker.id, 30)
    finally:
        release.set()
        jobs.shutdown()


def test_place_writes_nothing_for_a_camera_removed_while_it_ran(tmp_path, monkeypatch):
    import threading

    import numpy as np

    from boothsync.api import services as services_mod
    from boothsync.api.services import Services
    from boothsync.jobs.queue import JobQueue
    from boothsync.project.models import Camera
    from boothsync.project.store import ProjectStore
    from boothsync.project.sync_state import master_stamp
    from test_sync_pipeline_review import _res
    from test_sync_service import _media, _rec

    master = tmp_path / "master.wav"
    master.write_bytes(b"x")
    store = ProjectStore(tmp_path / "projects")
    jobs = JobQueue(max_workers=2)
    svc = Services(store, jobs)
    try:
        p = store.create("Gig")
        p.master_audio = _media(str(master))
        p.cameras = [Camera(id="c", label="c", recordings=[_rec([_media("A.mp4", dur=100.0)], rid="r1")])]
        stamp = master_stamp(p.master_audio)
        p.sync = {}  # never synced: the "unchanged since read" check alone would let a write through
        store.save(p)

        reading = threading.Event()
        release = threading.Event()

        def fake_place(project, cam, master_audio, loader, progress):
            reading.set()
            release.wait(30)
            return {"r1": _res(42.0).model_copy(update=stamp)}

        monkeypatch.setattr(services_mod, "place_camera", fake_place)
        monkeypatch.setattr(services_mod, "_load_master", lambda path, sr: np.zeros(10, np.float32))
        job = svc.submit_place(p.id, "c")
        assert reading.wait(30)
        svc.take_out(p.id, row_id="c")  # the running job is past its last progress check
        release.set()
        jobs.wait(job.id, 30)
        final = store.load(p.id)
        assert final.cameras == []
        assert "r1" not in final.sync  # no orphan result written back
    finally:
        jobs.shutdown()
