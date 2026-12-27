# Right colour in: implementation plan

**Goal:** every file is read in its right colour or BoothSync asks, and the preview shows what the export makes.
**Spec:** docs/superpowers/specs/2026-12-27-colour-design.md, sections 1, 2 and 10 (step 1). Approved 2026-12-27; carried out in one session, test first.

## Constraints
- Order: the user's choice, the maker's own data, standard tags, then a question. A picture guess is only the likely answer to that question.
- Projects made before this keep their export until the user says yes. Fixes to the preview alone apply by themselves.
- Original recordings are never written to. `project/models.py` and `ui/src/api/types.ts` change together.

## Measured first (48 moments of #014, half to fit and half to score; lower is closer)
| Pocket 3 to GOPRO 1 | Distance |
|---|---|
| Read as Normal, no match (today) | 18.1 |
| Read as D-Log M, no match | 21.9 |
| Read as D-Log M, today's match | 25.9 |
| Read as D-Log M, new fitting, today's four controls | 17.4 |

Today's match makes the corrected camera worse, so the new fitting moves here. It keeps temperature, tint, exposure and contrast, which Premiere already takes. Gamma and saturation gained at most 1.0 and wait for step 5.

## Tasks
1. **DJI's own note.** `camera_notes`: `dji_mode` from the first packet of the `djmd` track. Known schema only (`dvtm_PP-101.proto`); any other schema or code is a question.
2. **Match version 2.** `ColourMatch.version` (1 for saved projects, 2 when it is turned on now). `colour_match.fit_moments(ref, cam)`. A white wall in room light still decides the white balance. Never worse than no match on the moments read.
3. **One tap.** `PUT /colour/cameras/{id} {profile, match?}`; the notice's button adds the colour and the match together.
4. **Preview against export.** `tests/test_preview_is_export.py`: patches through both paths for 709, full range, untagged HD and SD, log, HLG, PQ, BT.2020 and P3. Average Delta E 76 under 1, 99% under 2.
5. **Flat HDR previews, wide SDR, untagged files.** Fixes 1, 5, 9. Previews say they are normal video and are coloured live. Old HDR previews are made again by themselves.
6. **D-Log 2,** approximate.
7. **The question.** `MediaInfo.color_ask`; camera state `ask`; "Check" on the camera, one line on Export.
8. **Files that can't be used.** Named with what to do (6); a cut-off file is found at import (7).
9. **Docs, all checks, a walk through the real app on the #014 copy, pull request.**

## Review focus
- Two clips of one camera filmed in different modes.
- A `djmd` track that is cut short, huge or from another model.
- A project from before with Match colour already on: same numbers as before.
- Drag in only unsupported files; drag in a mix.
- A short clip (under 2 s) must not be called cut off.
