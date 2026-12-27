# BoothSync: where it stands

Updated 2026-12-27. Read this first in any new session; update it when something below changes.

## Now
- Latest release: **v1.0.3** (2026-12-27), the merge of PR #81: loading, empty and error states, honest progress bars and time left, a crash screen.
- **Version numbers are 1.0.x**: `1.0.<merges to main since 1.0>`, counted from `a6f33f5` (`V1_BASE` in `desktop/scripts/auto-release.sh`). The next merge is 1.0.4. Older releases keep 0.1.x.
- Releases go out by themselves from this Mac, at most once a day, after a merge to main ([desktop/README.md](../desktop/README.md#main-released-once-a-day-the-auto-release)). It lives in `~/.boothsync-release`; log: `~/.boothsync-release/auto-release.log`. The script keeps the Mac awake while it runs; a closed lid on battery still stops it.
- On branch `feat/instant-previews`: log colour goes on while playing, and footage plays from its own files until its preview is made. Measured on this Mac with #014's two 5.3K GoPros and 4K Pocket 3 together: no dropped frames, also with two previews being made beside it. Slower Macs are not measured.
- On branch `feat/camera-rows` (on top of `feat/instant-previews`): camera rows show where the video uses each camera and switch a cut. The colour plan is approved: `docs/superpowers/specs/2026-12-27-colour-design.md`; step 1 is on `feat/right-colour`.
- On branch `feat/right-colour` (on top of `feat/camera-rows`), step 1 of 8: what plays in the app is what the export writes, for log, HDR, wide-colour and untagged files; DJI's own note of its colour is read; matching fits 32 moments of the music; files that can't be used are named; a cut-off file is found at import. Clips from Canon, Nikon, Panasonic, Sony, Insta360 and newer DJI cameras are still needed to check those by eye.
- On branch `feat/every-camera` (on top of `feat/right-colour`), step 2 of 8: log curves for Nikon, Fujifilm, Blackmagic, Leica, ARRI, RED, Samsung, newer iPhones and older Canon; MXF; AV1; squeezed and interlaced video; DJI's split files joined; more kinds of colour file. Only GP-Log and D-Log M are checked on real clips: the app says so for the rest.
- On branch `feat/one-colour-engine` (on top of `feat/every-camera`), step 3 of 8: one 65-point table per clip holds its conversion, match and look, and the app and the MP4 both draw with it. Pictures the app saves as JPEG have their right colours. 
- On branch `feat/colour-step` (on top of `feat/one-colour-engine`), step 4 of 8: the Colour step, between Motion and Export. Measured on #014's copy on this Mac: a drag is drawn in about 50 ms, and three cameras play with a grade and a scope with no dropped frames. Not done: the website still shows seven steps (it needs a new picture from the demo set).
- On branch `feat/auto-grade` (on top of `feat/colour-step`), step 5 of 8: Auto grade, **off for everyone** unless `BOOTHSYNC_AUTO_GRADE=1`, until Aaron ranks it blind. On #014's copy: the gap to the camera the others match went from .082 to .063 (GOPRO 1) and .099 to .067 (POCKET 3), on #013's from .065 to .025; about 28 s the first time, 10 to 13 s after. The ranking page is made (`.scratch/blind-test/index.html` on Aaron's Mac, never committed: it shows real people); Premiere's Auto still has to be added to it.
- On branch `feat/finer-colour` (on top of `feat/auto-grade`), step 6 of 8: a section or a single cut graded by itself; Detail (sharpen, noise, grain, fade, vignette); saved presets; footage that is graded already; and lasting changes of the room's light, each graded by itself, with a Light row to move or join them. On #014's copy the light changes once, at 4:52; GOPRO 1 is .038 from the camera it matches before it (one grade for the whole set: .085) and .063 after, POCKET 3 .051 and .068. #013 has no change. A saved MP4 is within about 1 of 255 of the app on both sides. Detail, and the second light's grade, are only in the MP4, not in an editor's project yet (step 7).
- On branch `feat/colour-out` (on top of `feat/finer-colour`), step 7 of 8: the video in ProRes and 10-bit HEVC; a colour file for each colour an editor's clips have; **Graded clips**, ProRes files with the colour in, for an editor's project that needs none added. On #014 at 4K: ProRes is about 283 GB, graded clips about 314 GB in 1 h 47 min (estimates). Five graded clips measured against the app: at most 0.7 of 255 off on average. **HDR export is left out**: see "Colour out".
- On branch `feat/colour-areas` (on top of `feat/colour-out`), step 8 of 8: **Areas** (oval, rectangle, gradient, with their own light), **Curves by colour**, and a cut whose colour changes from its start to its end. On #014's copy the app's picture is within 0.3 of 255 of the engine's for all three. Not done, for later: areas that follow a moving subject, and Blackmagic RAW read directly (needs its SDK downloaded; until then the app says how to export it first).
- On branch `feat/color-and-speed` (on top of `feat/colour-areas`): **"color" in everything people read** (code names, routes and saved keys keep `colour`; `language.test.ts` checks the app's words), and the app opens and moves faster. On #014's copy: see "Speed".
- The website is rebuilt on the Synced Up brand kit (merged, `site/1-0-refresh`): booth/sync lockup, #111 / white / greys, one REC red, new pictures and drop video.
- The app, the Python package and the repos are all named BoothSync (PRs #71 to #75). Old `SETCUT_*` and `MULTICUT_*` names still work, and `~/.setcut` is copied into `~/.boothsync` once on first run.

## How 1.0.0 works, and what was decided
The screen rules are in `DESIGN.md`. What was measured is in [verification.md](verification.md#version-100). These are the parts that are easy to break or forget.

**Speed** (measured 2026-12-27 on #014's copy, 45 minutes, three cameras, this Mac)
- The first open after the app starts: the music row is drawn 1.0 s in (it was 7.5 s); opening again, 0.18 s (1.7 s). Zooming and sliding: the row's answer takes 2 to 10 ms, whatever the zoom (it was up to 1.2 s). The engine loads in 0.42 s (0.95 s).
- What takes long to work out is kept in `<app folder>/cache` (`engine/src/boothsync/kept.py`): the music row's summary, the room mic's score, its delay, the crowd at each drop, the path of the DJ. It can be deleted at any time. **Change the math of one and raise its `*_VERSION`**: `tests/test_kept.py` fails until you do.
- scipy is loaded when first called (`late.py`), never at the top of a module. PyInstaller sees only the imports in `late._bundled`.
- The app itself had no slow frames: step changes, zoom, sliding and playing all stayed under 34 ms a frame, so its one script file is not split up.
- The first answers still wait for each other in one Python process. Left as they are: the Export step's first mic-delay measurement (1.4 s, once per camera), and the first read of a new recording's sound.

**Screens**
- The edit screens fill the window and never scroll the page. One side panel, left or right. No bottom dock: it shrinks everything.
- One white button per screen. On Export it is Save as MP4, with Premiere and Resolve / Final Cut beside it (decided 2026-12-25).
- Drops stay red (`--rec`). Rows fold and resize. A row per camera shows on Cuts and in an open clip only; the other steps have one Cameras row, and only when something is wrong (decided 2026-12-27).
- `ui/src/styles/language.test.ts` fails on a typed icon or a raw font size.

**Cuts**
- The first cut makes itself. Four Looks (Smooth, Club, Hype, DJ focus), your own beside them, the detail under Fine-tune.
- `GENERATOR_VERSION` is 4, so a full-set edit made by an older version is made again on open. The seed and locked cuts are kept.
- Drops cut every 4 beats at Normal. `RATE["drop"]` in `engine/src/boothsync/edit/cadence.py` and `KIND_RATE.drop` in `ui/src/lib/editPanel.ts` change together.
- Undo gives the same cuts back: earlier cuts are kept in memory, 8 per project, and lost on restart.

**Sync**
- All check points lock to the same first arrival of the sound (`engine/src/boothsync/sync/arrival.py`). Clips under 70 s are matched by the sound itself first.
- Older projects line up closer by themselves on open (`engine/src/boothsync/api/tighten.py`, `engine/src/boothsync/sync/closer.py`): never a camera placed by hand, never more than 40 ms, cuts unchanged. Room sound isn't tightened.
- A clip whose music can't be heard isn't placed, and says so.

**Import**
- Files from two identical cameras stay two cameras: by serial number, else overlapping files, file numbers, then what the camera sees (`engine/src/boothsync/media/view.py`). Move to in a camera's Details fixes a wrong one.
- Import's undo lasts while the project is open. A song-map undo survives a restart (`edit/before` in the project, last 8).

**Previews**
- Log previews hold the picture as filmed. Every place that reads a frame of one with ffmpeg must add `preview_lut(rec)` (`engine/src/boothsync/camera_colour.py`), and every player a `ColourCanvas`. HDR and wide-colour previews are as filmed too, and are tagged as normal video, or the browser converts them a second time (`marked`). Ones made before that are made again by themselves when the project opens. `engine/tests/test_preview_is_export.py` holds the app and the MP4 together: a new kind of file goes in there.
- Previews from 1.0.3 and before have the colour in them, and stay as long as it is the right one.
- Cuts made before a camera has its preview aren't checked for black or blocked footage. The panel says so, and the cuts read as out of date once the check is in.

**Colour in**
- A file that names no YUV matrix is read as Rec.709 at HD and larger, Rec.601 below, in the preview and the export alike (`engine/src/boothsync/media/as_filmed.py`).
- `ColourMatch.version`: 1 is the match from before, kept as it was in projects that have it on; 2 is what turning it on gives now. On #014, scored on moments it wasn't fitted to (lower is closer), Pocket 3 to GOPRO 1: 25.9 with version 1, 17.4 with version 2.
- D-Log 2's curve isn't published by DJI and hasn't been checked on a real clip.
- Samsung Log goes through the five points in Samsung's paper. I-Log and OM-Log have no open formula, so they use the general conversion. All three say "Approximate".
- AV1 is read by the Mac's own decoder only (M3 and later): `read_args` in `engine/src/boothsync/media/ffmpeg.py` goes before `-i` for any original. A Mac without it is told to convert the file. Adding dav1d to `desktop/scripts/build-ffmpeg.sh` would cover the others.
- `MediaInfo.width` is the width a file is shown at; `Media.stored_size` is what it holds. For an editor, squeezed shapes other than 1440, 1280 and 960 wide HD leave the shape out, and that hasn't been opened in Premiere.
- DJI's parts are joined when they are numbered in a row, filmed the same way, the first is 3.5 GB or more and the next begins within 2 s of its end. Projects made before keep theirs apart.

**One colour engine**
- `engine/src/boothsync/grade.py` makes the table. Anything that changes a picture's colour goes in `values` there and in `key`, never in a filter beside it. Raise `VERSION` when its maths changes.
- The app asks for a table or a still by its name (`named`, `by_name`), so a late answer is never another look's.
- A JPEG made by ffmpeg needs `AS_JPEG` (`engine/src/boothsync/media/ffmpeg.py`): readers take a JPEG as Rec.601, whatever the video was.
- `engine/src/boothsync/media/working.py` is the wide space grades are made in (`grade_tools.py`).

**Colour out**
- HDR isn't offered. The first step of the colour (`_input` in `engine/src/boothsync/grade.py`) already brings all light under white, and every grade, look and preview is made on that. An HDR file would be the normal picture with an HDR label. It needs a second path through the whole table, a preview that shows HDR, and real HDR clips to check.
- Graded clips (`engine/src/boothsync/export/graded_clips.py`) hold their cut and half a second each side, no bigger than the set shows them. The name holds everything that changes the picture, so only changed clips are made again. Older ones are named in the export's warnings and never deleted. Raise its `VERSION` when what is written changes.
- A vignette is left out of graded clips and the export says so: it belongs to the frame, and there it would be cropped and zoomed with the camera's picture.
- Graded clips need the cameras' files to be there. Clips made before still serve while a drive is away (`graded.json` in the project).
- Opened in Premiere Pro 2027 on 25 s of #014: both timelines come in as cut, a colour file set as a GoPro clip's Input LUT and its graded clip agree within 0.5 of 255. Premiere reads those GoPro log files as plain Rec. 709, so "From camera original" is the folder to use. Its LUT menu copies the file into Adobe's own folder.
- A flash is mixed frame by frame (`light_filters`): ffmpeg's fade from white works in 8-bit RGB and shifted the whole cut.

**Areas, and a cut that changes**
- An area is a share of the camera's whole picture, not of the frame (`engine/src/boothsync/areas.py`, `ui/src/lib/areas.ts`: change both). Each has a whole table of its own, made with the area's light added, so it has the log's full light. They are laid over each other in order. Adding their changes up instead left the opposite colour where two crossed.
- Each area makes a 4K save slower: 8 s of a zooming shot took 10 s graded, 17 s with one area and 24 s with two (M5). The time the panel gives counts areas on the whole set and on cameras (`render_cost`), not those on a section or a cut. Its mask is sized as one grey layer: a change of format after a per-frame `scale` would hold it at its first size.
- Anything that moves clips on a timeline has to move `CutColour.over` with them (`slice_sequence`).
- A vignette isn't in graded clips, but areas are: they belong to the camera's picture.
- `Shot.grade_to` is the grade at a cut's end; Detail and the look stay those of the start. The two finished pictures are mixed, not the settings, in the app and in ffmpeg (`areas.eased`).

**The Colour step**
- `ProjectGrade.lights`: a camera's own settings are those of the longest stretch, and the others hold only the difference, so the Camera level means what it says. Moved or joined by hand, the stretches are kept until Auto grade is removed (`AutoGrade.lights_kept`). They aren't drawn on a camera whose Light is off or was put back to nothing (`ProjectGrade.unlit`, `grade.lit`).
- Auto grade's fit tries each control in steps before it fits by slopes: faces and cut-off pixels move its cost in jumps, and slopes alone stood still, so the answer changed with the set's length.
- Saved in the project as `grade` (`all`, `cameras`, `looks`) and `colour_files` (`project/grading.py`, `project/models.py`, `ui/src/api/types.ts`; change them together). Added LUTs are copied into the project's `colour` folder.
- While a control is dragged the app asks for a 33-point table (`POST /colour/draft`); what is saved is always 65.
- A graded camera goes to an editor with a `.cube` and no Lumetri numbers, so nothing is applied twice.
- Exports and "changed since export" use `grade.as_drawn(project, folder)`: the project with looks whose LUT file is gone taken off.
- The first Colour answer after the app starts takes about 7 s on #014: the match is measured again each time. Step 5 keeps it on disk.

**Track files**
- A track's tempo is searched over the whole range near the set's (`steady_beats` in `engine/src/boothsync/trackfiles.py`), never outside it. Before, two of #014's 12 tracks were read at 171 and 106 BPM and never placed.
- Files that play nowhere in the set are kept in `Tracklist.not_found` and named on the Tracklist card. They stay out of `tracks`, because the song map counts those.

**What a drop is**
- Aaron's definition: the chorus of the song, usually 2 to 3 in each. In a set, only the ones that are played count.
- A track file's own drop needs four bars without kick and bass (`file_drops`). A shorter or staged breakdown is only a hint (`Track.drop_hints`): it makes a drop where the set's analysis heard a full one within two bars. Hints alone added 4 to 12 false drops on #013.
- A drop only the file has needs the set's low end to lift there, or the DJ was mixing it out.
- With track files: #013 finds 23 of 23 confirmed drops with 2 extra, as before. #014 shows 20: two missed ones in, two false ones out. #014's have not been checked by ear.
- Tracks placed before this have no hints: add their files again.

**Top bar and Details**
- The bar is 48px. The Mac window buttons were moved down 4px to match (`desktop/src/main.js`), not yet seen in the Mac app.
- A camera's Details show each label above its value in five columns (`RecordingRow`).

**Follow the DJ**
- It keeps the body poses it finds and uses them to hold the DJ through a lean or a bend. People found by an older BoothSync are found again in the background when the project opens (`Services.refresh_people`); the old result serves until then.

**Export and colour**
- Every saved video and sound peaks at -1 dBTP or under. Loudness is Off by default, so a set keeps its music file's level.
- GP-Log and D-Log M conversions are fitted to the makers' files, and both stay "Approximate". The makers' files are in `.scratch/colour-r6/official/`, not in the repo.
- Replacing an export removes only the song posters that export wrote (`posters.json` in the project).
- Stem separation has a fixed seed: the same music gives the same analysis.

**Errors**
- A failed job says why from its `error_code`. `engine/src/boothsync/jobs/failure.py` and `ui/src/lib/errors.ts` change together.

- Raw engine text never reaches the screen: `plainDetail` in `ui/src/lib/errors.ts` passes only the engine's own sentences, which end like one. Write a new refusal as a sentence.

**When something breaks**
- `ui/src/shell/Crash.tsx` catches a screen that throws, `desktop/src/crash.js` a window whose page dies, freezes or doesn't load. A stopped engine keeps its own dialog (`onEngineExit` in `desktop/src/main.js`).

**Progress and time left**
- `ui/src/lib/timeLeft.ts` is the one rule. The engine gives each job `created_at`, `started_at`, `ended_at`, `work_s` (seconds of footage), `weight` (a 5.3K picture takes about twice a 4K one) and `then` (the jobs it starts when it is done).
- The shares in `STAGES` (`engine/src/boothsync/analysis/pipeline.py`) and the steps in `engine/src/boothsync/sync/service.py` are measured times. So are `MIX_S`, `GOES_S` and `JOIN_S` in `engine/src/boothsync/export/render.py` (a save's sound). Change them when a step gets faster or slower.
- Measured on #014 (43 min, M5), said against really left: analysis alone and Save M4A within about 40 s at any point, a clip saved as MP4 within a few seconds. A whole import reads half too long in the first half minute and about a quarter too long while the music analysis runs beside the previews, then about 10% off. A full-set MP4 wasn't timed end to end.
- Finding track files has the analysis's own worker, so it doesn't wait behind the previews.

**Tools for working on it**
- The `see-the-app` skill (`.claude/skills/see-the-app/`) runs a scratch engine on a copy of a project and takes pictures of every screen.
- A scratch copy of the Mac app: `desktop/README.md`, "For now: this Mac".

## Still open
- **Website extras** (same branch): each release also saves a 30-second finished vertical clip (`result.mp4`) and one clean still per camera (`cam-N.jpg`), adds the normal colour to log footage in the demo copy (the copy has its own preview files, cloned, so the source project is never written), and hides the job badge in pictures. `npm run downloads` (in `desktop/`) prints installer downloads per release; `npm run og` re-renders the link preview card `site/og.jpg`. The page's buttons use the `boothsync-releases` address; the update feed keeps `multicut-releases` on purpose (older copies accept only that).
- **Website demo set**: the pictures come from a copy of a three-camera set shown as "Friday Night Set" (`desktop/scripts/make-demo.py`, installed in `~/.boothsync-release/demo`). The source project must stay on this Mac: a release refuses to take pictures when any file is offline. A venue's "BPM614" banners are readable in the footage; swap the demo set if that matters. The page's camera-grid and phone crops are pixel positions in `site/site.css` (`.crop`): re-measure them if the Clips or Cameras screens move. The hero headline is the brand's one loud line, set in Anton (`site/fonts/Anton-Regular.woff2`, a Latin subset from Google Fonts, SIL OFL); everything else is Geist.
- **Update feed**: the short `notes` summary in 1.0.0's `latest.json` was cut in the middle of a word. Being fixed on the same branch.
- Two UI tests in `TimelineScreen.test.tsx`, and the Export tests, have each failed once in a full run and passed on the next. It looks load-dependent; the cause is not found.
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
- [ ] An AcoustID key, only if you want online track lookup (Chromaprint is already installed on this Mac).
- [ ] Apple Developer ID, only if you want a signed app (in-place updates, audit item #35).
- [ ] Repository settings the GitHub token can't change (see the end of `docs/audit-2026-11-22.md`).

## Not verified yet
- Exports opened in Resolve or Final Cut (FCPXML, drop-frame timecode, dip to white, position keys). The file passes Apple's FCPXML 1.8 rules as a translated copy; ours is 1.10.
- The small installer with the runtime pack, end to end. Until it is, releases ship the full installer.
- Detection was tuned on #013 only: score the next finished set with `cd engine && uv run python -m boothsync.score "<project folder>"`.

## Skipped on purpose
- Faster stem separation (cost a drop on #013).
- Mixed-tempo sets (no test set yet).

## Where to look
- `CLAUDE.md`: rules, checks, never touch `~/.boothsync` or `~/.setcut`.
- `DESIGN.md`: the screen rulebook.
- `docs/README.md`: every doc, with the user guide, the changelog and what was measured.
- `docs/audit-2026-11-22.md`: the last full audit, from before 1.0.
- `.claude/agents/release-check.md`: checks that a release went out right.
