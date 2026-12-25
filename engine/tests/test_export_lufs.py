"""Loudness (export/lufs.py), the sequence mix it measures (export/mixdown.py) and the master trim."""
from __future__ import annotations

import numpy as np
import pytest
import soundfile as sf

from boothsync.export.lufs import Loudness, measure, plan_trim, target_lufs
from boothsync.export.mixdown import apply_trim, level_at, limited, measure_sequence, mix_blocks, write_mix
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


def test_a_mix_over_full_scale_is_eased_down_not_clipped_and_nothing_else_is_touched():
    rng = np.random.default_rng(2)
    x = (rng.standard_normal((100_000, 2)) * 0.1).astype(np.float32)
    x[0] = 1.5
    x[29_999] = -1.8  # beside a block's edge
    x[70_000:70_050, 0] = 1.2
    x[99_999] = 1.4
    whole = np.concatenate(list(limited([x])))
    cut = np.concatenate(list(limited([x[:30_000], x[30_000:30_100], x[30_100:]])))
    assert whole.shape == x.shape and np.allclose(whole, cut, atol=1e-6)  # the blocks make no difference
    assert np.abs(whole).max() <= 0.981
    far = np.r_[1000:29_000, 31_000:69_000, 71_000:99_000]
    assert np.array_equal(whole[far], x[far])
    hot = np.clip(x, -1, 1)  # a master that reaches full scale on its own
    assert np.array_equal(np.concatenate(list(limited([hot[:50_000], hot[50_000:]]))), hot)
