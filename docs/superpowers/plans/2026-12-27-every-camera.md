# Every camera: implementation plan

**Goal:** footage from every major maker imports, shows and exports in its right colour, or says exactly what to do instead.
**Spec:** docs/superpowers/specs/2026-12-27-colour-design.md, sections 1, 2 and 10 (step 2). Approved 2026-12-27; one session, test first.

## Constraints
- Curves come from published maths only. Makers' own colour files are never shipped.
- No formula in the open: marked approximate. Nothing but GP-Log (HERO13) and D-Log M (Pocket 3) has been checked on a real clip, and the app says so.
- Older projects open and export as before. `project/models.py` and `ui/src/api/types.ts` change together.

## Tasks
1. **Curves.** `log_curves.py`: slog3_sg3 (S-Gamut3), clog, nlog, flog, flog2, flog2c, bmd5, apple_log2, samsung_log (from its paper's table: approximate), llog, logc3, logc4, log3g10, ilog and omlog (no open formula: generic, approximate). Each checked against `colour-science` or the maker's table at five values.
2. **Which one.** Names in tags and notes; Sony's gamut (`CaptureColorPrimaries`); notes in the small XML beside a clip; Apple Log 2.
3. **The picker.** Maker first, then that maker's curves. "Not tested with this camera yet" until a real clip is checked.
4. **Files.** MXF in. ProRes RAW, CinemaDNG and other RAW refuse by name with steps. Dolby Vision 8.4 as HLG, 8.1 as HDR10, 5 refuses.
5. **Pictures.** Pixel shape (`pixel_aspect`; width is the shown width), interlaced (`bwdif`, one frame per frame), AV1 through the Mac's own decoder everywhere an original is read, or a refusal where this Mac has none.
6. **DJI's split files** joined: next number, same format, starts within 2 s of the end, first part at DJI's size limit. On #014 the parts are 5 ms apart.
7. **PQ** table at 65 points.
8. **Colour files.** `.cube` 3D, 1D and both, any range; `.3dl`, `.csp`, `.clf`, `.look`, Hald PNG. Kept as a plain 3D `.cube`.
9. **Encoder.** H.264 and HEVC say plainly when the Mac's encoder fails and there is no other; the software path only where ffmpeg has it.

## Review focus
- A maker's curve in a full-range and in a video-range file.
- An anamorphic clip filmed upright; an interlaced clip whose rate reads as its field rate.
- Two DJI clips filmed one after the other that are not parts of one.
- A colour file that is cut short, huge, or a picture that isn't one.
