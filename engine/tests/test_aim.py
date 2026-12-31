"""Where the cuts of a 360 angle look (boothsync.aim): held their own way, going from one view to another, or following the
DJ, in the finished pictures and in the files for the editors."""
from __future__ import annotations

import math
import os
import subprocess
import threading
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import unquote

import numpy as np
import pytest

from boothsync.aim import MOVE_STEPS, Turning, _dj_in, moved
from boothsync.edit import people as people_mod
from boothsync.edit.people import Box, PeopleAnalysis
from boothsync.media.probe import probe_file
from boothsync.media.sphere import as_sphere, look_at, shaped, where, wide_of
from boothsync.project.models import Aim, View
from boothsync.sphere_follow import AREAS, Path360, region

from test_ai_tools import Ai
from test_angles import AHEAD, BEHIND, RIGHT, make_360, path_of, seen, three60  # noqa: F401
from test_api import client, media, project, wait_for, wait_idle  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_continuity import media as picture
from test_api_export import clock, url  # noqa: F401

FRONT, SIDE = {"yaw": 0, "pitch": 0, "roll": 0, "fov": 60}, {"yaw": 90, "pitch": 0, "roll": 0, "fov": 60}


# -- the sums --------------------------------------------------------------------------------


@pytest.mark.parametrize("view", [View(), View(yaw=170, pitch=30, roll=12, fov=70), View(yaw=-60, pitch=-50, fov=110)])
def test_where_is_look_at_the_other_way(view):
    for w, h in ((16, 9), (9, 16), (1, 1)):
        for x, y in ((0.5, 0.5), (0.1, 0.9), (0.8, 0.3)):
            assert where(view, w, h, *look_at(view, w, h, x, y)) == pytest.approx((x, y), abs=1e-6)
    assert where(View(), 16, 9, 180, 0) is None


def test_a_move_starts_and_stops_gently_and_takes_the_short_way():
    aim = Aim(mode="move", view=View(yaw=170, fov=60), end=View(yaw=-150, pitch=20, fov=100))
    assert moved(aim, 0) == aim.view and moved(aim, 1).yaw == pytest.approx(-150) and moved(aim, 1).fov == 100
    assert moved(aim, 0.5).yaw == pytest.approx(-170)  # over the back, not round the front
    assert abs(moved(aim, 0.01).yaw - 170) < 0.05
    # straight lines between the corners are never far off the move
    tr = Turning(aim, None, 10.0, 14.0)
    c = tr.corners(9.0, 15.0)
    assert len(c) == MOVE_STEPS + 3 and tr.at(9) == aim.view
    for a, b in zip(c, c[1:]):
        mid = tr.at((a + b) / 2)
        assert abs((tr.at(a).pitch + tr.at(b).pitch) / 2 - mid.pitch) < 0.01


def test_a_late_picture_moves_with_its_sound():
    """A camera whose picture is 0.2 s ahead of its sound: the move still starts on the cut."""
    aim = Aim(mode="move", view=View(), end=View(yaw=90))
    assert Turning(aim, None, 10, 12, late=0.2).at(9.8).yaw == 0
    assert Turning(aim, None, 10, 12, late=0.2).at(11.8).yaw == pytest.approx(90)


def test_a_view_is_made_in_the_frames_own_shape():
    m = as_sphere(picture(5760, 2880))
    assert shaped(m, (1920, 1080)) is m
    long = max(m.width, m.height)
    tall = shaped(m, (1080, 1920))
    assert (tall.width, tall.height) == (2 * round(long * 9 / 32), long) and tall.sphere == m.sphere
    flat = picture(1920, 1080)
    assert shaped(flat, (1080, 1920)) is flat


def test_every_place_a_view_can_look_is_near_one_people_are_looked_for_in():
    assert len(AREAS) == 40 and all(region(a) == a for a in AREAS)
    for yaw in range(-180, 181, 15):
        for pitch in range(-75, 76, 15):
            assert region(View(yaw=yaw, pitch=pitch)) in AREAS


# -- cuts ------------------------------------------------------------------------------------


def edit_url(pid, clip=None):
    return f"/api/projects/{pid}/clips/{clip}/edit" if clip else f"/api/projects/{pid}/edit"


def aim(client, pid, t, value, clip=None, **more):
    return client.patch(edit_url(pid, clip) + "/shots", json={"ops": [{"op": "set_aim", "t": t, "aim": value, **more}]})


def a_cut(client, pid, cam, least=3.0):
    """(its number, the cut) of an angle's, long enough to look into."""
    for _ in range(12):  # chance decides which angle each cut is
        shots = gen(client, pid, reroll="all")["edit"]["shots"]
        for i, s in enumerate(shots):
            alone = s["cut"] != "continue" and (i + 1 == len(shots) or shots[i + 1]["cut"] != "continue")
            if s["camera_id"] == cam and s.get("hold") is None and s["end"] - s["start"] >= least and alone and s["start"] > 1:
                return s
    raise AssertionError("no such cut")


def all_on(client, pid, cam, clip=None):
    """Every cut (of the clip) that has a picture on this angle."""
    edit = edit_url(pid, clip)
    for s in client.get(edit).json()["edit"]["shots"]:
        if s.get("hold") is None and s["camera_id"] != cam:
            client.patch(edit + "/shots", json={"ops": [{"op": "set_camera", "t": (s["start"] + s["end"]) / 2, "camera_id": cam}]})
    return client.get(edit).json()["edit"]["shots"]


def frame(client, pid, t, name="frame.jpg", **more):
    start = client.get(url(pid)).json()["effective"]["start"]
    r = client.get(url(pid, "/video/frame"), params={"t": t - start, "which": "set", "w": 640, **more})
    assert r.status_code == 200, r.text
    pic = Path(client.app.state.store.project_dir(pid)) / name
    pic.write_bytes(r.content)
    return seen(pic, 0)


def test_a_cut_looks_its_own_way_until_it_is_put_back(client, three60):
    pid, first, second = three60
    s = a_cut(client, pid, first)
    mid = (s["start"] + s["end"]) / 2
    assert frame(client, pid, mid) == AHEAD
    r = aim(client, pid, mid, {"mode": "hold", "view": SIDE})
    assert r.status_code == 200, r.text
    got = next(x for x in r.json()["edit"]["shots"] if x["start"] == s["start"])
    assert got["aim"]["view"]["yaw"] == 90 and got["locked"] and "end" not in got["aim"]
    assert frame(client, pid, mid) == RIGHT
    # another camera's cut has no such view
    patch = url(pid, "/shots").replace("/export", "/edit")
    i = next(k for k, x in enumerate(r.json()["edit"]["shots"]) if x["start"] == s["start"])
    r = client.patch(patch, json={"ops": [{"op": "set_camera", "shot": i, "camera_id": second}]})
    if r.status_code == 200:
        assert "aim" not in next(x for x in r.json()["edit"]["shots"] if x["start"] == s["start"])
    else:  # set_camera is asked by time
        r = client.patch(patch, json={"ops": [{"op": "set_camera", "t": mid, "camera_id": second}]})
        assert r.status_code == 200, r.text
        assert "aim" not in next(x for x in r.json()["edit"]["shots"] if x["start"] <= mid < x["end"])
    assert frame(client, pid, mid) == BEHIND


def test_only_a_360_cut_can_be_aimed(client, three60, media):
    pid, first, _ = three60
    s = a_cut(client, pid, first)
    client.app.state.services.set_360  # it stays 360 while it has angles
    r = aim(client, pid, s["start"] + 0.5, {"mode": "hold", "view": {"yaw": 900}})
    assert r.status_code in (400, 422)
    assert aim(client, pid, 9999, {"mode": "hold", "view": FRONT}).status_code in (400, 409)


def test_a_move_goes_over_the_cut_in_the_picture_and_in_the_editors_files(client, three60, clock):
    pid, first, _ = three60
    s = a_cut(client, pid, first)
    r = aim(client, pid, s["start"] + 0.5, {"mode": "move", "view": FRONT, "end": SIDE})
    assert r.status_code == 200, r.text
    assert frame(client, pid, s["start"] + 0.15) == AHEAD and frame(client, pid, s["end"] - 0.15) == RIGHT
    assert client.post(url(pid, "/render"), json={"graded": True}).status_code == 200
    wait_idle(client, pid)
    bad = [j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["status"] == "failed"]
    assert not bad, bad
    r = client.post(url(pid, "/premiere"))
    assert r.status_code == 200, r.text
    root = ET.fromstring(Path(r.json()["path"]).read_text("utf-8").split("<!DOCTYPE xmeml>")[1])
    files = {f.get("id"): Path(unquote(f.findtext("pathurl")).removeprefix("file://localhost")) for f in root.iter("file") if f.findtext("pathurl")}
    clips = [(c, files[c.find("file").get("id")]) for v in root.iter("video") for c in v.iter("clipitem") if c.find("file") is not None]
    ends = []
    for c, path in clips:
        if path.parent.name == "Gig 360 clips":
            fps, a, b = int(c.findtext("rate/timebase")), int(c.findtext("in")), int(c.findtext("out"))
            ends.append((seen(path, (a + 1) / fps), seen(path, (b - 2) / fps)))
    assert ends.count((AHEAD, RIGHT)) == 1, ends


def test_a_clip_in_another_shape_shows_the_view_in_that_shape(client, three60):
    pid, first, _ = three60
    gen(client, pid)
    r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "add_span", "start": 20.0, "end": 40.0}]})
    assert r.status_code == 200, r.text
    cid = r.json()["added"]
    wait_idle(client, pid)
    assert client.post(edit_url(pid, cid) + "/generate", json={"copy": True}).status_code == 200
    shots = all_on(client, pid, first, cid)
    mine = next(x for x in shots if x["camera_id"] == first)
    r = aim(client, pid, mine["start"] + 0.1, {"mode": "move", "view": FRONT, "end": SIDE}, clip=cid, all=True)
    assert r.status_code == 200, r.text
    assert all(("aim" in x) == (x["camera_id"] == first) for x in r.json()["edit"]["shots"])
    job = client.post(url(pid, "/render"), json={"clip_id": cid})
    assert job.status_code == 200, job.text
    wait_idle(client, pid)
    done = next(j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["kind"] == "render")
    assert done["status"] == "done", done
    video = max(Path(client.app.state.store.project_dir(pid)).rglob("*.mp4"), key=lambda p: p.stat().st_mtime)
    m = probe_file(video)
    assert m.height > m.width
    runs = [x for x in shots if x["cut"] != "continue"]
    ends = [x["start"] for x in runs[1:]] + [shots[-1]["end"]]
    for x, end in zip(runs, ends):
        a, b = x["start"] - shots[0]["start"], end - shots[0]["start"]
        says = (AHEAD, RIGHT) if x["camera_id"] == first else (BEHIND, BEHIND)
        assert (seen(video, a + 0.05), seen(video, b - 0.15)) == says, (a, b)


# -- following the DJ --------------------------------------------------------------------------


def walks(monkeypatch, at):
    """People are found where `at(seconds)` says: a direction (yaw), or None for nobody."""
    looked = []

    def analyze(proxy, rec_id, on_progress, lut=None, view=None):
        looked.append((rec_id, view))
        samples = []
        for i in range(int(probe_file(proxy).duration_s * people_mod.RATE)):
            yaw = at(i / people_mod.RATE)
            spot = where(view, 16, 9, yaw, 0) if yaw is not None else None
            samples.append([Box(x=spot[0], y=spot[1], w=0.1, h=0.5, conf=0.95, fx=spot[0], fy=spot[1] - 0.15)] if spot and 0 < spot[0] < 1 else [])
        return PeopleAnalysis(rec_id=rec_id, proxy_mtime_ns=Path(proxy).stat().st_mtime_ns, samples=samples, poses=[[] for _ in samples])

    monkeypatch.setattr(people_mod, "analyze_people", analyze)
    monkeypatch.setattr(people_mod, "trace_gaps", lambda pa, *a, **k: pa.model_copy(update={"traced": True}))
    return looked


def follow(client, pid, rec, view=FRONT, **more):
    r = client.post(f"/api/projects/{pid}/follow", json={"rec_id": rec, "view": view, **more})
    assert r.status_code == 200, r.text
    return r.json()


def test_an_angle_turns_with_the_dj(client, three60, monkeypatch):
    pid, first, second = three60
    looked = walks(monkeypatch, lambda t: 0.0 if t < 50 else 40.0)
    rec = project(client, pid)["cameras"][0]["recordings"][0]["id"]
    r = client.put(path_of(client, pid, first, "/view"), json={**FRONT, "follow": True})
    assert r.status_code == 200 and r.json()["follow"] is True
    wait_idle(client, pid)
    got = follow(client, pid, rec)
    assert got["status"] == "found" and len(looked) == 1
    p = Path360(*(tuple(map(tuple, got["path"][k])) for k in ("yaw", "pitch")), tuple(got["path"]["middle"]))
    # the room it leaves the DJ: it stops a little short of them
    assert p.turned(View(), 90).yaw - p.turned(View(), 10).yaw == pytest.approx(40, abs=9)
    # a little to the side is found already; behind is another look, which finds nobody
    assert follow(client, pid, rec, {**FRONT, "yaw": 20})["status"] == "found" and len(looked) == 1
    follow(client, pid, rec, {**FRONT, "yaw": 180})
    wait_idle(client, pid)
    assert follow(client, pid, rec, {**FRONT, "yaw": 180})["status"] == "nobody" and len(looked) == 2
    # the finished picture turns too, and only that angle's
    from boothsync.api.export_video import cut_for

    gen(client, pid)
    all_on(client, pid, first)
    seq = cut_for(client.app.state.edit, pid, None)[0]
    turning = {i.rec_id for i in seq.video[0] if i.turns}
    assert turning <= {rec}
    yaws = [t.yaw for i in seq.video[0] if i.rec_id == rec for t in i.turns]
    assert max(yaws) - min(yaws) > 20


def test_what_couldnt_be_found_is_said_and_can_be_looked_for_again(client, three60, monkeypatch):
    pid, first, _ = three60

    def broken(*a, **k):
        raise RuntimeError("no")

    monkeypatch.setattr(people_mod, "analyze_people", broken)
    rec = project(client, pid)["cameras"][0]["recordings"][0]["id"]
    assert follow(client, pid, rec)["status"] in ("finding", "failed")
    wait_idle(client, pid)
    assert follow(client, pid, rec)["status"] == "failed"
    s = a_cut(client, pid, first)
    assert aim(client, pid, s["start"] + 0.5, {"mode": "follow", "view": FRONT}).status_code == 200
    from boothsync.aim import held_still

    svc = client.app.state.services
    shots = client.app.state.edit.current(pid)[0].shots
    assert any("holds still" in x for x in held_still(svc.load(pid), shots))
    walks(monkeypatch, lambda t: 10.0)
    assert follow(client, pid, rec, again=True)["status"] == "finding"
    wait_idle(client, pid)
    assert follow(client, pid, rec)["status"] == "found"
    assert held_still(svc.load(pid), shots) == []


def test_a_new_preview_is_looked_through_for_the_dj_again(client, three60, monkeypatch):
    pid, first, _ = three60
    looked = walks(monkeypatch, lambda t: 0.0)
    rec = project(client, pid)["cameras"][0]["recordings"][0]["id"]
    s = a_cut(client, pid, first)
    aim(client, pid, s["start"] + 0.5, {"mode": "follow", "view": FRONT})
    wait_idle(client, pid)
    assert len(looked) == 1
    svc = client.app.state.services
    proxy = Path(svc.load(pid).cameras[0].recordings[0].proxy_path)

    def anew(rec, project_dir, progress):  # another file in its place
        os.utime(proxy, ns=(proxy.stat().st_atime_ns, proxy.stat().st_mtime_ns + 10**9))
        return proxy

    monkeypatch.setattr("boothsync.api.services.make_proxy", anew)
    svc.submit_proxy(pid, rec, same_picture=True)  # only its color: what was found still holds
    wait_idle(client, pid)
    assert len(looked) == 1 and follow(client, pid, rec)["status"] == "found"
    svc.submit_proxy(pid, rec)
    wait_for(lambda: len(looked) == 2, "another look")
    wait_idle(client, pid)
    assert follow(client, pid, rec)["status"] == "found"


def test_the_picked_person_is_followed(client, three60, monkeypatch):
    """Two people: the one said to be the DJ is, wherever in the whole picture they were pointed at."""
    from boothsync.aim import pins_in
    from boothsync.angles import lead_recording

    pid, first, _ = three60
    svc = client.app.state.services
    rec = project(client, pid)["cameras"][0]["recordings"][0]["id"]
    r = client.patch(f"/api/projects/{pid}/framing", json={first: {"dj": [{"rec_id": rec + "@360", "t": 3.0, "x": (30 + 180) / 360, "y": 0.5}]}})
    assert r.status_code == 200, r.text
    (pin,) = pins_in(svc.load(pid), rec, View(fov=120))
    other = svc.load(pid).cameras[1].recordings[0]  # said on one angle, it goes for all of them
    assert other.angle_of == rec
    svc.take_out(pid, row_id=first)  # and stays when that one is taken out
    rec = lead_recording(svc.load(pid), other.id)
    assert rec == other.id and pins_in(svc.load(pid), rec, View(fov=120)) == (pin,)
    assert pin[0] == 3.0 and pin[1] == pytest.approx(where(View(fov=120), 16, 9, 30, 0)[0], abs=1e-3)
    assert pins_in(svc.load(pid), rec, View(yaw=180, fov=120)) == ()


def test_someone_only_their_pose_was_seen_of_is_followed_and_a_sure_sighting_goes_first():
    def person(x, conf=0.8):
        return Box(x=x, y=0.55, w=0.2, h=0.6, conf=conf, fx=x, fy=0.35)

    walk = [[person(0.3 + 0.002 * i)] for i in range(80)]
    dark = PeopleAnalysis(rec_id="r", proxy_mtime_ns=1, samples=[[] for _ in walk], poses=walk)
    assert not any(dark.track("", ())), "a flat camera still goes by nobody"
    got = _dj_in(dark, "", ())
    assert all(got) and got[0].hx == pytest.approx(0.3, abs=0.02) and got[-1].hx == pytest.approx(0.458, abs=0.02)
    seen_too = dark.model_copy(update={"samples": [[person(0.8, 0.95)] for _ in walk]})
    assert _dj_in(PeopleAnalysis(**seen_too.model_dump()), "", ())[40].hx == pytest.approx(0.8, abs=0.02)
    assert not any(_dj_in(PeopleAnalysis(rec_id="r", proxy_mtime_ns=1, samples=[[] for _ in walk], poses=[[] for _ in walk]), "", ()))


def test_math_is_finite_straight_up():
    assert all(math.isfinite(v) for v in look_at(View(pitch=90), 16, 9, 0.3, 0.4))
    assert np.isfinite(where(View(pitch=90), 16, 9, 10, 80)).all()


def test_an_ai_aims_a_cut(client, three60):
    pid, first, second = three60
    ai = Ai(client)
    cut = a_cut(client, pid, first)
    t = cut["start"] + 0.5
    now = lambda: next(x for x in ai("list_cuts", project_id=pid)["list"] if abs(x["t"] - cut["start"]) < 0.01).get("aim")
    assert now() is None
    assert ai("aim_cut", project_id=pid, cut_at=t, right=90, wide=70)["aim"] == {"camera": "hold", "right": 90, "up": 0, "wide": 70}
    assert ai("aim_cut", project_id=pid, cut_at=t, to={"right": 180})["aim"] == {"camera": "move", "right": 90, "up": 0, "wide": 70, "to": {"right": 180, "up": 0, "wide": 70}}
    assert now()["camera"] == "move"
    ai("undo_last_change", project_id=pid)
    assert now()["camera"] == "hold"
    assert ai("aim_cut", project_id=pid, cut_at=t, same_as_angle=True)["aim"] == "same as its angle"
    assert now() is None
    assert "Say how" in ai.no("aim_cut", project_id=pid, cut_at=t)
    assert "for move" in ai.no("aim_cut", project_id=pid, cut_at=t, camera="hold", to={"up": 5})
    wait_idle(client, pid)


def test_check_framing_leaves_360_cameras_out(client, three60):
    pid, first, second = three60
    gen(client, pid)
    assert client.put(url(pid, "/video"), json={"for": "set", "recipe": {"shape": "9:16"}}).status_code == 200
    got = client.get(url(pid, "/framing"))
    assert got.status_code == 200, got.text
    assert got.json()["height"] > got.json()["width"]
    assert not {first, second} & {c["id"] for c in got.json()["cameras"]}


@pytest.mark.parametrize("w,h", [(1080, 1920), (1080, 1350), (1000, 1000), (1920, 1080), (2100, 900)])
def test_a_view_in_another_shape_is_the_middle_of_the_wide_one(w, h):
    view = View(yaw=40, pitch=12, fov=80)
    wide, part = wide_of(view, w / h), min(1.0, w / h / (16 / 9))
    tall = min(1.0, 16 / 9 / (w / h))
    for x, y in ((0, 0), (1, 0.4), (0.3, 1)):
        assert look_at(view, w, h, x, y) == pytest.approx(look_at(wide, 16, 9, 0.5 + (x - 0.5) * part, 0.5 + (y - 0.5) * tall), abs=1e-6)


def test_a_held_frame_on_screen_is_in_the_clips_shape(client, three60):
    pid, first, _ = three60
    rec = client.get(f"/api/projects/{pid}").json()["cameras"][0]["recordings"][0]["id"]
    get = lambda **q: client.get(f"/api/projects/{pid}/proxies/{rec}/still", params={"t": 1.0, **q})
    flat, tall = get(), get(aspect=0.5625)
    assert flat.status_code == tall.status_code == 200 and flat.content != tall.content
    assert get(aspect=16 / 9).content == flat.content


# -- colour areas on a view of the whole picture ---------------------------------------------------


@pytest.mark.parametrize("aspect", [16 / 9, 9 / 16, 1.0, 4 / 5, 1.5])
def test_an_area_is_on_the_same_part_of_the_picture_in_every_shape(aspect):
    """The screens put areas on a 16:9 picture (`wide_of`), an export on the view in the frame's own shape."""
    from boothsync.areas import placed, weight
    from boothsync.follow import Way
    from boothsync.grade import Look
    from boothsync.project.grading import Area, Grade

    view, static = View(yaw=25, pitch=-8, roll=4, fov=80), View(yaw=10, fov=95)
    wide, (w, h) = wide_of(view, aspect), (aspect, 1.0)
    dj = where(static, 16, 9, 22, -3)
    way = Way(1.0, (where(view, 16, 9, *look_at(static, 16, 9, *dj)),))  # as item_way has it
    shown = where(wide, 16, 9, 22, -3)  # as the screens have it
    a = Area(shape="oval", x=0.45, y=0.5, w=0.3, h=0.4, angle=30, soft=60, follow=(0.5, 0.52))
    here = placed(a, Way(1.0, (shown,)), 0)
    drawn = Look(grades=(Grade(areas=[a]),), way=way, round=True).framed(aspect).at(0).areas[0]
    for lon, lat in ((22, -3), (28, -10), (20, 2), (31, -14)):
        there, on = where(view, w, h, lon, lat), where(wide, 16, 9, lon, lat)
        assert weight(drawn, *map(np.float64, there), aspect) == pytest.approx(float(weight(here, *map(np.float64, on), 16 / 9)), abs=2e-3)


def test_looking_for_the_dj_that_was_stopped_waits_to_be_asked(client, three60, monkeypatch):
    pid, _first, _ = three60
    svc = client.app.state.services
    rec = project(client, pid)["cameras"][0]["recordings"][0]["id"]
    go = threading.Event()

    def slow(proxy, name, progress=lambda *_: None, **_):
        while not go.is_set():
            progress(0.1, "")
            time.sleep(0.02)
        raise RuntimeError("no")

    monkeypatch.setattr("boothsync.api.services.people_mod.analyze_people", slow)

    def look():
        return [j for j in svc.jobs.list(pid) if j.kind == "follow"]

    assert follow(client, pid, rec)["status"] == "finding"
    wait_for(lambda: look()[-1].status == "running", "it to start")
    client.post(f"/api/jobs/{look()[-1].id}/cancel")
    wait_for(lambda: look()[-1].status == "cancelled", "it to stop")
    assert follow(client, pid, rec)["status"] == "failed" and len(look()) == 1
    assert client.post(f"/api/projects/{pid}/follow", json={"rec_id": rec, "view": FRONT, "again": True}).json()["status"] == "finding"
    assert len(look()) == 2
    svc.jobs.cancel(look()[-1].id)  # by the app itself: it starts again when asked for
    wait_for(lambda: look()[-1].status == "cancelled", "it to stop")
    assert follow(client, pid, rec)["status"] == "finding" and len(look()) == 3
    go.set()
    wait_idle(client, pid)


def test_motion_stops_going_to_the_dj_in_a_cut_that_looks_its_own_way_and_does_again_after():
    from boothsync.edit.effects import effects_hash, place_effects
    from boothsync.project.models import EffectSettings
    from test_edit_effects import bars_for, make, shots_for

    a, bars, fx, dj = make(64, parts=[("groove", 0, 64)]), bars_for(64), EffectSettings(), {"r1": (0.2, 0.4)}
    locked = [s.model_copy(update={"locked": True}) for s in shots_for(64)]
    aimed = [locked[0].model_copy(update={"aim": Aim(view=View(yaw=90))}), *locked[1:]]
    marks = [effects_hash(a, bars, fx, s, dj=dj) for s in (locked, aimed, locked)]
    assert marks[0] == marks[2] != marks[1]  # so its Motion is placed again, both times
    was, now = ([e.model_dump() for e in place_effects(s, a, bars, fx, dj=dj)[0].effects] for s in (locked, aimed))
    assert was != now


def test_a_look_for_one_picture_has_the_dj_where_that_picture_has_them():
    from boothsync.aim import look_in
    from boothsync.follow import Way
    from boothsync.grade import Look
    from boothsync.project.models import Recording

    m = as_sphere(picture(5760, 2880))
    rec = Recording(id="r", files=[m.path], media=[m], duration_s=10, view=View(yaw=10))
    look = Look(way=Way(1.0, (where(View(yaw=10), 16, 9, 22, -3),)))
    there = look_in(look, rec, View(yaw=30, fov=70)).way.points[0]
    assert there == pytest.approx(where(View(yaw=30, fov=70), 16, 9, 22, -3), abs=1e-3)
    assert look_in(look, rec, View(yaw=10)) is look and look_in(look, rec, None) is look


def test_a_clips_card_has_an_area_where_its_video_has_it(tmp_path):
    from boothsync.clips_thumb import THUMB_H, THUMB_W, ThumbSource, render_thumb
    from boothsync.grade import Look
    from boothsync.media.ffmpeg import run_ffmpeg
    from boothsync.project.grading import Area, Grade

    ball, view = tmp_path / "ball.mp4", View(fov=90)
    run_ffmpeg(["-f", "lavfi", "-i", "color=c=0x404040:s=512x256:r=10:d=1", "-pix_fmt", "yuv420p", str(ball)])

    def lit(x):
        look = Look(grades=(Grade(areas=[Area(shape="oval", x=x, y=0.5, w=0.1, h=0.3, soft=0, exposure=3)]),))
        jpg = render_thumb(tmp_path, "0123456789ab", ThumbSource("r", ball, 0.0, 0.5, f"k{x}", view), look)
        raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(jpg), "-f", "rawvideo", "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
        return np.frombuffer(raw, np.uint8).reshape(THUMB_H, THUMB_W) > 110

    assert not lit(0.85).any()  # past the side of an upright picture
    across = lit(0.5)[THUMB_H // 2].mean()
    assert across == pytest.approx(0.1 * (16 / 9) / (9 / 16), abs=0.03)
