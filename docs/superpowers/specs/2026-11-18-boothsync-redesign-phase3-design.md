# BoothSync redesign, Phase 3: Sync review

Date: 2026-11-18. Builds on `2026-11-17-boothsync-redesign-design.md` (parent spec, binding, §8 "Phase 3") and Phases 1–2 on `main`. Records only the calls the parent spec leaves open. Audit: `.design-steward/2026-11-17-ds-audit/ux-audit-sync-review.md` (issue numbers #1–#12 below). Mockups: the "Phase 3" row of https://claude.ai/artifact/EcgQPcccHC7AfTRRhWv2hz.

## Intent
For each flagged recording, a DJ listens, nudges if needed, and accepts — without reading a chart. A camera with no audio can be lined up by eye. Nothing done by hand is ever lost by a reflex click (the P0).

## Approaches considered (screen layout)
- **Keep the list + one side panel, reorder the panel (chosen).** Table on the left, the inspector on the right, but the inspector leads with Listen → Nudge → Accept and folds the forensic tools. Keeps today's keyboard model, frozen row order, tests and the stale-not-blank loading.
- One recording at a time, full width (a wizard: "1 of 3 · Next"). Most guided, but hides the overview of what's left and breaks ↑↓ row navigation.
- Table only with an expanding row. Too cramped for the frame and waveform.

## Calls made (each with its cost)
1. **Strip and the one amber button.** While anything needs a listen, the strip says "N recordings need a listen. Play each one; if it sounds like one track, accept it." with no amber of its own: the inspector's **Accept as synced** is the screen's one amber button. When nothing is left, the strip's amber is **Continue to Drops**. Running or never-synced recordings gate Continue with a visible reason ("2 recordings are still syncing, about 3 min") (#9). *Cost:* the amber moves between strip and panel as the state changes.
2. **Inspector order:** header (camera · file · status) → one how-to line → camera frame → **Listen** row (Play/Stop, plus "◀ Earlier" / "Later ▶" nudges: 1 frame outside, fine 10 ms inside) → waveform (Beats view) → **Accept as synced** (amber) → **Fine-tune ›** (folded: Start/Middle/End, the check-points strip, zoom, view mode, Loop, Reset nudge, Sync this recording again) → **Details ›** (folded: how sure, drift, check points used, the offset as numbers) (#2, #5, #10).
3. **Real "Undo accept"** (P0, #1). Engine `POST /sync/{rec}/unaccept` puts back exactly what accept changed (status back to Needs a listen, the accepted overlaps it added removed), keeps offset and nudge, bumps `decision_rev`. Allowed only on a result whose last decision was an accept. The Accepted notice: "Accepted. [Undo] · Next to review: GOPRO 2 · GX010025 ›". No confirm needed: undo is itself reversible. *Cost:* a new engine field remembering the pre-accept state.
4. **"Next to review ›"** appears after Accept, Undo, Set offset, and in the empty "all checked" state as "All checked. Continue to Drops" (#7). ⇧N stays.
5. **Plain words.** Table columns: Camera · Recording · Status · Starts · Check. "Starts" is a short sentence ("1:04.7 before the master"). "Check" is the first reason in words or "Sounds right". ppm, drift, confidence and windows move to Details as "How sure: 95%", "Drift: 1 frame over the set", "Spots checked: 51 of 63" (#3, #4). The check-points strip is titled "Spots to check along this recording" with the legend "On the line = agrees · above or below = doesn't · faded = you've listened". Nudge readout: "Moved 2 frames later" (#8).
6. **Status labels on this screen:** "Needs a listen" (was Needs review), "Line up by hand" (was Needs offset), "Synced", "Set by hand", "Syncing…", "Not synced", "Sync failed". The step bar, tab title, `h1` and the Timeline's links say "Sync" (not "Sync review"). *Cost:* the Timeline keeps "Needs review" in its own copy until Phase 4.
7. **"Mark the moment" for a camera with no audio** (#6), offered first: 1. "Step this camera to something you can see happen — a clap, a hand on the deck." (camera frame with its own scrub bar and ◀ ▶ frame steps) 2. "Move the master to where you hear it." (master scrub) 3. **These line up** (amber). Typed offsets fold under "Type an offset instead ›". No drift is estimated. *Cost:* the camera scrub is a new control (a `TimeBar` bound to the camera time).
8. **Failures and retries** (#11, #12): sync failures use `plainJobError("sync", …)` with Details; the preview frame's failed slate gets "Try again"; Audition errors are plain. One retry wording: "Try again". "Proxy" stays a word in Details only; the slate says "Couldn't load the preview."
9. **Header button "Re-run sync"** becomes "Sync all again…" (confirm counts the nudges and offsets it keeps) and "Sync all" when nothing has run (Also found).
10. **Accessibility fixes:** Audition's accessible name follows its visible label ("Play" / "Stop") with `aria-pressed`; segmented and jump buttons get `--hit-min`; disabled controls show a local reason.
11. **Tour (4 cards)**, registered in Help as "Show the Sync tour": the list ("Everything that needs you is at the top"), Listen ("Play: master on the left ear, this camera on the right"), Nudge ("Earlier or later until it sounds like one track"), Accept ("When it sounds right, accept. You can undo it.").

## Engine work
- `POST /api/projects/{id}/sync/{rec}/unaccept` and a `SyncResult.pre_accept` (status + accepted_overlaps before the accept), cleared by any later decision.

## Left to the builder
Component split of `SyncInspector.tsx`, exact plain mapping for drift, the camera scrub implementation, Tour copy within the Voice rules.
