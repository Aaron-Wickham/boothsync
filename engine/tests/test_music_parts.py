"""A night's music in the files its recorder cut it into (boothsync.music_parts)."""
from __future__ import annotations

import subprocess

import numpy as np
import pytest
import soundfile as sf

from boothsync import room, setfolder
from boothsync.music_parts import join, sources_of, take_of
from boothsync.setfolder import sort_folder

from test_api import client, new_project, project, wait_idle  # noqa: F401

SR = 8000


@pytest.fixture(autouse=True)
def short_set(monkeypatch):
    monkeypatch.setattr(setfolder, "MASTER_MIN_S", 6.0)
    monkeypatch.setattr(setfolder, "TRACK_MAX_S", 4.0)


def part(folder, name, x, at, subtype="PCM_24"):
    """A part as recorders write one: its place on the recorder's clock in the file."""
    folder.mkdir(parents=True, exist_ok=True)
    raw = folder / f"raw-{name}"
    sf.write(raw, x, SR, subtype=subtype)
    subprocess.run(["ffmpeg", "-v", "error", "-i", str(raw), "-c", "copy", "-write_bext", "1", "-metadata", f"time_reference={int((79200 + at) * SR)}", str(folder / name)], check=True)
    raw.unlink()
    return folder / name


@pytest.fixture
def night(tmp_path):
    """20 s of music in parts of 8, 9 and 3 s: the longest is the middle one, and the last is as short as a track."""
    x = np.random.default_rng(2).uniform(-0.5, 0.5, (SR * 20, 2))
    root = tmp_path / "Night"
    cuts = [(0, 8), (8, 17), (17, 20)]
    return root, x, [part(root, f"240101_220000_TrLR_000{i + 1}.WAV", x[a * SR:b * SR], a) for i, (a, b) in enumerate(cuts)]


def test_parts_that_follow_each_other_are_one_piece_of_music(night):
    root, _, files = night
    plan = sort_folder(root)
    assert plan["master"] == {"path": str(files[0]), "duration_s": 20.0, "parts": [str(f) for f in files]}
    assert plan["rooms"] == [] and plan["tracks"] == []


LAYOUTS = {  # how Zoom's recorders lay out a take past 2 GB
    "H5, several files": ["ZOOM0001/ZOOM0001_LR-0001.WAV", "ZOOM0001/ZOOM0001_LR-0002.WAV", "ZOOM0001/ZOOM0001_LR-0003.WAV"],
    "H5, one stereo file": ["ZOOM0001-0001.WAV", "ZOOM0001-0002.WAV", "ZOOM0001-0003.WAV"],
    "H5studio, a folder for each part": ["123126_205648/123126_205648_Tr1_2.WAV", "123126_205648_001/123126_205648_001_Tr1_2.WAV",
                                         "123126_205648_002/123126_205648_002_Tr1_2.WAV"],
}


@pytest.mark.parametrize("clock", [True, False])
@pytest.mark.parametrize("names", LAYOUTS.values(), ids=LAYOUTS)
def test_a_zooms_parts_are_found_however_it_lays_them_out(tmp_path, monkeypatch, names, clock):
    """By its clock, over midnight; or, without one, by a file as big as one gets and the next name."""
    files = [part((tmp_path / "Card" / n).parent, n.split("/")[-1], np.zeros((SR * s, 2)), (at - 79200 + 86390) % 86400 if clock else -79200)
             for n, s, at in zip(names, (8, 9, 3), (0, 8, 17))]
    if not clock:
        monkeypatch.setattr(room, "SPLIT_SIZES", tuple(f.stat().st_size for f in files[:2]))
        monkeypatch.setattr(room, "SPLIT_NEAR", 0.001)
    assert sort_folder(tmp_path / "Card")["master"]["parts"] == [str(f) for f in files]


def test_two_takes_in_folders_of_their_own_are_not_joined(tmp_path):
    a = part(tmp_path / "123126_203202", "123126_203202_Tr1_2.WAV", np.zeros(SR * 9), 0)
    b = part(tmp_path / "123126_205648", "123126_205648_Tr1_2.WAV", np.zeros(SR * 9), 9)
    assert take_of(a, [a, b]) == [a]


def test_one_file_is_planned_as_it_always_was(tmp_path):
    f = part(tmp_path / "Set", "Master.wav", np.zeros(SR * 9), 0)
    assert sort_folder(f.parent)["master"] == {"path": str(f), "duration_s": 9.0}


def test_two_takes_with_a_stop_between_them_are_not_joined(tmp_path):
    a = part(tmp_path / "Set", "REC_0001.WAV", np.zeros(SR * 9), 0)
    b = part(tmp_path / "Set", "REC_0002.WAV", np.zeros(SR * 7), 30)
    assert "parts" not in sort_folder(a.parent)["master"] and take_of(a, [a, b]) == [a]


@pytest.mark.parametrize("subtype", ["PCM_16", "PCM_24", "FLOAT"])
def test_the_joined_music_is_every_sample_in_order(tmp_path, subtype):
    x = np.random.default_rng(3).uniform(-0.5, 0.5, (SR * 9 + 123, 2)).astype(np.float32)
    at = [0, SR * 4 + 7, SR * 6 + 1, len(x)]
    files = []
    for i, (a, b) in enumerate(zip(at, at[1:])):
        files.append(tmp_path / f"it's {i}.wav")
        sf.write(files[-1], x[a:b], SR, subtype=subtype)
    before = [(f.read_bytes(), f.stat().st_mtime_ns) for f in files]
    out = join(files, tmp_path / "music", lambda f, m="": None)
    whole = np.concatenate([sf.read(f, dtype="float64")[0] for f in files])
    np.testing.assert_array_equal(sf.read(out, dtype="float64")[0], whole)
    assert [(f.read_bytes(), f.stat().st_mtime_ns) for f in files] == before
    assert sources_of(str(out)) == [str(f) for f in files]
    made = out.stat().st_mtime_ns
    assert join(files, tmp_path / "music", lambda f, m="": None).stat().st_mtime_ns == made  # the same again: nothing to do


def test_flac_parts_join_too(tmp_path):
    x = np.random.default_rng(4).uniform(-0.5, 0.5, SR * 5)
    files = [tmp_path / "a.flac", tmp_path / "b.flac"]
    for f, y in zip(files, (x[:SR * 2 + 5], x[SR * 2 + 5:])):
        sf.write(f, y, SR, subtype="PCM_24")
    out = join(files, tmp_path / "music", lambda f, m="": None)
    np.testing.assert_array_equal(sf.read(out)[0], np.concatenate([sf.read(f)[0] for f in files]))


def test_the_projects_music_is_the_joined_file(client, night, monkeypatch):  # noqa: F811
    monkeypatch.setattr(client.app.state.services, "analyze_if_needed", lambda pid: None)
    _, _, files = night
    pid = new_project(client)
    r = client.put(f"/api/projects/{pid}/master", json={"path": str(files[0]), "parts": [str(f) for f in files]})
    assert r.status_code == 200, r.text
    m = r.json()["master_audio"]
    assert m["duration_s"] == pytest.approx(20.0) and "/Gig/music/" in m["path"]
    again = client.post(f"/api/projects/{pid}/sounds", json={"paths": [str(files[1])]})
    assert again.status_code == 400 and again.json()["error"] == "already_added"


def test_parts_dropped_as_sound_files_become_the_music(client, night, monkeypatch):  # noqa: F811
    monkeypatch.setattr(client.app.state.services, "analyze_if_needed", lambda pid: None)
    _, _, files = night
    pid = new_project(client)
    r = client.post(f"/api/projects/{pid}/sounds", json={"paths": [str(f) for f in files]})
    assert r.status_code == 200, r.text
    p = project(client, pid)
    assert p["master_audio"]["duration_s"] == pytest.approx(20.0) and not p.get("room_sounds")


def test_a_full_disk_is_said_and_changes_nothing(client, night, monkeypatch):  # noqa: F811
    from boothsync.api import projects

    def full(*_a):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(projects, "join", full)
    _, _, files = night
    pid = new_project(client)
    r = client.put(f"/api/projects/{pid}/master", json={"path": str(files[0]), "parts": [str(f) for f in files]})
    assert r.status_code == 507 and r.json()["error"] == "disk_full" and project(client, pid)["master_audio"] is None


