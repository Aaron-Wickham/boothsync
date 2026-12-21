"""Clipped and silent camera sound flagged on the recording after an import (media/audio_health.py)."""
from __future__ import annotations

import numpy as np
import soundfile as sf

from boothsync.media.audio_health import (
    CLIP_PREFIX, SILENT_PREFIX, AudioHealth, health_warnings, measure_file, measure_recording, submit_audio_check,
)

SR = 48000


def _wav(tmp_path, name, x):
    p = tmp_path / name
    sf.write(str(p), x.astype(np.float32), SR, subtype="PCM_16")
    return p


def test_a_clipped_recording_is_flagged(tmp_path):
    rng = np.random.default_rng(1)
    x = np.clip(rng.standard_normal((SR * 10, 2)) * 0.8, -1, 1)  # ~20 % of samples over full scale
    h = measure_file(_wav(tmp_path, "hot.wav", x))
    assert h.read and h.clipped > 0.05 and h.silent == 0
    (w,) = health_warnings(h)
    assert w.startswith(CLIP_PREFIX) and "Pick another camera for the room sound." in w


def test_clean_sound_says_nothing_and_lone_peaks_are_not_clipping(tmp_path):
    rng = np.random.default_rng(2)
    x = rng.standard_normal(SR * 10) * 0.1
    x[::4800] = 1.0  # a lone full-scale sample now and then
    h = measure_file(_wav(tmp_path, "ok.wav", x))
    assert h.clipped == 0 and health_warnings(h) == []


def test_silence_is_flagged_and_measured_across_chapters(tmp_path):
    rng = np.random.default_rng(3)
    loud = _wav(tmp_path, "a.wav", rng.standard_normal(SR * 6) * 0.1)
    quiet = _wav(tmp_path, "b.wav", np.zeros(SR * 4))
    h = measure_recording([str(loud), str(quiet)], [True, True])
    assert abs(h.silent - 0.4) < 0.05 and h.seconds == 10
    assert health_warnings(h) == [f"{SILENT_PREFIX} for 40% of it."]
    assert health_warnings(measure_recording([str(quiet)], [True])) == [f"{SILENT_PREFIX}: its mic may have been off."]
    assert health_warnings(AudioHealth()) == []  # nothing read: nothing said


def test_the_check_puts_its_words_on_the_recording(tmp_path):
    rng = np.random.default_rng(1)
    path = _wav(tmp_path, "hot.wav", np.clip(rng.standard_normal(SR * 4) * 0.8, -1, 1))
    from types import SimpleNamespace

    from boothsync.project.models import Recording

    rec = Recording(id="r1", files=[str(path)], media=[], duration_s=4.0, warnings=["Its sound clips (old)", "other"])
    project = SimpleNamespace(cameras=[SimpleNamespace(recordings=[rec])])

    class Svc:
        store = SimpleNamespace(load=lambda pid: project)

        def mutate(self, pid, fn):
            return fn(project)

    import boothsync.api.services as services

    orig = services.find_recording
    services.find_recording = lambda p, rid: rec
    try:
        (fut,) = submit_audio_check(Svc(), "p", ["r1"])
        fut.result(timeout=30)
    finally:
        services.find_recording = orig
    assert rec.warnings[0] == "other" and rec.warnings[1].startswith(CLIP_PREFIX) and len(rec.warnings) == 2
