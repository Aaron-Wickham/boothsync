Superseded for the design system by DESIGN.md (2026-11-17 redesign); kept for history.

# BoothSync Phase 1 design: Projects, Import, Sync review, Timeline

I read `DESIGN.md`, the scaffold (`App.tsx`, `ProjectsHome.tsx`, `JobProgress.tsx`, `api/client.ts`, `api/types.ts`, `lib/syncMap.ts`, `styles/*.css`), spec §1, §6.1–6.3 and §7, and plan Tasks 10–14. Everything below uses the existing tokens and classes. Six small additions to the design system are needed; they are listed as **DS+** and must go into `DESIGN.md` first, as its own rule requires.

## Intent Brief
- **User:** the DJ himself. He is an expert Premiere editor and uses this a few times a month, once per recorded set.
- **Primary action:** get every camera synced to the master and confirm it's right, then move on to editing.
- **Secondary actions:** fix a camera that didn't sync cleanly (nudge or manual offset); label cameras with role and motion; scrub the synced timeline to spot-check.
- **Context:** a focused desktop session on a big screen. Proxy jobs run in the background for about 10 minutes while he waits. Dark room, NLE habits, keyboard shortcuts expected. (assumed)
- **Worst case:** a camera that's subtly out of sync goes unnoticed and poisons every later edit. Second worst: losing work when the external drive is unplugged.
- **Implications:** sync status is the loudest thing on every screen. There is one next step per screen. Progress stays visible while jobs run. Dense, dark and mono. Offline media is shown plainly and never deleted. No phone layout. (assumed)

---

## 0. App shell (shared by every project screen)

### Design rationale
- **The step bar doubles as a status bar.** "Sync review" carries a live count of recordings needing attention. The worst case (a bad sync going unnoticed) then stays visible on Import and Timeline too, not only on its own screen.
- **The jobs indicator sits in the app bar on every screen and shows the overall percentage and an estimated time left.** He waits about 10 minutes and will look away. A glance should answer "how long?" without leaving the screen he's on.
- **The tab title shows progress, then "Ready to review" when the last job finishes**, because he will be in another tab or app while proxies build.
- **The offline banner is part of the shell, not each screen.** An unplugged drive affects the whole project. It names the missing path and offers "Check again". It never offers to remove anything.
- **Project screens are full-width workspaces.** `.screen` (880px max) stays for Projects home only. Sync review and Timeline need the whole display.

### Wireframe
```
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ BoothSync  /  #012 Warehouse     [Import]  [Sync review ⚠2]  [Timeline]     [▮▮▮▯ 3 jobs · 41% · ~6 min ▾]  [?] │ ← app-bar 40px
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ▲ 3 recordings are offline. Connect the drive with /Volumes/T7/Sets/#012, then [Check again] │ ← offline notice (only when offline)
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│                                                                                              │
│   screen content (.workspace, full width, padding 16/24)                                     │
│                                                                                              │

Jobs popover (opens from the jobs button, anchored right, 360px wide, --shadow-pop):
┌────────────────────────────────────────┐
│ Jobs · #012 Warehouse                  │
│ Running                                │
│  Proxy · Cam 1 · GX010021              │
│  ████████████░░░░░░░  62%  ~4 min      │
│  Proxy · Cam 2 · GX010023              │
│  ██████░░░░░░░░░░░░░  31%  ~7 min      │
│ Queued (2)                             │
│  Sync · Cam 1 · GX010021               │
│  Sync · Cam 2 · GX010023               │
│ Failed                                 │
│  Proxy · Cam 3 · GX010044              │
│  ffmpeg exited: moov atom not found    │  ← --danger text
│ Done (4) ▸                             │  ← collapsed
└────────────────────────────────────────┘
```

### Components
**`<AppBar>`** (extends the existing `.app-bar`)
- Left side: brand link to `/`, a `/` separator, and the project name (`--fs-md`, 500, truncated at 240px). The project name only shows on `/p/:id/*` routes.
- Step nav (`<StepNav>`): three `<Link>`s styled like `.btn.ghost`. The active step is shown with `aria-current="page"`, `--text` colour and a 2px accent underline.
  - "Sync review" carries a `.badge.review` count of recordings that are `needs_review` + `manual_required` + failed sync. The badge is hidden at 0. When the count is 0 and every recording is synced, show a `.badge.ok` "Synced" instead.
  - "Timeline" is never disabled. A soft gate lives on the Timeline screen itself (see §4).
- Right side: `<JobsButton>`, then a `?` ghost button that opens the shortcut sheet.

**`<JobsButton>` and `<JobsPopover>`**
- Button text:
  - jobs active: "{n} jobs · {pct}% · ~{m} min"
  - nothing running: "No jobs"
  - something failed: "1 failed", with a `.badge.failed`
- The 40px mini progress bar is the `JobProgress` bar with no message.
- **Overall %** is the mean `progress` of jobs that are not done or cancelled.
- **ETA** is computed on the client from the progress rate over the last 60 s. It only shows after 20 s of data and is rounded to whole minutes, written as "~6 min". Show nothing rather than a made-up number.
- Popover groups: Running, Queued, Failed, Done (last 5, collapsed). Each row reads "{Kind} · {camera label} · {first file name}", followed by `<JobProgress>`. Job kind labels: Import, Proxy, Sync, Probe.
- Data source: `api.projectJobs(id)` on mount and on every `reconnected` event, plus live `job` events from `subscribe()`.

**`<OfflineNotice>`**
- Uses `.notice`. Shown when `project.master_offline` is true or any `recording.offline` is true.
- Text: "{n} recordings are offline" and/or "Master audio is offline". Show the common parent folder of the missing files in `.mono .path`. Action: "Check again", which refetches the project.
- The project is also refetched automatically on `window` focus. He will plug the drive in and switch back to the tab.

**`<EngineLostNotice>`**
- Uses `.notice.error`. Appears 3 s after the WebSocket drops; the delay avoids flashing on short reconnects.
- Text: "Can't reach the engine. Start it with scripts/start.sh, then retry." Note that `DESIGN.md` says `dev.sh` (see Open question 9).
- It clears on the next `reconnected` event, which also refetches the project and jobs.

**`<LiveAnnouncer>`**: a visually hidden `aria-live="polite"` region (see A11y).

**`document.title`**: "{pct}% · {project} · BoothSync" while jobs run, "Ready to review · {project} · BoothSync" when the last sync job finishes, otherwise "{screen} · {project} · BoothSync".

### States
- [ ] Project loading: app bar shows the brand and a 120px skeleton for the name; step nav is hidden.
- [ ] Project not found (404): "This project isn't in BoothSync anymore." with a "Back to projects" link.
- [ ] Engine unreachable: `<EngineLostNotice>`. Keep the last known data on screen, read-only. Mutating controls are disabled.
- [ ] Jobs idle / running / some failed: button text as listed above.
- [ ] Offline: the master and/or some recordings are offline (`<OfflineNotice>`).
- [ ] Every recording synced and none needing attention: the "Synced" badge on the Sync review step.

### A11y
- Step nav: `<nav aria-label="Project steps">`. The count badge is part of the link name, e.g. "Sync review, 2 need attention".
- Jobs button has `aria-expanded` and `aria-controls`. The popover is a non-modal `role="dialog"`: Esc closes it and focus returns to the button.
- `<LiveAnnouncer>` speaks job completions and failures only, never progress ticks. Example: "Sync done for Cam 2: Needs review."
- The offline notice uses `role="status"`. The engine-lost notice uses `role="alert"`.

### Global keyboard
All single-key shortcuts are ignored while focus is in an input, select or textarea.

| Key | Action |
|---|---|
| `⌥1` / `⌥2` / `⌥3` | Go to Import / Sync review / Timeline. Plain `1`–`5` are reserved for camera switching in phase 2, matching Premiere multicam. |
| `⇧J` | Toggle the jobs popover |
| `?` | Shortcut sheet: a modal listing the current screen's keys |
| `Esc` | Close a popover or dialog |

---

## 1. Projects home

### Design rationale
- **Rows, newest first, with Open as the only per-row action.** He has one project per set. The list is a launcher, not a manager.
- **Offline projects show which drive to plug in.** The folder path is visible on every row, and offline rows read "Connect drive" instead of showing a disabled Open button whose explanation lives only in a hover title. That pattern hides the second-worst case behind a hover.
- **Refetch on window focus.** He plugs in the T7 and the row comes back online without a reload.
- **New project explains where the folder goes.** The best place is the external drive next to the footage (spec §5, project = folder). The dialog shows the real default path rather than "Default location".
- **Pushback on sync status here:** the brief says sync status should be loudest on every screen, but `ProjectSummary` has no sync data, so the home list can't show it. See Open question 1.

### Wireframe
```
┌──────────────────────────────────────────────────────────────────────────────┐
│ BoothSync                                                          [No jobs] [?]│
├──────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  Projects                                                  [New project]     │ ← .screen-head, primary
│                                                                              │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ #012 Warehouse         2 cameras   16 Nov 2026   /Volumes/T7/Sets/#012  [Open]          │
│  │ #011 Rooftop  ⊘Offline 3 cameras   02 Nov 2026   /Volumes/T7/Sets/#011  Connect drive   │
│  │ #010 Basement          2 cameras   19 Oct 2026   ~/BoothSync/#010          [Open]          │
│  └────────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────┘

New project dialog (.dialog, 440px)
┌──────────────────────────────────────────┐
│ New project                              │
│ Name                                     │
│ [#013 Panorama Bar                    ]  │
│ Folder                                   │
│ ~/BoothSync/projects/#013-panorama-bar  [Choose folder] │ ← .mono .path
│ Put it on the drive with your footage    │ ← muted --fs-sm hint
│                    [Cancel] [Create project] │
└──────────────────────────────────────────┘
```

### Components
**`<ProjectsList>`** (extends the existing `.rows`)
- Columns: name (500 weight, grows), offline badge, camera count, created date, folder path, action.
  - Camera count is `--fs-sm`, muted: "2 cameras".
  - Created date is `.mono`, formatted "16 Nov 2026".
  - Folder path is `.mono .path`, max 280px, truncated in the middle so the drive and the last folder both stay visible. The full path goes in `title` and in an `aria-describedby` element.
  - Action: "Open" link button, or for offline rows the muted text "Connect drive" (not a disabled button).
- Online rows: the whole row is clickable and opens `/p/:id/import`. The Open button stays as the keyboard target.
- Offline rows: the name and path are muted. A hidden description reads: "Offline. Connect the drive with {folder} to open."
- Sort by `created_at` descending, done in the client.
- Selection: arrow keys move a selected row (selected style from `DESIGN.md`).

**`<NewProjectDialog>`** (exists; changes)
- Show the real default folder. This needs the engine to expose it; see Open question 2.
- Add the hint line "Put it on the drive with your footage."
- Picker busy state: the button reads "Choose folder…", is disabled, and shows muted text "Finder picker is open. It may be behind this window."
- Focus: the name field on open; Esc cancels; Enter submits.

### States
- [ ] Loading: 3 skeleton rows at 32px. Replaces "Loading projects...".
- [ ] Engine unreachable: existing `.notice.error` with "Retry". Keep it.
- [ ] Empty: panel with "No projects yet. Create one to start syncing footage." and a **primary** "New project" button inside the panel; the header button becomes secondary.
- [ ] List, all online.
- [ ] Some rows offline: "Connect drive" text, refetch on window focus.
- [ ] Dialog: idle / picker open / creating (submit disabled, label "Creating…") / error. Errors appear under the fields, e.g. "That folder already has a BoothSync project. Choose another." or the engine detail.

### A11y
- Use a `<ul>` of rows with real buttons and links, not a table; the meta columns are not sortable.
- Offline badge: the text "Offline" plus the `⊘` glyph, which is `aria-hidden`.
- Dialog: `aria-modal`, labelled by its title, focus trapped. On close, focus returns to "New project".

### Keyboard
| Key | Action |
|---|---|
| `N` | New project |
| `↑` / `↓` | Move row selection |
| `↵` | Open the selected project (no-op when offline) |

---

## 2. Import & cameras

### Design rationale
- **One sticky readiness bar holds the screen's only primary button.** It shows a live count of proxies and syncs, the estimated time, and "Continue to sync review". This is the "one clear next step" and stays visible while he scrolls five cameras.
- **When Continue is disabled, the bar says why in plain text** ("Waiting on 3 proxies and 5 syncs"), never through a tooltip on a disabled button.
- **Each recording's sync result is shown as a badge on its row as soon as it lands.** He sees "Needs review" during the wait instead of discovering it later.
- **Detected media goes on one mono line per recording, and warnings sit directly under that recording.** As a Premiere editor he reads a spec line faster than a property grid. Putting the warning under its own row ties it to the clip it concerns, which a page-level list would not.
- **Master audio and project format sit in the top panel.** Many warnings ("will be conformed", "will be upscaled") are relative to project fps and resolution, so the reference values are shown next to them and can be edited there.
- **Replacing the master or removing a camera asks for confirmation.** Replacing the master invalidates every sync. The dialog says plainly that footage files are never touched.

### Wireframe
```
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ BoothSync / #012 Warehouse   [Import] [Sync review] [Timeline]        [▮▮▯ 3 jobs · 41% · ~6 min ▾] [?]│
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Import                 Proxies 1/3 · Synced 0/3 · ~6 min    Waiting on 2 proxies, 3 syncs  [Continue to sync review] │ ← sticky readiness bar
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ┌ Master audio ─────────────────────────────────────────────────────────────────────────────┐│
│ │ #012 Master.wav   48 kHz · 24-bit · 31:36.212  /Volumes/T7/Sets/#012/#012 Master.wav  [Replace…] ││
│ │ Project format   3840×2160 [▾]   29.97 fps [▾]   (from most common camera rate)            ││
│ └───────────────────────────────────────────────────────────────────────────────────────────┘│
│                                                                                              │
│ ┌ Cam 1 [✎]   Role [Wide ▾]  Motion [Fixed ▾]   1 recording · 33:12  [Add files…] [Add folder…] [⋯]┐│
│ │  [/Volumes/... paste a path to a file or folder                         ] [Add]            ││
│ │ ─────────────────────────────────────────────────────────────────────────────────────────  ││
│ │  GX010021.MP4                Proxy ████████████░░░ 62% ~4 min        Sync  ○ Not synced     ││
│ │  5312×2988 · 16:9 · 29.97 fps · 8-bit · Standard · 33:12.480 · 1 chapter                   ││
│ └───────────────────────────────────────────────────────────────────────────────────────────┘│
│ ┌ Cam 2 [✎]   Role [DJ face ▾] Motion [Fixed ▾]   2 recordings · 41:07  [Add files…] [Add folder…] [⋯]┐│
│ │  GX010044.MP4 +2 chapters    Proxy ready                          Sync  ●Needs review  0.48 ││
│ │  5312×4648 · 8:7 · 59.94 fps · 10-bit · GP-Log 72% · 24:51.002 · 3 chapters                ││
│ │    ▲ 59.94 fps; project is 29.97 fps. Will be conformed.                                    ││
│ │    ▲ Looks like GP-Log. Confirm.                                                            ││
│ │    ✕ GP-Log LUT missing. Put it at ~/.boothsync/luts/gplog_to_rec709.cube  [Check again]       ││
│ │    ⓘ Centre-cropped to 16:9 for the long-form.                                              ││
│ │  GX040044.MP4                Proxy ready                          Sync  ●Synced        0.91 ││
│ │  5312×4648 · 8:7 · 59.94 fps · 10-bit · GP-Log 72% · 16:16.330 · 1 chapter                 ││
│ │    ▲ Chapter 3 missing between GX020044 and GX040044.                                      ││
│ └───────────────────────────────────────────────────────────────────────────────────────────┘│
│ ┌ Cam 3 [✎]   Role [Crowd ▾]   Motion [Mobile ▾]  No footage yet  [Add files…] [Add folder…] [⋯]┐│
│ │  Add files or a folder from this camera.  [/Volumes/... paste a path              ] [Add]  ││
│ └───────────────────────────────────────────────────────────────────────────────────────────┘│
│ [+ Add camera]                                                                               │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

### Components
**`<ReadinessBar>`** (sticky under the app bar, `--surface`, bottom border, 44px)
- Left side: the h1 "Import", then the counts in `--fs-sm`, in this order:
  - "Proxies {done}/{total}"
  - "Synced {n}/{total}", where synced means any status other than `pending`
  - ETA, when one is available
  - Any problem count: "{n} failed" (`.badge.failed`)
- Right side: a reason text in muted `--fs-sm`, then `.btn.primary` "Continue to sync review".
- **Enabled when:**
  - the master is set,
  - there is at least 1 recording, and
  - every online recording has `proxy_path` and a `sync[rec.id]` whose status is not `pending`.
  - Offline recordings without a proxy are excluded and counted in the reason ("1 offline recording skipped"). See Open question 3.
- **Reason text, first matching rule wins:**
  1. "Set the master audio to start syncing"
  2. "Add a camera and its footage"
  3. "Waiting on {p} proxies and {s} syncs"
  4. "{n} failed. See the jobs list" (opens the popover)
- The button never shows a loading state. Readiness is derived entirely from data.

**`<MasterPanel>`** (`.panel`)
- **Unset:** "Master audio" title, hint "The full-set recording from the mixer or XDJ. WAV, AIFF, FLAC or MP3.", then `.btn.primary` "Choose master audio…" and a paste-path `<PathInput>`. While unset, this button is the screen's primary action, since nothing syncs without it; the Continue button is secondary until the master is set.
- **Set:**
  - file name (500 weight), then mono "48 kHz · 24-bit · 31:36.212", then the full path in `.mono .path`, then `.btn` "Replace…".
  - Bit depth comes from `bit_depth` and may be null.
  - Replacing asks for confirmation (see `<ConfirmDialog>`).
- **After `setMaster` succeeds:** if any recording has a proxy and no sync, call `api.resync(id)` automatically. The engine pipeline only queues sync when the master was already set at import time.
- **Project format row:**
  - Resolution select: 3840×2160 (default), 1920×1080, 5312×2988.
  - Fps select: 23.976, 24, 25, 29.97, 30, 50, 59.94, 60. The suffix "(from most common camera rate)" shows until the value is changed by hand.
  - Both save immediately with `api.patchSettings`.
- **Master offline:** `.badge.offline` "Offline" plus the path. Replace is still allowed.

**`<CameraCard>`** (`.panel`, one per camera; plan Task 12)
- **Header row (40px):**
  - Label: inline-editable. Shows as text with a ✎ ghost button; click or `↵` turns it into an `.input` 160px wide. It saves on `↵` or blur, Esc reverts, and an empty value reverts.
  - Role select: Wide / Decks / DJ face / Crowd / Other.
  - Motion select: Fixed / Mobile.
  - Summary: "{n} recordings · {total duration}", or "No footage yet".
  - "Add files…" and "Add folder…" buttons, calling `api.pick("files" | "folder")` then `api.importFiles`.
  - ⋯ menu with "Remove camera" (danger).
- Role, motion and label patch optimistically. On error, revert and show an inline `.field-error` under the header: "Couldn't save the role. {detail}".
- **`<PathInput>`:** a mono `.input` with "Add". `↵` submits. On a 400 `not_found` error, show under it: "No file or folder at {path}. Check the drive is connected." Linked with `aria-describedby`.
- **Picker busy:** the button that opened it reads "Waiting for Finder…" and is disabled. Below it, muted text: "The Finder picker may be behind this window." Cancelling the picker (empty `paths`) does nothing.
- **Import job running** (`kind: "import"`, target = this camera): a `<JobProgress>` replaces the recording list area, with a message like "Reading 14 files…" or "Grouping chapters…". Ignored sidecar files are never mentioned.

**`<RecordingRow>`** (two lines, plus warnings)
- **Line 1:**
  - Identity: first file name in mono; "+{n} chapters" when `files.length > 1`.
  - Proxy cell, 220px. Running: `<JobProgress>` inline with % and ETA. Queued: "Proxy queued". Done: muted "Proxy ready". Failed: `.badge.failed` "Failed" plus the error in `--danger`.
  - Sync cell. Running: `.badge.running` "Running". Then the status badge (§3 labels), then confidence in mono as a whole percentage, e.g. "48%".
- **Line 2:** a mono spec line in `--fs-sm` muted. Format: `{w}×{h} · {aspect} · {fps} fps · {bit}-bit · {color} · {H:MM:SS.mmm} · {n} chapter(s)`.
  - fps prints as 29.97 / 59.94 / 23.976, derived from num/den. VFR appends " (variable)".
  - Color prints as: Standard, HDR HLG, HDR PQ, or GP-Log {conf}%. The confidence is shown only when it is below 100%.
  - Values come from `media[0]`. If chapters disagree, show the first value and add a warning.
- **Warnings:** the output of `warningsFor()`, one per line, indented 16px, `--fs-sm`:
  - `error`: ✕ in `--danger`
  - `warn`: ▲ in `--st-review`
  - `info`: ⓘ in muted text
  - Order: errors, then warnings, then info.
  - The GP-Log LUT error has a "Check again" text action that refetches `api.health()`.
- **Offline recording:** the row is muted with `.badge.offline` "Offline" next to the name. The warning reads "✕ Offline. Connect the drive with {folder}." The proxy, if it exists, still says "Proxy ready". Nothing is removed.

**Warning copy** (overrides the plan's em-dash strings so the copy matches `DESIGN.md`)

| Rule | Copy | Level |
|---|---|---|
| fps mismatch | "59.94 fps; project is 29.97 fps. Will be conformed." | warn |
| variable fps | "Variable frame rate. Will be conformed to 29.97 fps." | warn |
| GP-Log unconfirmed | "Looks like GP-Log. Confirm." See Open question 4. | warn |
| LUT missing | "GP-Log LUT missing. Put it at ~/.boothsync/luts/gplog_to_rec709.cube" | error |
| below project resolution | "1920×1080 is below the project's 3840×2160. Will be upscaled." | warn |
| 8:7 or 4:3 | "Centre-cropped to 16:9 for the long-form." | info |
| no audio | "No audio. Sync must be set by hand." | error |
| offline | "Offline. Connect the drive with {folder}." | error |
| `Recording.warnings` | passed through, e.g. "Chapter 3 missing between GX020044 and GX040044." | warn |

**`<ConfirmDialog>`** (`.dialog`; focus starts on Cancel)
- **Replace master:** title "Replace master audio?", body "All {n} recordings will be re-synced to the new file. Nudges and manual offsets are cleared." Buttons: "Cancel", `.btn.danger` "Replace and re-sync". The danger button is filled, which `DESIGN.md` allows only inside a confirm dialog.
- **Remove camera:** title "Remove Cam 2?", body "Removes Cam 2 and its 2 recordings from this project. Your footage files and proxies on disk are not touched." Button: "Remove camera".

**`<AddCameraButton>`**: `.btn` "+ Add camera", below the last card. It calls `api.addCamera` and focuses the new card's label editor. At 5 cameras, show the muted hint "Most sets use 2–5 cameras." It is not disabled.

### States
- [ ] Loading: skeleton master panel plus 2 skeleton camera cards (header bar and two 32px lines).
- [ ] Empty project: master unset (primary "Choose master audio…") and no cameras. The cameras area reads "No cameras yet. Add one for each GoPro you filmed with." with "+ Add camera".
- [ ] Master set, no cameras.
- [ ] Camera with no footage: inline empty state with the path input.
- [ ] Picker open: busy button and the "may be behind this window" hint.
- [ ] Path rejected: field error under the input.
- [ ] Import running for a camera: card-level `<JobProgress>`.
- [ ] Import failed: `.notice.error` in the card, "Couldn't read the footage: {error}." with a "Try again" action that re-runs the same paths.
- [ ] Proxies running: per row, plus the bar totals and ETA.
- [ ] Proxy failed: row error. Recovery needs an endpoint (Open question 5).
- [ ] Sync waiting for master: the sync cell reads muted "Waits for master audio".
- [ ] Sync running, then synced / needs review / set manually / manual (badges).
- [ ] Sync failed: `.badge.failed` plus the error.
- [ ] Master offline: badge and notice. Sync can't re-run; playback is disabled downstream.
- [ ] Recording offline: muted row and badge, never deleted.
- [ ] LUT missing: error warning with "Check again".
- [ ] Mutation error (label, role, motion, settings): revert plus inline error.
- [ ] All ready: Continue enabled, reason text cleared, and "Ready to review" in the tab title.

### A11y
- Each camera card is a `<section aria-labelledby>` pointing at its label.
- Label editor: `aria-label="Camera name"`. Selects have visible "Role" and "Motion" labels (`--fs-sm` muted, inline).
- Recordings are a `<ul>`. Each row's warnings are a nested `<ul>` with `aria-label="Warnings for GX010044"`. Icons are `aria-hidden`; the level is spoken as a hidden prefix ("Error:", "Warning:", "Note:").
- Status badges always carry text. Confidence is announced as "confidence 48 percent".
- Readiness bar: the reason text has `id`, and the Continue button uses `aria-describedby` pointing at it. A disabled button therefore still explains itself.
- ⋯ menu: `aria-label="Actions for Cam 2"`.

### Keyboard
| Key | Action |
|---|---|
| `⇧A` | Add camera |
| `⇧M` | Choose master audio (opens the picker) |
| `⌘↵` | Continue to sync review, when enabled |
| `↵` on a focused camera label | Edit the label |

---

## 3. Sync review

### Design rationale
- **The list sorts attention-first, always, and offers no sort controls.** The brief says status must never fall below "ok", so the order is fixed:
  1. `manual_required`
  2. `needs_review`
  3. failed or `pending`
  4. `manual`
  5. `ok`, with the lowest confidence first.
  
  Rows do not re-sort while he works. The order freezes on load and on re-run, so a nudge never makes a row jump out from under the cursor.
- **The first attention row is auto-selected on load.** He lands directly on the problem.
- **A check-point strip makes "ok" rows checkable too.** The worst case is a *subtle* error on a row the engine called ok. The strip plots every `SyncWindow` along the recording (offset residual against time, outliers hollow). Clicking a point jumps the 4 s audition window there. The default point is the lowest-scoring inlier window, because that is where a subtle error hides; the middle of the set is not.
- **The overlay, the frame and stereo audition sit together in one inspector.** Ears, eyes and the waveform agree in one place. The "L master · R camera" legend is always visible, so he never has to guess which ear is which.
- **Nudge keys follow Premiere:** `⌥←` / `⌥→` nudge by one frame, which is how he nudges clips. The accumulated nudge is always shown, and a reset is one click away.
- **An "Accept" action is needed.** With the current API a `needs_review` row has no way to become reviewed, so the step badge would never clear. I recommend an Accept action (Open question 6). Until it exists, Continue is a soft gate: a confirm dialog lists what is still unreviewed.

### Wireframe
```
┌──────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ BoothSync / #012 Warehouse   [Import] [Sync review ⚠2] [Timeline]                    [No jobs ▾] [?]    │
├──────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ Sync review   1 set manually · 1 needs review · 3 synced          [Re-run sync]  [Continue to timeline]│
├───────────────────────────────────────────────┬──────────────────────────────────────────────────────┤
│ Camera        Recording     Status          Offset         Drift              Conf │ Cam 2 · DJ face  GX010044 +2  ●Needs review   │
│▌Cam 3 Crowd   GX010051      ●Set manually   —              —                  —    │ ┌──────────────────────────────┐            │
│ Cam 2 DJ face GX010044 +2   ●Needs review  -0:00:07.250   +38.1 ppm · 1.7 f   48%  │ │                              │ Offset     │
│ Cam 2 DJ face GX040044      ●Manual        0:24:58.912    0.0 ppm · 0 f       —    │ │   proxy frame @ master       │ -0:00:07.250│
│ Cam 1 Wide    GX010021      ●Synced        -0:00:12.031   +12.4 ppm · 0.7 f   93%  │ │   0:18:42.300                │ +2 f nudge  │
│ Cam 2 DJ face …                                                                    │ │                              │ (+66.7 ms) │
│                                                                                    │ └──────────────────────────────┘ [Reset nudge]│
│                                                                                    │ Check points (offset residual vs time)       │
│                                                                                    │  +½f ┤   ·  ·     ◦        ·   ·  ·          │
│                                                                                    │    0 ┼·──·──·──●──·──·──·──·──·──·──·──      │ ← ● chosen, ◦ outlier
│                                                                                    │  −½f ┤                                       │
│                                                                                    │      0:00          0:12          0:24        │
│                                                                                    │ Window 0:18:40.300 – 0:18:44.300 (master)    │
│                                                                                    │ ┌──────────────────────────────────────────┐ │
│                                                                                    │ │ ▁▃█▅▂▁▁▃█▆▂▁ master (filled)              │ │
│                                                                                    │ │ ╱╲╱╲ camera (line)        │ centre        │ │
│                                                                                    │ └──────────────────────────────────────────┘ │
│                                                                                    │ [▶ Audition]  L master · R Cam 2   [⟲ Loop] │
│                                                                                    │ Nudge [−10 ms] [−1 f] [+1 f] [+10 ms]        │
│                                                                                    │ [Accept as synced]   Set offset by hand ▸    │
└───────────────────────────────────────────────┴──────────────────────────────────────────────────────┘

Inspector for a manual_required recording (no audio):
│ Cam 3 · Crowd  GX010051   ●Set manually                                      │
│ No audio in this recording. Set where it starts on the master.               │
│ Offset (master time at recording start)                                      │
│ [-0:00:07.250        ] [Set offset]                                          │
│ Negative when the camera started before the master.                          │
│ Or line up a moment you can see and hear (a clap, a light hit):              │
│ Master [◀][▶] 0:18:42.300 [Mark]    Camera frame [◀][▶] 0:18:49.550 [Mark]   │
│ Offset from marks: -0:00:07.250                       [Use this offset]      │
```

### Components
**`<SyncSummaryBar>`** (sticky, 44px)
- h1 "Sync review", then counts by status in badge colours, as text plus a badge.
- Secondary button "Re-run sync". It asks for confirmation when any recording has `nudge_s ≠ 0` or status `manual`: "Re-run sync for all 5 recordings? 2 nudges and 1 manual offset will be replaced." See Open question 7.
- Primary button "Continue to timeline". If attention rows remain, it opens a confirm dialog: "2 recordings still need review: Cam 3 GX010051, Cam 2 GX010044. Continue anyway?" with buttons "Review them" (default focus) and "Continue anyway".

**`<SyncTable>`** (left pane, min 560px, resizable divider; plan Task 13)
- Columns:
  - Camera: label and role in muted text.
  - Recording: file name, plus "+n" for extra chapters.
  - Status badge.
  - Offset: `H:MM:SS.mmm` in mono, with a leading `-` when negative and right-aligned.
  - Drift: "+38.1 ppm · 1.7 f" in mono, where f = `drift_ppm·1e-6·duration_s·fps`, to one decimal.
  - Confidence as a percentage.
- Rows with no value show "—" (muted). `manual_required` rows show no offset; `manual` rows show no drift or confidence.
- Offline rows: add `.badge.offline` after the status. Audio audition is unavailable, but the proxy frame still shows if the proxy exists.
- Running sync: `.badge.running` "Running" with a mini progress bar under the row.
- Selected row: the `DESIGN.md` selected style.

**Status labels**

| Status | Badge class | Label |
|---|---|---|
| `ok` | `.badge.ok` | "Synced" |
| `needs_review` | `.badge.review` | "Needs review" |
| `manual_required` | `.badge.manual` | "Set manually" |
| `manual` | **DS+** `.badge.ok` | "Manual". User-set counts as resolved. See Open question 8. |
| `pending` | **DS+** `.badge.offline` colours | "Not synced" |

**`<SyncInspector>`** (right pane, fills the remaining width)
- **Header:** camera label · role, recording name, status badge.
- **`<ProxyFrame>`:** a `<video>` of `api.proxyUrl`, paused at `toRecording(sync, masterT)`, 16:9 `object-fit: contain`, max 480px wide.
  - Under the frame: a mono caption "master 0:18:42.300".
  - No proxy: a `--surface-2` slate reading "No proxy yet".
- **Offset readout:** effective offset `offset_s + nudge_s` in mono at `--fs-lg`. Below it: "+2 f nudge (+66.7 ms)" and a "Reset nudge" ghost button, which calls `nudge(-nudge_s)`.
- **`<CheckPointStrip>`** (height 72, full inspector width)
  - X axis: recording time, with mono tick labels.
  - Y axis: residual = window offset minus the fitted line, clamped to ±1 frame, with gridlines at ±½ frame.
  - Inlier windows: filled 6px dots in `--text-muted`. Outliers: hollow dots. Chosen point: an accent-outlined ring. Accent is allowed here because it marks the playhead.
  - Click, or `[` / `]`, moves between points.
  - With no windows (manual), the strip is replaced by a click-anywhere time bar.
- **`<Waveform>`** (plan Task 13; height 120)
  - A 4 s master window centred on the chosen point.
  - The master trace is drawn filled in **DS+** `--wave-master`. The camera trace, mapped through `toMaster()`, is drawn as a 1.5px line in **DS+** `--wave-cam`, with a centre hairline.
  - Peaks are fetched with `points = canvas px width`.
  - A nudge shifts the camera trace on the client immediately and refetches after 150 ms idle.
- **`<AuditionControls>`**
  - "▶ Audition" / "❚❚ Stop" toggle. It plays the 4 s window, with the master on the left channel and the proxy audio on the right (`ChannelMergerNode`).
  - A loop toggle, on by default.
  - The legend "L master · R {label}" is always visible.
  - While playing, a 1px accent playhead sweeps the waveform.
- **`<NudgeControls>`**
  - Buttons: −10 ms, −1 f, +1 f, +10 ms. One frame = `den/num` s.
  - Each click is optimistic: the overlay and offset update at once, and the `api.nudge` calls are queued serially. If a call fails, roll back to the last confirmed `SyncResult` and show an inline `.notice.error` "Nudge didn't save. {detail}" with "Retry".
- **`<AcceptButton>`** (needs_review only): `.btn` "Accept as synced". Pending the API; see Open question 6.
- **`<ManualOffset>`**
  - Expanded by default for `manual_required`; behind the "Set offset by hand ▸" disclosure for every other status.
  - Input: mono, accepts `-H:MM:SS.mmm`, `-M:SS.mmm` or plain seconds. Validate on blur. Error text: "Use H:MM:SS.mmm, e.g. -0:00:07.250".
  - "Set offset" calls `api.setManualOffset`.
  - **Mark matching moment:** step the master time and the camera frame separately, then click "Mark" on each.
    - Computed offset = `masterMark − cameraMark`, shown in mono with "Use this offset".
    - It works with no camera audio, because he lines up something he can see (a light hit) against the music.

### States
- [ ] Loading: table skeleton (5 rows) and an inspector skeleton (frame box plus waveform box).
- [ ] No recordings: "Nothing to review yet. Add footage on Import." with a link to Import.
- [ ] Recordings exist but none synced (jobs running): rows show Running or "Not synced". The inspector says "Sync is running. Results appear here as each recording finishes." with the bar ETA.
- [ ] Master unset: `.notice` "Set the master audio on Import to sync." with a link.
- [ ] Mixed results: attention-first order, first attention row selected.
- [ ] All synced: "All recordings synced." with no attention rows. The first row is selected anyway, as an invitation to spot-check.
- [ ] Waveform loading: keep the previous trace dimmed at 45%. Waveform error: "Couldn't load the waveform. Retry."
- [ ] Proxy missing or offline: frame slate. Master offline: audition disabled, with the reason "Master audio is offline" shown inline.
- [ ] Recording offline: badge; audition uses the proxy audio when the proxy exists.
- [ ] Nudge in flight: optimistic. Nudge error: rollback plus notice.
- [ ] Manual offset: invalid input, saving, saved (the row badge becomes "Manual").
- [ ] Re-run running: all rows show Running and the inspector keeps the last result dimmed. Re-run failed: per-row "Failed" badge with the error.

### A11y
- The table is a real `<table>` with `<th scope="col">`. Selection uses `aria-selected` on rows inside a `role="grid"` with roving tabindex. `↵` selects a row and moves focus into the inspector.
- The check-point strip is a `role="listbox"` of points, each named "Window at 0:12:30, residual +4 ms, outlier".
- Waveform canvas: `role="img"` with a name like "Master and Cam 2 waveforms, 4 seconds around 0:18:42.300".
- Nudge buttons are named "Nudge Cam 2 forward 1 frame". After each nudge the live region announces the new effective offset.
- Audition button: `aria-pressed`. The stereo legend is visible text, not an icon.
- Offset input: a visible label, with helper text and errors linked through `aria-describedby`.

### Keyboard
| Key | Action |
|---|---|
| `↑` / `↓` | Previous / next recording |
| `⇧N` | Next recording needing attention |
| `[` / `]` | Previous / next check point |
| `Space` | Audition / stop |
| `⌥←` / `⌥→` | Nudge −1 / +1 frame |
| `⌥⇧←` / `⌥⇧→` | Nudge −10 / +10 ms |
| `⌥0` | Reset nudge |
| `⇧↵` | Accept as synced (when it exists) |
| `M` | Open manual offset |
| `⌘↵` | Continue to timeline |

---

## 4. Synced multi-camera timeline

### Design rationale
- **The grid of all cameras on top, lanes below** is Premiere's multicam monitor plus sequence: the layout he already reads at a glance. Each tile and each lane header carries a sync badge whenever the status is not ok, so a bad camera is flagged in both the picture and the timeline.
- **Coverage blocks sit at their synced master positions.** Gaps (battery swaps) show as empty lane. Offline blocks are hatched but kept in place. Unsynced recordings can't be positioned, so the lane header lists them as "1 not synced" instead of guessing a spot.
- **A soft-gate banner appears when attention rows remain.** He can scrub to spot-check, but never forgets that what he's watching may be wrong.
- **Large mono timecode at the project fps, Premiere keys (J/K/L, arrows, `=`/`−`, `\`).** Zero relearning.
- **Zoom anchors at the pointer, pan with horizontal scroll.** That is how trackpad NLE users expect "scroll zoom" to behave on a Mac.

### Wireframe
```
┌──────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ BoothSync / #012 Warehouse   [Import] [Sync review ⚠1] [Timeline]                    [No jobs ▾] [?]    │
├──────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ ▲ 1 recording needs review. Spot-check here or [Go to sync review]                                    │ ← soft gate notice
├──────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ ┌──────────────────────────────┐ ┌──────────────────────────────┐ ┌──────────────────────────────┐   │
│ │                              │ │                              │ │ ░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │   │
│ │       proxy video            │ │       proxy video            │ │        No footage here       │   │ ← video grid
│ │                              │ │  ┌ 16:9 crop ┐ (8:7 guide)   │ │                              │   │
│ │ Cam 1 · Wide                 │ │ Cam 2 · DJ face ●Needs review│ │ Cam 3 · Crowd  ●Set manually │   │
│ └──────────────────────────────┘ └──────────────────────────────┘ └──────────────────────────────┘   │
├──────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ [❚❚]  00:18:42:09  / 00:31:36:06   29.97 fps          [−] ───●──── [+]  [Fit]                        │ ← transport
├────────────────────┬─────────────────────────────────────────────────────────────────────────────────┤
│                    │00:00      00:05      00:10      00:15  │   00:20      00:25      00:30           │ ← ruler
│ Master             │▁▂▃▅▆▅▃▂▃▅▇█▇▅▃▂▂▃▅▆▇▆▅▃▂▁▂▃▅▆▇█▇▆▅▃│▂▁▂▃▅▆▇▆▅▃▂▁▁▂▃▅▆▅▃▂▁                    │ ← master lane
│ Cam 1 · Wide       │[GX010021 ███████████████████████████████████████████████████████████]            │
│ Cam 2 · DJ face ●NR│[GX010044 +2 ████████████████████▌]  [GX040044 ████│███████████]               │ ← gap = battery swap
│ Cam 3 · Crowd  ●SM │            1 not synced: GX010051  [Set offset]  │                              │
│ Cam 4 · Decks  ⊘   │[GX010061 ╱╱╱╱╱╱╱╱ Offline ╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱│╱╱╱╱╱╱]                      │ ← hatched
└────────────────────┴─────────────────────────────────────────────────────────────────────────────────┘
                                                                     ↑ playhead (accent, full height)
```

### Components
**`<VideoGrid>`** (plan Task 14)
- Layout: 1 camera = 1 column; 2 = 2 columns; 3 = 3 columns; 4 = 2×2; 5 = 3 + 2, with the bottom row centred.
- Tiles are 16:9 boxes in `--bg` with a 1px `--border`. The proxy plays with `object-fit: contain`.
- The grid height is capped at 55% of the viewport; the timeline gets the rest.
- **`<CameraTile>`**
  - Overlay at bottom-left on a `--surface` 80% scrim: label · role in `--fs-sm`, plus the sync badge when the status is not ok.
  - **Slates** (centred muted text on `--surface-2`), one per condition:
    - "No footage here": the master time is outside every recording.
    - "Offline. Connect the drive.": offline with no proxy.
    - "Not synced": no recording on this camera is positioned.
    - "Buffering": a follower is stalled. Shows after 300 ms.
  - 8:7 and 4:3 tiles get a dashed `--border-strong` 16:9 guide showing the crop.
  - Double-click a tile to maximise it; Esc restores.
- Clicking a tile selects that camera's lane. The camera number key is reserved (phase 2 switching).

**`<Transport>`** (40px, `--surface`)
- Play/pause button.
- Timecode `HH:MM:SS:FF` in mono at `--fs-lg`, with the duration in muted text. Timecode format: Open question 10.
- Fps label.
- Zoom slider with − and +, and a "Fit" button.
- When the master is offline, play is disabled and the bar reads "Master audio is offline."

**`<Timeline>`**
- Layout: a 180px fixed lane-header column and a scrollable track area.
- **Ruler:** 24px; adaptive ticks (1 s, 5 s, 10 s, 1 min, 5 min); mono labels.
- **Click or drag on the ruler or any lane** to seek. Dragging scrubs, and the video followers seek on `pointerup` and on a 100 ms throttle during the drag.
- **Master lane:** 64px, a `--wave-master` waveform.
  - Peaks are fetched for the visible range at `points = px width`, debounced by 150 ms on zoom or pan.
  - During a refetch, the previous render is stretched in place, never blanked.
- **Camera lanes (`<Lane>`):** **DS+** `--lane-h` 40px.
  - Header: label, role in muted text, and a sync badge when the status is not ok (`.badge` labels in full when the header is wider than 160px; abbreviated badges keep their full text in `aria-label`).
- **Coverage block** per synced recording:
  - Placement: `left = toMaster(sync, 0)`, `width = toMaster(sync, duration) − left`.
  - Fill `--surface-3`, border `--border-strong`, radius `--r-sm`.
  - File name is shown when the block is wider than 80px.
  - Blocks whose status is not ok get a 3px left edge in the status colour.
  - Offline blocks get the **DS+** `--hatch-offline` pattern (`repeating-linear-gradient` of `--st-offline` at 25% over `--surface-2`), plus the text "Offline".
- **Unsynced recordings** (`pending`, `manual_required`): the lane shows the inline text "{n} not synced: {names}" with a "Set offset" link that goes to `/p/:id/sync?rec={id}`.
- **Playhead:** a 1px `--accent` line across the ruler and every lane, with a 9px head on the ruler. Auto-follow scrolls the view when the playhead leaves it during playback; any manual pan turns auto-follow off until the next play.
- **Zoom:** range from fit-whole-set up to 1 frame ≈ 8px. The vertical wheel (or a pinch, `ctrlKey` wheel) zooms around the pointer. Horizontal wheel, or `⇧` + wheel, pans.

**`PlaybackController`**: exactly as in plan Task 14, ticked from `requestAnimationFrame`. The master `<audio>` is the clock. Nothing new here.

### States
- [ ] Loading: grid tiles as `--surface-2` boxes, lanes as skeleton bars, transport disabled.
- [ ] No cameras or recordings: "Nothing on the timeline yet. Add footage on Import." with a link. The master lane still renders if the master is set.
- [ ] Master unset: "Set the master audio on Import. It's the clock for this timeline." Transport disabled.
- [ ] Master offline: waveform area hatched, play disabled, notice in the transport.
- [ ] Partial sync (some pending or running): the positioned lanes render; the rest show "not synced" inline. Running sync shows a `.badge.running` in the lane header.
- [ ] Attention rows exist: soft-gate notice (`.notice` with ▲ in `--st-review`).
- [ ] Playing / paused / scrubbing.
- [ ] Follower buffering: tile slate. A follower outside its recording: "No footage here".
- [ ] Recording offline: hatched block. The tile plays the proxy if it exists, otherwise the offline slate.
- [ ] Waveform fetch error: muted lane text "Waveform unavailable. Retry".
- [ ] Engine lost mid-play: playback continues from already-buffered media; the shell notice shows.

### A11y
- Timecode readout: `role="timer"`, `aria-live="off"`. Pressing `T` announces the current time through the live region.
- Timeline track: `role="slider"`, `aria-label="Playhead"`, `aria-valuetext="00:18:42:09"`. It is focusable, and the arrow keys step frames.
- Coverage blocks are focusable buttons with a name like "Cam 2 GX010044, 0:00:12 to 0:24:51, Needs review". `↵` seeks to the start of the block.
- Tile slates are real text. Each video has `aria-label="Cam 2, DJ face"` and is muted (`muted`, so only the master plays).
- The hatch is never the only signal; the "Offline" text is always in the block.

### Keyboard
| Key | Action |
|---|---|
| `Space` / `K` | Play/pause / pause |
| `L` | Play. Repeated presses at 2× and 4× are deferred (Open question 11). |
| `J` | Jump back 5 s. Reverse playback is deferred (Open question 11). |
| `←` / `→` | ±1 frame |
| `⇧←` / `⇧→` | ±5 frames (Premiere) |
| `↑` / `↓` | Previous / next coverage edge on any lane (Premiere's edit-point jump) |
| `Home` / `End` | Master start / end |
| `=` / `−` | Zoom in / out around the playhead |
| `\` | Zoom to fit |
| `T` | Speak the timecode |

---

## Design system additions (DS+)
These go into `DESIGN.md`, `tokens.css` and `app.css` before implementation.

1. **`--wave-master: #9AA3B0` and `--wave-cam: #B79CFF`.**
   - Two traces must be told apart in the overlay.
   - Violet collides with no status hue. It contrasts at about 7.4:1 on `--surface` and still reads at 1.5px.
   - The legend labels both traces, so colour is never the only cue.
2. **`--hatch-offline`:** a 45° stripe pattern, 6px pitch, `--st-offline` at 25% over `--surface-2`.
3. **`--lane-h: 40px`** and **`.workspace`**: full-width layout for project screens; padding `--sp-4` / `--sp-5`.
4. **Badge labels:** `manual` → "Manual" (`.ok` colour), `pending` → "Not synced" (`.offline` colour). Confirm in Open question 8.
5. **Warning row icons:** ✕ in `--danger` (error), ▲ in `--st-review` (warn), ⓘ in `--text-muted` (info).
6. **Skeleton:** a `--surface-2` block with no shimmer. Shimmer would be an entrance-like animation, which `DESIGN.md` forbids.

---

## Open questions
1. **Sync status on Projects home.** `ProjectSummary` has no sync data. Options:
   - (a) add `sync_summary: {ok, review, manual_required, pending}` to the summary;
   - (b) add nothing.
   
   Recommend (a). One badge per row ("2 need review") keeps the worst case visible from the first screen.
2. **Default project folder.** The dialog should show the real path. Options: (a) add `default_project_dir` to `GET /api/health`; (b) keep "Default location". Recommend (a).
3. **Offline recordings that have no proxy and block Continue.** Options:
   - (a) exclude them from readiness and count them as skipped;
   - (b) block until the drive is connected.
   
   Recommend (a). The data loss is visible but never blocks him.
4. **Confirming GP-Log.** "Looks like GP-Log. Confirm." has no action, and `CameraPatch` and `MediaInfo` have no override field, although spec §6.2 says every detected value can be overridden. Options:
   - (a) add a per-recording `color_override` endpoint, with "Yes, GP-Log" / "No, Standard" buttons inline that re-queue the proxy;
   - (b) make the copy informational only for Phase 1.
   
   Recommend (a). A wrong colour profile is an anti-goal in the spec.
5. **Retry and cancel for jobs.** The client has no retry for a failed proxy and no cancel endpoint (the queue has `cancel()`). Recommend adding `POST /jobs/{id}/retry` and `POST /jobs/{id}/cancel`, exposed in the jobs popover. Without them, the only recovery is re-adding files.
6. **Accepting a needs-review sync.** No endpoint changes `needs_review` to a reviewed state, so the Sync review badge can never clear and "attention first" turns into noise. Options:
   - (a) `POST /sync/{rec}/accept`, which sets status `ok` and keeps the result;
   - (b) treat any nudge as acceptance;
   - (c) a client-only "reviewed" flag.
   
   Recommend (a). (b) is implicit and fragile, and (c) is lost on reload.
7. **Re-run sync and existing nudges.** Does re-running sync keep `nudge_s` and `manual` results? It's unclear in Task 9 and 10. Recommend that re-run skips `manual` recordings and clears nudges only for recordings it re-syncs, with the confirm dialog stating the count. Also consider a per-recording re-run (`POST /sync/{rec}`) from the inspector.
8. **Status labels.** `DESIGN.md` defines no label for `manual` or `pending`. Also, "Set manually" (for `manual_required`) reads like past tense, as if it's already done. Options:
   - (a) keep "Set manually" and use "Manual" for `manual`;
   - (b) rename `manual_required` to "Needs offset" and `manual` to "Set by hand".
   
   Recommend (b) for clarity, but it changes a `DESIGN.md` label, so your call.
9. **Engine-lost copy.** `DESIGN.md` says `scripts/dev.sh`; the plan's launcher is `scripts/start.sh` / `BoothSync.command`. Which should the copy name? Recommend "Start it with BoothSync.command, then retry."
10. **Timecode at 29.97.** Drop-frame (`00:18:42;09`, Premiere's default for 29.97) or non-drop (`00:18:42:09`, as written in the spec)? Over a 60-minute set non-drop drifts about 3.6 s from wall-clock time. Recommend drop-frame with `;`, matching what he sees in Premiere and what the XML export (phase 3) will carry.
11. **J/K/L depth.** Reverse playback and 2×/4× with five synced proxy followers is real work. Recommend Phase 1 maps J to "back 5 s" and repeated L to 1× only, with true shuttle in phase 2.
12. **"Mark matching moment" for no-audio cameras.** This is not in the plan, but it is roughly half a day of UI on top of the existing endpoints, and it is the only practical way to set a no-audio camera precisely. Keep it in Phase 1? Recommend yes.

Key files read: `/Users/aaronwickham/Documents/GitHub/boothsync/DESIGN.md`, `/Users/aaronwickham/Documents/GitHub/boothsync/ui/src/api/types.ts`, `/Users/aaronwickham/Documents/GitHub/boothsync/ui/src/api/client.ts`, `/Users/aaronwickham/Documents/GitHub/boothsync/ui/src/screens/ProjectsHome.tsx`, `/Users/aaronwickham/Documents/GitHub/boothsync/ui/src/styles/app.css`, `/Users/aaronwickham/Documents/GitHub/boothsync/ui/src/styles/tokens.css`, `/Users/aaronwickham/Documents/GitHub/boothsync/docs/superpowers/plans/2026-11-16-boothsync-phase1-ingest-sync.md`.
---

## Decisions on the open questions (made 2026-11-16 by Claude in design-and-build mode; the user can change any in one reply)
1. Projects home sync status → **(a)** add `sync_summary {ok, review, manual_required, pending}` to `ProjectSummary`; one badge per row.
2. Default folder → **(a)** `GET /api/health` returns `default_project_dir`.
3. Offline recordings without a proxy → **(a)** excluded from readiness, counted as "skipped".
4. GP-Log confirmation → **(a)** per-recording `color_override` endpoint ("Yes, GP-Log" / "No, Standard"), re-queues that proxy.
5. Jobs → add `POST /api/jobs/{id}/retry` and `POST /api/jobs/{id}/cancel`, surfaced in the jobs popover.
6. Accept → **(a)** `POST /api/projects/{id}/sync/{rec}/accept` sets status `ok`, keeps offset/drift/nudge.
7. Re-run sync skips `manual` recordings and clears nudges only for recordings it re-syncs (confirm dialog states counts); add per-recording `POST /api/projects/{id}/sync/{rec}` re-run.
8. Labels → **(b)** `manual_required` "Needs offset", `manual` "Set by hand" (ok colour), `pending` "Not synced" (offline colour). DESIGN.md updated accordingly.
9. Engine-lost copy → "Can't reach the engine. Start it with BoothSync.command, then retry."
10. Timecode at 29.97/59.94 → **drop-frame** `HH:MM:SS;FF` (matches Premiere and the phase-3 XML); non-drop `:` for integer rates.
11. J/K/L → Phase 1: J = back 5 s, K = pause, L = play 1×; true shuttle later.
12. "Mark matching moment" for no-audio cameras → **kept in Phase 1**.
