# Color on the graphics chip: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Done 2026-12-28**, in 1.0.26. A full 4K save takes about half the time, against the three quarters it had to beat. The numbers: [verification.md](../../verification.md#color-on-the-graphics-chip).

**Goal:** A 4K save takes about a third less time, and the picture stays the same to the eye.

**Architecture:** Today one ffmpeg draws a piece of six cuts, color included, into the encoder. The piece is drawn without color instead, as 10-bit frames, and a small Metal program, `boothsync-color`, puts each cut through its color table on its way to the encoder. A piece it can't draw goes the way it does today, into the same encoder.

**Tech Stack:** Swift and Metal (system frameworks only), Python 3, ffmpeg, pytest.

**Spec:** the measurements and decisions below. There is no separate design document.

## What was measured (M5, 10 cores, #014 at 4K H.264, three 10-second moments)

| | Frames a second | Cores |
|---|---|---|
| Reading and sizing | 98 | 3 |
| Reading, sizing and color | 37 | 5 to 6 |
| The encoder alone | 69 | 0.5 |
| Drawing into the encoder, today | 33 | 5 |
| Three pieces drawn at once, ffmpeg only | 46 | 8 |
| **Color on the graphics chip, into the encoder** | **59** | **3** |

- `lut3d` is the cost: about 19 of the 29 ms a frame. The graphics chip takes 4 ms for the table and both conversions.
- Against today's picture, before encoding: 0.3 of 255 off on average, no lean, 99.9% of brightness within 3, single pixels up to 20.
- Not measured: a whole set (heat), a watermark, HEVC, ProRes, other Macs.

## Global Constraints

- Never read from, write to or test against `~/.boothsync` or `~/.setcut`. Original recordings are never changed.
- No real people's pictures in the repo.
- Today's path stays, whole. It draws whatever the new one can't, and everything when the new one won't start.
- One encoder for the whole video. Pieces of either kind go into the same one.
- macOS 13 or later, Apple silicon. System frameworks only, ad-hoc signed like ffmpeg.
- The frames sent to `boothsync-color` are BT.709 in the usual range. **The drawing ffmpeg must be given `COLOUR_TAGS`**: without them a GoPro's full range goes through as it is, and the picture is 5 of 255 off.
- GitHub's Macs are virtual. With `CI` set nothing may need the graphics chip.

## Which pieces it draws

Color must stay before everything laid over it, or a fade would go through the table. So a piece qualifies when every cut in it has:

- one table or none: no areas, no color that changes over the cut, no detail tools;
- no fade and no flash.

A watermark is on every frame, so the program draws that itself, after the color. So does the black beside a picture saved with Fit: the table never touches it.

## Review Focus

1. A piece the new way next to one the old way: no jump in color at the join. Task 4.
2. The program dies or can't start halfway: the save finishes the old way, with no missing or doubled frames. Task 4.
3. Cancel: all three programs stop and nothing is left behind. Task 4.
4. A drive unplugged mid-save still fails and names the file. Task 4.
5. A save an hour long on a warm Mac: memory stays level. Task 6.

---

### Task 1: The program

**Files:** Create `desktop/native/color/main.swift`, `desktop/scripts/build-color.sh`. Test: `engine/tests/test_export_color_chip.py`

**Interfaces:** Produces `boothsync-color --size WxH --out yuv420p|yuv420p10|yuv422p10 [--box WxH+X+Y] [--mark file.png --mark-opacity 0..1] <frames>:<cube or -> ...`. It reads yuv420p10 from stdin and writes to stdout. `boothsync-color --check` exits 0 when it can run here.

- [x] Write the test: ramps and a color chart through `lut3d` and through the program, for each output format. Average under 0.5 of 255, 99.9% within 4. Skipped when `CI` is set or the program isn't built.
- [x] Run it: it fails, there is no program.
- [x] Write the program: tetrahedral lookup as `lut3d` does it, chroma on the left column, four frames in flight. A short read ends it with an error; a closed output ends it quietly.
- [x] Write the build script: `swiftc -O`, minimum macOS 13, into `build/bin`, signed ad hoc.
- [x] Run the test: it passes. Commit.

### Task 2: Watermark and black bars

**Files:** Modify `desktop/native/color/main.swift`. Test: same file.

- [x] Write the tests: a half-transparent mark against `mark_graph`'s own output, within the same limits; a boxed picture whose black stays exactly 16, with a table that lifts black.
- [x] Run them: they fail. Implement both. Run them: they pass. Commit.

### Task 3: Which pieces qualify

**Files:** Create `engine/src/boothsync/export/color_chip.py`. Test: `engine/tests/test_export_color_chip.py`

**Interfaces:** Produces `tables(chunk, looks, seq, folder) -> list[tuple[int, Path | None]] | None` (frames and table for each cut; None when the piece must go the old way) and `available() -> bool` (kept for the run of the engine).

- [x] Write a test for each rule above, one cut at a time: a table, no color, areas, color that changes, detail, a fade, a flash that began in the cut before.
- [x] Run them: they fail. Implement. Run them: they pass. Commit.

### Task 4: Into the save

**Files:** Modify `engine/src/boothsync/export/encode.py` (`OneEncoder.feed(cmd, through=None)`), `engine/src/boothsync/export/render.py` (`draw`). Test: `engine/tests/test_export_render.py`

- [x] Write the tests for Review Focus 1 to 4, with a stand-in program in Python so they run on GitHub too. For 2, a piece that failed partway can't be drawn again into the same encoder: the whole picture starts over the old way, as it does when the encoder fails today.
- [x] Run them: they fail. Implement. Run the engine suite: it passes. Commit.

### Task 5: Ship it

**Files:** Modify `desktop/package.json` (`dist`), `desktop/scripts/runtime-pack.js` (`EXTRA_INPUTS`), `desktop/scripts/smoke-engine.sh`, `desktop/README.md`. Test: `desktop/test/`

- [x] The smoke test runs `boothsync-color --check` from the packed app.
- [x] Repo mode finds the program too, and works without it.
- [x] `npm test` passes. Commit.

### Task 6: Measure, and decide

- [x] The full #014 at 4K, H.264, both ways, with the watermark. Then HEVC and ProRes, 60 seconds each.
- [x] Keep it if the full save takes at most three quarters of today's time and the picture limits hold on all three formats. If not, draw three pieces at once with ffmpeg only, and say so.
- [x] Write the numbers in `docs/verification.md` and `docs/STATE.md`.

## Not in this plan

Making the sound while the picture is drawn. It was done right after, in the same release.
