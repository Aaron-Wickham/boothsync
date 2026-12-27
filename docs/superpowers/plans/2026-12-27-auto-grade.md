# Auto grade (step 5 of the colour plan)

Spec: `docs/superpowers/specs/2026-12-27-colour-design.md`, section 5. Branch `feat/auto-grade`, on top of `feat/colour-step`.

**On for everyone since 1.0.16.** `BOOTHSYNC_AUTO_GRADE=0` takes it away.

## What is built here, and what waits
- Here: one steady grade per camera, the reference and how to change it, hand changes kept, undo, Remove.
- Step 6: a second grade at a lasting light change, and the Light row.

## Decisions
- **What it writes:** ordinary Light settings on each camera (`Project.grade.cameras`), and beside them what it wrote (`Project.grade.auto`). A control that no longer matches what it wrote was changed by hand: it is kept, counted, and offered for replacing.
- **What it reads:** moments of the music from every camera, from the preview or else the camera's own file, kept in the project's `analysis/colour/`. Moments before and after the music only say what white is.
- **White balance** moves only where there is ordinary light to judge by.
- **Match colour** is turned off in the same change, as Auto grade does its work, and comes back with Remove. A set matched before keeps its switch until then.
- **The whole set's grade** isn't looked at: it goes on top. Counting it in would take back what the user chose for the set.
- **Under a look**, saturation is held on the camera the others match. The others may move theirs, to match it before the look goes on.
- **Two cameras that filmed together for a part of the music** get extra moments from that part.
- **Remove**, not Undo, on the block: Undo belongs to the last thing done, and this can be pressed days later.
- **States:** others match this, matched, brightness matched, graded on its own, needs a look.

## Tasks
- [x] Solver, `auto_grade.py`: make one camera look good, fit the others to it, limits for each control
- [x] Sampling, `colour_samples.py`: frames, faces, white walls, kept on disk
- [x] Saved state and API, `api/auto_colour.py`: grade, remove, put back a state
- [x] The tools keep the colour of LED light (found by grading #014, fixed in the Colour step's branch)
- [x] A camera without a preview is matched from its own files; a match is kept between starts
- [x] The block in the Colour panel, with its undo steps; DESIGN.md
- [x] App walk on #014's copy at 1440×900 and 1100×700
- [x] The blind ranking. Aaron left the pick to Claude, which ranked the 20 moments with the order hidden: Auto grade 18, original 1, same 1. It needed 15. None of the strongly colored light turned white in the 30 club pictures, but it came out 10 to 25% less strong. Not compared with Premiere's Auto.
