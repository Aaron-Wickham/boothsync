"""The Colour step through the API: grades on the whole set and on a camera, drafts, the user's colour files as looks,
and what leaves with an export."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from boothsync import grade
from boothsync.camera_colour import picture_at
from boothsync.colour_files import files_gone
from boothsync.media.color import read_cube, write_cube
from boothsync.media.log_curves import to_normal
from boothsync.project.grading import Grade

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import clock, rig, url  # noqa: F401


def _base(pid):
    return f"/api/projects/{pid}/colour"


def _live(view, rid):
    return next(c["live"][rid] for c in view["cameras"] if rid in c["live"])


def _table(client, pid, rid, name, of="original", **more):
    r = client.get(f"{_base(pid)}/cube/{rid}", params={"v": name, "of": of, **more})
    assert r.status_code == 200, r.text
    return _read(r.content)


def _read(data):
    n = int.from_bytes(data[:4], "little")
    return n, np.frombuffer(data[20:], "<f2").reshape(-1, 4)[:, :3].astype(float)


def _file(folder: Path, name="Night film", fn=lambda x: x ** 1.2):
    path = folder / f"{name}.cube"
    write_cube(path, fn, 17)
    return path


def test_levels_add_up_and_leave_no_trace_when_empty(client, rig):
    pid, loud, _ = rig
    svc = client.app.state.services
    before = svc.store.project_dir(pid) / "project.json"
    v = client.get(_base(pid)).json()
    assert v["grade"] == {"all": Grade().model_dump(mode="json"), "cameras": {}, "looks": {}, "sections": [], "cuts": [], "lights": [], "spans": [], "unlit": []} and v["files"] == []
    assert _live(v, "r-loud") == {"preview": None, "original": None, "before": {"preview": None, "original": None}}
    client.put(f"{_base(pid)}/grade", json={"camera_id": None, "grade": {"exposure": 0.5}})
    v = client.put(f"{_base(pid)}/grade", json={"camera_id": loud, "grade": {"exposure": 0.5}}).json()
    n, got = _table(client, pid, "r-loud", _live(v, "r-loud")["original"])
    assert n == 65 and np.abs(got - grade.values(grade.Look(grades=(Grade(exposure=1),)), grade.grid(65))).max() < 0.002
    n, quiet = _table(client, pid, "r-quiet", _live(v, "r-quiet")["original"])
    assert quiet.mean() < got.mean()
    assert _live(v, "r-loud")["before"]["original"] is None
    assert '"grade"' in before.read_text("utf-8")
    client.put(f"{_base(pid)}/grade", json={"camera_id": None, "grade": {}})
    v = client.put(f"{_base(pid)}/grade", json={"camera_id": loud, "grade": {}}).json()
    assert _live(v, "r-loud")["original"] is None and '"grade"' not in before.read_text("utf-8")


@pytest.mark.parametrize(("body", "status"), [
    ({"camera_id": None}, 400), ({"camera_id": None, "grade": {"exposure": 9}}, 400), ({"camera_id": None, "grade": {"glow": 1}}, 400),
    ({"camera_id": "nope", "grade": {}}, 404), ({"camera_id": None, "grade": {"curves": {"light": [[0, 0]]}}}, 400)])
def test_a_grade_that_makes_no_sense_changes_nothing(client, rig, body, status):
    pid, *_ = rig
    r = client.put(f"{_base(pid)}/grade", json=body)
    assert r.status_code == status and r.json()["detail"]
    assert client.get(_base(pid)).json()["grade"]["cameras"] == {}


def test_a_draft_is_drawn_and_not_saved(client, rig):
    pid, loud, _ = rig
    client.put(f"{_base(pid)}/grade", json={"camera_id": None, "grade": {"contrast": 20}})
    r = client.post(f"{_base(pid)}/draft", json={"rec_id": "r-loud", "of": "original", "camera_id": loud, "grade": {"exposure": -1}})
    n, got = _read(r.content)
    assert n == 33 and r.headers["cache-control"] == "no-store"
    assert np.abs(got - grade.values(grade.Look(grades=(Grade(contrast=20), Grade(exposure=-1))), grade.grid(33))).max() < 0.002
    assert client.get(_base(pid)).json()["grade"]["cameras"] == {}
    only = client.post(f"{_base(pid)}/draft", json={"rec_id": "r-loud", "of": "original", "grade": {}, "only": {"hue": 29}})
    grey = _read(only.content)[1].reshape(33, 33, 33, 3)[32, 0, 0]  # blue, while red is shown alone
    assert grey.max() - grey.min() < 0.02
    mono = client.post(f"{_base(pid)}/draft", json={"rec_id": "r-loud", "of": "original", "camera_id": loud, "grade": {}, "look": {"name": "mono"}})
    assert mono.status_code == 200 and mono.content != r.content
    assert client.get(_base(pid)).json()["grade"]["looks"] == {}
    assert client.post(f"{_base(pid)}/draft", json={"rec_id": "nope", "grade": {}}).status_code == 404


def test_picking_white_and_a_colour(client, rig):
    pid, *_ = rig
    ask = lambda rgb: client.post(f"{_base(pid)}/pick", json={"rec_id": "r-loud", "of": "original", "grade": {}, "rgb": rgb})  # noqa: E731
    got = ask([0.55, 0.5, 0.45]).json()
    assert got["white"]["temperature"] < 0 and 20 < ask([0.8, 0.2, 0.2]).json()["hue"] < 35
    assert ask([0, 0, 0]).json() == {"white": None, "hue": None} and ask([2, 0, 0]).status_code == 400


def test_a_cameras_own_look_stands_over_the_sets(client, rig):
    pid, loud, _ = rig
    client.patch(f"{_base(pid)}/look", json={"name": "warm"})
    v = client.patch(f"{_base(pid)}/look", json={"camera_id": loud, "name": "natural"}).json()
    assert v["look"]["name"] == "warm" and v["grade"]["looks"] == {loud: {"name": "natural", "strength": 100}}
    assert _live(v, "r-loud")["original"] is None and _live(v, "r-quiet")["original"]
    v = client.patch(f"{_base(pid)}/look", json={"camera_id": loud, "name": None}).json()
    assert v["grade"]["looks"] == {} and _live(v, "r-loud")["original"]
    assert client.patch(f"{_base(pid)}/look", json={"camera_id": loud}).status_code == 400


def test_a_colour_file_as_a_look(client, rig, tmp_path):
    pid, loud, _ = rig
    folder = tmp_path / "in"
    v = client.post(f"{_base(pid)}/files", json={"paths": [str(_file(folder))]}).json()
    [f] = v["files"]
    assert f | {"id": 0} == {"id": 0, "name": "Night film", "made_for": None, "sure": True, "missing": False} and v["added"] == [f["id"]]
    assert len(client.post(f"{_base(pid)}/files", json={"paths": [str(folder)]}).json()["files"]) == 1  # the same one again
    assert client.patch(f"{_base(pid)}/look", json={"name": "file", "file": "0" * 12}).status_code == 400
    v = client.patch(f"{_base(pid)}/look", json={"name": "file", "file": f["id"], "strength": 100}).json()
    _, got = _table(client, pid, "r-loud", _live(v, "r-loud")["original"])
    assert np.abs(got - grade.grid(65) ** 1.2).max() < 0.004
    # made for log after all: another table, by another name
    w = client.patch(f"{_base(pid)}/files/{f['id']}", json={"made_for": "slog3"}).json()
    assert w["files"][0]["made_for"] == "slog3" and _live(w, "r-loud")["original"] != _live(v, "r-loud")["original"]
    assert client.patch(f"{_base(pid)}/files/{f['id']}", json={"made_for": "sepia"}).status_code == 400
    gone = client.delete(f"{_base(pid)}/files/{f['id']}").json()
    assert gone["files"] == [] and gone["look"]["name"] == "natural"
    back = client.post(f"{_base(pid)}/files", json={"file": {k: x for k, x in f.items() if k != "missing"}}).json()
    assert back["files"] == [f]
    assert client.post(f"{_base(pid)}/files", json={"file": {"id": "0" * 12, "name": "x"}}).status_code == 404


def test_colour_files_that_cannot_be_used_say_why(client, rig, tmp_path):
    pid, *_ = rig
    folder = tmp_path / "in"
    _file(folder)
    (folder / "bad.cube").write_text("LUT_3D_SIZE 33\n0 0 0\n")
    v = client.post(f"{_base(pid)}/files", json={"paths": [str(folder)]}).json()
    assert len(v["files"]) == 1 and [x["name"] for x in v["failed"]] == ["bad.cube"] and v["failed"][0]["why"]
    r = client.post(f"{_base(pid)}/files", json={"paths": [str(folder / "bad.cube")]})
    assert r.status_code == 400 and r.json()["detail"].startswith("bad.cube can't be used")
    (tmp_path / "none").mkdir()
    assert client.post(f"{_base(pid)}/files", json={"paths": [str(tmp_path / "none")]}).status_code == 400
    assert client.post(f"{_base(pid)}/files", json={"paths": [str(tmp_path / "away.cube")]}).status_code == 400


def test_a_colour_file_whose_copy_is_gone_is_left_off_and_named(client, rig, tmp_path):
    pid, *_ = rig
    f = client.post(f"{_base(pid)}/files", json={"paths": [str(_file(tmp_path / "in"))]}).json()["files"][0]
    client.patch(f"{_base(pid)}/look", json={"name": "file", "file": f["id"]})
    svc = client.app.state.services
    folder = svc.store.project_dir(pid)
    for p in (folder / "colour").iterdir():
        p.unlink()
    v = client.get(_base(pid)).json()
    assert v["files"][0]["missing"] is True and _live(v, "r-loud")["original"] is None
    assert files_gone(svc.load(pid), folder) == ["The colour file Night film is missing, so that look was left off. Add the file again."]
    gen(client, pid)
    assert "Night film is missing" in " ".join(client.post(url(pid, "/premiere")).json()["warnings"])


def test_a_graded_camera_goes_to_an_editor_as_one_file_and_no_lumetri(client, rig, clock, tmp_path):
    pid, loud, _ = rig
    gen(client, pid)
    client.post(url(pid, "/premiere"))
    client.put(f"{_base(pid)}/cameras/{loud}", json={"profile": "slog3"})
    client.patch(f"{_base(pid)}/look", json={"name": "warm"})
    assert client.get(url(pid)).json()["done"] is False
    client.post(url(pid, "/premiere"))
    assert client.get(url(pid)).json()["done"] is True
    client.put(f"{_base(pid)}/grade", json={"camera_id": loud, "grade": {"exposure": 1, "wheels": {"shadows": {"x": 0.3}}}})
    assert client.get(url(pid)).json()["done"] is False  # changed since that export
    body = client.post(url(pid, "/premiere")).json()
    files = {Path(p).name: Path(p) for p in body["files"]["colour"]}
    assert set(files) == {"GOPRO 1 colour.cube", "Quiet colour.cube"}  # each the whole of its camera's colour
    first = Path(body["path"]).with_name(f"{Path(body['path']).stem} colour")
    assert [p.relative_to(first).as_posix() for p in map(Path, body["files"]["colour"])] == [
        "From camera original/GOPRO 1 colour.cube", "On normal colour/GOPRO 1 colour.cube",
        "From camera original/Quiet colour.cube", "On normal colour/Quiet colour.cube"]
    files = {Path(p).name: Path(p) for p in body["files"]["colour"] if "original" in p}
    svc = client.app.state.services
    p = svc.load(pid)
    want = grade.values(grade.camera_look(p, svc.store.project_dir(pid), loud, p.cameras[0].recordings[0]), np.array([[0.5, 0.4, 0.45]]))
    got = grade.apply_cube(read_cube(files["GOPRO 1 colour.cube"]), np.array([[0.5, 0.4, 0.45]]))
    assert np.abs(got - want).max() < 0.02 and want.mean() > to_normal("slog3", np.array([[0.5, 0.4, 0.45]])).mean()
    xml = Path(body["path"]).read_text("utf-8")
    assert "Graded in BoothSync: add \"GOPRO 1 colour.cube\"" in xml.replace("&quot;", '"') and "Filmed in S-Log3" not in xml and "Lumetri" not in xml
    said = " ".join(body["warnings"])
    assert "GOPRO 1 and Quiet are graded." in said and "On normal colour" in said
    # the whole set graded: a file for every camera, the look inside it
    client.put(f"{_base(pid)}/grade", json={"camera_id": None, "grade": {"contrast": 10}})
    names = {Path(x).name for x in client.post(url(pid, "/premiere")).json()["files"]["colour"]}
    assert names == {"GOPRO 1 colour.cube", "Quiet colour.cube"}


def test_a_removed_camera_takes_its_grade_with_it(client, rig):
    pid, loud, _ = rig
    client.put(f"{_base(pid)}/grade", json={"camera_id": loud, "grade": {"exposure": 1}})
    client.patch(f"{_base(pid)}/look", json={"camera_id": loud, "name": "mono"})
    client.app.state.services.remove_camera(pid, loud)
    v = client.get(_base(pid)).json()
    assert v["grade"]["cameras"] == {} and v["grade"]["looks"] == {}


def test_the_grade_as_a_colour_file(client, rig, tmp_path):
    pid, loud, _ = rig
    assert client.get(f"{_base(pid)}/export.cube").status_code == 409
    client.put(f"{_base(pid)}/grade", json={"camera_id": loud, "grade": {"saturation": 0}})
    assert client.get(f"{_base(pid)}/export.cube").status_code == 409  # the set itself has none
    r = client.get(f"{_base(pid)}/export.cube", params={"camera_id": loud})
    (tmp_path / "out.cube").write_bytes(r.content)
    cube = read_cube(tmp_path / "out.cube")
    assert np.abs(cube[..., 0] - cube[..., 1]).max() < 0.01


def test_a_tiles_picture_comes_from_the_cameras_file_until_it_has_a_preview(client, rig, tmp_path):
    pid, loud, _ = rig
    store = client.app.state.store
    parts = [tmp_path / "a.mp4", tmp_path / "b.mp4"]
    for f in parts:
        f.write_bytes(b"x")
    rec = next(r for c in store.load(pid).cameras for r in c.recordings if r.id == "r-loud").model_copy(deep=True)
    rec.media = [rec.media[0].model_copy(update={"duration_s": 60.0}) for _ in parts]
    rec.files, rec.proxy_path = [str(f) for f in parts], None
    assert picture_at(rec, 10) == (parts[0], 10, False) and picture_at(rec, 70) == (parts[1], 10, False)
    assert picture_at(rec, 130) is None
    parts[1].unlink()
    assert picture_at(rec, 70) is None  # its card is unplugged
    rec.proxy_path = str(parts[0])
    assert picture_at(rec, 70) == (parts[0], 70, True)


def test_a_camera_left_natural_has_no_file_to_add(client, rig, clock):
    pid, loud, _ = rig
    gen(client, pid)
    client.patch(f"{_base(pid)}/look", json={"name": "warm"})
    client.patch(f"{_base(pid)}/look", json={"camera_id": loud, "name": "natural"})
    b = client.post(url(pid, "/premiere")).json()
    assert [Path(p).name for p in b["files"]["colour"]] == ["Look - Warm club.cube"]
    said = " ".join(b["warnings"])
    label = next(c.label for c in client.app.state.services.load(pid).cameras if c.id == loud)
    assert "graded" not in said and f"for every camera but {label}." in said
    assert "graded in BoothSync" not in Path(b["path"]).read_text()


def test_an_export_reads_as_changed_only_when_a_picture_would_differ(client, rig, clock, tmp_path):
    pid, loud, _ = rig
    gen(client, pid)
    f = client.post(f"{_base(pid)}/files", json={"paths": [str(_file(tmp_path / "in"))]}).json()["files"][0]
    client.patch(f"{_base(pid)}/look", json={"name": "file", "file": f["id"]})
    client.post(url(pid, "/premiere"))
    assert client.get(url(pid)).json()["done"]
    client.patch(f"{_base(pid)}/look", json={"camera_id": loud, "name": "file", "file": f["id"]})
    assert client.get(url(pid)).json()["done"]  # its own look is the set's
    for kept in (client.app.state.services.store.project_dir(pid) / "colour").iterdir():
        kept.unlink()
    assert not client.get(url(pid)).json()["done"]
    b = client.post(url(pid, "/premiere")).json()
    said = " ".join(b["warnings"])
    assert not b["files"]["colour"] and "is missing" in said and "graded" not in said
    assert client.get(url(pid)).json()["done"]


def test_a_clip_moved_to_a_camera_of_its_own_keeps_its_grade(client, rig):
    pid, loud, _ = rig
    svc = client.app.state.services
    client.put(f"{_base(pid)}/grade", json={"camera_id": loud, "grade": {"exposure": 1}})
    client.patch(f"{_base(pid)}/look", json={"camera_id": loud, "name": "warm"})
    was = _live(client.get(_base(pid)).json(), "r-loud")["original"]
    old = next(c for c in svc.load(pid).cameras if c.id == loud)
    new = svc.move_recording(pid, "r-loud")
    assert new.id != loud and _live(client.get(_base(pid)).json(), "r-loud")["original"] == was
    svc.move_recording(pid, "r-loud", camera=old.model_copy(update={"recordings": []}))
    assert _live(client.get(_base(pid)).json(), "r-loud")["original"] == was
