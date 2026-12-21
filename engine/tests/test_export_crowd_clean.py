"""The PA taken out of the crowd bed (export/crowd_clean.py), proven on a synthetic room: music played
through a PA (late, filtered, with a room echo) plus a crowd that has nothing to do with it."""
from __future__ import annotations

from datetime import datetime

import numpy as np
import pytest
import soundfile as sf
from scipy.signal import butter, fftconvolve, sosfilt

from boothsync.export.crowd_clean import Cleaner, find_lag, high_pass_gain, music_drop_db
from boothsync.export.crowd_stem import Bed, render_stem, stem_key
from boothsync.project.models import Camera, Fps, MediaInfo, Project, ProjectSettings, Recording, SyncResult

SR = 48000
T = 30
LAG_S = 0.031  # the PA ~10 m from the camera


def _music(rng, n):
    """Chords that change every half second, a kick on every beat and a hat between: 120 bpm."""
    t = np.arange(n) / SR
    x = np.zeros(n)
    for k in range(n // (SR // 2)):
        a, b = k * SR // 2, (k + 1) * SR // 2
        f0 = rng.choice([110, 130.8, 146.8, 164.8, 196])
        for h in (1, 1.25, 1.5, 2):
            x[a:b] += 0.1 * np.sin(2 * np.pi * f0 * h * t[a:b] + rng.uniform(0, 6))
        ln = int(0.25 * SR)
        tt = np.arange(ln) / SR
        seg = 0.6 * np.sin(2 * np.pi * (50 + 80 * np.exp(-tt * 30)) * tt) * np.exp(-tt * 12)
        x[a: a + ln] += seg[: n - a]
        h0 = a + SR // 4
        ln2 = min(int(0.05 * SR), n - h0)
        if ln2 > 0:
            x[h0: h0 + ln2] += 0.2 * rng.standard_normal(ln2) * np.exp(-np.arange(ln2) / SR * 60)
    return x * 0.3 / np.std(x)


def _crowd(rng, n):
    """Crowd-like: band-limited noise swelling and falling, with claps."""
    t = np.arange(n) / SR
    sos = butter(1, [200, 4000], btype="band", fs=SR, output="sos")
    x = sosfilt(sos, rng.standard_normal(n)) * (1 + 0.5 * np.sin(2 * np.pi * 0.3 * t))
    for _ in range(n // SR):
        a = int(rng.integers(0, n - 2000))
        x[a: a + 800] += rng.standard_normal(800) * 0.8 * np.exp(-np.arange(800) / 150)
    return x * 0.1 / np.std(x)


@pytest.fixture(scope="module")
def room():
    rng = np.random.default_rng(1)
    n = SR * T
    music = _music(rng, n)
    crowd = _crowd(rng, n)
    lag = int(LAG_S * SR)
    ir = np.zeros(int(0.08 * SR))
    ir[0] = 1
    ir[1:] = rng.standard_normal(len(ir) - 1) * 0.08 * np.exp(-np.arange(1, len(ir)) / SR * 60)
    pa = fftconvolve(np.concatenate([np.zeros(lag), music])[:n], ir)[:n] * 0.5
    pa = sosfilt(butter(2, 5000, fs=SR, output="sos"), pa)
    return music, pa, crowd


def _reader(sig):
    def raw(i0, n):
        out = np.zeros((n, 1), np.float32)
        lo, hi = max(i0, 0), min(i0 + n, len(sig))
        if hi > lo:
            out[lo - i0: hi - i0, 0] = sig[lo:hi]
        return out
    return raw


def _master(music):
    def read(i0, n):
        out = np.zeros(n, np.float32)
        lo, hi = max(i0, 0), min(i0 + n, len(music))
        if hi > lo:
            out[lo - i0: hi - i0] = music[lo:hi]
        return out
    return read


A, B = 2 * SR, 28 * SR


def test_the_music_drops_by_at_least_12_db(room):
    music, pa, crowd = room
    out = Cleaner(_reader(pa), _master(music), SR).read(A, B - A)[:, 0]
    assert music_drop_db(pa[A:B], out) >= 12.0


def test_a_crowd_on_its_own_survives(room):
    music, pa, crowd = room
    out = Cleaner(_reader(crowd), _master(music), SR).read(A, B - A)[:, 0]
    assert abs(music_drop_db(crowd[A:B], out)) < 1.0


def test_in_the_room_the_music_goes_and_the_crowd_stays(room):
    """Both at once (the PA 9 dB over the crowd): projected on each, the music's part of the bed drops
    by more than 12 dB and the crowd's stays within 1.5 dB."""
    music, pa, crowd = room
    out = Cleaner(_reader(pa + crowd), _master(music), SR).read(A, B - A)[:, 0].astype(np.float64)
    p, c = pa[A:B], crowd[A:B]
    music_left = np.dot(out, p) / np.dot(p, p)
    crowd_left = np.dot(out, c) / np.dot(c, c)
    assert -20 * np.log10(abs(music_left)) >= 12.0
    assert -20 * np.log10(crowd_left) < 1.5


def test_the_delay_is_found(room):
    music, pa, crowd = room
    c = Cleaner(_reader(pa + crowd), _master(music), SR)
    lag, _a = c.params(0)
    assert lag == pytest.approx(LAG_S * SR, abs=3)
    seg = (pa + crowd)[: SR * 10]
    pad = np.concatenate([np.zeros(12000), music[: SR * 10 + 12000]])
    lag2, sharp = find_lag(seg, pad, 12000)
    assert lag2 == pytest.approx(LAG_S * SR, abs=3) and sharp > 5


def test_any_window_gives_the_same_samples(room):
    """Frames sit on the master's own grid: the stem's blocks and a preview's window agree exactly."""
    music, pa, crowd = room
    x = pa + crowd
    one = Cleaner(_reader(x), _master(music), SR).read(5 * SR, 12 * SR)
    two = Cleaner(_reader(x), _master(music), SR).read(3 * SR + 777, 20 * SR)
    off = 5 * SR - (3 * SR + 777)
    assert np.max(np.abs(one - two[off: off + len(one)])) < 1e-6


def test_without_a_master_the_high_pass_keeps_what_is_over_the_bass(room):
    music, pa, crowd = room
    c = Cleaner(_reader(pa + crowd), None, SR)
    assert c.method == "high_pass"
    t = np.arange(SR * 4) / SR
    low, high = np.sin(2 * np.pi * 50 * t), np.sin(2 * np.pi * 1000 * t)
    lo_out = Cleaner(_reader(low), None, SR).read(SR, 2 * SR)[:, 0]
    hi_out = Cleaner(_reader(high), None, SR).read(SR, 2 * SR)[:, 0]
    assert music_drop_db(low[SR: 3 * SR], lo_out) > 30
    assert abs(music_drop_db(high[SR: 3 * SR], hi_out)) < 0.1
    g = high_pass_gain(SR)
    assert g[0] == 0 and g[-1] == 1


def _media(path, dur):
    return MediaInfo(path=str(path), duration_s=dur, width=1920, height=1080, fps=Fps(num=25, den=1),
                     video_codec="h264", bit_depth=8, aspect_label="16:9", color_profile="standard",
                     color_confidence=1.0, has_audio=True, audio_sample_rate=SR, creation_time=None,
                     camera_model=None, is_gopro=False, variable_fps=False)


def test_the_stem_is_rendered_with_the_pa_taken_out(room, tmp_path):
    """Through the bed (a camera's file on the master's clock), with the master as a file."""
    music, pa, crowd = room
    sf.write(str(tmp_path / "master.wav"), music.astype(np.float32), SR, subtype="FLOAT")
    sf.write(str(tmp_path / "room.wav"), (pa + crowd).astype(np.float32), SR, subtype="FLOAT")
    rec = Recording(id="r", files=[str(tmp_path / "room.wav")], media=[_media(tmp_path / "room.wav", T)], duration_s=T)
    p = Project(id="p", name="P", created_at=datetime(2026, 1, 1), master_audio=_media(tmp_path / "master.wav", T),
                cameras=[Camera(id="c", label="Cam", recordings=[rec])],
                sync={"r": SyncResult(offset_s=0.0, drift_ppm=0.0, confidence=1.0, status="ok")},
                settings=ProjectSettings(fps=Fps(num=25, den=1)))
    master = tmp_path / "master.wav"
    stem = render_stem(p, "c", 2.0, 26.0, tmp_path / "clean.wav", clean="subtract", master=master)
    x, _ = sf.read(stem.path, dtype="float64")
    p_, c_ = pa[A:B], crowd[A:B]
    assert -20 * np.log10(abs(np.dot(x[: len(p_)], p_) / np.dot(p_, p_))) >= 12.0
    assert -20 * np.log10(np.dot(x[: len(c_)], c_) / np.dot(c_, c_)) < 2.0
    # the cleaning is part of the stem's name; off, the name is the one it always had
    assert stem_key(p, "c", 2.0, 26.0, clean="subtract", master=master) != stem_key(p, "c", 2.0, 26.0)
    with Bed(p, "c", SR, clean="subtract", master=master) as bed:
        assert bed.read(40.0, SR).max() == 0  # where the camera has nothing: silence
