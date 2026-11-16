from __future__ import annotations

import numpy as np

from conftest import make_video, make_wav, noise_bursts
from setcut.media.probe import probe_file


def test_probe_basic(tmp_path):
    info = probe_file(make_video(tmp_path, "a.mp4"))
    assert info.fps.num == 30000
    assert info.aspect_label == "16:9"
    assert info.has_audio is True
    assert abs(info.duration_s - 3.0) < 0.05
    assert info.video_codec == "h264"
    assert info.bit_depth == 8
    assert info.variable_fps is False
    assert info.color_profile == "standard"
    assert info.is_gopro is False


def test_probe_8x7(tmp_path):
    info = probe_file(make_video(tmp_path, "b.mp4", w=1120, h=980, seconds=1.0))
    assert info.aspect_label == "8:7"


def test_probe_10bit(tmp_path):
    info = probe_file(make_video(tmp_path, "c.mp4", pix_fmt="yuv420p10le", seconds=1.0))
    assert info.bit_depth == 10


def test_probe_no_audio(tmp_path):
    info = probe_file(make_video(tmp_path, "d.mp4", no_audio=True, seconds=1.0))
    assert info.has_audio is False
    assert info.audio_sample_rate is None


def test_probe_wav(tmp_path):
    wav = make_wav(tmp_path, "e.wav", noise_bursts(1.0, 48000, 1))
    info = probe_file(wav)
    assert info.fps is None
    assert info.has_audio is True
    assert info.audio_sample_rate == 48000


def test_probe_gopro_and_custom_audio(tmp_path):
    audio = noise_bursts(2.0, 48000, 7)
    info = probe_file(
        make_video(tmp_path, "f.mp4", seconds=2.0, audio=audio, gopro_tags=True)
    )
    assert info.is_gopro is True
    assert info.has_audio is True


def test_probe_gopro_filename_and_unusual_aspect(tmp_path):
    info = probe_file(make_video(tmp_path, "GX010001.MP4", w=320, h=240, seconds=1.0))
    assert info.is_gopro is True
    assert info.aspect_label == "4:3"
    odd = probe_file(make_video(tmp_path, "g.mp4", w=500, h=200, seconds=1.0))
    assert odd.aspect_label == "5:2"


def test_gopro_hero13_aspect(tmp_path):
    from setcut.media.probe import aspect_label

    assert aspect_label(5312, 2988) == "16:9"
    assert aspect_label(1080, 1920) == "9:16"


def test_run_ffmpeg_progress_and_error(tmp_path):
    import pytest

    from setcut.media.ffmpeg import FFmpegError, run_ffmpeg

    src = make_video(tmp_path, "p.mp4", seconds=1.0)
    seen: list[float] = []
    run_ffmpeg(["-i", str(src), "-c", "copy", str(tmp_path / "o.mp4")], 1.0, seen.append)
    assert seen and seen[-1] == 1.0
    with pytest.raises(FFmpegError):
        run_ffmpeg(["-i", str(tmp_path / "missing.mp4"), str(tmp_path / "x.mp4")])
