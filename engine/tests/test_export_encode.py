"""One encoder for a whole video, fed by many pieces (export/encode.py)."""
from __future__ import annotations

import subprocess
import time

import numpy as np
import pytest

from boothsync.export.encode import EncoderFailed, OneEncoder, RenderCancelled, RenderFailed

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
    assert time.monotonic() - began < 15
    assert one.running == 0


def test_stop_twice_is_fine(tmp_path):
    one = _one(tmp_path / "a.mp4")
    one.stop()
    one.stop()
    assert one.running == 0
