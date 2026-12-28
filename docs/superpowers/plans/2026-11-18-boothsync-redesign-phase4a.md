# BoothSync redesign Phase 4a (steps + Drops first) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split today's Timeline into step routes over one mounted screen (Drops, Cuts, Motion, Clips), make Drops the first job (Found / Maybe / Missed one?), and give the Music row a frequency-coloured waveform. Cuts and Motion keep today's controls in their step panels until 4b/4c.

**Architecture:** One `TimelineScreen` mounted under a layout route for `drops|cuts|motion|clips`; a `step` value from the URL selects the side panel, the strip and which rows are lit. Pure helpers (`dropsWalk.ts`, `stepRows.ts`) own the Drops lists and row emphasis. Engine adds banded peaks, a "not a drop" song-map edit and "missed drop" moments.

**Tech Stack:** React 19 + TS + Vite, vitest + Testing Library (ui); FastAPI + pydantic + numpy + pytest via uv (engine).

**Spec:** `docs/superpowers/specs/2026-11-18-boothsync-redesign-phase4-design.md` (calls 1–4, 8, 10 and the 4a engine line) on the parent `docs/superpowers/specs/2026-11-17-boothsync-redesign-design.md` §5.1, §5.3, §8 Phase 4. Inventory of what must keep working: `/Users/aaronwickham/Documents/GitHub/boothsync/.design-steward/2026-11-17-ds-audit/timeline-inventory.md`. Mockups: the "Phase 4" row of https://claude.ai/artifact/EcgQPcccHC7AfTRRhWv2hz (P4Drops, P4DropsMaybe, P4DropsMissed are approved; the Cuts/Motion boards are for 4b/4c).

## Global Constraints
- `cd ui && npx vitest run && npx tsc -b && npm run build`; `cd engine && uv run pytest -q`. All pass at the end of every task that touches that side.
- Tests never touch `~/.boothsync`. Old-copy tests are updated in the same commit as the copy, never deleted to pass. The Timeline test files (`TimelineScreen`, `SongMap`, `SongMapEditing`, `EditControls`, `EditPreview`, `EffectsControls`, `ClipBank`) must keep passing; roles, names and test ids they rely on stay unless a task changes them deliberately.
- Every key in `TIMELINE_SHORTCUTS` keeps working, except ⇧C, which now moves between the Clips step and the last other step. Keys gate on `topLayerOpen()`. One undo history (song map, edit, clips) stays.
- Use `ui/src/ui/` primitives (NextStepStrip, Tabs, Disclosure, Button, Tour/useTour) and Phase 2–3 helpers (`useHelpTour`, `describeError(…, { plainOnly })`). No new dependencies.
- Exactly one `.btn.primary` per screen state (the open tour's Next is the accepted exception).
- Voice: plain words; "Try again"; no jargon outside Details.
- Commit after each task; messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus
1. Switching steps keeps playback, the playhead, zoom and undo history (the screen is not remounted). (Task 3 test.)
2. "Not a drop" on a maybe, then ⌘Z: it's back on the Maybe list; after a re-analysis the dismissal still applies (time-keyed). (Tasks 1, 4.)
3. Old links: `/p/:id/timeline`, `/p/:id/timeline?step=clips` land on the right step. (Task 2.)
4. A project with no analysis yet, or analysis running: the Drops panel shows the state plainly and nothing crashes; Missed one? with no low-band data shows only the skip buttons and D. (Task 4.)
5. The banded waveform request fails or is unavailable: the Music row falls back to today's single-colour waveform. (Task 3.)

---

### Task 1: Engine — banded peaks, "not a drop", missed-drop moments

**Files:** `engine/src/boothsync/media/waveform.py`, `engine/src/boothsync/api/media.py`, `engine/src/boothsync/project/models.py` (AnalysisOverrides), `engine/src/boothsync/analysis/effective.py` (op + apply + view), the analysis API/view module that serves `GET /api/projects/{id}/analysis`; tests in `engine/tests/` beside the existing waveform / analysis-effective / api-analysis tests. UI types/client: `ui/src/api/types.ts`, `ui/src/api/client.ts` (+ `client.test.ts`).

**Interfaces — Produces:**
- `GET /api/projects/{id}/waveform?source=master&start&end&points&bands=1` → `{"peaks": [...], "bands": {"low": [...], "mid": [...], "high": [...]}}` — each band `points` floats in [0, 1], the bucket's RMS of that band normalised by the request's loudest bucket across all bands. Bands: low < 150 Hz, mid 150–2000 Hz, high > 2000 Hz (on the 8 kHz decode). Without `bands`, unchanged.
- `AnalysisOverrides.drops_dismissed: list[DropRef]` (default empty); op `{"op": "dismiss_possible", "t": float}` and its inverse via the existing undo/`restore` path. A dismissed possible drop gets `dismissed: true` in the effective view (it stays a possible drop; it is not removed). A dismissal re-snaps by time like other overrides; promoting a dismissed one clears the dismissal.
- Effective view gains `missed: [{ t: float, bar: int, song_id: str | null }]`: downbeat times where the low band's 2-bar mean rises ≥ 2× over the previous 8 bars and stays up ≥ 4 bars, not within 8 bars of any drop or possible drop; at most 8, loudest jump first. Computed from the stored analysis features where available (reuse the stems/filterbank features the analysis already has; if none, empty list).
- TS: `WaveformResult.bands?: { low: number[]; mid: number[]; high: number[] }`; `api.waveform(…, { bands: true })`; `EffectiveDrop.dismissed: boolean`; `AnalysisView` effective `missed: MissedMoment[]`; `SongMapOp` union gains `dismiss_possible`.

- [ ] Tests: band math on a synthetic signal (a 60 Hz tone gives low ≈ 1, high ≈ 0; a 3 kHz tone the reverse); `bands` absent → old shape; dismiss op → `dismissed: true`, undo restores; dismiss survives a re-analysis stamp change at the same time; promote clears it; `missed` on a synthetic analysis with one bass jump away from drops → one moment, and none when a drop is within 8 bars; client builds `bands=1`.
- [ ] Run FAIL → implement → PASS; full suites. Commit "Engine: banded master peaks, not-a-drop edit, missed-drop moments".

### Task 2: Step routes and the step bar

**Files:** `ui/src/App.tsx`, `ui/src/lib/steps.ts` (+ test), `ui/src/shell/AppFrame.tsx` (⌥3–6), `ui/src/lib/title.ts`, `ui/src/screens/TimelineScreen.tsx` (read `step` from the route instead of `?step=`; keep the Edit/Clips tab state derived from it), `ui/src/lib/shortcuts.ts` (`shortcutsFor` by step). Tests: `steps.test.ts`, `shell.test.tsx`, `TimelineScreen.test.tsx`.

**Interfaces — Produces:** routes `/p/:id/drops|cuts|motion|clips` all render one `<TimelineScreen step={…}/>` under a layout route so it stays mounted across steps; `/p/:id/timeline` → `/p/:id/drops`, `/p/:id/timeline?step=X` → `/p/:id/X` (replace). `type TimelineStep = "drops" | "cuts" | "motion" | "clips"`; `useTimelineStep(): TimelineStep`. `projectSteps` hrefs point at the new routes; Drops ✓ when `dropsProgress.done` (Task 4's `dropsProgress` from the analysis view, passed in when known; unknown → not done) and a count badge (to-do items) on Drops; Cuts and Motion ✓ when an edit exists (`hasEdit`, reported by the Timeline once it has loaded the edit; unknown → not done). The Timeline reports `dropsProgress` and `hasEdit` up to the shell through a small context (`TimelineStatusContext`) so the step bar can show them. Tab title per step ("Drops", "Cuts", "Motion", "Clips").

- [ ] Tests: each route renders the Timeline with the right step; redirects for Review Focus 3; switching step keeps the same screen instance (a mount counter / a stateful child keeps its state); ⌥3–6; titles; the ? sheet groups Timeline keys under the current step's heading with the transport keys "Everywhere on the timeline".
- [ ] Run FAIL → implement → PASS. Commit "Timeline: one screen, four step routes".

### Task 3: Rows lit per step, banded waveform, transport

**Files:** `ui/src/components/Timeline.tsx`, `Lane.tsx`, `Waveform.tsx` or the master-lane renderer, `ui/src/lib/useMasterPeaks.ts`, create `ui/src/lib/stepRows.ts` (+ test), `ui/src/components/Transport.tsx`, `ui/src/styles/app.css`, `ui/src/styles/tokens.css` only if a token is missing. Tests: `TimelineScreen.test.tsx`, `stepRows.test.ts`.

**Interfaces — Produces:** `stepRows(step): Record<"sections" | "music" | "cuts" | "motion" | "cameras", { lit: boolean; size: "tall" | "short" | "line" }>` per parent §5.3 (Drops: sections+music lit, music tall, cuts dim short, motion dim short, cameras line; Cuts: cuts tall lit, cameras lit full, music short, motion short dim; Motion: motion tall lit, cuts short, cameras line; Clips: sections+music lit, others dim, cameras line). Dimmed rows keep their content and focusability. A Motion row placeholder shows each shot's Motion as a wedge from existing effect data (no Flash drawn). Master waveform requests `bands` and draws bass `--wave-low`, mids `--wave-mid`, highs `--wave-high` stacked per bucket; falls back to the single-colour path on error or missing bands. Transport gains "↶ Undo" / "↷ Redo" buttons (named "Undo {what}" via the existing history labels if available, else "Undo"/"Redo"), disabled with a reason when empty, wired to the one history; "Show suggested drops (n)" and "Show beat warnings" toggles in the transport (moved from wherever they live today; same state).

- [ ] Tests for Review Focus 1 and 5, row lit/dim attributes per step (`data-lit`), undo/redo buttons mirror ⌘Z/⇧⌘Z, toggles keep working.
- [ ] Run FAIL → implement → PASS. Commit "Timeline rows follow the step; banded waveform; Undo and Redo on the transport".

### Task 4: The Drops panel — Found, Maybe, Missed one?

**Files:** create `ui/src/lib/dropsWalk.ts` (+ test), `ui/src/components/DropsPanel.tsx`, wire into `TimelineScreen.tsx` / `TimelineSide.tsx` for step "drops"; song-map edit hooks in `ui/src/lib/useSongMapEditing.ts` / `songMapEdit.ts` for `dismiss_possible`. Tests: `ui/src/screens/DropsPanel.test.tsx` (new), `SongMapEditing.test.tsx`.

**Interfaces — Produces:** `dropsProgress(view): { found: number; confirmed: number; maybe: number; maybeLeft: number; missed: number; done: boolean }` (done = all found confirmed and maybeLeft 0); `foundList(view)`, `maybeList(view)` (visible=false, not dismissed, strongest first: confidence high > medium > low, then kind full > bass_only > kick_only, then time), `nextIndex(list, i, dir)`.
Panel copy (exact): tabs "Found" ("{confirmed} of {found} confirmed"), "Maybe" ("{maybeLeft} of {maybe} left"), "Missed one?" ("add your own"). Found: "Drop {n} of {found}", the first reason chip if unsure ("Not sure: the beat is unclear just before it" for beat_unsure; "Not sure: BoothSync's timing is a guess" for !timed), "▶ Hear it, from 2 bars before", "Does the drop hit here?", "✓ Yes, it's right — next" (amber; confirms via the existing confirm_drop op and moves to the next unconfirmed), "◂ 1 bar earlier", "1 bar later ▸", "Not a drop, remove it"; a "Found drops" list (n, time, status Confirmed / Needs a listen / Found). Maybe: "Maybe {i} of {maybe}", "BoothSync heard a big change here but isn't sure it's a drop. Strongest first.", "▶ Hear it, from 2 bars before", "Is this a drop?", "＋ Yes, make it a drop — next" (amber; promote), "No, not a drop — next" (dismiss), hint ""Not a drop" hides it from this list. You can still find it under Show suggested drops." Missed one?: "Add a drop BoothSync missed", "Skip through the set and listen. When a drop hits, mark it. It snaps to the nearest bar.", "Where the bass gets big with no drop marked" list of `missed` (time · "Song N · bass jumps" · ▶ seeks and plays from 2 bars before), "◂ 8 bars" / "▶ Play" (or "❚❚ Pause") / "8 bars ▸", "＋ Drop here (D) · {time}" (amber; adds at the playhead's nearest bar via the existing add op), "Or play the set from anywhere and press D the moment a drop hits." Footer key hints per tab. Keys: Y = the tab's yes; N = no on Maybe; ‹ › buttons and [ ] / ⌥[ ⌥] flip (existing keys keep their meaning: [ ] previous/next drop, ⌥[ ⌥] possible drops); D unchanged. Selecting a song or section on the timeline shows today's song-map details/tools in this panel instead (with a "Back to drops" ghost button). Analysis states (unset, queued, running %, failed + Try again, offline, no beats) show plainly in place of the tabs.
Drops strip: title "First, set every drop. Then the cuts and Motion follow them." body "Found: {c} of {f} confirmed · Maybe: {l} of {m} left to check · Missed any? Add your own."; the strip's button reads "Drops done: continue to Cuts" and is the amber only when `done` (the panel's yes buttons are then gone); while not done it is a plain, enabled "Continue to Cuts" (steps never block). Tour (id "drops", Help "Show the Drops tour"): Found, Maybe, Missed one?, the strip.

- [ ] Tests for every tab, copy, keys (Y/N/D/[ ]/⌥[ ⌥]), Review Focus 2 and 4, one amber per state, strip states.
- [ ] Run FAIL → implement → PASS. Commit "Drops first: Found, Maybe and Missed one?".

### Task 5: Cuts, Motion and Clips step panels and strips (today's controls, new frame)

**Files:** `ui/src/screens/TimelineScreen.tsx`, `ui/src/components/TimelineSide.tsx`, `EditControls.tsx`, `EffectsSection.tsx`, `ShotInspector.tsx`, `ClipList.tsx`, `ui/src/styles/app.css`. Tests: `EditControls.test.tsx`, `EffectsControls.test.tsx`, `ClipBank.test.tsx`, `TimelineScreen.test.tsx`.

- [ ] Per step, the single side panel shows: Cuts → today's Edit controls without the Effects section, and ShotInspector when shots are selected; Motion → today's Effects section (Flash still present until 4c) and the shot's effects; Clips → today's clip list and Add as clip. The Edit/Clips tabs are removed (their state now comes from the step). Strips: Cuts "{n} cuts on the beat. Watch a drop; change what you don't like." (amber "▶ Watch Drop {k}" or "Make the cut" with no edit); Motion "Motion zooms in and out on every cut, bigger on drops."; Clips "Pick 15–60 s around a drop. Clips get their own edit later."; while Drops isn't done, Cuts and Motion strips lead with "Drops first: {x} to confirm, {y} maybes left" and a plain "Go to Drops" link. ⇧C toggles Clips ↔ last step. Tours per step registered in Help (Cuts, Motion, Clips: 2–3 cards each). Update tests that used the Edit/Clips tabs deliberately.
- [ ] Run FAIL → implement → PASS. Commit "Cuts, Motion and Clips panels in the new frame".

### Task 6: DESIGN.md and full verification
- [ ] DESIGN.md: steps over one timeline, rows per step, banded waveform tokens, the Drops-first pattern and its keys, Undo/Redo on the transport, strips per step. Run both suites and the build. Commit "DESIGN.md: Phase 4a patterns".
