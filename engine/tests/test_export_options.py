"""The export options: where it saves and under what name, the poster, the YouTube description, the frame
rate and the MP3."""
from __future__ import annotations

import json
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
import pytest

from boothsync import defaults
from boothsync.api import export as export_api, export_saving as saving
from boothsync.crowd_prune import prune_crowd_stems
from boothsync.export.rate import export_fps, fps_choice, rate_view
from boothsync.export.render import Tags, ffmetadata, write_mp3
from boothsync.project.models import ExportSettings, Fps, Project

from test_api import client, media, new_camera  # noqa: F401
from test_api_analysis import fake, wait_status, with_master  # noqa: F401
from test_api_edit import gen
from test_api_export import add_rec, clock, reveals, rig, rig3, url  # noqa: F401
from test_api_export_crowd_stem import live  # noqa: F401
from test_api_export_features import _wait
from test_analysis_effective import bar_t


def _set(client, pid, **body):
    r = client.patch(url(pid, "/settings"), json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _probe(path) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-show_chapters", "-of", "json", str(path)],
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)


@pytest.fixture
def filmed(client, live, tmp_path, monkeypatch):
    """`live` with a picture: 80 s of a test pattern at 29.97."""
    pid, cam, wav = live
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    video = tmp_path / "cam.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30000/1001:d=80",
                    "-c:v", "libx264", "-preset", "ultrafast", str(video)], check=True)

    def give(p):
        rec = p.cameras[0].recordings[0]
        rec.files = [str(video)]
        rec.media = [rec.media[0].model_copy(update={"path": str(video), "width": 640, "height": 360, "has_audio": False,
                                                     "fps": Fps(num=30000, den=1001)})]

    client.app.state.services.mutate(pid, give)
    gen(client, pid)
    return pid, video


# ------------------------------------------------------------------ where it saves, and its name


def test_old_settings_load_unchanged():
    s = ExportSettings.model_validate({"lead_s": 12})
    assert (s.folder, s.file_name, s.fps, s.poster_t) == (None, None, "source", None)
    assert export_api._fingerprint_settings(s).keys().isdisjoint(
        {"folder", "file_name", "poster_t", "description_note", "fps", "mp3_quality", "artist"})


def test_a_picked_folder_and_name_are_where_everything_goes(client, rig3, tmp_path, reveals):
    pid = rig3
    gen(client, pid)
    out = tmp_path / "Finals"
    out.mkdir()
    v = client.get(url(pid)).json()
    assert v["saves"] == {"folder": str(client.app.state.store.project_dir(pid) / "exports"), "source": "project",
                          "missing": False, "name": "Gig", "default_name": "Gig"}
    v = _set(client, pid, folder=str(out), file_name=" My: set.MP4 ")
    assert v["saves"]["source"] == "picked" and v["saves"]["name"] == "My- set"
    body = client.post(url(pid, "/premiere"), json={"exists": "ask"}).json()
    assert Path(body["path"]) == out / "My- set.xml"
    names = {p.name for p in out.iterdir()}
    assert {"My- set.xml", "My- set tracklist.txt", "My- set YouTube chapters.txt", "My- set markers.csv"} <= names
    # shown in Finder though it is outside the project, as its side files are; anything else there isn't
    for p in (body["path"], body["chapters_path"]):
        assert client.post(url(pid, "/reveal"), json={"path": p}).status_code == 204
    (out / "other.txt").write_text("x")
    assert client.post(url(pid, "/reveal"), json={"path": str(out / "other.txt")}).status_code == 400
    saving._WRITTEN.clear()  # another day: the last export is still known
    assert client.post(url(pid, "/reveal"), json={"path": body["path"]}).status_code == 204
    assert client.get(url(pid)).json()["done"] is True  # moving on to another name doesn't make it changed
    assert _set(client, pid, file_name="Gig", folder=None)["settings"]["file_name"] is None
    assert client.get(url(pid)).json()["done"] is True


def test_a_taken_name_is_asked_about_then_replaced_or_kept(client, rig3):
    pid = rig3
    gen(client, pid)
    first = client.post(url(pid, "/premiere"), json={"exists": "ask"}).json()
    r = client.post(url(pid, "/premiere"), json={"exists": "ask"})
    assert r.status_code == 409 and r.json()["error"] == "file_exists" and r.json()["name"] == "Gig.xml"
    assert r.json()["original"] is False
    folder = Path(first["path"]).parent
    before = {p.name for p in folder.glob("Gig*")}
    Path(first["path"]).write_text("old")
    _set(client, pid, lead_s=10)  # its texts change with it
    same = client.post(url(pid, "/premiere"), json={"exists": "replace"}).json()
    assert same["path"] == first["path"] and Path(same["path"]).read_text().startswith("<?xml")
    assert {p.name for p in folder.glob("Gig*")} == before
    assert Path(same["files"]["tracklist"]).read_text().startswith("0:10 ")
    both = client.post(url(pid, "/premiere"), json={"exists": "both"}).json()
    assert Path(both["path"]).name == "Gig (2).xml" and Path(both["chapters_path"]).name == "Gig (2) YouTube chapters.txt"
    assert not list(folder.glob("*.part"))
    assert client.post(url(pid, "/premiere"), json={"exists": "maybe"}).status_code == 400
    assert Path(client.post(url(pid, "/fcpxml"), json={"exists": "ask"}).json()["path"]).name == "Gig.fcpxml"
    assert client.post(url(pid, "/fcpxml"), json={"exists": "ask"}).json()["error"] == "file_exists"


def test_a_recording_is_never_replaced(client, live, tmp_path):
    pid, _, wav = live
    kept = wav.read_bytes()
    _set(client, pid, folder=str(wav.parent), file_name=wav.stem)
    r = client.post(url(pid, "/render"), json={"audio": "wav", "exists": "ask"})
    assert r.status_code == 409 and r.json()["original"] is True
    r = client.post(url(pid, "/render"), json={"audio": "wav", "exists": "replace"})
    assert r.status_code == 409 and r.json()["error"] == "is_original"
    project = client.app.state.store.load(pid)
    assert saving.target(project, wav.parent, wav.name, "replace") == wav.with_name(f"{wav.stem} (2).wav")
    assert wav.read_bytes() == kept


def test_a_folder_that_is_away_is_said_and_never_made(client, rig, tmp_path):
    pid, *_ = rig
    gen(client, pid)
    out = tmp_path / "SSD"
    out.mkdir()
    _set(client, pid, folder=str(out))
    out.rmdir()
    assert client.get(url(pid)).json()["saves"]["missing"] is True
    for tail, body in (("/premiere", None), ("/fcpxml", {}), ("/render", {"full_set": True}), ("/clips", {"ids": "all"}),
                       ("/description", None)):
        r = client.post(url(pid, tail), json=body)
        assert r.status_code == 409 and r.json()["error"] == "folder_missing", tail
    assert not out.exists()
    for bad in ("relative/folder", str(tmp_path / "nope")):
        assert client.patch(url(pid, "/settings"), json={"folder": bad}).status_code == 400


def test_the_default_folder_in_settings(client, rig, tmp_path):
    pid, *_ = rig
    gen(client, pid)
    out = tmp_path / "Exports"
    out.mkdir()
    assert client.patch("/api/defaults", json={"export_folder": str(tmp_path / "nope")}).status_code == 400
    assert client.patch("/api/defaults", json={"export_folder": str(out)}).json()["export_folder"] == str(out)
    assert client.get(url(pid)).json()["saves"]["source"] == "default"
    # saving the edit's look as the default leaves it alone
    client.post(f"/api/defaults/from-project/{pid}")
    assert defaults.load_defaults().export_folder == str(out)
    assert Path(client.post(url(pid, "/premiere")).json()["path"]).parent == out
    # a project can still say its own folder
    own = client.app.state.store.project_dir(pid) / "exports"
    assert _set(client, pid, folder=str(own))["saves"]["source"] == "picked"
    client.patch("/api/defaults", json={"export_folder": None})
    assert defaults.load_defaults().export_folder is None
    assert _set(client, pid, folder=str(own))["saves"]["source"] == "project"


def test_names_are_safe_and_fit():
    assert saving.clean_stem("../../etc/passwd") == "-..-etc-passwd"
    assert saving.clean_stem("...") == "BoothSync" and saving.clean_stem("Set.wav") == "Set"
    assert len(saving.clean_stem("é" * 300).encode()) <= saving.STEM_BYTES


def test_crowd_sound_an_export_elsewhere_plays_is_kept(client, live, tmp_path, monkeypatch):
    pid, *_ = live
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    out = tmp_path / "SSD"
    out.mkdir()
    _set(client, pid, folder=str(out), crowd_level="medium")
    body = client.post(url(pid, "/premiere")).json()
    pdir = client.app.state.store.project_dir(pid)
    (stem,) = (pdir / "exports" / "crowd").glob("*.wav")
    later = stem.stat().st_mtime + 3600
    assert prune_crowd_stems(pdir, later) == 0 and stem.exists()
    Path(body["path"]).unlink()  # moved, or its drive is away: still kept
    assert prune_crowd_stems(pdir, later) == 0 and stem.exists()
    (stem.parent / "used.json").write_text("{")
    assert prune_crowd_stems(pdir, later) == 0


# ------------------------------------------------------------------ poster


def test_the_picked_frame_is_the_poster(client, filmed):
    pid, _ = filmed
    small = client.get(url(pid, "/poster"), params={"t": 20.0})
    assert small.status_code == 200 and small.headers["content-type"] == "image/jpeg"
    assert client.get(url(pid, "/poster"), params={"t": -500}).json()["error"] == "outside_video"
    assert client.post(url(pid, "/poster")).json()["error"] == "no_poster"
    _set(client, pid, poster_t=20.0)
    saved = Path(client.post(url(pid, "/poster"), json={"exists": "ask"}).json()["path"])
    assert saved.name == "Gig poster.jpg"
    s = _probe(saved)["streams"][0]
    p = client.app.state.store.load(pid)
    assert (s["width"], s["height"]) == (p.settings.width, p.settings.height)
    assert client.post(url(pid, "/poster"), json={"exists": "ask"}).json()["error"] == "file_exists"
    # beside the export too: the same picture, so the same file
    body = client.post(url(pid, "/premiere")).json()
    assert body["files"]["poster"] == str(saved)
    _set(client, pid, poster_t=5000.0)
    body = client.post(url(pid, "/premiere")).json()
    assert body["files"]["poster"] is None and export_api.POSTER_GONE in body["warnings"]


def test_a_clip_has_its_own_poster(client, filmed):
    pid, _ = filmed
    clips = f"/api/projects/{pid}/clips"
    cid = client.patch(clips, json={"ops": [{"op": "add_span", "start": bar_t(10), "end": bar_t(20)}]}).json()["added"]
    c = client.get(clips).json()["clips"][0]
    assert "poster_t" not in c
    bad = client.patch(clips, json={"ops": [{"op": "set_poster", "id": cid, "t": c["end"] + 1}]})
    assert bad.status_code == 400
    # its first and last frame count, though the playhead arrives rounded to a hair outside the clip
    for edge in (c["start"] - 0.0004, c["end"] + 0.0004):
        r = client.patch(clips, json={"ops": [{"op": "set_poster", "id": cid, "t": edge}]})
        assert r.status_code == 200, r.text
        assert c["start"] <= r.json()["clips"][0]["poster_t"] < c["end"]
    t = c["start"] + 3
    r = client.patch(clips, json={"ops": [{"op": "set_poster", "id": cid, "t": t}]})
    assert r.json()["clips"][0]["poster_t"] == t
    # before its first export too: its cuts are made then
    small = client.get(url(pid, "/poster"), params={"t": t, "clip_id": cid})
    assert small.status_code == 200, small.text
    saved = Path(client.post(url(pid, "/poster"), json={"clip_id": cid}).json()["path"])
    s = _probe(saved)["streams"][0]
    assert (s["width"], s["height"]) == (1080, 1920) and saved.name.endswith(" poster.jpg")
    job = client.post(url(pid, "/render"), json={"clip_id": cid}).json()
    assert _wait(client, pid, job["id"], 120)["status"] == "done"
    res = client.get(url(pid, f"/render/{job['id']}")).json()
    assert Path(res["poster"]).name == f"{Path(res['path']).stem} poster.jpg"


# ------------------------------------------------------------------ description


def test_the_description(client, rig3):
    pid = rig3
    gen(client, pid)
    d = client.get(url(pid)).json()["description"]
    assert d["text"] == "Gig\n\n0:00 Song 1\n1:00 Song 2\n2:43 Song 3\n" or d["text"].startswith("Gig\n\n0:00 ")
    v = _set(client, pid, description_note="Follow <me>\nhttps://example.com")
    assert v["description"]["text"].endswith("\n\nFollow (me)\nhttps://example.com\n")
    path = Path(client.post(url(pid, "/description"), json={"exists": "ask"}).json()["path"])
    assert path.name == "Gig description.txt" and path.read_text("utf-8") == v["description"]["text"]
    assert client.post(url(pid, "/description"), json={"exists": "ask"}).json()["error"] == "file_exists"
    # the next project starts with the same lines, until it has its own
    assert defaults.load_defaults().description_note.startswith("Follow <me>")
    assert export_api.note_of(Project.model_validate(client.app.state.store.load(pid).model_dump()
                                                     | {"export_settings": {}})).startswith("Follow <me>")
    assert _set(client, pid, description_note="")["description"]["note"] == ""


# ------------------------------------------------------------------ frame rate


def test_the_rates_by_name():
    ntsc, pal = Fps(num=30000, den=1001), Fps(num=25, den=1)
    assert fps_choice("source", ntsc) == ntsc
    assert [round(fps_choice(c, ntsc).value, 3) for c in ("24", "25", "30", "50", "60")] == [23.976, 25, 29.97, 50, 59.94]
    assert [fps_choice(c, pal).value for c in ("24", "25", "30", "50", "60")] == [24, 25, 30, 50, 60]


def test_the_frame_rate_goes_in_every_file(client, rig3, filmed_rates):
    pid = rig3
    filmed_rates(pid)
    gen(client, pid)
    v = client.get(url(pid)).json()["rate"]
    assert v["mixed"] is True and v["cameras"] == ["29.97", "59.94"] and all(c["ok"] for c in v["choices"])
    first = client.post(url(pid, "/premiere")).json()
    assert first["sequence"]["fps"] == 29.97
    v = _set(client, pid, fps="24")
    assert v["rate"]["value"] == "23.976" and v["rate"]["uneven"] is True and v["done"] is False
    body = client.post(url(pid, "/premiere")).json()
    assert body["sequence"]["fps"] == 23.976
    assert not any("stutter" in w for w in body["warnings"])  # said once, by the choice itself
    assert body["sequence"]["duration_s"] == pytest.approx(first["sequence"]["duration_s"], abs=0.05)
    root = ET.fromstring(Path(body["path"]).read_text("utf-8"))
    assert (root.findtext("sequence/rate/timebase"), root.findtext("sequence/rate/ntsc")) == ("24", "TRUE")
    fcp = Path(client.post(url(pid, "/fcpxml"), json={}).json()["path"]).read_text("utf-8")
    assert 'frameDuration="1001/24000s"' in fcp
    assert _set(client, pid, fps="source")["rate"]["value"] == "29.97"


@pytest.fixture
def filmed_rates(client):
    def give(pid):
        def apply(p):
            for cam, num in zip(p.cameras, (30000, 60000)):
                for r in cam.recordings:
                    r.media = [m.model_copy(update={"fps": Fps(num=num, den=1001)}) for m in r.media]

        # one camera more often than the other is what "the same as the cameras" means
        if len(client.app.state.store.load(pid).cameras) < 2:
            add_rec(client, pid, new_camera(client, pid, label="Fast"), "r-fast", duration=100.0, audio=False)
        client.app.state.services.mutate(pid, apply)
    return give


def test_rates_faster_than_the_cameras_are_not_offered(client, filmed):
    pid, _ = filmed
    v = client.get(url(pid)).json()["rate"]
    assert {c["id"]: c["ok"] for c in v["choices"]} == {"24": True, "25": True, "30": True, "50": False, "60": False}
    assert v["mixed"] is False and v["uneven"] is False
    assert rate_view(client.app.state.store.load(pid))["source"] == "29.97"
    assert export_fps(client.app.state.store.load(pid)) == Fps(num=30000, den=1001)


# ------------------------------------------------------------------ MP3


def test_the_set_as_an_mp3_with_its_tracklist(client, live):
    pid, *_ = live
    _set(client, pid, artist="DJ = One; #1", mp3_quality="standard")
    assert client.post(url(pid, "/render"), json={"audio": "ogg"}).status_code == 400
    job = client.post(url(pid, "/render"), json={"audio": "mp3", "exists": "ask"}).json()
    done = _wait(client, pid, job["id"], 120)
    assert done["status"] == "done", done
    out = Path(client.get(url(pid, f"/render/{job['id']}")).json()["path"])
    assert out.name == "Gig.mp3"
    info = _probe(out)
    tags = {k.lower(): v for k, v in info["format"]["tags"].items()}
    assert (tags["title"], tags["artist"]) == ("Gig", "DJ = One; #1")
    assert info["streams"][0]["codec_name"] == "mp3" and int(info["streams"][0]["bit_rate"]) == 192000
    lines = client.get(url(pid)).json()["chapters"]["lines"]
    assert [c["tags"]["title"] for c in info["chapters"]] == [x["title"] for x in lines]
    assert float(info["chapters"][-1]["end_time"]) == pytest.approx(float(info["format"]["duration"]), abs=0.2)
    assert client.post(url(pid, "/render"), json={"audio": "mp3", "exists": "ask"}).json()["error"] == "file_exists"


@pytest.mark.parametrize("kbps", [192, 320])
def test_mp3_rates(tmp_path, kbps):
    import soundfile as sf

    t = np.arange(48000 * 2) / 48000
    sf.write(tmp_path / "a.wav", np.stack([np.sin(2 * np.pi * 440 * t)] * 2, axis=1) * 0.5, 48000)
    s = _probe(write_mp3(tmp_path / "a.wav", tmp_path / "a.mp3", kbps))["streams"][0]
    assert int(s["bit_rate"]) == kbps * 1000 and s["sample_rate"] == "48000" and s["channels"] == 2


def test_tags_are_written_as_text():
    text = ffmetadata(Tags("a=b;c#d\\e\nf", "", ((0, 1.5, "One"),)))
    assert text == ";FFMETADATA1\ntitle=a\\=b\\;c\\#d\\\\e f\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1500\ntitle=One\n"
