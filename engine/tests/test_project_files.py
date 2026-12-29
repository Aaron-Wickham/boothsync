"""What the project's own files hold: only numbers and names that can be read back, and never one file over another."""
from __future__ import annotations

import asyncio
import logging
import math
import threading
import time

import pytest
from pydantic import ValidationError

from boothsync import clips as clips_mod, music_settings
from boothsync.analysis.store import analysis_path, load_analysis, save_analysis
from boothsync.api import edit_service
from boothsync.api.ws import events
from boothsync.edit import generate
from boothsync.edit.store import edit_path, read_edit, save_edit
from boothsync.jobs import queue as jobs_queue
from boothsync.jobs.failure import JobError
from boothsync.jobs.queue import JobQueue
from boothsync.project.models import Camera, Recording, RoomSound
from boothsync.project.store import NotANumberError, ProjectExistsError, ProjectStore

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import rig  # noqa: F401
from test_api_clips import patch


# ------------------------------------------------------------------ numbers


def test_an_edit_with_a_number_that_isnt_one_is_refused_and_the_one_before_stays(client, rig):
    pid, *_ = rig
    gen(client, pid)
    folder = client.app.state.store.project_dir(pid)
    was = edit_path(folder).read_bytes()
    edit, _ = read_edit(folder)
    edit.shots[1].start = math.nan
    with pytest.raises(NotANumberError, match="shots.1.start"):
        save_edit(folder, edit)
    assert edit_path(folder).read_bytes() == was
    assert read_edit(folder)[0].shots[1].start > 0


def test_an_analysis_with_a_number_that_isnt_one_is_refused_and_the_one_before_stays(client, rig):
    pid, *_ = rig
    folder = client.app.state.store.project_dir(pid)
    was = analysis_path(folder).read_bytes()
    stored = load_analysis(folder)
    with pytest.raises(NotANumberError, match="duration_s"):
        save_analysis(folder, stored.model_copy(update={"duration_s": math.inf}))
    assert analysis_path(folder).read_bytes() == was


@pytest.mark.parametrize("say", [clips_mod.mmss, edit_service._mmss, generate._mmss])
def test_times_past_an_hour_are_said_in_hours_as_the_screens_say_them(say):
    assert [say(t) for t in (-1, 59.99, 3599.9, 3600, 4512.4, 36000)] == ["0:00", "0:59", "59:59", "1:00:00", "1:15:12", "10:00:00"]


# ------------------------------------------------------------------ names and ids


@pytest.mark.parametrize("bad", ["", "..", ".x", "../../etc", "a/b", "a\0b"])
def test_an_id_that_would_lead_out_of_the_project_is_refused(bad):
    for make in (lambda i: Camera(id=i, label="x"), lambda i: RoomSound(id=i, label="x"),
                 lambda i: Recording(id=i, files=[], media=[], duration_s=1)):
        with pytest.raises(ValidationError):
            make(bad)
        assert make("r-loud").id == "r-loud"


def test_two_projects_made_at_once_under_one_name_are_one(tmp_path, monkeypatch):
    store = ProjectStore(tmp_path / "root")
    from boothsync.project import store as store_mod

    real = store_mod._write_project
    monkeypatch.setattr(store_mod, "_write_project", lambda *a: (time.sleep(0.2), real(*a))[1])
    came: list = []

    def make():
        try:
            came.append(store.create("Friday"))
        except ProjectExistsError as exc:
            came.append(exc)

    both = [threading.Thread(target=make) for _ in range(2)]
    [t.start() for t in both]
    [t.join() for t in both]
    assert sorted(type(x).__name__ for x in came) == ["Project", "ProjectExistsError"]
    assert [d.name for d in (tmp_path / "root").iterdir() if d.is_dir()] == ["Friday"]


def test_a_name_too_long_to_rename_to_is_too_long_to_make(client):
    r = client.post("/api/projects", json={"name": "x" * 121})
    assert (r.status_code, r.json()["error"]) == (400, "invalid_name")
    assert client.get("/api/projects").json() == []
    pid = client.post("/api/projects", json={"name": "x" * 120}).json()["id"]
    assert client.post(f"/api/projects/{pid}/cameras", json={"label": "y" * 121}).status_code == 400
    cam = client.post(f"/api/projects/{pid}/cameras", json={"label": "Booth"}).json()["id"]
    assert client.patch(f"/api/projects/{pid}/cameras/{cam}", json={"label": "y" * 121}).status_code == 400
    assert [c["label"] for c in client.get(f"/api/projects/{pid}").json()["cameras"]] == ["Booth"]


def test_a_clip_put_back_keeps_the_rules_of_a_clips_name_and_poster(client, rig):
    pid, *_ = rig
    clip = patch(client, pid, {"op": "add_span", "start": 20, "end": 50, "name": "One"}).json()["clips"][0]
    kept = {k: clip[k] for k in ("id", "start", "end", "source", "created_at")}

    def restored(**change) -> tuple:
        r = patch(client, pid, {"op": "restore", "clips": [kept | {"name": "One"} | change]})
        assert r.status_code == 200, r.text
        c = client.app.state.store.load(pid).clips[0]
        return c.name, c.poster_t

    assert restored(name="a\x01b") == ("ab", None)
    assert restored(poster_t=99999) == ("One", None)
    assert restored(poster_t=-5) == ("One", None)
    assert restored(poster_t=clip["start"] + 2) == ("One", clip["start"] + 2)
    assert patch(client, pid, {"op": "restore", "clips": [kept | {"name": "\x01\x02"}]}).status_code == 400


# ------------------------------------------------------------------ track files


def test_two_track_files_of_one_name_are_both_kept(client):
    pid = client.post("/api/projects", json={"name": "x"}).json()["id"]

    def put(data: bytes) -> str:
        return client.put(f"/api/projects/{pid}/tracklist/upload", params={"name": "01 Intro.mp3"}, content=data).json()["path"]

    first, second, again = put(b"one"), put(b"two"), put(b"one")
    assert first != second and again == first
    assert (open(first, "rb").read(), open(second, "rb").read()) == (b"one", b"two")
    assert first.endswith("/01 Intro.mp3") and second.endswith("/01 Intro.mp3")  # the song is found by its name
    folder = client.app.state.store.project_dir(pid) / "tracks"
    assert not [p for p in folder.rglob("*.part")]


# ------------------------------------------------------------------ settings, jobs, events


def test_two_music_settings_changed_at_once_both_hold(monkeypatch):
    real = music_settings.load_settings

    def slow(*a):
        got = real(*a)
        time.sleep(0.2)
        return got

    monkeypatch.setattr(music_settings, "load_settings", slow)
    both = [threading.Thread(target=music_settings.update_settings, kwargs=c) for c in ({"acoustid_key": "k1"}, {"learn_from_answers": False})]
    [t.start() for t in both]
    [t.join() for t in both]
    assert (real().acoustid_key, real().learn_from_answers) == ("k1", False)


def test_with_no_music_the_answer_is_to_add_it(client):
    pid = client.post("/api/projects", json={"name": "x"}).json()["id"]
    p = f"/api/projects/{pid}"
    answers = [client.post(f"{p}/edit/generate", json={}), client.get(f"{p}/export/cameras/c/mic-delay"), client.get(f"{p}/music/drops"),
               client.patch(f"{p}/clips", json={"ops": [{"op": "add_drop", "t": 5}]})]
    assert [(r.status_code, r.json()["error"], r.json()["detail"]) for r in answers] == [(409, "no_analysis", "Add the music first.")] * 4


def test_a_failed_jobs_traceback_is_in_the_log_unless_its_words_say_it(caplog):
    q = JobQueue()

    def broken(progress):
        raise ZeroDivisionError("odd")

    def said(progress):
        raise JobError("said", "Turn the camera on.")

    try:
        with caplog.at_level(logging.ERROR):
            for fn in (broken, said):
                assert q.wait(q.submit("proxy", "p1", None, fn).id, 10)
    finally:
        q.shutdown()
    assert [r.exc_info[0] for r in caplog.records if r.exc_info] == [ZeroDivisionError]


def test_the_oldest_finished_jobs_are_forgotten(monkeypatch):
    monkeypatch.setattr(jobs_queue, "MAX_FINISHED", 3, raising=False)
    q = JobQueue()
    go = threading.Event()
    try:
        first = q.submit("proxy", "p1", None, lambda progress: go.wait(10))
        ids = []
        for _ in range(6):
            ids.append(q.submit("sync", "p1", None, lambda progress: None, lane="sync").id)
            assert q.wait(ids[-1], 10)
        assert [j.id for j in q.list("p1")] == [first.id, *ids[-3:]]
        assert set(q._done_events) == {first.id, *ids[-3:]}
    finally:
        go.set()
        q.shutdown()


def test_an_event_that_cant_be_sent_doesnt_stop_the_ones_after_it():
    q = JobQueue()
    sent: list[str] = []

    class Socket:
        app = type("A", (), {"state": type("S", (), {"jobs": q})})

        async def accept(self):
            q._publish({"type": "bad", "x": math.nan})
            q.publish_project_changed("p1")

        async def send_json(self, data):
            import json
            await self.send_text(json.dumps(data, allow_nan=False))

        async def send_text(self, text):
            sent.append(text)

        async def receive_text(self):
            from fastapi import WebSocketDisconnect
            await asyncio.sleep(0.2)
            raise WebSocketDisconnect()

    try:
        asyncio.run(events(Socket()))
    finally:
        q.shutdown()
    assert len(sent) == 1 and '"p1"' in sent[0]
