# BoothSync P2 spike — music-analysis approach C (beat_this + Demucs + rules)

Throwaway spike. Nothing here touches the boothsync repo or its venv. Inputs were read-only.
Scripts: `beats.py` (beat_this), `run_demucs.sh`, `grid.py` (beat-grid cleanup + local tempo), `analyze.py` (per-bar features, drops, breakdowns, boundaries), `plot.py`, `tables.py`.
Outputs: `out/` (`*_results.json`, `*_overview.png` per master, stems in `out/demucs/htdemucs/`).

## 1. Install notes

Main venv `.venv` (uv, Python 3.12):

| package | version | status |
|---|---|---|
| torch / torchaudio | 2.15.0 / 2.11.1 | OK, MPS available |
| beat_this (git, CPJKU) | 1.1.0 | OK, checkpoint `final0` (77 MB, auto-download), runs on MPS |
| demucs (htdemucs) | 4.1.0 | OK, runs on MPS (`-d mps`) with no errors |
| librosa / scipy / numpy / soundfile | 1.0.1 / 1.18.1 / 2.5.5 / 0.14.0 | OK |
| madmom (git) | HEAD 27f032e | installs and imports OK |
| natten | 0.21.7 | installs, but **API incompatible with allin1** |
| allin1 | 1.1.0 | installs, **import fails** |

**allin1 blocker:** allin1 1.1.0 imports `natten.functional.natten1dav/natten1dqkrpb`, which were removed in natten ≥0.18. The only fix is natten ≤0.17.x, which has no macOS wheels and **won't build from source on this machine.** Against torch 2.15 the build fails because ATen needs C++20 and natten's CMake forces an older standard. In a second venv (`.venv_allin1`) with torch 2.5.1 it still fails: Apple clang on macOS 27 rejects natten's `std::is_arithmetic` specializations (a hard error: "Users are not allowed to specialize"). I stopped there, about 15 minutes in. The remaining options are a pure-PyTorch shim for the four natten ops, a Linux/CUDA box, or patching natten's sources. allin1 was **not run**, so I couldn't compare it with these results.

beat_this needs no madmom (I used `dbn=False`). **Install footprint for C without allin1: torch, beat_this, demucs, librosa. Everything installs in about 6 seconds with uv.**

## 2. Runtimes (Apple M5, MPS)

| step | #012 (31:36) | #013 (33:44) |
|---|---|---|
| beat_this, model load | 4.9 s (includes the first download) | 0.3 s |
| beat_this, inference (MPS) | **11.3 s** | **7.7 s** |
| Demucs htdemucs, full mix, MPS (includes file I/O) | **112 s** (~17× realtime) | **137 s** (~15× realtime) |
| grid cleanup + local tempo (CPU) | ~3 s | ~3 s |
| features + drops + novelty (CPU, librosa CQT chroma and MFCC) | 13–35 s | 14 s |
| **total per master** | **~2.5 min** | **~2.7 min** |

Demucs on MPS was fast enough that I didn't need the 5-minute test-and-extrapolate fallback. Stems are 4 × float WAV at 44.1 kHz, about 1.3 GB per master. Delete or transcode them in production.

## 3. Beats and tempo

**Raw beat_this output wasn't usable as a grid as-is.** Its median IBI is right (~0.43 s = 140 BPM), but:
- **Spurious extra beats in breakdowns and drum-less passages.** Raw beat counts imply ~150 BPM on average, and the 95th percentile of instantaneous BPM is 250–375 (half- and quarter-beat hits on hats and claps).
- **Downbeat spacing in the raw output is exactly 4 beats only ~76% of the time** (#012: 965 of 1259 bar intervals, #013: 998 of 1320). The rest are 1-, 2-, 5- or 6-beat "bars", clustered in breakdowns.
- **Coarse frame quantization.** At 50 fps, instantaneous BPM can only take values like 136.4 and 142.9, so local tempo needs a regression over about 16 beats instead of 1/IBI.

**What I built instead (`grid.py`):**
- A tracker predicts each beat from the local median period over ±12 s. It snaps to a detected beat if one is within ±0.3 periods, otherwise it inserts a synthetic beat.
- Downbeat phase (beat index mod 4) is a majority vote of raw downbeats over ±32 beats.
- Local BPM is a linear regression over ±8 beats.

**Result:** synthetic (unsnapped) beats fall to 4.5% (#012) and 1.7% (#013), and 86% / 89% of raw downbeats land on grid downbeats. The grid is 4/4 throughout by construction.

**Tempo summary**
- **#012:** median 140.4 BPM. The DJ ramps tempo up through the set, about **139.0 → 140.0 → 140.5 → 141.7 → 142.5–143**. I see **3–4 sustained tempo steps**, near **07:54**, **~10:40**, **23:40** and **~26:30–27:20**. These are gradual ramps rather than hard jumps, at the edges of the novelty segments.
  - **Tracking failure 28:15–28:46:** beat_this locks onto ~0.33 s pulses (~180 BPM) for about 30 s, probably a syncopated or triplet passage. Every analysis value in that window is unreliable. The grid also spikes to ~150 BPM around 12:30–12:55, during a breakdown.
  - Downbeat phase flips at 21:33 and 28:25–28:35. The second is the same failure zone.
- **#013:** a flat **140.0 ± 0.1 BPM** for the whole set, with **0 tempo changes** (the DJ probably held master tempo or sync).
  - The local-BPM curve wobbles ±3 BPM in sparse sections (05:00–07:00, 10:30–13:00, 18:00–19:00). That's grid jitter, not real tempo change.
  - Downbeat phase flips at 00:25, 01:08, 25:00–25:05, 26:58–27:04, 30:15 and 30:44. Some may be real phrase offsets between overlapping tracks; some are errors.

## 4. Structure sketch: method

- **Per-bar features** (between grid downbeats; stems resampled to 11 kHz):
  - "low band" = RMS dB of (drums + bass stems) low-passed at 150 Hz
  - "kick" = drums stem below 150 Hz
  - "bass" = bass stem below 150 Hz
  - "mixlow" = the master below 150 Hz, for comparison
  - All of these are floored at median − 24 dB so near-silent stems don't produce 60 dB "jumps".
- **Drop:** a downbeat where at least 3 of the previous 4 bars are below (median − 6 dB), the next 4 bars average at least median − 3 dB, and the jump is at least 6 dB. Candidates within 4 bars merge.
  - Confidence comes from jump size, length of the low run, whether both kick and bass return, and whether the low run is a multiple of 8 bars.
  - A fallback adds a "span-end" candidate after any 8-bar-plus breakdown with no detected drop nearby.
  - Each drop is typed as full (kick + bass), bass-only re-entry, kick-only re-entry, or weak.
- **Breakdown spans:** at least 4 consecutive low bars (1-bar gaps allowed). A span is tagged "build tail" if full-band energy rises more than 0.25 dB/bar over its last 16 bars.
- **Song boundaries:** a Foote checkerboard novelty (±16 bars, Gaussian-tapered) on bar-synchronous features:
  - chroma, CQT on bass + other + vocals stems (weight 0.45)
  - MFCC 1–13 on the mix, z-scored (weight 0.40)
  - tempo-change magnitude between 16-bar windows (weight 0.15)
  - Peaks are at least 48 bars apart with height ≥ mean + 0.5 SD. Key per segment uses Krumhansl profiles.
- **Snapping:** everything sits on grid downbeats. **I didn't snap to 8- or 16-bar phrases because the data says a single global phrase grid doesn't exist.** Drop bar indices mod 8 are consistent within a track (#012's first four drops are all ≡7) but shift between tracks (#012: 7,7,7,7,0,0,3,4,4,4,1,4,6,2,1; #013 is mostly 3 later in the set). Phrase snapping needs a per-song anchor (for example, the drop itself), not a set-wide bar counter.

## 5. Results

#### #012 — candidate song boundaries (17)

| # | time | bar | novelty | chroma | mfcc | tempo Δ (BPM) | segment after: key / BPM |
|---|---|---|---|---|---|---|---|
| 1 | 00:27.7 | 16 | 0.27 | 0.08 | 0.51 | 0.31 | A#min / 138.93 |
| 2 | 02:32.1 | 88 | 0.53 | 0.27 | 1.0 | 0.12 | A#min / 139.03 |
| 3 | 04:36.4 | 160 | 0.48 | 0.29 | 0.84 | 0.13 | Fmin / 139.0 |
| 4 | 06:20.0 | 220 | 0.45 | 0.65 | 0.39 | 0.09 | A#min / 139.3 |
| 5 | 07:54.6 | 275 | 0.38 | 0.6 | 0.2 | 0.26 | A#maj / 139.96 |
| 6 | 10:39.2 | 371 | 0.34 | 0.15 | 0.63 | 0.21 | Dmaj / 140.01 |
| 7 | 12:30.6 | 436 | 0.4 | 0.3 | 0.28 | 2.89 | Dmaj / 140.13 |
| 8 | 14:20.3 | 501 | 0.37 | 0.12 | 0.69 | 0.41 | Gmin / 140.5 |
| 9 | 17:31.6 | 613 | 0.25 | 0.42 | 0.12 | 0.16 | Gmin / 140.45 |
| 10 | 19:07.3 | 669 | 0.37 | 0.11 | 0.81 | 0.01 | Cmin / 140.51 |
| 11 | 20:29.4 | 717 | 0.41 | 0.51 | 0.31 | 0.6 | Cmin / 140.45 |
| 12 | 22:18.6 | 783 | 0.23 | 0.47 | 0.03 | 0.06 | Dmin / 140.59 |
| 13 | 23:40.6 | 831 | 0.44 | 0.3 | 0.59 | 0.72 | A#maj / 141.72 |
| 14 | 25:01.8 | 879 | 0.37 | 0.39 | 0.45 | 0.15 | Dmin / 141.94 |
| 15 | 27:20.5 | 961 | 0.48 | 0.62 | 0.47 | 0.2 | Amin / 142.97 |
| 16 | 28:39.7 | 1016 | 0.68 | 0.99 | 0.21 | 35.58 | Amin / 142.64 |
| 17 | 30:42.7 | 1090 | 0.35 | 0.7 | 0.05 | 0.13 | Amin / 142.42 |

#### #012 — candidate drops (22)

| time | bar | BPM | low-band jump dB | kick jump | bass jump | low bars before | type | conf |
|---|---|---|---|---|---|---|---|---|
| 00:39.9 | 23 | 138.8 | 22.5 | 0.0 | 26.7 | 9 | bass-only re-entry | high |
| 01:21.4 | 47 | 138.4 | 9.7 | 7.7 | 23.8 | 9 | bass-only re-entry | med |
| 02:58.0 | 103 | 139.9 | 22.9 | 0.0 | 27.1 | 16 | bass-only re-entry | high |
| 03:25.6 | 119 | 138.8 | 24.9 | 25.4 | 24.4 | 7 | full(kick+bass) | high |
| 05:17.9 | 184 | 139.6 | 9.6 | 9.9 | 6.2 | 25 | full(kick+bass) | med |
| 07:08.4 | 248 | 140.5 | 17.7 | 18.3 | 10.0 | 4 | full(kick+bass) | med |
| 08:20.3 | 290 | 141.2 | 12.9 | 11.6 | 12.4 | 16 | full(kick+bass) | low(span-end) |
| 10:52.9 | 379 | 141.8 | 17.8 | 0.1 | 21.0 | 8 | bass-only re-entry | low(span-end) |
| 11:20.3 | 395 | 139.7 | 16.5 | 26.8 | 12.6 | 3 | full(kick+bass) | med |
| 12:28.9 | 435 | 139.8 | 18.9 | 0.0 | 23.1 | 8 | bass-only re-entry | low(span-end) |
| 13:10.0 | 460 | 141.5 | 11.9 | 10.6 | 23.4 | 14 | full(kick+bass) | med |
| 14:32.3 | 508 | 140.5 | 20.5 | 0.0 | 24.7 | 8 | bass-only re-entry | low(span-end) |
| 17:16.3 | 604 | 139.7 | 7.9 | 26.2 | -2.0 | 16 | kick-only re-entry | med |
| 17:43.6 | 620 | 141.2 | 16.2 | 23.4 | 13.7 | 6 | full(kick+bass) | med |
| 19:00.5 | 665 | 140.0 | 16.1 | 17.7 | 6.0 | 15 | full(kick+bass) | high |
| 20:41.3 | 724 | 142.7 | 21.5 | 9.9 | 24.8 | 8 | full(kick+bass) | high |
| 23:38.9 | 830 | 141.7 | 15.6 | 20.1 | 14.1 | 23 | full(kick+bass) | high |
| 25:25.6 | 893 | 141.7 | 16.8 | 18.7 | 2.4 | 14 | kick-only re-entry | low(span-end) |
| 27:52.6 | 980 | 142.6 | 16.0 | 18.0 | 0.0 | 19 | kick-only re-entry | low(span-end) |
| 28:26.3 | 1002 | 178.3 | 24.9 | 0.0 | 29.2 | 19 | bass-only re-entry | med |
| 28:60.0 | 1029 | 142.4 | 1.3 | 1.4 | -6.8 | 10 | weak | low(span-end) |
| 30:14.0 | 1073 | 142.4 | 25.9 | 25.2 | 26.9 | 8 | full(kick+bass) | high |

#### #012 — breakdown / build spans (23)

00:24.3–00:39.9 (9 bars), 01:05.8–01:21.4 (9 bars), 02:30.4–02:58.0 (16 bars), 03:13.6–03:25.6 (7 bars), 04:34.7–05:16.2 (24 bars), 06:47.6–06:58.0 (6 bars, build tail), 07:52.9–08:20.3 (16 bars), 08:23.7–08:34.1 (6 bars), 10:39.2–10:52.9 (8 bars), 12:15.1–12:28.9 (8 bars), 12:45.9–13:10.0 (14 bars), 14:18.6–14:32.3 (8 bars), 16:48.9–17:16.3 (16 bars, build tail), 17:33.3–17:43.6 (6 bars), 18:34.8–18:58.8 (14 bars), 20:27.6–20:41.3 (8 bars), 22:59.6–23:38.9 (23 bars), 25:01.8–25:25.6 (14 bars), 27:20.5–27:52.6 (19 bars, build tail), 27:57.6–28:26.3 (19 bars, build tail), 28:43.7–28:60.0 (10 bars, build tail), 30:00.6–30:14.0 (8 bars), 31:13.0–31:35.0 (13 bars)

#### #013 — candidate song boundaries (17)

| # | time | bar | novelty | chroma | mfcc | tempo Δ (BPM) | segment after: key / BPM |
|---|---|---|---|---|---|---|---|
| 1 | 00:31.1 | 18 | 0.36 | 0.38 | 0.45 | 0.1 | Gmaj / 139.97 |
| 2 | 02:06.3 | 74 | 0.43 | 0.34 | 0.7 | 0.02 | Gmin / 139.95 |
| 3 | 04:09.7 | 146 | 0.5 | 0.23 | 1.0 | 0.02 | Gmaj / 139.96 |
| 4 | 05:59.4 | 210 | 0.59 | 0.42 | 0.98 | 0.06 | Gmaj / 140.01 |
| 5 | 08:57.7 | 314 | 0.36 | 0.19 | 0.67 | 0.09 | Fmaj / 140.03 |
| 6 | 11:04.6 | 388 | 0.51 | 1.0 | 0.07 | 0.31 | Emaj / 139.89 |
| 7 | 13:30.3 | 473 | 0.32 | 0.36 | 0.28 | 0.46 | Amin / 140.01 |
| 8 | 17:04.6 | 598 | 0.43 | 0.41 | 0.54 | 0.3 | Bmin / 139.76 |
| 9 | 19:32.1 | 684 | 0.22 | 0.08 | 0.45 | 0.06 | Dmaj / 140.01 |
| 10 | 21:21.8 | 748 | 0.32 | 0.52 | 0.21 | 0.02 | Bmin / 140.03 |
| 11 | 23:09.8 | 811 | 0.31 | 0.14 | 0.61 | 0.06 | Bmin / 139.97 |
| 12 | 24:45.8 | 867 | 0.24 | 0.16 | 0.4 | 0.04 | Fmin / 139.98 |
| 13 | 26:50.9 | 944 | 0.24 | 0.12 | 0.46 | 0.03 | Dmin / 140.0 |
| 14 | 28:11.5 | 995 | 0.5 | 0.54 | 0.61 | 0.1 | D#min / 140.01 |
| 15 | 29:35.5 | 1044 | 0.58 | 0.59 | 0.76 | 0.05 | D#min / 139.97 |
| 16 | 30:56.1 | 1092 | 0.31 | 0.34 | 0.3 | 0.32 | D#min / 139.97 |
| 17 | 32:47.7 | 1157 | 0.2 | 0.07 | 0.41 | 0.0 | G#maj / 140.01 |

#### #013 — candidate drops (19)

| time | bar | BPM | low-band jump dB | kick jump | bass jump | low bars before | type | conf |
|---|---|---|---|---|---|---|---|---|
| 00:16.6 | 9 | 140.1 | 14.2 | 0.0 | 17.6 | 9 | bass-only re-entry | low(span-end) |
| 00:27.7 | 16 | 140.5 | 20.9 | 21.1 | 24.2 | 4 | full(kick+bass) | med |
| 02:04.6 | 73 | 139.9 | 20.0 | 16.2 | 28.0 | 9 | full(kick+bass) | high |
| 04:28.6 | 157 | 139.9 | 12.8 | 12.5 | 7.0 | 12 | full(kick+bass) | low(span-end) |
| 06:25.1 | 225 | 140.5 | 12.6 | 9.7 | 25.1 | 16 | full(kick+bass) | med |
| 08:01.1 | 281 | 139.9 | 6.4 | 4.2 | 24.7 | 3 | bass-only re-entry | low |
| 09:40.6 | 339 | 140.4 | 24.5 | 24.3 | 25.2 | 10 | full(kick+bass) | high |
| 11:16.6 | 395 | 139.8 | 9.6 | 28.2 | -5.1 | 8 | kick-only re-entry | med |
| 11:38.8 | 408 | 141.1 | 18.2 | 18.7 | 6.4 | 5 | full(kick+bass) | med |
| 13:19.9 | 467 | 138.0 | 9.8 | 15.9 | 9.0 | 8 | full(kick+bass) | high |
| 14:28.6 | 507 | 139.3 | 8.5 | 13.1 | 9.6 | 3 | full(kick+bass) | low |
| 17:33.8 | 615 | 138.3 | 20.5 | 21.9 | 23.8 | 18 | full(kick+bass) | high |
| 19:30.3 | 683 | 140.3 | 22.7 | 22.4 | 24.8 | 9 | full(kick+bass) | high |
| 22:16.6 | 780 | 139.9 | 6.4 | 9.6 | -4.2 | 19 | kick-only re-entry | low(span-end) |
| 23:52.6 | 836 | 139.9 | 6.9 | 7.6 | -3.6 | 26 | weak | low(span-end) |
| 26:01.2 | 915 | 140.0 | 19.9 | 20.7 | -1.9 | 4 | kick-only re-entry | low |
| 28:38.9 | 1011 | 139.2 | 22.4 | 21.1 | 24.4 | 17 | full(kick+bass) | high |
| 31:23.7 | 1108 | 139.8 | 22.1 | 25.7 | 20.3 | 4 | full(kick+bass) | med |
| 32:44.3 | 1155 | 140.1 | 21.2 | 21.9 | 18.9 | 7 | full(kick+bass) | high |

#### #013 — breakdown / build spans (17)

00:01.1–00:16.6 (9 bars), 00:21.7–00:27.7 (4 bars, build tail), 01:49.1–02:04.6 (9 bars), 04:08.0–04:28.6 (12 bars), 05:57.7–06:25.1 (16 bars, build tail), 09:23.4–09:40.6 (10 bars), 11:02.8–11:16.6 (8 bars), 11:30.3–11:38.8 (5 bars), 13:06.3–13:19.9 (8 bars), 17:02.9–17:33.8 (18 bars), 19:14.9–19:30.3 (9 bars), 21:44.1–22:16.6 (19 bars, build tail), 23:08.1–23:52.6 (26 bars), 25:54.4–26:01.2 (4 bars), 28:09.8–28:38.9 (17 bars), 31:16.8–31:23.7 (4 bars, build tail), 32:32.3–32:44.3 (7 bars, build tail)

Plots of the per-bar energy, drops and novelty curves: `out/012_overview.png`, `out/013_overview.png`.

**Counts:** #012 has 18 segments (17 boundaries) and 22 drop candidates (7 high, 8 med, 7 low; 11 full kick + bass). #013 has 18 segments and 19 drop candidates (7 high, 5 med, 7 low; 13 full).

## 6. Spot-check list (listen at these timestamps in the master)

**#012**
- Confident: **03:25.6** (full kick + bass, +25 dB) · **19:00.5** (full, 15-bar breakdown) · **23:38.9** (full, 23-bar breakdown) · **30:14.0** (full, +26 dB)
- Borderline: **00:39.9** (bass-only re-entry; is it a drop or an EQ swap?) · **17:16.3** (kick-only, no bass) · **08:20.3** (span-end fallback) · **28:26.3** (inside the ~180 BPM tracking-failure zone)

**#013**
- Confident: **02:04.6** · **09:40.6** · **17:33.8** · **19:30.3** · **28:38.9** (all full kick + bass, +20–25 dB, after 9–18-bar breakdowns)
- Borderline: **11:16.6** (kick-only re-entry) · **26:01.2** (kick-only, short 4-bar dip) · **08:01.1** (bass-only, 3-bar dip)

## 7. allin1 verdict

**Not runnable on this Mac as packaged** (see §1). allin1 depends on natten ≤0.17, which won't compile with current Apple clang, with either torch 2.15 or torch 2.5.1. There are no macOS wheels. Making it work needs a natten shim or a Linux box, plus the extra ~65 s of Demucs per master that allin1 runs internally. **I didn't compare allin1 with these results.**

## 8. Assessment

**What looked right**
- **beat_this + MPS is very fast** (~10 s per 32-min set), and its median tempo is correct (140).
- **The cleaned grid is solid in the drum-driven sections**, which is most of each set.
- **Demucs on MPS is cheap enough to run on every set** (~2 min).
- **Stems add real information.** kick-vs-bass separation tells "full drop", "bass returns" and "kick returns" apart, which the master's low band alone can't.
  - mixlow and stem-low jumps track each other closely (within ~5 dB on most drops). **If you only need drop timing, the master's low band without Demucs gets most of the way there.**
- **Clear breakdown → full-drop events stand out sharply** (+20–26 dB in 4 bars) and look trustworthy on the plots.
- **#012's tempo ramp shows clearly** in the regression-based tempo curve.

**What looked wrong or uncertain**
- **Raw downbeats aren't trustworthy on their own.** Only ~76% are 4-beat bars, and a grid-repair layer is mandatory.
- **One ~30 s section in #012 is mis-tracked at ~180 BPM.** It needs a detector, for example "local BPM deviates more than 10% from the set median, so fall back to median-period extrapolation".
- **Song boundaries are probably over-segmented.** There are 17 per ~32 min (one per 1:50) where a 140 BPM set likely has 10–14 tracks.
  - The novelty fires on intra-track changes too (breakdown/drop timbre shifts). Several boundaries sit 1–7 bars from a drop.
  - In DJ mixes, the real "song change" is a 16–64-bar crossfade, not a point. Without ground truth I can't say which peaks are real. Treat the boundaries as candidates.
- **Many "drops" may be DJ EQ moves** (bass cut then restored during a transition) rather than track drops. The bass-only re-entries in #012 (00:39.9, 02:58.0, 10:52.9, 12:28.9, 14:32.3) are the likely suspects.
- **The thresholds are global.** Tracks mastered quieter, or long low-energy intros, will skew them.
- **The per-segment key labels are rough** (Krumhansl on short, overlapping-track windows). Use them only as a novelty feature, not as truth.

**Tuning needed**
1. A ground-truth pass: the DJ's tracklist with cue times, or about 20 minutes of manual labelling, to calibrate boundary peak height and minimum distance.
2. Drop scoring with per-track (not set-wide) energy normalization.
3. Suppress or label drops within about 16 bars of a detected transition as "possible EQ swap".
4. Phrase anchoring per track: snap boundaries to the nearest drop ± 16/32 bars.
5. Detect tracking failure (half/double/triplet lock).
6. Decide whether Demucs is worth ~2 min per set versus master-only low-band features. The data here suggests stems mainly help with drop typing, not drop timing.

**Top risks**
1. Downbeat and phase errors around breakdowns and the odd tracking lock-up. If every cut is snapped to downbeats, these become visibly off-beat cuts.
2. Over-segmented song boundaries, with no ground truth yet to tune against.
3. Drops that are really DJ EQ moves at transitions (false positives), plus missed drops whose energy returns gradually (false negatives; the span-end fallback catches some).
