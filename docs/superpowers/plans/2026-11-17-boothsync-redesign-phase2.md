# BoothSync redesign Phase 2 (shell, Projects home, Import) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the app frame, Projects home and Import on the Phase 1 design system, with the audit fixes, a first-run Import tour, and two small engine endpoints.

**Architecture:** Shell keeps `AppFrame` / `ProjectShell` / `HomeShell`; the step bar becomes `StepTrail` fed by a pure `projectSteps()`; Import's readiness logic grows a pure `nextStep()` that drives a `NextStepStrip`. Engine gains `DELETE /recordings/:id`, `POST /recordings/:id/process`, a string `Role` and a `gimbal` Motion. All keyboard gating goes through the layer stack (`topLayerOpen()`).

**Tech Stack:** React 19 + TS + Vite, vitest + Testing Library (ui); FastAPI + pydantic + pytest via uv (engine).

**Spec:** `docs/superpowers/specs/2026-11-17-boothsync-redesign-phase2-design.md` (numbered "calls" referenced as §call N) on top of `docs/superpowers/specs/2026-11-17-boothsync-redesign-design.md`. Audit IDs (A1…C11) are in `/Users/aaronwickham/Documents/GitHub/boothsync/.design-steward/2026-11-17-ds-audit/ux-audit-shell-projects-import.md`. Mockups: row "Phase 2" of https://claude.ai/artifact/EcgQPcccHC7AfTRRhWv2hz (copy below is authoritative where it differs).

## Global Constraints
- Test commands: `cd ui && npx vitest run && npx tsc -b && npm run build`; `cd engine && uv run pytest -q`. All must pass at the end of every task that touches that side.
- Tests never touch `~/.boothsync`.
- A test asserting old copy is updated in the same commit as the copy, never deleted to pass.
- Use the primitives in `ui/src/ui/` (Button, MenuButton, Popover, Dialog, NextStepStrip, StepTrail, EmptyState, Disclosure, InfoTip, Tour/useTour, Notice, Badge). No new dependencies.
- Voice: verbs on buttons; one retry wording "Try again" (drives and the offline notice keep "Check again"); no raw engine text on screen except inside a "Details" disclosure; status "Needs a listen" not "Needs review" on these screens.
- Exactly one `.btn.primary` (amber) visible per screen.
- `--hit-min` (24px) minimum for every button on these screens.
- Every existing shortcut keeps working: `?`, Esc, ⇧J, ⌥1–3 (now ⌥1–6), Home N/↑↓/↵, Import ⇧A/⇧M/⌘↵/↵.
- Commit after each task; messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus
1. Removing a recording while its proxy or sync job is running: the job is cancelled or its result dropped; the recording never reappears and no proxy_path is written back. (Task 1 test `test_delete_recording_while_proxy_runs`.)
2. A project with no cameras, or cameras with no recordings: Import is not ✓, Sync is not ✓, strip says "Add a camera's footage." (Task 4 `projectSteps` test, Task 6 `nextStep` test.)
3. A custom role typed as a preset's label or key ("Wide", " wide "), blank, or over 40 characters: preset reused, blank ignored in UI, over-long rejected 422 by engine. (Task 1 `test_custom_role_rules`, Task 8 test.)
4. The tour open while the user presses ⇧J, ⇧A, ⇧M, ⌘↵, `?` or ⌥2: none fire; Esc closes only the tour. (Task 3 test.)
5. "Start them" where one of several recordings fails to restart: the others still start and the failure is shown in plain words. (Task 7 test.)

---

### Task 1: Engine — remove recording, restart a stuck recording, Role/Motion options

**Files:**
- Modify: `engine/src/boothsync/project/models.py:51-59` (Role, Motion)
- Modify: `engine/src/boothsync/api/projects.py` (two routes, CameraPatch validation)
- Modify: `engine/src/boothsync/api/services.py` (`remove_recording`, `process_recording`)
- Modify: `engine/src/boothsync/edit/generate.py:50` (ROLE_ORDER), `engine/src/boothsync/edit/footage.py:22,87` (shake weights)
- Test: `engine/tests/test_api.py`, `engine/tests/test_edit_footage.py`, `engine/tests/test_edit_generate.py`

**Interfaces:**
- Produces: `DELETE /api/projects/{pid}/recordings/{rec_id}` → `{"ok": true}`; 404 `not_found` for unknown. `POST /api/projects/{pid}/recordings/{rec_id}/process` → `list[Job]` (the jobs it queued; `[]` when nothing was missing). `Role = str` (presets `wide, decks, dj_face, crowd, booth, behind_dj, other`); `Motion = Literal["fixed","mobile","gimbal"]`.

- [ ] **Step 1: Write failing tests** in `test_api.py`:
  - `test_delete_recording`: import two files into one camera, wait proxies; DELETE one → 200; project has one recording left, `sync` has no key for the removed id; the file on disk still exists; the remaining recording is untouched.
  - `test_delete_recording_unknown_is_404`: add the DELETE url with `nope` to the existing 404 table at `test_api.py:100`.
  - `test_delete_recording_while_proxy_runs`: submit an import, DELETE the recording as soon as it appears (job running or queued); after jobs settle, the recording is absent and no job for it is `running`/`queued`.
  - `test_process_recording_requeues_missing_proxy`: import one file, wait, set `proxy_path=None` via `svc.mutate`; POST process → one `proxy` job; after it finishes `proxy_path` is set. With master set and proxy present but sync `pending` and no live sync job → one `sync` job. Nothing missing → `[]`. A live job already running for it → `[]` (no duplicate).
  - `test_custom_role_rules`: PATCH role `"Behind the bar"` → stored as given; `"  Wide "` → stored `"wide"` (case-insensitive match of a preset key or label); `"x"*41` → 422; `""` → 422. PATCH motion `"gimbal"` → 200; `"wobbly"` → 422.
  - In `test_edit_footage.py`: `test_gimbal_shake_weight` — a gimbal camera uses weight 0.7 (assert via the same seam existing shake tests use).
  - In `test_edit_generate.py`: `test_custom_role_ranks_like_other` — tie-break order: dj_face < crowd < booth < behind_dj < decks < wide < other == "<custom>".
- [ ] **Step 2:** `cd engine && uv run pytest -q tests/test_api.py tests/test_edit_footage.py tests/test_edit_generate.py` → the new tests FAIL.
- [ ] **Step 3: Implement.**
  - `Role = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]` with a validator that maps a case-insensitive match of a preset key or its label (`Wide, Decks, DJ face, Crowd, Booth side, Behind the DJ, Other`) to the key. `PRESET_ROLES` tuple exported from models.
  - `Motion = Literal["fixed", "mobile", "gimbal"]`; `GIMBAL_SHAKE_W = 0.7`; weight lookup `{"fixed": FIXED_SHAKE_W, "gimbal": GIMBAL_SHAKE_W, "mobile": MOBILE_SHAKE_W}`.
  - `ROLE_ORDER = {"dj_face": 0, "crowd": 1, "booth": 2, "behind_dj": 3, "decks": 4, "wide": 5, "other": 6}`; lookup default `6`.
  - `Services.remove_recording(project_id, rec_id) -> None`: under `mutate`, remove the recording from its camera, `p.sync.pop(rec_id)`, clear any `ref_recording_id == rec_id`, then re-run same-camera review for the remaining recordings of that camera; afterwards cancel every live job whose `target == rec_id`. Files and proxies on disk are not deleted.
  - `Services.process_recording(project_id, rec_id) -> list[Job]`: if a live (queued/running) proxy or sync job targets it, `[]`; elif no `proxy_path` and not offline → `[submit_proxy]` with `on_done` → `_after_proxies(project_id, [rec_id])`; elif master set and current sync is `pending` → `[resync(project_id, rec_id)]`; else `[]`.
  - Routes in `projects.py` beside `set_color`; unknown recording → existing `KeyError` → 404 path.
- [ ] **Step 4:** same pytest command → PASS; then full `uv run pytest -q` → PASS.
- [ ] **Step 5: Commit** "Engine: remove a recording, restart a stuck one, custom roles and gimbal motion".

### Task 2: UI API and camera option lists

**Files:**
- Modify: `ui/src/api/client.ts`, `ui/src/api/types.ts` (`Role = string`, `Motion = "fixed" | "mobile" | "gimbal"`)
- Create: `ui/src/lib/cameraOptions.ts`
- Test: `ui/src/api/client.test.ts`, `ui/src/lib/cameraOptions.test.ts`

**Interfaces:**
- Produces: `api.deleteRecording(id: string, recId: string): Promise<{ ok: true }>`; `api.processRecording(id: string, recId: string): Promise<Job[]>`. `PRESET_ROLES: [string, string][]` (key, label in the Task 1 order shown in the menu: Wide, Decks, DJ face, Crowd, Booth side, Behind the DJ, Other); `MOTIONS: [Motion, string][]` = Fixed (tripod or stand) / Handheld or moving / Gimbal or stabilised; `roleLabel(role: string): string` (preset label or the custom text); `roleOptions(project: Project): [string, string][]` (presets, then custom roles used by any camera in the project, de-duplicated, in first-use order).

- [ ] **Step 1:** tests: client builds `DELETE /api/projects/p1/recordings/r%2F1` and `POST …/recordings/r1/process`; `roleOptions` returns presets + `["Behind the bar","Behind the bar"]` once when two cameras use it; `roleLabel("dj_face") === "DJ face"`, `roleLabel("Bar") === "Bar"`.
- [ ] **Step 2:** `cd ui && npx vitest run src/api/client.test.ts src/lib/cameraOptions.test.ts` → FAIL.
- [ ] **Step 3:** implement; move `ROLES`/`MOTIONS` out of `CameraCard.tsx` (re-export nothing; update its import).
- [ ] **Step 4:** run the two test files, then `npx tsc -b` → PASS.
- [ ] **Step 5: Commit** "UI: recording remove/process API and camera option lists".

### Task 3: One keyboard gate, Popover follows its anchor

**Files:**
- Modify: `ui/src/lib/shortcuts.ts` (delete `modalOpen`), every caller: `components/MasterPanel.tsx`, `components/SyncInspector.tsx`, `screens/ImportScreen.tsx`, `screens/ProjectsHome.tsx`, `screens/SyncReview.tsx`, `screens/TimelineScreen.tsx` (2 sites), `shell/AppFrame.tsx`
- Modify: `ui/src/ui/Popover.tsx`
- Test: `ui/src/ui/layers.test.tsx`, `ui/src/ui/Popover.test.tsx`, `ui/src/shell/shell.test.tsx`

**Interfaces:**
- Produces: the rule "screens ignore their keys while `topLayerOpen()`"; `AppFrame` lets ⌥1–6 and ⇧J through only when the sole open layer is its jobs popover (`layerCount() === (jobsOpen ? 1 : 0)`), and `?` likewise (except `?` closing the open sheet).

- [ ] **Step 1:** tests:
  - `shell.test.tsx` `"tour open: ⇧J, ? and ⌥2 do nothing; Esc closes only the tour"` — render a project route with a `<Tour>` open (via a test screen or Import once Task 7 lands; for now mount `Tour` beside the frame), press keys, assert jobs popover not open, no dialog, path unchanged; Esc → tour gone, nothing else changed.
  - `Popover.test.tsx` `"repositions on scroll and resize"` — mock anchor rect, open, change rect, fire `scroll` on window (capture) and `resize`; style `top` updates.
- [ ] **Step 2:** run those files → FAIL.
- [ ] **Step 3:** implement: replace each `modalOpen()` with `topLayerOpen()` (keep a single call per site); delete `modalOpen` from `shortcuts.ts`; AppFrame gating as above; Popover's placement effect also subscribes to `resize` and capture-phase `scroll` while open (same pattern as `Tour.tsx`).
- [ ] **Step 4:** `npx vitest run` (whole suite — the gate change touches every screen) → PASS.
- [ ] **Step 5: Commit** "One keyboard gate (the layer stack); Popover follows its anchor".

### Task 4: App frame — six-step bar, Help menu, shortcut sheet, shell states

**Files:**
- Create: `ui/src/lib/steps.ts`, `ui/src/lib/steps.test.ts`, `ui/src/shell/HelpMenu.tsx`, `ui/src/lib/help.tsx` (context)
- Modify: `ui/src/ui/StepTrail.tsx` (optional badge), `ui/src/shell/AppFrame.tsx`, `ui/src/shell/StepNav.tsx` (becomes a thin wrapper over StepTrail), `ui/src/shell/ShortcutSheet.tsx`, `ui/src/lib/shortcuts.ts`, `ui/src/shell/ProjectShell.tsx`, `ui/src/shell/JobsButton.tsx`, `ui/src/shell/Notices.tsx`, `ui/src/App.tsx`, `ui/src/screens/TimelineScreen.tsx` (read `?step=clips`), `ui/src/styles/app.css`
- Test: `ui/src/shell/shell.test.tsx`, `ui/src/screens/TimelineScreen.test.tsx`, `ui/src/lib/steps.test.ts`

**Interfaces:**
- Consumes: `readiness()` (`lib/readiness.ts`), `attentionCount`, `allSynced` (`lib/attention.ts`).
- Produces:
  - `TrailStep` gains `badge?: { text: string; tone: BadgeTone }` and `name?: string` (accessible name override).
  - `projectSteps(projectId: string, project: Project, jobs: Job[], pathname: string, search: string): TrailStep[]` — ids `import, sync, drops, cuts, motion, clips`; hrefs `/p/:id/import`, `/p/:id/sync`, `/p/:id/timeline?step=drops|cuts|motion|clips`; current from pathname, and on `/timeline` from `?step=` (default `drops`); `done` for import when `readiness().ready`, for sync when `allSynced && attentionCount === 0`; never done for the other four. Sync name `"Sync, N need(s) attention"` with badge `{text: String(N), tone: "review"}` when N>0.
  - `STEP_PATHS` used by ⌥1–6.
  - `HelpContext`: `{ setTour(t: { label: string; start: () => void } | null): void }` and `useHelpTour(label, start)` hook for screens.
  - `APP_SHORTCUTS` (`?`, Esc), `PROJECT_SHORTCUTS` (⌥1–6 lines, ⇧J); `shortcutGroups(pathname): { title: "This screen" | "Everywhere"; items: Shortcut[] }[]` — project keys only under `/p/`.
- [ ] **Step 1:** tests:
  - `steps.test.ts`: empty project → no step done, import current on `/p/x/import`; ready + all synced → import and sync done; one needs review → sync badge "1", name "Sync, 1 needs attention"; `/p/x/timeline?step=cuts` → cuts current; `/p/x/timeline` → drops current.
  - `shell.test.tsx` (update deliberately): nav `Project steps` has six links in order; clicking Clips goes to `/p/:id/timeline?step=clips`; ⌥4 → `…/timeline?step=cuts`; ⌥3 → `…/timeline?step=drops`; Help menu has "Keyboard shortcuts" (opens sheet with `h3`s "This screen" and "Everywhere") and, when a screen registered a tour, "Show the Import tour"; on `/` the sheet has no ⌥ or ⇧J lines; project load error shows "Try again" and a "Back to projects" link; unknown route shows "There's nothing at this address." and a "Back to projects" link; while engine lost, the offline notice is not rendered; jobs popover with no jobs reads "Nothing is running." and, off Import, a "Go to Import" link; Retry labels in the jobs popover read "Try again" (aria-label `Try again {title}`).
  - `TimelineScreen.test.tsx`: opening `/p/x/timeline?step=clips` shows the Clips tab selected.
- [ ] **Step 2:** run the three files → FAIL.
- [ ] **Step 3:** implement. `AppFrame` renders `<StepTrail steps={projectSteps(…)}/>` (keep the `StepNav` file as the wrapper so imports stay), the jobs button, then `<HelpMenu/>` (a `MenuButton` with trigger text "Help", `aria-label="Help"`) in place of the "?" button. The `?` key still opens the sheet. Remove `title-skel` from `ProjectShell` loading (A7); Placeholder deleted (A6). `OfflineNotice` hidden while `lost`.
- [ ] **Step 4:** `npx vitest run && npx tsc -b` → PASS.
- [ ] **Step 5: Commit** "Shell: six-step bar, Help menu, grouped shortcut sheet, plain error states".

### Task 5: Projects home

**Files:**
- Modify: `ui/src/screens/ProjectsHome.tsx`, `ui/src/styles/app.css`
- Test: `ui/src/screens/ProjectsHome.test.tsx`

**Interfaces:**
- Consumes: `NextStepStrip`, `EmptyState`, `Dialog`, `Field` from `ui/`.

- [ ] **Step 1:** tests (update existing ones deliberately):
  - With projects: region "Next step" reads "Pick up where you left off." and its primary link/button is `Open {newest online project name}`; secondary "New project"; no other amber button on the page.
  - Newest project offline: strip primary is "New project", body names the newest online one if any.
  - No projects: no strip; EmptyState heading "Start your first project", body "Make one project per set, on the drive with your footage. You'll add the master audio and each camera next.", primary "New project".
  - Each row is one link named by the project name with `aria-describedby` to its folder text; ↓ moves focus to the next row's link; ↵ on a focused row opens it; offline rows are not links and their description says "Offline. Connect the drive with {folder} to open."
  - Dialog: hint "For example: #013 Panorama Bar" (no placeholder); Create disabled with visible text "Give the project a name to create it." linked by `aria-describedby`; after Choose folder sets a folder, "Use default folder" resets it; Cancel is `.btn` (secondary), same as ConfirmDialog.
  - Engine lost: "New project" disabled, reason "Can't reach the engine." visible.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement (stretched link: the name `Link` with `::after { inset: 0 }`; roving focus replaces `aria-current`). Keyboard N still opens the dialog.
- [ ] **Step 4:** `npx vitest run src/screens/ProjectsHome.test.tsx && npx tsc -b` → PASS.
- [ ] **Step 5: Commit** "Projects home: next-step strip, empty state, one link per row, New project fixes".

### Task 6: Import next step (pure logic)

**Files:**
- Modify: `ui/src/lib/readiness.ts`
- Test: `ui/src/lib/readiness.test.ts`

**Interfaces:**
- Produces (in `readiness.ts`):
  - `Readiness` gains `failedSkipped: number` (online recordings whose latest proxy or sync job failed; excluded from `ready` like offline ones), `stuckIds: string[]`, `reviewable: number` (`syncDone + needsReview + needsOffset`).
  - `type NextAction = "master" | "camera" | "restart" | "continue"`; `type Secondary = { kind: "review"; count: number } | { kind: "jobs" } | null`.
  - `nextStep(project: Project, jobs: Job[], etaMin: number | null): { title: string; body: string; action: NextAction; secondary: Secondary; enabled: boolean; reason: string }` with this exact copy:
    - no master: "Add your master audio." / "The full-set recording from the mixer or XDJ: WAV, AIFF, FLAC or MP3. Every camera syncs to it." / master
    - no recordings: "Add a camera's footage." / "One camera per GoPro you filmed with. Then add its files or its folder." / camera
    - all offline: "Connect your footage drive." / "All recordings are offline." / continue, disabled, reason "All recordings are offline. Connect the drive."
    - stuck (>0, nothing live for them): "{n} recording(s) aren't being processed." / "Nothing is running for them, so they won't move on their own." / restart, secondary jobs
    - waiting: "Building proxies and syncing. About {eta} minutes left." (without eta: "Building proxies and syncing.") / "{n} recording(s) to go." + (reviewable>0 ? " You can start listening to the {reviewable} that are done." : "") / continue disabled, reason "Waiting on {x} proxies and {y} syncs" (existing wording), secondary review when reviewable>0
    - ready with failedSkipped>0: "Ready: continue to Sync." / "{n} failed recording(s) will be skipped. Try it again or remove it, below." / continue, secondary jobs
    - ready: "Ready: continue to Sync." / "Every recording has a proxy and a sync. Next, listen to anything that needs it." / continue
  - `reason.note` keeps "N offline recording(s) skipped" and adds "N failed recording(s) skipped".
- [ ] **Step 1:** tests, one per branch above with exact strings; plus "a failed recording no longer blocks ready"; "a stuck recording that later gets a live job is no longer stuck"; "no cameras → camera, not master, once master is set".
- [ ] **Step 2:** `npx vitest run src/lib/readiness.test.ts` → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** run → PASS.
- [ ] **Step 5: Commit** "Import readiness: failed recordings skipped, stuck recordings named, next-step copy".

### Task 7: Import screen — strip, master card, tour

**Files:**
- Modify: `ui/src/screens/ImportScreen.tsx`, `ui/src/components/MasterPanel.tsx`, `ui/src/styles/app.css`
- Create: `ui/src/screens/importTour.ts`
- Test: `ui/src/screens/ImportScreen.test.tsx`

**Interfaces:**
- Consumes: `nextStep` (Task 6), `api.processRecording` (Task 2), `useHelpTour` (Task 4), `Tour`/`useTour` (`ui/Tour.tsx`), `Disclosure`.
- Produces: `MasterPanel` accepts `handle?: RefObject<{ choose(): void } | null>` and `primary: boolean` (its own Choose button is primary only when `primary`; the screen passes `false`). `IMPORT_TOUR: TourStep[]`, tour id `"import"`, targets `.import-master`, `.cam-card` (first), `.next-step`, `.jobs-btn`, titles "Master audio", "One card per camera", "What to do next", "Jobs".

- [ ] **Step 1:** tests (update existing deliberately: "Continue to sync review" → "Continue to Sync", readiness-bar selectors → region "Next step"):
  - each `nextStep` branch renders its title, one amber button with the action label (master: "Choose master audio…", camera: "+ Add camera", restart: "Start them", continue: "Continue to Sync"), disabled reason visible and `aria-describedby`-linked when disabled.
  - secondary review renders a link "Check the {n} that are done ›" to `/p/:id/sync`; secondary jobs renders "See the jobs list" that opens the popover.
  - counts line: "Proxies 3 of 5", "Synced 2 of 5", review link "1 needs a listen ›" at min-height `--hit-min`.
  - "Start them" calls `processRecording` for each stuck id; if one rejects, the others are still called and an alert reads "Couldn't start {name}. Try again." (plain text via `describeError`).
  - only one `.btn.primary` in the document in every branch (assert `querySelectorAll(".btn.primary").length === 1`).
  - Project format is inside a closed Disclosure titled "Project format" whose summary shows "3840×2160 · 29.97 fps"; opening it shows the selects; "Retry sync" now reads "Try again".
  - first visit shows the tour card "Master audio" (1 of 4); "Skip tour" stores `boothsync:tour:import`; Help → "Show the Import tour" reopens it; while it is open ⇧A and ⌘↵ do nothing.
  - ⇧A, ⇧M, ⌘↵ still work with no layer open.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement. The strip is `position: sticky; top: 0` inside `.workspace`, the counts line under it. Primary action handlers: master → `handle.current.choose()`, camera → existing `addCamera`, restart → `Promise.allSettled` over `stuckIds`, continue → navigate `/p/:id/sync`. ⌘↵ unchanged (only when ready).
- [ ] **Step 4:** `npx vitest run src/screens/ImportScreen.test.tsx && npx tsc -b` → PASS.
- [ ] **Step 5: Commit** "Import: next-step strip, folded project format, first-run tour".

### Task 8: Recording rows — remove, readable failures, GP-Log, sizes

**Files:**
- Modify: `ui/src/components/RecordingRow.tsx`, `ui/src/lib/mediaWarnings.ts`, `ui/src/lib/errors.ts`, `ui/src/styles/app.css`
- Test: `ui/src/lib/errors.test.ts`, `ui/src/lib/mediaWarnings.test.ts`, `ui/src/screens/ImportScreen.test.tsx`

**Interfaces:**
- Consumes: `api.deleteRecording` (Task 2), `MenuButton`, `ConfirmDialog`.
- Produces: `plainJobError(kind: "proxy" | "sync", raw: string | null): string` in `errors.ts`. Map (case-insensitive substring of `raw`): `moov atom not found` → "the file looks cut short. It may not have finished copying from the card. Copy it again, then Try again, or remove this recording."; `No space left` → "the disk is full. Free some space, then Try again."; `No such file` / `does not exist` → "the file isn't where it was. Connect its drive, then Try again."; `Invalid data found` / `could not find codec` / `Unsupported codec` → "BoothSync can't read this file. Remove it, or convert it and add it again."; `no master audio` → "there's no master audio yet."; anything else → "something went wrong. Try again; if it keeps failing, remove this recording." Full line: `${kind === "proxy" ? "Couldn't make the proxy" : "Couldn't sync it"}: ${mapped}`.

- [ ] **Step 1:** tests:
  - `errors.test.ts`: each mapping above, and a null raw.
  - `mediaWarnings.test.ts`: low-confidence GP-Log warning text "Looks like GP-Log, the flat, grey-looking GoPro picture. Is it?"; a recording with `color_override` set yields an info line `{ level: "info", text: "Colour: GP-Log, set by you.", action: "change-color" }` (Normal colour: "Colour: Normal colour, set by you.").
  - `ImportScreen.test.tsx`: GP-Log buttons "Yes, it's GP-Log" / "No, normal colour" and hint "Your answer rebuilds this proxy (a few minutes)."; computed height of `.warnings .btn` uses `var(--hit-min)` (assert the class/CSS rule exists in `app.css` via a CSS-text check like existing token tests); Change menu items "GP-Log", "Normal colour", "Let BoothSync decide" call `setColor` with `gp_log`, `standard`, `null`; failed proxy row shows badge "Proxy failed", button "Try again", the full-width line from `plainJobError`, and "Details" revealing the raw text; sync cell shows "91% sure" for confidence 0.91; row ⋯ (`Actions for GX010044`) → "Remove recording…" → dialog "Remove GX010044 from Cam 2?" with body "BoothSync forgets this recording and stops its jobs. The file on disk is not touched, so you can add it again later." and buttons Cancel (focused) / "Remove recording"; confirming calls `deleteRecording` then refetch; failure keeps the dialog open with the plain error.
- [ ] **Step 2:** run the three files → FAIL.
- [ ] **Step 3:** implement. CSS: `.warnings li { align-items: center; gap: var(--sp-2) }`, `.warnings .btn { height: var(--hit-min); padding: 0 var(--sp-2) }`; the failure line uses the `.warnings` list with level error; Details is a `<details>`/`Disclosure` holding `<pre class="mono">`.
- [ ] **Step 4:** `npx vitest run && npx tsc -b` → PASS.
- [ ] **Step 5: Commit** "Recording rows: Remove recording, readable failures, GP-Log in plain words, 24px warning buttons".

### Task 9: Camera card — roles, motion, header, path field

**Files:**
- Modify: `ui/src/components/CameraCard.tsx`, `ui/src/components/PathInput.tsx`, `ui/src/styles/app.css`
- Test: `ui/src/screens/ImportScreen.test.tsx`

**Interfaces:**
- Consumes: `roleOptions`, `roleLabel`, `MOTIONS` (Task 2), `InfoTip`, `MenuButton`.

- [ ] **Step 1:** tests:
  - Role select lists the seven presets, then this project's custom roles, then "New role…"; choosing "New role…" shows an input "Role name" (autofocus); ↵ saves `{ role: typed }`, Esc cancels back to the previous value; a blank ↵ cancels; the input has `maxLength=40`.
  - Motion select options "Fixed (tripod or stand)", "Handheld or moving", "Gimbal or stabilised"; an InfoTip "About Motion" opens "How steady this camera is. BoothSync uses it to judge shaky footage; it isn't the Motion effect."
  - The camera name `h2` has no tabindex or click handler; the ✎ button ("Rename {label}") is the one target (C8); shortcut sheet line "↵ Edit the focused camera name" becomes "✎ Rename a camera" (update `IMPORT_SHORTCUTS`) — keep ↵ working on the focused ✎ button (native button).
  - PathInput error has `role="alert"` (C9).
  - With recordings, the path field is hidden behind a ghost "Paste a path…" button; label is `Path for {camera label}` (C10); with no recordings it shows as today.
  - Remove camera confirm body adds "Its {n} running job(s) stop." when live jobs target the camera or its recordings (C11).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** `npx vitest run && npx tsc -b` → PASS.
- [ ] **Step 5: Commit** "Camera card: more roles (and your own), gimbal motion, one rename target, folded path field".

### Task 10: DESIGN.md, full verification

**Files:**
- Modify: `DESIGN.md` (Components: NextStepStrip usage rule "one sentence, one amber button; same action may sit in its card as secondary"; Help menu; failure line + Details pattern; keyboard gate = layer stack; Voice: "Try again"/"Check again")

- [ ] **Step 1:** update DESIGN.md sections named above.
- [ ] **Step 2:** `cd ui && npx vitest run && npx tsc -b && npm run build` → all PASS; `cd engine && uv run pytest -q` → PASS.
- [ ] **Step 3: Commit** "DESIGN.md: Phase 2 patterns".

(Real-app check on a copy of #012 and the PR are done by the controller after Task 10.)
