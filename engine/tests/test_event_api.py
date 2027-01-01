"""An event through the API: marking its sets, making their projects, and what never happens to an event (boothsync.api.event)."""
from __future__ import annotations

import shutil
import threading
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from boothsync import home
from boothsync.api import event as event_api
from boothsync.edit.people import PeopleAnalysis, save_people
from boothsync.edit.video import VideoAnalysis, save_video
from boothsync.media.probe import probe_file
from boothsync.project.models import Camera, Clip, Recording, SyncResult
from boothsync.project.sync_state import master_stamp
from boothsync.sync.service import to_master

from test_api import client, new_project, project, wait_idle  # noqa: F401
from test_event import media

SR = 8000
SETS = [{"id": "s1", "name": "Browny", "start": 2.0, "end": 20.0}, {"id": "s2", "name": "Marisol", "start": 18.0, "end": 40.0}]


@pytest.fixture
def analyzed(client, monkeypatch):  # noqa: F811
    """The projects asked to be analyzed, in order, without doing it."""
    svc, asked = client.app.state.services, []

    def submit(pid):
        asked.append(pid)
        return svc.jobs.submit("analyze", pid, "master", lambda p: None, lane="analysis")

    monkeypatch.setattr(svc, "submit_analyze", submit)
    return asked


@pytest.fixture
def night(client, tmp_path, analyzed):  # noqa: F811
    """A 60 s event with two cameras that filmed all of it, lined up, with previews and both footage checks."""
    svc = client.app.state.services
    pid = new_project(client, "Night")
    music = tmp_path / "footage" / "night.wav"
    music.parent.mkdir()
    sf.write(music, np.random.default_rng(1).uniform(-0.5, 0.5, SR * 60), SR, subtype="PCM_16")
    pdir = svc.store.project_dir(pid)

    def fill(p):
        p.master_audio = probe_file(music)
        for name in ("a", "b"):
            f = tmp_path / "footage" / f"{name}.mp4"
            f.write_bytes(b"film")
            proxy = pdir / "proxies" / f"{name}0.mp4"
            proxy.write_bytes(name.encode() * 1000)
            ns = proxy.stat().st_mtime_ns
            save_video(pdir, VideoAnalysis(rec_id=f"{name}0", proxy_mtime_ns=ns, usable=[True], motion=[0.1], shake=[0.0], sharp=[1.0], exposure=[0.5]))
            save_people(pdir, PeopleAnalysis(rec_id=f"{name}0", proxy_mtime_ns=ns, samples=[]))
            p.cameras.append(Camera(id=name, label=name, recordings=[
                Recording(id=f"{name}0", files=[str(f)], media=[media(str(f), 60)], duration_s=60, proxy_path=str(proxy))]))
            p.sync[f"{name}0"] = SyncResult(offset_s=0.5, drift_ppm=0, confidence=0.9, status="ok", sync_version=1, **master_stamp(p.master_audio))

    svc.mutate(pid, fill)
    assert client.put(f"/api/projects/{pid}/event", json={}).status_code == 200
    return pid


def put(client, pid, sets=SETS):  # noqa: F811
    r = client.put(f"/api/projects/{pid}/event/sets", json={"sets": sets})
    assert r.status_code == 200, r.text
    return r.json()["sets"]


def make(client, pid, **body):  # noqa: F811
    r = client.post(f"/api/projects/{pid}/event/make", json=body)
    wait_idle(client, pid)
    return r


def view(client, pid):  # noqa: F811
    return client.get(f"/api/projects/{pid}/event").json()["sets"]


def folder(client, pid) -> Path:  # noqa: F811
    return client.app.state.services.store.project_dir(pid)


def test_an_event_is_never_analyzed(client, night, analyzed):  # noqa: F811
    svc = client.app.state.services
    assert analyzed == []
    assert svc.analyze_if_needed(night) is None
    got = client.get(f"/api/projects/{night}/analysis").json()
    assert got["status"] == "pending" and got["detail"] == "event"
    assert client.post(f"/api/projects/{night}/analysis").status_code == 409
    assert analyzed == []


def test_splitting_stops_an_analysis_that_is_running_and_going_back_starts_one(client, night, analyzed):  # noqa: F811
    svc = client.app.state.services
    assert client.delete(f"/api/projects/{night}/event").status_code == 200
    assert analyzed == [night] and "event" not in project(client, night)
    started, stopped = threading.Event(), threading.Event()

    def long(progress):
        started.set()
        try:
            while not stopped.wait(0.01):
                progress(0.1)
        finally:
            stopped.set()

    wait_idle(client, night)
    job = svc.jobs.submit("analyze", night, "master", long, lane="analysis")
    assert started.wait(5)
    client.put(f"/api/projects/{night}/event", json={})
    assert stopped.wait(5) and svc.jobs.wait(job.id, 5) and svc.jobs.get(job.id).status == "cancelled"


def test_a_project_with_cuts_or_clips_is_asked_about_first(client, night):  # noqa: F811
    svc = client.app.state.services
    client.delete(f"/api/projects/{night}/event")
    svc.mutate(night, lambda p: p.clips.append(Clip(id="c1", start=1, end=9, source="span", created_at=p.created_at)))
    r = client.put(f"/api/projects/{night}/event", json={})
    assert r.status_code == 409 and r.json()["error"] == "has_edits"
    assert client.put(f"/api/projects/{night}/event", json={"sure": True}).status_code == 200
    assert len(svc.load(night).clips) == 1


def test_each_set_says_which_cameras_filmed_it_and_what_it_needs(client, night):  # noqa: F811
    one, two = put(client, night, [SETS[0], {**SETS[1], "name": ""}])
    assert one["on"] == ["a", "b"] and one["filmed_s"] == {"a": 18.0, "b": 18.0} and one["not_ready"] is None
    assert two["not_ready"] == "Name this set" and two["state"] == "none"
    r = make(client, night)
    assert r.status_code == 409 and r.json()["error"] == "not_ready"


def test_sets_become_projects_in_the_nights_order_with_nothing_made_twice(client, night, analyzed):  # noqa: F811
    svc = client.app.state.services
    put(client, night, [SETS[1], SETS[0]])
    assert make(client, night).status_code == 200
    first, second = sorted(view(client, night), key=lambda s: s["start"])
    assert [first["state"], second["state"]] == ["made", "made"]
    assert analyzed == [first["project_id"], second["project_id"]]
    for s, order in ((first, 0), (second, 1)):
        pid = s["project_id"]
        p = project(client, pid)
        assert p["name"] == s["name"] and p["from_event"]["order"] == order and p["from_event"]["event_id"] == night
        assert {r["status"] for r in p["sync"].values()} == {"ok"}
        assert folder(client, pid).parent == folder(client, night).parent
        wait_idle(client, pid)
        assert {j.kind for j in svc.jobs.list(pid)} <= {"analyze"}
    assert len(client.get("/api/projects").json()) == 3


def test_two_sets_with_one_name_and_a_name_that_is_taken(client, night):  # noqa: F811
    theirs = folder(client, night).parent / "Browny"
    theirs.mkdir()
    (theirs / "mine.txt").write_text("keep")
    put(client, night, [SETS[0], {**SETS[1], "name": "Browny"}])
    make(client, night)
    names = [folder(client, s["project_id"]).name for s in view(client, night)]
    assert sorted(names) == ["Browny 2", "Browny 3"]
    assert [f.name for f in theirs.iterdir()] == ["mine.txt"]


def test_a_set_that_fails_leaves_nothing_and_only_it_is_made_again(client, night, monkeypatch):  # noqa: F811
    parent = folder(client, night).parent
    put(client, night)
    real = event_api.cut_music

    def cut(src, info, a, b, stem, progress):
        if stem.name == "Marisol":
            stem.parent.mkdir(parents=True)
            stem.with_suffix(".part").write_bytes(b"half")
            raise OSError(28, "No space left on device")
        return real(src, info, a, b, stem, progress)

    monkeypatch.setattr(event_api, "cut_music", cut)
    make(client, night)
    one, two = view(client, night)
    assert one["state"] == "made" and two["state"] == "failed" and two["error_code"] == "disk_full"
    assert sorted(d.name for d in parent.iterdir() if d.is_dir()) == ["Browny", "Night"]
    monkeypatch.setattr(event_api, "cut_music", real)
    make(client, night)
    again, two = view(client, night)
    assert again["project_id"] == one["project_id"] and two["state"] == "made"


def test_a_folder_left_half_made_by_a_drive_that_went_away_is_used_again(client, night):  # noqa: F811
    left = folder(client, night).parent / "Browny"
    left.mkdir()
    (left / ".boothsync-making").write_text("")
    (left / "proxies").mkdir()
    put(client, night, [SETS[0]])
    make(client, night)
    assert folder(client, view(client, night)[0]["project_id"]) == left
    assert not (left / ".boothsync-making").exists()


def test_a_made_set_keeps_its_edges_here(client, night):  # noqa: F811
    put(client, night)
    make(client, night)
    got = put(client, night, [{**SETS[0], "start": 9.0, "cameras": {"a": False}}, {"id": "s3", "name": "Late", "start": 45.0, "end": 58.0}])
    assert [(s["id"], s["start"], s["state"]) for s in got] == [("s1", 2.0, "made"), ("s2", 18.0, "made"), ("s3", 45.0, "none")]
    assert client.delete(f"/api/projects/{night}/event").status_code == 409


def _second_set(client, night) -> str:  # noqa: F811
    put(client, night)
    make(client, night)
    return view(client, night)[1]["project_id"]


def test_a_typed_tracklist_stays_at_the_sets_own_times_with_other_music(client, night, tmp_path):  # noqa: F811
    svc, pid = client.app.state.services, _second_set(client, night)
    own = svc.load(pid).master_audio.path
    client.put(f"/api/projects/{pid}/tracklist", json={"text": "0:00 A - One\n0:10 B - Two"})

    def typed() -> list[float]:
        p = svc.load(pid)
        return [t.t - p.from_event.zero_s for t in p.tracklist.tracks]

    assert svc.load(pid).from_event.zero_s > 0 and typed() == [0, 10]
    sf.write(tmp_path / "mastered.wav", np.random.default_rng(2).uniform(-0.5, 0.5, SR * 22), SR)
    for music in (str(tmp_path / "mastered.wav"), own):
        assert client.put(f"/api/projects/{pid}/master", json={"path": music}).status_code == 200
        wait_idle(client, pid)
        assert typed() == [0, 10]


def _moved(client, pid) -> Path:  # noqa: F811
    was = folder(client, pid)
    return Path(shutil.move(was, was.with_name("Somewhere else")))


def test_a_sets_folder_that_is_moved_brings_its_music(client, night, tmp_path):  # noqa: F811
    svc, pid = client.app.state.services, _second_set(client, night)
    was = svc.load(pid)
    here = _moved(client, pid)
    assert client.post("/api/projects/open", json={"folder": str(here)}).status_code == 200
    wait_idle(client, pid)
    p = svc.load(pid)
    assert not p.master_offline and Path(p.master_audio.path).parent == here / "music"
    assert p.from_event == was.from_event
    assert {r: (x.status, x.offset_s) for r, x in p.sync.items()} == {r: (x.status, x.offset_s) for r, x in was.sync.items()}


def test_a_moved_set_with_other_music_still_knows_its_own(client, night, tmp_path):  # noqa: F811
    svc, pid = client.app.state.services, _second_set(client, night)
    was = svc.load(pid).from_event
    name = Path(svc.load(pid).master_audio.path).name
    sf.write(tmp_path / "mastered.wav", np.random.default_rng(2).uniform(-0.5, 0.5, SR * 22), SR)
    client.put(f"/api/projects/{pid}/master", json={"path": str(tmp_path / "mastered.wav")})
    wait_idle(client, pid)
    here = _moved(client, pid)
    client.post("/api/projects/open", json={"folder": str(here)})
    client.put(f"/api/projects/{pid}/master", json={"path": str(here / "music" / name)})
    wait_idle(client, pid)
    assert svc.load(pid).from_event == was


def test_choosing_a_moved_sets_own_music_keeps_its_edges(client, night, tmp_path):  # noqa: F811
    svc, pid = client.app.state.services, _second_set(client, night)
    was = svc.load(pid)
    now = Path(shutil.move(was.master_audio.path, tmp_path / Path(was.master_audio.path).name))
    client.put(f"/api/projects/{pid}/master", json={"path": str(now)})
    wait_idle(client, pid)
    assert svc.load(pid).from_event == was.from_event


def test_each_sets_picture_is_from_its_own_time(client, night):  # noqa: F811
    """One camera filmed the whole night: a third of the way into its recording is one and the same set for all."""
    svc = client.app.state.services
    _second_set(client, night)
    for s in view(client, night):
        p = svc.load(s["project_id"])
        f, rec = p.from_event, next(r for r in p.cameras[0].recordings)
        t = home._a_third_in(p, rec)
        a, b = home._part(p, rec)
        assert a < t < b and f.zero_s <= to_master(p.sync[rec.id], t) <= f.end_s
    plain = svc.load(night)
    rec = plain.cameras[0].recordings[0]
    assert home._a_third_in(plain, rec) == rec.duration_s / 3


def test_a_removed_set_comes_back_as_it_was_or_is_made_afresh(client, night):  # noqa: F811
    svc = client.app.state.services
    put(client, night, [SETS[0]])
    make(client, night)
    pid = view(client, night)[0]["project_id"]
    old = folder(client, pid)
    svc.mutate(pid, lambda p: p.clips.append(Clip(id="c1", start=1, end=9, source="span", created_at=p.created_at)))
    client.delete(f"/api/projects/{pid}")
    assert view(client, night)[0]["state"] == "removed"
    assert client.post(f"/api/projects/{night}/event/sets/s1/put-back").status_code == 200
    assert view(client, night)[0]["state"] == "made" and len(svc.load(pid).clips) == 1

    client.delete(f"/api/projects/{pid}")
    before = {f: f.read_bytes() for f in old.rglob("*") if f.is_file()}
    assert client.post(f"/api/projects/{night}/event/sets/s1/make-again", json={}).status_code == 200
    wait_idle(client, night)
    new = view(client, night)[0]
    assert new["state"] == "made" and new["project_id"] != pid
    assert {f: f.read_bytes() for f in old.rglob("*") if f.is_file()} == before


def test_removing_the_event_leaves_its_sets_whole(client, night):  # noqa: F811
    put(client, night, [SETS[0]])
    make(client, night)
    pid = view(client, night)[0]["project_id"]
    here = folder(client, night)
    client.delete(f"/api/projects/{night}")
    shutil.rmtree(here)
    p = project(client, pid)
    assert all(Path(r["proxy_path"]).is_file() for c in p["cameras"] for r in c["recordings"]) and not p["master_offline"]


def test_cameras_that_still_need_a_look_are_said_first(client, night):  # noqa: F811
    svc = client.app.state.services
    svc.mutate(night, lambda p: p.sync.update(b0=p.sync["b0"].model_copy(update={"status": "needs_review"})))
    put(client, night, [SETS[0]])
    r = make(client, night)
    assert r.status_code == 409 and r.json()["error"] == "needs_look" and (r.json()["count"], r.json()["left_out"]) == (1, 0)
    assert make(client, night, sure=True).status_code == 200
    made = project(client, view(client, night)[0]["project_id"])
    assert made["sync"]["b0"]["status"] == "needs_review"


def test_previews_still_being_made_hold_it_up(client, night):  # noqa: F811
    svc = client.app.state.services
    put(client, night, [SETS[0]])
    go = threading.Event()
    svc.jobs.submit("proxy", night, "a0", lambda p: go.wait(10))
    r = client.post(f"/api/projects/{night}/event/make", json={"sure": True})
    go.set()
    assert r.status_code == 409 and r.json()["error"] == "still_working"


def test_a_drive_that_can_only_copy_says_how_much_first(client, night, monkeypatch):  # noqa: F811
    from boothsync import event_split

    def no(*_a, **_k):
        raise OSError(45, "not supported")

    monkeypatch.setattr(event_split, "_clone", no)
    monkeypatch.setattr(event_split.os, "link", no)
    put(client, night)
    r = make(client, night)
    assert r.status_code == 409 and r.json() == {"error": "needs_space", "bytes": 4000}
    assert make(client, night, copy_ok=True).status_code == 200
    assert {s["state"] for s in view(client, night)} == {"made"}


def test_a_project_starts_as_an_event(client):  # noqa: F811
    made = client.post("/api/projects", json={"name": "NYE", "event": True}).json()
    assert made["event"] == {"sets": []}
    assert client.post("/api/projects", json={"name": "Friday"}).json().get("event") is None
    listed = {p["name"]: p["event"] for p in client.get("/api/projects").json()}
    assert listed == {"NYE": {"sets": []}, "Friday": None}


def test_the_list_names_each_sets_project(client, night):  # noqa: F811
    client.put(f"/api/projects/{night}/event", json={})
    client.put(f"/api/projects/{night}/event/sets", json={"sets": SETS})
    client.post(f"/api/projects/{night}/event/make", json={"copy_ok": True, "sure": True})
    wait_idle(client, night)
    listed = {p["id"]: p for p in client.get("/api/projects").json()}
    marks = listed[night]["event"]["sets"]
    assert [listed[m["project_id"]]["name"] for m in marks] == ["Browny", "Marisol"]
    # as long as the set is, not as its piece of the night
    assert [listed[m["project_id"]]["home"]["duration_s"] for m in marks] == [18.0, 22.0]
