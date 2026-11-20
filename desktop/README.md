# MultiCut desktop app (Electron)

The same screens as the browser version (`ui/dist`), in a Mac app that starts and stops its own engine.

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

## Updates

On launch, and from Help › Check for Updates…, the app reads a small public feed and, when a newer
version is out, offers to open its download page (`src/updates.js`). It never installs anything itself:
the user drags the new copy to Applications (true in-place updates need a signed app; see Signing).

To release a version:

```bash
npm version minor --no-git-tag-version    # 0.1.0 → 0.2.0 (package.json "version")
npm run dist                               # dist/MultiCut-0.2.0-arm64.dmg
npm run feed -- https://your-site/downloads/ "What's new, in a line"   # dist/latest.json
```

Upload the `.dmg` and `latest.json` there. Set package.json `"updateFeed"` to that `latest.json`'s address
once (copies built before it was set never check). The repo is private, so its GitHub Releases can't be
the feed for other people.

## Download page

`site/` (at the top of the repo) is the public download page: `index.html`, `site.css`, `site.js`,
`licences.html`, the icon, a screenshot of the Drops step and Inter's files. Nothing comes from anywhere
else (no fonts, scripts or trackers from other sites). It reads `latest.json` from beside itself, the same
file the app's update check reads: the button's link, the version, the size (`size`, in bytes, which
`npm run feed` adds from the .dmg; the app ignores it) and the release notes. Without a `latest.json` the
button reads "Coming soon". To publish: put `site/`, the `.dmg` and `dist/latest.json` on one public host
(any static host), and point `"updateFeed"` at that `latest.json`. It isn't hosted anywhere yet.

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
