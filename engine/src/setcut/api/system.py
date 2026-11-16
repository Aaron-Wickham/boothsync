import subprocess

from fastapi import APIRouter

from setcut import paths

router = APIRouter(prefix="/api")


def _tool_version(tool: str) -> str:
    """First line of `<tool> -version`, or a short error marker if unavailable."""
    try:
        out = subprocess.run(
            [tool, "-version"], capture_output=True, text=True, timeout=10, check=True
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return f"{tool} not found"
    lines = out.splitlines()
    return lines[0] if lines else f"{tool} not found"


@router.get("/health")
def health() -> dict:
    return {
        "ok": True,
        "ffmpeg": _tool_version("ffmpeg"),
        "ffprobe": _tool_version("ffprobe"),
        "gplog_lut": paths.gplog_lut_path().is_file(),
    }
