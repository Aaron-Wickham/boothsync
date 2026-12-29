"""The real engine, for the browser tests: the same app as `uvicorn boothsync.app:create_app`, on a scratch home.

    BOOTHSYNC_HOME=<scratch> BOOTHSYNC_PORT=<free port> python engine.py [set.json]

With set.json (make_set.py) the two answers that need the analysis models, where the beats are and what each part of the
mix sounds like, come from the set itself, which was made from them. Everything after those (the grid, the drops, the
songs, the cuts) is the engine's own work. Without it the engine uses the models in its home.
"""
from __future__ import annotations

import json
import os
import pwd
import shutil
import sys
import tempfile
from pathlib import Path

REAL_HOME = Path(pwd.getpwuid(os.getuid()).pw_dir) / ".boothsync"  # not from $HOME, which the tests set to the scratch one
REAL_PORT = 8765


def own_place() -> int:
    """The port to use, once it is sure that nothing here is the real app's."""
    home, port = os.environ.get("BOOTHSYNC_HOME"), int(os.environ.get("BOOTHSYNC_PORT", REAL_PORT))
    if not home or Path(home).resolve() == REAL_HOME.resolve() or REAL_HOME.resolve() in Path(home).resolve().parents:
        raise SystemExit("BOOTHSYNC_HOME must be a scratch folder")
    if port == REAL_PORT:
        raise SystemExit(f"port {REAL_PORT} is the real app's")
    return port


def know_the_set(facts: dict) -> None:
    from boothsync.analysis import pipeline, stems
    from boothsync.analysis.beats import RawBeats

    def separate(master: Path, out_dir: Path, progress) -> stems.Stems:
        out_dir.mkdir(parents=True, exist_ok=True)
        paths = {n: Path(shutil.copy(Path(facts["stems"]) / f"{n}.wav", out_dir / f"{n}.wav")) for n in stems.STEM_NAMES}
        progress(1.0, "Splitting the song")
        return stems.Stems(paths=paths)

    pipeline.DEFAULT_STEPS = pipeline.Steps(
        track_beats=lambda master, project_dir, progress: RawBeats(beats=facts["beats"], downbeats=facts["downbeats"]),
        separate=separate)


SOFTWARE_FFMPEG = """#!/bin/bash
args=()
while [ $# -gt 0 ]; do
  case "$1" in
    -hwaccel) shift ;;
    h264_videotoolbox) args+=(libx264 -preset ultrafast) ;;
    *) args+=("$1") ;;
  esac
  shift
done
exec "%s" "${args[@]}"
"""


def without_apple() -> None:
    """GitHub runs these on Linux, without Apple's video hardware: read and saved in software, as engine/tests/conftest.py does."""
    folder = Path(tempfile.mkdtemp(prefix="ffmpeg-", dir=os.environ["BOOTHSYNC_HOME"]))
    (folder / "ffmpeg").write_text(SOFTWARE_FFMPEG % shutil.which("ffmpeg"))
    (folder / "ffmpeg").chmod(0o755)
    os.environ["PATH"] = f"{folder}{os.pathsep}{os.environ['PATH']}"

    from boothsync.export import can_encode, graded_clips, recipe, render

    for mod in (can_encode, graded_clips, render):
        mod.encoder_args = lambda s, fps, software: recipe.encoder_args(s, fps, True)


def main() -> None:
    port = own_place()
    if os.environ.get("CI"):
        without_apple()
    if len(sys.argv) > 1:
        know_the_set(json.loads(Path(sys.argv[1]).read_text()))

    import uvicorn

    from boothsync.app import create_app

    uvicorn.run(create_app(), host="127.0.0.1", port=port, log_level="info", timeout_graceful_shutdown=1)


if __name__ == "__main__":  # a helper process (boothsync.aside) reads this file too, and must not start a second engine
    main()
