<img src="../docs/brand/app-icon.svg" alt="" width="64" align="right">

# MultiCut desktop app (Electron)

MultiCut, the Mac app for editing multicam DJ sets: the same screens as the browser version (`ui/dist`), in a Mac app that starts and stops its own engine.

```
MultiCut.app
├─ Electron main (desktop/src/main.js)   window, menu, native pickers, notifications
│   └─ engine manager (engine.js)         free port → engine → /api/health → window; stopped on quit
├─ preload (preload.js)                   window.multicut: pick, pathForFile, notify, version (nothing else)
├─ About MultiCut (about.js, about/)      its own small window: version, engine, projects folder, licences
└─ engine (Python, FastAPI)               analysis, edit, export; serves ui/dist; data in ~/.setcut
```

## For now: this Mac

```bash
cd desktop
npm install
npm run install-local   # builds ui/, packs MultiCut.app, puts it in ~/Applications
```

`npm start` runs it straight from source (dev tools in the View menu).

Once `npm run setup-auto-release` has run (below), this Mac's MultiCut runs from its own clean copy of
main (`~/.multicut/app`) instead, and keeps itself up to date: no `install-local` needed after a merge.

The packed app runs the engine from this MultiCut folder (`build/engine.json`, mode `repo`): it needs the
folder's `engine/.venv` (scripts/setup.sh) and picks up engine changes on its next launch; UI changes need
`npm run install-local` again (or just a rebuilt `ui/dist`). If MultiCut is already running from
`MultiCut.command`, the app uses that engine instead of starting a second one on the same projects.
Logs: Help › Show MultiCut's logs (`~/Library/Logs/MultiCut/engine.log`).

## The menu bar

MultiCut · File · Edit · View · Go · Playback · Timeline · Window · Help (`src/menu.js`). Every item is an
action the screens already have: the menu sends its id to the page (`ui/src/lib/appMenu.ts`,
`useAppMenu.ts`), which presses the same key the screens answer, or calls the screen's own handler (Undo
and Redo, Show Suggested Drops, Show Beat Warnings) or does it in place (open a project, a step, add track
files, copy the YouTube chapters, a step's tour). Keys the page answers (Space, Y, D, ⌥1 …) are shown in
the menus but not taken from the page, so typing in a field still types; ⌘ shortcuts the page doesn't use
(⌘N, ⌘O, ⌘E, ⌘,, ⇧⌘C, ⇧⌘W) and ⌘Z / ⇧⌘Z are the menu's. The page reports what is open and selected, so
items grey out when they don't apply and Undo reads "Undo Move Drop 2". **Settings… (⌘,)** opens
`/settings` in its own window: new-project defaults (Energy, Shot plan, Motion), SoundCloud, the projects
folder, the engine. The window's title bar is MultiCut's own top bar (`titleBarStyle: hiddenInset`;
`html.is-app` styles make room for the window buttons and let the bar drag the window).

The app uses the engine's usual port (8765) when it is free, so the page keeps what it remembers (tours
seen, tabs, view choices) from launch to launch; a random port only when something else has 8765.

## Sharing: the installer

```bash
cd desktop
npm run dist            # → dist/MultiCut-<version>-arm64.dmg
```

The .dmg's MultiCut.app needs nothing installed on the Mac (no Homebrew, Python or MultiCut folder):

- **Engine**: frozen with its Python and libraries by PyInstaller (`engine/packaging/`,
  `scripts/build-engine.sh`) into `resources/engine/multicut-engine`, run in `engine.json` mode `bundled`.
- **ffmpeg / ffprobe**: built from FFmpeg's signed release by `scripts/build-ffmpeg.sh` into
  `resources/bin`, first on the engine's PATH. LGPL only (FFmpeg's own codecs, VideoToolbox, lut3d), linked
  to macOS system libraries only, so it's free to share (`FFMPEG-LICENSE.txt` ships beside it).
- **UI**: `ui/dist` as `resources/ui`.
- **Models** (beat tracker, Demucs, ~160 MB): fetched by `scripts/build-models.sh` into `resources/models`;
  the first analysis copies them into `~/.setcut/models`, so it needs no internet (the beat tracker's own
  server is slow: ~15 min).

Apple silicon, macOS 13 or later. About 800 MB installed, mostly PyTorch.

**Art.** The app icon (`build/icon.icns`, from `docs/brand/app-icon.svg` and `app-icon-small.svg`) and the
installer window's background (`build/background.tiff`, from `build/dmg-background.html`) are drawn by
`npm run art` (Electron renders them at every size, sharp at 2x); run it after changing either source.

**Signing.** Until there is an Apple Developer ID the app is signed ad hoc, so a downloaded copy opens
with "Apple could not verify MultiCut": the first time, System Settings › Privacy & Security › Open
Anyway. With a Developer ID ($99/yr): set `mac.identity` in `electron-builder.bundled.js`,
`hardenedRuntime: true` with entitlements for the frozen Python (allow-jit,
allow-unsigned-executable-memory, disable-library-validation), and notarize (`mac.notarize` with an
App Store Connect API key). Then it opens like any other app.

## Only MultiCut talks to its engine

Each launch the app makes a random key, starts the engine with it (`SETCUT_TOKEN`) and gives it to its own
windows as a cookie (`src/main.js`, `engine/src/setcut/local_guard.py`). The engine answers nothing without
it but `/api/health`, so no other program or website on the Mac can drive or read it. The browser version
(`MultiCut.command`) runs without a key, as before.

## Every merge to main: the auto-release

`npm run setup-auto-release`, once per Mac, sets up `scripts/auto-release.sh` as a launchd agent
(`app.multicut.auto-release`) that runs every 15 minutes and at login. When main has moved:

1. **The installer**: a clean copy of main (`~/.multicut/build`) builds the `.dmg`, numbered
   `0.1.<commits on main>`, and publishes it with `latest.json` as a release of the public repo
   [Aaron-Wickham/multicut-releases](https://github.com/Aaron-Wickham/multicut-releases) (installers
   only; the source stays private). Every shared copy's update check reads
   `releases/latest/download/latest.json` there (package.json `"updateFeed"`).
2. **This Mac's MultiCut**: `~/Applications/MultiCut.app` runs from `~/.multicut/app`, which moves to the
   new main and is rebuilt only while MultiCut is closed (within 15 minutes of quitting it). It never
   runs from the folder code is written in, so it never runs unmerged work, and it doesn't show the
   download prompt (it updates itself).

**One set of notes, everywhere**: one item per pull request merged since the last release
(`scripts/release-notes.js`): its description's `Release note:` lines, written for the people using MultiCut,
else its title. `Release note: none` leaves out a change nobody using the app would notice (docs, tooling). The same notes go on the release in multicut-releases, in
`latest.json` (the update prompt), on a matching release in this repo (same version, tagged on the commit
it was built from, linking the download) and into the build as `src/whatsnew.json`, the app's Help › What's
New. The committed `whatsnew.json` is only what a copy run from source shows.

A release takes about 2 minutes when the engine hasn't changed (the frozen engine and the models are
reused, keyed by the engine's committed code and lock file), about 3 when it has, plus the ~520 MB upload.
A notification says when a version is out or a build failed; details in `~/.multicut/auto-release.log`.
A failed build isn't retried until main moves again; `npm run auto-release -- --force` builds now. The
Mac has to be on (asleep is fine: it catches up when it wakes). Turn it off with
`launchctl bootout gui/$(id -u)/app.multicut.auto-release`.

## Updates

On launch, and from Help › Check for Updates…, the app reads a small public feed and, when a newer
version is out, offers to open its download page (`src/updates.js`). It never installs anything itself:
the user drags the new copy to Applications (true in-place updates need a signed app; see Signing).

Releases are made by the auto-release (above). By hand, the same steps:

```bash
MULTICUT_VERSION=0.1.60 npm run dist       # dist/MultiCut-0.1.60-arm64.dmg
MULTICUT_VERSION=0.1.60 npm run feed -- https://github.com/Aaron-Wickham/multicut-releases/releases/download/v0.1.60/ "What's new"
gh release create v0.1.60 --repo Aaron-Wickham/multicut-releases dist/MultiCut-0.1.60-arm64.dmg dist/latest.json
```

Copies built before `"updateFeed"` was set (0.1.0) never check.

## The website

`site/` is MultiCut's public website, **https://aaron-wickham.github.io/multicut-releases/**: what MultiCut
does for multicam DJ sets, how, the seven steps, and the download. `index.html`, `site.css`, `site.js`,
`licences.html`, the icon and Inter's files; nothing loads from anywhere else (no fonts, scripts or
trackers from other sites, and a strict content security policy).

- **Download, version, notes**: from `latest.json` beside the page, the same file the app's update check
  reads (the link, the version, the size and the notes as a list, `items`).
- **Product images** (`shots/*.jpg`), **the drop video** (`shots/drop.mp4`, 12 s of the app playing
  through a drop in Program view, with that stretch of the mixer recording as its sound) and **the set
  strip** (`shots/set.json`, one real set's songs, drops, cuts and analysis time): taken from the real app
  by `scripts/capture-site.js`, which opens each step on a project and saves 2× images, then records the
  video by piping painted frames to ffmpeg. The copies in `site/shots` are the last ones committed; the live site gets fresh ones every
  release.
- **Publishing**: each auto-release copies main's `site/` and its `latest.json` into the releases repo's
  `docs/` (GitHub Pages), then retakes the images there from that release's app on the demo copy:
  `npm run setup-auto-release -- --demo "#013 (Jaycon)"` copies that project to `~/.multicut/demo`
  (its proxies linked, read-only; `~/.setcut` is never touched) and run it again to refresh the copy.
  On the copy only, drops still to check are confirmed and a stale edit is made again before the shots.

By hand, against any engine serving a copy of a project:

```bash
npx electron scripts/capture-site.js http://127.0.0.1:8799 <project id> ../site/shots
```

## About MultiCut

MultiCut › About MultiCut opens a small window of the app's own (`src/about.js`, the page in
`src/about/`): the version, Check for Updates…, whether the engine is running (Apple GPU or CPU, from
`/api/health`), the projects folder, What's New, Licences (`src/about/licences.html`) and Show Logs. A
local page with no Node in it; its preload reaches only those. Esc closes it.

## Later: selling

1. **Signed updates**: with a Developer ID, electron-updater (a `zip` target and the same feed host) can
   replace the app in place instead of opening the download page.
2. **Licensing**: Demucs (MIT), PyTorch (BSD), librosa (ISC), beat tracker weights (check before
   selling); Apple Vision is the OS's.
3. **Mac only for now**: the DJ-in-frame check uses Apple Vision and separation is tuned for Apple
   Silicon; Windows would need replacements for both.
4. **Selling**: a licence check (e.g. a signed key verified offline, or a store like Paddle/Lemon Squeezy)
   belongs in the main process, before the engine starts.
