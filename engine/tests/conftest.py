from __future__ import annotations

import functools
import os
import shutil
import subprocess
import tempfile
from fractions import Fraction
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from scipy.signal import butter, fftconvolve, resample_poly, sosfiltfilt

from home_guard import RealHomeGuard


def _run(args: list[str]) -> None:
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args],
        check=True,
        capture_output=True,
    )


# Hosts a test app accepts: the real loopback names plus TestClient's "testserver".
TEST_HOSTS = ["127.0.0.1", "localhost", "testserver"]

_WAV_SUBTYPES = {"pcm_s16le": "PCM_16", "pcm_s24le": "PCM_24", "pcm_s32le": "PCM_32", "pcm_f32le": "FLOAT"}


def make_wav(tmp_path: Path, name: str, samples: np.ndarray, sr: int = 48000, codec: str = "pcm_s16le") -> Path:
    path = Path(tmp_path) / name
    sf.write(str(path), np.asarray(samples, dtype=np.float32), sr, subtype=_WAV_SUBTYPES[codec])
    return path


def noise_bursts(seconds: float, sr: int, seed: int) -> np.ndarray:
    """Deterministic pseudo-music signal: sparse clicks plus short noise bursts."""
    rng = np.random.default_rng(seed)
    n = int(seconds * sr)
    out = np.zeros(n, dtype=np.float32)
    for _ in range(max(1, int(seconds * 4))):  # clicks
        i = int(rng.integers(0, n))
        out[i] += rng.choice([-1.0, 1.0]) * rng.uniform(0.5, 1.0)
    for _ in range(max(1, int(seconds * 3))):  # bursts
        start = int(rng.integers(0, n))
        length = int(rng.integers(int(0.01 * sr), int(0.08 * sr)))
        seg = rng.standard_normal(min(length, n - start)).astype(np.float32)
        seg *= np.hanning(len(seg)).astype(np.float32) * rng.uniform(0.2, 0.7)
        out[start : start + len(seg)] += seg
    return np.clip(out, -1.0, 1.0)


def make_camera(
    source: np.ndarray,
    *,
    sr: int = 16000,
    start_s: float,
    seconds: float,
    drift_ppm: float = 0.0,
    pre_noise_s: float = 0.0,
    seed: int = 7,
) -> np.ndarray:
    """Simulate a camera mic recording of `source` (the master timeline).

    Camera t=0 is master time `start_s - pre_noise_s`; the first `pre_noise_s`
    seconds are unrelated material (the camera rolling before the master).
    Camera time runs `drift_ppm` slow, so master_t = offset + t * (1 + drift).
    Then: 4 kHz low-pass, short exponential reverb tail, white noise at 10 dB SNR.
    """
    rng = np.random.default_rng(seed)
    drift = drift_ppm * 1e-6
    span_s = seconds * (1 + drift) + 0.1
    i0 = int(round(start_s * sr))
    body = source[i0 : i0 + int(round((span_s - pre_noise_s) * sr))]
    parts = []
    if pre_noise_s > 0:
        parts.append(noise_bursts(pre_noise_s, sr, seed=seed + 1000))
    parts.append(body)
    timeline = np.concatenate(parts).astype(np.float64)
    if drift:
        # Reading the timeline (1 + drift) faster: resample by 1 / (1 + drift).
        ratio = Fraction(1 / (1 + drift)).limit_denominator(1_000_000)
        timeline = resample_poly(timeline, ratio.numerator, ratio.denominator)
    cam = timeline[: int(round(seconds * sr))]
    cam = sosfiltfilt(butter(8, 4000, fs=sr, output="sos"), cam)
    t = np.arange(int(0.08 * sr)) / sr
    ir = rng.standard_normal(len(t)) * 0.3 * np.exp(-t / 0.02)
    ir[0] = 1.0
    cam = fftconvolve(cam, ir)[: len(cam)]
    noise = rng.standard_normal(len(cam))
    noise *= np.sqrt(np.mean(cam**2) / 10 ** (10 / 10)) / np.std(noise)
    return (cam + noise).astype(np.float32)


def make_video(
    tmp_path: Path,
    name: str,
    *,
    w: int = 640,
    h: int = 360,
    fps: str = "30000/1001",
    seconds: float = 3.0,
    pix_fmt: str = "yuv420p",
    color_trc: str | None = None,
    audio: np.ndarray | None = None,
    sr: int = 48000,
    gopro_tags: bool = False,
    no_audio: bool = False,
    vf: str | None = None,
    audio_seconds: float | None = None,
    creation_time: str | None = None,
) -> Path:
    """Synthetic test video. `audio_seconds` makes the audio stream that long (it may be
    shorter than the video, as in some camera chapters); otherwise audio is cut to the video.
    `creation_time` (ISO 8601) is written to the container, as cameras do."""
    tmp_path = Path(tmp_path)
    out = tmp_path / name
    args = ["-f", "lavfi", "-i", f"testsrc2=size={w}x{h}:rate={fps}:duration={seconds}"]
    if not no_audio:
        if audio is not None:
            if audio_seconds is not None:
                audio = np.asarray(audio)[: int(round(audio_seconds * sr))]
            wav = make_wav(tmp_path, f"_{name}.audio.wav", audio, sr)
            args += ["-i", str(wav)]
        else:
            dur = audio_seconds if audio_seconds is not None else seconds
            args += ["-f", "lavfi", "-i", f"sine=frequency=440:sample_rate={sr}:duration={dur}"]
    ten_bit = "10" in pix_fmt
    if ten_bit:
        params = "log-level=none" + (f":transfer={color_trc}" if color_trc else "")
        args += ["-c:v", "libx265", "-preset", "ultrafast", "-x265-params", params]
    else:
        args += ["-c:v", "libx264", "-preset", "ultrafast"]
    if vf:
        args += ["-vf", vf]
    args += ["-pix_fmt", pix_fmt]
    if color_trc:
        args += ["-color_trc", color_trc]
    if gopro_tags:
        args += ["-metadata:s:v:0", "handler_name=GoPro H.265"]
    if creation_time:
        args += ["-metadata", f"creation_time={creation_time}"]
    if no_audio:
        args += ["-an"]
    else:
        args += ["-c:a", "aac", "-ar", str(sr)]
        if audio_seconds is None:
            args += ["-shortest"]
    args += [str(out)]
    _run(args)
    return out


def click_track(seconds: float, sr: int = 48000) -> np.ndarray:
    """Silence with one 10 ms full-scale burst at t=0: marks where a chapter's audio starts."""
    out = np.zeros(int(round(seconds * sr)), dtype=np.float32)
    out[: int(0.01 * sr)] = 0.9
    return out


def make_short_audio_chapters(tmp_path: Path) -> list[Path]:
    """Two chapters of 3.003 s video whose audio (a click at its start) is only 2.9 s."""
    return [
        make_video(tmp_path, f"GX0{i}0042.MP4", seconds=3.003, audio=click_track(2.9),
                   audio_seconds=2.9, w=320, h=180)
        for i in (1, 2)
    ]


def onsets(x: np.ndarray, sr: int, threshold: float = 0.3, min_gap_s: float = 1.0) -> list[float]:
    """Times (s) of the clicks in `x`: first sample above `threshold` after each quiet gap."""
    hits = np.flatnonzero(np.abs(x) > threshold)
    out: list[float] = []
    for i in hits:
        t = i / sr
        if not out or t - out[-1] > min_gap_s:
            out.append(t)
    return out


@pytest.fixture
def video_factory(tmp_path):
    def _make(name: str, **kw):
        return make_video(tmp_path, name, **kw)

    return _make


# The user's real app folder, whose projects.json lists their real projects. pytest_configure gives the whole run a
# scratch one instead, and the guard refuses whatever still reaches for the real one (see home_guard).
_REAL_HOME = Path.home() / ".boothsync"
_GUARD = RealHomeGuard(_REAL_HOME)


def _use_scratch_home(config) -> None:
    """BOOTHSYNC_HOME for the whole run. Each test has its own on top (_isolated_home); this is what is left between
    tests, for a thread that outlives its test. It is not put back at the end: such a thread may outlive the run too."""
    folder = Path(tempfile.mkdtemp(prefix="boothsync-tests-home-"))
    config.add_cleanup(lambda: shutil.rmtree(folder, ignore_errors=True))
    os.environ["BOOTHSYNC_HOME"] = str(folder)
    os.environ["BOOTHSYNC_REKORDBOX"] = str(folder / "no-rekordbox")  # nor this Mac's own rekordbox library


def pytest_runtest_logfinish(nodeid, location):
    """Between two tests, with everything the last one set undone: where a thread left over from it is now."""
    from boothsync import paths

    if _GUARD.holds(paths.app_dir()):
        _GUARD.report(f"after {nodeid} the engine's home was the real one")


@pytest.hookimpl(optionalhook=True)
def pytest_testnodedown(node, error):
    """What a pytest-xdist worker's guard found, brought to the process that decides whether the run passed."""
    _GUARD.problems.extend(getattr(node, "workeroutput", {}).get("boothsync_real_home", []))


def pytest_sessionfinish(session, exitstatus):
    if hasattr(session.config, "workeroutput"):
        session.config.workeroutput["boothsync_real_home"] = list(_GUARD.problems)
    if not _GUARD.problems:
        return
    session.exitstatus = pytest.ExitCode.TESTS_FAILED
    tr = session.config.pluginmanager.get_plugin("terminalreporter")
    if tr is not None:
        tr.write_line(f"\nFAILED: the tests reached for the real {_REAL_HOME}:", red=True)
        for line in _GUARD.problems[:20]:
            tr.write_line(f"  {line}", red=True)


@pytest.fixture(scope="session")
def _model_weights():
    """A copy of the model weights already on this Mac, for the slow tests: the real folder is only read. With none
    there, the engine fetches them into the copy."""
    folder = Path(tempfile.mkdtemp(prefix="boothsync-tests-models-"))
    if (_REAL_HOME / "models").is_dir():
        shutil.copytree(_REAL_HOME / "models", folder, symlinks=True, dirs_exist_ok=True)
    yield folder
    shutil.rmtree(folder, ignore_errors=True)


@pytest.fixture(autouse=True)
def _isolated_home(request, tmp_path, monkeypatch):
    """Every test gets its own BOOTHSYNC_HOME; a slow (real-model) one has the model weights in it."""
    home = tmp_path / "home"
    monkeypatch.setenv("BOOTHSYNC_HOME", str(home))
    if request.node.get_closest_marker("slow"):
        home.mkdir()
        (home / "models").symlink_to(request.getfixturevalue("_model_weights"))


@pytest.fixture(autouse=True)
def _software_encoder_on_github(monkeypatch):
    """GitHub runs these on Linux, without Apple's encoder (and on its virtual Macs that one can hang). They save with
    the software one; a real Mac uses its own."""
    if not os.environ.get("CI"):
        return
    from boothsync.export import can_encode, graded_clips, recipe, render

    for mod in (can_encode, graded_clips, render):
        monkeypatch.setattr(mod, "encoder_args", lambda s, fps, software: recipe.encoder_args(s, fps, True))


@pytest.fixture(autouse=True)
def _no_auto_update(monkeypatch):
    """Edits are brought up to date on read in the app (edit_service._keep_current); tests of the
    stale state keep it off. Tests of the auto-update set BOOTHSYNC_AUTO_UPDATE=1 themselves."""
    monkeypatch.setenv("BOOTHSYNC_AUTO_UPDATE", "0")


@pytest.fixture(autouse=True)
def _no_auto_people(monkeypatch):
    """Finding people is queued after every proxy in the app (services._video_after_proxy); tests that
    count or wait on jobs keep it off. Tests of it set BOOTHSYNC_AUTO_PEOPLE=1 themselves."""
    monkeypatch.setenv("BOOTHSYNC_AUTO_PEOPLE", "0")


SOFTWARE_FFMPEG = """#!/bin/bash
args=()
while [ $# -gt 0 ]; do
  case "$1" in
    -hwaccel) shift ;;
    h264_videotoolbox) args+=(libx264 -preset ultrafast) ;;
    *) args+=("$1") ;;
  esac
  shift
done
exec "%s" "${args[@]}"
"""


def pytest_configure(config):
    _use_scratch_home(config)  # first: nothing of the engine is imported yet
    _GUARD.install()
    _use_software_ffmpeg(config)


def _use_software_ffmpeg(config) -> None:
    """GitHub runs these on Linux, without Apple's video hardware (and on its virtual Macs that can hang). ffmpeg
    reads, and makes previews, in software there; a real Mac uses its own."""
    real = shutil.which("ffmpeg")
    if not os.environ.get("CI") or not real or os.environ.get("BOOTHSYNC_SOFTWARE_FFMPEG"):  # (set: a worker has its PATH)
        return
    folder = Path(tempfile.mkdtemp(prefix="boothsync-ffmpeg-"))
    config.add_cleanup(lambda: shutil.rmtree(folder, ignore_errors=True))
    (folder / "ffmpeg").write_text(SOFTWARE_FFMPEG % real)
    (folder / "ffmpeg").chmod(0o755)
    os.environ["BOOTHSYNC_SOFTWARE_FFMPEG"] = "1"
    os.environ["PATH"] = f"{folder}{os.pathsep}{os.environ['PATH']}"


def pytest_collection_modifyitems(config, items):
    if os.environ.get("BOOTHSYNC_SLOW_TESTS") == "1":
        return
    skip = pytest.mark.skip(reason="slow: set BOOTHSYNC_SLOW_TESTS=1")
    for item in items:
        if "slow" in item.keywords:
            item.add_marker(skip)


@functools.lru_cache(maxsize=8)
def _bass_note(n: int, sr: int) -> np.ndarray:
    tt = np.arange(n) / sr
    out = np.sin(2 * np.pi * 55 * tt) * np.exp(-tt * 3)
    out.flags.writeable = False
    return out


def bass_note(n: int, sr: int) -> np.ndarray:
    """A 55 Hz bass note of n samples, decaying (exp(-3 t)); slices of one cached long note, so the
    synthetic loops are cheap to make (identical to computing each note)."""
    return _bass_note(max(n, 4 * sr), sr)[:n]


def make_drum_loop(
    bpm_curve,
    bars: int,
    sr: int = 44100,
    kick_on_1: bool = True,
    breakdown_bars=(),
    beats_per_bar: int = 4,
    return_stems: bool = False,
):
    """Synthetic 4/4 drum loop with a tempo curve.

    `bpm_curve`: callable(progress in [0, 1]) -> bpm, or (start_bpm, end_bpm) glided linearly
    across the whole loop. Per bar: bass note (accented on beat 1), kick, snare on beats 2 and 4,
    closed hats on 8ths. `kick_on_1=True`: kick on beats 1 and 3; False: kick on every beat
    (four-on-the-floor, no bar accent). Bars listed in `breakdown_bars` drop kick and bass.
    Returns (audio float32 mono, sr, true_beats, true_downbeats) with times in seconds, plus
    {"drums": kick+snare+hats, "bass": bass} (unclipped float32) with `return_stems=True`.
    """
    if not callable(bpm_curve):
        a, b = bpm_curve
        bpm_curve = lambda p, a=a, b=b: a + (b - a) * p  # noqa: E731
    breakdown = set(breakdown_bars)
    total = bars * beats_per_bar
    times, t = [], 0.0
    for i in range(total):
        times.append(t)
        t += 60.0 / bpm_curve(i / total)
    end_t = t
    drums = np.zeros(int(round((end_t + 0.6) * sr)), dtype=np.float64)
    bass = np.zeros_like(drums)
    rng = np.random.default_rng(1)

    def add(at: float, sig: np.ndarray, out: np.ndarray = drums) -> None:
        i = int(round(at * sr))
        n = min(len(sig), len(out) - i)
        if n > 0:
            out[i : i + n] += sig[:n]

    kt = np.arange(int(0.18 * sr)) / sr
    kick = np.sin(2 * np.pi * (50 * kt + 100 * (1 - np.exp(-kt * 30)) / 30)) * np.exp(-kt * 22)
    st = np.arange(int(0.15 * sr)) / sr
    snare = rng.standard_normal(len(st)) * np.exp(-st * 28) * 0.45
    ht = np.arange(int(0.04 * sr)) / sr
    hat = np.diff(rng.standard_normal(len(ht) + 1)) * np.exp(-ht * 120) * 0.25
    for i, bt in enumerate(times):
        bar, beat = divmod(i, beats_per_bar)
        nxt = times[i + 1] if i + 1 < total else end_t
        has_low = bar not in breakdown
        if has_low and (not kick_on_1 or beat % 2 == 0):
            add(bt, kick * 0.9)
        if beat in (1, 3):
            add(bt, snare)
        add(bt, hat)
        add(bt + (nxt - bt) / 2, hat * 0.7)
        if has_low:
            add(bt, bass_note(int((nxt - bt) * sr), sr) * (0.35 if beat == 0 else 0.2), bass)
    out = np.clip(drums + bass, -1.0, 1.0).astype(np.float32)
    true_beats = list(times)
    true_downbeats = [times[i] for i in range(0, total, beats_per_bar)]
    if return_stems:
        return out, sr, true_beats, true_downbeats, {"drums": drums.astype(np.float32), "bass": bass.astype(np.float32)}
    return out, sr, true_beats, true_downbeats


def empty_analysis_steps():
    """Analysis steps that load no model and read no audio: an empty analysis, instantly."""
    from boothsync.analysis import pipeline, stems
    from boothsync.analysis.beats import RawBeats
    from boothsync.analysis.grid import ENV_SR

    return pipeline.Steps(
        track_beats=lambda master, project_dir, progress: RawBeats(beats=[], downbeats=[]),
        decode_low=lambda master: np.zeros(ENV_SR, dtype=np.float32),
        separate=lambda master, out_dir, progress: stems.Stems(
            paths={n: Path(out_dir) / f"{n}.wav" for n in stems.STEM_NAMES}),
        kick_envelope=lambda path, rate: (np.zeros(rate, dtype=np.float32), rate),
        band_envelopes=lambda master, rate: ({k: np.zeros(rate, dtype=np.float32) for k in ("hats", "mids")}, rate),
        bar_features=lambda stems_, grid: [],
    )


@pytest.fixture(autouse=True)
def _no_real_analysis_models(monkeypatch):
    """Setting a master queues an analyze job; in tests it never runs beat_this / Demucs."""
    from boothsync.analysis import pipeline

    monkeypatch.setattr(pipeline, "DEFAULT_STEPS", empty_analysis_steps())


@pytest.fixture(autouse=True)
def _no_device_warmup(request, monkeypatch):
    """App start warms the torch device in a thread; tests skip that torch import."""
    if request.node.get_closest_marker("slow"):
        return
    from boothsync.analysis import models

    monkeypatch.setattr(models, "warm_device", lambda: None)
