"""One set's settings on the others, through the API: cuts that are there stay and still export, and it can all be taken back."""
from __future__ import annotations

import shutil
import threading

import pytest

from boothsync.api import carry as carry_api
from boothsync.project.grading import AutoGrade, Grade
from boothsync.project.models import Camera, Event, EventSet, FromEvent, LightStretch, Recording, SyncResult
from boothsync.project.sync_state import master_stamp

from test_api import client, media, new_project, project, wait_idle  # noqa: F401
from test_api_analysis import fake, wait_status, with_master  # noqa: F401
from test_export_full_set import _media


@pytest.fixture
def sets(client, media, fake):  # noqa: F811
    """Two sets of one night with the same two cameras, each with its cuts and two clips that have their own."""
    svc, out = client.app.state.services, []
    for i, name in enumerate(("Browny", "Marisol")):
        pid = with_master(client, media[0], name=name)
        wait_status(client, pid, "ready")

        def fill(p, i=i):
            p.from_event = FromEvent(event_id="ev", event_name="Night", set_id=f"s{i}", order=i, zero_s=0, end_s=240, from_s=0)
            for k in "ab":
                m = _media(f"{k}.mp4", 400)
                p.cameras.append(Camera(id=k, label=f"Cam {k}", recordings=[Recording(id=f"{k}0", files=[m.path], media=[m], duration_s=400)]))
                p.sync[f"{k}0"] = SyncResult(offset_s=-20.0, drift_ppm=0, confidence=0.9, status="ok", **master_stamp(p.master_audio))

        svc.mutate(pid, fill)
        at = f"/api/projects/{pid}"
        assert client.post(f"{at}/edit/generate", json={}).status_code == 200
        clips = client.patch(f"{at}/clips", json={"ops": [{"op": "add_span", "start": 40, "end": 70}, {"op": "add_span", "start": 90, "end": 120}]}).json()["clips"]
        for c in clips:
            assert client.post(f"{at}/clips/{c['id']}/edit/generate", json={"copy": True}).status_code == 200
        out.append(pid)
    return out


def cuts(client, pid):  # noqa: F811
    at = f"/api/projects/{pid}"
    edits = [client.get(f"{at}/edit").json()] + [client.get(f"{at}/clips/{c['id']}/edit").json() for c in project(client, pid)["clips"]]
    assert {e["status"] for e in edits} == {"ready"}, [e["status"] for e in edits]
    return [[(s["start"], s["end"], s["camera_id"], s["locked"]) for s in e["edit"]["shots"]] for e in edits]


def give(client, sets, groups, to=None):  # noqa: F811
    r = client.post(f"/api/projects/{sets[0]}/carry", json={"to": to or sets[1:], "groups": groups})
    assert r.status_code == 200, r.text
    return r.json()


def set_up(client, pid):  # noqa: F811
    def put(p):
        p.edit_settings.energy, p.edit_settings.plan = 2, "crowd"
        p.effect_settings.drop_in = "flash"
        p.grade.cameras = {"a": Grade(exposure=0.5)}
        p.cameras[0].role, p.cameras[0].motion = "booth", "gimbal"
        p.sync["a0"] = p.sync["a0"].model_copy(update={"nudge_s": 0.08, "decision_rev": 1})

    client.app.state.services.mutate(pid, put)


ALL = ["color", "cuts", "motion", "sound", "export", "cameras"]


def test_cuts_that_are_there_stay_and_still_export(client, sets):  # noqa: F811
    other, svc = sets[1], client.app.state.services
    was = cuts(client, other)
    set_up(client, sets[0])
    assert give(client, sets, ALL) == {"done": [{"id": other, "name": "Marisol", "kept_cuts": True}], "failed": []}
    p = project(client, other)
    assert (p["edit_settings"]["energy"], p["effect_settings"]["drop_in"], p["cameras"][0]["role"], p["sync"]["a0"]["nudge_s"]) == (2, "flash", "booth", 0.08)
    assert cuts(client, other) == was
    es = client.app.state.edit
    for clip in [None, *(c["id"] for c in p["clips"])]:
        es.current(other, clip)  # 409 when it couldn't be exported
    # the motion is the new one on the cuts that were there
    assert svc.load(other).effect_settings.drop_in == "flash"
    # Re-cut uses the new settings
    assert client.post(f"/api/projects/{other}/edit/generate", json={"keep_seed": True}).status_code == 200
    assert cuts(client, other)[0] != was[0]


def test_an_edit_that_was_out_of_date_stays_so(client, sets):  # noqa: F811
    other, es = sets[1], client.app.state.edit
    clip = project(client, other)["clips"][0]["id"]
    client.app.state.services.mutate(other, lambda p: setattr(p.cameras[0], "role", "crowd"))
    c = es.context(other, clip)
    assert es._read(c)[0].inputs_hash != c.hash
    set_up(client, sets[0])
    give(client, sets, ["cuts"])
    c = es.context(other, clip)
    assert es._read(c)[0].inputs_hash != c.hash


def test_undo_puts_back_the_very_same_project(client, sets):  # noqa: F811
    other = sets[1]
    file = client.app.state.services.store.project_dir(other) / "project.json"
    was, before = cuts(client, other), file.read_bytes()
    set_up(client, sets[0])
    at = f"/api/projects/{other}/carry"
    assert client.get(at).json()["undo"] is None
    assert client.post(f"{at}/undo", json={}).json()["error"] == "nothing_to_undo"
    give(client, sets, ALL)
    assert client.get(at).json()["undo"] == {"from_name": "Browny"}
    assert file.read_bytes() != before
    assert client.post(f"{at}/undo", json={}).status_code == 200
    assert file.read_bytes() == before and cuts(client, other) == was and client.get(at).json()["undo"] is None


def test_undo_asks_when_something_was_changed_since(client, sets):  # noqa: F811
    other = sets[1]
    set_up(client, sets[0])
    give(client, sets, ALL)
    at = f"/api/projects/{other}"
    assert client.patch(f"{at}/cameras/a", json={"role": "wide"}).status_code == 200
    r = client.post(f"{at}/carry/undo", json={})
    assert r.status_code == 409 and r.json()["error"] == "changed_since"
    assert project(client, other)["cameras"][0]["role"] == "wide"
    assert client.post(f"{at}/carry/undo", json={"sure": True}).status_code == 200
    assert project(client, other)["cameras"][0]["role"] != "wide"


def test_undo_takes_back_a_recut_too(client, sets):  # noqa: F811
    other, at = sets[1], f"/api/projects/{sets[1]}"
    was = cuts(client, other)
    set_up(client, sets[0])
    assert client.post(f"{at}/carry/recut").status_code == 409
    give(client, sets, ALL)
    for _ in range(2):
        assert client.post(f"{at}/carry/recut").status_code == 200
    assert cuts(client, other)[0] != was[0]
    assert client.post(f"{at}/carry/undo", json={}).status_code == 200
    assert cuts(client, other) == was
    # cuts changed by hand since are somebody's work: they stay
    give(client, sets, ALL)
    assert client.post(f"{at}/carry/recut").status_code == 200
    s = cuts(client, other)[0][3]
    assert client.patch(f"{at}/edit/shots", json={"ops": [{"op": "lock", "start": s[0], "end": s[1]}]}).status_code == 200
    mine = cuts(client, other)
    assert client.post(f"{at}/carry/undo", json={}).status_code == 200
    assert cuts(client, other) == mine


@pytest.mark.parametrize("what", ["record", "project"])
def test_a_full_disk_leaves_the_set_as_it_was(client, sets, monkeypatch, what):  # noqa: F811
    other, svc = sets[1], client.app.state.services
    was, before = cuts(client, other), svc.load(other)
    set_up(client, sets[0])

    def full(*_a):
        raise OSError(28, "No space left on device")

    with monkeypatch.context() as m:
        m.setattr(*((carry_api.c, "remember", full) if what == "record" else (svc.store, "save", full)))
        out = give(client, sets, ALL)
    assert out["done"] == [] and len(out["failed"]) == 1
    assert svc.load(other) == before and cuts(client, other) == was
    assert client.get(f"/api/projects/{other}/carry").json()["undo"] is None


def test_light_found_too_late_is_left_out(client, sets, monkeypatch):  # noqa: F811
    svc, go = client.app.state.services, threading.Event()
    own = [LightStretch(start=0), LightStretch(start=50)]
    monkeypatch.setattr(carry_api, "own_lights", lambda *_: [LightStretch(start=0), LightStretch(start=100)])

    def graded(p, lights):
        p.grade.auto, p.grade.lights = AutoGrade(), lights

    svc.mutate(sets[0], lambda p: graded(p, []))
    svc.mutate(sets[1], lambda p: graded(p, own))
    svc.jobs.submit("analyze", sets[0], None, lambda _p: go.wait(20), lane="analysis")  # its lane is busy
    give(client, sets, ["color"])
    assert client.post(f"/api/projects/{sets[1]}/carry/undo", json={}).status_code == 200
    go.set()
    wait_idle(client, sets[1])
    assert svc.load(sets[1]).grade.lights == own


def test_the_other_sets_of_the_night(client, sets):  # noqa: F811
    svc = client.app.state.services
    stranger = new_project(client, "Another night")
    got = client.get(f"/api/projects/{sets[1]}/carry").json()["sets"]
    assert [(s["id"], s["name"], s["offline"], s["has_cuts"], s["exported"]) for s in got] == [(sets[0], "Browny", False, True, False)]
    assert client.get(f"/api/projects/{stranger}/carry").status_code == 409
    out = give(client, sets, ["cuts"], [stranger, sets[0]])
    assert out["done"] == [] and [f["id"] for f in out["failed"]] == [stranger, sets[0]]
    # one whose drive is away is there, can't be changed, and doesn't stop the others
    event = new_project(client, "Night")
    svc.mutate(event, lambda p: setattr(p, "event", Event(sets=[EventSet(id=f"s{i}", name="x", start=i, end=i + 1, project_id=x) for i, x in enumerate(sets)])))
    for x in sets:
        svc.mutate(x, lambda p: setattr(p.from_event, "event_id", event))
    third = with_master(client, svc.load(sets[0]).master_audio.path, name="Closer")
    svc.mutate(third, lambda p: setattr(p, "from_event", FromEvent(event_id=event, event_name="Night", set_id="s2", order=2, zero_s=0, end_s=240)))
    folder = svc.store.project_dir(sets[1])
    shutil.move(folder, folder.with_name("away"))
    got = client.get(f"/api/projects/{sets[0]}/carry").json()["sets"]
    assert [(s["id"], s["offline"]) for s in got] == [(sets[1], True), (third, False)]
    out = give(client, sets, ["cuts"], [sets[1], third])
    assert [d["id"] for d in out["done"]] == [third] and [(f["name"], bool(f["detail"])) for f in out["failed"]] == [("Marisol", True)]


def test_color_files_come_along(client, sets, tmp_path):  # noqa: F811
    cube = tmp_path / "Night.cube"
    cube.write_text("LUT_3D_SIZE 2\n" + "".join(f"{r} {g} {b}\n" for b in (0, 0.9) for g in (0, 1) for r in (0, 1)))
    from boothsync import look_files
    from boothsync.project.grading import ColourFile
    from boothsync.project.models import ColourLook

    svc = client.app.state.services
    added = look_files.add(svc.store.project_dir(sets[0]), cube)

    def put(p):
        p.colour_files, p.colour_look = [ColourFile(id=added.id, name=added.name)], ColourLook(name="file", file=added.id)

    svc.mutate(sets[0], put)
    give(client, sets, ["color"])
    there = svc.store.project_dir(sets[1])
    assert look_files.table_path(there, added.id).is_file() and not look_files.missing(there, added.id)
    assert project(client, sets[1])["colour_look"]["file"] == added.id
    assert client.post(f"/api/projects/{sets[1]}/carry/undo", json={}).status_code == 200
    assert svc.load(sets[1]).colour_files == []


def test_each_set_looks_for_its_own_light(client, sets, monkeypatch):  # noqa: F811
    svc, asked = client.app.state.services, []
    found = [LightStretch(start=0), LightStretch(start=100, cameras={"a": Grade(exposure=0.3)})]
    monkeypatch.setattr(carry_api, "own_lights", lambda es, svc, pid: asked.append(pid) or found)
    give(client, sets, ["color"])
    wait_idle(client, sets[1])
    assert asked == []  # the first set never looked for any
    svc.mutate(sets[0], lambda p: setattr(p.grade, "auto", AutoGrade()))
    give(client, sets, ["color"])
    wait_idle(client, sets[1])
    assert asked == sets[1:] and svc.load(sets[1]).grade.lights == found
    assert client.post(f"/api/projects/{sets[1]}/carry/undo", json={}).status_code == 200  # the light found since counts as copied
    assert svc.load(sets[1]).grade.lights == [] and svc.load(sets[1]).grade.auto is None


def test_a_camera_filmed_another_way_gets_its_preview_again(client, sets, monkeypatch):  # noqa: F811
    svc, again = client.app.state.services, []
    monkeypatch.setattr(svc, "remake_stale_previews", lambda pid, cam: again.append((pid, cam)) or [])
    svc.mutate(sets[0], lambda p: setattr(p.cameras[1].recordings[0], "color_override", "gp_log"))
    give(client, sets, ["color"])
    assert again == [(sets[1], "b")]
