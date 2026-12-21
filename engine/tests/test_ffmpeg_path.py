"""The engine finds ffmpeg and ffprobe even when started with the bare system PATH (app opened from the Dock)."""
import os
import shutil

from boothsync.media import ffmpeg


def test_adds_the_usual_tool_folders_when_tools_are_missing(monkeypatch, tmp_path):
    tools = tmp_path / "bin"
    tools.mkdir()
    for name in ("ffmpeg", "ffprobe"):
        f = tools / name
        f.write_text("#!/bin/sh\n")
        f.chmod(0o755)
    monkeypatch.setattr(ffmpeg, "TOOL_DIRS", (str(tools),))
    monkeypatch.setenv("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
    assert shutil.which("ffprobe") is None or not shutil.which("ffprobe").startswith(str(tools))
    ffmpeg.ensure_tool_path()
    assert os.environ["PATH"].split(os.pathsep)[-1] == str(tools)
    assert shutil.which("ffprobe") == str(tools / "ffprobe")
    ffmpeg.ensure_tool_path()  # idempotent
    assert os.environ["PATH"].count(str(tools)) == 1


def test_leaves_path_alone_when_tools_are_found(monkeypatch, tmp_path):
    tools = tmp_path / "bin"
    tools.mkdir()
    for name in ("ffmpeg", "ffprobe"):
        f = tools / name
        f.write_text("#!/bin/sh\n")
        f.chmod(0o755)
    monkeypatch.setenv("PATH", str(tools))
    monkeypatch.setattr(ffmpeg, "TOOL_DIRS", ("/opt/homebrew/bin",))
    ffmpeg.ensure_tool_path()
    assert os.environ["PATH"] == str(tools)
