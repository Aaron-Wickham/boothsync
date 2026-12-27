# Camera rows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** camera rows only where they help: use and switching in Cuts, one row for problems elsewhere.

**Architecture:** `lib/cameraRows.ts` holds the maths (problems, spans in use). `Timeline` gets `cams: "use" | "problems"` and moves the hidden rows' height to Music, so its total height and the picture never change. `CameraUse.tsx` and `CameraProblems.tsx` draw the two forms.

**Tech Stack:** React, TypeScript, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-27-colour-design.md`, section 9.

## Global Constraints
- A plain click on a row still moves the playhead. Only "Use {camera}" switches, through `actions.setCamera` (locks the cut, one undo step).
- A gap counts from 0.5 s, inside the music only. A camera with a file still to line up says that, not a gap.
- Labels whole or not at all. Values from tokens.css. DESIGN.md changes with the code.
- Saved row sizes and folds are kept.

## Review Focus
- A camera split into back-to-back files: no gap shown.
- The music file runs longer than the music: cameras stopped after the last song are not a problem.
- Two cameras missing at once: one line that says how many, all of them in the tooltip.
- The cut can't change now (saving, stale, engine away): no Use button.
- Dragging the Music row on Drops: the height saved must not include the borrowed room.

### Task 1: maths, `ui/src/lib/cameraRows.ts` + test
Produces `cameraProblems(lanes, span): CameraProblem[]`, `toLineUp(lanes)`, `inUse(shots, cameraId)`, `camerasPx(sizes, ids)` (in laneSizes).
- [ ] failing tests, code, passing tests, commit
### Task 2: rows, `Timeline.tsx`, `Lane.tsx`, `CameraUse.tsx`, `CameraProblems.tsx`, `TrackHead.tsx`, `app.css`
- [ ] failing tests (Drops has no lanes and Music is taller by the same px; Cuts shows use; Use switches; click seeks), code, passing tests, commit
### Task 3: screen, docs, real app
- [ ] `TimelineScreen` passes the mode; DESIGN.md, USER-GUIDE.md, STATE.md; full UI checks; Electron at 1440×900 and 1100×700; pull request
