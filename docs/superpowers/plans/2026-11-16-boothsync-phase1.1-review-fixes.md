# BoothSync Phase 1.1 — Review Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Make imports of real gig footage (overheat restarts, short clips, duplicate file names, any camera's naming) sync and explain themselves without manual work.

**Architecture:** Engine computes review reasons and runs a per-camera placement pass after a camera's sync jobs finish; UI displays engine reasons consistently and adds a beat-envelope view.

**Tech Stack:** existing (Python 3.12 FastAPI engine, React 19 + TS UI, Vitest, pytest).

**Spec:** `docs/superpowers/specs/2026-11-16-boothsync-phase1.1-design.md` (plus Phase 1 spec, UX spec and DESIGN.md, which stay binding).

## Global Constraints
- All Phase 1 Global Constraints (plan `2026-11-16-boothsync-phase1-ingest-sync.md`) still hold: mapping formula, never write to source media, atomic writes, 127.0.0.1 + Host/Origin guards, tokens-only UI, UX copy per DESIGN.md Voice.
- Recording identity = hash of resolved absolute path. Never key anything by file name.
- Reason copy: `short` ≤ 6 words, sentence case, no jargon; `detail` one sentence with the numbers.
- Clock placement trusts only recordings of the **same camera**; tolerance: clock prediction vs audio within 0.5 s counts as agreeing (creation_time has 1 s resolution).
- Fine search around a clock prediction: ±1.5 s.

## Review Focus
1. Two cameras whose folders both contain `GX010024.MP4` → two separate recordings, both shown with their camera label; nothing (sync, proxies, waveform, audio clips) mixes them up.
2. Same folder name on two cards for one camera (`Card A/GX010001.MP4`, `Card B/GX010001.MP4`) → two recordings, displayed with folder suffix.
3. Legacy GoPro chapters `GOPR0024.MP4` + `GP010024.MP4` → one recording in order.
4. A camera with only one recording, or only short recordings → no clock placement (no anchors), reasons explain.
5. Non-GoPro files with creation_time at end-of-recording → the pass detects the convention or skips; never mis-places.

---

### Task 1: File naming conventions and duplicate-safe grouping
**Files:** Modify `engine/src/boothsync/media/gopro.py`, `engine/src/boothsync/media/probe.py` (GoPro filename detection uses the shared parser). Test: `engine/tests/test_gopro.py`.
**Interfaces:** `parse_gopro_name(filename) -> GoProName | None` now also recognizes `GS` and legacy (`GOPR####` = chapter 1, `GP######` = chapter N+1… exactly: `GOPR0024` → chapter 1 file 24; `GP010024` → chapter 2 file 24; `GP020024` → chapter 3). `GoProName.prefix` for legacy is `"GOPR"` for both forms so they group together. `collect_media_files` accepts `.mp4 .mov .m4v .mkv .mts .m2ts .avi` (any case) and ignores `.lrv .thm`, `._*`, `.DS_Store`, hidden files. Non-GoPro ordering: creation_time, then natural sort of file name.
- [ ] Tests first: legacy chain `GOPR0024.MP4, GP010024.MP4, GP020024.MP4` → 1 recording, 3 files in order; `GS010005.360`-style ignored (not a video ext) but `GS010005.MP4` parsed; mixed case `gx010024.mp4`; natural order `clip2.mov` before `clip10.mov` when creation times equal/missing; `IMG_1234.MOV`, `DJI_0001.MP4`, `C0001.MP4`, `MVI_0042.MOV` each single recordings; `.MTS` accepted; same `GX010024.MP4` in `GOPRO 1/` and `GOPRO 2/` given to two cameras → distinct ids (already true; keep a test); `Card A/GX010001.MP4` + `Card B/GX010001.MP4` for one camera → 2 recordings.
- [ ] Implement; run `cd engine && uv run pytest tests/test_gopro.py tests/test_probe.py -q`; full suite; commit.

### Task 2: Review reasons, short-clip rule, same-camera overlap
**Files:** `engine/src/boothsync/project/models.py` (add `SyncReason`, `SyncResult.reasons: list[SyncReason] = []`), `engine/src/boothsync/sync/service.py` (status + reasons), new `engine/src/boothsync/sync/review.py`. Tests: `engine/tests/test_sync_review.py`.
**Interfaces:**
- `SyncReason(code: Literal["few_check_points","low_agreement","ambiguous_match","overlaps_recording","clock_disagrees","no_audio","placed_by_clock","clock_estimate_only"], short: str, detail: str, level: Literal["info","warn"])`.
- `sync_recording` attaches reasons for each failed rule: confidence < 0.6 → `low_agreement` ("Check points disagree" / "{inliers} of {n} check points agree."); peak_ratio < 2.0 → `ambiguous_match` ("Music repeats; match unsure" / "The best match is only {r:.1f}× stronger than the next."); inliers < 5 → `few_check_points` ("Short clip, few check points" / "Only {n} check points in a {dur} clip."); no audio → `no_audio` ("No camera audio").
- `review_camera(camera: Camera, sync: dict[str, SyncResult]) -> dict[str, SyncResult]` (pure): finds same-camera overlaps in master time (> 0.5 s) and marks the lower-confidence one `needs_review` with `overlaps_recording` ("Overlaps {other file}" / "This camera can't record two clips at once; {file} overlaps {other} by {s:.1f} s."); never changes `manual` results.
- Short-clip rule lives in Task 3 (needs the clock).
- [ ] Tests first (statuses + exact copy, overlap detection, manual untouched, JSON round trip, old project.json without `reasons` loads); implement; full suite; commit.

### Task 3: Same-camera clock placement pass
**Files:** new `engine/src/boothsync/sync/clock_place.py`; modify `engine/src/boothsync/api/services.py` (run the pass as a job of kind `"place"` per camera after all sync jobs of a batch for that camera are terminal — chained with `on_done`, never blocking a worker), `jobs/queue.py` (add kind), `ui/src/api/types.ts` kind union. Tests: `engine/tests/test_clock_place.py`, `engine/tests/test_api_place.py`.
**Interfaces:**
- `clock_starts(camera, sync, fps) -> ClockModel | None`: anchors = this camera's recordings with status ok/manual, ≥ 5 inlier windows, confidence ≥ 0.9, and media[0].creation_time. Test conventions "start" (master_start = offset) and "end" (master_end = offset + duration) — pick the one whose anchor residuals (pred − actual) have spread ≤ 1.0 s; else None. Model = median residual correction; `predict(rec) -> float` master start.
- `place_camera(project, camera, master_audio, rec_audio_loader, on_progress) -> dict[str, SyncResult]` for every non-manual, non-anchor recording of the camera:
  - prediction p = model.predict(rec).
  - If its current result agrees with p within 0.5 s and has ≥ 2 agreeing windows → status ok; drop `few_check_points`; add info `placed_by_clock`? No — add nothing (it simply agrees).
  - Else fine-search windows (every 8 s, win 8 s; for clips < 10 s a single centered window of max(1.2, dur−0.6) s) with `search_s=1.5` around p; fit with fit_drift (drift forced 0 if < 3 windows). If ≥ 2 windows agree within half a frame, or a single window with score ≥ 0.3 → replace result: status ok, info reason `placed_by_clock` ("Placed using camera clock" / "Matched near where this camera's clock puts it, {delta:+.1f} s from the first guess."). Single-window case → status ok with `clock_estimate_only` info when score < 0.6 ("Very short; placed by clock").
  - If audio can't confirm → status needs_review, offset = p, reason `clock_disagrees` or `clock_estimate_only` (warn) explaining.
  - Then run `review_camera` (Task 2).
- Results carry the master stamp (Phase 1 fix) and go through the existing generation/stamp checks so they never clobber user edits.
- [ ] Tests first with synthetic signals: a long camera signal cut into 4 recordings with gaps and creation_times; recording #2 made ambiguous (its master span is a repeated segment so coarse lands wrong) → placed correctly within 2 ms and status ok; a 2.5 s clip → placed within 20 ms; "end" convention camera → detected; single-recording camera → no model, untouched; manual result untouched; API test: import of a multi-recording camera ends with a `place` job and final statuses.
- [ ] Implement; full suite; commit.

### Task 4: Beat envelope endpoint
**Files:** `engine/src/boothsync/api/media.py`, `engine/src/boothsync/media/waveform.py` (or new `envelope.py`). Tests: `engine/tests/test_envelope.py`.
**Interfaces:** `GET /api/projects/{id}/envelope?source=master|<rec_id>&start=&end=&points=` → `{values: number[]}` length `points`, each 0..1 = onset envelope (same as `sync.audio.envelope` band/rectify/log-diff) max-pooled per point, normalized by the window's 99th percentile; start/end in master time for master, recording time for recordings (same convention as /waveform); ≤ 60 s span; same containment/404 rules.
- [ ] Tests: impulse train → peaks at the impulse times (±1 point); normalization; span limit 400; unknown rec 404. Implement; commit.

### Task 5: UI — reasons everywhere, clear duplicate names
**Files:** `ui/src/api/types.ts` (SyncReason, reasons, Job kind "place"), new `ui/src/lib/recordingLabel.ts`, Sync review table/inspector, Import RecordingRow, Timeline lane head/tile, jobs list title. Tests alongside.
**Interfaces:** `recordingLabel(rec, camera, project) -> {name: string, suffix: string | null}`: name = file stem of first file (+ " +n" chapters as today); suffix = parent folder name only when another recording **in the same camera** has the same stem. Every place that shows a recording uses it; places without a camera column also show the camera label.
- Reasons UX (simplicity first): table shows the first warn reason's `short` under the status badge in `--text-muted` `--fs-xs` (one line, truncated); inspector shows each reason's `short` as a line with a "Why?" disclosure revealing `detail`; info reasons (`placed_by_clock`) render as a muted note, not a warning; Import row shows the first warn reason next to the badge; Timeline lane head tooltip/aria includes it. The jobs list labels `place` jobs "Clock check · {camera}".
- Load `ux-engine:information-hierarchy` and `ux-engine:feedback-and-affordance` first. Tokens only.
- [ ] Tests first; implement; vitest/tsc/build; commit. UX review after.

### Task 6: UI — beat view in Sync review
**Files:** Sync review inspector + waveform component, client `getEnvelope`. Tests.
- Segmented control "Beats | Waveform" beside the zoom control; default Beats at 1 s and 250 ms, Waveform at 4 s (user choice sticks for the session); key `B` toggles. Beats draws master as filled `--wave-master` area and camera as `--wave-cam` line, each 0..1, camera mapped through the nudged sync exactly as the waveform; frame gridlines kept. Fetch with the same debounce/range rules as peaks.
- [ ] Tests first (mode default per zoom, toggle, fetch ranges); implement; commit. UX review after.

### Task 7: Real-set verification (controller)
- [ ] Fresh project from `#013` (both camera folders + master) with no manual input → every recording ok or with a clear reason; GX010023 ≈ 1337.66 s and the 2.4 s clip ≈ 1396.71 s (±20 ms) on their own. Record in README "Verified on".
