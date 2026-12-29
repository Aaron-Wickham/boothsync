# Color: every camera read right, and a grading step

Status: built, and out since 1.0.14. Where this and the app disagree, the app and [DESIGN.md](../../../DESIGN.md) are current.

## What it is for
BoothSync films sets with mixed cameras under colored lights. Today it turns log into normal color, nudges cameras towards each other and offers five looks. The aim is a finished, professional grade inside BoothSync: one click for a good result, full tools to change it, LUTs that keep their style, and every major camera read correctly.

**Goals**
1. Footage from every major camera brand shows in its right color, or BoothSync asks. It never guesses silently.
2. A Color step with the tools a Premiere user expects.
3. Auto grade: match all cameras and make them look good, in one click, as ordinary settings that can be changed.
4. LUTs, with auto grade working underneath them.
5. What you see is what you export.

**Not goals:** a node graph, control surfaces, face retouching, Dolby Vision export.

**It has failed if** auto turns club light white, a re-grade wipes hand work, the export differs from the preview, or a file goes missing or renders black without a word.

## 1. Where the app stands
Audited with test clips through the real engine. "Read" means from the code only.

Right today: SDR 8 and 10-bit, limited and full range, H.264, HEVC, ProRes, DNxHR, 360p to 8K, rotation, 23.976 to 240 fps, GP-Log, S-Log2/3, V-Log, C-Log2/3, D-Log, D-Log M, Apple Log, and HDR in the saved MP4.

| # | Problem | Who it hits | Fix |
|---|---|---|---|
| 1 | HDR previews are converted twice: HLG too bright and saturated, PQ almost black. The MP4 is right | iPhones with HDR on, any HLG camera | Keep the preview in a flat encoding tagged as normal video, colored while it plays like log is now |
| 2 | Log that isn't named by the file reads as normal under colored light; a dim gray room can read as log | DJI, Canon, Fujifilm, some Panasonic | Read the maker's own data first; ask when it is missing |
| 3 | DJI does name its color mode, and we said it doesn't. Confirmed on #014: both Pocket 3 clips checked say D-Log M, and the app treats that camera as Normal | DJI | Read the `djmd` track |
| 4 | Missing curves | Nikon, Fujifilm, Blackmagic, Leica, newest iPhones, older Canon | Section 2 |
| 5 | Files with no color tags shift by up to 0.10 | Screen recordings, converted files | Assume 709 for HD and up, 601 below, in preview and export alike |
| 6 | Unsupported files are dropped without a word when picked with good ones | Sony and Canon MXF, .360, .insv, RAW | Name each one and what to do |
| 7 | A cut-off file with its index intact imports, then renders black | Dead battery, pulled card | Decode a few frames along the file at import |
| 8 | AV1 previews fail | OBS, some phones | Hardware decode where the Mac has it, dav1d where not |
| 9 | BT.2020 and P3 SDR look dull | Some phones and mirrorless | Convert the gamut |
| 10 | If the Mac's encoder fails, the fallback can't work: it isn't in the shipped ffmpeg | Anyone, rarely | Software path that ships: ProRes through ffmpeg's own encoder, and a plain error for H.264/HEVC |
| 11 | Editors get one color file per camera even when its clips differ, and none for a matched HDR camera | Premiere, Resolve, Final Cut | One per clip that differs |
| 12 | Anamorphic is stretched, interlaced shows combing | Older camcorders, anamorphic lenses | Read the pixel shape; deinterlace |
| 13 | PQ color table is too coarse | HDR10 | Curve first, then a 65-point table |

## 2. Cameras
**How the color is decided, in this order:** what the user chose, the maker's own data in the file, standard file tags, then a question. A guess from the picture may only pre-select an answer to that question. It is stored per clip, because one camera can change setting mid-set. "Same for all POCKET 3 clips" is one tap.

- **A plain 709 tag does not settle it.** Log files often carry one; both #014 cameras do. HLG, PQ and named log tags settle it. A 709 tag or none settles it only when the maker's data agrees, or the source has no log mode. Otherwise we ask.
- **While a question is open** nothing is blocked. Import and playback go on with the likely answer, marked "Check". Auto grade asks before it runs. Export says it once.
- **Projects made before this** keep their export until the user says yes. Newly read log is offered as one tap. Fixes that only correct the preview apply by themselves.

| Brand | Color modes to support | State |
|---|---|---|
| Sony (Alpha, FX, ZV, camcorders) | S-Log3 and S-Log2, S-Gamut3 and S-Gamut3.Cine, S-Cinetone, HLG, XAVC in MP4 and MXF | S-Log in. Add S-Gamut3, read which gamut, MXF |
| Canon (R, C, PowerShot V) | C-Log, C-Log2, C-Log3, HLG, PQ, XF-AVC in MXF | Add C-Log, MXF |
| Nikon (Z, ZR) | N-Log, HLG, ProRes, N-RAW, R3D NE | Add N-Log. RAW: export first |
| GoPro | GP-Log, GP-Log2, HLG, Flat, 10-bit, chapters, .360 | In. GP-Log's colors re-measured. .360: export first |
| DJI (Pocket, Action, drones, Ronin) | D-Log, D-Log M, D-Log 2, D-Cinelike, HLG, split files | Add D-Log 2, reading the mode, joining parts |
| Insta360 (Ace, GO, X, Luna) | I-Log, Flat, HDR, .insv | Add I-Log from its white paper. .insv: export first |
| Panasonic Lumix and Varicam | V-Log, V-Log L, HLG, Cinelike | In |
| Fujifilm | F-Log, F-Log2, F-Log2 C, HLG, ProRes | Add |
| Blackmagic | Film Gen 5, ProRes, BRAW | Add Gen 5. BRAW: export first, native later |
| Apple | Apple Log, Apple Log 2, HLG with Dolby Vision, ProRes, variable frame rate | Add Apple Log 2 |
| Samsung, Google, other Android | Samsung Log, HLG, HDR10+, AV1, variable frame rate | Add Samsung Log from its white paper |
| Leica, OM System, Sigma, Pentax | L-Log, OM-Log, HLG, flat | Add L-Log. OM-Log: approximate |
| ARRI, RED, Z CAM, Kinefinity | LogC3, LogC4, Log3G10, their ProRes | Add. RAW: export first |
| AKASO, SJCAM, webcams, OBS, capture cards, old camcorders | Standard color, AV1, MJPEG, MPEG-2, interlaced | Fixes 5, 8, 12 |

- **Exact or approximate** is said on the camera, as now. GP-Log, D-Log M, D-Log 2 and OM-Log have no published math we can rely on, so they stay approximate until measured. A maker's own LUT can replace any of them.
- **Maker LUTs are not shipped:** none gives clear permission. Our curves come from published math (`colour-science`, BSD-3).
- **RAW** (BRAW, R3D, N-RAW, Canon RAW, CinemaDNG, ProRes RAW) refuses with the exact steps for that maker's app. BRAW natively is a later project: its SDK is free.
- **Dolby Vision 8.4** plays as HLG, 8.1 as HDR10. Profile 5 has no normal picture inside, so it refuses with what to do.
- **Honest limit:** only GoPro HERO13 and Pocket 3 have been checked on real files. Every other brand needs a real clip before we say it is supported. Until then the app says "Not tested with this camera yet".

## 3. How color works
One set of math in the engine, baked into one color table per clip and grade. The preview and the export use the same table.

1. Decode at full depth with the file's own range and matrix
2. Camera's curve to linear light, wide color space
3. Exposure, temperature, tint
4. Camera match
5. Contrast, highlights, shadows, whites, blacks, wheels, curves
6. Saturation, vibrance, single colors
7. Roll-off of bright light and too-strong color, to normal color
8. Look or LUT, by strength
9. Table ends. Vignette, sharpen, less noise and grain, each written once for the preview and once for the export
10. Dither, encode, tag

- 65 points, tetrahedral lookup in both places. Measured: the same speed as 33 on 4K, and a third of the error.
- The preview reads a 16-bit float table. While a control is dragged it may use 33 points, then 65 on release.
- Empirical curves (GP-Log, D-Log M) were fitted to normal color, not to light. They are inverted into the working space at step 2, and must round-trip to today's picture within 1/255 with no grade.
- OpenColorIO (BSD-3) is used to test our math and to read other LUT formats.
- The shipped ffmpeg has no GPL filters, so color tests run against that build, not Homebrew's.
- **Today's projects** open looking the same. Today's match and look can't be turned into the new settings exactly, so their math stays as grade version 1 and is used until the user grades again. Every saved grade carries its version.

**Ways considered**

| Way | For | Against |
|---|---|---|
| **A. Our math, one table (chosen)** | Preview and export agree. Works in every editor. Covers every camera | We write the tools |
| B. ffmpeg's color filters | Less to write | Preview can't match them, several aren't in the shipped build |
| C. OpenColorIO throughout | Trusted, ACES built in | No GP-Log, D-Log or F-Log, and a second engine to keep in step |

## 4. The Color step
Between Motion and Export. Same picture, timeline and panel places as every other step. The mockup is the reference: `.scratch/colour/colour-mockup.html` on Aaron's Mac, not in the repo because it shows real people. The timeline there is only a sketch: the real one stays. It replaces Match color and Look on Export, which keeps one line with a link. "How it was filmed" stays on Import and also shows here.

- **Picture:** the chosen camera large, every other camera at the same moment beside it. Click one to grade it. Before, After, Split. Hold a key for Before.
- **Scopes:** waveform, RGB parade, vectorscope with the skin line, histogram. They read the graded picture, 15 times a second, and pause before they slow playback.
- **Levels:** Whole set, Camera, Section, This cut. Section is a song section, as in Cuts. Light, Wheels, Curves and Colors **add up**: whole set, then camera, then section, then cut, so moving the whole set always does something. This differs from Cuts and Motion, where the narrowest wins, and the panel shows the levels in use. Look and LUT are one choice, so there the narrowest wins.
- **Where things are kept:** how it was filmed, per clip. Auto's correction, per camera and per light change, as its own visible layer under the user's. The user's changes, per level.
- **Everything is one undo step per change.** Copy and paste a grade, save it as a preset, turn a tool off to compare.

| Tool | Holds | Premiere's name |
|---|---|---|
| Look | Looks, LUTs, strength, saved presets | Creative, Style |
| Light | Exposure, contrast, highlights, shadows, whites, blacks, temperature, tint, white picker, saturation, vibrance | Basic correction |
| Wheels | Shadows, midtones, highlights, everything | Color wheels |
| Curves | Light, red, green, blue | RGB curves |
| Colors | Pick a color or skin; move its shade, saturation, brightness; show only it | Hue/sat curves, HSL secondary |
| Detail | Sharpen, less noise, grain, fade, vignette | Creative, Vignette |

Later, in this order: areas (oval, rectangle, gradient, with soft edges), hue curves drawn by hand, grades that ease between two points, tracked areas. Cameras on stands make still areas useful first.

**House rule change:** DESIGN.md allows sliders in three places. Grading amounts become the fourth, each with its number to type. Choices stay segments and tiles.

## 5. Auto grade
**What the button does**
1. Checks how each clip was filmed. Asks first if one is unknown.
2. Samples moments across the set when two or more cameras were filming. Leaves out black, blown-out and strobing frames.
3. Picks the camera closest to the others for the rest to match. The user can change it.
4. Makes that camera look good: brightness of lit parts and faces, dark parts, bright parts, strength of LED colors.
5. Fits every other camera to it, over all the moments together.
6. Writes normal Light settings as Auto's own layer for each camera, shown and editable at Camera level. One undo.

**Rules**
- Colored light is the look. White balance only moves when there is ordinary light to judge by.
- One steady grade per camera. A second starts only at a lasting light change, shown on the timeline's Light row. That part comes with step 6; until then it is one per camera.
- Controls changed by hand are kept. "Grade again" says so, and offers to replace them.
- If the match can't be trusted it matches brightness only, or leaves the camera alone and says "Needs a look".
- One camera: steps 1, 2, 4, 6.
- Faces come from Apple Vision, already in the app. No trained grading models: nearly all have non-commercial terms on the model or its training photos.

**With a look or LUT on,** the settings are solved before it and judged after it. Brightness and contrast may move. Saturation is held, so the LUT's style survives.

**Tried on #014** (throwaway code, 24 fitting moments, tested on 24 others; lower is closer)

| Pocket 3 to GoPro 1 | Difference |
|---|---|
| Today, read as Normal | 18.1 |
| D-Log M, not matched | 21.9 |
| Matched on one frame, as most apps do | 14.7 best, 19.1 typical, 22.9 worst |
| Matched on 24 moments | 15.4 |

- The two GoPros score 14.3 against each other with no change, so about 14 is the floor from different angles.
- D-Log M alone makes the gap wider. Reading the log and matching must ship together for him to see a gain.
- Auto grade on 20 moments: blown-out picture on GoPro 1 went from 7.7% to 0.6%, on GoPro 2 from 6.0% to 0.5%. On Pocket 3 it rose from 0.05% to 2.0%, which needs a limit.
- With a LUT: 70% of the color and the same warmth as the LUT alone. The first try pushed saturation up to undo the LUT, which is why it is now held.
- Numbers do not prove it looks good. Before it ships, Aaron ranks original, Premiere's Auto and ours without labels, on about 20 moments from two sets. It ships if ours beats the original on at least 15, is level with Premiere's Auto or better overall, and never turns club light white. If not, it stays unreleased and is tuned.

## 6. LUTs
- `.cube` (3D, 1D, both, any input range), `.3dl`, `.csp`, `.clf`, `.look` when it holds a plain table, Hald PNG. Converted once on adding; the original is kept. Folders can be added at once.
- **Made for:** normal color or a named log. Read from the file's title and by running grays through it. The answer always shows and can be changed. Asked when unclear, with both pictures.
- A LUT made for log replaces our conversion, never on top of it. On mixed cameras each clip is first turned into the log that LUT expects.
- **Already graded** marks a clip with a look baked in: no conversion, light matching only.
- Bad files say why: incomplete, not a table, brightness only. A LUT that goes missing keeps working from our copy.
- Export a grade as `.cube`.

## 7. Out of the app
| To | What goes |
|---|---|
| MP4, clips, thumbnails, posters | The full grade |
| Premiere | Originals, a `.cube` per clip that differs, and basic Lumetri numbers once each is measured to match |
| Resolve, Final Cut | Originals and the same `.cube` files, with a note per clip |
| Any editor, exact | Graded ProRes files, as a choice |

- **One carrier per clip:** Lumetri numbers only when they hold the whole grade, otherwise a `.cube` and no Lumetri. Never both.
- Two files, named "from camera original" and "on normal color", so color is never added twice.
- Detail and areas can't travel in a `.cube`. Export says so in one line when they are used.
- 10-bit HEVC and ProRes 422 HQ join H.264. HDR (HLG for YouTube) comes last; SDR stays the default.
- Resolve and Final Cut are not on this Mac, so nothing is claimed for them until a file is opened there.

## 8. Edge cases
| Case | What happens |
|---|---|
| Camera changes log or white balance mid-set | Per clip; drift inside a clip is found and shown on the Light row |
| Strobes, lasers, LED walls | Left out of measuring, never flattened |
| House lights up at the end | A new light section |
| 8-bit log | Limits how far darks are lifted; one line says so |
| Cameras never filming together | Look targets only, no match |
| Offline drive | Grade shows on previews; export waits as now |
| Preview still being made | Grades the original while it plays |
| Held frames, vertical clips, crops | Same grade as their camera |
| Titles and logos | Not graded |
| Black and white look, then auto | Matches brightness only |
| Re-sync, re-cut, camera replaced | Grade stays with the clip; cut-level grades move with their cut |
| Slow Mac, no WebGL | One camera live, others as stills; scopes slow down first |
| Two windows, crash, reconnect | Saved per change, like cuts |
| Variable frame rate, mixed rates | As now; a long real clip is tested before we claim it |

## 9. Camera rows on the timeline
Added after Aaron asked what they are for. Picture: `.scratch/colour/rows.png`.

**Today** each camera has a row on every step showing when it was recording. On #014 every camera covers the whole set, so the rows say nothing. File names, folding and sizing don't change that. They only matter when a camera stopped, is offline or isn't lined up, and in Cuts, where they still don't show which camera is used.

| Step | Camera rows |
|---|---|
| Drops, Motion, Export | None. Their room goes to the Music row, so the picture doesn't move between steps |
| Cuts | One per camera, filled in its color where the cut uses it, faint where it could be used, hatched where it wasn't filming |
| Color | None. The Light row and the cameras beside the picture do the job |
| Clips, one open | As Cuts, over the clip |
| Any step with a problem | One Cameras row, only for the problem: "POCKET 3 stopped filming, 26:10 to 29:40", "Offline", or "Line up", which opens Sync |

- **Switching a camera in Cuts:** pointing at an unused part outlines that cut and shows "Use POCKET 3". Only that button switches it. A plain click still moves the playhead. It locks the cut and is one undo step, like the tiles and number keys that do this today.
- Zoomed out too far to press one cut, the rows only show use.
- Before the first cut, Cuts has no camera rows either.
- The gap between two files of one camera counts as a problem from half a second.
- File names move to the tooltip and Import. The Cameras fold stays in Cuts. Saved row sizes for the other steps are ignored, not deleted.
- With one camera there are no rows unless something is wrong.

## 10. Order of building
Each is its own pull request and useful alone. Stop after any of them.

0. **Camera rows.** Section 9. Small, and needs nothing below.
1. **Right color in.** Fixes 1, 2, 3, 5, 6, 7, 9, plus D-Log 2. First, today's match is measured on the corrected Pocket 3. If it doesn't beat 18.1, the new fitting from step 5 moves here. The correction and the match are offered together, as one tap. This one helps #014.
2. **Every camera.** The rest of section 2, fixes 4, 8, 10, 12, 13, MXF, LUT files read properly.
3. **One color engine.** Section 3 under today's screens. Nothing looks different; tests prove it.
4. **The Color step.** Look, LUTs, Light, Wheels, Curves, Colors, scopes, compare, whole set and camera levels, and the one-carrier rule for Premiere, Resolve and Final Cut, so no release exports half a grade.
5. **Auto grade.** Including with a LUT, and the blind test.
6. **Finer control.** Section and cut levels, light changes, Detail, presets.
7. **Out of the app.** Section 7, fix 11, 10-bit, ProRes, then HDR.
8. **Later.** Areas, hand-drawn hue curves, easing, BRAW.

## 11. Tested before it is trusted
- Preview against export: the same decoded frame through both color paths, for 709, full range, log, HLG and PQ. Average difference under 1 and 99% under 2 (Delta E 76). **Done first, in step 1.**
- Real previews are smaller, 8-bit and compressed, so they get their own limit, measured in step 1. They go 10-bit only if banding or color error shows.
- Every curve against published values, and OpenColorIO where it has them.
- One short real clip per brand. Aaron's cameras first; others from makers' samples or people who own them, never put in the repo without permission.
- Three cameras, live table and one scope with no dropped frames on this Mac, then on an M1.
- Dragging a control updates the picture within 50 ms.
- The first thing measured for step 7: which Lumetri numbers Premiere imports, one clip each.

## 12. Left to the builder
File layout, the exact working space (wide enough for S-Gamut3 and Rec.2020, log-shaped for step 5), fitting method, and thresholds for "Needs a look", as long as section 5's rules hold.
