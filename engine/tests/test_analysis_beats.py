import json

import numpy as np
import pytest

from conftest import make_drum_loop, make_wav
from boothsync.analysis import beats as B
from boothsync.analysis import models


@pytest.fixture(autouse=True)
def home(request, tmp_path, monkeypatch):
    if request.node.get_closest_marker("slow"):
        return  # real models, real device, with a copy of the weights in the test's home (conftest)
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    monkeypatch.setattr(models, "ensure_beat_model", lambda: None)
    monkeypatch.setattr(models, "device", lambda: "cpu")


@pytest.fixture
def master(tmp_path):
    return make_wav(tmp_path, "m.wav", np.zeros(48000, dtype=np.float32), sr=48000)


@pytest.fixture
def fake_infer(monkeypatch):
    calls = []

    def _infer(signal, dev):
        calls.append((len(signal), dev))
        return [0.5, 1.0, 1.5, 2.0], [0.5]

    monkeypatch.setattr(B, "_infer", _infer)
    return calls


def test_caches_and_reuses(tmp_path, master, fake_infer):
    proj = tmp_path / "proj"
    prog = []
    r1 = B.track_beats(master, proj, lambda f, m="": prog.append(f))
    assert r1.beats == [0.5, 1.0, 1.5, 2.0] and r1.downbeats == [0.5] and r1.device == "cpu"
    assert (proj / "analysis" / "beats_raw.json").is_file()
    assert prog[0] == 0.0 and prog[-1] == 1.0 and prog == sorted(prog)
    r2 = B.track_beats(master, proj, lambda f, m="": None)
    assert r2 == r1 and len(fake_infer) == 1
    assert not list((proj / "analysis").glob("*.tmp"))


def test_stamp_invalidated_by_mtime_or_model(tmp_path, master, fake_infer, monkeypatch):
    proj = tmp_path / "proj"
    B.track_beats(master, proj, lambda f, m="": None)
    st = master.stat()
    import os
    os.utime(master, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
    B.track_beats(master, proj, lambda f, m="": None)
    assert len(fake_infer) == 2
    monkeypatch.setattr(B, "MODEL_VERSION", "beat_this:other")
    B.track_beats(master, proj, lambda f, m="": None)
    assert len(fake_infer) == 3


def test_corrupt_cache_recomputed(tmp_path, master, fake_infer):
    proj = tmp_path / "proj"
    (proj / "analysis").mkdir(parents=True)
    (proj / "analysis" / "beats_raw.json").write_text("{not json")
    assert B.track_beats(master, proj, lambda f, m="": None).beats
    assert len(fake_infer) == 1


def test_cancel_via_progress(tmp_path, master, fake_infer):
    class Cancelled(Exception):
        pass

    def prog(f, m=""):
        if f >= 0.05:
            raise Cancelled

    with pytest.raises(Cancelled):
        B.track_beats(master, tmp_path / "proj", prog)
    assert fake_infer == [] and not (tmp_path / "proj" / "analysis" / "beats_raw.json").exists()


def test_mps_failure_falls_back_to_cpu(tmp_path, master, monkeypatch):
    monkeypatch.setattr(models, "device", lambda: "mps")
    seen = []

    def _load(dev):
        seen.append(dev)
        if dev == "mps":
            raise RuntimeError("MPS op not supported")
        return lambda sig, sr: ([1.0, 2.0], [1.0])

    monkeypatch.setattr(B, "_load_model", _load)
    r = B.track_beats(master, tmp_path / "proj", lambda f, m="": None)
    assert seen == ["mps", "cpu"] and r.device == "cpu" and r.beats == [1.0, 2.0]


def test_cpu_failure_propagates(tmp_path, master, monkeypatch):
    def _load(dev):
        raise RuntimeError("boom")

    monkeypatch.setattr(B, "_load_model", _load)
    with pytest.raises(RuntimeError, match="boom"):
        B.track_beats(master, tmp_path / "proj", lambda f, m="": None)


def test_decodes_24bit_48k_to_22050_mono(tmp_path):
    sr = 48000
    t = np.arange(sr) / sr
    stereo = np.stack([0.5 * np.sin(2 * np.pi * 440 * t)] * 2, axis=1)
    p = make_wav(tmp_path, "x.wav", stereo, sr=sr, codec="pcm_s24le")
    sig = B.decode_mono(p)
    assert sig.ndim == 1 and abs(len(sig) - 22050) < 50
    assert 0.3 < np.abs(sig).max() < 0.8


def test_samples_that_are_no_numbers_are_read_as_silence(tmp_path):
    """One such sample in a 32-bit float file used to spoil every measurement made from the music."""
    t = np.arange(48000) / 48000
    sig = (0.5 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
    good = B.decode_mono(make_wav(tmp_path, "good.wav", sig, sr=48000, codec="pcm_f32le"))
    sig[[12000, 24000, 36000]] = [np.nan, np.inf, -np.inf]
    got = B.decode_mono(make_wav(tmp_path, "bad.wav", sig, sr=48000, codec="pcm_f32le"))
    assert np.isfinite(got).all() and len(got) == len(good)
    assert np.mean(np.abs(got - good) > 1e-3) < 0.02  # only what is right around them is lost


def test_decode_failure_is_error(tmp_path):
    from boothsync.media.ffmpeg import FFmpegError

    bad = tmp_path / "bad.wav"
    bad.write_bytes(b"nope")
    with pytest.raises(FFmpegError):
        B.decode_mono(bad)


def test_drum_loop_fixture_shape():
    audio, sr, beats, downs = make_drum_loop((128, 132), bars=4, sr=22050, breakdown_bars=[2])
    assert len(beats) == 16 and len(downs) == 4 and downs == beats[::4]
    assert 60 / (beats[1] - beats[0]) == pytest.approx(128, abs=0.5)
    assert 60 / (beats[-1] - beats[-2]) > 131
    per_bar = lambda b: float(np.abs(audio[int(beats[b * 4] * sr) : int(beats[b * 4 + 1] * sr)]).max())  # noqa: E731
    assert per_bar(2) < per_bar(1)  # breakdown bar has no kick/bass


@pytest.mark.slow
def test_real_model_synthetic_loop(tmp_path):
    audio, sr, true_beats, true_downs = make_drum_loop((128, 132), bars=48, sr=44100)
    wav = make_wav(tmp_path, "loop.wav", audio, sr=sr, codec="pcm_s24le")
    r = B.track_beats(wav, tmp_path / "proj", lambda f, m="": None)
    est = np.asarray(r.beats)
    err = np.array([np.min(np.abs(est - t)) for t in true_beats])
    frac = float(np.mean(err <= 0.020))
    down_err = np.array([np.min(np.abs(np.asarray(r.downbeats) - t)) for t in true_downs])
    dfrac = float(np.mean(down_err <= 0.040))
    print(f"beats within 20ms: {frac:.3f} downbeats within 40ms: {dfrac:.3f} "
          f"n_est={len(est)} n_true={len(true_beats)} dev={r.device}")
    assert frac >= 0.95
    assert dfrac >= 0.9


def test_an_error_that_is_not_the_gpus_is_not_retried_on_the_cpu(tmp_path, master, monkeypatch, caplog):
    # audit N10: a full disk or an unreadable file is the cause to report, not a reason to run again on the CPU
    monkeypatch.setattr(models, "device", lambda: "mps")
    seen = []

    def _load(dev):
        seen.append(dev)
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(B, "_load_model", _load)
    with pytest.raises(OSError, match="No space left"):
        B.track_beats(master, tmp_path / "proj", lambda f, m="": None)
    assert seen == ["mps"]


def test_the_gpu_failure_behind_a_cpu_run_is_logged(tmp_path, master, monkeypatch, caplog):
    monkeypatch.setattr(models, "device", lambda: "mps")

    def _load(dev):
        if dev == "mps":
            raise RuntimeError("MPS op not supported")
        return lambda sig, sr: ([1.0, 2.0], [1.0])

    monkeypatch.setattr(B, "_load_model", _load)
    with caplog.at_level("WARNING"):
        B.track_beats(master, tmp_path / "proj", lambda f, m="": None)
    assert "MPS op not supported" in caplog.text
