<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/lockup-horizontal-white.svg">
    <img src="docs/brand/lockup-horizontal-black.svg" alt="BoothSync" width="300">
  </picture>
</p>

<p align="center"><b>Multicam DJ sets, cut on every drop.</b></p>

<p align="center">
  <a href="https://github.com/Aaron-Wickham/boothsync-releases/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/Aaron-Wickham/boothsync-releases?label=download&color=F2F2F0&labelColor=070708"></a>
  <img alt="macOS 13+ on Apple silicon" src="https://img.shields.io/badge/macOS-13%2B%20%C2%B7%20Apple%20silicon-070708">
</p>

BoothSync is a Mac app for one job: editing a DJ set filmed on several cameras. Point it at the mixer recording and every camera's files. It syncs each camera to the mixer, finds the drops in the music, and builds the multicam edit, cut on the beat with zooms into every drop, plus vertical clips for socials. It saves the finished video, or a project for Premiere Pro, Resolve or Final Cut. It all runs on your Mac, and your footage and music never leave it ([what goes online](docs/USER-GUIDE.md#what-goes-online)).

<p align="center"><img src="site/shots/cameras.jpg" alt="BoothSync on a real set: three cameras side by side on the same moment, the song map with every drop, and the cut on one timeline with a row for each camera." width="880"></p>

**Website:** https://aaron-wickham.github.io/boothsync-releases/

## Built for multicam DJ sets

General video editors treat a DJ set like any long recording. BoothSync is built around what makes a set a set:

- **The mixer is the clock.** Every camera is synced to the mixer recording, drift included, even GoPros that overheated, restarted or split their files. On the test sets every check point landed within one frame.
- **The drops are the moments.** The music is analyzed (beats, bars, songs, stems) and the drops are found where the bass and kick come back. You hear each one and keep it or not.
- **Cuts land on the beat.** The edit cuts on beats and kicks, never on a beat it isn't sure of. The first cut makes itself; pick a Look (Smooth, Club, Hype or DJ focus) to change how it feels. Zooms build into each drop and release on it.
- **The finish is a video, ready to upload.** Pick a preset for YouTube, Shorts, Instagram, TikTok, Facebook, X or Vimeo, add your watermark, and save the whole set wide, vertical or square. To keep editing, export one Premiere Pro project: the multicam cut, the mixer audio with the room's crowd under it, matched color, songs and drops as markers, YouTube chapters, and 9:16 clips framed on the DJ.

## Download

**[Download the latest BoothSync](https://aaron-wickham.github.io/boothsync-releases/)** (a `.dmg`, about 120 MB, which downloads its engine the first time it opens, about 335 MB; [every release](https://github.com/Aaron-Wickham/boothsync-releases/releases)). Drag BoothSync to Applications and open it. The first time you open each version, macOS says it can't check the app (it isn't signed with Apple yet): System Settings › Privacy & Security › Open Anyway. BoothSync tells you when a newer version is out. The first analysis downloads the stem model (84 MB) once, so it needs the internet that one time.

Needs a Mac with Apple silicon (M1 or newer) on macOS 13 or later, with about 2 GB free for the app and its downloads. Premiere Pro, Resolve and Final Cut are optional.

## How it works

A project walks through eight steps, each a tab in the app:

| Step | What happens |
|---|---|
| **Import** | Pick the set folder: the mixer recording (**Music**) and each camera's files. Split camera chapters are chained, media is read (size, frame rate, color profile) and light proxies are made for playback; most footage plays from its own files until they are ready. A separate recorder in the room (WAV, FLAC, AIFF, MP3 or M4A, 32-bit float and multi-channel too) goes in as **Room sound**; split parts are joined. A 360 camera (an Insta360's `.insv` files or a 360 MP4) gives up to eight angles that cut like cameras; this is new and not checked on real footage yet. |
| **Sync** | Every recording is lined up with the master audio, drift included, and checked against the camera clocks. Each one reads "In time" or asks for a look. |
| **Drops** | The music is analyzed (beats, bars, songs, stems) and the drops are found. You hear each one and answer yes or no; suggestions for drops it may have missed come after. |
| **Cuts** | The edit is generated: cuts on beats and kicks, never on a beat it isn't sure of. Pick a Look, or set the energy, shot plan and camera mix yourself. Lock, move, split or re-pick any cut by hand. Where a camera runs out of picture another takes over; where none has picture a frame holds, never black. |
| **Motion** | Zooms that build into each drop and release on it. Eight presets from Still to Strobe, and every number to change by hand, for the whole set or one song, section, cut or camera. |
| **Color** | **Auto grade** makes one camera look good and matches the others to it. By hand: exposure, contrast, white balance, color wheels, curves, one color at a time, areas of the picture and detail, for the whole set, a camera, a section or a cut, with scopes beside the picture. Looks to start from, or your own LUTs and presets. |
| **Clips** | Vertical clips for socials (9:16, 4:5 or 1:1), one made for every drop, best first, framed to follow the DJ. Save one here, or all of them on Export. |
| **Export** | Pick the full video, the clips, or both, and save them together. The full video has a preset for each platform or every setting by hand (H.264, HEVC or ProRes, up to 8K where the Mac can), a watermark, and the full set in 9:16, 4:5 or 1:1. A queue saves several videos one after another. WAV, M4A and MP3 save the sound alone. For an editor: one Premiere Pro project (FCP7 XML): the multicam cut, the master audio with an optional crowd mix from a room recorder or a camera's mic, color matched between cameras, songs and drops as markers, plus YouTube chapters. **Open in Premiere** hands it straight over. **Resolve / Final Cut** writes an FCPXML. |

A night with several sets, recorded in one go, starts with **New event**. It is imported and synced once, then split into a project for each set on its own **Sets** step: sets can share the minutes they mix in, and each gets the cameras that filmed it. Once one set is done, its color, cut style, motion, sound, export and camera settings go on the others in one press; cuts they already have stay.

Under the hood: a Python engine (FastAPI) does the media work, analysis, edit and export; a React UI shows it; an Electron shell makes it a Mac app that starts and stops its own engine. The app gives its engine a new key at every launch, so a website open in your browser can't talk to it.

An AI app on the same Mac (Claude, ChatGPT's Mac app, Cursor, Gemini CLI) can work in BoothSync through MCP, once **Settings › Connect an AI** is turned on. It has a key of its own that opens `/mcp` and nothing else (`engine/src/boothsync/ai/`). How to connect: [the user guide](docs/USER-GUIDE.md#connect-an-ai).

```
BoothSync.app (Electron, desktop/)
 ├─ window: the React UI (ui/, built to ui/dist)
 └─ engine: Python + FastAPI (engine/), on 127.0.0.1
      ingest · proxies · sync · music analysis (beat_this, Demucs) · edit · Premiere export
      data in ~/.boothsync; each project in its own folder
```

## Develop

### Requirements

- macOS on Apple silicon
- Homebrew `ffmpeg` (with `ffprobe`): `brew install ffmpeg`
- [`uv`](https://docs.astral.sh/uv/): `brew install uv`
- Node.js: `brew install node`

### Set up and run

```sh
scripts/setup.sh     # checks the tools, installs engine and UI dependencies, downloads the analysis models (~170 MB)
scripts/start.sh     # rebuilds the UI if needed, starts the engine, opens http://127.0.0.1:8765
```

Double-clicking `BoothSync.command` in Finder does the same as `start.sh`. Engine log: `~/.boothsync/engine.log`. Press `?` in the app for keyboard shortcuts.

The Mac app: `cd desktop && npm install && npm run install-local` puts **BoothSync.app** in `~/Applications`, running this folder's engine. See [desktop/README.md](desktop/README.md) for the app, the installer and releases.

### Tests

```sh
cd engine && uv run pytest -q       # engine
cd ui && npx vitest run             # UI (and npx tsc --noEmit for types)
cd desktop && npm test              # desktop shell
```

Test against copies, never your real projects: set `BOOTHSYNC_HOME` to a scratch folder and `BOOTHSYNC_PORT` to a port other than 8765.

### Environment

| Variable | Default | What |
|---|---|---|
| `BOOTHSYNC_HOME` | `~/.boothsync` | App data: settings, the project registry, models, logs, LUTs |
| `BOOTHSYNC_PORT` | `8765` | The engine's port |
| `BOOTHSYNC_NO_OPEN` | | `1`: `start.sh` doesn't open the browser |
| `BOOTHSYNC_UI_DIST` | `ui/dist` | The built UI the engine serves |
| `BOOTHSYNC_AUTO_GRADE` | `1` | `0` takes Auto grade out of the Color step |
| `BOOTHSYNC_ENGINE` | `127.0.0.1:8765` | The engine the UI's dev server (Vite) talks to |

### Where data lives

- **App data** (`~/.boothsync/`): `projects.json` (the registry: each project's folder), the analysis models, logs and LUTs.
- **Each project** has its own folder, named after it, wherever you chose (an external drive is fine; default `~/.boothsync/projects/`): `project.json` (cameras, recordings, sync, settings), `analysis/`, `proxies/`, the edit, and `exports/`. Your original recordings are never changed.
- **Log, HDR and wide-color footage** (GP-Log, D-Log M, S-Log3, Apple Log, HLG and others): the engine makes its own conversion to normal color, as `.cube` files under `~/.boothsync/luts/`. To use the camera maker's file instead, choose it in a camera's Details on Import (`.cube`, `.3dl`, `.csp`, `.clf`, `.look` or a Hald picture).

## Releases

`main` is released by itself, at most once a day: a Mac set up with `npm run setup-auto-release` runs the engine, UI and desktop tests on a clean copy of `main`, builds the installer, numbered `1.0.<merges to main since 1.0>`, starts its frozen engine once to check it, and publishes it to [boothsync-releases](https://github.com/Aaron-Wickham/boothsync-releases/releases), where the app's update check looks. Merges within a day of the last release go out together (the app isn't signed yet, so every update asks its users to allow it once). That Mac's own BoothSync runs from a clean copy of `main` and updates itself once it's closed. Details: [desktop/README.md](desktop/README.md#main-released-once-a-day-the-auto-release).

## Project layout

| Path | What |
|---|---|
| `engine/` | Python engine (FastAPI) and its tests; package `boothsync` |
| `ui/` | React UI (Vite, TypeScript), built to `ui/dist` and served by the engine |
| `desktop/` | Electron app, installer build and the auto-release ([README](desktop/README.md)) |
| `site/` | The public download page (https://aaron-wickham.github.io/boothsync-releases/), published by each release |
| `scripts/` | `setup.sh`, `start.sh` |
| `docs/` | User guide, current state, brand kit, verification log, design specs and plans ([index](docs/README.md)) |
| `CHANGELOG.md` | What changed in each version since 1.0.0 |
| `DESIGN.md` | The design system: tokens, components, copy rules |
| `BoothSync.command` | Finder launcher for `start.sh` |

## Docs

- [docs/USER-GUIDE.md](docs/USER-GUIDE.md): how to use the app, step by step
- [CHANGELOG.md](CHANGELOG.md): what changed in each version
- [CONTRIBUTING.md](CONTRIBUTING.md): reporting a problem, suggesting a change
- [SECURITY.md](SECURITY.md): reporting a security problem privately
- [docs/STATE.md](docs/STATE.md): where the project stands and what is still open
- [DESIGN.md](DESIGN.md): how BoothSync looks, moves and talks
- [docs/brand/USAGE.md](docs/brand/USAGE.md): the logo, its files and rules
- [desktop/README.md](desktop/README.md): the Mac app, installer, updates and releases
- [docs/verification.md](docs/verification.md): what was measured on real sets
- [docs/README.md](docs/README.md): everything in `docs/`, including the design specs and build plans

## License

BoothSync is free to download and use. The code is public so you can read it, but it is not open source: all rights are reserved ([LICENSE](LICENSE)). The software and models it includes keep their own licenses, listed in the app under About › Licenses and on the [licenses page](site/licences.html).
