"""Where BoothSync keeps its own files, and the settings it is started with.

The app folder is ~/.boothsync (BOOTHSYNC_HOME to use another). Before the rename it was ~/.setcut:
`carry_over` copies that folder's settings, models and project list into ~/.boothsync once, and never
changes or removes anything in ~/.setcut. Project folders aren't copied: the project list keeps
pointing at them where they are, as it does for a project on an external drive.

Settings are read from BOOTHSYNC_<NAME>, then from the older SETCUT_<NAME>, so a script or a habit that
still sets SETCUT_HOME to a scratch folder keeps working on that folder, never on the real one.
"""

import logging
import os
import shutil
import subprocess
import sys
import uuid
from pathlib import Path

log = logging.getLogger(__name__)

HOME_NAME = ".boothsync"
OLD_HOME_NAME = ".setcut"
# What carry_over leaves behind: the project folders (they're opened where they are) and
# half-written files of the old app's.
_NOT_CARRIED = {"projects"}


def env(name: str, default: str | None = None) -> str | None:
    """BOOTHSYNC_<name>, else the older SETCUT_<name>, else `default`. An empty value counts as set."""
    for prefix in ("BOOTHSYNC_", "SETCUT_"):
        value = os.environ.get(prefix + name)
        if value is not None:
            return value
    return default


def app_dir() -> Path:
    """Per-user app directory: BOOTHSYNC_HOME (or SETCUT_HOME) when set, else ~/.boothsync.

    ~/.setcut is used only while ~/.boothsync doesn't exist, which is when carry_over couldn't copy it:
    the projects stay where people left them rather than the app starting empty."""
    override = env("HOME")
    if override:
        return Path(override).expanduser()
    new = Path.home() / HOME_NAME
    old = Path.home() / OLD_HOME_NAME
    if not new.exists() and old.is_dir():
        return old
    return new


def carry_over(old: Path | None = None, new: Path | None = None) -> bool:
    """Copy the old app folder (~/.setcut) into the new one (~/.boothsync) when only the old one exists.

    Everything but `projects/` is copied (settings, the project list, models, LUTs, the music library's
    index), into a temporary folder first and then renamed into place, so a copy cut short leaves no
    half folder. On a Mac each file is cloned (APFS: instant, no extra space). Nothing in `old` is ever
    changed. Skipped when BOOTHSYNC_HOME or SETCUT_HOME chooses the folder. True when it copied."""
    if old is None and new is None and env("HOME"):
        return False
    old = old or Path.home() / OLD_HOME_NAME
    new = new or Path.home() / HOME_NAME
    if new.exists() or not old.is_dir():
        return False
    tmp = new.with_name(f"{new.name}.copying-{uuid.uuid4().hex[:8]}")
    try:
        tmp.mkdir(parents=True)
        for entry in sorted(old.iterdir()):
            if entry.name in _NOT_CARRIED or entry.name.endswith(".tmp"):
                continue
            _copy(entry, tmp / entry.name)
        tmp.rename(new)
    except OSError as exc:
        log.warning("couldn't copy %s to %s (%s): using %s as it is", old, new, exc, old)
        shutil.rmtree(tmp, ignore_errors=True)
        return False
    log.info("copied %s to %s (project folders stay where they are)", old, new)
    return True


def _copy(src: Path, dst: Path) -> None:
    """A file or folder, links kept as links. A Mac clones it (cp -c); elsewhere, or when cloning
    isn't possible on that disk, it is copied byte for byte."""
    if sys.platform == "darwin":
        done = subprocess.run(["/bin/cp", "-cRp", str(src), str(dst)], capture_output=True)
        if done.returncode == 0:
            return
        if dst.is_dir():
            shutil.rmtree(dst, ignore_errors=True)
        else:
            dst.unlink(missing_ok=True)
    if src.is_dir() and not src.is_symlink():
        shutil.copytree(src, dst, symlinks=True)
    else:
        shutil.copy2(src, dst, follow_symlinks=False)


def gplog_lut_path() -> Path:
    return app_dir() / "luts" / "gplog_to_rec709.cube"


if __name__ == "__main__":
    # scripts/start.sh and setup.sh: copy ~/.setcut over first (once), then print the folder to use
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    carry_over()
    print(app_dir())
