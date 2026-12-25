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
- Camera sync: all check points lock to the same first arrival (`sync/arrival.py`). On #014, GOPRO 2 went from up to 10 ms off to within 1 ms. Projects synced before that are lined up closer in the background when opened (`api/tighten.py`); cuts, and cameras placed by hand, stay as they are.
- Undo right after opening: 0.2 s (was 0.7 to 1.9); DJ-position work runs in a helper process (`aside.py`).
- Undo now covers motion %, camera zoom, colour, look, filmed-in, mic distance and clip sound settings.
- Ruler times sit at the bottom of the ruler and the playhead line breaks round them.
- Follow the DJ: on 12 untuned spans, head outside the frame 2.2% to 0.0%, cut off 5.0% to 1.1%, wrong person 1.7% to 0.6%. "Which one is the DJ?" asks when two people are close.
- D-Log M conversion refitted (still approximate).
- Loose camera files can be dropped on Import. Files from two identical cameras merge into one camera: use a folder per camera.
- Leftovers, second pass: every saved video and sound peaks at -1 dBTP or under (a full #014 went from -0.2 to -1.2 dBTP, -10.4 LUFS; Loudness is Off by default, so a set keeps its music file's level). The last export of any kind is remembered, Resolve / Final Cut included, and Export says "Changed since your last export". Drop keys go from the playhead. Full-set keys rest while a clip is open. The Mac menu closes popovers and greys behind dialogs. Open Recent drops projects that are gone. Export waits for a busy Mac.

## Round 6: the rest of the list (2026-12-25, on the branch, PR #77)
Checks at the end: UI 2433, engine 3069, desktop 122 tests pass.

- **Short clips sync**: clips under 70 s are matched by the sound itself, then put on the first arrival. Of 48 real #014 clips at 8 s, 44 landed in the wrong place before and 4 after; those in the right place are within about 2 ms. Reliable from 6 s; at 4 s about 1 in 8 still goes wrong. Proven on #014's room only: the made-up echo test was eased (direct sound at 0.9 of the echo, was 0.8) because a much quieter direct sound still lands 3 to 9 ms late.
- **Older projects** line up closer by themselves on open (`api/tighten.py`, `sync/closer.py`): never a camera placed by hand, never more than 40 ms, cuts unchanged. A moved camera shows "Lined up closer, cuts unchanged"; an exported set then says "Changed since your last export". Room sound isn't tightened.
- **Import**: loose files from two identical cameras become "GoPro 1" and "GoPro 2" (serial number in the file, else overlapping recording times). One row per H5 take. Room track switches are in undo (Cmd+Z works on Import).
- **Follow the DJ**: anyone seen beside the DJ is ruled out as the DJ; the frame holds through a duck. Simulated ducks from real footage: wrong person 6.4% to 0.6%. Held-out labelled spans did not move.
- **Colour**: GP-Log (version 3) fitted to GoPro's HERO13 file, then eased so club light keeps detail (pixels with a channel cut to 0: 3.9%, GoPro's own file 41%). D-Log M (version 3) fitted to DJI's file: about 0.5 delta E on stand-in pictures, worst 10. Both stay "Approximate". The makers' files are in `.scratch/colour-r6/official/`, not in the repo.
- **Exports**: a true-peak limit keeps every saved video and sound at -1 dBTP or under; MP4 and M4A use Apple's encoder when ffmpeg has it. Loudness is Off by default, so a set keeps its music file's level.
- **Full-length MP4** of #014 (42:39, 4K, 20 GB, 31 min to render): lengths match, no black or frozen frames, 758 of 759 cuts on the exact frame (the other is a GoPro file rolling over), sound within 2 ms at 9 points. Rendered before the peak limit.
- **Premiere 2027** at 29.97, 25 and 23.976: 760 of 760 clips and 80 of 80 markers each, no errors.
- **Resolve / Final Cut file**: passes Apple's FCPXML 1.8 rules (from Logic Pro) as a translated copy; ours is 1.10. Still not opened in either app.
- **Mac app**: the whole menu bar gone through (`.scratch/desk-r6/menu.md`); Show in Finder items, Clips menu greying, Show Tour, Open Recent fixed. A menu choice closes an open popover or tour first; with a dialog open the page's items are grey.
- **Small items**: playhead never covers a ruler time or the drop chip; undo gives the same cuts back (earlier cuts kept in memory, 8 per project, lost on restart); clip lengths offered only if they fit; motion numbers ignore letters; own motion presets rename and delete; Export shows the latest export of any kind; "In time" everywhere; drop keys go from the playhead; full-set keys rest while a clip is open; Export waits for a slow engine.
- **Website** (`site/index.html`) leads with the finished MP4. Not deployed. Its pictures in `site/shots` still show the old app: retake at the next release.
- **Listening page** for #013's section labels: `.scratch/sections-013/listen.html` (100 labels, 25 to check first). `apply_answers.py` there writes a corrected file beside it.

## Round 7: the last open items, and 1.0 (2026-12-25)
- **Version numbers are 1.0.x now**: `1.0.<merges to main since 1.0>`, the polish pass being 1.0.0 (`desktop/scripts/auto-release.sh`, `V1_BASE`). Older releases keep 0.1.x. Copies on 0.1.525 are offered 1.0.0.
- **The release keeps the Mac awake** while it runs (0.1.527 failed because the Mac slept on battery mid-test). Lid closed on battery still fails.
- **Follow the DJ** keeps the body poses it finds and uses them to hold the DJ through a lean or a bend. On clips kept aside: head outside 1.7 → 0.0%, cut off 14.5 → 6.0%, wrong person 5.9 → 2.9%. People found by an older BoothSync are found again in the background when the project opens (`Services.refresh_people`); the old result serves until then.
- **Identical cameras with no serial** are told apart by overlapping files, file numbers, then what the camera sees (`media/view.py`). Import's Details has "Move to" per camera and "New camera".
- **Short clips**: wrong places on 84 clips per length went 48 → 1 (#013) and 34 → 1 (#014), both left ones flagged. A clip whose music can't be heard isn't placed and says so. Small slips are slightly up (worst 17 ms, was 9).
- **Undo**: Import's undo lasts while the project is open and covers names, role, how the camera is held, "Use in the full set", the mic and moved files. A song-map undo survives a restart (`edit/before`, last 8).
- **Export progress** moves while the sound is re-encoded to fit the peak limit.
- **Checked**: the 42-minute #014 MP4 with the peak limit (-1.2 dBTP, -10.4 LUFS, sound 0.0 ms off at 9 points, 30 of 30 sampled cuts on the frame); the packaged app built as 1.0.0, first launch from empty through a saved clip.

Still open:
- #013's section labels: Aaron to listen (`.scratch/sections-013/listen.html`).
- A real D-Log M clip from the Pocket 3 (club light and a face). Both log colours stay "Approximate".
- Resolve and Final Cut aren't installed: that export has never been opened in either.
- Follow the DJ: bent right down with the face hidden (about 1 s of guessing), a very fast lean close to the camera, the first half second walking in from the edge.
- Identical cameras: two files with following numbers from two different spots stay one camera (it could be one camera that was moved). Fixed by hand on Import.
- Short clips: tested in two rooms only. A clip over a silent part of the music file can't be placed by sound. An echo about 3 dB louder than the direct sound still wins.
- The limiter works on nearly every kick of #014's master (2 s held by more than 1 dB). Nobody has listened to it.
- Import undo doesn't cover Music / Room sound (asked first), added or removed files and cameras.
- Not pressed in the Mac app: Hide Others, Show All, Services, quitting while a job runs.
- GitHub Actions doesn't run (account billing); the release runs its own tests on this Mac.
- Tool trials (`.scratch/trials/REPORT.md`): demucs-mlx later, Mediabunny later, SAM 3 no, Premiere plugin later.

## Waiting on Aaron
- [ ] Fix GitHub billing so the checks on pull requests run again.
- [ ] Listen to #013's section labels.
- [ ] A short D-Log M clip from the Pocket 3.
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
