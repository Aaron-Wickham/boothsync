import json
from datetime import datetime, timezone

import pytest

from setcut.project.models import Camera, Fps, MediaInfo, Project, Recording
from setcut.project.store import ProjectStore


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("SETCUT_HOME", str(tmp_path / "home"))
    return tmp_path / "home"


@pytest.fixture
def store(tmp_path):
    return ProjectStore(tmp_path / "projects")


def make_media(path: str) -> MediaInfo:
    return MediaInfo(
        path=path, duration_s=10.0, width=1920, height=1080, fps=Fps(num=30000, den=1001),
        video_codec="h264", bit_depth=8, aspect_label="16:9", color_profile="standard",
        color_confidence=1.0, has_audio=True, audio_sample_rate=48000,
        creation_time=datetime(2026, 1, 1, tzinfo=timezone.utc), camera_model=None,
        is_gopro=False, variable_fps=False,
    )


def test_fps_value():
    assert Fps(num=30000, den=1001).value == pytest.approx(29.97, abs=0.01)


def test_create_makes_layout(store, tmp_path):
    p = store.create("Gig")
    d = store.project_dir(p.id)
    assert d == tmp_path / "projects" / p.id
    assert (d / "project.json").is_file()
    for sub in ("analysis", "proxies", "exports"):
        assert (d / sub).is_dir()
    assert len(p.id) == 12


def test_custom_folder_registered(store, tmp_path, home):
    folder = tmp_path / "drive" / "gig"
    p = store.create("Gig", folder=folder)
    assert (folder / "project.json").is_file()
    assert store.project_dir(p.id) == folder
    assert json.loads((home / "projects.json").read_text())[p.id] == {
        "folder": str(folder), "name": "Gig", "created_at": p.created_at.isoformat(),
    }
    assert ProjectStore(tmp_path / "other").load(p.id).id == p.id
    assert [s.id for s in store.list()] == [p.id]


def test_roundtrip(store):
    p = store.create("Gig")
    p.cameras.append(Camera(id="c1", label="A", recordings=[
        Recording(id="r1", files=[], media=[make_media("/nope")], duration_s=10.0)]))
    store.save(p)
    assert store.load(p.id) == p


def test_atomic_save_leaves_no_temp(store):
    p = store.create("Gig")
    store.save(p)
    names = {f.name for f in store.project_dir(p.id).iterdir()}
    assert "project.json" in names
    assert not any(n.endswith(".tmp") or n.startswith(".") for n in names)


def test_missing_media_marked_offline(store, tmp_path):
    media = tmp_path / "clip.mp4"
    media.write_bytes(b"x")
    audio = tmp_path / "master.wav"
    audio.write_bytes(b"x")
    p = store.create("Gig")
    p.master_audio = make_media(str(audio))
    p.cameras.append(Camera(id="c1", label="A", recordings=[
        Recording(id="r1", files=[str(media)], media=[make_media(str(media))], duration_s=10.0)]))
    store.save(p)
    assert store.load(p.id).cameras[0].recordings[0].offline is False
    media.unlink()
    audio.unlink()
    loaded = store.load(p.id)
    rec = loaded.cameras[0].recordings[0]
    assert rec.offline is True
    assert rec.files == [str(media)]
    assert loaded.master_offline is True
    assert loaded.master_audio.path == str(audio)
    assert store.list()[0].offline is True


def test_unknown_schema_version_rejected(store):
    p = store.create("Gig")
    f = store.project_dir(p.id) / "project.json"
    data = json.loads(f.read_text())
    data["schema_version"] = 2
    f.write_text(json.dumps(data))
    with pytest.raises(ValueError):
        store.load(p.id)


def test_list_marks_unreachable_folder_offline(store, tmp_path):
    folder = tmp_path / "drive" / "gig"
    p = store.create("Gig", folder=folder)
    (folder / "project.json").unlink()
    (s,) = store.list()
    assert (s.id, s.name, s.offline, s.camera_count) == (p.id, "Gig", True, 0)


def test_list_skips_corrupt_project_with_flag(store):
    good = store.create("Good")
    bad = store.create("Bad")
    (store.project_dir(bad.id) / "project.json").write_text("{not json")
    by_id = {s.id: s for s in store.list()}
    assert by_id[good.id].offline is False
    assert by_id[bad.id].offline is True
    assert by_id[bad.id].name == "Bad"


def test_list_accepts_legacy_registry_strings(store, tmp_path, home):
    p = store.create("Gig")
    reg = home / "projects.json"
    reg.write_text(json.dumps({p.id: str(store.project_dir(p.id))}))
    (s,) = store.list()
    assert (s.id, s.name, s.offline) == (p.id, "Gig", False)
    assert store.project_dir(p.id) == tmp_path / "projects" / p.id
    (store.project_dir(p.id) / "project.json").write_text("garbage")
    (s,) = store.list()
    assert s.offline is True and s.name == p.id  # folder name; legacy entries carry no name
