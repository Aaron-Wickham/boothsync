# Colour step 8: areas, hue curves, easing

**Goal:** Grade a part of the picture, move colours along a hand-drawn curve, and ease a cut's colour from its start to its end.

**Spec:** `docs/superpowers/specs/2026-12-27-colour-design.md`, sections 4 and 10. BRAW needs Blackmagic's SDK, which is a download, so it waits for Aaron's OK.

## How it is drawn
- An area is an oval, a rectangle or a gradient in the **camera's own picture** (shares of its width and height), so it moves with a zoom. It holds the ten Light and Colour controls.
- Each area has a table of its own: the picture's whole colour with the area's moves added. Each is mixed over the ones before it by its mask, so where two overlap the later one is on top and the log's full light is there for each. (First built as `base + sum(mask x (table - base))`: a saturation of 0 over another area then left the opposite colour.)
- The app (WebGL) and the export (ffmpeg `maskedmerge`, `mix`) use the same formula and the same mask, written twice: `engine areas.weight` and `ui/src/lib/areas.ts`.
- A hue curve is part of the table. It wraps round, and greys are left alone.
- A cut that eases has two tables, start and end, mixed by how far through the cut it is.

## Tasks
1. Engine: `Area` in the grade, `areas.py`, tables, `look_filters`, stills, thumbnails, notes for editors. Test: ffmpeg's picture against numpy's formula, still and under a moving zoom.
2. App: tables with areas, the mask in the shader, an Areas tool, a shape to drag on the picture.
3. Hue curves, both sides.
4. Easing on This cut, both sides.
5. Review, all suites, #014's copy in the app, docs, pull request.

## Review focus
- An area on a camera whose cut zooms: the mask must follow every frame.
- An area with nothing set yet: kept, and draws nothing.
- Areas in `.cube` files: left out, and the export says so.
- Vertical clips and thumbnails crop the picture: the area stays on the same spot of it.
- Dragging a shape must not ask the engine for tables.
