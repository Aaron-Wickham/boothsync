"""Loudness (export/lufs.py), the sequence mix it measures (export/mixdown.py) and the master trim."""
from __future__ import annotations

import re
import shutil
import subprocess

import numpy as np
import pytest
import soundfile as sf
from scipy.signal import butter, sosfilt

from boothsync.export import render as rendering
from boothsync.export.lufs import Loudness, measure, plan_trim, target_lufs, true_peaks
from boothsync.export.mixdown import _Reader, apply_trim, db, file_peaks, level_at, limited, measure_sequence, mix_blocks, write_mix
from boothsync.export.render import Goes, fit_peaks, render_mp4, save_sound
from boothsync.export.timeline import LEVEL_MAX, ClipItem, ExportSequence, Keyframe, Media, Param, Rate

SR = 48000


def _sine(db, seconds=10.0, f=997.0, ch=2):
    t = np.arange(int(seconds * SR)) / SR
    x = 10 ** (db / 20) * np.sin(2 * np.pi * f * t)
    return np.repeat(x[:, None], ch, axis=1)


def test_a_sine_reads_as_bs1770_says():
    # a full-scale 997 Hz sine in one channel is -3.01 LUFS; on both, its level in dBFS
    one = np.zeros((10 * SR, 2))
    one[:, 0] = _sine(0.0, ch=1)[:, 0]
    assert measure(one, SR).lufs == pytest.approx(-3.01, abs=0.05)
    assert measure(_sine(-20.0), SR).lufs == pytest.approx(-20.0, abs=0.1)


def test_silence_is_gated_out():
    x = np.concatenate([_sine(-20.0, 5.0), np.zeros((20 * SR, 2))])
    assert measure(x, SR).lufs == pytest.approx(-20.0, abs=0.2)  # the silent stretch doesn't pull it down
    assert measure(np.zeros((SR * 2, 2)), SR).lufs is None


def test_true_peak_sees_between_the_samples():
    # a sine at a quarter of the rate, sampled at 45 degrees: the samples miss its top by 3 dB
    n = np.arange(SR)
    x = np.sin(2 * np.pi * n / 4 + np.pi / 4) * 0.5
    got = measure(np.stack([x, x], 1), SR)
    assert 20 * np.log10(0.5 * np.sqrt(0.5)) < got.true_peak_db
    assert got.true_peak_db == pytest.approx(20 * np.log10(0.5), abs=0.3)


def test_the_trim_lands_on_the_target_or_stops_at_the_ceiling():
    t = plan_trim(Loudness(-20.0, -8.0), -14.0)
    assert (t.db, t.lufs, t.true_peak_db, t.peak_limited) == (6.0, -14.0, -2.0, False)
    t = plan_trim(Loudness(-20.0, -4.0), -14.0)  # +6 dB would peak at +2: only +3
    assert (t.db, t.lufs, t.true_peak_db, t.peak_limited) == (3.0, -17.0, -1.0, True)
    assert plan_trim(Loudness(None, None), -14.0).db == 0.0
    assert target_lufs("off", -9) is None and target_lufs("youtube", -9) == -14.0 and target_lufs("custom", -9) == -9.0


def _seq(path, level: Param, frames=250, channels=2):
    m = Media(id="file-1", path=str(path), duration=frames, audio_channels=channels)
    it = ClipItem(name="m", media_id="file-1", start=0, end=frames, src_in=0, src_out=frames, params=[level])
    return ExportSequence(name="s", width=1920, height=1080, rate=Rate(timebase=25, ntsc=False), duration=frames,
                          audio=[[it]], media=[m])


def test_the_mix_follows_the_level_keys_straight_between_frames(tmp_path):
    path = tmp_path / "tone.wav"
    sf.write(str(path), np.ones((10 * SR, 2), dtype=np.float32) * 0.5, SR, subtype="FLOAT")
    level = Param(name="level", value=0.0, keys=[Keyframe(frame=0, value=0.0), Keyframe(frame=100, value=1.0)])
    mix = np.concatenate(list(mix_blocks(_seq(path, level), block_s=1.5)))
    assert mix.shape == (10 * SR, 2)
    assert mix[0, 0] == pytest.approx(0.0, abs=1e-6)
    assert mix[2 * SR, 0] == pytest.approx(0.25, abs=1e-3)  # frame 50 of 100: half way
    assert mix[6 * SR, 1] == pytest.approx(0.5, abs=1e-6)
    assert level_at(ClipItem(name="x", media_id="m", start=0, end=1, src_in=0, src_out=1), np.array([3.0]))[0] == 1.0


def test_a_mono_file_plays_on_both_sides_at_its_own_level(tmp_path):
    path = tmp_path / "mono.wav"
    sf.write(str(path), np.ones(10 * SR, dtype=np.float32) * 0.25, SR, subtype="FLOAT")
    mix = np.concatenate(list(mix_blocks(_seq(path, Param(name="level", value=1.0), channels=1))))
    assert mix[SR] == pytest.approx([0.25, 0.25], abs=1e-6)


def test_trimmed_sequence_measures_at_the_target(tmp_path):
    path = tmp_path / "tone.wav"
    sf.write(str(path), _sine(-26.0).astype(np.float32), SR, subtype="FLOAT")
    seq = _seq(path, Param(name="level", value=1.0))
    m = measure_sequence(seq)
    assert m.lufs == pytest.approx(-26.0, abs=0.15)
    trim = plan_trim(m, -14.0)
    assert not apply_trim(seq, trim.db, LEVEL_MAX)
    assert measure_sequence(seq).lufs == pytest.approx(-14.0, abs=0.15)
    out = write_mix(seq, tmp_path / "mix.wav")
    assert sf.info(str(out)).channels == 2


def test_the_trim_never_takes_a_level_over_premieres_ceiling(tmp_path):
    seq = _seq(tmp_path / "x.wav", Param(name="level", value=3.0, keys=[Keyframe(frame=0, value=3.0)]))
    assert apply_trim(seq, 6.0, LEVEL_MAX)
    p = seq.audio[0][0].params[0]
    assert p.value == LEVEL_MAX and p.keys[0].value == LEVEL_MAX


def test_a_mix_over_the_ceiling_is_eased_down_and_nothing_else_is_touched():
    rng = np.random.default_rng(2)
    x = (rng.standard_normal((100_000, 2)) * 0.1).astype(np.float32)
    x[0] = 1.5
    x[29_999] = -1.8  # beside a block's edge
    x[70_000:70_050, 0] = 1.2
    x[99_999] = 1.4
    whole = np.concatenate(list(limited([x])))
    cut = np.concatenate(list(limited([x[:30_000], x[30_000:30_100], x[30_100:]])))
    assert whole.shape == x.shape and np.allclose(whole, cut, atol=1e-5)  # the blocks make no difference
    assert db(true_peaks(whole).max()) <= -0.99
    far = np.r_[1000:29_000, 31_000:69_000, 71_000:99_000]
    assert np.array_equal(whole[far], x[far])
    under = np.clip(x, -0.8, 0.8) * 0.8  # a master under the ceiling on its own
    assert np.array_equal(np.concatenate(list(limited([under[:50_000], under[50_000:]]))), under)


def test_a_peak_between_the_samples_counts():
    # a quarter of the sample rate, sampled either side of its top: the wave goes 3 dB over its samples
    t = np.arange(SR)
    x = np.repeat((0.8 * np.sqrt(2) * np.sin(np.pi / 2 * t + np.pi / 4) * np.hanning(SR)).astype(np.float32)[:, None], 2, axis=1)
    assert np.abs(x).max() == pytest.approx(0.8, abs=0.001) and true_peaks(x).max() == pytest.approx(1.131, abs=0.01)
    assert db(true_peaks(np.concatenate(list(limited([x])))).max()) == pytest.approx(-1.0, abs=0.06)


def hits(seconds: float = 12.0) -> np.ndarray:
    """A loud, dense, squared-off mix: what an encoder's peaks come out over."""
    rng = np.random.default_rng(5)
    t = np.arange(int(seconds * SR)) / SR
    kick = np.sin(2 * np.pi * 55 * t) * np.exp(-6 * (t % 0.46))
    x = np.stack([kick + 0.5 * rng.standard_normal(len(t)) * np.exp(-30 * ((t + d) % 0.23)) for d in (0, 0.001)], axis=1)
    return sosfilt(butter(8, 18_000, fs=SR, output="sos"), np.clip(1.6 * x, -1.0, 1.0), axis=0).astype(np.float32)


@pytest.mark.parametrize("suffix", [".wav", ".m4a", ".mp3", ".mp4"])
def test_no_saved_file_peaks_over_the_ceiling(tmp_path, suffix):
    path = tmp_path / "hot.wav"
    sf.write(str(path), hits(), SR, subtype="FLOAT")
    seq = _seq(path, Param(name="level", value=1.0))
    out = tmp_path / f"out{suffix}"
    said: list[tuple[float, str]] = []
    if suffix == ".mp4":
        render_mp4(seq, out, lambda _i: None, software=True, progress=lambda f, m: said.append((f, m)))
    else:
        save_sound(seq, out, progress=lambda f, m: said.append((f, m)))
    at = [f for f, _ in said]
    assert at == sorted(at) and at[-1] == 1.0  # the bar never jumps back
    if suffix != ".wav":  # and it moves while the file is made again
        assert len({f for f, m in said if m == "Saving the file"}) > 1
    assert -2.0 < db(file_peaks(out).max()) <= -0.99
    r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(out), "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"],
                       capture_output=True, text=True).stderr
    assert float(re.findall(r"Peak:\s+(-?[\d.]+) dBFS", r)[-1]) <= -0.9


def test_a_videos_sound_is_the_one_that_was_listened_to(tmp_path, monkeypatch):
    """Once it fits it goes in as it is: making the same sound again would only take time."""
    path = tmp_path / "hot.wav"
    sf.write(str(path), hits(), SR, subtype="FLOAT")
    made, run = [], rendering.run

    def ran(cmd, *a, **k):
        run(cmd, *a, **k)
        made.append(cmd)
        if cmd[-1].endswith(".m4a"):
            shutil.copy(cmd[-1], tmp_path / "heard.m4a")

    def heard(f):  # its samples, and when they start beside the picture
        raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(f), "-map", "0:a:0", "-f", "f32le", "-"], capture_output=True, check=True).stdout
        at = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=start_time,duration_ts", "-of", "csv=p=0", str(f)],
                            capture_output=True, text=True, check=True).stdout
        return np.frombuffer(raw, np.float32), at

    monkeypatch.setattr(rendering, "run", ran)
    out = render_mp4(_seq(path, Param(name="level", value=1.0)), tmp_path / "out.mp4", lambda _i: None, software=True).path
    (x, at), (y, was) = heard(out), heard(tmp_path / "heard.m4a")
    assert np.array_equal(x, y) and at == was and len(x) >= 2 * 10 * SR
    assert made[-1][made[-1].index("-c:a") + 1] == "copy"


def test_only_the_moments_an_encoder_takes_over_the_ceiling_are_held_down(tmp_path):
    wav = tmp_path / "mix.wav"
    x = np.full((4 * SR, 2), 0.5, dtype=np.float32)
    sf.write(str(wav), x, SR, subtype="FLOAT")

    def encode(src):  # adds 6 dB at one moment, whatever it is given
        y, _ = sf.read(str(src), dtype="float32")
        y[2 * SR: 2 * SR + 50] *= 2.0
        sf.write(str(tmp_path / "made.wav"), y, SR, subtype="FLOAT")
        return tmp_path / "made.wav"

    fits, _ = sf.read(str(fit_peaks(wav, tmp_path, encode)), dtype="float32")
    assert db(file_peaks(tmp_path / "made.wav").max()) <= -1.0
    assert 0.38 < fits[2 * SR, 0] < 0.45  # half of the ceiling, less SAVED_UNDER_DB
    far = np.r_[0: int(1.9 * SR), int(2.1 * SR): 4 * SR]
    assert np.array_equal(fits[far], x[far])


def test_a_sound_that_never_settles_comes_down_as_a_whole(tmp_path):
    wav = tmp_path / "mix.wav"
    sf.write(str(wav), np.full((SR, 2), 0.5, dtype=np.float32), SR, subtype="FLOAT")
    turn = iter(range(20))

    def encode(src):  # over at another moment each time
        y, _ = sf.read(str(src), dtype="float32")
        at = next(turn) % 5 * 9000
        y[at: at + 50] *= 1.9
        sf.write(str(tmp_path / "made.wav"), y, SR, subtype="FLOAT")
        return tmp_path / "made.wav"

    fit_peaks(wav, tmp_path, encode)
    assert db(file_peaks(tmp_path / "made.wav").max()) <= -1.0


def test_the_bar_moves_through_each_go_and_never_reaches_the_end_early():
    said: list[float] = []
    goes = Goes(100.0, said.append)
    for _ in range(8):  # as many as there can be
        for part in (goes.written, goes.heard):
            for t in (0.0, 50.0, 100.0, 120.0):  # an encoder can say a little more than there is
                part(t)
        goes.went()
    assert said == sorted(said) and said[-1] < 1.0
    assert said[1] == pytest.approx(0.05)  # half of the first go's half


def test_sound_that_starts_late_in_its_file_is_heard_when_it_was_recorded(tmp_path):
    """A camera whose sound track starts after its picture: the mix keeps the silence before it."""
    path = tmp_path / "late.mov"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=30:d=4",
                    "-itsoffset", "0.8", "-f", "lavfi", "-i", "sine=f=440:d=3:sample_rate=48000",
                    "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-c:a", "pcm_s16le", str(path)], check=True)
    r = _Reader(str(path), 0.0, SR)
    try:
        heard = np.abs(r.read(2 * SR)[:, 0])
    finally:
        r.close()
    assert np.flatnonzero(heard > 0.01)[0] / SR == pytest.approx(0.8, abs=0.03)
