# BoothSync: where it stands

Updated 2027-01-01. Read this first in any new session; update it when something below changes.

## Now
- **A whole event with several sets** (asked for and approved 2027-01-01; three pull requests, in order: split, start screens, one set's settings for the others). One long mixer file and cameras that ran all night are imported and synced once; the **Sets** step marks each DJ's set and makes a normal project of each.
  - **Part 1, splitting** (`feat/event-split`): `Project.event` and `Project.from_event` in `models.py`; rules in `event.py`, one set's project in `event_split.py`, the routes in `api/event.py`, job kind `split`. The screen is `ui/src/screens/SetsScreen.tsx` with `lib/eventSets.ts` and `lib/useEvent.ts`.
  - **Part 2, starting and the Projects home** (`feat/event-start`, on part 1): New set (`N`) and New event (`E`), the first launch's two panels, Import's "Is there more than one set in here?" over 2 h 30 min, and an event as one card with its sets (`lib/homeList.ts`, `screens/home/`). The project list sends each event's sets (`ProjectSummary.event`).
  - **Part 3, one set's settings for the others** (`feat/event-apply`, on part 2): `carry.py` (pure; every project field is listed as copied or staying, and a test fails for a new field in neither), `api/carry.py`, `UseOnSets.tsx`, `useCarry.tsx`. Cuts stay as they are (`keep_cuts`), a move made by hand on Sync goes along to the same moment of the night, and each set looks for its own changes of room light in the background (job kind `light`). What was there before is in the set's `edit/carried.json`, which is what Undo reads. Only the last copying can be undone.
  - A set's music is its own file (FLAC, or WAV for float) with up to 5 minutes of its neighbors on each side; previews are cloned or hard linked. Its clock starts at the set (`set_clock.py`, `ui/src/lib/setClock.ts`): every time shown goes through `shown`, every time typed through `typed`. Cuts are made from the whole file, so moving an edge never changes one.
  - Checked with a made-up 11-minute night in Chrome (`ui/e2e/events.e2e.ts`): four cameras, one that stopped and one that began late; the frames of every set are what its cameras filmed. **No real event has been through it, and nothing in the packaged app.** Try last night's on a copy first.
- **360 cameras**, going out as **v1.0.91** (2026-12-31, by hand; #173, #174 and #175). Asked for on 2026-12-30, mockup approved.
  - First: 360 MP4s with up to eight angles each. An angle is a normal `Camera` whose recordings have a `view`; the others of a 360 camera point at its first with `angle_of` and share its files, sync and one 3840-wide preview (`engine/src/boothsync/angles.py`, `media/sphere.py`; `ui/src/lib/sphere.ts`, `components/Sphere.tsx`, `screens/AnglesScreen.tsx`). Editors get a flat file for every 360 cut. Checked on made-up 5.7K files only: no real 360 file has been through it.
  - Second: aiming. `Camera.follow` and `Shot.aim` (hold, follow, move); where a view is at any moment is worked out by `engine/src/boothsync/aim.py` and `ui/src/lib/aim.ts`, which must change together (so must `sphere.py` and `sphere.ts`). The DJ is looked for in the 360 preview by a job (`sphere_follow.py`, kind `follow`) and can be picked by hand. A view that turns is cut from the raw frames on the chip (`media/turning.py`); a still one by ffmpeg. The screen and the saved frame were compared in seven places, with a color area following the DJ: they agree.
  - Third: Insta360's `.insv` files read directly. `media/insv.py` reads the lens notes at the end of the file (three layouts: both lenses beside each other, two tracks, two files), `media/seam.py` makes both pictures meet at the join, `media/turning.py` puts them together, for the preview and for every save. `MediaInfo.lenses` holds the numbers; a recording of two files lists the first one and finds the second through `lenses.other` (`sphere.all_files`). Checked on made-up files only (`engine/tests/two_lenses.py`, a room whose color is known in every direction). **No real `.insv` has been through it: try a one-minute file from each camera first.** Not done: steadying (FlowState), Insta360's own I-Log curve, joins that adapt to how close things are. On this Mac an 8K recording's preview takes about as long as the recording. A made-up set of two such cameras went from import to a full save, an upright clip and the files for Premiere: every cut showed what it should.
- "Look up online" for song names stays as it is (Aaron, 2026-12-31): off unless someone adds a key.
- Going out as **v1.0.88** (2026-12-30, by hand; #170, #171 and the frame count): a save counts the finished video's frames from its index (`frames_missing` in `export/render.py`) and says so beside the video when they differ from the edit's. The website's privacy page and terms. And cuts that don't load are said once. The open panel (Cuts, Motion or a clip's) says it with Try again; the Cuts row does only when no open panel can. `failInPanel` in `TimelineScreen.tsx` decides. Seen on a copy of #014 at both sizes. Side panels were measured there with long names: every label fits, and what scrolls is the open preset tiles, so nothing was changed.
- **v1.0.85** is out (2026-12-30, by hand; both release repos, the installer, the website and this Mac checked): a failed "Re-cut this clip" is said once. The clip panel says it; the Cuts row does only while that panel is collapsed, and its Try again re-cuts (before, it only read the edit again). `ClipStep.failError` tells that failure from a later one, which still reads "Not saved". Seen on a copy of #014 at both sizes.
  - The website, asked for by Aaron from an iPhone: no version line under the download buttons (What you need and the release notes say it), no REC line over the app, the wordmark in "Download booth/sync", and on a phone the app's pictures whole and inside the margins (no longer their left part, edge to edge).
- Before it: **v1.0.84** (2026-12-30, by hand with `--force`, #163 to #167): Auto grade and Match color find a white wall a camera shows as cream (Match color as version 3: a project already matched keeps its match), the website's design pass on desktop and phone, and a failed Re-cut all said while To check is open. Checked after: both releases, the update feed under both names, the installer's checksum, the live website at 1440 and 390, and this Mac's copy (1.0.84, installed; not opened yet). No engine download.
  - The website: the app is on the first screen, one clips section after the drops, sizes and spaces as tokens at the top of `site/site.css`, everything pressed is 44px or more. On a phone the download button is "Send to my Mac" (the share sheet); tried in Chrome as an iPhone, not on a real one.
  - The log says `the download page is on 1.0.N` when the files are pushed: GitHub takes up to about two minutes more to show them.
- Then **v1.0.79** (2026-12-30, #152 to #162: the fix list below, all eight items, and the audit's fixes). Checked after: both releases, the update feed under both names, the installer's checksum, the live website with new pictures at desktop and phone width, and this Mac's copy (1.0.79, installed; nobody has worked in it yet). No engine download this time.
- Any merge to main goes out as a release within a day, docs too ("Small fixes and improvements behind the scenes"), and everyone presses Open Anyway for it. Let a docs-only pull request wait for the next real change.
- Then **v1.0.67** (2026-12-30, #150, the session fixes below; 1.0.66 went out the same morning with #144 to #149). Before them: **v1.0.52** (2026-12-29), the December audit's fixes, all of them. A full review found about 630 things; pull requests #110 to #130 fixed nearly all. The findings and what happened to each are in two files kept out of the public repo, in this Mac's checkout: `docs/audit-2026-12-28.md` and `docs/audit-ledger-2026-12-29.md`. What people notice:
  - Cuts are made again once on open (`GENERATOR_VERSION` 5): a locked cut in one song no longer changes other songs, drops open on the DJ camera, and the grid follows a tempo change. The engine is downloaded again once.
  - A project whose files moved can be pointed at them (Locate). Settings has a default Look. More than six cameras fit on Color and in the camera menu. Sound can be saved without a camera. Long names show whole. A button that is off says why. Open Recent shows at once.
  - An editors' export waiting on graded clips finishes on any screen. Export opens at once on a new project. An engine that is stuck or won't start says so and can be restarted.
- **Merged 2026-12-29 and 30, released together on 2026-12-30 (the log has the number)**: #144 (typing in a field no longer sets off menu shortcuts on a Mac, arrows always move the playhead after a click on a control, an off "Next" button says why on one line; the typing fix is unit-tested only, not yet tried in the packaged app) #145, clips: a clip's cut takes the color of the set's cut it sits in also when the clip starts late in that cut or was re-cut to another camera (`apply_cuts` and `placeColours` agree), and Clips › Select has Length (`POST /clips/length`, `add_drop` / `add_every_drop` take `seconds`). A bulk length change is undone from its toast, not with ⌘Z. #146, Auto grade: only the faces nearest the camera are judged (`NEAR` in `colour_samples.py`, `VERSION` 2), so the crowd in the dark behind the DJ no longer makes the leading camera get lifted and flattened; on #014 the Pocket 3 as leader went from highlights −45 to +1. #148, the side panels: see "Screens".
- **Connect an AI (#147, merged 2026-12-30)**: Settings › Connect an AI (off until turned on), a launcher an AI app starts (`~/.boothsync/ai/boothsync-mcp`, a shell script around curl; it answers "BoothSync isn't open" by itself), `POST /mcp` behind its own key (`AiGuard` in `local_guard.py`), 62 tools in `engine/src/boothsync/ai/` (35 until the 2026-12-30 session fixes). What an AI changes joins the Timeline's ⌘Z (`ai/steps.py`, `ui/src/lib/useAiSteps.ts`), in memory: gone when BoothSync closes. Try it with a real client: `engine/tests/mcp_client_check.py`. Checked on a scratch engine: no key and a wrong key get 401, a request from a web page 403, 35 tools listed, camera stills returned, a call through the launcher answered. The route also refuses by itself if the guard is missing. Not tried yet inside the AI apps themselves, nor in the packaged app, and a full-length video has not been saved through it. An AI cannot undo imports, sync, how a camera was filmed or a saved video. ChatGPT in a browser cannot connect, only its Mac app. The launcher waits for each answer by name: a bare `wait` once let its cleanup run early on the Linux check machine (never reproduced in 1,260 Linux launches).
- **The 2026-12-30 session fixes (#150, released as 1.0.67)**: everything found while redoing #014 through the AI hookup; the list is `docs/session-bugs-2026-12-30.md` (this Mac only).
  - **Sync** opens on "All cameras" (`components/SyncAll.tsx`, `lib/syncAll.ts`): every picture plays with the music, Play from Start / Middle / End, "96% sure" beside In time, and Import's pill reads Next: Drops when nothing needs a look. Tried on a copy of #014: the three pictures ran together. Nobody has listened to it: the music with the room sound mixed in is unheard.
  - **Connect an AI: 62 tools.** Songs, sections, single drops, bars, the tracklist, `hear_spot` (reads the analysis, plays nothing), room sound, taking a project off the list or footage out (no tool deletes a file), cut pace per section, Keep sharp and single Motion numbers, Detail, light for one stretch, color files and presets, every export setting, the watermark, clip start, end and fades, pictures up to 3840 wide with a crop. Tried through a real client on a made-up set (about 50 calls). Only in pytest: `light_at`, `change_room_light`, `match_color`, `set_tracklist`, `move_recording`, `save_preset`, `change_color_files`, `use_color_preset`, `change_work`. Never run: Auto grade on real footage through it, `find_moved_files`, `set_music`, `fix_bars`, `change_save_line`, `set_framing` with follow, `save_files` for clips' editor files, posters and graded clips. Still only in the app: app-wide defaults, the SoundCloud and look-up keys, renaming or deleting saved presets, freeing the stem cache, typing an exact sync position. The tool list is about 82 KB.
  - **Color**: GoPro's own GP-Log file ("Creative") flattens strong colored light (62% of saturated test colors clipped, ours 10.5%; `colour_flat.py`). The camera card says so with **Use BoothSync's conversion**; Color warns after Auto grade ("loses detail in strong blue light around 4:52", `GET /colour/flat`). No "tame this color" control yet: it needs the engine's math, the live preview and the exported tables changed together.
  - **Cuts and Motion**: a lone hero camera opens every drop (two cameras: most of them), Booth side counts as a hero (`GENERATOR_VERSION` 6, cuts made again once); "About 8 beats"; Keep sharp allows 4% (`SMALL_ZOOM`); the aim keeps the head in frame (effects cache v12).
  - **Sections**: a breakdown or build over a full low end becomes a groove, verse or drop (`analysis/phrases.py`, worked out on read, `ANALYSIS_VERSION` stays 4.2). Score on a copy of #014, before and after: drops 14 of 21 and songs 8 of 11 both times; sections 89 to 90. On #014 three labels changed (29:31 and 35:30 build to verse, 30:38 breakdown split into groove and breakdown). The score does not judge labels.
  - **Also**: Import's top bar stays when the page scrolls; an upload copy of the master is not offered as room sound; track files get cleaner names (saved names don't change); the watermark starts top right on upright videos and says which videos it is on; Export says why "0 s" is off.
- **The fix list of 2026-12-30, released as 1.0.79** (`docs/fix-list-2026-12-30.md`, this Mac only; eight items out of the #014 edit):
  - #152: Space plays and pauses whatever has the focus, except a text field (`ui/src/lib/playKey.ts`, the only place that listens for it); a click leaves no focus ring, Tab still shows one (`lib/focusRing.ts`, `data-keys` on the page); room between Color's warning boxes. Checked in Chrome on a copy of #014 on all eight steps; not in the packaged app.
  - #153: Export is the last step, after Clips, and a page without a timeline (`components/ExportScreen.tsx`, `ExportPicks`, `ExportClips`, `ExportEnds`, `ExportSaving`; rules in DESIGN.md "Export: what to save, how, and the save"). Pick the full video, clips, or both; one set of settings for every clip (Aaron's choice); one Save (`POST /export/render/batch`, clips first, one `batch` in the export queue) and its progress on the same page. Save all clips left the Clips page, Add to queue left Export (a clip's panel still has it). Tried on a copy of #014 with long names at both sizes: two clips saved for real, the full set only up to its settings; the failed, waiting and full-set-under-way views were seen with made-up queue answers. The website's Export and Clips pictures still show the old screens.
  - #154: the ruler (28px, black, times centered over ticks), each song its own block, and Snap (`lib/snap.ts`, `components/SnapGrid.tsx`, the button in the transport and `G`; rules in DESIGN.md "Transport"). Tried on a copy of #014 with long names at both sizes, on Drops, Cuts, Color and an open clip; not in the packaged app. Two things seen there and left for the audit: at 1100px Color's bar takes two lines (it did before Snap), and a very long project name is cut off in the top bar once Drops has a count.
  - #155: **To check**, one list of everything the app is unsure about: a count in the app bar, flags in a row under the ruler, and a list in the side panel with the buttons that fix each (rules in DESIGN.md "To check"; `Project.checked` keeps "It's fine"). It replaces Color's own warning boxes and the red count on the Sections head. #014 has six: a soft zoom, song 2, two cameras in blue light, two long cuts. Not found by anything yet, so not in the list: cameras too dark to use and zooms that jump. Every button tried on a copy of #014; Line it up and Use BoothSync's conversion have nothing to act on there, so only the unit tests cover what lists them.
  - #156: **speed**, measured on a copy of #014 in Chrome on this Mac (M5), before and after. Pictures a second while dragging: the whole set 9 to about 21, 43 s in view 21 to 56, 11 s in view 21 to 56. Playback: 8% of frames dropped to none, with the picture within about 20 ms of the music. A click still takes 65 to 70 ms to show its picture with the whole set in view, about 30 zoomed in. Not in the packaged app, not on a slower Mac.
    - Three causes. A drag asked for a picture every 50 ms and threw away the unfinished one: now each camera waits for its last picture (`PlaybackController.scrub`), and cameras not on air move less often. The music file was seeked on every move: now once, when it is let go (`MasterClock.dragTo`). Playback steered with the playback rate, and every rate change costs Chromium 13 ms and frames: now the rate is never touched, and a camera more than 20 ms out makes one small jump (`keepTime`). **Never steer a video with `playbackRate`.**
    - Previews are as they were: 960 wide, 4 Mbit/s, a keyframe every half second. One 46-minute GoPro takes about 9 minutes, two run at a time, so #014's three take 18 to 19. Three at once would take about 12 (estimated from 3 minutes of each); Aaron left it as is.
    - With Snap on, a close drag shows 2 to 3 pictures a second: it moves from beat to beat. Meant that way.
  - #157, asked for by Aaron: one box for every typed number (`ui/src/ui/NumberBox.tsx`, rules in DESIGN.md "NumberBox"), the unit inside it. Looked at on Color, Motion and All settings at both sizes.
  - #158, asked for by Aaron: Color's Whole set / Camera / Section / This cut share the width evenly, and the "changed" dot no longer pushes a label aside (DESIGN.md, Segmented).
  - #159, asked for by Aaron: the website's step names and footer on a phone; its clip pictures are now pictures of their own (`clip-tile-*.jpg`, `clip-follow.jpg`, taken by `capture-site.js`) and no longer fixed crops of screenshots, which broke each time the app's layout moved; the SHA-256 is off the page (it stays in each release's notes).
  - The full UI audit is done (every step, home, Settings, All settings and an open clip at both sizes, on a copy with long names). Aaron approved one standard for every control, then the ten fixes it found.
  - #160: **one shape and one set of sizes** (DESIGN.md §5): 8px corners on everything you click or type in, 6px inside, round only for switches, sliders, dots and counts; 32 / 28 / 40 high; 12px sides; four text sizes (14 is gone). `language.test.ts` fails when a style drifts. The website keeps its pills. Looked at in Chrome; not in the packaged app.
  - #161: **the audit's ten fixes**: why Save is off is on the screen; a small open clip shows its camera's number only; Warn on clipping is in Color's View menu; flags take a press over 24px; unchecked drops are no longer repeated on Cuts and Motion; menus line up; changed clips are counted once; one Choose music button on Import; only presets that fit the shape; "1 beat". Looked at in Chrome at both sizes; not in the packaged app.
- **Next**: on #014, take GoPro's color file off, Auto grade again, look, save again; with his own AI app in the released app; Grade again on #014 and a look at the result; the side panels at 1100×700 still scroll on Export, Color and an open clip when names are long.
- **The release scripts were rewritten in #115 and #127** and 1.0.52 was their first run: every step passed. A release now runs the real-model tests on the weights that ship, before the app is built (the stem model is kept in `~/.boothsync-release/model-tests`).
- **New checks**: `cd ui && npm run e2e` drives the real app in Chrome against the real engine on a made-up set (sync offsets, shaders, preview against export, a saved video). `cd engine && uv run ruff check`. A React "act" warning or an unanswered request now fails a UI test. CI runs all of them (the Browser job is not a required check yet).
- **v1.0.59 is out** (2026-12-29, #135 to #142; numbers 1.0.53 to 1.0.58 went out together as it): drop detection finds 20 of 23 on #013 and 18 of 20 on #014 from analysis alone, up from 15 and 8 (`ANALYSIS_VERSION` 4.2, projects re-analyze once on open); librosa 1.0 and 27 smaller library updates, so the engine downloads again once; the LICENSE; the release signs in with its own token. Checked after: installer, engine pack, feed under both names, website and notes all right.
- **Reading the release log**: only `released 1.0.N` and `the download page is on 1.0.N` mean a release went out. `this Mac's BoothSync is on 1.0.N` is this Mac's own copy following main. A `--force` run started while the scheduled run holds the lock ends at once, without a word: look for `release 1.0.N from … (--force)` to see it started. The installer builder is told never to publish (`"publish": null`): with a token in the environment it tried to, and stopped 1.0.58's build (#142).
- **The release has its own GitHub token** (`~/.boothsync-release/github-token`, fine-grained, the two repos, Contents only, no expiry). Delete the file to go back to this Mac's login. The "Protect main" ruleset now requires every CI job, and Dependabot security updates are on.
- Before it: v1.0.31 (2026-12-28) and that day's v1.0.24 to v1.0.30; 1.0.25 and 1.0.28 were never sent. Numbers 1.0.32 to 1.0.51 were merges that went out together as 1.0.52. What users were told is in [CHANGELOG.md](../CHANGELOG.md).
- **Version numbers are 1.0.x**: `1.0.<merges to main since 1.0>`, counted from `a6f33f5` (`V1_BASE` in `desktop/scripts/auto-release.sh`). Older releases keep 0.1.x.
- Releases go out by themselves from this Mac, at most once a day, after a merge to main ([desktop/README.md](../desktop/README.md#main-released-once-a-day-the-auto-release)). It lives in `~/.boothsync-release`; log: `~/.boothsync-release/auto-release.log`. The script keeps the Mac awake while it runs; a closed lid on battery still stops it.
- **Full export settings are out** ([the design](superpowers/specs/2026-12-27-export-design.md)): one encoder for the whole video, presets, All settings, watermark, queue, shapes. Rounds 2 and 3 went out together, because presets without their window would have taken settings away. What was measured: [round 1](verification.md#export-round-1-one-encoder-for-the-whole-video), [rounds 2 to 6](verification.md#export-rounds-2-to-6-presets-watermark-queue-and-shapes).
- **Color is drawn on the graphics chip** (`desktop/native/color/main.swift`, `engine/src/boothsync/export/color_chip.py`): ffmpeg draws a piece without color, `boothsync-color` puts it through the table, then it goes into the one encoder. A piece with areas, detail or a color that changes goes the old way. If the chip fails, the save starts over without it, and the engine leaves it alone until the app restarts. The sound is made while the picture is drawn. #014 in full: 19:33, about half the old time ([measured](verification.md#color-on-the-graphics-chip)).
- Clip cards stay 9:16 whatever shape the clips are saved in. The editors' files (Premiere, Resolve, Final Cut) are always the set's own shape, and 9:16 for a clip.
- **Open: x264 or not.** Aaron has 30 blind pairs to judge. It would be slower and brings the GPL with it.
- Also next is the real #014 video: its 20 drops haven't been checked by ear (look at 16:12, 21:14, 30:27 and 35:28 first).
- **The repo is public** (2026-12-27), so GitHub's checks run for free. Main changes only through a pull request: no direct pushes, force-pushes or deleting, for Aaron too (ruleset "Protect main"). Outsiders' pull requests run no checks until approved. Secret scanning, push protection, dependency alerts and private security reports are on. Never commit real people's pictures, footage or private details (the website's demo set is the one exception). There is no license file, so nobody may reuse the code.
- **Decided by Aaron (2026-12-29)**: the code is public to read with all rights reserved ([LICENSE](../LICENSE)); the people in the website's pictures and videos have said OK; the music in `drop.mp4` and `result.mp4` stays. The privacy page and terms (`site/privacy.html`, `site/terms.html`), approved 2026-12-30 with syncedupmedia@gmail.com as the public contact. The privacy page lists every time the app goes online: a new request in the code has to be added there and to "What goes online" in the user guide.
- **Auto grade is on for everyone** from 1.0.17 (`BOOTHSYNC_AUTO_GRADE=0` takes it away). Aaron left the blind ranking to Claude: 18 of 20 for Auto grade, 1 for the original, 1 the same (it needed 15). It never turned club light white, but colors came out 10 to 25% less strong: if people call it washed out, look there first. It was never compared with Premiere's Auto.
- Everything people read uses **American spelling** ("color", "analyzing", "canceled"); code names, routes and saved keys keep `colour`. `ui/src/styles/words.test.ts` (the app, its menus, the website), `language.test.ts` beside it and `engine/tests/test_language.py` check it.
- The website (`site/`) is on the Synced Up brand kit: booth/sync lockup, #111 / white / grays, one REC red, Geist Mono camera labels, the hero headline in Anton. It lists eight steps, Color included.
- The app, the Python package and the repos are all named BoothSync (PRs #71 to #75). The old `MULTICUT_*` names of the release settings still work.

## How 1.0.0 works, and what was decided
The screen rules are in `DESIGN.md`. What was measured is in [verification.md](verification.md#version-100). These are the parts that are easy to break or forget.

**Speed** (measured 2026-12-27 on #014's copy, 45 minutes, three cameras, this Mac)
- The first open after the app starts: the music row is drawn 1.0 s in (it was 7.5 s); opening again, 0.2 s (1.7 s). Zooming and sliding: the row's answer takes 2 to 10 ms, whatever the zoom (it was up to 1.2 s). The engine loads in 0.42 s (0.95 s).
- What takes long to work out is kept in `<app folder>/cache` (`engine/src/boothsync/kept.py`): the music row's summary, the room mic's score, its delay, the crowd at each drop, the path of the DJ. It can be deleted at any time. **Change the math of one and raise its `*_VERSION`**: `tests/test_kept.py` (the code) or `tests/test_kept_answers.py` (what comes out, for every `*_VERSION`) fails until you do.
- scipy is loaded when first called (`late.py`), never at the top of a module. PyInstaller sees only the imports in `late._bundled`.
- The app itself had no slow frames: step changes, zoom, sliding and playing stayed under 34 ms a frame (one of 50 ms the first time the Color step opens), so its one script file is not split up.
- The first answers still wait for each other in one Python process. Left as they are: the Export step's first mic-delay measurement (1.4 s, once per camera), and the first read of a new recording's sound.

**The color work, as measured** (2026-12-27, this Mac, copies of #014 and #013)
- Playing #014's two 5.3K GoPros and 4K Pocket 3 from their own files: no dropped frames, also with two previews being made. Three cameras also play with a grade and a scope with none dropped, and a dragged control is drawn in about 50 ms. Slower Macs are not measured.
- The saved MP4 is within about 1 of 255 of the app's picture; areas, curves by color and a cut that changes within 0.3; graded clips at most 0.7 off on average.
- Auto grade: the gap to the camera the others match went from .082 to .063 (GOPRO 1) and .099 to .067 (POCKET 3) on #014, .065 to .025 on #013. About 28 s the first time, 10 to 13 s after.
- The room's light changes once in #014, at 4:52. GOPRO 1 is .038 from the camera it matches before it and .063 after (one grade for the whole set: .085), POCKET 3 .051 and .068. #013 has no change.
- #014 at 4K, estimated: ProRes about 283 GB; graded clips about 314 GB in 1 h 47 min.
- Only GP-Log and D-Log M are checked on real clips. The app says so for every other log.

**Screens**
- The edit screens fill the window and never scroll the page. One side panel, left or right. No bottom dock: it shrinks everything.
- One white button per screen. On Export it is Save MP4, with Add to queue under it and Premiere and Resolve / Final Cut under More.
- Every side panel is one line per setting, opened in place, one at a time (`ui/Rows.tsx`, DESIGN.md §8).
- Drops stay red (`--rec`). Rows fold and resize. A row per camera shows on Cuts and in an open clip only; the other steps have one Cameras row, and only when something is wrong (decided 2026-12-27).
- `ui/src/styles/language.test.ts` fails on a typed icon or a raw font size.

**Cuts**
- The first cut makes itself. Four Looks (Smooth, Club, Hype, DJ focus), your own beside them, a line under it for each thing a Look is made of.
- `GENERATOR_VERSION` is 5 (4 until the December audit), so a full-set edit made by an older version is made again on open. The seed and locked cuts are kept.
- Drops cut every 4 beats at Normal. `RATE["drop"]` in `engine/src/boothsync/edit/cadence.py` and `KIND_RATE.drop` in `ui/src/lib/editPanel.ts` change together.
- Undo gives the same cuts back: earlier cuts are kept in memory, 8 per project, and lost on restart.

**Sync**
- All check points lock to the same first arrival of the sound (`engine/src/boothsync/sync/arrival.py`). Clips under 70 s are matched by the sound itself first.
- Older projects line up closer by themselves on open (`engine/src/boothsync/api/tighten.py`, `engine/src/boothsync/sync/closer.py`): never a camera placed by hand, never more than 40 ms, cuts unchanged. Room sound isn't tightened.
- A clip whose music can't be heard isn't placed, and says so.

**Import**
- Files from two identical cameras stay two cameras: by serial number, else overlapping files, file numbers, then what the camera sees (`engine/src/boothsync/media/view.py`). Move to in a camera's Details fixes a wrong one.
- Import's undo lasts while the project is open, and covers cameras, files, room sounds and a whole set folder. The music has none. A song-map undo survives a restart (`edit/before` in the project, last 8).

**Previews**
- Log previews hold the picture as filmed. Every place that reads a frame of one with ffmpeg must add `preview_lut(rec)` (`engine/src/boothsync/camera_colour.py`), and every player a `ColourCanvas`. HDR and wide-color previews are as filmed too, and are tagged as normal video, or the browser converts them a second time (`marked`). Ones made before that are made again by themselves when the project opens. `engine/tests/test_preview_is_export.py` holds the app and the MP4 together: a new kind of file goes in there.
- Previews from 1.0.3 and before have the color in them, and stay as long as it is the right one.
- Cuts made before a camera has its preview aren't checked for black or blocked footage. The panel says so, and the cuts read as out of date once the check is in.
- **No unit test can compile a shader** (`liveColour.ts`, `detail.ts`): one that fails leaves the app without color and only the Color step says so. After touching them, open that step in the real app. `shaders.test.ts` catches a renamed output; the website's capture stops if color can't be drawn. The capture needs the graphics chip: never `disableHardwareAcceleration` there.

**Color in**
- A file that names no YUV matrix is read as Rec.709 at HD and larger, Rec.601 below, in the preview and the export alike (`engine/src/boothsync/media/as_filmed.py`).
- `ColourMatch.version`: 1 is the match from before, kept as it was in projects that have it on; 2 is what turning it on gives now. On #014, scored on moments it wasn't fitted to (lower is closer), Pocket 3 to GOPRO 1: 25.9 with version 1, 17.4 with version 2.
- D-Log 2's curve isn't published by DJI and hasn't been checked on a real clip.
- Samsung Log goes through the five points in Samsung's paper. I-Log and OM-Log have no open formula, so they use the general conversion. All three say "Approximate".
- AV1: the Mac's own decoder where the chip has one (M3 and later), else dav1d inside the app's ffmpeg (`desktop/scripts/build-ffmpeg.sh`). `read_args` in `engine/src/boothsync/media/ffmpeg.py` goes before `-i` for any original. `BOOTHSYNC_AV1_IN_SOFTWARE=1` tries it as an M1 would.
- `MediaInfo.width` is the width a file is shown at; `Media.stored_size` is what it holds. For an editor, squeezed shapes other than 1440, 1280 and 960 wide HD leave the shape out, and that hasn't been opened in Premiere.
- DJI's parts are joined when they are numbered in a row, filmed the same way, the first is 3.5 GB or more and the next begins within 2 s of its end. Projects made before keep theirs apart.

**One color engine**
- `engine/src/boothsync/grade.py` makes the table. Anything that changes a picture's color goes in `values` there and in `key`, never in a filter beside it. Raise `VERSION` when its math changes.
- The app asks for a table or a still by its name (`named`, `by_name`), so a late answer is never another look's.
- A JPEG made by ffmpeg needs `AS_JPEG` (`engine/src/boothsync/media/ffmpeg.py`): readers take a JPEG as Rec.601, whatever the video was.
- `engine/src/boothsync/media/working.py` is the wide space grades are made in (`grade_tools.py`).

**Color out**
- HDR (`engine/src/boothsync/media/hdr.py`): each cut is drawn as the normal picture, then one more table undoes the roll-off of its bright parts (`working.from_picture`) and writes HLG in BT.2020, normal white at 75%. So every grade, curve and look counts, and it can't differ from the preview below white. It goes through ffmpeg, never the graphics chip, so it is slower. Fades, flashes and the watermark come after it. The preview stays normal.
- Graded clips (`engine/src/boothsync/export/graded_clips.py`) hold their cut and half a second each side, no bigger than the set shows them. The name holds everything that changes the picture, so only changed clips are made again. Older ones are named in the export's warnings and never deleted. Raise its `VERSION` when what is written changes.
- A vignette is left out of graded clips and the export says so: it belongs to the frame, and there it would be cropped and zoomed with the camera's picture.
- Graded clips need the cameras' files to be there. Clips made before still serve while a drive is away (`graded.json` in the project).
- Opened in Premiere Pro 2027 on 25 s of #014: both timelines come in as cut, a color file set as a GoPro clip's Input LUT and its graded clip agree within 0.5 of 255. Premiere reads those GoPro log files as plain Rec. 709, so "From camera original" is the folder to use. Its LUT menu copies the file into Adobe's own folder.
- A flash is mixed frame by frame (`light_filters`): ffmpeg's fade from white works in 8-bit RGB and shifted the whole cut.

**Areas, and a cut that changes**
- An area is a share of the camera's whole picture, not of the frame (`engine/src/boothsync/areas.py`, `ui/src/lib/areas.ts`: change both). Each has a whole table of its own, made with the area's light added, so it has the log's full light. They are laid over each other in order. Adding their changes up instead left the opposite color where two crossed.
- An area that follows the DJ (`Area.follow`: where their head was when it was put there) is shifted by how far they have gone since (`engine/src/boothsync/follow.py`, `goneBy` in `ui/src/lib/areas.ts`). The way is sent to the app after the tables (`grade.packed`, `parseCube`). A long recording's own files each start at 0, so a player's time goes through `recordingTime` and a save's through `Media.starts`. On a held frame it stands still (`drawn_on` in `render.py`). When the way the tables are sent changes, raise `PACKED` in `liveColour.ts`: the app keeps them for good. Where nobody has been looked for, the area stands still; turning it on looks on every camera it is drawn on.
- Each area makes a 4K save slower: 8 s of a zooming shot took 10 s graded, 17 s with one area and 24 s with two (M5). The time the panel gives counts areas on the whole set and on cameras (`render_cost`), not those on a section or a cut. Its mask is sized as one gray layer: a change of format after a per-frame `scale` would hold it at its first size.
- Anything that moves clips on a timeline has to move `CutColour.over` with them (`slice_sequence`).
- A vignette isn't in graded clips, but areas are: they belong to the camera's picture.
- `Shot.grade_to` is the grade at a cut's end; Detail and the look stay those of the start. The two finished pictures are mixed, not the settings, in the app and in ffmpeg (`areas.eased`).

**The Color step**
- `ProjectGrade.lights`: a camera's own settings are those of the longest stretch, and the others hold only the difference, so the Camera level means what it says. Moved or joined by hand, the stretches are kept until Auto grade is removed (`AutoGrade.lights_kept`). They aren't drawn on a camera whose Light is off or was put back to nothing (`ProjectGrade.unlit`, `grade.lit`).
- Auto grade's fit tries each control in steps before it fits by slopes: faces and cut-off pixels move its cost in jumps, and slopes alone stood still, so the answer changed with the set's length.
- Saved in the project as `grade` (`all`, `cameras`, `looks`) and `colour_files` (`project/grading.py`, `project/models.py`, `ui/src/api/types.ts`; change them together). Added LUTs are copied into the project's `colour` folder.
- While a control is dragged the app asks for a 33-point table (`POST /colour/draft`); what is saved is always 65.
- A graded camera goes to an editor with a `.cube` and no Lumetri numbers, so nothing is applied twice.
- Exports and "changed since export" use `grade.as_drawn(project, folder)`: the project with looks whose LUT file is gone taken off.
- The first Color answer after the app starts takes about 7 s on #014: the match is measured again each time. Step 5 keeps it on disk.

**Track files**
- A track's tempo is searched over the whole range near the set's (`steady_beats` in `engine/src/boothsync/trackfiles.py`), never outside it. Before, two of #014's 12 tracks were read at 171 and 106 BPM and never placed.
- Files that play nowhere in the set are kept in `Tracklist.not_found` and named on the Tracklist card. They stay out of `tracks`, because the song map counts those.

**What a drop is**
- Aaron's definition: the chorus of the song, usually 2 to 3 in each. In a set, only the ones that are played count.
- A track file's own drop needs four bars without kick and bass (`file_drops`). A shorter or staged breakdown is only a hint (`Track.drop_hints`): it makes a drop where the set's analysis heard a full one within two bars. Hints alone added 4 to 12 false drops on #013.
- A drop only the file has needs the set's low end to lift there, or the DJ was mixing it out.
- With track files: #013 finds 23 of 23 confirmed drops with 2 extra, as before. #014 shows 20: two missed ones in, two false ones out. #014's have not been checked by ear.
- Without track files (`ANALYSIS_VERSION` 4.2, against the drops as they were before the change): #013 went from 15 to 20 of 23, #014 from 8 to 18 of 20, none false (the same on #014 with its stems separated again). What was wrong was the proof asked for, not the hearing: all but one of the missed ones were already possible drops. The rules are in `analysis/structure.py`'s first lines.
- A drop whose exact beat is unsure is shown now, at the grid's bar line and marked "timing is a guess"; the cut still holds through it. All four such drops on #013 were real.
- Still missed: 13:33, 25:26 and 26:49 on #013, 21:14 and 35:28 on #014. 13:33 follows a two-bar break, 35:28 is the bass coming in as the kick leaves, and at the other three the bass comes back while the kick hardly stopped, which is not a drop at 3:40, 18:42 and 21:20 on #013. They stay possible drops.
- A score compares with the project's own drops, and a found drop nobody answered counts as right. To compare two versions, take the truth from the drops before the change. #014 has no answers at all: its truth is what its track files say.
- `engine/tests/test_analysis_synthetic_sets.py` holds made-up tracks with known drops, and what a DJ does with the lows, which is not one.
- Tracks placed before this have no hints: add their files again.

**Top bar and Details**
- The bar is 48px. The Mac window buttons were moved down 4px to match (`desktop/src/main.js`), not yet seen in the Mac app.
- A camera's Details show each label above its value in five columns (`RecordingRow`).

**Follow the DJ**
- It keeps the body poses it finds and uses them to hold the DJ through a lean or a bend. People found by an older BoothSync are found again in the background when the project opens (`Services.refresh_people`); the old result serves until then.

**Export and color**
- Every saved video and sound peaks at -1 dBTP or under. Loudness is Off by default, so a set keeps its music file's level.
- GP-Log and D-Log M conversions are fitted to the makers' files, and both say "Tested". GoPro's own file flattens strong colored light far more than ours, so the app says so when it is used. The makers' files are in `.scratch/colour-r6/official/`, not in the repo.
- Replacing an export removes only the song posters that export wrote (`posters.json` in the project).
- Stem separation has a fixed seed: the same music gives the same analysis.

**Errors**
- A failed job says why from its `error_code`. `engine/src/boothsync/jobs/failure.py` and `ui/src/lib/errors.ts` change together.

- Raw engine text never reaches the screen: `plainDetail` in `ui/src/lib/errors.ts` passes only the engine's own sentences, which end like one. Write a new refusal as a sentence.

**When something breaks**
- `ui/src/shell/Crash.tsx` catches a screen that throws, `desktop/src/crash.js` a window whose page dies, freezes or doesn't load. A stopped engine keeps its own dialog (`onEngineExit` in `desktop/src/main.js`).

**Progress and time left**
- `ui/src/lib/timeLeft.ts` is the one rule. The engine gives each job `created_at`, `started_at`, `ended_at`, `work_s` (seconds of footage), `weight` (a 5.3K picture takes about twice a 4K one) and `then` (the jobs it starts when it is done).
- The shares in `STAGES` (`engine/src/boothsync/analysis/pipeline.py`) and the steps in `engine/src/boothsync/sync/service.py` are measured times. So are `MIX_S`, `GOES_S` and `JOIN_S` in `engine/src/boothsync/export/render.py` (a save's sound, which only shows when it takes longer than the picture). Change them when a step gets faster or slower.
- Measured on #014 (43 min, M5), said against really left: analysis alone and Save M4A within about 40 s at any point, a clip saved as MP4 within a few seconds. A whole import reads half too long in the first half minute and about a quarter too long while the music analysis runs beside the previews, then about 10% off. A full-set MP4 wasn't timed end to end.
- Finding track files has the analysis's own worker, so it doesn't wait behind the previews.

**Tools for working on it**
- The `see-the-app` skill (`.claude/skills/see-the-app/`) runs a scratch engine on a copy of a project and takes pictures of every screen.
- A scratch copy of the Mac app: `desktop/README.md`, "For now: this Mac".

## Still open
- **Auto grade and cameras that don't match (#014)**. Measured 2026-12-30 on a copy, on the same spots of the wall behind the DJ in GOPRO 1 and the Pocket 3 (both see it, neither moves). The Pocket 3 was filmed in D-Log M, not in its standard profile as this said before.
  - Room light: fixed. The Pocket 3 shows the white wall as cream, `grey_walls` asked for a grey one, so it found none and the warmth was never set. It now also takes one warm near-white over most of the lit picture (`_warm_white`). Gap on the wall 18.0 before, 4.9 after (delta E 76); club light and #013 come out the same.
  - Match color has the same fix, as match version 3 (`white_wall` in `colour_match.py`, used by both): room light 6.4 to 4.8 against GOPRO 1, club light 23.0 to 22.5. A project already matched keeps its match until it is turned on again.
  - Club light: 15.3 after Auto grade, 32.5 without. What is left goes by the color of the light, not by time.
  - Tried and not built: one fixed color mix for the Pocket 3 (linear light, 3 by 3), fitted on #014 and tried on #015 (same room and cameras) through the whole of Auto grade. With GOPRO 2 leading, the wall went 24.4 to 12.8 on #015 but 15.5 to 16.8 on #014, faces got no closer, and red and pink light turned orange, which the GoPros show as red and pink. A mix fitted on club light alone also tints a room in ordinary light. Another try has to keep reds, so it needs more than one mix, and a color chart filmed by both cameras under each light would say more than a wall does.
  - Ruled out: judging by the same surface in place of the whole frame (16.6), and the cameras' auto white balance as the reason the gap moves (all three were on it, but their logs explain almost nothing of that). It may still set how big the gap is: in both sets most of the club gap is one color balance, and room light doesn't need it. Filming with the white balance locked would tell.
- **Website extras**: each release also saves a 30-second finished vertical clip (`result.mp4`) and one clean still per camera (`cam-N.jpg`), adds the normal color to log footage in the demo copy (the copy has its own preview files, cloned, so the source project is never written), and hides the job badge in pictures. `npm run downloads` (in `desktop/`) prints installer downloads per release; `npm run og` re-renders the link preview card `site/og.jpg`. The page's buttons use the `boothsync-releases` address; the update feed keeps `multicut-releases` on purpose (older copies accept only that).
- **Website demo set**: the pictures come from a copy of a three-camera set shown as "Friday Night Set" (`desktop/scripts/make-demo.py`, installed in `~/.boothsync-release/demo`). The source project must stay on this Mac: a release refuses to take pictures when any file is offline. A venue's "BPM614" banners are readable in the footage; swap the demo set if that matters. The page's camera-grid and phone crops are pixel positions in `site/site.css` (`.crop`): re-measure them if the Clips or Cameras screens move. The hero headline is the brand's one loud line, set in Anton (`site/fonts/Anton-Regular.woff2`, a Latin subset from Google Fonts, SIL OFL); everything else is Geist.
- #013's section labels: Aaron to listen (the listening page in `.scratch` is gone; make it again first).
- Resolve and Final Cut aren't installed: that export has never been opened in either.
- Follow the DJ: a dive close to the camera in flashing light and one very fast bend are still a guess (GOPRO 1 on #014 at 2:30, 25:23 and 25:30 of the recording).
- Identical cameras: two files with following numbers from two different spots stay one camera (it could be one camera that was moved). Fixed by hand on Import.
- Short clips: tested in two rooms only. A clip over a silent part of the music file can't be placed by sound. An echo about 3 dB louder than the direct sound still wins.
- The limiter works on nearly every kick of #014's master (2 s held by more than 1 dB). Nobody has listened to it.
- Not pressed in the Mac app: Hide Others, Show All, Services, quitting while a job runs.
- For later in Color: Blackmagic RAW read directly (needs Blackmagic's SDK and a real clip; until then the app says how to export it first).
- I-Log has only a general conversion until Insta360's paper is read.
- Tool trials (the report in `.scratch` is gone): demucs-mlx later, Mediabunny later, SAM 3 no, Premiere plugin later.

## Waiting on Aaron
- [ ] **Look up online** (AcoustID) can't work as it is: their FAQ says short snippets can't be identified, and that is all it sends. From 2027-01-01 a lookup also needs a user key, which BoothSync doesn't ask for. Take it out, or leave it (it is off without a key).
- [ ] Private names in old git history. Not in today's files; they sit in 10 old commits. Taking them out means rewriting all of main and force-pushing (the ruleset and Claude's rules both refuse it), and GitHub Support has to purge the copies every pull request keeps. Aaron asked for it on 2026-12-29; it was not done.
- [ ] The stem model's weights. Their author says they are "provided only for scientific purposes" (Demucs issue 327). The licenses pages now quote that. The clean fix is a stem model with a clear license: analysis answers would change, so it needs its own scoring on #013 and #014.
- [ ] PyTorch 2.16 (Dependabot will offer it again): it moves the beat tracker's raw output by up to 0.0002. Compare on the real stem weights and re-check the unused-module list in `engine/packaging/boothsync-engine.spec` before taking it.
- [ ] Check #014's drops by ear, then make its video.
- [ ] Short log clips from any other camera (Canon, Nikon, Panasonic, Sony, Insta360, newer DJI), to check their color by eye.
- [ ] Listen to #013's section labels.
- [ ] A color chart filmed by every camera in club light with the white balance locked, to correct the Pocket 3 there.
- [ ] Open a Resolve / Final Cut export in one of those apps, if you can get one.
- [ ] Bluetooth clap test, so audio-delay compensation can be turned on.

## Not verified yet
- From the December audit's fixes: the whole new cut watched end to end; a big tempo change on a real set; the Mac menu's camera list and Locate's file picker in the packaged app; the new screens with a real screen reader.
- Exports opened in Resolve or Final Cut (FCPXML, drop-frame timecode, dip to white, position keys). The file passes Apple's FCPXML 1.8 rules as a translated copy; ours is 1.10.
- The engine's download on somebody else's Mac. On this one, the public 1.0.27 installer, opened with nothing set up, fetched it from GitHub and was ready in 24 s.
- AV1 on a real M1 or M2. This M5 was told to decode without its chip.
- HDR on an HDR screen, and from a real HDR camera (HLG or PQ). #014's GoPro log was checked by numbers.
- Detection was tuned on #013 and #014: score the next finished set with `cd engine && uv run python -m boothsync.score "<project folder>"`.

## Skipped on purpose
- With two cameras, the song after a locked one can swap its camera order. The two only take turns, so it falls back in after one longer shot. Another rule would make everyone's cuts again.
- A color file can be undone until the app restarts, as every other undo.
- From the audit, tried and left: cameras split evenly (the best trial took time from the DJ camera for almost no gain); sound-only M4A and MP3 encoded up to 4 times (each try is a different file); `TimelineScreen.tsx` stops at about 1,200 lines; the big test files and DESIGN.md are not split.
- Faster stem separation (cost a drop on #013).
- A "Report a Problem" button: reports go to public GitHub issues, and a log with one name missed would be public. Help > Show Logs is there.
- Dropping librosa (about 175 MB of the engine): it feeds the music analysis, so drops would need scoring again, and everyone would download the engine again, for a download made once.
- A switch for the update check: the app can't update itself, so people would stay on old versions without knowing.
- Mixed-tempo sets (no test set yet).

## Where to look
- `CLAUDE.md`: rules, checks, never touch `~/.boothsync` or a real project.
- `DESIGN.md`: the screen rulebook.
- `docs/README.md`: every doc, with the user guide, the changelog and what was measured.
- `docs/audit-2026-11-22.md`: the full audit from before 1.0. The December 2026 one is in two local files (see Now).
- `.claude/agents/release-check.md`: checks that a release went out right.
