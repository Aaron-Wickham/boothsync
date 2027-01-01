<img src="../docs/brand/app-icon.svg" alt="" width="64" align="right">

# BoothSync desktop app (Electron)

BoothSync, the Mac app for editing multicam DJ sets: the same screens as the browser version (`ui/dist`), in a Mac app that starts and stops its own engine.

```
BoothSync.app
├─ Electron main (desktop/src/main.js)   window, menu, native pickers, notifications
│   └─ engine manager (engine.js)         free port → engine → /api/health → window; stopped on quit
├─ preload (preload.js)                   window.boothsync: pick, pathForFile, notify, version (nothing else)
├─ About BoothSync (about.js, about/)      its own small window: version, engine, projects folder, licences
└─ engine (Python, FastAPI)               analysis, edit, export; serves ui/dist; data in ~/.boothsync
```

## For now: this Mac

```bash
cd desktop
npm install
npm run install-local   # builds ui/, packs BoothSync.app, puts it in ~/Applications
```

`npm start` runs it straight from source (dev tools in the View menu).

To try it beside the real app, give it its own settings and port. It then never reads `~/.boothsync`, never uses the
engine on 8765, and keeps its window, logs and storage in `<that folder>/desktop`:

```sh
BOOTHSYNC_HOME=/path/to/scratch/home BOOTHSYNC_PORT=8790 npx electron .
```

A packed app does the same when it is launched from a terminal with both set (and the port isn't 8765):
`…/BoothSync.app/Contents/MacOS/BoothSync`. A scratch copy says "Scratch copy" at the top of its window and in its
title, and never checks for updates. An installed app with only `BOOTHSYNC_HOME` set is not one: it is the real
app with its data kept elsewhere.

Once `npm run setup-auto-release` has run (below), this Mac's BoothSync runs from its own clean copy of
main (`~/.boothsync-release/app`) instead, and keeps itself up to date: no `install-local` needed after a merge.

The packed app runs the engine from this BoothSync folder (`build/engine.json`, mode `repo`): it needs the
folder's `engine/.venv` (scripts/setup.sh) and picks up engine changes on its next launch; UI changes need
`npm run install-local` again (or just a rebuilt `ui/dist`). If BoothSync is already running from
`BoothSync.command`, the app uses that engine instead of starting a second one on the same projects, and
`BoothSync.command` says so when the app is open: whichever starts first writes itself in `engine.lock` in
`~/.boothsync` (`src/homelock.js`, `scripts/engine-lock.sh`).
Logs: Help › Show Logs (`~/Library/Logs/BoothSync/engine.log`).

## Starting and quitting

- **The starting window** (`src/about/starting.html`, `src/splash.js`): a small frameless
  window with the icon and "Starting BoothSync…", on screen at once, because the engine takes a few seconds
  (a minute or more the first time). It closes when the main window has something to show. With the small
  installer it also shows the engine's first download, with a bar ("Downloading BoothSync's engine: 120 of
  335 MB") and Cancel, which quits; `about/starting-preload.js` is all there is between it and main.
- **An engine that doesn't start** gets 3 minutes (a cold disk is slow the first time), then a question: Try
  Again, Show Logs, Quit, and with the small installer Download Its Engine Again (`startFailure` in
  `src/rules.js`), since a damaged pack stays damaged however often the app itself is replaced.
- **An engine that stops answering** while the app is open is noticed in about half a minute
  (`src/watchdog.js`): Wait or Restart. The question goes away by itself when it answers again.
- **The question before quitting**: quitting stops the engine and the ffmpeg it started, so ⌘Q, closing
  the window and the Dock's Quit first ask the engine `GET /api/jobs` (every project's queued and running
  jobs, and exports being written, each with its project's name and a title). When something is under way
  it asks "BoothSync is still working", one line per project ("Friday set: Music analysis, Making
  previews"), **Keep working** (Return and Esc) or **Quit anyway** (`quitQuestion` in `src/rules.js`).
  Nothing running, no engine answering, or an engine that isn't the app's (BoothSync.command's): it just
  quits.
- **Repo mode's entry point** (`engine.json` mode `repo`, this Mac's copy): the engine runs from this
  folder's `engine/.venv` Python as `engine/packaging/boothsync_engine.py --source` with `engine/src` on
  `PYTHONPATH` (`engineCommand` in `src/config.js`): the same entry point the frozen engine is built from, so
  it leaves with the app when the app is force-quit or crashes instead of keeping the port. `--source` keeps
  Python's own certificates (the frozen engine uses the Mac's keychain). Without that file (an older
  checkout) it falls back to `python -m uvicorn boothsync.app:create_app --factory`.

## The menu bar

BoothSync · File · Edit · View · Go · Playback · Timeline · Window · Help (`src/menu.js`). Every item is an
action the screens already have: the menu sends its id to the page (`ui/src/lib/appMenu.ts`,
`useAppMenu.ts`), which presses the same key the screens answer, or calls the screen's own handler (Undo
and Redo, Show Suggested Drops, Show Beat Warnings) or does it in place (open a project, a step, add track
files, copy the YouTube chapters, a step's tour). Open Recent, Show Project in Finder and
Show Exports in Finder are in File too. Open Recent shows the last launch's list while the engine starts
(`src/recents.js`, `recent-projects.json` in the app's own folder), then the engine's own. **File › Open Project… (⌘O)** is the app's own
(`src/openproject.js`): Finder's folder picker, then the engine's `POST /api/projects/open`, then the
window goes to that project (a project already in BoothSync is simply opened; a folder that isn't one says
why); **All Projects** goes back to the projects home. Keys the page answers (Space, Y, D, ⌥1 …) are shown in
the menus but not taken from the page, so typing in a field still types; ⌘ shortcuts the page doesn't use
(⌘N, ⌘O, ⌘E, ⌘,, ⇧⌘C, ⇧⌘W) and ⌘Z / ⇧⌘Z are the menu's. The page reports what is open and selected, so
items gray out when they don't apply and Undo reads "Undo Move Drop 2". **Settings… (⌘,)** opens
`/settings` in its own window: new-project defaults (Energy, Shot plan, Motion, where they are saved), the
exports folder, the music folder, song lookup, drop answers, SoundCloud and the versions. The window's title bar is BoothSync's own top bar (`titleBarStyle: hiddenInset`;
`html.is-app` styles make room for the window buttons and let the bar drag the window).

The app uses the engine's usual port (8765) when it is free, so the page keeps what it remembers (tours
seen, tabs, view choices) from launch to launch; a random port only when something else has 8765.

## Sharing: the installer

```bash
cd desktop
npm run dist            # → dist/BoothSync-<version>-arm64.dmg
```

The .dmg's BoothSync.app needs nothing installed on the Mac (no Homebrew, Python or BoothSync folder):

- **Engine**: frozen with its Python and libraries by PyInstaller (`engine/packaging/`,
  `scripts/build-engine.sh`) into `resources/engine/boothsync-engine`, run in `engine.json` mode `bundled`.
  The spec leaves out parts nothing runs (PyTorch's compiler, test helpers and most of its distributed
  code, two copies of protobuf's compiler, Demucs's own audio reader and MP3 writer): the list, and what
  must stay, is in `boothsync-engine.spec`. Right after the freeze `scripts/smoke-engine.sh`
  (`npm run smoke`) starts the frozen engine on a spare port with a scratch data folder, asks
  `/api/health` and stops it: an engine that doesn't start, can't find ffmpeg or can't import PyTorch
  stops the build. Before that it runs `boothsync-engine --self-test` (`engine/packaging/boothsync_engine.py`):
  PyTorch, Demucs, beat_this, librosa and NumPy import, the stem model's first-use download is pinned (a
  revision and a SHA-256 per file), and `build/models` holds the beat tracker's checkpoint with a readable
  zip index and nothing of the stem model; it prints OK or the first failure. The models are fetched
  before the smoke test for that.
- **ffmpeg / ffprobe**: built from FFmpeg's signed release by `scripts/build-ffmpeg.sh` into
  `resources/bin`, first on the engine's PATH. LGPL only (FFmpeg's own codecs, VideoToolbox, lut3d), linked
  to macOS system libraries only, so it's free to share (`FFMPEG-LICENSE.txt` ships beside it).
- **boothsync-color**: draws a saved video's color on the graphics chip (`native/color/main.swift`, built by
  `scripts/build-color.sh`), beside ffmpeg in `resources/bin`. Without it, or when it stops, ffmpeg does it.
- **UI**: `ui/dist` as `resources/ui`.
- **Models**: the beat tracker's weights (beat_this `final0`, ~80 MB, MIT like its code) are fetched by
  `scripts/build-models.sh` into `resources/models`; the first analysis copies them into
  `~/.boothsync/models` (the beat tracker's own server is slow: ~15 min). Each weight file must match the
  SHA-256 written in the script, wherever it came from, on every build: new weights mean updating the
  checksum there on purpose.
- **The stem model is not shipped.** Demucs' `htdemucs` weights have no license stated by their author,
  so they stay out of the installer (`build-models.sh` and the self-test refuse them). The engine
  downloads them once, the first time an analysis needs them (84 MB, shown on the analysis job), from
  https://huggingface.co/adefossez/HTDemucs at a pinned revision, each file checked against its SHA-256
  (`engine/src/boothsync/analysis/stem_model.py`). Offline, the analysis fails with
  `model_download_failed` and a Try again. A Mac that already has them in `~/.boothsync/models` keeps them.
- **Licenses**: `npm run licences` (first step of `npm run dist` and `npm run pack`) writes the app's
  About › Licenses page and the website's from the lock files; see [Licenses](#licenses).

Apple silicon, macOS 13 or later. About 800 MB installed, mostly PyTorch.

### The small installer and the runtime pack

This is what releases ship (`npm run dist:runtime`): the app, its screens
and BoothSync's own code, about 120 MB. The Python libraries, ffmpeg and the models are the **runtime pack**: one
`.tar.gz` of about 335 MB, published once per key, downloaded by the app on its first launch and kept, so most updates
are the 120 MB only.

- **The key** (`node scripts/runtime-pack.js key`; it refuses uncommitted inputs): the engine's lock file, `pyproject.toml`
  and `engine/packaging`, the scripts that pin the models, ffmpeg and the color program, and the list of modules
  BoothSync's code imports (`engine/packaging/imports.py`), because that decides what the freeze takes in. The code
  itself isn't in it: it changes in most merges, and would have made nearly every update 456 MB.
- **The code** ships in the app (`Contents/Resources/code`), and the frozen Python runs it from there
  (`BOOTHSYNC_CODE`). Its compiled files go beside the pack (`code-cache`), never into the signed app.
- **The build** (`scripts/runtime-pack.js pack`): `build/{engine,models,bin}` into
  `build/runtime/<key>/boothsync-runtime-<key>.tar.gz` with `runtime.json` (key, url, SHA-256, size), and
  `build/engine.json` `{mode: "runtime", runtime: …}`, so the installer knows which pack it runs on and its checksum.
- **Publishing** (the auto-release): the pack is its own release of the releases repo, tag `runtime-<key>`, never marked
  latest, uploaded before the installer that needs it. A key that is already published is neither packed nor uploaded again.
- **The app** (`src/runtime.js`, `runtimeReady` in `src/starting.js`): when
  `~/Library/Application Support/BoothSync/runtime/<key>/` isn't there and complete, it downloads the pack
  (only from BoothSync's releases on GitHub; first checking there is room, and going on from where an earlier
  try stopped) with progress in the starting window, checks its SHA-256,
  unpacks it into a folder of its own, renames it into place, marks it complete and removes older packs. A
  download that fails says why in plain words (no connection, not found, damaged, no space) with **Try
  Again** or Quit; nothing half-made is ever run, and an older pack stays until the new one is whole.
- **ffmpeg** is built again when `build-ffmpeg.sh` changed (`scripts/ffmpeg.sh`). Any edit to that file, or to
  the others the key is made of, makes everyone download the pack again: leave small tidying for a change that
  needs it.
- **The full installer** is still there: `npm run dist`, or `BOOTHSYNC_RUNTIME_PACK=0` for the auto-release.

**Art.** The app icon (`build/icon.icns`, from `docs/brand/app-icon.svg` and `app-icon-small.svg`) and the
installer window's background (`build/background.tiff`, from `build/dmg-background.html`) are drawn by
`npm run art` (Electron renders them at every size, sharp at 2x); run it after changing either source.

**Signing.** Until there is an Apple Developer ID the app is signed ad hoc, so a downloaded copy opens
with "Apple could not verify BoothSync": System Settings › Privacy & Security › Open Anyway, once for
every version installed (each update is a new, unsigned copy to macOS). That is why releases go out at
most once a day (below), and what the website's FAQ says. With a Developer ID ($99/yr): set `mac.identity` in `electron-builder.bundled.js`,
`hardenedRuntime: true` with entitlements for the frozen Python (allow-jit,
allow-unsigned-executable-memory, disable-library-validation), and notarize (`mac.notarize` with an
App Store Connect API key). Then it opens like any other app.

**Fuses** (package.json `electronFuses`): the packed app can't be run as plain Node, takes no `NODE_OPTIONS`
or `--inspect`, and loads only its own checked `app.asar`. Playwright and other debuggers need `npm start`.

## Only BoothSync talks to its engine

Each launch the app makes a random key, starts the engine with it (`BOOTHSYNC_TOKEN`) and gives it to its own
windows as a cookie (`src/main.js`, `engine/src/boothsync/local_guard.py`). The engine answers nothing without
it but `/api/health`, so a website open in a browser, or another user of the Mac, can't drive or read it. It is not
a wall between programs: one running as the same user can find the key (in the engine's environment), and can read
your files without it. The browser version
(`BoothSync.command`) runs without a key, as before.

## Main, released once a day: the auto-release

`npm run setup-auto-release`, once per Mac, sets up `scripts/auto-release.sh` as a launchd agent
(`app.boothsync.auto-release`) that runs every 15 minutes and at login. When main has moved:

1. **The installer**, at most once a day: a clean copy of main (`~/.boothsync-release/build`) is tested, builds
   the `.dmg`, gives it the next [version number](#version-numbers), and publishes it with `latest.json` as a release of the
   public repo [Aaron-Wickham/boothsync-releases](https://github.com/Aaron-Wickham/boothsync-releases)
   (installers only). Every shared copy's update check reads
   `releases/latest/download/latest.json` there (package.json `"updateFeed"`).
2. **This Mac's BoothSync**, on every merge: `~/Applications/BoothSync.app` runs from `~/.boothsync-release/app`,
   which moves to the new main and is rebuilt only while BoothSync is closed (within 15 minutes of
   quitting it). It never runs from the folder code is written in, so it never runs unmerged work, and it
   doesn't show the download prompt (it updates itself). Opened during an update, it waits for it and then opens as
   the new version (`src/updating.js`).

### Version numbers

`1.0.<merges to main since 1.0>`. The first merge after commit `a6f33f5` is 1.0.0, the next 1.0.1. Every
merge (or commit pushed straight to main) counts, released or not, so numbers can skip. Commits up to `a6f33f5` keep their old numbers,
`0.1.<commits on main>`. The code is `version_of` and `V1_BASE` in `scripts/auto-release.sh`.

### What a release does

**One release a day.** The rule: a release is built when main has moved since the last one *and* the
last one went out at least 24 hours ago. Merges in between wait and go out together, with all their
notes. The reason is the unsigned app: everyone who updates has to press Open Anyway once per version,
so a release per merge would ask that several times a day. A quiet day's first merge still goes out
within 15 minutes. `npm run auto-release -- --force` doesn't wait, and that is how several can go out in one day. It never
replaces a version that is out; `BOOTHSYNC_RELEASE_EVERY_HOURS`
(set it when running `npm run setup-auto-release`, which writes it into the agent) changes the interval. With a Developer ID the rule can go.

**What has to pass first.** On the clean copy, before the app is built, the quick ones first: the
desktop tests (`npm test`), the UI checks (`npx tsc --noEmit && npx vitest run`) and the engine tests
(`uv run pytest -q -n auto --dist loadfile`). Then the engine tests that need the real models (`-m slow`; CI
skips them), on the beat tracker's weights that ship and the stem model, kept in `~/.boothsync-release/model-tests`.
They take under a minute; after 15 (`BOOTHSYNC_MODEL_TESTS_MAX`, seconds) they are ended and the release is tried
again on the next runs. Then the build, which includes the frozen engine's smoke test (above) and ends by opening the packed app once
(`scripts/smoke-app.sh`): on scratch settings, with the engine just built, until its first screen is drawn. A
window opens on the release Mac for a few seconds. A
failure at any step stops the release before anything is published; the notification and the log name
the step. That commit isn't tried again until main moves (or `--force`).

**A run that hangs** is ended after 4 hours (`BOOTHSYNC_MAX_RUN`, seconds) with a notification naming the
step, and tried again on the next runs. A lock left by a run that is gone doesn't hold the next one back.

**A bad release** is taken back with `npm run pull-release -- 1.0.30`: it says what it will do, and does it with
`--yes`. The update check and the website go to the version before; copies already installed stay until a newer
version is out, so merge the fix and release it.

**Blips are tried again.** Fetching, `uv sync`, `npm ci`, the upload and the website's push are each
tried three times, with a pause that doubles. If fetching main or the upload still fails, nothing is
marked failed: the release starts again on the next run, up to four runs. The main repo's
release and the website have their own state (`~/.boothsync-release/state/source-released`, `site-published`):
if one doesn't go through, the installer is still out, and that one step is tried again on every run
until it has, from the files kept at release time (`state/site`), without building anything again.
A setup from before these records existed counts each as done only when it really is: the live
`latest.json` on the download page says the released version, and the main repo has its tag.

**One set of notes, everywhere**: one item per change that reached main since the last release
(`scripts/release-notes.js`). For a pull request, merged or squashed: its description's `Release note:`
lines, written for the people using BoothSync, else its title. For a commit pushed straight to main: its
message's `Release note:` lines, else its first line. `**Release note:** …` and `- Release note: …` read
the same. `Release note: none` leaves out a change nobody using the app would notice (docs, tooling); beside other notes it hides
nothing. CI refuses a pull request with neither (`.github/workflows/release-note.yml`).
When GitHub can't be asked for a pull request's description, its title is not used (it could be a
"none" change). The version's own section of CHANGELOG.md, when it has one, is used instead. The same notes go on the release in boothsync-releases, in `latest.json` (the update
prompt), on a matching release in this repo (same version, tagged on the commit it was built from,
linking the download) and into the build as `src/whatsnew.json`, the app's Help › What's New. The
committed `whatsnew.json` is only what a copy run from source shows. `latest.json` also has a short
`notes` summary of about 300 characters: whole items only, then how many more there are (`summaryOf` in
`scripts/release-notes.js`).

1.0.0 took 14 minutes from start to published, tests, a new engine build and the ~420 MB upload included (the full installer, as it was then).
The frozen engine and the models are reused when the engine hasn't changed (keyed by its committed code and
lock file). A notification says when a version is out or which step stopped
it; details in `~/.boothsync-release/auto-release.log` (set aside as `auto-release.log.1` once it passes 5 MB).
The Mac has to be on. Asleep between releases is fine: it catches up when it wakes. While a release
runs, the script keeps the Mac awake (`caffeinate`), but closing the lid on battery still puts it to sleep
and can fail the tests. Turn it off with
`launchctl bootout gui/$(id -u)/app.boothsync.auto-release`.

**What the build Mac trusts.** It builds and publishes whatever is on main, with the `gh` account it is
signed in to. Node modules are installed with `npm ci --ignore-scripts` (no package's install script
runs; Electron's own download is the one exception, run by name). 

**Its own GitHub token.** Put a fine-grained token in `~/.boothsync-release/github-token` (one line, `chmod 600`)
and every run signs in with it, for `gh` and for `git` alike, instead of the account this Mac is signed in to
(`own_token` in `scripts/auto-release.sh`). Give it only the two repos, `boothsync` and `boothsync-releases`, with
Contents: Read and write. Without the file a run uses the Mac's own login. A file others can read, or an empty
one, stops the run with a notification. When the token expires, releases stop at the first upload and the log
says so: make a new one and replace the line.

## Updates

On launch, every six hours while it stays open, and from Help › Check for Updates…, the app reads a small public feed and, when a newer
version is out, offers to open its download page (`src/updates.js`). It never installs anything itself:
the user drags the new copy to Applications (true in-place updates need a signed app; see Signing).

Releases are made by the auto-release (above). By hand, the same steps:

```bash
BOOTHSYNC_VERSION=1.0.1 npm run dist       # dist/BoothSync-1.0.1-arm64.dmg
BOOTHSYNC_VERSION=1.0.1 npm run feed -- https://github.com/Aaron-Wickham/multicut-releases/releases/download/v1.0.1/ "What's new"
gh release create v1.0.1 --repo Aaron-Wickham/boothsync-releases dist/BoothSync-1.0.1-arm64.dmg dist/latest.json
```

The feed's download link keeps the old repo name, `multicut-releases`, which GitHub redirects to
`boothsync-releases`: copies from before 0.1.510 accept only that name. Never make a repo called
`multicut` or `multicut-releases`: it would end the redirect, and older copies would stop finding updates.

Copies built before `"updateFeed"` was set (0.1.0) never check.

## The website

`site/` is BoothSync's public website, **https://aaron-wickham.github.io/boothsync-releases/**: what BoothSync
does for multicam DJ sets, how, the eight steps, and the download. `index.html`, `site.css`, `site.js`,
`licences.html`, the icon and Geist's files; nothing loads from anywhere else (no fonts, scripts or
trackers from other sites, and a strict content security policy).

- **Download, version, notes**: from `latest.json` beside the page, the same file the app's
  update check reads (the link, the version, the size, the notes as a list, `items`). The .dmg's
  SHA-256 is in it too (`sha256`), but not on the page: it ends the release's notes on GitHub, in both repos. The app itself never downloads the .dmg, so
  it never checks it: it only opens the download page.
- **Event pictures** (`shots/event-*.jpg`): taken by hand from the demo copy made into an event; no release retakes
  them, and the last ones stay on the page.
- **Product images** (`shots/*.jpg`), **the drop video** (`shots/drop.mp4`, 12 s of the app playing
  through a drop in Program view, with that stretch of the mixer recording as its sound) and **the set
  strip** (`shots/set.json`, one real set's songs, drops, cuts and analysis time): taken from the real app
  by `scripts/capture-site.js`, which opens each step on a project and saves 2× images, then records the
  video by piping painted frames to ffmpeg. Each image also gets a half-size copy and WebP copies
  (`scripts/site-variants.js`, encoded by Chromium itself, no image tool needed), which the page offers
  through `srcset`. Last come `cam-1.jpg`, `cam-2.jpg`… (one moment of the set from every camera, from the
  original files) and `result.mp4` with `result.jpg` (the set's best clip, as Save clip writes it, at most
  30 s; `scripts/capture-result.js`), `clip-tile-1.jpg` to `clip-tile-5.jpg` (a finished frame of each of its best
  clips, from the original files) and `clip-follow.jpg` (one clip's picture on its own screen). The job badge is hidden in the pictures. The copies in `site/shots` are the last ones committed; the live site keeps its own,
  retaken when the screens changed (below).
- **Publishing**: each auto-release copies main's `site/` and its `latest.json` into the releases repo's
  `docs/` (GitHub Pages). The images there stay as they are unless `ui/` or the capture scripts changed
  since they were last taken (so a release that only touched the engine adds nothing to that repo); then
  they are retaken from that release's app on the demo copy, into a folder of their own first, and
  replace the old ones only when all of them were taken. The capture first waits (up to 10 minutes,
  logging its progress) for the demo set's analysis to be current and finished: a fresh engine redoes it
  after an analysis change, and the set can't be edited meanwhile (a 409, waited out and tried again).
  A capture that fails never holds the page back: it goes out with the new `latest.json` and notes and
  the last images, and the images are tried again on the next release. The demo engine runs on port 8798
  (`BOOTHSYNC_CAPTURE_PORT`, set the same way, to change it) and is stopped however the run ends.
  `npm run setup-auto-release -- --demo "<project name or folder>"` copies that project to
  `~/.boothsync-release/demo` (`scripts/make-demo.py`; with previews of its own, an instant clone; the project itself only read). The
  site shows it as "Friday Night Set", or the `--demo-title "<title>"` you give. Run it again to refresh the
  copy. The project's footage and music must be on this Mac at each release: with any of it offline no images
  are taken and the last ones stand.
  On the copy only, drops still to check are confirmed, a stale edit is made again, and a camera filmed flat
  (log) gets its color before the shots; its previews are then remade once, which takes a while on a long
  set. A copy made before previews were cloned is refused that: make it again with `--demo`.

By hand, against any engine serving a copy of a project:

```bash
npx electron scripts/capture-site.js http://127.0.0.1:8799 <project id> ../site/shots
npx electron scripts/site-variants.js ../site/shots    # only the smaller and WebP copies, from the images on disk
```

## About BoothSync

BoothSync › About BoothSync opens a small window of the app's own (`src/about.js`, the page in
`src/about/`): the version, Check for Updates…, whether the engine is running (Apple GPU or CPU, from
`/api/health`), the projects folder, What's New, Licenses (`src/about/licences.html`, written by
`npm run licences`) and Show Logs. A
local page with no Node in it; its preload reaches only those. Esc closes it.

## Licenses

`npm run licences` (`scripts/write-licences.js`) writes both license pages, the app's
(`src/about/licences.html`) and the website's (`site/licences.html`), from what ships:

- every Python library the engine runs on, from `engine/uv.lock` (not the test or build tools);
- every library built into the screens, from `ui/package-lock.json`; Electron, from
  `desktop/package-lock.json`;
- `scripts/licences/native.json`, kept by hand, for what no lock file names: FFmpeg (its version and
  configure flags are read from `scripts/build-ffmpeg.sh`), the LGPL libraries inside the audio packages
  (libsndfile, LAME, mpg123, libsoxr) with the offer to send their source, Python, OpenSSL, Chromium,
  Node.js, LLVM, Geist, the model weights and what their authors say about them, and the libraries the
  frozen engine leaves out.

Each library's license and copyright holders are in `scripts/licences/python.json` and `npm.json`;
the license texts in `scripts/licences/texts/`. After adding or updating a dependency:

```bash
npm run licences -- --refresh    # reads the new library's licence from engine/.venv or ui/node_modules; check the entry
npm run licences                 # after a version bump alone
```

`npm test` fails when a shipped library, Electron or FFmpeg is missing from a page at its current
version, or a page isn't what the generator writes; `npm run dist` writes them again before building.

## Still open

- **Signed updates**: with a Developer ID, electron-updater (a `zip` target and the same feed host) can
  replace the app in place instead of opening the download page.
- **Model weights**: the Demucs weights have no license stated for the weights themselves, and the beat
  tracker's come with a note about their training data. Neither is settled.
- **Mac only for now**: the DJ-in-frame check uses Apple Vision and separation is tuned for Apple
  silicon. Windows would need replacements for both.
