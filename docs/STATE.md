# BoothSync: where it stands

Updated 2026-12-25. Read this first in any new session; update it when something below changes.

## Now
- **Rebrand to BoothSync is done** (PRs #71–#75): the app, the Python package (`boothsync`), `BOOTHSYNC_*` settings, `~/.boothsync`, and the repos `boothsync` and `boothsync-releases`. Old `SETCUT_*` and `MULTICUT_*` names still work, and `~/.setcut` is copied into `~/.boothsync` once on first run.
- **Black-and-white theme** shipped in v0.1.525: the accent is white, and the playhead has its own ring.
- Latest release: **v0.1.525** (2026-12-21).
- Releases go out by themselves from this Mac at most once a day after a merge to main (`desktop/README.md`, "the auto-release"). It lives in `~/.boothsync-release`; log: `~/.boothsync-release/auto-release.log`.

## Polish pass (from `docs/next-session-prompt.md`)
- **Round 0, done** on branch `polish/round-0-see-the-app` (local, not pushed): video shows in the Vite dev server again (`release()` in `TimelineScreen.tsx` waits until the element has really left the page), the engine environment is rebuilt, the release-note hook only acts on Bash and `create_pull_request`, and the `see-the-app` skill (`.claude/skills/see-the-app/`) starts a scratch engine on a copy of a project and screenshots every screen at 1440×900 and 1100×700.
- **Round 1, done**: the review and the round plan were given in the session; the clickable mockups are in `.scratch/round-1/boothsync-round-1-mockups.html` (ignored by git; rebuilt with `python3 build.py` there). Screens: "Your set is ready", Cuts direction A (Looks) and B (On the timeline), Clips.
- **Rounds 1 and 2, built** on the same local branch (not pushed, no PR; Aaron gave full authority to decide and build on 2026-12-24, but pushing still waits for his yes because a merge releases to everyone):
  - **Workspace**: the edit screens fill the window and never scroll the page. Picture, transport, timeline, and one panel at full height, left or right (pick it up by its title; two outlined drop zones). Dividers follow the pointer live. No bottom dock: it shrinks everything. Rules are in DESIGN.md §9 "Workspace".
  - **Arrival**: the first cut makes itself; Clips makes a clip for every drop on the first visit; projects open where the music starts; the transport stays on one line.
  - **Cuts**: four Looks (Smooth, Club, Hype, DJ focus) on top, the detail under Fine-tune (Motion folds the same way); the whole-set row is a skyline of pace and camera share.
  - **Cut generator v4** (`GENERATOR_VERSION` 4, so existing full-set edits are remade on open; seed and locked cuts kept): shot lengths vary around the pace, drops cut at 4 beats and open on a longer shot, A-B-A-B runs down from 68 to 11 on #014, the three commonest lengths from 91% to 75% of shots.
  - **Clips**: unframed cameras get Follow the DJ, lengths run 22 to 45 s by drop size, clips are scored and listed best first with a Best tag. Existing clips keep their length; framing is per camera, so an old unframed project reframes when a new clip is made.
  - **Words**: Re-roll is now Re-cut ("Try another" on one cut), "Return" is "Bass returns", "Proxies" is "Previews", "median" is "about every".
- **Round 3: one design language**, built on the same local branch (not pushed). Rules are in DESIGN.md.
  - **Same parts everywhere**: every side panel is built from the same panel, section, row and tile. No outlines at rest, one white button per screen for the way forward, Geist and Geist Mono, drawn icons only.
  - **Same frame on the five edit steps**: the picture, transport and timeline rows keep their place and size when you change step.
  - **Plain words**: "music", not "master"; "preview", not "proxy"; "starts 1:05 before the music", not an offset; "Make cuts" and "Update cuts"; times read 2:35. Counts are said once per screen. The menu bar and the engine's messages match.
  - **Kept that way by tests**: `ui/src/styles/language.test.ts` fails on a typed icon or a raw font size.
- **Decided 2026-12-25** (Aaron asked Claude to decide): Export's white button is "Save as MP4", with Premiere and Resolve / Final Cut beside it; drops stay red (`--rec` #FF3B30); drops cut every 4 beats at Normal (`RATE["drop"]` in `engine/src/boothsync/edit/cadence.py` and `KIND_RATE.drop` in `ui/src/lib/editPanel.ts` change together); a row per camera stays, and rows fold and resize.
- Two UI tests in `TimelineScreen.test.tsx` and the Export tests have each failed once in a full run and passed on the next: they look load-dependent, cause not found yet.

## Round 4: Aaron's list after trying round 3 (2026-12-24)
His notes, in his order. Tick when built and checked.
- [x] Home: the whole project card opens the project. Continue is the white button for a returning user; one project shouldn't leave the screen empty.
- [x] Import: the important details show without opening anything; advanced ones (log or not, frame rate, colour) sit under details. No dead space under the role chips.
- [x] No sharp corners anywhere (the hover on a camera's details row had them).
- [x] Sync: hard to understand and unclear why anyone would adjust by hand. Make it clear, easy, better laid out. No empty area beside the picture.
- [x] Room sound from a separate audio file (his is a Zoom H5 Studio), mixed in like a camera's sound.
- [x] "Continue to …" and "Watch drop" buttons: he doesn't like where they sit (Drops, Cuts, Motion).
- [x] Drops panel: the line at the top reads as a stray line, not a progress meter.
- [x] Timeline rows: drag to resize each one, double-click the bar to reset, collapse and reopen.
- [x] Sections as accurate as possible: rekordbox-style phrase analysis and labels.
- [x] With the video folded away, small leftover boxes show (Program and Cameras).
- [x] Timeline zoom: a fit-width button, a fit-height button, and a slider for each.
- [x] "Follow" is confusing: say what it does or remove it.
- [x] Motion: smart presets plus full manual control: finer zoom amounts, more good-looking effects.
- [x] Export: how colour works for log footage; check no useful option is missing.
- [x] Clips: their own full page without the main timeline, edited apart from the main edit.
- [x] Follow the DJ loses a DJ who moves around.
- [x] Clip open at 1100: the camera label wraps. Drops count shows in three places.
- [x] Jargon left: dB, LUFS and frame rates in tooltips, `brew install chromaprint`, "Sends fingerprints", the typed start time in H:MM:SS.mmm.
- [x] About window, website and installer picture use Geist and Geist Mono (the website is not deployed yet).
- [x] Checked (run from source, not the packaged app): hover, pressed, error and loading states; failed and running jobs; first-launch welcome; Home with several projects; the real Mac app; keyboard focus and contrast now buttons have no outlines; panel dragging by Aaron.
- [x] Flaky test: TimelineScreen "a focused handle takes ← and →" failed once in two full runs.
- [x] From the first prompt: save your own Look; preview a Look on your footage; detection accuracy scored on #013; tool trials (Mediabunny, SAM 3, demucs-mlx, SongFormer, Premiere plugin).
- **Last small items, done and checked** (2026-12-24, same local branch, not pushed):
  - The engine-stopped bar no longer pushes a screen past the window (`--notice-h`); the playhead breaks round words on every row; panel rows wrap at 240px (`shots.mjs` checks it).
  - A failed job says why in plain words from an `error_code` (`engine/src/boothsync/jobs/failure.py`, `ui/src/lib/errors.ts`; change both together), with Details, Copy and Try again. A job lost to an engine restart says so.
  - The shortcut sheet lists only keys that work on that screen.
  - Undo takes 0.1 to 0.2 s on #014 (was 0.3; the first one while the clip list loads was about 2 s, now 0.3 to 0.55).
  - Replacing an export removes only the song posters that export wrote (`posters.json` in the project). Posters from exports made before this aren't recorded, so they stay.
  - Stem separation has a fixed seed: the same music gives the same analysis. Drops on #013 with a rebuilt mix: 14 and 15 of 23 before, 14 both times after. #013's own master isn't on this Mac.
  - Scrubbing seeks every 50 ms (was 100). Clip cards were measured and left as they are: they start in about 0.4 s and never stall.

### Round 4, built 2026-12-24 (on the branch, not pushed)
All of the list above is built and tested: UI 2354, engine 2943, desktop 108 tests pass. Details are in DESIGN.md.
Beyond the list: export name and folder, poster frame, YouTube description, frame rate, MP3; save and preview cut Looks; Geist in About, website and installer; a scratch mode to run the Mac app from source (`desktop/README.md`); a fixed seed for stems.

## Round 5: tested for real, and the known limits (2026-12-25, on the branch)
Checks at the end: UI 2410, engine 3003, desktop 111 tests pass.

Tested:
- **Every control, import to export**, in the browser against a scratch engine: 1,006 rows in `.scratch/e2e/inventory.md`, from an empty first launch and again on the #014 copy. About 60 bugs fixed on the way (panels, menus, Import, Sync, Drops, Cuts, Motion, Export, Clips, Settings, Jobs).
- **The packaged Mac app** (`npm run pack` and the full `npm run dist` installer, not notarized): starts its own engine, real Finder drag, every file picker, full screen, quit with a job running, crash recovery. It honours `BOOTHSYNC_HOME` / `BOOTHSYNC_PORT` and then shows "Scratch copy" and skips the update check.
- **Premiere 2027**: a #014 export opened with no errors or missing media; 768 clips matched; room track came in with its level and the original muted.
- **Real H5 Studio takes** (`_Mic`, `_Tr1_2`, `_TrLR`, 32-bit float): one card per take with a switch per track; sync on #014 within 0.7 ms at 25 points.
- **Real GP-Log footage** (14 HERO13 files): detected by Auto. All eight motion presets rendered to frames and judged.
- **⇧N and ⌥0** work.

Fixed:
- Premiere: 25 fps exports were stretched 9.4% wide; markers on the same frame were dropped (now joined).
- MP4: picture ran about 30 ms ahead of the sound at a mismatched frame rate (now 5 to 10 ms); moving zooms were one frame early.
- Resolve / Final Cut file: writes each camera's real start timecode (`engine/src/boothsync/media/start_time.py`). Not opened in either app.
- Camera sync: all check points lock to the same first arrival (`sync/arrival.py`). On #014, GOPRO 2 went from up to 10 ms off to within 1 ms. Projects already synced keep their old positions until synced again.
- Undo right after opening: 0.2 s (was 0.7 to 1.9); DJ-position work runs in a helper process (`aside.py`).
- Undo now covers motion %, camera zoom, colour, look, filmed-in, mic distance and clip sound settings.
- Ruler times sit at the bottom of the ruler and the playhead line breaks round them.
- Follow the DJ: on 12 untuned spans, head outside the frame 2.2% to 0.0%, cut off 5.0% to 1.1%, wrong person 1.7% to 0.6%. "Which one is the DJ?" asks when two people are close.
- D-Log M conversion refitted (still approximate).
- Loose camera files can be dropped on Import. Files from two identical cameras merge into one camera: use a folder per camera.

Still open:
- Section labels for #013 (`engine/tests/data/sections_013.json`): nobody has listened. Aaron to check.
- Colour stays "Approximate": needs GoPro's official colour file and a real D-Log M clip (no Pocket 3 file on this Mac is D-Log M).
- Resolve and Final Cut aren't installed: that export is checked as a file only.
- Not re-checked inside Premiere: the joined markers and a 29.97 export.
- Not pressed in the Mac app (Aaron stopped screen control): about 17 menu items (Close Project, Rename, tours, Show Logs and others), the Settings folder pickers, the replace-export dialog. They were pressed in the browser.
- No full-length MP4 watched at speed; the 42-minute #014 render was started and cancelled, a 3:30 set was rendered whole.
- Follow the DJ: DJ ducking, half out of the picture for about 2 s, a bystander at the edge.
- Clips under 16 s can still sync onto an echo.
- Room track switches aren't in undo. One H5 take shows as three rows in the import list.
- The playhead's head can still cover a ruler time. The cut count drifts slightly after undo.
- Clip lengths of 8 or 16 bars are often refused by the 15 s minimum. Letters typed into a motion number give 0%. Own motion presets can't be renamed. After a Resolve export the footer still shows the Premiere card.
- DESIGN.md's status table says "Synced" while its wording rule says "In time"; camera blocks on the timeline still say "Synced".
- `site/index.html` still says "finished in Premiere" in 14 lines; the app now leads with MP4. Needs Aaron's OK to reword.
- Existing projects: cuts show as out of date and clips ask for a re-cut once, because sections moved onto phrase lines.
- Tool trials (`.scratch/trials/REPORT.md`): demucs-mlx later, Mediabunny later, SAM 3 no, Premiere plugin later.

## Waiting on Aaron
- [ ] Polish pass: the pull request is open. Try the branch, then merge it on GitHub (a merge releases to everyone).
- [ ] Listen to #013's section labels.
- [ ] A short D-Log M clip from the Pocket 3, and GoPro's official colour file (or an OK to download it).
- [ ] Open a Resolve / Final Cut export in one of those apps, if you can get one.
- [ ] Bluetooth clap test, so audio-delay compensation can be turned on.
- [ ] AcoustID key + `brew install chromaprint`, only if you want online track lookup.
- [ ] Apple Developer ID, only if you want a signed app (in-place updates, audit item #35).
- [ ] Repository settings the GitHub token can't change (see the end of `docs/audit-2026-11-22.md`).

## Not verified yet
- Exports opened in Resolve or Final Cut (FCPXML, drop-frame timecode, dip to white, position keys).
- The small installer with the runtime pack, end to end. Until it is, releases ship the full installer.
- Detection was tuned on #013 only: score the next finished set with `cd engine && uv run python -m boothsync.score "<project folder>"`.

## Skipped on purpose
- Faster stem separation (cost a drop on #013).
- Mixed-tempo sets (no test set yet).

## Where to look
- `CLAUDE.md`: rules, checks, never touch `~/.boothsync` or `~/.setcut`.
- `DESIGN.md`: the screen rulebook.
- `docs/audit-2026-11-22.md`: the last full audit and everything since.
- `.claude/agents/release-check.md`: checks that a release went out right.
