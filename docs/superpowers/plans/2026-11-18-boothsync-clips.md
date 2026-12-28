# BoothSync Clips step Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Clips step where each clip is a vertical 9:16 edit of its own (beat-snapped length, its own cuts and Motion, framing by slider or Follow the DJ), exported to Premiere one clip at a time or all clips in one XML with a 1080×1920 sequence per clip.

**Architecture:** A clip owns a full `Edit` over its span, stored at `edit/clips/<clip_id>.json` and served by the existing `EditService` given an *edit target* (the set, or a clip). Framing is per camera (project) with a per-cut override; Follow paths come from a new on-demand `people` job (Apple Vision) and one pure path function mirrored in TS. The export adds `clip_sequence()` beside `full_set_sequence()` and hands any number of sequences to the existing `write_xmeml`, which learns Position and document-wide media ids.

**Tech Stack:** Python 3.15, FastAPI, pydantic 2, numpy, `pyobjc-framework-Vision` (new); React 19 + TypeScript, Vite, vitest; plain CSS on the Booth tokens.

**Spec:** `docs/superpowers/specs/2026-11-18-boothsync-clips-design.md` (approved 2026-11-18). Also read `docs/superpowers/specs/2026-11-18-boothsync-premiere-export-design.md` §6 and §7.4, and `DESIGN.md` (voice, one amber per screen).

## Global Constraints

- Tests: `cd ui && npx vitest run && npx tsc -b && npm run build`; `cd engine && uv run pytest -q`. All pass at the end of every task.
- Tests never touch `~/.boothsync`; real-data checks only on a **copy** of #012 with `BOOTHSYNC_HOME` in a scratch folder, engine on a free port (8766 may be held by another session: use 8767).
- Premiere facts: linear keys only (curves traced every 0.1 s); stereo master as dual-mono L/R pair on A1/A2 panned −100/+100; no marker colours; keyframe `<when>` in source frames (writer handles it); mixed frame rates work.
- Clip sequence: 1080×1920, project frame rate, speed always 100%, each cut edge rounded once and shared.
- Clip length 15–60 s (inclusive) to edit or export; making a clip is unchanged.
- New drop clip: 8 beats before the drop to 64 beats after (`BEFORE_BEATS = 8`, `AFTER_BEATS = 64`).
- Clip audio: master only; 2-frame rise at the start; fade out default 2.0 s, 0–4 s in 0.5 s steps, curve `rise(u, "equal_power")` from `export/fades.py`.
- Follow: dead zone 0.4 of the window width, max speed 0.15 picture widths per second, hold after 1.0 s with nobody near, people sampled 4 per second at 640 px wide, Position keys every 0.5 s plus each start/stop.
- Framing `x` is the window centre across the source picture, 0–1, default 0.5; mode `"fixed" | "follow"`, default `"fixed"`.
- Every hand change to a cut locks it (framing included).
- Voice: plain words, verbs on buttons, "Try again", no raw engine errors on screen (plain line + Details). One amber per screen: the primary export button. Handles text-coloured; playhead amber.
- Never commit on `main`; branch `claude/clips-step-design`.

## Review Focus

1. **A clip edit or framing change leaking into the full set** (or the reverse): expect the set's `edit/edit.json` and its export byte-identical before and after any clip op. Test in Task 5.
2. **Window outside the picture while zooming or following** (Motion zoom on an edge-framed cut, a Follow path near the frame edge): expect the window clamped at every key. Tests in Task 7 and Task 8.
3. **Two clip sequences in one file sharing a media id** (same camera file in two clips, different files numbered alike per sequence): expect each `<file id>` to point at one path for the whole document. Test in Task 1.
4. **Undo across a length change**: shortening a clip then undoing must bring back the span and the dropped cuts (locked ones included). Test in Task 5 (engine restore sets the span) and Task 11 (UI).
5. **Stale or out-of-range clips in "Export all"**: expect them skipped with a reason, the rest exported, never a 500 or an empty file. Test in Task 8.

---

### Task 1: Position and document-wide media ids in the export model and writer

**Files:**
- Modify: `engine/src/boothsync/export/timeline.py`, `engine/src/boothsync/export/xmeml.py`
- Test: `engine/tests/test_export_xmeml.py` (extend; it holds the golden-file test)

**Interfaces:**
- Produces:
  - `Keyframe{frame: int, value: float = 0.0, point: tuple[float, float] | None = None}`
  - `Param.name: Literal["scale", "opacity", "level", "position"]`; `Param.point: tuple[float, float] | None = None` (used for `position` instead of `value`). Position is the offset from the frame's centre **in sequence pixels** `(dx, dy)`; the writer converts to FCP7 `center` units.
  - `write_xmeml(sequences)` renumbers media ids across the document by path: the same path anywhere gets one id; different paths never share one.

- [ ] **Step 1: Write the failing tests**
  - `test_position_param_written_as_center`: a clip item with `Param(name="position", value=0, point=(-120.0, 0.0))` on a 1080×1920 sequence writes one Basic Motion effect holding both `scale` and `center`, `center` = `<horiz>-0.111111</horiz><vert>0</vert>` (assumed units: dx/width, dy/height; Task 2 confirms or changes them, and this test with it).
  - `test_scale_and_position_one_basic_motion`: a clip item with scale and position params has exactly one `<effect>` with `<effectid>basic</effectid>`.
  - `test_position_keys`: keys with `point` write `<keyframe><when>` (source frames, as scale keys) with `<value><horiz>…</horiz><vert>…</vert></value>`.
  - `test_media_ids_unique_across_sequences`: two `ExportSequence`s each with `Media(id="file-1", …)` for different paths, and one path present in both: the output has three distinct `<file id>`s, each clipitem's `<file id>` maps to its own path, and the shared path's `<file>` is written in full once.
  - The full-set golden file still matches (ids unchanged for a single sequence).

- [ ] **Step 2: Run them to verify they fail**
  Run: `cd engine && uv run pytest tests/test_export_xmeml.py -q`
  Expected: the new tests FAIL; existing pass.

- [ ] **Step 3: Implement** the model fields and in `xmeml.py`: one `basic` filter per clip item gathering `scale` and `position`; `center` written from `point` as `(dx / width, dy / height)`; a document-level `{path: id}` map built in `write_xmeml` before writing, each sequence's media ids translated through `{(seq_index, local_id): doc_id}`.

- [ ] **Step 4: Run the tests to verify they pass**
  Run: `cd engine && uv run pytest tests -q -k export` → PASS.

- [ ] **Step 5: Commit** `Export: Position (center) and media ids unique across sequences`

---

### Task 2: Premiere import check and Vision spike (controller runs this, not a subagent)

**Files:**
- Create: `.superpowers/sdd/2026-11-18-boothsync-clips/premiere-findings.md` (findings), scratch XML and spike script in the scratchpad only.
- Modify (only if findings require): `engine/src/boothsync/export/xmeml.py` units, Task 1's test values; spec §8.4.

**Interfaces:**
- Produces: the decided `center` units; `POSITION_MODE = "keys" | "anchor"` (whether keyed Position or a moved anchor point keeps the window still while zooming); measured Vision speed (seconds per minute of proxy) and the `VNDetectHumanRectanglesRequest` call shape that works from the engine's Python.

- [ ] **Step 1: Vision spike.** `uv add pyobjc-framework-Vision pyobjc-framework-Quartz` in `engine/`. In a scratch script (run with `uv run python -I`), decode 60 s of one #012 copy proxy at 4 fps, 640 px wide (ffmpeg pipe, rgb24), run `VNDetectHumanRectanglesRequest` (`upperBodyOnly = True`) per frame via `VNImageRequestHandler` on a `CGImage`. Record: boxes found on frames with the DJ, seconds per minute of footage. If it fails or exceeds 30 s per minute, stop and report to the user before going on.
- [ ] **Step 2: Hand-write a two-sequence XML** with Task 1's writer from #012's real files (copy project): two 1080×1920 sequences; sequence A: two cuts, one at fit 64.3% with Position dx = −300 px constant; sequence B: one cut with Scale 64.3%→72.0% and Position keyed (two keys) so the window centre holds, plus a run of 6 Position keys 0.5 s apart; master on A1/A2 with a 2 s fade-out traced every 0.1 s; one marker.
- [ ] **Step 3: Import into Premiere Pro 2026** in a new scratch project (computer control allowed by the user for this; tell the user in one line when starting). Check: both sequences arrive at 1080×1920; dx = −300 px lands where expected (read Position in Effect Controls); scale+position share one Motion; the zooming cut's window holds (compare a detail's screen position at the cut's first and last frame); the key run plays smoothly; fade and marker present. Try the anchor-point variant only if keyed Position drifts.
- [ ] **Step 4: Record findings** in the findings file and spec §8.4 ("What the Premiere import check found"); fix units in the writer and Task 1's test if needed. Trash the scratch Premiere project.
- [ ] **Step 5: Commit** `Spec and writer: clip import check results`

---

### Task 3: Clip, framing and people data models

**Files:**
- Modify: `engine/src/boothsync/project/models.py`, `engine/src/boothsync/edit/models.py`, `engine/src/boothsync/clips.py`, `engine/src/boothsync/jobs/queue.py`
- Test: `engine/tests/test_store.py` (project load defaults), `engine/tests/test_clips.py`

**Interfaces:**
- Produces:
  - `Framing(BaseModel){mode: Literal["fixed","follow"] = "fixed", x: float = Field(0.5, ge=0, le=1)}` in `project/models.py`
  - `Clip` gains `edit_settings: EditSettings | None = None`, `effect_settings: EffectSettings | None = None` (None until the clip's edit is first made: then copied from the project's), `fade_out_s: float = 2.0` (validator: 0–4, step 0.5), `last_export: LastExport | None = None`
  - `Project.vertical_framing: dict[str, Framing] = {}`; helper `framing_for(project, camera_id) -> Framing` (default when missing)
  - `Shot.framing: Framing | None = None`
  - `clips.BEFORE_BEATS = 8`
  - `Job.kind` literal gains `"people"`
  - `clips.CLIP_MIN_S = 15.0`, `clips.CLIP_MAX_S = 60.0`

- [ ] **Step 1: Failing tests:** an old `project.json` (no new keys) loads with defaults; `Clip(fade_out_s=4.5)` and `0.75` raise; `Framing(x=1.2)` raises; `drop_clip_span` on a 128 BPM grid gives `drop_t − 8 beats … drop_t + 64 beats`; a `Shot` dict without `framing` loads.
- [ ] **Step 2: Run, verify fail.** `cd engine && uv run pytest tests -q -k "models or clips"`
- [ ] **Step 3: Implement** the fields and constants. Update existing clip-span tests deliberately (32 → 8 beats) in the same change; do not delete them.
- [ ] **Step 4: Run all engine tests** → PASS.
- [ ] **Step 5: Commit** `Clips: models for clip edits, framing and the people job`

---

### Task 4: Span-aware edit core: clip storage, generate over a span, copy from the set, clip hash

**Files:**
- Modify: `engine/src/boothsync/edit/store.py`, `engine/src/boothsync/edit/generate.py`
- Create: `engine/src/boothsync/edit/clip_edit.py`
- Test: `engine/tests/test_clip_edit.py`

**Interfaces:**
- Consumes: Task 3 models.
- Produces:
  - `store.clip_edit_path(project_dir, clip_id) -> Path` = `edit/clips/<clip_id>.json`; `save_edit(project_dir, edit, clip_id: str | None = None)`, `read_edit(project_dir, clip_id=None)`, `set_aside(project_dir, clip_id=None)`; `move_clip_edit_aside(project_dir, clip_id)` → `edit/clips/<id>.removed.json`, `bring_back_clip_edit(project_dir, clip_id)`.
  - `generate(..., span: tuple[float, float] | None = None)`: shots contiguous over `span` (default `[0, duration]`); fixed shots outside the span are ignored.
  - `clip_edit.copy_span(set_edit: Edit, start: float, end: float, a: EffectiveAnalysis) -> list[Shot] | None`: the set's shots overlapping `[start, end)`, first and last trimmed to the span; a trimmed end shot shorter than one grid beat is merged into its neighbour; `None` when nothing overlaps.
  - `clip_edit.clip_inputs_hash(a, project, videos, span, settings: EditSettings) -> str`: as `store.inputs_hash` but drops, parts, songs, kicks, unsure and grid beats limited to those overlapping `span` (± 1 beat), recordings limited to those whose placed span overlaps `span`, and the clip's settings.
  - `clip_edit.trim_or_extend(edit, new_start, new_end) -> tuple[list[Shot], list[Shot]]`: (kept shots trimmed to the new span, dropped shots); the caller fills added time.

- [ ] **Step 1: Failing tests:**
  - `test_generate_span_contiguous`: `generate(..., span=(200.0, 242.0))` → first shot starts 200.0, last ends 242.0, contiguous, every cut on a candidate or the span edges.
  - `test_copy_span_trims_and_keeps_locks`: set edit with a locked shot inside → copied with `locked=True`, same camera, Motion override kept; first/last trimmed to 200.0 / 242.0.
  - `test_copy_span_merges_sliver`: a set cut edge 0.1 beat after 200.0 → no shot shorter than one beat.
  - `test_clip_hash_ignores_outside`: moving a drop outside the span (± 1 beat) or changing sync of a recording not overlapping the span leaves the hash equal; moving a drop inside changes it.
  - `test_trim_or_extend`: shortening drops shots beyond the new end (locked included, returned in `dropped`), trims the crossing one.
  - `test_clip_edit_files_separate`: saving a clip edit never touches `edit/edit.json`; move aside / bring back round-trips.
- [ ] **Step 2: Run, verify fail.** `cd engine && uv run pytest tests/test_clip_edit.py -q`
- [ ] **Step 3: Implement.** For `generate(span=…)` the walk's start and end move to the span; the implementer picks the internal approach (placeholders or bounds), keeping the full-set path byte-identical (existing tests guard it).
- [ ] **Step 4: Run all engine tests** → PASS.
- [ ] **Step 5: Commit** `Clips: edit storage, span generation, copy from the set, per-clip hash`

---

### Task 5: EditService on a clip: routes, span ops, framing op

**Files:**
- Modify: `engine/src/boothsync/api/edit_service.py`, `engine/src/boothsync/api/edit.py`
- Create: `engine/src/boothsync/api/clip_edit.py` (router `/api/projects/{project_id}/clips/{clip_id}/edit`)
- Modify: `engine/src/boothsync/app.py` (include router)
- Test: `engine/tests/test_api_clip_edit.py`

**Interfaces:**
- Consumes: Tasks 3–4.
- Produces:
  - `EditService` methods take `clip: str | None = None` (`view`, `generate`, `patch_settings`, `patch_effects`, `patch_shots`, `current`). `Ctx` gains `span: tuple[float, float]`, `clip_id: str | None`; for a clip, `settings`/`fx` are the clip's (copied from the project's on first make), `hash` is `clip_inputs_hash`. Contiguity, restore and lock checks use `span` instead of `[0, duration]`.
  - `GenerateBody` gains `copy: bool = False`: for a clip, make the edit from `copy_span` of the set's current edit; when the set has no edit or it is stale, generate fresh and add note `{code: "fresh_not_copied", text: "Your full set has no cuts here yet, so these cuts are fresh."}`.
  - New shot ops (clip only; 400 `invalid_op` on the set): `SetSpanOp{op:"set_span", start, end}` (snapped to nearest grid beats; refused with reason `"A clip is 15 to 60 seconds."` when the result leaves 15–60 s unless it moves toward the range; trims, then fills added time with `copy_span` where the set edit is current else `generate` with the kept shots fixed; updates `Clip.start/end`; dropped locked cuts → note `{code:"cut_dropped", text:"Cut N was set by hand and is now outside the clip. Undo to keep it."}`), `SetFramingOp{op:"set_framing", t, framing: Framing | None}` (locks the cut).
  - `RestoreOp` on a clip also sets `Clip.start/end` from the restored shots' first start / last end.
  - View for a clip adds `"clip": {id, start, end, seconds, in_range}`.
  - Routes mirror `/edit`: `GET ""`, `POST /generate`, `PATCH /settings`, `PATCH /effects`, `PATCH /shots`. 404 `unknown_clip`.

- [ ] **Step 1: Failing tests:**
  - `test_open_copies_set_cuts` (generate `copy=true` → shots equal the set's trimmed ones).
  - `test_clip_ops_never_touch_set`: snapshot `edit/edit.json` bytes; run generate, settings, effects, shots (split, set_camera, set_motion, set_framing, set_span) on a clip; bytes unchanged. And the reverse: set ops leave the clip file unchanged.
  - `test_set_span_snaps_and_limits` (14 s refused with the reason; 61 s refused; a stored 80 s clip may shorten to 70 s).
  - `test_set_span_shorten_then_restore` (restore brings back span and dropped locked cut).
  - `test_set_framing_locks`.
  - `test_clip_stale_when_inside_changes` (move a drop inside → status `stale`; outside → `ready`).
  - `test_set_span_rejected_on_set`.
- [ ] **Step 2: Run, verify fail.** `cd engine && uv run pytest tests/test_api_clip_edit.py -q`
- [ ] **Step 3: Implement.** Thread `clip` through; keep one lock per project. Copying the clip's settings into `Clip.edit_settings/effect_settings` happens on first make, through `svc.mutate`.
- [ ] **Step 4: Run all engine tests** → PASS.
- [ ] **Step 5: Commit** `Clips: each clip's own edit through the edit service`

---

### Task 6: Clip bank ops and list view for the Clips step

**Files:**
- Modify: `engine/src/boothsync/clips.py`, `engine/src/boothsync/api/clips.py`
- Test: `engine/tests/test_clips.py`, `engine/tests/test_api_clips.py`

**Interfaces:**
- Consumes: Tasks 3–5.
- Produces:
  - Ops: `SetFadeOut{op:"set_fade_out", id, seconds}`; `AddEveryDrop{op:"add_every_drop"}` (adds a drop clip for each visible drop without one; `added` = list of ids). `Remove` moves the clip's edit file aside; `Restore` brings back edit files for restored clips whose aside file exists.
  - `ClipView` gains `seconds: float`, `in_range: bool`, `stale: bool`, `has_edit: bool`, `export_state: Literal["never","current","changed"]`, `fade_out_s: float`.
  - `export_state`: `never` without `last_export`; `current` when `last_export.fingerprint == clip_fingerprint(...)` (Task 8), else `changed`. Until Task 8 lands, the field is computed by a function `export_state_of(clip, fingerprint: str | None)` that Task 8 wires.
- [ ] **Step 1: Failing tests:** `add_every_drop` adds only missing drops and is one op; `set_fade_out` 4.5 → `invalid_op`; remove then restore brings the edit file back; views report `in_range` False at 14.9 s and 60.1 s, True at 15.0 and 60.0.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all engine tests** → PASS.
- [ ] **Step 5: Commit** `Clips: add every drop, fade out, list states`

---

### Task 7: Finding people and the framing path

**Files:**
- Create: `engine/src/boothsync/edit/people.py` (job + storage), `engine/src/boothsync/clips_framing.py` (pure maths), `engine/src/boothsync/api/framing.py` (routes)
- Modify: `engine/src/boothsync/api/services.py` (queue the people job like `video`), `engine/src/boothsync/app.py`
- Test: `engine/tests/test_clips_framing.py`, `engine/tests/test_api_framing.py`, `engine/tests/test_people.py`

**Interfaces:**
- Consumes: Task 2's Vision call shape; Task 3 models.
- Produces:
  - `people.Box{x: float, w: float, h: float, conf: float}` (x = centre 0–1 across the proxy, w/h fractions); `people.PeopleAnalysis{schema_version: Literal[1], rec_id, proxy_mtime_ns: int, rate: float = 4.0, samples: list[list[Box]]}`; `people_path(project_dir, rec_id)` = `analysis/people/<rec_id>.json`; `load_people(project_dir, rec_id, proxy) -> PeopleAnalysis | None` (None when missing or proxy mtime differs); `analyze_people(proxy, rec_id, on_progress) -> PeopleAnalysis` (Vision behind a `detect(frame_rgb) -> list[Box]` seam the tests replace).
  - `clips_framing.fit(src_w, src_h) -> float` = `max(1080/src_w, 1920/src_h)`.
  - `clips_framing.clamp_x(x, src_w, src_h, zoom) -> float`: the window centre clamped so a 1080-wide window stays inside `src_w * fit * zoom`.
  - `clips_framing.offset_px(x, src_w, src_h, zoom) -> float` = `(0.5 − clamp_x(...)) * src_w * fit * zoom` (Position dx; dy = 0).
  - `clips_framing.follow_path(samples: list[list[Box]], rate: float, t0: float, t1: float, start_x: float, src_w, src_h, zooms: Callable[[float], float]) -> list[tuple[float, float]]`: `(time, x)` points, first at `t0`, last at `t1`, one every 0.5 s while moving plus each start/stop of movement. Algorithm: pick the box nearest `start_x` at `t0`; then each sample the box nearest the last (|Δx| + |Δw|); if none within 0.15 for > 1.0 s, hold; move only when the person's centre leaves the middle 0.4 of the window, toward them at ≤ 0.15 of the picture width per second; clamp every point with `clamp_x`.
  - Routes: `PATCH /api/projects/{id}/framing` body `{camera_id: {mode?, x?}}` → `{framing: {camera_id: Framing}, people: {camera_id: "none"|"running"|"done"|"failed"}}`; `GET` same; `POST /api/projects/{id}/framing/{camera_id}/find-people` queues a `people` job per recording of the camera (skips done ones).
- [ ] **Step 1: Failing tests (synthetic samples, no Vision):**
  - `test_fit_values`: 5312×2988 → 0.64257…; 3840×2160 → 0.8888…; 5312×4648 → 0.41308….
  - `test_clamp_x_edges`: x=0 on 5312×2988, zoom 1 → 0.5·1080/(5312·fit) = 0.15822…; zoom 1.12 → smaller.
  - `test_follow_holds_inside_dead_zone`: a person swaying ±0.03 → one point at t0 and one at t1, equal x.
  - `test_follow_max_speed`: a person jumping 0.4 across → x changes ≤ 0.15 per second between points.
  - `test_follow_keeps_same_person`: two people, the slider near the left one → the path follows the left one when the right one moves.
  - `test_follow_holds_when_lost`: samples empty for 3 s → x constant over the gap.
  - `test_follow_clamped`: a person at x=0.02 → every point ≥ `clamp_x(0, …)`.
  - `test_people_stale_on_proxy_change` (mtime differs → None).
  - API: patch framing then GET; find-people queues one job per recording; Vision seam patched.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement.** Decode as in `edit/video.py` (ffmpeg pipe), at 640 px wide, rgb24.
- [ ] **Step 4: Run all engine tests** → PASS.
- [ ] **Step 5: Commit** `Clips: find people and the framing path`

---

### Task 8: The clip sequence and the clips export route

**Files:**
- Create: `engine/src/boothsync/export/clip.py`
- Modify: `engine/src/boothsync/export/full_set.py` (move shared helpers it and `clip.py` both need — `_Builder`, `_Piece`, `_name`, `_merge`, markers' drop naming, the colour comment — to `engine/src/boothsync/export/common.py`; full-set behaviour unchanged), `engine/src/boothsync/api/export.py`, `engine/src/boothsync/clips.py` (wire `export_state`)
- Test: `engine/tests/test_export_clip.py`, `engine/tests/test_api_export_clips.py`

**Interfaces:**
- Consumes: Tasks 1, 4, 5, 7.
- Produces:
  - `clip_sequence(project, clip: Clip, edit: Edit, a: EffectiveAnalysis, people: Callable[[str], PeopleAnalysis | None], channels=None) -> ExportSequence`: name = the clip's view name; 1080×1920; time 0 = `clip.start`; V1 one item per cut (chapter splits as the full set; no stand-ins; `no_footage` → empty + marker "No footage here"); Scale keys `fit × scale_from → fit × scale_to` at the cut's first/last frame; Position: Fixed → `offset_px` at the same two frames (one constant value without Motion); Follow → `follow_path` turned into keys (Position dx per point, Scale sampled at the same frames when Motion is on); A1/A2 the master from `clip.start` to `clip.end`, Level keys: 0 → 1 over the first 2 frames, then the fade out over the last `fade_out_s` traced every 0.1 s with `rise(1−u, "equal_power")`; markers: sections and drops inside (names as the full set), "Colour" at 0.
  - `clip_fingerprint(project, clip, edit, a, people) -> str` = sha256 of `write_xmeml([clip_sequence(...)])`.
  - `POST /api/projects/{id}/export/clips` body `{ids: list[str] | "all"}` → `{path, exported: [id], skipped: [{id, name, reason}], warnings}`; reasons: `"Too short: 0:11"`, `"Too long for a Reel: 1:24"`, `"Re-cut it first: something in it changed"`. A clip with no edit gets one made with `copy=true` first. Writes `exports/<project> · <clip name> <YYYY-MM-DD HHmm>.xml` (one) or `exports/<project> clips <YYYY-MM-DD HHmm>.xml`, exclusive create; sets each exported clip's `last_export`. 409 `nothing_to_export` when every clip is skipped.
- [ ] **Step 1: Failing tests:**
  - `test_clip_sequence_size_and_edges` (1080×1920; shared edges; in-point drift-corrected as `full_set` does: reuse its test fixture).
  - `test_clip_scale_fit` (64.257% for 5312×2988).
  - `test_clip_position_fixed_holds_window` (with Motion: position keys at the same frames as scale keys, dx ∝ zoom; window centre in source constant).
  - `test_clip_position_follow_keys` (synthetic people samples → keys every 0.5 s, all clamped).
  - `test_clip_master_fade` (first key 0 at frame 0, 1.0 at frame 2, last key 0 at the last frame, keys 0.1 s apart in the fade).
  - `test_export_all_skips_and_names` (one stale, one 80 s, two good → two sequences, two skipped with reasons, `last_export` set on the two).
  - `test_export_clips_two_sequences_one_media_table` (same camera in both clips → one `<file>` per path).
  - `test_full_set_export_unchanged` (the full-set golden still matches after the helper move).
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all engine tests** → PASS.
- [ ] **Step 5: Commit** `Clips: the vertical sequence and the clips export`

---

### Task 9: UI data layer: types, client, clip edit hook, framing hook, path twin

**Files:**
- Modify: `ui/src/api/types.ts`, `ui/src/api/client.ts`, `ui/src/lib/useEdit.ts`, `ui/src/lib/useClips.ts`
- Create: `ui/src/lib/useFraming.ts`, `ui/src/lib/framing.ts` (TS twin of `clips_framing.py`)
- Test: `ui/src/lib/framing.test.ts`, `ui/src/lib/useEdit.test.tsx` (extend), `ui/src/lib/useClips.test.tsx` (extend), `ui/src/lib/useFraming.test.tsx`

**Interfaces:**
- Consumes: engine routes of Tasks 5–8.
- Produces:
  - Types: `Framing {mode: "fixed" | "follow"; x: number}`, `Shot.framing?: Framing | null`, `Clip` gains `seconds, in_range, stale, has_edit, export_state, fade_out_s`; `EditView.clip?: {id, start, end, seconds, in_range}`; `ShotOp` gains `{op:"set_span", start, end}` and `{op:"set_framing", t, framing: Framing | null}`; `ClipOp` gains `set_fade_out`, `add_every_drop`; `ClipsExportResult`.
  - `api.clipEdit(id, clipId)` returning the five edit calls (same shapes as `getEdit` … `patchEffects`), `api.exportClips(id, ids | "all")`, `api.getFraming(id)`, `api.patchFraming(id, patch)`, `api.findPeople(id, cameraId)`, `api.peopleSamples(id, recId)` (if Task 7 exposes them; else the path is fetched per cut from the engine — implementer picks, keeping the app and export on one algorithm).
  - `useEdit(projectId: string, clipId: string | null = null): EditHook` — same hook, clip routes when `clipId` is set; `GenerateOptions.copy?: boolean`.
  - `useFraming(projectId): {framing: Record<string, Framing>; people: Record<string, PeopleState>; set(cameraId, patch, label?): Promise<boolean>; findPeople(cameraId): Promise<boolean>; undo/redo/undoAt/redoAt/undoLabel/redoLabel/clearRedo}` (same history shape as `useClips`).
  - `framing.ts`: `fit`, `clampX`, `offsetPx`, `followPath` with the same signatures and constants as Task 7; `framing.test.ts` uses the same numbers as `test_clips_framing.py`.
- [ ] **Step 1: Failing tests** (the framing twin with Task 7's numbers; `useEdit(p, "abc")` calls `/clips/abc/edit`; useClips `addEveryDrop` one undo step; useFraming undo restores the previous mode and x).
- [ ] **Step 2: Run, verify fail.** `cd ui && npx vitest run src/lib`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `cd ui && npx vitest run && npx tsc -b` → PASS.
- [ ] **Step 5: Commit** `Clips UI: data hooks and the framing maths`

---

### Task 10: The Clips list panel and routes

**Files:**
- Modify: `ui/src/components/ClipList.tsx`, `ui/src/screens/TimelineScreen.tsx` (wiring only), `ui/src/lib/timelineStep.ts` and the router (`/p/:id/clips/:clipId`), `ui/src/shell/StepNav.tsx` (Clips ✓)
- Create: `ui/src/components/clips/ClipsListPanel.tsx`, `ui/src/lib/clipsStep.ts` (strip copy, done state, row state text)
- Test: `ui/src/screens/ClipsList.test.tsx`, `ui/src/lib/clipsStep.test.ts`

**Interfaces:**
- Consumes: Task 9 hooks.
- Produces: `clipsStepDone(clips: Clip[]): boolean` (every clip `export_state === "current"`, at least one clip); `clipRowState(c: Clip): {text: string; tone: "ok" | "warn" | "muted"}` with exact texts "Exported", "Changed since export", "Not exported yet", "Needs a fresh cut", "Too short: 0:11", "Too long for a Reel: 1:24"; `clipsStrip(state)` with the spec §5 texts verbatim.
- Behaviour (spec §5.1): rows with name, "0:42 · 24 bars", a vertical thumbnail (proxy frame at the clip's first cut, cropped to its framing window), state; Open, rename, delete, jump, play; "+ Add a clip for every drop"; primary amber "Export all clips (N)" (N = exportable) with the left-out line beneath ("“Song 1 · 0:12–1:36” is left out: it's longer than 60 s.").
- [ ] **Step 1: Failing tests:** each row state; Export all count excludes out-of-range and stale; add-every-drop button; Open navigates to `/p/:id/clips/:clipId`; StepNav shows ✓ on Clips only when done; the existing ClipBank tests still pass (update label assertions deliberately).
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement** (load `ux-engine:ux-intent-discovery` first as the hook asks; follow the canvas mockup `P6Clips`).
- [ ] **Step 4: Run** all UI checks → PASS.
- [ ] **Step 5: Commit** `Clips step: the list`

---

### Task 11: One clip open: timeline, handles, its own cuts and Motion

**Files:**
- Create: `ui/src/components/clips/ClipPanel.tsx`, `ui/src/components/clips/ClipHandles.tsx`, `ui/src/lib/clipHandles.ts`
- Modify: `ui/src/screens/TimelineScreen.tsx` (when a clip is open: `useEdit(project.id, clipId)` feeds the Cuts and Motion rows, the panels and `useEditActions`; history merge gains the clip edit and framing tops), `ui/src/components/CutsPanel.tsx`, `ui/src/components/MotionPanel.tsx`, `ui/src/components/cuts/levels.tsx`, `ui/src/components/motion/levels.tsx` (a `scope: "set" | "clip"` prop: crumb "Whole clip", song and kind levels hidden, "from whole clip" wording), `ui/src/lib/shortcuts.ts`
- Test: `ui/src/screens/ClipOpen.test.tsx`, `ui/src/lib/clipHandles.test.ts`

**Interfaces:**
- Consumes: Task 9; `ExportHandles` as the pattern for handles (draw/hit-test), not shared code unless a clean extraction falls out.
- Produces: `snapToBeat(t, beats: number[]): number`; `moveHandle(edge: "start" | "end", span, beats, dBeats: number, limits = {min: 15, max: 60}): {start, end, stopped: null | "min" | "max"}`; `lengthLabel(seconds, bars)` → "0:42 · 24 bars".
- Behaviour (spec §5.2): on open, `generate({copy: true})` when the clip has no edit; timeline zooms to the clip ± 2 bars, outside greyed; Start/End handles (drag snaps to beats, ⇧ bars; `[`/`]` ±1 beat, ⇧ ±1 bar; stop note "A Reel is 60 s at most" / "A Reel is at least 15 s"); a handle move sends one `set_span` op (one undo step); rows: Music short, "This clip's cuts" tall, "This clip's Motion" short; drop label "Drop at 0:03"; panel: ‹ All clips (Esc), name, "0:42 · 24 bars · drop at 0:03", Length buttons (− bar, − beat, + beat, + bar), Cuts › and Motion › with the ladder; stale clip → "Re-cut this clip" (generate keeping locks) and export disabled with "Re-cut it first: something in it changed"; `fresh_not_copied` and `cut_dropped` notes shown as notices.
- [ ] **Step 1: Failing tests:** handles snap and stop at 15/60; `[`/`]` move by a beat, ⇧ by a bar; set_span undo puts span and cuts back; Cuts panel crumb reads "Whole clip" and has no song/kind level; a clip op does not refetch or change the set's edit view; Esc returns to the list.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement** (mockup `P6ClipOpen`).
- [ ] **Step 4: Run** all UI checks → PASS (old Cuts/Motion panel tests unchanged with `scope="set"` default).
- [ ] **Step 5: Commit** `Clips step: one clip open`

---

### Task 12: The vertical monitor, framing and clip playback

**Files:**
- Create: `ui/src/components/clips/VerticalWindow.tsx`, `ui/src/components/clips/FramingSection.tsx`, `ui/src/lib/clipPlayback.ts`
- Modify: `ui/src/lib/useProgramEffects.ts` (a `frame?: {offsetPx: number; windowPx: number}` per tick: translate + `transform-origin` at the window centre so the window holds while zooming), `ui/src/screens/TimelineScreen.tsx` (wiring), `ui/src/components/VideoGrid.tsx` only if the tile needs a hook for the window overlay
- Test: `ui/src/components/clips/VerticalWindow.test.tsx`, `ui/src/components/clips/FramingSection.test.tsx`, `ui/src/lib/clipPlayback.test.ts`

**Interfaces:**
- Consumes: Task 9 (`framing.ts`, `useFraming`), Task 11.
- Produces: `clipMasterGain(t, clip: {start, end, fade_out_s}): number` (0→1 over 2 frames at the start, `riseCurve(1−u, "equal_power")` over the last `fade_out_s`); `loopTime(t, clip): number | null` (the time to jump to when playback passes `clip.end`: `clip.start`).
- Behaviour (spec §5.2–5.3): the on-air tile shows the full 16:9 picture dimmed with the lit 9:16 window (Fixed: from the cut's or camera's framing; Follow: from `followPath` at the playhead) and Motion applied around the window centre; "9:16 · what Premiere gets" chip; "Show phone buttons" toggle (`F`) draws top 14% / bottom 20% guides; drag left/right on the picture sets the camera's framing at Whole clip/section level and the cut's own (`set_framing`, locks) at cut level, with the note saying which before the drag; Framing section: camera chip "· for every clip", Fixed | Follow the DJ radiogroup, ◀ ▶ (step 0.02) and the strip; Follow without people data → "Find people in GOPRO 2's footage · about 2 min" button (job in the jobs list), clip falls back to Fixed with that note; followed person outlined with a "Following" chip; nobody to follow → "No one to follow here: holding still"; at a cut, "This cut" switch/slider and "↺ Back to GOPRO 1's"; playback loops inside the clip and the master gain follows `clipMasterGain`.
- [ ] **Step 1: Failing tests:** window position from framing x and zoom (same numbers as Task 7's clamp tests); drag at Whole clip calls `useFraming.set`, at a cut sends `set_framing`; Follow without data shows the find-people button and Fixed fallback note; `clipMasterGain` at start, mid, fade midpoint, end; `loopTime` past the end.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement** (mockups `P6ClipFraming`, `P6ClipFollow`).
- [ ] **Step 4: Run** all UI checks → PASS.
- [ ] **Step 5: Commit** `Clips step: vertical monitor, framing and playback`

---

### Task 13: Export from the Clips step, strip, keys, tour

**Files:**
- Modify: `ui/src/components/clips/ClipPanel.tsx`, `ui/src/components/clips/ClipsListPanel.tsx`, `ui/src/lib/clipsStep.ts`, `ui/src/shell/ShortcutSheet.tsx`, `DESIGN.md` (Clips step section: framing, one amber, keys)
- Create: `ui/src/screens/clipsTour.ts`
- Test: `ui/src/screens/ClipsExport.test.tsx`

**Interfaces:**
- Consumes: `api.exportClips`, `useRevealExport` from `ExportPanel.tsx`.
- Behaviour: panel bottom: "Fade out at the end" stepper (0–4 s, 0.5 s; `set_fade_out`, undoable); amber "Export this clip" (disabled with the visible reason when out of range or stale), secondary "Export all clips (N)"; result line "Saved *<file>* · [Show in Finder] · In Premiere: File › Import." plus skipped clips listed in plain words; strip after export "Exported. Open Premiere and choose File › Import." with Show in Finder; engine errors as a plain line + Details; Tour (3–5 marks: handles, framing, export); ShortcutSheet gets the Clips group (`[`/`]`, `F`, `Esc`).
- [ ] **Step 1: Failing tests:** export one → result line and row turns "Exported"; export all with skipped → both listed; disabled reason text; fade stepper bounds and undo; error shows Details.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** all UI checks and all engine tests → PASS.
- [ ] **Step 5: Commit** `Clips step: export, strip, keys and tour`

---

### Task 14: Check by eye and in Premiere (controller)

- [ ] **Step 1:** Copy #012 into a scratch `BOOTHSYNC_HOME`; engine on 8767; UI against it.
- [ ] **Step 2:** Add a clip for every drop; open two; change one's length (shorten, undo), cuts (split, camera) and Motion; frame one camera Fixed and set another to Follow the DJ (run find-people; time it); watch the drop in the vertical monitor; hear the fade out and the loop.
- [ ] **Step 3:** Export one clip, then all; confirm the full-set export file is unchanged from before the clip work (same fingerprint with the same settings).
- [ ] **Step 4:** Import the all-clips XML into Premiere Pro 2026 in a scratch project (say when starting): one 1080×1920 sequence per clip; cuts, framing (Fixed and Follow) and Motion match the app at the drop; sync holds; fade out; nothing offline. Trash the scratch project.
- [ ] **Step 5:** Record results in the ledger; fix anything found through the normal task loop.
