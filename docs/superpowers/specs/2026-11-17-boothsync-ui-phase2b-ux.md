# BoothSync Phase 2b design: the cut on the Timeline (EDIT lane, program monitor, generator controls)

Before writing this I read: plan Task 0, "Calls made" and Global Constraints, plus Tasks 5, 6, 8 and 9 (`Shot`, `CameraShare`, `EditStats`, `EditNote`, `GET /edit` view, the ops); `DESIGN.md`; the Phase 2a UX spec; `TimelineScreen.tsx`, `VideoGrid.tsx`, `lib/shortcuts.ts`, `tokens.css` and `app.css` (`.block`, `.segmented`, `.tl-body`, `.tl-side`, `.lane-head-note`).

Everything uses existing tokens and classes, except the additions listed in "DESIGN.md additions".

---

## Intent Brief
- **User:** one DJ editing their own multi-camera set recordings on a desktop Mac. Not technical. Long sessions, keyboard-heavy, watching and listening.
- **Primary action:** watch the auto-generated cut against the master audio and fix it by locking what they like and re-rolling the rest.
- **Secondary actions:** set Energy and the camera mix, choose a camera for one shot, set a part's cut rate or camera mix, update the edit after the song map or sync changes.
- **Context:** the Timeline screen with the song map already in place (2a). Playback runs while they edit.
- **Anchors:** drops. Nothing on the Timeline may be louder than a drop line.
- **Worst case:** a re-roll loses locked work; a camera shows black without a reason; they can't tell why a control is disabled or why the actual share differs from the target.
- **Success:** the first edit takes one click once analysis and sync exist; the picture switches exactly at cuts; fixing means lock, re-roll, undo.

---

## Design rationale
- **The EDIT lane sits directly under the master lane, above the camera lanes, and the drop lines run down through it.**
  - The 2a song map was put against the waveform on purpose, and that pair stays together.
  - Under the master lane, every shot edge lines up with the beat grid drawn just above it.
  - A drop is always a cut, so where the drop line crosses the lane there is always a shot edge. That makes "it cut on the drop" visible at a glance.
- **Shots are quiet.**
  - Each shot is a 22% camera tint, with the full camera colour only in a 3px top edge and a number chip.
  - The drop line (2px `--text`) stays the brightest thing in the lane.
  - At fit zoom the lane reads as a dim coloured barcode, not a rainbow.
  - Camera colours sit only on camera identity (lane heads, chips, shots). They never carry status.
- **Program is a layout mode of the existing grid, not a new player.**
  - Every follower stays mounted and playing. In Program mode all tiles stack in one cell and only the program camera's tile is visible (`visibility`).
  - The clock tick decides which tile shows, so a switch needs no seek and lands on the cut.
- **The generator controls get their own column to the right of the video area, `--side-w` wide, lined up with `.tl-side` below.**
  - Energy, camera mix, actual share and Alive stay visible while they watch, and the inspector below stays free for the selection.
  - The cost is narrower tiles in Cameras mode with 2–3 cameras (see Rulings).
- **Locks are the safety net.**
  - Choosing a camera locks the shot.
  - Re-roll never touches a locked shot, and the button says how many stay.
  - One undo history covers both song map and edit changes.
- **Pushback on the brief: plain `L` and `R` are taken.**
  - `L` is Play (the J/K/L transport); `R` is Rename (2a).
  - Lock is `⇧L` and re-roll is `⇧R`: the same letters, no collision with keys they already use (Rulings 1–2).

---

## ASCII wireframes

### A. Timeline, Program mode, edit ready (1440×900, Drop 2 in view, a shot selected)
```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ BoothSync / #012 Warehouse   [Import] [Sync review] [Timeline]                                        [No jobs ▾] [?] │
├──────────────────────────────────────────────────────────────────────────────┬─────────────────────────────────────┤
│                                                                              │ Edit                            [⋯] │ ← .edit-panel
│          ┌──────────────────────────────────────────────────────┐            │ [Re-roll selection]  [Re-roll all]  │
│          │[2] DJ face                                           │            │ 12 locked shots stay.               │
│          │                                                      │            │ Energy  [Calmer|Normal|Faster]      │
│          │             program picture (16:9)                   │            │ Drops cut every 8 beats.            │
│          │             = Cam 2 follower, others hidden          │            │ Camera mix           Target  Actual │
│          │                                                      │            │ [1] Wide      ──●──  [ 40]%    38%  │
│          │                                                      │            │ [2] DJ face   ───●─  [ 40]%    41%  │
│          └──────────────────────────────────────────────────────┘            │ [3] Crowd     ●────  [ 20]%    11%  │
│                    ≤ --program-max-h (45dvh), centred                        │   ▲ Has footage for 58% of the set. │
│                                                                              │ Total 100%          [Reset to equal]│
│                                                                              │ Alive 64 · 212 shots · median 8 bts │
├──────────────────────────────────────────────────────────────────────────────┴─────────────────────────────────────┤
│ [❚❚] 00:22:38;14 / 00:31:36;06  [Program|Cameras]                     [−] ───●──── [+] [Fit]                        │ ← transport
└────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
┌────────────────────┬──────────────────────────────────────────────────────────┐ ┌──────────────────────────────────┐
│                    │20:00     21:00     22:00     23:00     24:00              │ │ Shot · [2] DJ face          [⋯]  │
│ Song map  (2a)     │ Song 1 · 140.0 BPM                                       │ │ 0:22:41.380 – 0:22:44.808        │
│                    │ Groove  ▯+ │Build ↗│▌Drop     │Groove │Mix ⇄ │░unsure░ │ │ 8 beats · 3.43 s                 │
│ Master             │▁▂▃▂▁▂▁▁▂▃▄▅▆▇▇▆▅▄▃┃██▇█▇▆▇█▇▆▅▄▃▃▂▂▃▄▅▅▄▃▂▃▄▅▆▅▄▃▂▁   │ │ Why it cut: Drop                 │
│ Edit           [⋯] │▔1▔▔▔│▔3▔│▔2▔▔│▔1│▔▔3┃▔2▔▔│▔1▔│▔2▔▔▔│▔3▔▔│▔1▔▔▔░░░░│▔2▔▔  │ │ Alive 72                         │ ← EDIT lane 40px
│ 212 shots · Alive 64│ Wide│Cro│DJ  │Wi│Cr ┃DJ ▣│Wide│DJ fa│Crow│Wide ░░░░│DJ   │ │ Recording GX010044               │   ▔ cam colour top edge
│ 12 locked · Saved  │     │   │    │  │   ┃▁▁▁▁│    │     │    │     ░░░░│     │ │                                  │   ▁ lock bar, ▣ lock icon
│ [1] Cam 1 · Wide   │[GX010021 ████████████████████████████████████████████]   │ │ Camera  [[2] DJ face ▾]          │
│ [2] Cam 2 · DJ face│[GX010044 ███████████]   [GX040044 █████████████████]     │ │ Choosing a camera locks the shot.│
│ [3] Cam 3 · Crowd  │[GX010051 ███████████████████████]                        │ │ [Unlock shot]  [Re-roll shot]    │
└────────────────────┴──────────────────────────────────────────────────────────┘ └──────────────────────────────────┘
  ┃ drop line: 2px --text through parts row, master lane AND edit lane      ░ --hatch-unsure: held through "Beat unsure"
```

### B. EDIT lane close-up (about 20 s in view) with every shot mark
```
         22:30            22:35            22:40            22:45
Edit   │▔▔1▔▔▔▔▔▔▔▔▔│▔▔3▔▔▔▔▔│/////////////│▔▔2▔▔▔▔▔┃▔▔2?  ← impossible (never same cam twice; shown for legend only)
       │[1] Wide    │[3] Crowd│No footage   │[2] DJ fa┃
       │            │  ▣      │/////////////│         ┃
       │            │▁▁▁▁▁▁▁▁▁│             │         ┃
         normal       locked    no_footage    selected: --selected-bg + 2px accent bar at left
                      (▣ + 2px   (--hatch-     edge
                      bottom     offline +
                      bar)       words)
Range selection (drag or ⇧-click): --selected-bg over whole shots, 1px --accent outline round the range.
Width rules: ≥ 72px "[n] Label"; ≥ 20px "[n]" chip only; < 20px tint only; < 8px no top edge either.
```

### C. Edit panel (`.edit-panel`) states
```
No edit yet (ready to go)              Blocked: no analysis                    Footage check running, edit exists
┌──────────────────────────────────┐   ┌──────────────────────────────────┐   ┌──────────────────────────────────┐
│ Edit                             │   │ Edit                             │   │ Edit                         [⋯] │
│ Cuts on the beat, faster into    │   │ [Generate edit]  (disabled)      │   │ ⓘ Checking footage · 3 of 7      │
│ drops, from 3 synced cameras.    │   │ Waiting for the music analysis   │   │ ▬▬▬▬▬▬▭▭▭▭▭▭  ~2 min             │
│ [Generate edit]  ← .btn.primary  │   │ (42%).                           │   │ Black or blocked footage isn't   │
│ Energy  [Calmer|Normal|Faster]   │   │                                  │   │ skipped yet. Update the edit when│
│ Camera mix: equal   [Change]     │   │                                  │   │ the check finishes.              │
└──────────────────────────────────┘   └──────────────────────────────────┘   │ [Re-roll all] …(controls as A)   │
                                                                              └──────────────────────────────────┘
Stale                                  One camera                              Generate failed (previous edit kept)
┌──────────────────────────────────┐   ┌──────────────────────────────────┐   ┌──────────────────────────────────┐
│ Edit  [Out of date]          [⋯] │   │ Edit                         [⋯] │   │ Edit                         [⋯] │
│ ┌ notice ──────────────────────┐ │   │ ⓘ One camera: nothing to cut     │   │ ┌ notice.error ────────────────┐ │
│ │ Music, sync or footage check │ │   │   between. Sync another camera   │   │ │ Couldn't generate the edit.  │ │
│ │ changed since this edit.     │ │   │   to get cuts.                   │   │ │ Your last edit is unchanged. │ │
│ │ [Update edit] ← primary      │ │   │ Energy (disabled)                │   │ │ [Retry]   Why: {detail}      │ │
│ │ Locked shots stay.           │ │   │ Needs two cameras with footage.  │   │ └──────────────────────────────┘ │
│ └──────────────────────────────┘ │   │ Alive 58 · 1 shot                │   │ …controls as A                   │
└──────────────────────────────────┘   └──────────────────────────────────┘   └──────────────────────────────────┘
```

### D. Side panel (`.tl-side`) variants
```
Range of shots                         Part (2a panel + 2b section)
┌──────────────────────────────────┐   ┌──────────────────────────────────┐
│ 14 shots selected            [⋯] │   │ Build · Song 1               [⋯] │
│ 0:21:10.020 – 0:21:58.400        │   │ (2a: name, range, bars, energy,  │
│ 112 beats · 5 locked             │   │  Move beat 1 …)                  │
│ [1] 38%  [2] 41%  [3] 21%        │   │ Cut every                        │
│ [Lock all]  [Unlock all]         │   │ [Auto|2|4|8|16|32] beats         │
│ [Re-roll selection] (5 stay)     │   │ Auto: 16 → 2, faster toward the  │
└──────────────────────────────────┘   │ drop.                            │
                                       │ Cameras  [Project mix|Custom]    │
                                       │ (Custom: the camera mix rows     │
                                       │  from the edit panel, this part) │
                                       │ [Re-roll this part]              │
                                       └──────────────────────────────────┘
```

---

## Component spec

### Layout: `.tl-top` (new wrapper for the video area)
- `TimelineScreen` wraps the video area and `<EditPanel>` in `.tl-top`. Grid columns: `minmax(0, 1fr) var(--side-w)`, gap `--sp-2`, the same columns as `.tl-body`, so both right columns line up.
- `.tl-top.solo` (master unset): one column, no panel.
- Row height: Program `--program-max-h` (45dvh); Cameras `--grid-max-h` (55dvh, unchanged).

### `<VideoGrid mode="program" | "cameras">` and the program monitor
- **Cameras mode:** exactly as today.
- **Program mode** (`.video-grid.program`):
  - every tile gets `grid-area: 1 / 1`, so all tiles stack in one cell;
  - the program tile gets `.tile.on-air`, and every other tile gets `visibility: hidden` (never `hidden`/`display: none`, never unmounted);
  - the picture box is 16:9, `max-height: --program-max-h`, centred on `--bg`, 1px `--border`;
  - the tile select/maximise tools are removed (Program is already one picture).
- **Program camera:** `shotAt(shots, clock.currentTime)` on every rAF tick and every seek, never from video events, so the switch lands on the tick nearest the cut (≤ 1 frame at 60 Hz). `PlaybackController` is unchanged.
- **Caption** (`.tile-cap`, top-left, `--surface` at 80%, always visible):
  - `.cam-chip` and "{label} · {role}";
  - `.rec-suffix` when recording names repeat;
  - "Locked" in `--text-muted` `--fs-xs` when the shot is locked.
  - No sync readout in Program mode.
- **Slates** (`.slate`; existing proxy slates win, with their copy):
  - `no_footage` part of a shot: "No camera has footage here." When the shot is locked to that camera: "{Cam} has no footage here. The shot is locked to it."
  - playhead outside the edit (camera pre-roll or tail): "Outside the edit. The program starts at 0:00:00.000."
- **Crop guide:** kept, because it shows the output frame.
- **Toggle:** a `.segmented` in the transport after the timecode, `role="radiogroup"` `aria-label="Video view"`, items "Program" and "Cameras", key `P`.
  - Not rendered until an edit exists.
  - The first successful generate switches to Program once. After that the choice is per project in `localStorage` key `boothsync:view:{projectId}` (try/catch).

### `<EditPanel>` (`.panel.edit-panel`, `--side-w`, scrolls inside, `contain: size` like `.tl-side`)
- **`.panel-head`:**
  - "Edit" (`--fs-lg` 600), plus `.badge.review` "Out of date" when stale;
  - a `⋯` `.menu`: Undo {step} · Redo {step} · Re-roll all · Unlock all shots… · Reset camera mix · Show Program / Show Cameras.
- **Action row:**
  - Before the first edit: `[Generate edit]` `.btn.primary`.
  - After: `[Re-roll selection]` `.btn` (only with a shot, range or part selected) and `[Re-roll all]` `.btn`.
  - When stale, the stale notice's `[Update edit]` is the region's one primary.
  - Line below (`--fs-sm` muted): "{k} locked shots stay." (hidden when k = 0).
- **Energy:** a `.facts` term "Energy" plus a `.segmented` radiogroup "Calmer · Normal · Faster". Help line: "Drops cut every {n} beats." (8 / 4 / 16).
- **Camera mix** (`.mix`):
  - Header row: "Camera mix" with column labels "Target" and "Actual" (`--fs-xs` muted).
  - One `.mix-row` per camera, `--row-h`, in camera order:
    - `.cam-chip`;
    - label (clamped, `.rec-suffix` rule);
    - `<input type="range">` 0–100, step 5;
    - `.input.mono` of width `--pct-input-w`, with "%";
    - actual share in mono, right-aligned.
  - When |actual − target| > 5 pp, a `.reason` line with ▲ (`.wi.warn`), text from the reason rule below.
  - Footer: "Total {sum}%" and, when it isn't 100, "· scaled to 100%"; `[Reset to equal]` `.btn.ghost`.
  - With empty ratios every row shows the equal share and the footer reads "Equal mix".
- **Reason rule** for actual ≠ target, first match wins:
  1. an `EditNote` with that `camera_id` (engine text);
  2. coverage < 95% of the set: "Has footage for {pct}% of the set.";
  3. target 0: "Used only where no other camera has footage.";
  4. locks: "Locked shots fix part of the mix.";
  5. otherwise "Drops and beat-unsure holds pull it off target."
- **Commit:** a slider, number or Energy change commits on pointer-up, `↵`, blur, or 400 ms after the last arrow key, never per pixel. It sends `PATCH /edit/settings`, which regenerates with the same seed, and shows "Updating…" in the save state.
- **Stats** (`.facts`, bottom): "Alive {n}" in `--fs-lg` 600 with the help line "How much moves on screen, 0–100."; then "{shots} shots · median {m} beats".
- **Notes:** `EditNote`s other than per-camera ones, as `.reason.info` rows (ⓘ, "Note:").
- **Footage check:** `JobProgress` with "Checking footage · {done} of {n}" plus the ETA rule from 2a.

### `<EditLane>` (inside `<Timeline>`, between `.tl-master` and the first camera lane)
- **Track:** `.edit-lane`, height `--edit-lane-h`, `--bg` fill, bottom `--border`. It shares `view`, `widthPx`, the `--outside-master` veils and the playhead. `<DropLines>` extends through this row.
- **Head** (`.lane-head`):
  - "Edit" (500) and `⋯` (same menu as the panel);
  - `.lane-head-note` line 2: "{n} shots · Alive {a}", or the state word;
  - line 3: "{k} locked" · `.save-state` (Saving… / Updating… / Saved / "Not saved. Retry" in `--danger`).
- **`.shot`** (one real `<button>` per visible shot, positioned by `shotGeometry`):
  - fill `color-mix(in oklab, var(--cam-n) var(--shot-tint), var(--surface-2))`;
  - top edge `--shot-edge` (3px) in `--cam-n`;
  - 1px `--bg` gap between shots (left border);
  - `--r-sm` only on sides the view doesn't clip (`.clip-l|.clip-r`, as `.block`).
  - Label: `.cam-chip` and the camera label (`--fs-sm`, `--text`), by width (≥ 72 / ≥ 20 / < 20px).
  - Hover: top edge stays the same; the fill moves to the `--shot-tint-hover` tint.
- **Shot modifiers:**
  - `.shot.locked`: 2px `--text-muted` bottom bar (`--lock-bar`) plus a 10px padlock SVG in `--text` at the right when the shot is ≥ 20px wide (`aria-hidden`).
  - `.shot.no-footage`: `--hatch-offline` over the uncovered sub-span, with "No footage" (`--fs-xs`, muted) when it fits; no top edge over that sub-span.
  - `.shot.held-unsure`: `--hatch-unsure` over the held sub-span (the same mark as the song map, so the two read as one stretch).
  - `.shot.reuse` (camera 7 and up): `--cam-pattern` over the fill.
  - `held_ratio` and `only_footage`: no lane mark (inspector only).
- **Selection:**
  - `.shot[aria-current]`: `--selected-bg` fill and a `--selected-bar` `--accent` bar at the left.
  - Range: `.shot-range`, an overlay with a 1px `--accent` outline across the whole shots in the range.
- **Pointer:**
  - Click: select the shot and seek to the point clicked.
  - `⇧`-click: extend to a range of whole shots.
  - Drag (> 4px, as 2a): range select, snapped to whole shots, auto-pan near the edges. Never a scrub, and playback continues.
  - Right-click: `.menu.context-menu` with Lock shot / Unlock shot, Re-roll shot, Camera ▸, Play from 2 bars before.

### `.cam-chip`
- `--cam-chip` (16px) square, `--r-sm`, fill `--cam-n`, number in `--fs-xs` 600 `--bg`.
- Used on lane heads (before "Cam 1 · Wide"), tiles, the program caption, mix rows, the shot label and the camera menu.

### `<ShotInspector>` (`.tl-side` variant; shot and range)
- **Shot:**
  - Title "Shot · [n] {label}".
  - `.facts`: time range (mono); "{b} beats · {s} s"; "Why it cut: …"; "Alive {n}"; "Recording {name}{suffix}".
  - Flags as `.reason` rows (▲ for no_footage, ⓘ for the rest).
  - Camera `.menu` button "[n] {label} ▾". The menu lists every camera, each with a chip. A camera that doesn't cover the whole shot reads "{label} · no footage for part of it" (muted) and can still be chosen. Choosing sends `set_camera`.
  - Line "Choosing a camera locks the shot."
  - `[Lock shot]` / `[Unlock shot]` (`aria-pressed`) and `[Re-roll shot]` (disabled while locked, with the reason "Unlock it to re-roll.").
- **Range:** title "{n} shots selected"; range, beats, "{k} locked"; per-camera share in the range; `[Lock all]` `[Unlock all]` `[Re-roll selection]` + "({k} stay)".
- **Part additions** (below the 2a content):
  - "Cut every": `.segmented` `Auto|2|4|8|16|32` and "beats", with the Auto help line.
  - "Cameras": `.segmented` `Project mix|Custom`. Custom shows the `.mix` rows bound to this part's `PartOverride.ratios`, seeded from the project mix.
  - `[Re-roll this part]`.
  - All of these send `PATCH /edit/settings` (Re-roll sends generate with `reroll` set to the part range).

---

## Required states
- [ ] **Master unset:** no `.edit-panel`, no edit lane, no toggle. The existing Import notice leads.
- [ ] **Blocked, analysis running or queued:** `[Generate edit]` disabled. Reason as text: "Waiting for the music analysis ({pct}%)." / "Music analysis is queued."
- [ ] **Blocked, analysis failed or stale:** "Fix the music analysis in the song map first." Lane note: "No edit yet."
- [ ] **Blocked, nothing synced:** "Sync at least one camera to generate an edit." with the link "Go to sync review".
- [ ] **Ready, no edit:** wireframe C, with `[Generate edit]` primary. Lane note "No edit yet. Generate one to see the cut here." In flight: the button reads "Generating…" (disabled) and the lane stays empty (no skeleton guesses).
- [ ] **Footage check running:** generating is allowed. Panel `JobProgress` and the info note (C). Lane head: "Checking footage…". On completion the edit turns stale (see Stale).
- [ ] **Footage check failed / no proxy for a recording:** ⓘ "Footage check failed for {Cam} {recording}. Its shots count as usable. Retry from the jobs menu." / "{Cam} {recording} has no proxy yet, so it isn't checked."
- [ ] **One camera:** a valid single-shot edit. Note "One camera: nothing to cut between. Sync another camera to get cuts." Energy and mix disabled, with "Needs two cameras with footage." No mix rows.
- [ ] **Ready:** wireframes A and B.
- [ ] **Updating** (settings changed, regenerating): "Updating…". Shots stay drawn until the response (≤ 1 s). Program keeps playing.
- [ ] **Stale:** badge "Out of date" in the panel and the lane head; notice with `[Update edit]` (same seed, locks kept). The lane stays at full strength, playable and editable (Ruling 8).
- [ ] **Locked shot dropped on update:** ⓘ note with the engine text, e.g. "A locked shot at 0:12:04 was removed: Cam 3 is gone."
- [ ] **Generate failed:** `.notice.error` "Couldn't generate the edit. Your last edit is unchanged." `[Retry]` and "Why: {detail}". With no previous edit: "Couldn't generate the edit. Retry, or check the jobs menu."
- [ ] **Op rejected (400):** revert. Save state "Not saved." plus the mapped reason, announced.
- [ ] **Network error:** revert. "Not saved. Retry".
- [ ] **Unreadable edit.json:** "The saved edit couldn't be read. Generate edit to make a new one." The primary becomes Generate edit.
- [ ] **`no_footage` shot:** hatch and words in the lane; slate in Program; ▲ in the inspector: "No camera has footage from {t0} to {t1}. The program shows a slate there."
- [ ] **`held_unsure`:** hatch in the lane; inspector ⓘ "Held through a beat-unsure stretch: there's no safe place to cut."
- [ ] **`held_ratio`:** ⓘ "Held longer to keep the camera mix on target."
- [ ] **`only_footage`:** ⓘ "{Cam} is set to 0% but is the only camera with footage here."
- [ ] **Engine lost:** read-only (edit verbs disabled with "Reconnecting to the engine…"). Program keeps playing.
- [ ] **Re-roll with everything locked:** button disabled, "Every shot is locked. Unlock some to re-roll."

---

## Keyboard (added to `TIMELINE_SHORTCUTS`; ignored while typing or under a modal)
| Key | Action |
|---|---|
| `P` | Program or Cameras (only once an edit exists) |
| `,` / `.` | Previous / next cut: seek to it and select that shot |
| `⇧,` / `⇧.` | Extend the selection by one shot back / forward |
| `⇧L` | Lock or unlock the selection (with nothing selected, the shot at the playhead) |
| `⇧R` | Re-roll the selected shot, range or part (no selection: announce "Select shots to re-roll, or use Re-roll all.") |
| `1`–`6` | Put that camera on the shot at the playhead (locks it). Camera 7 and up: menu only |
| `A` | Also: play from 2 bars before the selected shot's start |
| `⌘Z` / `⇧⌘Z` | Undo / redo the last change, song map or edit (one history) |
| `Esc` | Clear the selection (after popovers, as today) |

Use `e.code` (`Comma`, `Period`, `KeyL`, `KeyR`, `KeyP`, `Digit1`…). `⇧L`, `⇧R` and `⇧,`/`⇧.` are handled before the `shiftKey` return, like `⇧N`.

## A11y
- **Edit lane:** `role="group"` with `aria-label="Edit"`. Each shot is a `<button>` with `aria-current` when selected and `aria-selected` inside a range. Name example: "Shot 37, Cam 2 DJ face, 0:22:41.380 to 0:22:44.808, 8 beats, cut on a drop, locked." Flags are added in words ("no footage from 0:31:02 to 0:31:20"). Focus ring on the shot box.
- **Colour is never the only cue:** every coloured element carries the camera number and/or label. Patterns are named in text ("No footage", "held through beat unsure"). The lock has a bar, an icon and the word in the name.
- **Program:** `<section aria-label="Program">`; the visible video's `aria-label` is the camera name. Camera switches are NOT announced during playback. Pausing announces "Paused on Cam 2, DJ face."
- **Camera mix sliders:** `aria-label="Cam 1 Wide target"` and `aria-valuetext="40 percent, actual 38 percent"`. The number input mirrors the slider. The reason line is linked by `aria-describedby`.
- **Energy, Cut every, Cameras:** `role="radiogroup"` with arrow-key movement.
- **Disabled controls:** the reason is visible text next to the control and linked by `aria-describedby`, never a tooltip.
- **Live region (polite):** "Edit ready: 212 shots, Alive 64." / "Locked 3 shots." / "Re-rolled 34 shots. 12 locked shots kept." / "Cam 3 on shot at 0:22:41, locked." / "Undid: lock 3 shots." / failures. No progress ticks.
- **Contrast:** label `--text` on any tint is ≥ 9:1. Every `--cam-n` is ≥ 7:1 on `--surface`. Chip number `--bg` on `--cam-n` is ≥ 7:1.

---

## Copy
| Where | Text |
|---|---|
| Panel title / lane head | Edit |
| First-run line | Cuts on the beat, faster into drops, from {n} synced cameras. |
| Buttons | Generate edit · Re-roll all · Re-roll selection · Re-roll shot · Re-roll this part · Update edit · Lock shot · Unlock shot · Lock all · Unlock all · Reset to equal · Retry |
| Locks line | {k} locked shots stay. |
| Energy | Energy · Calmer · Normal · Faster · Drops cut every {n} beats. |
| Mix | Camera mix · Target · Actual · Total {n}% · scaled to 100% · Equal mix |
| Mix reasons | Has footage for {pct}% of the set. · Used only where no other camera has footage. · Locked shots fix part of the mix. · Drops and beat-unsure holds pull it off target. |
| Stats | Alive {n} · How much moves on screen, 0–100. · {n} shots · median {m} beats |
| Why it cut | On the beat · On a kick (beat unsure) · Drop · Start of the set · Next to a locked shot |
| Camera menu | Camera · {label} · no footage for part of it · Choosing a camera locks the shot. |
| Cut every | Cut every · Auto · 2 · 4 · 8 · 16 · 32 · beats · Auto: {n} beats at {energy}. · Auto: 16 → 2, faster toward the drop. |
| Cameras (part) | Cameras · Project mix · Custom |
| Stale | Music, sync or footage check changed since this edit. · Locked shots stay. |
| Disabled reasons | Waiting for the music analysis ({pct}%). · Music analysis is queued. · Fix the music analysis in the song map first. · Sync at least one camera to generate an edit. · Needs two cameras with footage. · Unlock it to re-roll. · Every shot is locked. Unlock some to re-roll. · Reconnecting to the engine… |
| Slates | No camera has footage here. · {Cam} has no footage here. The shot is locked to it. · Outside the edit. The program starts at 0:00:00.000. |
| Failures | Couldn't generate the edit. Your last edit is unchanged. · The saved edit couldn't be read. Generate edit to make a new one. · Not saved. Retry |
| Unlock all dialog | Title "Unlock all shots?" Body "{k} locked shots can then change on the next re-roll. You can undo this." Buttons "Cancel" / "Unlock all" (focus on Cancel; not danger, it's undoable) |
| Undo labels | Generate edit · Re-roll all · Re-roll {n} shots · Lock {n} shots · Unlock {n} shots · Set camera · Change Energy · Change camera mix · Change part cut rate · Update edit |

---

## DESIGN.md additions
1. **Camera palette** (one theme: BoothSync is dark-only, `color-scheme: dark`). Ratios are against `--surface` #161A20 (WCAG). The order is by distinctness: most sets use 2–4 cameras, so 1–4 sit furthest from every status hue and from `--accent`.
   - `--cam-1` #7AA2FF (blue, 7.0:1)
   - `--cam-2` #F08BD6 (pink, 7.8:1)
   - `--cam-3` #BFD95E (lime, 11.1:1)
   - `--cam-4` #4CC4AE (teal, 8.2:1)
   - `--cam-5` #B8A2FF (violet, 8.0:1; near `--wave-cam`, which is only on Sync review)
   - `--cam-6` #E3CF78 (straw, 11.2:1; paler and less saturated than `--st-review`)
   - Camera n ≥ 7 uses `--cam-((n−1) mod 6 + 1)` plus `--cam-pattern`: `repeating-linear-gradient(0deg, transparent 0 3px, color-mix(in oklab, var(--bg) 40%, transparent) 3px 4px)`. Horizontal lines, so it never reads as either diagonal hatch.
   - Colour comes from camera order, never the label. Camera colours mark camera identity only, never status.
2. **`--shot-tint: 22%`, `--shot-tint-hover: 30%`.** The tint keeps the fill below the drop line and lets `--text` labels read at ≥ 9:1.
3. **`--shot-edge: 3px`** (= `--status-edge`). It sits at the top, while coverage status edges sit at the left, so the two never read alike.
4. **`--lock-bar: 2px`**, in `--text-muted`, along the bottom of a locked shot. It reads at fit zoom, where icons don't fit.
5. **`--edit-lane-h: 40px`** (= `--lane-h`). It fits a chip-plus-label line, a hatch and the lock bar, and adds the same height as a camera lane.
6. **`--program-max-h: 45dvh`.** In Program mode the picture is one camera, so it can give up 10dvh. That keeps the ruler, map, master, edit lane and two camera lanes above the fold on 1440×900. Cameras mode keeps `--grid-max-h` 55dvh.
7. **`--cam-chip: 16px`.** The number in `--fs-xs` 600 `--bg`, and a hit-safe icon size inside 24px rows.
8. **`--pct-input-w: 48px`.** Fits "100" plus "%" in mono. Mix rows stay on one line in `--side-w`.
9. **Components:** `.tl-top`, `.edit-panel`, `.mix`, `.mix-row`, `.edit-lane`, `.shot` (`.locked|.no-footage|.held-unsure|.reuse|.clip-l|.clip-r`), `.shot-range`, `.cam-chip`, `.video-grid.program`, `.tile.on-air`. Drop lines run through the edit lane.
10. **Voice:** "Why it cut" phrases and "Alive" are product terms; keep them exactly.

---

## Rulings (choice, why, cost if wrong)
1. **Lock is `⇧L`, not `L`.** `L` is Play in J/K/L, which a keyboard-heavy user relies on. Cost: one modifier; remap if they'd rather move Play.
2. **Re-roll is `⇧R`.** `R` is Rename (2a). A shifted key also makes a mass change harder to hit by accident. Cost: as 1.
3. **Next/previous cut is `,` / `.`.** These are free; `↑/↓` keep coverage edges and `[ ]` keep drops. Cost: a new pair to learn; it's in the `?` sheet.
4. **The EDIT lane goes below the master lane.** This keeps the 2a map-and-waveform pair and puts shot edges under the beat grid. Cost: swap two rows.
5. **The generator controls are a column beside the video, not in `.tl-side`.** Controls and their feedback stay visible while watching, and the inspector stays free for the selection. Cost: Cameras-mode tiles lose about 330px of width with 2–3 cameras.
6. **Program height is 45dvh.** It answers 2a OQ4 for Program mode, where the edit lane matters more than a big grid. Cost: a smaller picture; the token is one value.
7. **One undo history for the song map and the edit, in time order.** Two `⌘Z` stacks on one screen would undo the wrong thing. Cost: a little coordination between the two hooks.
8. **A stale edit stays at full strength, playable and editable.** It's still a real edit, Update keeps locks, and 45% means disabled. Cost: they may lock a shot whose drop then moves; the lock is still kept.
9. **The stale copy names the footage check:** "Music, sync or footage check changed since this edit." A finished footage check also makes the edit stale, and the brief's wording would be false in that case. Cost: a longer line.
10. **Generate is allowed while the footage check runs.** Success means one click once analysis and sync exist; the note says what isn't checked yet. Cost: the first edit may include black footage until Update.
11. **Mix sliders are independent, with the total shown and scaled.** Coupled sliders fight the user. Cost: the total can read 120%; the footer explains.
12. **Settings commit on release, not per pixel.** Each commit regenerates, and that must not flicker the lane while dragging. Cost: up to 400 ms before keyboard changes show.
13. **Clicking a shot selects it and seeks** (2a consistency). Cost: a click while playing jumps the playhead; selecting with `,`/`.` avoids that.
14. **A camera without full footage can still be chosen, with a warning.** They may want it anyway, and the slate then says why it's black. Cost: one black stretch they asked for.
15. **`1`–`6` put a camera on the shot at the playhead.** Those keys were reserved for camera switching, and this is the fastest fix. Cost: whole-shot change, not a cut at the playhead (the API has no split).
16. **The Program toggle is absent until an edit exists, and the first generate switches to Program once.** This avoids a disabled control with nothing to explain. Cost: Program is found only after generating.
17. **Range selection snaps to whole shots.** It matches `reroll_range`, which widens to whole shots anyway. Cost: no sub-shot ranges.
18. **`no_footage` reuses `--hatch-offline`.** It means "no picture", just like offline media. Cost: offline and no-footage look alike; the words differ.
19. **Unlock all asks for confirmation; Re-roll doesn't.** Unlocking exposes work to loss, while a re-roll never touches locks and is undoable. Cost: one extra click on a rare action.
20. **Camera switches aren't announced during playback.** It would be noise every few seconds; pausing announces the camera instead. Cost: screen-reader users rely on pausing.
