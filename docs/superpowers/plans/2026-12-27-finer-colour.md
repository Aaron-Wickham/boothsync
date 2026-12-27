# Finer colour control (colour step 6)

**Goal:** grade a section or one cut, sharpen and finish the picture, keep grades as presets, and follow lasting light changes.

**Spec:** `docs/superpowers/specs/2026-12-27-colour-design.md` §4, §5 (light changes), §6 (Already graded), §8.

Built in three parts, each with its own tests and commit, on `feat/finer-colour` on top of Auto grade.

## Decisions
- **Order:** whole set, camera, section, cut. Light, Wheels, Curves and Colours add up. Look: the narrowest level that has one wins.
- **A cut's grade is kept on the cut** (`Shot.grade`, `Shot.look`) and locks it, as its own Motion does. A re-cut, a re-sync and a joined cut then treat both the same way (`edit/picture.py`).
- **A section's grade is kept by a time inside the section** (`SectionGrade.t`), as Motion's is, so moving the section's edge keeps it. It applies to every camera in the section.
- **A cut belongs to the section its middle is in.** One cut never changes colour half way, except at a lasting light change.
- **One place adds it up:** `grade.cut_colour(project, parts, start, end, grade, look)` says what a cut's section and the cut itself add; `camera_look(…, more)` puts that over the camera's. Pictures outside the cuts pass nothing.
- **The app gets only what differs:** `grade.sections` and `grade.cuts` in the colour view, each with its start, end and tables per recording. `placeColours` (`ui/src/lib/liveColour.ts`) lays them over the cuts on screen by the export's rule. A set without any sends and loads nothing new.
- **A vertical clip reads the set's colour as it is now:** its cut takes the colour of the set's cut its middle is in, when that shows the same camera. Nothing is copied into the clip.
- **Nothing saved before changes:** no section or cut grades gives the same export fingerprint and the same bytes.

## Part 1: Section and This cut
- Models `SectionGrade`, `Shot.grade`, `Shot.look`; `cut_colour`; `ClipItem.colour` (what its section and cut add) for `project_looks`; `saved_state` with both.
- `api/colour.py`: `put_grade`, `set_look`, `draft` and `pick` take `section_t` or `cut_t` beside `camera_id`, one of the three at most. A cut's undo sends its earlier lock back.
- Editor exports: a graded camera's `.cube` can't hold a section's or a cut's grade. Until step 7 writes one per clip that differs, Export says so in one line.
- UI: the level row has four choices. Section and This cut follow the playhead, name the section or the cut, and show a dot where one is graded. The picture, drafts and Split use the cut's own table.
- Vertical clips and posters use the colour of the cut they show.

## Part 2: Detail, presets, Already graded
- Detail: sharpen, less noise, grain, fade, vignette. Kept per level like Light. Fade goes in the table; the other four are drawn once in the app's shader and once in the export's ffmpeg filters, and a test compares the two pictures.
- Presets are kept in the app, not the project: name, use, rename, remove.
- Already graded, per clip on Import and in the Colour panel: no conversion, and Match and Auto grade move its brightness only.

## Part 3: Light changes
- Found from the moments Auto grade already samples, plus closer ones around a change. A change counts when it lasts 20 seconds or more. A strobe, a blackout or one coloured wash does not.
- The Light row shows each stretch. A stretch can be moved, joined or removed.
- Auto grade gives each camera one grade per stretch. Off with Auto grade until the blind test passes.

## Most likely to go wrong
1. Undo after a re-cut puts a grade on a cut that is gone: the step is let go, as Motion's is.
2. Two clips of one camera with different cuts share a table: tables are named by what they draw, never by recording.
3. A section with no name, or a cut outside every section: Section says there is none here and can't be used.
4. A split screen or a held frame inside a graded cut takes the cut's look.
5. Playing across a graded cut must not blink: the next cut's table is loaded before it.

## Checked before the pull request
Engine, UI and desktop suites; a graded MP4 of #014's copy against the app's picture at a set, camera, section and cut grade; the real app at 1440×900 and 1100×700 with long names; a review by a fresh reader.
