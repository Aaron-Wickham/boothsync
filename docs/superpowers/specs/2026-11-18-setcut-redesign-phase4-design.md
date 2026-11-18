# SetCut redesign, Phase 4: Drops, Cuts, Motion on one timeline

Date: 2026-11-18. Builds on `2026-11-17-setcut-redesign-design.md` (parent spec, binding: §5 product model, §5.2 ladder, §5.3 rows, §8 Phase 4) and Phases 1–3. Records only the calls the parent spec leaves open. Inventory of what must keep working: `.design-steward/2026-11-17-ds-audit/timeline-inventory.md`. Mockups: the "Phase 4" row of https://claude.ai/artifact/EcgQPcccHC7AfTRRhWv2hz (built on the approved row-3 Cuts / Effects directions).

## Intent
The Timeline is the screen the user called "busy" and unclear. Split it into three focused steps over one shared timeline — find every drop, then the cuts, then the Motion effect — and make every cut and effect editable at any level, from the whole set down to one cut, always showing where a value comes from.

## Approaches considered (how to ship it)
- **Three PRs in order (chosen):** 4a steps + Drops, 4b Cuts + ladder, 4c Motion + Flash removal. Each is reviewable, testable and usable on its own; the ladder's engine model lands with Cuts and Motion reuses it.
- One PR as the parent spec says. About 4–5× the size of Phase 3, touching the largest screen (1,150 lines) and six engine features at once; one review can't hold it. *Cost of splitting:* three reviews and merges instead of one, and Motion keeps today's panel until 4c.

## Calls made (each with its cost)
1. **Routes.** `/p/:id/drops`, `/cuts`, `/motion`, `/clips` over one mounted Timeline screen; `/timeline` and `/timeline?step=` redirect to the matching route. The step bar's Drops/Cuts/Motion/Clips link there and get ✓: Drops when nothing needs a check, Cuts and Motion once an edit exists. ⌥3–6 keep working. *Cost:* bookmarks to `/timeline?step=` redirect once.
2. **Rows** (parent §5.3): Sections, Music, Cuts, Motion, Cameras. Each step lights its own rows and dims the others (never hides them); camera lanes collapse to one summary line outside Cuts. Drop lines run through every row. The Music row shows a frequency-coloured waveform (bass blue, mids orange, highs white) computed by the engine's peaks job with a 3-band filterbank (no stems needed).
3. **One side panel per step** replaces today's three (TimelineSide, ShotInspector, Edit/Clips tabs):
   - **Drops:** walks drops one at a time — "Drop 2 of 6", "▶ Hear it, from 2 bars before", "✓ Yes, it's right", "◀ 1 bar earlier / 1 bar later ▶", "Not a drop, remove it", Next — then the "All drops" list with status (Confirmed / Needs a listen / Found). Selecting a song or section shows today's song-map tools (split, merge, rename, move beat 1, boundaries) in the same panel; Re-run analysis and Reset edits stay in the ⋯ menu. "Show suggested drops (n)" and "Show beat warnings" toggles in the transport bar. D adds a drop at the playhead.
   - **Cuts:** the ladder (call 5).
   - **Motion:** the ladder for Motion (4c).
   - **Clips:** today's clip list (list, add, rename, delete, jump) as the panel.
4. **Strips.** Drops: "6 found, 1 needs a check. Play each drop and confirm it." (amber: "▶ Play Drop 2"). Cuts: "331 cuts on the beat. Watch a drop; change what you don't like." (amber "▶ Watch Drop 2"; "Make the cut" when no edit exists). Motion: "Motion zooms in and out on every cut, bigger on drops." Clips: "Pick 15–60 s around a drop. Clips get their own edit later." One amber each. Steps never block: with unconfirmed drops, the Cuts strip says "1 drop still needs a check · Go to Drops".
5. **The ladder** (parent §5.2), shown as crumbs "Editing: Whole set › All drops › Drop 2 › Cut 47", each a button. Click empty timeline = whole set; a section = that section; a cut = that cut; ⇧-click or drag = a range ("Applies to 3 sections"). The kind level is reached from a section's crumb or a "Section types" list on the whole-set panel. Every value says where it comes from ("Cut every 8 beats · from all drops", "Custom for Drop 2 · All drops: 8 · ↺ Reset"). A section, song or cut with its own setting gets a small amber dot. Changing a level that has more specific settings beneath asks inline: "Drop 4 has its own setting (every 4 beats). [Change it too] [Keep Drop 4's]".
6. **What Cuts can set.** Whole set: Energy (Calmer / Normal / Faster), camera mix, re-roll. Song / kind / section / range: "Cut every N beats" (Auto, 2, 4, 8, 16, 32; builds: "Speed up into the drop: 16 → 2 beats"), camera mix, re-roll. Cut: length (± 1 beat, or drag an edge, snapped to beats), split at playhead, merge with next, camera, lock/unlock, re-roll. **Every hand edit to a cut locks it**; re-roll skips locked cuts and says how many stay.
7. **"Why it cut"** shows on hover and focus of a cut, and in its panel: "On the drop", "Every 8 beats in Drop 2", "Held through an unclear beat", "Camera ran out of footage".
8. **Transport** gains visible ↶ Undo / ↷ Redo; one undo history still spans song map, edit and clips. The video stays on top in every step (Program / Cameras switch unchanged).
9. **Flash removal (4c):** engine `EffectKind = "motion"` only; saved settings and edits drop `flash` on load (the existing removed-kinds validator pattern); effects re-placed (salt bump). No UI, copy or test mentions Flash afterwards.
10. **Keys:** every key in `TIMELINE_SHORTCUTS` keeps working. ⇧C moves between the Clips step and the last other step (was: Clips tab). The `?` sheet is grouped by step.

## Engine work (by PR)
- 4a: 3-band master peaks (low/mid/high per bucket) in the peaks job and API.
- 4b: shot ops (set length / move a cut edge with the neighbour absorbing, split at time, merge with next; undoable; each locks what it touches); song- and kind-level cut rate and camera mix (precedence section › kind › song › whole set; a range writes to sections or cuts); "why it cut" reasons in words per shot.
- 4c: kind- and song-level Motion, per-shot Motion override (on/off, strength); Flash removed with migration.

## Left to the builder
File split of `TimelineScreen.tsx`, exact row heights per step within DESIGN.md, filterbank cutoffs, data shapes for the new levels following `edit.ts` / `useEditActions` / engine patterns, Tour copy.
