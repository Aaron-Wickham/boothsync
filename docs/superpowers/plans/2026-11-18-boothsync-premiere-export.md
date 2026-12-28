# BoothSync full-set Premiere export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new Export step writes one FCP7 XML file of the whole set (V1 cuts linked to the original camera files with drift-corrected in-points, Motion as Scale keyframes, master on A1, room sound on A2, markers, intro/outro fades as keyframes), with start and end handles on the timeline and a room-sound camera the user picks.

**Architecture:** A new engine package `boothsync/export/`: a neutral sequence model (`timeline.py`), a pure `xmeml` writer that knows nothing about BoothSync (`xmeml.py`), the fade curves as functions of master time (`fades.py`, shared by keyframes and the preview mix), the full-set builder (`full_set.py`), loudness matching (`loudness.py`), and routes (`api/export.py`). The UI adds a seventh step, `export`, on the one mounted Timeline: an Export panel, start/end handles on the timeline and an "export" side in the one undo history.

**Tech Stack:** FastAPI + pydantic + numpy + pytest via uv (engine); React 19 + TS + Vite, vitest + Testing Library (ui).

**Spec:** `docs/superpowers/specs/2026-11-18-boothsync-premiere-export-design.md` (approved). Parents: `2026-11-16-boothsync-design.md` §6.8/§6.10, `2026-11-17-boothsync-redesign-design.md` (steps, voice, one amber per screen). Mockups: Claude Design canvas row "Export to Premiere: the full set" (`P5Export`, `P5Exported`).

Facts this plan relies on (current code):
- Edit as the UI sees it: `EditService.view(pid)` (`engine/src/boothsync/api/edit_service.py:234`) returns `{status, edit, …}`; its `_ctx(pid)` gives `project`, `a` (EffectiveAnalysis, `a.music_span`, `a.songs`, `a.parts`, `a.drops`), and effects re-placed (`_with_effects`). `Shot{start,end,camera_id,recording_id,flags,effects[ShotEffect{kind:"motion",scale_from,scale_to}]}` (`edit/models.py`).
- Sync model: `to_master(sync, rec_t)`, `to_recording(sync, master_t)` (`sync/service.py:44`); placed statuses `PLACED` and `recording_spans(project)` (`edit/footage.py:19,44`).
- Recording = chapter files played end to end: `Recording.files`, `Recording.media[i].duration_s` (`project/models.py`).
- Audio windows: `clip_samples(path, start, end, sr=48000)` mono, silence outside the file, `MAX_CLIP_S = 30` (`media/audio_clip.py`); `to_wav`; `/api/projects/{id}/audio?source=` resolves a recording's proxy (`api/media.py:47`).
- Mutations: `Services.mutate(pid, fn)` (`api/services.py:166`); routers registered in `app.py:77-86`; `local_guard` covers mutating routes.
- UI steps: `ui/src/lib/steps.ts` (`STEPS`, `STEP_PATHS`), `ui/src/lib/timelineStep.ts` (`TIMELINE_STEPS`, `STEP_NAMES`), `ui/src/lib/stepRows.ts`, `ui/src/App.tsx` (one Timeline element for the step routes), `ui/src/lib/shortcuts.ts` (⌥1–6), `ui/src/screens/TimelineScreen.tsx` (panel per step), `ui/src/lib/history.ts` (sides `map | edit | clips`), `ui/src/lib/audition.ts` (`createAuditionPlayer`, `position()`), `ui/src/api/client.ts`, `ui/src/api/types.ts`.
- Project #012 (copy for checks): two GoPro cameras 5312×2988 29.97 fps, sync offsets −64.7 s / −60.7 s, drift −17.8 / +25.9 ppm; master 0–1896 s; `music_span` [0.403, 1884.33]; 331 cuts.

## Global Constraints
- `cd ui && npx vitest run && npx tsc -b && npm run build`; `cd engine && uv run pytest -q`: all pass at the end of every task touching that side.
- Tests never touch `~/.boothsync`. Originals are never written; the only file written is the XML in `<project dir>/exports/`.
- Fade defaults exactly: lead 15 s before the music, tail 15 s after, whole seconds; picture fade 1.0 s, room fade 1.0 s, crossfade 2.0 s; fade steppers in 0.5 s.
- Lead and tail are counted from `music_span`, not the master file (user confirmed).
- Clip speed is always 100%. Every time is an integer sequence frame; a shared cut edge is rounded once.
- Old projects load: `Project.export_settings` defaults; no other saved field changes.
- Voice: plain words, "cut" not "shot", "Try again", no jargon outside Details. One amber per screen state: on the Export step it is the Export button (plus the playhead and current step, as everywhere). Handles are text-coloured.
- Primitives from `ui/src/ui/` only; keys gate on `topLayerOpen()`; every existing `TIMELINE_SHORTCUTS` key keeps working; ⌥1–7 go to the seven steps.
- Commit after each task; messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus
1. A cut that crosses a GoPro chapter boundary: two back-to-back clip items, the second starting at frame 0 of the next file, no gap, no overlap, total length unchanged. (Task 4)
2. Start before the master file begins (as on #012, S ≈ −14.6 s): A1 starts at a positive sequence frame, A2 and V1 cover frame 0, nothing negative is written anywhere. (Task 4)
3. A room camera whose sound starts later than 15 s before the music, or a camera with no audio: limits clamp the lead, the view says why, a no-audio camera can't be chosen. (Tasks 4, 5)
4. Cuts with `no_footage` / `camera_id None`: V1 left empty there with a "No footage here" marker; neighbours untouched. (Task 4)
5. Export when the edit is missing, blocked or stale, or the master is offline: a plain 409 with a reason, no file written; offline camera originals still export with a warning. (Task 5)

---

### Task 1: Engine — sequence model and the xmeml writer

**Files:**
- Create: `engine/src/boothsync/export/__init__.py`, `engine/src/boothsync/export/timeline.py`, `engine/src/boothsync/export/xmeml.py`
- Test: `engine/tests/test_export_xmeml.py`, golden `engine/tests/data/export/two_cuts.xml`

**Interfaces:**
- Produces (`timeline.py`, pydantic models, all times integer frames at the sequence rate):
  - `Rate{timebase: int, ntsc: bool}`; `rate_of(fps: Fps) -> Rate` (30000/1001 → (30, True); 25/1 → (25, False); 24000/1001 → (24, True); 60000/1001 → (60, True)).
  - `Media{id: str, path: str, duration: int, width: int | None, height: int | None, audio_channels: int}` (a file; `id` unique per file in the document).
  - `Keyframe{frame: int, value: float, ease: bool = False}`; `Param{name: Literal["scale","opacity","level"], value: float, keys: list[Keyframe] = []}` (`value` used when `keys` empty; scale in %, opacity 0–100, level linear gain, 1.0 = 0 dB).
  - `ClipItem{name: str, media_id: str, start: int, end: int, src_in: int, src_out: int, params: list[Param] = []}` (end exclusive; `src_out - src_in == end - start`).
  - `Marker{frame: int, name: str, comment: str = "", color: str | None = None}`.
  - `ExportSequence{name: str, width: int, height: int, rate: Rate, duration: int, video: list[list[ClipItem]], audio: list[list[ClipItem]], media: list[Media], markers: list[Marker]}`.
- Produces (`xmeml.py`): `write_xmeml(sequences: list[ExportSequence]) -> str` — `<?xml …?><!DOCTYPE xmeml><xmeml version="4">`, one `<sequence>` per item (a `<bin>` when more than one), each media file's full `<file>` element written once per document and referenced by id afterwards, `pathurl` = `file://localhost` + percent-encoded absolute path. Video clip items carry no audio link. Scale as the Basic Motion `scale` parameter, opacity as the Opacity filter, level as the Audio Levels filter (`effectid audiolevels`, parameter `level`); a keyframe with `ease=True` written in FCP7's smooth form (`<interpolation><name>FCPCurve</name></interpolation>`). Markers: `<marker><name/><comment/><in/><out>-1</out></marker>`; colour as Premiere's `<color>` element when set.

- [ ] **Step 1: Write the failing tests** in `test_export_xmeml.py`:
  - `test_rate_of_ntsc_and_integer_rates` (the four mappings above).
  - `test_two_cuts_matches_golden`: a hand-built `ExportSequence` (3840×2160, 29.97; two V1 cuts from two media files with constant scale 72.3 and one with scale keys 72.3→80.98 eased; A1 one clip with level keys 0→1 at frames 0 and 30; one marker "Drop 1" at frame 45) → `write_xmeml([seq])` equals `two_cuts.xml` byte for byte.
  - `test_file_written_once`: two clip items on the same media → exactly one `<file id=… >` with children, later ones empty `<file id=…/>`.
  - `test_pathurl_encodes_spaces_and_hash`: `/Volumes/X/BACKDRP.FM Assets/#012/GOPRO 1/GX010021.MP4` → `file://localhost/Volumes/X/BACKDRP.FM%20Assets/%23012/GOPRO%201/GX010021.MP4`.
  - `test_well_formed_and_two_sequences_make_a_bin`: `xml.etree.ElementTree.fromstring` parses; two sequences → both inside one `<bin>`.
- [ ] **Step 2:** `cd engine && uv run pytest -q tests/test_export_xmeml.py` → FAIL (module missing).
- [ ] **Step 3:** Implement the models and writer (stdlib `xml.etree.ElementTree` building, `ET.indent`, deterministic order). Write the golden file from the implementation only after reading it through against the structure above.
- [ ] **Step 4:** Run the file's tests, then `uv run pytest -q` → PASS.
- [ ] **Step 5:** Commit `Export: sequence model and FCP7 XML writer`.

### Task 2: Premiere import check (controller, not a subagent)

The user agreed to computer control of Premiere Pro for this. Say so in one line before starting.

- [ ] Build `scratch/premiere-check.xml` with `write_xmeml` from Task 1: two real #012 files (`~/Documents/BACKDRP.FM Assets/#012/GOPRO 1/GX010021.MP4`, `GOPRO 2/GX010023.MP4`, master `#012 Master.wav`), 3840×2160 29.97, cut A eased Scale 72.3→80.98, cut B linear Scale 80.98→72.3, V1 opacity fade 0→100 over the first second (eased, and a second variant with 11 sampled linear keys), A1 master stereo with a level fade, A2 GOPRO 1 sound with a level fade, three markers (one with a comment and colour). Files are only read.
- [ ] In Premiere: new project in the scratchpad folder (never one of the user's), File › Import the XML, open the sequence. Record in the ledger: sequence settings (size, 29.97); scale value; whether eased keys arrive eased (Effect Controls graph) for Scale, Opacity and Volume; whether audio arrives stereo on one track or split L/R; markers' names, comments, colours; any offline media or import warnings.
- [x] Done 2026-11-18, findings in the SDD workspace `premiere-findings.md`: keys in source frames, easing ignored (fades sampled, Motion linear), stereo as dual-mono L/R pairs with pan, no marker colours, clipitems named by file. Decide and write in the ledger: `KEYS = "eased"` (two eased keyframes per fade and per Motion cut) or `KEYS = "sampled"` (fades as linear keys every 0.1 s; Motion stays two keys, linear) — spec §4/§6.5. Fix the writer for anything Premiere read wrongly (stereo layout, marker colour, filter names) as a small follow-up commit with an updated golden.
- [ ] Close Premiere without saving; delete the scratch project.

### Task 3: Engine — fade curves and the fade plan

**Files:**
- Create: `engine/src/boothsync/export/fades.py`
- Modify: `engine/src/boothsync/project/models.py` (add `ExportSettings`, `LastExport`, `Project.export_settings`)
- Test: `engine/tests/test_export_fades.py`

**Interfaces:**
- Produces (`project/models.py`): `LastExport{path: str, at: datetime, fingerprint: str}`; `ExportSettings{lead_s: int = 15 (ge 0, le 600), tail_s: int = 15 (ge 0, le 600), room_camera_id: str | None = None, picture_fade_s: float = 1.0, room_fade_s: float = 1.0, crossfade_s: float = 2.0 (each multiple of 0.5, 0.5–10), last_export: LastExport | None = None}`; `Project.export_settings: ExportSettings = Field(default_factory=ExportSettings)`.
- Produces (`fades.py`):
  - `Curve = Literal["equal_power", "equal_gain"]`; `CROSSFADE_CURVE: Curve = "equal_power"` (the #012 measurement in Task 9 may change it). Premiere ignores keyframe easing (Task 2), so every fade is written as linear keys sampled from the curve.
  - `rise(u: float | np.ndarray, curve: Curve) -> same` (`sin(π/2·u)` or `sin²(π/2·u)`, u clamped to [0,1]); falling is `rise(1-u)`.
  - `FadePlan{start, end, music_start, music_end, picture, room, cross}` (master seconds; frozen dataclass); `fade_plan(settings: ExportSettings, music_span: tuple[float,float], lead_s: int, tail_s: int) -> FadePlan` (lead/tail passed in already clamped by Task 4).
  - `picture_opacity(t, plan) -> 0..1`, `room_gain(t, plan) -> 0..1`, `master_gain(t, plan) -> 0..1`: piecewise per spec §6.3 table (room rises [S,S+r], full to M0, falls [M0,M0+x]; master rises [M0,M0+x], full, falls [M1−x,M1]; room rises [M1−x,M1], full to E−r, falls [E−r,E]; picture rises [S,S+p], falls [E−p,E]); each accepts a float or an array.
  - `fade_keys(fn, t0: float, t1: float, to_frame: Callable[[float], int], scale: float = 1.0) -> list[Keyframe]`: linear keys every 0.1 s from t0 to t1 inclusive (both ends always present, no two keys on the same frame), values `scale × fn(t)`, frames in SEQUENCE frames (the writer converts to source frames).
- [ ] **Step 1: Failing tests:** `test_defaults_and_old_project_loads` (a project.json without `export_settings` loads with lead 15, tail 15, fades 1/1/2); `test_rise_ends_and_monotone` (both curves: 0→0, 1→1, strictly increasing on 11 samples); `test_crossfade_constant_power_and_gain` (equal_power: rise²+fall² == 1 within 1e-9; equal_gain: rise+fall == 1); `test_outro_mirrors_intro` (for a plan with S=−14.6, M0=0.4, M1=1884.33, E=1899.33: `room_gain(S+d) == room_gain(E−d)` and `picture_opacity(S+d) == picture_opacity(E−d)` for d in 0..3 s step 0.25, and `master_gain(M0+d) == master_gain(M1−d)`); `test_room_full_until_music_and_master_silent_before` (room 1.0 at M0−0.01, master 0 at M0); `test_sum_power_through_crossfade` (room²+master² == 1 on [M0, M0+x] for equal_power); `test_fade_keys_sampled` (21 keys for a 2 s fade at 29.97 fps, first value 0, last value `scale`, frames strictly increasing).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `uv run pytest -q` → PASS. **Step 5:** commit `Export: fade curves and settings`.

### Task 4: Engine — the full-set sequence and its limits

**Files:**
- Create: `engine/src/boothsync/export/full_set.py`
- Test: `engine/tests/test_export_full_set.py` (synthetic project/edit/analysis fixtures built in the test; no files read)

**Interfaces:**
- Consumes: Task 1 models, Task 3 `fade_plan`, `picture_opacity`, `room_gain`, `master_gain`, `fade_keys`; `to_recording`, `recording_spans`, `PLACED`.
- Produces:
  - `RoomCamera{camera_id: str, label: str, has_sound: bool, lead_max_s: int, tail_max_s: int}`; `room_cameras(project, music_span) -> list[RoomCamera]` (sound = a placed recording with audio; `lead_max_s = floor(M0 − earliest sound start)`, clipped at 0).
  - `Limits{lead_min: int, lead_max: int, tail_min: int, tail_max: int}`; `limits(project, settings, music_span) -> Limits`: `lead_min = tail_min = ceil(max(picture_fade, room_fade))`; `lead_max = floor(M0 − max(earliest picture start, room camera's earliest sound start))`, `tail_max` likewise at the end; never below the min (then min wins and the view warns).
  - `Effective{lead_s: int, tail_s: int, start: float, end: float, lead_clamped: bool, tail_clamped: bool}`; `effective(settings, lim, music_span) -> Effective` (stored values clamped into [min, max]; stored values never rewritten).
  - `default_room_camera(project, music_span) -> str | None`: the first camera whose sound reaches the default 15 s on both ends, else the first with any sound.
  - `full_set_sequence(project: Project, shots: list[Shot], a: EffectiveAnalysis, settings: ExportSettings, room_gain_db: tuple[float, float] = (0.0, 0.0)) -> ExportSequence`. Name `"<project.name> · full set"`; clip items named by their file name; size = `project.settings` width/height; rate = project fps, else the most common camera fps (spec §6.2 of the main design).
- Behaviour (each its own test):
  - `test_frames_shared_edges`: frame = `round((t − start) × fps)`; each V1 item's `end` equals the next one's `start`; total = `round((end − start) × fps)`.
  - `test_drift_in_point`: in-point = `round(to_recording(sync, cut start) × fps)` frames into the recording; with drift −17.8 ppm and offset −64.68 a cut at master 1500 s lands on the exact expected frame.
  - `test_chapter_split` (Review Focus 1).
  - `test_start_before_master` (Review Focus 2): A1 item start = `round((0 − S) × fps)`, `src_in` 0.
  - `test_first_and_last_cut_extended`: the first cut starts at frame 0 on its camera; when that camera's picture starts after S, an extra first item on the camera with picture covers [S, that start] (and the mirror at the end).
  - `test_no_footage_gap` (Review Focus 4).
  - `test_fit_scale_and_motion_keys`: 5312×2988 in 3840×2160 → scale 72.289…%; a cut with `scale_from 1.0, scale_to 1.12` → two linear keys `[72.29, 80.96]` at its first and last frame (sequence frames); a cut without motion → constant `Param(scale)`, no keys; 8:7 source (2704×2366) fills width (scale = 3840/2704 × 100).
  - `test_fades_on_tracks`: model audio track 0 = master, track 1 = room (the writer turns each stereo track into an L/R pair: A1/A2 master, A3/A4 room). V1 first item has opacity keys rising over [S, S+p], last item falling; the room track has exactly two items, [S, M0+x] and [M1−x, E], from the room camera, level keys = `10^(gain_db/20) × room_gain`; A1 has level keys rising over [M0, M0+x] and falling over [M1−x, M1].
  - `test_markers`: songs ("Song 3" when unnamed), sections by kind label ("Drop 2", "Build", "Calm", "Groove", "Mix"), drops "Drop N" (no colours: Premiere drops them), a "Colour" marker at frame 0 whose comment lists each camera: standard → "no LUT", `gp_log` → "GP-Log: apply GoPro's Log to Rec.709 LUT", `hdr_hlg`/`hdr_pq` → "HDR: tone-map to Rec.709".
  - `test_limits_follow_room_camera` (Review Focus 3) and `test_effective_clamps_but_keeps_stored`.
- [ ] Steps: failing tests → FAIL → implement → `uv run pytest -q` PASS → commit `Export: the full-set sequence`.

### Task 5: Engine — loudness, routes, preview mix

**Files:**
- Create: `engine/src/boothsync/export/loudness.py`, `engine/src/boothsync/api/export.py`
- Modify: `engine/src/boothsync/app.py` (register router), `engine/src/boothsync/api/edit_service.py` only if a public accessor is needed for "the shots and analysis as the view shows them" (add `EditService.current(pid) -> tuple[Edit, Ctx]`, raising the view's blocked/none/stale states as `ApiError(409, …)`)
- Test: `engine/tests/test_export_loudness.py`, `engine/tests/test_api_export.py`

**Interfaces:**
- `room_gain_db(master: Path, room_rec: Recording, sync: SyncResult, t0: float, t1: float) -> float`: RMS of the master over master [t0, t1] vs RMS of the room camera's audio over the same master window (read via `to_recording`, the recording's proxy or its only file, `clip_samples`), returned in dB, clamped to ±24; 0.0 when either is near silent (RMS < 1e-4). Intro window [M0, M0+5], outro [M1−5, M1].
- Routes under `/api/projects/{project_id}/export`:
  - `GET ""` → `{status: "ready"|"blocked", blocked_reason: str|None, settings, effective: Effective, limits: Limits, music: [M0, M1], cameras: [RoomCamera], room_camera_id, last_export, done: bool}`. `room_camera_id` falls back to `default_room_camera`. `done` = `last_export.fingerprint == sha256 of the XML the current settings and edit would write (without the date)`.
  - `PATCH "/settings"` body partial ExportSettings (minus `last_export`) → the GET view. 400 `invalid_body`; a `room_camera_id` with no sound → 400 `no_sound`.
  - `POST "/premiere"` → `{path, warnings: [str]}`; writes `<project dir>/exports/<project name> full set <YYYY-MM-DD HHmm>.xml` (a second within the same minute gets ` (2)`), stores `last_export`. 409 `no_edit` / `edit_stale` / `no_analysis` / `master_offline` with plain `detail`. Warnings: offline camera originals ("GOPRO 2's files are offline: Premiere will ask you to find them."), upscaled sources, a lead or tail clamped.
  - `GET "/preview?which=intro|outro"` → `audio/wav` at 48 kHz mono: room × `room_gain` × matched gain + master × `master_gain`, window [S, M0+x+2] (intro) or [M1−x−2, E] (outro), trimmed to the last/first `MAX_CLIP_S` seconds; plus header `X-Window-Start` (master seconds) so the UI can drive the playhead.
  - `POST "/reveal"` body `{path}` → 204 after `open -R`; 400 unless `path` resolves inside the project's `exports/`.
- [ ] **Step 1: Failing tests:** loudness on synthetic WAVs (room 10 dB quieter → +10.0 ± 0.1; silence → 0.0; clamps at 24); API with the existing test-app fixtures (`conftest.py`): GET on a project without an edit → `blocked`; PATCH clamps nothing but returns effective clamped values; PATCH `room_camera_id` of a no-audio camera → 400 `no_sound`; POST writes a parseable file into a temp project dir, a second POST in the same minute writes `(2)`, `done` flips true then false after a PATCH; POST on a stale edit → 409 `edit_stale`; reveal outside `exports/` → 400; mutating routes refuse a foreign Origin (existing guard test pattern).
- [ ] Steps: FAIL → implement → `uv run pytest -q` PASS → commit `Export: routes, loudness match and preview mix`.

### Task 6: UI — the Export step in the app

**Files:**
- Modify: `ui/src/api/types.ts`, `ui/src/api/client.ts`, `ui/src/lib/steps.ts`, `ui/src/lib/timelineStep.ts`, `ui/src/lib/stepRows.ts`, `ui/src/lib/shortcuts.ts`, `ui/src/App.tsx`, `ui/src/lib/history.ts`, tests beside each
- Create: `ui/src/lib/useExport.ts` (+ `useExport.test.tsx`)

**Interfaces:**
- Types mirroring Task 5's GET view: `ExportView`, `ExportSettings`, `RoomCamera`, `ExportLimits`, `ExportEffective`.
- Client: `api.getExport(pid) -> ExportView`, `api.patchExport(pid, partial) -> ExportView`, `api.exportPremiere(pid) -> {path, warnings}`, `api.revealExport(pid, path) -> void`, `exportPreviewUrl(pid, which: "intro"|"outro") -> string`.
- Steps: `STEPS` gains `{id:"export", label:"Export", path:"export"}` between motion and clips; `TIMELINE_STEPS` gains `"export"` (`STEP_NAMES.export = "Export"`); Export is done when `status.exportDone`; shortcuts ⌥6 "Go to Export", ⌥7 "Go to Clips". `stepRows.export`: sections dim short, music lit tall, cuts dim short, motion dim short, cameras line.
- History: `HistorySide` gains `"export"`; `HistoryTops.exportUndo/exportRedo` optional; tie order undo: edit, clips, export, map; redo: map, export, clips, edit; `freshChange` clears the others' redo (one `clearExportRedo`).
- `useExport(pid)` → `{view, error, patch(partial), undo, redo, tops, exportNow(): Promise<{path, warnings}>}`; `patch` pushes the previous settings as an undo step stamped like the clips hook.
- [ ] Tests first: steps (seven, order, done state, ⌥ keys in the sheet), `stepOfPath("/p/x/export") === "export"`, history tie orders with export, `useExport` undo/redo round trip against a mocked client. Then implement; `npx vitest run && npx tsc -b && npm run build` PASS; commit `Export step: routes, data and undo`.

### Task 7: UI — the Export panel and strip

**Files:**
- Create: `ui/src/components/ExportPanel.tsx`, `ui/src/screens/ExportPanel.test.tsx`
- Modify: `ui/src/screens/TimelineScreen.tsx` (panel and strip for `step === "export"`), `DESIGN.md` (the Export step in the steps list; voice lines for its copy)

**Interfaces:** Consumes `useExport`, `createAuditionPlayer` (Hear it: the room camera's sound for 10 s from `M0 − 10` via the existing `/audio` URL), primitives (Panel, Field, Menu, Button, Notice, Toast, InfoTip, Tour).
- Panel per the spec §5 and the `P5Export` mockup, top to bottom: title "Export to Premiere" + one line; **Start and end** (− / value / + steppers in whole seconds, "before the music" / "after the music", "↺ 15 s" when not 15, a one-line note when clamped: "No camera has picture before this." or "GOPRO 2's sound starts later: the start moved to 9 s before the music."); **Room sound** (camera menu: each item shows "sound from N s before to N s after the music", no-sound cameras disabled with "No sound"; ▶ Hear it); **Check the fades** (▶ Play the intro / ▶ Play the outro, wired in Task 8); **Fade lengths ›** fold (picture, room, crossfade; 0.5 s steps; capped by lead/tail; "↺ Defaults"); amber **Export to Premiere** button (only amber in the panel; "Export again" after); result box "Saved <file> · In Premiere: File › Import, then pick this file. · [Show in Finder]"; warnings as a Notice list. Blocked: EmptyState "Make your cut first" with a link to Cuts.
- Strip: before export "Set where the video starts and ends, pick the room sound, then export." / "The picture fades up from black and the room sound rises, then hands over to your master as the music starts."; after: "Exported. Open Premiere and choose File › Import." with secondary "Show in Finder".
- Tour (3 marks): the handles, Room sound, Export button.
- [ ] Tests first (Testing Library with a mocked client): steppers send PATCH with whole seconds and respect min/max; clamp note text; no-sound camera disabled with its reason; fade steppers capped; Export shows the result box and the Toast, warnings listed; blocked state; exactly one amber primary button (`.btn.primary` count 1). Implement; all UI checks PASS; commit `Export step: the panel`.

### Task 8: UI — handles on the timeline, and hearing the fades

**Files:**
- Create: `ui/src/components/ExportHandles.tsx`, `ui/src/lib/exportFades.ts` (+ tests)
- Modify: `ui/src/components/Timeline.tsx` (render the handles overlay when given), `ui/src/screens/TimelineScreen.tsx`, `ui/src/components/ProgramMonitor.tsx` or `VideoGrid.tsx` (an `opacity` prop for the preview), `ui/src/styles/app.css`

**Interfaces:**
- `exportFades.ts`: `riseCurve(u, curve)`, `pictureOpacity(t, plan)`, `roomGain`, `masterGain` — the same maths as Task 3 (tests use the same numbers as `test_outro_mirrors_intro`); `fadeRamps(plan) -> {picture: [t0,t1][], room: …, master: …}` for drawing.
- `ExportHandles{view: TimeView, start: number, end: number, plan, onChange(edge: "start"|"end", leadOrTailS: number)}`: two text-coloured handles over the full timeline height, greyed area outside them, soft gradient over the fade spans; drag snaps to whole seconds from the music and stays within limits; focusable buttons named "Start: 15 s before the music. Use arrow keys to move." with ←/→ ±1 s and ⇧←/→ ±5 s; one PATCH per drag end (one undo step).
- Play the intro/outro: start the audition player on `exportPreviewUrl`, then on each animation frame set the paused playhead to `X-Window-Start + position()` and the monitor's opacity to `pictureOpacity(playhead)`; Esc or a second click stops. "Show the start" / "Show the end" zoom the view to [S−10, M0+20] / [M1−20, E+10].
- [ ] Tests first: mirror numbers match Task 3; handle keys move by 1/5 s and clamp; drag end sends one PATCH; greyed regions positioned from `start`/`end`; preview drives the playhead from a fake player's `position()`. Implement; all UI checks PASS; commit `Export step: handles and fade preview`.

### Task 9 (controller): curve measurement, final review, check on a copy of #012
- [ ] Copy #012 to a scratch `BOOTHSYNC_HOME`, engine on port 8766. Export, then measure the mixed level (room × gain + master) in 50 ms windows across both crossfades for both curves; keep the one within 1 dB of a straight line (if equal_gain, set `CROSSFADE_CURVE` and commit).
- [ ] Whole-branch review; fix wave.
- [ ] Check by eye in the app (handles, room camera, Hear it, Play the intro/outro, Export, Show in Finder), then import the exported file into Premiere (scratch project): cuts and Motion at three drops match the app, sync at start/middle/end, fades look and sound as specified, markers present, nothing offline.
- [ ] PR against `main`.
