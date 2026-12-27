"""The export extras through the API: loudness landing, the extra sequences and text files written with
every full-set export, FCPXML, the clips' sound settings, room-mic scores and the MP4 render job."""
from __future__ import annotations

import subprocess
import time
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
import pytest

from boothsync.api import export as export_api

from test_api import client, media, new_camera  # noqa: F401
from test_api_analysis import fake, wait_status, with_master  # noqa: F401
from test_api_edit import gen
from test_api_export import add_rec, clock, rig, rig3, url  # noqa: F401
from test_api_export_crowd_stem import live  # noqa: F401
from test_analysis_effective import bar_t


def test_every_full_set_export_writes_its_text_files(client, rig3, clock):
    pid = rig3
    gen(client, pid)
    body = client.post(url(pid, "/premiere")).json()
    files = body["files"]
    base = Path(body["path"]).stem
    assert Path(files["tracklist"]).name == f"{base} tracklist.txt"
    assert Path(files["srt"]).read_text("utf-8").startswith("1\n00:00:15,000 --> 00:01:00,000\nSong 1\n")
    assert Path(files["vtt"]).read_text("utf-8").startswith("WEBVTT\n")
    lines = Path(files["tracklist"]).read_text("utf-8").splitlines()
    assert lines == ["0:15 Song 1", "1:00 Song 2", "2:43 Song 3"]  # where each starts in the video (15 s lead)
    assert Path(files["markers"]).read_text("utf-8").startswith("seconds,timecode,frame,kind,name,comment\n")
    assert files["posters"] == []  # the cameras' files are not on this machine: no picture to take
    assert body["sequences"] == ["Gig · full set"] and body["loudness"] is None


def test_song_and_all_camera_sequences_go_in_the_same_xml(client, rig3, clock):
    pid = rig3
    gen(client, pid)
    client.patch(url(pid, "/settings"), json={"song_sequences": True, "multicam_sequence": True})
    body = client.post(url(pid, "/premiere")).json()
    assert body["sequences"][0] == "Gig · full set" and body["sequences"][-1] == "Gig · all cameras"
    assert len(body["sequences"]) == 5  # the set, three songs, all cameras
    root = ET.fromstring(Path(body["path"]).read_text("utf-8").split("<!DOCTYPE xmeml>")[1])
    assert [s.findtext("name") for s in root.iter("sequence")] == body["sequences"]
    # turning them on doesn't make an earlier export read as changed: they are extra sequences
    assert client.get(url(pid)).json()["done"] is True


def test_a_loudness_target_trims_every_sound_item(client, live, clock, monkeypatch):
    pid, *_ = live
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    client.patch(url(pid, "/settings"), json={"crowd_level": "medium"})
    plain = client.post(url(pid, "/premiere")).json()
    client.patch(url(pid, "/settings"), json={"loudness": "youtube"})
    body = client.post(url(pid, "/premiere")).json()
    loud = body["loudness"]
    assert loud["target"] == -14.0 and loud["measured_lufs"] is not None
    assert loud["true_peak_db"] <= -1.0 + 1e-6
    assert loud["lufs"] == pytest.approx(-14.0, abs=0.05) or loud["peak_limited"]

    def levels(path):
        root = ET.fromstring(Path(path).read_text("utf-8").split("<!DOCTYPE xmeml>")[1])
        return [float(v.text) for p in root.iter("parameter") if p.findtext("parameterid") == "level"
                for v in p.iter("value")]

    ratio = 10 ** (loud["trim_db"] / 20)
    a, b = levels(plain["path"]), levels(body["path"])
    assert len(a) == len(b) and all(y == pytest.approx(min(x * ratio, 3.98109), rel=1e-4, abs=1e-6) for x, y in zip(a, b))
    # the measure on its own
    m = client.get(url(pid, "/loudness")).json()
    assert m["measured_lufs"] == pytest.approx(loud["measured_lufs"], abs=0.01)


def test_fcpxml_of_the_full_set_and_of_clips(client, rig3, clock):
    pid = rig3
    gen(client, pid)
    body = client.post(url(pid, "/fcpxml"), json={}).json()
    assert body["path"].endswith(".fcpxml") and body["sequences"] == ["Gig · full set"]
    text = Path(body["path"]).read_text("utf-8")
    root = ET.fromstring(text.split("<!DOCTYPE fcpxml>")[1])
    assert root.get("version") == "1.10" and root.find("library/event/project/sequence/spine/gap") is not None
    # kept, as a Premiere export and an MP4 are: the step reads as done until something changes
    v = client.get(url(pid)).json()
    assert v["editor_done"] and v["last_editor"]["path"] == body["path"] and not v["done"]
    assert "last_editor" not in v["settings"]
    assert "export" in client.get(f"/api/projects/{pid}/steps").json()["done"]
    client.patch(url(pid, "/settings"), json={"lead_s": 5})
    assert not client.get(url(pid)).json()["editor_done"]
    client.patch(url(pid, "/settings"), json={"lead_s": 15})
    assert client.post(url(pid, "/fcpxml"), json={"ids": "nope"}).status_code == 400
    assert client.post(url(pid, "/fcpxml"), json={"ids": []}).json()["error"] == "nothing_to_export"


def test_the_clips_crowd_patch_takes_the_clip_sound_fields_too(client, rig):
    pid, *_ = rig
    r = client.patch(f"/api/projects/{pid}/clips/crowd", json={
        "level": "low", "remove_pa": False, "ride": False, "loudness": "custom", "loudness_custom_lufs": -16})
    assert r.status_code == 200, r.text
    assert {k: r.json()[k] for k in ("level", "remove_pa", "ride", "loudness", "loudness_custom_lufs")} == {
        "level": "low", "remove_pa": False, "ride": False, "loudness": "custom", "loudness_custom_lufs": -16}
    assert client.patch(f"/api/projects/{pid}/clips/crowd", json={"loudness": "loud"}).status_code == 400
    assert client.patch(f"/api/projects/{pid}/clips/crowd", json={"volume": 3}).status_code == 400
    # /clip-audio still sets them, on the same setting
    assert client.patch(url(pid, "/clip-audio"), json={"ride": True}).json()["level"] == "low"
    assert client.get(f"/api/projects/{pid}/clips").json()["crowd"]["ride"] is True


def test_clip_audio_settings(client, rig):
    pid, *_ = rig
    r = client.patch(url(pid, "/clip-audio"), json={"ride": False, "loudness": "custom", "loudness_custom_lufs": -16})
    assert r.json()["ride"] is False and r.json()["loudness"] == "custom" and r.json()["loudness_custom_lufs"] == -16
    assert client.patch(url(pid, "/clip-audio"), json={"loudness": "loud"}).status_code == 400
    assert client.patch(url(pid, "/clip-audio"), json={"level": "high"}).status_code == 400


def test_room_mic_scores_need_two_cameras_with_sound(client, rig):
    pid, *_ = rig
    assert client.get(url(pid, "/room-mics")).json() == []  # one camera has sound: nothing to choose
    assert client.get(url(pid)).json()["room_mics"] == []


def _wait(client, pid, job_id, timeout=60.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        jobs = {j["id"]: j for j in client.get(f"/api/projects/{pid}/jobs").json()}
        if jobs[job_id]["status"] in ("done", "failed", "cancelled"):
            return jobs[job_id]
        time.sleep(0.1)
    raise AssertionError("render did not finish")


def test_a_clip_renders_to_an_mp4_beside_the_xmls(client, live, clock, monkeypatch, tmp_path):
    pid, cam, wav = live
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    # the camera gets picture: a short test pattern standing in for its file
    video = tmp_path / "cam.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "testsrc2=s=640x360:r=25:d=80", "-c:v", "libx264", "-preset", "ultrafast", str(video)], check=True)

    def give_picture(p):
        rec = p.cameras[0].recordings[0]
        rec.files = [str(video)]
        rec.media = [rec.media[0].model_copy(update={"path": str(video), "width": 640, "height": 360, "has_audio": False})]

    client.app.state.services.mutate(pid, give_picture)
    gen(client, pid)
    r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "add_span", "start": bar_t(30), "end": bar_t(46)}]})
    cid = r.json()["added"]
    client.patch(url(pid, "/clip-audio"), json={"loudness": "youtube"})
    assert client.post(url(pid, "/render"), json={"clip_id": "nope"}).status_code == 404
    assert client.post(url(pid, "/render"), json={"what": 1}).status_code == 400
    job = client.post(url(pid, "/render"), json={"clip_id": cid}).json()
    assert job["kind"] == "render" and job["label"]  # the clip's name, for the Jobs list
    done = _wait(client, pid, job["id"], 120)
    assert done["status"] == "done", done
    res = client.get(url(pid, f"/render/{job['id']}")).json()
    out = Path(res["path"])
    assert out.parent == client.app.state.store.project_dir(pid) / "exports" and out.suffix == ".mp4"
    assert res["encoder"] in ("h264_videotoolbox", "libx264") and res["seconds"] > 0
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height", "-of", "csv=p=0",
                            str(out)], capture_output=True, text=True).stdout.split()
    assert "video,1080,1920" in probe and "audio" in probe
    assert not list(out.parent.glob("boothsync-render-*"))

    # the clip reads as saved, to that video, until something in it changes
    def saved():
        return next(x for x in client.get(f"/api/projects/{pid}/clips").json()["clips"] if x["id"] == cid)

    assert saved()["export_state"] == "current" and saved()["last_export"]["path"] == str(out)
    client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "set_fade_out", "id": cid, "seconds": 0}]})
    assert saved()["export_state"] == "changed"


def test_a_saved_full_set_video_finishes_the_export_step_until_something_in_it_changes(client, live, clock, monkeypatch):
    from types import SimpleNamespace

    from boothsync.api import export_features as features

    pid, _cam, _wav = live
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)

    def fake(seq, dest, *a, **k):
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b"mp4")
        return SimpleNamespace(path=dest, seconds=1.0, encoder="fake", frames=10, notes=[])

    monkeypatch.setattr(features, "render_mp4", fake)
    gen(client, pid)
    view = lambda: client.get(url(pid)).json()  # noqa: E731
    steps = lambda: client.get(f"/api/projects/{pid}/steps").json()["done"]  # noqa: E731
    assert view()["last_video"] is None and not view()["video_done"] and "export" not in steps()
    job = client.post(url(pid, "/render"), json={"full_set": True}).json()
    assert _wait(client, pid, job["id"], 60)["status"] == "done"
    v = view()
    assert v["video_done"] and v["last_video"]["path"].endswith(".mp4") and "export" in steps()
    assert v["last_export"] is None and not v["done"]  # no file for an editor was written
    assert "last_video" not in v["settings"]
    # what only the MP4 follows counts too; back as it was, the video is still the one
    client.patch(url(pid, "/settings"), json={"render_quality": "best"})
    assert not view()["video_done"] and "export" not in steps()
    client.patch(url(pid, "/settings"), json={"render_quality": "standard"})
    assert view()["video_done"]
    client.patch(url(pid, "/settings"), json={"lead_s": 5})
    assert not view()["video_done"]
    assert client.patch(url(pid, "/settings"), json={"last_video": None}).status_code == 400
    # ProRes is a .mov beside it, and says so before it starts when the disk can't hold it
    small = view()["mp4"]["bytes"]
    client.patch(url(pid, "/settings"), json={"render_codec": "prores"})
    assert view()["mp4"]["bytes"] > 5 * small
    real = export_api.shutil.disk_usage
    monkeypatch.setattr(export_api.shutil, "disk_usage", lambda p: real(p)._replace(free=view_bytes))
    view_bytes = view()["mp4"]["bytes"]
    full = client.post(url(pid, "/render"), json={"full_set": True})
    assert full.status_code == 409 and full.json()["error"] == "no_room" and "free while it saves" in full.json()["detail"]
    monkeypatch.setattr(export_api.shutil, "disk_usage", real)
    job = client.post(url(pid, "/render"), json={"full_set": True}).json()
    assert _wait(client, pid, job["id"], 60)["status"] == "done"
    assert view()["video_done"] and view()["last_video"]["path"].endswith(".mov")


def test_a_finished_render_plays_from_the_exports_folder_and_nothing_else_does(client, tmp_path):
    pid = client.post("/api/projects", json={"name": "Gig"}).json()["id"]
    exports = client.app.state.store.project_dir(pid) / "exports"
    exports.mkdir(parents=True, exist_ok=True)
    name = "Gig · Drop 1 2026-11-23 1200.mp4"
    (exports / name).write_bytes(bytes(range(256)) * 4)
    whole = client.get(url(pid, f"/renders/{name}"))
    assert whole.status_code == 200 and whole.headers["content-type"] == "video/mp4" and len(whole.content) == 1024
    part = client.get(url(pid, f"/renders/{name}"), headers={"Range": "bytes=10-19"})
    assert part.status_code == 206 and part.content == bytes(range(10, 20))  # the player can seek
    (exports / "notes.txt").write_text("x")
    (tmp_path / "elsewhere.mp4").write_bytes(b"x")
    (exports / "away.mp4").symlink_to(tmp_path / "elsewhere.mp4")
    assert client.get(url(pid, "/renders/notes.txt")).status_code == 404  # only an MP4
    assert client.get(url(pid, "/renders/..%2Felsewhere.mp4")).status_code == 404  # only a name in exports/
    assert client.get(url(pid, "/renders/away.mp4")).status_code == 403  # nothing a link leads out to
    assert client.get(url(pid, "/renders/gone.mp4")).status_code == 404
    assert client.get("/api/projects/nope/export/renders/x.mp4").status_code == 404
