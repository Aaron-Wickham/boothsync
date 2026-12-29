"""Keeps a test run away from the user's real app folder (~/.boothsync), which lists their real projects.

Two parts, both used by conftest: the whole run has a scratch BOOTHSYNC_HOME, and RealHomeGuard refuses, before
it happens, anything this process still tries to do inside the real folder, on any thread. It watches what the
tests do and never looks at the folder itself, so the user working in the app during a run can't fail it.
"""
from __future__ import annotations

import os
import sys
import threading
from pathlib import Path

# the audit events that name a file or folder, and how many of their first arguments are paths
_PATH_EVENTS = {
    "open": 1, "os.listdir": 1, "os.scandir": 1, "os.remove": 1, "os.rmdir": 1, "os.mkdir": 1, "os.truncate": 1,
    "os.chmod": 1, "os.chflags": 1, "os.utime": 1, "os.setxattr": 1, "os.removexattr": 1, "os.rename": 2, "os.link": 2,
    "os.symlink": 2, "sqlite3.connect": 1,
}
_READS = {"os.listdir", "os.scandir"}
_WRITE_FLAGS = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND


class RealHomeTouched(RuntimeError):
    """Not an OSError: the engine handles those, and this must not pass for a missing file."""


class RealHomeGuard:
    """Refuses, and remembers in `problems`, every use of `home`. Only `home`/models (the downloaded model weights
    the slow tests copy) may be read."""

    def __init__(self, home: Path):
        self.home = Path(home)
        self.problems: list[str] = []
        self._roots = tuple({str(self.home), str(self.home.resolve())})

    def install(self) -> None:
        sys.addaudithook(self.hook)  # for good: Python has no way to take one back

    def holds(self, path) -> bool:
        return any(self._inside(path, root) for root in self._roots)

    @staticmethod
    def _inside(path, root: str) -> bool:
        if not isinstance(path, (str, bytes, os.PathLike)):
            return False  # an open file's number
        p = os.path.abspath(os.fsdecode(path))
        return p == root or p.startswith(root + os.sep)

    def _may_read(self, event: str, args: tuple) -> bool:
        if not any(self._inside(args[0], os.path.join(root, "models")) for root in self._roots):
            return False
        if event == "open":
            mode, flags = args[1], args[2]
            return not (set(mode or "") & set("wax+")) and not (flags or 0) & _WRITE_FLAGS
        return event in _READS

    def hook(self, event: str, args: tuple) -> None:
        if event == "subprocess.Popen":
            cmd = args[1]
            words = [cmd] if isinstance(cmd, (str, bytes, os.PathLike)) else list(cmd)
            used = [os.fsdecode(w) for w in words if isinstance(w, (str, bytes, os.PathLike))]
            if any(root + os.sep in w or w.endswith(root) for w in used for root in self._roots):
                self._refuse(event, " ".join(used))
            return
        n = _PATH_EVENTS.get(event)
        if n is None:
            return
        touched = [a for a in args[:n] if self.holds(a)]
        if touched and not self._may_read(event, args):
            self._refuse(event, os.fsdecode(touched[0]))

    def _refuse(self, event: str, what: str) -> None:
        self.report(f"{event} {what}")
        raise RealHomeTouched(f"a test reached the real app folder: {event} {what}")

    def report(self, what: str) -> None:
        self.problems.append(f"{what} (thread {threading.current_thread().name}, "
                             f"during {os.environ.get('PYTEST_CURRENT_TEST', 'no test')})")
