"""Cuts' Looks (boothsync.edit.looks, boothsync.api.looks): the user's own, which one settings are, and the dry run."""
from __future__ import annotations

import pytest

from boothsync.api import looks as api_looks
from boothsync.edit import looks
from boothsync.project.models import EditSettings

from test_api import all_recs, client, import_and_wait_proxies, media, new_camera, new_project, project  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen, rig, shots, url  # noqa: F401

MINE = {"energy": 2, "plan": "dj", "hero_drops": False, "strobe": True, "pace_from_energy": True, "role_rules": True}
HYPE = looks.BUILTIN[2].settings.model_dump()


def cuts(sh, a, b):
    return [(round(s["start"], 6), round(s["end"], 6), s["camera_id"], s["recording_id"]) for s in sh
            if s["end"] > a + 1e-6 and s["start"] < b - 1e-6]


# -- the user's own ----------------------------------------------------------------


def test_save_list_rename_delete(client):
    first = client.get("/api/looks").json()["looks"]
    assert [x["name"] for x in first] == ["Smooth", "Club", "Hype", "DJ focus"] and all(x["builtin"] for x in first)
    r = client.post("/api/looks", json={"name": "  Late   night ", "settings": MINE | {"ratios": {"c1": 40}}})
    assert r.status_code == 200, r.text
    mine = r.json()
    assert mine["name"] == "Late night" and mine["settings"] == MINE and mine["builtin"] is False
    assert client.get("/api/looks").json()["looks"][4:] == [mine]
    renamed = client.patch(f"/api/looks/{mine['id']}", json={"name": "Peak"}).json()
    assert renamed == mine | {"name": "Peak"}
    assert client.delete(f"/api/looks/{mine['id']}").json() == {"ok": True}
    assert len(client.get("/api/looks").json()["looks"]) == 4
    assert client.delete(f"/api/looks/{mine['id']}").status_code == 404
    assert client.patch(f"/api/looks/{mine['id']}", json={"name": "Peak"}).status_code == 404


def test_the_same_name_replaces_and_keeps_its_place(client):
    a = client.post("/api/looks", json={"name": "Mine", "settings": MINE}).json()
    b = client.post("/api/looks", json={"name": "mine", "settings": MINE | {"energy": 1}}).json()
    assert b["id"] == a["id"] and b["settings"]["energy"] == 1
    assert len(looks.user_looks()) == 1


@pytest.mark.parametrize("name", ["", "   ", "x" * 41, "HYPE"])
def test_names_refused(client, name):
    assert client.post("/api/looks", json={"name": name, "settings": MINE}).status_code in (400, 422)
    mine = client.post("/api/looks", json={"name": "Mine", "settings": MINE}).json()
    assert client.patch(f"/api/looks/{mine['id']}", json={"name": name}).status_code in (400, 422)
    assert [x.name for x in looks.user_looks()] == ["Mine"]


def test_refusals_say_why(client, monkeypatch):
    a = client.post("/api/looks", json={"name": "A" * 40, "settings": MINE}).json()
    assert a["name"] == "A" * 40
    r = client.post("/api/looks", json={"name": "Twin", "settings": MINE})
    assert r.status_code == 400 and "already saved as " in r.json()["detail"]
    assert "already saved as Hype" in client.post("/api/looks", json={"name": "Twin", "settings": HYPE}).json()["detail"]
    b = client.post("/api/looks", json={"name": "B", "settings": MINE | {"energy": 1}}).json()
    assert client.patch(f"/api/looks/{b['id']}", json={"name": "a" * 40}).status_code == 400  # taken
    monkeypatch.setattr(looks, "USER_MAX", 2)
    r = client.post("/api/looks", json={"name": "C", "settings": MINE | {"energy": 0.5}})
    assert r.status_code == 400 and "Delete one first" in r.json()["detail"]
    for call in (client.delete("/api/looks/hype"), client.patch("/api/looks/hype", json={"name": "Mine"})):
        assert call.status_code == 400 and call.json()["error"] == "builtin_look"


def test_an_unreadable_file_is_no_looks(client):
    looks.looks_path().parent.mkdir(parents=True, exist_ok=True)
    looks.looks_path().write_text("{nope")
    assert looks.user_looks() == []
    looks.looks_path().write_text('[{"id": "x"}, 3]')
    assert looks.user_looks() == []


def test_look_of(client):
    assert looks.look_of(EditSettings(plan="club")).id == "club"
    for x in looks.BUILTIN:
        assert looks.look_of(x.settings).id == x.id
    s = EditSettings.model_validate(MINE)
    assert looks.look_of(s) is None
    mine = looks.save_look("Mine", looks.settings_of(s))
    assert looks.look_of(s) == mine
    # the camera mix and the section types' own settings are not part of a Look
    assert looks.look_of(EditSettings.model_validate(MINE | {"ratios": {"c1": 80, "c2": 20}, "kind_overrides": {"drop": {"rate": 2}}})) == mine


# -- the dry run ---------------------------------------------------------------------


def preview(client, pid, a=40.0, b=60.0, settings=HYPE):
    return client.post(url(pid, "/preview"), json={"start": a, "end": b, "settings": settings})


def test_a_preview_is_what_applying_cuts_and_saves_nothing(client, rig):
    pid, _ = rig
    before = gen(client, pid)
    locked = before["edit"]["shots"][6]
    client.patch(url(pid, "/shots"), json={"ops": [{"op": "lock", "start": locked["start"], "end": locked["end"]}]})
    before = client.post(url(pid, "/generate"), json={"reroll": {"start": 70.0, "end": 80.0}}).json()
    pdir = client.app.state.services.store.project_dir(pid)
    files = {p: p.read_bytes() for p in pdir.rglob("*.json")}
    r = preview(client, pid, 0.0, 60.0)
    assert r.status_code == 200, r.text
    tried = r.json()["shots"]
    assert tried[0]["start"] <= 0.0 and tried[-1]["end"] >= 60.0  # whole shots, no hole
    assert cuts(tried, 0, 60) != cuts(before["edit"]["shots"], 0, 60)
    late = preview(client, pid, 60.0, 100.0).json()["shots"]
    # not a file changed, not the edit, not the settings
    assert {p: p.read_bytes() for p in pdir.rglob("*.json")} == files
    now = client.get(url(pid)).json()
    assert now["edit"] == before["edit"] and now["settings"] == before["settings"] and now["status"] == "ready"
    # applying the Look gives those very cuts, locks and re-cut ranges included
    after = client.patch(url(pid, "/settings"), json=HYPE).json()["edit"]["shots"]
    assert cuts(after, 0, 60) == cuts(tried, 0, 60) and cuts(after, 60, 100) == cuts(late, 60, 100)
    assert [s["effects"] for s in after if s["start"] < 60 - 1e-6] == [s["effects"] for s in tried]


def test_a_look_is_worked_out_once_until_the_edit_changes(client, rig, monkeypatch):
    pid, _ = rig
    gen(client, pid)
    es = client.app.state.edit
    calls = []
    real = es._replay
    monkeypatch.setattr(es, "_replay", lambda *a, **k: (calls.append(1), real(*a, **k))[1])
    preview(client, pid)
    preview(client, pid, 10.0, 20.0)
    assert len(calls) == 1
    preview(client, pid, settings=MINE)
    assert len(calls) == 2
    gen(client, pid)  # another edit: worked out again (its own call included)
    calls.clear()
    preview(client, pid)
    assert len(calls) == 1


def test_the_kept_edits_are_few(client, rig, monkeypatch):
    pid, _ = rig
    gen(client, pid)
    monkeypatch.setattr(api_looks, "KEPT", 2)
    for e in (0.5, 1, 2):
        preview(client, pid, settings=MINE | {"energy": e})
    assert len(api_looks._made) == 2


def test_preview_refusals(client, rig):
    pid, _ = rig
    assert preview(client, pid).json()["error"] == "no_edit"
    gen(client, pid)
    for bad in ({"start": 9, "end": 5}, {"start": 0, "end": 61}, {"start": -1, "end": 5}, {"start": 0, "end": 5, "settings": {"energy": 3, "plan": "club"}}):
        r = client.post(url(pid, "/preview"), json={"settings": HYPE} | bad)
        assert r.status_code == 400, r.text
    assert client.post(url(pid, "/preview")).status_code == 400
    assert client.post("/api/projects/nope/edit/preview", json={"start": 0, "end": 5, "settings": HYPE}).status_code == 404


# -- the seconds of picture a preview plays ----------------------------------------------


def test_part_of_a_proxy_starts_on_a_key_frame_and_covers_what_was_asked(client, media, tmp_path):
    from boothsync.media.ffmpeg import run_ffprobe

    pid = new_project(client)
    import_and_wait_proxies(client, pid, new_camera(client, pid), [media[1]])
    (rec,) = all_recs(project(client, pid))
    at = f"/api/projects/{pid}/proxies/{rec['id']}/part"
    key = lambda t: client.get(at.replace("/part", "/key"), params={"t": t}).json()["t"]
    first = key(1.3)
    assert 0 < first <= 1.3 and key(first) == first and key(0) == pytest.approx(0, abs=0.05)
    r = client.get(at, params={"start": first, "end": 2.4})
    assert r.status_code == 200 and r.headers["content-type"] == "video/mp4", r.text
    assert client.get(at, params={"start": first, "end": 2.4}, headers={"range": "bytes=0-99"}).status_code == 206
    (tmp_path / "p.mp4").write_bytes(r.content)
    info = run_ffprobe(tmp_path / "p.mp4")
    assert [s["codec_type"] for s in info["streams"]] == ["video"]
    assert first + float(info["format"]["duration"]) >= 2.4 - 0.05
    assert len(r.content) < len(client.get(f"/api/projects/{pid}/proxies/{rec['id']}").content)
    assert client.get(at, params={"start": 2, "end": 1}).status_code == 400
    assert client.get(at, params={"start": 0, "end": 61}).status_code == 400
    assert client.get(at.replace(rec["id"], "nope"), params={"start": 0, "end": 1}).status_code == 404
