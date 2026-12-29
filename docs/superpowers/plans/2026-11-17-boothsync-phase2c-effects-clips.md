# BoothSync Phase 2c — Effects + Clip Bank Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax. Per-task review = spec + code quality only; UX review is folded into the final whole-branch review on the most capable model (user ruling 2026-11-17).

**Goal:** The generated edit gains five beat-locked effects that are set per part (on/off and intensity): a punch-in zoom and a white flash on each drop's first downbeat, a beat pulse on the kicks in drops, a stutter just before the drop, and a slow push-in through builds. They play back live in the program monitor. Next to the edit, a clip bank lets the DJ save any drop (one click), part or selected range as a named clip to collect for social posts later.

**Architecture:** One new pure engine module, `boothsync.edit.effects`, places effect events on the shots of an existing edit from the effective analysis, the stored per-bar kick features and the effect settings. It never changes cameras, so changing an effect never re-rolls the cut. Effects are re-placed after every generate or shot op, and also whenever the song map changes (tracked by `Edit.effects_hash`). That keeps them on the current drops even while the edit itself is stale. Clips live in `project.json`, keyed by time like the 2a overrides, and have their own small API. The UI applies effects in the program monitor with CSS transforms, a flash overlay and a canvas for the stutter. It adds effect controls to the edit panel and part inspector, "Add as clip" actions, and a Clips list.

**Tech Stack:** existing only (FastAPI, numpy; React 19 + TS + Vite + Vitest). No WebGL and no new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-16-boothsync-phase2-design.md` (§5.5, §5.7, §5.8, §6 line 2c, §7). The Phase 1/1.1/2a/2b specs, `docs/superpowers/specs/2026-11-17-boothsync-ui-phase2b-ux.md` (its rulings 1–20 included) and `DESIGN.md` stay binding. The 2b plan's Global Constraints carry over unchanged.

## Global Constraints
- All earlier constraints hold:
  - 127.0.0.1 with Host/Origin guards on mutating routes.
  - Never write to source media.
  - Atomic writes.
  - Tokens-only UI.
  - Everything is keyed by id or by master time, never by label or file name.
  - Tests isolate `BOOTHSYNC_HOME` with the autouse fixture in `engine/tests/conftest.py`. No test touches `~/.boothsync`.
- **Effects never change the cut.** Placing effects is pure. Its inputs are `(shots, effective analysis, bar features, effect settings)` and its output is the same shots with `effects` filled in. Camera, start, end, lock and flags are byte-for-byte unchanged. Effect settings are not part of `inputs_hash`, so changing them never makes an edit stale.
- **Effects sit on the beat.** Each effect has an anchor:
  - Punch-in and flash start exactly at a drop's `t`. Only drops that would force a cut get them: visible, `timed` and not `off_downbeat`. No effect is placed at an untimed, off-downbeat or possible drop.
  - Pulse and stutter events start on grid beats with confidence ≥ 0.5, or on `kick_cuts`.
  - Push-in runs from a build part's start to its drop.
- Effect kinds and where each can occur. Each one's setting is looked up in the part that contains its anchor:
  - `punch_in`: at the drop downbeat (drop part)
  - `flash`: at the drop downbeat (drop part)
  - `pulse`: on kicks in drop parts
  - `stutter`: in the beats right before a drop (the part containing that window, usually the build)
  - `push_in`: across a build part (build part)
- Intensity is an integer from 0 to 100 (slider step 5). Defaults:
  - `punch_in`: on, 50
  - `push_in`: on, 50
  - `pulse`: off, 50
  - `flash`: off, 50
  - `stutter`: off, 50
- The shapes are pinned here and implemented once, in `ui/src/lib/effects.ts`. The engine stores events; the UI evaluates them. Here `i` = intensity / 100 and `b` = the local beat period.
  - `punch_in`: scale jumps to `1 + 0.25·i` at the drop and eases out (cubic) to 1 over 4 beats. It is clipped at the end of its shot.
  - `pulse`: on each kick, scale jumps to `1 + 0.06·i` and decays linearly to 1 over 0.5 beat.
  - `push_in`: scale rises linearly from 1 at the build start to `1 + 0.15·i` at the drop. It spans cuts, and each shot carries the build's full ramp.
  - `flash`: a white overlay at opacity `0.9·i` that fades linearly to 0 over `max(0.5·b, 0.12 s)`.
  - `stutter`: the window is the last 1 beat before the drop when `i` < 34, 2 beats when `i` < 67, and 4 beats otherwise. Each beat in the window is one event. Inside an event the picture loops the first `slice_s` of that beat: ¼ beat, or ⅛ beat for the final beat. Video only; the master audio is never touched.
  - Scales multiply, and the product is capped at 1.35. Zoom is centered, and the picture is clipped to the program frame.
- Per-part overrides are keyed by a time inside the part. At read time they resolve to the containing part, as 2a names and 2b `PartOverride` do.
- Clips are stored in `project.json` as `Clip{id, start, end, name, source: "drop"|"span", drop_t}`, keyed by master time. A clip's song is resolved at read time. A clip is never deleted automatically. A drop clip's default span runs from 32 grid beats before the drop to 64 grid beats after it: 8 bars before to 16 bars after. Both ends are clamped to [0, duration].
- Placing effects takes ≤ 50 ms for a 35-min set. The preview never sets React state per frame: transforms, the flash opacity and stutter drawing are written to refs from the existing clock tick or a rAF loop.
- Copy follows DESIGN.md Voice: sentence case, verbs on buttons, and errors say what to do. Part kinds read "Calm, Groove, Build ↗, Drop, Mix ⇄".

## Review Focus
1. **The song map changes after effects were placed** (a drop moved, removed or promoted; a part renamed; bars shifted). The effects follow the new drops at once, even while the edit is stale. Nothing ever flashes or zooms at a time that is no longer a drop. Tests: Task 2 (`effects_hash` re-place on view), Task 1 (the moved drop moves its punch-in).
2. **The user seeks, scrubs or loops into the middle of a punch-in, a push-in or a stutter.** The frame comes from time alone (`effectFrame(shot, t)`). If a stutter has no captured frames it passes the picture through. Leaving the window never leaves a frozen frame or a stuck zoom. Test: Task 5.
3. **A drop sits close to the set's start or end, or two drops sit closer than 8 bars.**
   - Clip spans clamp to [0, duration].
   - Push-in and stutter windows never start before 0.
   - A stutter window never starts before the previous drop's `t` + 4 beats. If that leaves no beats, there is no stutter.
   - A punch-in is clipped by the next drop's cut.
   - Tests: Task 1, Task 3.
4. **Beat-unsure stretches inside drops or stutter windows.**
   - Pulse uses `kick_cuts` there, or nothing.
   - Stutter skips beats under 0.5 confidence.
   - An untimed drop gets no effects, and the inspector says why ("No effects here: the drop's time isn't sure").
   - Test: Task 1.
5. **Clip names and lifecycle.**
   - Renaming to blank returns a drop clip to its automatic name; a span clip falls back to its time range.
   - A name over 80 characters gets 400 `invalid_op`.
   - Adding a drop that already has a clip adds nothing. It returns `existing`, and the UI selects that clip.
   - A clip whose drop was later removed keeps its times and shows "Its drop is gone from the song map".
   - Clips survive a re-analysis.
   - Tests: Task 3, Task 7.

## Calls made in this plan (user to check)
- **Effects on by default: punch-in and push-in at 50.** Flash, beat pulse and stutter are off until switched on. Cost: the first edit looks subtle, and the loud effects need one click each.
- **Intensity is 0–100. The pinned maximums are:**
  - punch-in 1.25× zoom
  - pulse 1.06×
  - push-in 1.15×
  - flash 90 % white
  - The total zoom is capped at 1.35×.
  - Cost: the preview of a 4K source zoomed from a proxy looks softer than the export will in Phase 3.
- **Effects are re-placed automatically when the song map changes, but the cameras are not.** Cost: for a moment the effects can follow the new drops while the cuts still follow the old ones, until **Update edit** is clicked (the stale notice already says so).
- **The stutter is video only.** The audio keeps playing. Its preview loops captured frames on a canvas, and a stutter reached by seeking into its middle shows no repeat until it is played into. Cost: the preview is an approximation; Premiere keyframes are Phase 3.
- **CSS transforms and a canvas, no WebGL.** None of the five effects needs a shader. Cost: none now. Phase 4 grading effects may need WebGL.
- **Effects in the preview can be switched off.** The switch is on by default and off when the OS asks for reduced motion. Effects are content, not UI motion, so the DESIGN.md Motion rule gets an explicit exemption with this switch. Cost: one more control.
- **Effects are per part, not per shot.** Lock keeps a shot's camera but not its effects. Cost: an effect can't be removed from one shot; switch it off for that part instead.
- **Clips store a drop time instead of the spec's `drop_id`, and no `song_id`.** Analysis ids change on re-analysis, while times survive (as in 2a). The song is found from the time when the list is shown. Cost: none visible.
- **Drop clips keep an automatic name ("{Song} · Drop {n}") until renamed.** Renaming a song renames its clips. Range and part clips get a fixed name when they're made: "{Song} · {part name}" or "{Song} · 12:04–12:36". Cost: renumbering a drop (adding an earlier drop) renumbers its clip.
- **"Add as clip" is on visible drops only.** Promote a possible drop first. A range or part clip snaps each end to the nearest confident downbeat within 1 bar and must be at least 4 beats long. Cost: one extra click for possible drops.
- **Deleting a clip has no confirmation.** It's undoable through the shared undo history (2b ruling 7). Cost: none.
- **"Use these settings for new projects" (§5.8) saves Energy and effects only**, to `BOOTHSYNC_HOME/defaults.json`. Camera ratios stay per project because camera ids differ between sets. Cost: ratios are set for each project.
- **Not in 2c:**
  - the Clips dial-in workflow: trims, the clip's own cuts and effects, formats (Phase 4)
  - Premiere keyframes (Phase 3)
  - per-shot effect edits
  - the "no cut inside a long blend" option for mixes (still deferred from 2b)

---

### Task 0: UX design pass for effects and the clip bank (controller)
- [ ] The controller runs `ux-engine:ux-design` with this intent: the DJ dresses the generated cut with a few beat-locked effects and grabs the moments worth posting while reviewing. Drops stay the anchors. Effects must read as part of the music, never as UI noise. Adding a clip is one click and changes nothing else. Surfaces:
  - (a) **Effects section** in the edit panel (`.edit-panel`): five rows, each with a switch, an intensity slider (0–100, step 5, value shown) and where it applies ("On drops", "Kicks in drops", "Before drops", "Through builds"). Also **Effects in preview** on/off, and **Use these settings for new projects**.
  - (b) **Part inspector** (drop and build only): "Effects here: Project · Custom". Custom shows that kind's effects. Untimed drops get "No effects here: the drop's time isn't sure".
  - (c) **Shot inspector**: a read-only line listing the effects in the shot.
  - (d) **EDIT lane**: quiet effect marks (e.g. a tick at punch/flash, a ramp under push-in). They must stay quieter than the drop lines.
  - (e) **Add as clip** on the selected drop (song-map action bar and drop popover), in the part inspector and in the range inspector. Also the "Already in clips" state.
  - (f) **Clips list** beside the Timeline. The designer chooses its home, for example a `.tl-side` tab or the edit panel. Each row shows the name, song, length in bars and time. Actions: rename inline, delete, jump to (seeks the playhead and selects the range). Also covers the empty state, the "Its drop is gone from the song map" note, and clip marks on the ruler or song map.
  - (g) **Keyboard**: free keys only. Check them against `TIMELINE_SHORTCUTS` and 2b rulings 1–3 and 15. Suggested: `C` add a clip from the selection, `⇧E` effects in preview.
  - (h) **States**: no edit yet (effects disabled with the reason), no visible drops, preview effects off, save failed, and an empty clip bank.
- [ ] Save the output to `docs/superpowers/specs/2026-11-17-boothsync-ui-phase2c-ux.md`.
- [ ] DESIGN.md additions:
  - `--fx-flash` (white, preview only)
  - the clip mark token(s)
  - an effect-mark style for the lane
  - `.clip-row`
  - Motion: "Effects in the program monitor are content, not UI motion. They follow the Effects in preview switch, which defaults off under `prefers-reduced-motion`."
- [ ] Open questions are answered with designer defaults and listed as rulings. Commit.

### Task 1: Effect placement (pure)
**Files:** create `engine/src/boothsync/edit/effects.py`. Modify:
- `edit/models.py`: add `ShotEffect`; add `Shot.effects: list[ShotEffect] = []` and `Edit.effects_hash: str = ""`. Old edits still load.
- `project/models.py`: add `EffectSetting`, `EffectSettings`, `PartEffects`, and `Project.effect_settings: EffectSettings = EffectSettings()`.

Tests: `engine/tests/test_edit_effects.py`.

**Interfaces:**
- Produces (`project/models.py`):
  - `EffectKind = Literal["punch_in", "pulse", "flash", "stutter", "push_in"]`
  - `EffectSetting(on: bool, intensity: int = 50)` (0–100, validated)
  - `PartEffects(t: float, effects: dict[EffectKind, EffectSetting])`
  - `EffectSettings(punch_in=EffectSetting(on=True), push_in=EffectSetting(on=True), pulse=EffectSetting(on=False), flash=EffectSetting(on=False), stutter=EffectSetting(on=False), parts: list[PartEffects] = [])`
- Produces (`edit/models.py`): `ShotEffect(kind: EffectKind, start: float, end: float, amount: float, ramp: tuple[float, float] | None = None, slice_s: float | None = None)`.
  - `amount` = intensity / 100.
  - `ramp` = (build start, drop t), for `push_in` only.
  - `slice_s` is for `stutter` only.
  - `start` and `end` are the event clipped to the shot. Push-in keeps its full `ramp`, so the zoom stays continuous across cuts.
- Produces (`edit/effects.py`):
  - `place_effects(shots: list[Shot], a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings) -> list[Shot]`
  - `effects_hash(a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings, shots: list[Shot]) -> str`: sha256 over the drop/part/grid digest, the kick features, `fx`, and the shot edges.
  - `setting_at(fx: EffectSettings, a: EffectiveAnalysis, kind: EffectKind, t: float) -> EffectSetting`: the part override for the part containing `t`, else the project setting.
- Rules (on top of Global Constraints):
  - Effect drops = visible ∧ timed ∧ ¬off_downbeat.
  - **Pulse kicks** are the grid beats with confidence ≥ 0.5 inside drop parts whose bar's `kick` ≥ 0.5 × the median `kick` of all drop-part bars (whole set if no drop parts), plus the `kick_cuts` inside drop parts. A punch-in's first beat is skipped (the punch already hits it).
  - The **stutter window** is clamped to ≥ 0 and to ≥ the previous effect drop's `t` + 4 beats.
  - **Push-in** comes only from build parts that end at an effect drop.
  - Intensity 0 or `on=False` places nothing.
- [ ] **Tests** (synthetic grid, parts, bars and shots):
  - A drop at 140 BPM gets a punch-in starting exactly at `t` with end = min(t + 4 beats, shot end), and a flash with end = t + max(0.5 b, 0.12).
  - Pulse lands on every kick beat of the drop part except the first. A bar with low kick gets none.
  - Stutter at intensity 20/50/90 makes 1/2/4 events. The last has `slice_s` = ⅛ b; the others ¼ b.
  - Push-in on a build spanning 3 shots gives each shot the same `ramp` = (build start, drop t).
  - Untimed, `off_downbeat` and possible drops get no effects.
  - Beat-unsure inside a drop: pulse appears only at `kick_cuts`. With `kick_cuts is None`, there is none there.
  - A part override switches flash on for one drop only.
  - A moved drop moves its punch-in (a song-map override applied through `effective_analysis`).
  - Review Focus 3: a drop at 1 s puts no stutter or push-in before 0, and a second drop 4 bars after the first gets no stutter.
  - Shots' cameras, edges, locks and flags are unchanged (property test over a randomised edit).
  - A 35-min synthetic set places effects in ≤ 50 ms.
  - An old `edit.json` without `effects` loads.
- [ ] Implement, run the full engine suite, and commit.

### Task 2: Effects in the edit service and API, plus new-project defaults
**Files:** modify:
- `api/edit_service.py`:
  - Load the stored bar features into `Ctx`.
  - Call `place_effects` at the end of `generate`, `_make`, `patch_settings` and `patch_shots` (after `set_camera`/`restore`).
  - In `view`, re-place and save when `edit.effects_hash` ≠ the current hash.
  - Add `patch_effects`.
- `api/edit.py`: add the route.
- `edit/store.py`: keep effect settings out of `inputs_hash`.
- `project/store.py`: `create` applies the defaults.

Create `engine/src/boothsync/defaults.py`. Tests: extend `engine/tests/test_api_edit.py`; create `test_defaults.py`.

**Interfaces:**
- `PATCH /api/projects/{id}/edit/effects` takes a partial `EffectSettings` body: any of the five kinds, plus `parts` as a full replacement list. It saves to `project.effect_settings`, re-places the effects on the current edit (if there is one) without regenerating, and returns the edit view.
- The edit view gains `effects: EffectSettings`.
- `restore {edit}` keeps the edit's own `effects` only if its `effects_hash` matches. Otherwise it re-places them.
- `defaults.py` (in `paths.app_dir()`):
  - `ProjectDefaults(energy: Literal[0.5, 1, 2] = 1, effects: EffectSettings = EffectSettings())`, with `parts` always emptied when saved
  - `load_defaults() -> ProjectDefaults` (missing or unreadable → the built-ins, never an error)
  - `save_defaults(d: ProjectDefaults)` (atomic)
- `POST /api/defaults/from-project/{id}` copies the project's Energy and effects (minus the part overrides) and returns `ProjectDefaults`. New projects start from them.
- [ ] **Tests:**
  - Changing effects leaves `status` and every shot's camera and edges unchanged, and moves only `effects`.
  - Review Focus 1: after a drop is moved through the analysis overrides route, `GET edit` → status `stale`, and the punch-in is already at the new time.
  - Locks and `set_camera` keep their effects placement.
  - An invalid intensity (101, -1) → 400.
  - A foreign Origin is refused.
  - Defaults: saved Energy and effects reach a new project; part overrides and ratios don't carry; an unreadable `defaults.json` → built-ins; the test writes only inside the fixture's `BOOTHSYNC_HOME`.
- [ ] Implement and commit.

### Task 3: Clip bank engine and API
**Files:** create `engine/src/boothsync/clips.py` and `api/clips.py`. Modify:
- `project/models.py`: `Clip`, and `Project.clips: list[Clip] = []`
- `app.py`: the router

Tests: `engine/tests/test_clips.py`, `test_api_clips.py`.

**Interfaces:**
- `Clip(id: str, start: float, end: float, name: str | None, source: Literal["drop", "span"], drop_t: float | None = None, created_at: datetime)`.
  - The id is 12 hex chars.
  - `name` None = automatic. Only drop clips can have it None.
  - `drop_t` is the drop's anchor time (`anchor_t`, or `t` for a user drop).
- `ClipView(id, start, end, name: str, auto_name: bool, source, song_id: str | None, song_label: str, drop_n: int | None, bars: float | None, drop_missing: bool)`:
  - `song_label` uses the UI's rule: name, else "Song {n}".
  - `drop_n` is the drop's 1-based index among the song's visible drops.
  - `bars` is the length in grid beats ÷ 4 (None outside the grid).
- `drop_clip_span(a: EffectiveAnalysis, drop: EffectiveDrop) -> tuple[float, float]`: grid beat index k of the drop, then beats k−32 and k+64, clamped to the grid ends and to [0, duration].
- `snap_span(a, start, end) -> tuple[float, float]`: each end goes to the nearest downbeat with confidence ≥ 0.5 within 4 beats; otherwise it stays. Raises `TooShort` below 4 beats.
- `clip_views(clips: list[Clip], a: EffectiveAnalysis | None) -> list[ClipView]`, sorted by start.
  - An auto name is "{song_label} · Drop {drop_n}".
  - Without an analysis, an auto name falls back to "Drop at {m:ss}".
  - A drop is matched by `drop_t` within 0.05 s of a visible drop's anchor; otherwise `drop_missing`.
  - A song is the one containing `drop_t`, or `start` for span clips.
- `GET /api/projects/{id}/clips` → `{clips: ClipView[]}`.
- `PATCH /api/projects/{id}/clips` takes `{ops: [...]}`, all or nothing, with 400 `invalid_op` + index as in 2b. Ops:
  - `add_drop {t}`: a visible drop within 0.05 s, else invalid.
  - `add_span {start, end, name?}`: snapped. The default name is "{song} · {m:ss}–{m:ss}", or the given name (a part clip passes "{song} · {part label}").
  - `rename {id, name: str | null}`: trimmed; blank → null for drop clips and the time-range name for span clips; ≤ 80 chars.
  - `remove {id}`.
  - `restore {clips: Clip[]}`: undo/redo; validated ids unique, start < end, within [0, duration].
- The PATCH returns `{clips, added: id | null, existing: id | null}`. `add_drop` on a drop that already has a clip adds nothing and sets `existing`.
- Clip routes never read or write `edit/edit.json`.
- [ ] **Tests:**
  - Drop span = exactly 8 bars before and 16 bars after on a 140 BPM grid.
  - A drop at 3 s clamps to 0, and a drop near the end clamps to the duration.
  - Snapping lands on downbeats; a 2-beat span → `TooShort` → 400.
  - Duplicate `add_drop` → `existing`.
  - All of Review Focus 5.
  - Renaming a song renames its auto clips.
  - Re-analysis (a new stored analysis with shifted ids) keeps the clips and resolves them.
  - The ops batch is atomic, so one bad op changes nothing.
  - A foreign Origin is refused.
  - `restore` rejects duplicates and bad ranges.
- [ ] Implement and commit.

### Task 4: UI data layer for effects and clips
**Files:**
- `ui/src/api/types.ts`: mirror Tasks 1–3 exactly.
- `api/client.ts`: `patchEffects`, `saveDefaultsFromProject`, `getClips`, `patchClips`.
- Create `ui/src/lib/effects.ts` and `lib/clips.ts`, `lib/useClips.ts`.
- Modify `lib/useEdit.ts`: `setEffects(partial)`. The undo snapshot gains `effects`.
- Modify `lib/history.ts`: clip ops join the one shared undo history (2b ruling 7).

Tests: `lib/effects.test.ts`, `lib/clips.test.ts`, `lib/useClips.test.tsx`, extend `api/client.test.ts`.

**Interfaces:**
- `effectFrame(shot: Shot | null, t: number) -> {scale: number, flash: number, stutter: {start: number, slice: number} | null}`: pure, from the Global Constraints shapes, scale capped at 1.35.
- `effectsAt(shot) -> EffectKind[]` (for the inspector line).
- `useClips(projectId)` → `{clips, add(op), rename(id, name), remove(id), saving, error, lastAdded, lastExisting}`. It's optimistic with rollback, its undo goes through `restore`, and it refetches on `project_changed`.
- [ ] **Tests first:**
  - Punch-in scale = 1.125 at the drop (i = 0.5) and 1 at t + 4 beats.
  - Pulse peaks at the kick and is back to 1 after 0.5 beat.
  - Push-in is halfway at the build's midpoint, on each of the shots it spans.
  - Flash fades to 0 by its end.
  - Product capped at 1.35.
  - `t` outside every event → `{1, 0, null}` (Review Focus 2).
  - Stutter returns its event's start and slice.
  - Clip undo/redo interleaves with edit undo in time order.
  - Rollback on 400.
- [ ] Implement, run vitest and tsc, and commit.

### Task 5: Effects in the program monitor
**Files:** per the Task 0 spec. Modify `components/ProgramMonitor.tsx` and `components/VideoGrid.tsx` (the on-air tile gets a `.fx-layer` wrapper, a `.fx-flash` overlay and a `.fx-stutter` canvas), plus `styles/app.css` and `styles/tokens.css`. Create `lib/useProgramEffects.ts`. Tests: `screens/EffectsPreview.test.tsx`.
- **Every clock tick** (the same tick that picks the visible camera): `effectFrame` is evaluated for the on-air shot. The result is written through refs: `transform: scale()` on the on-air tile's wrapper (origin center, `overflow: hidden`) and the flash opacity. Other tiles are reset to scale 1. No React state is set per frame.
- **Stutter**: on entering an event during playback, the hook captures the on-air video's frames for `[start, start + slice)` with `requestVideoFrameCallback` → `createImageBitmap`. Until the event ends it draws `frames[floor(((t − start) mod slice) / frame_dur)]` to the canvas. The canvas is cleared on leaving, seeking or pausing.
  - With no frames (the playhead arrived by seeking, or there's no `requestVideoFrameCallback`), the picture passes through.
  - Bitmaps are closed after use.
- **Effects in preview switch**: per Task 0. It's remembered per project in `localStorage` (try/catch). Its default is off when `matchMedia('(prefers-reduced-motion: reduce)')` matches. When it's off, the transform is identity and the overlays are hidden.
- Cameras mode never shows effects.
- [ ] **Tests first** (fake clock, stubbed video):
  - A tick at the drop sets scale 1.125 on the on-air tile only.
  - A shot switch mid-punch resets the old tile.
  - Seeking into a stutter draws nothing; playing into one draws captured frames, and leaving clears the canvas.
  - The switch off → identity, and it persists.
  - Reduced motion → default off.
  - No re-render per tick (render-count spy).
- [ ] Implement, run vitest, tsc and the build, and commit.

### Task 6: Effects controls
**Files:** per the Task 0 spec. Modify:
- `components/EditControls.tsx`: the Effects section, plus "Use these settings for new projects" with its saved line.
- `components/TimelineSide.tsx`: the part inspector's "Effects here".
- `components/ShotInspector.tsx`: the effects line.
- `components/EditLane.tsx`: the effect marks.
- `lib/shortcuts.ts`.

Tests: `screens/EffectsControls.test.tsx`.
- Sliders commit on release (2b ruling 12). Changing a switch or an intensity never changes the lane's shots, only the marks.
- [ ] **Tests first:**
  - Switching flash on adds flash marks at every effect drop, and the shots are unchanged.
  - The part's Custom flash off removes only that drop's flash.
  - The untimed-drop reason text shows.
  - Disabled-without-edit shows its reason in text.
  - Undo restores the previous effects.
  - The defaults button shows the saved state.
  - The keyboard shortcuts work per Task 0.
- [ ] Implement, run vitest, tsc and the build, and commit.

### Task 7: Clip bank UI
**Files:** per the Task 0 spec. Create `components/ClipList.tsx`. Modify `components/SongMapActions.tsx` and the drop popover (Add as clip), `components/TimelineSide.tsx` (part and range inspectors: Add as clip), `components/Timeline.tsx` or `SongMap.tsx` (clip marks), `lib/shortcuts.ts`, `screens/TimelineScreen.tsx` and `styles/app.css`. Tests: `screens/ClipBank.test.tsx`.
- **Add as clip** shows "Added {name}" (announced) and selects the new row. An existing clip → "Already in clips" and its row is selected.
- **Jump to** seeks to the clip's start and selects its range on the EDIT lane (snapped to whole shots per 2b ruling 17, only when an edit exists). Rename is inline (Enter saves, Esc cancels). Delete is undoable.
- [ ] **Tests first:**
  - One click on a drop adds "Song 1 · Drop 2" with 24 bars.
  - A second click → Already in clips.
  - A range and a part each add a fixed-name clip.
  - Rename, rename to blank (back to the auto name), and a name over 80 characters (error text, the old name kept).
  - Delete, then ⌘Z restores it.
  - The drop-gone note shows.
  - The empty state copy shows.
  - Jump moves the playhead.
- [ ] Implement, run vitest, tsc and the build, and commit.

### Task 8: Real-set verification (controller)
- [ ] On #012 ("SET 012 PHASE 2B VERIFY", id 10f749c159e9) and #013 ("TEST PHASE 1"):
  1. Open each existing edit (or generate one).
  2. Switch every effect on at 50, then 100.
  3. In the program monitor, check by eye and ear: 5 drops (punch and flash land on the downbeat), 2 builds (push-in ends at the drop), pulse on the kicks of 2 drops, and the stutter before 3 drops.
  4. Record the effect placement time and any dropped frames during playback (rAF gaps > 50 ms over 60 s with all effects on).
  5. Check by script that every effect event's start is on an effect drop, a grid beat with confidence ≥ 0.5 or a kick cut, and that no cameras changed when effects were toggled.
  6. Add a clip from every visible drop, plus one range clip. Rename one, delete and undo one.
  7. Move one drop in the song map. Confirm its effects follow at once, and that its clip still names it, with the clip's times unchanged.
  8. Record the results in README "Verified on", tune the pinned maximums if they read too strong or too weak, and commit.
