"""The angles of a 360 camera (boothsync.angles), from importing its file to the videos and editors' files made of it.

The footage is a sphere painted by direction (ahead blue, behind yellow, right red, left cyan), so a picture says where
its angle looked."""
from __future__ import annotations

import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import unquote

import numpy as np
import pytest

from boothsync.edit.video import video_path

from conftest import make_wav
from test_ai_tools import Ai
from test_api import client, import_and_wait_proxies, media, new_camera, project, wait_idle, wait_for  # noqa: F401
from test_api_analysis import fake, wait_status, with_master  # noqa: F401
from test_api_edit import gen
from test_api_export import clock, url  # noqa: F401

AHEAD, RIGHT, BEHIND = "blue", "red", "yellow"
_IS = {"blue": (0, 0, 255), "red": (255, 0, 0), "yellow": (255, 255, 0), "cyan": (0, 255, 255)}


def make_360(folder: Path, name: str, seconds: float, sound: Path | None = None, w: int = 1280, fps: int = 30) -> Path:
    """Four quarters of a sphere: behind (split over the seam), left, ahead, right. A grain moves over it, as in a real one."""
    h, q = w // 2, w // 4
    boxes = [("yellow", 0, q // 2), ("cyan", q // 2, q), ("blue", q // 2 + q, q), ("red", q // 2 + 2 * q, q), ("yellow", w - q // 2, q // 2)]
    vf = ",".join(f"drawbox=x={x}:y=0:w={n}:h={h}:c={c}:t=fill" for c, x, n in boxes)
    out = folder / name
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=black:s={w}x{h}:r={fps}:d={seconds}",
                    *(["-i", str(sound)] if sound else []), "-vf", vf, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac",
                    "-shortest", str(out)], check=True, capture_output=True)
    return out


def seen(path: Path | str, t: float = 0.5) -> str:
    raw = subprocess.run(["ffmpeg", "-v", "error", *(["-ss", str(t)] if t else []), "-i", str(path), "-frames:v", "1", "-vf", "crop=iw/4:ih/4,scale=1:1:flags=area,format=rgb24",
                          "-f", "rawvideo", "-"], capture_output=True, check=True).stdout
    return min(_IS, key=lambda c: float(np.abs(np.array(_IS[c]) - np.frombuffer(raw[:3], np.uint8)).sum()))


def cams(client, pid) -> dict[str, dict]:
    return {c["label"]: c for c in project(client, pid)["cameras"]}


def path_of(client, pid, cam, tail=""):
    return f"/api/projects/{pid}/cameras/{cam}{tail}"


@pytest.fixture
def three60(client, media, fake, tmp_path):
    """A project whose one camera is 360, with an angle ahead and one behind."""
    sound = make_wav(tmp_path, "s.wav", np.random.default_rng(5).standard_normal(48000 * 100).astype(np.float32) * 0.1)
    f = make_360(tmp_path, "VID_360.mp4", 100, sound, w=640, fps=10)
    pid = with_master(client, media[0])
    wait_status(client, pid, "ready")
    cam = new_camera(client, pid, label="Booth 360")
    import_and_wait_proxies(client, pid, cam, [f])
    r = client.put(path_of(client, pid, cam, "/sphere"), json={"on": True})  # plain colours: too little in it to tell by
    assert r.status_code == 200, r.text
    wait_idle(client, pid)
    rec = project(client, pid)["cameras"][0]["recordings"][0]["id"]
    client.put(f"/api/projects/{pid}/sync/{rec}", json={"offset_s": -5.0})
    r = client.post(path_of(client, pid, cam, "/angles"), json={})
    assert r.status_code == 200, r.text
    client.app.state.services.mutate(pid, lambda p: setattr(p.master_audio, "duration_s", 245.0))
    wait_idle(client, pid)
    return pid, cam, r.json()["id"]


def test_an_angle_is_a_camera_with_the_same_files_and_place(client, three60):
    pid, first, second = three60
    p = project(client, pid)
    a, b = p["cameras"]
    ra, rb = a["recordings"][0], b["recordings"][0]
    assert (a["id"], b["id"], b["angle_of"], b["label"]) == (first, second, first, "Booth 360, angle 2")
    assert ra["id"] != rb["id"] and rb["angle_of"] == ra["id"]
    assert ra["files"] == rb["files"] and ra["proxy_path"] == rb["proxy_path"] is not None
    assert p["sync"][ra["id"]]["offset_s"] == p["sync"][rb["id"]]["offset_s"] == -5.0
    m = ra["media"][0]
    assert m["sphere"] == [640, 320] and (m["width"], m["height"]) == (320, 180)
    assert rb["view"]["yaw"] == pytest.approx(-180) or rb["view"]["yaw"] == pytest.approx(180)


def test_moving_one_on_the_music_moves_them_all(client, three60):
    pid, *_ = three60
    a, b = (c["recordings"][0]["id"] for c in project(client, pid)["cameras"])
    assert client.post(f"/api/projects/{pid}/sync/{b}/nudge", json={"delta_s": 0.25}).status_code == 200
    s = project(client, pid)["sync"]
    assert s[a]["nudge_s"] == s[b]["nudge_s"] == 0.25


def test_every_picture_is_the_angles_own(client, three60):
    pid, first, second = three60
    for cam, says in ((first, AHEAD), (second, BEHIND)):
        rec = next(c for c in project(client, pid)["cameras"] if c["id"] == cam)["recordings"][0]["id"]
        r = client.get(f"/api/projects/{pid}/proxies/{rec}/still", params={"t": 1.0})
        assert r.status_code == 200, r.text
        pic = Path(client.app.state.store.project_dir(pid)) / "one.jpg"
        pic.write_bytes(r.content)
        assert seen(pic, 0) == says


def test_aiming_looks_again_and_the_pictures_follow(client, three60):
    pid, first, second = three60
    folder = client.app.state.store.project_dir(pid)
    rec = cams(client, pid)["Booth 360, angle 2"]["recordings"][0]["id"]
    before = video_path(folder, rec).stat().st_mtime_ns
    r = client.put(path_of(client, pid, second, "/view"), json={"yaw": 90, "pitch": 0, "roll": 0, "fov": 70})
    assert r.status_code == 200, r.text
    wait_idle(client, pid)
    assert video_path(folder, rec).stat().st_mtime_ns != before
    pic = folder / "one.jpg"
    pic.write_bytes(client.get(f"/api/projects/{pid}/proxies/{rec}/still", params={"t": 1.0}).content)
    assert seen(pic, 0) == RIGHT
    assert client.put(path_of(client, pid, second, "/view"), json={"yaw": 900}).status_code == 422


def test_aimed_again_and_again_it_is_still_looked_through_and_nothing_shows_as_cancelled(client, three60):
    pid, first, second = three60
    folder = client.app.state.store.project_dir(pid)
    rec = cams(client, pid)["Booth 360, angle 2"]["recordings"][0]["id"]
    for yaw in (10, 20, 30, 40, 50):
        assert client.put(path_of(client, pid, second, "/view"), json={"yaw": yaw, "pitch": 0, "roll": 0, "fov": 70}).status_code == 200
    out = client.delete(path_of(client, pid, second)).json()["removed"]
    assert client.post(f"/api/projects/{pid}/put-back", json={"removed": [out]}).status_code == 200
    wait_idle(client, pid)
    assert video_path(folder, rec).is_file()
    assert [j["status"] for j in client.get(f"/api/projects/{pid}/jobs").json() if j["kind"] == "video" and j["target"] == rec][-1] == "done"


def test_taking_the_first_angle_out_leaves_the_other_and_undo_brings_it_back(client, three60):
    pid, first, second = three60
    before = project(client, pid)
    gone = client.delete(path_of(client, pid, first)).json()["removed"]
    (left,) = project(client, pid)["cameras"]
    assert left["id"] == second and "angle_of" not in left and "angle_of" not in left["recordings"][0]
    assert left["recordings"][0]["view"] == before["cameras"][1]["recordings"][0]["view"]
    assert project(client, pid)["sync"][left["recordings"][0]["id"]]["offset_s"] == -5.0
    wait_idle(client, pid)
    assert client.post(f"/api/projects/{pid}/put-back", json={"removed": [gone]}).status_code == 200
    wait_idle(client, pid)
    after = project(client, pid)
    assert [(c["id"], c.get("angle_of"), [r["id"] for r in c["recordings"]]) for c in after["cameras"]] == \
        [(c["id"], c.get("angle_of"), [r["id"] for r in c["recordings"]]) for c in before["cameras"]]


def test_a_file_taken_out_is_out_of_every_angle_and_comes_back_to_all(client, three60):
    pid, *_ = three60
    ids = [c["recordings"][0]["id"] for c in project(client, pid)["cameras"]]
    gone = client.delete(f"/api/projects/{pid}/recordings/{ids[1]}").json()["removed"]
    p = project(client, pid)
    assert [c["recordings"] for c in p["cameras"]] == [[], []] and not set(ids) & set(p["sync"])
    client.post(f"/api/projects/{pid}/put-back", json={"removed": [gone]})
    wait_idle(client, pid)
    p = project(client, pid)
    assert [c["recordings"][0]["id"] for c in p["cameras"]] == ids and p["sync"][ids[1]]["offset_s"] == -5.0


def test_moving_the_files_to_a_camera_of_their_own_takes_the_angles_along(client, three60):
    pid, first, second = three60
    rec = project(client, pid)["cameras"][0]["recordings"][0]["id"]
    new = client.post(f"/api/projects/{pid}/recordings/{rec}/move", json={}).json()["id"]
    by = {c["id"]: c for c in project(client, pid)["cameras"]}
    assert set(by) == {new, second} and by[second]["angle_of"] == new and len(by[second]["recordings"]) == 1


def test_a_flat_camera_has_no_angles_and_a_360_one_with_angles_stays_360(client, three60, media):
    pid, first, second = three60
    flat = new_camera(client, pid, label="Flat")
    import_and_wait_proxies(client, pid, flat, [media[1]])
    assert client.post(path_of(client, pid, flat, "/angles"), json={}).json()["error"] == "not_360"
    assert client.put(path_of(client, pid, flat, "/view"), json={}).json()["error"] == "not_360"
    assert client.put(path_of(client, pid, flat, "/sphere"), json={"on": True}).json()["error"] == "not_2_1"
    assert client.put(path_of(client, pid, first, "/sphere"), json={"on": False}).json()["error"] == "has_angles"
    client.delete(path_of(client, pid, second))
    assert client.put(path_of(client, pid, first, "/sphere"), json={"on": False}).status_code == 200
    m = next(c for c in project(client, pid)["cameras"] if c["id"] == first)["recordings"][0]["media"][0]
    assert "sphere" not in m and (m["width"], m["height"]) == (640, 320)


def test_a_cut_shows_its_angle_in_the_editors_files(client, three60, clock):
    pid, first, second = three60
    gen(client, pid)
    angle = {c["recordings"][0]["id"]: says for c, says in zip(project(client, pid)["cameras"], (AHEAD, BEHIND))}
    r = client.post(url(pid, "/premiere"))
    assert r.status_code == 409 and r.json()["error"] == "graded_first"
    view = client.get(url(pid)).json()["graded"]
    assert view["flat"] is True and view["clips"] > 0 and view["bytes"] > 0
    assert client.post(url(pid, "/render"), json={"graded": True}).status_code == 200
    wait_idle(client, pid)
    bad = [j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["status"] == "failed"]
    assert not bad, bad
    r = client.post(url(pid, "/premiere"))
    assert r.status_code == 200, r.text
    assert "Keep the 360 clips folder with this file." in r.json()["warnings"]
    root = ET.fromstring(Path(r.json()["path"]).read_text("utf-8").split("<!DOCTYPE xmeml>")[1])
    files = {f.get("id"): Path(unquote(f.findtext("pathurl")).removeprefix("file://localhost")) for f in root.iter("file") if f.findtext("pathurl")}
    # its sound is the camera's own file's; its picture never is
    used = {files[c.find("file").get("id")] for v in root.iter("video") for c in v.iter("clipitem") if c.find("file") is not None}
    used = {p for p in used if p.parent.name != "stills"}  # a held frame is a picture of its own
    assert used and all(p.parent.name == "Gig 360 clips" and p.is_file() for p in used)
    assert {seen(p, 0) for p in used} <= set(angle.values())
    assert {p.name.startswith("Booth 360, angle 2 ") for p in used if seen(p, 0) == BEHIND} <= {True}
    assert {c.findtext("name") for v in root.iter("video") for c in v.iter("clipitem") if (f := c.find("file")) is not None and files[f.get("id")] in used} == {"Booth 360", "Booth 360, angle 2"}
    assert client.post(url(pid, "/fcpxml"), json={}).status_code == 200
    # aimed elsewhere: it is not what was exported any more
    assert client.get(url(pid)).json()["done"] is True
    client.put(path_of(client, pid, first, "/view"), json={"yaw": 90})
    wait_idle(client, pid)
    v = client.get(url(pid)).json()
    assert v["done"] is False and v["status"] == "ready"  # the cuts are as they were


def test_the_finished_picture_is_the_angles(client, three60):
    pid, *_ = three60
    v = gen(client, pid)
    says = {c["id"]: s for c, s in zip(project(client, pid)["cameras"], (AHEAD, BEHIND))}
    looked = set()
    folder = client.app.state.store.project_dir(pid)
    start = client.get(url(pid)).json()["effective"]["start"]
    for s in v["edit"]["shots"]:
        if s["camera_id"] in looked or s["camera_id"] is None or s.get("hold") is not None or s["end"] - s["start"] < 1:
            continue
        r = client.get(url(pid, "/video/frame"), params={"t": max(0.1, (s["start"] + s["end"]) / 2 - start), "which": "set", "w": 640})
        assert r.status_code == 200, r.text
        pic = folder / "frame.jpg"
        pic.write_bytes(r.content)
        assert seen(pic, 0) == says[s["camera_id"]]
        looked.add(s["camera_id"])
    assert looked == set(says)


def test_the_camera_keeps_its_name_and_how_it_was_held_whichever_angle_says_so(client, three60):
    pid, first, second = three60

    def patch(cam, **body):
        r = client.patch(path_of(client, pid, cam), json=body)
        assert r.status_code == 200, r.text

    def names():
        return [(c["label"], c.get("source")) for c in project(client, pid)["cameras"]]

    patch(first, label="Decks")
    assert names() == [("Decks", "Booth 360"), ("Booth 360, angle 2", "Booth 360")]
    patch(second, source="Left 360")
    assert names() == [("Decks", "Left 360"), ("Booth 360, angle 2", "Left 360")]
    patch(second, motion="mobile", role="crowd")
    assert client.patch(url(pid, f"/cameras/{second}"), json={"mic_distance_m": 12}).status_code == 200
    a, b = project(client, pid)["cameras"]
    assert (a["motion"], b["motion"], a["mic_distance_m"], b["mic_distance_m"]) == ("mobile", "mobile", 12, 12)
    assert (a["role"], b["role"]) == ("wide", "crowd") or a["role"] != "crowd"
    client.delete(path_of(client, pid, first))
    assert names() == [("Booth 360, angle 2", "Left 360")]


def test_the_whole_sphere_is_there_to_aim_in(client, three60, media):
    pid, first, second = three60
    for cam in (first, second):
        r = client.get(path_of(client, pid, cam, "/sphere"))
        assert r.status_code == 200, r.text
        assert r.headers["cache-control"] == "no-cache"
    pic = Path(client.app.state.store.project_dir(pid)) / "all.jpg"
    pic.write_bytes(r.content)
    size = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", str(pic)], capture_output=True, text=True).stdout.strip()
    assert size == "1920,960" and seen(pic, 0) == AHEAD
    flat = new_camera(client, pid, label="Flat")
    import_and_wait_proxies(client, pid, flat, [media[1]])
    assert client.get(path_of(client, pid, flat, "/sphere")).status_code == 404
    # one camera with files of its own in the count, however many angles it has
    assert next(p for p in client.get("/api/projects").json() if p["id"] == pid)["camera_count"] == 2


def test_an_ai_sees_aims_and_adds_angles(client, three60):
    pid, first, second = three60
    ai = Ai(client)
    of = lambda: {c["id"]: c.get("looks") for c in ai("project_status", project_id=pid)["cameras"]}
    assert of()[first] == {"right": 0, "up": 0, "wide": 95, "of_360_camera": "Booth 360"}
    assert ai("aim_angle", project_id=pid, camera_id=second, right=90)["looks"]["right"] == 90
    ai("undo_last_change", project_id=pid)
    assert abs(of()[second]["right"]) == 180
    # aimed by hand since: taking the AI's back leaves it
    ai("aim_angle", project_id=pid, camera_id=second, up=20)
    client.put(path_of(client, pid, second, "/view"), json={"yaw": -90})
    assert "aimed again since" in ai.no("undo_last_change", project_id=pid)
    assert of()[second]["right"] == -90
    new = ai("aim_angle", project_id=pid, camera_id=first, new=True, name="Crowd", right=120, wide=70)
    assert new["name"] == "Crowd" and new["looks"] == {"right": 120, "up": 0, "wide": 70, "of_360_camera": "Booth 360"}
    ai("undo_last_change", project_id=pid)
    assert new["id"] not in of()
    assert "Say where" in ai.no("aim_angle", project_id=pid, camera_id=first)
    assert ai("aim_angle", project_id=pid, camera_id=first, follow=True)["looks"]["follows_the_dj"]
    ai("undo_last_change", project_id=pid)
    assert "follows_the_dj" not in of()[first]
    assert "aim_angle" in ai.no("set_framing", project_id=pid, camera_id=first, across=0.2)
    plain = new_camera(client, pid, label="Flat")
    assert "not a 360" in ai.no("aim_angle", project_id=pid, camera_id=plain, right=5)
    wait_idle(client, pid)


def views(client, pid) -> dict[str, list[float]]:
    return {c["id"]: [(r.get("view") or {}).get("yaw", 0) for r in c["recordings"]] for c in project(client, pid)["cameras"]}


def test_a_file_taken_out_and_put_back_looks_where_it_did(client, three60):
    pid, first, second = three60
    client.put(path_of(client, pid, first, "/view"), json={"yaw": 30})
    client.put(path_of(client, pid, second, "/view"), json={"yaw": -70})
    rec = project(client, pid)["cameras"][0]["recordings"][0]["id"]
    out = client.delete(f"/api/projects/{pid}/recordings/{rec}").json()["removed"]
    assert views(client, pid) == {first: [], second: []}
    assert client.post(f"/api/projects/{pid}/put-back", json={"removed": [out]}).status_code == 200
    assert views(client, pid) == {first: [30], second: [-70]}


def test_a_file_added_later_looks_where_the_camera_does(client, three60, tmp_path):
    pid, first, second = three60
    client.put(path_of(client, pid, first, "/view"), json={"yaw": 90})
    client.app.state.services.mutate(pid, lambda p: p.cameras[0].recordings.append(
        p.cameras[0].recordings[0].model_copy(update={"id": "later", "files": ["/gone/VID_2.mp4"], "view": None}, deep=True)))
    assert views(client, pid) == {first: [90, 90], second: [pytest.approx(180, abs=360), pytest.approx(180, abs=360)]}
    assert len(set(views(client, pid)[second])) == 1


def test_360_switched_off_and_on_again_looks_where_it_did(client, three60):
    pid, first, second = three60
    client.delete(path_of(client, pid, second))
    client.put(path_of(client, pid, first, "/view"), json={"yaw": 40, "fov": 70})
    for on in (False, True):
        assert client.put(path_of(client, pid, first, "/sphere"), json={"on": on}).status_code == 200
    assert project(client, pid)["cameras"][0]["recordings"][0]["view"]["yaw"] == 40
    wait_idle(client, pid)


def test_what_was_worked_out_from_an_old_view_is_not_used_for_a_new_one(client, three60):
    from boothsync.api.export import _match_key
    from boothsync.colour_samples import _name, places
    from boothsync.locate import same_recording
    from boothsync.media.sphere import as_flat

    pid, first, second = three60
    load = lambda: client.app.state.services.load(pid)
    names = lambda p: (_match_key(p, first, (0, 60)), _name(places(p, p.cameras[1], [10.0, 20.0], {p.cameras[1].recordings[0].id: (0.0, 60.0)})))
    was = names(load())
    client.put(path_of(client, pid, second, "/view"), json={"yaw": 90})
    now = names(load())
    assert was[0] != now[0] and was[1] != now[1]
    m = load().cameras[0].recordings[0].media[0]  # moved files are known whichever way they were taken
    assert same_recording(as_flat(m), m) and same_recording(m, as_flat(m))
    wait_idle(client, pid)


def test_a_preview_made_again_keeps_nothing_of_a_view_changed_meanwhile(client, three60, monkeypatch):
    from boothsync.api import services as services_mod
    from boothsync.project.models import View

    pid, first, second = three60
    svc = client.app.state.services
    a, b = (c.recordings[0].id for c in svc.load(pid).cameras)
    folder = svc.store.project_dir(pid)
    assert video_path(folder, a).is_file() and video_path(folder, b).is_file()
    real = services_mod.make_proxy

    def slow(*args, **kw):
        out = real(*args, **kw)
        monkeypatch.setattr(svc, "_look_through", lambda *_a, **_k: None)  # so what stays is what was carried over
        svc.aim(pid, second, View(yaw=90))
        return out

    monkeypatch.setattr(services_mod, "make_proxy", slow)
    svc.submit_proxy(pid, a, same_picture=True)
    wait_idle(client, pid)
    assert video_path(folder, a).is_file() and not video_path(folder, b).is_file()


def test_aiming_an_angle_leaves_the_cuts_alone(client, three60):
    pid, first, second = three60
    url = f"/api/projects/{pid}/edit"
    # aimed before there are cuts: what is found in the new picture is what they are made with
    client.put(path_of(client, pid, second, "/view"), json={"yaw": 100})
    assert "picture_was" not in project(client, pid)["cameras"][1]["recordings"][0]
    wait_idle(client, pid)
    before = gen(client, pid)["edit"]
    clip = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "add_span", "start": 20.0, "end": 40.0}]}).json()["added"]
    wait_idle(client, pid)
    r = client.post(f"/api/projects/{pid}/clips/{clip}/edit/generate", json={"copy": True})
    assert r.status_code == 200, r.text
    for yaw in (130, 160):
        client.put(path_of(client, pid, second, "/view"), json={"yaw": yaw})
        for _ in range(2):  # while it is looked through again, and after
            now = client.get(url).json()
            assert now["status"] == "ready" and now["edit"]["shots"] == before["shots"]
            assert client.get(f"/api/projects/{pid}/clips/{clip}/edit").json()["status"] == "ready"
            assert not any(c["stale"] for c in client.get(f"/api/projects/{pid}/clips").json()["clips"])
            wait_idle(client, pid)


def test_people_found_only_after_an_angle_was_aimed_again_leave_the_cuts_alone(client, three60):
    from boothsync.edit.people import Box, PeopleAnalysis, people_path, save_people

    pid, _first, second = three60
    rec = project(client, pid)["cameras"][1]["recordings"][0]
    folder = client.app.state.store.project_dir(pid)
    wait_idle(client, pid)
    people_path(folder, rec["id"]).unlink(missing_ok=True)
    gen(client, pid)
    for yaw in (130, 160):
        client.put(path_of(client, pid, second, "/view"), json={"yaw": yaw})
        wait_idle(client, pid)
        seen = [[Box(x=0.5, y=0.5, w=0.2, h=0.6, conf=0.9)]] * 4
        save_people(folder, PeopleAnalysis(rec_id=rec["id"], proxy_mtime_ns=Path(rec["proxy_path"]).stat().st_mtime_ns, rate=2.0, samples=seen))
        assert client.get(f"/api/projects/{pid}/edit").json()["status"] == "ready"
