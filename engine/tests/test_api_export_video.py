"""What a saved video is made as, through the API: the recipe, the user's own presets, a finished frame and a 10 s test."""
from __future__ import annotations

import json
import shutil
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


def own_presets(v):
    """The ones for the shape the video has of its own."""
    return [p["id"] for p in v["presets"] if "own" in p["shapes"]]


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
    assert "youtube-shorts" not in own_presets(v)


def test_the_set_and_the_clips_have_their_own(client, rig):
    pid, *_ = rig
    gen(client, pid)
    assert put(client, pid, codec="hevc", size="1080", preset="youtube-4k").json()["changed"] is True
    assert put(client, pid, "clip", preset="tiktok", size="1080").status_code == 200
    s, c = view(client, pid), view(client, pid, "clip")
    assert (s["made"]["codec"], s["made"]["h"]) == ("hevc", 1080)
    assert (c["preset"]["id"], c["made"]["w"], c["made"]["h"]) == ("tiktok", 1080, 1920)
    assert "youtube-shorts" in own_presets(c) and "youtube-4k" not in [p["id"] for p in c["presets"]]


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


# -- the watermark ---------------------------------------------------------------


def logo(client, tmp_path, w=64, h=32):
    if shutil.which("sips") is None:
        pytest.skip("needs sips, the image tool in macOS")
    f = tmp_path / "logo.png"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=white:s={w}x{h},format=rgba", "-frames:v", "1", str(f)], check=True)
    r = client.post("/api/watermarks", json={"path": str(f)})
    assert r.status_code == 200, r.text
    return r.json()


def marked(got, **more):
    return {"image": got["id"], "name": got["name"], "width": got["width"], "height": got["height"], "on": True, "opacity": 100,
            "places": {"1.78": {"x": 0.5, "y": 0.5, "size": 0.5}}, **more}


def test_a_watermark_is_added_seen_and_worked_out_for_the_export(client, live, tmp_path):
    pid, *_ = live
    got = logo(client, tmp_path)
    r = client.get(f"/api/watermarks/{got['id']}")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    v = put(client, pid, size="1080", watermark=marked(got)).json()
    assert v["watermark"] == {"x": 690, "y": 405, "w": 540, "h": 270, "percent": 843.75, "enlarged": True}
    assert put(client, pid, size="2160", watermark=marked(got)).json()["watermark"]["percent"] == 1687.5
    assert "path" not in json.dumps(v["made"])


def test_a_bad_image_is_refused_and_a_strange_id_is_not_a_file(client, live, tmp_path):
    f = tmp_path / "x.gif"
    f.write_bytes(b"GIF89a")
    r = client.post("/api/watermarks", json={"path": str(f)})
    assert r.status_code == 400 and r.json()["detail"] == "Use a PNG or a JPEG."
    assert client.get("/api/watermarks/..%2f..%2fsettings").status_code == 404
    assert client.get(f"/api/watermarks/{'0' * 16}").status_code == 404


def test_one_whose_image_is_gone_stops_the_save_in_words(client, live, tmp_path):
    from boothsync import watermarks
    pid, *_ = live
    got = logo(client, tmp_path)
    watermarks.path_of(got["id"]).unlink()
    assert put(client, pid, watermark=marked(got)).json()["off"] == "Your watermark's image is gone. Add it again."
    assert put(client, pid, watermark=marked(got, on=False)).json()["off"] is None


def test_a_built_in_preset_has_no_say_in_the_watermark_and_yours_remembers_it(client, live, tmp_path):
    pid, *_ = live
    got = logo(client, tmp_path)
    yt = next(p for p in view(client, pid)["presets"] if p["id"] == "youtube-1080p")["recipe"]
    v = put(client, pid, **{**yt, "watermark": marked(got)}).json()
    assert v["preset"]["id"] == "youtube-1080p" and v["changed"] is False
    own = client.post("/api/export-presets", json={"name": "Club", "recipe": v["recipe"]}).json()
    assert own["recipe"]["watermark"]["image"] == got["id"]
    assert put(client, pid, **own["recipe"]).json()["changed"] is False
    assert put(client, pid, **{**own["recipe"], "watermark": marked(got, opacity=50)}).json()["changed"] is True


def test_the_last_one_is_offered_elsewhere_switched_off(client, live, tmp_path):
    pid, *_ = live
    assert view(client, pid, "clip")["last_watermark"] is None
    got = logo(client, tmp_path)
    r = client.patch(url(pid, "/settings"), json={"video": {"watermark": marked(got)}})  # the set's own way of saving
    assert r.status_code == 200, r.text
    v = view(client, pid, "clip")
    assert v["recipe"]["watermark"] is None and v["watermark"] is None
    assert v["last_watermark"]["image"] == got["id"] and v["last_watermark"]["on"] is False


def test_the_frame_has_it_and_can_be_drawn_without(client, filmed, tmp_path):
    got = logo(client, tmp_path)
    put(client, filmed, size="1080", watermark=marked(got))
    ask = {"for": "set", "t": 20, "w": 640}
    with_it = client.get(url(filmed, "/video/frame"), params=ask)
    without = client.get(url(filmed, "/video/frame"), params={**ask, "mark": "false"})
    assert with_it.status_code == without.status_code == 200, with_it.text

    def middle(jpeg):
        raw = subprocess.run(["ffmpeg", "-v", "error", "-f", "image2pipe", "-i", "-", "-vf", "crop=20:20,scale=1:1", "-f", "rawvideo", "-pix_fmt", "gray", "-"], input=jpeg, capture_output=True).stdout
        return raw[0]

    assert middle(with_it.content) >= 250 and middle(without.content) < 245


def test_a_watermark_makes_a_saved_set_read_as_changed_and_an_off_one_doesnt(client, live, tmp_path):
    from boothsync.export.video import mark as fingerprint
    pid, *_ = live
    got = logo(client, tmp_path)
    load = lambda: client.app.state.services.load(pid)  # noqa: E731
    put(client, pid).json()
    before = fingerprint(load())
    put(client, pid, watermark=marked(got, on=False)).json()
    assert fingerprint(load()) == before
    put(client, pid, watermark=marked(got)).json()
    assert fingerprint(load()) != before


# -- other shapes ------------------------------------------------------------------


def test_the_shapes_a_set_and_a_clip_can_have(client, rig):
    pid, *_ = rig
    gen(client, pid)
    v = view(client, pid)
    assert [(x["id"], x["label"]) for x in v["shapes"]] == [("own", "16:9"), ("9:16", "9:16"), ("4:5", "4:5"), ("1:1", "1:1")] and v["crops"] is False
    tall = put(client, pid, shape="9:16", size="1080", preset="tiktok").json()
    assert (tall["made"]["w"], tall["made"]["h"], tall["crops"], tall["shape"]) == (1080, 1920, True, "0.56")
    assert "TikTok takes 10 min at most." not in tall["warnings"]  # 270 s
    assert next(p for p in tall["presets"] if p["id"] == "tiktok")["shapes"][0] == "9:16"
    assert put(client, pid, shape="9:16", size="1080", fit=True).json()["crops"] is False
    c = view(client, pid, "clip")
    assert [x["id"] for x in c["shapes"]] == ["own", "4:5", "1:1"] and c["shapes"][0]["label"] == "9:16" and c["crops"] is True


def test_a_shape_does_not_count_as_a_change_to_a_built_in_preset(client, rig):
    v = put(client, rig[0], shape="1:1", size="1080", preset="facebook", aac_kbps=256).json()
    assert v["changed"] is False


def test_a_frame_comes_in_the_shape_and_a_cameras_whole_picture_beside_it(client, filmed):
    put(client, filmed, shape="9:16", size="1080")
    ask = {"for": "set", "t": 30, "w": 270}
    assert size_of(client.get(url(filmed, "/video/frame"), params=ask).content) == (270, 480)
    assert size_of(client.get(url(filmed, "/video/frame"), params=ask | {"whole": True, "w": 320}).content) == (320, 180)
    put(client, filmed, shape="9:16", size="1080", fit=True)
    assert size_of(client.get(url(filmed, "/video/frame"), params=ask).content) == (270, 480)


def test_the_framing_check_has_a_moment_of_every_camera_in_every_song(client, rig):
    pid, *_ = rig
    gen(client, pid)
    assert client.get(url(pid, "/framing")).json()["cameras"] == []  # 16:9: nothing is cut off
    put(client, pid, shape="9:16", size="1080")
    got = client.get(url(pid, "/framing")).json()
    assert got["width"] / got["height"] == pytest.approx(9 / 16)
    assert {c["id"] for c in got["cameras"]} == {s["camera_id"] for s in client.get(f"/api/projects/{pid}/edit").json()["edit"]["shots"] if s["camera_id"]}
    for c in got["cameras"]:
        assert c["moments"] and len({m["song"] for m in c["moments"]}) == len(c["moments"])
        for m in c["moments"]:
            assert 0 <= m["t"] < 270 and m["half"] <= m["x"] <= 1 - m["half"] and m["src_w"] > 0
    cam = got["cameras"][0]
    client.patch(f"/api/projects/{pid}/framing", json={cam["id"]: {"mode": "fixed", "x": 0.3}})
    moved = next(c for c in client.get(url(pid, "/framing")).json()["cameras"] if c["id"] == cam["id"])
    assert moved["framing"]["x"] == 0.3 and all(m["x"] == pytest.approx(0.3, abs=0.02) for m in moved["moments"])


def test_a_vertical_set_saves_beside_the_wide_one(client, filmed):
    def save():
        job = client.post(url(filmed, "/render"), json={"full_set": True}).json()
        done = _wait(client, filmed, job["id"], 90)
        assert done["status"] == "done", done
        return Path(client.get(url(filmed, f"/render/{job['id']}")).json()["path"])

    put(client, filmed, size="480")
    wide = save()
    put(client, filmed, shape="9:16", size="480")
    tall = save()
    assert tall.name == f"{wide.stem} 9x16.mp4" and wide.is_file()
    assert (_probe(tall)["video"]["width"], _probe(tall)["video"]["height"]) == (480, 854)
    assert _probe(tall)["video"]["nb_frames"] == _probe(wide)["video"]["nb_frames"]


def test_a_camera_that_cannot_follow_yet_is_said(client, rig):
    pid, *_ = rig
    gen(client, pid)
    cam = client.get(f"/api/projects/{pid}").json()["cameras"][0]
    client.patch(f"/api/projects/{pid}/framing", json={cam["id"]: {"mode": "follow"}})
    said = f"{cam['label']} can't follow the DJ yet, so it holds still."
    assert said not in view(client, pid)["notes"]
    assert said in put(client, pid, shape="9:16", size="1080").json()["notes"]
