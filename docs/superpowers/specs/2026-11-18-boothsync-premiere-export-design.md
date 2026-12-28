# BoothSync: full-set Premiere export, with the intro/outro fades

Date: 2026-11-18. Status: approved by the user ("Approve, build it", 2026-11-18).

Builds on: `2026-11-16-boothsync-design.md` §6.8 (fade preset) and §6.10 (export target 1), and `2026-11-17-boothsync-redesign-design.md` (steps, Booth look, voice, `DESIGN.md`). Where this doc and §6.10 differ, this doc wins.

## 1. Intent

Today BoothSync can sync, find drops, cut and add Motion, but nothing leaves the app. The user finishes every set in Premiere Pro (logo, intro/outro, colour, small fixes) and does not re-cut angles there. This phase gets the finished cut into Premiere in one step, with the user's signature intro and outro already built in, so Premiere is only for touch-ups.

The user's words:
- "if adding the apps own export is too much, we can just rely on the xml to premiere" — so no rendering in BoothSync this phase.
- "yes build the fades in, let me pick the camera".
- "the beginning and end of the video will have too much length" — so the start and end are theirs to set.
- "The ramp up of the fade should be smooth and the same" — in and out, picture and sound.

Next after this (not this phase): a Clips step where each 15–60 s vertical clip has its own length, cuts and Motion, exported one clip at a time or all at once as one XML with a 9:16 sequence per clip. This export is built so that work reuses it (§6.1).

## 2. Goals, non-goals, anti-goals

**Goals**
- One click writes one Premiere XML file for the whole set; File › Import in Premiere opens a ready sequence.
- The sequence plays exactly what the app shows: same cuts, same cameras, same Motion, in sync to within a frame for the whole set.
- The intro and outro fades are in the file as keyframes the user can move in Premiere.
- The user sets where the video starts and ends on the timeline, and picks the room-sound camera.

**Non-goals**
- Rendering video in BoothSync (§6.10 target 2), YouTube chapters (target 3), social clips.
- Colour grading or baking LUTs. The user grades in Premiere.
- A Premiere multicam sequence, or re-cutting angles in Premiere.
- Writing `.prproj`, FCPXML (Premiere can't import it) or AAF.

**Anti-goals** (failure even if it "works")
- Anything out of sync, anywhere, or a clip with an odd speed (99.98%) to hide drift.
- A file Premiere opens badly: missing media, wrong frame rate, wrong size, a 5.3K clip shown at 100% (cropped).
- A level dip or jump in the sound at either crossfade, or an intro that doesn't mirror the outro.
- Effects baked in where they should be editable keyframes.
- The export silently differing from what the user approved on screen.

## 3. What the user decided (settled; not reopened here)

1. **Format**: FCP7 XML (`xmeml` version 4), imported with File › Import.
2. **One file, one sequence** for the full set, at the project's resolution and frame rate (16:9; UHD 3840×2160 by default).
   - **V1**: the finished cut, one clip item per cut, linked to the **original** camera files, each with its own drift-corrected source in-point. No speed changes.
   - **Motion** as editable Scale keyframes.
   - **A1/A2**: the master audio (each stereo sound lands as a left/right pair of tracks: see §7.4).
   - **Sequence markers**: songs, sections, drops.
   - **V2 and up**: empty, for the user's logo, intro and outro graphics.
   - **Colour**: not baked. Originals are linked; a marker says which LUT each camera needs.
3. **Fades**, built in:
   - The user picks the room-sound camera (its mic). Room sound goes on **A3/A4**, the master on A1/A2 (left/right pairs, §7.4).
   - Start and end are adjustable. Default start: **15 s before the music starts**; default end: **15 s after the music ends** (counted from the music, not the master file: confirmed by the user); both move in whole seconds. If no camera has picture that early or late, they stop at the first or last moment with picture.
   - **Intro**: picture fades up from black while the room sound rises from silence; then the room sound crossfades into the master as the music starts.
   - **Outro**: the room sound rises and crossfades with the end of the master, then sinks to silence exactly as the picture fades to black. Sound and picture finish together.
   - **Shape**: one smooth curve; each fade the exact mirror of its partner; no level dip or jump. Defaults: picture fade 1 s, room fade 1 s, room↔master crossfade 2 s, all editable. All fades land in Premiere as keyframes.
4. The export lives in the redesigned app; where it sits is the builder's call (made in §5, with its cost), with the start and end handles on the timeline.

## 4. Approaches considered

**Where the export lives in the app**
- **A. A new step, "Export", between Motion and Clips (chosen).** It shares the one mounted timeline like Drops, Cuts and Motion, so the start and end handles sit on the real timeline, and the side panel holds the room camera, fades and the Export button. It reads as "the last thing you do to the full set". Cost: seven steps instead of six, and `⌥1–7` shortcuts.
- B. An "Export" button in the app bar opening a dialog. Cheapest, but a dialog can't hold timeline handles, so start and end would become number fields: against the user's "on the timeline".
- C. Inside the Motion step's panel. Mixes two jobs on one panel and hides the export behind a step named for something else.

**How the file is made (engine)**
- **A. Two layers: a neutral timeline description, then an XML writer (chosen).** A pure function turns (project, edit, export settings) into a plain description of a sequence: tracks, clip items with file, source in/out in frames, keyframes, markers. A second pure function writes any list of such sequences as one `xmeml` file. The Clips export later builds one 1080×1920 sequence per clip and hands the list to the same writer. Cost: one extra model layer.
- B. One function writing XML straight from the edit. Less code now; the Clips export would have to copy or untangle it.

**How the fades reach Premiere**
- **A. Keyframes on the clips (chosen, as the user asked)**: Opacity keyframes on V1's first and last cuts, Audio Level keyframes on A1 and A2. Movable in Premiere's Effect Controls.
- B. Premiere transitions (Dip to Black, Constant Power). Smooth by default, but a transition needs clip handles and doesn't give the exact mirrored curves the user asked for.

**How smooth curves survive into Premiere** (builder settles this first, see §7.1)
- **A. Two keyframes per fade, eased**, if Premiere keeps the easing on import from XML. Simplest to adjust.
- **B. A short run of keyframes tracing the curve** (about 10 per second) if Premiere imports them as straight lines. Looks and sounds identical to the app; moving a fade in Premiere means moving a group of keyframes.
- Chosen: A if the import check shows the easing survives, otherwise B. The curve itself is fixed by §6.3 either way.

## 5. The Export step (UI)

**Place**: `/p/:id/export`, after Motion, before Clips. Same mounted Timeline as Drops, Cuts and Motion: playback, playhead, zoom and undo carry across.

**Done (✓)** once an export has been written since the edit last changed. Like every step, it never blocks: before an edit exists the strip says "Make your cut first" and links to Cuts.

**Timeline in this step**
- Lit: Music (tall), Cuts (short), camera lanes collapsed. Songs and sections dimmed.
- Two **handles**, Start and End, on the full height of the timeline. They drag in whole seconds and show their distance from the music: "Start · 15 s before the music". Outside them, the timeline is greyed out. Inside, the first and last few seconds show the fade ramps as a soft gradient so the user can see where picture and sound rise and fall.
- Handles are text-coloured with a grab knob, not amber (one amber per screen: the Export button is the amber thing). The playhead stays amber as everywhere.
- Keyboard: focus a handle, then ←/→ moves it one second, ⇧←/→ five.
- The timeline already reaches before the master's start (cameras usually start earlier), so the default start at "15 s before the music" is visible without new range work.

**Side panel** (top to bottom)
1. **Start and end**: "Starts 15 s before the music · Ends 15 s after". Each with a number stepper in seconds and "↺ Back to 15 s" when changed. A one-line note when a handle stopped early: "No camera has picture before this."
2. **Room sound**: "Room sound from: [GOPRO 1 ▾]". Each camera in the menu has a "Hear it" button (the existing audition player) so the user can compare mics. Each camera says how far before and after the music its sound reaches; a camera with no sound at all is disabled, with the reason. The start and end limits follow the chosen camera (§6.4).
3. **Hear the intro / Hear the outro**: plays the first or last ~20 s with the fades as they'll be in Premiere: picture fading on the monitor, room and master mixed with the exact curves.
4. **Fades ›** (folded): picture fade 1 s, room fade 1 s, crossfade 2 s; steppers in 0.5 s, with "↺ Defaults".
5. **Export to Premiere** (amber, primary). Then: "Saved *SET 012 full set 2026-11-18 2140.xml* · [Show in Finder] · In Premiere: File › Import." Warnings, if any, listed under it in plain words ("GOPRO 2's files are offline: Premiere will ask you to find them").

**Strip**: "Set where the video starts and ends, pick the room sound, then export." After export: "Exported. Open Premiere and choose File › Import." (Secondary: Show in Finder.)

**Mockup**: on the Claude Design canvas (https://claude.ai/artifact/EcgQPcccHC7AfTRRhWv2hz), bottom row "Export to Premiere: the full set": the step ready to export (zoomed to the start, with the Start handle, the fade curves for picture, room sound and master, and the panel) and the step just after exporting.

## 6. The export (engine)

### 6.1 Shape of the code
- `boothsync/export/` (new package):
  - `timeline.py`: the neutral description. `ExportSequence{name, width, height, fps, duration_frames, video_tracks, audio_tracks, markers}`; `ClipItem{file, source_in, source_out, start, end, keyframes, enabled_channels}`; `Keyframes{param, points[(frame, value)]}`; `Marker{frame, name, comment}`. All times in sequence frames (integers).
  - `full_set.py`: `full_set_sequence(project, view_edit, analysis, export_settings) -> ExportSequence`. Pure.
  - `fades.py`: the curves (§6.3) and the keyframes they produce. Pure. Also used to mix the "Hear the intro" preview, so app and Premiere share one curve.
  - `xmeml.py`: `write_xmeml(sequences: list[ExportSequence]) -> str`. Pure; knows nothing about BoothSync.
- The Clips export later adds `clip_sequence(...)` and calls `write_xmeml` with one sequence per clip.

### 6.2 Time, sync and drift
- **What gets exported** is the edit as the app shows it: the same read path the UI uses (effects re-placed against the current song map), never a stale stored copy.
- **Sequence time 0 = the start handle.** A master time `t` is sequence frame `round((t − start) × fps)`. Each cut edge is rounded once and shared by both neighbours, so cuts never gap or overlap.
- **Source in-point per cut**: `to_recording(sync, cut start)` (offset + nudge + drift, the existing model), rounded to the nearest source frame. Drift then builds up only inside one cut: at the worst seen on #012 (26 ppm) that is under 1 ms over a 24 s cut. Clip speed is always 100%.
- **GoPro chapters**: a recording is several files played end to end. A cut that crosses a chapter boundary becomes two clip items, back to back, invisible in playback.
- **Cuts without footage** (`no_footage`): left empty on V1 (black), with a marker "No footage here".
- **Video clip items carry no camera audio.** Only V1 picture is linked; camera sound appears only as the room sound on A3/A4.

### 6.3 The fades
Times below are master times; S and E are the start and end handles; M0 and M1 are the music's start and end (`analysis.music_span`). Durations: picture fade `p` (1 s), room fade `r` (1 s), crossfade `x` (2 s). Tracks as written (§7.4): the master on A1/A2, the room sound on A3/A4, each a left/right pair.

| | Picture (V1 opacity) | Room sound (A3/A4) | Master (A1/A2) |
|---|---|---|---|
| Intro | 0 → 100% over [S, S+p] | silent → full over [S, S+r]; full until M0; full → silent over [M0, M0+x] | silent → full over [M0, M0+x] |
| Outro | 100 → 0% over [E−p, E] | silent → full over [M1−x, M1]; full until E−r; full → silent over [E−r, E] | full → silent over [M1−x, M1] |

- The crossfade **starts at the music's first beat** and **ends at its last**, so the master is never faded down while it carries the music, and the room sound is never faded down before the master has taken over: no dip.
- **One curve**: every fade uses the same shape, rising g(u) and falling g(1 − u), where u runs 0→1 over the fade; the outro's curves are the intro's played backwards, and picture opacity uses the same curve. The starting shape is equal-power, g(u) = sin(π/2 · u), which keeps the level even when the two sounds are unrelated. But the room mic hears the PA, and sync lines it up with the master, so near the music the two are partly the same sound, and equal-power can bump up by as much as 3 dB in the middle. So the builder measures the mixed level across both crossfades on #012 and picks between equal-power and the equal-gain S-curve g(u) = sin²(π/2 · u) (just as smooth, level for identical sounds), whichever stays flatter. The goal: the mixed level stays within 1 dB of a straight line from one side's level to the other's.
- **Room loudness is matched to the master** at each handover: the engine measures both in the 5 s around M0 (and M1) and sets one gain on each room clip item so the room sound arrives at the master's loudness. Without this a GoPro mic can sit 10 dB away from the desk feed and the crossfade jumps. The gain is a plain clip level in Premiere, easy to change there; the preview mix uses the same gain.
- Defaults are the user's (1 s, 1 s, 2 s). Each stays editable in the app and lands as keyframes in Premiere.
- **Room sound clip items**: two on A3/A4, one for the intro [S, M0+x] and one for the outro [M1−x, E], from the chosen camera's own files with drift-corrected in-points. Nothing on A3/A4 between them.
- **Master**: one clip item on A1/A2 from the master's start to its end, at 100%; it simply sits later in the sequence when S is before the master begins (as on #012).
- **Picture before and after the edit**: the edit's first cut is extended back to S and its last cut forward to E, on the same camera. Where that camera has no picture, the camera with picture there takes over, with a cut where the first camera's picture begins.

### 6.4 Start and end limits
- Defaults: S = M0 − 15 s, E = M1 + 15 s. Stored as whole seconds before the music and after it (`lead_s`, `tail_s`), so they survive a re-analysis that moves the music's start slightly.
- S never goes before the first moment any camera has picture, nor before the room camera has sound; E likewise at the end. The panel says when a handle stopped early and why.
- The lead is at least `max(p, r)` (whole seconds, rounded up) and so is the tail, so the picture fade and the room's rise finish before the music and never overlap the crossfade. With 1 s fades the minimum is 1 s.
- The fade steppers are capped the other way: a picture or room fade can't be longer than the lead or tail. So the fades never overlap and the table above always holds.
- **The room camera comes first; the limits follow it.** The limits are: picture from any camera, and sound from the chosen room camera. Changing the room camera can move the limits; a handle beyond the new limit snaps to it, and the panel says so ("GOPRO 2's sound starts later: the start moved to 9 s before the music"). The room-camera menu shows, per camera, how far before and after the music its sound reaches. Only a camera with no sound at all is disabled.

### 6.5 Picture size and Motion
- **Fit scale** per camera = the scale that fits the source in the sequence's frame (5312×2988 into 3840×2160 → 72.3%). 8:7 and 4:3 sources fill the width and are centre-cropped (§6.2 of the main spec). Sources smaller than the sequence get a scale above 100% and a warning.
- **Motion**: each cut's Scale goes from `fit × scale_from` to `fit × scale_to` over the cut (e.g. 72.3% → 80.9% for a 12% zoom), as two keyframes at the cut's first and last frame, eased in and out if Premiere keeps easing on import (§7.1). If it doesn't, Motion stays at two keyframes per cut anyway: the zoom starts and ends at the same sizes as in the app, only its speed through the middle is even instead of easing. Hundreds of cuts with ten keyframes each would make Motion painful to edit, and in Premiere the user can select all keyframes and apply Ease In/Out in one go. A cut with no Motion gets one constant Scale and no keyframes.
- **The stretched first and last cuts** (§6.3) keep their Motion, run over their full stretched length.

### 6.6 Markers and notes
- **Songs**: a marker at each song start, named by the song's name ("Song 3" if unnamed).
- **Sections**: a marker at each section start, by its own label: the user's name for it, else its kind ("Build", "Calm"…).
- **Drops**: a marker at each drop, named as the app names it, "{song} · Drop {k}" (k counts the song's drops), so no two share a name. A section that starts on a drop is that one drop marker. (Marker colours don't survive the import, §7.4.)
- **Colour**: one marker at frame 0 named "Colour", its comment listing each camera and what it needs: "GOPRO 1: standard colour, no LUT" / "GOPRO 2: GP-Log → apply GoPro's Log-to-Rec.709 LUT" / HDR: "HLG: tone-map to Rec.709".
- **No footage**: as in §6.2.

### 6.7 The file
- Written to the project folder's `exports/`, named `<project name> full set <YYYY-MM-DD HHmm>.xml`. Never overwrites an earlier export.
- Sequence name: `<project name> · full set`.
- Media paths as `file://localhost/` URLs to the originals, wherever they are (external drive included). Offline originals are still written, with a warning.
- Frame rate written the way Premiere expects (29.97 = timebase 30, NTSC true; 25 = timebase 25). Audio 48 kHz.

### 6.8 Settings and API
- `Project.export_settings: ExportSettings{lead_s=15, tail_s=15, room_camera_id: str | None, picture_fade_s=1.0, room_fade_s=1.0, crossfade_s=2.0, last_export: {path, at, fingerprint} | None}` (`fingerprint`: the SHA-256 of the written XML; the export is done while a rebuild gives the same file). Old projects load with the defaults. `room_camera_id` defaults to the first camera with sound covering both the start and the end.
- `GET /projects/{id}/export` → one view: `{status, blocked_reason, settings, effective, limits, music, cameras, room_camera_id, last_export, done}` (the limits are the earliest S and latest E allowed; `cameras` says how far each camera's sound reaches).
- `PATCH /projects/{id}/export/settings` → a partial `ExportSettings` (not `last_export`); answers the same view.
- `POST /projects/{id}/export/premiere` → `{path, warnings}`. Synchronous: a few hundred cuts write in well under a second.
- `GET /projects/{id}/export/preview?which=intro|outro` → a WAV of the room and master mixed with the export's curves, for "Hear the intro/outro".
- `POST /projects/{id}/export/reveal` → shows the file in Finder (`open -R`), local-only like every other endpoint.
- Changes to export settings join the Timeline's one undo history.

## 7. How we'll know it works

### 7.1 Premiere import check (first, before the bulk of the work)
Premiere Pro 2026 is installed on the user's Mac. Before building the full exporter, the builder writes a tiny hand-made XML (two cuts from #012's real files, one Motion ramp, the four fades, one marker) and imports it in Premiere, to settle:
- whether eased keyframes survive (decides §4's curve approach);
- how stereo master and stereo camera sound land on tracks (A1 and A2 as stereo tracks, or split L/R);
- that the 72.3% scale, 29.97 timebase and marker comments come through.
The user agreed (2026-11-18) to the builder controlling Premiere on their Mac for this, in a new scratch Premiere project, never one of theirs. The builder says when it starts.

### 7.2 Tests
- Engine: pure tests for frame maths (shared edges, rounding), drift in-points, chapter splits, extension of the first/last cut, limits, every fade curve (mirror and constant-power checks), keyframes, markers, and `write_xmeml` against a small golden file. An XML schema-level check (well-formed, required elements present).
- UI: the Export step's panel, handles (drag and keys), disabled cameras, warnings, done state.
- All existing tests keep passing: `cd ui && npx vitest run && npx tsc -b && npm run build`; `cd engine && uv run pytest -q`.

### 7.3 Check by eye
On a **copy** of #012 (never the original), with the engine on port 8766 and `BOOTHSYNC_HOME` in a scratch folder: set the handles, pick the room camera, hear the intro and outro, export, and import the file into Premiere. Check: cuts and Motion match the app at three drops; sync holds at the start, middle and end; the fades look and sound as specified; markers present; nothing offline.

### 7.4 What the Premiere import check found (2026-11-18)
Done on Premiere Pro 2026 with #012's real files, in a scratch project that was then thrown away.
- Premiere ignores keyframe easing in the file. So fades are written as linear keyframes every 0.1 s, tracing the curve (§4 approach B). Motion is two straight keyframes per cut (§6.5): the zoom starts and ends at the same sizes, its speed is even.
- A stereo file on one track arrives as its left channel only, and tracks marked stereo lose their sound. So each stereo sound comes in as a left/right pair of tracks, panned left and right: **A1/A2 the master, A3/A4 the room sound** (instead of A1 and A2). They play in stereo as expected.
- Marker names and comments arrive; marker colours don't. Drops are told apart by their name, "Drop N".
- Keyframe times count from the clip's source in-point; the writer handles that.

## 8. Constraints
- Personal tool, offline, Apple Silicon Mac. Originals are never copied or changed.
- Stack unchanged: FastAPI + pydantic engine, React 19 + TS UI, plain CSS on the Booth tokens, `DESIGN.md` voice and one amber per screen.
- Tests never touch `~/.boothsync`.

## 9. Calls made in this design (for the user to check)
- **Export is its own step, between Motion and Clips.** Cost: a seventh step.
- **Start and end are measured from the music**, not from the start of the master file (the user confirmed, 2026-11-18). On #012 the music starts 0.4 s into the file.
- **The crossfade starts at the music's first beat** (intro) and **ends at its last beat** (outro), so the room sound stays full right up to the music and the master is never faded while it plays music. Cost: the first 2 s of music are partly room sound.
- **One curve for everything**: equal-power (sine) for sound and the same curve for picture.
- **The edit's first and last cuts are stretched to the start and end**, on the same camera where it has picture.
- **Each export is a new file**, never overwriting. Cost: old files pile up in `exports/`.
- **Room camera defaults to the first camera with sound at both ends**; the user can change it, and the start and end limits follow it.
- **Room sound is matched in loudness to the master** at each handover, as one clip gain the user can change in Premiere.
- **The crossfade curve is picked by measuring #012** (equal-power or the equal-gain S-curve, whichever stays flatter), so there is no dip and no bump.
- **Fades never overlap**: the lead and tail are at least as long as the fades, and the fades at most as long as the lead and tail.
- **Motion is two keyframes per cut** even if Premiere straightens the easing on import. Cost: the zoom's speed through the middle may be even rather than eased; Premiere's Ease In/Out fixes it for all cuts at once.
- **"Hear the intro / outro" is included** so the fades can be judged in BoothSync. Cost: one preview endpoint and a little player work.
- **Cuts without footage export as black with a marker.**

## 10. Left to the builder
- Exact `xmeml` element layout, as long as Premiere 2026 imports it cleanly (§7.1).
- Keyframe count if §4's approach B is needed.
- How handles are drawn and hit-tested, within `DESIGN.md`.
- How the preview mixes picture fade on the monitor with the preview WAV.
- Copy for Tours, InfoTips and warnings, following the voice rules.
