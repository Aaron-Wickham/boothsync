"""A drive that stops answering never holds a request for ever."""
from __future__ import annotations

import subprocess
import sys

import pytest

from boothsync.media import waveform
from boothsync.media.ffmpeg import FFmpegError


def test_a_waveform_whose_file_stops_answering_fails_instead_of_drawing_half_of_it(tmp_path, monkeypatch):
    real = subprocess.Popen
    stuck = [sys.executable, "-c", "import sys, time; sys.stdout.buffer.write(bytes(waveform_bytes)); sys.stdout.flush(); time.sleep(60)"
             .replace("waveform_bytes", str(waveform._CHUNK_SAMPLES * 2))]
    monkeypatch.setattr(waveform.subprocess, "Popen", lambda _cmd, **kw: real(stuck, **kw))
    monkeypatch.setattr(waveform, "ONE_SHOT_S", 1.0)
    with pytest.raises(FFmpegError, match="stopped answering"):
        list(waveform._samples(tmp_path / "x.wav", []))
