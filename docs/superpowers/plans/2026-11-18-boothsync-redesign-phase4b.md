# BoothSync redesign Phase 4b (Cuts: the editing ladder) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Cuts step, let a DJ change cuts at any level — whole set, a kind of section, a song, one section, a dragged range, one cut — always seeing where each value comes from, never silently overwriting a more specific setting, and with every hand edit locking the cut.

**Architecture:** Engine `EditSettings` gains kind- and song-level overrides that the cadence and generator resolve with precedence cut › section › kind › song › whole set; four new shot ops (set length, move edge, split, merge) lock what they touch; shots carry their cut reason. The UI derives the ladder (levels, effective values, sources, overrides beneath) in a pure `ladder.ts` and renders one Cuts panel per level with crumbs.

**Tech Stack:** React 19 + TS + Vite, vitest + Testing Library (ui); FastAPI + pydantic + numpy + pytest via uv (engine).

**Spec:** `docs/superpowers/specs/2026-11-18-boothsync-redesign-phase4-design.md` (calls 5, 6, 7 and the 4b engine line) on the parent `docs/superpowers/specs/2026-11-17-boothsync-redesign-design.md` §5.2 (the ladder — binding, incl. storage rules) and §8 Phase 4. Mockup (approved): "Phase 4 · Cuts" (P4Steps, cuts) on https://claude.ai/artifact/EcgQPcccHC7AfTRRhWv2hz. Inventory: `/Users/aaronwickham/Documents/GitHub/boothsync/.design-steward/2026-11-17-ds-audit/timeline-inventory.md`.

Facts this plan relies on (current code): `EditSettings {energy: 0.5|1|2, ratios, part_overrides: [{t, rate?: 2|4|8|16|32, ratios?}]}` (`project/models.py:226-245`); per-kind rates `RATE = {drop: 8, groove: 8, build: 16, calm: 16, mix: 16, outside: 16}` and `BUILD_STEPS = (16, 8, 4, 2)` in `edit/cadence.py:24-27` (UI mirror `ui/src/lib/editPanel.ts:14-30`); Energy divides rates (clip 2–32) and part overrides are applied after Energy; shot ops today: lock, unlock, set_camera, restore (`api/edit_service.py:42-65`); undo is client-side snapshots + `restore` (`ui/src/lib/useEdit.ts`); shots carry `cut: start|beat|kick|drop|lock`, `part_id`, flags; `whyCut` in `editPanel.ts:34-41`; PartControls in `EditControls.tsx:586-647`.

## Global Constraints
- `cd ui && npx vitest run && npx tsc -b && npm run build`; `cd engine && uv run pytest -q`. All pass at the end of every task that touches that side.
- Tests never touch `~/.boothsync`. Old-copy tests are updated in the same commit as the copy, never deleted to pass. Saved projects and saved edits from before this phase load unchanged (new fields default empty; existing cuts don't move until the user changes something or re-rolls).
- Every key in `TIMELINE_SHORTCUTS` keeps working; one undo history (song map, edit, clips); keys gate on `topLayerOpen()`.
- Primitives from `ui/src/ui/` (Ladder, Segmented, Disclosure, Button, InfoTip, Notice). One `.btn.primary` per screen state. Voice: plain words, "Try again", no jargon outside Details.
- Commit after each task; messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus
1. Precedence: a value set at whole set, kind, song and section all at once → each cut follows the most specific; removing (↺ Reset) a level falls back to the next one. (Tasks 1, 3.)
2. No silent overwrites: changing a broader level with more specific settings beneath asks inline; "Keep theirs" changes only the broader level; "Change them too" clears the specific ones — one undo step either way. (Task 4.)
3. Hand edits lock: length, split, merge, camera, Motion (4c) lock the cuts they touch; re-roll (all, range, part) never changes a locked cut and says how many stay. (Tasks 2, 4.)
4. Shot ops keep the edit contiguous and on beats; ±1 beat at the set's first/last shot, at a song boundary or past a neighbour's 1-beat minimum is refused with a plain reason. (Task 2.)
5. Old edits: an edit saved before this phase opens without becoming "Out of date" and its cuts' "why" reads sensibly (falls back to today's words). (Tasks 1, 2.)

---

### Task 1: Engine — kind and song levels for cut rate and camera mix

**Files:** `engine/src/boothsync/project/models.py` (EditSettings), `engine/src/boothsync/edit/cadence.py`, `engine/src/boothsync/edit/generate.py`, `engine/src/boothsync/edit/store.py` (clean_settings), `engine/src/boothsync/api/edit_service.py` (PATCH /settings validation); `ui/src/api/types.ts`. Tests: `engine/tests/test_edit_cadence.py`, `test_edit_generate.py`, `test_api_edit.py`.

**Interfaces — Produces:**
- `KindOverride {rate?: 2|4|8|16|32, ramp?: [start: 2..32, end: 2..32], ratios?: dict[str,int]}` (ramp only meaningful for build); `EditSettings.kind_overrides: dict[PartKind, KindOverride]` (default `{}`); `SongOverride {t: float, rate?, ratios?}`; `EditSettings.song_overrides: list[SongOverride]` (default `[]`, keyed by a time inside the song like `PartOverride`).
- Rate resolution per beat (cadence): section override (as today, not scaled by Energy) › kind override (scaled by Energy, clip 2–32) › song override (scaled by Energy) › per-kind default (scaled by Energy). A build uses its kind ramp `[start, end]` (default `[16, 2]`) as a four-quarter ramp from start to end (geometric steps rounded to allowed rates, e.g. 16→2 gives 16, 8, 4, 2; 8→2 gives 8, 4, 4, 2 — define `ramp_steps(start, end)` and test it) unless a section or song rate replaces it.
- Mix resolution per shot (generate): section ratios › kind ratios › song ratios › whole-set ratios.
- `EditSettings` round-trips through `PATCH /settings` (top-level merge as today; `kind_overrides` replaces the whole dict, `song_overrides` the whole list); unknown cameras' ratios dropped by `clean_settings`.
- TS types mirror these.

- [ ] Tests: precedence for rate and mix (Review Focus 1); Energy scaling applies to kind/song but not section; `ramp_steps`; a build with a section rate ignores the ramp; old settings JSON without the new keys loads and an old edit's `inputs_hash` is unchanged (Review Focus 5 — the hash must serialise defaults identically to before, e.g. exclude empty new fields).
- [ ] Run FAIL → implement → PASS; full suite. Commit "Engine: kind- and song-level cut rate and camera mix".

### Task 2: Engine — shot ops and cut reasons

**Files:** `engine/src/boothsync/edit/models.py` (Shot, CutKind), `engine/src/boothsync/api/edit_service.py` (ShotOp union, `_apply`), `engine/src/boothsync/edit/generate.py` (store reason fields), `engine/src/boothsync/edit/cadence.py` (Candidate → reason); `ui/src/api/types.ts`. Tests: `engine/tests/test_api_edit.py`, `test_edit_generate.py`.

**Interfaces — Produces:**
- `CutKind` gains `"hand"` (an edge the user placed). `Shot` gains `rate: int | None` (the beats-per-shot that placed its start; None for forced/hand/start) and `level: "section" | "kind" | "song" | "set" | None` (where that rate came from). Old edits: both default None.
- Ops (in `PATCH /shots {ops}`, all or nothing, each locks every shot whose start or end it changes):
  - `{op: "set_length", t, beats: int}` — the shot containing `t` gets exactly `beats` beats (≥ 1) by moving its END edge to the beat `beats` after its start on the effective grid; the next shot absorbs the change. Refused (`InvalidOp` with a plain `reason`) if it's the last shot, if the next shot would go below 1 beat, or if the new edge crosses a song boundary.
  - `{op: "move_edge", t, to}` — the cut edge nearest `t` (within half a beat) moves to the beat nearest `to`; both neighbours stay ≥ 1 beat; not the set's start or end.
  - `{op: "split", t}` — the shot containing `t` splits at the beat nearest `t` (both halves ≥ 1 beat); the new right shot keeps the camera; edge cut kind `"hand"`.
  - `{op: "merge_next", t}` — the shot containing `t` absorbs the next shot (keeps its own camera); refused for the last shot.
  - Locked results keep contiguity (validate like `_restore`), `restat`, and effects re-placed.
- `InvalidOp` responses carry `reason` in plain words: "That's the last cut.", "The next cut would be shorter than a beat.", "A cut can't cross into the next song.", "Too short to split.", "There's no beat there."
- TS `ShotOp` union, `Shot.rate/level`, `CutKind "hand"`.

- [ ] Tests for each op incl. Review Focus 3 and 4 edge refusals; re-roll keeps hand-edited (locked) cuts; reason fields populated on generate (section/kind/song/set) and None on old edits.
- [ ] Run FAIL → implement → PASS. Commit "Engine: cut length, move edge, split, merge; cuts know why".

### Task 3: The ladder model (pure UI)

**Files:** create `ui/src/lib/ladder.ts` (+ `ladder.test.ts`); extend `ui/src/lib/editPanel.ts` (mirror `ramp_steps`, kind defaults, Energy), `ui/src/lib/edit.ts` (labels and `applyOpsOptimistic` for the new ops, `opsLabel`). Tests: `ladder.test.ts`, `editPanel.test.ts`, `edit.test.ts`.

**Interfaces — Produces:**
- `type Level = { kind: "set" } | { kind: "kind"; part: PartKind } | { kind: "song"; songId: string } | { kind: "section"; partId: string } | { kind: "range"; start: number; end: number } | { kind: "cut"; t: number }`.
- `crumbs(level, data, edit): { label: string; level: Level }[]` — e.g. cut 47 inside Drop 2: `Whole set › All drops › Drop 2 › Cut 47`; a song-level selection: `Whole set › Song 2`; a range: `Whole set › 3 sections`.
- `effectiveRate(level, settings, data): { beats: number | "ramp"; ramp?: [number, number]; from: "set" | "kind" | "song" | "section"; text: string }` — `text` like "Cut every 8 beats · from all drops", "Speed up into the drop: 16 → 2 beats · from all builds".
- `effectiveMix(level, …)` same shape with `from`.
- `overridesBeneath(level, settings, data, field: "rate" | "ratios"): { label: string; t: number; kind: "section" | "song" | "kindOf" }[]` — the specific settings a change at `level` would shadow (e.g. at All drops: sections that are drops with their own rate).
- `rangeTargets(range, data): EffectivePart[]` — sections a range covers ("Applies to 3 sections").
- `cutLabel(shot, data)` — "Cut 47"; `whyText(shot, data)` — "On the drop", "Every 8 beats in Drop 2", "Every 8 beats · all drops", "Held through an unclear beat", "Set by hand", "Next to a cut you set", "Start of the set"; old edits (rate null) fall back to today's `whyCut`.
- `customMarks(settings, edit, data): { t: number; level: "section" | "song" | "cut" }[]` — where to draw the amber custom dot.

- [ ] Tests for every function incl. Review Focus 1 and 5 text.
- [ ] Run FAIL → implement → PASS. Commit "Cuts ladder model: levels, values and where they come from".

### Task 4: The Cuts panel

**Files:** create `ui/src/components/CutsPanel.tsx` (and small subcomponents per level if helpful), wire into `ui/src/screens/TimelineScreen.tsx` for step "cuts" replacing today's EditControls body and ShotInspector there (keep the ⋯ "Edit actions" menu, Generate/Update edit states, footage notes, stats, save state); `ui/src/lib/useEditActions.ts` (new verbs: `setKind`, `setSong`, `setRange`, `setLength`, `moveEdge`, `split`, `mergeNext`, each one undo step); `ui/src/styles/app.css`. Tests: new `ui/src/screens/CutsPanel.test.tsx`; update `EditControls.test.tsx` deliberately.

Copy and behaviour (exact):
- Header: "Editing" + crumbs (each a button; current one amber-outlined per the mockup, not a filled amber button). Click empty timeline → Whole set; a section → that section; a cut → that cut; ⇧-click/drag → range (existing selection model drives the level).
- **Whole set:** "Energy" Segmented (Calmer / Normal / Faster) with "How often it cuts, for the whole set."; "Camera mix" (today's MixEditor); "Section types" list — one row per kind present ("All drops · every 8 beats", "All builds · speed up 16 → 2", "All grooves · every 8", "All calm · every 16", "All mixes · every 16", with "· custom" when set) each opening that kind level; "Re-roll all" (plain), "k locked cuts stay" note.
- **Kind (e.g. All drops):** "{n} drops · {m} cuts. Changes here apply to every drop." "Cut every" Segmented (2 / 4 / 8 / 16 / 32) — builds instead show "Speed up into the drop" with two Segmenteds "Start" and "End" (2–32); value source line ("Custom for all drops · Default: 8 · ↺ Reset" or "Default for drops · Normal energy"); "Camera mix" (Project mix / Custom); "Re-roll all drops" (re-roll each section of that kind).
- **Song:** "Song 2 · {n} sections · {m} cuts", Cut every (Auto = follow the kinds / 2…32), Camera mix, Re-roll this song, source lines.
- **Section:** today's PartControls refined: "Cut every" (Auto / 2…32) with source ("from all drops", "Custom for Drop 2 · All drops: 8 · ↺ Reset"), Camera mix, "Re-roll this section"; Add as clip stays where it is today.
- **Range:** "Applies to {n} sections" + Cut every / Camera mix that write to each covered section (one undo step), Re-roll this range.
- **Cut:** "Cut {n}" title, "{start} – {end} · {beats} beats", "Why here: {whyText}"; "Length": "− 1 beat" / "{n} beats" / "+ 1 beat"; "Or drag its edges on the timeline. They snap to the beat."; "Camera" picker (today's camera menu as a grid of camera tiles with chips) — "Choosing a camera locks the cut."; "Split at playhead", "Merge with next", "Re-roll"; "Lock" / "Unlock" toggle; "Motion on this cut" read-only line (4c makes it editable). Every hand change shows "Locked: set by hand" after.
- **No silent overwrites:** when a change at a level would shadow `overridesBeneath`, show inline under the control (not a dialog): one: "{label} has its own setting ({value}). [Change it too] [Keep {label}'s]"; several: "{n} sections have their own setting. [Change them too] [Keep theirs]". Nothing is sent until answered; the pending change shows as a preview text. Esc cancels.
- Refused ops show the engine's plain `reason` inline, not a toast.
- Custom dots: an amber dot on the sections/songs/cuts from `customMarks` in the Sections row and on cut blocks.
- One amber per state: the strip's "▶ Watch Drop k" (or panel Generate/Update edit) remains the amber; the panel's level controls are plain.
- [ ] Tests: each level's copy and controls; Review Focus 1, 2, 3; refused op reason shown; undo/redo each change as one step; crumbs move up; keys still work.
- [ ] Run FAIL → implement → PASS. Commit "Cuts panel: the editing ladder".

### Task 5: The Cuts row — drag edges, why on hover

**Files:** `ui/src/components/EditLane.tsx`, `ui/src/lib/editSelection.ts` if needed, `ui/src/styles/app.css`. Tests: `EditPreview.test.tsx` / `CutsPanel.test.tsx`.

- [ ] On the Cuts step, a selected cut shows two edge handles (amber, `--hit-min` wide hit area) that drag to move that edge, snapped to beats, with a live readout "{n} beats"; release sends `move_edge` (locks); Esc cancels a drag. Each cut block's accessible name/description includes `whyText` and its tooltip (`title`) shows it on hover; focus shows it in a small inline tip. Keys: when a cut is selected, ⌥← / ⌥→ move its end edge one beat (same op) — only on the Cuts step with a shot selected (song-map ⌥←/→ keep their meaning when a drop/boundary is selected). Add to the shortcut sheet under Cuts.
- [ ] Run FAIL → implement → PASS. Commit "Cuts row: drag a cut's edges; why it cut on hover".

### Task 6: Tour, sheet, DESIGN.md, verification
- [ ] Cuts tour updated (crumbs, Section types, a cut's Length). Shortcut sheet: new Cuts lines. DESIGN.md: the ladder pattern (levels, sources, no silent overwrites, hand edits lock, custom dot), Cuts panel, ops' plain refusals. Run both suites and the build. Commit "DESIGN.md: Phase 4b patterns".
