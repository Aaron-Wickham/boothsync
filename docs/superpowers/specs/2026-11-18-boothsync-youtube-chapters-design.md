# BoothSync: YouTube chapters for the full set

Date: 2026-11-18. Status: approved by the user (2026-11-18: chapters "A" = one per song; names "your pick" = editable in the list).

Builds on: `2026-11-16-boothsync-design.md` §6.10 (export target 3, "YouTube chapters / tracklist text from track boundaries") and `2026-11-18-boothsync-premiere-export-design.md` (the Export step, its start and end handles, the sequence's frame grid). Voice, one-amber-per-screen and the Booth look: `DESIGN.md`.

## 1. Intent

The user renders the full set from Premiere and uploads it to YouTube. In the video's description they want the chapter list, so viewers can jump between tracks, and YouTube draws the chapter marks on the progress bar. Today they would have to work the times out by hand from Premiere's markers. BoothSync already knows where each song starts and where the video starts, so it can write the list, exactly matching the video Premiere renders.

## 2. Goals, non-goals, anti-goals

**Goals**
- On the Export step, a "YouTube chapters" list the user can copy in one click and paste into the YouTube description.
- The same list saved as a `.txt` beside the Premiere XML on each export.
- Every time matches the rendered video: chapter N starts on the same frame as the song's marker in the Premiere sequence.
- When YouTube's rules can't be met, say why in plain words and what to do about it.

**Non-goals**
- Uploading to YouTube, or writing the rest of the description.
- Chapters for the vertical clips (Reels and TikTok have no chapters).
- Looking up real track names from the audio (no track ID service; the app is offline).

**Anti-goals** (failure even if it "works")
- A time that is off from the rendered video (counting from the music instead of the video's Start, or a different rounding than the XML).
- A list YouTube silently ignores (fewer than 3 chapters, one under 10 s, not starting at 0:00) without the app saying so.
- A second place to name songs that drifts from the song map and the Premiere markers.

## 3. YouTube's rules (fixed)

- The first chapter starts at `0:00`.
- At least 3 chapters, each at least 10 s long.
- Times ascending, one per line: `M:SS Title`, or `H:MM:SS Title` once the time is an hour or more.

## 4. Approaches considered

1. **Computed by the engine, shown in the Export panel, written beside the XML** (chosen). The engine already has the effective analysis, the export's Start and the sequence's frame maths (`Builder.frame`), so the chapters come from the same numbers as the XML markers. The GET `/export` view carries the list; POST `/export/premiere` writes the `.txt`. Cost: the view grows a little.
2. **Computed in the UI from the song map.** The UI has the songs and the Start, but would have to copy the frame rounding and the fps choice (`default_project_fps`): two copies of the maths that must agree with the XML forever. Rejected: that is the anti-goal's main risk.
3. **Only a `.txt` beside the XML, nothing in the app.** Cheapest, but the user would open a file in Finder to copy it, and wouldn't see a problem (too few songs) until they're on YouTube. Rejected.

## 5. The design

### 5.1 What a chapter is

**One chapter per song** (the user's choice). Where the song map has the whole set as one song (#012 today), the user splits it into songs on the song map first; §5.3 says so.

- Source: `a.songs` of the effective analysis (the song map after the user's splits, merges and names), in time order.
- Title: the song's name (`song.name`), else `Song N`, exactly the Premiere marker's name (`music_markers` in `engine/src/boothsync/export/common.py`). One rule, used by both.

### 5.2 Times (builder's maths, fixed)

- Sequence frame of a song: `f = round((song.start − S) × fps)`, `S` = the export's effective Start (`effective(...).start`), `fps` = the sequence's (`project.settings.fps or default_project_fps(project)`), i.e. `Builder.frame`. The same number as the song's marker frame in the XML.
- Seconds in the rendered video: `f / fps` (real time; 29.97 is 30000/1001). Written as whole seconds, **rounded down**, so a chapter never starts after its song does (at most one second early).
- A song starting before frame 0 (the Start is after it) starts at `0:00`; a song starting at or after the End is left out.
- **First chapter at 0:00**: the first song's chapter is moved to `0:00` (covering the lead-in before the music, 15 s by default). No separate "Intro" chapter. (Claude's call: a 15 s room-sound lead-in is not something a viewer jumps to; cost: the first chapter starts a few seconds before its music.)
- **Too short**: after rounding, a chapter shorter than 10 s (to the next chapter, or to the video's end for the last one) is folded into the one before it (its line dropped), and a note names it. A first chapter under 10 s folds into the next one instead (which then starts at 0:00).

### 5.3 When the rules can't be met

- Fewer than 3 chapters after folding: the list is still shown and copyable, with a note: "YouTube needs at least 3 chapters to show them. Split the set into songs on the song map (Drops step) first." Nothing else is blocked; the export still goes.
- A folded short song: "“Song 4” is under 10 s, so it's part of “Song 3” here."
- No analysis or the export is blocked: the section isn't shown (the panel already says why it can't export).

### 5.4 In the Export panel

A section "YouTube chapters" after "Check the fades", before the export button (mockup: https://claude.ai/artifact/EcgQPcccHC7AfTRRhWv2hz, row "YouTube chapters for the full set": boards `P7Chapters` after an export, `P7ChaptersFew` with one song. The mockup shows the other sections collapsed only to fit the frame; the real panel keeps them as they are and scrolls).

- The list, in the mono face, one line per chapter, exactly the text that's copied.
- **Copy** (secondary button; the panel's amber stays Export to Premiere). On click, the text goes to the clipboard and a toast says "Chapters copied". If the clipboard is refused, the toast says "Couldn't copy. Select the list and copy it." and the list is selectable text.
- A one-line hint under the title: "For your YouTube description. Times count from the video's Start."
- The notes from §5.3, quiet (`muted`), above the list.
- **Names are editable here** (the user's choice): beside each time, the title is a text field showing the song's name, with `Song N` as its placeholder when it has none. Saving (blur or ↵; Esc puts back the saved name) sends the song map's own rename (`edits.renameSong` → `rename_song` override, the same edit the song map's Name field runs), so the name is the song's everywhere: song map, Premiere markers, clip names, the next export. It is one step on the app's shared Undo / Redo. Blank = back to `Song N`. Each field's accessible name is "Chapter at 4:52 name". While the engine is away or the edit queue is read-only, the fields are disabled with the panel's existing reason. The copied text and the `.txt` use the saved names.
- The list follows changes live (moving Start changes every time), from the same GET `/export` view the panel already refetches.
- Keyboard: Copy is a normal button in tab order; no new shortcut.

### 5.5 The file

- POST `/export/premiere` also writes `<the XML's name without .xml> YouTube chapters.txt` in the same folder, same exclusive-create rule as the XML, UTF-8, one line per chapter, a trailing newline.
- Written even when the rules aren't met (it is what the panel shows); the answer's `warnings` gains the §5.3 note in that case.
- The `.txt` name is always derived from the XML's (`chapters_name(xml_path)`), so nothing new is stored in the project: after a reload the panel's export result (shown while `view.done`) still names it. (Claude's call; cost: none, `LastExport` is unchanged.)
- If the XML is written but the `.txt` can't be, the export still succeeds and `warnings` says "Couldn't save the YouTube chapters file. Copy them from the panel." (Claude's call: the XML is the main product.)
- The export result in the panel adds a line: "and its YouTube chapters beside it (… YouTube chapters.txt)", with the same Show in Finder (which reveals the XML; the `.txt` sits beside it).

### 5.6 Engine shape

- New `engine/src/boothsync/export/chapters.py`: `chapters(project, a, settings) -> Chapters` (pure, no files): `lines: list[{frame, seconds, time, title, song_t}]` (`song_t`: a time inside the song, for the rename op; `time`: the `M:SS` text), `text: str`, `ok: bool`, `notes: list[str]`. Unit-tested on its own (rounding, 0:00, folding, an hour+ set, a Start after the first song, 29.97 vs 25 fps).
- `music_markers` and `chapters` share one `song_title(song, n)` helper in `common.py`.
- GET `/export`: `chapters` in the view when status is `ready` (null otherwise).
- UI types: `ExportView.chapters`, `ExportResult.chapters_path`.

## 6. Constraints

- Offline, local; nothing sent anywhere.
- No change to the XML itself.
- Tests: engine `uv run pytest -q`; UI `npx vitest run && npx tsc -b && npm run build`.

## 7. Checked by eye

- On a copy of #012 (never the original): the list in the panel, Copy, the `.txt` beside the XML.
- In Premiere Pro 2026 (scratch project, trashed after): each chapter's time lands on its song marker (within the second rounded down).

## 8. Settled with the user

1. A chapter is a song (option A). Splitting songs stays on the song map.
2. Names can be typed in the chapters list and save as the song's name everywhere.

## 9. Left to the builder

- Exact CSS, using the Export panel's existing section classes.
- Test names and fixtures.
