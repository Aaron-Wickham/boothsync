import re
import shutil
import subprocess
from pathlib import Path

from typing import Literal

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from boothsync import paths
from boothsync.analysis.models import analysis_status
from boothsync.local_guard import has_token

router = APIRouter(prefix="/api")


_versions: dict[tuple[str, str], str] = {}  # (tool, where it is) -> its version line


def _tool_version(tool: str) -> str:
    """First line of `<tool> -version`, or a short error marker if unavailable. Asked once per
    tool and place (health is polled; the answer doesn't change): a tool that is missing or fails
    is asked again next time, so installing it needs no restart."""
    where = shutil.which(tool)
    if where is None:
        return f"{tool} not found"
    hit = _versions.get((tool, where))
    if hit is not None:
        return hit
    line = _read_tool_version(tool)
    if not line.endswith(" not found"):
        if len(_versions) >= 8:  # two tools; a PATH that keeps changing must not grow it
            _versions.clear()
        _versions[(tool, where)] = line
    return line


def _read_tool_version(tool: str) -> str:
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
    """Open without the app's key (the app asks before its window has it), so it says nothing
    about this Mac's folders then: `default_project_dir` (and where the models are) is there only when no key is set (the
    browser version) or the caller carries it (the app's windows and its own process)."""
    out = {
        "ok": True,
        "ffmpeg": _tool_version("ffmpeg"),
        "ffprobe": _tool_version("ffprobe"),
        "gplog_lut": paths.gplog_lut_path().is_file(),
        "analysis": analysis_status(),
    }
    token = getattr(request.app.state, "token", None)
    if token is None or has_token(request.scope["headers"], token):
        out["default_project_dir"] = str(request.app.state.store.root)
    elif out["analysis"].get("ready"):
        out["analysis"] = {**out["analysis"], "detail": ""}  # "models in <the home folder>…"
    return out


class PickBody(BaseModel):
    kind: Literal["files", "folder", "audio", "sounds", "tracks", "history", "colour", "looks", "image", "locate"]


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
    "colour": 'return POSIX path of (choose file with prompt "Choose the color file" of type {"cube", "3dl", "csp", "clf", "look", "png"})',
    "looks": (
        'set picked to choose file with prompt "Add color files" of type {"cube", "3dl", "csp", "clf", "look", "png"} '
        "with multiple selections allowed\n"
        "set out to {}\n"
        "repeat with f in picked\n"
        "set end of out to POSIX path of f\n"
        "end repeat\n"
        "set AppleScript's text item delimiters to linefeed\n"
        "return out as text"
    ),
    "image": 'return POSIX path of (choose file with prompt "Choose the watermark" of type {"public.png", "public.jpeg"})',
    "folder": 'return POSIX path of (choose folder with prompt "Choose a folder")',
    "audio": 'return POSIX path of (choose file with prompt "Choose the music" of type {"public.audio"})',
    "sounds": (
        'set picked to choose file with prompt "Choose the room sound" of type {"public.audio"} '
        "with multiple selections allowed\n"
        "set out to {}\n"
        "repeat with f in picked\n"
        "set end of out to POSIX path of f\n"
        "end repeat\n"
        "set AppleScript's text item delimiters to linefeed\n"
        "return out as text"
    ),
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
    "history": 'return POSIX path of (choose file with prompt "Choose your DJ history" of type {"xml", "txt", "csv", "nml", "cue"})',
    # AppleScript has no dialog for files and folders at once: the browser version picks the folder, the app picks either
    "locate": 'return POSIX path of (choose folder with prompt "Choose the folder they are in now")',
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


# ------------------------------------------------------------------ Premiere Pro

PREMIERE_GLOB = "Adobe Premiere Pro*.app"


def app_dirs() -> list[Path]:
    """Where apps are installed (tests replace it with a temp folder)."""
    return [Path("/Applications"), Path.home() / "Applications"]


def _version(app: Path) -> tuple:
    """Sort key: the numbers in the name ("Adobe Premiere Pro 2026" is (2026,)), then the name itself."""
    return tuple(int(n) for n in re.findall(r"\d+", app.stem)), app.stem


def find_premiere() -> Path | None:
    """The newest Premiere Pro app bundle in an apps folder or one folder down
    (/Applications/Adobe Premiere Pro 2026/Adobe Premiere Pro 2026.app), or None."""
    found: list[Path] = []
    for root in app_dirs():
        for pattern in (PREMIERE_GLOB, f"*/{PREMIERE_GLOB}"):
            try:
                found += [p for p in root.glob(pattern) if p.is_dir()]
            except OSError:  # a folder we can't read: look in the others
                continue
    return max(found, key=_version, default=None)


@router.get("/system/premiere")
def premiere() -> dict:
    """`{installed, name}`: whether Premiere Pro is on this Mac, and the newest one's name."""
    app = find_premiere()
    return {"installed": app is not None, "name": app.stem if app else None}
