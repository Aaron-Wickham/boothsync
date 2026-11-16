# SetCut — Design (working name)

Date: 2026-11-16
Status: Draft for review (rev 2: personal-use focus)

## 1. Intent and why

A local app, for one user on their own Mac, that does ~90% of the edit of a recorded multi-cam DJ set automatically. The user is a DJ who films sets on GoPro Hero 13 Black at 4K and delivers UHD 3840×2160 to YouTube. Today they sync, cut and reformat everything by hand in Premiere Pro. After this app, Premiere is only for touch-ups: watermark, intro/outro, small fixes. The user does not re-cut camera angles in Premiere.

The app must:
1. Ingest footage per camera (cameras labeled 1–N, many files per camera) plus a master audio track, and sync everything frame-accurately.
2. Analyze the music (beats, bars, phrases, track boundaries, build / pre-drop / drop / post-drop / breakdown) and generate a multi-cam edit whose cuts and effects respect that structure so it feels professionally edited.
3. Expose parameters to steer the edit (camera weighting, effects, pacing, and more).
4. Find the "best" moments (drops matter most) and produce social clips in every standard platform format.
5. Detect each source's settings automatically (resolution, aspect, frame rate, bit depth, color profile) and handle them correctly; output defaults to the user's workflow (UHD 3840×2160).
6. Export the finished cut to Premiere Pro (FCP7 XML) for touch-ups, and also render finished files directly.
7. Apply the user's signature intro/outro fade pattern automatically.

**Scope decision (user, rev 2):** this is a personal tool. No subscription, publishing, hosting, accounts, installers, code signing or Windows support. Every choice optimizes for the best possible result and speed on the user's machine. Dependency licenses are not a constraint (personal use).

## 2. User's real-world setup

- Machine: Apple M5, 24 GB RAM, ~196 GB free internal disk. Footage will usually live on an external drive.
- Cameras: usually 2 GoPros, up to 5 cameras. Mostly fixed mounts; one may be handheld/mobile in the crowd.
- GoPro Hero 13 Black: HEVC (H.265), files split into chapters (`GX01xxxx.MP4`, `GX02xxxx.MP4`, …) for long recordings. Each file has its own camera-mic audio. Shooting settings vary and must be detected from the files (see 6.2).
- Master audio: recorded from the mixer output or the Pioneer XDJ-RX3's USB recording (WAV). Covers the whole set.
- Set length: typically 60 min; range 30–75 min.
- Genre: not stated; assume house/EDM with clear drops, with a robust fallback for drop-less music (e.g. techno).
- Footage volume: up to ~5 cams × 75 min of 4K HEVC ≈ 300–400 GB per project.

## 3. Goals, non-goals, anti-goals

Goals:
- Import → sync → auto-edit → review/tweak → export to Premiere XML and/or render, in one local app.
- Sync accurate to ≤1 frame across the whole set, including clock drift.
- Auto-edit that a DJ would call "cut on the music": cuts land on beats/bars/phrases, and the edit's energy follows the music's energy.
- Fast iteration: change a parameter and see the new edit in seconds (re-generation never requires re-analysis).
- Social clips ranked by quality, exported in each platform's spec.
- Zero manual media setup: the app figures out what each file is.

Non-goals:
- Anything commercial: accounts, billing, licensing, installers, auto-update, Windows/Linux.
- A full general-purpose NLE (no titling system, no color grading beyond normalizing log/HDR to standard, no free-form compositing).
- Re-cutting angles inside Premiere (no multicam source sequence in the export).
- Online track identification (Shazam-style).

Anti-goals (failure even if it "works"):
- Audio and video visibly out of sync anywhere in the set.
- Cuts that ignore the music (mid-phrase whiplash, cutting just before or after a drop's first beat instead of on it, frantic cuts in a breakdown).
- An export Premiere opens badly (missing media, wrong frame rate, effects baked in when they should be editable keyframes).
- Washed-out or wrong colors because a log/HDR source wasn't detected.

## 4. Approaches considered

| Approach | Trade-off | Decision |
|---|---|---|
| **A. Local web app: Python engine + React UI in the browser at localhost** | Direct access to the best audio/video/ML tools (PyTorch on Apple GPU, ffmpeg, OpenCV, Apple Vision); one engine language; simplest to build and change. Runs in a browser tab. | **Chosen (rev 2).** With commercial release off the table, a desktop wrapper adds complexity without improving results or speed — the heavy work runs in Python/ffmpeg either way. |
| C. Tauri desktop shell (Rust) + React + bundled Python | Real installable app, cross-platform; second language and packaging work. | Dropped in rev 2 (was chosen in rev 1 only for a future paid release). |
| B. Native Swift macOS app | Best playback feel; weak analysis ecosystem, far more work. | Rejected. |
| D. Premiere UXP plugin | Locked to Premiere, awkward for analysis and social renders. | Rejected. |

Launching: a single command (and a double-clickable launcher script) starts the engine and opens the UI in the browser. Recommended browser: Chrome or Safari (both hardware-decode HEVC on Apple Silicon).

## 5. Architecture

```
Browser tab: React + TypeScript UI
  Import · Sync review · Editor timeline · Parameters · Clips · Export
        │  HTTP (REST) + WebSocket (job progress, live updates)
Python engine (FastAPI, localhost only)
  job queue (long jobs run in worker processes)
  media probe · proxies · sync · music analysis · video analysis ·
  edit generator · highlight ranking · renderer · XML export
        │
ffmpeg/ffprobe (full Homebrew build: VideoToolbox + x264/x265 + zimg)
PyTorch (MPS / Apple GPU) · Apple Vision via PyObjC · OpenCV
```

- **Project = folder** (can live on the external drive next to the footage): `project.json` (sources, detected media info, settings, edit decisions), `analysis/` (cached results), `proxies/`, `exports/`. Original media is referenced in place, never copied or modified.
- **Analysis is cached and versioned**; the edit generator is a fast, deterministic function of (analysis + parameters + seed + user locks) → edit decision list (EDL). Changing parameters only re-runs the generator.
- **Preview**: plays low-res H.264 proxies (e.g. 960×540, already color-normalized and drift-corrected) in the browser, synced to the master WAV. Effects (zoom, flash, shake) preview live in the browser via CSS/WebGL transforms, matching the final render.
- **Rendering**: ffmpeg filter graphs generated from the EDL; VideoToolbox hardware HEVC/H.264 encode by default, x264/x265 software encode as a "max quality" option.
- **Resource rule**: on 24 GB RAM, run proxy generation first, then video analysis; never decode all 5 4K streams at once outside final render.

## 6. Feature design

### 6.1 Import & project setup
- New project → choose master audio file (WAV/AIFF/FLAC/MP3) and add cameras.
- Each camera: label (default "Cam 1…N", renamable), **role** (Wide, Decks/Hands close-up, DJ face, Crowd, Other), **motion** (Fixed / Mobile — auto-suggested from measured shake, user can override), and its files (drag-drop many, or pick a folder).
- GoPro chapter detection: group by GoPro naming (`GX` + chapter + file number) and chain chapters of the same recording seamlessly. Non-GoPro files are ordered by embedded creation time, then filename.
- Optional: import the XDJ-RX3/rekordbox history from the USB stick (track order + titles) to label track boundaries.
- Proxy generation starts in the background immediately after import.

### 6.2 Automatic media detection (rev 2, user requirement)
For every file, read container/stream metadata (ffprobe) and GoPro's embedded GPMF/udta metadata, and determine:
- Resolution and **aspect** (16:9, 4:3, 8:7, 9:16), frame rate (incl. variable/odd rates), bit depth (8/10-bit), codec.
- **Color profile**: Standard, HDR (HLG/PQ transfer tags), or GP-Log. Log is identified from GoPro metadata where present, otherwise from a flat-histogram/low-saturation heuristic, and is flagged for confirmation.
- Lens mode (where available in metadata), camera model, recording start time.

The import screen shows what was detected per camera, with warnings for mismatches (e.g. one camera at 30 fps, another at 60). Every detected value can be overridden.

Handling rules (automatic):
- **Color**: HDR → tone-map to SDR Rec.709; GP-Log → GoPro's official log-to-Rec.709 LUT. Applied to proxies, analysis frames and app renders. In the Premiere export the clips link to the originals and get a Lumetri/LUT note marker (the user's normal Premiere workflow handles grading).
- **Frame rate**: project frame rate defaults to the most common source rate (ties → the higher rate). Other sources are conformed (frame-rate converted, no speed change).
- **8:7 / 4:3 sources**: for 16:9 output, a centered 16:9 crop by default (crop position adjustable per camera). For vertical/4:5 social clips, the extra height is used, giving more room to reframe.
- **Resolution**: output defaults to 3840×2160; lower-resolution sources are upscaled with a warning.

### 6.3 Sync
- Primary method: cross-correlate each recording's camera audio against the master audio (coarse via onset envelopes on downsampled audio, refined to sample level).
- **Drift correction**: measure offset at many windows along each recording (e.g. every 30–60 s); fit offset-vs-time; store a drift model per recording. Preview, analysis and app renders follow the model exactly.
- Confidence score per recording; low-confidence segments (e.g. a mobile crowd cam with noisy audio) are flagged in a **Sync review** view where the user can nudge offsets and audition (master vs camera audio overlay, plus a visual "clap/flash" check).
- Gaps (camera stopped, battery swap) are allowed: a camera simply has no footage there and can't be cut to in that range.

### 6.4 Music analysis (on the master audio)
Best available tools, used together:
- **Stem separation** (Demucs/HTDemucs on the Apple GPU) into drums, bass, vocals, other. Stems make section detection much more reliable: kick missing ⇒ breakdown/build; bass + kick returning on a downbeat ⇒ drop; rising "other" energy and snare rolls ⇒ build.
- **Beats/downbeats/tempo**: an ensemble of state-of-the-art trackers (e.g. `beat_this`, madmom), reconciled into one beat grid with a tempo curve (tempo changes between tracks are expected).
- **Structure**: a learned structure model (e.g. `allin1`) plus the stem/energy rules above.
- **Track boundaries / transitions**: from changes in key, tempo, timbre and spectral content, helped by the rekordbox history when imported; long blends are marked as transition regions.

Outputs, on one musical timeline:
- Beats, downbeats, bars, phrases (8/16/32-bar groupings aligned to downbeats).
- Sections per track: intro, build, pre-drop, drop, post-drop, breakdown, outro.
- Energy curve (0–1) and per-section intensity; fallback "peaks" for drop-less music.
- Music start/end (for the fade preset).

The user can view and correct sections on the timeline (drag boundaries, relabel). Corrections persist, feed the generator, and are saved as labeled examples for later tuning of the detector to the user's music.

### 6.5 Video analysis (per camera, on proxies)
- Usability: black/blocked/out-of-focus/blown-out/heavily shaky segments marked as low quality.
- Motion energy (crowd jumping, hands moving) and camera shake (also drives the Fixed/Mobile suggestion).
- Person/face/hand detection and position (Apple Vision; GPU-accelerated): drives auto-reframe and "DJ visible" scoring.
- Per-camera "no-go" ranges the user can paint manually.

### 6.6 Auto-edit generator
Inputs: analysis, parameters, user locks, random seed. Output: EDL (camera per segment + effects + transitions).

Rules (defaults; all adjustable):
- Cut points snap to the grid chosen per section: beat / bar / phrase. Major section changes (especially drops) always get a cut **on the downbeat** of the new section.
- Pacing by section: intro/breakdown = long shots (phrase-length), build = accelerating cuts (bars → half bars → beats near the drop), drop = punchy (bar/beat), post-drop = medium.
- Role mapping: drop → Wide or Crowd; build/pre-drop → Decks/Hands, DJ face; breakdown → DJ face, slow Wide; track transitions → Decks/Hands.
- Camera weighting (user ratio) biases selection on top of the role rules.
- Constraints: min/max shot length, no same camera twice in a row, avoid low-quality/no-go/no-footage ranges, mobile cameras get shorter max shot length and no punch-in zooms.
- No hard cut in the middle of a long track blend unless enabled.
- Visual-content awareness: prefer the camera where the DJ's hands are visibly active during builds, and the crowd camera when crowd motion spikes on a drop.
- **Lock & re-roll**: lock any cut/segment; "re-roll" regenerates the rest with a new seed.
- **Style presets**: named bundles of all parameters (e.g. "Peak-time", "Melodic/sunset", "Chill"); user-savable.

### 6.7 Parameters & effects
Pacing: cut grid per section, cuts-per-phrase intensity, min/max shot length, overall "energy" master slider.
Cameras: weight per camera, role, motion type, per-camera enable per section type, crop position.
Effects (each with on/off, intensity, and which sections it applies to):
- Punch-in zoom on drop (scale jump on the downbeat, e.g. 100%→115%).
- Slow push-in during builds (scale ramp).
- Beat-synced zoom pulse on kicks during drops (driven by the drum stem).
- Camera shake on drop impact.
- White flash / strobe on drop downbeats.
- Pre-drop stutter/freeze (brief video hold or repeat right before the drop; audio untouched).
- Letterbox/cinematic bars.
- Transitions: hard cut (default), dip-to-black/white on track changes, short cross-dissolve in breakdowns.
Premiere rule: scale/position/opacity effects export as editable keyframes; effects with no clean Premiere equivalent (shake, stutter, strobe) export as keyframes where possible, otherwise get a marker and are applied only in the app's own renders.

### 6.8 Intro/outro fade preset (user's signature)
- Video fades in from black at the start; fades out to black at the end.
- Audio intro: camera ambient audio (chosen camera's mic) fades in → when the music starts, crossfade from ambient to master audio.
- Audio outro: reverse — master crossfades back to ambient when the music ends → ambient fades out.
- Durations editable (defaults: 1.0 s video fade, 1.0 s ambient fade, 2.0 s ambient↔master crossfade). Applied in app renders and exported as editable keyframes/transitions in the XML.

### 6.9 Best moments & social clips
- Candidate scoring: drops (highest), energy peaks, crowd motion spikes, DJ visibility, visual quality, variety (no near-duplicates), clean musical start/end.
- Clip shape: start in the last bars of the build so the drop lands within the first ~2–3 s ("hook"); end on a phrase boundary; target lengths per platform (e.g. 15/30/60/90 s).
- Each clip has its own edit (may use faster pacing than the long-form) and its own audio fade in/out.
- **Auto-reframe** for vertical/square/4:5: the crop window follows the detected DJ/person (smoothed), per shot; manual override of crop center per shot.
- Optional overlays: track name text, user watermark image, burned-in captions off by default.
- Clip review screen: ranked list with preview, accept/reject, adjust in/out, choose target formats; batch export. Rendered directly by the app (always full effect fidelity).

### 6.10 Formats & export
Platform presets live in an editable data file (specs change):
| Preset | Resolution | Aspect |
|---|---|---|
| YouTube UHD (default long-form) | 3840×2160 | 16:9 |
| YouTube 1080p | 1920×1080 | 16:9 |
| YouTube Shorts | 1080×1920 | 9:16 |
| TikTok | 1080×1920 | 9:16 |
| Instagram Reels | 1080×1920 | 9:16 |
| Instagram feed | 1080×1350 | 4:5 |
| Square | 1080×1080 | 1:1 |
| X / Twitter | 1920×1080 or 1080×1920 | 16:9 / 9:16 |
| Custom | any | any |

Project settings: resolution, frame rate (23.976/24/25/29.97/30/50/59.94/60; default from 6.2), codec/bitrate, audio 48 kHz.

Export targets:
1. **Premiere Pro (touch-up only, rev 2)**: FCP7 XML with one flat sequence matching project settings:
   - V1: the finished cut — one clip item per shot, linked to the original 4K files, each with its own drift-corrected source in-point (no odd speed values).
   - Scale/position/opacity keyframes for effects; transitions as Premiere transitions; fade preset as keyframes.
   - A1: master audio. A2: ambient camera audio for the fade preset.
   - Sequence markers: track boundaries (with titles if known), sections, and notes for effects that couldn't be expressed.
   - Empty V2+ left free for the user's watermark/intro/outro.
2. **Direct render**: finished MP4 of the long-form, matching the in-app preview, and every accepted social clip.
3. **YouTube chapters / tracklist** text from track boundaries.

## 7. Screens
1. Projects home.
2. Import & cameras (files, labels, roles, motion, detected media info + warnings, proxy progress).
3. Sync review (per-recording offset/drift/confidence, waveform overlay, nudge).
4. Editor: player + timeline showing master waveform, section color bands, beat/bar grid, one lane per camera (footage availability, quality), the generated EDIT lane; right panel with parameters/presets; lock/re-roll.
5. Clips: ranked highlight list, per-clip editor with format previews and reframe.
6. Export: Premiere XML, renders, chapters.

## 8. Constraints
- Runs only on the user's Mac (Apple Silicon); fully offline.
- Handle ~400 GB projects on an external drive; never copy or modify originals; keep internal-disk usage small.
- Performance target for a 60-min set with 5 cameras on the M5: proxies + sync + music analysis done in under ~20 min; parameter change → new edit in under 2 s.
- Dependencies may be installed with Homebrew/pip; a setup script installs everything.

## 9. Calls made by Claude (user to check)
- **Architecture**: switched from a desktop wrapper to a local browser app, because a wrapper only helped a future paid release.
- **Drift in the Premiere export**: each shot is its own clip with a drift-corrected in-point; no speed changes.
- **Color**: log/HDR is normalized to standard color in the app's previews and renders; in the Premiere export the clips stay as originals with a marker, so grading stays in the user's hands.
- **8:7 footage**: centered 16:9 crop by default for the long-form; the extra height is used for vertical clips.
- **Direct render priority**: social clips are always rendered by the app. The long-form render matches the in-app preview; Premiere is the main long-form path.
- **Learning from corrections**: section corrections are saved as training data, but no model training in v1.

## 10. Left to the builder
- Exact models and how the ensemble is reconciled; algorithm details for sync, sectioning and highlight scoring.
- API design between UI and engine; UI component library and visual design.
- Internal data schemas (project.json, EDL format).
- Test strategy: the user will supply 2–3 real past sets (all cameras + master WAV, ideally with their finished Premiere edits) as the reference for tuning sync, section detection and cut quality, plus a short trimmed reference project for automated regression tests (sync accuracy, XML imports cleanly into Premiere).

## 11. Delivery phases
1. Engine + UI skeleton; import, media detection, GoPro chapter chaining, proxies, sync with drift correction, sync review, playable synced multi-lane timeline.
2. Music analysis (stems, beats, structure, track boundaries) + section editor; auto-edit generator with parameters, presets, lock/re-roll, effects in preview.
3. Premiere XML export + fade preset + direct long-form render + chapters.
4. Highlight ranking, social clip editor, auto-reframe, multi-format batch export.

## 12. Reference set #012 (first real sample, 2026-11-16)
Location: `~/Documents/BACKDRP.FM Assets/#012/` (26 GB).
- 2 GoPro Hero 13 cameras (`GOPRO 1/GX010021.MP4`, `GOPRO 2/GX010023.MP4`): **5312×2988 (5.3K, 16:9)**, HEVC 8-bit, 29.97 fps, standard Rec.709 color, ~33 min each, one file each (no chapter split), AAC 48 kHz camera audio.
- Camera clocks disagree: creation times are 21:49Z and 00:14Z for the same set, so the clock metadata can't be used for sync. This confirms audio matching as the only reliable method.
- Two audio files: `#012 Master.wav` (48 kHz / 24-bit, 31:36, mastered and trimmed) and `#012 (Source).WAV` (44.1 kHz / 16-bit, 32:32, the raw recording). The user uses `#012 Master.wav` as the master. The app must still accept either and resample.
- Finished long-form `MAIN.mp4`: 3840×2160, H.264, 29.97 fps, 31:47 (≈ master + ~11 s of intro/outro).
- Premiere project `#012 (CRSPY).prproj` (gzipped XML, parseable): ~277 clip items across sequences. The main edit's shots last 0.2–23.7 s, median ~6.8 s; early shots are ~13.5 s (≈ 8 bars at ~140 BPM), consistent with phrase-length cutting. Every clip is scaled to 73% (5.3K fitted to UHD). A YouTube watermark PNG sits on an upper track.
- Social clips (`#012 Clips/`): 5 clips, **1920×1080 16:9**, 30–61 s, H.264.

Implications:
- 5.3K source leaves headroom: a punch-in of up to ~138% over the UHD frame needs no upscaling. Zoom effects should be computed relative to the "fit" scale (73%), not 100%.
- The user's own `.prproj` files are a free source of ground truth: shot lengths, cut times and camera choices. Phase 2 should include a small reader that pulls cut times and camera choices from a `.prproj`, so the generator can be compared with the user's real edits.
