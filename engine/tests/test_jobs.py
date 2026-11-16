import asyncio
import threading

import pytest
from fastapi.testclient import TestClient

from setcut.app import create_app
from setcut.jobs.queue import JobCancelled, JobQueue


@pytest.fixture
def queue():
    q = JobQueue(max_workers=1)
    yield q
    q.shutdown()


def _wait(q: JobQueue, job_id: str, timeout: float = 5.0):
    assert q.wait(job_id, timeout), "job did not finish in time"
    return q.get(job_id)


def _job_events(q: JobQueue, job_id: str):
    return [e["job"] for e in q.events_since(0) if e["type"] == "job" and e["job"].id == job_id]


def test_job_runs_and_reports_progress(queue):
    def fn(progress):
        progress(0.5, "halfway")
        return "ok"

    job = queue.submit("proxy", "p1", "camA", fn)
    assert job.status in ("queued", "running")
    done = _wait(queue, job.id)
    assert done.status == "done"
    assert done.progress == 1.0
    events = _job_events(queue, job.id)
    assert any(e.progress == 0.5 and e.message == "halfway" for e in events)
    assert events[-1].status == "done"
    assert [e.status for e in events if e.status != "running"][-1] == "done"
    assert queue.list("p1")[0].id == job.id
    assert queue.list("other") == []


def test_job_failure_captured(queue):
    def fn(progress):
        raise ValueError("boom")

    job = queue.submit("sync", "p1", None, fn)
    done = _wait(queue, job.id)
    assert done.status == "failed"
    assert "boom" in done.error


def test_cancel_queued_job(queue):
    gate = threading.Event()
    ran = []
    first = queue.submit("proxy", "p1", None, lambda p: gate.wait(5))
    second = queue.submit("proxy", "p1", None, lambda p: ran.append(1))
    queue.cancel(second.id)
    assert queue.get(second.id).status == "cancelled"
    gate.set()
    _wait(queue, first.id)
    queue.shutdown()
    assert ran == []
    assert queue.get(second.id).status == "cancelled"


def test_cancel_running_job(queue):
    started = threading.Event()
    proceed = threading.Event()

    def fn(progress):
        started.set()
        proceed.wait(5)
        progress(0.9, "late")  # must raise JobCancelled
        return "never"

    job = queue.submit("proxy", "p1", None, fn)
    assert started.wait(5)
    queue.cancel(job.id)
    proceed.set()
    done = _wait(queue, job.id)
    assert done.status == "cancelled"
    assert done.error is None


def test_progress_is_throttled(queue):
    def fn(progress):
        for i in range(1000):
            progress(i / 1000, "x")

    job = queue.submit("proxy", "p1", None, fn)
    _wait(queue, job.id)
    assert len(_job_events(queue, job.id)) < 60  # ~10/s cap, plus transitions


def test_project_changed_event(queue):
    queue.publish_project_changed("p9")
    assert {"type": "project_changed", "project_id": "p9"} in queue.events_since(0)


def test_subscribe_receives_events_and_unregisters():
    q = JobQueue(max_workers=1)

    async def main():
        sub = q.subscribe()
        job = q.submit("proxy", "p1", None, lambda p: p(0.5, "m"))
        seen = []
        async for ev in sub:
            seen.append(ev)
            if ev["type"] == "job" and ev["job"].status == "done":
                break
        await sub.aclose()
        assert q.subscriber_count() == 0
        return job, seen

    try:
        job, seen = asyncio.run(main())
    finally:
        q.shutdown()
    assert any(e["type"] == "job" and e["job"].progress == 0.5 for e in seen)


def test_ws_receives_job_events(tmp_path):
    app = create_app(data_dir=tmp_path)
    with TestClient(app) as client:
        with client.websocket_connect("/ws") as ws:
            app.state.jobs.submit("proxy", "p1", "camA", lambda p: p(0.5, "half"))
            statuses = []
            while True:
                msg = ws.receive_json()
                assert msg["type"] == "job"
                statuses.append(msg["job"]["status"])
                if msg["job"]["status"] == "done":
                    break
            assert "running" in statuses
            ws_job = msg["job"]
            assert ws_job["project_id"] == "p1" and ws_job["kind"] == "proxy"
            app.state.jobs.publish_project_changed("p1")
            assert ws.receive_json() == {"type": "project_changed", "project_id": "p1"}


def test_job_cancelled_is_exception():
    assert issubclass(JobCancelled, Exception)
