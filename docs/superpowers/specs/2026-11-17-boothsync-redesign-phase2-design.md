# BoothSync redesign, Phase 2: shell, Projects home, Import

Date: 2026-11-17. Builds on `2026-11-17-boothsync-redesign-design.md` (the parent spec, binding) and the Phase 1 design system (PR #2). This doc only records the calls the parent spec leaves open, plus the exact scope. Mockups: row 4 of the design canvas, https://claude.ai/artifact/EcgQPcccHC7AfTRRhWv2hz

## Intent
Make the frame around every screen, the Projects home and Import read as one guided app: a step bar showing where the set stands, one sentence and one button saying what to do next, and no dead ends on Import (a broken recording can always be removed or skipped).

## Scope (parent spec §8 Phase 2, plus the audit `ux-audit-shell-projects-import.md`)
- App bar: logo, six-step bar on `StepTrail`, jobs Popover, a Help menu (shortcut sheet, tour).
- `NextStepStrip` on Projects and Import, one primary action each.
- Projects: EmptyState, the New project Dialog fixes, rows that are one link each.
- Import: Remove recording (engine + confirm), Continue skips failed recordings, warning buttons at `--hit-min`, GP-Log in plain words and changeable, readable failures (plain line + Details), sync % labelled, stuck recordings get a "Start them" action, first-run Tour.
- Voice on these screens: one "Try again" (drives keep "Check again"), plain words.
- Phase 1 follow-ups: Tour vs ⇧J, Popover repositions on scroll and resize, `modalOpen()` folded into `topLayerOpen()`.

Non-goals: the shared Timeline, focus modes and step done-states for Drops/Cuts/Motion (Phase 4); Sync review changes (Phase 3); project rename/delete on Home (needs engine work; left as a known gap).

## Approaches considered (Import layout)
- **Single column, strip on top (chosen).** Master audio card, then one card per camera; the readiness bar becomes the sticky NextStepStrip with the counts under it; Project format folds into a "Project format ›" Disclosure in the master card. Keeps today's structure and test selectors.
- Side panel (master + format on the right, cameras on the left). Matches the Timeline's shape, but Import has no single selected subject for a panel to be about, and it halves the width of the recording rows, which already squeeze failure text.
- Wizard (one step per page: master, then each camera). Most guided, but hides the overview a DJ needs while proxies build for 10 minutes.

## Calls made (each with its cost)
1. **Step bar.** Import, Sync, Drops, Cuts, Motion, Clips. Drops/Cuts/Motion link to `/p/:id/timeline?step=drops|cuts|motion`; the step named in the query is current (Drops by default). Clips links to `?step=clips`, which opens today's Clips tab. ✓ marks: Import when ready, Sync when nothing needs a listen or an offset. Sync keeps its live count badge and accessible name ("Sync, 2 need attention"). ⌥1–6 go to the six steps (⌥1–3 still go where they went). *Cost:* until Phase 4, Drops, Cuts and Motion open the same screen, and they never show ✓ (the shell doesn't load the analysis or the edit).
2. **"Sync review" is called "Sync" in the step bar and on buttons** ("Continue to Sync"), per the parent spec's step names. *Cost:* tests asserting the old label are updated.
3. **One primary on Import, owned by the strip.** The strip's action is the next thing: Choose master audio → Add camera → Start them (stuck) → Continue to Sync. The same buttons stay in the cards but as secondary. *Cost:* the next action appears twice (strip and card).
4. **Continue skips failed recordings** like offline ones, with the note "1 failed recording skipped · See the jobs list". *Cost:* a DJ can reach Sync with a camera missing a recording; the note and the jobs badge say so.
5. **Remove recording** from a row ⋯ menu, confirmed: "Remove GX010044 from Cam 2? BoothSync forgets this recording and stops its jobs. The file on disk is not touched." Engine: `DELETE /api/projects/:id/recordings/:recId` cancels its live jobs, drops its sync result and re-runs that camera's same-camera review. No undo. *Cost:* bringing it back means adding the file again.
6. **Stuck recordings** ("2 recordings aren't being processed.") get "Start them": a new engine endpoint `POST /api/projects/:id/recordings/:recId/process` queues whatever is missing (a proxy, else a sync).
7. **GP-Log in plain words:** "Looks like GP-Log, the flat, grey-looking GoPro picture. Is it?" [Yes, it's GP-Log] [No, normal colour], with the hint "Your answer rebuilds this recording's proxy (a few minutes)." After a choice: "Colour: GP-Log, set by you · Change ▾" (GP-Log / Normal colour / Let BoothSync decide). Buttons are `--hit-min` (24px) tall, 8px apart.
8. **Failures:** the proxy and sync cells show only the Failed badge and "Try again"; the reason is a full-width line under the row ("✕ Couldn't make the proxy: the file looks cut short. It may not have finished copying.") with a "Details" disclosure holding the raw engine text. Common ffmpeg errors are mapped to plain lines.
9. **Sync confidence reads "91% sure".**
10. **"Proxy" stays.** It's used across the app and in tests; the parent spec's jargon list doesn't include it. *Cost:* one technical word remains on Import.
11. **Help menu.** The app bar's "?" becomes "Help ▾": Keyboard shortcuts (?), and on Import "Show the Import tour". The `?` key is unchanged. The shortcut sheet is split into "This screen" and "Everywhere"; project keys aren't listed on Home.
12. **Projects strip.** With projects: "Pick up where you left off." primary "Open #012 …" (the newest online project), secondary "New project". With none: an EmptyState ("Make one project per set, on the drive with your footage.") with New project as the primary. Each row is one link (stretched); ↑↓ move focus between rows.
13. **New project Dialog.** The example moves to a hint ("For example: #013 Panorama Bar"); Create stays disabled with its reason shown under it ("Give the project a name to create it."); "Use default folder" resets a chosen folder; New project is disabled while the engine is lost, with the reason.
14. **Import Tour** (4 cards): Master audio, A camera card, the next-step strip, the jobs button. Seen-state per screen in localStorage; replay from Help.
15. **Camera "Motion" field** gets an InfoTip ("How steady this camera is. BoothSync uses it to judge shaky footage; it isn't the Motion effect."). This is the InfoTip that needs the Popover repositioning fix.
16. **Role and Motion get more options; Role is also creatable** (user, after the mockups: "either add more options or make them creatable").
    - Role presets: Wide, Decks, DJ face, Crowd, Booth side (`booth`), Behind the DJ (`behind_dj`), Other, then "New role…", which types a name of the user's own (trimmed, up to 40 characters). Roles typed in this project are offered for every camera in it. The engine's `Role` becomes a string: the presets keep their place in the edit's tie-break order (new ones after Crowd), and a custom role ranks like Other. *Cost:* a custom role means nothing to the edit beyond its name.
    - Motion presets: Fixed (tripod or stand), Handheld or moving (`mobile`), Gimbal or stabilised (`gimbal`, new). Motion isn't creatable: BoothSync must know how steady the camera is to judge shake, so each option maps to a shake weight (fixed 1.0, gimbal 0.7, mobile 0.4). *Cost:* gimbal's 0.7 is a first guess; editing a camera's Motion re-generates its edit, as today.
    - Saved projects need no migration: old values stay valid.

Also folded in from the audit: shortcut sheet scrolls (A1); project load error gets "Back to projects" (A5); unknown route says "There's nothing at this address." (A6); no stray title skeleton (A7); camera name heading is no longer a click target (C8); PathInput errors are announced (C9); the paste-a-path field folds behind "Paste a path…" once a camera has footage, labelled per camera (C10); Remove camera mentions running jobs (C11); offline notice hides while the engine is lost.

## Left to the builder
Exact component splits, the ffmpeg error map, Tour copy wording within the Voice rules, CSS class reuse.
