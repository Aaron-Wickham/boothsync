"""Sorting a dropped set folder (boothsync.setfolder) and Import's camera picture route."""
from __future__ import annotations

import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pytest

from boothsync import setfolder
from boothsync.media.camera_notes import CameraNotes
from boothsync.media.view import OTHER, SAME, Views, alike, same_place, view_of
from boothsync.project.models import MediaInfo
from boothsync.setfolder import FolderError, sort_folder, split_cameras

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
    wav(root, "Guest live.wav", 9)
    wav(root / "Tracks", "Southpoint_SHUFFA - Mix & Blend.wav", 3.6)  # "Mix", but a third of the set's length
    wav(root / "Tracks", "Perry Nolan - TURN IT DOWN (Extended Mix).wav", 8)  # long, but "Mix" in brackets
    plan = sort_folder(root)
    assert plan["master"]["path"].endswith("Guest live.wav")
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
    # the recorder's three files are one take, so one row; another file is its own
    assert [(r["label"], [Path(f).name for f in r["files"]], r["duration_s"]) for r in plan["rooms"]] == [
        ("122326_163110", ["122326_163110_Mic.WAV", "122326_163110_Tr1_2.WAV", "122326_163110_TrLR.WAV"], 7.0),
        ("ZOOM0001.WAV", ["ZOOM0001.WAV"], 3.0)]


def test_two_takes_of_one_recorder_are_two_rows(tmp_path):
    root = tmp_path / "Set"
    wav(root, "Master.wav", 8.0)
    for name, seconds in (("122326_163110", 7.0), ("122326_171848", 5.0)):
        for end in ("Mic", "TrLR"):
            wav(root, f"{name}_{end}.WAV", seconds)
    assert [(r["label"], len(r["files"])) for r in sort_folder(root)["rooms"]] == [("122326_163110", 2), ("122326_171848", 2)]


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
    assert sorted(r["label"] for r in plan["rooms"]) == ["audio-a.wav", "huge.wav"]  # neither the music nor tracks: room sound
    assert plan["left_out"]["long_audio"] == 0


def test_the_master_made_again_for_an_upload_is_not_the_room(tmp_path):
    """Shorter versions of the master, by name or by ear; a mic in the room plays the same music and stays."""
    root, sr = tmp_path / "Set", 8000
    root.mkdir()
    rng = np.random.default_rng(3)
    music = 0.2 * rng.standard_normal(12 * sr)
    echoes = np.zeros(sr // 2)
    echoes[rng.integers(0, sr // 2, 300)] = rng.standard_normal(300) * np.exp(-np.linspace(0, 4, 300))
    room = np.convolve(music, echoes)[: len(music)]
    make_wav(root, "Night 014 Master.wav", music, sr=sr)
    make_wav(root, "Night 014 - SoundCloud.wav", 0.1 * rng.standard_normal(9 * sr), sr=sr)  # by its name alone
    make_wav(root, "Night 014 short.wav", np.tanh(3 * music[sr: 10 * sr]) / 3, sr=sr)  # louder, limited, no word on what it is
    make_wav(root, "booth mic.wav", 0.2 * room[: 11 * sr] / np.abs(room).max(), sr=sr)
    make_wav(root, "122326_163110_Mic.wav", music[: 8 * sr], sr=sr)  # a recorder's, plugged into the mixer
    plan = sort_folder(root)
    assert Path(plan["master"]["path"]).name == "Night 014 Master.wav"
    assert sorted(Path(f).name for r in plan["rooms"] for f in r["files"]) == ["122326_163110_Mic.wav", "booth mic.wav"]
    assert plan["tracks"] == [] and plan["left_out"]["long_audio"] == 2


# -- two cameras alike in one folder

T0 = datetime(2026, 12, 23, 21, 30, tzinfo=timezone.utc)


@pytest.fixture
def filmed(monkeypatch):
    """Fake footage: `filmed({name: (starts after T0, seconds, serial)})` is (the files, their infos)."""
    def make(clips: dict, folder=Path("/card")):
        infos = {folder / n: MediaInfo(path=str(folder / n), duration_s=s, width=3840, height=2160, fps=None, video_codec="hevc",
                                       bit_depth=10, aspect_label="16:9", color_profile="standard", color_confidence=1.0, has_audio=True,
                                       audio_sample_rate=48000, creation_time=None if at is None else T0 + timedelta(seconds=at),
                                       camera_model=None, is_gopro=n.startswith("GX"), variable_fps=False)
                 for n, (at, s, _) in clips.items()}
        serials = {str(folder / n): serial for n, (_, _, serial) in clips.items()}
        monkeypatch.setattr(setfolder, "camera_notes", lambda f: CameraNotes(serial=serials.get(str(f))))
        monkeypatch.setattr(setfolder, "probe_file", lambda f: infos[f])
        return list(infos), infos
    return make


def names(cams):
    return [[f.name for f in c] for c in cams]


def test_the_serial_number_tells_two_gopros_apart_and_keeps_chapters_together(filmed):
    # as on the real cards: every chapter carries the time the first one started
    files, infos = filmed({"GX010033.MP4": (0, 768, "B"), "GX010035.MP4": (13, 768, "A"), "GX020033.MP4": (0, 451, "B"),
                           "GX020035.MP4": (13, 422, "A"), "GX010036.MP4": (3000, 60, "A")})
    # in the order of their serials, whatever the files are called
    assert names(split_cameras(files, infos)) == [["GX010035.MP4", "GX020035.MP4", "GX010036.MP4"], ["GX010033.MP4", "GX020033.MP4"]]


def test_without_a_serial_files_filmed_at_once_are_two_cameras(filmed):
    files, infos = filmed({"GX010033.MP4": (0, 768, None), "GX010035.MP4": (13, 768, None), "GX020033.MP4": (0, 451, None),
                           "GX020035.MP4": (13, 422, None)})
    assert names(split_cameras(files, infos)) == [["GX010033.MP4", "GX020033.MP4"], ["GX010035.MP4", "GX020035.MP4"]]


def test_a_file_goes_with_the_camera_whose_numbers_it_follows(filmed):
    # one camera stopped before the other began: the numbers say whose each is
    files, infos = filmed({"C0001.MP4": (0, 100, None), "C0002.MP4": (250, 300, None), "C0101.MP4": (150, 200, None), "C0102.MP4": (400, 200, None)})
    assert names(split_cameras(files, infos)) == [["C0001.MP4", "C0002.MP4"], ["C0101.MP4", "C0102.MP4"]]


@pytest.mark.parametrize("clips", [
    {"DJI_0001.MP4": (0, 1662, None), "DJI_0002.MP4": (1663, 1082, None)},  # one after another
    {"DJI_0001.MP4": (0, 1662, None), "DJI_0002.MP4": (1661, 1082, None)},  # ... with the clock's rounding
    {"VID_1.mp4": (600, 600, None), "VID_2.mp4": (900, 300, None)},  # a phone that writes when a file ended
    {"a.mp4": (0, 100, None), "a copy.mp4": (0, 100, None)},  # the same moment: a copy
    {"a.mp4": (None, 100, None), "b.mp4": (None, 100, None)},  # no clock
])
def test_files_that_can_be_one_camera_stay_one(filmed, clips):
    files, infos = filmed(clips)
    assert split_cameras(files, infos) == [files]


# -- ... told apart by what they see


@pytest.fixture
def sees(monkeypatch):
    """`sees({name: place})`: the fixed place each file is filmed from; None for a camera that moves."""
    def look(places: dict):
        rng = np.random.default_rng(3)
        made = {p: view_of([rng.uniform(0, 255, (180, 320))]) for p in set(places.values()) if p is not None}

        def views(files):
            here = [places[f.name] for f, _ in files]
            if here[0] is None:
                return Views(view_of([rng.uniform(0, 255, (180, 320))]), view_of([rng.uniform(0, 255, (180, 320))]), 600.0)
            return Views(made[here[0]], made[here[-1]], sum(s for _, s in files))
        monkeypatch.setattr(setfolder, "views", views)
    return look


@pytest.mark.parametrize("first", [0, 1])
def test_two_fixed_places_are_two_cameras_whatever_order_they_filmed_in(filmed, sees, first):
    names_ = ["GX010033.MP4", "GX010035.MP4"]
    files, infos = filmed({n: (0 if i == first else 5000, 700, None) for i, n in enumerate(names_)})
    sees({"GX010033.MP4": "booth", "GX010035.MP4": "balcony"})
    assert names(split_cameras(files, infos)) == [[n] for n in names_]


def test_numbers_that_run_into_each_other_are_told_apart_by_the_place(filmed, sees):
    files, infos = filmed({f"GX01006{i}.MP4": (i * 1000, 700, None) for i in range(4)})
    sees({"GX010060.MP4": "a", "GX010061.MP4": "b", "GX010062.MP4": "a", "GX010063.MP4": "b"})
    assert names(split_cameras(files, infos)) == [["GX010060.MP4", "GX010062.MP4"], ["GX010061.MP4", "GX010063.MP4"]]


@pytest.mark.parametrize("clips,places", [
    ({"GX010033.MP4": 0, "GX010034.MP4": 1000}, ["a", "b"]),  # its next file, from another spot: one camera moved
    ({"GX010033.MP4": 0, "GX010036.MP4": 1000}, ["a", "a"]),  # the same place
    ({"DJI_0001.MP4": 0, "DJI_0005.MP4": 1000}, [None, None]),  # in the hand: it says nothing
    ({f"IMG_{i}.MOV": i * 1000 for i in (1, 3, 5, 7, 9)}, list("abcde")),  # a phone carried about
])
def test_one_camera_stays_one_whatever_it_sees(filmed, sees, clips, places):
    files, infos = filmed({n: (at, 700, None) for n, at in clips.items()})
    sees(dict(zip(clips, places)))
    assert split_cameras(files, infos) == [files]


def test_one_camera_counts_up_and_gives_no_number_twice(filmed, sees):
    # set #013's two GoPros, their clocks hours apart; Finder named the second GX010024 and GX010025
    files, infos = filmed({"GX010022.MP4": (9000, 1300, None), "GX010024 2.MP4": (0, 1400, None), "GX010024.MP4": (11000, 120, None),
                           "GX010025 2.MP4": (1500, 300, None), "GX010025.MP4": (11500, 400, None)})
    sees(dict.fromkeys(["GX010022.MP4", "GX010024 2.MP4", "GX010024.MP4", "GX010025 2.MP4", "GX010025.MP4"]))
    assert names(split_cameras(files, infos)) == [["GX010022.MP4", "GX010024.MP4", "GX010025.MP4"], ["GX010024 2.MP4", "GX010025 2.MP4"]]
    # a new card starts the count again
    files, infos = filmed({"GX010033.MP4": (0, 700, None), "GX010001.MP4": (1000, 700, None)})
    sees({"GX010033.MP4": None, "GX010001.MP4": None})
    assert split_cameras(files, infos) == [files]


def test_a_view_is_its_edges_not_its_light():
    rng = np.random.default_rng(1)

    def room(seed):
        r = np.random.default_rng(seed)
        img = np.full((180, 320), 90.0)
        for _ in range(25):
            y, x, h, w = r.integers(0, 150), r.integers(0, 280), r.integers(8, 60), r.integers(8, 80)
            img[y:y + h, x:x + w] += r.uniform(-60, 60)
        return img

    def night(img):
        """The same room under other light, somebody walking through and the camera's noise."""
        light = np.linspace(rng.uniform(0.1, 1), rng.uniform(0.1, 1), 320)[None]
        out = img * light
        x = rng.integers(0, 260)
        out[60:, x:x + 50] = rng.uniform(0, 200)
        return np.clip(out + rng.normal(0, 2, img.shape), 0, 255)

    a, b = room(1), room(2)
    va, again, vb = (view_of([night(r) for _ in range(4)]) for r in (a, np.roll(a, 3, axis=1), b))
    assert alike(va, again) > SAME and alike(va, vb) < OTHER
    fixed_a, fixed_b, held = Views(va, again, 600), Views(vb, vb, 600), Views(va, vb, 600)
    assert same_place(fixed_a, fixed_b) is False and same_place(fixed_a, Views(again, va, 5)) is True
    assert held.steady is False and same_place(held, Views(None, None, 0)) is None
    assert Views(vb, vb, 5).steady is False  # too short to say it wasn't carried off after
    assert view_of([np.zeros((180, 320))]) is None and view_of([]) is None


def test_a_cameras_own_folder_stays_one_unless_it_cant_be(filmed):
    files, infos = filmed({"GX010001.MP4": (0, 100, "A"), "GX010002.MP4": (200, 100, "B")})  # a spare took over
    assert split_cameras(files, infos, own_folder=True) == [files]
    files, infos = filmed({"GX010001.MP4": (0, 100, "A"), "GX010002.MP4": (20, 100, "B")})
    assert len(split_cameras(files, infos, own_folder=True)) == 2


def test_two_alike_are_named_after_the_camera_and_finished_videos_are_left_alone(tmp_path, filmed):
    def plan(folder):
        root = tmp_path / folder
        (root / "Video").mkdir(parents=True)
        here = root / "Video" if folder == "set" else root
        clips = {"GX010033.MP4": (0, 100, "A"), "GX010035.MP4": (13, 100, "B")}
        for n in clips:
            (here / n).write_bytes(b"")
        filmed(clips, here)
        return [(c["label"], c["clips"], c["include"]) for c in sort_folder(root)["cameras"]]

    assert plan("loose") == plan("set") == [("GoPro 1", 1, True), ("GoPro 2", 1, True)]
    root = tmp_path / "done"
    (root / "Exports 1").mkdir(parents=True)
    clips = {"Reel 1.mp4": (0, 60, None), "Reel 2.mp4": (20, 60, None)}  # saved 20 s apart
    for n in clips:
        (root / "Exports 1" / n).write_bytes(b"")
    filmed(clips, root / "Exports 1")
    assert [(c["label"], c["clips"]) for c in sort_folder(root)["cameras"]] == [("Exports 1", 2)]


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
