"""How much data a saved video really holds a second (export/bitrate.py)."""
from __future__ import annotations

import json
import subprocess

import pytest

from boothsync.export.bitrate import Bitrate, over_target, per_second, read_average, read_bitrate, read_settled


def test_each_second_is_counted_on_its_own():
    b = per_second([(0.0, 1_000_000), (0.5, 1_000_000), (1.0, 500_000), (2.0, 125_000)], 2.5)
    assert b.seconds == (16.0, 4.0)  # the last half second is left out
    assert b.average == pytest.approx(2_625_000 * 8 / 1e6 / 2.5)
    assert b.peak == 4.0  # not the first second


def test_a_file_under_a_second_still_has_a_rate():
    assert per_second([(0.0, 500_000)], 0.5).peak == pytest.approx(8.0)


def test_packets_out_of_order_count_in_their_own_second():
    assert per_second([(1.0, 125_000), (0.9, 250_000), (0.0, 125_000)], 2.0).seconds == (3.0, 1.0)


def test_only_too_big_is_said():
    assert over_target(10.9, 10) is None
    assert over_target(2.0, 10) is None  # black or still: fine
    assert over_target(12.0, 10) == "The file is bigger than planned: 12 Mbps, not 10."


def test_a_real_file_is_read(tmp_path):
    path = tmp_path / "a.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=3",
                    "-f", "lavfi", "-i", "sine=d=3", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(path)], check=True)
    said = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=bit_rate", "-of", "json",
                                      str(path)], capture_output=True, text=True, check=True).stdout)["streams"][0]["bit_rate"]
    got = read_bitrate(path)
    assert len(got.seconds) == 3
    assert got.average == pytest.approx(int(said) / 1e6, rel=0.02)
    assert read_average(path) == pytest.approx(got.average, rel=0.02)


def _hard_first_second(path, seconds):
    """Noise for a second, then a still picture: an encoder's first-second spike, made on purpose."""
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    f"color=gray:s=320x180:r=30:d={seconds},noise=alls=90:allf=t:enable='lt(t,1)'",
                    "-c:v", "libx264", "-preset", "ultrafast", "-g", "15", "-pix_fmt", "yuv420p", str(path)], check=True)


def test_a_short_file_is_judged_without_its_first_second(tmp_path):
    path = tmp_path / "short.mp4"
    _hard_first_second(path, 5)
    b = read_bitrate(path)
    assert b.seconds[0] > 5 * b.peak  # the spike is there
    assert read_settled(path) == pytest.approx(sum(b.seconds[1:]) / 4)
    assert read_settled(path) < read_average(path) / 2


def test_a_long_file_is_judged_from_its_index(tmp_path):
    path = tmp_path / "long.mp4"
    _hard_first_second(path, 61)
    assert read_settled(path) == read_average(path)


def test_a_file_of_one_second_is_judged_whole(tmp_path):
    path = tmp_path / "one.mp4"
    _hard_first_second(path, 1)
    assert read_settled(path) == pytest.approx(read_bitrate(path).average, rel=0.01)


def test_a_file_that_cannot_be_read_says_so(tmp_path):
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"no")
    with pytest.raises(ValueError):
        read_bitrate(bad)
    with pytest.raises(ValueError):
        read_average(bad)
    with pytest.raises(ValueError):
        read_settled(bad)
