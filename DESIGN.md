# Design System: SetCut UI

Character: a dark, dense, quiet edit bay. The footage and the waveform are the colour; the chrome stays out of the way. Built for one DJ editing at night.

Tokens live in `ui/src/styles/tokens.css` under the same names as below. Components take every colour, size, spacing and radius from tokens; a value outside the system is added here first, with its why.

## Color
- `--bg` #0F1115, `--surface` #161A20, `--surface-2` #1D222A, `--surface-3` #252B35: cool graphite, a step apart per layer. Neutral black would make video thumbnails glow too hard.
- `--border` #2A303A, `--border-strong` #3A4250: separation is by 1px borders and surface steps. No shadows except on overlays.
- `--text` #E6E9EE (15.5:1 on bg), `--text-muted` #9AA3B0 (6.9:1 on surface, 6.3:1 on surface-2): high contrast so small dense text stays readable.
- `--accent` #5BC8F5 (signal cyan), `--accent-ink` #04141C (9.8:1 on accent). Used ONLY for the primary action, focus ring, the playhead and the running status. Cyan sits 200 degrees from the danger red, and is not one of the generic acid-green or clay accents.
- `--scrim` rgba(8,10,13,.7): the veil behind dialogs. A darker bg tint, not black, so the footage UI stays legible behind it. Dialogs sit 15vh from the top.
- `--danger` #FF6B6B for destructive actions and failures. Semantic only.
- `--wave-master` #9AA3B0 and `--wave-cam` #B79CFF: the two waveform traces in the sync overlay. Violet collides with no status hue (about 7.4:1 on `--surface`, still reads at 1.5px). The legend names both traces, so colour is never the only cue.
- `--hatch-offline`: 45 degree stripes, 6px pitch, `--st-offline` at 25% over `--surface-2`. Marks media that is offline.
- `--hatch-unsure`: -45 degree stripes, 6px pitch, `--st-review` at 16% (the badge tint) over transparent. Marks a "Beat unsure" stretch in the song map: amber because it deserves a look, 16% so it stays quiet, and running the opposite way from `--hatch-offline` so the two never read alike.
- Status colours (see Status and badges): `--st-ok`, `--st-review`, `--st-manual`, `--st-offline`, `--st-running`, `--st-failed`.

## Typography
- Family: the system stack on purpose (`system-ui` resolves to SF Pro on macOS). SetCut is a local app that must work offline, so no font downloads. Mono is `ui-monospace` (SF Mono): used for timecodes, offsets, ppm, durations and file paths only, with `font-variant-numeric: tabular-nums` so digits do not jitter while scrubbing.
- Scale (px): 11 `--fs-xs` (badges, table meta) / 12 `--fs-sm` (dense UI, labels) / 13 `--fs-md` (body default) / 16 `--fs-lg` (panel titles) / 22 `--fs-xl` (screen titles).
- Weights: 400 body, 500 labels and buttons, 600 titles. Sentence case everywhere; no all-caps labels.
- Line height 1.4 body, 1.2 titles. Line length of prose under 70ch.

## Spacing
- Base unit 4px: `--sp-1` 4, `--sp-2` 8, `--sp-3` 12, `--sp-4` 16, `--sp-5` 24, `--sp-6` 40.
- Rhythm: dense. 4 to 8 inside a group, 16 between groups, 24 between panels. Row height 32 (`--row-h`), control height 28 (`--ctl-h`), timeline lane height 40 (`--lane-h`), app bar 40 (`--appbar-h`), readiness bar 44 (`--bar-h`).
- Layout: `.screen` (880px max) is for Projects home only. Project screens use `.workspace`, full width, padding `--sp-4` vertical and `--sp-5` horizontal.

## Shape and elevation
- Radii: `--r-sm` 3px (inputs, buttons, badges), `--r-md` 6px (panels, dialogs). Nothing rounder; this is a tool, not a card kit.
- Separation: borders and surface steps (flat). Only popovers and dialogs get `--shadow-pop`.

## States
- Hover: background moves one surface step up (`--surface` -> `--surface-2`), buttons use `--surface-3`; primary uses `color-mix(--accent 88%, white)`.
- Links: `--text` with an underline, never accent (accent is reserved above). Link-styled controls (`.btn`, step nav, brand) have no underline.
- Focus: 2px `--accent` outline with 2px offset on every focusable element (`:focus-visible`). Never removed.
- Disabled: 45% opacity, `cursor: not-allowed`, no hover change.
- Active (pressed): `translateY(1px)` only.
- Selected row or item: `--accent` at 14% over surface plus a 2px accent bar at the left edge.

## Status and badges
Text colour on a tint of 16% of the colour over `--surface` (ratios measured with the WCAG formula). Always paired with a text label, never colour alone.
- ok: #5FD38D on #223831, 6.67:1
- needs_review: #F2B84B on #393327, 7.00:1
- manual_required: #FF8A4C on #3B2C27, 5.71:1
- offline: #9AA3B0 on #2B3037, 5.21:1
- running: #5BC8F5 on #213642, 6.60:1
- failed: #FF6B6B on #3B272C, 5.00:1
Labels (one source in `ui/src/lib/status.ts`): ok "Synced", needs_review "Needs review", manual_required "Needs offset" (manual colour), manual "Set by hand" (ok colour), pending "Not synced" (offline colour), offline "Offline", running "Running", failed "Failed". "Set manually" was dropped: it read as past tense for a recording that still needs a value.

Warning row icons: ✕ in `--danger` (error), ▲ in `--st-review` (warning), ⓘ in `--text-muted` (info). Glyphs are `aria-hidden`; the row text carries the meaning. Classes `.wi.error|.warn|.info`.

## Motion
- 120ms `ease-out` for hover and focus, 200ms for panels. Progress bars animate width at 200ms linear. No entrance animations. `prefers-reduced-motion` disables all transitions.

## Components (class names in `ui/src/styles/app.css`)
- Button: `.btn` secondary (surface-2, border); `.btn.primary` (accent fill, accent-ink text; one per screen region); `.btn.ghost` (no fill, muted text); `.btn.danger` (danger text and border, fills danger only in a confirm dialog). Height 28, padding 0 12.
- Input: `.input` height 28, surface fill, border, accent border on focus. Label above in `--fs-sm` muted. Errors under the field in `--danger`, linked with `aria-describedby`.
- Reasons (engine-provided `short`/`detail`, never UI copy; an overlap reason's `short` is followed by " · {camera} {recording}" of its `ref_recording_id`): a warn line shows only while the result is open (needs review, needs offset, pending); a fine or decided row stays silent, with at most a quiet ⓘ ("Note: placed using camera clock") for a clock-placed one. On a table or Import row it is the first warn `short`, one line in `--text-muted` `--fs-xs`, ellipsised at `--reason-max-w` (24ch), `detail` in the title (`.reason-line`). The lane head shows a visible clamped note "{recording}: {reason}" for the recording behind its badge, "+N more" when others are flagged; a timeline block carries it in its title and label, and a tile shows it always as one clamped line. The inspector lists every reason (`.reason`), warnings first with the ▲ glyph, notes (`.reason.info`) as plain muted text announced "Note:", each with a "Why: {short}" disclosure (hit height `--hit-min` 24px) showing `detail`; after a decision it says muted "Checked by you" and the old warnings render as notes. A recording name repeated within one camera is followed by folders that differ ("Card A/100GOPRO") or an ordinal by clock start ("2nd"), as a muted `.rec-suffix` that never truncates and is read "from ..."; in sentences and job titles it is "GX010001 (Card B)". Names are always shown beside their camera.
- Badge: `.badge` plus `.ok|.review|.manual|.offline|.running|.failed`; 11px, 500 weight, radius 3, padding 1px 6px.
- Panel: `.panel` surface fill, border, radius 6, header row with title.
- Table/list rows: `.rows` with 32px rows, 1px dividers, hover surface-2.
- Progress: `JobProgress`, a 4px bar in accent, message in muted `--fs-sm`, failed turns the bar `--danger` and shows the error.
- Notice: `.notice` (info) and `.notice.error`: inline, bordered, with a text action ("Retry").
- Timecode: `.mono` class, `--font-mono`.
- Skeleton: `.skeleton`, a `--surface-2` block, no shimmer (a shimmer is an entrance-like animation, which Motion forbids).
- Popover: `.popover`, `--surface` with border and `--shadow-pop`; non-modal dialog, Esc closes. Dialog: `.overlay` plus `.dialog`.
- Readiness bar: `.readiness`, sticky at the top of a project screen, 44px, `--surface` with a bottom border; sits under the sticky app bar (`top: --appbar-h`); holds the screen title, live counts ("Synced" counts ok and set-by-hand only; a review badge links to Sync review), the reason a primary action is disabled (plain text, never a tooltip) and the one primary button.
- Panel header: `.panel-head`, a 40px wrapped row of controls inside a `.panel`; `.panel-body` pads the content (`--sp-3`), `.stack` and `.stack-lg` space children by `--sp-3` and `--sp-4`.
- Menu: `.menu`, an overflow menu on `--surface` with border and `--shadow-pop`; Esc closes. Destructive items use `--danger` text, never a fill.
- Recording row: `.recs`, two lines (name with proxy and sync cells, then a mono `--fs-sm` spec line) plus a `.warnings` list indented `--sp-4`.
- Confirm dialog: the `.btn.danger` inside `.dialog` is filled with `--danger` and `--accent-ink` text; focus starts on Cancel.
- Import widths: proxy cell 220px, sync cell 260px, inline label editor 160px, skeleton heading 240px. They fit one recording row of the longest expected copy on a 1280px window and are not reused elsewhere.
- Sync review sizes (tokens `--sync-pane-min` 560px, `--inspector-min` 480px, `--proxy-max-w` 480px, `--strip-h` 72px, `--wave-h` 120px, `--reason-max-w` 24ch, `--hit-min` 24px; widths `--nudge-btn-w` 56px so −10 ms / +10 ms keep one width and the row never reflows, `--offset-input-w` 160px for `-H:MM:SS.mmm` plus a margin, `--time-input-w` 120px for `H:MM:SS.mmm`): the recordings table keeps its six columns readable at 560px and is resizable from there, never squeezing the inspector below 480px (its proxy frame width); the proxy frame stops at 480px so the waveform and nudge controls stay above the fold on a 1440x900 display; 72px gives the check-point strip room for ±1 frame with ±½ frame gridlines; 120px lets two overlaid traces read at 1.5px.
- Check-point strip: a canvas of 6px dots, inliers filled `--text-muted`, outliers hollow, the chosen point an `--accent` ring (it marks the playhead position, so accent is allowed); gridlines `--border`, zero line `--border-strong`. Waveform: master filled `--wave-master`, camera a 1.5px `--wave-cam` envelope, a `--border-strong` centre hairline, a 1px `--accent` playhead while auditioning; while new peaks load the previous trace stays at 45% opacity (the disabled value), never blanked. In Beats mode (the default at 1 s and 250 ms) the same two colours draw each trace's onset envelope, 0..1: master a filled `--wave-master` area, camera a 1.5px `--wave-cam` step line (each value holds across its point, so it sits on the master's bars); each trace is drawn by the mode it was fetched in, so switching views keeps the old trace at 45% until the new one lands. The legend then adds how to read it (bumps are kick-drum hits; in sync when the line peaks on the filled bumps). Canvas colours are read from these tokens at draw time.
- Waveform zoom: a segmented control (`.segmented`, ghost buttons in one bordered group, the checked one on `--surface-3`) with 4 s / 1 s / 250 ms. At 250 ms frame boundaries are drawn as 1px `--border` gridlines, so a one-frame error reads as one cell. Check-point dots beyond ±1 frame are drawn as a triangle at the edge pointing off the strip, so a clamp is never mistaken for exactly one frame; visited points are drawn at 45% so unchecked stretches stand out.
- Proxy frame while seeking: 45% opacity (the disabled value), so a stale frame never reads as the answer.
- Timeline sizes (tokens `--grid-max-h` 55dvh, `--transport-h` 40px, `--lane-head-w` 180px, `--ruler-h` 24px, `--master-lane-h` 64px, `--status-edge` 3px, `--playhead-head` 9px): the video grid stops at 55% of the viewport so the ruler, the master lane and at least three camera lanes stay visible on a 1440x900 display; the transport matches the app bar height; 180px fits "Cam 2 · DJ face" plus a full "Needs review" badge without abbreviating; 24px holds one row of `--fs-xs` mono tick labels over 6px tick marks; 64px gives the master waveform twice a camera lane's height because it is the clock the user reads; a 3px status edge on a coverage block reads in the status colour at any zoom without hiding the file name; the 9px playhead head is big enough to grab on the ruler but stays smaller than a tick label.
- Timeline: video tiles are 16:9 boxes on `--bg` with a 1px `--border` (hover `--border-strong`; selected camera: `--accent` border plus the selected-item bar); tile overlay on `--surface` at 80%, with a mono `--fs-xs` sync readout (offset, drift, nudge, confidence) shown on hover, on focus and always for the selected camera; slates centred `--text-muted` on `--surface-2`; an 8:7 or 4:3 picture gets a dashed `--border-strong` guide for the output crop. A tile whose follower is still seeking shows its picture at 45% (the disabled value, as the Sync review proxy frame), so a stale frame never reads as out of sync. Coverage blocks `--surface-3` with a `--border-strong` border (hover `--text-muted`) and `--r-sm`; a status edge in the status colour, set by hand included (ok colour), so a hand-set offset never looks automatic; a side clipped by the view loses its border; offline blocks use `--hatch-offline` plus the word "Offline". The playhead is a 1px `--accent` line (accent is allowed: it is the playhead) across the ruler and every lane. Camera pre-roll before master 0 and the tail after its end are covered in the ruler and master lane by `--outside-master` (`--bg` at 55%, so what's under it reads at the disabled 45%). Below 10 s of view the ruler draws a 1px `--border` gridline per frame and drop-frame `;FF` labels. While new peaks load the previous master waveform is stretched to the new view at full opacity, never blanked; after a failed load it drops to 45% behind the "Waveform unavailable" note. The transport is sticky under the app bar. The tile maximise button rests at `--tile-tool-rest` 0.6 opacity (full on hover and focus): always visible as a target, quieter than the picture, and distinct from the 45% disabled value.
- Song map (Phase 2a; spec `docs/superpowers/specs/2026-11-16-setcut-ui-phase2a-ux.md`): sizes `--song-row-h` 24px (one `--fs-sm` label plus mono BPM, boundary hit zone of `--hit-min`), `--part-row-h` 32px (= `--row-h`; label on top, `--fs-xs` bar numbers below, so the map costs 56px), `--drop-line` 2px, `--side-w` 320px (fits two "One beat earlier/later" buttons and an `H:MM:SS.mmm` range, leaves ~884px of track at 1440px), `--side-min-h` 360px (the side panel's floor: the timeline sizes it, and with 1–2 cameras that is only ~230px, too short for a drop's facts, reasons and edit buttons without scrolling; the timeline row grows to match). Classes `.song-map`, `.song`, `.part.calm|groove|build|drop|mix`, `.drop-flag`, `.drop-flag.possible`, `.grid-span.unsure|contested`, `.tl-body`, `.tl-side`, `.facts` (a `<dl>` of `--fs-sm` muted terms and values). Parts are surface steps, no new hue: calm `--surface`, groove `--surface-2`, build a `--surface-2`→`--surface-3` gradient, drop `--surface-3` with its label in `--text` at 600, mix `--surface-2` with a dashed `--border-strong` outline. A drop is a 2px `--text` line with a filled flag, through the parts row and master lane: `--accent` is reserved and status colours are semantic, so the brightest free neutral makes drops the loudest thing in the strip. A possible drop is hollow and dashed in `--text-muted` (shape, not opacity: 45% means disabled). "Bar start unsure" is a 2px dotted `--st-review` underline. The ▲ warning glyph also marks a drop that needs a check. Editing (Task 9): while dragging, `.drag-origin` (1px dashed `--text-muted` line where the drag began), `.downbeat-tick` (1px `--border-strong`, `--sp-2` tall, along the bottom of the parts row, only when ≥ 3px apart) and `.popover.drag-readout` (`--fs-xs`, mono bar and time, under the flag); `.menu.context-menu` (a `.menu` at the pointer, `position: fixed`, kept inside the viewport, ↑ ↓ Home End move through it); `.save-state` (head line 3: Saving… / Saved / the rejection, "Not saved. Retry" in `--danger`); `.name-field` (the panel's Name `.input` with its `--fs-sm` muted label).
- Selection tokens: `--selected-bar` 2px and `--selected-bg` (`--accent` at 14% over `--surface`) name the selected-item treatment from States, for components added from the Timeline on.
- Split divider: `.divider`, a 12px hit area with a 1px `--border` line that turns `--accent` on hover and focus; arrow keys resize in 16px steps.
- App bar: 40px, brand, project name, step nav (`.step`, active has a 2px accent underline), jobs button.

## Voice
- Part kinds read "Calm, Groove, Build ↗, Drop, Mix ⇄" (sentence case, never "DROP"); ▲ is never a kind glyph, it means "needs a look".
- Plain and short, sentence case, verbs on buttons ("Create project", "Choose folder"). The same action keeps its name through the flow.
- Errors say what happened and what to do; no apologies. Example: "Can't reach the engine. Start it with SetCut.command, then retry."
- Empty states invite the next step: "No projects yet. Create one to start syncing footage."
- Time is shown as `H:MM:SS.mmm` in mono. Timecodes at 29.97 and 59.94 fps are drop-frame (`HH:MM:SS;FF`), as in Premiere; other rates are non-drop (`HH:MM:SS:FF`).
