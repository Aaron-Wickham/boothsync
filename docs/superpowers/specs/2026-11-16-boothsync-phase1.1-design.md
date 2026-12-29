# BoothSync Phase 1.1 — Review fixes from real-set testing (design)

Date: 2026-11-16 · Status: approved by the user ("yes do all the fixes")

## Why
Testing on set #013 showed real gig conditions: GoPros overheat, shut off and are restarted, so each camera produces several separate recordings with gaps. Two short recordings were placed at the wrong point in the set (one 82 s, one 2.4 s), a correct 2:05 recording was flagged only for being short, and the UI never said *why* a row needed review. Both cameras also contain identically named files (GX010024, GX010025), which the user must be able to tell apart at a glance.

## Goals
1. **Every flagged recording says why**, in one short phrase, with a fuller sentence one click away. Simplicity first: the table shows a ≤6-word reason; the inspector shows one sentence plus "Why?" details (the numbers). No jargon ("PHAT", "inlier").
2. **Same-camera clock placement.** A camera's clock is wrong in absolute terms but continuous across its own recordings (verified on #013: within 0.5 s). After a camera's recordings sync, any recording that is weak, ambiguous, or impossible (overlapping another recording of the same camera) is re-placed: predict its start from the camera's trusted recordings via creation-time deltas, then fine-search ±1.5 s around the prediction.
3. **Short clips aren't flagged just for being short.** A clip with few check points is ok when they all agree and the camera clock agrees.
4. **Impossible placements are caught.** Two recordings of one camera overlapping in master time → the weaker one is re-placed by clock; if that fails it's flagged with a reason naming the other recording.
5. **Beat view in Sync review.** A "Beats" mode draws each trace's onset envelope (kick/snare transients), each normalized separately, so a one-frame error is visible as offset bumps. Default to Beats at the 1 s and 250 ms zooms; "Waveform" remains available.
6. **All file naming conventions, duplicate names safe.**
   - GoPro current: `GX|GH|GS` + 2-digit chapter + 4-digit file number (`GX010024.MP4`, `GX020024.MP4`).
   - GoPro legacy: first chapter `GOPR0024.MP4`, later chapters `GP010024.MP4`, `GP020024.MP4` → one recording.
   - Sidecars ignored: `.LRV`, `.THM`, `GL*.LRV`, `._*`, `.DS_Store`.
   - Everything else (DJI, Insta360, iPhone `IMG_1234.MOV`, Sony `C0001.MP4`, Canon `MVI_*.MOV`, OBS/arbitrary names): one recording per file, ordered by creation time then natural filename order (`clip2` before `clip10`). Extensions case-insensitive; `.mp4 .mov .m4v .mkv .mts .m2ts .avi` accepted.
   - Identity is never the file name: recordings are keyed by a hash of the resolved absolute path; chapters only group within one folder.
   - Display: a file name is shown alone when unique within its camera; when the same name appears more than once *within a camera* (two cards / folders), the parent folder is appended (`GX010024 · Card B`). Across cameras the camera label already disambiguates and is always shown next to the file in Sync review, Timeline and the jobs list.

## Decisions (Claude's calls, user can override)
- Reasons are engine-computed (`SyncResult.reasons: list[SyncReason]`, `SyncReason {code, short, detail}`) so every screen shows the same words.
- Reason codes: `few_check_points`, `low_agreement`, `ambiguous_match`, `overlaps_recording`, `clock_disagrees`, `no_audio`, `placed_by_clock` (info, not a problem), `clock_estimate_only` (very short clip placed by clock with weak audio confirmation).
- Status rules after the placement pass: `ok` if audio windows agree with each other and with the camera clock (≤0.5 s) or the clip is placed by clock and confirmed by audio; `needs_review` otherwise, always with ≥1 reason.
- Clock placement uses creation_time as recording start (true for GoPro; for other cameras the pass tests both "start" and "end" conventions against trusted anchors and uses the one that fits, else skips clock placement).
- Beat envelope is computed by the engine (`GET /envelope`) with the same onset envelope the sync uses, so what the user sees is what the sync matched.

## Non-goals
Cross-camera clock alignment (camera clocks differ arbitrarily); auto-detection of re-ordered cards; changes to proxies.
