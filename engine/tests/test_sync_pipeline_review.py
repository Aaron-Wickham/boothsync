from __future__ import annotations

import threading

from boothsync.api import services as services_mod
from boothsync.api.services import Services
from boothsync.jobs.queue import JobQueue
from boothsync.project.models import Camera, SyncResult, SyncWindow
from boothsync.project.store import ProjectStore
from boothsync.project.sync_state import master_stamp

from test_sync_service import _media, _rec


def _res(offset: float, conf: float = 0.9) -> SyncResult:
    wins = [SyncWindow(rec_t=4.0 + 30 * i, offset_s=offset, score=0.9, inlier=True) for i in range(6)]
    return SyncResult(offset_s=offset, drift_ppm=0.0, confidence=conf, status="ok", windows=wins)


def test_review_writeback_does_not_invalidate_inflight_sync(tmp_path, monkeypatch):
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
            _rec([_media("B.mp4", dur=82.0)], rid="r2"),
        ])]
        stamp = master_stamp(p.master_audio)
        p.sync = {"r1": _res(1000.0).model_copy(update=stamp), "r2": _res(50.0, 0.7).model_copy(update=stamp)}
        store.save(p)

        release = threading.Event()

        def fake(project, rec, master_path, progress):
            if rec.id == "r2":
                release.wait(30)
                return _res(200.0, 0.7)  # fresh result, clear of r1
            return _res(0.0)  # fresh result for r1: now overlaps r2's old placement

        monkeypatch.setattr(services_mod, "sync_recording", fake)
        j1 = svc.submit_sync(p.id, "r1")
        j2 = svc.submit_sync(p.id, "r2")
        assert jobs.wait(j1.id, 30)
        mid = store.load(p.id).sync
        assert mid["r2"].status == "needs_review"  # review flipped it while job 2 was in flight
        release.set()
        assert jobs.wait(j2.id, 30)
        final = store.load(p.id).sync
        assert final["r2"].offset_s == 200.0  # job 2's fresh result was stored, not discarded
        assert final["r2"].status == "ok" and final["r1"].status == "ok"
    finally:
        jobs.shutdown()


def test_a_new_sync_replaces_the_one_waiting_for_the_same_recording(tmp_path, monkeypatch):
    """A take's tracks turned on and off queued one full sync each, all run one after the other."""
    master = tmp_path / "master.wav"
    master.write_bytes(b"x")
    store = ProjectStore(tmp_path / "projects")
    jobs = JobQueue(max_workers=1)
    svc = Services(store, jobs)
    try:
        p = store.create("Gig")
        p.master_audio = _media(str(master))
        p.cameras = [Camera(id="c", label="c", recordings=[_rec([_media("A.mp4", dur=100.0)], rid="r1"), _rec([_media("B.mp4", dur=82.0)], rid="r2")])]
        store.save(p)
        release = threading.Event()
        ran = []

        def fake(project, rec, master_path, progress):
            ran.append(rec.id)
            release.wait(30)
            return _res(5.0)

        monkeypatch.setattr(services_mod, "sync_recording", fake)
        busy = svc.submit_sync(p.id, "r2")
        first = svc.submit_sync(p.id, "r1")
        listen = svc.submit_sync(p.id, "r1", listen_only=True)
        assert jobs.get(first.id).status == "queued"  # one that only listens never replaces one that finds the place
        last = svc.submit_sync(p.id, "r1")
        assert [jobs.get(j.id).status for j in (first, listen)] == ["cancelled", "cancelled"]
        assert jobs.get(busy.id).status != "cancelled"  # another recording's sync is left alone
        release.set()
        assert jobs.wait(last.id, 30) and ran == ["r2", "r1"]
        assert store.load(p.id).sync["r1"].offset_s == 5.0
    finally:
        jobs.shutdown()
