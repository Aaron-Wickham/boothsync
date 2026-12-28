# BoothSync Phase 2a — Music Analysis + Song Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** After the master is set, the app analyses the music (beat grid that follows tempo changes, drops, energy, builds/calm/mix parts, confident song boundaries) and shows it as an editable song map on the Timeline.

**Architecture:** New engine package `boothsync.analysis` (pure functions + one background `analyze` job). Heavy ML runs once per master and is cached; everything downstream is pure and fast. User edits are stored as overrides and merged at read time. UI adds a song-map strip + part inspector to the Timeline.

**Tech Stack:** existing + `torch` (MPS), `beat_this` (git, CPJKU), `demucs` (htdemucs), `librosa` (features). Spike reference (throwaway code, numbers, plots): `docs/superpowers/spikes/2026-11-16-phase2-analysis/`.

**Spec:** `docs/superpowers/specs/2026-11-16-boothsync-phase2-design.md` (§5.1, §5.2, §7). Phase 1/1.1 specs and `DESIGN.md` stay binding.

## Global Constraints
- All Phase 1/1.1 constraints hold (127.0.0.1 + Host/Origin guards, never write to source media, atomic writes, tokens-only UI, recordings keyed by id).
- Analysis artefacts live in the project's `analysis/` folder: `analysis.json` (schema_version 1), `beats_raw.json`, `stems/` (deletable cache). Never in the source folder.
- **Anti-goal:** an off-beat cut. Any grid region below the confidence threshold is an `unsure` span; downstream code never places a cut inside one.
- Grid acceptance on the real masters: bar phase correct ≥ 98% (judged by confident drops landing on beat 1 and by downbeat agreement in confident stretches); the #012 lock-up at 28:15–28:46 must be repaired or marked unsure.
- Auto (visible) drop = kick AND bass return on a downbeat after ≥ 4 bars of low/absent kick or bass, sustained ≥ 4 bars. Bass-only / kick-only → `possible`.
- Songs: suggested only at confident boundaries (sustained tempo change > 1.5 BPM, or strong novelty coinciding with a mix region).
- Total analysis time target on the M5: ≤ 4 min for a 35-min master.
- ML models run on MPS when available, CPU fallback; model weights cached under `~/.boothsync/models` (env `BOOTHSYNC_HOME`), never inside the repo.

## Review Focus
1. A master with a long silent intro/outro or talking → no beats/drops invented there (music start/end detected).
2. Tempo glide during a blend (139→143 over 32 bars) → beats follow continuously, no unsure flag unless tracking fails.
3. Re-analysis after the user edited drops/songs → user edits survive (overrides keyed by time, re-snapped to the new grid).
4. Master replaced → old analysis invalidated (stamp by master path + mtime), song map shows "Analysing…".
5. No GPU / torch missing / model download fails → clear error state with retry, rest of the app keeps working.

---

### Task 1: Dependencies, model cache, health
**Files:** `engine/pyproject.toml` (deps: torch, demucs, librosa, beat_this from git), `scripts/setup.sh`, new `engine/src/boothsync/analysis/__init__.py`, `analysis/models.py`, `api/system.py` (health adds `analysis: {ready: bool, device: "mps"|"cpu", detail}`). Tests: `engine/tests/test_analysis_models.py`.
**Interfaces:** `models_dir() -> Path` (= app_dir()/models); `device() -> str`; `ensure_beat_model()`, `ensure_demucs_model()` (download once into models_dir; idempotent; raise `ModelUnavailable(detail)`).
- [ ] Tests (no network: monkeypatch downloaders; device selection; health shape). Implement; `uv sync`; full suite; commit.

### Task 2: Beats and downbeats (raw)
**Files:** `analysis/beats.py`; tests `test_analysis_beats.py`; conftest helper `make_drum_loop(bpm_curve, bars, sr, kick_on_1=True, breakdown_bars=[...])` that synthesises kick/snare/hat with a tempo curve (also used by later tasks).
**Interfaces:** `track_beats(master_path: Path, on_progress) -> RawBeats(beats: list[float], downbeats: list[float])` using beat_this on MPS/CPU; cache to `analysis/beats_raw.json` keyed by master stamp.
- [ ] Tests: a synthetic 128→132 BPM loop → beats within 20 ms of truth for ≥ 95%, downbeats on the kick-on-1 bars (marked `slow`, skipped unless `BOOTHSYNC_SLOW_TESTS=1`; a fast test mocks the model). Implement; commit.

### Task 3: Grid repair (pure)
**Files:** `analysis/grid.py`; tests `test_analysis_grid.py`.
**Interfaces:** `build_grid(raw: RawBeats, onset_env: np.ndarray, env_rate: int, music_span: tuple[float,float]) -> Grid` where `Grid(beats: list[GridBeat(t, bar, beat_in_bar 1-4, confidence)], tempo: list[(t, bpm)], unsure: list[(start, end)], repaired: list[(start, end)], contested: list[(start, end)])`; `low_onset_envelope(master_path) -> (env, rate)`; `grid_stats(grid, raw) -> dict`. Field contracts (as built; full text in the `analysis/grid.py` module docstring): `bar` 0 before the first downbeat; `confidence` is beat *timing* (≥ 0.5 = safe to cut on the beat); `unsure` covers every beat < 0.5 (± half a beat, clipped to the music span, merged when < 2 bars apart, plus uncovered music > 1 bar at either end) — never cut inside; `repaired` = always empty (kept for schema stability); `contested` = bar phase uncertain, beat timing trusted (≥ 4 consecutive raw downbeats on another beat, or the vote-free stretch at a bar-phase change; disagreeing votes > 16 bars apart never chain; at a phase change the whole vote-free stretch is contested; merged when < 2 bars apart).
- Tempo continuity: windows of 8 beats; flag a region where tempo jumps > 6% vs neighbours or sits near ×1.25/×1.5/×2/×0.5/×0.75 of them; re-track it constrained to ±4% of neighbouring tempo (onset autocorrelation + DP over the onset envelope), else interpolate, else mark unsure. *As built:* gaps are bridged by anchor-interpolated tempo (no DP re-track — it followed ghost hits; `repaired` is always empty); a made-up beat (bridged, discontinuity fill, or a run index without its own raw match) is never moved and is confident only if its nearest significant low-band onset peak sits where real beats' peaks of similar strength sit (≤ 12 ms half-width), no competing peak ≥ 30% as strong lies within ±0.3 beat, and its intervals are within ±3% of the anchor tempo; no peak at all → unsure. A tempo change > 15% between confident stretches leaves the transition unsure.
- Bar phase: 4-beat bars between anchors; phase per stretch by majority vote of raw downbeats weighted by low-band onset strength on beat 1; breakdowns inherit phase from neighbouring confident stretches.
- Confidence per beat from local onset agreement + raw-beat agreement; < 0.5 → part of an unsure span (merge spans < 2 bars apart).
- [ ] Tests (synthetic raw beats): clean constant tempo → identity; glide 139→143 → continuous, no unsure; injected ×1.25 lock-up over 30 s → repaired within 20 ms or marked unsure (never wrong-and-confident); missing beats → filled; downbeat phase flip inside a breakdown → corrected to surrounding phase; beats before music start / after end dropped. Implement; commit.

### Task 4: Stems and per-bar features
**Files:** `analysis/stems.py`, `analysis/features.py`; tests.
**Interfaces:** `separate(master_path, out_dir, on_progress) -> Stems(paths: dict[str, Path])` (htdemucs, MPS, cached by master stamp; deletable); `bar_features(stems, grid) -> list[BarFeatures(bar, start, end, kick, bass, low, riser, vocal, loudness)]` each 0–1 normalised over the set (robust percentiles). Bars come from `grid.beats` downbeats (`bar` ≥ 1; skip bar 0 lead-in beats); carry per-bar flags `unsure` (bar overlaps a `grid.unsure` span) and `contested` (overlaps `grid.contested`) so Task 5 can keep drops off unsure bars and not rate a drop "high" on bar phase alone inside a contested span.
- [ ] Tests: features on synthetic stems (sine bass, kick clicks) — kick/bass presence toggles where expected; normalisation; stems cache reuse (mock separation). Implement; commit.

### Task 5: Drops, energy, parts, songs, music span (pure)
**Files:** `analysis/structure.py`; tests `test_analysis_structure.py`.
**Interfaces:** `music_span(master_audio) -> (start, end)`; `find_drops(features, grid) -> list[Drop(id, t, bar, confidence: "high"|"medium"|"low", kind: "full"|"bass_only"|"kick_only")]`; `energy_curve(features) -> list[(bar, 0..1)]`; `parts(features, grid, drops) -> list[Part(id, kind: "calm"|"build"|"drop"|"mix", start, end, song_id)]`; `songs(grid, features, mix_spans) -> list[Song(id, start, end, bpm)]`. Visible drops = kind "full" with confidence "high"; others are possible drops.
- [ ] Tests: synthetic feature sequences for: classic build→drop; bass-only return; kick-only return; DJ EQ cut/restore during a mix (should not be "full high"); tempo change → song boundary; no drops at all (techno-like) → energy-based parts only. Implement; commit.

### Task 6: Analyze job, storage, overrides, API
**Files:** `analysis/pipeline.py` (`analyze_project(...)`), `analysis/store.py` (`analysis.json` v1, stamp = master path + mtime + analysis version), `project/models.py` (`AnalysisOverrides`: drops_added, drops_removed, drops_moved, drops_promoted, song_splits, song_merges, names, bar_shifts `[{start, end, shift: -1|1}]`), `api/analysis.py`; services: submit `analyze` job after master set/replaced (chained like sync; never blocks a worker); Job kind "analyze" (engine + ui types). Tests: `test_analysis_pipeline.py`, `test_api_analysis.py`.
**Grid in `analysis.json`:** store `beats` (t, bar, beat_in_bar, confidence), `tempo`, `unsure`, `repaired`, `contested` and `grid_stats` as-is (contracts in Task 3). The UI hatches `unsure` ("Beat unsure"); `contested` is shown as "Bar start uncertain" (beats still snap), `repaired` is informational. Cut snapping (Phase 2b+) never lands inside `unsure`; bar-aligned edits prefer bar lines outside `contested`; `bar_shifts` overrides apply on top of the grid's phase (a user shift inside a contested span resolves it).
**Interfaces:** `GET /api/projects/{id}/analysis` → effective analysis (raw ⊕ overrides; overrides re-snapped to the current grid) or `{status: "pending"|"running"|"failed"|"stale", ...}`; `POST /api/projects/{id}/analysis` (re-run); `PATCH /api/projects/{id}/analysis/overrides` (ops: add/remove/move/promote drop, split/merge song, rename song/part, shift bars in range). `DELETE /api/projects/{id}/analysis/stems` (free disk).
- [ ] Tests: job chaining on master set; stale on master replace; overrides survive re-analysis; each override op; heavy steps mocked. Implement; commit.

### Task 7: Song map UX design (controller, UX Engine)
- [ ] Controller runs the UX Engine ux-design flow for the song map strip + part inspector + analysis states on the Timeline (intent: the DJ refines the edit part by part; drops are the anchors; "Add as clip" lands in 2c). Output saved to `docs/superpowers/specs/2026-11-16-boothsync-ui-phase2a-ux.md`; DESIGN.md additions.

### Task 8: Song map UI (display + states)
**Files:** per Task 7 spec; Timeline screen, new components (SongMap, PartInspector), client `getAnalysis`, `reanalyze`, types. Tests.
- Song strip with song BPM, parts (Calm / Build ▲ / DROP / Mix ⇄) on the master time axis, beat ticks at deep zoom, unsure spans hatched "Beat unsure", possible drops as faint "+" markers; selecting a part shows its inspector (times, bars, BPM, energy); analysis states (pending/running with progress/failed with retry/stale/model unavailable).
- [ ] Tests first; implement; vitest/tsc/build; commit. Task review + UX review.

### Task 9: Song map editing
**Files:** song map components; client `patchOverrides`. Tests.
- Engine first (`analysis/effective.py`, tests in the existing effective/API tests): new override ops `restore {overrides}` (replace all overrides with a snapshot, atomic; for undo/redo/reset), `confirm_bars {start, end}` (clears `contested` in the range, no shift), `confirm_drop {t}` (drop counts as timed; flags cleared).
- Drag drop markers (snap to downbeats), add/remove/promote drops, split/merge songs, rename songs/parts, "Shift bar by one beat" for a selected range; optimistic with rollback; keyboard support per the UX spec.
- [ ] Tests first; implement; commit. Task review + UX review.

### Task 10: Real-set verification (controller)
- [ ] Run analysis on #012 and #013 from the app. Record runtimes, BPM ranges, songs, visible drops; check confident drops land on beat 1; #012 28:15–28:46 repaired or unsure; record in README "Verified on".
