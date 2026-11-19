# MultiCut

MultiCut is a local macOS app for editing multi-camera live-set recordings. You point it at a master audio recording and each camera's folder of clips; it chains split camera chapters, reads their metadata, builds lightweight proxies, and syncs every recording to the master audio so the cameras line up on a timeline. Everything runs on your machine: a Python (FastAPI) engine plus a React UI that the engine serves at http://127.0.0.1:8765.

## Requirements

- macOS on Apple Silicon
- Homebrew `ffmpeg` (provides `ffprobe` too): `brew install ffmpeg`
- [`uv`](https://docs.astral.sh/uv/): `brew install uv`
- Node.js: `brew install node`

## Desktop app

MultiCut also runs as a Mac app (Electron) that starts and stops its own engine: `cd desktop && npm install && npm run install-local` puts **MultiCut.app** in `~/Applications`. See [desktop/README.md](desktop/README.md), including what sharing or selling it will take.

## Setup

```sh
scripts/setup.sh
```

Checks the tools above, installs engine and UI dependencies, and creates `~/.setcut/luts`.

## Run

Double-click `MultiCut.command` in Finder (it opens Terminal and starts the engine), or run:

```sh
scripts/start.sh
```

The launcher rebuilds the UI if its sources changed, starts the engine, and opens http://127.0.0.1:8765. If MultiCut is already running it just opens the browser. Close the Terminal window or press Ctrl-C to stop it. Engine log: `~/.setcut/engine.log`.

MultiCut was called SetCut. Inside, it keeps that name so existing projects and settings carry on working: the data folder `~/.setcut`, the `SETCUT_*` environment variables, the Python package `setcut` and the UI's `setcut:` browser-storage keys.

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
- `MultiCut.command` Finder launcher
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

**Music analysis, Phase 2a** (2026-11-17, Apple M5, Demucs htdemucs on MPS, fresh project per set, no manual input):

| | #012 (31:36) | #013 (33:36) |
|---|---|---|
| Analysis time | 3:16 (stems 2:50) | 3:41 |
| Tempo | 138.1 → 143.6 BPM, median 140.4 | 138.1 → 142.0 BPM, median 140.0 |
| Beats / bars | 4410 / 1102 | 4672 / 1169 |
| Beat unsure | 9:18 (30 %) | 6:58 (21 %) |
| Songs detected | 1 (split by hand) | 1 (split by hand) |
| Drops (visible) | 03:25.6, 11:20.4, 17:43.6\*, 19:05.6, 23:38.9, 30:14.0\* | 00:28.1†, 02:04.6, 09:40.6\*, 11:44.0\*, 26:08.1, 28:38.9, 32:46.0 |
| Possible drops | 26 | 26 |

- Every visible drop whose beat is confident sits exactly on a grid beat 1 (0.0 ms). \* Beat unsure around the drop: timed from its own kick, 18–51 ms from the unsure grid, and the auto-cut holds rather than cut on that grid. † Bar start unsure (beat 4 by the grid): flagged ▲ in the map for a check.
- #012 28:15–28:46 (the stretch where the beat tracker drifted): marked "Beat unsure" 28:17.7–28:45.9, so no cut lands on it.
- Results match the spike and the engine runs exactly (same drops, same times).
- Song map checked in the browser at 1440×900: drop lines land on the bass return in the master waveform; analysing, ready and To check states render; `[`/`]` step through drops.

**Auto-cut, Phase 2b** (2026-11-17, Apple M5, analysis version 2b.1, both sets re-imported or re-analysed with no manual input; 2 cameras each, so the ratio run is 70 / 30):

| | #012 (31:36) | #013 (33:36) |
|---|---|---|
| Music analysis (stems included, machine busy) | 3:34 (stems 2:56) | 3:40 (stems 3:03) |
| Footage check | 2 recordings, 18.5 s and 19.7 s for 33 min each (about 100× real time; budget 20×) | 8 recordings, 0.1–14.2 s each (about 97–103×) |
| Samples judged unusable (0.5 s each) | 0 of 7946 | 0 of 7929 |
| Kick cuts in the analysis | 336 | 346 |
| Equal mix: shots / median shot / Alive | 361 / 8 beats (3.4 s) / 59 | 393 / 8 beats (3.4 s) / 59 |
| Equal mix: share vs target | 49.8 / 50.2 vs 50 / 50 | 49.9 / 50.1 vs 50 / 50 |
| 70 / 30: shots / median shot / Alive | 244 / 16 beats (6.9 s) / 59 | 266 / 16 beats (6.9 s) / 59 |
| 70 / 30: share vs target | 62.6 / 37.4 vs 70 / 30 | 65.3 / 34.7 vs 70 / 30 |
| Cuts on kicks (equal / 70-30) | 32 / 26 | 34 / 30 |
| Unsure time and longest held shot | 9:20, 44 s | 6:58, 48–55 s |
| No-footage shots | 0 | 1 (22:56–23:41, 0.9 s without picture) |
| Generate time | under 0.1 s | under 0.1 s |

- Grid contract (script, all four edits): every shot start is a confident beat outside Beat unsure, a timed drop or a kick cut (within 1 ms); no two neighbouring shots share a camera. Every timed drop is a shot start except #013 26:08.1 and 28:38.9 (as shown in the map), where only one camera has footage, so a cut there would repeat the camera on screen.
- Kick cuts measured against the drums stem: median 1–4 ms from the kick attack, 95th percentile 8–16 ms; 0–6 of about 340 are over 20 ms depending on where the attack is read, worst 36 ms.
- Footage check: both sets are fixed cameras with steady picture (darkest sample mean luma 0.22, largest shake 2.1 px against a 6 px limit), so nothing is judged unusable and the frames at the extremes look fine. A synthetic black stretch is caught in full. The 70 / 30 mix lands 5–7 points short of the target (a majority-camera shot stops growing at 3× its nominal length).
- Details: `.superpowers/sdd/2026-11-17-setcut-phase2b-generator-preview/task-10-report.md`.

**Effects and clip bank, Phase 2c** (2026-11-17, Apple M5, the branch engine on instant copies of both projects, their existing 2b edits at 70 / 30):

| | #012 (6 visible drops) | #013 (7 visible drops) |
|---|---|---|
| Effects all on at 50: punch-in / flash / pulse / stutter / push-in events | 6 / 6 / 418 / 8 / 32 | 7 / 7 / 683 / 10 / 23 |
| All on at 100: stutter events (1 → 4 beats per drop) | 16 | 22 |
| Changing effects (server round trip) | 32–33 ms | 41–74 ms |
| Cut changed by any effects change | no (248 shots identical) | no (266 shots identical) |
| Clips from every visible drop | 6, all "Song 1 · Drop n", 24 bars each | 7, all "Song 1 · Drop n", 24 bars each |

- Placement (script): every effect event starts on an effect drop, a grid beat with confidence ≥ 0.5 or a kick cut (0 of 478 and 0 of 742 off).
- Stutter counts are below 2 or 4 per drop where beats before the drop are beat-unsure or a previous drop is close; those beats are skipped by design.
- Clips: adding a drop twice answers "existing"; the same range twice answers "existing"; renaming works; an 81-character name is refused (400); delete and undo restore the clip with its id.
- Moving a drop: on #012 the punch-in moves to the new time at once while the edit turns "out of date" and the cut stays as it was; the drop's clip keeps its name and times. On #013 the moved drop landed in a beat-unsure stretch, so it became "time not sure" and correctly got no effects.
- Program monitor (paused, stepped one second at a time through #012's first build and drop at 100): push-in rises 1.073× → 1.150× on the camera on screen and resets at the drop; punch-in and pulse follow; the drop frame shows the white flash at full strength.
- Not yet verified: playback smoothness, the stutter's frame capture, and how the effects look and feel at 50 vs 100, all with the app window on screen. These need eyes and ears in front of the program monitor.

**Motion effect** (2026-11-17, replaces punch-in, beat pulse, stutter and push-in; Flash stays; branch engine on instant copies of both projects, which still held 2c effect settings and 2c effect events):

| | #012 (331 shots) | #013 (266 shots) |
|---|---|---|
| 2c data loads (settings, part overrides, shot events) | yes, no warning, 0 old effect kinds left | yes, no warning, 0 old effect kinds left |
| One Motion event per shot, spanning the shot exactly | 331 / 331 | 266 / 266 |
| Zoom size matches the part (drop 1.0, build 0.85, hook 0.75, verse and groove 0.6, mix 0.5, intro 0.45, breakdown and outro 0.4) | 0 mismatches | 0 mismatches |
| Drop shot zooms out, shot before zooms in | 6 of 6 drops | 5 of 5 drops that start a shot (2 drops have only one camera, so no cut there) |
| Cuts where the zoom matches on both sides (within 1 %) | 310 of 330 (94 %) | 248 of 265 (94 %) |
| Largest step at a cut | 5.1 % (a build start, by design) | 5.1 % (a build start, by design) |
| Motion at 100: largest zoom; cut changed | 1.12×; no | 1.12×; no |
| Changing Motion (server round trip) | 31 ms | 38–73 ms |

- The check found and fixed one case: a beat-unsure drop timed 19 ms after its own drop part made the shot before it zoom out (#013 9:40.6 and 11:44.0). The seam is now found from the part before the drop's own part, and the shot before a drop is always "in".
- Migration keeps a saved Flash setting as it was. #012's saved settings had Flash off, so turn it on there. A project whose 2c effects were never touched gets the new defaults: Motion on 50, Flash on 50.
- Not yet verified: how Motion looks and feels in playback with the app window on screen.

- Not yet verified: playback follower timing with the browser window visible and in focus (measure with the Timeline on screen), and audition left/right by ear.
- Not yet verified: chaptered recordings (one recording split across several camera files). Set #012 was single files. After the chapter-timeline fix, check one real multi-chapter GoPro recording at its last chapter: the picture and an independent `/audio` check against the master.
