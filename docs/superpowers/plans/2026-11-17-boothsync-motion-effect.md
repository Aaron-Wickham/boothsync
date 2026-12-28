# BoothSync Motion Effect Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax. Per-task review = spec + code quality; UX review is folded into the final whole-branch review on the most capable model.

**Goal:** Replace punch-in, beat pulse, stutter and push-in with one effect, **Motion**: a smooth zoom on every shot that starts and ends exactly on its cuts. It alternates in and out, and is bigger on drops and builds and smaller in calm parts. **Flash** stays. The aim is a smoother edit with more movement and energy.

**Architecture:** The engine places one `motion` event per shot, sharing the shot's start and end, with a start scale and an end scale. It still places `flash` at effect drops. The UI evaluates Motion with an ease-in-out between those two scales. The program monitor holds the shot's end scale until the on-screen tile switches, so a cut never shows a one-frame jump. Old settings and old edits that name the removed kinds load cleanly: the unknown kinds are dropped, and the edit's effects are re-placed.

**Tech Stack:** existing only.

**Spec:** the user's request (2026-11-17), quoted:
- "for the effects i really only like the flash. and what i want is more of the smooth zoom in and out."
- "the zoom in and out needs to be aware of cutting in between clips as well, so when there's a cut the clips align right."
- "i want this to feel more smooth and add a bit of 'movement' / 'energy' to the video."

Also binding: Phase 2c plan `docs/superpowers/plans/2026-11-17-boothsync-phase2c-effects-clips.md` (Global Constraints) where not changed here, and `DESIGN.md`.

## Global Constraints
- **Effect kinds become `EffectKind = Literal["motion", "flash"]`.** `punch_in`, `pulse`, `stutter` and `push_in` are removed from the engine, the UI and the copy. Their code and tests are deleted, not hidden.
- **Defaults:** `motion` on, 50; `flash` on, 50.
- **Effects never change the cut** (unchanged from 2c). Effect settings stay out of `inputs_hash`.
- **One `motion` event per shot.**
  - The event's `start` and `end` equal the shot's `start` and `end`.
  - It carries `scale_from` and `scale_to`. One of them is 1.0 and the other is `1 + z`.
  - Shots alternate by their index in the edit: even index = **in** (1 → 1+z), odd index = **out** (1+z → 1).
  - Both sides of every cut therefore sit at about the same scale: both zoomed after an "in" shot, both at 1 after an "out" shot. That is what lines the clips up at the cut.
- **The zoom amount** is `z = (intensity / 100) × 0.12 × f`. `f` is the factor of the part containing the shot's midpoint:
  - drop 1.0
  - build 0.85
  - groove 0.6
  - mix 0.5
  - calm 0.4
  - outside any part 0.5
  - At the default 50 that is 6 % on drops and 2.4 % in calm parts.
  - Per-part overrides (`PartEffects`) can switch Motion off or change its intensity in one part. The part is the one containing the shot's midpoint.
- **Shots that get no Motion:** shots with no camera (`camera_id` None), and every shot when Motion is off or its intensity is 0.
- **Shape (UI):**
  - `scale = scale_from + (scale_to − scale_from) · e(p)`, where `p = clamp((t − start) / (end − start), 0, 1)` and `e(p) = p² (3 − 2p)` (smoothstep).
  - Flash is unchanged from 2c.
  - The scale product is still capped at 1.35.
- **Cut alignment in the preview:** `effectFrame(shot, t)` uses the given shot's own Motion event with `p` clamped. So when the clock has just passed a cut but the on-screen tile is still the old shot, the old shot holds its end scale and never snaps to 1. The program monitor must never write scale 1 to the on-air tile because of a time-versus-shot mismatch at a cut.
- **Migration:**
  - Loading `project.json` (`effect_settings`, including `parts`), `defaults.json` and `edit/edit.json` drops any unknown effect kind and keeps the rest. A missing `motion` takes its default. An old edit must never become "unreadable" and be set aside because of an old effect kind.
  - The `effects_hash` salt changes (`effects-v3|`), so every existing edit has its effects re-placed on the next view.
- **Copy (DESIGN.md Voice):**
  - Motion row: "Motion", with the place line "Every shot".
  - Flash row: "Flash", with the place line "On drops".
  - The shot inspector line reads e.g. "Effects: Motion (zoom in), Flash". The part inspector's "Effects here" shows Motion for every part kind and Flash for drop parts only.
- **Lane marks:** Flash ticks as in 2c, and no mark for Motion, because every shot has one and marks would be noise.
- **Performance:**
  - Placing effects takes ≤ 50 ms on a 35-min set.
  - The preview sets no React state per frame (unchanged).
- Tests never touch `~/.boothsync`. UI uses tokens only.

## Review Focus
1. **Old data loads.** A `project.json`, `defaults.json` or `edit.json` written by 2c (with `punch_in`, `pulse`, `stutter`, `push_in` in settings, part overrides and shot events) loads without errors. The edit keeps its cut, and its effects become Motion and Flash on the next view. Test: Task 1.
2. **A cut during playback never flashes back to scale 1 for a frame.** The old tile holds its end scale until the tile switch. Test: Task 2, with a clock tick just past a cut while the context still names the old shot.
3. **Very short shots (under 1 beat) and the first and last shots of the set** still alternate correctly and never get a negative or zero length. A `no_footage` shot with no camera gets no Motion. Test: Task 1.
4. **Locked shots, `set_camera` and range re-rolls keep Motion aligned with the new shot edges.** Index parity is recomputed from the current edit each time effects are placed. Test: Task 1 (re-place after the shots change).
5. **Turning Motion off leaves Flash working, and the reverse.** Test: Task 2.

## Calls made in this plan (user to check)
- **The other four effects are deleted, not hidden.** Cost: bringing any back means rebuilding it.
- **In and out alternate shot by shot, by position in the edit.** This means locking a shot or re-rolling a range can flip the direction of the shots after it. Cost: a shot's direction is not stable across edits.
- **Zoom sizes at 50:** drops 6 %, builds 5.1 %, groove 3.6 %, mix 3 %, calm 2.4 %. At 100 they double, so drops reach 12 %. Cost: these are first guesses, checked by eye on #012.
- **Smoothstep easing** (gentle start and stop on every shot). Cost: in long calm shots most of the movement happens in the middle of the shot.
- **Motion and Flash both on by default.** Projects that already exist keep Flash as they saved it: 2c's default was off, so turn it on there by hand.

---

### Task 1: Engine: Motion placement and migration
**Files:**
- Modify `engine/src/boothsync/project/models.py`: `EffectKind`, `EffectSettings` (fields `motion` and `flash` only), and a `PartEffects` validator that drops unknown kinds. `EffectSettings` ignores unknown top-level keys, which is already the pydantic default; keep it.
- Modify `engine/src/boothsync/edit/models.py`: `ShotEffect` gains `scale_from: float | None = None` and `scale_to: float | None = None`, and drops `ramp` and `slice_s`. `decay_s` stays for Flash.
  - Shot-level validation drops effects whose `kind` is unknown before validating them, for example with a `field_validator("effects", mode="before")` on `Shot`.
- Modify `engine/src/boothsync/edit/effects.py`: remove the punch-in, pulse, stutter and push-in placement. Add Motion per the Global Constraints. Change the hash salt.
- Modify `engine/src/boothsync/defaults.py` if it needs explicit migration.
- Tests: rewrite `engine/tests/test_edit_effects.py` for Motion and Flash; extend `test_api_edit.py` and `test_defaults.py` with old-data migration cases.

**Interfaces:**
- `place_effects`, `effects_hash` and `setting_at` keep their signatures.
- Produces `ShotEffect(kind="motion", start, end, amount=z, scale_from, scale_to)`.

- [ ] **Tests first:**
  - Every shot with a camera gets exactly one Motion event, with start and end equal to the shot's.
  - Even index goes in (1 → 1+z) and odd goes out.
  - z at 50 is 0.06 in a drop part and 0.024 in a calm part (approx 1e-9).
  - Part override: Motion off in one part leaves only the shots whose midpoint is in that part without Motion.
  - Flash is unchanged (start at the effect drop, `decay_s` as in 2c).
  - A shot with no camera gets no Motion.
  - A 0.2-beat shot still gets a valid event.
  - Locking, then a re-place after the shot list changes, recomputes the parity.
  - Shots' cameras, edges, locks and flags are unchanged (property test).
  - A 35-min set places in ≤ 50 ms.
  - **Migration:**
    - A 2c `project.json` with all five old kinds and a `parts` entry with `punch_in` loads. `effect_settings` is then motion on 50, flash as saved.
    - A 2c `edit.json` whose shots carry `punch_in`, `pulse`, `stutter` and `push_in` events loads (not unreadable, not set aside). After a view, every shot has Motion events and no old kinds.
    - A 2c `defaults.json` loads to motion 50 and flash as saved.
- [ ] Implement, run the full engine suite, and commit.

### Task 2: App: Motion in the preview, controls, inspector and marks
**Files:**
- Modify `ui/src/api/types.ts`: mirror Task 1 (`EffectKind`, `EffectSettings`, `ShotEffect`).
- Modify `ui/src/lib/effects.ts`: Motion shape with smoothstep and clamped `p`; drop the old kinds; keep Flash and the 1.35 cap.
- Modify `ui/src/lib/useProgramEffects.ts`: remove all stutter capture and canvas code; the canvas and `.fx-stutter` go.
- Make sure a tick past a cut, while the context still names the old shot, holds that shot's end scale.
- Modify `components/EffectsSection.tsx`, `lib/effectsPanel.ts`: the two rows, Motion then Flash; the part inspector's per-kind lists; delete the old place-count heuristics.
- Modify `components/ShotInspector.tsx` (line copy) and `components/EditLane.tsx` (Flash marks only; remove the push ramp band and the pulse and stutter marks).
- Modify `components/VideoGrid.tsx` (remove the stutter canvas), `styles/app.css`, `styles/tokens.css` (remove unused effect tokens), and `lib/fxFixture.ts`.
- Update the tests that referenced the old kinds: `lib/effects.test.ts`, `screens/EffectsPreview.test.tsx`, `screens/EffectsControls.test.tsx` and others found by grep.

- [ ] **Tests first:**
  - `effectFrame` for an "in" event: 1.0 at start, `1 + z/2` at the midpoint, `1 + z` at the end, and held at `1 + z` just past the end.
  - For an "out" event: the reverse.
  - Smoothstep: the value at p = 0.25 is 0.15625 of the way.
  - Flash and Motion multiply.
  - A program-monitor tick 10 ms past a cut, with the context still on the old shot, writes the old shot's end scale (Review Focus 2).
  - The Effects section shows exactly two rows, Motion ("Every shot") and Flash ("On drops"), and switching Motion off leaves Flash marks.
  - The part inspector for a calm part shows Motion only; for a drop part, Motion and Flash.
  - The shot inspector line reads "Effects: Motion (zoom in), Flash".
  - There are no references to the removed kinds anywhere in `ui/src`, checked by grep in the task review.
- [ ] Implement, run `npx vitest run`, `npx tsc -b` and `npm run build`, and commit.

### Task 3: Real-set check and PR (controller)
- [ ] Run the branch engine on instant copies of #012 and #013, never the user's real projects.
  - Check that old 2c data migrates.
  - Check by script that every shot with a camera has one Motion event, that directions alternate, and that the z sizes match the parts.
  - In the program monitor, step across 5 cuts in #012's first build and drop, and check that the scale on both sides of each cut matches within 0.01.
- [ ] Record the results in the README under "Verified on", push the branch, and open a PR against `main`.
