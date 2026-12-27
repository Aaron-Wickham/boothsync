"""Replacing an export takes away the posters the replaced one wrote, and nothing else."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from boothsync.api import export as export_api
from boothsync.api import export_saving as saving

from test_api import client, media, new_camera  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import clock, rig, rig3, url  # noqa: F401


@pytest.fixture
def titles(monkeypatch):
    """The songs whose posters an export writes; each picture's content is its own."""
    now = {"names": ["01 Song 1", "02 Song 2", "03 Song 3"], "take": 0}

    def posters(_project, _dir, _seq, _a, _start, folder: Path, *_a2):
        now["take"] += 1
        folder.mkdir(parents=True, exist_ok=True)
        out = []
        for n in now["names"]:
            (folder / f"{n}.jpg").write_bytes(f"{n} take {now['take']}".encode())
            out.append(folder / f"{n}.jpg")
        return out

    monkeypatch.setattr(export_api, "chapter_posters", posters)
    return now


def export(client, pid, exists="replace"):
    r = client.post(url(pid, "/premiere"), json={"exists": exists})
    assert r.status_code == 200, r.text
    return r.json()


def names(folder: Path) -> list[str]:
    return sorted(p.name for p in folder.iterdir())


def test_replacing_takes_away_only_the_replaced_exports_posters(client, rig3, clock, titles):
    gen(client, rig3)
    folder = Path(export(client, rig3)["files"]["posters"][0]).parent
    (folder / "my own cover.jpg").write_bytes(b"mine")
    (folder / "02 Song 2.jpg").write_bytes(b"retouched by hand")
    titles["names"] = ["01 Night Drive"]

    body = export(client, rig3)

    assert body["files"]["posters"] == [str(folder / "01 Night Drive.jpg")]
    # his own picture and the one he changed stay
    assert names(folder) == ["01 Night Drive.jpg", "02 Song 2.jpg", "my own cover.jpg"]


def test_posters_written_again_under_the_same_name_stay(client, rig3, clock, titles):
    gen(client, rig3)
    folder = Path(export(client, rig3)["files"]["posters"][0]).parent
    export(client, rig3)
    assert names(folder) == ["01 Song 1.jpg", "02 Song 2.jpg", "03 Song 3.jpg"]
    assert (folder / "01 Song 1.jpg").read_bytes().endswith(b"take 2")


def test_keeping_both_touches_nothing(client, rig3, clock, titles):
    gen(client, rig3)
    first = Path(export(client, rig3)["files"]["posters"][0]).parent
    titles["names"] = ["01 Night Drive"]
    second = Path(export(client, rig3, "both")["files"]["posters"][0]).parent
    assert first != second and len(names(first)) == 3 and names(second) == ["01 Night Drive.jpg"]
    # and replacing the first still leaves the second's
    export(client, rig3)
    assert names(first) == ["01 Night Drive.jpg"] and names(second) == ["01 Night Drive.jpg"]


def test_posters_turned_off_take_the_old_ones_along(client, rig3, clock, titles):
    gen(client, rig3)
    folder = Path(export(client, rig3)["files"]["posters"][0]).parent
    client.patch(url(rig3, "/settings"), json={"posters": False})
    export(client, rig3)
    assert not folder.exists()


def test_none_could_be_made_keeps_the_old_ones(client, rig3, clock, titles):
    gen(client, rig3)
    folder = Path(export(client, rig3)["files"]["posters"][0]).parent
    titles["names"] = []
    export(client, rig3)
    assert len(names(folder)) == 3
    titles["names"] = ["01 Night Drive"]  # the drive is back: they are still known
    export(client, rig3)
    assert names(folder) == ["01 Night Drive.jpg"]


def test_the_list_can_not_reach_outside_the_posters_folder(tmp_path):
    outside, xml = tmp_path / "keep.jpg", tmp_path / "out" / "Gig.xml"
    outside.write_bytes(b"x")
    xml.parent.mkdir()
    near = xml.parent / "near.jpg"
    near.write_bytes(b"x")
    d = saving._digest(outside)
    (tmp_path / saving.POSTERS).write_text(json.dumps({str(xml): {"../keep.jpg": d, "near.jpg": d, str(outside): d}}))
    assert saving.settle_posters(tmp_path, xml, [], True, wanted=False) == []
    assert outside.exists() and near.exists()
