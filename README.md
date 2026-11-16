# SetCut

SetCut is a local macOS app for editing multi-camera live-set recordings. You point it at a master audio recording and each camera's folder of clips; it chains split camera chapters, reads their metadata, builds lightweight proxies, and syncs every recording to the master audio so the cameras line up on a timeline. Everything runs on your machine: a Python (FastAPI) engine plus a React UI that the engine serves at http://127.0.0.1:8765.

## Requirements

- macOS on Apple Silicon
- Homebrew `ffmpeg` (provides `ffprobe` too): `brew install ffmpeg`
- [`uv`](https://docs.astral.sh/uv/): `brew install uv`
- Node.js: `brew install node`

## Setup

```sh
scripts/setup.sh
```

Checks the tools above, installs engine and UI dependencies, and creates `~/.setcut/luts`.

## Run

Double-click `SetCut.command` in Finder (it opens Terminal and starts the engine), or run:

```sh
scripts/start.sh
```

The launcher rebuilds the UI if its sources changed, starts the engine, and opens http://127.0.0.1:8765. If SetCut is already running it just opens the browser. Close the Terminal window or press Ctrl-C to stop it. Engine log: `~/.setcut/engine.log`.

Environment: `SETCUT_PORT` (default 8765), `SETCUT_HOME` (default `~/.setcut`), `SETCUT_NO_OPEN=1` (do not open the browser).

Press `?` in the app for keyboard shortcuts.

## Optional: GP-Log LUT

To preview GoPro GP-Log footage in Rec.709, place a `.cube` LUT at:

```
~/.setcut/luts/gplog_to_rec709.cube
```

## Where data lives

- App data (settings, logs, LUTs): `~/.setcut/` (override with `SETCUT_HOME`). `~/.setcut/projects.json` is the project registry: it maps each project to its folder.
- Each project gets its own folder, named after the project, inside the location you choose when creating it (for example on an external drive; default `~/.setcut/projects/`). That folder holds `project.json` (cameras, recordings, master audio, sync results and settings), `analysis/`, `proxies/` (the generated proxies) and `exports/`. Your original recordings are never modified.

## Tests

```sh
cd engine && uv run pytest -q
cd ui && npx vitest run
```

## Project layout

- `engine/` Python FastAPI engine (ingest, proxies, sync) and its tests
- `ui/` React UI (built to `ui/dist`, served by the engine)
- `scripts/` `setup.sh` and `start.sh`
- `SetCut.command` Finder launcher
- `DESIGN.md` visual design system
- `docs/superpowers/specs/` design specs
- `docs/superpowers/plans/` implementation plans

## Verified on

**Set #012** (2026-11-16, Apple M5, 24 GB): 2 × GoPro HERO13 Black, 5312×2988 HEVC 8-bit 29.97 fps, ~33 min single files; master `#012 Master.wav` 48 kHz / 24-bit, 31:36.

- Media detection: 16:9, 29.97 fps, 8-bit, Standard colour, HERO13 Black — all correct.
- Proxies: ~4.6× realtime per stream on an idle machine (2 run in parallel, ~6.7× combined); about 20 min for this set while tests were also running.
- Sync (engine, 63 check windows each): Cam 1 offset −64.680 s, drift −17.84 ppm, confidence 0.95; Cam 2 −60.720 s, +25.89 ppm, confidence 1.00. Both status "Synced".
- Independent check (20 s windows, separate correlation code, via `/audio`):

  | Camera | ~0:40 | ~15:40 | ~30:50 |
  |---|---|---|---|
  | Cam 1 | +5.8 ms (0.17 f) | +0.7 ms (0.02 f) | +0.9 ms (0.03 f) |
  | Cam 2 | −1.8 ms (0.05 f) | +2.0 ms (0.06 f) | −1.9 ms (0.06 f) |

  Every point is under one frame (33 ms at 29.97 fps).
**Set #013** (2026-11-16, Phase 1.1): 2 × GoPro HERO13 that overheated and were restarted mid-set, 4 recordings per camera with gaps, duplicate file names across the two camera folders (GX010024, GX010025). Fresh import with no manual input → all 8 recordings "Synced"; the two clips the global search had misplaced were placed by the camera clock (GX010023 at 22:17.664, a 2.4 s clip at 23:16.711), matching the hand-checked values. Import → proxies → sync → clock check ≈ 20 min.

- Not yet verified: playback follower timing with the browser window visible and in focus (measure with the Timeline on screen), and audition left/right by ear.
- Not yet verified: chaptered recordings (one recording split across several camera files). Set #012 was single files. After the chapter-timeline fix, check one real multi-chapter GoPro recording at its last chapter: the picture and an independent `/audio` check against the master.
