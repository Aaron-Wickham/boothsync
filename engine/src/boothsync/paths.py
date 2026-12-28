"""Where BoothSync keeps its own files, and the settings it is started with.

The app folder is ~/.boothsync (BOOTHSYNC_HOME to use another). A project's folder can be anywhere: the
project list there says where each one is.
"""

import os
from pathlib import Path

HOME_NAME = ".boothsync"


def env(name: str, default: str | None = None) -> str | None:
    """BOOTHSYNC_<name>, else `default`. An empty value counts as set."""
    return os.environ.get("BOOTHSYNC_" + name, default)


def app_dir() -> Path:
    """Per-user app directory: BOOTHSYNC_HOME when set, else ~/.boothsync."""
    override = env("HOME")
    return Path(override).expanduser() if override else Path.home() / HOME_NAME


def gplog_lut_path() -> Path:
    return app_dir() / "luts" / "gplog_to_rec709.cube"


if __name__ == "__main__":
    # scripts/setup.sh: the folder to use
    print(app_dir())
