import subprocess
import sys
import tempfile
import threading
from pathlib import Path

import pytest

from conftest import _REAL_HOME
from home_guard import RealHomeGuard
from boothsync import paths
from boothsync.project.store import ProjectStore


def test_app_dir_is_not_the_real_home_in_tests():
    assert paths.app_dir() != _REAL_HOME
    assert Path.home() / ".boothsync" != paths.app_dir()


def test_store_built_without_boothsync_home_registers_under_the_test_home(tmp_path):
    # The leak: ProjectStore(root) always put the registry at app_dir()/projects.json.
    store = ProjectStore(tmp_path / "projects")
    store.create("Leak check")
    assert (paths.app_dir() / "projects.json").is_file()
    assert str(paths.app_dir()).startswith(str(tmp_path))


@pytest.fixture(scope="module")
def left_over():
    """A thread a test starts and leaves running, as the start-up sweep of every test app can be. It asks for the
    engine's home only here, after that test and everything it set are gone. It only asks: nothing is opened."""
    test_is_over, seen = threading.Event(), []

    def late():
        test_is_over.wait(60)
        seen.append(paths.app_dir())

    thread = threading.Thread(target=late, name="left-over-from-a-test", daemon=True)
    yield thread
    test_is_over.set()
    thread.join(60)
    assert len(seen) == 1, "the thread never ran"
    assert seen[0] != _REAL_HOME, "a thread that outlives its test sees the real ~/.boothsync"
    assert seen[0].is_relative_to(Path(tempfile.gettempdir())) and seen[0].name.startswith("boothsync-tests-home-")


def test_a_thread_that_outlives_its_test_never_sees_the_real_home(left_over):
    left_over.start()  # what it saw is checked when the module is done (left_over)


def test_the_guard_knows_what_is_inside_the_real_home(tmp_path):
    guard = RealHomeGuard(tmp_path / ".boothsync")
    for inside in (guard.home, guard.home / "projects.json", str(guard.home / "x" / ".." / "y"), bytes(guard.home / "a")):
        assert guard.holds(inside), inside
    for outside in (tmp_path, tmp_path / ".boothsync-release" / "x", guard.home / ".." / "z", 3, None):
        assert not guard.holds(outside), outside


TRIES = """
import os, shutil, subprocess, sys
from pathlib import Path
from home_guard import RealHomeGuard, RealHomeTouched

home = Path(sys.argv[1])
guard = RealHomeGuard(home)
guard.install()
f = home / "projects.json"
tries = [lambda: f.read_text(), lambda: f.write_text("x"), lambda: f.unlink(), lambda: os.replace(f, home.parent / "gone"),
         lambda: os.replace(home.parent / "other", f), lambda: list(home.iterdir()), lambda: shutil.rmtree(home),
         lambda: (home / "new").mkdir(), lambda: subprocess.run(["touch", str(f)]),
         lambda: (home / "models" / "weights").write_text("x"), lambda: (home / "models" / "weights").unlink()]
for i, attempt in enumerate(tries):
    try:
        attempt()
    except RealHomeTouched:
        continue
    raise SystemExit(f"try {i} was let through")
assert len(guard.problems) >= len(tries), guard.problems
seen = len(guard.problems)
shutil.copytree(home / "models", home.parent / "copy")  # what the slow tests do
assert (home.parent / "copy" / "weights").read_text() == "w" and len(guard.problems) == seen
"""


def test_the_guard_refuses_to_touch_the_real_home(tmp_path):
    """In a program of its own, on a stand-in for the real home: a guard can't be taken off again."""
    home = tmp_path / ".boothsync"
    (home / "models").mkdir(parents=True)
    (home / "projects.json").write_text("{}")
    (home / "models" / "weights").write_text("w")
    (tmp_path / "other").write_text("o")
    p = subprocess.run([sys.executable, "-c", TRIES, str(home)], cwd=Path(__file__).parent, capture_output=True, text=True)
    assert p.returncode == 0, p.stdout + p.stderr
    assert (home / "projects.json").read_text() == "{}" and (home / "models" / "weights").read_text() == "w"
    assert sorted(x.name for x in home.iterdir()) == ["models", "projects.json"]
