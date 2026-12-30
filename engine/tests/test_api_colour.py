"""Colour through the API: how each camera was filmed, the look over the set, the maker's own colour file,
the colour files saved beside an export, and the MP4's size, quality and sound on its own."""
from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

from boothsync import grade
from boothsync.api import export as export_api
from boothsync.app import create_app
from boothsync.colour_files import choose_file, use_again
from boothsync.media.color import own_cube_path, write_cube
from boothsync.project.models import RoomSound

from conftest import TEST_HOSTS, make_video
from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import clock, rig, url  # noqa: F401
from test_api_export_crowd_stem import live  # noqa: F401
from test_api_export_features import _wait


def _state(view, cam):
    return next(c for c in view["cameras"] if c["camera_id"] == cam)


def _here(svc, pid, folder):
    """The cameras' files on disk (the test project names some that aren't: a drive that is away)."""
    def put(p):
        for r in (r for c in p.cameras for r in c.recordings):
            f = make_video(folder, f"{r.id}.mp4", seconds=0.5)
            r.files, r.media = [str(f)], [r.media[0].model_copy(update={"path": str(f)})]

    svc.mutate(pid, put)


def test_a_camera_is_normal_until_it_or_the_user_says_log(client, rig):
    pid, loud, _ = rig
    base = f"/api/projects/{pid}/colour"
    v = client.get(base).json()
    assert _state(v, loud)["choice"] is None and _state(v, loud)["profile"] == "standard"
    assert [x["name"] for x in v["looks"]] == ["natural", "warm", "cool", "punchy", "mono"]
    assert v["look"] == {"name": "natural", "strength": 100} and v["match"] == {"on": False, "curves": {}}
    v = client.put(f"{base}/cameras/{loud}", json={"profile": "dlog_m"}).json()
    s = _state(v, loud)
    assert (s["choice"], s["profile"], s["approximate"]) == ("dlog_m", "dlog_m", True)
    assert _state(client.put(f"{base}/cameras/{loud}", json={"profile": None}).json(), loud)["profile"] == "standard"
    assert client.put(f"{base}/cameras/{loud}", json={"profile": "sepia"}).status_code == 400
    assert client.put(f"{base}/cameras/{loud}", json={}).status_code == 400
    assert client.put(f"{base}/cameras/nope", json={"profile": None}).status_code == 404


def test_the_colour_and_the_match_are_one_change(client, rig, tmp_path):
    pid, loud, _ = rig
    base = f"/api/projects/{pid}/colour"
    svc = client.app.state.services
    client.put(f"{base}/cameras/{loud}", json={"profile": "dlog_m"})
    # its files are away, so its colour can't be read: the match isn't changed for nothing
    assert not client.put(f"{base}/cameras/{loud}", json={"profile": None, "match": True}).json()["match"]["on"]
    _here(svc, pid, tmp_path)
    assert client.put(f"{base}/cameras/{loud}", json={"profile": None, "match": True}).json()["match"]["on"]
    assert svc.load(pid).colour_match.version == 3
    assert client.put(f"{base}/cameras/{loud}", json={"profile": None, "match": 1}).status_code == 400


def test_a_match_from_before_changes_only_when_turned_on_again(client, rig):
    pid, _, _ = rig
    svc = client.app.state.services
    svc.mutate(pid, lambda p: setattr(p.colour_match, "on", True))
    route = f"/api/projects/{pid}/export/colour"
    client.patch(route, json={"strength": 80})
    assert svc.load(pid).colour_match.version == 1
    client.patch(route, json={"on": False})
    client.patch(route, json={"on": True})
    assert svc.load(pid).colour_match.version == 3


def test_new_colour_keeps_what_was_found_in_the_picture(client, rig, monkeypatch):
    """Only the colour of a preview changes: finding people again found a few others, and the cuts moved."""
    from boothsync.api import services as sv
    from boothsync.edit.people import PeopleAnalysis, load_people, save_people
    from boothsync.edit.video import VideoAnalysis, load_video, save_video

    pid, loud, _ = rig
    svc = client.app.state.services
    folder = svc.store.project_dir(pid)
    rec = next(c for c in svc.load(pid).cameras if c.id == loud).recordings[0]
    old = folder / "proxies" / f"{rec.id}.mp4"
    old.parent.mkdir(parents=True, exist_ok=True)
    old.write_bytes(b"old")

    def put(p):
        next(r for c in p.cameras for r in c.recordings if r.id == rec.id).proxy_path = str(old)

    svc.mutate(pid, put)
    save_video(folder, VideoAnalysis(rec_id=rec.id, proxy_mtime_ns=old.stat().st_mtime_ns, usable=[True], motion=[0.0], shake=[0.0]))
    before = load_video(folder, rec.id, old).picture
    save_people(folder, PeopleAnalysis(rec_id=rec.id, proxy_mtime_ns=old.stat().st_mtime_ns, samples=[[]]))

    def remade(_rec, _dir, _progress):
        old.write_bytes(b"new")
        os.utime(old, ns=(1, old.stat().st_mtime_ns + 5_000_000_000))
        return old

    monkeypatch.setattr(sv, "make_proxy", remade)
    job = svc.submit_proxy(pid, rec.id, same_picture=True)
    assert _wait(client, pid, job.id)["status"] == "done"
    assert old.read_bytes() == b"new" and load_people(folder, rec.id, old) is not None
    assert load_video(folder, rec.id, old).picture == before  # so the edit's hash, and its cuts, stay


def test_changing_the_colour_back_stops_the_preview_with_the_other_one(client, rig, monkeypatch, tmp_path):
    """The old preview is right again, so the one being made must not take its place."""
    import time

    from boothsync.api import services as sv

    pid, loud, _ = rig
    svc = client.app.state.services
    _here(svc, pid, tmp_path)
    rec = next(c for c in svc.load(pid).cameras if c.id == loud).recordings[0]
    old = svc.store.project_dir(pid) / "proxies" / f"{rec.id}.mp4"
    old.parent.mkdir(parents=True, exist_ok=True)
    old.write_bytes(b"old")

    def put(p):
        next(r for c in p.cameras for r in c.recordings if r.id == rec.id).proxy_path = str(old)

    svc.mutate(pid, put)
    from boothsync.media.color import lut_for

    lut = lut_for("gp_log")  # its colour is in it, as they all once were
    Path(f"{old}.json").write_text(json.dumps({"lut_path": str(lut), "lut_mtime_ns": lut.stat().st_mtime_ns}))
    base = f"/api/projects/{pid}/colour/cameras/{loud}"
    client.put(base, json={"profile": "gp_log"})

    def slow(_rec, _dir, progress):
        for _ in range(500):
            progress(0.1, "Making the preview")  # raises once the job is cancelled
            time.sleep(0.01)
        old.write_bytes(b"wrong color")
        return old

    monkeypatch.setattr(sv, "make_proxy", slow)
    client.put(base, json={"profile": "slog3"})
    (job,) = [j for j in svc.jobs.list(pid) if j.kind == "proxy" and j.status in ("queued", "running")]
    client.put(base, json={"profile": "gp_log"})
    assert _wait(client, pid, job.id)["status"] == "cancelled"
    assert not [j for j in svc.jobs.list(pid) if j.kind == "proxy" and j.status in ("queued", "running")]
    assert old.read_bytes() == b"old"


def _give_preview(svc, pid, cam_id, lut_path=None):
    """The camera's recording with a preview on disk made with `lut_path` (None: as filmed)."""
    rec = next(c for c in svc.load(pid).cameras if c.id == cam_id).recordings[0]
    proxy = svc.store.project_dir(pid) / "proxies" / f"{rec.id}.mp4"
    proxy.parent.mkdir(parents=True, exist_ok=True)
    proxy.write_bytes(b"preview")
    Path(f"{proxy}.json").write_text(json.dumps({"lut_path": lut_path, "lut_mtime_ns": 1 if lut_path else None}))

    def put(p):
        next(r for c in p.cameras for r in c.recordings if r.id == rec.id).proxy_path = str(proxy)

    svc.mutate(pid, put)
    return rec.id


def test_another_log_shows_at_once_with_no_new_preview(client, rig):
    pid, loud, _ = rig
    svc = client.app.state.services
    rid = _give_preview(svc, pid, loud)
    before = {j.id for j in svc.jobs.list(pid)}
    tags = []
    for profile in ("gp_log2", "gp_log", "standard"):
        s = _state(client.put(f"/api/projects/{pid}/colour/cameras/{loud}", json={"profile": profile}).json(), loud)
        assert s["stale"] is False
        tags.append(s["live"][rid]["preview"])
    assert tags[0] and tags[1] and tags[0] != tags[1] and tags[2] is None
    assert {j.id for j in svc.jobs.list(pid)} == before


def test_a_preview_with_another_log_in_it_is_made_again_once(client, rig, monkeypatch, tmp_path):
    """Two changes while it is made need no second start: what is being made is as filmed."""
    import time

    from boothsync.api import services as sv

    pid, loud, _ = rig
    svc = client.app.state.services
    _here(svc, pid, tmp_path)
    _give_preview(svc, pid, loud, "/luts/gp_log2-v1.cube")

    def slow(_rec, _dir, progress):
        while True:
            progress(0.1, "Making the preview")
            time.sleep(0.01)

    monkeypatch.setattr(sv, "make_proxy", slow)
    seen = set()
    for profile in ("gp_log", "slog3"):
        s = _state(client.put(f"/api/projects/{pid}/colour/cameras/{loud}", json={"profile": profile}).json(), loud)
        assert s["stale"] is True
        seen |= {j.id for j in svc.jobs.list(pid) if j.kind == "proxy" and j.status in ("queued", "running")}
    assert len(seen) == 1
    svc.jobs.cancel(seen.pop())


def test_the_colour_the_app_draws_with_is_the_exports(client, rig):
    from boothsync.media.color import converter

    pid, loud, _ = rig
    svc = client.app.state.services
    rid = _give_preview(svc, pid, loud)
    url_ = f"/api/projects/{pid}/colour/cube/{rid}"
    assert client.get(url_).status_code == 404  # normal: nothing to put on
    s = _state(client.put(f"/api/projects/{pid}/colour/cameras/{loud}", json={"profile": "gp_log"}).json(), loud)
    r = client.get(url_, params={"v": s["live"][rid]["preview"]})
    assert "immutable" in r.headers["cache-control"]
    n = int.from_bytes(r.content[:4], "little")
    rgba = np.frombuffer(r.content[20:], "<f2").reshape(n, n, n, 4)
    want = converter("gp_log")(np.array([20, 5, 3]) / (n - 1))
    assert n == 65 and np.abs(rgba[3, 5, 20, :3] - want).max() < 1e-3  # red varies fastest


def test_a_look_is_drawn_on_every_camera_by_the_table(client, rig):
    pid, loud, _ = rig
    svc = client.app.state.services
    rid = _give_preview(svc, pid, loud)
    view = client.patch(f"/api/projects/{pid}/colour/look", json={"name": "mono", "strength": 100}).json()
    live = _state(view, loud)["live"][rid]
    assert live["preview"] and live["preview"] == live["original"]
    r = client.get(f"/api/projects/{pid}/colour/cube/{rid}", params={"v": live["original"], "of": "original"})
    last = np.frombuffer(r.content[20:], "<f2").reshape(-1, 4)[64]  # full red
    assert "immutable" in r.headers["cache-control"] and np.ptp(last[:3]) < 1e-3
    assert client.get(f"/api/projects/{pid}/colour/cube/{rid}", params={"v": "old"}).headers["cache-control"] == "no-store"


def test_a_table_is_the_one_its_name_says_whatever_the_look_is_now(client, rig):
    pid, loud, _ = rig
    rid = _give_preview(client.app.state.services, pid, loud)
    at = lambda v: client.get(f"/api/projects/{pid}/colour/cube/{rid}", params={"v": v})  # noqa: E731
    tag = lambda s: _state(client.patch(f"/api/projects/{pid}/colour/look", json={"name": "mono", "strength": s}).json(), loud)["live"][rid]["preview"]  # noqa: E731
    half = tag(50)
    was = at(half).content
    full = tag(100)
    assert half != full and at(half).content == was != at(full).content  # asked for late: still its own
    grade._named.clear()  # the engine started again
    late = at(half)
    assert late.headers["cache-control"] == "no-store" and late.content == at(full).content


def test_a_rooms_sound_has_no_colour(client, rig):
    pid, loud, _ = rig
    svc = client.app.state.services

    def move(p):
        cam = next(c for c in p.cameras if c.id == loud)
        p.room_sounds.append(RoomSound(id="room", label="Room", recordings=[cam.recordings[0].model_copy(update={"id": "roomrec"})]))

    svc.mutate(pid, move)
    assert client.get(f"/api/projects/{pid}/colour/cube/roomrec").status_code == 404


def test_without_room_for_the_colour_file_the_picture_shows_as_filmed(client, rig, monkeypatch):
    pid, loud, _ = rig
    base = f"/api/projects/{pid}/colour"
    client.put(f"{base}/cameras/{loud}", json={"profile": "gp_log"})

    def full(*a, **k):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(grade, "rec_lut", full)
    live = _state(client.get(base).json(), loud)["live"]
    assert live and all(v["original"] is None for v in live.values())


def test_the_makers_own_file_is_checked_copied_and_let_go(client, rig, tmp_path):
    pid, loud, _ = rig
    base = f"/api/projects/{pid}/colour"
    client.put(f"{base}/cameras/{loud}", json={"profile": "dlog_m"})
    good, bad = tmp_path / "DJI D-Log M to Rec709.cube", tmp_path / "bad.cube"
    write_cube(good, lambda x: x, 2)
    bad.write_text("hello")
    r = client.post(f"{base}/file", json={"profile": "dlog_m", "path": str(bad)})
    assert r.status_code == 400 and r.json()["error"] == "bad_colour_file"
    assert client.post(f"{base}/file", json={"profile": "dlog_m", "path": str(tmp_path / "gone.cube")}).status_code in (400, 409)
    v = client.post(f"{base}/file", json={"profile": "dlog_m", "path": str(good)}).json()
    assert next(p for p in v["profiles"] if p["id"] == "dlog_m")["own_file"] == good.name
    assert _state(v, loud)["approximate"] is False
    good.unlink()  # a copy is kept: the original can go
    assert _state(client.get(base).json(), loud)["own_file"]
    v = client.post(f"{base}/file", json={"profile": "dlog_m", "path": None}).json()
    assert next(p for p in v["profiles"] if p["id"] == "dlog_m")["own_file"] is None and _state(v, loud)["approximate"]


def test_a_makers_file_that_cuts_off_strong_colours_says_so(client, rig, tmp_path):
    pid, loud, _ = rig
    base = f"/api/projects/{pid}/colour"
    v = client.put(f"{base}/cameras/{loud}", json={"profile": "gp_log"}).json()
    assert _state(v, loud)["tested"] and not _state(v, loud)["file_clips"]  # BoothSync's own

    def use(fn):
        write_cube(tmp_path / "maker.cube", fn, 17)
        return _state(client.post(f"{base}/file", json={"profile": "gp_log", "path": str(tmp_path / "maker.cube")}).json(), loud)

    hard = use(lambda x: np.clip(x.mean(axis=-1, keepdims=True) + (x - x.mean(axis=-1, keepdims=True)) * 6, 0, 1))
    assert hard["own_file"] and hard["file_clips"] and not hard["tested"]
    assert use(lambda x: x * 0.8 + 0.1)["file_clips"] is False
    v = client.post(f"{base}/file", json={"profile": "gp_log", "path": None}).json()
    assert not _state(v, loud)["file_clips"]


def test_a_replaced_or_stopped_own_file_comes_back(client, rig, tmp_path):
    pid, loud, _ = rig
    base = f"/api/projects/{pid}/colour"
    client.put(f"{base}/cameras/{loud}", json={"profile": "dlog_m"})
    one, two, bad = tmp_path / "one.cube", tmp_path / "two.cube", tmp_path / "bad.cube"
    write_cube(one, lambda x: x, 2)
    write_cube(two, lambda x: x * 0.5, 2)
    bad.write_text("hello")
    texts = {f.name: f.read_text() for f in (one, two)}

    def use(**body):
        r = client.post(f"{base}/file", json={"profile": "dlog_m", **body})
        return r.status_code, r.json()

    def used(v):
        name = next(p for p in v["profiles"] if p["id"] == "dlog_m")["own_file"]
        assert (name is None) == (not own_cube_path("dlog_m").is_file())
        assert name is None or own_cube_path("dlog_m").read_text() == texts[name]
        return name

    v = use(path=str(one))[1]
    assert used(v) == "one.cube" and v["replaced"] is None  # there was none before it
    v = use(path=str(two))[1]
    first = v["replaced"]
    assert used(v) == "two.cube" and first
    kept = own_cube_path("dlog_m").parent / "replaced" / "dlog_m"
    assert use(path=str(bad))[0] == 400 and len(list(kept.iterdir())) == 1  # refused: nothing more is kept
    one.unlink()
    two.unlink()  # the user's own files can go: BoothSync has its copies
    v = use(replaced=first)[1]
    assert used(v) == "one.cube"
    v = use(replaced=v["replaced"])[1]  # and forward again
    assert used(v) == "two.cube"
    v = use(path=None)[1]
    assert used(v) is None and _state(v, loud)["approximate"]
    v = use(replaced=v["replaced"])[1]
    assert used(v) == "two.cube" and v["replaced"] is None and not _state(v, loud)["approximate"]

    for odd in ("../../dlog_m", "", "0" * 32):
        assert use(replaced=odd)[0] == 404
    assert use(replaced=None)[0] == 400 and use(path=None, replaced=first)[0] == 400
    assert client.post(f"{base}/file", json={"profile": "gp_log", "replaced": first}).status_code == 404  # another log's


def test_the_files_kept_for_an_undo_go_when_the_engine_starts(tmp_path):
    good = tmp_path / "good.cube"
    write_cube(good, lambda x: x, 2)
    choose_file("dlog_m", good)
    was = choose_file("dlog_m", good)
    kept = own_cube_path("dlog_m").parent / "replaced"
    assert (kept / "dlog_m" / was).is_dir()
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)):
        assert not kept.exists()
        assert own_cube_path("dlog_m").is_file()  # the one in use stays
        with pytest.raises(LookupError):
            use_again("dlog_m", was)


def test_look_and_log_go_beside_the_editors_files_never_into_them(client, rig, clock):
    pid, loud, _ = rig
    gen(client, pid)
    base = f"/api/projects/{pid}/colour"
    plain = client.post(url(pid, "/premiere")).json()
    assert plain["files"]["colour"] == [] and client.get(url(pid)).json()["done"] is True
    client.put(f"{base}/cameras/{loud}", json={"profile": "gp_log"})
    assert client.patch(f"{base}/look", json={"name": "warm", "strength": 60}).json()["look"] == {"name": "warm", "strength": 60}
    assert client.patch(f"{base}/look", json={"name": "teal"}).status_code == 400
    assert client.patch(f"{base}/look", json={"strength": 101}).status_code == 400
    assert client.get(url(pid)).json()["done"] is False
    body = client.post(url(pid, "/premiere")).json()
    files = [Path(p) for p in body["files"]["colour"]]
    assert len(files) == 2 and files[1].name == "Look - Warm club.cube" and all(f.is_file() for f in files)
    assert files[0].parent == Path(body["path"]).with_name(f"{Path(body['path']).stem} color")
    said = " ".join(body["warnings"])
    assert "was filmed flat (log)" in said and "Warm club" in said
    xml = Path(body["path"]).read_text("utf-8")
    assert "<lognote>Filmed in GP-Log (log)" in xml and "Lumetri" not in xml
    fcp = client.post(url(pid, "/fcpxml"), json={}).json()
    assert len(fcp["colour_files"]) == 2 and "Filmed flat (GP-Log)" in Path(fcp["path"]).read_text("utf-8")
    # one name for both editors: the colour files are the same, so no second folder of them
    client.patch(url(pid, "/settings"), json={"file_name": "Both"})
    named = [client.post(url(pid, end), json={}).json() for end in ("/premiere", "/fcpxml")]
    folders = {Path(f).parent for f in [*named[0]["files"]["colour"], *named[1]["colour_files"]]}
    assert len(folders) == 1 and all(Path(f).is_file() for f in named[1]["colour_files"])
    assert not [p for p in folders.pop().parent.iterdir() if p.name.endswith("color (2)")]
    # another look since: its own folder, and the first export keeps the files it came with
    client.patch(f"{base}/look", json={"name": "cool"})
    again = client.post(url(pid, "/fcpxml"), json={"exists": "both"}).json()
    assert {Path(f).name for f in again["colour_files"]} != {Path(f).name for f in named[1]["colour_files"]}
    assert all(Path(f).is_file() for f in named[0]["files"]["colour"])


def test_the_mp4_estimate_follows_its_size_and_quality(client, rig):
    pid, *_ = rig
    gen(client, pid)
    client.post(url(pid, "/premiere"))
    a = client.get(url(pid)).json()["mp4"]
    v = client.patch(url(pid, "/settings"), json={"video": {"size": "2160", "mbps": 20}}).json()
    b = v["mp4"]
    assert (b["width"], b["height"]) == (3840, 2160) and b["seconds"] == a["seconds"] and b["render_s"] >= a["render_s"]
    assert client.patch(url(pid, "/settings"), json={"video": {"size": "2160", "mbps": 90}}).json()["mp4"]["bytes"] > 3 * b["bytes"]
    assert v["done"] is True  # the MP4's own settings leave the editors' files as they were
    assert client.patch(url(pid, "/settings"), json={"video": {"size": "640"}}).status_code == 400


@pytest.mark.parametrize(("kind", "codec"), [("wav", "pcm_s24le"), ("m4a", "aac")])
def test_the_sound_on_its_own(client, live, clock, monkeypatch, kind, codec):
    pid, *_ = live
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    job = client.post(url(pid, "/render"), json={"audio": kind}).json()
    assert job["target"] == "audio"
    assert _wait(client, pid, job["id"], 60)["status"] == "done"
    got = client.get(url(pid, f"/render/{job['id']}")).json()
    assert got["path"].endswith(f".{kind}") and Path(got["path"]).stem == "Gig"
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name:format=duration", "-of", "csv=p=0",
                          got["path"]], capture_output=True, text=True, check=True).stdout.split()
    assert out[0] == codec and float(out[1]) == pytest.approx(got["seconds"], abs=0.1)
    assert client.post(url(pid, "/render"), json={"audio": "ogg"}).status_code == 400


def test_an_old_hdr_preview_is_made_again_by_itself_once(client, rig, monkeypatch, tmp_path):
    """Its colour went in and its tags said HDR, so the app showed it converted twice."""
    from boothsync.api import services as sv

    pid, loud, _ = rig
    svc = client.app.state.services
    rid = _give_preview(svc, pid, loud, "/luts/hlg_to_rec709.cube")

    film = tmp_path / "film.mp4"

    def hdr(p):
        rec = next(r for c in p.cameras for r in c.recordings if r.id == rid)
        rec.files, m = [str(film)], rec.media[0]
        m.color_profile, m.color_transfer, m.color_primaries = "hdr_hlg", "arib-std-b67", "bt2020"

    svc.mutate(pid, hdr)
    made = []

    def fake(rec, _dir, _progress):
        made.append(rec.id)
        Path(f"{rec.proxy_path}.json").write_text(json.dumps({"lut_path": None, "says": "bt709"}))
        return Path(rec.proxy_path)

    monkeypatch.setattr(sv, "make_proxy", fake)
    svc._previews_checked.clear()  # the engine started again, after an update
    client.get(f"/api/projects/{pid}")
    assert not made and not _state(client.get(f"/api/projects/{pid}/colour").json(), loud)["stale"]  # its drive is away
    film.write_bytes(b"film")
    client.get(f"/api/projects/{pid}")
    client.get(f"/api/projects/{pid}")
    jobs = [j for j in svc.jobs.list(pid) if j.kind == "proxy" and j.target == rid]
    assert _wait(client, pid, jobs[-1].id)["status"] == "done"
    assert made == [rid]
    s = _state(client.get(f"/api/projects/{pid}/colour").json(), loud)
    assert not s["stale"] and s["live"][rid]["preview"] and s["live"][rid]["original"] is None  # the browser does its files
    tag = s["live"][rid]["preview"]
    assert client.get(f"/api/projects/{pid}/colour/cube/{rid}", params={"v": tag}).status_code == 200


def test_a_file_that_does_not_say_is_asked_about_until_the_user_answers(client, rig):
    pid, loud, _ = rig
    base = f"/api/projects/{pid}/colour"
    svc = client.app.state.services

    def ask(p, value):
        for c in p.cameras:
            for r in c.recordings:
                r.media[0].color_ask = value

    svc.mutate(pid, lambda p: ask(p, "standard"))
    assert _state(client.get(base).json(), loud)["ask"] == "standard"
    assert _state(client.put(f"{base}/cameras/{loud}", json={"profile": "standard"}).json(), loud)["ask"] is None
    client.put(f"{base}/cameras/{loud}", json={"profile": None})
    svc.mutate(pid, lambda p: ask(p, None))
    client.put(f"{base}/cameras/{loud}", json={"profile": "log", "asked": True})  # its file says: not asked, not changed
    assert _state(client.get(base).json(), loud)["choice"] is None  # a project from before: never asked
    assert _state(client.get(base).json(), loud)["ask"] is None
