# Colour out of the app (step 7 of 8)

**Goal:** the grade reaches Premiere, Resolve, Final Cut and a finished file without being lost, halved or added twice.

**Spec:** `docs/superpowers/specs/2026-12-27-colour-design.md` §7, §8. Branch `feat/colour-out` on top of `feat/finer-colour`.

## Decided

- **Numbers or a file, never both.** Premiere imports three Lumetri numbers from XML (Temperature, Tint, Exposure), measured earlier. They carry a camera's match alone. Anything more is a `.cube`. More numbers are used only after each is seen to match in Premiere itself.
- **A `.cube` for each colour, not each camera.** Clips that look the same share one. A camera's most used colour has the plain name ("GOPRO 1 colour"); the others are numbered, and a clip that takes a numbered one says so in its own name in the editor.
- **Two folders, only when a camera filmed log or HDR:** "From camera original" (conversion and grade) and "On normal colour" (the grade alone, for an editor that already made the footage normal). A camera filmed in normal colour has the same file in the first folder only.
- **HEVC becomes 10-bit.** No fourth choice for it. H.264 stays 8-bit and stays the default.
- **ProRes 422 HQ** is a third Format, saved as `.mov` with uncompressed sound. Quality has nothing to choose there, so its row goes.
- **Graded clips:** one switch for the editors' files. Each cut is saved as graded ProRes with a second of handles and the timeline uses those, with no colour left to add. Its size and the disk's free space are said before it starts. Motion stays in the timeline, never baked in. Detail and light changes are in the picture, so the "only in the MP4" lines go when it is on.
- **HDR (HLG)** last, behind its own check: normal colour stays the default.

## Tasks

1. **Formats** (`export/render.py`, `api/export.py`, `project/models.py`, `ui`): pixel format by codec all the way through (`yuv420p`, `yuv420p10`, `yuv422p10`), encoder arguments, software fallback, size and time estimates, `.mov`. Tests: a rendered file's codec, depth, tags and sound; a dark ramp keeps more than 256 steps in HEVC; the table's answer within 1 of 255 in all three; a finished file in one format doesn't count as done in another.
2. **A file for each colour** (`colour_files.py`, `export/xmeml.py`, `export/fcpxml.py`, `common.py`): jobs from the sequence's own items. Tests: two sections and a light change give the right files; same colour, same file; two cameras with one name; the clip's name and note say its file; "On normal colour" after the conversion equals "From camera original"; Lumetri and a file never on one clip; nothing written when nothing differs.
3. **Graded clips** (new `export/graded_clips.py`): jobs, cancel, disk check, reuse by key, media swapped in the sequence. Tests: handles at the file's start and end; one item over two files; a still; the picture is the app's table; a cancelled job leaves nothing behind; originals untouched.
4. **HDR**: the grade's light past white kept, written as HLG BT.2020 10-bit HEVC. Tests: tags; normal white at 75% signal; an SDR reading of it close to the normal file. If the maths can't be shown right on real clips, it is left out and said so.
5. **Checks:** #014's copy: MP4 in each format against the app, the XML opened in Premiere with the files, all suites, a fresh review, docs, PR.

## Review focus

- A clip whose colour file is numbered but whose name the user has changed.
- Export with a full or slow disk during graded clips.
- Re-export after one small grade change: only changed clips made again.
- Footage already normal in Premiere (it converts some HDR and log itself).
- A project from before this step: its saved format still opens.
