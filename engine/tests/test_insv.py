"""Insta360's own files (boothsync.media.insv), from importing them to the finished picture, held against the room that the
made-up ones (two_lenses.py) show."""
from __future__ import annotations

import shutil
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import unquote

import numpy as np
import pytest

from boothsync.ai.read_tools import _close
from boothsync.api.services import _one_size
from boothsync.media import insv, seam
from boothsync.media.gopro import collect_media_files, group_recordings, left_out
from boothsync.media.probe import CantUse, probe_file
from boothsync.media.proxy import make_proxy
from boothsync.media.sphere import all_files, look_at
from boothsync.media.turning import Feeds, TurnFailed
from boothsync.project.models import View
from boothsync.setfolder import sort_folder

from conftest import make_wav
from test_api import client, import_and_wait_proxies, media, new_camera, project, wait_idle  # noqa: F401
from test_api_analysis import fake, wait_status, with_master  # noqa: F401
from test_api_edit import gen
from test_api_export import clock, url  # noqa: F401
from two_lenses import make_insv, room

KINDS = [("beside", 1), ("tracks", 1), ("tracks", 2), ("files", 1)]


def pixels(path: Path, t: float, w: int, h: int) -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-v", "error", *(["-ss", str(t)] if t else []), "-i", str(path), "-frames:v", "1",
                          "-vf", f"scale={w}:{h}:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(h, w, 3).astype(float)


def whole_room(w: int, h: int) -> np.ndarray:
    lon, lat = np.meshgrid(((np.arange(w) + 0.5) / w * 2 - 1) * np.pi, np.pi / 2 - (np.arange(h) + 0.5) / h * np.pi)
    return room(lon, lat)


def room_in(view: View, w: int, h: int) -> np.ndarray:
    return np.array([[room(*np.radians(look_at(view, w, h, (x + 0.5) / w, (y + 0.5) / h))) for x in range(w)] for y in range(h)])


# -- the file ----------------------------------------------------------------------------------


@pytest.mark.parametrize("kind, order", KINDS)
def test_the_preview_is_the_room(tmp_path, kind, order):
    files = make_insv(tmp_path / "card", kind, order=order)
    info = probe_file(files[0])
    assert info.sphere == (960, 480) and info.lenses.kind == kind
    assert info.camera_model == ("Insta360 X4" if kind == "tracks" else "Insta360 X3")
    rec = group_recordings([files[0]], {files[0]: info})[0]
    made = make_proxy(rec, tmp_path / "out", lambda done, says: None)
    got = pixels(made, 1.0, 240, 120)
    off = np.abs(got - whole_room(240, 120))
    assert off.mean() < 6 and np.percentile(off, 99.5) < 20  # both lenses, the join between them and which way is up
    assert probe_file(made).duration_s == pytest.approx(2.0, abs=0.1) and probe_file(made).has_audio


@pytest.mark.parametrize("off", [0.0225, -0.03])
def test_lenses_that_are_not_quite_as_the_notes_say_still_meet(tmp_path, off):
    f = make_insv(tmp_path, "tracks", off=off, side=960, near=(2.0, 60.0))[0]
    said, now = insv.lenses_of(f, [(960, 960)] * 2)[0], probe_file(f).lenses
    for a, b in zip(said.pair, now.pair):
        assert b.fx / a.fx == pytest.approx(1 / (1 - off), abs=0.004)


def test_lenses_that_meet_are_left_as_the_notes_say(tmp_path):
    f = make_insv(tmp_path, "tracks")[0]
    assert probe_file(f).lenses == insv.lenses_of(f, [(480, 480)] * 2)[0]


@pytest.mark.parametrize("near", [(0.5, 60.0), (0.5, 120.0), (1.0, 120.0), (2.0, 180.0)])
def test_someone_close_to_the_camera_is_not_taken_for_a_fault_of_the_lenses(tmp_path, near):
    f = make_insv(tmp_path, "tracks", side=960, near=near)[0]
    assert probe_file(f).lenses == insv.lenses_of(f, [(960, 960)] * 2)[0]


@pytest.mark.parametrize("dots", [lambda rng: rng.normal(128, 40, (480, 960)), lambda rng: rng.normal(4, 1, (480, 960)), lambda rng: np.zeros((480, 960))])
def test_frames_that_say_nothing_change_nothing(tmp_path, monkeypatch, dots):
    f, rng = make_insv(tmp_path, "tracks")[0], np.random.default_rng(2)
    said = insv.lenses_of(f, [(480, 480)] * 2)[0]
    monkeypatch.setattr(seam, "_frame", lambda *a: dots(rng).astype(np.float32))
    assert seam.fitted(str(f), said, 2.0) == said


def test_a_camera_on_its_head_is_level(tmp_path):
    f = make_insv(tmp_path, "beside", down=(-0.9, 0.1, 0.3))[0]
    rec = group_recordings([f], {f: probe_file(f)})[0]
    got = pixels(make_proxy(rec, tmp_path / "out", lambda done, says: None), 1.0, 240, 120)
    assert np.abs(got - whole_room(240, 120)).mean() < 6


def test_two_files_are_one_recording_and_the_small_copy_is_left(tmp_path):
    one, two = make_insv(tmp_path, "files")
    small = tmp_path / one.name.replace("VID_", "LRV_")
    small.write_bytes(b"x")
    assert collect_media_files([tmp_path]) == collect_media_files([two]) == collect_media_files([two, one, small]) == [one]
    assert left_out([tmp_path]) == []
    rec = group_recordings([one], {one: probe_file(one)})[0]
    assert all_files(rec) == [str(one), str(two)]


def test_half_of_a_recording_says_which_file_is_missing(tmp_path):
    one, two = make_insv(tmp_path / "card", "files")
    for f, other in ((one, two), (two, one)):
        alone = tmp_path / "alone" / f.name
        alone.parent.mkdir(exist_ok=True)
        shutil.copy(f, alone)
        with pytest.raises(CantUse, match=f"Put {other.name} in the same folder"):
            probe_file(alone)
        alone.unlink()


def test_a_second_file_that_was_cut_off_is_said_at_import(tmp_path):
    one, two = make_insv(tmp_path, "files")
    two.write_bytes(two.read_bytes()[:two.stat().st_size // 2])
    with pytest.raises(CantUse, match=f"needs {two.name}"):
        probe_file(one)


def test_a_lost_second_file_is_said_and_not_waited_for(tmp_path):
    one, two = make_insv(tmp_path, "files")
    info = probe_file(one)
    two.unlink()
    with pytest.raises(TurnFailed), Feeds() as f:
        args, _ = f.add(str(one), [], [], (640, 360), "30", 1, lambda n: View(), info.lenses)
        subprocess.run(["ffmpeg", "-v", "error", *args, "-frames:v", "1", "-f", "null", "-"], capture_output=True, timeout=30)


def test_a_file_without_its_notes_says_what_to_do(tmp_path):
    f = make_insv(tmp_path, "tracks", notes=False)[0]
    with pytest.raises(CantUse, match="Export it as MP4"):
        probe_file(f)


def test_broken_notes_are_never_more_than_not_readable(tmp_path):
    whole = make_insv(tmp_path, "tracks")[0].read_bytes()
    f, rng = tmp_path / "broken.insv", np.random.default_rng(3)
    for _ in range(150):
        b = bytearray(whole)
        for at in rng.integers(len(b) - 700, len(b) - 32, 12):
            b[at] = rng.integers(256)
        f.write_bytes(b)
        try:
            insv.lenses_of(f, [(480, 480)] * 2)
        except insv.NotReadable:
            pass


def test_two_cameras_in_one_folder_are_two(tmp_path):
    for no, serial in ((1, "MADEUP01"), (2, "MADEUP02")):
        make_insv(tmp_path / "set", "files", no=no, serial=serial)
    make_wav(tmp_path / "set", "mix.wav", np.random.default_rng(1).standard_normal(48000 * 3).astype(np.float32) * 0.1)
    got = sort_folder(tmp_path / "set")
    assert [[Path(f).name for f in c["files"]] for c in got["cameras"]] == [["VID_20261231_230000_00_001.insv"], ["VID_20261231_230000_00_002.insv"]]
    assert got["refused"] == []


# -- in a project --------------------------------------------------------------------------------


@pytest.fixture
def insta(client, media, fake, tmp_path):
    sound = make_wav(tmp_path, "s.wav", np.random.default_rng(5).standard_normal(48000 * 60).astype(np.float32) * 0.1)
    files = make_insv(tmp_path / "card", "files", seconds=60, fps=10, sound=sound)
    pid = with_master(client, media[0])
    wait_status(client, pid, "ready")
    cam = new_camera(client, pid, label="Booth 360")
    import_and_wait_proxies(client, pid, cam, [files[1]])  # the second lens's: it is read with the first one's
    wait_idle(client, pid)
    return pid, cam, files


def test_it_is_a_360_camera_to_the_end(client, insta, clock):
    pid, cam, files = insta
    rec = project(client, pid)["cameras"][0]["recordings"][0]
    assert rec["files"] == [str(files[0])] and rec["media"][0]["sphere"] == [960, 480]
    before = [f.read_bytes() for f in files]
    client.put(f"/api/projects/{pid}/sync/{rec['id']}", json={"offset_s": 0.0})
    view = {"yaw": 80, "pitch": 25, "roll": 10, "fov": 100}
    assert client.put(f"/api/projects/{pid}/cameras/{cam}/view", json=view).status_code == 200
    r = client.put(f"/api/projects/{pid}/cameras/{cam}/sphere", json={"on": False})
    assert r.status_code == 409 and r.json()["error"] == "always_360"
    wait_idle(client, pid)
    edit = gen(client, pid)["edit"]
    shot = next(s for s in edit["shots"] if s["camera_id"] == cam and s["end"] - s["start"] > 1)
    want = room_in(View(**view), 96, 54)
    folder = client.app.state.store.project_dir(pid)

    # a frame of the finished video
    start = client.get(url(pid)).json()["effective"]["start"]
    r = client.get(url(pid, "/video/frame"), params={"t": max(0.1, (shot["start"] + shot["end"]) / 2 - start), "which": "set", "w": 640})
    assert r.status_code == 200, r.text
    (folder / "frame.jpg").write_bytes(r.content)
    assert np.abs(pixels(folder / "frame.jpg", 0, 96, 54) - want).mean() < 10

    # and the clips for the editors
    assert client.post(url(pid, "/render"), json={"graded": True}).status_code == 200
    wait_idle(client, pid)
    bad = [j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["status"] == "failed"]
    assert not bad, bad
    r = client.post(url(pid, "/premiere"))
    assert r.status_code == 200, r.text
    root = ET.fromstring(Path(r.json()["path"]).read_text("utf-8").split("<!DOCTYPE xmeml>")[1])
    used = {Path(unquote(f.findtext("pathurl")).removeprefix("file://localhost")) for f in root.iter("file") if f.findtext("pathurl")}
    clips = [p for p in used if p.parent.name == "Gig 360 clips"]
    assert clips and all(np.abs(pixels(p, 0, 96, 54) - want).mean() < 10 for p in clips)
    assert [f.read_bytes() for f in files] == before  # never changed


def locate(client, pid, *paths):
    r = client.post(f"/api/projects/{pid}/locate", json={"paths": [str(p) for p in paths]})
    assert r.status_code == 200, r.text
    return r.json()


def test_a_moved_pair_is_found_by_either_file_and_keeps_its_preview(client, insta, tmp_path):
    pid, _, files = insta
    made = Path(project(client, pid)["cameras"][0]["recordings"][0]["proxy_path"])
    stamp, new = made.stat().st_mtime_ns, tmp_path / "moved"
    files[0].parent.rename(new)
    got = locate(client, pid, new / files[1].name)
    assert [x["now"] for x in got["found"]] == [str(new / files[0].name)] and got["left"] == []
    wait_idle(client, pid)
    stored = client.app.state.store.load(pid)
    rec = stored.cameras[0].recordings[0]
    assert all_files(rec) == [str(new / f.name) for f in files] and not rec.offline and rec.media[0].lenses.order == [0, 1]
    assert make_proxy(rec, made.parent.parent, lambda done, says: None) == made and made.stat().st_mtime_ns == stamp  # good as it is


def test_a_second_file_somewhere_else_says_where_it_belongs(client, insta, tmp_path):
    pid, _, files = insta
    away = tmp_path / "away" / files[1].name
    away.parent.mkdir()
    files[1].rename(away)
    assert [(x["file"], x["why"]) for x in locate(client, pid, away)["left"]] == [(files[1].name, "beside")]
    assert [(x["file"], x["why"]) for x in locate(client, pid, away.parent)["left"]] == [(files[1].name, "beside")]
    away.rename(files[1])
    assert project(client, pid)["cameras"][0]["recordings"][0]["offline"] is False


def test_an_ai_looks_closely_at_the_room_and_not_the_lenses(client, insta):
    pid, _, _ = insta
    rec = client.app.state.store.load(pid).cameras[0].recordings[0]
    img, preview = _close(rec, 10.0, 640, None)
    assert preview is True and img is not None
    rec.proxy_path = None
    assert _close(rec, 10.0, 640, None) == (None, False)


def test_a_missing_second_file_is_a_missing_recording(client, insta, tmp_path):
    pid, _, files = insta
    files[1].rename(tmp_path / "away.insv")
    assert project(client, pid)["cameras"][0]["recordings"][0]["offline"] is True
    (tmp_path / "away.insv").rename(files[1])
    assert project(client, pid)["cameras"][0]["recordings"][0]["offline"] is False


def test_one_camera_has_one_size(tmp_path):
    a, b, c = (make_insv(tmp_path, "tracks", no=n)[0] for n in (1, 2, 3))
    infos = {f: probe_file(f) for f in (a, b, c)}
    big = infos[b].lenses.model_copy(update={"pair": [p.model_copy(update={"fx": p.fx * 1.02, "fy": p.fy * 1.02}) for p in infos[b].lenses.pair]})
    odd = infos[b].model_copy(update={"lenses": big})
    size = lambda m: [round(p.fx, 6) for p in m.lenses.pair]  # noqa: E731
    got = _one_size({a: infos[a], b: odd, c: infos[c]}, [])
    assert size(got[a]) == size(got[b]) == size(got[c]) == size(infos[a])
    assert size(_one_size({a: infos[a]}, [odd])[a]) == size(odd)  # as what the project has


@pytest.mark.parametrize("kind", ["files", "tracks"])
def test_a_lens_that_stops_first_ends_the_recording_and_never_a_save(tmp_path, kind):
    files = make_insv(tmp_path, kind, seconds=4)
    if kind == "files":
        short = tmp_path / "short.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "mp4", "-i", str(files[1]), "-t", "3", "-c", "copy", str(short)], check=True)
        short.replace(files[1])
    else:
        tail = files[0].read_bytes()
        trailer = tail[-(int.from_bytes(tail[-40:-36], "little")):]
        short = tmp_path / "short.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "mp4", "-i", str(files[0]), "-t", "3", "-f", "mp4", "-i", str(files[0]), "-map", "0:v:0", "-map", "1:v:1", "-map", "1:a",
                        "-c", "copy", str(short)], check=True)
        files[0].write_bytes(short.read_bytes() + trailer)
    info = probe_file(files[0])
    assert info.duration_s == pytest.approx(3.0, abs=0.15)
    with Feeds() as f:  # asked for a time past it anyway
        args, _ = f.add(str(files[0]), ["-ss", "3.5"], [], (320, 180), "30", 5, lambda n: View(), info.lenses)
        done = subprocess.run(["ffmpeg", "-v", "error", *args, "-f", "rawvideo", "-pix_fmt", "gray", "-"], capture_output=True, timeout=60)
    assert len(done.stdout) == 5 * 320 * 180


def test_a_frame_with_the_file_gone_is_no_frame(client, insta):
    pid, cam, files = insta
    client.put(f"/api/projects/{pid}/sync/{project(client, pid)['cameras'][0]['recordings'][0]['id']}", json={"offset_s": 0.0})
    wait_idle(client, pid)
    gen(client, pid)
    away = files[0].with_suffix(".away")
    files[0].rename(away)
    r = client.get(url(pid, "/video/frame"), params={"t": 20, "which": "set", "w": 640})
    away.rename(files[0])
    assert r.status_code == 409, r.text
