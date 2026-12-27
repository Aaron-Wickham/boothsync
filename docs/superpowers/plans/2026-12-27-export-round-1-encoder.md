# Export round 1: Encoder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Saved videos land on their bitrate, mixed cameras are proven to export correctly, and we know what each Mac's encoder can make.

**Architecture:** The set is still drawn in pieces of six items, but each piece is now sent as raw frames through a pipe into one encoder that runs for the whole video. A small reader measures the finished file. A trial encode says which formats and sizes this Mac can make. A script measures real footage and prepares the x264 comparison.

**Tech Stack:** Python 3, ffmpeg with VideoToolbox, pytest with xdist.

**Spec:** `docs/superpowers/specs/2026-12-27-export-design.md` (sections 1, 2, 9, 10 and 11)

## Global Constraints

- Never read from, write to or test against `~/.boothsync` or `~/.setcut`. Real footage is used only as copies in a scratch folder. Original recordings are never changed.
- No real people's pictures or footage in the repo. Only numbers go in the docs.
- The shipped ffmpeg is LGPL and has no libx264 or libx265. Nothing in the app may need them. Tests may use Homebrew's.
- One encoding path. No switch back to separately encoded pieces.
- `encoder_args(codec, software, seq, k, quality) -> (name, args)` keeps its signature: `export/graded_clips.py` and a test use it.
- Target bitrates of Small, Good and Best don't change in this round. No new controls on screen.
- Words people read use American spelling, no jargon: "save", never "render".
- Average: never more than 5% over target. After the first second, no second more than 10% over the maximum. On screen, over 10% above target is said.
- Work on branch `feat/export-encoder`, cut from an up-to-date `main`, in its own worktree.
- Measuring scripts work on short excerpts, about a minute a run. Independent test files run at the same time.

## Review Focus

1. The encoder dies halfway (disk full): the person sees the encoder's reason, not "broken pipe" from the drawing side. Task 2.
2. Cancel while both programs run: both stop, nothing is left behind. Task 2.
3. Three cameras of different sizes and shapes in one set: every frame is full size, with no black edges and no stretch. Task 3.
4. A set that is mostly black or still comes out far under target: no warning. Task 1.
5. A one-frame-long last piece, or a black gap at the very end: the frame count still matches the sound. Task 2.

## Files

| File | Job |
|---|---|
| `engine/src/boothsync/export/bitrate.py` (new) | Read a finished file's real bitrate; say when it is over |
| `engine/src/boothsync/export/encode.py` (new) | One encoder process fed by pieces |
| `engine/src/boothsync/export/can_encode.py` (new) | What this Mac can make |
| `engine/src/boothsync/export/render.py` | Use the encoder; add a maximum bitrate |
| `engine/src/boothsync/measure_export.py` (new) | Measure excerpts and make the x264 pairs |
| `engine/tests/test_export_bitrate.py`, `test_export_encode.py`, `test_export_mixed_cameras.py`, `test_export_can_encode.py`, `test_measure_export.py` (new) | Their tests |

---

### Task 1: Read a file's real bitrate

**Files:**
- Create: `engine/src/boothsync/export/bitrate.py`
- Test: `engine/tests/test_export_bitrate.py`

**Interfaces:**
- Produces:
  - `@dataclass(frozen=True) class Bitrate: average: float; seconds: tuple[float, ...]` in Mbit/s. `seconds` is the picture's rate in each whole second; a last part-second is left out unless it is the only one, and is then scaled to a full second. `average` covers the whole picture, part-second included.
  - property `peak: float`, the largest of `seconds` after the first; the only one when there is one.
  - `per_second(packets: Iterable[tuple[float, int]], length: float) -> Bitrate` from (time, bytes).
  - `read_bitrate(path: Path) -> Bitrate` with ffprobe, picture packets only.
  - `over_target(b: Bitrate, target: float) -> str | None`

- [ ] **Step 1: Write the failing tests**

```python
def test_each_second_is_counted_on_its_own():
    b = per_second([(0.0, 1_000_000), (0.5, 1_000_000), (1.0, 500_000), (2.0, 125_000)], 2.5)
    assert b.seconds == (16.0, 4.0)          # the last half second is left out
    assert b.average == pytest.approx(2_625_000 * 8 / 1e6 / 2.5)
    assert b.peak == 4.0                      # not the first second

def test_a_file_under_a_second_still_has_a_rate():
    assert per_second([(0.0, 500_000)], 0.5).peak == pytest.approx(8.0)

def test_packets_out_of_order_count_in_their_own_second():
    assert per_second([(1.0, 125_000), (0.9, 250_000), (0.0, 125_000)], 2.0).seconds == (3.0, 1.0)

def test_only_too_big_is_said():
    assert over_target(Bitrate(10.9, (10.9,)), 10) is None
    assert over_target(Bitrate(2.0, (2.0,)), 10) is None     # black or still: fine
    assert over_target(Bitrate(12.0, (12.0,)), 10) == "The file is bigger than planned: 12 Mbps, not 10."
```

Add `test_a_real_file_is_read`: a 3-second lavfi `testsrc2` made with `libx264`, whose `read_bitrate(...).average` is within 2% of ffprobe's stream `bit_rate`.

- [ ] **Step 2: Run them.** `cd engine && uv run pytest -q tests/test_export_bitrate.py`. Expected: import error.
- [ ] **Step 3: Implement the four names above.** Use ffprobe `-show_entries packet=pts_time,size` with CSV output.
- [ ] **Step 4: Run them again.** Expected: all pass.
- [ ] **Step 5: Commit** "Read the real bitrate of a saved video".

---

### Task 2: One encoder for the whole video

**Files:**
- Create: `engine/src/boothsync/export/encode.py`
- Modify: `engine/src/boothsync/export/render.py` (`_chunk_cmd`, `render_mp4`, `encoder_args`)
- Test: `engine/tests/test_export_encode.py`; existing `engine/tests/test_export_render.py`

**Interfaces:**
- Consumes: `read_bitrate`, `over_target`.
- Produces:
  - in `encode.py`:

```python
class OneEncoder:
    def __init__(self, dest: Path, w: int, h: int, rate: str, timescale: int, pix: str, args: list[str],
                 cancel: Callable[[], bool] | None = None, on_frame: Callable[[int], None] | None = None): ...
    def feed(self, cmd: list[str], cwd: Path | None = None) -> None: ...  # one piece's ffmpeg arguments, up to its output
    def finish(self) -> None: ...
    def stop(self) -> None: ...                                          # kills both; safe to call twice
```

  - in `render.py`: `max_mbps(codec: str, target: int) -> int | None`, which is `round(1.5 * target)`, or None for ProRes.

**Decisions**
- A piece writes `-f rawvideo` straight into the encoder's stdin (the pipe itself, never copied through Python). Raw frames are `yuv420p`, `yuv420p10le` or `yuv422p10le`.
- Raw frames carry no color notes. The encoder's input is given the size, rate and pixel format, `SAY_709` as its filter, and `COLOUR_TAGS` on its output.
- Progress comes from the encoder's own frame count, over the whole set.
- When a piece fails, look at the encoder first: if it has ended, raise `RenderFailed` with the encoder's words. Otherwise raise with the piece's.
- The software fallback starts the whole picture again, once, with the same note as today. When ffmpeg has no software encoder, today's `JobError` words stay.
- H.264 and HEVC get `-maxrate` and `-bufsize` at `max_mbps`, and `-g` at half the frame rate, rounded, as YouTube asks. H.264 also gets `-bf 2`. ProRes gets none of these.
- After the join, read the finished file and add `over_target` to `RenderResult.notes`, except for ProRes. A failed reading is logged and never fails the export.
- The picture is one file, so the final join takes it as a plain input. The concat list goes away.

- [ ] **Step 1: Write the failing tests** in `test_export_encode.py`, with small lavfi pictures:

```python
def test_pieces_become_one_picture_in_order(tmp_path): ...
    # red 10 frames, green 1 frame, blue 10 frames -> 21 frames; frames 9, 10, 11 are red, green, blue
def test_the_encoders_own_reason_is_given(tmp_path): ...
    # args with "-c:v", "no_such_encoder"; feed 300 frames -> RenderFailed mentions "no_such_encoder", never "Broken pipe"
def test_stopping_ends_both_programs(tmp_path): ...
    # cancel turns true after the first on_frame -> RenderCancelled within 5 s; neither process is alive
def test_stop_twice_is_fine(tmp_path): ...
```

And in `test_export_render.py`:

```python
def test_there_is_no_jump_in_bitrate_where_pieces_meet(tmp_path): ...
    # 24 items of 1 s, moving noisy lavfi picture, H.264 at 1080p: max(seconds[1:]) < 1.5 * median(seconds[1:])
def test_a_gap_at_the_end_keeps_the_length(src): ...
    # 7 items then 1 empty frame: nb_frames == duration, sound within 0.05 s
def test_the_maximum_is_half_again_the_target():
    assert (max_mbps("h264", 62), max_mbps("prores", 220)) == (93, None)
def test_a_file_that_came_out_too_big_says_so(src, monkeypatch): ...
    # read_bitrate patched to twice the target -> the over_target line is in res.notes
```

- [ ] **Step 2: Run both files at once** with `uv run pytest -q -n auto tests/test_export_encode.py tests/test_export_render.py`. Expected: the new ones fail, the old ones pass. The bitrate-jump test must fail on the old code; if it passes, make its picture harder before going on.
- [ ] **Step 3: Implement `OneEncoder`,** then move `render_mp4` onto it.
- [ ] **Step 4: Run the same two files, plus** `tests/test_preview_is_export.py tests/test_api_export_features.py tests/test_api_export_end_to_end.py`. Expected: all pass, color tests included.
- [ ] **Step 5: Commit** "Save the whole video with one encoder, so its bitrate stays even".

---

### Task 3: Cameras that don't match

**Files:**
- Create: `engine/tests/test_export_mixed_cameras.py`
- Modify: `engine/src/boothsync/export/render.py` or `full_set.py`, only where a test finds a fault

**Interfaces:**
- Consumes: `full_set_sequence` for the camera sizing, `render_mp4(..., size=k)`.

Each source is a lavfi picture with a gray background, a 2-pixel white border, and a white circle at its center. The circle shows stretching, and the border shows a fill that falls short.

- [ ] **Step 1: Write the tests.** Cameras in one set, one after another: 5312 × 2988 at 59.94, 3840 × 2160 at 29.97 10-bit, 1920 × 1080 at 25, 1280 × 720 at 30, 4000 × 3000 (4:3), 1080 × 1920 (upright, switched on for the full set).

```python
@pytest.mark.parametrize("size,want", [(1.0, (3840, 2160)), (0.5, (1920, 1080))])
def test_every_camera_fills_the_frame(mixed, size, want): ...
    # for the middle frame of each cut: frame is `want`; no pixel on any edge is darker than the gray;
    # the circle's width and height are within 2% of each other and its center within 2 px of the frame's
def test_the_length_and_sound_hold_across_cameras_of_different_rates(mixed): ...
    # nb_frames == seq.duration; picture and sound within one frame
def test_one_camera_with_two_clip_sizes_fills_with_both(tmp_path): ...
def test_a_missing_recording_stops_the_export_and_is_named(mixed): ...
    # delete one source: the export raises, the message holds its file name, no file at dest, no black in its place
```

- [ ] **Step 2: Run them.** The first three are expected to pass, since each file already gets its own scale. If one fails, that is a real fault: use superpowers:systematic-debugging, fix it, and note it in the pull request. The fourth may fail on the message.
- [ ] **Step 3: For the fourth,** check that every used file is there before drawing starts and raise `JobError("said", "Can't find {file name}. Connect its drive, then save again.")`.
- [ ] **Step 4: Run this file and** `tests/test_export_full_set.py tests/test_export_render.py`. Expected: all pass.
- [ ] **Step 5: Commit** "Check that cameras of every size and shape fill the video".

---

### Task 4: What this Mac can make

**Files:**
- Create: `engine/src/boothsync/export/can_encode.py`
- Test: `engine/tests/test_export_can_encode.py`

**Interfaces:**
- Consumes: `encoder_args`, `run`, `kept.py`'s way of keeping answers in `<app folder>/cache`.
- Produces: `can_encode(codec: str, w: int, h: int, fps: float) -> bool`. Round 2's screen calls it. Nothing calls it in this round.

A trial is 5 black frames at that size through the real encoder arguments. The answer is kept under codec, size, frame rate, macOS version and ffmpeg version. A trial over 20 seconds counts as no for now and is not kept.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_common_size_works(): assert can_encode("h264", 1920, 1080, 30)
def test_a_size_no_encoder_takes_is_refused(): assert not can_encode("h264", 32768, 32768, 30)
def test_the_answer_is_kept(monkeypatch): ...            # second call runs no ffmpeg
def test_a_new_macos_asks_again(monkeypatch): ...        # platform.mac_ver patched -> ffmpeg runs again
def test_a_slow_trial_is_not_kept(monkeypatch): ...
```

- [ ] **Step 2: Run them.** Expected: import error.
- [ ] **Step 3: Implement `can_encode`.**
- [ ] **Step 4: Run them, plus** `tests/test_kept.py`. Expected: all pass.
- [ ] **Step 5: Commit** "Find out which sizes and formats this Mac can save".

---

### Task 5: Measure real footage and compare x264

**Files:**
- Create: `engine/src/boothsync/measure_export.py`, `engine/tests/test_measure_export.py`
- Modify: `docs/verification.md`, `docs/STATE.md`, the spec where a number turns out different

**Interfaces:**
- Consumes: `read_bitrate`, `encoder_args`, `max_mbps`, `can_encode`.
- Produces: `python -m boothsync.measure_export rates <folder of excerpts>` and `python -m boothsync.measure_export pairs <folder> <out>`.
- Pure helpers, tested: `passes(b: Bitrate, target: float, maximum: float) -> bool` and `wins(answers: list[str], key: list[str]) -> int`.

- [ ] **Step 1: Write the failing tests**

```python
def test_what_passes():
    assert passes(Bitrate(10.4, (90, 10, 16.4)), 10, 15)        # the first second is let off
    assert not passes(Bitrate(10.6, (10, 10)), 10, 15)
    assert not passes(Bitrate(10, (10, 16.6)), 10, 15)
def test_wins_counts_only_x264(): assert wins(["A", "B", "same"], ["A", "A", "B"]) == 1
```

- [ ] **Step 2: Run, implement, run again, and commit** "Measure saved videos on real footage".
- [ ] **Step 3: Get the footage.** Ask Aaron for three sets to copy. Copy only short excerpts (about 10 s each, dark, strobing and hazy) to the scratch folder, one at least from a set with cameras of different sizes. Never open the real projects.
- [ ] **Step 4: Get the app's own ffmpeg** with `desktop/scripts/build-ffmpeg.sh`. It downloads FFmpeg 9.0.2 from ffmpeg.org and checks it. Aaron's yes to this plan covers that download.
- [ ] **Step 5: Measure `rates`** at 1080p and 4K, H.264 and HEVC, one encode at a time so timings are fair. Print a table of target, average, peak, pass or fail.
- [ ] **Step 6: Try each Advanced setting** from section 3 of the spec (constant, profile, level, keyframe spacing, B-frames) and list which ones really change the file. Run `can_encode` for 480p to 8K in all three formats.
- [ ] **Step 7: If any rate fails,** try in this order and measure each: no maximum, a maximum of 1.25 × target, a second try with the target lowered by what it went over. If none passes, stop and bring Aaron the table.
- [ ] **Step 8: Make the `pairs`:** ten moments at 720p 5, 1080p 16 and 4K 45 Mbps. Apple's file is made first and x264 two-pass is given the size it came to. A and B are shuffled, with the key in a separate file. Homebrew's ffmpeg makes the x264 side.
- [ ] **Step 9: Bring Aaron** the pairs to judge blind, then the wins, the time a 45-minute 4K set would take, and what the GPL would ask. x264 is his decision and is not built in this round.
- [ ] **Step 10: Write the numbers down** in `docs/verification.md` and `docs/STATE.md`, fix the spec where needed, and commit.

---

### Task 6: Finish

- [ ] **Step 1: Run the checks at the same time,** in separate terminals: `cd engine && uv run pytest -q -n auto`; `cd ui && npx tsc --noEmit && npx eslint src && npx vitest run`; `cd desktop && npm test`. Expected: all pass.
- [ ] **Step 2: Export a copied project through the real app** on a scratch `BOOTHSYNC_HOME` and a port other than 8765, at 4K and 1080p. Watch the first ten seconds, a join between pieces, and the end. Cancel one halfway and check the folder is clean.
- [ ] **Step 3: Compare time** with `main` on the same two-minute excerpt. More than 10% slower is a fault to fix first.
- [ ] **Step 4: Get a fresh review** of the whole branch, fix what it finds, push, and open a pull request that starts with:

```
Release note: Saved videos keep an even quality from start to finish, and come out closer to the size BoothSync says.
```

## Later rounds
YouTube 4K as a preset, the notes that name an enlarged camera, and every size from 480p to 8K are round 2. Export in 4K already works today, and Task 3 proves it with mixed cameras. Rounds 2 to 6 each get their own plan when the one before is merged.
