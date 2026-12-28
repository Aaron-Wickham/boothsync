# YouTube Chapters Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Export step shows the full set's YouTube chapter list (one per song, names editable), copies it in one click, and writes it as a `.txt` beside the Premiere XML.

**Architecture:** A pure engine function computes the chapters from the effective analysis and the export's Start/End on the XML's own frame grid. GET `/export` carries it; POST `/export/premiere` writes the `.txt`. The UI's Export panel renders it, copies it, and renames songs through the song map's existing edit queue.

**Tech Stack:** Python 3 / FastAPI / pydantic (engine, `uv run pytest`), React 19 + TypeScript + vitest (ui).

**Spec:** `docs/superpowers/specs/2026-11-18-boothsync-youtube-chapters-design.md`

## Global Constraints

- Frame of a song: `Builder(project, fps, eff.start).frame(song.start)`; `fps = project.settings.fps or default_project_fps(project)`; `eff = effective(settings, limits(project, settings, a.music_span), a.music_span)`. Same as `full_set_sequence` (`engine/src/boothsync/export/full_set.py`).
- Seconds in the video: `frame * fps.den / fps.num`, floored to whole seconds.
- Line format: `M:SS Title` under an hour, `H:MM:SS Title` at an hour or more; first line `0:00`.
- Title: `song.name or f"Song {n}"` (n = 1-based index in time order), one shared helper with `music_markers`.
- Copy (verbatim): section title "YouTube chapters"; hint "For your YouTube description. Times count from the video's Start."; button "Copy"; toast "Chapters copied"; clipboard failure toast "Couldn't copy. Select the list and copy it."; few note "YouTube needs at least 3 chapters to show them. Split the set into songs on the song map (Drops step) first."; folded note `“{short}” is under 10 s, so it's part of “{kept}” here.`; txt failure warning "Couldn't save the YouTube chapters file. Copy them from the panel."; result line "and its YouTube chapters beside it" followed by the `.txt` file name in mono.
- `.txt` name: XML path with `.xml` replaced by ` YouTube chapters.txt`; exclusive create; UTF-8; trailing newline.
- Voice and one amber per screen: `DESIGN.md`. Copy is a secondary button.

## Review Focus

1. Start moved after the first song starts (song before frame 0) → that song is the 0:00 chapter, no negative time. Test in Task 1.
2. A set past one hour → `1:02:03` lines, and earlier lines stay `M:SS`. Test in Task 1.
3. 25 fps vs 29.97 fps → seconds from real time, not frame/30. Test in Task 1.
4. Renaming to blank → back to `Song N` (placeholder), op name null. Test in Task 3.
5. The `.txt` can't be written (name taken by a folder / permission) → export still 200, warning added. Test in Task 2.

---

### Task 1: Engine chapters computation

**Files:**
- Create: `engine/src/boothsync/export/chapters.py`
- Modify: `engine/src/boothsync/export/common.py` (add `song_title`, use it in `music_markers`)
- Test: `engine/tests/test_export_chapters.py`

**Interfaces:**
- Produces:
  - `common.song_title(song, n: int) -> str` — `song.name or f"Song {n}"`.
  - `chapters.ChapterLine` (pydantic): `frame: int, seconds: int, time: str, title: str, song_index: int, named: bool` (`named`: the song has its own name).
  - `chapters.Chapters` (pydantic): `lines: list[ChapterLine], text: str, ok: bool, notes: list[str]`.
  - `chapters.chapter_list(project: Project, a: EffectiveAnalysis, settings: ExportSettings) -> Chapters` (raises `ValueError` like `effective` when the music is too short).
  - `chapters.fmt_time(seconds: int, long: bool) -> str`.

Algorithm (not determined by the tests alone):
1. Songs sorted by start; for each, frame `f = max(0, b.frame(song.start))`; drop songs with `f >= duration` (`duration = b.frame(eff.end)`). The first kept song gets `f = 0`.
2. Seconds `s = (f * den) // num`.
3. Fold: walk in order; a chapter whose length (next chapter's seconds, or `duration*den//num` for the last) is < 10 is removed — the first chapter folds forward (the next one takes 0), any other folds into the one before; each removal adds the folded note with both titles; repeat until stable.
4. Format each line by its own value: `fmt_time(s, s >= 3600)` (`H:MM:SS` only at an hour or more).
5. `ok = len(lines) >= 3`; if not ok, add the few note (after any folded notes). `text = "\n".join(f"{time} {title}") + "\n"`.

- [ ] **Step 1: Write the failing tests** in `engine/tests/test_export_chapters.py` (build fixtures like `engine/tests/test_export_full_set.py` does; reuse its helpers if importable):
  - `test_first_chapter_is_0_00_and_times_count_from_start`: Start 15 s before music at 29.97 fps, songs at music+0, +292.4, +571.0 → times `["0:00", "4:52"...]` computed as `floor(round((t-S)*fps)/fps)`; titles `Song 1..3`; `ok`.
  - `test_named_song_uses_its_name_and_markers_agree`: song 2 named "Closer" → line title "Closer"; `music_markers` song marker names equal the chapter titles and frames equal `lines[i].frame` for every non-first chapter.
  - `test_fewer_than_three_not_ok_with_note`: one song → one line `0:00 Song 1`, `ok is False`, notes == [few note].
  - `test_short_song_folds_into_previous`: song 3 lasts 8 s → removed, note `“Song 3” is under 10 s, so it's part of “Song 2” here.`
  - `test_short_first_song_folds_forward`: song 1 lasts 6 s after Start → line 0 is `0:00 Song 2`.
  - `test_start_after_first_song_start`: Review Focus 1.
  - `test_past_an_hour`: Review Focus 2 → e.g. `"1:02:03 Song 9"`, and `"59:59"`-style lines below an hour.
  - `test_25_fps_real_seconds`: Review Focus 3.
  - `test_text_has_one_line_each_and_trailing_newline`.
- [ ] **Step 2:** `cd engine && uv run pytest -q tests/test_export_chapters.py` → FAIL (module missing).
- [ ] **Step 3:** Implement `song_title`, refactor `music_markers` to use it, implement `chapters.py`.
- [ ] **Step 4:** `uv run pytest -q tests/test_export_chapters.py tests/test_export_full_set.py` → PASS.
- [ ] **Step 5:** Commit `Chapters: compute the YouTube chapter list on the XML's frame grid`.

### Task 2: Export API — view and `.txt`

**Files:**
- Modify: `engine/src/boothsync/api/export.py`
- Test: `engine/tests/test_api_export.py` (or the existing export API test file; find it with `grep -l "export/premiere" engine/tests`)

**Interfaces:**
- Consumes: `chapter_list(project, a, settings) -> Chapters` (Task 1).
- Produces:
  - GET `/export` view key `chapters`: `Chapters.model_dump(mode="json")` when `status == "ready"`, else `null`.
  - POST `/export/premiere` answer: `{path, warnings, chapters_path: str | null}`.
  - `chapters_name(xml_path: Path) -> Path` in `export.py`.

- [ ] **Step 1: Failing tests:**
  - `test_view_has_chapters_when_ready`: ready view's `chapters.lines[0].time == "0:00"`, `text` ends with `"\n"`; a blocked view has `chapters is None`.
  - `test_premiere_writes_chapters_txt_beside_xml`: answer `chapters_path == path[:-4] + " YouTube chapters.txt"`; file content equals the view's `chapters.text`.
  - `test_chapters_txt_failure_is_a_warning`: monkeypatch the writer to raise `OSError` → 200, `chapters_path is None`, warning text exact (Global Constraints).
  - `test_too_few_chapters_warns_on_export`: one-song fixture → the few note is in `warnings`, the `.txt` still written.
  - `test_rename_song_changes_the_chapter_title`: PATCH analysis overrides `rename_song` → GET view's title changes (proves no caching).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement: compute in `_view` after `status = "ready"`; in `write_premiere` write the `.txt` with `open(path, "x")` after the XML (a `FileExistsError` or `OSError` → warning, `chapters_path None`); append `chapters.notes` that are the few note to `warnings` when `not ok`.
- [ ] **Step 4:** `uv run pytest -q` (whole engine suite) → PASS.
- [ ] **Step 5:** Commit `Export: chapters in the view and a .txt beside the XML`.

### Task 3: Export panel — YouTube chapters section

**Files:**
- Modify: `ui/src/api/types.ts` (`ExportView.chapters: Chapters | null`, `ExportResult.chapters_path?: string | null`, types `ChapterLine`, `Chapters` mirroring Task 1)
- Create: `ui/src/components/ExportChapters.tsx`
- Modify: `ui/src/components/ExportPanel.tsx` (render the section after "Check the fades"; result line), `ui/src/screens/TimelineScreen.tsx` (pass `onRenameSong` and `renameOff`)
- Modify: `ui/src/styles/*.css` where `.export-section` lives (list box: mono, selectable, `--bg` well)
- Test: `ui/src/screens/ExportPanel.test.tsx`

**Interfaces:**
- Consumes: GET view `chapters` (Task 2); `edits.renameSong(a: AnalysisData, index: number, name: string): Edit` and `map.edit(e: Edit)` from `useSongMapEditing` (existing); `useToast()` (existing).
- Produces: `ExportChapters({ chapters, onRename, off }: { chapters: Chapters; onRename: (songIndex: number, name: string) => void; off: string | null })`; `ExportPanelProps` gains `onRenameSong?: (songIndex: number, name: string) => void` and `renameOff?: string | null`.

Behaviour: section `export-section export-chapters` with `<h3 className="side-sub">YouTube chapters</h3>`, hint, Copy button (`Button` secondary, sm) → `navigator.clipboard.writeText(chapters.text)` then toast; notes as `<p className="muted">`; list as `<ol aria-label="YouTube chapters">`, each `<li>` = mono time + a name input (reuse the song map's `NameField` behaviour: save on blur/↵, Esc restores, value = the song's own name or "" when `named` is false, placeholder = `Song N` title, `aria-label="Chapter at {time} name"`, disabled with `aria-describedby` the `off` reason). The export result (shown when `done`) adds the result line with `fileName(chapters name)`, derived in the UI as the last export's path with `.xml` → ` YouTube chapters.txt`.

- [ ] **Step 1: Failing tests** in `ExportPanel.test.tsx` (mock view with 3 lines):
  - `shows the chapters list in order with times and names`.
  - `Copy puts the exact text on the clipboard and says so` (stub `navigator.clipboard.writeText`; toast "Chapters copied").
  - `a refused clipboard says to copy by hand` (writeText rejects → toast text exact).
  - `renaming a chapter runs the song map's rename` (blur with "Closer" → `onRenameSong(1, "Closer")`); `blank name → onRenameSong(1, "")` (Review Focus 4; `edits.renameSong` turns "" into null — already tested in `songMapEdit.test.ts`).
  - `one chapter shows the few note; Copy still works`.
  - `after export the result names the chapters file`.
  - `Copy is not amber: the panel still has one primary`.
  - In `TimelineScreen` wiring: an integration test on the Export step that blur-renaming calls `api.patchOverrides("p1", [{ op: "rename_song", t: <mid of song 2>, name: "Closer" }])`.
- [ ] **Step 2:** `cd ui && npx vitest run src/screens/ExportPanel.test.tsx` → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** `npx vitest run && npx tsc -b && npm run build` → all PASS.
- [ ] **Step 5:** Commit `Export panel: YouTube chapters, Copy and names`.
