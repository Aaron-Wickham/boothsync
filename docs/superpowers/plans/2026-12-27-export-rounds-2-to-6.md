# Export, rounds 2 to 6: build plan

**Spec:** [the export design](../specs/2026-12-27-export-design.md). Aaron handed over every open decision on 2026-12-27 ("make any decision"), so the two mockups are judged by Claude instead of waiting for him. He still merges.

**Pull requests, each on top of the one before:** #96 encoder → `feat/export-recipe` (rounds 2 and 3 together: a recipe without its window would take settings away) → `feat/export-watermark` → `feat/export-queue` → `feat/export-shapes`.

**Rules for every task:** a failing test first; engine models and `ui/src/api/types.ts` in one commit; nothing touches `~/.boothsync` or `~/.setcut`; no pictures of real people committed; no dropdowns, steppers or sliders; American spelling on screen.

## Rounds 2 and 3: recipe, presets, window
- `project/models.py`: `Recipe` (preset, codec, prores, container, size or typed width and height, fps, mbps, max_mbps, fit_gb, old_times, profile, level, keyframe_s, b_frames, sound, aac_kbps, hz, mono). `ExportSettings.video` for the set, `Project.clip_video` for all clips; None is "not chosen yet": the YouTube preset the cameras fill, and YouTube Shorts.
- Old `render_size`, `render_quality`, `render_codec` and `fps` are read once into both recipes. `old_times` keeps their old bitrate formula, so target and size don't change. `ExportSettings.fps` stays, for the editors' files only.
- `export/recipe.py`: `PRESETS`, `resolve(recipe, frame, fps, seconds) -> Spec`, `options()` with a reason for each one that is off, `limits()`. `Spec` is all the renderer knows; `render_mp4(..., spec)` replaces codec, size and quality.
- A bitrate left alone follows the preset's pair for the frame rate; without a preset it is worked out from the size, rate and format. A preset reads "Changed" when its recipe differs from the one stored.
- `export_presets.py` keeps the user's own in the app folder, as `grade_presets.py` does.
- API: `video` and `clip_video` patched whole; `GET /export/video?for=set|clip` answers the recipe, what it comes to, options and warnings; `/api/export-presets` for the user's own; `POST /export/test` saves 10 s from the playhead; `GET /export/frame` draws one finished frame.
- Screen: preset tiles, one summary line, Watermark switch (round 4) and All settings in the panel; the window over the whole screen.

## Round 4: watermark
- `Recipe.watermark`: image id, on, opacity, and per shape its center (shares of the frame) and width (share of the shorter side). Percent is derived from the image's pixels and the export's size.
- The image is copied into the app's folder, turned upright, made sRGB, kept as PNG. Drawn last in every piece, faded with the picture, by one function shared by the save, the test and the frame.

## Round 5: queue
- An item is a folder in the project-independent app folder: the project as it was, its cut, its recipe, its name. It is rendered from that copy only.
- Own lane, one at a time; order, pause after a restart, retry, and the names and disk space it has claimed are kept in one file written atomically.

## Round 6: shapes
- `WINDOW_W, WINDOW_H` become a frame passed in, here and in `ui/src/lib/framing.ts`, checked against each other by the shared vectors.
- A full set in another shape is the same sequence with each item framed as a clip would be. Fit is the whole picture with black around it.

## Before the pull requests
Fresh review of the whole stack, one fix pass, every preset saved for real and read back, the #014 copy saved through the queue, both window sizes looked at in the app, all checks, `docs/verification.md`, `docs/STATE.md`, `DESIGN.md`.
