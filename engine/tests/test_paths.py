"""The app folder after the rename: ~/.boothsync, carried over once from ~/.setcut without changing it."""

import json
import os
from pathlib import Path

import pytest

from boothsync import paths


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A made-up home folder, with neither BOOTHSYNC_HOME nor SETCUT_HOME set."""
    h = tmp_path / "me"
    h.mkdir()
    monkeypatch.setenv("HOME", str(h))
    monkeypatch.delenv("BOOTHSYNC_HOME", raising=False)
    monkeypatch.delenv("SETCUT_HOME", raising=False)
    assert Path.home() == h
    return h


def _old_home(home: Path) -> Path:
    old = home / ".setcut"
    (old / "projects" / "Warehouse").mkdir(parents=True)
    (old / "projects" / "Warehouse" / "project.json").write_text("{}")
    (old / "projects.json").write_text(json.dumps({"p1": {"folder": str(old / "projects" / "Warehouse"), "name": "Warehouse"}}))
    (old / "models" / "torch").mkdir(parents=True)
    (old / "models" / "torch" / "weights.bin").write_bytes(b"w" * 64)
    (old / "music.json").write_text('{"learn": true}')
    (old / "soundcloud.json").write_text("{}")
    os.chmod(old / "soundcloud.json", 0o600)
    (old / "models" / "latest").symlink_to("torch")
    return old


def _snapshot(folder: Path) -> dict:
    return {str(p.relative_to(folder)): (p.is_symlink(), p.read_bytes() if p.is_file() and not p.is_symlink() else None)
            for p in sorted(folder.rglob("*"))}


def test_env_reads_the_new_name_then_the_old_one(monkeypatch):
    monkeypatch.delenv("BOOTHSYNC_PORT", raising=False)
    monkeypatch.delenv("SETCUT_PORT", raising=False)
    assert paths.env("PORT", "8765") == "8765"
    monkeypatch.setenv("SETCUT_PORT", "9001")
    assert paths.env("PORT") == "9001"
    monkeypatch.setenv("BOOTHSYNC_PORT", "9002")
    assert paths.env("PORT") == "9002"


def test_the_old_setcut_home_still_chooses_a_scratch_folder(tmp_path, monkeypatch):
    # a script or a habit from before the rename never lands on the real folder
    monkeypatch.delenv("BOOTHSYNC_HOME", raising=False)
    monkeypatch.setenv("SETCUT_HOME", str(tmp_path / "scratch"))
    assert paths.app_dir() == tmp_path / "scratch"


def test_a_new_mac_gets_boothsync(home):
    assert paths.app_dir() == home / ".boothsync"
    assert paths.carry_over() is False
    assert not (home / ".boothsync").exists()


def test_carry_over_copies_everything_but_the_project_folders(home):
    old = _old_home(home)
    before = _snapshot(old)
    assert paths.app_dir() == old  # until it is copied
    assert paths.carry_over() is True
    new = home / ".boothsync"
    assert paths.app_dir() == new
    assert (new / "music.json").read_text() == '{"learn": true}'
    assert (new / "models" / "torch" / "weights.bin").read_bytes() == b"w" * 64
    assert (new / "models" / "latest").is_symlink()
    assert (new / "soundcloud.json").stat().st_mode & 0o777 == 0o600
    assert not (new / "projects").exists()
    # the project list still points at the project folders where they are
    assert json.loads((new / "projects.json").read_text())["p1"]["folder"] == str(old / "projects" / "Warehouse")
    assert _snapshot(old) == before  # ~/.setcut is never changed
    assert not list(home.glob(".boothsync.copying-*"))


def test_carry_over_happens_once(home):
    _old_home(home)
    assert paths.carry_over() is True
    (home / ".boothsync" / "music.json").write_text('{"learn": false}')
    assert paths.carry_over() is False
    assert (home / ".boothsync" / "music.json").read_text() == '{"learn": false}'


def test_carry_over_is_skipped_when_a_folder_is_chosen(home, monkeypatch, tmp_path):
    _old_home(home)
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "scratch"))
    assert paths.carry_over() is False
    assert not (home / ".boothsync").exists()


def test_a_copy_that_fails_leaves_nothing_behind_and_keeps_the_old_folder(home, monkeypatch):
    old = _old_home(home)
    before = _snapshot(old)

    def broken(src, dst):
        raise OSError("disk full")

    monkeypatch.setattr(paths, "_copy", broken)
    assert paths.carry_over() is False
    assert not (home / ".boothsync").exists()
    assert not list(home.glob(".boothsync.copying-*"))
    assert paths.app_dir() == old  # the projects stay where they were rather than the app starting empty
    assert _snapshot(old) == before
