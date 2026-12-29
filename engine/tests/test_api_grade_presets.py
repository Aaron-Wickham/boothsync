"""Grades kept under a name, for any project; and a clip that is graded already."""
from __future__ import annotations

import numpy as np
import pytest

from boothsync import grade_presets
from boothsync.auto_grade import Moment, Shots, follow, look_good
from boothsync.colour_match import Seen, fit_moments
from boothsync.grade import Look
from boothsync.project.grading import Grade

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen, shots
from test_api_export import rig  # noqa: F401
from test_api_grading import _base, _file, _table

ALL = "/api/grade-presets"


def _save(client, pid, name, **level):
    return client.post(f"{_base(pid)}/presets", json={"name": name, **({"camera_id": None} if not level else level)})


def test_a_grade_is_kept_used_renamed_and_removed(client, rig):
    pid, loud, _ = rig
    assert client.get(ALL).json() == {"presets": []}
    assert _save(client, pid, "Empty").status_code == 400  # nothing on it yet
    g = Grade(exposure=0.5, detail={"grain": 20})
    client.put(f"{_base(pid)}/grade", json={"camera_id": loud, "grade": g.model_dump()})
    kept = _save(client, pid, "  Late   night ", camera_id=loud).json()
    assert (kept["name"], kept["look"], Grade(**kept["grade"])) == ("Late night", None, g)

    before = client.get(_base(pid)).json()
    v = client.post(f"{_base(pid)}/presets/{kept['id']}", json={"camera_id": None}).json()
    assert Grade(**v["grade"]["all"]) == g and v["look"] == before["look"] and v["added"] == []  # the look is left as it was

    client.put(f"{_base(pid)}/grade", json={"camera_id": loud, "grade": {"exposure": 1}})
    again = _save(client, pid, "LATE NIGHT", camera_id=loud).json()  # replaced, not a second one
    assert again["id"] == kept["id"] and again["grade"]["exposure"] == 1 and len(client.get(ALL).json()["presets"]) == 1
    _save(client, pid, "Other", camera_id=loud)
    assert client.patch(f"{ALL}/{kept['id']}", json={"name": "other"}).status_code == 400
    assert client.patch(f"{ALL}/{kept['id']}", json={"name": " "}).status_code == 400
    assert client.patch(f"{ALL}/{kept['id']}", json={"name": "Peak"}).json()["name"] == "Peak"
    assert client.delete(f"{ALL}/{kept['id']}").json() == {"ok": True}
    for r in (client.delete(f"{ALL}/{kept['id']}"), client.patch(f"{ALL}/{kept['id']}", json={"name": "x"}), client.post(f"{_base(pid)}/presets/{kept['id']}", json={"camera_id": None})):
        assert r.status_code == 404 and r.json()["error"] == "unknown_preset"


def test_its_colour_file_comes_with_it_into_a_project_without_it(client, rig, tmp_path, monkeypatch):
    pid, loud, _ = rig
    source = _file(tmp_path, "Teal", lambda c: c[:, [1, 0, 2]])
    added = client.post(f"{_base(pid)}/files", json={"paths": [str(source)]}).json()["added"][0]
    client.patch(f"{_base(pid)}/look", json={"name": "file", "file": added, "strength": 60})
    kept = _save(client, pid, "Teal night").json()
    assert (kept["look"]["strength"], kept["file"]["name"]) == (60, "Teal")
    # as another project is: without the file, on its list or in its folder
    client.delete(f"{_base(pid)}/files/{added}")
    for f in (client.app.state.services.store.project_dir(pid) / "colour").iterdir():
        f.unlink()
    import boothsync.api.colour as colour_api
    monkeypatch.setattr(colour_api, "picture_at", lambda rec, t: (source, t, True))
    monkeypatch.setattr(colour_api, "decode_frame", lambda path, t, h: np.dstack([np.linspace(0, 1, 32)[None].repeat(18, 0), *[np.full((18, 32), 0.3)] * 2]))
    colour_api._decoded.cache_clear()
    tile = client.get(f"{_base(pid)}/frame", params={"preset": kept["id"]})
    plain = client.get(f"{_base(pid)}/frame")
    assert (tile.status_code, plain.status_code) == (200, 200) and tile.content != plain.content
    assert client.get(_base(pid)).json()["files"] == []  # a tile adds nothing

    v = client.post(f"{_base(pid)}/presets/{kept['id']}", json={"camera_id": loud}).json()
    assert v["added"] == [added] and v["grade"]["looks"][loud]["strength"] == 60 and not v["files"][0]["missing"]
    _, got = _table(client, pid, "r-loud", v["cameras"][0]["live"]["r-loud"]["original"])
    assert np.abs(got[64] - [0.4, 0.6, 0]).max() < 0.02  # full red, 60% of the way to green
    client.delete(f"{ALL}/{kept['id']}")
    assert not list((grade_presets.files_folder() / "colour").iterdir())
    assert not client.get(_base(pid)).json()["files"][0]["missing"]  # the project has its own copy


def test_a_preset_on_a_section_and_a_cut_and_back(client, rig):
    pid, loud, _ = rig
    gen(client, pid)
    client.put(f"{_base(pid)}/grade", json={"section_t": 20, "grade": {"exposure": 0.4}, "look": {"name": "warm"}})
    kept = _save(client, pid, "Warm", section_t=20).json()
    assert kept["look"]["name"] == "warm"
    v = client.post(f"{_base(pid)}/presets/{kept['id']}", json={"cut_t": 20}).json()
    cut = v["grade"]["cuts"][0]
    assert (cut["grade"]["exposure"], cut["look"]["name"], cut["locked"]) == (0.4, "warm", True)
    v = client.put(f"{_base(pid)}/grade", json={"cut_t": 20, "grade": Grade().model_dump(), "look": None, "locked": False}).json()
    assert v["grade"]["cuts"] == [] and not any(s["locked"] for s in shots(client.get(f"/api/projects/{pid}/edit").json()))
    v = client.put(f"{_base(pid)}/grade", json={"section_t": 20, "grade": Grade().model_dump(), "look": None}).json()
    assert v["grade"]["sections"] == []
    bad = client.put(f"{_base(pid)}/grade", json={"section_t": 20, "grade": {}, "look": {"name": "file", "file": "nope"}})
    assert bad.status_code == 400


def _club(seed, gain=1.0, tint=(1, 1, 1)):
    return np.clip(np.random.default_rng(seed).beta(1.2, 3, (4000, 3)) * gain * np.array(tint), 0, 1)


def test_a_graded_camera_only_has_its_brightness_moved():
    ts = [float(t) for t in range(8)]
    ref = Seen([], [], {t: _club(int(t)) for t in ts})
    cam = Seen([], [], {t: _club(int(t), 0.6, (1.2, 1, 0.7)) for t in ts})
    lum = fit_moments(ref, cam, light=True)
    assert (lum.temperature, lum.tint) == (0, 0) and lum.exposure > 0.3
    assert fit_moments(ref, cam).temperature != 0  # one that isn't graded has its colours matched too

    none = np.zeros((0, 3))
    lead = Shots("a", Look(), {t: Moment(ref.pixels[t], none, none) for t in ts})
    done = Shots("b", Look(), {t: Moment(cam.pixels[t], none, none) for t in ts}, done=True)
    got = follow(done, lead, Grade())
    assert got.state == "light_only" and got.grade.exposure > 0.2
    for g in (got.grade, look_good(done)):
        assert (g.temperature, g.tint, g.saturation) == (0, 0, 100)


def test_already_graded_footage_is_not_converted(client, rig):
    pid, loud, _ = rig
    client.put(f"{_base(pid)}/cameras/{loud}", json={"profile": "gp_log"})
    r = client.put(f"{_base(pid)}/cameras/{loud}", json={"profile": "graded"})
    s = next(c for c in r.json()["cameras"] if c["camera_id"] == loud)
    assert (r.status_code, s["profile"], s["choice"], s["name"]) == (200, "graded", "graded", None)
    assert s["live"]["r-loud"]["original"] is None


def test_a_replaced_presets_colour_file_goes_with_it(client, rig, tmp_path):
    pid, *_ = rig
    files = [client.post(f"{_base(pid)}/files", json={"paths": [str(_file(tmp_path, n, lambda c, k=k: c ** k))]}).json()["added"][0] for n, k in (("One", 1.2), ("Two", 1.4))]
    for name, file in (("Night", files[0]), ("Other", files[0]), ("Night", files[1])):
        client.patch(f"{_base(pid)}/look", json={"name": "file", "file": file})
        assert _save(client, pid, name).status_code == 200
    kept = lambda: {f.name.split(".")[0].split("-original")[0] for f in (grade_presets.files_folder() / "colour").iterdir()}  # noqa: E731
    assert kept() == set(files)  # another preset still uses the first
    assert _save(client, pid, "Other").status_code == 200
    assert kept() == {files[1]}
