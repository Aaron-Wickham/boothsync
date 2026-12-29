"""The export extras through the API: loudness landing, the extra sequences and text files written with
every full-set export, FCPXML, the clips' sound settings, room-mic scores and the MP4 render job."""
from __future__ import annotations

import subprocess
import time
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from boothsync.api import export as export_api
from boothsync.api.edit_service import EditService

from conftest import make_wav
from test_api import client, media, new_camera  # noqa: F401
from test_api_analysis import fake, wait_status, with_master  # noqa: F401
from test_api_edit import gen
from test_api_export import add_rec, clock, rig, rig3, url  # noqa: F401
from test_api_export_crowd_stem import live  # noqa: F401
from test_analysis_effective import bar_t, make_stored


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
    # this camera's peaks leave no room to reach -14: the trim stops at the ceiling, and says so
    assert loud["peak_limited"] is True and loud["true_peak_db"] == pytest.approx(-1.0, abs=0.01)
    assert loud["lufs"] == pytest.approx(loud["measured_lufs"] + loud["trim_db"], abs=0.02) and loud["lufs"] < -14.0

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
    assert client.get(url(pid)).json()["room_mics"] == []  # one camera has sound: nothing to choose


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
    client.patch(url(pid, "/settings"), json={"video": {"mbps": 90}})
    assert not view()["video_done"] and "export" not in steps()
    client.patch(url(pid, "/settings"), json={"video": None})
    assert view()["video_done"]
    client.patch(url(pid, "/settings"), json={"lead_s": 5})
    assert not view()["video_done"]
    assert client.patch(url(pid, "/settings"), json={"last_video": None}).status_code == 400
    # ProRes is a .mov beside it, and says so before it starts when the disk can't hold it
    small = view()["mp4"]["bytes"]
    client.patch(url(pid, "/settings"), json={"video": {"codec": "prores"}})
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


# ------------------------------------------------------------------ graded clips


@pytest.fixture
def filmed(client, live, monkeypatch, tmp_path):
    """The live rig, its camera a grey ramp that brightens as it goes, 640x360 at 25 fps, in a set of the same size, graded warmer."""
    pid, cam, _ = live
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    video = tmp_path / "cam.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "color=c=black:s=640x360:r=25:d=80,format=gray,geq=lum='40+N/20+X/8'", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "4",
                    "-pix_fmt", "yuv420p", "-color_range", "tv", str(video)], check=True)

    def give_picture(p):
        rec = p.cameras[0].recordings[0]
        rec.files = [str(video)]
        rec.media = [rec.media[0].model_copy(update={"path": str(video), "width": 640, "height": 360, "has_audio": False})]

    client.app.state.services.mutate(pid, give_picture)
    gen(client, pid)
    client.put(f"/api/projects/{pid}/colour/grade", json={"camera_id": cam, "grade": {"exposure": 0.5, "temperature": 30, "detail": {"fade": 10}}})
    client.patch(url(pid, "/settings"), json={"graded_clips": True, "posters": False})
    return pid, cam, video


def _make(client, pid):
    job = client.post(url(pid, "/render"), json={"graded": True})
    assert job.status_code == 200, job.text
    assert _wait(client, pid, job.json()["id"], 240)["status"] == "done"


def test_an_export_on_graded_clips_asks_for_them_first_then_points_at_them(client, filmed, tmp_path):
    from boothsync import grade
    from boothsync.export.render import project_looks

    pid, cam, video = filmed
    view = client.get(url(pid)).json()["graded"]
    assert view["clips"] > 0 and view["bytes"] > 0 and view["render_s"] >= 0
    for end in ("/premiere", "/fcpxml"):
        r = client.post(url(pid, end), json={})
        assert r.status_code == 409 and r.json()["error"] == "graded_first"
    was = (video.stat().st_mtime_ns, video.stat().st_size)
    _make(client, pid)
    assert client.get(url(pid)).json()["graded"]["clips"] == 0
    body = client.post(url(pid, "/premiere"), json={}).json()
    folder = next(p for p in Path(body["path"]).parent.iterdir() if p.name.endswith(" graded clips"))
    files = {p.name for p in folder.iterdir()}
    assert files and all(n.endswith((".mov", ".png")) and not n.startswith(".") for n in files)
    assert (video.stat().st_mtime_ns, video.stat().st_size) == was
    xml = Path(body["path"]).read_text("utf-8")
    assert body["files"]["colour"] == [] and "lognote" not in xml and "Lumetri" not in xml and "color file" not in xml + " ".join(body["warnings"])
    assert "Keep the graded clips folder" in " ".join(body["warnings"])
    fcp = client.post(url(pid, "/fcpxml"), json={}).json()  # the same files, not made again
    assert fcp["colour_files"] == [] and {p.name for p in folder.iterdir()} == files

    # each file is its cut with half a second each side, in the app's own colour
    svc = client.app.state.services
    built = export_api._sequence(EditService(svc), pid)
    cut = export_api.graded_set(svc.load(pid), svc.store.project_dir(pid), built.seq)
    looks = project_looks(built.ctx.project, built.ctx.project_dir)
    media = {m.id: m for m in cut.seq.media}
    seen = 0
    for a, b in zip(built.seq.video[0], cut.seq.video[0], strict=True):
        m = media[b.media_id]
        if not m.path.endswith(".mov"):
            continue
        assert (b.start, b.end, b.src_out - b.src_in) == (a.start, a.end, a.src_out - a.src_in)
        assert b.src_in == min(12, a.src_in) or m.duration >= b.src_out
        probe = subprocess.run(["ffprobe", "-v", "error", "-count_packets", "-show_entries", "stream=codec_name,pix_fmt,width,height,nb_read_packets,color_space,color_range",
                                "-of", "default=nk=0:nw=1", m.path], capture_output=True, text=True).stdout
        assert "codec_name=prores" in probe and "pix_fmt=yuv422p10le" in probe and "color_space=bt709" in probe
        assert f"nb_read_packets={m.duration}" in probe and f"width={m.width}\n" in probe
        n = b.src_in + (b.src_out - b.src_in) // 2
        got = _rgb(m.path, n, m.width, m.height)
        want = grade.values(looks(a), _rgb(str(video), a.src_in + n - b.src_in, 640, 360) / 255) * 255
        assert np.abs(got.mean((0, 1)) - want.mean((0, 1))).max() < 2.5, a
        seen += 1
        if seen == 3:
            break
    assert seen


def _rgb(path, n, w, h):
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", path, "-vf", f"select=eq(n\\,{n})", "-fps_mode", "passthrough", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(h, w, 3).astype(float)


def test_only_the_clips_that_changed_are_made_again(client, filmed):
    pid, cam, _ = filmed
    _make(client, pid)
    first = EditService(client.app.state.services).current(pid)[0].shots[0]
    folder = next(client.app.state.store.project_dir(pid).glob("exports/* graded clips"))
    before = {p.name: p.stat().st_mtime_ns for p in folder.iterdir()}
    client.put(f"/api/projects/{pid}/colour/grade", json={"cut_t": (first.start + first.end) / 2, "grade": {"exposure": 0.2}})
    assert client.get(url(pid)).json()["graded"]["clips"] == 1
    _make(client, pid)
    after = {p.name: p.stat().st_mtime_ns for p in folder.iterdir()}
    assert len(after) == len(before) + 1 and all(after[n] == t for n, t in before.items())
    said = " ".join(client.post(url(pid, "/premiere"), json={}).json()["warnings"])
    assert "1 older graded clip is still in that folder" in said


def test_a_full_disk_or_a_stop_leaves_no_graded_clips(client, filmed, monkeypatch):
    from boothsync.export import graded_clips

    pid, *_ = filmed
    real = export_api.shutil.disk_usage
    monkeypatch.setattr(export_api.shutil, "disk_usage", lambda p: real(p)._replace(free=10))
    r = client.post(url(pid, "/render"), json={"graded": True})
    assert r.status_code == 409 and r.json()["error"] == "no_room"
    monkeypatch.setattr(export_api.shutil, "disk_usage", real)
    exports = client.app.state.store.project_dir(pid) / "exports"
    run, n = graded_clips.run, []

    def full(cmd, *a, **k):
        n.append(1)
        if len(n) > 1:
            raise graded_clips.RenderFailed("av_interleaved_write_frame(): No space left on device")
        run(cmd, *a, **k)

    monkeypatch.setattr(graded_clips, "run", full)
    job = client.post(url(pid, "/render"), json={"graded": True}).json()
    end = _wait(client, pid, job["id"], 60)
    assert end["status"] == "failed" and end["error_code"] == "disk_full" and not list(exports.glob("* graded clips"))

    def stopped(cmd, cancel, tick):
        client.post(f"/api/jobs/{job['id']}/cancel")
        raise graded_clips.RenderCancelled()

    monkeypatch.setattr(graded_clips, "run", stopped)
    job = client.post(url(pid, "/render"), json={"graded": True}).json()
    assert _wait(client, pid, job["id"], 60)["status"] == "cancelled" and not list(exports.glob("* graded clips"))


def test_footage_that_went_away_is_said_and_clips_made_before_still_serve(client, filmed):
    pid, _, video = filmed
    gone = video.with_name("elsewhere.mp4")
    video.rename(gone)
    view = client.get(url(pid)).json()["graded"]
    assert view["clips"] >= view["away"] > 0  # a held frame is not counted
    for r in (client.post(url(pid, "/premiere"), json={}), client.post(url(pid, "/render"), json={"graded": True})):
        assert r.status_code == 409 and r.json()["error"] == "graded_away" and "turn off Graded clips" in r.json()["detail"]
    gone.rename(video)
    _make(client, pid)
    video.rename(gone)
    assert client.get(url(pid)).json()["graded"]["clips"] == 0
    assert client.post(url(pid, "/premiere"), json={}).status_code == 200


def test_a_vignette_stays_out_of_graded_clips_and_is_said(client, filmed):
    pid, cam, _ = filmed
    from boothsync.api.edit_service import EditService

    def clips():
        svc = client.app.state.services
        return {c.path.name for c in export_api.graded_set(svc.load(pid), svc.store.project_dir(pid), export_api._sequence(EditService(svc), pid).seq).clips}

    was = clips()
    client.put(f"/api/projects/{pid}/colour/grade", json={"camera_id": cam, "grade": {"exposure": 0.5, "temperature": 30, "detail": {"fade": 10, "vignette": 80}}})
    assert clips() == was
    _make(client, pid)
    said = " ".join(client.post(url(pid, "/premiere"), json={}).json()["warnings"])
    assert "The vignette is only in the saved video" in said


def test_graded_clips_turned_on_dont_make_the_saved_video_old(client, filmed):
    from boothsync.api.edit_service import EditService

    pid, *_ = filmed
    svc = client.app.state.services

    def prints():
        p = svc.load(pid)
        f = export_api._sequence(EditService(svc), pid).fingerprint
        return export_api.video_fingerprint(p, f), export_api.editor_fingerprint(p, f)

    on = prints()
    client.patch(url(pid, "/settings"), json={"graded_clips": False})
    off = prints()
    assert on[0] == off[0] and on[1] != off[1]


def test_the_sequence_of_all_cameras_says_its_files_are_for_it(client, filmed):
    pid, *_ = filmed
    client.patch(url(pid, "/settings"), json={"multicam_sequence": True})
    _make(client, pid)
    body = client.post(url(pid, "/premiere"), json={}).json()
    said = " ".join(body["warnings"])
    assert body["files"]["colour"] and "In the sequence of all cameras, add" in said and "In your editor, add" not in said


def test_hardware_that_fails_twice_at_different_times_still_ends_in_software(monkeypatch, tmp_path):
    from boothsync.export import graded_clips as gc
    from boothsync.export.timeline import Media, Rate, ExportSequence
    from boothsync.grade import Look

    (tmp_path / "x.mp4").write_bytes(b"x")
    clips = [gc.GradedClip(tmp_path / "g" / f"{n}.mov", Media(id=str(n), path=str(tmp_path / "x.mp4"), duration=9, width=64, height=36), Look(), 0, 9, 64, 36) for n in range(2)]
    seq = ExportSequence(name="s", width=64, height=36, rate=Rate(timebase=25, ntsc=False), duration=9)

    def run(cmd, cancel, tick):
        if "prores_ks" not in cmd:
            time.sleep(0.05 if cmd[-1].endswith(".0.part.mov") else 0.25)
            raise gc.RenderFailed("encoder says no")
        Path(cmd[-1]).write_bytes(b"x")

    monkeypatch.setattr(gc, "run", run)
    monkeypatch.setattr(gc, "encoder_args", lambda c, soft, s: ("", ["-c:v", "prores_ks" if soft else "prores_videotoolbox"]))
    monkeypatch.setattr(gc, "_encoders", lambda: " prores_ks ")
    gc.make(clips, seq, tmp_path)
    assert all(c.made for c in clips)


def test_replacing_an_export_takes_its_old_colour_files_with_it_and_nothing_else(client, filmed):
    pid, cam, _ = filmed
    client.patch(url(pid, "/settings"), json={"graded_clips": False})
    body = client.post(url(pid, "/premiere"), json={"exists": "replace"}).json()
    old = [Path(p) for p in body["files"]["colour"]]
    assert old
    mine = old[0].with_name("my own.cube")
    mine.write_text("mine")
    client.put(f"/api/projects/{pid}/colour/grade", json={"camera_id": cam, "grade": {}})
    body = client.post(url(pid, "/premiere"), json={"exists": "replace"}).json()
    assert not any(p.exists() for p in old if str(p) not in body["files"]["colour"]) and mine.read_text() == "mine"


# ------------------------------------------------------------------ no picture


def _waits_for_a_check(p):
    p.sync["r-room"] = p.sync["r-room"].model_copy(update={"status": "needs_review"})


def test_a_video_with_no_picture_is_refused_and_says_what_to_do(client, live, clock, monkeypatch):
    """The camera's sync waits for a check, so the cut is made without it: that was saved, black, as Done."""
    pid, *_ = live
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    client.app.state.services.mutate(pid, _waits_for_a_check)
    gen(client, pid)
    cid = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "add_span", "start": bar_t(4), "end": bar_t(16)}]}).json()["added"]
    for body in ({"full_set": True}, {"clip_id": cid}):
        job = client.post(url(pid, "/render"), json=body)
        assert job.status_code == 200, job.text
        done = _wait(client, pid, job.json()["id"], 120)
        assert done["status"] == "failed" and done["error_code"] == "said"
        assert "No camera has picture " in done["error"] and "Check the sync of GOPRO 1 in the Sync step" in done["error"]
    assert not list((client.app.state.store.project_dir(pid) / "exports").glob("*.mp4"))
    # an editor's file is still written, and says so
    said = client.post(url(pid, "/premiere")).json()["warnings"]
    assert any(w.startswith("No camera has picture ") for w in said)
    said = client.post(url(pid, "/fcpxml"), json={"ids": [cid]}).json()["warnings"]
    assert any(w.startswith("No camera has picture ") for w in said)


def test_mostly_without_picture_is_said_beside_the_saved_video(client, live):
    """A camera that stopped partway, with nothing left to check: the video can be made, and says how much it lacks."""
    from boothsync.export.timeline import ClipItem, ExportSequence, Media, Rate

    pid, *_ = live
    p = client.app.state.services.load(pid)

    def seq(end, still=0):
        items = [ClipItem(name="a", media_id="m", start=0, end=end, src_in=0, src_out=end)]
        if still:
            items.append(ClipItem(name="s", media_id="s", start=end, end=end + still, src_in=0, src_out=still))
        return ExportSequence(name="s", width=640, height=360, rate=Rate(timebase=25, ntsc=False), duration=2500, video=[items],
                              media=[Media(id="m", path="/a.mp4", duration=2500), Media(id="s", path="/held.png", duration=1)])

    assert export_api.little_picture(p, seq(1250)) == (None, False)
    assert export_api.little_picture(p, seq(1000, still=1500)) == ("No camera has picture for 1:00 of this video's 1:40.", False)
    assert export_api.little_picture(p, seq(0, still=2500)) == ("No camera has picture in this video.", True)
    _waits_for_a_check(p)
    assert export_api.little_picture(p, seq(1250)) == (None, False)
    assert export_api.little_picture(p, seq(1000))[1] is True


# ---- a set with no beat in it (talking, a silent file): the music has no span of its own


@pytest.fixture
def beatless(client, media, fake, live):
    from datetime import datetime, timezone

    from boothsync.analysis.grid import Grid
    from boothsync.analysis.store import GridStats, StoredAnalysis

    pid, *_ = live
    made = fake.make()
    fake.make = lambda: StoredAnalysis(stamp=made.stamp, created_at=datetime.now(timezone.utc), duration_s=245.0,
                                       music_span=(0.0, 0.0), grid=Grid(), grid_stats=GridStats())
    assert client.post(f"/api/projects/{pid}/analysis").status_code == 200
    from test_api import wait_for

    wait_for(lambda: client.get(f"/api/projects/{pid}/analysis").json().get("music_span") == [0.0, 245.0], "the silent analysis", 20)
    gen(client, pid)
    return pid


def test_a_set_with_no_music_in_it_is_exported_whole(client, beatless, clock, monkeypatch):
    from types import SimpleNamespace

    from boothsync.api import export_features as features
    from boothsync.export.render import seq_fps

    pid = beatless
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    v = client.get(url(pid)).json()
    assert v["music"] == [0.0, 245.0] and v["status"] != "blocked", v
    for kind in ("/premiere", "/fcpxml"):
        r = client.post(url(pid, kind))
        assert r.status_code == 200, (kind, r.text)
    lengths = []

    def fake_render(seq, dest, *a, **k):
        lengths.append(seq.duration / seq_fps(seq.rate))
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b"mp4")
        return SimpleNamespace(path=dest, seconds=1.0, encoder="fake", frames=10, notes=[])

    monkeypatch.setattr(features, "render_mp4", fake_render)
    r = client.post(url(pid, "/render"), json={"full_set": True})
    assert r.status_code == 200, r.text
    done = _wait(client, pid, r.json()["id"], 60)
    assert done["status"] == "done", done["error"]
    assert lengths[0] >= 245


def test_music_too_short_for_its_fades_is_said_by_every_export(client, live, clock):
    pid, *_ = live
    ops = [{"op": "set_music_start", "t": 10.0}, {"op": "set_music_end", "t": 21.0}]
    assert client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": ops}).status_code == 200
    client.patch(url(pid, "/settings"), json={"crossfade_s": 8.0})
    gen(client, pid)
    for path, body in (("/premiere", None), ("/fcpxml", None), ("/render", {"full_set": True}), ("/render", {"graded": True}),
                       ("/render", {"audio": "wav"}), ("/video/test", {"which": "set"})):
        r = client.post(url(pid, path), json=body)
        if r.status_code == 200:  # said by the job
            done = _wait(client, pid, r.json()["id"], 60)
            assert done["status"] == "failed" and "too short for two crossfades" in done["error"], (path, done)
        else:
            assert r.status_code == 409 and "too short for two crossfades" in r.json().get("detail", ""), (path, body, r.text)


@pytest.mark.parametrize("how, status, code", [("gone", 404, "project_offline"), ("damaged", 409, "project_unreadable")])
def test_every_export_says_when_the_project_cannot_be_read(client, live, how, status, code):
    pid, *_ = live
    folder = client.app.state.store.project_dir(pid)
    if how == "gone":
        folder.rename(folder.with_name("unplugged"))
    else:
        (folder / "project.json").write_text("{")
    for method, path, body in (
        ("POST", "/premiere", None), ("POST", "/fcpxml", None), ("POST", "/poster", {}), ("POST", "/clips", {"ids": "all"}),
        ("POST", "/render", {"full_set": True}), ("GET", "/renders/a.mp4", None), ("POST", "/reveal", {"path": "/nowhere/x.xml"}),
    ):
        r = client.request(method, url(pid, path), json=body)
        assert (r.status_code, r.json().get("error")) == (status, code), (path, r.text)


@pytest.mark.parametrize("camera", ["none", "not in time"])
def test_a_set_with_only_its_music_saves_its_sound(client, media, fake, camera):
    length = make_stored().duration_s
    make_wav(Path(media[0]).parent, Path(media[0]).name, np.full((int(length * 48000), 2), 0.1, np.float32))
    pid = with_master(client, media[0], name="Gig")
    wait_status(client, pid, "ready")
    if camera != "none":
        add_rec(client, pid, new_camera(client, pid, label="GOPRO 1"), "r")
        client.app.state.services.mutate(pid, lambda p: p.sync.clear())
    assert client.get(url(pid)).json()["blocked_reason"] == "no_synced_camera"
    job = client.post(url(pid, "/render"), json={"audio": "wav"})
    assert job.status_code == 200, job.text
    done = _wait(client, pid, job.json()["id"], 60)
    assert done["status"] == "done", done
    out = Path(client.get(url(pid, f"/render/{job.json()['id']}")).json()["path"])
    x, sr = sf.read(str(out))
    assert out.name == "Gig.wav" and abs(x[len(x) // 2]).max() > 0.05
    # there is nothing but the music, so it has no silence for a picture to fade in
    m0, m1 = client.get(url(pid)).json()["music"]
    assert len(x) / sr == pytest.approx(m1 - m0, abs=0.1)
    r = client.post(url(pid, "/render"), json={"full_set": True})  # a video still needs one
    assert r.status_code == 409 and r.json()["error"] == "no_synced_camera"
