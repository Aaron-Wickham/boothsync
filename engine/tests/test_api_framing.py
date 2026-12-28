"""Vertical framing routes: per-camera Fixed / Follow the DJ, finding people, the people samples."""
from __future__ import annotations

import os

import pytest

from conftest import make_video
from boothsync.edit import people
from boothsync.project.models import Framing
from boothsync.edit.people import Box, load_people

from test_api import (  # noqa: F401  (fixtures + helpers)
    all_recs, client, import_and_wait_proxies, new_camera, new_project, project, wait_for,
)


@pytest.fixture
def fake_vision(monkeypatch):
    calls = []

    def detect(frame):
        calls.append(frame.shape)
        return [Box(x=0.45, w=0.12, h=0.3, conf=0.9)]

    monkeypatch.setattr(people, "detect", detect)
    return calls


def _people_jobs(client, pid):
    return [j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["kind"] == "people"]


def _settled(client, pid):
    return all(j["status"] not in ("queued", "running") for j in _people_jobs(client, pid))


def _framing(client, pid):
    r = client.get(f"/api/projects/{pid}/framing")
    assert r.status_code == 200, r.text
    return r.json()


def test_framing_defaults_then_patch_merges(client):
    pid = new_project(client)
    a, b = new_camera(client, pid), new_camera(client, pid)
    assert _framing(client, pid) == {
        "framing": {a: {"mode": "fixed", "x": 0.5}, b: {"mode": "fixed", "x": 0.5}},
        "people": {a: "none", b: "none"},
        "frame": [1080, 1920],
    }
    r = client.patch(f"/api/projects/{pid}/framing", json={a: {"x": 0.3}})
    assert r.status_code == 200, r.text
    assert r.json()["framing"][a] == {"mode": "fixed", "x": 0.3}
    r = client.patch(f"/api/projects/{pid}/framing", json={a: {"mode": "follow"}, b: {"x": 0.7}})
    assert r.json()["framing"] == {a: {"mode": "follow", "x": 0.3}, b: {"mode": "fixed", "x": 0.7}}
    assert _framing(client, pid)["framing"] == r.json()["framing"]
    assert project(client, pid)["vertical_framing"][a] == {"mode": "follow", "x": 0.3}


@pytest.mark.parametrize("body,error", [
    ({"nope": {"x": 0.2}}, "unknown_camera"),
    (None, "invalid_framing"),
    ([1], "invalid_framing"),
])
def test_patch_rejects_body(client, body, error):
    pid = new_project(client)
    cam = new_camera(client, pid)
    r = client.patch(f"/api/projects/{pid}/framing", json=body)
    assert r.status_code == 400 and r.json()["error"] == error, r.text
    assert _framing(client, pid)["framing"][cam] == {"mode": "fixed", "x": 0.5}  # nothing stored


@pytest.mark.parametrize("bad", [{"x": 1.5}, {"x": -0.1}, {"mode": "wobble"}, {"y": 0.1}, 3])
def test_patch_rejects_value(client, bad):
    pid = new_project(client)
    cam = new_camera(client, pid)
    r = client.patch(f"/api/projects/{pid}/framing", json={cam: bad})
    assert r.status_code == 400 and r.json()["error"] == "invalid_framing", r.text
    assert _framing(client, pid)["framing"][cam] == {"mode": "fixed", "x": 0.5}


def test_patch_all_or_nothing(client):
    pid = new_project(client)
    cam = new_camera(client, pid)
    r = client.patch(f"/api/projects/{pid}/framing", json={cam: {"x": 0.2}, "nope": {"x": 0.2}})
    assert r.status_code == 400
    assert _framing(client, pid)["framing"][cam]["x"] == 0.5


def test_unknown_project_is_404(client):
    assert client.get("/api/projects/nope/framing").status_code == 404


def test_find_people_queues_one_job_per_recording(client, tmp_path, fake_vision):
    pid = new_project(client)
    cam = new_camera(client, pid)
    other = new_camera(client, pid)
    clips = [make_video(tmp_path, n, seconds=1.0) for n in ("a.mp4", "b.mp4")]
    import_and_wait_proxies(client, pid, cam, clips)
    recs = all_recs(project(client, pid))
    assert len(recs) == 2
    r = client.post(f"/api/projects/{pid}/framing/{cam}/find-people")
    assert r.status_code == 200, r.text
    assert sorted(j["target"] for j in r.json()["jobs"]) == sorted(x["id"] for x in recs)
    wait_for(lambda: _settled(client, pid), "people jobs")
    assert [j["status"] for j in _people_jobs(client, pid)] == ["done", "done"]
    pdir = client.app.state.store.project_dir(pid)
    for rec in recs:
        pa = load_people(pdir, rec["id"], rec["proxy_path"])
        assert pa is not None and pa.samples[0] == [Box(x=0.45, w=0.12, h=0.3, conf=0.9)]
    assert _framing(client, pid)["people"] == {cam: "done", other: "none"}
    # done ones are skipped
    r = client.post(f"/api/projects/{pid}/framing/{cam}/find-people")
    assert r.json()["jobs"] == []
    # the samples, for the UI's own follow path
    s = client.get(f"/api/projects/{pid}/people/{recs[0]['id']}")
    assert s.status_code == 200 and s.json()["rate"] == 4.0
    assert s.json()["samples"][0] == [{"x": 0.45, "w": 0.12, "h": 0.3, "conf": 0.9}]
    # a replaced proxy makes them stale
    future = os.stat(recs[0]["proxy_path"]).st_mtime + 10
    os.utime(recs[0]["proxy_path"], (future, future))
    s = client.get(f"/api/projects/{pid}/people/{recs[0]['id']}")
    assert s.status_code == 404 and s.json()["error"] == "no_people"
    assert _framing(client, pid)["people"][cam] == "none"
    r = client.post(f"/api/projects/{pid}/framing/{cam}/find-people")
    assert [j["target"] for j in r.json()["jobs"]] == [recs[0]["id"]]
    wait_for(lambda: _settled(client, pid), "re-run")
    assert _framing(client, pid)["people"][cam] == "done"


def test_a_recording_without_a_proxy_file_does_not_hold_the_camera_back(client, tmp_path, fake_vision):
    pid = new_project(client)
    cam = new_camera(client, pid)
    clips = [make_video(tmp_path, n, seconds=1.0) for n in ("a.mp4", "b.mp4")]
    import_and_wait_proxies(client, pid, cam, clips)
    have, gone = all_recs(project(client, pid))
    os.remove(gone["proxy_path"])  # find-people skips it, so the status must not wait for it
    r = client.post(f"/api/projects/{pid}/framing/{cam}/find-people")
    assert [j["target"] for j in r.json()["jobs"]] == [have["id"]] and r.json()["no_proxy"] == [gone["id"]]
    wait_for(lambda: _settled(client, pid), "people jobs")
    assert _framing(client, pid)["people"][cam] == "done"
    os.remove(have["proxy_path"])  # no proxy file at all: nothing to queue, and the answer says why
    r = client.post(f"/api/projects/{pid}/framing/{cam}/find-people")
    assert r.json() == {"jobs": [], "no_proxy": [have["id"], gone["id"]]}
    assert _framing(client, pid)["people"][cam] == "none"


def test_find_people_failed_and_running(client, tmp_path, monkeypatch):
    import threading

    gate = threading.Event()

    def stuck(frame):
        gate.wait(10)
        raise RuntimeError("Vision failed")

    monkeypatch.setattr(people, "detect", stuck)
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [make_video(tmp_path, "a.mp4", seconds=1.0)])
    client.post(f"/api/projects/{pid}/framing/{cam}/find-people")
    wait_for(lambda: _framing(client, pid)["people"][cam] == "running", "running")
    assert client.post(f"/api/projects/{pid}/framing/{cam}/find-people").json()["jobs"] == []  # one at a time
    gate.set()
    wait_for(lambda: _framing(client, pid)["people"][cam] == "failed", "failed")
    d = client.app.state.store.project_dir(pid) / "analysis" / "people"
    assert not d.exists() or list(d.iterdir()) == []
    # retry runs it again through the same submit
    job = _people_jobs(client, pid)[0]
    monkeypatch.setattr(people, "detect", lambda f: [])
    r = client.post(f"/api/jobs/{job['id']}/retry")
    assert r.status_code == 200, r.text
    wait_for(lambda: _framing(client, pid)["people"][cam] == "done", "done after retry")


def test_find_people_unknown_camera(client):
    pid = new_project(client)
    r = client.post(f"/api/projects/{pid}/framing/nope/find-people")
    assert r.status_code == 404 and r.json()["error"] == "unknown_camera"


def test_people_samples_missing(client, tmp_path):
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [make_video(tmp_path, "a.mp4", seconds=1.0)])
    rec = all_recs(project(client, pid))[0]
    r = client.get(f"/api/projects/{pid}/people/{rec['id']}")
    assert r.status_code == 404 and r.json()["error"] == "no_people"
    assert client.get(f"/api/projects/{pid}/people/nope").status_code == 404


def test_people_status_parses_each_file_once(client, tmp_path, fake_vision, monkeypatch):
    from boothsync.api import services

    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [make_video(tmp_path, n, seconds=1.0) for n in ("a.mp4", "b.mp4")])
    client.post(f"/api/projects/{pid}/framing/{cam}/find-people")
    wait_for(lambda: _settled(client, pid), "people jobs")
    calls = []
    real = services.people_mod.load_people

    def counting(*a, **kw):
        calls.append(a[1])
        return real(*a, **kw)

    monkeypatch.setattr(services.people_mod, "load_people", counting)
    assert _framing(client, pid)["people"][cam] == "done"
    first = len(calls)
    assert first <= 2
    assert _framing(client, pid)["people"][cam] == "done"
    client.patch(f"/api/projects/{pid}/framing", json={cam: {"x": 0.4}})
    assert len(calls) == first  # nothing re-parsed
    rec = all_recs(project(client, pid))[0]
    future = os.stat(rec["proxy_path"]).st_mtime + 10
    os.utime(rec["proxy_path"], (future, future))
    assert _framing(client, pid)["people"][cam] == "none"  # a changed proxy is looked at again
    assert calls[first:] == [rec["id"]]


def test_this_is_the_dj(client, tmp_path, monkeypatch):
    """A pick is kept with the camera's framing, moves who is followed, and is forgotten with an empty list."""
    monkeypatch.setattr(people, "detect", lambda f: [Box(x=x, w=0.12, h=h, conf=0.9, y=0.5, fx=x, fy=0.4)
                                                     for x, h in ((0.3, 0.6), (0.7, 0.4))])
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [make_video(tmp_path, "a.mp4", seconds=2.0)])
    rec = all_recs(project(client, pid))[0]["id"]
    client.post(f"/api/projects/{pid}/framing/{cam}/find-people")
    wait_for(lambda: _settled(client, pid), "people jobs")

    def followed():
        s = client.get(f"/api/projects/{pid}/people/{rec}").json()
        assert s["lag"] == people.LAG_S and len(s["track"]) == len(s["samples"])
        return {t[0] for t in s["track"]}

    assert followed() == {0.3}
    pick = {"rec_id": rec, "t": 1.0, "x": 0.71, "y": 0.4}
    r = client.patch(f"/api/projects/{pid}/framing", json={cam: {"mode": "follow", "dj": [pick]}})
    assert r.json()["framing"][cam] == {"mode": "follow", "x": 0.5, "dj": [pick]}
    assert followed() == {0.7}
    r = client.patch(f"/api/projects/{pid}/framing", json={cam: {"x": 0.4}})  # the pick stays
    assert r.json()["framing"][cam]["dj"] == [pick]
    assert client.patch(f"/api/projects/{pid}/framing", json={cam: {"dj": [{**pick, "x": 2}]}}).status_code == 400
    r = client.patch(f"/api/projects/{pid}/framing", json={cam: {"dj": []}})
    assert r.json()["framing"][cam] == {"mode": "follow", "x": 0.4}
    assert followed() == {0.3}


def test_a_project_saved_before_the_picks_loads_and_saves_the_same():
    old = {"mode": "follow", "x": 0.549}
    f = Framing.model_validate(old)
    assert f.dj == [] and f.model_dump(mode="json") == old


def test_people_found_before_poses_were_kept_are_found_again_on_open(client, tmp_path, fake_vision, monkeypatch):
    """An older BoothSync's boxes have no body poses: opening the project looks again in the background,
    and the camera stays "done" (the old boxes serve) the whole time."""
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [make_video(tmp_path, "a.mp4", seconds=1.0)])
    client.post(f"/api/projects/{pid}/framing/{cam}/find-people")
    wait_for(lambda: _settled(client, pid) and _framing(client, pid)["people"][cam] == "done", "people jobs")
    rec = all_recs(project(client, pid))[0]
    pdir = client.app.state.store.project_dir(pid)
    old = load_people(pdir, rec["id"], rec["proxy_path"])
    assert old.poses is not None
    people.save_people(pdir, old.model_copy(update={"poses": None}))  # as an older BoothSync saved it
    svc = client.app.state.services
    before = len(_people_jobs(client, pid))
    monkeypatch.setenv("BOOTHSYNC_AUTO_PEOPLE", "1")
    svc._people_refreshed.discard(pid)
    project(client, pid)  # opening it
    wait_for(lambda: len(_people_jobs(client, pid)) > before, "the refresh is queued")
    assert _framing(client, pid)["people"][cam] == "done"
    wait_for(lambda: _settled(client, pid), "the refresh")
    assert load_people(pdir, rec["id"], rec["proxy_path"]).poses is not None
    project(client, pid)  # once per project: opening again queues nothing
    assert len(_people_jobs(client, pid)) == before + 1


def test_people_found_before_the_gaps_were_traced_only_get_the_trace(client, tmp_path, fake_vision, monkeypatch):
    """Boxes and poses are there already: opening the project traces the DJ through the gaps, without looking at
    every frame again."""
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [make_video(tmp_path, "a.mp4", seconds=1.0)])
    client.post(f"/api/projects/{pid}/framing/{cam}/find-people")
    wait_for(lambda: _settled(client, pid) and _framing(client, pid)["people"][cam] == "done", "people jobs")
    rec = all_recs(project(client, pid))[0]
    pdir = client.app.state.store.project_dir(pid)
    old = load_people(pdir, rec["id"], rec["proxy_path"])
    assert old.traced
    people.save_people(pdir, old.model_copy(update={"traced": False}))
    monkeypatch.setattr(people, "analyze_people", lambda *a, **k: pytest.fail("looked at every frame again"))
    monkeypatch.setenv("BOOTHSYNC_AUTO_PEOPLE", "1")
    client.app.state.services._people_refreshed.discard(pid)
    project(client, pid)
    wait_for(lambda: load_people(pdir, rec["id"], rec["proxy_path"]).traced, "the trace")
    wait_for(lambda: _settled(client, pid), "the job")
    assert load_people(pdir, rec["id"], rec["proxy_path"]).samples == old.samples


def test_where_the_dj_is_now(client, tmp_path, fake_vision, monkeypatch):
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [make_video(tmp_path, "a.mp4", seconds=1.0)])
    rec = all_recs(project(client, pid))[0]["id"]
    at = lambda: client.get(f"/api/projects/{pid}/people/{rec}/dj", params={"t": 0.5})  # noqa: E731
    assert at().status_code == 404 and at().json()["error"] == "no_people"
    client.post(f"/api/projects/{pid}/framing/{cam}/find-people")
    wait_for(lambda: _settled(client, pid) and _framing(client, pid)["people"][cam] == "done", "people jobs")
    assert at().status_code == 200 and at().json()["x"] == pytest.approx(0.45, abs=0.01)


def test_where_a_dj_who_is_never_seen_is(client, tmp_path, monkeypatch):
    monkeypatch.setattr(people, "detect", lambda frame: [])
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [make_video(tmp_path, "a.mp4", seconds=1.0)])
    rec = all_recs(project(client, pid))[0]["id"]
    client.post(f"/api/projects/{pid}/framing/{cam}/find-people")
    wait_for(lambda: _settled(client, pid) and _framing(client, pid)["people"][cam] == "done", "people jobs")
    r = client.get(f"/api/projects/{pid}/people/{rec}/dj", params={"t": 0.5})
    assert r.status_code == 404 and r.json()["error"] == "no_dj"
