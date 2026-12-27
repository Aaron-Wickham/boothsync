# One colour engine (step 3 of the colour plan)

Spec: `docs/superpowers/specs/2026-12-27-colour-design.md`, section 3. Nothing about a grade looks different after this, except where the app was wrong before (last section).

- [x] `grade.py`: a picture's whole colour (log, match, look) as one value, one key and one 65-point table
- [x] `media/color.py` `apply_cube`: tetrahedral, as ffmpeg's `lut3d` and the app's chip do it
- [x] The export writes that table for every graded item; the 1D match file and the 33-point grade go
- [x] `GET /colour/cube/{rec}` answers the same table as 16-bit floats, with the match and look in it
- [x] The app draws every camera through it; the SVG filters over the videos go; held frames come graded from the engine
- [x] `media/working.py`: every kind of footage to one wide linear space and back, exact with no grade (used from step 4)
- [x] Tests: preview against export on one frame (average under 1, 99% under 2, Delta E 76); the new table against
      the old path within 1/255 on average; round trip within 1/255
- [x] App walk on #014's copy, one camera playing with a look on: no dropped frames in 8 s, the picture within 0.25 of 255 of the table on average
- [ ] App walk: three cameras playing at once with the table. Goes to step 4, where that screen is
- [ ] 33 points while a control is dragged. Goes to step 4, with the controls

## What did change on screen
- Every JPEG the engine writes (project pictures, posters, held frames, clip pictures) had slightly wrong colours: written as Rec.709, read as Rec.601. Right now.
- Sync and the clips' previews show the match and the look too.
- An export opens each cut about 0.16 s slower (the table is bigger): about a minute over 400 cuts, shared between the workers.
