"""Files an import can't use are named, with what to do; a cut-off file is found before it renders black."""
from __future__ import annotations

import pytest

from boothsync.media.cut_off import picture_until
from boothsync.media.gopro import left_out

from conftest import make_video
from test_api import client, media  # noqa: F401
from test_api_export_features import _wait


def _long(tmp_path, name="long.mp4", seconds=12.0):
    """An index at the front, as a copy that was stopped leaves it."""
    import subprocess

    src = make_video(tmp_path, f"src_{name}", seconds=seconds, w=1280, h=720)
    out = tmp_path / name
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-c:v", "libx264", "-g", "30", "-qp", "18", "-c:a", "copy",
                    "-movflags", "+faststart", str(out)], check=True)
    src.unlink()
    return out


def test_a_cut_off_file_says_where_its_picture_stops(tmp_path):
    p = _long(tmp_path)
    assert picture_until(p) is None
    raw = p.read_bytes()
    p.write_bytes(raw[: int(len(raw) * 0.6)])
    until = picture_until(p)
    assert until is not None and 5.0 < until < 9.0


def test_whole_files_are_never_called_cut_off(tmp_path):
    assert picture_until(make_video(tmp_path, "short.mp4", seconds=0.5)) is None
    assert picture_until(make_video(tmp_path, "sound_runs_on.mp4", seconds=4.0, audio_seconds=8.0)) is None
    assert picture_until(tmp_path / "gone.mp4") is None


def test_files_left_out_are_named_with_what_to_do(tmp_path):
    for name in ("C0001.MXF", "GS010001.360", "A001.braw", "GX010001.LRV", "GX010001.THM", "notes.pdf", ".hidden.mxf"):
        (tmp_path / name).write_bytes(b"x")
    picked = {p.name: why for p, why in left_out([tmp_path / n for n in ("C0001.MXF", "GX010001.LRV", "notes.pdf", ".hidden.mxf")])}
    assert set(picked) == {"C0001.MXF", "notes.pdf"} and "MXF" in picked["C0001.MXF"]
    assert {p.name for p, _ in left_out([tmp_path])} == {"C0001.MXF", "GS010001.360", "A001.braw"}  # a folder: its video only


def test_what_was_left_out_is_said_when_the_rest_is_in_the_project_already(client, tmp_path):
    pid, cam = _camera(client)
    a, mxf = make_video(tmp_path, "a.mp4", seconds=2.0), tmp_path / "B.MXF"
    mxf.write_bytes(b"x")
    assert _import(client, pid, cam, [a])["status"] == "done"
    assert _import(client, pid, cam, [a, mxf])["status"] == "done"
    (rec,) = client.get(f"/api/projects/{pid}").json()["cameras"][0]["recordings"]
    assert [w for w in rec["warnings"] if w.startswith("Not added")] == [
        "Not added: B.MXF is MXF. Convert it to MOV or MP4 without changing its colour, then add that."]


def test_a_dropped_set_names_them_too(tmp_path):
    from boothsync.setfolder import FolderError, sort_folder

    (tmp_path / "C0001.MXF").write_bytes(b"x")
    with pytest.raises(FolderError, match="C0001.MXF is MXF"):
        sort_folder(tmp_path)
    make_video(tmp_path, "a.mp4", seconds=1.0)
    (tmp_path / "Cam A").mkdir()
    (tmp_path / "Cam A" / "A001.braw").write_bytes(b"x")  # the usual layout: a folder per camera
    plan = sort_folder(tmp_path)
    assert any(r.startswith("A001.braw is Blackmagic RAW") for r in plan["refused"])
    assert plan["left_out"]["unreadable"] == 2 and any(r.startswith("C0001.MXF") for r in plan["refused"])


def _camera(client):
    p = client.post("/api/projects", json={"name": "Gig"}).json()
    client.post(f"/api/projects/{p['id']}/cameras", json={"label": "A"})
    return p["id"], client.get(f"/api/projects/{p['id']}").json()["cameras"][0]["id"]


def _import(client, pid, cam, paths):
    job = client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [str(p) for p in paths]}).json()
    return _wait(client, pid, job["id"])


def test_an_import_says_what_it_left_out_and_what_is_cut(client, tmp_path):
    pid, cam = _camera(client)
    mxf = tmp_path / "C0001.MXF"
    mxf.write_bytes(b"x")
    job = _import(client, pid, cam, [mxf])
    assert job["status"] == "failed" and job["error_code"] == "said" and "C0001.MXF is MXF" in str(job)
    cut = _long(tmp_path)
    raw = cut.read_bytes()
    cut.write_bytes(raw[: int(len(raw) * 0.6)])
    assert _import(client, pid, cam, [mxf, cut])["status"] == "done"
    said = client.get(f"/api/projects/{pid}").json()["cameras"][0]["recordings"][0]["warnings"]
    assert any(w.startswith("Not added: C0001.MXF") for w in said) and any("long.mp4 is cut short" in w for w in said)
    assert _import(client, pid, cam, [make_video(tmp_path, "next.mp4", seconds=2.0)])["status"] == "done"
    said = client.get(f"/api/projects/{pid}").json()["cameras"][0]["recordings"][0]["warnings"]
    assert not any(w.startswith("Not added") for w in said) and any("cut short" in w for w in said)
