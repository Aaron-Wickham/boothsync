"""Undo on Import: what a DELETE hands over puts everything back as it was, and an import can be taken back."""
from __future__ import annotations

import threading

import pytest

from boothsync.api import services as services_mod
from boothsync.api.removed import Removed, put_back, take_out
from boothsync.api.services import review_camera_of
from boothsync.project.models import (Camera, ColourLook, Grade, LightStretch, MediaInfo, Project, Recording, RoomSound, SyncReason, SyncResult)
from test_api import client, media  # noqa: F401 (fixtures)
from test_api import _live, all_recs, import_and_wait_proxies, new_camera, new_project, project, wait_for


def _rec(rid: str, s: float = 60.0) -> Recording:
    return Recording(id=rid, files=[f"/v/{rid}.MP4"], duration_s=s, media=[])


def _at(t: float, **over) -> SyncResult:
    return SyncResult(**{"status": "ok", "offset_s": t, "drift_ppm": 0.0, "confidence": 0.9, **over})


def _set() -> Project:
    p = Project(id="p", name="Set", created_at="2026-12-28T10:00:00Z",
                cameras=[Camera(id="a", label="GoPro 1", role="wide", recordings=[_rec("a1"), _rec("a2"), _rec("a3")]),
                         Camera(id="b", label="GoPro 2", mic_distance_m=3.0, recordings=[_rec("b1")]),
                         Camera(id="c", label="Pocket")],
                room_sounds=[RoomSound(id="h5", label="H5", recordings=[_rec("z1")]), RoomSound(id="h6", label="H6", recordings=[_rec("z2"), _rec("z3")])],
                sync={"a1": _at(0.0), "a2": _at(30.0), "a3": _at(200.0, nudge_s=0.02, decision_rev=1), "b1": _at(5.0), "z1": _at(1.0), "z2": _at(2.0), "z3": _at(90.0)})
    review_camera_of(p, "a1")  # a1 and a2 overlap
    p.sync["b1"].reasons.append(SyncReason(code="clock_disagrees", short="x", detail="x", level="info", ref_recording_id="a2"))
    p.grade.cameras["b"] = Grade(exposure=0.4)
    p.grade.looks["b"] = ColourLook(name="natural")
    p.grade.lights = [LightStretch(start=0.0), LightStretch(start=60.0, cameras={"b": Grade(exposure=-0.2), "a": Grade()})]
    p.grade.unlit = ["b"]
    p.export_settings.room_camera_id = "h5"
    p.clip_crowd.camera_id = "h5"
    return p


@pytest.mark.parametrize("row, rec", [("a", None), ("b", None), ("c", None), ("h5", None), ("h6", None),
                                      ("a", "a1"), ("a", "a2"), ("a", "a3"), ("b", "b1"), ("h5", "z1"), ("h6", "z3")])
def test_out_and_back_is_the_same_project(row, rec):
    p = _set()
    was = p.model_dump(mode="json")
    out = take_out(p, row, rec, review_camera_of)
    gone = [rec] if rec else [r["id"] for c in [*was["cameras"], *was["room_sounds"]] if c["id"] == row for r in c["recordings"]]
    now = p.model_dump(mode="json")
    assert now != was and not set(gone) & set(now["sync"]) and not any(g in str(now["sync"]) for g in gone)
    assert put_back(p, Removed.model_validate_json(out.model_dump_json()), review_camera_of) == gone  # over the wire and back
    assert p.model_dump(mode="json") == was


def test_several_go_back_last_first():
    p = _set()
    was = p.model_dump(mode="json")
    outs = [take_out(p, "h6", "z2", review_camera_of), take_out(p, "h6", "z3", review_camera_of), take_out(p, "a", None, review_camera_of)]
    assert [r.id for r in p.room_sounds] == ["h5"]
    for o in reversed(outs):
        put_back(p, o, review_camera_of)
    assert p.model_dump(mode="json") == was


def test_what_was_decided_meanwhile_stays():
    p = _set()
    out = take_out(p, "a", "a1", review_camera_of)
    p.sync["a2"] = _at(31.0, decision_rev=4)
    put_back(p, out, review_camera_of)
    assert p.sync["a2"].offset_s == 31.0 and p.sync["a2"].decision_rev == 4
    # and one that was added again by hand isn't added twice
    q = _set()
    out = take_out(q, "b", None, review_camera_of)
    q.cameras[0].recordings.append(_rec("b1"))
    assert put_back(q, out, review_camera_of) == []
    assert [[r.id for r in c.recordings] for c in q.cameras] == [["a1", "a2", "a3", "b1"], [], []]


def test_a_removed_camera_comes_back_over_the_api(client, media):
    _, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid, label="Booth cam")
    new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    wait_for(lambda: not _live(client, pid), "jobs idle")
    was = project(client, pid)
    removed = client.delete(f"/api/projects/{pid}/cameras/{cam}").json()["removed"]
    assert len(project(client, pid)["cameras"]) == 1
    r = client.post(f"/api/projects/{pid}/put-back", json={"removed": [removed]})
    assert r.status_code == 200 and r.json()["recordings"] == [all_recs(was)[0]["id"]]
    assert project(client, pid)["cameras"] == was["cameras"]
    assert client.delete(f"/api/projects/{pid}/recordings/nope").status_code == 404


def test_a_preview_that_was_still_being_made_starts_again(client, media, monkeypatch):
    _, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    wait_for(lambda: not _live(client, pid), "jobs idle")
    rid = all_recs(project(client, pid))[0]["id"]
    svc = client.app.state.services
    svc.mutate(pid, lambda p: setattr(p.cameras[0].recordings[0], "proxy_path", "/gone.mp4"))
    removed = client.delete(f"/api/projects/{pid}/recordings/{rid}").json()["removed"]
    asked = []
    monkeypatch.setattr(svc, "submit_proxy", lambda _p, r, *a, **k: asked.append(r))
    client.post(f"/api/projects/{pid}/put-back", json={"removed": [removed]})
    assert asked == [rid]


def test_an_import_is_taken_back_and_added_again(client, media):
    _, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid)
    job = client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [str(clip)]}).json()
    wait_for(lambda: all_recs(project(client, pid)) and not _live(client, pid), "imported")
    was = project(client, pid)
    out = client.post(f"/api/projects/{pid}/imports/{job['id']}/undo").json()["removed"]
    assert len(out) == 1 and all_recs(project(client, pid)) == [] and len(project(client, pid)["cameras"]) == 1
    assert clip.is_file()
    client.post(f"/api/projects/{pid}/put-back", json={"removed": out})
    assert project(client, pid)["cameras"] == was["cameras"]
    assert client.post(f"/api/projects/{pid}/imports/nope/undo").status_code == 404
    other = new_project(client, "Other")
    assert client.post(f"/api/projects/{other}/imports/{job['id']}/undo").status_code == 404


def test_an_import_taken_back_while_it_reads_adds_nothing(client, media, monkeypatch):
    _, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid)
    reading, go_on = threading.Event(), threading.Event()
    real = services_mod.group_recordings

    def slow(*a, **k):
        reading.set()
        go_on.wait(30)
        return real(*a, **k)

    monkeypatch.setattr(services_mod, "group_recordings", slow)
    job = client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [str(clip)]}).json()
    assert reading.wait(30)
    assert client.post(f"/api/projects/{pid}/imports/{job['id']}/undo").json()["removed"] == []
    go_on.set()
    svc = client.app.state.services
    wait_for(lambda: svc.jobs.get(job["id"]).status == "cancelled", "the import stopped")
    assert all_recs(project(client, pid)) == []


def test_a_room_sound_says_what_it_added(client, media, tmp_path):
    from conftest import make_wav, noise_bursts

    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(media[0])})
    wav = make_wav(tmp_path, "ZOOM0009.wav", noise_bursts(4, 48000, 9))
    got = client.post(f"/api/projects/{pid}/sounds", json={"paths": [str(wav)]}).json()
    room = project(client, pid)["room_sounds"][0]
    assert got["added"] == [room["recordings"][0]["id"]]
    out = client.delete(f"/api/projects/{pid}/recordings/{got['added'][0]}").json()["removed"]
    assert project(client, pid).get("room_sounds", []) == []
    client.post(f"/api/projects/{pid}/put-back", json={"removed": [out]})
    assert [r["id"] for r in project(client, pid)["room_sounds"]] == [room["id"]]
