---
name: see-the-app
description: Start a scratch BoothSync engine on a copy of a real project and screenshot every screen at 1440×900 and 1100×700. Use before and after any UI change, when asked to "look at the app", "take screenshots", "check the screens", or to try a change on real footage without touching the real project.
---

# See the app

Everything here works on a copy. The real project and `~/.boothsync` are only read.

## 1. Start a scratch engine

```sh
.claude/skills/see-the-app/scratch.sh start "<project folder>"        # port 8766
.claude/skills/see-the-app/scratch.sh start "<project folder>" 8767   # a second one
```

- It clones the project into `.scratch/<port>/project` (`cp -c -R`, almost no space), points the copy's proxy paths at the copy, registers it in its own `BOOTHSYNC_HOME` (`.scratch/<port>/home`), builds `ui/dist` when a source file is newer, and starts the engine.
- It prints `url=`, `project=` (the id) and `copy=`. The engine's log is `.scratch/<port>/engine.log`.
- `scratch.sh stop [port]` stops it. `scratch.sh reset "<project folder>" [port]` throws the copy away and starts from a new one: do this before a "before" set of pictures, so before and after start from the same project.
- #014 is at `~/Documents/BACKDRP.FM/Content/Active Edits/#014 (Browny)/BoothSync/#014 (Browny)`. `~/.boothsync/projects.json` says where the finished #013 is (copy it for `boothsync.score`).
- The engine serves the built UI, so run `scratch.sh start` again after a UI change (it rebuilds). For hot reload instead: `cd ui && BOOTHSYNC_ENGINE=127.0.0.1:8766 npm run dev`, then use `--url http://127.0.0.1:5173`. Vite must stay on 5173.

## 2. Take the pictures

```sh
cd .claude/skills/see-the-app && npm install      # once
node shots.mjs --project <id> --name before
# ...change something, scratch.sh start again...
node shots.mjs --project <id> --name after --compare before
```

- Pictures go to `.scratch/shots/<name>/<screen>-<width>x<height>.png`: home, settings, import, sync, drops, cuts, motion, color, export, clips, and clip-open when the project has a clip.
- `--only cuts,clips` for some screens, `--sizes 1440x900` for one size, `--tours first` to see the first-visit tour cards (the default marks them seen).
- It also lists what is worth a look: console errors, a video that never showed a frame, and labels wider than their box. `problems.txt` in the folder keeps the list. It does not catch text clipped by a parent, so still look at the pictures.
- It ends with every side panel at 240px, all folds open, and lists any text past the edge (`--narrow off` skips it, `--narrow log` lists the rows).
- It drives the Google Chrome on this Mac: Playwright's own Chromium can't play the H.264 proxies.

## 3. Look at them

Read the PNGs (both sizes) before saying a change works. Check long names: rename the copy's project and a camera to something very long, and look again.

## Rules

- Never port 8765 and never the real `BOOTHSYNC_HOME`: `scratch.sh` refuses 8765.
- A state the screens need (an edit, a clip) is made on the copy, through the app or its API on the scratch port.
- `.scratch/` is ignored by git. Delete it when done: the copies are clones, but exports and renders in them are real files.
