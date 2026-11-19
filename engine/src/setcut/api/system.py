import subprocess

from typing import Literal

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from setcut import paths
from setcut.analysis.models import analysis_status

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
def health(request: Request) -> dict:
    return {
        "ok": True,
        "ffmpeg": _tool_version("ffmpeg"),
        "ffprobe": _tool_version("ffprobe"),
        "gplog_lut": paths.gplog_lut_path().is_file(),
        "default_project_dir": str(request.app.state.store.root),
        "analysis": analysis_status(),
    }


class PickBody(BaseModel):
    kind: Literal["files", "folder", "audio", "tracks"]


_PICK_TIMEOUT_S = 600

_SCRIPTS = {
    "files": (
        'set picked to choose file with prompt "Add camera footage" with multiple selections allowed\n'
        "set out to {}\n"
        "repeat with f in picked\n"
        "set end of out to POSIX path of f\n"
        "end repeat\n"
        "set AppleScript's text item delimiters to linefeed\n"
        "return out as text"
    ),
    "folder": 'return POSIX path of (choose folder with prompt "Add camera folder")',
    "audio": 'return POSIX path of (choose file with prompt "Choose master audio" of type {"public.audio"})',
    "tracks": (
        'set picked to choose file with prompt "Choose the tracks you played (select them all)" of type {"public.audio"} '
        "with multiple selections allowed\n"
        "set out to {}\n"
        "repeat with f in picked\n"
        "set end of out to POSIX path of f\n"
        "end repeat\n"
        "set AppleScript's text item delimiters to linefeed\n"
        "return out as text"
    ),
}


@router.post("/system/pick")
def pick(body: PickBody):
    """Native macOS file/folder picker (browsers cannot expose absolute paths). Cancel -> no paths."""
    try:
        proc = subprocess.run(
            ["osascript", "-e", _SCRIPTS[body.kind]],
            capture_output=True, text=True, timeout=_PICK_TIMEOUT_S,
        )
    except subprocess.TimeoutExpired:
        return JSONResponse({"error": "picker_timeout"}, status_code=504)
    except OSError as exc:
        return JSONResponse({"error": "picker_unavailable", "detail": str(exc)}, status_code=500)
    if proc.returncode != 0:
        if "-128" in proc.stderr:  # user cancelled (osascript exits 1 for any script error)
            return {"paths": []}
        return JSONResponse({"error": "picker_failed", "detail": proc.stderr.strip()}, status_code=500)
    paths_out = [line.rstrip("/") or "/" for line in proc.stdout.splitlines() if line.strip()]
    return {"paths": paths_out}
