import os
from pathlib import Path


def app_dir() -> Path:
    """Per-user app directory. Defaults to ~/.setcut, overridable via SETCUT_HOME."""
    override = os.environ.get("SETCUT_HOME")
    return Path(override).expanduser() if override else Path.home() / ".setcut"


def gplog_lut_path() -> Path:
    return app_dir() / "luts" / "gplog_to_rec709.cube"
