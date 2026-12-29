"""Audio loading and onset envelopes for sync."""

from __future__ import annotations

import subprocess
import tempfile
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

import numpy as np

from boothsync.late import late
from boothsync.media.audio_clip import real_numbers
from boothsync.media.concat import CHAPTER_TIMELINE_AF, write_concat_list
from boothsync.media.ffmpeg import FFmpegError

butter = late("scipy.signal", "butter")
resample_poly = late("scipy.signal", "resample_poly")
sosfiltfilt = late("scipy.signal", "sosfiltfilt")

_READ_CHUNK = 1 << 20  # 1 MiB: about 16 s of audio between two cancel checks
_ENV_CHUNK_S = 60.0


_local = threading.local()


@contextmanager
def cancel_with(check: Callable[[], None]) -> Iterator[None]:
    """While inside, every `load_audio` on this thread calls `check` between chunks; whatever it
    raises (JobCancelled) stops the decode. A job body wraps its work in this, so a long decode
    ends soon after the job is cancelled."""
    prev = getattr(_local, "check", None)
    _local.check = check
    try:
        yield
    finally:
        _local.check = prev


def load_audio(paths: list[Path], sr: int = 16000, timeline: bool = True, pan: str | None = None,
               on_seconds: Callable[[float], None] | None = None) -> np.ndarray:
    """Decode the first audio stream of `paths` (concatenated in order) to mono float32.

    With `timeline` (a recording: one file or several chapters) the audio is laid on the
    files' video timeline (see `boothsync.media.concat`): a chapter whose audio is shorter than its
    video leaves silence rather than pulling later chapters early, and audio that starts after
    the picture (a start offset: phones, screen recorders) starts with that much silence, for a
    single file as for chapters. Without it (the master: an audio file, sample 0 is its start)
    the file is decoded as it is.

    `pan`: an ffmpeg pan filter picking the channels to hear (room sound's chosen pair, boothsync.room);
    None mixes every channel. `on_seconds`: told how many seconds have been read so far.

    ffmpeg resamples to `sr` and writes raw f32le to a pipe. Chunks are read into
    one growing buffer so peak memory stays near one copy of the result. Inside `cancel_with`
    the decode can be stopped between chunks.
    """
    if not paths:
        raise ValueError("load_audio needs at least one path")
    check = getattr(_local, "check", None)
    with tempfile.TemporaryDirectory(prefix="boothsync-audio-") as tmp:
        if timeline:
            lst = write_concat_list((Path(p).resolve() for p in paths), Path(tmp) / "concat.txt")
            inp = ["-copyts", "-f", "concat", "-safe", "0", "-i", str(lst)]
            af = ["-af", f"{pan},{CHAPTER_TIMELINE_AF}" if pan else CHAPTER_TIMELINE_AF]
        else:
            if len(paths) != 1:
                raise ValueError("several files are always decoded on their timeline")
            inp = ["-i", str(paths[0])]
            af = []
        cmd = [
            "ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error",
            *inp, "-map", "0:a:0", "-vn", *af, "-ac", "1", "-ar", str(sr),
            "-f", "f32le", "pipe:1",
        ]
        with tempfile.TemporaryFile(dir=tmp) as err:
            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=err)
            assert proc.stdout is not None
            buf = bytearray()
            try:
                while chunk := proc.stdout.read(_READ_CHUNK):
                    buf += chunk
                    if check is not None:
                        check()
                    if on_seconds is not None:
                        on_seconds(len(buf) / 4 / sr)
            except BaseException:
                proc.kill()
                proc.wait()
                raise
            rc = proc.wait()
            if rc != 0:
                err.seek(0)
                raise FFmpegError(err.read().decode("utf-8", "replace")[-2000:])
    usable = len(buf) - len(buf) % 4
    del buf[usable:]
    return real_numbers(np.frombuffer(buf, dtype=np.float32))


def envelope(x: np.ndarray, sr: int, out_sr: int = 1000, smooth_hz: float = 50.0) -> np.ndarray:
    """Onset-strength envelope at `out_sr`.

    Rectify, low-pass and decimate (block mean, done in chunks so no full-length
    float copy of `x` is made), smooth, log-compress relative to the signal's own
    level (so camera and master gain differences cancel), then keep the positive
    first difference: sharp rises (kick-drum attacks) dominate, sustained energy
    does not.
    """
    x = np.asarray(x)
    if sr % out_sr == 0:
        f = sr // out_sr
        n_out = len(x) // f
        env = np.empty(n_out, dtype=np.float32)
        step = max(1, int(_ENV_CHUNK_S * out_sr))
        for o0 in range(0, n_out, step):
            o1 = min(n_out, o0 + step)
            blk = np.abs(x[o0 * f : o1 * f].astype(np.float32, copy=False))
            env[o0:o1] = blk.reshape(-1, f).mean(axis=1)
    else:
        env = resample_poly(np.abs(x).astype(np.float32), out_sr, sr).astype(np.float32)
        np.maximum(env, 0, out=env)
    if len(env) < 16:
        return np.zeros(len(env), dtype=np.float32)
    # ~50 Hz smoothing (default): keeps attacks a few ms sharp, removes carrier ripple.
    sos = butter(2, min(smooth_hz, 0.4 * out_sr), fs=out_sr, output="sos")
    env = sosfiltfilt(sos, env).astype(np.float32)
    np.maximum(env, 0, out=env)
    level = float(np.mean(env))
    if level <= 0:
        return np.zeros(len(env), dtype=np.float32)
    comp = np.log1p(env * (100.0 / level))
    onset = np.empty_like(comp)
    onset[0] = 0.0
    np.subtract(comp[1:], comp[:-1], out=onset[1:])
    np.maximum(onset, 0, out=onset)
    return onset.astype(np.float32, copy=False)
