# Export: full control, presets, watermark and a queue

Status: approved by Aaron on 2026-12-27, on two conditions: every edge case is handled (mixed camera resolutions above all), and YouTube 4K is supported. Section 11 answers the first, section 4 the second. Built, and out since 1.0.24; measured in [verification.md](../../verification.md#export-rounds-2-to-6-presets-watermark-queue-and-shapes).

"Decided" marks what Aaron chose. "My call" marks what Claude filled in; change any of them.

## What it is for
The finished file is the last thing people see BoothSync do. Today it offers three qualities, two or three sizes and three formats. The aim is export that feels as complete as Premiere and Media Encoder, while a DJ with no editing experience still gets the right file in one click.

**Goals**
1. Pick a platform and export. No setting has to be understood first.
2. Every setting that changes the file is there, one step in.
3. Save your own presets.
4. A watermark, placed and sized freely.
5. Line up several exports and leave.
6. Full sets in vertical, square and 4:5.
7. What the screen says is what the file is: size, bitrate, picture.

**Not goals:** HDR, uploading to YouTube or anywhere else, DNxHR, GIF, captions, a separate queue app, moving or timed watermarks, a watermark in the Premiere, Resolve or Final Cut files.

**It has failed if** a control does nothing, a file misses its bitrate by a lot without a word, the watermark lands somewhere other than where it was shown, a queued export quietly picks up later edits, or a first-time DJ has to open the full window to get a good file.

## Approaches
- **A. Everything in the Export panel.** Least work. The panel already has 14 sections.
- **B. Presets in the panel, a full window behind "All settings".** Decided. Simple first, deep when wanted.
- **C. A separate queue app like Media Encoder.** Closest to Adobe, but a second place to learn.

## 1. Where the app stands
- The picture is made by ffmpeg with Apple's encoder, six cuts at a time, then joined (`engine/src/boothsync/export/render.py`).
- Settings live in `ExportSettings` (`project/models.py`): format, size (project, 1080, 2160), three qualities, frame rate.
- Default H.264 is about 62 Mbps at 4K30 and 16 at 1080p30. AAC is 320 kbps.
- A clip is always 1080 × 1920. Its framing (fixed, or Follow the DJ) is in `clips_framing.py`, with a twin in `ui/src/lib/framing.ts`. Both have 1080 × 1920 written in.
- Exports are jobs in the general job lane, which runs two jobs at once, and they are lost when the app closes.

**Tested on this Mac (M5) with 8 seconds of 1080p30 synthetic noise, using Homebrew's ffmpeg, not the app's own.** Noise is a harsh case, so real footage has to be measured in round 1.

| Asked for | Got (average) | First second |
|---|---|---|
| H.264, 12 Mbps | 19.4 | 41.5 |
| H.264, 12 with a maximum of 14 | 18.0 | 43.5 |
| H.264, 12 constant | 18.3 | 43.7 |
| HEVC, 12 constant | 13.4 | 39.9 |
| HEVC, 12 with a maximum of 14 | 9.8 | 28.8 |

After the first second, H.264 at 12 ran at about 16. Every piece of six cuts is a new encode, and a second test (24 s of dark, moving picture, 4 s pieces) showed the spike coming back at every join: 96 Mbps, then 48, over and over. One continuous encode had it once, at the very start. Telling the encoder that frames come before and after changed nothing. Sending the finished picture to one encoder through a pipe took as long as encoding directly (8.7 s each for 20 s of plain 4K). ProRes Proxy to 4444 XQ, HEVC 4:2:2 10-bit, H.264 profiles, levels, keyframe spacing and B-frames all produced valid files.

## 2. One description of an export
Presets, the window, the queue and the renderer all use one object, the **recipe**: format, container, shape, size, fill or fit, frame rate, bitrate, advanced video settings, sound, and watermark.

- A project keeps two recipes: one for the full set, one shared by all its clips. Each has its own watermark switch.
- The settings a recipe replaces are read once and carried over: same size, format, frame rate, picture and target bitrate. The one difference is that the file now lands on that target. There is one encoding path, not an old and a new one.
- New projects start on YouTube 4K when at least one camera films in 4K or more, else on the largest YouTube size a camera fills (my call). YouTube 4K can always be picked, whatever the cameras are.
- **The editors' files keep their own frame rate**, carried over from today's shared setting and shown with the Premiere and Resolve buttons. Picking a video preset never changes a Premiere export.
- The engine alone decides which combinations work. The screen asks it, and shows what is off with a reason. For example, 8K may only work in HEVC or ProRes. Encoders differ by Mac, so each Mac is asked with a very short trial encode, remembered until macOS or the app changes, instead of shipping a fixed table.
- `ui/src/api/types.ts` changes in the same pull request as the engine's models.
- "Changed since your last export" keeps working, and counts the watermark.

## 3. Settings
No dropdowns, steppers or sliders (house rule). Short choices are segmented rows, longer ones are tiles, and amounts are typed.

**Video**

| Setting | Choices |
|---|---|
| Format | H.264, HEVC, ProRes |
| ProRes grade | Proxy, LT, 422, 422 HQ, 4444, 4444 XQ |
| Shape | 16:9, 9:16, 1:1, 4:5 (round 6; until then, 16:9 for sets) |
| Size | 8K, 4K, 1440p, 1080p, 720p, 480p, or a typed width and height (16:9 only for sets until round 6) |
| When the shape differs | Fill (crop, following the DJ) or Fit (black bars); arrives in round 6 |
| Frame rate | Same as the cameras, 23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60 |
| Bitrate | Target in Mbps, Maximum in Mbps (H.264 only), or "Fit a file size" |
| Advanced (folded) | Profile, level (H.264 only), keyframe spacing, B-frames on or off, MP4 or MOV |

**Sound:** AAC at 128, 192, 256 or 320 kbps; uncompressed 16 or 24-bit in MOV; 48 or 44.1 kHz; stereo or mono; or no sound. Loudness stays where it is. Peaks stay at −1 dB or under.

**File:** name, folder, and what the file comes to in GB and minutes.

Honest limits, each said in one line on screen:
- A size bigger than the cameras' own picture is enlarged, not sharper. 8K always is with today's cameras.
- 4444 and XQ files are bigger but hold no more picture, because the footage and our picture path don't.
- A frame rate faster than every camera is off, as now.
- AAC stops at 320 kbps. YouTube suggests 384, but Apple's encoder turns that into 320, and ffmpeg's own let loud hits go over the peak limit.
- There is no "2-pass" and no "maximum depth" switch. The first isn't possible with Apple's encoder; the second is always on.

A setting that changes nothing in the file is left out. Round 1 measured each one (2026-12-27, M5, the app's own ffmpeg, #014):
- **Constant is left out.** In H.264 its seconds ran from 14.9 to 21.9 Mbps at a target of 16, less even than the normal setting (15.1 to 17.6). In HEVC it made almost no difference.
- **HEVC has no maximum and no level.** A maximum starved the seconds after the first, and the level is ignored.
- **B-frames are on or off.** Apple's H.264 encoder ignores the number.
- **H.264 stops at 4096 × 2304** on this Mac, at 60 fps. 5K and 8K need HEVC or ProRes.

**Test 10 seconds** (my call) saves a short file from the playhead with the same settings, to check before a long export. It runs at once, beside anything in the queue.

## 4. Presets
A preset is a named recipe. Bitrates are target / maximum, for up to 30 fps, then for 48 to 60.

| Preset | Picture | Bitrate, Mbps | Sound |
|---|---|---|---|
| YouTube 4K | H.264 2160p | 45 / 68, then 68 / 100 | AAC 320 |
| YouTube 1440p | H.264 1440p | 24 / 36, then 36 / 54 | AAC 320 |
| YouTube 1080p | H.264 1080p | 16 / 24, then 24 / 36 | AAC 320 |
| YouTube Shorts | H.264 1080 × 1920 | 16 / 24, then 24 / 36 | AAC 320 |
| Instagram Reels | H.264 1080 × 1920 | 12 / 20, then 16 / 24 | AAC 128 |
| TikTok | H.264 1080 × 1920 | 12 / 20, then 16 / 24 | AAC 256 |
| Facebook | H.264 1080p | 12 / 20, then 16 / 24 | AAC 256 |
| X | H.264 1080p | 10 / 20, then 10 / 20 | AAC 128 |
| Vimeo | HEVC 10-bit, 2160p | 50, then 60 (no maximum) | AAC 320 |
| ProRes master | 422 HQ, the project's size | set by ProRes | 24-bit |
| ProRes small | 422 LT, the project's size | set by ProRes | 24-bit |
| Client review | H.264 720p | 5 / 8, then 7 / 11 | AAC 192 |

- YouTube suggests 16 at 1440p and 8 at 1080p. Ours are higher because dark, moving club light breaks up first (my call). Round 1 confirms or lowers them.
- The panel shows the presets for the shape that is picked: wide ones for a set and vertical ones for a clip to begin with. From round 6 a set has a Shape row too, and picking 9:16 swaps in the vertical presets. In the full window, picking a preset sets its shape.
- "Client review" can use Fit a file size instead, for example 2 GB.
- Changing anything makes the preset read "Changed", with **Save as preset** and **Back to the preset**.
- Your own presets can be renamed, updated and deleted. Built-in ones can't be changed. Yours are kept for every project, in the app's folder, the way saved grades are (`grade_presets.py`).

**Limits a preset checks.** They warn before the export and never block it.

| Platform | Limit | Source, read 2026-12-27 |
|---|---|---|
| YouTube | No bitrate limit; recommendations only | support.google.com/youtube/answer/1722171 |
| Instagram Reels | 25 Mbps, 1920 px wide, 3 s to 15 min, 300 MB, sound 128 kbps, through other apps | Instagram's developer pages (IG User Media) |
| TikTok | 360 to 4096 px a side, 23 to 60 fps, 10 min, 4 GB; every account gets 3 min | developers.tiktok.com, media requirements |
| Vimeo | Recommends 30 to 60 at 4K, 10 to 20 at 1080p | help.vimeo.com, compression guidelines |
| X | 140 s; with Premium up to 4 h and 16 GB, 720p over 2 h | help.x.com, longer videos |
| Facebook | 4 GB and 241 min, from a search excerpt of Facebook's answers page only | check again in round 2 |

Each built-in preset holds its source and the date it was checked, so stale ones are easy to find. The Instagram limits are for posting through other apps; Instagram's own app may allow more, and the warning says so.

## 5. Watermark
Decided: add an image, place it anywhere, size it by percent.

**Size.** 100% means one pixel of the image is one pixel of the export. A 1920 × 1080 image at 200% fills a 3840 × 2160 export.

**It looks the same at every size.** What is kept is the share of the picture it covers, and the percent is worked out for the size being exported. So that watermark reads 200% on the 4K export and 100% on the 1080p one, and covers the same area on both. Without this, one watermark would be twice as big on the 1080p copy.

**Placing it**
- Drag it on the picture. Drag a corner to size it; it keeps its proportions.
- Type the size in percent, and the position as X and Y in export pixels.
- Nine spots (corners, edges, center) as one-click tiles, with a margin of 4% of the shorter side.
- **Fill the frame** sizes it to the export in one click, for an image made as a full overlay.
- It snaps to the center and margins. It may go partly past the edge, but never fully out of the picture.
- Arrow keys move it 1 pixel, Shift and an arrow 10. Undo works.
- **Opacity** is typed, 1 to 100%.

**Rules**
- PNG (with transparency) and JPEG. Any other file is refused with one line on what to use.
- BoothSync keeps its own copy, so moving the original breaks nothing.
- Over 100% it is enlarged, and one line says so: "Enlarged. Use an image 3840 wide for a sharp one."
- It is drawn last: over the color, Motion and flashes, never changed by them. It fades to and from black with the picture.
- Each shape has its own place. A new shape starts in the same corner, at the same share of the shorter side.
- It is on saved videos of sets and clips. It is not on posters or in editors' files, and the switch's tooltip says so.
- The last one used is offered in the next project, switched off (my call), so nobody ships an old logo by accident.
- Built-in presets leave the watermark alone. Your own presets remember it: image, place, size and opacity.
- If the image can't be read when the export starts, the export stops and says so. It never saves without it silently.

## 6. The screens
**Export panel.** The Video and Frame rate sections become one: preset tiles, one line with what it comes to ("4K · H.264 · about 15 GB, 25 min"), a Watermark switch, and **All settings**. **Save as MP4** stays the step's one white button and exports now, or next if something is already exporting; the line above it says which. **Add to queue** sits beside it and goes to the end of the line. Start and end, room sound, fades, chapters and the rest stay as they are.

**All settings.** Fills the window. Presets on the left, a real frame of the video in the middle, Video / Sound / Watermark / File on the right.
- The frame is made by the same code as the export, in the export's shape. A timeline under it moves to any moment.
- Zoom to 100% to judge sharpness. It shows picture, color and watermark, not compression: Test 10 seconds is for that.
- Esc goes back to the panel with everything kept.
- It must fit at 1440 × 900 and 1100 × 700 with very long names.

**A clip** gets the same preset tiles, watermark and window, with vertical presets. Several clips selected share one recipe.

`DESIGN.md` says settings live in one side panel. This window is an exception, written into it in the same pull request. A mockup is approved before the window is built, and another before the watermark is.

## 7. The queue
- Videos and graded clips run one at a time, in their own lane, from every project. Sound-only files and Test 10 seconds don't wait for it.
- There is no Start button: an added export starts when the line is free.
- Save as MP4 goes to the front of the line, behind only the one that is running.
- **An item is a snapshot:** the cut, color, sound settings, watermark and recipe as they were when it was added. Later edits don't change it. The original recordings aren't copied.
- It opens from the Jobs button: name, preset, progress, time left. Drag to reorder, cancel, retry, show in Finder.
- **It survives a restart.** The list comes back paused with **Continue** (my call). Save as MP4 still works while it is paused, and doesn't wake the rest. An export that was cut off starts again from its beginning.
- One failure doesn't stop the rest. It says why in one line, with Retry.
- A name that is taken is asked about when the item is added, never in the middle of the night. Two queued items can't claim the same name.
- Free space is checked when an item is added and again when it starts.
- A missing drive fails only the items that need it.
- The Mac stays awake while it runs. Quitting asks first.
- Only finished files appear in the folder; half-made ones are removed, as now.

## 8. Other shapes for full sets
- Same cuts, same timing. Only the framing changes.
- It reuses the clips' framing: fixed, or Follow the DJ, per camera, with a cut's own framing where one is set. 1080 × 1920 becomes a value instead of a constant, in the engine and its twin in the app.
- Motion's zooms stay. Its sideways moves are left out, as in clips, because the framing decides where the picture sits.
- Clips can be made 1:1 and 4:5 too.
- Clips and a vertical set use the same camera framing, so changing it in one changes the other. The screen says so once.
- Before exporting, **Check framing** steps through one frame per camera and song (my call).
- A vertical crop of a 4K camera is about 1,215 px wide, so 1080 × 1920 is the largest that isn't enlarged. A 5.3K GoPro gives about 1,680.
- A 45-minute vertical set is over the Reels and TikTok limits. The presets say so.

## 9. Build order
One pull request each. Each is useful alone and leaves the app releasable, since a merge ships to everyone.

1. **Encoder.** Measure real dark footage with the app's own ffmpeg. Get target and maximum bitrates right across joined pieces. Learn which sizes, formats and Advanced settings really work. Run the x264 test.
2. **Recipe and presets.** The new model, old settings carried over, built-in presets in the panel, all sizes, sound settings, limit warnings.
3. **The window.** Mockup, approval, then every setting, your own presets and Test 10 seconds.
4. **Watermark.** Mockup, approval, then the engine and the controls together.
5. **Queue.**
6. **Shapes.**

**Passing round 1.** On dark excerpts from copies of three real sets, at 1080p and 4K:
- the average is never more than 5% over the target. It may be under when the picture needs less, such as black or a still wall;
- after the first second, no second goes over the maximum by more than 10%.

The way there: all pieces feed one continuous encode. The first second can still spike, and that is accepted because YouTube has no bitrate limit and Instagram's is far off for the whole file. These numbers can only be measured on this M5. On every Mac, each finished file's real bitrate is read back, and the export says so in one line when it is more than 10% over. If the target can't be reached here, stop and bring Aaron the numbers and what the screen could honestly say instead.

**The x264 test** (decided: test first). Ten dark, strobing or hazy moments, Apple against x264 two-pass at the same file size, at three of our presets' bitrates: 720p 5, 1080p 16 and 4K 45 Mbps. Pairs are shown blind. x264 goes in only if it wins at least 7 of 10 at one or more of the three, and only after Aaron sees how long a set would take and what its GPL license would ask of BoothSync. Otherwise it is closed and noted in `docs/STATE.md`.

## 10. How it is checked
- Every preset is exported for real and read back: size, shape, frame rate, format, bitrate, sound, color tags, fast start.
- Every setting has a test that the file changes when it does.
- Old projects keep the same size, format, frame rate, picture and target after the change to recipes, and their Premiere files don't change.
- The watermark is compared pixel by pixel against where the screen drew it, at 4K, 1080p and 9:16. The 1080p image at 200% on 4K is one of the tests.
- The queue is tested by quitting mid-export, filling the disk, unplugging the drive and editing the project while it waits.
- Long and joined files are played through for sync at the start, middle and end.
- The usual checks pass, and each screen is looked at in the real app at both window sizes.
- Everything runs on copies in a scratch folder, never `~/.boothsync`.

## 11. Edge cases
**Cameras that don't match.** A set's frame is 3840 × 2160 unless the project was given another size. Whatever it is, the export can be any size: each camera is sized to fill it on its own, straight from its original file to the export's size, so nothing is resized twice.

| Case | What happens | Said on screen |
|---|---|---|
| 5.3K, 4K and 1080p cameras together, exported in 4K | 5.3K is reduced, 4K is used as it is, 1080p is enlarged | "GOPRO 2 films in 1080p, so its shots are enlarged." |
| Every camera is under 4K | YouTube 4K still works, enlarged | "Enlarged from 1080p." |
| One camera with clips of different sizes | Each clip is sized by its own file | Named only if a clip is enlarged |
| Taller or wider pictures (4:3, 8:7, 17:9) in 16:9 | Fill the frame; the sides or top are cropped, as in the app | Nothing: the picture shows it |
| A phone filmed upright, in a 16:9 set | Left out of the automatic cut unless switched on, as now; then it fills and crops | As now |
| Motion zoom on a small camera | Never past its own pixels at the set's size, as now | Nothing |
| Different frame rates | All shown at the export's rate, in time with the music | "Motion can stutter", as now |
| 8-bit and 10-bit, log, HDR and normal together | Each is converted on its own, as now | Nothing |
| Rotated, squeezed or interlaced files | Shown upright, in shape and without combing, as now | Nothing |

**The set**
- Black, a held frame or a missing stretch keeps the frame size and count, so sound never slips.
- A one-cut set, a 10-second clip and a three-hour set all export. Bitrate reading ignores a last part-second.
- Odd typed sizes are rounded to even numbers, and the screen shows the rounded one.

**The Mac and the disk**
- A missing recording or drive: the export stops and names it. It never puts black there silently.
- Disk full, cancel, quit or crash: nothing half-made is left under the final name.
- The encoder stops halfway: the error is the encoder's own, not a later one it caused.
- A size or format this Mac can't make is off, with the reason, before the export starts.

**The watermark**
- Transparent edges stay clean over dark and light pictures.
- An image with a rotation note, a color profile, or that is grayscale or very large is shown as other apps show it.
- A tiny image can go to 1000%, and says it is enlarged.

## Left to the builder
Names and layout of the code, how the recipe is stored, how snapshots are kept, the exact wording within the house rules, and how the watermark's fade is drawn.
