from pathlib import Path

from conftest import _REAL_HOME
from boothsync import paths
from boothsync.project.store import ProjectStore


def test_app_dir_is_not_the_real_home_in_tests():
    assert paths.app_dir() != _REAL_HOME
    assert Path.home() / ".setcut" != paths.app_dir()
    assert Path.home() / ".boothsync" != paths.app_dir()


def test_store_built_without_boothsync_home_registers_under_the_test_home(tmp_path):
    # The leak: ProjectStore(root) always put the registry at app_dir()/projects.json.
    store = ProjectStore(tmp_path / "projects")
    store.create("Leak check")
    assert (paths.app_dir() / "projects.json").is_file()
    assert str(paths.app_dir()).startswith(str(tmp_path))
