"""The clips export route: which clips are written or skipped, the file, `last_export` and the list's
export state, and the full set's file staying the same whatever is done to clips."""
from __future__ import annotations

import hashlib
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from boothsync.api import export as export_api
from boothsync.colour_match import CameraMatch
from boothsync.export.timeline import Lumetri
from boothsync.edit.people import PeopleAnalysis
from boothsync.edit.store import clip_edit_path, read_edit, save_edit

from test_analysis_effective import bar_t
from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import clock, rig  # noqa: F401  (fixtures)


def url(pid, tail=""):
    return f"/api/projects/{pid}/export{tail}"


def add(client, pid, op):
    r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [op]})
    assert r.status_code == 200, r.text
    return r.json()["added"]


def span(client, pid, a, b):
    return add(client, pid, {"op": "add_span", "start": bar_t(a), "end": bar_t(b)})


def clip_list(client, pid):
    return {c["id"]: c for c in client.get(f"/api/projects/{pid}/clips").json()["clips"]}


def stored_clip(client, pid, cid):
    return next(c for c in client.get(f"/api/projects/{pid}").json()["clips"] if c["id"] == cid)


def make_edit(client, pid, cid):
    r = client.post(f"/api/projects/{pid}/clips/{cid}/edit/generate", json={"copy": True})
    assert r.status_code == 200, r.text
    return r.json()


def export(client, pid, ids):
    return client.post(url(pid, "/clips"), json={"ids": ids})


def pdir(client, pid):
    return client.app.state.store.project_dir(pid)


@pytest.fixture
def bank(client, rig):
    """Two good clips, one gone stale, one too long for a Reel and one too short."""
    pid, *_ = rig
    drop = add(client, pid, {"op": "add_drop", "t": bar_t(33)})  # 33.75 s
    good = span(client, pid, 90, 106)  # 30 s
    stale = span(client, pid, 2, 18)  # 30 s, its edit made from something else
    make_edit(client, pid, stale)
    edit, _ = read_edit(pdir(client, pid), stale)
    save_edit(pdir(client, pid), edit.model_copy(update={"inputs_hash": "made-from-something-else"}), stale)
    long = span(client, pid, 20, 63)  # 80.6 s
    short = span(client, pid, 110, 116)  # 11.25 s
    return pid, {"drop": drop, "good": good, "stale": stale, "long": long, "short": short}


def test_export_all_skips_and_names(client, bank, clock):
    pid, ids = bank
    names = {cid: c["name"] for cid, c in clip_list(client, pid).items()}
    r = export(client, pid, "all")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["exported"] == [ids["drop"], ids["good"]]  # in the bank's order
    assert body["skipped"] == [
        {"id": ids["stale"], "name": names[ids["stale"]], "reason": "Re-cut it first: the song map or sync changed"},
        {"id": ids["long"], "name": names[ids["long"]], "reason": "Too long for a Reel: 1:20"},
        {"id": ids["short"], "name": names[ids["short"]], "reason": "Too short: 0:11"},
    ]
    path = Path(body["path"])
    assert path.name == "Gig clips 2026-11-18 1405.xml" and path.parent == pdir(client, pid) / "exports"
    root = ET.fromstring(path.read_text("utf-8"))
    seqs = root.findall("bin/children/sequence")
    assert [s.findtext("name") for s in seqs] == [names[ids["drop"]], names[ids["good"]]]
    for s in seqs:
        fmt = s.find("media/video/format/samplecharacteristics")
        assert (fmt.findtext("width"), fmt.findtext("height")) == ("1080", "1920")
    assert isinstance(body["warnings"], list)
    # the drop clip got its edit on the way (copied from the set)
    assert clip_edit_path(pdir(client, pid), ids["drop"]).is_file()
    for key in ("drop", "good"):
        last = stored_clip(client, pid, ids[key])["last_export"]
        assert last["path"] == str(path) and last["at"].startswith("2026-11-18T14:05:07")
    for key in ("stale", "long", "short"):
        assert stored_clip(client, pid, ids[key])["last_export"] is None
    states = {cid: c["export_state"] for cid, c in clip_list(client, pid).items()}
    assert states == {ids["drop"]: "current", ids["good"]: "current", ids["stale"]: "never",
                      ids["long"]: "never", ids["short"]: "never"}


def test_export_state_is_changed_once_the_clip_changes(client, bank, clock):
    pid, ids = bank
    assert export(client, pid, [ids["good"]]).status_code == 200
    assert clip_list(client, pid)[ids["good"]]["export_state"] == "current"
    op = {"op": "rename", "id": ids["good"], "name": "Big one"}  # the sequence's name changes
    r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [op]})
    assert r.status_code == 200
    assert clip_list(client, pid)[ids["good"]]["export_state"] == "changed"


def test_changing_one_clip_leaves_the_others_saved(client, bank, clock):
    """The PATCH's own answer said "changed" for every saved clip, and the app keeps that answer."""
    pid, ids = bank
    assert export(client, pid, [ids["good"]]).status_code == 200
    r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "remove", "id": ids["long"]}]})
    assert {c["id"]: c["export_state"] for c in r.json()["clips"]}[ids["good"]] == "current"


def test_export_state_is_changed_once_the_automatic_colour_reference_moves(client, bank, clock, monkeypatch):
    pid, ids = bank
    monkeypatch.setattr(export_api, "match_cameras", lambda p, ref, span, spans, version: [
        CameraMatch(ref, "reference"), *[CameraMatch(c.id, "matched", Lumetri(exposure=0.2 if ref == c.id else -0.2))
                                         for c in p.cameras if c.id != ref]])
    export_api._COLOUR.clear()
    assert client.patch(url(pid, "/colour"), json={"on": True}).status_code == 200  # automatic reference
    set_shots = gen(client, pid, keep_seed=True)["edit"]["shots"]
    assert export(client, pid, [ids["good"]]).status_code == 200
    assert clip_list(client, pid)[ids["good"]]["export_state"] == "current"
    def reference():
        return export_api.colour_reference(client.app.state.services.load(pid), client.app.state.edit.current(pid)[0].shots)

    # every cut of the full set on the other camera: the automatic reference (and the clip's colour) moves
    other = next(c["id"] for c in client.get(f"/api/projects/{pid}").json()["cameras"] if c["id"] != reference())
    r = client.patch(f"/api/projects/{pid}/edit/shots", json={"ops": [
        {"op": "set_camera", "t": (s["start"] + s["end"]) / 2, "camera_id": other} for s in set_shots]})
    assert r.status_code == 200, r.text
    assert reference() == other
    assert clip_list(client, pid)[ids["good"]]["export_state"] == "changed"


def test_one_clip_is_named_after_it(client, bank, clock):
    pid, ids = bank
    name = clip_list(client, pid)[ids["good"]]["name"]
    body = export(client, pid, [ids["good"], ids["long"]]).json()
    assert body["exported"] == [ids["good"]] and [s["id"] for s in body["skipped"]] == [ids["long"]]
    path = Path(body["path"])
    assert path.name == f"Gig · {name.replace(':', '-')} 2026-11-18 1405.xml"  # a file name has no colons
    root = ET.fromstring(path.read_text("utf-8"))
    assert root.find("bin") is None and root.find("sequence/name").text == name
    # the stored fingerprint is the clip's own file's hash
    assert stored_clip(client, pid, ids["good"])["last_export"]["fingerprint"] == hashlib.sha256(
        path.read_bytes()).hexdigest()
    again = Path(export(client, pid, [ids["good"]]).json()["path"])
    assert again.name == f"Gig · {name.replace(':', '-')} 2026-11-18 1405 (2).xml"  # never over an existing file


def test_very_long_names_are_cut_to_fit_a_file_name(client, bank, clock):
    """An emoji project and clip name (4 bytes a character) still make a file name the drive takes:
    each part cut by bytes, the stamp kept, the chapters file beside it fits too."""
    pid, ids = bank
    assert client.patch(f"/api/projects/{pid}", json={"name": "🎧" * 120}).status_code == 200
    r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "rename", "id": ids["good"], "name": "🔥" * 80}]})
    assert r.status_code == 200, r.text
    r = export(client, pid, [ids["good"]])
    assert r.status_code == 200, r.text
    path = Path(r.json()["path"])
    assert path.is_file() and path.name.endswith(" 2026-11-18 1405.xml") and "🎧" in path.name and "🔥" in path.name
    assert len(export_api.chapters_name(path).name.encode()) <= 255
    gen(client, pid)
    r = client.post(url(pid, "/premiere"))
    assert r.status_code == 200, r.text
    assert len(export_api.chapters_name(Path(r.json()["path"])).name.encode()) <= 255


def test_an_export_that_cannot_be_written_is_a_plain_409(tmp_path):
    from datetime import datetime

    from boothsync.api.services import ApiError

    blocked = tmp_path / "exports"
    blocked.write_text("a file where the folder should be")
    with pytest.raises(ApiError) as e:
        export_api._create(blocked, "Gig", datetime(2026, 11, 18, 14, 5), "x")
    assert e.value.status == 409 and e.value.body["error"] == "cannot_write"


def test_export_clips_two_sequences_one_media_table(client, bank, clock):
    pid, ids = bank
    path = Path(export(client, pid, [ids["drop"], ids["good"]]).json()["path"])
    root = ET.fromstring(path.read_text("utf-8"))
    full = [f for f in root.iter("file") if len(f)]
    urls = [f.findtext("pathurl") for f in full]
    assert len(urls) == len(set(urls))  # each file written once
    assert len({f.get("id") for f in full}) == len(full)  # under its own id
    assert any(u.endswith("r-loud.mp4") for u in urls)
    ids_by_url = {f.findtext("pathurl"): f.get("id") for f in full}
    used = {f.get("id") for f in root.iter("file")}
    assert used == set(ids_by_url.values())  # every reference names a written file
    for seq in root.findall("bin/children/sequence"):
        assert any(f.get("id") == ids_by_url[next(u for u in urls if u.endswith("r-loud.mp4"))]
                   for f in seq.iter("file"))  # GOPRO 1's file in both


def test_an_unreadable_clip_edit_is_made_again_with_a_warning(client, bank, clock):
    pid, ids = bank
    name = clip_list(client, pid)[ids["good"]]["name"]
    make_edit(client, pid, ids["good"])
    path = clip_edit_path(pdir(client, pid), ids["good"])
    path.write_text("{not json", "utf-8")
    body = export(client, pid, [ids["good"]]).json()
    assert body["exported"] == [ids["good"]]
    assert f"{name}'s saved cuts couldn't be read, so they were made again." in body["warnings"]
    assert read_edit(pdir(client, pid), ids["good"])[0] is not None  # a fresh edit, the old file kept aside
    assert path.with_name(f"{path.stem}.unreadable.json").read_text("utf-8") == "{not json"


def test_nothing_to_export(client, bank):
    pid, ids = bank
    r = export(client, pid, [ids["long"], ids["stale"]])
    assert r.status_code == 409 and r.json()["error"] == "nothing_to_export"
    assert not (pdir(client, pid) / "exports").exists() or not list((pdir(client, pid) / "exports").iterdir())


def test_bad_bodies(client, bank):
    pid, _ = bank
    for body in (None, {}, {"ids": "some"}, {"ids": [3]}, {"ids": "all", "x": 1}):
        r = client.post(url(pid, "/clips"), json=body)
        assert r.status_code == 400 and r.json()["error"] == "invalid_body", (body, r.text)
    r = export(client, pid, ["0123456789ab"])
    assert r.status_code == 404 and r.json()["error"] == "unknown_clip"


def test_follow_without_people_warns_and_frames_fixed(client, bank, clock):
    pid, ids = bank
    cams = {c["label"]: c["id"] for c in client.get(f"/api/projects/{pid}").json()["cameras"]}
    assert client.patch(f"/api/projects/{pid}/framing", json={cams["GOPRO 1"]: {"mode": "follow"}}).status_code == 200
    warnings = export(client, pid, [ids["good"]]).json()["warnings"]
    assert "No people found for GOPRO 1 yet: framed fixed." in warnings


def test_clip_work_leaves_the_full_set_file_as_it_was(client, rig, clock):
    pid, loud, _ = rig
    gen(client, pid)
    before = Path(client.post(url(pid, "/premiere")).json()["path"]).read_bytes()
    cid = span(client, pid, 90, 106)
    v = make_edit(client, pid, cid)
    shots = f"/api/projects/{pid}/clips/{cid}/edit/shots"
    r = client.patch(shots, json={"ops": [{"op": "set_span", "start": bar_t(88), "end": bar_t(106)}]})
    assert r.status_code == 200, r.text
    t = v["edit"]["shots"][0]["start"] + 0.1
    r = client.patch(shots, json={"ops": [{"op": "set_framing", "t": t, "framing": {"mode": "fixed", "x": 0.2}}]})
    assert r.status_code == 200, r.text
    assert client.patch(f"/api/projects/{pid}/framing", json={loud: {"mode": "follow", "x": 0.7}}).status_code == 200
    assert export(client, pid, [cid]).status_code == 200
    r = client.post(url(pid, "/premiere"))
    assert r.status_code == 200, r.text
    assert Path(r.json()["path"]).read_bytes() == before


def test_people_are_read_once_per_request(client, bank, clock, monkeypatch):
    pid, ids = bank
    cams = {c["label"]: c["id"] for c in client.get(f"/api/projects/{pid}").json()["cameras"]}
    client.patch(f"/api/projects/{pid}/framing", json={cams["GOPRO 1"]: {"mode": "follow"}})

    def with_proxy(p):
        rec = next(r for c in p.cameras for r in c.recordings if r.id == "r-loud")
        rec.proxy_path = "/v/r-loud-proxy.mp4"

    client.app.state.services.mutate(pid, with_proxy)
    calls = []

    def load(project_dir, rec_id, proxy):
        calls.append(rec_id)
        return PeopleAnalysis(rec_id=rec_id, proxy_mtime_ns=0, samples=[])

    monkeypatch.setattr(export_api, "cached_people", load)
    assert export(client, pid, [ids["drop"], ids["good"]]).status_code == 200  # both clips use GOPRO 1
    assert calls.count("r-loud") == 1
    calls.clear()
    client.get(f"/api/projects/{pid}/clips")  # both exported: two fingerprints
    assert calls.count("r-loud") == 1


def test_a_clips_video_settings_count_for_its_video_only(client, bank, clock):
    pid, ids = bank
    assert export(client, pid, [ids["good"]]).status_code == 200
    video = f"/api/projects/{pid}/export/video"
    was = client.get(video, params={"for": "clip"}).json()["recipe"]

    def pick(**more):
        assert client.put(video, json={"for": "clip", "recipe": {**was, **more}}).status_code == 200
        return clip_list(client, pid)[ids["good"]]["export_state"]

    assert pick(codec="hevc", mbps=50) == "current"  # the Premiere file is the same
    svc = client.app.state.services

    def saved(p):
        from boothsync.api.edit_service import EditService  # noqa: F401
        from boothsync.export.video import clip_mark
        c = next(x for x in p.clips if x.id == ids["good"])
        last = c.last_export.model_copy(update={"path": c.last_export.path.replace(".xml", ".mp4"), "fingerprint": c.last_export.fingerprint + clip_mark(p)})
        p.clips = [x.model_copy(update={"last_export": last}) if x.id == c.id else x for x in p.clips]

    svc.mutate(pid, saved)
    assert clip_list(client, pid)[ids["good"]]["export_state"] == "current"
    assert pick(codec="h264", mbps=8) == "changed"
