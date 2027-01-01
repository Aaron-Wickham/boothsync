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


def piece_of(facts: dict, project_dir: Path) -> tuple[dict, float, float] | None:
    """(what is true about the event, where the piece begins, its length) for a project made from a set of the event."""
    p = json.loads((project_dir / "project.json").read_text())
    if not p.get("from_event"):
        return None
    mine = p["from_event"]
    event = json.loads((Path(os.environ["BOOTHSYNC_HOME"]) / "projects.json").read_text())[mine["event_id"]]
    marked = next(s for s in json.loads((Path(event["folder"]) / "project.json").read_text())["event"]["sets"] if s["id"] == mine["set_id"])
    night = json.loads((Path(facts["music"]).parent / "night" / "set.json").read_text())
    return night, marked["start"] - mine["zero_s"], p["master_audio"]["duration_s"]


def know_the_set(facts: dict) -> None:
    import soundfile as sf

    from boothsync.analysis import pipeline, stems
    from boothsync.analysis.beats import RawBeats

    def separate(master: Path, out_dir: Path, progress) -> stems.Stems:
        out_dir.mkdir(parents=True, exist_ok=True)
        whole, a, seconds = piece_of(facts, project_of(out_dir)) or (facts, 0.0, None)
        paths = {}
        for n in stems.STEM_NAMES:
            x, sr = sf.read(Path(whole["stems"]) / f"{n}.wav", start=round(a * 22050), frames=-1 if seconds is None else round(seconds * 22050))
            paths[n] = out_dir / f"{n}.wav"
            sf.write(paths[n], x, sr, subtype="PCM_16")
        progress(1.0, "Splitting the song")
        return stems.Stems(paths=paths)

    def project_of(folder: Path) -> Path:
        return next(d for d in (folder, *folder.parents) if (d / "project.json").is_file())

    def track_beats(master: Path, project_dir: Path, progress) -> RawBeats:
        whole, a, seconds = piece_of(facts, project_of(project_dir)) or (facts, 0.0, None)
        inside = lambda times: [t - a for t in times if seconds is None or 0 <= t - a < seconds]  # noqa: E731
        return RawBeats(beats=inside(whole["beats"]), downbeats=inside(whole["downbeats"]))

    pipeline.DEFAULT_STEPS = pipeline.Steps(
        track_beats=track_beats,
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
