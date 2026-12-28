# BoothSync Phase 2a design: Song map on the Timeline

Before writing this I read `DESIGN.md`, the Phase 1 UX spec §4 (Timeline), Phase 2 design §5.1–5.8, the 2a plan (Tasks 7–9), `ui/src/screens/TimelineScreen.tsx`, `ui/src/components/Timeline.tsx`, `Lane.tsx`, `ui/src/lib/shortcuts.ts`, `ui/src/styles/tokens.css` and `app.css`. On the engine side I read `api/analysis.py`, `api/services.py` (`analysis_view`, `patch_overrides`), `analysis/store.py`, `analysis/effective.py`, `analysis/structure.py` and `analysis/grid.py`.

Everything below uses existing tokens and classes. It needs five new tokens and four component entries, listed in "DESIGN.md additions". Those go into `DESIGN.md` first, as its own rule requires.

---

## Intent Brief
- **User:** the DJ who recorded the set. They know their own music deeply but not audio analysis. They use this after each gig.
- **Primary action:** check the detected drops and song boundaries and fix the few that are wrong, so the auto-cut lands on the beat. Drops are the anchors. Don't try to label every section.
- **Secondary actions:**
  - split the (usually single) detected song into real tracks and rename them;
  - promote a possible drop;
  - see where the beat grid is unsure;
  - Phase 2c: "Add as clip" from a drop. Its place is reserved here; it is not built.
- **Context:** desktop, a focused editing session. The Timeline is open with camera lanes below, and they are scrubbing or playing audio. (assumed)
- **Worst case:** a wrong drop or wrong grid silently drives off-beat cuts. Next worst: user edits are lost (a re-run, a stale analysis after the master changed, a failed save).
- **Implications:**
  - Drops are the loudest thing in the strip.
  - Uncertainty is visible but quiet.
  - Every edit snaps to the grid and can be undone.
  - A stale or failed analysis never hides the previous one without saying so.
  - Editing never blocks playback.

---

## Design rationale
- **The song map sits between the ruler and the master lane, and each drop line runs down through the master waveform.** They confirm a drop by seeing the bass come back exactly at the line, and by hearing it. Putting the map against the waveform, not against the cameras, makes that check a glance. The camera lanes stay as they are.
- **Drops are drawn in `--text`, the brightest neutral, as a 2px line with a filled flag. Nothing else in the strip is that bright.** Accent is reserved for the playhead, focus and the primary action, and the status colours carry meaning, so the loudest colour still free is near-white. Possible drops use the same shape but hollow and dashed in `--text-muted`, so they are told apart by shape as well as colour. They are deliberately not drawn at 45%, because 45% means "disabled" in this system.
- **Uncertainty has one quiet visual for each kind, and only drops get a warning glyph.**
  - "Beat unsure" spans get a faint amber hatch (16%, the badge tint).
  - "Bar start unsure" spans get a dotted amber underline.
  - A drop that needs a look gets the existing ▲ warning glyph on its flag.
  - There are no banners and no badge per span.
  - A single "To check" list in the side panel is the review queue. It counts only things they can act on, so "Beat unsure" (which they can't fix) is shown but not counted.
- **A docked side panel, always present, instead of an inspector that appears and disappears.** If the inspector opened on selection, the tracks would change width and every drop under the pointer would jump. With nothing selected the panel shows the set summary and the To check list, which is where a review starts. Phase 2b/2c will put Clips and part settings in the same panel (§5.7), so the column is needed anyway.
- **Edits are direct, snapped and undoable.**
  - Drag a drop or a song boundary, or use `⌥←/⌥→` to move it by one bar.
  - Every gesture becomes one atomic PATCH and one undo step.
  - The ids of songs, parts and drops change after every edit (`d{n}` is renumbered), so the selection is kept by kind and time, never by id.
- **Pushback on the brief:**
  - The part label is "Drop" at weight 600, not "DROP". `DESIGN.md` forbids all-caps.
  - The build glyph is ↗, not ▲. ▲ is already the warning glyph, and here it marks drops that need checking, so "Build ▲" would read as a warning.

---

## ASCII wireframes

### A. Timeline with the song map (about 6 min in view, Drop 2 selected)
```
┌──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ BoothSync / #012 Warehouse   [Import] [Sync review] [Timeline]                                  [No jobs ▾] [?]     │
├──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
│  video grid (unchanged, ≤ --grid-max-h)                                                                          │
├──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ [❚❚]  00:22:38;14 / 00:31:36;06   29.97 fps                              [−] ───●──── [+]  [Fit]                 │ ← transport
└──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
┌────────────────────┬────────────────────────────────────────────────────────────┐ ┌────────────────────────────────────┐
│                    │20:00     21:00     22:00     23:00     24:00     25:00     │ │ Drop 2 · Song 1                [⋯] │ ← ruler / side panel
│ Song map       [⋯] │ Song 1 · 140.0 BPM                    │ Song 2 · 141.5 BPM │ │ 0:22:41.380 · bar 97 · beat 1      │ ← songs row 24px
│ 9 drops            │ Groove  ▯+ │Build ↗│▌Drop     │Groove │Mix ⇄ │░Beat unsure░│ │ [◂ 1 bar]  [1 bar ▸]               │ ← parts row 32px
│ 2 to check · Saved │         ┆  │       │┃         │       │      │░░░░░░░░░░░░░│ │                                    │
│ Master             │▁▂▃▂▁▂▁▁▂▃▄▅▆▇▇▆▅▄▃▃▂┃██▇█▇▆▇█▇▆▅▄▃▃▂▂▃▄▅▅▄▃▂▃▄▅▆▅▄▃▃▂▂▃▄▃▂▁│ │ Kick and bass come back after 16   │ ← master lane: drop line
│                    │                     ┃                                      │ │ bars. Confidence: high.            │   continues through it
│ Cam 1 · Wide       │[GX010021 █████████████████████████████████████████████████]│ │ Moved by you.                      │
│ Cam 2 · DJ face    │[GX010044 ████████████]   [GX040044 ███████████████████████]│ │                                    │
│ Cam 3 · Crowd      │[GX010051 █████████████████████████████████████████████████]│ │ [Remove drop]                      │
└────────────────────┴────────────────────────────────────────────────────────────┘ └────────────────────────────────────┘
  ▌┃  drop: filled flag + 2px --text line, through the parts row and master lane
  ▯┆+ possible drop: hollow flag with "+", 1px dashed --text-muted line, parts row only
  ░   Beat unsure: --hatch-unsure overlay (part labels stay readable)
  ┈   Bar start unsure: 2px dotted --st-review underline at the bottom of the parts row (see B)
  │   part / song boundary: 1px --border-strong
```

### B. Deep zoom (about 10 s in view) while dragging Drop 2 one bar later
```
┌────────────────────┬──────────────────────────────────────────────────────────────────────┐
│                    │22:36          22:38          22:40          22:42          22:44     │ ← ruler (time)
│ Song map       [⋯] │ Song 1 · 140.0 BPM                                                   │
│ 9 drops            │ Build ↗                   ╎             ┃▌Drop                       │ ← ╎ origin (1px dashed --text-muted)
│ Saving…            │ 95        ┈┈┈┈┈┈┈┈┈┈96┈┈┈┈╎┈┈┈┈┈┈┈┈  97 ┃           98             │ ← bar numbers (fs-xs mono); ┈ Bar start unsure
│ Master             │ ¦  ·  ·  · ¦▂ ·▃ ·▅ ·▆ ¦▆ ·▇ ·▇ ·█ ┃█ ·█ ·▇ ·█ ¦█ ·▇ ·█ ·▇ ¦     │ ← downbeat ¦ --border-strong, beat · --border
│                    │                                  ┌┴─────────────────────┐            │
│ Cam 1 · Wide       │[GX010021 ████████████████████████│ Bar 97 · 0:22:41.380 │████████████│ ← drag readout (.popover, under the flag)
│                    │                                  │ 1 bar later          │            │
└────────────────────┴──────────────────────────────────┴──────────────────────┴────────────┘
```

### C. Side panel variants (`.tl-side`, `--side-w` 320px)
```
Nothing selected (summary)               A drop that needs a check
┌────────────────────────────────────┐   ┌────────────────────────────────────┐
│ Song map                       [⋯] │   │ Drop 2 · Song 1                [⋯] │
│ 1 song · 139.1 → 142.9 BPM         │   │ 0:22:41.380 · bar 97 · beat 1      │
│ 9 drops · 4 possible               │   │ [◂ 1 bar]  [1 bar ▸]               │
│                                    │   │                                    │
│ To check                           │   │ Kick and bass come back after 16   │
│ ▲ Song 1 · Drop 2: not on beat 1   │   │ bars. Confidence: high.            │
│ ┈ Bar start unsure · 0:28:15       │   │ Moved by you.                      │
│ [Check next]                       │   │                                    │
│                                    │   │ ▲ Not on beat 1 after your bar     │
│ ░ Beat unsure: 0:31 in 1 stretch   │   │   shift. Move it onto a bar line.  │
│                                    │   │                                    │
│ Your edits: 3      [Reset edits…]  │   │ [Remove drop]   (2c: [Add as clip])│
│ Analysed 17 Nov, 21:14 · took 2:31 │   └────────────────────────────────────┘
└────────────────────────────────────┘

Possible drop                            Song
┌────────────────────────────────────┐   ┌────────────────────────────────────┐
│ Possible drop · Song 1         [⋯] │   │ Song 1                         [⋯] │
│ 0:20:02.210 · bar 81               │   │ Name                               │
│                                    │   │ [Song 1                         ]  │ ← placeholder = default name
│ Only the kick comes back.          │   │ 0:00:00.000 – 0:21:58.010          │
│ Confidence: medium.                │   │ Bars 1–537 · 139.1 → 140.4 BPM     │
│                                    │   │ 5 drops · 2 possible               │
│ Not used for cuts until you make   │   │                                    │
│ it a drop.                         │   │ [Split at playhead]                │
│                                    │   │ [Merge with next]                  │
│ [Make it a drop]   ← .btn.primary  │   └────────────────────────────────────┘
└────────────────────────────────────┘

Part                                     Bar start unsure (span)
┌────────────────────────────────────┐   ┌────────────────────────────────────┐
│ Drop · Song 1                  [⋯] │   │ Bar start unsure                   │
│ Name                               │   │ 0:28:15.040 – 0:28:46.310 · 18 bars│
│ [Drop                           ]  │   │                                    │
│ 0:22:41.380 – 0:23:36.230          │   │ BoothSync isn't sure which beat is    │
│ Bars 97–128 · 32 bars              │   │ beat 1 here. Listen from 2 bars    │
│ Energy: high                       │   │ before (A) and check the lines.    │
│                                    │   │                                    │
│ Move beat 1 in this part           │   │ Move beat 1 in this stretch        │
│ [One beat earlier] [One beat later]│   │ [One beat earlier] [One beat later]│
│ Use when the bar lines are a beat  │   │ [Bar lines are right]  (OQ 2)      │
│ off from where the phrase starts.  │   └────────────────────────────────────┘
└────────────────────────────────────┘
```

### D. Song map head and strip in non-ready states (head shown with the parts row)
```
Running, first time   │ Song map  │ Analysing… 42%     ║ (empty rows on --bg) lane-note: "Analysing the music. The map appears here when it's done." 
Queued                │ Song map  │ Queued             ║ lane-note: "Music analysis is queued."
Failed, nothing yet   │ Song map  │ Analysis failed    ║ lane-note: "Music analysis failed. [Retry]"
Stale, re-running     │ Song map  │ Out of date · 42%  ║ previous map at 45%, read-only; lane-note at its left: "Master changed. Showing the previous analysis until the new one is ready."
Stale, no job         │ Song map  │ Out of date        ║ previous map at 45%; lane-note: "Master changed. [Re-run analysis]"
Master offline, none  │ Song map  │ Master offline     ║ lane-note: "Connect the drive with the master audio to analyse the music."
```

---

## Component spec

### Layout change: `.tl-body`
- `TimelineScreen` wraps `<Timeline>` and the new `<TimelineSide>` in `.tl-body`.
  - Grid columns: `minmax(0, 1fr) var(--side-w)`, gap `--sp-2` (the same gap as the video grid and the transport margin).
  - `<TimelineSide>` stretches to the timeline panel's height and scrolls inside itself.
  - The transport and the video grid stay full width.
- The panel shows whenever the master is set. With the master unset it is absent, and the existing "Set the master audio" notice owns the screen.
- 1440px width check: 1440 − 48 padding − 180 heads − 8 gap − 320 side ≈ 884px of track, which is enough at fit zoom for one drop line every ~13px.

### `<SongMap>` (inside `<Timeline>`, between `.tl-ruler` and `.tl-master`)
Two track rows plus one head cell in `.tl-heads`. It shares `view`, `widthPx`, the `--outside-master` veils and the playhead with every other row.

**`<SongMapHead>`** (one cell spanning both rows: `--song-row-h` + `--part-row-h` + 1px border)
- Line 1: "Song map" (`--fs-sm`, 500) and a `⋯` `.btn.ghost` that opens a `.menu` with:
  - Undo / Redo, each naming its step;
  - Re-run analysis…
  - Reset edits… (`--danger` text)
  - Free stem cache
- Line 2 (`.lane-head-note`): analysis status (see States). When ready: "{n} drops".
- Line 3 (`.lane-head-note`): "{k} to check" (only when k > 0) · save state ("Saving…" / "Saved" / "Not saved. Retry" in `--danger`). The save state is empty until the first edit of the session.

**`<SongsRow>`** (`--song-row-h` 24px, `--surface` fill)
- **`<SongBlock>`** per song:
  - `--surface-2` fill and a 1px `--border-strong` right edge.
  - Label: name, or "Song {n}" when unnamed (`--fs-sm`, 500, `--text`), then " · " and BPM in mono `--fs-xs` `--text-muted`.
  - The label is shown in full only if it fits with `--sp-2` padding. Otherwise only the name; otherwise nothing. `title` and the accessible name always carry everything.
  - BPM reads "140.0 BPM", or "139.1 → 142.9 BPM" when the grid tempo inside the song spans more than 1 BPM (min and max of `grid.tempo` in the song).
  - Click: select the song and seek to the point clicked (lanes already seek on click).
  - Double-click: select and focus the side panel's Name field.
- **`<SongBoundary>`** at each song start after the first:
  - Hit zone `--hit-min` wide, centred on the line, full row height. Hover: the line becomes 2px `--text-muted` and the cursor `col-resize`.
  - Click selects the boundary. `⌫` merges.
  - Drag moves it. It snaps to downbeats and cannot cross a neighbouring boundary or reach the music edges. It is sent as one PATCH `[merge_songs {t: old}, split_song {t: new}]`, one undo step.

**`<PartsRow>`** (`--part-row-h` 32px, `--bg` fill)
- **`<PartBlock>`** per part. Fills are surface steps, no new colours:
  - `calm`: `--surface` fill; label "Calm".
  - `groove`: `--surface-2`; "Groove".
  - `build`: a left-to-right `linear-gradient(--surface-2, --surface-3)`, the rise drawn without a new hue; "Build ↗".
  - `drop`: `--surface-3`; "Drop" in `--text` at weight 600. Every other label is `--text-muted` at 400.
  - `mix`: `--surface-2` with a 1px dashed `--border-strong` outline; "Mix ⇄".
  - A user name replaces the kind word on the strip ("Riser ↗": the glyph stays). The inspector shows both.
  - The label (`--fs-sm`) sits top-left with `--sp-1` / `--sp-2` padding. Same fit rule as songs: full label, else glyph only, else nothing.
  - Click: select and seek to the point clicked. `⇧`-click another part: extend the selection to the contiguous range between them (for "Move beat 1").
- **`<DropFlag>`** (visible drops; rendered above parts):
  - Line: `--drop-line` (2px) in `--text`, through the parts row and the master lane (a sibling element spanning both rows, `pointer-events: none`).
  - Flag: a filled `--text` rectangle at the top of the parts row, `--sp-2` wide by `--sp-3` tall, to the right of the line.
  - Hit zone: `--hit-min` wide × the full parts row, centred on the line. Hit-testing picks the nearest marker within 12px (half of `--hit-min`), visible drops before possible drops. DOM boxes are not used because markers sit 13px apart at fit zoom.
  - Needs a check (any of `!timed`, `off_downbeat`, `phase_contested`): a ▲ in `--st-review` (`.wi.warn`, `aria-hidden`) sits just right of the flag. It is the only glyph the strip draws for uncertainty on a drop.
  - Selected: the hit zone gets `--selected-bg` across the row, and the flag gets a 1px `--accent` outline (the selection treatment; accent is allowed for selection).
  - Click: select and seek to the drop's time, so `Space` plays it and `A` plays the run-up.
  - **Drag:**
    - Pointer down never starts a scrub.
    - Moving more than 4px starts the drag; less than that is a click.
    - The origin stays as a 1px dashed `--text-muted` line.
    - The dragged line jumps from downbeat to downbeat (nearest effective downbeat, `beat_in_bar === 1`, `bar ≥ 1`) with no animation. It skips downbeats within 2 beats of another drop, matching the engine's `MATCH_BEATS`.
    - Downbeat ticks (`--border-strong`, `--sp-2` tall) are drawn along the bottom of the parts row during the drag at any zoom where they are at least 3px apart.
    - `<DragReadout>` (a `.popover`, `--fs-xs` mono plus words) sits under the flag: "Bar {n} · {H:MM:SS.mmm}" and on the next line "{k} bar(s) earlier/later".
    - Within `--sp-5` of the track's edge the view pans: 1 bar per frame, faster further out.
    - `Esc` cancels. Release sends `move_drop {t, to}`.
    - Auto-follow is suspended for the whole drag and resumes on release. Playback is never paused.
    - Dragging is disabled for possible drops; promote first.
- **`<PossibleDropFlag>`:**
  - Line: 1px dashed `--text-muted`, parts row only (it makes no part and drives no cut).
  - Head: a `--hit-min` square button at the top of the row, holding a hollow `--sp-2` × `--sp-3` flag outlined in `--text-muted` and a "+" (`--fs-xs`).
  - Clicking the head promotes (`promote_drop`); this is the "one click" in the brief. Clicking the dashed line below the head selects it.
  - Drawn under visible drops. A possible drop within 12px of a visible drop has no head; it is still reachable from the song's inspector count and with `]`.
- **`<GridSpan>`** overlays (`pointer-events: none` except the label):
  - `unsure`: `--hatch-unsure` over the parts-row width of the span, with the label chip "Beat unsure" (`--fs-xs`, `--text-muted`, on `--surface` at 80%, the tile caption treatment) at the span start when it fits. The chip is a button that selects the span.
  - `contested`: a 2px dotted `--st-review` line along the bottom of the parts row, with a "Bar start unsure" chip as above.
  - Spans narrower than the chip show only the hatch or line. The inspector and the To check list carry the words.
- **Bar numbers:** when one bar is at least `--sp-6` (40px) wide, the downbeat bar numbers are drawn bottom-left in the parts row (mono `--fs-xs` `--text-muted`). Below that width they are hidden.

**`<BeatGrid>`** (drawn in the existing `MasterWave` canvas, before the peaks)
- When one beat is at least `--sp-2` (8px) wide: 1px lines, `--border-strong` at downbeats and `--border` at other beats, full lane height. Colours are read from tokens at draw time like the waveform's. Below that density nothing is drawn.
- It uses the effective grid, so a bar shift moves the lines at once.

**Context menu** (right-click on the strip; `.menu`, `Esc` closes). Same verbs as the side panel:
- Songs row: "Split song here" at the nearest downbeat to the pointer.
- Drop: "Remove drop", "Play from 2 bars before".
- Possible drop: "Make it a drop".
- Part: "Rename", "Move beat 1 one beat earlier", "Move beat 1 one beat later".

### `<TimelineSide>` (`.tl-side`, a `.panel`, `--side-w`)
- Header row (`.panel-head`): the selection title (`--fs-lg` 600) and a `⋯` menu with the same items as the context menu.
- Body: `.panel-body` and `.stack`. Facts use the new `.facts` (`<dl>`): `--fs-sm`, terms in `--text-muted`, times in `.mono`.
- **Variants** (wireframe C):
  - **Summary** (nothing selected):
    - Songs count and BPM range; "{n} drops · {m} possible".
    - **To check** list: one 32px `.rows` row per flagged drop and per contested span, in time order. Each row is a button that selects and seeks. Up to 6 rows, then "+{n} more" (which runs `⇧N`). Then "Check next".
    - Beat unsure line (info, not counted).
    - "Your edits: {n}" with "Reset edits…", and an orphan line when present (see States).
    - "Analysed {date}, {time} · took {m:ss}" (from `created_at` and the sum of `timings`).
    - "No drops" empty copy when there are none.
  - **Drop:**
    - Title "Drop {k} · {song name}". `k` counts visible drops within the song, matching the 2c clip name "{Song} · Drop {n}".
    - Time · bar · beat.
    - `[◂ 1 bar] [1 bar ▸]` (`.btn`, width `--nudge-btn-w`).
    - Description from `kind` + `absence_bars` (Copy table), confidence, provenance.
    - Flags as `.reason` rows: ▲ warnings first, ⓘ notes after.
    - `[Remove drop]` (`.btn`; not danger, because it can be undone).
    - **The 2c "Add as clip" slot** is the right end of this action row. In 2a it is not rendered at all (no disabled ghost).
  - **Possible drop:** time, description, confidence, the consequence line, and `[Make it a drop]` as `.btn.primary` (the one primary in the panel region).
  - **Song:**
    - Name `.input` (placeholder "Song {n}", `maxLength` 80, the engine's `NAME_MAX`). `↵` or blur saves (`rename_song`), `Esc` reverts, empty restores the default.
    - Range, bars, BPM, drop counts.
    - `[Split at playhead]`: disabled with the reason as plain text when the playhead is outside this song.
    - `[Merge with next]`: hidden on the last song. `[Merge with previous]` is shown only on the last song when there is more than one.
  - **Part:**
    - Name `.input` (placeholder = kind word, `rename_part`).
    - Range, bars, "Energy: low / medium / high". This is the mean of `energy` over the part's bars: < 0.34 low, < 0.67 medium, else high.
    - "Move beat 1 in this part" with `[One beat earlier] [One beat later]`, sent as `shift_bars {start, end, shift: -1 | 1}`.
    - A mix part also offers `[Split song at the end of this mix]` (OQ 5).
  - **Range** (`⇧`-click): title "{n} parts selected", total range, and the same Move beat 1 buttons over the whole range.
  - **Bar start unsure span:** range, explanation, Move beat 1 buttons, and `[Bar lines are right]` (OQ 2).
  - **Beat unsure span:** range and the explanation only. There is nothing to fix.
- **Analysis states** replace the body (see States):
  - running and queued: `<JobProgress>` with the job message and "~{m} min", using the jobs button's ETA rule (rate over the last 60 s, shown after 20 s);
  - failed: `.notice.error` + "Retry";
  - stale: `.notice` + "Re-run analysis".

### `useAnalysis(projectId)` (behaviour contract for the implementer)
- **Fetch:** `GET /analysis` on mount, on `reconnected`, and on every `analyze` job event (done, failed, progress); progress updates come from the job event itself.
- **Edits:** a serial PATCH queue (the `useNudgeQueue` pattern). One gesture is one PATCH and one undo step.
  - Optimistic where the change is purely positional: a moved drop or boundary is drawn at its target; a promoted drop draws solid. Parts keep their old layout until the response. Recomputed parts and ids come only from the engine.
  - The "Saving…" note shows while the queue is non-empty.
  - On `400 invalid_op`: revert, and the head says "Not saved." with the reason (Copy table maps known engine details; unknown ones show "Couldn't make that change: {detail}").
  - On a network error: revert and "Not saved. Retry" (retry re-sends the same ops).
  - On `409 stale`: switch to the stale state and drop the queue with a notice.
- **Selection** is `{kind, t, t2?}`, re-resolved after every response to the nearest item of that kind (a moved drop: its target time). Never keep ids.
- **Undo/redo:** a session stack of up to 50 override snapshots, each labelled with its verb ("Move Drop 2"). Undo sends the snapshot back (OQ 1). It is cleared when the analysis turns stale.
- Edits never touch the clock, the audio element or the followers.

---

## Required states
- [ ] **Master unset:** the song map rows show lane-note "No master audio yet."; no side panel (the existing screen notice leads).
- [ ] **Pending, queued:** head "Queued"; lane-note "Music analysis is queued."; the panel shows the queued job.
- [ ] **Running, first analysis:** empty rows on `--bg` (no skeleton blocks, so nothing looks like a guessed result). Head "Analysing… {pct}%". The panel shows `<JobProgress>` with the stage message ("Separating stems (3/8)") and "~2 min". Playback, scrubbing and the rest of the screen work normally.
- [ ] **Running, re-run of the same master** (a current analysis exists): the map stays at full strength and editable. Head "Re-analysing… {pct}%". The overrides are kept and re-applied when it lands (OQ 6).
- [ ] **Ready:** as wireframes A–C.
- [ ] **Ready, no drops:** the summary reads "No drops found. Put the playhead on one and press D, or make a possible drop a drop." Parts show calm, groove and mix only.
- [ ] **Ready, one song only:** the songs row shows a single block. The summary adds the hint "One song so far. Press S at a track change to split it."
- [ ] **Ready, no beat grid** (no beats): the strip lane-note reads "No steady beat found in this master." The panel says the same; edit verbs are disabled.
- [ ] **Edit in flight:** head "Saving…". Moved or promoted items are drawn at their target.
- [ ] **Edit saved:** head "Saved". It stays until the next edit.
- [ ] **Edit rejected (400):** reverted. Head "Not saved." and the mapped reason, announced politely.
- [ ] **Edit failed (network):** reverted. Head "Not saved. Retry" in `--danger`.
- [ ] **Stale, same master path** (edited in place or a newer pipeline):
  - the previous map at 45% (the disabled value: an out-of-date map must never read as the answer), read-only (no drag, no hover affordances, edit keys announce "Edits are paused until the new analysis is ready.");
  - head badge `.badge.review` "Out of date";
  - lane-note as in D;
  - the panel shows `.notice`: "The master changed since this analysis. Showing the previous analysis, read-only. Your edits are kept and re-applied." Plus `<JobProgress>` if a job is running, otherwise `[Re-run analysis]` (`.btn.primary`).
- [ ] **Stale, different master path:** no data. Treated as running or queued (the engine auto-queues), with the copy "Analysing the new master."
- [ ] **Failed, no usable analysis:** lane-note "Music analysis failed. [Retry]". The panel shows `.notice.error` with the engine `detail` in a "Why" disclosure and `[Retry]`.
- [ ] **Failed, `model_unavailable`:** "Couldn't load the analysis models. Connect to the internet once so BoothSync can download them, then retry." `[Retry]` and the "Why" disclosure.
- [ ] **Failed, `unreadable_analysis`:** "The saved analysis couldn't be read. Re-run it to rebuild the map." `[Re-run analysis]`.
- [ ] **Failed while a previous analysis of this master exists:** that analysis is shown at 45%, read-only, labelled as for stale, with the failure notice above it.
- [ ] **Master offline:**
  - with an analysis: shown and editable. Re-run is disabled with "Connect the drive to re-run."
  - without one: lane-note "Connect the drive with the master audio to analyse the music."
- [ ] **Engine lost:** last data shown read-only, edit verbs disabled (the Phase 1 shell rule). The queue holds; nothing is reported as saved.
- [ ] **Orphaned edits after a re-run** (`overrides[*][i].orphaned`): the summary shows ⓘ "{n} of your edits no longer match the new analysis and have no effect." It expands to a plain list, e.g. "Drop moved from 0:22:37: no drop found there now" (OQ 7).
- [ ] **Selection lost after an edit** (the item no longer exists, e.g. after a merge): falls back to the summary.
- [ ] **Playing while editing:** no change to playback. Auto-follow is suspended only during a drag.

---

## A11y
- **Structure:**
  - The strip is a `role="group"` with `aria-label="Song map"`.
  - Each song, boundary, part, drop, possible-drop head and span chip is a real `<button>` (only those in view are rendered, like coverage blocks), in time order within each row.
  - The selected item has `aria-current="true"`.
- **Accessible names (examples):**
  - "Drop 2, Song 1, bar 97, 0:22:41.380, kick and bass come back. Needs a check: not on beat 1."
  - "Possible drop, bar 81, 0:20:02.210, only the kick comes back. Make it a drop."
  - "Song 2, 141.5 BPM, 0:21:58.010 to 0:31:36.200."
  - "Song boundary between Song 1 and Song 2, bar 538."
  - "Build, Song 1, bars 81 to 96."
  - "Beat unsure, 0:28:15.040 to 0:28:46.310."
- **Never colour or pattern alone:**
  - the hatch has its "Beat unsure" chip and accessible name;
  - the dotted line has "Bar start unsure";
  - possible drops differ by shape (hollow, dashed) as well as colour;
  - the ▲ glyph is `aria-hidden` and its meaning is in the name and the panel.
- **Drag alternative:** every drag has a key (`⌥←/⌥→`, `⌥⇧←/⌥⇧→`) and buttons (`[◂ 1 bar] [1 bar ▸]`).
- **Focus:** the 2px `--accent` ring sits on the `--hit-min` hit box, not on the 2px line.
- **Live region** (the existing announcer, polite):
  - announced: edits ("Drop 2 moved to bar 98, 0:22:43.090"), undo and redo ("Undid: move Drop 2"), failures ("Not saved: there's already a drop at bar 98"), and the analysis finishing ("Music analysis done: 9 drops, 1 song") or failing;
  - never announced: progress ticks or hover.
- **Side panel:** a `<section aria-label="Song map details">`. Its heading updates with the selection and focus does not move. `R` and double-click move focus to the Name field. `Esc` in the field reverts and returns focus to the strip item.
- **Contrast:** `--text` lines and flags on `--bg`/`--surface-3` are at least 12:1. Labels in `--text-muted` on `--surface-2` are 6.3:1. The hatch is decorative and the chip text carries the meaning.
- **Reduced motion:** there are no transitions in the strip anyway. Snapping is instant.

---

## Keyboard (added to `TIMELINE_SHORTCUTS`; ignored while typing or under a modal, like the rest)
| Key | Action |
|---|---|
| `[` / `]` | Previous / next drop (selects it, moves the playhead). Possible drops are skipped |
| `⌥[` / `⌥]` | Previous / next possible drop (selects it, moves the playhead) |
| `⇧N` | Next thing to check (a flagged drop or a bar start unsure stretch), the same key as Sync review |
| `A` | Play from 2 bars before the selected drop, boundary or span |
| `D` | Drop at the playhead (nearest bar line); with a possible drop selected, make it a drop |
| `⌫` / `Delete` | Remove the selected drop; merge songs at the selected boundary |
| `⌥←` / `⌥→` | Move the selected drop or song boundary one bar |
| `⌥⇧←` / `⌥⇧→` | Move it 8 bars (one phrase) |
| `S` | Split the song at the playhead (nearest bar line) |
| `R` | Rename the selected song or part |
| `B` / `⇧B` | Move beat 1 one beat later / earlier in the selected part, range or stretch |
| `⌘Z` / `⇧⌘Z` | Undo / redo a song map edit (only taken when there is one to undo / redo) |
| `Esc` | Cancel a drag; otherwise clear the selection (after closing a popover, or restoring a maximised tile, as today) |

Notes for the implementer:
- The current handler returns early on `altKey`/`metaKey` and on `shiftKey` before the letter keys. `⇧N`, `⇧B`, `⌥` arrows and `⌘Z` must be handled before those returns.
- Plain `←/→`, `↑/↓`, `Home/End`, `=`/`−` and `\` keep their Phase 1 meaning everywhere, including when a song map item has focus.
- `1`–`5` stay reserved for camera switching.

---

## Copy
| Where | Text |
|---|---|
| Head title | Song map |
| Head, ready | {n} drops |
| Head, to check | {k} to check |
| Head, save | Saving… / Saved / Not saved. Retry |
| Head, states | Queued / Analysing… {pct}% / Re-analysing… {pct}% / Analysis failed / Out of date / Master offline |
| Lane-note, queued | Music analysis is queued. |
| Lane-note, running | Analysing the music. The map appears here when it's done. |
| Lane-note, failed | Music analysis failed. Retry |
| Lane-note, stale | Master changed. Showing the previous analysis until the new one is ready. |
| Lane-note, stale, no job | Master changed. Re-run analysis |
| Lane-note, no master | No master audio yet. |
| Lane-note, offline, none | Connect the drive with the master audio to analyse the music. |
| Lane-note, no beats | No steady beat found in this master. |
| Part kinds | Calm · Groove · Build ↗ · Drop · Mix ⇄ |
| Song default name | Song {n} |
| Drop title | Drop {k} · {song} |
| Possible drop title | Possible drop · {song} |
| Span chips and titles | Beat unsure · Bar start unsure |
| Drop, full | Kick and bass come back after {n} bars. |
| Drop, bass only | Only the bass comes back. |
| Drop, kick only | Only the kick comes back. |
| Confidence | Confidence: high / medium / low. |
| Provenance | Found by BoothSync. / Added by you. / Moved by you. / Made a drop by you. |
| ▲ untimed | Time not confirmed. The auto-cut will hold through it instead of cutting here. |
| ▲ off downbeat | Not on beat 1 after your bar shift. Move it onto a bar line. |
| ▲ contested | Bar start is unsure here. Check that this is beat 1. |
| ⓘ beat unsure, timed | Timed from its own kick; the beat around it is unsure. |
| Possible drop consequence | Not used for cuts until you make it a drop. |
| Beat unsure explanation | The beat couldn't be tracked here. The auto-cut holds the shot through this stretch instead of cutting. |
| Bar start unsure explanation | BoothSync isn't sure which beat is beat 1 here. Listen from 2 bars before (A) and check the lines. |
| Move beat 1 label | Move beat 1 in this part / in these parts / in this stretch |
| Move beat 1 help | Use when the bar lines are a beat off from where the phrase starts. |
| Buttons | Make it a drop · Remove drop · Split at playhead · Merge with next · Merge with previous · Split song at the end of this mix · One beat earlier · One beat later · Bar lines are right · Check next · Re-run analysis · Retry · Reset edits… · Free stem cache |
| Nudge buttons | ◂ 1 bar · 1 bar ▸ |
| Drag readout | Bar {n} · {H:MM:SS.mmm} / {k} bar(s) earlier · {k} bar(s) later |
| Disabled reason, split | Move the playhead into this song to split it. |
| Disabled reason, re-run | Connect the drive to re-run. |
| Paused edits | Edits are paused until the new analysis is ready. |
| Summary, empty drops | No drops found. Put the playhead on one and press D, or make a possible drop a drop. |
| Summary, one song | One song so far. Press S at a track change to split it. |
| Summary, beat unsure | Beat unsure: {m:ss} in {n} stretch(es) |
| Summary, edits | Your edits: {n} |
| Summary, orphans | {n} of your edits no longer match the new analysis and have no effect. |
| Summary, footer | Analysed {d Mon}, {HH:MM} · took {m:ss} |
| Stale notice | The master changed since this analysis. Showing the previous analysis, read-only. Your edits are kept and re-applied. |
| Model unavailable | Couldn't load the analysis models. Connect to the internet once so BoothSync can download them, then retry. |
| Unreadable | The saved analysis couldn't be read. Re-run it to rebuild the map. |
| Rejected: drop clash | Not saved: there's already a drop at bar {n}. |
| Rejected: no downbeat | Not saved: there's no bar line near {time}. |
| Rejected: other | Couldn't make that change: {detail} |
| Reset dialog | Title "Reset song map edits?" Body "Your {n} edits (drops, songs, names and bar shifts) are removed and the map goes back to the analysis. You can undo this." Buttons "Cancel" / "Reset edits" (danger; focus starts on Cancel) |
| Re-run dialog | Title "Re-run music analysis?" Body "Takes about 3 minutes. You can keep working. Your edits are kept and re-applied to the new result." Buttons "Cancel" / "Re-run analysis" |
| Free stems result | Freed {size}. Stems are rebuilt on the next analysis. |
| Announce: done | Music analysis done: {n} drops, {m} songs. |
| Announce: edit | Drop {k} moved to bar {n}, {time}. / Song split at bar {n}. / Songs merged. / Beat 1 moved one beat later. |
| Announce: undo | Undid: {step}. / Redid: {step}. |
| Undo labels | Move Drop {k} · Add drop · Remove Drop {k} · Make it a drop · Split song · Merge songs · Move song start · Rename {song or part} · Move beat 1 · Reset edits |

---

## DESIGN.md additions
1. **`--song-row-h: 24px`.** One line of `--fs-sm` label plus mono BPM, and a song boundary hit zone of exactly `--hit-min`. Same height as `--ruler-h`, kept as its own token because the rows may diverge.
2. **`--part-row-h: 32px`** (= `--row-h`). A `--fs-sm` part label on the top line, bar numbers in `--fs-xs` on the bottom line, and a drop hit zone taller than `--hit-min`. It is 8px shorter than `--lane-h` so the map costs only 56px of height (see OQ 4).
3. **`--drop-line: 2px`, coloured `--text`.** Drops must be the most visible thing in the strip, but `--accent` is reserved and status colours are semantic. `--text` is the brightest free neutral. 2px makes it heavier than the 1px playhead, and the two differ in hue as well.
4. **`--hatch-unsure`:** -45° stripes at a 6px pitch, `--st-review` at 16% (the badge tint) over transparent. It runs the opposite way from `--hatch-offline` so the two never read as the same thing. Amber because the stretch deserves a look; 16% so it stays quiet.
5. **`--side-w: 320px`.** Fits `[One beat earlier] [One beat later]` and an `H:MM:SS.mmm – H:MM:SS.mmm` range on one line, and leaves about 884px of track on a 1440px window.
6. **Components:**
   - `.song-map` with `.song`, `.part.calm|groove|build|drop|mix`, `.drop-flag`, `.drop-flag.possible`, `.grid-span.unsure|contested`;
   - `.tl-body` and `.tl-side`;
   - `.facts` (a `<dl>` of `--fs-sm` muted terms and values);
   - **warning glyph rule:** ▲ also marks a drop flag that needs a check;
   - **Voice:** part kinds are "Calm, Groove, Build ↗, Drop, Mix ⇄", and ▲ is never used as a kind glyph.

---

## Open questions (each with the default implementers should use)
1. **How undo is sent.** Inverse ops don't round-trip: undoing a promote with `remove_drop` removes the drop instead of making it possible again. Options:
   - (a) a new PATCH op `{"op": "restore", "overrides": {...}}` that replaces the overrides with a snapshot, all or nothing;
   - (b) a `PUT /analysis/overrides`;
   - (c) inverse ops, with promote undone by a new `demote_drop`.
   **Default (a).** It keeps the PATCH guard and atomicity, and one snapshot covers every edit, including reset.
2. **Confirming without changing.** The user can fix a wrong bar start or a wrong drop, but can't say "this is right", so contested spans and untimed drops stay in To check forever (the Phase 1 "accept" problem again). **Default:** add `confirm_bars {start, end}` (clears contested, no shift) and `confirm_drop {t}` (marks the drop timed), shown as "Bar lines are right" and "Drop time is right". Until they exist, hide those buttons.
3. **Drop numbering.** Per song ("Song 2 · Drop 1") or across the set ("Drop 7")? **Default per song.** It matches the 2c clip name "{Song} · Drop {n}".
4. **Vertical budget.** The map adds 57px. In a typical browser window on a 1440x900 display, the third camera lane drops below the fold with the grid at 55dvh. Options:
   - (a) keep 55dvh and let the page scroll (the transport is sticky);
   - (b) lower `--grid-max-h` to 50dvh while the song map shows;
   - (c) a "Hide song map" toggle.
   **Default (a)** for 2a. Revisit in 2b, when the EDIT lane adds another row.
5. **Where "Split song" goes inside a mix.** **Default:** at the mix's end downbeat, where the incoming track is fully in. They can drag the boundary afterwards.
6. **Editing during a re-run of the same master.** **Default: allowed.** Overrides are re-resolved on the new result and orphans are reported. The alternative is pausing edits for about 3 minutes.
7. **Orphaned edits.** **Default:** inform only (the summary line plus the list). They have no effect. A "Remove these" action needs a new op, `drop_orphans`, deferred.
8. **Side panel collapse.** **Default:** always shown when the master is set, no toggle in 2a. 2b/2c add tabs (Details · Clips) to the same panel.
9. **Selection ranges for Move beat 1.** **Default:** the selected part, a `⇧`-click range of parts, or a contested stretch. No In/Out points in 2a.
10. **Audition pre-roll for `A`.** **Default:** 2 bars (about 3.4 s at 140 BPM), enough to hear the run-up into a drop.

---

## Controller rulings on the open questions (2026-11-17)
1. Undo: **(a)** — Task 9 adds a `restore` override op (replaces all overrides with a snapshot, atomic, same PATCH guard and 100-op cap).
2. Confirm: **add** `confirm_bars {start, end}` and `confirm_drop {t}` in Task 9 (engine `effective.py` + UI "Bar lines are right" / "Drop time is right"). The user said they can tell drops by ear; a confirmed drop counts as timed. Cost if wrong: one extra op each, removable.
3–10: the designer's defaults stand.
