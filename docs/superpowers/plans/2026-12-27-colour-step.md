# The Colour step (step 4 of the colour plan)

Spec: `docs/superpowers/specs/2026-12-27-colour-design.md`, sections 4, 6 and 8. Branch `feat/colour-step`, on top of `feat/one-colour-engine`.

## What is built here, and what waits
- Here: the step itself, Whole set and Camera levels, Look, Light, Wheels, Curves, Colours, colour files as looks, scopes, Before / After / Split, copy and paste, the export carrying all of it.
- Step 5: Auto grade. Until then its place holds Match colour, moved from Export.
- Step 6: Section and This cut, the Light row, Detail, presets, "Already graded". Not shown before they work.
- Step 7: basic Lumetri numbers for a grade. Until then a graded camera gets a `.cube` and no Lumetri.

## Decisions
- **Saved:** `Project.grade = {version, all: Grade, cameras: {id: Grade}, looks: {id: ColourLook}}` (`project/grading.py`), left out of the file when empty, so older projects and their exports don't change. `ColourLook` gains `name: "file"` with `file: id`; `Project.colour_files` lists `{id, name, made_for}`. The files are kept in the project's `colour/` folder, the original beside the table made from it.
- **Order:** conversion, match, light tools, picture, curves, look or colour file. With no grade the table is exactly step 3's, and the first touch of a control doesn't jump.
- **A colour file made for log** takes the place of the conversion: the light is written in the log the file expects, then the file is used. Match and tools still work, before it.
- **Undo:** one settings step per change (`lib/settingSteps.ts`). A drag is one change.
- **Dragging:** the control draws a draft, `POST /colour/draft`, a 33-point table that is never saved. Letting go saves and gets the 65-point one.
- **Before** is the footage converted and nothing else.

## Tasks
- [x] Tools and what is saved: `grade_tools.py`, `project/grading.py`, with tests
- [x] `grade.py`: `Look` carries the grades and the file; the table, its key and `VERSION`; `working.into` from a picture already matched
- [x] Project model, `ui/src/api/types.ts`, and every fingerprint in `api/export.py` that says "changed since your last export"
- [x] Colour files: add one or a folder, made for (read, then changeable), remove, `media/log_curves.py` run backwards for log files
- [x] API: `PATCH /colour/grade`, `PATCH /colour/look` with a camera, `POST /colour/draft`, `GET /colour/before/{rec}`, `POST /colour/files`, `POST /colour/white`, `GET /colour/export.cube`
- [x] Every way out: MP4, clips, posters, stills, clip pictures, the `.cube` files beside an editor's file, and no Lumetri on a graded camera
- [x] The controls: slider with a number while dragging, wheel, curve, colour swatches, each usable from the keyboard
- [x] Scopes, 15 times a second, slowed before playback is
- [x] The step: route, trail, tour, Next buttons, stage, panel; Export keeps one line and a link; DESIGN.md
- [x] App walk on #014's copy at 1440×900 and 1100×700: three cameras with a grade and a scope, no dropped frames, a drag drawn within 50 ms; the saved MP4 against the app

## Easy to get wrong
- Undo after a camera is removed: its grade goes with it, and the step says so.
- A colour file whose copy is gone: the look is left off and named, never a failed export.
- Two windows: a grade saved in one shows in the other.
- A grade typed out of range is held at the end, not refused.
- Curves dragged past each other, or 16 points on one curve.
