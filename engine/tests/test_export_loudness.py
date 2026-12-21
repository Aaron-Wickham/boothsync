"""Room-sound loudness match against the master, on synthetic WAVs."""
from __future__ import annotations

import numpy as np
import pytest

from conftest import make_wav
from boothsync.export.loudness import room_gain_db
from boothsync.project.models import Recording, SyncResult

SR = 48000


def _tone(seconds, amp, seed=1):
    rng = np.random.default_rng(seed)
    return (rng.standard_normal(int(seconds * SR)) * amp).astype(np.float32)


def _rec(path, dur):
    return Recording(id="r1", files=[str(path)], media=[], duration_s=dur)


def _sync(offset=0.0):
    return SyncResult(offset_s=offset, drift_ppm=0.0, confidence=0.9, status="ok")


def _gain(tmp_path, master_amp, room_amp, offset=0.0, t0=2.0, t1=7.0):
    master = make_wav(tmp_path, "m.wav", _tone(20, master_amp))
    room = make_wav(tmp_path, "r.wav", _tone(20, room_amp, seed=2))
    return room_gain_db(master, _rec(room, 20.0), _sync(offset), t0, t1)


def test_a_quieter_room_gets_a_boost(tmp_path):
    assert abs(_gain(tmp_path, 0.1, 0.1 * 10 ** (-10 / 20)) - 10.0) < 0.1


def test_a_louder_room_gets_a_cut(tmp_path):
    assert abs(_gain(tmp_path, 0.05, 0.1) - (-6.02)) < 0.1


def test_silence_gives_zero(tmp_path):
    assert _gain(tmp_path, 0.1, 0.0) == 0.0
    assert _gain(tmp_path, 0.0, 0.1) == 0.0


def test_gain_is_clamped_to_premieres_level_range(tmp_path):
    import math

    from boothsync.export.loudness import MAX_DB

    # Premiere's clip Level tops out at 3.98109 (+12 dB); a cut can go down to -24 dB
    assert MAX_DB == 20 * math.log10(3.98109)
    assert _gain(tmp_path, 0.2, 0.2 * 10 ** (-40 / 20)) == MAX_DB
    assert 10 ** (MAX_DB / 20) <= 3.98109 + 1e-9
    assert _gain(tmp_path, 0.002, 0.2) == -24.0


def test_window_is_read_at_the_synced_position(tmp_path):
    # room t = master t - offset: the room clip is loud only where it lines up with master [2, 7]
    master = make_wav(tmp_path, "m.wav", _tone(20, 0.1))
    room_audio = _tone(20, 0.1, seed=2)
    room_audio[: 3 * SR] *= 0.1  # quiet before room t = 3, i.e. master t < 5 at offset 2
    room = make_wav(tmp_path, "r.wav", room_audio)
    g = room_gain_db(master, _rec(room, 20.0), _sync(2.0), 5.0, 10.0)
    assert abs(g) < 0.2


def test_audio_channels_reads_the_first_audio_stream(tmp_path):
    import soundfile as sf
    from boothsync.media.probe import audio_channels

    mono = make_wav(tmp_path, "mono.wav", _tone(1, 0.1))
    stereo = tmp_path / "st.wav"
    sf.write(str(stereo), np.zeros((SR, 2), dtype=np.float32), SR)
    assert audio_channels(mono) == 1 and audio_channels(stereo) == 2
    assert audio_channels(tmp_path / "missing.wav") == 2


def test_a_failed_probe_is_not_cached(tmp_path, monkeypatch):
    from boothsync.media import probe
    from boothsync.media.ffmpeg import FFmpegError

    wav = make_wav(tmp_path, "m.wav", _tone(1, 0.1))
    real = probe.run_ffprobe
    calls = []

    def flaky(path, *a, **k):
        calls.append(1)
        if len(calls) == 1:
            raise FFmpegError("boom")
        return real(path, *a, **k)

    monkeypatch.setattr(probe, "run_ffprobe", flaky)
    assert probe.audio_channels(wav, default=2) == 2  # failed: the default, not remembered
    assert probe.audio_channels(wav, default=2) == 1  # probed again
    assert probe.audio_channels(wav, default=2) == 1 and len(calls) == 2  # now cached


def test_a_window_across_a_chapter_boundary_reads_both_files(tmp_path):
    """A level window that starts in one chapter and ends in the next used to read only the first file
    (silence, or the wrong sound, for the rest)."""
    from boothsync.export.loudness import recording_window
    from test_export_crowd_stem import _media

    a = make_wav(tmp_path, "a.wav", np.full(4 * SR, 0.25, dtype=np.float32))
    b = make_wav(tmp_path, "b.wav", np.full(4 * SR, 0.5, dtype=np.float32))
    rec = Recording(id="r1", files=[str(a), str(b)], media=[_media(a, 4.0), _media(b, 4.0)], duration_s=8.0)
    x = recording_window(rec, 2.0, 4.0)  # recording 2-6 s: two seconds of each file
    assert len(x) == 4 * SR
    assert np.allclose(x[: 2 * SR - 100], 0.25, atol=1e-3) and np.allclose(x[2 * SR + 100:], 0.5, atol=1e-3)
    # and a window wholly in the second file is read from it at the right place
    assert np.allclose(recording_window(rec, 5.0, 2.0), 0.5, atol=1e-3)


def test_master_peak_reads_the_true_peak_once(tmp_path, monkeypatch):
    from boothsync.export import loudness

    t = np.arange(6 * SR) / SR
    # a sine at a quarter of the sample rate, 45 degrees off the samples: every sample is 0.5, the wave peaks at 0.707
    tone = (0.7071 * np.sin(2 * np.pi * (SR / 4) * t + np.pi / 4)).astype(np.float32)
    path = make_wav(tmp_path, "m.wav", tone)
    db = loudness.master_peak_db(path)
    assert db == pytest.approx(20 * np.log10(0.7071), abs=0.3)  # not the -6 dB the samples alone show
    monkeypatch.setattr(loudness.subprocess, "Popen", lambda *a, **k: pytest.fail("measured again"))
    assert loudness.master_peak_db(path) == db
    assert loudness.master_peak_db(tmp_path / "gone.wav") is None
