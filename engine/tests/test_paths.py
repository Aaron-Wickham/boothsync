"""The app folder and the settings read from the environment."""

from pathlib import Path

from boothsync import paths


def test_a_setting_is_read_under_its_own_name(monkeypatch):
    monkeypatch.delenv("BOOTHSYNC_PORT", raising=False)
    assert paths.env("PORT", "8765") == "8765"
    monkeypatch.setenv("BOOTHSYNC_PORT", "9002")
    assert paths.env("PORT", "8765") == "9002"
    monkeypatch.setenv("BOOTHSYNC_PORT", "")
    assert paths.env("PORT", "8765") == ""


def test_the_app_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("BOOTHSYNC_HOME", raising=False)
    assert paths.app_dir() == Path.home() / ".boothsync"
    monkeypatch.setenv("BOOTHSYNC_HOME", "~/scratch")
    assert paths.app_dir() == tmp_path / "scratch"
