"""The crowd bed rendered on the master's clock (export/crowd_stem.py), on synthetic WAVs."""
from __future__ import annotations

from datetime import datetime

import numpy as np
import pytest
import soundfile as sf

from conftest import make_wav
from boothsync.export import crowd_stem
from boothsync.export.crowd_stem import Bed, bed_stretches, edge_gain, ensure_stem, render_stem
from boothsync.media.audio_clip import soft_limit
from boothsync.project.models import Camera, Fps, MediaInfo, Project, ProjectSettings, Recording, SyncResult
from boothsync.sync.service import to_recording

SR = 48000


def _media(path, dur, audio=True):
    return MediaInfo(
        path=str(path), duration_s=dur, width=1920, height=1080, fps=Fps(num=25, den=1), video_codec="h264",
        bit_depth=8, aspect_label="16:9", color_profile="standard", color_confidence=1.0, has_audio=audio,
        audio_sample_rate=48000, creation_time=None, camera_model=None, is_gopro=False, variable_fps=False,
    )


def _rec(rid, files):
    """files: (path, seconds[, has sound])."""
    media = [_media(*f) for f in files]
    return Recording(id=rid, files=[m.path for m in media], media=media, duration_s=sum(m.duration_s for m in media))


def _sync(offset, drift=0.0):
    # confirmed (decision_rev): a recording under 5 s is in the crowd sound only once confirmed (boothsync.edit.guard)
    return SyncResult(offset_s=offset, drift_ppm=drift, confidence=0.9, status="ok", decision_rev=1)


def _project(recs, syncs):
    cam = Camera(id="c1", label="GOPRO 1", recordings=recs)
    return Project(id="p", name="Set", created_at=datetime(2026, 1, 1), cameras=[cam], sync=syncs,
                   settings=ProjectSettings(fps=Fps(num=25, den=1)))


def _read(path):
    data, sr = sf.read(str(path), dtype="float32", always_2d=True)
    return data, sr


def _click(n, centre):
    """A band-limited click whose peak sits at the (fractional) sample `centre`."""
    i0 = int(centre) - 24
    idx = np.arange(i0, i0 + 49)
    x = idx - centre
    out = np.zeros(n, dtype=np.float32)
    out[idx] = (0.8 * np.sinc(x * 0.5) * np.hanning(51)[1:-1]).astype(np.float32)  # half-band: survives any resampler
    return out, idx


def _peak_at(x, around, sr):
    """The time (s) of the peak of `x` near sample `around`, between samples by a parabola."""
    lo = int(around) - 200
    seg = x[lo: lo + 400]
    i = int(np.argmax(seg))
    a, b, c = seg[i - 1], seg[i], seg[i + 1]
    return (lo + i + 0.5 * (a - c) / (a - 2 * b + c)) / sr


def test_the_bed_stays_on_the_master_across_two_hours_of_drift(tmp_path):
    """A camera 25.89 ppm fast, in one 2 h file. Laid on the timeline as the file, with only its in-point
    put right, it ends 186 ms late (an echo on every kick); the stem follows the sync model throughout."""
    sr = 8000  # the clock maths is the same at any rate; this keeps the test quick
    hours = 2 * 3600.0
    sync = _sync(-30.0, drift=25.89)
    dur = hours + 60.0
    n = int(dur * sr)
    cam = np.zeros(n, dtype=np.float32)
    beats = [5.0, 600.25, 1800.5, 3600.125, 5400.75, hours - 5.0]  # master seconds
    for t in beats:
        click, idx = _click(n, to_recording(sync, t) * sr)
        cam[idx] = click[idx]
    path = make_wav(tmp_path, "cam.wav", cam, sr=sr)
    p = _project([_rec("r1", [(path, dur)])], {"r1": sync})
    stem = render_stem(p, "c1", 0.0, hours, tmp_path / "stem.wav", sr=sr)
    data, got_sr = _read(stem.path)
    assert got_sr == sr and len(data) == int(hours * sr) and stem.channels == 1
    errors = [abs(_peak_at(data[:, 0], t * sr, sr) - t) for t in beats]
    print("bed against master (ms):", [round(e * 1000, 4) for e in errors])
    assert max(errors) < 0.0002, errors  # a fifth of a millisecond, start to end
    # what the file played at the camera's own speed from a right in-point would be out by at the last beat
    naive = (to_recording(sync, beats[-1]) - to_recording(sync, 0.0)) - beats[-1]
    assert abs(naive) > 0.18


def test_the_bed_fades_at_each_side_of_a_gap_and_is_silent_inside(tmp_path):
    level = 0.5
    one = make_wav(tmp_path, "one.wav", np.full(10 * SR, level, dtype=np.float32))
    two = make_wav(tmp_path, "two.wav", np.full(10 * SR, level, dtype=np.float32))
    p = _project([_rec("r1", [(one, 10.0)]), _rec("r2", [(two, 10.0)])], {"r1": _sync(2.0), "r2": _sync(15.0)})
    stem = render_stem(p, "c1", 0.0, 30.0, tmp_path / "stem.wav")
    x = _read(stem.path)[0][:, 0]
    fade = crowd_stem.EDGE_FADE_S
    at = lambda t: x[round(t * SR)]  # noqa: E731
    assert np.all(x[: 2 * SR] == 0) and np.all(x[12 * SR + 1: 15 * SR] == 0) and np.all(x[25 * SR + 1:] == 0)
    for start in (2.0, 15.0):  # up from silence over the fade, never a step
        assert abs(at(start)) < 1e-3 and at(start + fade / 2) == pytest.approx(level / 2, abs=0.01)
        assert at(start + fade) == pytest.approx(level, abs=1e-3)
    for end in (12.0, 25.0):
        assert at(end - fade) == pytest.approx(level, abs=1e-3) and at(end - fade / 2) == pytest.approx(level / 2, abs=0.01)
        assert abs(at(end - 1 / SR)) < 1e-3
    assert at(7.0) == pytest.approx(level, abs=1e-3)
    assert np.max(np.abs(np.diff(x))) < level * 0.01  # the largest step between two samples: no click anywhere
    assert stem.peak == pytest.approx(level, abs=1e-3)


def test_chapters_are_joined_without_a_fade_or_a_slip(tmp_path):
    t = np.arange(20 * SR) / SR
    tone = (0.4 * np.sin(2 * np.pi * 220.0 * t)).astype(np.float32)
    a = make_wav(tmp_path, "a.wav", tone[: 8 * SR])
    b = make_wav(tmp_path, "b.wav", tone[8 * SR:])
    sync = _sync(3.0)
    p = _project([_rec("r1", [(a, 8.0), (b, 12.0)])], {"r1": sync})
    assert [(s.a, s.b) for s in bed_stretches(p, "c1")] == [(3.0, 23.0)]
    stem = render_stem(p, "c1", 0.0, 25.0, tmp_path / "stem.wav")
    x = _read(stem.path)[0][:, 0]
    want = np.zeros(25 * SR, dtype=np.float32)
    want[3 * SR: 23 * SR] = tone
    inner = slice(3 * SR + 2000, 23 * SR - 2000)  # away from the fades at the sound's own two ends
    assert np.max(np.abs(x[inner] - want[inner])) < 2e-3


def test_a_chapter_without_sound_is_a_gap(tmp_path):
    a = make_wav(tmp_path, "a.wav", np.full(4 * SR, 0.3, dtype=np.float32))
    c = make_wav(tmp_path, "c.wav", np.full(4 * SR, 0.3, dtype=np.float32))
    p = _project([_rec("r1", [(a, 4.0), (tmp_path / "b.mp4", 4.0, False), (c, 4.0)])], {"r1": _sync(0.0)})
    assert [(s.a, s.b) for s in bed_stretches(p, "c1")] == [(0.0, 4.0), (8.0, 12.0)]
    x = _read(render_stem(p, "c1", 0.0, 12.0, tmp_path / "stem.wav").path)[0][:, 0]
    assert np.all(x[4 * SR + 1: 8 * SR] == 0) and x[2 * SR] == pytest.approx(0.3, abs=1e-3)
    assert x[10 * SR] == pytest.approx(0.3, abs=1e-3)


def test_a_window_read_on_its_own_is_the_same_sound_as_the_whole_render(tmp_path):
    """"Hear it" reads a few seconds from the middle; it must be what the exported stem holds there."""
    rng = np.random.default_rng(4)
    noise = (rng.standard_normal(30 * SR) * 0.2).astype(np.float32)
    a = make_wav(tmp_path, "a.wav", noise[: 11 * SR])
    b = make_wav(tmp_path, "b.wav", noise[11 * SR:])
    p = _project([_rec("r1", [(a, 11.0), (b, 19.0)])], {"r1": _sync(-1.5, drift=40.0)})
    whole = _read(render_stem(p, "c1", 0.0, 28.0, tmp_path / "stem.wav").path)[0][:, 0]
    with Bed(p, "c1") as bed:
        part = bed.mono(7.3, 6 * SR)  # across the chapter join at master 9.5
    i0 = round(7.3 * SR)
    assert np.max(np.abs(part - whole[i0: i0 + 6 * SR])) < 2 / 32768


def test_a_stereo_camera_gives_a_stereo_stem(tmp_path):
    left = np.full(3 * SR, 0.2, dtype=np.float32)
    path = make_wav(tmp_path, "st.wav", np.stack([left, -left], axis=1))
    p = _project([_rec("r1", [(path, 3.0)])], {"r1": _sync(0.0)})
    stem = render_stem(p, "c1", 0.0, 3.0, tmp_path / "stem.wav")
    x = _read(stem.path)[0]
    assert stem.channels == 2 and x.shape[1] == 2
    assert x[SR, 0] == pytest.approx(0.2, abs=1e-3) and x[SR, 1] == pytest.approx(-0.2, abs=1e-3)


def test_a_mono_chapter_among_stereo_ones_keeps_its_level(tmp_path):
    side = np.full(3 * SR, 0.4, dtype=np.float32)
    st = make_wav(tmp_path, "st.wav", np.stack([side, side], axis=1))
    mono = make_wav(tmp_path, "mono.wav", side)
    p = _project([_rec("r1", [(st, 3.0), (mono, 3.0)])], {"r1": _sync(0.0)})
    x = _read(render_stem(p, "c1", 0.0, 6.0, tmp_path / "stem.wav").path)[0]
    assert x.shape[1] == 2 and np.allclose(x[SR], 0.4, atol=1e-3) and np.allclose(x[4 * SR], 0.4, atol=1e-3)


def test_the_stem_never_reaches_full_scale(tmp_path):
    """A camera that clipped: between its flat-topped samples the true wave overshoots. The stem bends
    that under full scale instead of clipping it again."""
    t = np.arange(4 * SR) / SR
    square = np.clip(3.0 * np.sin(2 * np.pi * 5000.0 * t), -1.0, 1.0).astype(np.float32)
    path = make_wav(tmp_path, "hot.wav", square)
    p = _project([_rec("r1", [(path, 4.0)])], {"r1": _sync(0.0, drift=300.0)})
    stem = render_stem(p, "c1", 0.0, 4.0, tmp_path / "stem.wav")
    assert 0.9 < stem.peak < 1.0
    x = np.linspace(-3, 3, 601, dtype=np.float32)
    y = soft_limit(x)
    assert np.all(np.abs(y) < 1.0) and np.all(np.diff(y) >= 0)
    assert np.array_equal(y[np.abs(x) <= 0.9], x[np.abs(x) <= 0.9])


def test_files_that_are_away_give_no_stem(tmp_path):
    p = _project([_rec("r1", [(tmp_path / "gone.mp4", 20.0)])], {"r1": _sync(0.0)})
    assert render_stem(p, "c1", 0.0, 10.0, tmp_path / "stem.wav") is None
    assert not list(tmp_path.iterdir())
    with Bed(p, "c1") as bed:  # a preview still answers: silence
        assert not bed.mono(2.0, SR).any() and bed.unread


def test_no_sound_over_the_window_gives_no_stem(tmp_path):
    path = make_wav(tmp_path, "a.wav", np.full(2 * SR, 0.3, dtype=np.float32))
    p = _project([_rec("r1", [(path, 2.0)])], {"r1": _sync(100.0)})
    assert render_stem(p, "c1", 0.0, 10.0, tmp_path / "stem.wav") is None


def test_the_same_export_again_reuses_the_stem(tmp_path, monkeypatch):
    path = make_wav(tmp_path, "a.wav", np.full(4 * SR, 0.3, dtype=np.float32))
    p = _project([_rec("r1", [(path, 4.0)])], {"r1": _sync(0.0)})
    first = ensure_stem(p, "c1", 0.0, 4.0, tmp_path / "crowd", "Set full set")
    assert first.path.startswith(str(tmp_path / "crowd" / "Set full set ")) and first.path.endswith(".wav")
    monkeypatch.setattr(crowd_stem, "render_stem", lambda *a, **k: pytest.fail("rendered again"))
    again = ensure_stem(p, "c1", 0.0, 4.0, tmp_path / "crowd", "Set full set")
    assert again == first
    monkeypatch.undo()
    p.sync["r1"] = _sync(0.25)  # the camera moved on the master: another stem
    assert ensure_stem(p, "c1", 0.0, 4.0, tmp_path / "crowd", "Set full set").path != first.path


def test_a_render_can_be_stopped_and_leaves_nothing(tmp_path):
    path = make_wav(tmp_path, "a.wav", np.full(20 * SR, 0.3, dtype=np.float32))
    p = _project([_rec("r1", [(path, 20.0)])], {"r1": _sync(0.0)})
    calls = iter([False, True])
    out = tmp_path / "out"
    with pytest.raises(crowd_stem.StemCancelled):
        render_stem(p, "c1", 0.0, 20.0, out / "stem.wav", cancel=lambda: next(calls))
    assert not list(out.iterdir())


def test_edge_gain_ramps_only_at_the_sounds_own_edges(tmp_path):
    p = _project([_rec("r1", [(tmp_path / "a.mp4", 10.0)]), _rec("r2", [(tmp_path / "b.mp4", 10.0)])],
                 {"r1": _sync(0.0), "r2": _sync(15.0)})
    st = bed_stretches(p, "c1")
    g = lambda t: edge_gain(st, t, 1.0, 5.0, 30.0)  # noqa: E731  the sequence runs over master [5, 30]
    assert g(5.0) == 1.0  # the sound was already going at the sequence's start: no ramp of its own
    assert g(9.0) == 1.0 and 0 < g(9.5) < 1 and g(10.0) == pytest.approx(0.0, abs=1e-9) and g(12.0) == 0.0
    assert g(15.0) == pytest.approx(0.0, abs=1e-9) and g(16.0) == pytest.approx(1.0) and g(25.0) == pytest.approx(0.0, abs=1e-9)
    assert np.allclose(edge_gain(st, np.array([9.0, 12.0, 16.0]), 1.0, 5.0, 30.0), [1.0, 0.0, 1.0])


# -- the fast paths: the master read from disk, the camera decoded ahead -----------------


def test_the_master_is_read_from_the_wav_as_ffmpeg_would_give_it(tmp_path):
    rng = np.random.default_rng(3)
    stereo = (rng.standard_normal((SR * 3, 2)) * 0.2).astype(np.float32)
    path = tmp_path / "master.wav"
    sf.write(str(path), stereo, SR, subtype="PCM_24")
    reader = crowd_stem._MasterReader(path, SR)
    assert reader._fh is not None  # read straight from the file, no ffmpeg
    for i0, n in [(SR, SR // 2), (-500, 2000), (SR * 3 - 700, 2000)]:
        got = reader.read(i0, n)
        want = crowd_stem._master_mono(path, i0, n, SR)
        assert got.shape == (n,)
        assert np.max(np.abs(got - want)) < 1e-4  # ffmpeg's 16-bit rounding only
    assert not reader.read(-5000, 100).any() and not reader.read(SR * 10, 100).any()
    reader.close()


def test_a_master_at_another_rate_still_goes_through_ffmpeg(tmp_path):
    path = make_wav(tmp_path, "m44.wav", np.zeros(44100, dtype=np.float32), sr=44100)
    reader = crowd_stem._MasterReader(path, SR)
    assert reader._fh is None
    assert reader.read(0, 1000).shape == (1000,)


def test_read_ahead_gives_every_byte_in_order():
    import io

    data = bytes(range(256)) * 5000
    ahead = crowd_stem._ReadAhead(io.BufferedReader(io.BytesIO(data)))
    got = b"".join(ahead.read(n) for n in (1, 70000, 3, 500000, 10**6))
    assert got == data
    assert ahead.read(10) == b""  # the end
    ahead.close()


def test_render_reports_its_progress(tmp_path):
    rng = np.random.default_rng(5)
    wav = make_wav(tmp_path, "cam.wav", (rng.standard_normal(SR * 12) * 0.1).astype(np.float32))
    p = _project([_rec("r1", [(wav, 12.0)])], {"r1": _sync(0.0)})
    seen: list[float] = []
    stem = render_stem(p, "c1", 0.0, 11.0, tmp_path / "s.wav", progress=seen.append)
    assert stem is not None
    assert seen and seen == sorted(seen) and seen[-1] == 1.0
