"""What a saved video is made as, through the API: the recipe, the user's own presets, a finished frame and a 10 s test."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest

from boothsync.api import export as export_api
from boothsync.export import render as rendering, video

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import clock, rig, url  # noqa: F401
from test_api_export_crowd_stem import live  # noqa: F401
from test_api_export_features import _wait
from test_analysis_effective import bar_t

def size_of(jpeg):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", "-f", "image2pipe", "-"], input=jpeg, capture_output=True).stdout
    return tuple(int(x) for x in out.decode().strip().split(","))


SOFT = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]


@pytest.fixture(autouse=True)
def any_mac(monkeypatch):
    """GitHub's Macs have no video encoder: H.264 up to 4096 px, as this one, and a software encoder."""
    monkeypatch.setattr(video, "able", lambda codec, w, h, fps: codec != "h264" or max(w, h) <= 4096)
    monkeypatch.setattr(rendering, "encoder_args", lambda s, fps, soft: ("h264_videotoolbox", SOFT))
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)


@pytest.fixture
def filmed(client, live, tmp_path):
    """`live` with a picture: a test pattern standing in for the camera's file."""
    pid, *_ = live
    path = tmp_path / "cam.mp4"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=25:d=80", "-c:v", "libx264", "-preset", "ultrafast", str(path)], check=True)

    def give(p):
        rec = p.cameras[0].recordings[0]
        rec.files = [str(path)]
        rec.media = [rec.media[0].model_copy(update={"path": str(path), "width": 640, "height": 360, "has_audio": False})]

    client.app.state.services.mutate(pid, give)
    gen(client, pid)
    return pid


def view(client, pid, which="set"):
    r = client.get(url(pid, "/video"), params={"for": which})
    assert r.status_code == 200, r.text
    return r.json()


def put(client, pid, which="set", **recipe):
    return client.put(url(pid, "/video"), json={"for": which, "recipe": recipe})


def test_a_new_project_starts_on_youtube_and_says_what_it_comes_to(client, rig):
    pid, *_ = rig
    gen(client, pid)
    v = view(client, pid)
    assert v["preset"] == {"id": "youtube-4k", "name": "YouTube 4K", "mine": False} and not v["changed"]
    assert (v["made"]["w"], v["made"]["h"], v["made"]["mbps"], v["made"]["suffix"]) == (3840, 2160, 45, ".mp4")
    assert v["seconds"] == 270 and v["bytes"] == pytest.approx(45.32e6 / 8 * 270, rel=0.01) and v["render_s"] > 0
    assert [p["id"] for p in v["presets"]][:3] == ["youtube-4k", "youtube-1440p", "youtube-1080p"]
    assert "youtube-shorts" not in [p["id"] for p in v["presets"]]


def test_the_set_and_the_clips_have_their_own(client, rig):
    pid, *_ = rig
    gen(client, pid)
    assert put(client, pid, codec="hevc", size="1080", preset="youtube-4k").json()["changed"] is True
    assert put(client, pid, "clip", preset="tiktok", size="1080").status_code == 200
    s, c = view(client, pid), view(client, pid, "clip")
    assert (s["made"]["codec"], s["made"]["h"]) == ("hevc", 1080)
    assert (c["preset"]["id"], c["made"]["w"], c["made"]["h"]) == ("tiktok", 1080, 1920)
    assert "youtube-shorts" in [p["id"] for p in c["presets"]] and "youtube-4k" not in [p["id"] for p in c["presets"]]


@pytest.mark.parametrize("bad", [{"size": "640"}, {"mbps": 0}, {"mbps": 1e9}, {"size": "custom", "width": 1920}, {"nope": 1}, {"fps": "31"}])
def test_a_setting_there_isnt_is_refused(client, rig, bad):
    assert put(client, rig[0], **bad).status_code == 400


def test_a_size_this_mac_cannot_make_is_refused_before_it_starts(client, rig):
    pid, *_ = rig
    gen(client, pid)
    v = put(client, pid, size="4320").json()
    assert v["off"] == "8K needs HEVC or ProRes on this Mac"
    r = client.post(url(pid, "/render"), json={"full_set": True})
    assert r.status_code == 409 and r.json()["detail"] == v["off"]


def test_a_camera_that_is_smaller_is_named(client, rig):
    pid, *_ = rig
    gen(client, pid)

    def small(p):
        r = p.cameras[1].recordings[0]
        r.media = [m.model_copy(update={"width": 1920, "height": 1080}) for m in r.media]

    client.app.state.services.mutate(pid, small)
    assert view(client, pid)["notes"][0] == "Quiet films in 1080p, so its shots are enlarged."
    assert put(client, pid, size="1080").json()["notes"] == []


def test_my_own_presets(client, rig):
    pid, *_ = rig
    made = client.post("/api/export-presets", json={"name": "  Web   copy ", "recipe": {"size": "720", "mbps": 6}}).json()
    assert made["name"] == "Web copy" and made["recipe"]["preset"] == made["id"]
    assert client.post("/api/export-presets", json={"name": "web copy", "recipe": {}}).status_code == 400
    assert client.post("/api/export-presets", json={"name": "YouTube 4K", "recipe": {}}).status_code == 400
    v = put(client, pid, **made["recipe"]).json()
    assert v["preset"] == {"id": made["id"], "name": "Web copy", "mine": True} and not v["changed"]
    at = f"/api/export-presets/{made['id']}"
    assert client.patch(at, json={"name": "Small"}).json()["name"] == "Small"
    assert client.patch(at, json={"recipe": {"size": "480"}}).json()["recipe"]["size"] == "480"
    assert view(client, pid)["changed"] is True
    assert client.delete(at).status_code == 200 and client.delete(at).status_code == 404
    assert view(client, pid)["preset"] is None  # the project keeps its settings


def test_a_finished_frame_is_the_exports_own_size(client, filmed):
    pid = filmed
    put(client, pid, size="720")
    r = client.get(url(pid, "/video/frame"), params={"for": "set", "t": 30})
    assert r.status_code == 200, r.text
    assert size_of(r.content) == (1280, 720)
    small = client.get(url(pid, "/video/frame"), params={"for": "set", "t": 30, "w": 640})
    assert size_of(small.content) == (640, 360)
    assert client.get(url(pid, "/video/frame"), params={"for": "set", "t": 9999}).status_code == 400


def _probe(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(path)], capture_output=True, text=True).stdout
    return {s["codec_type"]: s for s in json.loads(out)["streams"]}


def test_ten_seconds_with_the_same_settings(client, filmed, clock):
    pid = filmed
    put(client, pid, size="480", fps="24", aac_kbps=128, hz=44100, mono=True)
    job = client.post(url(pid, "/video/test"), json={"for": "set", "t": 20}).json()
    assert (job["kind"], job["target"]) == ("render", "test")
    done = _wait(client, pid, job["id"], 60)
    assert done["status"] == "done", done
    path = Path(client.get(url(pid, f"/render/{job['id']}")).json()["path"])
    assert path.stem.endswith("test")
    s = _probe(path)
    assert (s["video"]["width"], s["video"]["height"], s["video"]["r_frame_rate"], s["video"]["nb_frames"]) == (854, 480, "24/1", "240")
    assert (s["audio"]["sample_rate"], s["audio"]["channels"]) == ("44100", 1)
    v = client.get(url(pid)).json()
    assert v["last_video"] is None and not v["video_done"]  # a test is not the video


def test_a_clip_saves_at_its_own_recipe(client, filmed, clock):
    pid = filmed
    cid = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "add_span", "start": bar_t(30), "end": bar_t(38)}]}).json()["added"]
    put(client, pid, "clip", size="720", container="mov", sound="pcm16", fps="30")
    v = view(client, pid, "clip")
    assert v["made"]["suffix"] == ".mov" and v["seconds"] > 10
    job = client.post(url(pid, "/render"), json={"clip_id": cid}).json()
    done = _wait(client, pid, job["id"], 90)
    assert done["status"] == "done", done
    path = Path(client.get(url(pid, f"/render/{job['id']}")).json()["path"])
    s = _probe(path)
    assert path.suffix == ".mov" and (s["video"]["width"], s["video"]["height"], s["video"]["r_frame_rate"]) == (720, 1280, "30/1")
    assert s["audio"]["codec_name"] == "pcm_s16le"


def test_no_sound_leaves_the_track_out(client, filmed, clock):
    put(client, filmed, size="480", sound="none")
    job = client.post(url(filmed, "/video/test"), json={"for": "set", "t": 0}).json()
    assert _wait(client, filmed, job["id"], 60)["status"] == "done"
    assert set(_probe(client.get(url(filmed, f"/render/{job['id']}")).json()["path"])) == {"video"}


def test_the_editors_files_keep_their_own_frame_rate(client, rig):
    pid, *_ = rig
    gen(client, pid)
    rate = lambda: client.post(url(pid, "/premiere"), json={"exists": "both"}).json()["sequence"]["fps"]  # noqa: E731
    before = rate()
    put(client, pid, fps="60")
    assert rate() == before != 60
