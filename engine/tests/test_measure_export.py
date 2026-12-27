"""Measuring saved videos on real footage (python -m boothsync.measure_export)."""
from __future__ import annotations

import json
import subprocess

from boothsync import measure_export as me
from boothsync.export.bitrate import Bitrate
from boothsync.measure_export import passes, wins


def test_what_passes():
    assert passes(Bitrate(10.4, (90, 10, 16.4)), 10, 15)  # the first second is let off
    assert not passes(Bitrate(10.6, (10, 10)), 10, 15)
    assert not passes(Bitrate(10, (10, 16.6)), 10, 15)


def test_wins_counts_only_x264():
    assert wins(["A", "B", "same"], ["A", "A", "B"]) == 1


def test_pairs_hide_which_is_which_and_match_in_size(tmp_path, monkeypatch):
    src, out = tmp_path / "in", tmp_path / "out"
    src.mkdir()
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=2", "-pix_fmt", "yuv420p", str(src / "a.mp4")], check=True)
    monkeypatch.setattr(me, "PAIRS", [("360p", 640, 360, 1)])
    monkeypatch.setattr(me, "encoder_args", lambda *a: ("", ["-c:v", "libx264", "-pix_fmt", "yuv420p"]))  # GitHub's Macs have no video encoder
    me.pairs(src, out)
    key = json.loads((out / "key.json").read_text())
    assert list(key) == ["360p-01"] and key["360p-01"] in ("A", "B")
    assert sorted(p.name for p in out.glob("*.mp4")) == ["360p-01-A.mp4", "360p-01-B.mp4"]
    a, b = ((out / f"360p-01-{x}.mp4").stat().st_size for x in "AB")
    assert abs(a - b) < 0.25 * max(a, b)
