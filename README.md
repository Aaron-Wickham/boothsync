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

- App data (settings, logs, LUTs): `~/.setcut/` (override with `SETCUT_HOME`).
- Each project is a folder you choose when creating it (for example on an external drive). Its database and generated proxies live inside that project folder; your original recordings are never modified.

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

To be filled in after the real-set check.
