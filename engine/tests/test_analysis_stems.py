import json
import os
import threading
import tracemalloc

import numpy as np
import pytest
import soundfile as sf
from scipy.signal import resample_poly

from conftest import make_drum_loop, make_wav
from boothsync.analysis import grid as G
from boothsync.analysis import models
from boothsync.analysis import stems as S
from boothsync.media.ffmpeg import FFmpegError

GAINS = {"drums": 0.1, "bass": 0.2, "other": 0.3, "vocals": 0.4}


class FakeModel:
    sources = ["drums", "bass", "other", "vocals"]


@pytest.fixture(autouse=True)
def home(request, tmp_path, monkeypatch):
    if request.node.get_closest_marker("slow"):
        return  # real model, real device, with a copy of the weights in the test's home (conftest)
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    monkeypatch.setattr(models, "ensure_demucs_model", lambda *a: None)
    monkeypatch.setattr(models, "device", lambda: "cpu")
    # short pieces so a few seconds of audio exercise the chunking and crossfades
    monkeypatch.setattr(S, "CHUNK_S", 1.0)
    monkeypatch.setattr(S, "PAD_S", 0.25)
    monkeypatch.setattr(S, "XF_S", 0.1)
    monkeypatch.setattr(S, "READ_S", 0.7)  # ffmpeg reads smaller than a piece: several per window


@pytest.fixture
def fake_demucs(monkeypatch):
    """A linear 'separation': stem k = GAINS[k] x the (normalised) mix. Records every call."""
    calls = []

    def _load(dev):
        calls.append(("load", dev))
        return FakeModel()

    def _apply(model, mix, dev):
        calls.append(("apply", mix.shape[1], dev))
        return np.stack([GAINS[n] * mix for n in S.STEM_NAMES])

    monkeypatch.setattr(S, "_load_model", _load)
    monkeypatch.setattr(S, "_apply", _apply)
    return calls


def signal(seconds=3.7, sr=44100):
    rng = np.random.default_rng(0)
    t = np.arange(int(seconds * sr)) / sr
    x = 0.3 * np.sin(2 * np.pi * 110 * t) + 0.1 * rng.standard_normal(len(t))
    return x.astype(np.float32), sr


@pytest.fixture
def master(tmp_path):
    x, sr = signal()
    return make_wav(tmp_path, "master.wav", np.stack([x, x], axis=1), sr=sr, codec="pcm_s24le")


def test_separates_into_cache_with_seamless_pieces(tmp_path, master, fake_demucs):
    out = S.stems_dir(tmp_path / "proj")
    prog = []
    st = S.separate(master, out, lambda f, m="": prog.append(f))
    assert set(st.paths) == set(S.STEM_NAMES) and st.sr == S.STEM_SR and st.device == "cpu"
    assert prog[0] == 0.0 and prog[-1] == 1.0 and prog == sorted(prog)
    assert len([c for c in fake_demucs if c[0] == "apply"]) == 4  # 3.7 s in 1 s pieces
    x, _ = signal()
    ref = resample_poly(x.astype(np.float64), 1, 2)
    for name in S.STEM_NAMES:
        y, sr = sf.read(str(st.paths[name]))
        assert sr == S.STEM_SR and y.ndim == 1 and abs(len(y) - len(ref)) <= 1
        n = min(len(y), len(ref))
        err = np.abs(y[:n] - GAINS[name] * ref[:n])
        # no seam anywhere (16-bit storage, resampling edges only at the very ends)
        assert err[200:-200].max() < 2e-3, (name, int(np.argmax(err[200:-200])) + 200)
    assert (out / S.CACHE_NAME).is_file() and not list(out.glob(".sep.*"))


def test_cache_reused_and_invalidated_by_master_change(tmp_path, master, fake_demucs):
    out = tmp_path / "proj" / "analysis" / "stems"
    a = S.separate(master, out, lambda f, m="": None)
    n_apply = len(fake_demucs)
    msgs = []
    b = S.separate(master, out, lambda f, m="": msgs.append(m))
    assert b == a and len(fake_demucs) == n_apply and msgs == ["Stems cached"]
    st = master.stat()
    os.utime(master, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
    S.separate(master, out, lambda f, m="": None)
    assert len(fake_demucs) > n_apply


def test_missing_stem_file_or_corrupt_meta_recomputes(tmp_path, master, fake_demucs):
    out = tmp_path / "stems"
    st = S.separate(master, out, lambda f, m="": None)
    st.paths["bass"].unlink()
    n = len(fake_demucs)
    S.separate(master, out, lambda f, m="": None)
    assert len(fake_demucs) > n and st.paths["bass"].is_file()
    (out / S.CACHE_NAME).write_text("{nope")
    n = len(fake_demucs)
    S.separate(master, out, lambda f, m="": None)
    assert len(fake_demucs) > n
    assert json.loads((out / S.CACHE_NAME).read_text())["stamp"] == S.master_stamp(master)


def test_cancel_leaves_nothing_partial(tmp_path, master, fake_demucs):
    class Cancelled(Exception):
        pass

    def prog(f, m=""):
        if "(3/" in m:
            raise Cancelled

    out = tmp_path / "stems"
    with pytest.raises(Cancelled):
        S.separate(master, out, prog)
    assert not (out / S.CACHE_NAME).exists() and not list(out.glob("*.wav")) and not list(out.glob(".sep.*"))
    assert [c[2] for c in fake_demucs if c[0] == "apply"] == ["cpu", "cpu"]  # stopped mid-way


def test_cancel_on_mps_does_not_retry_on_cpu(tmp_path, master, fake_demucs, monkeypatch):
    monkeypatch.setattr(models, "device", lambda: "mps")

    class Cancelled(Exception):
        pass

    def prog(f, m=""):
        if "(2/" in m:
            raise Cancelled

    with pytest.raises(Cancelled):
        S.separate(master, tmp_path / "stems", prog)
    assert ("load", "cpu") not in fake_demucs


def test_mps_failure_falls_back_to_cpu(tmp_path, master, fake_demucs, monkeypatch):
    monkeypatch.setattr(models, "device", lambda: "mps")
    real_apply = S._apply

    def _apply(model, mix, dev):
        if dev == "mps":
            raise RuntimeError("MPS out of memory")
        return real_apply(model, mix, dev)

    monkeypatch.setattr(S, "_apply", _apply)
    st = S.separate(master, tmp_path / "stems", lambda f, m="": None)
    assert st.device == "cpu" and ("load", "cpu") in fake_demucs
    y, _ = sf.read(str(st.paths["drums"]))
    assert len(y) > 0.9 * 3.7 * S.STEM_SR


def test_cpu_failure_propagates(tmp_path, master, monkeypatch):
    monkeypatch.setattr(S, "_load_model", lambda dev: (_ for _ in ()).throw(RuntimeError("boom")))
    with pytest.raises(RuntimeError, match="boom"):
        S.separate(master, tmp_path / "stems", lambda f, m="": None)
    assert not list((tmp_path / "stems").glob(".sep.*"))


def test_model_unavailable_is_reported(tmp_path, master, monkeypatch):
    def fail(*a):
        raise models.ModelUnavailable("Could not load the demucs model: offline")

    monkeypatch.setattr(models, "ensure_demucs_model", fail)
    with pytest.raises(models.ModelUnavailable):
        S.separate(master, tmp_path / "stems", lambda f, m="": None)


def test_the_first_time_the_stem_model_download_shows_on_the_job(tmp_path, master, fake_demucs, monkeypatch):
    from boothsync.analysis import stem_model

    def download(on_progress):
        on_progress(0.5, stem_model.MESSAGE)
        on_progress(1.0, stem_model.MESSAGE)

    monkeypatch.setattr(models, "ensure_demucs_model", download)
    seen = []
    S.separate(master, tmp_path / "stems", lambda f, m="": seen.append((round(f, 3), m)))
    assert (0.015, "Downloading the song splitter (84 MB) once… 50%") in seen
    assert (0.03, "Downloading the song splitter (84 MB) once… 100%") in seen


def test_a_cancel_during_the_download_stops_the_separation(tmp_path, master, monkeypatch):
    from boothsync.jobs.queue import JobCancelled

    monkeypatch.setattr(models, "ensure_demucs_model", lambda on_progress: on_progress(0.1, "Downloading"))

    def progress(f, m=""):
        if m.startswith("Downloading"):
            raise JobCancelled()

    monkeypatch.setattr(S, "_load_model", lambda dev: pytest.fail("separated after a cancel"))
    with pytest.raises(JobCancelled):
        S.separate(master, tmp_path / "stems", progress)


def test_delete_stems(tmp_path, master, fake_demucs):
    proj = tmp_path / "proj"
    S.separate(master, S.stems_dir(proj), lambda f, m="": None)
    assert S.delete_stems(proj) is True
    assert not S.stems_dir(proj).exists() and (proj / "analysis").is_dir()
    assert S.delete_stems(proj) is False


def test_mono_master_is_separated(tmp_path, fake_demucs):
    x, sr = signal(1.5, 48000)
    m = make_wav(tmp_path, "mono48k.wav", x, sr=sr)
    st = S.separate(m, tmp_path / "stems", lambda f, m="": None)
    y, ysr = sf.read(str(st.paths["vocals"]))
    assert ysr == S.STEM_SR and abs(len(y) - 1.5 * S.STEM_SR) < 5


def test_cache_stamp_has_storage_version_and_meta_has_bare_filenames(tmp_path, master, fake_demucs):
    out = tmp_path / "proj" / "analysis" / "stems"
    S.separate(master, out, lambda f, m="": None)
    meta = json.loads((out / S.CACHE_NAME).read_text())
    assert meta["stamp"] == S.master_stamp(master) and meta["stamp"].endswith(S.STORAGE_VERSION)
    assert meta["stems"]["paths"] == {n: f"{n}.wav" for n in S.STEM_NAMES}
    # the project folder moved (same master): the cache still resolves, next to its stems.json
    moved = tmp_path / "elsewhere" / "stems"
    moved.parent.mkdir()
    out.rename(moved)
    n = len(fake_demucs)
    st = S.separate(master, moved, lambda f, m="": None)
    assert len(fake_demucs) == n and all(p.parent == moved and p.is_file() for p in st.paths.values())
    # a cache written in another storage format (or with paths outside the folder) is redone
    meta["stamp"] = meta["stamp"].rsplit("|", 1)[0]
    (moved / S.CACHE_NAME).write_text(json.dumps(meta))
    S.separate(master, moved, lambda f, m="": None)
    assert len(fake_demucs) > n
    meta = json.loads((moved / S.CACHE_NAME).read_text())
    meta["stems"]["paths"]["drums"] = "../drums.wav"
    (moved / S.CACHE_NAME).write_text(json.dumps(meta))
    n = len(fake_demucs)
    S.separate(master, moved, lambda f, m="": None)
    assert len(fake_demucs) > n


def test_master_is_streamed_not_decoded_whole(tmp_path, fake_demucs):
    """Memory is bounded by the piece size, not the master's length: 4x the master, same peak."""
    peaks = []
    for seconds in (20.0, 80.0):
        x, sr = signal(seconds=seconds)
        m = make_wav(tmp_path, f"m{seconds:.0f}.wav", np.stack([x, x], axis=1), sr=sr, codec="pcm_s24le")
        tracemalloc.start()
        try:
            st = S.separate(m, tmp_path / f"stems{seconds:.0f}", lambda f, msg="": None)
            peaks.append(tracemalloc.get_traced_memory()[1])
        finally:
            tracemalloc.stop()
    whole = 2 * len(x) * 4  # the 80 s master as stereo float32: 28 MB
    assert peaks[1] < 1.2 * peaks[0] and peaks[1] < whole / 4, (peaks, whole)
    y, _ = sf.read(str(st.paths["drums"]))
    ref = resample_poly(x.astype(np.float64), 1, 2)
    assert abs(len(y) - len(ref)) <= 1 and np.abs(y[200:-200] - GAINS["drums"] * ref[200 : len(y) - 200]).max() < 2e-3


def test_ffmpeg_failing_after_partial_output_raises(tmp_path, master, fake_demucs, monkeypatch):
    """ffmpeg dying mid-stream (a truncated or corrupt master) must not pass for a short master."""
    monkeypatch.setattr(S, "_ffmpeg_cmd", lambda path, sr: [
        "sh", "-c", "head -c 400000 /dev/zero; echo 'boom: corrupt frame' >&2; exit 1"])
    with pytest.raises(FFmpegError, match="boom"):
        S.separate(master, tmp_path / "stems", lambda f, m="": None)
    assert not (tmp_path / "stems" / S.CACHE_NAME).exists() and not list((tmp_path / "stems").glob("*.wav"))


def test_chatty_ffmpeg_stderr_cannot_block_the_stream(tmp_path, master, fake_demucs, monkeypatch):
    """ffmpeg's stderr is never left in an undrained pipe (it would fill and stall ffmpeg)."""
    monkeypatch.setattr(S, "_ffmpeg_cmd", lambda path, sr: [
        "sh", "-c", "head -c 4000000 /dev/urandom >&2; head -c 400000 /dev/zero"])
    done = []
    th = threading.Thread(target=lambda: done.append(S.separate(master, tmp_path / "stems", lambda f, m="": None)),
                          daemon=True)
    th.start()
    th.join(20)
    assert done, "separation stalled on ffmpeg's stderr"


@pytest.mark.slow
def test_real_separation_short_loop(tmp_path, monkeypatch):
    """htdemucs on a 12 s synthetic loop, in 4 s pieces (so it crosses piece seams): the drums
    stem carries the kicks (its kick-onset envelope peaks on the beats) and the stems sum back to
    the mix."""
    monkeypatch.setattr(S, "CHUNK_S", 4.0)
    audio, sr, beats, _, parts = make_drum_loop((140, 140), 7, sr=44100, return_stems=True)
    m = make_wav(tmp_path, "loop.wav", audio, sr=sr, codec="pcm_s24le")
    st = S.separate(m, S.stems_dir(tmp_path / "proj"), lambda f, msg="": print(f"{f:.2f} {msg}"))
    drums, _ = sf.read(str(st.paths["drums"]))
    env = G.kick_onset_from_signal(drums, S.STEM_SR)
    kicks = [b for i, b in enumerate(beats[1:-1], 1) if i % 2 == 0]
    off = [np.argmax(env[int(b * 100) - 3 : int(b * 100) + 4]) - 3 for b in kicks]
    print("device", st.device, "kick peak offsets (frames)", off)
    assert np.median(np.abs(off)) <= 1
    # the stems add back up to the mix (no piece lost, misaligned or doubled)
    mix = resample_poly(audio.astype(np.float64), 1, 2)
    total = sum(sf.read(str(p))[0] for p in st.paths.values())
    n = min(len(mix), len(total))
    assert np.corrcoef(mix[:n], total[:n])[0, 1] > 0.95


def test_a_full_disk_on_the_gpu_is_not_retried_on_the_cpu(tmp_path, master, fake_demucs, monkeypatch):
    # audit N10: only an error of the GPU itself is worth the CPU; anything else is the real cause and is raised
    monkeypatch.setattr(models, "device", lambda: "mps")

    def _apply(model, mix, dev):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(S, "_apply", _apply)
    with pytest.raises(OSError, match="No space left"):
        S.separate(master, tmp_path / "stems", lambda f, m="": None)
    assert ("load", "cpu") not in fake_demucs


def test_the_gpu_failure_behind_a_cpu_run_is_logged(tmp_path, master, fake_demucs, monkeypatch, caplog):
    monkeypatch.setattr(models, "device", lambda: "mps")
    real_apply = S._apply

    def _apply(model, mix, dev):
        if dev == "mps":
            raise RuntimeError("MPS backend out of memory")
        return real_apply(model, mix, dev)

    monkeypatch.setattr(S, "_apply", _apply)
    with caplog.at_level("WARNING"):
        S.separate(master, tmp_path / "stems", lambda f, m="": None)
    assert "MPS backend out of memory" in caplog.text


def test_the_same_music_always_gives_the_same_stems():
    """Demucs draws a random shift per piece; a different one each time moved drops between two analyses of one set."""
    import random

    import torch

    class Shifty(torch.nn.Module):
        """Its output depends on where a sample sits in what it is given, so another shift is another result."""
        sources, samplerate, audio_channels, segment = FakeModel.sources, 44100, 2, 1.0

        def forward(self, x):
            ramp = torch.linspace(0.5, 1.5, x.shape[-1])
            return torch.stack([x * ramp * (k + 1) for k in range(4)], 1)

    mix = np.random.default_rng(1).standard_normal((2, 60_000)).astype(np.float32)
    random.seed(1)
    first = S._apply(Shifty(), mix, "cpu")
    random.seed(2)
    before = random.getstate()
    again = S._apply(Shifty(), mix, "cpu")
    assert np.array_equal(first, again)
    assert random.getstate() == before  # nobody else's random numbers are touched


def test_which_errors_are_the_gpus():
    assert models.gpu_error(RuntimeError("MPS backend out of memory"))
    assert models.gpu_error(NotImplementedError("The operator 'aten::x' is not currently implemented for the MPS device"))
    assert not models.gpu_error(OSError(28, "No space left on device"))
    assert not models.gpu_error(MemoryError())
    assert not models.gpu_error(RuntimeError("boom"))  # ours, not torch's
    assert not models.gpu_error(models.ModelUnavailable("offline"))
