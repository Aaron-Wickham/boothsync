"""The steps' done marks by the engine's own rules (boothsync.api.steps): the app bar's before the Timeline
has loaded, and the Projects home's card, which must say the same."""
from __future__ import annotations

from boothsync.api.steps import footage_steps

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import clock, rig, url  # noqa: F401
from test_home import live  # noqa: F401


def steps(client, pid):
    r = client.get(f"/api/projects/{pid}/steps")
    assert r.status_code == 200, r.text
    return r.json()


def home(client, pid):
    return next(p for p in client.get("/api/projects").json() if p["id"] == pid)["home"]


def test_the_marks_follow_the_edit_and_the_export_and_the_home_says_the_same(client, live, clock):
    pid = live[0]
    before = steps(client, pid)
    assert "cuts" not in before["done"] and "export" not in before["done"]
    gen(client, pid)
    made = steps(client, pid)
    assert {"cuts", "motion", "colour"} <= set(made["done"]) and "export" not in made["done"]
    assert client.post(url(pid, "/premiere")).status_code == 200
    out = steps(client, pid)
    assert "export" in out["done"] and client.get(url(pid)).json()["done"] is True
    assert home(client, pid)["steps"] == out["done"]
    assert ("clips" in out["done"]) is False  # no clip yet
    # a setting changed since: the file is no longer the edit's, here and on the home
    client.patch(url(pid, "/settings"), json={"picture_fade_s": 2.0})
    assert client.get(url(pid)).json()["done"] is False
    assert "export" not in steps(client, pid)["done"] and "export" not in home(client, pid)["steps"]


def test_drops_waits_for_every_answer(client, live):
    pid = live[0]
    s = steps(client, pid)
    assert s["drops_todo"] is not None
    assert ("drops" in s["done"]) == (s["drops_todo"] == 0)


def test_import_and_sync_follow_the_sync_results(client, live):
    pid = live[0]
    p = client.app.state.services.load(pid)
    recs = [r for c in p.cameras for r in c.recordings]
    for r in recs:
        r.offline, r.proxy_path = False, r.proxy_path or "/x.mp4"
    assert footage_steps(p, []) == {"import": True, "sync": True}
    recs[0].proxy_path = None  # until there is one, its own files are watched
    assert footage_steps(p, [])["import"] is True
    codec, recs[0].media[0].video_codec = recs[0].media[0].video_codec, "prores"
    assert footage_steps(p, [])["import"] is False
    recs[0].media[0].video_codec, recs[0].proxy_path = codec, "/x.mp4"
    p.sync[recs[0].id] = p.sync[recs[0].id].model_copy(update={"status": "needs_review"})
    assert footage_steps(p, []) == {"import": True, "sync": False}
    p.sync[recs[0].id] = p.sync[recs[0].id].model_copy(update={"status": "pending"})
    assert footage_steps(p, []) == {"import": False, "sync": False}


def test_a_failed_recording_is_skipped_by_import_and_asked_about_by_sync():
    from types import SimpleNamespace as N

    from boothsync.api.steps import _failed
    jobs = [N(kind="proxy", target="a", status="failed"), N(kind="sync", target="b", status="failed"),
            N(kind="sync", target="c", status="failed"), N(kind="sync", target="c", status="running")]
    assert _failed(jobs) == ({"a", "b"}, {"b"})  # a newer job clears an old failure


def test_an_unknown_project_is_404(client):
    assert client.get("/api/projects/nope/steps").status_code == 404


def test_an_event_has_three_steps_and_sets_is_done_once_every_set_has_its_project(client, live):
    pid = live[0]
    assert client.put(f"/api/projects/{pid}/event", json={"sure": True}).status_code == 200
    assert "sets" not in steps(client, pid)["done"]
    one = {"id": "s1", "name": "Set 1", "start": 0, "end": 20, "cameras": {}}
    assert client.put(f"/api/projects/{pid}/event/sets", json={"sets": [one]}).status_code == 200
    s = steps(client, pid)
    assert s["drops_todo"] is None and not {"sets", "drops", "cuts", "export"} & set(s["done"])
    store = client.app.state.store
    p = store.load(pid)
    p.event.sets[0].project_id = "other"
    store.save(p)
    assert "sets" in steps(client, pid)["done"] and home(client, pid)["steps"] == steps(client, pid)["done"]
