# BoothSync: the Clips step (vertical Reels and TikToks around a drop)

Date: 2026-11-18. Status: approved by the user ("Approve, build it", 2026-11-18).

Builds on:
- `2026-11-18-boothsync-premiere-export-design.md` (the export this reuses; §6.1 shape of the code, §7.4 what Premiere import taught us). Where the two differ for clips, this doc wins.
- `2026-11-17-boothsync-redesign-design.md` (steps, the editing ladder, voice, one amber per screen, `DESIGN.md`).
- `2026-11-16-boothsync-design.md` §6.9 (best moments and social clips) and §6.10 (format presets). Where this doc and §6.9 differ, this doc wins.
- The clip bank (Phase 2c): `engine/src/boothsync/clips.py`, `ui/src/lib/useClips.ts`, `ui/src/components/ClipList.tsx`.

## 1. Intent

The user posts short vertical videos of their sets to Instagram Reels and TikTok: 15 to 60 seconds around a drop. Today BoothSync can save such a moment in the clip bank, but a clip is only a time range: it has no picture of its own, and nothing about it leaves the app. The user finishes everything in Premiere Pro.

This phase makes each clip a small edit of its own, shaped for a phone screen, and gets it into Premiere ready to post after touch-ups, the same way the full set already does.

What the user asked for (settled, not reopened here):
- A **Clips step** where each clip is vertical **9:16**, **15–60 s around a drop**.
- Its **length is editable on the beat**.
- It has **its own cuts and its own Motion**, independent of the full set: changing a clip never changes the full set, and changing the full set never changes a clip.
- It exports **one clip at a time, or all clips at once as ONE Premiere XML file with one vertical sequence per clip**.
- A new clip's cuts **start as a copy of the full set's cuts** at that spot, then are its own (Q2, 2026-11-18).
- Framing has **both a slider and an automatic follow-the-DJ option**: "i want the frame slider and also the auto follow options" (Q3, 2026-11-18).

## 2. Goals, non-goals, anti-goals

**Goals**
- Pick a clip, see it vertical, change its start and end on the beat, its cuts and its Motion, and frame each camera for a phone screen: by hand with a slider, or automatically following the DJ.
- One click writes a Premiere XML for one clip, or for every clip, that imports with File › Import into ready 1080×1920 sequences.
- Each sequence plays exactly what the app showed for that clip: same cuts, cameras, framing and Motion, in sync to within a frame.
- Reuse what exists: the clip bank, the edit generator, the Cuts and Motion panels and ladder, the export model and XML writer.

**Non-goals (this phase)**
- Rendering video inside BoothSync (posting-ready MP4s). Premiere stays the finishing tool, as for the full set.
- Square (1:1) or 4:5 feed formats, YouTube Shorts as a separate preset. Every clip is 1080×1920; the sequence works for Shorts as is.
- Text overlays, captions, track names, watermark (the user adds these in Premiere).
- Room sound in clips. A clip carries the master only.
- Automatic clip ranking or suggestions beyond "a clip for every drop".

**Anti-goals** (failure even if it "works")
- A clip edit that changes the full set, or a full-set change that silently rewrites a clip.
- Anything out of sync, or a clip item at an odd speed.
- The DJ cut out of frame because the 9:16 window was left in the middle of a wide shot and the app didn't show it.
- A sequence Premiere opens badly: wrong size, the 5.3K picture shown at 100% (cropped), framing lost, missing media.
- A hand edit (a framing nudge, a camera choice) lost to a re-roll or a length change.
- The export differing from what the user approved on screen.

## 3. Constraints
- Personal tool, offline, Apple Silicon Mac. Originals are never copied or changed.
- Stack unchanged: FastAPI + pydantic engine, React 19 + TS UI, plain CSS on the Booth tokens, `DESIGN.md` voice, one amber per screen.
- Premiere import facts (`premiere-export-design.md` §7.4), which this export must follow:
  - keyframe easing is ignored: only linear keys; curves are traced with keys every 0.1 s;
  - stereo is written as dual-mono left/right track pairs (A1/A2 for the master);
  - marker colours are dropped: markers are told apart by name;
  - keyframe times count from the clip's source in-point (the writer handles it);
  - mixed frame rates work.
- Tests never touch `~/.boothsync`. All suites pass at the end: `cd ui && npx vitest run && npx tsc -b && npm run build`; `cd engine && uv run pytest -q`.
- Real-data checks on a **copy** of #012, never the original.

## 4. Approaches considered

### 4.1 Where a clip is edited
- **A. In the Clips step, on the one shared Timeline (chosen).** Opening a clip zooms the timeline to it, greys out the rest, and swaps the Cuts and Motion rows to show the clip's own edit. The side panel holds the clip's ladder (Whole clip › section › cut), reusing the Cuts and Motion controls. The monitor turns vertical. Playback, playhead, zoom and the one undo history carry over as in every other timeline step. Cost: the Timeline learns to show "an edit" that is either the set's or a clip's.
- B. A separate clip editor screen with its own small timeline. Clearer separation, but duplicates the timeline, transport and panels, and remounts media on every switch (rejected for the same reasons as in the redesign, §4).
- C. Edit clips in place on the full-set Cuts and Motion steps, as overlays. Breaks the user's "independent of the full set" and confuses what an edit belongs to.

### 4.2 What a clip's edit is
- **A. Each clip owns a whole edit of its own over its span (chosen).** Stored like the full set's edit (shots, settings, Motion settings), made by the same generator restricted to the clip's span, then edited with the same ops. Independent by construction. Cost: one edit file per clip; a re-analysis that moves beats makes each clip's edit stale separately (handled like the set's, §6.4).
- B. A clip as overrides on top of the full set's edit (copy on write). Less storage, but every full-set change leaks into clips that haven't overridden that spot: against "independent".

A new clip's cuts start as a copy of the full set's (Q2, §6.2).

### 4.3 Framing for 9:16
A 16:9 picture shown 9:16 keeps a window about a third of its width. Where that window sits decides whether the DJ is in frame.
The user asked for both: a frame slider and automatic follow (Q3). So the choice here is how the two fit together and how people are found.

**How the two fit (chosen: A)**
- **A. Each camera has a framing mode, Fixed or Follow the DJ, and the slider works in both.** In Fixed the slider is where the window sits. In Follow the slider says *who* to follow and where to start: the window follows the person nearest the slider's position. Any cut can switch mode or nudge on its own. Cost: one more control per camera.
- B. Follow everywhere, slider only as a manual override per cut. Less to set, but a booth camera with three people in shot would follow whoever is biggest, not necessarily the DJ.
- C. Fit the whole 16:9 picture with blurred bars above and below. No framing work, but looks like a repost, not a Reel. Rejected.

**How people are found (chosen: A)**
- **A. Apple's Vision framework on the Mac (on-device person detection), through `pyobjc-framework-Vision`.** Built into macOS, runs on the Apple Silicon Neural Engine, no model download, offline. Cost: one new Python dependency, Mac-only (BoothSync already is).
- B. A YOLO or MediaPipe model through PyTorch (already a dependency). Portable, but a model file to download and ship, and slower on the CPU paths.
- C. Motion-energy only (the existing footage check): no new dependency, but it follows the crowd's movement, not a person.

### 4.4 How the file is made
- **A. A `clip_sequence()` builder beside `full_set_sequence()`, sharing its pieces, handed to the same `write_xmeml` (chosen).** This is the shape the export was built for (`premiere-export-design.md` §6.1). The sequence model and writer grow in three ways (§7.2): a 2D Position parameter, Scale and Position written as one Basic Motion effect, and media ids unique across the whole file.
- B. Reuse `full_set_sequence()` with a "vertical" flag. Its fades, room sound, stand-ins and handles don't apply to clips; a flag would tangle two jobs.

## 5. The Clips step (UI)

**Place**: `/p/:id/clips`, the seventh step, after Export (`⌥7`), on the same mounted Timeline as Drops, Cuts, Motion and Export. `/p/:id/clips/:clipId` opens one clip.

**Done (✓)** once every clip in the bank has been exported since it last changed. Like every step, it never blocks: before an edit of the full set exists, clips still work (they have their own edit); before analysis exists, the strip says "Find your drops first" and links to Drops.

**Strip**
- No clips: "Make a clip for each drop, or drag across the timeline and press C."
- Clips, none open: "6 clips. Open one to set its length, cuts and framing, then export."
- One open: "Set the length on the beat, frame each camera, then export."
- After export: "Exported. Open Premiere and choose File › Import." (Secondary: Show in Finder.)

### 5.1 The clip list (no clip open)
- Side panel: today's clip bank list, each row with its name, length ("0:42 · 24 bars"), a vertical thumbnail of its first cut, and its state: "Not exported yet", "Exported", "Changed since export", or "Too long for a Reel: 1:24" / "Too short: 0:11".
- Row actions stay (rename, delete, jump, play), plus **Open**.
- **Add a clip for every drop** (adds a clip for each drop not already in the bank; one undo step).
- Primary (amber): **Export all clips (6)**. Clips outside 15–60 s are left out, and the result says which and why.
- Timeline: every clip shown as a band in the Songs & sections row, as today.

### 5.2 One clip open
**Timeline**
- Zooms to the clip with two bars of context either side; outside the clip is greyed (the Export step's pattern).
- **Start and End handles** on the full height, like the Export step's, but they snap to **beats** (whole bars with ⇧). They show the length: "0:42 · 24 bars". Keyboard: focus a handle, ←/→ one beat, ⇧←/→ one bar.
- Length stays within **15–60 s**: a handle stops at the limit and the panel says so ("A Reel is 60 s at most").
- Rows lit: Music (short), **Cuts** (the clip's own, tall), **Motion** (the clip's own, short). Songs and sections dimmed. Camera lanes collapsed to one line. The full set's cuts are not shown here.
- Drop lines stay brightest. The drop inside the clip is labelled with where it lands: "Drop at 0:03".

**Monitor**: turns **vertical 9:16**, showing exactly the window that will be exported, with Motion. The rest of the camera picture is shown dimmed around it so the user can see what's cut off. Dragging the picture left or right moves the window (§5.3). A thin safe-area guide (top 14%, bottom 20%, where Reels and TikTok put their buttons and caption) can be toggled ("Show phone buttons"), off by default.

**Side panel** (top to bottom)
1. **‹ All clips** and the clip's name (rename in place). "0:42 · 24 bars · drop at 0:03".
2. **Length**: Start and End, each with "1 beat earlier / later" and "1 bar earlier / later" buttons. A note when a handle stops at 15 or 60 s.
3. **Editing: Whole clip › Drop 2 › Cut 5** (the ladder, trimmed for clips: Whole clip, This section, From here to here, This cut). The same Cuts controls as the Cuts step (Energy, camera mix, re-roll; at a cut: length, split, merge, camera, lock) and the same Motion controls as the Motion step (on/off, strength), each saying where its value comes from ("from whole clip", "this cut").
4. **Framing**: for the camera on screen at the playhead, "GOPRO 1 · for every clip", a **Fixed | Follow the DJ** switch, and the slider (◀ ▶ and a small strip of the whole 16:9 picture with the window marked). At a cut: "This cut" with its own switch and slider, and "↺ Back to GOPRO 1's".
5. **Sound**: "Fade out at the end: 2 s" (stepper 0–4 s in 0.5 s). The clip starts at full level.
6. **Export this clip** (amber, primary). Secondary: **Export all clips (6)**. Then the result line as on the Export step: "Saved *SET 012 · Drop 2 2026-11-18 2140.xml* · [Show in Finder] · In Premiere: File › Import."

**One amber per screen**: the primary export button. Handles are text-coloured; the playhead stays amber as everywhere.

### 5.3 Framing, in detail
- Each camera has one vertical framing for the whole project, applying to every clip, so framing a camera once frames it everywhere:
  - a **mode**: **Fixed** or **Follow the DJ** (a two-way switch in the Framing section; default Fixed);
  - a **slider position**: the window's centre across the picture, 0 (left edge) to 1 (right edge), default 0.5.
- **Fixed**: the window stays where the slider puts it.
- **Follow the DJ**: the window follows the person nearest the slider's position, smoothly (§6.6). The slider picks who and where to start; the monitor marks the person being followed with a small outline so the user can see it's the right one. Dragging the picture in Follow mode moves the slider (re-picks the person).
  - Before a camera's footage has been looked through, Follow shows "Find people in GOPRO 2's footage · about 40 s" and runs a job (in the jobs list, like the footage check). The clip falls back to Fixed until it's done, and says so.
  - Where nobody is found for a while (the DJ walked off, the camera was covered), the window holds still and the monitor says "No one to follow here: holding still".
- A cut can carry its own framing (mode and slider), which locks the cut, as every hand edit does. "↺ Back to the camera's" removes it.
- Dragging on the monitor sets the camera's framing when the panel is at Whole clip or a section, and the cut's own when the panel is at a cut. The panel says which before the drag: "Dragging frames GOPRO 1 in every clip."
- The window never leaves the picture: it stops at the edge.
- Motion zooms around the window's centre, in the app and in Premiere: the window stays put while it zooms. When zoomed in, the window can't drift outside the picture either.
- 8:7 and 4:3 sources are framed the same way (their full height fills 1920; only left/right moves).

### 5.4 Keys
- `⌥7` Clips; `⇧C` toggles Clips as today; `C` adds a clip as today.
- With a clip open: `Esc` back to the list (when nothing else is selected); `[` / `]` move the start / end handle one beat (⇧ one bar). (`[` / `]` mean previous / next drop on the Drops step and are unused on Cuts, so nothing clashes.) `F` toggles the phone-buttons guide.
- **Playback in a clip** stays inside the clip and loops from its start, and plays the master with the clip's fade out, using the same curve as the export (the TS twin of `fades.py` the Export step already uses). So what you hear is what Premiere gets.
- Every Cuts and Motion key works on the clip's own edit while a clip is open.

**Mockups**: on the Claude Design canvas (https://claude.ai/artifact/EcgQPcccHC7AfTRRhWv2hz), row "Clips: vertical Reels and TikToks": the clip list, one clip open at the drop, framing a camera by hand, and Follow the DJ.

## 6. The clip's edit (engine)

### 6.1 Stored data
- `Clip` (in `project.json`) gains:
  - `edit_settings: EditSettings` (only `energy`, `ratios` and `part_overrides` are used; kind and song levels don't apply inside a clip),
  - `effect_settings: EffectSettings` (only `motion` and `parts`),
  - `fade_out_s: float = 2.0`,
  - `last_export: LastExport | None`.
  Old projects load with the defaults.
- `Project.vertical_framing: dict[camera_id, Framing]`, `Framing{mode: "fixed" | "follow" = "fixed", x: float = 0.5}`: the per-camera framing.
- `Shot.framing: Framing | None`: a cut's own (None = the camera's).
- Each clip's edit is stored with the same `Edit` model and atomic write as the set's (`edit/edit.json`), at `edit/clips/<clip_id>.json`. Deleting a clip moves its edit file aside (restored by undo), never deletes it.

### 6.2 Making and changing a clip's edit
- A clip's edit is made the first time it's needed (opened, or exported), by the existing generator over the clip's span only, with the clip's settings and its own seed. The generator already keeps fixed shots and walks the free time between them, so the span can be expressed as fixed placeholders outside it, or as a `span` argument (builder's call).
- **A new clip starts as a copy of the full set's cuts over its span** (Q2): the cuts inside the span are copied as they are (camera, length, locks, the cut's own Motion), and the first and last are trimmed to the clip's start and end. The clip's `edit_settings` and `effect_settings` start as copies of the set's whole-set values (energy, mix, Motion), so a re-roll in the clip cuts at the set's pace until the user changes it. From then on the two are separate.
  - If the full set has no edit yet, or its edit is stale, the clip's edit is generated fresh over its span with the set's settings instead, and the panel says so ("Your full set has no cuts yet: these are fresh").
  - Lengthening a clip copies the full set's cuts into the added time when the set's edit is current there, else generates them (locked cuts stay).
- "Re-roll" in a clip always generates fresh cuts over the clip (or a range of it) with the clip's settings.
- All existing shot ops (lock, unlock, set camera, set length, move edge, split, merge, set Motion, restore) and settings patches work on a clip's edit exactly as on the set's. Plus `set_framing` on a cut (mode and/or x; null removes it).
- **Changing the clip's length**: shortening trims the edit (the cut crossing the new edge is shortened; cuts beyond are dropped). Lengthening generates new cuts only in the added time, keeping every existing cut fixed. Locked cuts are never moved; a locked cut beyond a shortened edge is dropped with an undo step, and the panel says so ("Cut 12 was set by hand and is now outside the clip. Undo to keep it.").
- **Limits are checked on edit and on export, not on creation.** Making a clip stays as today everywhere (`C`, "Add as clip" on Drops and Cuts, `add_drop` / `add_span`), so the Drops and Cuts steps don't change. A clip shorter than 15 s or longer than 60 s is a normal state in the list ("Too short: 0:11" / "Too long for a Reel: 1:24"), and can't be exported until its length is fixed. Editing the length (`set_span`, the handles) snaps to **beats** and won't leave 15–60 s, except that a clip already outside the range can move toward it.
- **A new drop clip starts 2 bars (8 beats) before the drop and runs 16 bars after it** (the user's answer to Q1, 2026-11-18: the drop hits around 3 s in, hook first). That is 18 bars: about 34 s at 128 BPM, 25 s at 174, 43 s at 100, inside 15–60 s. It changes `drop_clip_span` (`BEFORE_BEATS` 32 → 8), so "Add as clip" on Drops and Cuts makes the same shape. Clips already in the bank keep their spans.

### 6.3 Motion
- Placed by the existing `place_effects` over the clip's own shots, with the clip's `effect_settings`, so drops still zoom harder than the rest.

### 6.4 When the analysis changes
- Each clip's edit carries its own `inputs_hash`, but **covering only what the clip uses**: the beats, sections and drops inside its span, and the sync and footage of the recordings that have picture there. Fixing a drop in another song, or a camera that isn't in the clip, leaves the clip alone. When the hash no longer matches, the clip is marked "Needs a fresh cut" in the list and the panel offers "Re-cut this clip" (locked cuts kept). Nothing is regenerated silently.
- **Export and a stale clip**: "Export this clip" is disabled with the reason ("Re-cut it first: its drop moved"); "Export all" skips it and says so, as the full-set export refuses a stale edit today.
- Clips stay keyed by master time; a moved drop does not move a clip.

### 6.6 Finding people (Follow the DJ)
- **New job kind `people`**, per recording, on its proxy: decode 4 frames a second at 640 px wide, run Vision's human-rectangles request (upper body), store per sample the boxes found (centre x, width, height, confidence) in `analysis/people/<rec_id>.json`, with the proxy's mtime as the footage check does. Roughly 2 minutes per hour of footage on Apple Silicon (to be measured on #012; §8.1).
- Run on demand when a camera is first set to Follow, never automatically on import (most cameras stay Fixed).
- **The path** for one cut, from the samples in its time span (pure, in `boothsync/clips_framing.py`, mirrored in TS so the app and the export agree):
  1. Pick the person: at the cut's start, the box nearest the slider position; then frame to frame the box nearest the last one (by centre and size), so it keeps the same person.
  2. Smooth: the window only moves when the person leaves the middle 40% of the window (a dead zone), then eases toward them at most 15% of the picture's width per second. No jitter on a DJ swaying in place.
  3. Nobody near for over 1 s: hold. Person back: ease to them.
  4. Clamp so the window never leaves the picture (with Motion's zoom counted).
- Paths are computed when needed (opening, playing, exporting a clip), never stored; they change when the slider or the samples change.
- The full set (16:9) is unaffected.

### 6.5 API
- `GET /projects/{id}/clips` as today, each clip view gaining `seconds`, `in_range`, `export_state` (`never` | `current` | `changed`), `stale`.
- `PATCH /projects/{id}/clips` gains ops: `set_span {id, start, end}` (beat-snapped, 15–60 s, trims or extends the edit, one undo step), `set_fade_out {id, seconds}`, `add_every_drop {}`.
- `GET|POST|PATCH /projects/{id}/clips/{clip_id}/edit[...]`: the same routes as `/edit` (`GET`, `POST /generate`, `PATCH /settings`, `PATCH /effects`, `PATCH /shots`), on the clip's edit. Built by giving `EditService` an edit target (the set, or a clip id), not by copying it.
- `PATCH /projects/{id}/framing {camera_id: x}`.
- `POST /projects/{id}/export/clips {ids: [...] | "all"}` → `{path, exported: [...], skipped: [{id, reason}], warnings}`. Synchronous.
- All clip changes join the Timeline's one undo history.

## 7. The clip export (engine)

### 7.1 One sequence per clip
`clip_sequence(project, clip, clip_edit, analysis) -> ExportSequence`, pure, in `boothsync/export/clip.py`, sharing `full_set.py`'s frame maths, chapter splits, drift-corrected in-points and media table (moved to a shared module where needed, not copied).
- **Size**: 1080×1920, the project's frame rate (as the full set; mixed source rates work).
- **Time 0 = the clip's start.** Frames as in the full set: each cut edge rounded once and shared by both neighbours; in-points from the rounded frame's time; speed always 100%.
- **V1**: the clip's cuts, linked to the original files. No stand-ins, no stretching: the clip is cut exactly at its start and end. A cut without footage stays empty (black) with a "No footage here" marker.
- **Scale** per cut: the fit for 9:16, `max(1080 / w, 1920 / h)` (5312×2988 → 64.3%), times Motion's `scale_from` → `scale_to` as two linear keys per cut (as the full set).
- **Position** per cut, Fixed: from the cut's framing or its camera's, as Premiere's Motion › Position (FCP7 `center`). Premiere scales around the picture's centre, so where Motion zooms, Position gets two linear keys alongside Scale's, keeping the window still (or the anchor point moves to the window's centre, whichever the import check shows Premiere honours). Without Motion it is one constant value. Units are settled by the import check (§8.1).
- **Position** per cut, Follow: the path (§6.6) as linear Position keys every 0.5 s, plus a key at each point where the path starts or stops moving, so it holds still exactly where the app does. Combined with Motion's zoom as above. Movable in Premiere like any keys.
- **A1/A2**: the master as a left/right pair over the clip's span, starting at full level with a 2-frame rise (no click), and the fade out traced as keys every 0.1 s with the export's existing curve (`fades.py`).
- **Markers**: sections and drops inside the clip, named as on the full set; "Colour" at frame 0 with the per-camera LUT note; "No footage here" where needed.
- **Name**: the clip's name, e.g. "Song 3 · Drop 2".

### 7.2 What changes in the shared export code
- `timeline.py`: `Param` gains `position` (and `anchor` if §8.1 picks it), with 2D values for it and its keys.
- `xmeml.py`: Scale and Position (and anchor) on one clip item go in **one** Basic Motion filter, not one each.
- **Media ids unique across the file**: today each `full_set_sequence` numbers its media from `file-1`, and the writer writes each id once per document. Several clip sequences built that way would point the second clip's `file-1` at the first clip's file. Media ids become unique per path for the whole document (one media table shared by every sequence written together). The full-set export keeps its golden file apart from the renumbering.

### 7.3 The file
- One clip: `exports/<project name> · <clip name> <YYYY-MM-DD HHmm>.xml`. All clips: `exports/<project name> clips <YYYY-MM-DD HHmm>.xml`, one sequence per clip in list order. Never overwrites. Each exported clip's `last_export` is set (path, time, fingerprint of its sequence), which drives "Exported" / "Changed since export" and the step's ✓.
- Media paths, frame rate and audio as in `premiere-export-design.md` §6.7.

## 8. How we'll know it works

### 8.1 Premiere import check (first, before the bulk of the work)
(Also checks that Scale and Position in one Basic Motion filter both arrive, whether keyed Position or a moved anchor point keeps the window still while zooming, and that a run of Position keys plays as smoothly as in the app. Before the import check, a short spike settles that Vision runs from the engine's Python (`pyobjc-framework-Vision`) on #012's proxies, and how fast.)
As for the full set, the builder hand-writes a tiny XML from #012's real files: two 1080×1920 sequences in one file, each with two cuts, one with a Position offset and a Scale ramp, a master fade out, and a marker. Imported into Premiere Pro 2026 in a **scratch project** (the user has allowed computer control of Premiere for this; the builder says when it starts), to settle:
- that several sequences in one file arrive as several sequences;
- the Position (`center`) units and that the window lands where the app shows it;
- 64.3% scale on a 1080×1920 sequence.
Findings: §8.1a.

### 8.1a What the checks found (2026-11-18)
- **Person detection** (Apple Vision from the engine's Python, on #012's proxies at 4 frames a second, 640 px wide): 1–2 s per minute of footage, so about a minute per hour of footage per camera (measured on #012: 22 s for GOPRO 2's 33 minutes). People were found in every frame (4–6 per frame); the DJ is the widest upper body near the middle. The image is handed over as 32-bit RGBA and the request handler takes no options (`None`).
- **Premiere import** (Premiere Pro 2026, scratch project, then trashed): several sequences in one file arrive as several 1080×1920 sequences in one bin, media linked; Scale and Position share one Motion effect; Position and Scale keys arrive.
- **Position units**: FCP7 `center` counts in the *source file's* size, not the sequence's: `horiz = dx / media width`, `vert = dy / media height` (dx, dy the offset in sequence pixels).
- **Zooming holds the window with keyed Position**: Premiere zooms around the picture's centre, so a zooming cut gets Position keys in step with its Scale keys. The anchor point is left alone.

### 8.2 Tests
- Engine: copying the set's cuts into a new clip (trims at both ends, fallback to fresh when no current set edit), person picking and path smoothing (dead zone, max speed, hold, clamp, same person kept) on synthetic samples, the people job's file and staleness, clip span generation and beat snapping (15–60 s limits), length changes (trim, extend, locked cuts), independence (a clip op never changes the set's edit or another clip's, and the reverse), framing defaults and nudges, `clip_sequence` (sizes, fit, Position, shared edges, in-points, chapter splits, master fade keys, markers), the multi-sequence file against a small golden file, the export route's skipped clips.
- UI: framing mode switch and slider in both modes, the followed-person outline, the "find people" job state and Fixed fallback, list states, open/close, handles (drag and keys, limits), the vertical monitor's window, framing drag at camera and cut level, export one / all, done state, undo across clip ops.
- All existing tests keep passing.

### 8.3 Check by eye
On a **copy** of #012 with `BOOTHSYNC_HOME` in a scratch folder: add a clip for every drop, open two, change one's length and cuts and framing, export one, then export all, and import the file into Premiere in a scratch project. Set one camera to Follow the DJ and run the people job. Check: the window keeps the DJ in frame on the moving camera and holds still when they stand still; one 1080×1920 sequence per clip; cuts, framing and Motion match the app at the drop; sync holds; the fade out sounds as in the app; the full set's export is unchanged.

## 9. Calls made in this design (for the user to check)
- **Clips are edited on the shared timeline**, zoomed to the clip, with the monitor turned vertical. Cost: the full set's cuts aren't visible while a clip is open.
- **Each clip owns a whole edit**, made by the same generator over its span. Cost: a re-analysis may ask to re-cut each clip separately.
- **Framing per camera: Fixed or Follow the DJ, with the slider in both.** In Follow, the slider picks who to follow. Each cut can have its own.
- **People are found with Apple's on-device Vision**, one new Python dependency (`pyobjc-framework-Vision`), on demand per camera. Cost: about a minute per hour of footage per camera, once.
- **Follow is calm by design**: it only moves when the DJ nears the window's edge, and eases. Cost: a fast move may briefly put the DJ off centre.
- **Framing is shared by every clip**: frame GOPRO 1 once, it's framed in every clip. Cost: a different window for one clip means setting its cuts' own framing.
- **A new clip copies the full set's cuts** (Q2); re-roll inside a clip makes fresh ones at the clip's pace, which starts as the set's.
- **The length snaps to beats (bars with ⇧) and stays within 15–60 s**, hard limits. Cost: a 75 s clip for TikTok isn't possible here; stretch it in Premiere.
- **Clips carry the master only**, no room sound; they start at full level and fade out over 2 s (editable 0–4 s).
- **No picture fades** in clips (Reels loop).
- **Every export writes a new file**, never overwriting. "Export all" skips clips outside 15–60 s and says which.
- **The Clips step is done when every clip is exported since it last changed.**
- **A clip goes stale only when something inside it changes**, and a stale clip isn't exported until it's re-cut.
- **Making a clip is unchanged; the 15–60 s limit applies when editing and exporting.** Cost: short or long clips can sit in the list until fixed.
- **Playback in a clip loops and plays the fade out**, so you hear what Premiere gets.
- **The window holds still while Motion zooms**, in the app and in Premiere.
- **"Add a clip for every drop"** is the only automatic clip-making this phase.
- **Deleting a clip keeps its edit file aside**, so undo brings the clip back with its cuts.

## 10. The user's questions (to be answered before approval)
- **Q1. Where should the drop land in a new clip?** Answered 2026-11-18: **(a), early.** (a) Early: about 2 bars of build, so the drop hits around 3 s in, the hook-first shape the original design described; (b) as the clip bank does today: 8 bars of build first, so the drop lands about 15 s in. Either way the length is editable afterwards.
- **Q2. A new clip's cuts:** answered 2026-11-18: **(b), a copy of the full set's cuts**, then independent.
- **Q3. Framing:** answered 2026-11-18: "i want the frame slider and also the auto follow options". Both, this phase (§4.3, §5.3, §6.6).

## 11. Left to the builder
- Exact XML for Position, within what Premiere imports (§8.1).
- How `EditService` takes an edit target; how the generator is restricted to a span.
- How the monitor draws the vertical window and the dimmed surround, and the framing drag's hit area.
- Thumbnails in the list (a proxy frame cropped to the window is enough).
- Copy for the Tour, InfoTips and warnings, following the voice rules.
