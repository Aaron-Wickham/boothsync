# BoothSync redesign Phase 3 (Sync review) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the Sync review screen as "listen, then accept": plain words, one amber action, a real Undo accept, folded fine tools, and a mark-the-moment flow for cameras with no audio.

**Architecture:** Keep the list + inspector split (`SyncReview.tsx`, `SyncTable.tsx`, `SyncInspector.tsx`). Pure copy/state helpers live in `ui/src/lib/syncReview.ts` and `ui/src/lib/status.ts`. The engine gains one endpoint (`unaccept`) and one `SyncResult` field (`pre_accept`).

**Tech Stack:** React 19 + TS + Vite, vitest + Testing Library (ui); FastAPI + pydantic + pytest via uv (engine).

**Spec:** `docs/superpowers/specs/2026-11-18-boothsync-redesign-phase3-design.md` (calls 1–11) on the parent `docs/superpowers/specs/2026-11-17-boothsync-redesign-design.md` §8 Phase 3. Audit issue numbers (#1–#12) are in `/Users/aaronwickham/Documents/GitHub/boothsync/.design-steward/2026-11-17-ds-audit/ux-audit-sync-review.md`. Mockups: the "Phase 3" row of https://claude.ai/artifact/EcgQPcccHC7AfTRRhWv2hz (approved). Copy below is authoritative.

## Global Constraints
- `cd ui && npx vitest run && npx tsc -b && npm run build`; `cd engine && uv run pytest -q`. All pass at the end of every task that touches that side.
- Tests never touch `~/.boothsync`. Old-copy tests are updated in the same commit as the copy, never deleted to pass.
- Use the primitives in `ui/src/ui/` (NextStepStrip, Disclosure, Segmented, Button, Dialog, Notice, Badge, Tour/useTour) and Phase 2 helpers (`useHelpTour` in `ui/src/lib/help.tsx`, `plainJobError`/`describeError(…, { plainOnly })` in `ui/src/lib/errors.ts`, the failure-line + Details pattern from `RecordingRow.tsx`). No new dependencies.
- Exactly one `.btn.primary` visible per screen state (the open tour's Next is the accepted exception).
- Voice: "Needs a listen", "Line up by hand", "Sync" (never "Sync review"), "Try again" as the one retry wording, no raw engine text outside Details, no ppm/drift/conf/residual/window outside Details.
- `--hit-min` (24px) for every button on this screen.
- Every key in `SYNC_SHORTCUTS` (`ui/src/lib/shortcuts.ts`) keeps working; ⇧↵ accepts; ⌘↵ continues; keys are gated by `topLayerOpen()`.
- Commit after each task; messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus
1. Undo after accept on a recording that had overlaps the accept recorded: undo removes exactly those, keeps offset and nudge, and a second undo is refused (409). (Task 1.)
2. A nudge or hand-set offset after an accept, then Undo: refused, because the last decision was not the accept (409 `not_undoable`); the UI hides Undo once any later decision is made. (Tasks 1, 4.)
3. Continue while recordings are still syncing or never synced: Continue is disabled with the visible reason; ⌘↵ does nothing. (Tasks 2, 3.)
4. A camera with no audio: the camera scrub moves the picture, ← → step frames, "These line up" saves `offset = masterMark − cameraMark`, and the typed path still works. (Task 5.)
5. The preview fails to load: "Couldn't load the preview." with Try again that reloads it without changing rows. (Task 5.)

---

### Task 1: Engine — Undo accept

**Files:** Modify `engine/src/boothsync/project/models.py` (SyncResult), `engine/src/boothsync/api/services.py` (`accept_sync`, new `unaccept_sync`), `engine/src/boothsync/api/sync.py` (route), `engine/src/boothsync/sync/service.py` (`apply_nudge`, `set_manual_offset` clear `pre_accept`); `ui/src/api/client.ts`, `ui/src/api/types.ts`. Test: `engine/tests/test_api.py` (or the sync API test file that holds accept tests), `ui/src/api/client.test.ts`.

**Interfaces — Produces:** `SyncResult.pre_accept: PreAccept | None` where `PreAccept = {status: SyncStatus, accepted_overlaps: list[str]}`. `POST /api/projects/{pid}/sync/{rec}/unaccept` → `SyncResult` (status restored, `accepted_overlaps` restored, `pre_accept=None`, `decision_rev+1`, offset/nudge unchanged); 409 `{"error": "not_undoable"}` when `pre_accept is None`; 404 unknown recording. `api.unacceptSync(id, recId): Promise<SyncResult>`; TS `SyncResult.pre_accept?: { status: SyncStatus; accepted_overlaps: string[] } | null`.

- [ ] Tests: `test_unaccept_restores_pre_accept_state` (needs_review with an overlap reason → accept → unaccept: status needs_review, accepted_overlaps as before accept, offset_s/nudge_s unchanged, decision_rev = before + 2); `test_unaccept_twice_is_409`; `test_unaccept_after_nudge_is_409` (accept, nudge, unaccept → 409 not_undoable); unknown rec in the 404 table. Client test for the URL/method.
- [ ] Run → FAIL. Implement: accept stores `pre_accept` from `cur`; any nudge/manual offset/sync job result sets `pre_accept=None` (sync results are new `SyncResult`s, default None). Review (`review_camera_of`) must keep `pre_accept` when it copies results. Run → PASS; full `uv run pytest -q`.
- [ ] Commit "Engine: Undo accept restores the pre-accept sync result".

### Task 2: Sync copy and state helpers (pure)

**Files:** Modify `ui/src/lib/syncReview.ts`, `ui/src/lib/status.ts`. Test: `ui/src/lib/syncReview.test.ts`, `ui/src/lib/status.test.ts`.

**Interfaces — Produces:**
- `syncStatusLabel(s: DisplayStatus): string` — needs_review "Needs a listen", manual_required "Line up by hand", running "Syncing…", failed "Sync failed", pending "Not synced", ok "Synced", manual "Set by hand", offline unchanged label.
- `startsText(offsetS: number): string` — `|s|<0.0005` → "With the master"; else `"{m:ss.s} before the master"` when the camera started first (offset < 0) / `"{m:ss.s} after the master"`; minutes appear only when ≥ 60 s (e.g. 64.68 → "1:04.7 before the master", 7.25 → "7.3 s after the master"). Inspector sentence: `"This camera starts " + startsText` (and "This camera starts with the master").
- `checkText(result, project): string` — the first warn reason via existing `reasonText`, else "Sounds right" for ok, "Checked by you" for ok with `decision_rev > 0`, "Lined up by you" for manual, "No sound on this camera" for manual_required with a no-audio recording, "" otherwise.
- `movedText(nudgeS: number, fps: Fps): string` — 0 → "Not moved yet."; whole frames → "Moved 2 frames later." / "Moved 1 frame earlier."; otherwise "Moved 10 ms later." (positive nudge = later; confirm against `apply_nudge` sign and the existing `nudgeText`).
- `detailsRows(sync, durationS, fps): [label, value][]` — "How sure" `95%`; "Drift" plain: |frames| < 0.5 → "None worth noticing", else "About N frame(s) over the whole recording"; "Spots checked" `"{inliers} of {total}"`; "In numbers" `"offset {formatOffset} · moved {ms} · {ppm} ppm"`.
- `syncStrip(counts, attention, runningCount, etaMin, notSynced): { title; body; action: "continue" | null; enabled; reason }` — attention > 0: title "N recording(s) need(s) a listen." (when any are manual_required, "N recording(s) need(s) lining up by hand, M need a listen."), body "Play each one. If the master and the camera sound like one track, accept it.", action null; running > 0: "Syncing N recording(s)…" body "About {eta} min left. You can listen to the ones that are done." action continue disabled, reason "Waiting for sync"; notSynced > 0 (no running): action continue disabled, reason "N recording(s) not synced yet. Sync all to start."; else title "All checked: continue to Drops." body "Every camera lines up with the master. Next, check where the drops land." action continue enabled.
- `nextToReview(order: string[], current: string, attention: Set<string>): string | null` — the next id after `current` (wrapping) that needs attention.
- [ ] Tests for every function and branch with exact strings. Run FAIL → implement → PASS. Commit "Sync: plain-words helpers and strip states".

### Task 3: Sync screen frame — strip, list, Continue, wording elsewhere

**Files:** Modify `ui/src/screens/SyncReview.tsx`, `ui/src/components/SyncTable.tsx`, `ui/src/lib/title.ts`, `ui/src/lib/shortcuts.ts` (SYNC lines: "⌘↵ Continue to Drops"), Timeline links that say "Go to sync review" (grep `ui/src`), `ui/src/styles/app.css`. Create `ui/src/screens/syncTour.ts`. Test: `ui/src/screens/SyncReview.test.tsx`, `ui/src/shell/shell.test.tsx`, any Timeline test asserting the old link text.

**Interfaces — Consumes:** Task 2 helpers; `useHelpTour`, `useTour("sync")`.

- [ ] Tests (update old ones deliberately): `h1` "Sync"; tab title uses "Sync"; region "Next step" shows each `syncStrip` state; while attention > 0 the strip has no `.btn.primary`, and Continue stays enabled as a plain `.btn` with today's soft gate dialog ("Review them" is the safe default); while running or not synced Continue is disabled with the visible reason linked by `aria-describedby`; when all checked Continue is the one `.btn.primary`; Continue goes to `/p/:id/timeline?step=drops`; ⌘↵ follows the same rules; header button "Sync all again…" (confirm as today, title "Sync all again?") or "Sync all" when no result exists; table columns Camera · Recording · Status · Starts · Check with `syncStatusLabel`, `startsText`, `checkText`; the tour (4 cards: list "Everything that needs you is at the top", Listen "Play: the master is in your left ear, this camera in your right.", Nudge "Earlier or later until it sounds like one track.", Accept "When it sounds right, accept. You can undo it.") opens on first visit and from Help "Show the Sync tour"; ↑↓, ⇧N, ⇧↵ unchanged.
- [ ] Run FAIL → implement → PASS (`npx vitest run src/screens/SyncReview.test.tsx src/shell/shell.test.tsx && npx tsc -b`). Commit "Sync: next-step strip, plain list, Continue to Drops, tour".

### Task 4: Inspector — listen, nudge, accept, undo, folded tools

**Files:** Modify `ui/src/components/SyncInspector.tsx` (split out `SyncFineTune.tsx` / `SyncDetails.tsx` if it helps), `ui/src/components/CheckPointStrip.tsx` (`pointName` copy), `ui/src/styles/app.css`. Test: `ui/src/screens/SyncReview.test.tsx`.

**Interfaces — Consumes:** `api.unacceptSync`, Task 2 helpers, `Disclosure`, `plainJobError`.

- [ ] Tests:
  - Order inside the inspector for a needs-a-listen row: header (camera · role, file, status badge) → how-to line ("Press Space to hear the master (left ear) and this camera (right ear). If they sound like one, accept." preceded by the first warn reason in words) → frame → "This camera starts …" → Play/Stop (accessible name equals visible "Play"/"Stop", `aria-pressed`) → nudge buttons "◀ 1 frame earlier", "◀ a little", "a little ▶", "1 frame later ▶" (keep their existing accessible names' meaning: `Nudge {camera} earlier 1 frame` etc.) → `movedText` → waveform (Beats default) → **Accept as synced** `.btn.primary` → Disclosure "Fine-tune" (closed) → Disclosure "Details" (closed).
  - After accept: notice "Accepted as synced." with **Undo** and, when another row needs attention, an amber link/button "Next to review: {camera} · {file} ›" that selects it (Accept is gone, so this is the one primary); with none left, "All checked. Continue to Drops" (strip's Continue is then the primary — the notice uses a plain button). Undo calls `unacceptSync`, restores Needs a listen, keeps the nudge; Undo is hidden when `pre_accept` is null. Undo errors are plain.
  - Fine-tune holds: Start/Middle/End, the strip titled "Spots to check along this recording" with legend "On the line = agrees · above or below = doesn't · faded = you've listened", Show Beats/Waveform, Span 4 s/1 s/¼ s, Loop, "Reset my moves" (was Reset nudge), "Sync this recording again…" (through the existing confirm). Details holds `detailsRows` as a two-column list. The "Window … (master)" line and the stats line are gone from the main view.
  - Sync failure: badge "Sync failed", "Try again", plain line from `plainJobError("sync", …)` + Details.
  - `.jump .btn`, `.segmented .btn` at `min-height: var(--hit-min)`.
  - All SYNC_SHORTCUTS still work with Fine-tune closed ([ ] ⇧[ ⇧] ⌥[ ⌥] Z ⇧Z B Space ⌥←/→ ⌥⇧←/→ ⌥0 ⇧↵ M).
- [ ] Run FAIL → implement → PASS. Commit "Sync inspector: listen, nudge, accept, real Undo, folded Fine-tune and Details".

### Task 5: Line up by hand, preview retry

**Files:** Modify `ui/src/components/ManualOffset.tsx`, `ui/src/components/ProxyFrame.tsx`, `ui/src/components/CheckPointStrip.tsx` (`TimeBar` reuse), `ui/src/components/SyncInspector.tsx` (wiring only). Test: `ui/src/screens/SyncReview.test.tsx`.

- [ ] Tests: for `manual_required`, the flow shows "Find one thing you can see happen on this camera and hear on the master: a clap, a hand hitting the deck, the drop landing on the lights."; step 1 "Step this camera to the moment" with the camera frame, a camera `TimeBar` (label "Camera time") and ◀ ▶ frame steps (← → when it has focus); step 2 "Move the master to where you hear it" with the master time bar and "▶ Play from here"; **"These line up"** is the one `.btn.primary`, disabled until both have been moved at least once, saving `offsetFromMarks(masterT, camT)` via `setManualOffset`; a preview sentence "The camera will start {startsText}."; "Type an offset instead" Disclosure holds today's typed field. On success: "Lined up." + Next to review as in Task 4. M still opens the typed field. ProxyFrame failure slate: "Couldn't load the preview." + "Try again" (bumps a key to reload; Review Focus 5).
- [ ] Run FAIL → implement → PASS. Commit "Sync: line up a silent camera by marking one moment; preview Try again".

### Task 6: DESIGN.md and full verification
- [ ] Update DESIGN.md: §9 the listen-then-accept pattern, Undo-accept, Next to review; §10 Voice: "Line up by hand", "Sync" everywhere, plain sync words; §11 Sync review section rewritten for the new layout.
- [ ] Run both full suites and the build; all pass. Commit "DESIGN.md: Phase 3 patterns".
