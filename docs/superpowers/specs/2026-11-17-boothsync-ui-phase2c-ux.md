# BoothSync Phase 2c design: effects and the clip bank (Timeline)

Before writing this I read: plan Task 0, the plan header, Global Constraints, Review Focus and "Calls made"; the Phase 2b UX spec (its rulings 1–20 stay binding); `DESIGN.md`; `lib/shortcuts.ts` (`TIMELINE_SHORTCUTS`); and `EditControls.tsx`, `TimelineSide.tsx`, `ShotInspector.tsx`, `EditLane.tsx`, `SongMapActions.tsx` (`DropActions`, `PartActions`, `itemMenu`), `ProgramMonitor.tsx` and the `.tl-top`, `.tl-side`, `.edit-panel`, `.drop-line` and `.tile-cap` rules in `app.css`.

Everything uses existing tokens and classes, except the additions listed in "DESIGN.md additions". The app has no switch and no tab component yet, so this spec adds `.switch` and `.panel-tabs`.

---

## Intent Brief
- **User:** the same DJ as 2b, editing their own multi-camera set on a desktop Mac. Not technical. Keyboard-heavy, watching and listening while they work.
- **Primary action:** dress the generated cut with a few beat-locked effects and keep the moments worth posting as clips, while reviewing.
- **Secondary actions:** set an effect's strength, switch effects on or off for one drop or build, turn the preview of effects off, rename, find and delete clips, save their settings for new projects.
- **Context:** the Timeline screen from 2b: program monitor, edit panel, EDIT lane, song map and side inspector. Playback runs while they change things.
- **Anchors:** drops. Effects must read as part of the music, never as UI noise. Nothing on the Timeline may be louder than a drop line, effect marks included.
- **Worst case:** an effect fires where there is no longer a drop; changing an effect re-rolls the cut; adding a clip changes the selection, the tab or the edit; they can't tell why effects aren't showing.
- **Success:** the first edit already has punch-ins and push-ins; turning one more effect on is one click; adding a clip is one click (or `C`) and nothing else moves.

---

## Design rationale
- **Effects live in the edit panel, under the camera mix.**
  - They are generator settings, like Energy and the mix, and they belong beside the picture they change.
  - The rows follow the music: Push-in (builds), Stutter (just before), Punch-in and Flash (the drop), Beat pulse (in the drop). Reading top to bottom is reading build → drop.
  - Each row says where it lands ("Through builds", "On drops") and how many places it has, so a switch that "does nothing" (no drops yet) explains itself.
- **The clip bank is a second tab of the edit panel: "Edit · Clips".**
  - `.tl-side` is the selection inspector. Jump to selects the clip's range, which takes over `.tl-side`. If the list lived there it would disappear the moment it was used.
  - A tab beside the picture keeps the list on screen while the inspector shows the clip's range, and while the video plays.
  - Clips need the song map, not an edit, so the Clips tab works before the first edit too. A section under the edit controls would hide behind Generate.
- **Adding a clip changes nothing else.** No tab switch, no selection change, no seek. The button turns into "In clips", the tab count goes up by one, and a polite announcement confirms it.
- **Effect marks in the EDIT lane are a 6px band along the bottom, in muted grey at 55%.** The drop line is 2px of `--text` through the whole lane, so the marks stay under it. They are shapes (a ramp, a fall, ticks, dots), never colours, and never camera colours.
- **The preview switch is honest about itself.** When effects are hidden in the preview, the program caption says "Effects off", so the DJ never thinks the effects are broken.
- **Clip marks on the ruler are bookmarks, not targets.** A 3px neutral bar along the top of the ruler shows where clips are. The list is how you act on them.
- **Pushback on the brief: there is no drop popover.** A drop's actions live in the side inspector (`DropActions`), its right-click menu and the inspector's `⋯` menu (`itemMenu`). "Add as clip" goes in all three (Ruling 9).

---

## ASCII wireframes

### A. Edit panel, Edit tab with Effects (edit ready, scrolled to Effects)
```
┌─────────────────────────────────────┐
│ [Edit] Clips 3   [Out of date]  [⋯] │ ← .panel-head .panel-tabs (active: --text, 2px --text underline)
├─────────────────────────────────────┤
│ … actions, Energy, Camera mix (2b)  │
│                                     │
│ Effects                    Saved    │ ← .side-sub + .save-state
│ [●━] Show in preview           ⇧E   │ ← .switch (on)
│                                     │
│ [━●] Push-in    Through builds · 4  │ ← .fx-row line 1: switch, name, where · count
│      ──────────●──────────     50   │   line 2: range 0–100 step 5, mono value
│ [●━] Stutter    Before drops        │   (off: slider at 45%, no count)
│      ──────────●──────────     50   │
│ [━●] Punch-in   On drops · 6        │
│      ──────────●──────────     50   │
│ [●━] Flash      On drops            │
│      ──────────●──────────     50   │
│ [●━] Beat pulse Kicks in drops      │
│      ──────────●──────────     50   │
│                                     │
│[Use these settings for new projects]│ ← .btn.ghost
│ Saves Energy and effects. The camera│
│ mix stays with this project.        │
│                                     │
│ Alive 64 · 212 shots · median 8 bts │ ← 2b stats, unchanged
└─────────────────────────────────────┘
 [●━] = .switch off (knob left, --surface-3 track)   [━●] = on (knob right, --text track)
```

### B. Effects section states
```
No edit yet                            No visible drops                       Preview off (reduced motion)
┌──────────────────────────────────┐   ┌──────────────────────────────────┐   ┌──────────────────────────────────┐
│ Effects                          │   │ Effects                          │   │ Effects                          │
│ Generate an edit to use effects. │   │ ⓘ No drops in the song map yet,  │   │ [●━] Show in preview         ⇧E  │
│ (rows drawn, all disabled 45%)   │   │   so there's nowhere to put      │   │ Off because your Mac is set to   │
└──────────────────────────────────┘   │   effects. Mark a drop with D.   │   │ reduce motion. Effects are still │
                                       │ [━●] Punch-in   On drops · 0     │   │ in the edit.                     │
Stale edit                             │ …rows stay enabled               │   │ …rows as A                       │
┌──────────────────────────────────┐   └──────────────────────────────────┘   └──────────────────────────────────┘
│ Effects                          │
│ ⓘ Effects already follow the new │   Save failed
│   drops. Update the edit to move │   ┌──────────────────────────────────┐
│   the cuts too.                  │   │ Effects       Not saved. Retry   │ ← --danger, Retry is a .btn.ghost.inline-btn
└──────────────────────────────────┘   │ (slider back at its saved value) │
                                       └──────────────────────────────────┘
```

### C. Part inspector (`.tl-side`), Effects here
```
Drop part, Custom                      Build part, Project                    Drop part, untimed drop
┌──────────────────────────────────┐   ┌──────────────────────────────────┐   ┌──────────────────────────────────┐
│ Drop · Song 1                [⋯] │   │ Build ↗ · Song 1             [⋯] │   │ Drop · Song 2                [⋯] │
│ (2a + 2b content: Cut every,     │   │ (2a + 2b content)                │   │ (2a + 2b content)                │
│  Cameras, Re-roll this part)     │   │ Effects here                     │   │ Effects here                     │
│ Effects here                     │   │ [Project|Custom]                 │   │ No effects here: the drop's time │
│ [Project|Custom]                 │   │ Push-in 50 · Stutter off         │   │ isn't sure. Confirm it with Drop │
│ [━●] Punch-in        ──●──  50   │   │                                  │   │ time is right to add them.       │
│ [━●] Flash           ─●───  35   │   │ [Add as clip]                    │   │ [Add as clip]                    │
│ [●━] Beat pulse      ──●──  50   │   └──────────────────────────────────┘   └──────────────────────────────────┘
│ [Add as clip]                    │     Project: one muted summary line of the project values for this kind.
└──────────────────────────────────┘     Custom: compact .fx-row (one line: switch, name, slider, value).
```

### D. Drop, range and shot inspectors: clip actions and the effects line
```
Drop selected                          Drop already in clips                  Range (map range or shots)
┌──────────────────────────────────┐   ┌──────────────────────────────────┐   ┌──────────────────────────────────┐
│ Drop 2 · Song 1              [⋯] │   │ Drop 2 · Song 1              [⋯] │   │ 14 shots selected            [⋯] │
│ (2a facts, nudges)               │   │ (2a facts, nudges)               │   │ (2b facts, Lock all …)           │
│ [Add as clip]  [Remove drop]     │   │ In clips as Song 1 · Drop 2.     │   │ [Add as clip]                    │
│                                  │   │ [Show in clips]  [Remove drop]   │   │ (< 4 beats: disabled,            │
└──────────────────────────────────┘   └──────────────────────────────────┘   │  "A clip needs at least 4 beats.")│
                                                                              └──────────────────────────────────┘
Shot inspector (2b), one new facts row
┌──────────────────────────────────┐
│ Shot · [2] DJ face          [⋯]  │
│ 0:22:41.380 – 0:22:44.808        │
│ 8 beats · 3.43 s                 │
│ Why it cut: Drop                 │
│ Effects  Punch-in, Beat pulse    │ ← "None" when empty; "· off in preview" when the switch is off
│ Alive 72                         │
└──────────────────────────────────┘
```

### E. EDIT lane and ruler close-up (about 30 s in view, a build into Drop 2)
```
Ruler   │▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀│        ← .clip-mark: 3px at the ruler top
        │22:20        22:30        22:40┃       22:50        23:00 │          (selected clip: --text)
Parts   │ Build ↗                     ┃▌Drop                     │
Edit    │▔1▔▔▔▔▔│▔3▔▔▔▔▔│▔2▔▔▔│▔1▔▔│▔3▔┃▔2▔▔▔▔▔▔│▔1▔▔▔▔│▔3▔▔▔▔▔▔▔▔│
        │ Wide  │ Crowd │DJ fa│Wide│Cr ┃DJ face │ Wide │ Crowd    │
        │      ___...---'''''''''·:·:┃◣▄▄___ ╷ ╷ ╷ ╷ ╷ ╷ ╷ ╷ ╷ ╷ │        ← 6px .fx-band above the lock bar
        │▁▁▁▁▁▁▁│                    ┃                            │        ← 2b lock bar (unchanged)
          push-in ramp     stutter  ┃ flash block, punch-in fall, pulse ticks
                           dots     drop line: 2px --text, full height, louder than every mark
```
- `.fx-mark.push`: a ramp rising from 0 to 6px over the build, to the drop.
- `.fx-mark.stutter`: a row of 2px dots, 2px tall, one per beat in the window.
- `.fx-mark.flash`: a 3px-wide, 6px-tall block right after the drop line.
- `.fx-mark.punch`: a fall from 6px to 0 over its 4 beats (cubic, as the effect), clipped at the shot end.
- `.fx-mark.pulse`: 1px × 3px ticks on each kick, drawn only when ≥ 3px apart (the 2a `.downbeat-tick` rule).
- All in `--fx-mark`. Below 1px width a mark isn't drawn.

### F. Edit panel, Clips tab
```
Clips                                  Empty                                  Rename (inline)
┌─────────────────────────────────────┐ ┌─────────────────────────────────┐ ┌─────────────────────────────────────┐
│ Edit [Clips] 3                      │ │ Edit [Clips]                    │ │ Edit [Clips] 3                      │
├─────────────────────────────────────┤ ├─────────────────────────────────┤ ├─────────────────────────────────────┤
│▌Song 1 · Drop 1                 [⋯] │ │ No clips yet. Select a drop and │ │ ┌──────────────────────────────┐    │
│▌Song 1 · 24 bars · 0:08:12–0:08:53  │ │ choose Add as clip, or press C. │ │ │Warehouse opener│             │    │
├─────────────────────────────────────┤ │ Clips are kept for social posts │ │ └──────────────────────────────┘    │
│ Song 2 · Build ↗                [⋯] │ │ later.                          │ │ Song 1 · Drop 1 if left empty.      │
│ Song 2 · 16 bars · 0:15:40–0:16:07  │ └─────────────────────────────────┘ │ Song 1 · 24 bars · 0:08:12–0:08:53  │
├─────────────────────────────────────┤                                     └─────────────────────────────────────┘
│ Song 3 · Drop 1                 [⋯] │   Loading: two 32px .skeleton rows.
│ Song 3 · 24 bars · 0:22:30–0:23:11  │   Load failed: .notice.error "Couldn't load clips." [Retry]
│ ⓘ Its drop is gone from the song map│
└─────────────────────────────────────┘
 ▌ = current clip (its span is the selection): --selected-bg + --selected-bar
 [⋯] menu: Jump to · Play from start · Rename · Delete (danger text)
```

### G. Program monitor caption with the preview switch off
```
┌──────────────────────────────────────────────────────┐
│[2] DJ face · Booth   Locked   Effects off            │ ← .tile-cap; "Effects off" muted --fs-xs
│                                                      │
│     program picture (zoom/flash/stutter live here,   │ ← .program-fx wraps only the picture;
│     caption, slates and crop guide never zoom)       │   caption, slates and crop guide sit outside it
└──────────────────────────────────────────────────────┘
```

---

## Component spec

### `<EditPanel>` tabs (`.panel-head` + `.panel-tabs`)
- The head's `<h2>Edit</h2>` becomes a `.panel-tabs` `role="tablist"` `aria-label="Edit panel"` with two `role="tab"` buttons: "Edit" and "Clips". The Clips tab carries the count as a muted mono `.tab-count` ("3"); none when 0.
- Active tab: `--text`, 600, a 2px `--text` underline. Inactive: `--text-muted`, 500. Hover moves the text to `--text`. No accent (accent is reserved).
- The "Out of date" badge sits after the tabs and shows on either tab. The `⋯` Edit actions menu shows on the Edit tab only.
- Each tab panel is `role="tabpanel"` with `aria-labelledby`. Both stay mounted; the hidden one gets `hidden`.
- The chosen tab is per project in `localStorage` key `boothsync:edit-tab:{projectId}` (try/catch; default Edit).
- With no edit yet, the Clips tab still works. With the master unset there is no panel at all (2b), so no clips either.

### Effects section (Edit tab, after Camera mix, before the stats)
- **Head row:** `<h3 className="side-sub">Effects</h3>` and a `.save-state` (Saving… / Saved / "Not saved. Retry" in `--danger`).
- **Preview switch:** a `.switch` "Show in preview" with the key hint "⇧E" (muted mono `--fs-xs`, `aria-hidden`).
  - Off because of `prefers-reduced-motion` (and never switched by them): help line "Off because your Mac is set to reduce motion. Effects are still in the edit."
  - Off by their choice: help line "Effects are in the edit but not shown here."
  - Stored app-wide in `localStorage` key `boothsync:fx-preview` (try/catch), `"on"|"off"`. With no stored value it follows `prefers-reduced-motion` (off when reduce). Not a project setting and not undoable.
- **`.fx-row`** (five, in this order: Push-in, Stutter, Punch-in, Flash, Beat pulse). Two lines in the edit panel:
  - Line 1: `.switch` labelled by the name; name (`--fs-sm`, 500); `.fx-where` muted `--fs-xs`: the place word, then " · {n}" with the number of places it was put in the current edit, when on. Places count drops for Punch-in and Flash, builds for Push-in, stutter windows for Stutter, drop parts with kicks for Beat pulse.
  - Line 2: `<input type="range">` 0–100, step 5, full width; the value in mono, right, width `--pct-input-w`.
  - Off: the slider stays visible at 45% (disabled), so the row never reflows when switched. Its `aria-describedby` points at the switch ("Off").
  - Commit: the switch commits on click. The slider commits on pointer-up, `↵`, blur or 400 ms after the last arrow key (2b Ruling 12). It sends the project effect settings; the cut is not regenerated and the lane's shots don't move.
  - While dragging, the preview follows the slider value live (local only), so the DJ hears and sees the strength before committing.
- **Notes** (`.reason.info`, ⓘ, announced "Note:"):
  - no visible drops: "No drops in the song map yet, so there's nowhere to put effects. Mark a drop with D."
  - stale edit: "Effects already follow the new drops. Update the edit to move the cuts too."
- **`[Use these settings for new projects]`** `.btn.ghost`, with the help line "Saves Energy and effects. The camera mix stays with this project." After success the help line reads "Saved for new projects." for the rest of the session. Also in the `⋯` Edit actions menu. No confirm (Ruling 12).

### Part inspector additions (`.tl-side`, part variant, drop and build only)
- Placed after the 2b part section, before the clip action.
- `<h3 className="side-sub">Effects here</h3>` and a `.segmented` radiogroup "Project · Custom".
  - **Project:** one muted line summarising the project values for this kind, e.g. drop: "Punch-in 50 · Flash off · Beat pulse off"; build: "Push-in 50 · Stutter off".
  - **Custom:** compact `.fx-row.compact` rows (one line: switch, name, slider, value) for that kind only. Drop: Punch-in, Flash, Beat pulse. Build: Push-in, Stutter. Seeded from the project values when first switched to Custom. Commit as the edit panel.
  - Switching back to Project drops the override (undoable).
- **No effects here** (the segmented control is replaced by one muted line):
  - drop untimed: "No effects here: the drop's time isn't sure. Confirm it with Drop time is right to add them." (The second sentence only when "Drop time is right" is offered.)
  - drop off the downbeat: "No effects here: the drop isn't on a downbeat."
  - build that doesn't lead into a visible drop: "No effects here: this build doesn't lead into a drop."
- Calm, Groove and Mix parts: no Effects section.
- No edit yet: the section shows "Generate an edit to use effects." and nothing else.

### Shot inspector line
- A `.facts` row "Effects", after "Why it cut": the effect names in the fixed order, comma-separated ("Punch-in, Beat pulse"), or "None".
- With the preview switch off: the value ends " · off in preview" (muted).
- Range inspector: no effects line (Ruling 14).

### `<EditLane>` effect marks
- A `.fx-band` layer inside `.edit-lane`: absolute, `bottom: var(--lock-bar)`, height `--fx-band-h` (6px), full track width, `pointer-events: none`, `aria-hidden`. It sits above the shots' fill and below `<DropLines>`, so a drop line always paints over any mark.
- Marks are drawn from the edit's effect events (not from the settings), clipped to the view, and positioned by the same `timeToX` as the shots.
- Shapes (all `--fx-mark`): `.fx-mark.push` (`clip-path` ramp, 0 → 6px), `.fx-mark.stutter` (2px dots, 2px tall, `radial-gradient` per beat), `.fx-mark.flash` (3px × 6px block, starting 1px right of the drop line), `.fx-mark.punch` (`clip-path` fall, 6px → 0 over the event), `.fx-mark.pulse` (1px × 3px ticks, ≥ 3px apart or not drawn).
- An off effect has no events, so no marks. The preview switch doesn't hide marks: the effects are still in the edit (Ruling 7).
- Never a camera colour, never accent, never animated.

### Program monitor (`ProgramMonitor.tsx`, `VideoGrid` program mode)
- `.program-fx` wraps the visible tile's video box. Its `transform: scale(…)` (centred, `overflow: hidden` on the 16:9 box) is written to a ref from the clock tick, never through React state.
- `.fx-flash`: an absolutely placed overlay inside the box, `background: var(--fx-flash)`, opacity written per frame; 0 when idle.
- `canvas.fx-stutter`: over the picture, drawn only inside a stutter event with captured frames; otherwise cleared and hidden (`visibility`), so leaving a window never leaves a frozen frame.
- The caption (`.tile-cap`), slates and the crop guide sit outside `.program-fx`: they never zoom or flash.
- A slate (no footage, outside the edit) shows no effects.
- With the preview switch off: scale 1, flash 0, stutter hidden, and "Effects off" (muted `--fs-xs`) in the caption once the edit has any effect.
- Cameras mode never shows effects (they belong to the program).

### "Add as clip" (`.btn`, everywhere it appears)
- **Where:**
  - drop inspector: in `DropActions` `.row.actions`, first;
  - drop right-click menu and the inspector `⋯` menu (`itemMenu` drop items), after "Play from 2 bars before";
  - part inspector (any kind), after the Effects section;
  - song map range inspector, and the 2b shots range inspector, after their buttons.
- **Not offered:** possible drops (Make it a drop first), boundaries, songs, beat-unsure stretches, a single shot.
- **Disabled:** a range or part shorter than 4 beats after snapping: "A clip needs at least 4 beats." (visible, `aria-describedby`). Engine lost: "Reconnecting to the engine…".
- **In flight:** the button reads "Adding…" (disabled). No skeleton, no tab switch.
- **Success:** the button area becomes the "already in clips" state; the Clips tab count goes up; live region "Added clip: {name}." Nothing else changes: not the selection, the tab, the playhead or the edit.
- **Already in clips:** shown instead of the button when a clip exists for this drop (by `drop_t`), or a span clip has the same snapped start and end (±1 frame) as this part or range:
  - muted line "In clips as {name}." and `[Show in clips]` `.btn.ghost`. Show in clips switches to the Clips tab, scrolls that row into view and focuses it.
  - If the engine answers `existing` anyway (a race), the same state shows and the announcement is "Already in clips: {name}."
- **Failed:** `.save-state` "Couldn't add the clip. Retry" in `--danger` under the button, Retry as `.btn.ghost.inline-btn`. A 400 shows the mapped reason ("A clip needs at least 4 beats.").

### Clips tab (`.clip-list`, `role="list"`, `aria-label="Clips"`)
- Sorted by start time. Never auto-deleted.
- **`.clip-row`** (`role="listitem"`): two lines, `--row-h` per line plus `--sp-1` padding, 1px `--border` dividers, hover `--surface-2`.
  - The main area is one `<button>` (Jump to) covering both lines:
    - line 1: the name, `--fs-sm` 500 `--text`, clamped with an ellipsis;
    - line 2: "{song} · {bars} bars · {start}–{end}" in `--fs-xs` muted, the times in mono `H:MM:SS`. A clip spanning two songs reads "{Song A} → {Song B}". No resolvable song: "Song unknown". When the grid is unsure over the clip, "{bars} bars" becomes "{s} s".
  - A `⋯` `.btn.ghost.icon-btn` at the right (`aria-label="Actions for {name}"`) opens a `.menu`: Jump to · Play from start · Rename · Delete (danger text).
  - Drop gone: a third line `.reason.info` ⓘ "Its drop is gone from the song map." The clip keeps its times and still jumps.
  - Current: when the selection's span equals the clip's span, the row gets `--selected-bg` and the `--selected-bar`, and `aria-current="true"`.
- **Jump to** (click, `↵`): seeks the playhead to the clip's start and selects its span as a song map range, so `.tl-side` shows the range inspector with "In clips as {name}." Playback state is kept (a playing set keeps playing from the new point). The list keeps focus.
- **Play from start:** seeks to the start and plays.
- **Rename** (menu, `R` on a focused row, or double-click the name): line 1 becomes `.input` (`maxlength` 80) with the name selected.
  - `↵` or blur saves; `Esc` cancels.
  - Placeholder and help for a drop clip: "{automatic name} if left empty." For a span clip: "{start}–{end} if left empty."
  - Failed: the field stays open; under it in `--danger`: "Not saved. Names can be up to 80 characters." (400) or "Not saved. Retry" (network).
- **Delete** (menu, `⌫`/`Delete` on a focused row): no confirm (plan call: undoable through the shared history). The row goes; focus moves to the next row, else the previous, else the empty-state text. Live region "Deleted clip {name}. ⌘Z brings it back." Failed: the row comes back with `.save-state` "Not deleted. Retry".
- **Empty:** "No clips yet. Select a drop and choose Add as clip, or press C. Clips are kept for social posts later." (muted, `--fs-sm`).
- **Loading:** two `.skeleton` rows of 2 × `--row-h`.
- **Load failed:** `.notice.error` "Couldn't load clips." with `[Retry]`.

### Clip marks (`.clip-mark`, ruler)
- One per clip, inside `.tl-ruler`: absolute, `top: 0`, height `--clip-mark-h` (3px), `left`/`width` from `timeToX`, `--r-sm` on unclipped ends, fill `--clip-mark`.
- The current clip's mark uses `--clip-mark-current`.
- Overlapping clips simply overlap (same colour), with a 1px `--bg` gap at each end so neighbours read as two.
- `aria-hidden`, `pointer-events: none` (the ruler stays a scrub target). Marks are never in the song map or the EDIT lane.

### `.switch`
- A `<button role="switch" aria-checked>` with a visible text label (the button's own text, or `aria-labelledby` to the row name).
- Track `--switch-w` × `--switch-h` (28 × 16) with `--r-md`, knob `--r-sm`. No pill: DESIGN.md caps radii at 6px.
- Off: track `--surface-3` with a 1px `--border-strong` border, knob 10px `--text-muted` at the left.
- On: track `--text`, knob `--bg` at the right.
- The hit area is the whole label row (≥ `--hit-min`). Focus ring per States. Knob moves at 120 ms ease-out (none under reduced motion). Disabled per States.

---

## Required states
- [ ] **Master unset:** no edit panel, no Clips tab, no clip marks (2b).
- [ ] **Analysis missing, running or failed:** Clips tab readable (song shown as "Song unknown" where it can't resolve); no "Add as clip" anywhere (there's no song map to select from). Effects section as "No edit yet" or as the edit allows.
- [ ] **No edit yet:** Effects section rows drawn but disabled, with "Generate an edit to use effects." Part inspector: "Generate an edit to use effects." The preview switch stays usable. Clips work.
- [ ] **Edit ready:** wireframes A, C, D, E, F.
- [ ] **No visible drops:** effects ⓘ note; every row's count reads 0; part inspector has no drop parts. "Add as clip" still works on parts and ranges. Possible drops get no clip action.
- [ ] **Effect switched on, no places for it** (e.g. Stutter where every window is beat-unsure): "· 0" in the row. No extra note.
- [ ] **Untimed / off-downbeat drop, build without a drop:** the part inspector lines above; no marks there.
- [ ] **Stale edit:** effects follow the current drops (marks move at once); ⓘ "Effects already follow the new drops. Update the edit to move the cuts too."
- [ ] **Preview effects off:** switch off with its help line; caption "Effects off"; shot inspector "· off in preview"; marks unchanged.
- [ ] **Reduced motion:** preview off by default, help line names the reason. Switching it on is respected and remembered.
- [ ] **Seeking or looping into a punch-in, push-in or stutter:** the frame comes from time alone. A stutter with no captured frames passes the picture through; no stuck zoom or frozen frame after leaving.
- [ ] **Effect save in flight:** "Saving…" in the Effects head; the slider keeps the new value.
- [ ] **Effect save failed:** the control reverts to the saved value; "Not saved. Retry" in `--danger`; announced.
- [ ] **Clip add in flight / failed / already there:** as specified under "Add as clip".
- [ ] **Range too short:** "A clip needs at least 4 beats."
- [ ] **Clips empty, loading, load failed:** as specified under Clips tab.
- [ ] **Clip whose drop is gone:** ⓘ line in the row; jump still works.
- [ ] **Clip near the set's start or end:** times shown clamped (the engine clamps); no special copy.
- [ ] **Rename blank:** returns to the automatic name (drop) or the time range (span); announced "Renamed clip to {name}."
- [ ] **Rename or delete failed:** as specified.
- [ ] **Engine lost:** effect controls, Add as clip, rename and delete disabled with "Reconnecting to the engine…"; the list still jumps and plays; the preview keeps playing effects.
- [ ] **Song renamed:** drop clips with automatic names show the new song name at once.

---

## Keyboard (added to `TIMELINE_SHORTCUTS`; ignored while typing or under a modal)
Checked against `TIMELINE_SHORTCUTS` and 2b rulings 1–3 and 15: `C`, `⇧C` and `⇧E` are unused on the Timeline; `E` stays free for later.

| Key | Action |
|---|---|
| `C` | Add a clip from what the side panel shows: the selected drop, part, map range or shot range. Nothing suitable: announce "Select a drop, part or range to add a clip." Already in clips: announce "Already in clips: {name}." |
| `⇧C` | Show the Clips tab, or back to the Edit tab; focus moves into the shown tab |
| `⇧E` | Effects in preview on or off (announced "Effects in preview on." / "…off.") |
| `↑ ↓` | In the Clips list (focus inside): previous or next clip |
| `↵` | In the Clips list: jump to the focused clip |
| `R` | In the Clips list: rename the focused clip (wins over 2a Rename while focus is in the list) |
| `⌫ Delete` | In the Clips list: delete the focused clip (wins over Remove drop while focus is in the list) |

- Use `e.code` (`KeyC`, `KeyE`). `⇧C` and `⇧E` are handled before the `shiftKey` return, like `⇧N`, `⇧L`, `⇧R`.
- `C` with `⌘` is left to the system (copy). Only bare `C` acts.
- The list keys are handled on `.clip-list` (`onKeyDown`, `stopPropagation`), so the Timeline handler never sees them.
- The `?` sheet gets the three global rows; the list keys go in as one row: "↑ ↓ ↵ R ⌫ — In the Clips list: move, jump to, rename, delete".

## A11y
- **Tabs:** `role="tablist"`/`tab`/`tabpanel`, `aria-selected`, roving tabindex with `←`/`→` between the two tabs. The Clips tab name includes the count: "Clips, 3".
- **Switches:** `role="switch"`, `aria-checked`, a visible label. Disabled switches carry the reason by `aria-describedby`.
- **Effect sliders:** `aria-label="{Effect} strength"`, `aria-valuetext="50 percent"` ("50 percent, off" when the switch is off). The where/count line is linked by `aria-describedby`: "Through builds, 4 places."
- **Effect marks:** `aria-hidden`. Their meaning is in words: the shot button's name gains "effects: punch-in, beat pulse" (2b name format), and the shot inspector line.
- **Program:** effects are never announced during playback (as 2b Ruling 20). Pausing still announces the camera only.
- **Clips list:** each row's button name is "{name}, {song}, {bars} bars, {start} to {end}" plus ", its drop is gone from the song map" when it applies; `aria-current` on the current clip. The `⋯` button is named "Actions for {name}".
- **Inline rename:** the input is labelled "Clip name"; errors linked by `aria-describedby` and announced.
- **Disabled controls:** the reason is visible text next to the control, linked by `aria-describedby`, never a tooltip.
- **Live region (polite):** "Added clip: {name}." / "Already in clips: {name}." / "Renamed clip to {name}." / "Deleted clip {name}. ⌘Z brings it back." / "Flash on." / "Punch-in strength 70." / "Effects in preview off." / "Saved for new projects." / failures.
- **Motion:** effect previews follow the switch (default off under `prefers-reduced-motion`); the switch knob's movement has no transition under reduced motion.
- **Contrast:** marks are decorative (the info is in text). The drop line (`--text`, 15:1 on `--bg`) stays far above `--fx-mark` (about 3:1 on `--bg`). `--clip-mark` is about 4:1 on `--surface`; the current mark (`--text`) is ≥ 9:1.

---

## Copy
| Where | Text |
|---|---|
| Tabs | Edit · Clips |
| Effects head | Effects · Show in preview |
| Effect names (fixed order) | Push-in · Stutter · Punch-in · Flash · Beat pulse |
| Where | Through builds · Before drops · On drops · On drops · Kicks in drops · then " · {n}" when on |
| Preview help | Off because your Mac is set to reduce motion. Effects are still in the edit. · Effects are in the edit but not shown here. |
| Effects notes | Generate an edit to use effects. · No drops in the song map yet, so there's nowhere to put effects. Mark a drop with D. · Effects already follow the new drops. Update the edit to move the cuts too. |
| New-project defaults | Use these settings for new projects · Saves Energy and effects. The camera mix stays with this project. · Saved for new projects. |
| Part inspector | Effects here · Project · Custom · {Effect} {n} / {Effect} off (summary, joined by " · ") |
| No effects here | No effects here: the drop's time isn't sure. · Confirm it with Drop time is right to add them. · No effects here: the drop isn't on a downbeat. · No effects here: this build doesn't lead into a drop. |
| Shot inspector | Effects · None · off in preview |
| Caption | Effects off |
| Clip action | Add as clip · Adding… · In clips as {name}. · Show in clips · A clip needs at least 4 beats. · Couldn't add the clip. Retry |
| Clip names (engine/plan) | {Song} · Drop {n} · {Song} · {part name} · {Song} · 12:04–12:36 |
| Clip row | {song} · {bars} bars · {start}–{end} · {Song A} → {Song B} · Song unknown · {s} s · Its drop is gone from the song map. |
| Clip menu | Jump to · Play from start · Rename · Delete |
| Rename | Clip name · {automatic name} if left empty. · {start}–{end} if left empty. · Not saved. Names can be up to 80 characters. · Not saved. Retry |
| Delete | Not deleted. Retry |
| Empty | No clips yet. Select a drop and choose Add as clip, or press C. Clips are kept for social posts later. |
| Load failed | Couldn't load clips. · Retry |
| Disabled | Reconnecting to the engine… |
| Announcements | Added clip: {name}. · Already in clips: {name}. · Select a drop, part or range to add a clip. · Renamed clip to {name}. · Deleted clip {name}. ⌘Z brings it back. · {Effect} on. · {Effect} off. · {Effect} strength {n}. · Effects in preview on. · Effects in preview off. |
| Undo labels | Turn on {Effect} · Turn off {Effect} · Change {Effect} strength · Change effects in this part · Use project effects here · Add clip · Rename clip · Delete clip |

"Use these settings for new projects" and the preview switch are not in the undo history (they are not project changes).

---

## DESIGN.md additions
1. **`--fx-flash: #FFFFFF`** — the flash effect's overlay in the program monitor only. It is content (part of the picture), never UI chrome, so it is the one pure white in the app.
2. **`--fx-mark: color-mix(in oklab, var(--text-muted) 55%, transparent)`** and **`--fx-band-h: 6px`** — effect marks in the EDIT lane: shapes in a 6px band above the lock bar, about 3:1 on `--bg`, always under the 2px `--text` drop line. Decorative; the words are in the shot inspector.
3. **`--clip-mark: color-mix(in oklab, var(--text-muted) 70%, transparent)`, `--clip-mark-current: var(--text)`, `--clip-mark-h: 3px`** — clip bookmarks along the top of the ruler. Neutral on purpose: accent is reserved, status hues are semantic, camera hues are identity.
4. **`--switch-w: 28px`, `--switch-h: 16px`** — the `.switch` track. Off: `--surface-3` with a `--border-strong` border and a `--text-muted` knob at the left; on: `--text` track with a `--bg` knob at the right. Position, not colour alone, says the state, and the label is always visible.
5. **Components:** `.panel-tabs` (+ `.tab-count`), `.switch`, `.fx-row` (`.compact`), `.fx-where`, `.fx-band`, `.fx-mark` (`.push|.stutter|.flash|.punch|.pulse`), `.program-fx`, `.fx-flash`, `.fx-stutter`, `.clip-list`, `.clip-row`, `.clip-mark`.
6. **Motion:** add "Effects in the program monitor are content, not UI motion. They follow the Effects in preview switch, which defaults off under `prefers-reduced-motion`."
7. **Voice:** effect names are product terms: Push-in, Stutter, Punch-in, Flash, Beat pulse; keep them exactly.

---

## Rulings (choice, why, cost if wrong)
1. **The clip bank is the second tab of the edit panel ("Edit · Clips").** Jump to takes over `.tl-side` with the clip's range; a list there would vanish when used. Clips need no edit, so they can't hide inside the edit controls. Cost: the edit controls and the clips can't be seen at once; `⇧C` flips between them.
2. **The tab choice is remembered per project; the default is Edit.** Cost: none much; a returning DJ may land on Clips.
3. **Effect rows follow the music (Push-in, Stutter, Punch-in, Flash, Beat pulse), not the plan's list order.** Reading down is reading build → drop. Cost: the API order differs from the screen; the UI maps by id.
4. **Each row shows where it lands and how many places it got.** A switched-on effect with no drops to land on would otherwise look broken. Cost: a number that changes when the song map changes.
5. **An off effect's slider stays visible at 45%.** No reflow when switching, and the strength is kept for when it's switched back on. Cost: a little more ink.
6. **The preview switch is app-wide, stored in this browser, and not undoable.** It's a viewing preference, like reduced motion, not a property of the set. Cost: switching it in one project switches it everywhere.
7. **Lane marks show the effects in the edit, whatever the preview switch says.** The marks describe the export, not the monitor. Cost: marks are visible while the preview is quiet; the caption says "Effects off".
8. **Marks are shapes in a 6px band at 55% muted grey.** The drop line must stay the loudest thing (2b anchor rule), and camera colours stay identity-only. Cost: at fit zoom only the ramps read; ticks appear as you zoom in.
9. **"Add as clip" for a drop lives in the drop inspector, its right-click menu and its `⋯` menu.** There is no drop popover in the app; these three are where a drop's actions already are. Cost: none, unless a hover popover is added later (then it goes there too).
10. **Adding a clip never switches the tab, moves the selection or seeks.** The brief says one click that changes nothing else. Cost: the new clip isn't seen in the list until the DJ opens Clips; the button state and count confirm it.
11. **"Already in clips" also covers parts and ranges with the same span (±1 frame).** The engine only dedupes drops, but adding the same part twice is never wanted. Cost: a deliberately duplicated span clip needs a slightly different range.
12. **"Use these settings for new projects" has no confirm.** It doesn't change this project and the next save overwrites it. Cost: an earlier default is lost without warning.
13. **Part overrides cover drop and build parts only; Stutter is set on builds.** The brief limits the section to those kinds and the stutter window is usually in the build. Cost: a stutter whose window falls in a Groove or Mix part follows the project setting and can't be changed for that part alone.
14. **The effects line is on the shot inspector only, not the range inspector.** A range can hold dozens of events; the lane marks already show them. Cost: one click into a shot to read names.
15. **Off-downbeat drops and builds without a drop get their own "No effects here" lines.** The plan places no effects there either, and the untimed line would be false. Cost: two more strings.
16. **`C` adds from whatever the side panel shows; `⇧C` flips the tab; `⇧E` toggles the preview.** All three are free in `TIMELINE_SHORTCUTS` and keep 2b rulings 1–3 and 15. Bare `C` only, so `⌘C` stays copy. Cost: `C` does nothing with a single shot selected (Ruling 17).
17. **No clip from a single shot.** The brief names drop, part and range; a shot range of two or more covers the need. Cost: one `⇧.` to make it a range.
18. **In the Clips list, `R` and `⌫` act on the focused clip.** Focus says what they mean; the list stops the event so Rename song or Remove drop can't fire behind it. Cost: the same key does two things depending on focus.
19. **Jump to selects the clip as a song map range and keeps play/pause as it was.** The range inspector then shows "In clips as …" and `A` plays it with pre-roll. Cost: if the 2a range selection can only snap to parts, the implementer selects the nearest covering range and the inspector shows that.
20. **List times are `H:MM:SS` without milliseconds.** Three times per row don't fit in `--side-w` with ms; the range inspector after Jump to shows full precision. Cost: two clips a few hundred ms apart look alike in the list.
21. **Clip marks are not clickable.** A 3px bar is under the 24px hit minimum and the ruler is a scrub target. Cost: the list is the only way to jump; the ruler only shows where.
22. **Clip marks sit on the ruler, not the song map.** The song map's rows are full of parts, flags and hatches; the ruler top is empty. Cost: the marks are a little away from the parts they cover.
23. **The switch and tabs use `--text`, not accent, for "on" and "active".** Accent is reserved for the primary action, focus and the playhead. Cost: the on state is quieter than in most apps; the knob position and label carry it.
24. **Caption, slates and crop guide never zoom or flash.** They are UI, not the picture, and must stay readable. Cost: none.
