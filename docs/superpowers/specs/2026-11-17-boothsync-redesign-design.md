# BoothSync redesign: one design system, a guided step-by-step app

Date: 2026-11-17. Status: approved directions (layout, look, logo); ladder levels and Flash removal decided by the user; this document awaits the user's sign-off.

Mockups (Claude Design canvas, private to the user): https://claude.ai/artifact/EcgQPcccHC7AfTRRhWv2hz
- Row 1: Timeline layout directions; **B · Guided** chosen.
- Row 2: three looks on the Drops step; **Look 2 · Booth** chosen, with rounded corners.
- Row 3: the Cuts step (one cut selected) and the Effects step (All drops selected). The Effects mockup predates the user's call to drop Flash: that step is now **Motion**, with only Motion's controls.

Logo kit: `.design-steward/2026-11-17-ds-audit/logo/kit/` (moves into the repo in Phase 1; see below).

Audits behind this doc (in `.design-steward/2026-11-17-ds-audit/`):
- `canon-report.md`: the design system;
- `ux-audit-shell-projects-import.md`;
- `ux-audit-sync-review.md`;
- the Timeline inventory, in this doc's appendix.

---

## 1. Intent

The user, a DJ who isn't technical, said of the Timeline: "this screen is quite busy and i am not super sure what everything does nor how to interact with it all". They then widened the scope: "fully audit / design every page, screen, box, dialog, modal etc to be production grade and really use a true design system".

**Who it's for.** The user first; other DJs later. So first-run guidance and a real brand matter now, not later.

**What BoothSync is for**, in the user's words: "identifying / selecting every drop and then the cuts and effect, those are the 3 main focuses, and we need to do this super well and intuitively". After that, "a next/separate process for identifying/selecting the clips and their effects edits and cuts". Clips are "instagram reels and tiktok, vertical, 15-60 seconds around a drop".

**Timeline goal**, in the user's words: "super clean and clear and intuitive… right now it is confusing what all is happening and how the cuts and effects are being applied and how we can edit them in bulk or edit them really specifically by section or by cut".

**Success**
- A DJ who has never seen BoothSync can tell, on every screen and without reading docs:
  - what each thing is;
  - what to do next;
  - for any cut or effect, where its setting comes from and how to change it for the whole set, a kind of section, one section, or one cut.
- Every existing behaviour still works: keyboard shortcuts, undo/redo, every state.

## 2. Goals, non-goals, anti-goals

**Goals**
- A true design system:
  - tokens;
  - shared React building blocks (primitives) with variants and states;
  - one voice;
  - all documented in `DESIGN.md`.
- Every screen, panel, menu, popover, dialog, toast, and empty, loading and error state rebuilt on that system.
- The app restructured into guided steps: **Import → Sync → Drops → Cuts → Motion → Clips**.
- One clear model for editing cuts and effects at every level (§5).
- The new BoothSync brand: the Booth look and the Offset Cut logo.
- Fix the bugs the audits found:
  - Sync review "Undo" after accept re-runs sync and loses nudges (P0);
  - Import has no way to remove a broken recording (P1).

**Non-goals (this redesign)**
- The Clips step's working features: beat-snapped trims, per-clip cuts and effects, vertical auto-reframe, and rendering. These are Phase 4 product work (see `2026-11-16-boothsync-phase2-design.md`). This redesign designs the Clips step and reserves its place, but does not build it.
- Premiere export and rendering (Phase 3).
- A phone or tablet layout. BoothSync is a desktop Mac app with a 1280px minimum window.
- A light theme.

**Anti-goals** (failure even if it "works")
- Hiding power. A feature that exists today must stay reachable in at most two clicks or one key from where it's used.
- Silent overwrites: a broad change that wipes a specific change without asking.
- Lost hand edits: a re-roll that undoes something the user set by hand.
- A pretty, generic app. Drops must stay the loudest thing on the timeline, and the footage and waveform stay the colour.
- Jargon on screen (ppm, drift, conf, inliers, residual, "Alive", "EDIT").

## 3. Constraints
- Stack stays: React 19 + TS + Vite and plain CSS with custom properties. No UI kit (MUI, Chakra and the like).
- Offline. Fonts are bundled locally, never fetched.
- Engine stays FastAPI in `engine/`. Engine changes this redesign needs are listed per phase.
- Tests must pass at the end of every phase:
  - `cd ui && npx vitest run && npx tsc -b && npm run build`
  - `cd engine && uv run pytest -q`
  - Tests that assert old labels are updated deliberately in the same change as the label, never deleted to make the suite pass.
- Tests never touch `~/.boothsync`.
- Real-data verification uses #012 "SET 012 PHASE 2B VERIFY" (`10f749c159e9`, first drop at 3:25) and #013 "TEST PHASE 1", or copies of them.
- Effects: after PR Aaron-Wickham/boothsync#1 there are only **Motion** (every shot) and **Flash** (on drops). The user has since said: "i am actually ok with just removing flash and just having 'movement'". **Flash is removed** in Phase 4 (engine, UI, copy, tests, with migration that drops `flash` from saved settings and edits, as PR #1 did for the old kinds). Motion is the only effect.

## 4. Approaches considered

**Layout (Timeline)**
- A · Tidy: today's layout with plain labels, visible undo, and folded mix and effects. Cheapest, but still busy, with no next step.
- **B · Guided (chosen)**:
  - a next-step strip;
  - one contextual side panel instead of two;
  - advanced controls folded;
  - a first-run tour.
- C · Simple/Pro switch: two versions of every screen to maintain, and a DJ may never find Pro. Its "what to do next" checklist idea is folded into B's strip.

**Structure of Drops / Cuts / Effects**
- **1. One timeline screen, three focus modes (chosen).** Steps in the top bar share one mounted timeline, so playback, playhead, zoom and undo history carry across. Lowest rework, and most features and tests carry over.
- 2. Three separate screens. Media remounts on every switch, undo across steps gets awkward, and fixing a drop from Cuts means navigating back.
- 3. One screen with a mode tab in the panel. Barely more guided than today.

**Look**
- Look 1 · Night edit bay: today's graphite and cyan.
- **Look 2 · Booth (chosen)**: true black, amber accent, a frequency-coloured DJ waveform. The user asked for "rounded buttons and less sharp feel", so radii go up.
- Look 3 · Afterhours: violet with display type. More consumer than tool.

**Building blocks**
- **Own small primitives on the existing CSS tokens (chosen).** Offline, no dependency, keeps today's accessible roles that tests use.
- A headless library such as Radix would give accessibility for free, but adds a dependency and changes DOM and roles under many tests. Rejected for now.

**Logo**
- A Offset Cut (chosen), B Clip S, C Cut Play.

## 5. The product model the UI must make visible

### 5.1 Steps
| Step | Focus | Next-step strip examples |
|---|---|---|
| 1 Import | master audio, cameras, recordings | "Add your master audio." / "Add a camera's footage." / "Ready: continue to Sync." |
| 2 Sync | check each camera lines up | "2 recordings need a listen. Play, then accept." / "All synced: continue to Drops." |
| 3 Drops | find, confirm, move, add, remove drops | "6 found, 1 needs a check. Play each drop and confirm it." |
| 4 Cuts | when the picture switches and to which camera | "331 cuts on the beat. Watch a drop; change what you don't like." |
| 5 Motion | the Motion effect: a smooth zoom on every cut, bigger on drops | "Motion zooms in and out on every cut, bigger on drops. Change it for the whole set, a kind of section, one section or one cut." |
| 6 Clips | (Phase 4) pick 15–60 s vertical clips around drops | Shown in the step bar as available after Motion. Before Phase 4 it holds today's clip bank (list, add, rename, delete, jump). |

- A step is marked done (✓) by state, not by visiting it:
  - Import is done when it is ready.
  - Sync is done when nothing needs review.
  - Drops is done when every drop needing a check is confirmed.
  - Cuts and Motion are done once an edit exists.
- Every step stays clickable; steps are guidance, not gates. Where today's app blocks an action (for example, no edit without a synced camera), the strip says why and links to the fix.
- Drops, Cuts and Motion are **one route family over one mounted Timeline**: `/p/:id/drops`, `/cuts`, `/motion`, with `/timeline` redirecting to the right one. Switching steps changes:
  - which rows are lit and which are dimmed (rows never disappear, except camera lanes, which collapse to one line outside Cuts);
  - the side panel's content;
  - the strip.

  Playback, the playhead, zoom, selection where it applies, and one undo history persist across steps.

### 5.2 The editing ladder (Cuts and Motion)
Levels, from broad to specific. The user confirmed the first, third, fourth and fifth; this design adds two.

1. **Whole set**
2. **This song** (added)
3. **All sections of a kind**: all drops, all builds, all grooves, all calm, all mixes
4. **This section**: one part, e.g. Drop 2
5. **From here to here** (added): any dragged range, or several selected sections or cuts
6. **This cut**: one shot

How the levels are stored (builder's calls, settled here):
- **"From here to here" is a one-off bulk edit, not a stored layer.**
  - Applying a setting to a range writes it to every section the range covers, or to every cut when the range is cuts. Nothing new is persisted.
  - Values then read "from Drop 2" or "this cut", never "from this range".
  - The panel says what it will write to: "Applies to 3 sections".
- **Kind level = today's hidden per-kind defaults, made visible and editable.**
  - Cuts:
    - "All drops: cut every 8 beats", "All grooves: every 8", "All calm: every 16", "All mixes: every 16".
    - "All builds: speed up into the drop, 16 → 2 beats", editable as start and end values. A fixed "every N" for builds replaces the ramp.
    - Energy stays at the whole-set level as a multiplier on these. The panel shows effective values with Energy applied: "Drops: every 8 beats · Normal energy".
  - Motion: the per-kind factors become visible "All drops: strength 50" style values. The whole-set strength is the default each kind starts from. The existing factors (drop 1.0 … calm 0.4) become each kind's initial value relative to it, so nothing changes on screen until the user edits.
- **Song level** is stored like a part override, keyed by song. Precedence: section › kind › song › whole set.

UI rules:
- The side panel opens with **"Editing: Whole set › All drops › Drop 2 › Cut 47"**. Each crumb is a button that moves the panel up to that level.
  - Clicking empty timeline means whole set.
  - Clicking a section means that section; clicking a cut means that cut.
  - Shift-click or drag means a range.
  - The kind level is reached from a section's crumb, or from a "Section types" list in the whole-set panel.
- **Every setting shows where its value comes from.** For example:
  - "Cut every 8 beats · from whole set";
  - "Custom for all drops · Whole set: 50 · ↺ Reset";
  - "Motion: zoom in 6% · from all drops".
- **Effective value, most specific wins:** cut › section › kind › song › whole set. A range writes to sections or cuts; see above.
- A section, song or cut with any custom setting carries a small amber dot on the timeline.
- **No silent overwrites.** Changing a level that has more specific overrides beneath it asks once, inline: "Drop 4 has its own Motion setting (30). [Change it too] [Keep Drop 4's]". With several, it says "3 sections have their own setting. [Change them too] [Keep theirs]".
- **Hand edits lock.** Any change made on one cut locks it (today: choosing a camera locks). This includes length, split, merge, camera and its Motion. Re-roll never touches a locked cut and always says how many stay.
- **What each level can set**
  - Cuts:
    - Energy (how often it cuts) / cut every N beats;
    - camera mix;
    - re-roll.
  - At the cut level:
    - length (± 1 beat, or drag either edge, snapped to beats);
    - split at the playhead;
    - merge with next;
    - camera;
    - lock or unlock;
    - re-roll.
  - Motion:
    - Motion on/off and strength;
  - At the cut level: Motion on/off and strength for this cut.

### 5.3 Rows on the shared timeline
| Row | Lit in | Content |
|---|---|---|
| Songs & sections | Drops, Cuts, Motion | songs, then parts (Calm, Groove, Build ↗, Drop, Mix ⇄); numbered drop flags; suggested drops and beat warnings only when "Show" toggles are on |
| Music | Drops (tall), others (short) | the master waveform, coloured by frequency (bass blue, mids orange, highs white), so drops stand out |
| Cuts | Cuts (tall), Motion (dimmed) | one block per shot in its camera colour, with the camera number and length in beats; hovering or focusing says why it cut there ("on the drop", "every 8 beats in Drop 2", "held through an unclear beat") |
| Motion | Motion (tall), Cuts (short) | Motion as an in or out ramp under each shot, its height showing the zoom size |
| Camera lanes | Cuts | coverage per camera; collapsed to one summary line in other steps |

Drop lines stay the brightest mark and run through every row.

## 6. The look ("Booth", rounded)
New tokens replace today's in `ui/src/styles/tokens.css`, under the same names where the role is the same.

**Colour**

Base:
- `--bg` #070708
- `--surface` #111113
- `--surface-2` #18181B
- `--surface-3` #232327
- `--border` #26262B
- `--border-strong` #3A3A41
- `--text` #F2F2F0
- `--text-muted` #A1A1A8

Accent:
- `--accent` #FFB23E (amber), with `--accent-ink` #1A1000 on top of it.
- Amber is used for: the primary action, focus, the playhead, the selection, the current step, and the custom-setting dot.

Status:
- needs-a-look moves from amber to yellow #E9E46A (tint #2C2B17), so it never reads as the accent;
- ok #5FD38D;
- danger #FF6B6B;
- running uses `--text` with a spinner, not the accent.

Camera palette:
- It stays camera identity only.
- Re-check every camera hue against amber and yellow, and swap any that collides. `--cam-6` #E3CF78 does.

Waveform bands:
- `--wave-low` #2F6BFF
- `--wave-mid` #FF9A3C
- `--wave-high` #F2F2F0

Every pair is re-measured for WCAG AA in `DESIGN.md`, as today.

**Shape**
- Radii are softer:
  - `--r-sm` 6px for inputs, buttons and chips;
  - `--r-md` 10px for panels and cards;
  - `--r-pill` 999px for crumbs and toggles.
- Today's "Nothing rounder" rule is replaced.

**Type**
- Inter, bundled locally as woff2 under the OFL; mono stays `ui-monospace`.
- The base size moves from 13 to 14px for body; labels stay 12px.
- The scale and weights are re-derived and written in `DESIGN.md`.

**Density**
- Calmer than today: 32px controls (`--ctl-h`), 36–44px primary buttons, 16/24px gaps.
- Timeline rows keep their sizes per step (§5.3).

**Motion (UI animation)**: unchanged rules. `prefers-reduced-motion` turns off transitions.

**Logo**
- The Offset Cut mark and the outlined Inter Bold wordmark.
- The kit moves to `ui/public/brand/` (favicon set, manifest, app icon) and `docs/brand/` (masters plus `USAGE.md`).
- The app bar shows the horizontal amber-on-black lockup at 22px high.

## 7. The design system (Phase 1 deliverable)
`ui/src/ui/` holds shared primitives. Each one has variants and every state: default, hover, focus-visible, active, disabled with a visible reason, loading and error where they apply. Each keeps today's ARIA roles so tests keep finding them.

**Controls and inputs**
- Button: primary, secondary, ghost, danger; sm/md/lg; icon-only (requires `aria-label`).
- IconButton
- Field: label, hint, error with `aria-describedby`; wraps Input, Select and NumberInput.
- Segmented: a radiogroup with arrow keys. Replaces three implementations.
- Switch
- Slider, with an optional numeric input.

**Navigation**
- Tabs: replaces the private one.
- StepNav: the top-bar steps with done/current/next state.
- Breadcrumb ladder: the editing ladder in §5.2.

**Overlays**
- Menu and ContextMenu:
  - one implementation with arrow keys, Home/End and type-ahead, closing on Esc and on an outside click;
  - submenus (Camera ▸) are supported.
  - Replaces five implementations.
- Popover: closes on outside click, on Esc and on route change.
- Dialog and ConfirmDialog:
  - one implementation; focus starts on the safe action;
  - a scrim click and Esc close it (except when a form is dirty);
  - it scrolls when tall.
  - Replaces three.
- Toast: new. Short confirmations and undoable actions ("Removed Drop 4 · Undo"), in a polite live region.

**Feedback and status**
- Notice: info, warning, error, with an action.
- Badge and StatusPill
- Progress: today's JobProgress.
- Skeleton
- EmptyState: icon, sentence and one action.

**Panels and layout**
- Panel, PanelHeader, Section: the side panel's collapsible "Disclosure" rows (Camera mix ›, Motion ›, More ›).
- NextStepStrip: one sentence plus one primary action, with an optional secondary action.
- InfoTip: the ⓘ next to labels that still need explaining. Hover or focus opens a Popover with one or two sentences.
- Tour: the first-run coach marks.
  - 3–5 per screen, skippable, re-openable from Help;
  - seen-state is stored per screen per user in `localStorage` (wrapped in try/catch);
  - it never blocks a click.
- KeyHint: inline `D`-style key caps.
- ShortcutSheet: the `?` sheet on Dialog. It scrolls, and is grouped by step.

**Showcase**
- A dev-only route `/_design` renders every primitive in every state, on the real tokens. It is used for review and for screenshots in `DESIGN.md`. Hidden in production builds.

**Voice** (added to `DESIGN.md`)
- Plain words: Liveliness (was "Alive"), Your cut / Cuts (was "EDIT"), Drops, Sections (was "parts" in UI copy), "Needs a listen" (was "Needs review"), "Set by hand".
- Verbs on buttons; the same action keeps its name everywhere.
- One Retry wording: "Try again".
- No raw engine errors on screen. Show a plain line, with "Details" for the raw text.

## 8. Phases (one branch and PR each, in order)

### Phase 1: Design system and brand
- New tokens (§6), Inter bundled, the logo kit in place, the favicon and title.
- Primitives (§7) built and tested, and the `/_design` showcase.
- `DESIGN.md` rewritten around the system:
  - tokens and their reasons;
  - components with variants and states;
  - voice;
  - the canon-report conflicts settled (accent rule, input fill, shadow, cursor, selected-state variants, the missing `.shot.no-footage` / `.held-unsure` / `.tile.on-air` CSS, duplicate rules);
  - the Phase 1 UX spec marked superseded where `DESIGN.md` replaces it.
- Existing screens re-skinned by token swap only (no restructuring), so the app looks like Booth right away and nothing breaks.
- Primitives replace hand-built menus, dialogs, segmented controls and switches where they are drop-in swaps.

**Done:**
- `/_design` shows every primitive in every state.
- All tests pass.
- Each screen is screenshotted in the running app on #012, with no visual regressions beyond the new look.

### Phase 2: Shell, Projects home, Import
- App bar with logo, StepNav (all six steps; Drops, Cuts and Motion link to today's Timeline until Phase 4 of this redesign), jobs Popover, ShortcutSheet.
- NextStepStrip on Projects and Import.
- Projects:
  - EmptyState;
  - New project Dialog (placeholder looks like a placeholder; Create's disabled reason is shown).
- Import: one side-panel pattern where it fits, and the audit fixes:
  - **Remove recording** (engine endpoint plus confirm);
  - Continue skips failed recordings with a note;
  - warning-line buttons at `--hit-min`;
  - "GP-Log" in plain words and changeable after choosing;
  - failure text readable, not squeezed;
  - sync % labelled;
  - "Nothing is running" with an action.
- First-run Tour on Import.

**Done:** both audit P1s fixed with tests; Tour; all states verified in the app.

### Phase 3: Sync review
- Strip: "Listen, then accept"; **Accept as synced** becomes the primary action, high in the panel.
- Fine tools (zoom, view mode, Start/Middle/End, check points) fold into "Fine-tune ›".
- Plain words replace ppm, drift, conf and "residual".
- "Next to review ›" appears after each decision.
- **Fix the P0**: a real "Undo accept" (engine endpoint that restores the pre-accept state). Until it exists, the button says "Re-run sync…" and confirms.
- Placing a camera with no audio, offered ahead of typed offsets, as a single-point "mark the moment" flow:
  1. Step frames in the camera preview to a visible hit (a clap, a hand on the deck).
  2. Scrub the master to where it's heard.
  3. Press "These line up". That sets the offset.
  - No drift is estimated; drift stays as computed or zero.
  - It uses existing proxy frame-stepping and the master scrub, so it needs no new engine work beyond saving the offset.
- Nudge buttons say earlier or later.
- Preview failure gets Try again.
- Audition's accessible name follows its label.

**Done:** P0 fixed with an engine and UI test; the audit P1s addressed; Tour.

### Phase 4: Drops, Cuts, Motion on one timeline
- Routes and focus modes (§5.1), rows (§5.3), side panel per step, ladder (§5.2), strips, Tours.
- **Drops step**:
  - panel walks drops one at a time (Hear it / Yes it's right / 1 bar earlier or later / Remove / Next), plus an "All drops" list with status;
  - suggested drops and beat warnings behind Show toggles;
  - D to add one.
  - Existing song-map editing stays: split, merge, rename, move beat 1, boundaries, re-run analysis, reset edits. It lives under the section's panel and the ⋯ menu.
- **Cuts step**: ladder levels 1–6; cut length, split and merge; "why it cut" on hover and focus.
- **Motion step**: ladder levels 1–6 for Motion; Motion row. **Flash removed** everywhere (engine `EffectKind = "motion"` only, UI, copy, `DESIGN.md`, tests), with migration.
- **Clips** in the step bar opens today's clip bank as a panel (list, add, rename, delete, jump) until Phase 4 product work.
- **Engine work this phase needs:**
  1. 3-band peaks for the master waveform. Stems or a filterbank already exist for analysis; reuse them.
  2. Shot edit ops: set length / move a cut edge (beat-snapped, neighbour absorbs), split at time, merge with next. All are undoable, and each locks the shots it touches.
  3. Settings at the song and kind levels for cut rate, camera mix and Motion (a range writes to sections or cuts). Today there are whole-set and per-part settings, and per-shot camera.
  4. Per-shot Motion overrides (on/off and strength).
  5. "Why it cut" reasons exposed per shot. The data exists ("Why it cut" today); expose it in words for the hover.
  6. Remove Flash: drop the kind, migrate saved settings and edits, re-place effects (salt bump).
- Every shortcut in today's `TIMELINE_SHORTCUTS` keeps working. The `?` sheet is regrouped by step.

**Done:**
- A user can do each ladder level for cuts and for Motion in the app on #012.
- All existing Timeline keys and undo are unchanged.
- All tests pass, with old-label assertions updated.

### Later (not this redesign): Clips step product work (the original Phase 4)
Beat-snapped trims, per-clip cuts and effects, 9:16 auto-reframe, render for Reels and TikTok. The design system and the step slot are ready for it.

## 9. Calls made in this design (for the user to check)
- **"Timeline" is renamed into three steps (Drops, Cuts, Motion), and "Alive" becomes "Liveliness".** Cost: old docs and screenshots use the old words.
- **Two editing levels added beyond those asked for: "This song" and "From here to here".** Cost: more engine work in Phase 4.
- **Every hand edit to a cut locks it.** Cost: re-roll can't change a cut you only nudged. Unlock to free it.
- **Inter replaces the system font.** It's bundled (about 300 KB, OFL). Cost: slightly bigger app; not the native Mac font.
- **"Needs review" becomes "Needs a listen", in yellow, not amber.** Cost: one more status colour to learn.
- **Phase 1 re-skins everything before any screen is restructured.** Cost: for a while the old layouts wear the new look.
- **The effects step is called "Motion", the effect's existing name.** The user said "movement"; Motion is what the app and PR #1 already call it. Cost: none; rename later is one copy change.
- **Flash is removed, not hidden.** Cost: bringing it back means rebuilding it.
- **Both added ladder levels are kept (user: "do what you think makes most sense").**
- **Steps never block.** Cost: a user can jump to Cuts with unconfirmed drops. The strip says so.

## 10. Left to the builder
- Exact pixel sizes, spacing tokens and type scale, within §6. Write them in `DESIGN.md` with reasons.
- Component APIs and file layout inside `ui/src/ui/`.
- Which existing CSS classes are deleted or kept as aliases during migration.
- Tour copy, InfoTip copy and empty-state copy, following the Voice rules.
- Engine data shapes for the new ops and levels, following the existing `edit.ts` / `useEditActions` and engine patterns.
- How to get the 3-band waveform: reuse stems, or filter in the peaks job.

## Appendix: what today's Timeline does (must keep working)
The full inventory of controls, menus, ~30 keys, states, the inspector logic and the test selectors is in `.design-steward/2026-11-17-ds-audit/timeline-inventory.md`. In short:
- **Keys**:
  - Space, J/K/L, T;
  - arrows ± ⇧, ↑/↓, Home/End ± ⇧, =/−, \;
  - P, ⇧E, ⇧L, ⇧R;
  - 1–6, A, ,/. ± ⇧, C, ⇧C;
  - [ ] (± ⌥), ⇧N, B/⇧B, D, S, R, ⌫, ⌥←/→ (± ⇧);
  - ⌘Z/⇧⌘Z; Esc.
- **One undo history** spans song-map edits, edit changes and clips.
- **Menus**: song map ⋯, item ⋯, edit ⋯, the shot context menu with Camera ▸, and clip row ⋯.
- **Dialogs**: Re-run analysis, Reset edits, Unlock all.
