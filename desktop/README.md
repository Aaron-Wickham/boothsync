# MultiCut desktop app (Electron)

The same screens as the browser version (`ui/dist`), in a Mac app that starts and stops its own engine.

```
MultiCut.app
├─ Electron main (desktop/src/main.js)   window, menu, native pickers, notifications
│   └─ engine manager (engine.js)         free port → engine → /api/health → window; stopped on quit
├─ preload (preload.js)                   window.multicut: pick, pathForFile, notify, version (nothing else)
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

## Later: sharing or selling

Built so these are additions, not rewrites:

1. **Bundle the engine** (`engine.json` mode `bundled`, already read by `src/config.js`): freeze the engine
   with its Python (PyInstaller, one folder, arm64) into `resources/engine/multicut-engine`, the built UI
   into `resources/ui`, plus a static ffmpeg/ffprobe on its PATH. Models (beat tracker, Demucs) download on
   first run into `~/.setcut/models`, as now. Expect ~1–2 GB (PyTorch).
2. **Sign and notarize**: an Apple Developer ID ($99/yr); in `package.json` set `mac.identity`,
   `hardenedRuntime: true`, entitlements for the Python runtime (allow-jit, allow-unsigned-executable-memory,
   disable-library-validation for its dylibs), and `afterSign` notarization (@electron/notarize). Every
   bundled binary (Python, ffmpeg, torch libs) is signed too.
3. **Installer and updates**: `mac.target` → `dmg` + `zip`; electron-updater with a release feed (GitHub
   Releases or a private bucket); the app checks on launch.
4. **Lock the engine to the app**: it already listens on 127.0.0.1 on a random port with an Origin/Host
   allowlist; add a per-launch secret the main process passes to the engine and the window (cookie), so
   no other local program can drive it.
5. **Licensing**: ffmpeg's licence depends on the build (LGPL build to ship freely); Demucs (MIT),
   PyTorch (BSD), librosa (ISC), beat tracker weights (check before selling); Apple Vision is the OS's.
6. **Mac only for now**: the DJ-in-frame check uses Apple Vision and separation is tuned for Apple
   Silicon; Windows would need replacements for both.
7. **Selling**: a licence check (e.g. a signed key verified offline, or a store like Paddle/Lemon Squeezy)
   belongs in the main process, before the engine starts.
