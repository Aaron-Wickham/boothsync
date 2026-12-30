"""The line of videos to save (boothsync.api.export_queue): its order, what an item is a copy of, a restart, names, room and failures."""
from __future__ import annotations

import json
import shutil
import threading
import time
from pathlib import Path

import pytest

from boothsync.api import export as export_api, export_features, export_queue
from boothsync.api.export_queue import ExportQueue
from boothsync.export import video
from boothsync.export.render import RenderCancelled, RenderResult, work_places
from boothsync.jobs.failure import JobError

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import clock, rig, url  # noqa: F401
from test_api_export_crowd_stem import live  # noqa: F401


class Renders:
    """Stands in for the renderer: each save waits until it is let go, and says what it was asked to draw."""

    def __init__(self):
        self.began: list[tuple[str, object, object]] = []
        self.go = threading.Semaphore(0)
        self.fail: Exception | None = None
        self.notes: list[str] = []

    def __call__(self, seq, dest, looks, spec=None, *, cancel=None, progress=None, tag="", **_kw):
        self.began.append((dest.name, seq, spec))
        while not self.go.acquire(timeout=0.02):
            if cancel is not None and cancel():
                raise RenderCancelled()
        if self.fail is not None:
            exc, self.fail = self.fail, None
            raise exc
        dest.write_bytes(b"video")
        return RenderResult(path=dest, encoder="libx264", seconds=1.0, frames=seq.duration, notes=list(self.notes))


@pytest.fixture
def renders(monkeypatch):
    r = Renders()
    monkeypatch.setattr(export_features, "render_mp4", r)
    monkeypatch.setattr(video, "able", lambda codec, w, h, fps: True)
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    monkeypatch.setattr(export_queue.ExportQueue, "_stay_awake", lambda self: None)
    yield r
    r.go.release(50)


@pytest.fixture
def pid(client, rig):
    gen(client, rig[0])
    return rig[0]


def save(client, pid, **more):
    return client.post(url(pid, "/render"), json={"full_set": True, **more})


def line(client):
    return client.get("/api/exports").json()


def until(ok, timeout=60.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        got = ok()
        if got:
            return got
        time.sleep(0.02)
    raise AssertionError("it never came")


def names(client, *status):
    return [i["file"] for i in line(client)["items"] if not status or i["status"] in status]


def called(client, pid, name):
    r = client.patch(url(pid, "/settings"), json={"file_name": name})
    assert r.status_code == 200, r.text


def test_one_at_a_time_and_a_save_goes_ahead_of_what_was_added(client, pid, renders):
    for name, later in (("a", True), ("b", True), ("c", False), ("d", False)):
        called(client, pid, name)
        assert save(client, pid, later=later).status_code == 200
    until(lambda: len(renders.began) == 1)
    assert names(client) == ["a.mp4", "c.mp4", "d.mp4", "b.mp4"]
    assert [i["status"] for i in line(client)["items"]] == ["running", "waiting", "waiting", "waiting"]
    renders.go.release(4)
    until(lambda: len(names(client, "done")) == 4)
    assert [n for n, *_ in renders.began] == ["a.mp4", "c.mp4", "d.mp4", "b.mp4"]
    # each is noted in the project it came from, the last one last
    assert Path(client.get(url(pid)).json()["last_video"]["path"]).name == "b.mp4"


def test_an_item_is_the_project_as_it_was_added(client, pid, renders):
    save(client, pid)
    until(lambda: renders.began)
    called(client, pid, "later")
    before = client.get(url(pid, "/video"), params={"for": "set"}).json()["made"]
    lead = client.get(url(pid)).json()["effective"]["lead_s"]
    assert save(client, pid, later=True).status_code == 200
    client.patch(url(pid, "/settings"), json={"lead_s": lead + 5})
    r = client.put(url(pid, "/video"), json={"for": "set", "recipe": {"size": "1080"}})
    assert r.status_code == 200, r.text
    assert client.get(url(pid, "/video"), params={"for": "set"}).json()["made"]["w"] != before["w"]
    renders.go.release(2)
    until(lambda: len(names(client, "done")) == 2)
    (_, first, _), (_, second, spec) = renders.began
    assert second.duration == first.duration and spec.w == before["w"]
    # and the change is still in the project
    v = client.get(url(pid)).json()
    assert v["effective"]["lead_s"] == lead + 5 and not v["video_done"]
    # its copy goes when it is done
    assert [p.name for p in client.app.state.export_queue.root.iterdir()] == ["line.json"]


def test_reordering_cancelling_and_taking_off_the_list(client, pid, renders):
    for name in "abcd":
        called(client, pid, name)
        save(client, pid, later=True)
    until(lambda: renders.began)
    items = {i["file"][0]: i["id"] for i in line(client)["items"]}
    r = client.post("/api/exports/order", json={"ids": [items["d"], items["b"], items["c"]]})
    assert r.status_code == 200 and names(client) == ["a.mp4", "d.mp4", "b.mp4", "c.mp4"]
    assert client.post("/api/exports/order", json={"ids": [items["b"]]}).json()["error"] == "line_changed"
    assert client.post("/api/exports/order", json={"ids": 3}).status_code == 400
    client.delete(f"/api/exports/{items['b']}")
    until(lambda: names(client) == ["a.mp4", "d.mp4", "c.mp4"])
    client.delete(f"/api/exports/{items['a']}")  # the one being saved: the next one starts
    until(lambda: len(renders.began) == 2)
    assert names(client) == ["d.mp4", "c.mp4"]
    renders.go.release(2)
    until(lambda: len(names(client, "done")) == 2)
    client.delete(f"/api/exports/{items['c']}")
    assert names(client) == ["d.mp4"]  # off the list; the file stays
    assert client.delete("/api/exports/nope").status_code == 404


def test_one_that_fails_says_why_and_the_rest_go_on(client, pid, renders):
    renders.fail = JobError("said", "Cam 1's drive isn't connected.")
    for name in "ab":
        called(client, pid, name)
        save(client, pid, later=True)
    renders.go.release(2)
    until(lambda: names(client, "done") == ["b.mp4"])
    bad = next(i for i in line(client)["items"] if i["status"] == "failed")
    assert bad["file"] == "a.mp4" and bad["error"].endswith("Cam 1's drive isn't connected.") and bad["error_code"] == "said" and bad["job"] is None
    client.post(f"/api/exports/{bad['id']}/retry")
    renders.go.release()
    until(lambda: sorted(names(client, "done")) == ["a.mp4", "b.mp4"])
    assert names(client, "failed") == []


def again(client, renders):
    """The queue as the next start of BoothSync reads it."""
    svc = client.app.state.services
    client.app.state.export_queue.close()
    for job in svc.jobs.active():  # what a new process wouldn't have
        svc.jobs.cancel(job.id)
        svc.jobs.wait(job.id, 30)
    q = client.app.state.export_queue = ExportQueue(svc, export_features.save_queued(svc))
    return q


def test_after_a_restart_the_line_waits_for_continue(client, pid, renders):
    for name in "ab":
        called(client, pid, name)
        save(client, pid, later=True)
    until(lambda: renders.began)
    exports = client.app.state.store.project_dir(pid) / "exports"
    cut_off = line(client)["items"][0]["id"]
    (exports / f"boothsync-render-{cut_off}-xyz").mkdir(parents=True)
    (exports / "boothsync-render-someoneelse-xyz").mkdir()
    ours, hidden, _ = work_places(exports)  # where it works now: BoothSync's own folder, or a hidden one on another disk
    for place in (ours, hidden):
        (place / f"boothsync-render-{cut_off}-xyz").mkdir(parents=True)
    (exports / "a.mp4.part.mp4").write_bytes(b"half")
    again(client, renders)
    v = line(client)
    assert v["paused"] and names(client, "waiting") == ["a.mp4", "b.mp4"]
    assert sorted(p.name for p in exports.glob("*render*")) == ["boothsync-render-someoneelse-xyz"]
    assert not (exports / "a.mp4.part.mp4").exists()
    assert not list(ours.glob(f"*{cut_off}*")) and not hidden.exists()
    # a save now runs, and doesn't wake the rest
    called(client, pid, "now")
    n = len(renders.began)
    assert save(client, pid).json()["kind"] == "render"
    until(lambda: len(renders.began) == n + 1)
    renders.go.release()
    until(lambda: names(client, "done") == ["now.mp4"])
    # one more added waits with them
    called(client, pid, "c")
    assert "kind" not in save(client, pid, later=True).json()
    time.sleep(0.1)
    assert names(client, "waiting") == ["a.mp4", "b.mp4", "c.mp4"] and line(client)["paused"]
    renders.go.release(3)
    assert client.post("/api/exports/continue").json()["paused"] is False
    until(lambda: len(names(client, "done")) == 4)


def test_a_list_that_cannot_be_read_starts_empty(client, pid, renders):
    root = client.app.state.export_queue.root
    root.mkdir(parents=True, exist_ok=True)
    (root / "line.json").write_text("{half")
    again(client, renders)
    assert line(client) == {"paused": False, "items": []}


def test_two_in_line_cannot_claim_one_name(client, pid, renders):
    called(client, pid, "set")
    save(client, pid)
    r = save(client, pid, later=True, exists="ask")
    assert r.status_code == 409 and r.json()["error"] == "file_exists" and r.json()["queued"] is True
    assert save(client, pid, later=True, exists="replace").json()["error"] == "name_queued"
    assert save(client, pid, later=True, exists="both").status_code == 200
    assert save(client, pid, later=True, exists="both").status_code == 200
    assert names(client) == ["set.mp4", "set (2).mp4", "set (3).mp4"]
    renders.go.release(3)
    until(lambda: len(names(client, "done")) == 3)
    exports = client.app.state.store.project_dir(pid) / "exports"
    assert {p.name for p in exports.glob("*.mp4")} == {"set.mp4", "set (2).mp4", "set (3).mp4"}


def test_a_file_that_took_the_name_meanwhile_is_not_replaced(client, pid, renders):
    called(client, pid, "set")
    save(client, pid)
    until(lambda: renders.began)
    called(client, pid, "next")
    save(client, pid, later=True)
    exports = client.app.state.store.project_dir(pid) / "exports"
    (exports / "next.mp4").write_bytes(b"mine")
    renders.go.release(2)
    until(lambda: len(names(client, "done")) == 2)
    assert (exports / "next.mp4").read_bytes() == b"mine" and (exports / "next (2).mp4").exists()


def test_room_is_counted_with_what_waits_and_looked_at_again(client, pid, renders, monkeypatch):
    real = shutil.disk_usage
    one = client.get(url(pid, "/video"), params={"for": "set"}).json()["bytes"]
    free = {"n": 3.5 * one}
    monkeypatch.setattr(export_api.shutil, "disk_usage", lambda p: real(p)._replace(free=int(free["n"])))
    called(client, pid, "a")
    assert save(client, pid).status_code == 200
    called(client, pid, "b")
    assert save(client, pid, later=True).status_code == 200
    called(client, pid, "c")
    assert save(client, pid, later=True).json()["error"] == "no_room"
    until(lambda: renders.began)
    free["n"] = one
    renders.go.release()
    bad = until(lambda: next((i for i in line(client)["items"] if i["status"] == "failed"), None))
    assert bad["file"] == "b.mp4" and "free while it saves" in bad["error"] and bad["error_code"] == "said"


def test_a_copy_that_cannot_be_made_adds_nothing(client, pid, renders, monkeypatch):
    def full(src, to):
        to.mkdir(parents=True)
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(export_queue, "copy_project", full)
    r = save(client, pid)
    assert r.status_code == 409 and r.json()["error"] == "cannot_queue"
    assert line(client)["items"] == [] and list(client.app.state.export_queue.root.iterdir()) == []


def test_a_project_taken_off_the_list_still_saves(client, pid, renders):
    called(client, pid, "a")
    save(client, pid)
    until(lambda: renders.began)
    called(client, pid, "b")
    save(client, pid, later=True)
    monkey = client.app.state.store
    real = monkey.project_dir
    monkey.project_dir = lambda p: (_ for _ in ()).throw(KeyError(p))
    try:
        renders.go.release(2)
        until(lambda: len(names(client, "done")) == 2)
    finally:
        monkey.project_dir = real


def test_quitting_names_what_is_being_saved_only(client, pid, renders):
    for name in "ab":
        called(client, pid, name)
        save(client, pid, later=True)
    until(lambda: renders.began)
    jobs = client.get("/api/jobs").json()
    assert [(j["status"], bool(j["export"])) for j in jobs] == [("running", True), ("queued", True)]


def test_this_macs_pace_is_kept(tmp_path, monkeypatch):
    monkeypatch.setattr(export_api, "app_dir", lambda: tmp_path)
    assert export_api.render_pace() == export_api.USUAL_PACE
    export_api.learn_pace(0.91)
    assert export_api.render_pace() == 0.91
    (tmp_path / "render-pace.json").write_text("nonsense")
    assert export_api.render_pace() == export_api.USUAL_PACE


def test_a_line_that_ran_out_is_not_paused_for_the_next_one(client, pid, renders):
    called(client, pid, "left")
    save(client, pid, later=True)
    until(lambda: renders.began)
    again(client, renders)
    left = line(client)["items"][0]["id"]
    called(client, pid, "now")
    n = len(renders.began)
    save(client, pid)
    until(lambda: len(renders.began) == n + 1)
    assert client.app.state.export_queue.remove(left) is None
    renders.go.release()
    until(lambda: names(client, "done") == ["now.mp4"])
    assert not line(client)["paused"]
    called(client, pid, "next")
    save(client, pid, later=True)
    until(lambda: len(renders.began) == n + 2)


def test_one_that_finished_while_quitting_is_not_saved_again(client, pid, renders):
    called(client, pid, "a")
    save(client, pid)
    until(lambda: renders.began)
    q = client.app.state.export_queue
    item, job = q.line[0], client.app.state.services.jobs.active()[0]
    q._closing = True
    renders.go.release()
    client.app.state.services.jobs.wait(job.id, 30)
    until(lambda: item.status == "done")
    again(client, renders)
    assert names(client, "waiting") == [] and not line(client)["paused"]


def test_the_crowd_sound_is_made_once_for_every_save(client, live, renders, monkeypatch):
    from boothsync.export import crowd_stem

    pid = live[0]

    made = []
    real = crowd_stem.render_stem
    monkeypatch.setattr(crowd_stem, "render_stem", lambda *a, **k: (made.append(1), real(*a, **k))[1])
    client.patch(url(pid, "/settings"), json={"crowd_level": "medium"})
    for n in (1, 2):
        save(client, pid, exists="both")
        renders.go.release()
        until(lambda: sum(i["status"] == "done" for i in line(client)["items"]) == n)
    assert len(made) == 1


def test_a_save_is_cancelled_while_the_crowd_sound_is_made(client, pid, renders, monkeypatch):
    from boothsync.export import crowd_stem

    asked = threading.Event()

    def slow(*a, **k):
        cancel = next(x for x in [*a, *k.values()] if callable(x) and getattr(x, "__name__", "") == "cancelled")
        asked.set()
        for _ in range(500):
            if cancel():
                raise crowd_stem.StemCancelled()
            time.sleep(0.02)
        raise AssertionError("never asked to stop")

    monkeypatch.setattr(crowd_stem, "render_stem", slow)
    client.patch(url(pid, "/settings"), json={"crowd_level": "medium"})
    save(client, pid)
    assert asked.wait(60)
    client.delete(f"/api/exports/{line(client)['items'][0]['id']}")
    until(lambda: not line(client)["items"], 5)
    assert not renders.began



def test_one_entry_that_cannot_be_read_costs_only_itself(client, pid, renders):
    for name in "ab":
        called(client, pid, name)
        save(client, pid, later=True)
    until(lambda: renders.began)
    root = client.app.state.export_queue.root
    b = next(i["id"] for i in line(client)["items"] if i["file"] == "b.mp4")
    client.app.state.export_queue.close()
    raw = json.loads((root / "line.json").read_text())
    odd = next(i for i in raw["items"] if i["id"] == b)
    odd["status"] = "somewhere new"  # as a newer BoothSync could write it
    (root / "line.json").write_text(json.dumps(raw))
    again(client, renders)
    assert names(client) == ["a.mp4"]
    called(client, pid, "c")
    save(client, pid, later=True)  # the list is written again
    kept = json.loads((root / "line.json").read_text())["items"]
    assert odd in kept and (root / b / "project.json").is_file()


def test_a_list_that_cannot_be_read_is_kept_aside(client, pid, renders):
    root = client.app.state.export_queue.root
    root.mkdir(parents=True, exist_ok=True)
    (root / "line.json").write_text("{half")
    again(client, renders)
    called(client, pid, "c")
    save(client, pid, later=True)
    assert (root / "line.json.unread").read_text() == "{half"


def test_saves_asked_for_at_once_each_get_a_name(client, pid, renders, monkeypatch):
    called(client, pid, "set")
    inner = []

    def meanwhile(**k):  # another is asked for and put in line after this one picked its name
        if not inner:
            inner.append(None)
            inner.append(save(client, pid).status_code)
        return export_queue.Item(**k)

    monkeypatch.setattr(export_features, "Item", meanwhile)
    assert save(client, pid).status_code == 200 and inner[-1] == 200
    want = ["set (2).mp4", "set.mp4"]
    assert sorted(names(client)) == want
    renders.go.release(2)
    until(lambda: len(names(client, "done")) == 2)
    assert sorted(names(client, "done")) == want


def test_a_numbered_name_that_was_taken_meanwhile_gets_the_next_number(client, pid, renders):
    called(client, pid, "set")
    for _ in range(2):
        save(client, pid)
    until(lambda: renders.began)
    assert names(client) == ["set.mp4", "set (2).mp4"]
    exports = client.app.state.store.project_dir(pid) / "exports"
    (exports / "set (2).mp4").write_bytes(b"someone else's")
    renders.go.release(2)
    until(lambda: len(names(client, "done")) == 2)
    assert sorted(names(client, "done")) == ["set (3).mp4", "set.mp4"] and (exports / "set (2).mp4").read_bytes() == b"someone else's"


# ------------------------------------------------------------------ several in one go


def batch(client, pid, **body):
    return client.post(url(pid, "/render/batch"), json=body)


@pytest.fixture
def two(client, pid):
    """Two clips that can be saved."""
    for a in (10.0, 30.0):
        assert client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "add_span", "start": a, "end": a + 16.0}]}).status_code == 200
    return [c["id"] for c in client.get(f"/api/projects/{pid}/clips").json()["clips"] if c["in_range"]]


def test_a_batch_saves_the_clips_first_and_the_full_set_last(client, pid, two, renders):
    r = batch(client, pid, full_set=True, clip_ids=two)
    assert r.status_code == 200, r.text
    got = r.json()
    items = line(client)["items"]
    assert [i["clip_id"] for i in items] == [*two, None] and [i["id"] for i in items] == got["ids"]
    assert {i["batch"] for i in items} == {got["batch"]}
    renders.go.release(3)
    assert until(lambda: [i["status"] for i in line(client)["items"]] == ["done"] * 3)


def test_a_saved_one_keeps_what_there_is_to_know_about_it(client, pid, renders):
    renders.notes = ["The sound is a little quieter than asked."]
    assert save(client, pid).status_code == 200
    assert line(client)["items"][0]["notes"] == []
    renders.go.release(1)
    assert until(lambda: line(client)["items"][0]["status"] == "done")
    assert "The sound is a little quieter than asked." in line(client)["items"][0]["notes"]


def test_a_batch_asks_about_a_taken_name_before_anything_is_in_line(client, pid, two, renders):
    out = client.app.state.store.project_dir(pid) / "exports"
    out.mkdir(exist_ok=True)
    (out / "Gig.mp4").write_bytes(b"mine")
    r = batch(client, pid, full_set=True, clip_ids=two, exists="ask")
    assert (r.status_code, r.json()["error"]) == (409, "file_exists")
    assert line(client)["items"] == []
    assert batch(client, pid, full_set=True, clip_ids=two, exists="both").status_code == 200
    assert line(client)["items"][-1]["file"] == "Gig (2).mp4"


def test_a_batch_needs_room_for_the_lot(client, pid, two, renders, monkeypatch):
    each = batch(client, pid, clip_ids=two)
    assert each.status_code == 200
    size = sum(i["bytes"] for i in line(client)["items"])
    for i in reversed(line(client)["items"]):
        client.delete(f"/api/exports/{i['id']}")
    assert until(lambda: not line(client)["items"])
    usage = shutil.disk_usage("/")
    monkeypatch.setattr(shutil, "disk_usage", lambda _p: usage._replace(free=size))
    assert batch(client, pid, clip_ids=two).json()["error"] == "no_room"
    assert line(client)["items"] == []


def test_a_batch_that_cannot_be_added_whole_adds_nothing(client, pid, two, renders, monkeypatch):
    real, n = export_queue.copy_project, []

    def second_fails(*a):
        n.append(1)
        if len(n) == 2:
            raise OSError(28, "No space left on device")
        real(*a)

    monkeypatch.setattr(export_queue, "copy_project", second_fails)
    assert batch(client, pid, clip_ids=two).json()["error"] == "cannot_queue"
    assert until(lambda: not line(client)["items"])


@pytest.mark.parametrize("body", [{}, {"full_set": False, "clip_ids": []}, {"clip_ids": "a"}, {"full_set": 1}, {"clip_ids": [1]}, {"full_set": True, "more": 1}])
def test_a_batch_that_says_nothing_is_refused(client, pid, body):
    assert batch(client, pid, **body).status_code == 400


def test_a_batch_with_a_clip_that_is_gone_adds_nothing(client, pid, two, renders):
    assert batch(client, pid, full_set=True, clip_ids=[*two, "gone"]).status_code == 404
    assert line(client)["items"] == []


def test_every_saved_one_of_the_last_batch_stays_on_the_list(client):
    q = client.app.state.export_queue

    def done(n, batch):
        return [export_queue.Item(project_id="p", project_name="P", dest=f"/x/{batch}{i}.mp4", status="done", batch=batch) for i in range(n)]

    q.past = [*done(12, "old"), *done(14, "new")]
    q._forget_old()
    assert [i.batch for i in q.past] == ["new"] * 14
    q.past = [*done(14, "new"), *done(3, None)]
    q._forget_old()
    assert len(q.past) == export_queue.KEEP_DONE
