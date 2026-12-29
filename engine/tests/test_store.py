import json
from datetime import datetime, timezone

import pytest

from boothsync.project.models import Camera, Fps, MediaInfo, Project, Recording
from boothsync.project.store import ProjectExistsError, ProjectStore, folder_name


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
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
    assert d == tmp_path / "projects" / "Gig"
    assert (d / "project.json").is_file()
    for sub in ("analysis", "proxies", "exports"):
        assert (d / sub).is_dir()
    assert len(p.id) == 12


def test_custom_folder_registered(store, tmp_path, home):
    parent = tmp_path / "drive"
    folder = parent / "Gig"
    p = store.create("Gig", folder=parent)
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


def test_a_project_from_before_export_settings_keeps_its_old_output(store):
    p = store.create("Gig")
    file = store.project_dir(p.id) / "project.json"
    raw = json.loads(file.read_text())
    del raw["export_settings"]
    file.write_text(json.dumps(raw))
    video = store.load(p.id).export_settings.video
    assert video is not None and (video.size, video.old_times) == ("project", 1.0)


def test_atomic_save_leaves_no_temp(store):
    p = store.create("Gig")
    store.save(p)
    names = {f.name for f in store.project_dir(p.id).iterdir()}
    assert "project.json" in names
    assert not any(n.endswith(".tmp") or n.startswith(".") for n in names)


@pytest.mark.parametrize("stops_at", ["write", "fsync", "replace"])
def test_a_save_interrupted_midway_keeps_the_old_file_and_leaves_no_temp(store, monkeypatch, stops_at):
    from boothsync.project import store as store_mod

    p = store.create("Gig")
    folder = store.project_dir(p.id)
    before, names = (folder / "project.json").read_bytes(), sorted(f.name for f in folder.iterdir())

    def full(*_a, **_k):
        raise OSError(28, "No space left on device")

    real_fdopen = store_mod.os.fdopen

    def half_written(*a, **k):
        f = real_fdopen(*a, **k)
        write = f.write

        def some(text):
            write(text[: len(text) // 2])
            f.flush()
            full()

        f.write = some
        return f

    p.name = "Another name"
    with monkeypatch.context() as m:
        if stops_at == "write":
            m.setattr(store_mod.os, "fdopen", half_written)
        else:
            m.setattr(store_mod.os, stops_at, full)
        with pytest.raises(OSError, match="No space left"):
            store.save(p)
    assert (folder / "project.json").read_bytes() == before
    assert sorted(f.name for f in folder.iterdir()) == names
    assert store.load(p.id).name == "Gig"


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
    (s,) = store.list()
    assert s.offline is True and s.offline_folder == str(tmp_path)  # the drive to connect, not the project's folder
    assert s.sync_summary is not None  # the project itself opens


def test_unknown_schema_version_rejected(store):
    p = store.create("Gig")
    f = store.project_dir(p.id) / "project.json"
    data = json.loads(f.read_text())
    data["schema_version"] = 2
    f.write_text(json.dumps(data))
    with pytest.raises(ValueError, match=r"made by a newer BoothSync \(format 2; this one reads up to 1\)"):
        store.load(p.id)
    assert json.loads(f.read_text()) == data  # left as it was, for the BoothSync that can read it


def test_list_marks_unreachable_folder_offline(store, tmp_path):
    p = store.create("Gig", folder=tmp_path / "drive")
    (tmp_path / "drive" / "Gig" / "project.json").unlink()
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
    assert store.project_dir(p.id) == tmp_path / "projects" / "Gig"
    (store.project_dir(p.id) / "project.json").write_text("garbage")
    (s,) = store.list()
    assert s.offline is True and s.name == "Gig"  # folder name; legacy entries carry no name


# -- project folder (final review #3) ---------------------------------------


def test_folder_name_is_safe():
    assert folder_name("#013 Panorama Bar") == "#013 Panorama Bar"
    assert folder_name(" AC/DC: live? ") == "AC-DC- live-"
    assert folder_name("..hidden..") == "hidden"
    assert folder_name("///") == "---"
    assert folder_name("   ") == "" and folder_name("..") == ""


def test_create_makes_a_named_folder_inside_the_chosen_one(store, tmp_path):
    drive = tmp_path / "drive"
    (drive / "footage").mkdir(parents=True)
    p = store.create("Friday set", folder=drive)
    assert store.project_dir(p.id) == drive / "Friday set"
    assert (drive / "Friday set" / "project.json").is_file()
    assert sorted(f.name for f in drive.iterdir()) == ["Friday set", "footage"]  # nothing else touched


def test_create_falls_back_to_name_and_id_when_the_folder_exists(store, tmp_path):
    drive = tmp_path / "drive"
    (drive / "Gig").mkdir(parents=True)
    (drive / "Gig" / "GX010001.MP4").write_bytes(b"x")
    p = store.create("Gig", folder=drive)
    assert store.project_dir(p.id) == drive / f"Gig-{p.id}"
    assert sorted(f.name for f in (drive / "Gig").iterdir()) == ["GX010001.MP4"]


def test_create_never_overwrites_a_project(store, tmp_path):
    first = store.create("Gig", folder=tmp_path / "drive")
    folder = store.project_dir(first.id)
    before = (folder / "project.json").read_text()
    with pytest.raises(ProjectExistsError):
        store.create("Other", folder=folder)  # picked an existing project folder
    with pytest.raises(ProjectExistsError):
        store.create("Gig", folder=tmp_path / "drive")  # same name next to it
    assert (folder / "project.json").read_text() == before
    assert [s.id for s in store.list()] == [first.id]


def test_create_with_an_unusable_name_uses_the_id(store):
    p = store.create("..")
    assert store.project_dir(p.id) == store.root / p.id


def test_old_project_json_loads_with_clip_defaults(store):
    p = store.create("Gig")
    f = store.project_dir(p.id) / "project.json"
    data = json.loads(f.read_text())
    data.pop("vertical_framing", None)
    data["clips"] = [{"id": "a" * 12, "start": 0, "end": 20, "source": "span", "created_at": "2026-01-01T00:00:00Z"}]
    f.write_text(json.dumps(data))
    loaded = store.load(p.id)
    c = loaded.clips[0]
    assert loaded.vertical_framing == {}
    assert (c.edit_settings, c.effect_settings, c.last_export, c.fade_out_s) == (None, None, None, 2.0)


def test_list_counts_only_cameras_with_footage(store):
    """A camera whose only import failed has no recordings: the home card doesn't count it."""
    from boothsync.project.models import Camera, Recording

    p = store.create("Gig")
    p.cameras = [
        Camera(id="a", label="GOPRO 1", recordings=[Recording(id="r", files=["/x.mp4"], media=[], duration_s=10.0)]),
        Camera(id="b", label="Broken Card", recordings=[]),
    ]
    store.save(p)
    (s,) = store.list()
    assert s.camera_count == 1


def test_concurrent_creates_all_reach_the_registry(store):
    """create reads the registry, adds a project and writes it back: without a lock two at once
    each wrote back without the other's project, and it was lost from the list."""
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=8) as pool:
        made = list(pool.map(lambda i: store.create(f"Set {i}").id, range(16)))
    assert {s.id for s in store.list()} == set(made)


def test_a_damaged_registry_falls_back_to_its_backup(store):
    from boothsync.project import store as store_mod

    p = store.create("Set")
    store_mod._registry_path().write_text("", encoding="utf-8")  # a crash mid-write, or a hand edit
    assert [s.id for s in store.list()] == [p.id]
    assert store.load(p.id).name == "Set"


def test_a_damaged_registry_with_no_backup_says_so(store):
    import pytest as _pytest

    from boothsync.project import store as store_mod

    store.create("Set")
    store_mod._registry_path().write_text("{bad", encoding="utf-8")
    store_mod._registry_backup_path().unlink()
    with _pytest.raises(store_mod.RegistryUnreadableError):
        store.list()
