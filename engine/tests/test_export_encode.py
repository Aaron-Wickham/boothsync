"""One encoder for a whole video, fed by many pieces (export/encode.py)."""
from __future__ import annotations

import subprocess
import sys
import time

import numpy as np
import pytest

from boothsync.export.encode import EncoderFailed, OneEncoder, RenderCancelled, RenderFailed, ThroughFailed

W, H = 320, 180
H264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]  # GitHub's Macs have no video encoder


def _color(name, frames):
    return ["-f", "lavfi", "-i", f"color=c={name}:s={W}x{H}:r=30,format=yuv420p", "-frames:v", str(frames)]


def _one(path, args=H264, **kw):
    return OneEncoder(path, W, H, "30", 30, "yuv420p", args, **kw)


def _frames(path):
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, H * W, 3).mean(1)


def test_pieces_become_one_picture_in_order(tmp_path):
    seen = []
    one = _one(tmp_path / "a.mp4", on_frame=seen.append)
    for name, n in (("red", 10), ("lime", 1), ("blue", 10)):
        one.feed(_color(name, n))
    one.finish()
    got = _frames(tmp_path / "a.mp4")
    assert len(got) == 21
    assert [int(got[n].argmax()) for n in (0, 9, 10, 11, 20)] == [0, 0, 1, 2, 2]
    assert seen[-1] == 21 and seen == sorted(seen)


def test_the_encoders_own_reason_is_given(tmp_path):
    one = _one(tmp_path / "a.mp4", ["-c:v", "no_such_encoder"])
    with pytest.raises(EncoderFailed) as exc:
        one.feed(_color("red", 300))
        one.finish()
    one.stop()
    assert "no_such_encoder" in str(exc.value) and "Broken pipe" not in str(exc.value)


def test_a_piece_that_cannot_be_drawn_gives_its_own_reason(tmp_path):
    one = _one(tmp_path / "a.mp4")
    with pytest.raises(RenderFailed) as exc:
        one.feed(["-i", str(tmp_path / "gone.mp4")])
    one.stop()
    assert not isinstance(exc.value, EncoderFailed) and "gone.mp4" in str(exc.value)


def test_stopping_ends_both_programs(tmp_path):
    asked = []
    one = _one(tmp_path / "a.mp4", cancel=lambda: bool(asked), on_frame=lambda n: asked.append(n) if n else None)
    began = time.monotonic()
    with pytest.raises(RenderCancelled):
        one.feed(["-re", *_color("red", 3000)])  # 100 seconds if nobody stops it
    assert time.monotonic() - began < 60
    assert one.running == 0


def test_stop_twice_is_fine(tmp_path):
    one = _one(tmp_path / "a.mp4")
    one.stop()
    one.stop()
    assert one.running == 0


# -- a program between the piece and the encoder (export/color_chip.py)

STAND_IN = f"""
import sys
n, how = int(sys.argv[1]), sys.argv[2]
size = {W * H * 3}
for k in range(n):
    if how == "breaks" and k == 3:
        print("the chip had trouble", file=sys.stderr); sys.exit(5)
    raw = b""
    while len(raw) < size:
        more = sys.stdin.buffer.read(size - len(raw))
        if not more: sys.exit(3)
        raw += more
    try:
        sys.stdout.buffer.write(bytes((raw[i] | raw[i + 1] << 8) >> 2 for i in range(0, size, 2))); sys.stdout.buffer.flush()
    except BrokenPipeError:
        sys.exit(4)
"""


def _through(n, how="works"):
    return [sys.executable, "-c", STAND_IN, str(n), how]


def test_a_piece_can_go_through_another_program(tmp_path):
    one = _one(tmp_path / "a.mp4")
    one.feed(_color("red", 5))
    one.feed(_color("lime", 5), _through(5), "yuv420p10")
    one.feed(_color("red", 5))
    one.finish()
    got = _frames(tmp_path / "a.mp4")
    assert [int(v.argmax()) for v in got] == [0] * 5 + [1] * 5 + [0] * 5


@pytest.mark.parametrize("program", [_through(9, "breaks"), ["/no/such/program"]])
def test_the_other_programs_trouble_is_told_apart(tmp_path, program):
    one = _one(tmp_path / "a.mp4")
    with pytest.raises(ThroughFailed):
        one.feed(_color("red", 9), program, "yuv420p10")
    one.stop()
    assert one.running == 0


def test_a_piece_that_fails_before_the_other_program_gives_its_own_reason(tmp_path):
    one = _one(tmp_path / "a.mp4")
    with pytest.raises(RenderFailed) as exc:
        one.feed(["-i", str(tmp_path / "gone.mp4")], _through(9), "yuv420p10")
    one.stop()
    assert not isinstance(exc.value, (ThroughFailed, EncoderFailed)) and "gone.mp4" in str(exc.value)


def test_a_picture_that_ends_early_is_the_other_programs_trouble(tmp_path):
    """ffmpeg can be done with fewer frames than were asked for: today's way takes them, so it goes that way."""
    one = _one(tmp_path / "a.mp4")
    with pytest.raises(ThroughFailed):
        one.feed(_color("red", 5), _through(9), "yuv420p10")
    one.stop()


def test_the_encoders_reason_wins_with_another_program_too(tmp_path):
    one = _one(tmp_path / "a.mp4", ["-c:v", "no_such_encoder"])
    with pytest.raises(EncoderFailed) as exc:
        one.feed(_color("red", 300), _through(300), "yuv420p10")
        one.finish()
    one.stop()
    assert "no_such_encoder" in str(exc.value)


def test_stopping_ends_all_three_programs(tmp_path):
    began, asked = time.monotonic(), []
    one = _one(tmp_path / "a.mp4", cancel=lambda: one.running == 3 and time.monotonic() - began > 1 and not asked.append(3))
    with pytest.raises(RenderCancelled):
        one.feed(["-re", *_color("red", 3000)], _through(3000), "yuv420p10")
    assert asked and one.running == 0 and time.monotonic() - began < 60
