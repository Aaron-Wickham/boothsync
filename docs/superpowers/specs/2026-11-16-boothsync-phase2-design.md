# BoothSync Phase 2 — Music analysis and auto-edit (design)

Date: 2026-11-16 · Status: approved by the user 2026-11-16 (with faster default cut rates)
Builds on: Phase 1 spec (`2026-11-16-boothsync-design.md` §6.4–6.7, §11), Phase 1 UX spec, Phase 1.1 spec, `DESIGN.md`.

## 1. Intent

The DJ cuts his sets "on beat to the song": faster as a build intensifies, a steady cut every 8 beats on the drop, slower in calm stretches — "the cuts are an extension of how the song sounds". There is no fixed formula. Camera choice is "whatever looks best at the time" with variety, constrained by ratios he sets (e.g. Cam 1 60%, Cam 2 20%, Cam 3 20%).

Phase 2 makes the app produce that first-pass edit automatically, shows it as a song map he can refine part by part, and previews it in the app. Premiere export is Phase 3; social-clip rendering is Phase 4.

The user explicitly simplified the scope after hearing the analysis spike results: **focus on (1) cuts always on beat, following each song's real tempo, and (2) reliable drop detection** — don't try to label every section type.

## 2. Goals / non-goals / anti-goals

Goals
- A beat grid for the whole master that follows tempo changes (different songs, pitch glides in blends), with low-confidence stretches flagged, never silently wrong.
- Confident drop detection; everything else (build, calm) derived from kick/bass energy and drop proximity.
- A song map on the Timeline: songs (only where confident, or user-marked), drops, builds, calm, mixes; each part is a handle to refine the edit.
- An auto-edit (camera per shot) that: cuts only on beats; always cuts on a drop's first downbeat; follows the music's energy for cut rate; hits the user's camera ratios; prefers the camera that "looks most alive"; avoids gaps and unusable footage.
- Lock & re-roll (a cut, a part, or everything), per-part overrides (cut rate, ratios), one global "energy" control.
- Preview the edit in the app (program monitor switching cameras, plus the existing camera grid).
- Mark any span as a social clip into a clip bank (saved only; rendered in Phase 4).
- Effects per part (punch-in on drop, beat pulse, flash, pre-drop stutter, slow push-in) previewed in the app.

Non-goals (Phase 2)
- Premiere XML export, rendering, social exports (Phases 3–4).
- Section labels beyond drop/build/calm/mix (intro/chorus/verse naming). User can rename a part freely, but the app won't infer those names.
- Song identification, rekordbox import (later).
- Learning from past .prproj edits (possible Phase 2.x once ground truth exists).

Anti-goals
- **A cut that is off the beat.** Any region where the grid isn't trustworthy is flagged on the map and its cuts snap to the strongest nearby onset with a visible "beat unsure" mark — never a silent off-beat cut.
- A false drop that forces a cut the user didn't want, with no easy way to remove it.
- An edit that ignores the user's ratios without saying why (gaps can force it; the UI explains).

## 3. Evidence from the spike (#012, #013 masters, 2026-11-16)
- beat_this on MPS: ~8–11 s per 32-min master; Demucs htdemucs on MPS: ~2 min; rule analysis ~15–35 s. Total ≈ 2.5 min per set.
- Tempo: #012 ~139→143 BPM in gradual steps; #013 140.0 ± 0.1. One ~30 s tracking lock-up in #012 (28:15–28:46) at ~180 BPM.
- Raw downbeats: only ~76% of bar intervals are 4 beats (errors cluster in breakdowns); a cleanup layer reached 86–89%. Must be tighter for production.
- Song-boundary novelty over-segments (18 per set vs ~8 tracks in #012).
- allin1 cannot run on this Mac (natten build failure) — not used.
- Demucs stems mainly separate full drops from bass-only / kick-only returns.

## 4. Approach (chosen: C)
Machine learning for beats (beat_this), stem separation for structure (Demucs), our own EDM rules for drops/energy. Alternatives (full ML stack with allin1; classic DSP only) were rejected: allin1 doesn't run here and is trained on pop structure; classic beat tracking drifts in DJ blends.

## 5. Design

### 5.1 Analysis pipeline (engine, background job "analyze", runs after master is set; ~3 min)
1. **Beats/downbeats** — beat_this (MPS). Store raw beats + downbeats.
2. **Grid repair** — build a continuous beat grid with tempo-continuity constraints:
   - Local tempo from inter-beat intervals; flag regions where tempo jumps implausibly (> 6% between adjacent 8-beat windows) or snaps to a ratio of the surrounding tempo (e.g. ×1.25, ×1.5, ×2, ×0.5) → re-track that region with tempo constrained to the neighbours (e.g. onset-autocorrelation + dynamic programming within ±4% of the neighbouring tempo), or interpolate beats if the region is short.
   - Bar phase: enforce 4-beat bars between downbeat anchors; choose bar phase per stretch by majority vote of raw downbeats + low-band onset strength on beat 1; breakdowns inherit phase from the surrounding confident stretches.
   - Output: `beats[]` (time, bar index, beat-in-bar 1–4, confidence 0–1) and `tempo_curve`. Regions with confidence < threshold become `grid_unsure` spans.
3. **Stems** — Demucs htdemucs (MPS) → drums, bass, vocals, other (cached in `analysis/stems/`, ~1.3 GB per 30 min; deletable — regenerated on demand).
4. **Per-bar features** — low-band (kick+bass) energy, kick presence (drums stem onset strength in 40–150 Hz), bass presence, high-frequency riser energy (other stem), vocal energy.
5. **Drops** — a drop is the FULL return: a downbeat where kick AND bass are back high after ≥ 4 bars of low/absent kick or bass, sustained ≥ 4 bars; when they return at different bars (kick first, bass up to 8 bars later) the drop is at the later return, and the earlier single-stem return is a separate "possible drop" (kick-only / bass-only). Confidence: high needs both stems with big jumps, a long absence, an arrangement change a DJ low-cut can't make (the "other" stem dropping out, a riser into the drop, or the whole mix near-silent in the breakdown), no tempo glide around it and a confirmed time; else medium/low. Only high confidence becomes a visible drop by default; medium/low are stored as "possible drops" the user can promote with one click. Each drop carries `timed`: its time is confirmed (a confident grid downbeat, or in unsure/contested grid spans a kick-onset chain); an untimed drop can be promoted but the generator holds through it instead of cutting there.
6. **Energy curve** — per-bar 0–1 from low-band + overall loudness, smoothed.
7. **Derived parts** (kinds: calm · build · drop · groove · mix; ruling R14) — base labels from energy: `calm` = stretches of low energy ≥ 8 bars, everything else `groove` (sustained music without a drop; shorter dips are absorbed into it); `mix` = regions where tempo glides or two tracks overlap (tempo-change spans + crossfade novelty), plus user-marked. Only visible or user-promoted drops make parts (possible drops make none): `drop` = from the drop bar while energy stays high, at most 32 bars, stopping at a mix, the next build or sustained low energy (the rest is groove); `build` = the 8–16 bars before such a drop (length from where the low-band dropped out, capped at 16 bars), never starting before the previous drop's first 4 bars end.
8. **Songs** — suggested only at confident boundaries: a tempo change > 1.5 BPM sustained, or a strong timbre/key novelty peak coinciding with a mix region; everything else is one song until the user splits. Songs are numbered; names editable.
9. Store `analysis.json` (versioned) in the project's `analysis/`. User edits (drops added/removed/moved, songs split/merged/renamed, parts renamed) are stored separately in `project.json` as overrides and survive re-analysis.

### 5.2 Song map (UI, Timeline)
A strip above the camera lanes: songs (with BPM), and within them parts: Calm · Groove · Build ▲ · DROP · Groove · Mix ⇄. Beat ticks at deep zoom; `grid_unsure` spans hatched with "Beat unsure". Possible drops shown as faint markers with "+" to promote. Click a part to select it (inspector panel). Drag drop markers (snap to downbeats); split/merge songs; rename parts. (Exact layout via the UX Engine design pass.)

### 5.3 Video analysis (engine, background job per recording, on proxies, ~real-time/20)
Per 0.5 s: usable (not black / not blocked / not blown-out / not extreme shake), motion energy (frame-difference in a centre-weighted region), shake (global motion). Stored per recording in `analysis/video/<rec>.json`. Combined into an "alive" score 0–1 per camera per beat. No face/hand detection in Phase 2 (later).

### 5.4 Cut generator (engine, pure + deterministic: analysis + params + locks + seed → edit)
- **Cut rate** per bar from the part type and energy, in beats per shot:
  - drop: 8 (user's habit), post-drop high energy: 8
  - groove (sustained music without a drop): 8
  - build: accelerating 16 → 8 → 4 → 2 over its length, ending with a cut on the drop's first downbeat
  - calm: 16 (one shot per 4 bars), very low energy: 32
  - mix: 16; no cut within a long blend unless allowed
  - Global "Energy" control scales all rates by ×0.5 … ×2 (snapped to powers of two so cuts stay on bar lines). Per-part overrides replace the computed rate.
- **Cut points** always on grid beats (downbeats preferred when the rate ≥ 4 beats); drops' first downbeat always a cut (only for `timed` drops; an untimed promoted drop is held through like any unsure span). **No cuts inside `grid_unsure`**: the shot holds through it (builder-check decision — snapping to an onset could itself be off-beat).
- **Camera choice** at each cut point: candidates = cameras with usable footage for the whole shot (gaps and no-go excluded); not the same camera as the previous shot; score = ratio deficit (how far each camera is below its target share of screen time so far, balanced globally and within each drop-to-drop stretch — not per song, since songs may be few) × alive score × small random factor (seeded). Ping-pong allowed. Roles only break ties.
- **Ratios vs rhythm (user decision 2026-11-16: option A)**: the cut-rate grid gives *candidate* cut points; when the camera with the largest deficit is the one already on screen, the generator may **hold through** the cut point (skip it) so that camera's shot runs 2× (at most 3×) the rate. A drop's first downbeat is never skipped. This lets 2 cameras reach e.g. 70/30 while every cut still lands on a beat.
- **Gaps**: if only one camera has footage (overheat gaps) it's used and the deficit carries forward. If no camera has footage, the shot extends from whichever camera returns first and the span is flagged "No footage" on the EDIT lane.
- **Locks**: locked cuts/shots stay; regeneration fills around them. Re-roll = new seed for the selected part(s) or all.
- Output: an EDL (`edit.json` in the project): shots `{start, end, camera_id, recording_id, locked, part_id}` plus per-shot effects.

### 5.5 Effects (Phase 2c)
Per part on/off + intensity: punch-in zoom on drop downbeat, beat pulse on kicks in drops, white flash on drop downbeat, pre-drop stutter (short video hold/repeat right before the drop), slow push-in during builds. Stored on shots; previewed in the app via CSS/WebGL transforms on the program monitor. (Premiere keyframes come in Phase 3.)

### 5.6 Preview
Timeline gets an EDIT lane (shots coloured by camera) and a program monitor that plays the edit (switching proxies at shot boundaries, effects applied), with the existing camera grid available as a toggle.

### 5.7 Clip bank (user requirement, 2026-11-16)
- Every drop marker on the song map has **"Add as clip"** (one click). Default span: from 8 bars before the drop to 16 bars after it, snapped to downbeats; the clip is named "{Song} · Drop {n}". Any selected span or part can also be added.
- Clips are saved as `{id, start, end, name, song_id, source: "drop"|"span", drop_id?}` in `project.json` and listed in a Clips list beside the Timeline (rename, delete, jump to). Adding is fast and non-committal; nothing is tuned here.
- **A separate Clips workflow** (its own step/screen, after Timeline) is where each clip is dialled in: length (beat-snapped trim handles), its own cuts and effects independent of the long-form edit, and output formats. That workflow is designed and built with the social exports in **Phase 4**; Phase 2 only creates the bank so clips can be collected while reviewing the edit.

### 5.8 Parameters & presets
Project-level: Energy, camera ratios (default equal), per-part overrides, effects toggles. Saving named presets is in scope only as "save current settings as default for new projects" (full preset library later).

## 6. Sub-projects (each with its own plan, built in order)
- **2a Analysis + song map**: analyze job (beats, grid repair, stems, drops, energy, parts, songs), overrides, song-map UI with editing, beat-unsure display.
- **2b Generator + preview**: video analysis, cut generator, EDL, ratios/energy/overrides, lock & re-roll, EDIT lane + program monitor.
- **2c Effects + clip bank** (Add as clip from drops, clip list; the clip dial-in workflow is Phase 4).

## 7. Calls made by Claude (user to check)
- Rates (user: "seems too slow, not set in stone" → faster defaults): calm 16 beats, very calm 32, mix 16, build 16→2, drop 8. These are defaults only; Energy scales them, per-part overrides replace them, and 2b adds a measurement of the user's past .prproj edits (#012: median shot ≈ 6.8 s ≈ 16 beats at 140 BPM) to calibrate.
- Beat grid target: bar phase correct ≥ 98% on #012/#013 (verified against confident drops landing on beat 1); song map gets a "shift bar by one beat" fix for a selected region.
- A visible (auto) drop requires kick AND bass returning; bass-only / kick-only returns are "possible drops" (one click to add). Only high-confidence drops shown by default.
- Preview cuts are frame-accurate by switching visibility between the already-synced camera players (no new playback engine).
- Songs only suggested at confident boundaries.
- No face/hand detection in Phase 2.
- Stems cached on disk (~1.3 GB per 30 min) and deletable.

## 8. Left to the builder
Exact grid-repair algorithm and thresholds (validated on #012/#013), feature definitions, alive-score weights, EDL schema details, UI layout (via the UX Engine pass), test strategy (synthetic click tracks + the two real masters as fixtures-by-path, not committed).
