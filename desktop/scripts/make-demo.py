#!/usr/bin/env python3
"""The website's demo copy of a project (setup-auto-release.sh --demo): a copy the release's screenshots
and drop video are taken from, shown under a title of its own.

    make-demo.py <project folder> <release root> <title>

Writes <root>/demo (a BOOTHSYNC_HOME: projects.json and projects/set) and <root>/demo.json. The copy has
the project's data and previews of its own (an APFS clone: made at once, taking no room until one is
remade), so nothing the engine writes in it reaches the project; the music file is reached through a link named
"Mixer recording", so neither the project's real name nor its music file's name is on any screen. The
project it is made from is only read. Every path in the copy's files is rewritten together (the analysis
and the sync are stamped with the music file's path), so nothing in the copy is out of date.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path


def esc(s: str) -> str:
    """As the string is written inside a JSON file."""
    return json.dumps(s)[1:-1]


def copy_previews(src: Path, dst: Path) -> None:
    """`src` as a folder of its own at `dst`, its times kept (what was found in a preview is stamped with
    them): a clone, or a plain copy on a drive that can't clone."""
    if subprocess.run(["cp", "-c", "-p", "-R", str(src), str(dst)], capture_output=True).returncode != 0:
        shutil.rmtree(dst, ignore_errors=True)
        shutil.copytree(src, dst)


def make(src: Path, root: Path, title: str) -> dict:
    given, src = src.absolute(), src.resolve()  # project files may name either form of the folder
    project = json.loads((src / "project.json").read_text(encoding="utf-8"))
    pid = project["id"]
    demo = root / "demo"
    dst = demo / "projects" / "set"
    shutil.rmtree(demo / "projects", ignore_errors=True)
    shutil.rmtree(demo / "media", ignore_errors=True)
    dst.mkdir(parents=True)
    subprocess.run(["rsync", "-a", "--exclude", "proxies", "--exclude", "exports", f"{src}/", f"{dst}/"], check=True)
    if (src / "proxies").is_dir():
        copy_previews((src / "proxies").resolve(), dst / "proxies")

    swaps = [(str(given), str(dst))] + ([(str(src), str(dst))] if src != given else [])
    master = (project.get("master_audio") or {}).get("path")
    if master and Path(master).is_file():
        link = demo / "media" / f"Mixer recording{Path(master).suffix.lower()}"
        link.parent.mkdir(parents=True, exist_ok=True)
        os.symlink(master, link)
        swaps.insert(0, (master, str(link)))  # before the folder swap, should the music sit inside the project
    for f in dst.rglob("*.json"):
        text = f.read_text(encoding="utf-8")
        new = text
        for old, to in swaps:
            new = new.replace(esc(old), esc(to))
        if new != text:
            f.write_text(new, encoding="utf-8")

    pj = dst / "project.json"
    data = json.loads(pj.read_text(encoding="utf-8"))
    data["name"] = title
    pj.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    (demo / "projects.json").write_text(json.dumps(
        {pid: {"folder": str(dst), "name": title, "created_at": "2026-01-01T00:00:00+00:00"}}) + "\n", encoding="utf-8")
    info = {"project": pid, "name": title}
    (root / "demo.json").write_text(json.dumps(info) + "\n", encoding="utf-8")
    return info


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    out = make(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
    print(f"demo copy \"{out['name']}\" ({out['project']}) in {sys.argv[2]}/demo (the website's images)")
