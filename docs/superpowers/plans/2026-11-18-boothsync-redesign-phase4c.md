# BoothSync redesign Phase 4c (Motion: the ladder; Flash removed) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Motion step, let a DJ set Motion (on/off and strength) at any ladder level — whole set, song, section type, section, range, one cut — seeing where each value comes from, never silently overwriting a more specific setting, with a hand change on a cut locking it; and remove Flash everywhere, with saved projects and edits migrating cleanly.

**Architecture:** Engine `EffectSettings` loses `flash` and gains kind- and song-level Motion; `Shot` gains an optional per-cut Motion override set by a new `set_motion` shot op (locks). Placement resolves cut › section › kind › song › whole set. The UI reuses 4b's ladder machinery (crumbs, `useCutsLevel`, `Ask`, custom dots) with a Motion model in `ladder.ts`/`motionEdit.ts` and a Motion panel per level replacing `EffectsSection` on the Motion step.

**Tech Stack:** React 19 + TS + Vite, vitest + Testing Library (ui); FastAPI + pydantic + numpy + pytest via uv (engine).

**Spec:** `docs/superpowers/specs/2026-11-18-boothsync-redesign-phase4-design.md` (calls 3 "Motion", 5, 9 and the 4c engine line) on the parent `docs/superpowers/specs/2026-11-17-boothsync-redesign-design.md` §5.2 (the ladder, incl. "Motion: the per-kind factors become visible 'All drops: strength 50' style values … nothing changes on screen until the user edits"; "Motion: zoom in 6% · from all drops"), §5.3 Motion row, §8 Phase 4 ("Flash removed everywhere … with migration").

Facts this plan relies on (current code):
- `EffectKind = Literal["motion","flash"]`, `EFFECT_KINDS`, `EffectSetting {on, intensity 0–100}`, `PartEffects {t, effects}`, `EffectSettings {motion, flash, parts}` with removed-kind validators (`engine/src/boothsync/project/models.py:267-313`).
- Placement `engine/src/boothsync/edit/effects.py`: motion z = intensity/100 × `MOTION_MAX` (0.12) × `PART_FACTOR` {drop 1.0, build 0.85, groove 0.6, mix 0.5, calm 0.4}, `OUTSIDE_FACTOR` 0.5; a section override (`fx.parts`) replaces the project setting but is still multiplied by the part factor; `flash()`; `effects_hash` salt `"effects-v4|"`. `ShotEffect.decay_s` is flash-only.
- UI: `ui/src/lib/effectsPanel.ts` (FX_ORDER, Flash reasons), `ui/src/components/EffectsSection.tsx` (whole-set + "Effects here" part panel), `ui/src/lib/effects.ts` (shape evaluation), `useProgramEffects.ts`, `VideoGrid.tsx` (flash overlay), `motionRow.ts` (wedges), token `--fx-flash`, DESIGN.md lines 18 and 144.
- 4b ladder: `ui/src/lib/ladder.ts` (Level, crumbs, effectiveRate/Mix, overridesBeneath, customMarks), `ui/src/lib/cutsEdit.ts` (withKeyed — midpoint keys, Ask copy), `ui/src/components/cuts/*` (levels.tsx, CutLevel.tsx, controls.tsx, Ask.tsx), `useCutsLevel`, shot ops via `useEditActions` `opRun`/`opTick`, `handCuts`.

## Global Constraints
- `cd ui && npx vitest run && npx tsc -b && npm run build`; `cd engine && uv run pytest -q`. All pass at the end of every task that touches that side.
- Tests never touch `~/.boothsync`. Old-copy tests are updated in the same commit as the copy, never deleted to pass. Saved projects, settings and edits from before this phase load (flash dropped, new fields default empty).
- After this phase **no UI, copy, token, DESIGN.md text or test mentions Flash** (a test fixture asserting that a saved `flash` is dropped on load is the one exception, engine side).
- Every key in `TIMELINE_SHORTCUTS` keeps working; one undo history (song map, edit, clips); keys gate on `topLayerOpen()`.
- Primitives from `ui/src/ui/`; 4b's ladder components reused, not copied. One `.btn.primary` per screen state. Voice: plain words, "Try again", "cut" not "shot" in visible copy, no jargon outside Details.
- Commit after each task; messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus
1. Nothing changes on screen until the user edits: an existing project (whole-set Motion 50, no kind/song settings) places identical zooms before and after this phase, except Flash events are gone. (Tasks 1, 2.)
2. Precedence for Motion: whole set, song, kind, section and cut all set → each cut follows the most specific; ↺ Reset at a level falls back to the next. On/off follows the same precedence (a section switched off beats a kind switched on). (Tasks 2, 4.)
3. No silent overwrites: changing whole set / song / kind Motion with more specific settings beneath asks inline (4b copy pattern); one undo step either way. (Task 5.)
4. A cut's Motion change locks it; re-roll keeps its override; undo restores it. (Tasks 2, 5.)
5. Flash migration: a project saved with `flash` settings, part overrides holding `flash`, and an edit with flash events opens without errors, without "Out of date" caused by the removed field alone, and re-places effects (salt bump). (Task 1.)

---

### Task 1: Engine — remove Flash, with migration

**Files:** `engine/src/boothsync/project/models.py`, `engine/src/boothsync/edit/effects.py`, `engine/src/boothsync/edit/models.py` (ShotEffect), `engine/src/boothsync/api/edit.py` and any API/defaults code naming flash (grep `flash` under `engine/src`). Tests: `engine/tests/` files that mention flash.

- [ ] `EffectKind = Literal["motion"]`, `EFFECT_KINDS = ("motion",)`; `EffectSettings` drops the `flash` field (a saved `flash` key is ignored on load — keep the 2c untouched-defaults validator working, it must still map an untouched 2c dict to `{}`); `PartEffects` drops `flash` via the existing validator (and a part left empty is dropped). `ShotEffect` loses `decay_s`; saved flash events are dropped on load (existing `_drop_removed_kinds`). `place_effects` no longer places Flash; module docstring and the Motion comment stop mentioning Flash ("pulls back under the Flash" → "pulls back on the drop"). Salt `"effects-v5|"` (comment: v5 Flash removed).
- [ ] Tests: Review Focus 5 (settings with flash on/off + part override `{motion, flash}` + edit with flash events load; placement yields motion only; hash differs from v4); motion events identical to before for a fixture (Review Focus 1, motion part). Update/remove flash placement tests deliberately (they test a removed feature).
- [ ] Run FAIL → implement → PASS; full engine suite. Commit "Engine: remove Flash; saved Flash settings and events drop on load".

### Task 2: Engine — Motion ladder (kind, song, cut)

**Files:** `engine/src/boothsync/project/models.py`, `engine/src/boothsync/edit/effects.py`, `engine/src/boothsync/edit/models.py` (Shot), `engine/src/boothsync/api/edit_service.py` (ShotOp, PATCH /effects validation), `engine/src/boothsync/edit/store.py` if settings are cleaned there; `ui/src/api/types.ts`. Tests: `engine/tests/test_edit_effects.py` (or the existing effects test file), `test_api_edit.py`.

**Interfaces — Produces:**
- `EffectSettings.kinds: dict[PartKind, EffectSetting]` (default `{}`) and `EffectSettings.songs: list[SongEffects]` with `SongEffects {t: float, motion: EffectSetting}` (default `[]`; `t` is a time inside the song, resolved to the containing song, like `SongOverride`).
- `Shot.motion: EffectSetting | None = None` — this cut's own Motion.
- Resolution per shot (midpoint `mid`), returning the setting and whether the part factor applies:
  1. `shot.motion` → absolute;
  2. section override (`fx.parts`, containing part) → absolute;
  3. kind (`fx.kinds[part.kind]`) → absolute;
  4. song (`fx.songs`, containing song) → × part factor (or OUTSIDE_FACTOR);
  5. whole set → × part factor.
  On/off is taken from the same level as the strength. z = strength/100 × MOTION_MAX (× factor only for 4 and 5). This keeps Review Focus 1 for whole-set-only projects. Expose a pure `motion_at(shot, fx, a) -> (EffectSetting, factor: float, level: "cut"|"section"|"kind"|"song"|"set")` and use it in placement.
- Shot op `{op: "set_motion", t, motion: EffectSetting | null}` — sets (or clears with null) the Motion of the shot containing `t`, locks it; effects re-placed; all-or-nothing like the other ops. Re-roll keeps locked shots' `motion`. Restore round-trips it.
- `PATCH` of effects settings accepts `kinds` (replaces the dict) and `songs` (replaces the list); `effects_hash` covers them and each shot's `motion` (add to the per-shot feed).
- TS types mirror these (`EffectSettings.kinds/songs`, `SongEffects`, `Shot.motion`, `ShotOp set_motion`).

- [ ] Tests: Review Focus 1 (whole-set-only fixture: z per part kind unchanged from Task 1's output), Review Focus 2 (each level wins over the ones below; on/off follows; ↺ by removing a level falls back), section override is now absolute (a groove section at 50 gives z = 0.06, not 0.036 — note this changes existing section overrides outside drops; see Ruling in the ledger), set_motion locks and survives re-roll, null clears, old edits without `motion` load, hash changes when a shot's motion changes.
- [ ] Run FAIL → implement → PASS; full engine suite. Commit "Engine: Motion by song, section type and cut".

### Task 3: UI — remove Flash

**Files:** `ui/src/api/types.ts`, `ui/src/lib/effectsPanel.ts`, `ui/src/lib/effects.ts`, `ui/src/lib/useProgramEffects.ts`, `ui/src/components/VideoGrid.tsx`, `ui/src/components/EffectsSection.tsx`, `ui/src/components/EditLane.tsx`, `ui/src/lib/syncReview.ts`, `ui/src/lib/fxFixture.ts`, `ui/src/styles/tokens.css` (`--fx-flash`), `ui/src/styles/app.css`, `ui/src/styles/tokens.test.ts`, `DESIGN.md` (lines 18, 144 and any other Flash text), every test under `ui/src` that mentions flash.

- [ ] `EffectKind = "motion"`; delete Flash rendering, Flash reasons (`NO_FX`, `noFlashReason`, `dropOf` if unused), `FX_ORDER`/`FX_NAME` collapse to Motion, the `--fx-flash` token and its DESIGN.md rows; the "no hex outside tokens.css" exception sentence goes. Copy: anything saying "Motion and Flash", "On drops" etc. becomes Motion-only. `grep -rni flash ui/src DESIGN.md` returns nothing at the end.
- [ ] Tests updated deliberately (Flash-only tests removed, mixed ones reduced to Motion). Run → PASS; commit "UI: remove Flash".

### Task 4: UI — the Motion ladder model (pure)

**Files:** `ui/src/lib/ladder.ts`, new `ui/src/lib/motionEdit.ts` (mirrors `cutsEdit.ts`). Tests: `ui/src/lib/ladder.test.ts`, new `ui/src/lib/motionEdit.test.ts`.

**Interfaces — Produces:**
- `PART_FACTOR` / `OUTSIDE_FACTOR` mirrored from the engine (one constant, commented with the engine path).
- `effectiveMotion(level: Level, fx: EffectSettings, a: Data, edit: Shots | null): { setting: EffectSetting; zoomPct: number; source: Source | "cut" }` — the value the level shows. Whole set and song show their stored strength and "Zoom in up to N% (on drops; less in calmer sections)" with N = strength × 12 / 100. Section type, section and cut show the strength that actually applies there and its zoom % (`strength × 12 / 100`, × the part factor only when inherited from song or whole set; rounded to a whole %). At a kind with nothing stored, the displayed strength is `round(set or song strength × factor)` labelled "from Whole set" — the spec's "All drops: strength 50 … nothing changes until the user edits".
- `motionBeneath(level, fx, a, edit)` → the more specific settings under a level (kinds under set/song, sections and cuts under kind/song/set, cuts under section), each with a name and value, for the Ask question.
- `motionMarks(fx, edit, a)` → custom dots (songs, sections, cuts with their own Motion) — extend `customMarks` or add beside it; the timeline shows dots per step (Cuts: rate/mix marks; Motion: motion marks).
- `motionEdit.ts`: `withSongMotion`, `withPartMotion` (midpoint keys like 4b `withKeyed`), `withKindMotion`, `clearMotionIn(range)`, and the Ask copy ("Drop 4 has its own Motion (30), which wins over this." / "N sections have their own Motion." with "Change them too" / "Keep theirs"), source lines ("Motion: zoom in 6% · from All drops", "Custom for Drop 2 · All drops: 50 · ↺ Reset").

- [ ] Tests: Review Focus 1 and 2 on the model; displayed kind strength from factor; midpoint keys; beneath lists; copy strings. Run FAIL → implement → PASS. Commit "Motion ladder model".

### Task 5: UI — the Motion panel

**Files:** new `ui/src/components/motion/` (levels for set/song/kind/section/range/cut, reusing `cuts/Ask.tsx`, crumbs and `useCutsLevel` — generalise the hook's name/location if needed without changing Cuts behaviour), `ui/src/screens/TimelineScreen.tsx` (Motion step panel = this ladder; `EffectsSection` removed from the Motion step and deleted if nothing else uses it; Drops step's "Effects here" goes too), `ui/src/lib/useEditActions.ts` (`setMotion` shot op through `opRun`, `handCuts` marks it; settings patches for kinds/songs/parts). Tests: new `ui/src/screens/MotionPanel.test.tsx`; update `EffectsControls.test.tsx`/`EffectsPreview.test.tsx` deliberately (delete what tests the removed panel; keep preview tests that still apply).

- [ ] Each level shows: Motion on/off switch + strength slider (0–100, step 5; the existing `FxSlider` commit rules — move it to `motion/` or `ui/`), the zoom % line and the source line with ↺ Reset where the level has its own value; whole set also keeps "Use these settings for new projects" behaviour as today (whole-set Motion only). Range applies to sections (or to cuts when the range is inside one section — same rule as Cuts). Cut level: "Motion on this cut" switch + strength, "Changing Motion locks the cut.", ↺ Use the section's Motion (clears the cut's override). No-silent-overwrite questions per Review Focus 3. Clicking empty timeline → Whole set (as Cuts). Custom dots on the Motion step show Motion marks.
- [ ] Strip copy unchanged ("Motion zooms in and out on every cut, bigger on drops."). One amber per state.
- [ ] Tests: each level's controls and source; precedence through the UI; Ask both buttons (one undo step); cut override locks, survives re-roll (mock), undo restores; Reset falls back. Run FAIL → implement → PASS; full ui suite. Commit "Motion panel: the ladder".

### Task 6: Motion row, tour, sheet, DESIGN.md

**Files:** `ui/src/lib/motionRow.ts`, `ui/src/components/EditLane.tsx` / Motion row component, `ui/src/components/StepTour.tsx`, `ui/src/lib/shortcuts.ts`, `DESIGN.md`. Tests: `motionRow.test.ts`, tour/shortcut tests.

- [ ] Motion row (spec §5.3): on the Motion step it is tall and the Cuts row short; each cut's wedge shows in/out and height = zoom; a cut with its own Motion shows the amber dot; hovering/focusing a wedge says "Zoom in 6% · from All drops" (from `effectiveMotion`); clicking a wedge selects that cut (Motion level = cut).
- [ ] Motion tour (3–4 cards: the Motion row, the crumbs, strength and on/off, a cut's own Motion), plain words; shortcut sheet Motion group lists only keys that exist. DESIGN.md: Motion uses the ladder pattern (levels, absolute vs factor-scaled inheritance in plain words), no Flash anywhere.
- [ ] Run both suites + build. Commit "Motion row, tour and DESIGN.md".
