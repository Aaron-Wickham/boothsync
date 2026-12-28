"""Auto grade through the API: what it saves, what it keeps, and taking it back."""
from __future__ import annotations

import numpy as np
import pytest

from boothsync import colour_samples, light_changes
from boothsync.auto_grade import Moment
from boothsync.colour_samples import Sampled
from boothsync.grade import Look
from boothsync.project.grading import AutoGrade, Grade

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_export import rig  # noqa: F401
from test_auto_grade import NONE, camera


@pytest.fixture
def on(client, rig, monkeypatch):
    """Two cameras that saw the same club, the second darker."""
    monkeypatch.delenv("BOOTHSYNC_AUTO_GRADE", raising=False)
    pid, a, b = rig
    svc = client.app.state.services
    svc.mutate(pid, lambda p: [r.media[0].__setattr__("width", 1920) for c in p.cameras for r in c.recordings])
    seen = {a: Sampled(Look(), camera("a").moments), b: Sampled(Look(), camera("b", exposure=-0.8).moments)}
    monkeypatch.setattr(colour_samples, "sample", lambda *_: seen)
    monkeypatch.setattr(light_changes, "find_once", lambda *_: [])
    return client, f"/api/projects/{pid}/colour", a, b, seen


def _light(view, cam):
    return view["grade"]["cameras"].get(cam, {})


def test_it_is_there_unless_switched_off(client, rig, monkeypatch):
    monkeypatch.delenv("BOOTHSYNC_AUTO_GRADE", raising=False)
    base = f"/api/projects/{rig[0]}/colour"
    assert client.get(base).json()["auto"] == {"available": True, "done": None}
    monkeypatch.setenv("BOOTHSYNC_AUTO_GRADE", "0")
    assert client.get(base).json()["auto"] == {"available": False, "done": None}
    assert client.post(f"{base}/auto", json={}).status_code == 404


def test_it_writes_each_cameras_settings_and_can_be_taken_back(on):
    client, base, a, b, _ = on
    client.patch(base.replace("/colour", "/export/colour"), json={"on": True})
    v = client.post(f"{base}/auto", json={"reference_id": a}).json()
    assert v["match"]["on"] is False and _light(v, b)["exposure"] > 0.2
    done = v["auto"]["done"]
    assert (done["reference_id"], done["chosen"]) == (a, True)
    assert [(c["camera_id"], c["state"], c["kept"]) for c in done["cameras"]] == [(a, "leads", 0), (b, "matched", 0)]
    back = client.put(f"{base}/auto", json=v["before"]).json()
    assert back["grade"]["cameras"] == {} and back["auto"]["done"] is None and back["match"]["on"] is True
    again = client.put(f"{base}/auto", json=v["after"]).json()
    assert again["grade"] == v["grade"] and again["auto"] == v["auto"] and again["match"]["on"] is False


def test_a_control_moved_since_is_kept_until_asked_to_replace_it(on):
    client, base, a, b, _ = on
    v = client.post(f"{base}/auto", json={}).json()
    wrote = _light(v, b)
    mine = wrote | {"contrast": 40.0, "wheels": {"shadows": {"x": 0.2, "y": 0, "level": 0}}}
    v = client.put(f"{base}/grade", json={"camera_id": b, "grade": mine}).json()
    kept = {c["camera_id"]: c["kept"] for c in v["auto"]["done"]["cameras"]}
    assert kept == {a: 0, b: 1}
    v = client.post(f"{base}/auto", json={}).json()
    assert _light(v, b)["contrast"] == 40 and {c["camera_id"]: c["kept"] for c in v["auto"]["done"]["cameras"]}[b] == 1
    v = client.post(f"{base}/auto", json={}).json()  # and still, the time after
    assert _light(v, b)["contrast"] == 40
    v = client.post(f"{base}/auto", json={"replace": True}).json()
    assert _light(v, b)["contrast"] == wrote["contrast"] and _light(v, b)["wheels"]["shadows"]["x"] == 0.2
    assert all(c["kept"] == 0 for c in v["auto"]["done"]["cameras"])


def test_taking_it_off_leaves_what_was_done_by_hand(on):
    client, base, _, b, _ = on
    v = client.post(f"{base}/auto", json={}).json()
    client.put(f"{base}/grade", json={"camera_id": b, "grade": _light(v, b) | {"whites": 15.0, "contrast": 40.0}})
    v = client.delete(f"{base}/auto").json()
    assert v["auto"]["done"] is None
    assert {k: x for k, x in _light(v, b).items() if x not in (0, 100, {}, []) and k != "detail"} == {"contrast": 40, "whites": 15}
    v2 = client.put(f"{base}/auto", json=v["before"]).json()
    assert v2["auto"]["done"] is not None


def test_a_level_that_was_off_is_on_again(on):
    client, base, _, b, _ = on
    client.put(f"{base}/grade", json={"camera_id": b, "grade": {"exposure": -2, "whites": 50, "off": ["light"]}})
    g = _light(client.post(f"{base}/auto", json={}).json(), b)
    assert g["off"] == [] and g["exposure"] > -1.2 and g["whites"] == 0


def _kept(view, cam):
    return {c["camera_id"]: c["kept"] for c in view["auto"]["done"]["cameras"]}[cam]


def test_light_switched_off_to_compare_loses_nothing(on):
    client, base, _, b, _ = on
    v = client.post(f"{base}/auto", json={}).json()
    mine = _light(v, b) | {"whites": 15.0, "contrast": 40.0, "off": ["light"]}
    v = client.put(f"{base}/grade", json={"camera_id": b, "grade": mine}).json()
    assert _kept(v, b) == 1
    again = client.post(f"{base}/auto", json={}).json()
    assert (_light(again, b)["contrast"], _light(again, b)["whites"], _light(again, b)["off"]) == (40, 15, [])
    client.put(f"{base}/grade", json={"camera_id": b, "grade": mine})
    g = _light(client.delete(f"{base}/auto").json(), b)
    assert (g["contrast"], g["whites"], g["off"]) == (40, 15, ["light"])


def test_everything_put_back_to_nothing_is_a_change_by_hand(on):
    client, base, _, b, _ = on
    client.post(f"{base}/auto", json={})
    v = client.put(f"{base}/grade", json={"camera_id": b, "grade": {}}).json()
    n = _kept(v, b)
    assert n > 0
    v = client.post(f"{base}/auto", json={}).json()
    assert _kept(v, b) >= n and _light(v, b).get("exposure", 0) == 0


def test_match_colour_comes_back_when_it_is_removed(on):
    client, base, *_ = on
    client.patch(base.replace("/colour", "/export/colour"), json={"on": True})
    client.post(f"{base}/auto", json={})
    assert client.post(f"{base}/auto", json={}).json()["match"]["on"] is False
    assert client.delete(f"{base}/auto").json()["match"]["on"] is True
    client.patch(base.replace("/colour", "/export/colour"), json={"on": False})
    client.post(f"{base}/auto", json={})
    assert client.delete(f"{base}/auto").json()["match"]["on"] is False


def test_it_asks_how_a_camera_was_filmed_first(on):
    client, base, a, _, _ = on
    pid = base.split("/")[3]
    client.app.state.services.mutate(pid, lambda p: p.cameras[0].recordings[0].media[0].__setattr__("color_ask", "gp_log"))
    r = client.post(f"{base}/auto", json={})
    assert r.status_code == 409 and r.json()["error"] == "how_filmed" and r.json()["camera_id"] == a


def test_nothing_to_see_and_bad_requests(on):
    client, base, a, b, seen = on
    for k in (a, b):
        seen[k] = Sampled(Look(), {})
    assert client.post(f"{base}/auto", json={}).json()["error"] == "nothing_to_see"
    assert client.post(f"{base}/auto", json={"reference_id": "nope"}).status_code == 404
    assert client.put(f"{base}/auto", json={"cameras": {}}).status_code == 400
    assert client.get(base).json()["auto"]["done"] is None


def test_what_it_did_is_no_change_to_an_export(on):
    """Only the settings are drawn; the note of who wrote them is not."""
    from boothsync.grade import saved_state

    client, base, *_ = on
    client.post(f"{base}/auto", json={})
    p = client.app.state.services.load(base.split("/")[3])
    was = saved_state(p)
    p.grade.auto = AutoGrade()
    assert saved_state(p) == was


def test_a_removed_camera_goes_from_it(on):
    client, base, a, b, _ = on
    client.post(f"{base}/auto", json={})
    pid = base.split("/")[3]
    assert client.delete(f"/api/projects/{pid}/cameras/{b}").status_code < 300
    assert b not in client.app.state.services.load(pid).grade.auto.cameras


def test_a_moment_with_only_a_wall_is_not_a_picture():
    assert not len(Moment(NONE, NONE, np.ones((3, 3))).raw)


# -- where the light changes for good --------------------------------------------------------------


@pytest.fixture
def lit(on, monkeypatch):
    """The first 40 s are filmed two stops darker by both cameras."""
    client, base, a, b, seen = on
    dark = {a: Sampled(Look(), camera("a", exposure=-1.0).moments), b: Sampled(Look(), camera("b", exposure=-1.0).moments)}
    asked = []

    def each(project, folder, lights, spans):
        asked.append(lights)
        return [dark if i == 0 else seen for i in range(len(lights))]

    monkeypatch.setattr(light_changes, "find_once", lambda *_: [40.0])
    monkeypatch.setattr(colour_samples, "sample_stretches", each)
    return client, base, a, b, asked


def test_each_stretch_of_light_has_its_own_grade(lit):
    client, base, a, b, asked = lit
    v = client.post(f"{base}/auto", json={"reference_id": a}).json()
    first, second = v["grade"]["lights"]
    assert (first["end"], second["start"], second["end"], second["cameras"]) == (40.0, 40.0, None, {})
    assert first["cameras"][a]["exposure"] > 0.3 and asked[0][0][1] == 40.0
    spans = v["grade"]["spans"]
    assert [(s["start"], s["end"]) for s in spans] == [(-1e6, 40.0), (40.0, 1e6)]
    rec = next(iter(spans[0]["recs"]))
    assert spans[0]["recs"][rec] != spans[1]["recs"][rec]
    back = client.put(f"{base}/auto", json=v["before"]).json()
    assert back["grade"]["lights"] == [] and back["grade"]["spans"] == []
    assert client.put(f"{base}/auto", json=v["after"]).json()["grade"] == v["grade"]
    assert client.delete(f"{base}/auto").json()["grade"]["lights"] == []


def test_a_control_set_by_hand_is_the_same_in_every_light(lit):
    client, base, _, b, _ = lit
    v = client.post(f"{base}/auto", json={}).json()
    client.put(f"{base}/grade", json={"camera_id": b, "grade": _light(v, b) | {"exposure": 0.33}})
    v = client.post(f"{base}/auto", json={}).json()
    assert _light(v, b)["exposure"] == 0.33 and v["grade"]["lights"][0]["cameras"].get(b, {"exposure": 0})["exposure"] == 0


def test_a_change_of_light_is_moved_and_stays_there(lit):
    client, base, *_, asked = lit
    client.post(f"{base}/auto", json={})
    v = client.post(f"{base}/auto/light", json={"start": 40.0, "to": 47.5}).json()
    assert [x["start"] for x in v["grade"]["lights"]][1] == 47.5
    assert [x["start"] for x in client.post(f"{base}/auto", json={}).json()["grade"]["lights"]][1] == 47.5 and asked[-1][0][1] == 47.5
    assert client.post(f"{base}/auto/light", json={"start": 40.0, "to": 50}).status_code == 404
    first = v["grade"]["lights"][0]["start"]
    assert client.post(f"{base}/auto/light", json={"start": 47.5, "to": first + 1}).status_code == 400
    assert [x["start"] for x in client.put(f"{base}/auto", json=v["before"]).json()["grade"]["lights"]][1] == 40.0


def test_two_stretches_joined_are_one_from_then_on(lit):
    client, base, a, *_ = lit
    v = client.post(f"{base}/auto", json={}).json()
    v = client.post(f"{base}/auto/light", json={"start": 40.0, "to": None}).json()
    assert len(v["grade"]["lights"]) == 1 and v["grade"]["lights"][0]["cameras"]  # it all has the first one's now
    v = client.post(f"{base}/auto", json={}).json()
    assert v["grade"]["lights"] == []
    client.delete(f"{base}/auto")
    assert len(client.post(f"{base}/auto", json={}).json()["grade"]["lights"]) == 2  # taken off: looked for again


def test_a_removed_camera_leaves_no_light_behind(lit):
    client, base, a, b, _ = lit
    client.post(f"{base}/auto", json={})
    pid = base.split("/")[3]
    client.app.state.services.take_out(pid, row_id=b)
    assert all(b not in x.cameras for x in client.app.state.services.load(pid).grade.lights)


def test_undo_leaves_a_camera_split_off_since_as_it_is(lit):
    client, base, a, b, *_ = lit
    v = client.post(f"{base}/auto", json={}).json()
    svc, pid = client.app.state.services, base.split("/")[3]

    def split(p):
        new = p.cameras[1].model_copy(deep=True, update={"id": "new"})
        p.cameras.append(new)
        p.grade.cameras["new"] = p.grade.cameras[b].model_copy(deep=True) if b in p.grade.cameras else Grade(exposure=1)
        for x in p.grade.lights:
            if b in x.cameras:
                x.cameras["new"] = x.cameras[b].model_copy(deep=True)

    svc.mutate(pid, split)
    kept = [x.cameras.get("new") for x in svc.load(pid).grade.lights]
    assert any(kept)
    client.put(f"{base}/auto", json=v["after"])
    p = svc.load(pid)
    assert "new" in p.grade.cameras and [x.cameras.get("new") for x in p.grade.lights] == kept
    client.put(f"{base}/auto", json=v["before"])
    assert "new" in svc.load(pid).grade.cameras


def test_a_light_changed_while_it_grades_is_not_written_over(lit, monkeypatch):
    client, base, *_ = lit
    client.post(f"{base}/auto", json={})
    svc, pid = client.app.state.services, base.split("/")[3]
    real = colour_samples.sample_stretches

    def meanwhile(*args):
        svc.mutate(pid, lambda p: setattr(p.grade.lights[1], "start", 33.0))
        return real(*args)

    monkeypatch.setattr(colour_samples, "sample_stretches", meanwhile)
    r = client.post(f"{base}/auto", json={})
    assert r.status_code == 409 and r.json()["error"] == "light_moved"
    assert svc.load(pid).grade.lights[1].start == 33


def test_a_change_of_light_stays_inside_the_edit(lit):
    client, base, *_ = lit
    v = client.post(f"{base}/auto", json={}).json()
    at = v["grade"]["lights"][1]["start"]
    r = client.post(f"{base}/auto/light", json={"start": at, "to": 99999})
    assert r.status_code == 400 and "the end" in r.json()["detail"]
