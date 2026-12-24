# BoothSync: where it stands

Updated 2026-12-24. Read this first in any new session; update it when something below changes.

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
- **Left for Aaron to decide**: Export's white button is "Export to Premiere". A DJ with no editor would want "Save as MP4" there. DESIGN.md makes Premiere the main one, so this is a product call.
- **Drop pace, also yours to decide**: drops cut every 4 beats at Normal. If that feels frantic, `RATE["drop"]` in `engine/src/boothsync/edit/cadence.py` and `KIND_RATE.drop` in `ui/src/lib/editPanel.ts` change together.
- **New in round 3, say if you disagree**: drops are red (`--rec` #FF3B30) on the timeline and step bar; the timeline rows no longer change size per step; a delete confirm is red words, not a red fill.
- **Not done yet from the prompt**: save your own Look, per-section preview on your own footage, detection accuracy, and the tool spikes (Mediabunny, SAM 3, demucs-mlx, SongFormer, Premiere UXP).
- Two UI tests in `TimelineScreen.test.tsx` and the Export tests have each failed once in a full run and passed on the next: they look load-dependent, cause not found yet.

## Round 4: Aaron's list after trying round 3 (2026-12-24)
His notes, in his order. Tick when built and checked.
- [ ] Home: the whole project card opens the project. Continue is the white button for a returning user; one project shouldn't leave the screen empty.
- [ ] Import: the important details show without opening anything; advanced ones (log or not, frame rate, colour) sit under details. No dead space under the role chips.
- [ ] No sharp corners anywhere (the hover on a camera's details row had them).
- [ ] Sync: hard to understand and unclear why anyone would adjust by hand. Make it clear, easy, better laid out. No empty area beside the picture.
- [ ] Room sound from a separate audio file (his is a Zoom H5 Studio), mixed in like a camera's sound.
- [ ] "Continue to …" and "Watch drop" buttons: he doesn't like where they sit (Drops, Cuts, Motion).
- [ ] Drops panel: the line at the top reads as a stray line, not a progress meter.
- [ ] Timeline rows: drag to resize each one, double-click the bar to reset, collapse and reopen.
- [ ] Sections as accurate as possible: rekordbox-style phrase analysis and labels.
- [ ] With the video folded away, small leftover boxes show (Program and Cameras).
- [ ] Timeline zoom: a fit-width button, a fit-height button, and a slider for each.
- [ ] "Follow" is confusing: say what it does or remove it.
- [ ] Motion: smart presets plus full manual control: finer zoom amounts, more good-looking effects.
- [ ] Export: how colour works for log footage; check no useful option is missing.
- [ ] Clips: their own full page without the main timeline, edited apart from the main edit.
- [ ] Follow the DJ loses a DJ who moves around.
- [ ] Clip open at 1100: the camera label wraps. Drops count shows in three places.
- [ ] Jargon left: dB, LUFS and frame rates in tooltips, `brew install chromaprint`, "Sends fingerprints", the typed start time in H:MM:SS.mmm.
- [ ] About window and website still use Inter.
- [ ] Not checked yet: hover, pressed, error and loading states; failed and running jobs; first-launch welcome; Home with several projects; the real Mac app; keyboard focus and contrast now buttons have no outlines; panel dragging by Aaron.
- [ ] Flaky test: TimelineScreen "a focused handle takes ← and →" failed once in two full runs.
- [ ] From the first prompt: save your own Look; preview a Look on your footage; detection accuracy scored on #013; tool trials (Mediabunny, SAM 3, demucs-mlx, SongFormer, Premiere plugin).
- Decisions still his: red for drops (#FF3B30); Export's white button (Premiere or MP4); drop pace (4 beats); fixed timeline rows; a row per camera.

## Waiting on Aaron
- [ ] Polish pass: try the branch (try-list in the session's last message), then say whether to push and open the pull request.
- [ ] Premiere test: open an export in Premiere (needs your Adobe sign-in).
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
