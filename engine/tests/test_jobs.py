import asyncio
import time
import threading

import pytest
from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from boothsync.app import create_app
from boothsync.jobs.queue import JobCancelled, JobQueue


@pytest.fixture
def queue():
    q = JobQueue(max_workers=1)
    yield q
    q.shutdown()


def _wait(q: JobQueue, job_id: str, timeout: float = 30.0):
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
    first = queue.submit("proxy", "p1", None, lambda p: gate.wait(30))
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
        proceed.wait(30)
        progress(0.9, "late")  # must raise JobCancelled
        return "never"

    job = queue.submit("proxy", "p1", None, fn)
    assert started.wait(30)
    queue.cancel(job.id)
    proceed.set()
    done = _wait(queue, job.id)
    assert done.status == "cancelled"
    assert done.error is None


def test_a_job_told_to_stop_no_longer_counts_as_working(queue):
    """Until its next progress call it still runs, but what it would have made must be asked for again."""
    started, proceed = threading.Event(), threading.Event()

    def fn(progress):
        started.set()
        proceed.wait(30)
        progress(0.9)

    job = queue.submit("video", "p1", "r1", fn)
    assert started.wait(30)
    assert queue.working_on("p1", "video", "r1") and not queue.working_on("p1", "video", "r2") and not queue.working_on("p2", "video", "r1")
    queue.cancel(job.id)
    assert queue.get(job.id).status == "running" and not queue.working_on("p1", "video", "r1")
    proceed.set()
    _wait(queue, job.id)


def test_progress_is_throttled(queue):
    def fn(progress):
        for i in range(1000):
            progress(i / 1000, "x")

    began = time.monotonic()
    job = queue.submit("proxy", "p1", None, fn)
    _wait(queue, job.id)
    took = time.monotonic() - began
    assert len(_job_events(queue, job.id)) < 20 + 10 * took  # ~10/s cap, plus transitions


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
    app = create_app(data_dir=tmp_path, allowed_hosts=TEST_HOSTS)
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


def test_on_done_runs_after_terminal_state_outside_lock(queue):
    seen = []

    def cb(job):
        # the lock is not held: re-entering the queue from another thread must not block
        t = threading.Thread(target=lambda: seen.append(queue.get(job.id).status))
        t.start()
        t.join(30)
        follow = queue.submit("probe", "p1", None, lambda progress: None)
        seen.append(follow.kind)

    job = queue.submit("proxy", "p1", None, lambda progress: None)
    queue.on_done(job.id, cb)
    assert queue.wait(job.id, 30)
    deadline = threading.Event()
    for _ in range(600):
        if len(seen) == 2:
            break
        deadline.wait(0.05)
    assert seen == ["done", "probe"]


def test_on_done_immediate_when_already_terminal_and_for_failed_and_cancelled(queue):
    ok = queue.submit("proxy", "p1", None, lambda progress: None)
    assert queue.wait(ok.id, 30)
    got = []
    queue.on_done(ok.id, lambda j: got.append(j.status))
    assert got == ["done"]

    def boom(progress):
        raise RuntimeError("x")

    gate = threading.Event()
    blocker = queue.submit("proxy", "p1", None, lambda progress: gate.wait(30))
    failing = queue.submit("proxy", "p1", None, boom)
    queued = queue.submit("proxy", "p1", None, lambda progress: None)
    for j in (failing, queued):
        queue.on_done(j.id, lambda job: got.append(job.status))
    queue.cancel(queued.id)  # still queued behind the blocker
    assert got[-1] == "cancelled"
    gate.set()
    assert queue.wait(failing.id, 30) and queue.wait(blocker.id, 30)
    for _ in range(600):
        if "failed" in got:
            break
        threading.Event().wait(0.05)
    assert "failed" in got


def test_event_log_is_a_ring_buffer_with_absolute_indices(queue, monkeypatch):
    import boothsync.jobs.queue as qmod

    monkeypatch.setattr(qmod, "MAX_EVENTS", 10)
    for _ in range(30):
        queue.publish_project_changed("p1")
    assert queue.event_count() == 30
    assert len(queue.events_since(0)) == 10  # older than retained: everything retained
    assert len(queue.events_since(25)) == 5  # absolute index still addresses the tail
    assert queue.events_since(30) == []


def test_analysis_lane_runs_beside_the_workers_one_at_a_time(queue):
    gate, started = threading.Event(), threading.Event()

    def hold(progress):
        started.set()
        gate.wait(30)

    a1 = queue.submit("analyze", "p", "master", hold, lane="analysis")
    a2 = queue.submit("analyze", "p2", "master", hold, lane="analysis")
    # both default workers stay free for other work while an analysis holds its lane
    assert started.wait(30)
    quick = [queue.submit("sync", "p", f"r{i}", lambda progress: None) for i in range(4)]
    for j in quick:
        assert queue.wait(j.id, 30) and queue.get(j.id).status == "done"
    assert queue.get(a1.id).status == "running" and queue.get(a2.id).status == "queued"  # one at a time
    gate.set()
    assert queue.wait(a1.id, 30) and queue.wait(a2.id, 30)
    with pytest.raises(KeyError):
        queue.submit("analyze", "p", None, hold, lane="nope")
    assert [j.id for j in queue.list("p")] == [a1.id] + [j.id for j in quick]  # a refused submit leaves no job


def test_a_job_submitted_while_shutting_down_is_cancelled_not_raised():
    """A proxy finishing during shutdown queues its sync from a done callback: that must not raise."""
    import threading

    from boothsync.jobs.queue import JobQueue

    q = JobQueue(max_workers=1)
    started, release = threading.Event(), threading.Event()
    follow_up: list = []

    def body(progress):
        started.set()
        release.wait(30)

    first = q.submit("proxy", "p1", "r1", body)
    # when the first job ends (cancelled by shutdown), queue a follow-up like _after_proxies does
    q.on_done(first.id, lambda _j: follow_up.append(q.submit("sync", "p1", "r1", lambda p: None)))
    assert started.wait(30)
    t = threading.Thread(target=q.shutdown)
    t.start()
    release.set()
    t.join(30)
    assert not t.is_alive()
    assert len(follow_up) == 1
    late = q.get(follow_up[0].id)
    assert late.status == "cancelled"
    assert late.message == "BoothSync is closing"


def test_submit_after_shutdown_returns_a_cancelled_job():
    from boothsync.jobs.queue import JobQueue

    q = JobQueue(max_workers=1)
    q.shutdown()
    job = q.submit("sync", "p1", "r1", lambda p: None)
    assert job.status == "cancelled"
    seen: list = []
    q.on_done(job.id, seen.append)
    assert [j.status for j in seen] == ["cancelled"]


def test_cancel_check_raises_once_cancelled_without_reporting_progress(queue):
    import threading

    from boothsync.jobs.queue import JobCancelled, cancel_check

    started, go = threading.Event(), threading.Event()
    seen = []

    def body(progress):
        check = cancel_check(progress)
        check()  # not cancelled: nothing
        started.set()
        go.wait(30)
        try:
            check()
        except JobCancelled:
            seen.append("cancelled")
            raise

    job = queue.submit("sync", "p1", "r1", body)
    assert started.wait(30)
    queue.cancel(job.id)
    go.set()
    assert queue.wait(job.id, 30)
    assert seen == ["cancelled"] and queue.get(job.id).status == "cancelled"
    assert queue.get(job.id).progress == 0.0  # a check is not a progress report
    cancel_check(lambda f, m: None)()  # a plain function: a no-op


def test_import_and_sync_lanes_run_while_the_default_lane_is_full(queue):
    import threading

    gate = threading.Event()
    blockers = [queue.submit("proxy", "p1", None, lambda p: gate.wait(30)) for _ in range(3)]
    try:
        imp = queue.submit("import", "p1", "cam", lambda p: None, lane="import")
        syn = queue.submit("sync", "p1", "r1", lambda p: None, lane="sync")
        assert queue.wait(imp.id, 30) and queue.wait(syn.id, 30)
        assert queue.any_live(("proxy",)) and not queue.any_live(("sync", "import"))
    finally:
        gate.set()
    for b in blockers:
        assert queue.wait(b.id, 30)
    assert not queue.any_live(("proxy",))


def test_settled_waits_for_a_done_jobs_callbacks_and_what_they_queue():
    """A job reads done a moment before its done callbacks queue the next one (a proxy's footage check):
    `settled` is False through that gap, so a test (or a caller) waiting for quiet doesn't read it early."""
    import threading

    from boothsync.jobs.queue import JobQueue

    q = JobQueue()
    in_cb, release, go = threading.Event(), threading.Event(), threading.Event()
    follow: list = []
    try:
        first = q.submit("proxy", "p", "r", lambda progress: go.wait(30))

        def cb(job):
            in_cb.set()
            release.wait(30)
            follow.append(q.submit("video", "p", "r", lambda progress: None))

        q.on_done(first.id, cb)
        go.set()
        assert in_cb.wait(30)
        assert q.get(first.id).status == "done" and not q.settled("p") and not q.settled("p", ("proxy",))
        assert q.settled("other")
        release.set()
        q.wait(first.id, 30)
        deadline = time.monotonic() + 30
        while not q.settled("p") and time.monotonic() < deadline:
            time.sleep(0.01)
        assert q.settled("p") and q.get(follow[0].id).status == "done"
    finally:
        go.set()
        release.set()
        q.shutdown()


def _failed_with(queue, exc: Exception):
    def fn(_progress):
        raise exc

    return _wait(queue, queue.submit("proxy", "p1", None, fn).id)


def test_a_failure_carries_a_code_the_screens_have_words_for(queue):
    import errno

    from boothsync.api.services import ApiError
    from boothsync.export.render import RenderFailed
    from boothsync.jobs.failure import JobError, SaidError
    from boothsync.media.ffmpeg import FFmpegError

    for exc, code in [
        (OSError(errno.ENOSPC, "No space left on device"), "disk_full"),
        (FFmpegError("av_interleaved_write_frame(): No space left on device"), "disk_full"),
        (FileNotFoundError(errno.ENOENT, "No such file or directory", "/Volumes/T7/x.MP4"), "file_missing"),
        (FFmpegError("/Volumes/T7/x.MP4: No such file or directory"), "file_missing"),
        (FileNotFoundError(errno.ENOENT, "No such file or directory", "ffmpeg"), "no_ffmpeg"),
        (PermissionError(errno.EACCES, "Permission denied"), "no_access"),
        (FFmpegError("[mov,mp4] moov atom not found\nx.MP4: Invalid data found when processing input"), "cut_short"),
        (FFmpegError("Invalid data found when processing input"), "unreadable"),
        (RenderFailed("Conversion failed!"), "ffmpeg_failed"),
        (MemoryError(), "no_memory"),
        (JobError("no_music", "no master audio set"), "no_music"),
        (SaidError("The music is too short."), "said"),
        (ApiError(404, {"error": "project_offline"}), "file_missing"),
        (ValueError("boom"), None),
    ]:
        job = _failed_with(queue, exc)
        assert (job.status, job.error_code) == ("failed", code), exc
    said = _failed_with(queue, ApiError(409, {"error": "edit_stale", "detail": "The cuts are out of date."}))
    assert said.error_code == "said" and said.error == "ApiError: The cuts are out of date."


def test_a_full_disk_behind_another_error_is_still_a_full_disk(queue):
    import errno

    def fn(_progress):
        try:
            raise OSError(errno.ENOSPC, "No space left on device")
        except OSError as exc:
            raise RuntimeError("could not save") from exc

    assert _wait(queue, queue.submit("proxy", "p1", None, fn).id).error_code == "disk_full"


def test_a_job_says_whether_it_can_be_retried_and_a_closing_app_says_so(queue):
    assert _wait(queue, queue.submit("proxy", "p1", None, lambda p: None, retryable=True).id).retryable
    assert not _wait(queue, queue.submit("import", "p1", None, lambda p: None).id).retryable
    queue.shutdown()
    late = queue.submit("proxy", "p1", None, lambda p: None)
    assert (late.status, late.error_code) == ("cancelled", "closing")


def test_a_job_says_when_it_was_asked_for_began_and_ended_and_how_much_it_goes_through(queue):
    """What the app works out the time left from."""
    gate = threading.Event()
    first = queue.submit("proxy", "p1", "a", lambda progress: gate.wait(30), work_s=2700.0)
    waiting = queue.submit("proxy", "p1", "b", lambda progress: None)
    assert waiting.created_at is not None and queue.get(waiting.id).started_at is None  # one worker: it waits
    gate.set()
    done, after = _wait(queue, first.id), _wait(queue, waiting.id)
    assert done.work_s == 2700.0 and after.work_s is None
    assert done.created_at <= done.started_at <= done.ended_at <= after.started_at <= after.ended_at


def test_a_job_says_what_it_starts_next(queue):
    assert queue.submit("proxy", "p1", "a", lambda progress: None, then=["video", "people"]).then == ["video", "people"]
    assert queue.submit("sync", "p1", "a", lambda progress: None).then == []


def test_a_job_says_how_heavy_its_footage_is(queue):
    assert queue.submit("proxy", "p1", "a", lambda progress: None, weight=1.9).weight == 1.9
    assert queue.submit("sync", "p1", "a", lambda progress: None).weight == 1.0
