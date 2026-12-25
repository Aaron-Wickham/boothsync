"""Sorting a dropped set folder (boothsync.setfolder) and Import's camera picture route."""
from __future__ import annotations

import shutil
from pathlib import Path

import numpy as np
import pytest

from boothsync import setfolder
from boothsync.setfolder import FolderError, sort_folder

from conftest import make_video, make_wav
from test_api import client, new_camera, new_project  # noqa: F401


@pytest.fixture(autouse=True)
def short_set(monkeypatch):
    """A 'set' is 6 s here and a track under 4 s, so the test files stay tiny."""
    monkeypatch.setattr(setfolder, "MASTER_MIN_S", 6.0)
    monkeypatch.setattr(setfolder, "TRACK_MAX_S", 4.0)


def tone(seconds, sr=8000):
    return 0.1 * np.sin(np.linspace(0, 440 * 2 * np.pi * seconds, int(sr * seconds)))


def wav(folder, name, seconds):
    folder.mkdir(parents=True, exist_ok=True)
    return make_wav(folder, name, tone(seconds), sr=8000)


def vid(folder, name, **kw):
    folder.mkdir(parents=True, exist_ok=True)
    return make_video(folder, name, seconds=1.0, no_audio=True, **kw)


def test_cameras_by_subfolder_master_by_name_and_tracks(tmp_path):
    root = tmp_path / "SET 014"
    wav(root, "Master.wav", 3.5)  # named: a master even when short of a set (at least half of it)
    wav(root, "long recording backup.wav", 9)  # longer, but its name says master? no: "recording" does
    wav(root / "tracks in", "Song A.mp3".replace(".mp3", ".wav"), 2)
    wav(root / "tracks in", "Song B.wav", 3)
    vid(root / "GOPRO 1", "GX010021.MP4")
    vid(root / "GOPRO 1", "GX020021.MP4")
    vid(root / "GOPRO 2", "GX010023.MP4")
    vid(root / "Clips", "Reel 1.mp4")
    vid(root / ".hidden", "x.mp4")
    plan = sort_folder(root)
    cams = {c["label"]: c for c in plan["cameras"]}
    assert set(cams) == {"GOPRO 1", "GOPRO 2", "Clips"}
    assert cams["GOPRO 1"]["clips"] == 2 and cams["GOPRO 1"]["include"] is True
    assert cams["Clips"]["include"] is False
    assert plan["master"]["path"].endswith("long recording backup.wav")  # both named; the longer wins
    assert sorted(p.rsplit("/", 1)[-1] for p in plan["tracks"]) == ["Master.wav", "Song A.wav", "Song B.wav"]


def test_a_track_files_mix_in_its_name_never_makes_it_the_master(tmp_path):
    root = tmp_path / "set"
    wav(root, "Jaycon live.wav", 9)
    wav(root / "Tracks", "Southpoint_SHUFFA - Mix & Blend.wav", 3.6)  # "Mix", but a third of the set's length
    wav(root / "Tracks", "Ollie Lishman - DROP IT DOWN (Extended Mix).wav", 8)  # long, but "Mix" in brackets
    plan = sort_folder(root)
    assert plan["master"]["path"].endswith("Jaycon live.wav")
    assert len(plan["tracks"]) == 1  # the 8 s one is past TRACK_MAX_S here: left out, counted


def test_a_recorders_files_are_the_room_never_songs_nor_the_master(tmp_path):
    """A short set: its room take is shorter than a track may be, and longer than the music."""
    root = tmp_path / "Set"
    wav(root, "Ableton 1.wav", 6.0)
    for end in ("Mic", "Tr1_2", "TrLR"):
        wav(root / "Audio", f"122326_163110_{end}.WAV", 7.0)
    wav(root / "Audio", "ZOOM0001.WAV", 3.0)
    wav(root / "Audio", "Track 5.wav", 3.0)
    plan = sort_folder(root)
    assert Path(plan["master"]["path"]).name == "Ableton 1.wav"
    assert [Path(p).name for p in plan["tracks"]] == ["Track 5.wav"]
    assert len(plan["rooms"]) == 4


def test_folders_with_nothing_to_import_are_named_with_why(tmp_path):
    root = tmp_path / "set"
    wav(root, "Master.wav", 7)
    (root / "#013 Clips").mkdir()
    (root / "Notes").mkdir()
    (root / "Notes" / "readme.txt").write_text("x")
    (root / "Empty" / "deeper").mkdir(parents=True)  # named once, not each subfolder
    (root / "proxies").mkdir()
    (root / "proxies" / "a.mp4").write_bytes(b"")
    vid(root / "GOPRO 1", "GX010021.MP4")
    (root / "GOPRO 1" / "LRV").mkdir()
    assert sort_folder(root)["skipped"] == [
        {"folder": "#013 Clips", "reason": "empty"}, {"folder": "Empty", "reason": "empty"},
        {"folder": "GOPRO 1/LRV", "reason": "empty"}, {"folder": "Notes", "reason": "no audio or video"},
        {"folder": "proxies", "reason": "not read"},
    ]


def test_flat_folder_splits_cameras_by_picture_and_takes_the_longest_audio(tmp_path):
    root = tmp_path / "set"
    wav(root, "audio-a.wav", 7)
    wav(root, "audio-b.wav", 8)
    wav(root, "huge.wav", 5)  # neither a set nor a track: left out
    vid(root, "a1.mp4", w=640, h=360)
    vid(root, "a2.mp4", w=640, h=360)
    vid(root, "b1.mp4", w=320, h=180)
    plan = sort_folder(root)
    assert plan["master"]["path"].endswith("audio-b.wav")
    assert sorted(c["label"] for c in plan["cameras"]) == ["Cam 1", "Cam 2"]
    assert sorted(c["clips"] for c in plan["cameras"]) == [1, 2]
    assert all(c["include"] for c in plan["cameras"])
    assert sorted(Path(r).name for r in plan["rooms"]) == ["audio-a.wav", "huge.wav"]  # neither the music nor tracks: room sound
    assert plan["left_out"]["long_audio"] == 0


def test_a_file_beside_camera_folders_starts_unticked(tmp_path):
    root = tmp_path / "set"
    vid(root, "MAIN.mp4")
    vid(root / "CAM A", "x.mp4")
    plan = sort_folder(root)
    assert {c["label"]: c["include"] for c in plan["cameras"]} == {"MAIN": False, "CAM A": True}


def test_a_finished_videos_folder_is_named_by_whole_words(tmp_path):
    root = tmp_path / "set"
    for name in ("Credit cam", "Shortcut cam", "Edits", "Final_export", "Short-form"):
        vid(root / name, "x.mp4")
    plan = sort_folder(root)
    assert {c["label"]: c["include"] for c in plan["cameras"]} == {
        "Credit cam": True, "Shortcut cam": True, "Edits": False, "Final_export": False, "Short-form": False}


def test_a_big_tracks_folder_never_pushes_the_cameras_out(tmp_path, monkeypatch):
    monkeypatch.setattr(setfolder, "MAX_FILES", 3)
    root = tmp_path / "set"
    for i in range(5):
        wav(root / "Audio", f"t{i}.wav", 1)  # sorts before the camera folders
    vid(root / "Cam A", "a.mp4")
    vid(root / "Cam B", "b.mp4")
    plan = sort_folder(root)
    assert sorted(c["label"] for c in plan["cameras"]) == ["Cam A", "Cam B"]
    assert len(plan["tracks"]) == 3 and plan["left_out"]["over_limit"] == 2  # what's cut off is said


def test_not_a_folder_or_nothing_in_it(tmp_path):
    with pytest.raises(FolderError):
        sort_folder(tmp_path / "missing")
    (tmp_path / "empty").mkdir()
    (tmp_path / "empty" / "notes.txt").write_text("hi")
    with pytest.raises(FolderError):
        sort_folder(tmp_path / "empty")


def test_sort_folder_route(client, tmp_path):
    pid = new_project(client)
    root = tmp_path / "set"
    vid(root / "GOPRO 1", "GX010021.MP4")
    r = client.post(f"/api/projects/{pid}/sort-folder", json={"path": str(root)})
    assert r.status_code == 200, r.text
    assert [c["label"] for c in r.json()["cameras"]] == ["GOPRO 1"]
    f = root / "GOPRO 1" / "GX010021.MP4"
    assert client.post(f"/api/projects/{pid}/sort-folder", json={"path": str(f)}).json()["error"] == "not_a_folder"
    (tmp_path / "e").mkdir()
    assert client.post(f"/api/projects/{pid}/sort-folder", json={"path": str(tmp_path / "e")}).json()["error"] == "no_media"


def test_files_dropped_without_their_folder_are_sorted_alone(client, tmp_path):
    root = tmp_path / "card"
    a, b = vid(root, "GX010033.MP4"), vid(root, "GX010035.MP4", w=320, h=180)
    vid(root, "not dropped.MP4")
    pid = new_project(client)
    post = lambda *f: client.post(f"/api/projects/{pid}/sort-folder", json={"path": str(f[0]), "files": [str(x) for x in f]})  # noqa: E731
    plan = post(a, b).json()
    assert sorted(x for c in plan["cameras"] for x in c["files"]) == sorted([str(a), str(b)])
    assert all(c["include"] for c in plan["cameras"])
    notes = root / "notes.txt"
    notes.write_text("x")
    r = post(notes)
    assert r.status_code == 400 and r.json()["detail"] == "BoothSync can't use that. Drop videos, sound files or a folder."


def test_camera_picture_route(client, tmp_path):
    pid = new_project(client)
    cam = new_camera(client, pid)
    assert client.get(f"/api/projects/{pid}/cameras/{cam}/thumb").status_code == 404
    pdir = client.app.state.store.project_dir(pid)
    (pdir / "proxies").mkdir(exist_ok=True)
    src = make_video(tmp_path, "p.mp4", w=320, h=180, seconds=3.0, no_audio=True)
    proxy = pdir / "proxies" / "r1.mp4"
    shutil.copy(src, proxy)
    from boothsync.project.models import Recording

    def add(p):
        c = next(c for c in p.cameras if c.id == cam)
        c.recordings.append(Recording(id="r1", files=[str(src)], media=[], duration_s=3.0, proxy_path=str(proxy)))

    client.app.state.services.mutate(pid, add)
    r = client.get(f"/api/projects/{pid}/cameras/{cam}/thumb")
    assert r.status_code == 200 and r.content[:2] == b"\xff\xd8" and r.headers["cache-control"] == "no-cache"
    assert [p.name.startswith(f"cam-{cam}-") for p in (pdir / "analysis" / "thumbs").iterdir()] == [True]
    assert client.get(f"/api/projects/{pid}/cameras/nope/thumb").status_code == 404
