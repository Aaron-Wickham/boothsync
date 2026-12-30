# Verified on real sets

What was measured on real recordings as each part of BoothSync was built, newest at the bottom. Sets #012 and #013 are two ~33-minute DJ sets filmed on two GoPro HERO13 Blacks. Numbers are as measured at the time; later changes are in the pull requests, not back-filled here.

**Set #012** (2026-11-16, Apple M5, 24 GB): 2 × GoPro HERO13 Black, 5312×2988 HEVC 8-bit 29.97 fps, ~33 min single files; master `#012 Master.wav` 48 kHz / 24-bit, 31:36.

- Media detection: 16:9, 29.97 fps, 8-bit, Standard color, HERO13 Black — all correct.
- Proxies: ~4.6× realtime per stream on an idle machine (2 run in parallel, ~6.7× combined); about 20 min for this set while tests were also running.
- Sync (engine, 63 check windows each): Cam 1 offset −64.680 s, drift −17.84 ppm, confidence 0.95; Cam 2 −60.720 s, +25.89 ppm, confidence 1.00. Both status "Synced".
- Independent check (20 s windows, separate correlation code, via `/audio`):

  | Camera | ~0:40 | ~15:40 | ~30:50 |
  |---|---|---|---|
  | Cam 1 | +5.8 ms (0.17 f) | +0.7 ms (0.02 f) | +0.9 ms (0.03 f) |
  | Cam 2 | −1.8 ms (0.05 f) | +2.0 ms (0.06 f) | −1.9 ms (0.06 f) |

  Every point is under one frame (33 ms at 29.97 fps).
**Set #013** (2026-11-16, Phase 1.1): 2 × GoPro HERO13 that overheated and were restarted mid-set, 4 recordings per camera with gaps, duplicate file names across the two camera folders (GX010024, GX010025). Fresh import with no manual input → all 8 recordings "Synced"; the two clips the global search had misplaced were placed by the camera clock (GX010023 at 22:17.664, a 2.4 s clip at 23:16.711), matching the hand-checked values. Import → proxies → sync → clock check ≈ 20 min.

**Music analysis, Phase 2a** (2026-11-17, Apple M5, Demucs htdemucs on MPS, fresh project per set, no manual input):

| | #012 (31:36) | #013 (33:36) |
|---|---|---|
| Analysis time | 3:16 (stems 2:50) | 3:41 |
| Tempo | 138.1 → 143.6 BPM, median 140.4 | 138.1 → 142.0 BPM, median 140.0 |
| Beats / bars | 4410 / 1102 | 4672 / 1169 |
| Beat unsure | 9:18 (30 %) | 6:58 (21 %) |
| Songs detected | 1 (split by hand) | 1 (split by hand) |
| Drops (visible) | 03:25.6, 11:20.4, 17:43.6\*, 19:05.6, 23:38.9, 30:14.0\* | 00:28.1†, 02:04.6, 09:40.6\*, 11:44.0\*, 26:08.1, 28:38.9, 32:46.0 |
| Possible drops | 26 | 26 |

- Every visible drop whose beat is confident sits exactly on a grid beat 1 (0.0 ms). \* Beat unsure around the drop: timed from its own kick, 18–51 ms from the unsure grid, and the auto-cut holds rather than cut on that grid. † Bar start unsure (beat 4 by the grid): flagged ▲ in the map for a check.
- #012 28:15–28:46 (the stretch where the beat tracker drifted): marked "Beat unsure" 28:17.7–28:45.9, so no cut lands on it.
- Results match the spike and the engine runs exactly (same drops, same times).
- Song map checked in the browser at 1440×900: drop lines land on the bass return in the master waveform; analyzing, ready and To check states render; `[`/`]` step through drops.

**Auto-cut, Phase 2b** (2026-11-17, Apple M5, analysis version 2b.1, both sets re-imported or re-analyzed with no manual input; 2 cameras each, so the ratio run is 70 / 30):

| | #012 (31:36) | #013 (33:36) |
|---|---|---|
| Music analysis (stems included, machine busy) | 3:34 (stems 2:56) | 3:40 (stems 3:03) |
| Footage check | 2 recordings, 18.5 s and 19.7 s for 33 min each (about 100× real time; budget 20×) | 8 recordings, 0.1–14.2 s each (about 97–103×) |
| Samples judged unusable (0.5 s each) | 0 of 7946 | 0 of 7929 |
| Kick cuts in the analysis | 336 | 346 |
| Equal mix: shots / median shot / Alive | 361 / 8 beats (3.4 s) / 59 | 393 / 8 beats (3.4 s) / 59 |
| Equal mix: share vs target | 49.8 / 50.2 vs 50 / 50 | 49.9 / 50.1 vs 50 / 50 |
| 70 / 30: shots / median shot / Alive | 244 / 16 beats (6.9 s) / 59 | 266 / 16 beats (6.9 s) / 59 |
| 70 / 30: share vs target | 62.6 / 37.4 vs 70 / 30 | 65.3 / 34.7 vs 70 / 30 |
| Cuts on kicks (equal / 70-30) | 32 / 26 | 34 / 30 |
| Unsure time and longest held shot | 9:20, 44 s | 6:58, 48–55 s |
| No-footage shots | 0 | 1 (22:56–23:41, 0.9 s without picture) |
| Generate time | under 0.1 s | under 0.1 s |

- Grid contract (script, all four edits): every shot start is a confident beat outside Beat unsure, a timed drop or a kick cut (within 1 ms); no two neighboring shots share a camera. Every timed drop is a shot start except #013 26:08.1 and 28:38.9 (as shown in the map), where only one camera has footage, so a cut there would repeat the camera on screen.
- Kick cuts measured against the drums stem: median 1–4 ms from the kick attack, 95th percentile 8–16 ms; 0–6 of about 340 are over 20 ms depending on where the attack is read, worst 36 ms.
- Footage check: both sets are fixed cameras with steady picture (darkest sample mean luma 0.22, largest shake 2.1 px against a 6 px limit), so nothing is judged unusable and the frames at the extremes look fine. A synthetic black stretch is caught in full. The 70 / 30 mix lands 5–7 points short of the target (a majority-camera shot stops growing at 3× its nominal length).

**Effects and clip bank, Phase 2c** (2026-11-17, Apple M5, the branch engine on instant copies of both projects, their existing 2b edits at 70 / 30):

| | #012 (6 visible drops) | #013 (7 visible drops) |
|---|---|---|
| Effects all on at 50: punch-in / flash / pulse / stutter / push-in events | 6 / 6 / 418 / 8 / 32 | 7 / 7 / 683 / 10 / 23 |
| All on at 100: stutter events (1 → 4 beats per drop) | 16 | 22 |
| Changing effects (server round trip) | 32–33 ms | 41–74 ms |
| Cut changed by any effects change | no (248 shots identical) | no (266 shots identical) |
| Clips from every visible drop | 6, all "Song 1 · Drop n", 24 bars each | 7, all "Song 1 · Drop n", 24 bars each |

- Placement (script): every effect event starts on an effect drop, a grid beat with confidence ≥ 0.5 or a kick cut (0 of 478 and 0 of 742 off).
- Stutter counts are below 2 or 4 per drop where beats before the drop are beat-unsure or a previous drop is close; those beats are skipped by design.
- Clips: adding a drop twice answers "existing"; the same range twice answers "existing"; renaming works; an 81-character name is refused (400); delete and undo restore the clip with its id.
- Moving a drop: on #012 the punch-in moves to the new time at once while the edit turns "out of date" and the cut stays as it was; the drop's clip keeps its name and times. On #013 the moved drop landed in a beat-unsure stretch, so it became "time not sure" and correctly got no effects.
- Program monitor (paused, stepped one second at a time through #012's first build and drop at 100): push-in rises 1.073× → 1.150× on the camera on screen and resets at the drop; punch-in and pulse follow; the drop frame shows the white flash at full strength.
- Not yet verified: playback smoothness, the stutter's frame capture, and how the effects look and feel at 50 vs 100, all with the app window on screen. These need eyes and ears in front of the program monitor.

**Motion effect** (2026-11-17, replaces punch-in, beat pulse, stutter and push-in; Flash stays; branch engine on instant copies of both projects, which still held 2c effect settings and 2c effect events):

| | #012 (331 shots) | #013 (266 shots) |
|---|---|---|
| 2c data loads (settings, part overrides, shot events) | yes, no warning, 0 old effect kinds left | yes, no warning, 0 old effect kinds left |
| One Motion event per shot, spanning the shot exactly | 331 / 331 | 266 / 266 |
| Zoom size matches the part (drop 1.0, build 0.85, hook 0.75, verse and groove 0.6, mix 0.5, intro 0.45, breakdown and outro 0.4) | 0 mismatches | 0 mismatches |
| Drop shot zooms out, shot before zooms in | 6 of 6 drops | 5 of 5 drops that start a shot (2 drops have only one camera, so no cut there) |
| Cuts where the zoom matches on both sides (within 1 %) | 310 of 330 (94 %) | 248 of 265 (94 %) |
| Largest step at a cut | 5.1 % (a build start, by design) | 5.1 % (a build start, by design) |
| Motion at 100: largest zoom; cut changed | 1.12×; no | 1.12×; no |
| Changing Motion (server round trip) | 31 ms | 38–73 ms |

- The check found and fixed one case: a beat-unsure drop timed 19 ms after its own drop part made the shot before it zoom out (#013 9:40.6 and 11:44.0). The seam is now found from the part before the drop's own part, and the shot before a drop is always "in".
- Migration keeps a saved Flash setting as it was. #012's saved settings had Flash off, so turn it on there. A project whose 2c effects were never touched gets the new defaults: Motion on 50, Flash on 50.
- Not yet verified: how Motion looks and feels in playback with the app window on screen.

- Not yet verified: playback follower timing with the browser window visible and in focus (measure with the Timeline on screen), and audition left/right by ear.
- Not yet verified: chaptered recordings (one recording split across several camera files). Set #012 was single files. After the chapter-timeline fix, check one real multi-chapter GoPro recording at its last chapter: the picture and an independent `/audio` check against the master.

## Version 1.0.0

Measured 2026-12-24 and 2026-12-25, before the release. #014 is a 42:39 set filmed in 4K; most checks ran on copies of it and of #013.

| What | Result |
|---|---|
| Tests at the end of round 6 | UI 2433, engine 3069, desktop 122, all passing |
| Camera sync on #014 | GOPRO 2 went from up to 10 ms off to within 1 ms |
| Room sound from a Zoom H5 Studio on #014 | Within 0.7 ms at 25 points |
| Short clips in the wrong place, 84 clips per length | #013: 48 before, 1 after. #014: 34 before, 1 after. Both left are flagged. Worst small slip 17 ms |
| Follow the DJ, clips kept aside | Head outside the frame 1.7% to 0.0%, cut off 14.5% to 6.0%, wrong person 5.9% to 2.9% |
| Cut variety on #014 | A-B-A-B runs from 68 to 11; the three commonest lengths from 91% to 75% of shots |
| Full MP4 of #014 with the peak limit | -1.2 dBTP, -10.4 LUFS, sound 0.0 ms off at 9 points, 30 of 30 sampled cuts on the frame |
| Full MP4 of #014 before the peak limit | 20 GB, 31 min to render, no black or frozen frames, 758 of 759 cuts on the exact frame (the other is a GoPro file rolling over) |
| Premiere 2027 at 29.97, 25 and 23.976 fps | 760 of 760 clips and 80 of 80 markers each, no errors |
| GP-Log in club light, pixels with a channel cut to 0 | 3.9%, against 41% with GoPro's own file |
| D-Log M against DJI's file | About 0.5 delta E on stand-in pictures, worst 10. No real clip tested yet |
| Undo on #014 | 0.1 to 0.2 s |

- **Every control**, from an empty first launch to export, was pressed in the browser against a scratch engine. About 60 bugs were fixed on the way.
- **The packaged Mac app**, built as 1.0.0, was run from an empty first launch through a saved clip: its own engine, Finder drag, file pickers, full screen, crash recovery, the menu bar.
- **Short clips** are reliable from 6 s. They were tested in two rooms only.
- **Not verified**: the Resolve / Final Cut file opened in either app, a real D-Log M clip, and how the peak limiter sounds. [STATE.md](STATE.md) has the current list.

## Export, round 1: one encoder for the whole video

Measured 2026-12-27 on an M5 with the app's own ffmpeg 9.0.2. Ten 10-second moments from #010 (daylight), #013 (a dim room) and #014 (dark, lights that change color): two 5.3K GoPros in each, and a 4K Pocket 3 in #014. `python -m boothsync.measure_export rates <folder>` repeats it.

| What | Result |
|---|---|
| Bitrate, 40 saves (H.264 and HEVC, 1080p and 4K) | 40 pass: averages within 2% of the target, no second after the first over 1.17 × it |
| The spike at every join, on made-up hard footage | Was 89.8 Mbps against a middle second of 42.2. Gone |
| The same on two minutes of #014, 4K H.264 | Biggest second 74.0 before, 69.5 now, at a target of 62: this set was fairly even already |
| Time for those two minutes | 4K H.264 127.7 s before, 126.7 s now. 1080p HEVC 61.4 s before, 60.3 s now |
| Color against the version before | Under 0.35 of 1023 apart on average, in every format |
| Cameras of 5.3K, 4K, 1080p, 720p, 4:3 and upright in one set | Every one fills the frame at 4K and 1080p, unstretched and in time (generated pictures) |
| What this Mac can save | H.264 up to 4096 × 2304 at 60 fps. HEVC and ProRes up to 8K at 60 |
| A full 4K save canceled partway | Stopped, nothing left behind |
| The full #014 set through the app, 4K H.264 | 42:39 long, 933 shots, saved in 44:55. All 76,704 frames, 19.9 GB, average 62.0 Mbps, biggest second 76.4, lowest 46.3 |
| Its cuts | 82 checked near the start, middle and end: every one on its planned frame |
| Its sound against the master | The same 2 ms offset at 8 places from 1:00 to 41:40: no drift |
| A 30-second vertical clip through the app | 1080 × 1920, 886 frames, 16.0 Mbps |
| x264 beside Apple's encoder, same size | 30 pairs made, x264 took 3.7 times as long on a busy Mac. Aaron hasn't judged them yet |

- **HEVC has no maximum bitrate.** With one, the six seconds after the first fell to 1 to 3 Mbps on hard footage.
- **Not verified:** haze and strobes on real footage. On made-up noise H.264 still ran well over its target. Macs other than this M5. A full-length save at 1080p (two minutes were saved).

## Export, rounds 2 to 6: presets, watermark, queue and shapes

Measured 2026-12-27 and 28 on the same M5, on copies of #014 (two 5.3K GoPros and a 4K Pocket 3).

| What | Result |
|---|---|
| All 13 presets, 10 seconds each | Every file read back with the size, format, rate and sound its preset asks for |
| The full #014 through the queue, YouTube 4K with a watermark | 3840 × 2160, 42:39, all 76,704 frames, 14.5 GB. Average 45.0 Mbps (45 asked), biggest second 51.7, lowest 34.7 |
| The same set 9:16, YouTube Shorts, next in the queue | 1080 × 1920, all 76,704 frames, 5.2 GB. Average 16.0 Mbps (16 asked), biggest second 18.6, lowest 13.5 |
| Their sound against the master | The same offset at six places from 1:00 to 41:20 in both: no drift |
| What a full-frame 4K watermark costs, 10 seconds | H.264 14.5 s to 14.9, HEVC 14.0 to 15.3, ProRes 14.7 to 16.6 |
| Nine 10-second saves in 9:16, 4:5 and 1:1 | Fill and Fit, H.264, HEVC and ProRes, set and clip: right size and all 300 frames, each looked at |
| The app killed mid-queue | Came back paused, with Continue |
| A camera's drive unplugged mid-save (a disk image) | Was: about 4 s of frozen picture and "done". Now: fails, names the file, leaves nothing behind |
| The drive it saves to unplugged, or full | Fails and says which. With room again, it saves |

- **GitHub runs the tests on Linux** (since 2026-12-28: it was often out of Macs, and a check then failed after 15 minutes without running a test). What needs a Mac is skipped there: Apple Vision, the graphics chip, `sips`. The release runs every test on a real Mac before it builds. With `CI` set, the tests save and read video in software (`engine/tests/conftest.py`), and the bitrate test is skipped.
- **Not verified:** uploading to the platforms. The Mac's own file picker for the watermark image. Macs other than this M5.

## Color on the graphics chip

Measured 2026-12-28 on the same M5, on the copy of #014, 4K with a watermark. "Before" is the same code with the chip turned off.

| What | Before | Now |
|---|---|---|
| Three 10-second moments, H.264 | 32.3 frames a second, 4.9 cores | 52.5, 2.8 cores |
| The same, HEVC | 30.6, 5.2 cores | 53.2, 3.5 cores |
| The same, ProRes | 28.4, 5.4 cores | 47.7, 4.4 cores |
| How far the full set was after 4 minutes | 9.5% | 19.6% |
| The full set, 42:39 | About 41 min, worked out from the row above | 19:33 |

- The full file: all 76,704 frames, 14.5 GB, 45.0 Mbps on average (45 asked), biggest second 51.2, lowest 35.4. The programs it runs held 3 to 5 GB of memory throughout, with no climb.
- Against the same set saved the old way: ten moments from start to end, 1.0 to 1.6 of 255 apart on average (each had been compressed on its own), no lean over 0.15, and the sound the same to the sample.
- Before the encoder, the chip's picture is 0.14 of 255 from ffmpeg's on average.
- 154 of the set's 156 pieces went through the chip.
- **Quitting** during a save with a video still loading: 5.0 s and killed before, 1.4 s now, with both saves still in line.
- **Not verified:** Macs other than this M5.

## Version 1.0.27: the known gaps

Measured 2026-12-28 on the same M5.

**Follow the DJ.** Boxes hidden for 1.25 s on purpose, and how often the guess was off by more than 6% of the picture:

| Moments | Before | Now |
|---|---|---|
| Fast moves | 50.6% | 7.9% |
| Ordinary ones | 6.4% | 0.2% |
| Hand labels, #014: outside the frame / cut off / wrong / lost | 0.0 / 5.0 / 1.1 / 1.3% | the same |
| The harder second set of labels | 0.4 / 2.1 / 0.8 / 1.3% | 0.0 / 1.3 / 0.8 / 0.4% |

**The small installer**, built in a clean clone and opened from its .dmg with a server on this Mac standing in for GitHub:

| What | Result |
|---|---|
| Installer, pack | 119 MB, 335 MB |
| First launch, download included (from this Mac, so no internet time) | 14 s to a working engine |
| Next launches | 1.3 s, nothing downloaded |
| The server off | No engine is started, the pack that was there stays |
| An app update with a new pack | One download, the old pack removed |
| The signed app afterwards | Unchanged (`codesign --verify`), compiled code beside the pack |

**HDR**, 10 seconds of #014 in 4K HEVC with an area on: 31.5 s to save, 22.9 s without HDR. Tagged BT.2020 / HLG, 10-bit. Where the picture isn't bright, 0.5 to 0.7% from the normal save (both compressed); 3 to 9% of the picture goes over normal white, up to about 890 nits.

**Areas that follow the DJ**: every checked frame of a saved cut is the still's, zoomed and not. On GOPRO 1 of #014 the oval stayed on the same part of the DJ through a walk of 20% of the picture.

**AV1 without the chip's decoder**: the app's own ffmpeg, with dav1d 1.6.0 in it, read all 180 frames of a 4K 10-bit AV1 file on this M5. No M1 or M2 was at hand.

- **Not verified:** the pack's real download from GitHub before the release. HDR seen on an HDR screen. An HDR camera's real clip.

**Timeline speed** (2026-12-30, Apple M5, a copy of set #014: three cameras, 960-wide previews, in Chrome):

| | Before | After |
|---|---|---|
| Pictures a second while dragging, whole set in view | 9 | about 21 |
| The same, 43 s or 11 s in view | 21 | 56 |
| Frames dropped in playback | 8% | none |

The picture stays within about 20 ms of the music. A click shows its picture in 65 to 70 ms with the whole set in view, about 30 zoomed in. Not measured in the packaged app or on a slower Mac.
