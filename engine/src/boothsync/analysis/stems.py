"""Source separation with Demucs (htdemucs; MPS, and the CPU when the GPU itself fails -- logged --
never for any other error) into a deletable stem cache.

Stems are written to <project>/analysis/stems/ (`stems_dir`) as mono 16-bit WAV at STEM_SR, one per
source, plus `stems.json` naming the master stamp (resolved path + mtime_ns + model + storage
format) they were made from and the stem files by bare name (resolved next to `stems.json`, so a
moved project keeps its cache); a replaced or edited master, another model or another storage
format invalidates them. Mono at 22.05 kHz is all the analysis needs (per-bar features and the
kick-onset envelope) and keeps a 35-min set at ~350 MB instead of ~1.3 GB. The master is streamed
from ffmpeg twice -- once for the normalisation statistics, once for separation -- and separated
in CHUNK_S pieces (with PAD_S of context either side and an XF_S crossfade between pieces), so
memory is bounded by a piece, not the master's length, and progress is reported -- and a cancel
raised from `on_progress` is honoured -- between pieces.
"""
from __future__ import annotations

import json
import logging
import os
import random
import shutil
import subprocess
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Iterator

import numpy as np
import soundfile as sf
from pydantic import BaseModel

from boothsync.late import late
from boothsync.analysis import models
from boothsync.media.audio_clip import real_numbers
from boothsync.media.ffmpeg import FFmpegError

resample_poly = late("scipy.signal", "resample_poly")

ProgressFn = Callable[[float, str], None]
log = logging.getLogger(__name__)

STEM_NAMES = ("drums", "bass", "other", "vocals")
MODEL_SR = 44100  # htdemucs works at 44.1 kHz stereo
STEM_SR = 22050  # stored rate (MODEL_SR / 2)
MODEL_VERSION = f"demucs:{models.DEMUCS_MODEL}"
STORAGE_VERSION = "stems:mono-pcm16-22050:1"  # bump when the stored stem format changes
CACHE_NAME = "stems.json"
CHUNK_S = 60.0  # separated per piece (progress / cancel granularity)
PAD_S = 5.0  # context either side of a piece (> half an htdemucs segment)
# how much Demucs' own 7.8 s windows overlap inside a piece (its default). Less is faster, but not
# free: 0.1 with 120 s pieces was measured on a 34-minute set at 134 s against 155 s, and it moved
# the per-bar levels twice as far as one run differs from the next on the GPU and cost a shown drop
# its timing. Kept at the default until that is shown harmless on more sets.
OVERLAP = 0.25
SHIFT_SEED = 0  # any number, always the same one (see `_fixed_random`)
_RANDOM_LOCK = threading.Lock()
XF_S = 1.0  # crossfade between consecutive pieces
READ_S = 5.0  # seconds read from ffmpeg at a time


class Stems(BaseModel):
    paths: dict[str, Path]
    sr: int = STEM_SR
    model: str = MODEL_VERSION
    device: str = "cpu"


def stems_dir(project_dir: Path) -> Path:
    return Path(project_dir) / "analysis" / "stems"


def master_stamp(master_path: Path) -> str:
    p = Path(master_path).resolve()
    return f"{p}|{p.stat().st_mtime_ns}|{MODEL_VERSION}|{STORAGE_VERSION}"


def delete_stems(project_dir: Path) -> bool:
    """Remove the project's stem cache; True if there was one."""
    d = stems_dir(project_dir)
    if not d.exists():
        return False
    shutil.rmtree(d)
    return True


def _ffmpeg_cmd(path: Path, sr: int) -> list[str]:
    return ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(path),
            "-vn", "-ac", "2", "-ar", str(sr), "-f", "f32le", "-"]


class _Decoder:
    """A file streamed through ffmpeg as stereo float32 frames at `sr` (mono sources duplicated),
    read in order: `read(n)` -> (2, m) with m < n only at the end. ffmpeg's stderr goes to a temp
    file (an undrained pipe would stall it); at the end of the stream its exit status is checked,
    so a decode that dies part-way raises FFmpegError instead of passing for a short master."""

    def __init__(self, path: Path, sr: int = MODEL_SR):
        self.err_file = tempfile.TemporaryFile()
        self.proc = subprocess.Popen(_ffmpeg_cmd(path, sr), stdout=subprocess.PIPE, stderr=self.err_file)
        self.frames = 0
        self.done = False

    def _err(self) -> str:
        self.err_file.seek(0)
        return self.err_file.read()[-2000:].decode("utf-8", "replace")

    def read(self, n: int) -> np.ndarray:
        data = self.proc.stdout.read(n * 8) if n > 0 and not self.done else b""
        data = data[: len(data) - len(data) % 8]
        self.frames += len(data) // 8
        if len(data) < n * 8 and not self.done:  # end of stream: did ffmpeg finish cleanly?
            self.done = True
            if self.proc.wait() != 0:
                raise FFmpegError(self._err() or f"ffmpeg exited with {self.proc.returncode}")
        if not data and self.frames == 0:
            raise FFmpegError(self._err() or "no audio decoded")
        return real_numbers(np.frombuffer(bytearray(data), dtype="<f4").reshape(-1, 2).T)

    def close(self) -> None:
        if self.proc.poll() is None:
            self.proc.kill()
        self.proc.wait()
        self.proc.stdout.close()
        self.err_file.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc) -> None:
        self.close()


def _mix_stats(path: Path) -> tuple[int, float, float]:
    """(frames, mean, std) of the master's mono reference (channel mean), streamed: the same
    whole-track normalisation Demucs applies, without holding the track."""
    total = s1 = s2 = 0.0
    with _Decoder(path) as dec:
        while True:
            x = dec.read(int(READ_S * MODEL_SR))
            if not x.shape[1]:
                break
            ref = x.mean(axis=0, dtype=np.float64)
            total, s1, s2 = total + len(ref), s1 + float(ref.sum()), s2 + float(np.dot(ref, ref))
    n = int(total)
    mean = s1 / n
    return n, mean, float(np.sqrt(max(s2 / n - mean * mean, 0.0)))


class _Window:
    """Consecutive, overlapping, forward-moving [a, b) frame windows of a `_Decoder`, holding only
    the current one."""

    def __init__(self, dec: _Decoder):
        self.dec, self.start = dec, 0
        self.buf = np.zeros((2, 0), dtype=np.float32)

    def get(self, a: int, b: int) -> np.ndarray:
        self.buf, self.start = self.buf[:, a - self.start :], a
        parts = [self.buf]
        have = self.buf.shape[1]
        while self.start + have < b:
            x = self.dec.read(min(b - self.start - have, int(READ_S * MODEL_SR)))
            if not x.shape[1]:
                break
            parts.append(x)
            have += x.shape[1]
        self.buf = np.concatenate(parts, axis=1) if len(parts) > 1 else self.buf
        return self.buf[:, : b - a]


def _load_model(dev: str):
    """The htdemucs model on `dev`, from the files stem_model downloaded or found (never fetched
    here). Separate so tests can replace it."""
    from boothsync.analysis import stem_model

    return stem_model.load(dev)


@contextmanager
def _fixed_random() -> Iterator[None]:
    """Demucs shifts each piece by a random part of a second before splitting it, drawn from Python's shared
    `random`. Start that from the same place every time, so the same music always gives the same stems (and so the
    same drops and songs), and hand the shared generator back as it was."""
    with _RANDOM_LOCK:
        was = random.getstate()
        random.seed(SHIFT_SEED)
        try:
            yield
        finally:
            random.setstate(was)


def _apply(model, mix: np.ndarray, dev: str) -> np.ndarray:
    """(2, n) normalised mix -> (len(STEM_NAMES), 2, n) stems, in STEM_NAMES order."""
    import torch
    from demucs.apply import apply_model

    with _fixed_random(), torch.no_grad():
        out = apply_model(model, torch.from_numpy(mix)[None], device=dev, split=True, overlap=OVERLAP,
                          progress=False)[0]
    order = [list(model.sources).index(n) for n in STEM_NAMES]
    return out[order].float().cpu().numpy()


def _read_cache(out_dir: Path, stamp: str) -> Stems | None:
    """The cached stems if `stems.json` matches `stamp` and names every stem file (bare names,
    resolved in `out_dir`)."""
    try:
        data = json.loads((out_dir / CACHE_NAME).read_text())
        if data.get("stamp") != stamp:
            return None
        names = data["stems"]["paths"]
        if set(names) != set(STEM_NAMES) or any(Path(v).name != v or v in ("", ".", "..") for v in names.values()):
            return None
        stems = Stems(**{**data["stems"], "paths": {k: out_dir / v for k, v in names.items()}})
        if not all(p.is_file() for p in stems.paths.values()):
            return None
        return stems
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _separate_into(master_path: Path, stats: tuple[int, float, float], model, dev: str, writers: dict,
                   on_progress: ProgressFn) -> None:
    """Separate the master (streamed; `stats` from `_mix_stats`) piece by piece, writing mono
    STEM_SR audio to `writers` (one per stem)."""
    n, mean, std = stats
    std = std or 1.0
    step = int(CHUNK_S * MODEL_SR) // 2 * 2
    pad = int(PAD_S * MODEL_SR) // 2 * 2
    xf = int(XF_S * STEM_SR)
    starts = list(range(0, n, step)) or [0]
    tail = None  # previous piece's output over the next crossfade region, per stem
    with _Decoder(master_path) as dec:
        win = _Window(dec)
        for k, c0 in enumerate(starts):
            on_progress(0.03 + 0.93 * k / len(starts), f"Splitting the song ({k + 1}/{len(starts)})")
            tail = _piece(win, c0, n, step, pad, xf, mean, std, model, dev, writers, tail)


def _piece(win: _Window, c0: int, n: int, step: int, pad: int, xf: int, mean: float, std: float, model,
           dev: str, writers: dict, tail):
    """Separate the piece starting at frame c0 and write its core (crossfaded with `tail`, the
    previous piece's output over the crossfade); returns this piece's tail for the next one."""
    c1 = min(n, c0 + step)
    a, b = max(0, c0 - pad), min(n, c1 + pad)
    mix = win.get(a, b)
    if mix.shape[1] < b - a:  # the stream ended early (shorter than the first pass counted)
        mix = np.pad(mix, ((0, 0), (0, b - a - mix.shape[1])))
    out = _apply(model, ((mix - mean) / std).astype(np.float32), dev)
    del mix
    mono = resample_poly(out.mean(1) * std + mean, 1, 2, axis=-1)  # (stems, m) at STEM_SR
    del out
    off = (c0 - a) // 2  # piece start inside `mono`
    core = (c1 - c0 + 1) // 2 if c1 == n else (c1 - c0) // 2
    lo = off - (xf // 2 if tail is not None else 0)
    hi = off + core - (xf // 2 if c1 < n else 0)
    seg = mono[:, lo:hi].copy()
    if tail is not None:
        w = np.linspace(0.0, 1.0, tail.shape[1], endpoint=False)
        seg[:, : tail.shape[1]] = tail * (1 - w) + seg[:, : tail.shape[1]] * w
    for i, name in enumerate(STEM_NAMES):
        writers[name].write(np.clip(seg[i], -1.0, 1.0))
    return mono[:, hi : hi + xf].copy() if c1 < n else None


def separate(master_path: Path, out_dir: Path, on_progress: ProgressFn) -> Stems:
    """Separate the master into STEM_NAMES stems in `out_dir` (normally `stems_dir(project)`),
    reusing them when they were made from this exact master. Cancel by raising from
    `on_progress`: nothing partial is left behind."""
    master_path, out_dir = Path(master_path), Path(out_dir)
    stamp = master_stamp(master_path)
    cached = _read_cache(out_dir, stamp)
    if cached is not None:
        on_progress(1.0, "Stems cached")
        return cached

    on_progress(0.0, "Splitting the song")
    # the first time only: the weights are downloaded once (a cancel from on_progress stops it)
    models.ensure_demucs_model(lambda f, msg: on_progress(0.03 * f, f"{msg} {int(f * 100)}%"))
    on_progress(0.03, "Reading the music")
    stats = _mix_stats(master_path)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / CACHE_NAME).unlink(missing_ok=True)  # stale stems stop being valid right away
    tmp = Path(tempfile.mkdtemp(dir=out_dir, prefix=".sep."))
    raised: list[BaseException] = []

    def progress(f: float, msg: str) -> None:  # remember what on_progress raised (a cancel)
        try:
            on_progress(f, msg)
        except BaseException as exc:
            raised.append(exc)
            raise

    try:
        dev = models.device()
        while True:
            progress(0.03, "Splitting the song")
            writers = {n: sf.SoundFile(str(tmp / f"{n}.wav"), "w", STEM_SR, 1, "PCM_16") for n in STEM_NAMES}
            try:
                _separate_into(master_path, stats, _load_model(dev), dev, writers, progress)
                break
            except Exception as exc:
                if dev == "cpu" or any(exc is r for r in raised) or not models.gpu_error(exc):
                    raise
                # MPS op unsupported / out of memory: start again on the CPU, and say why
                log.warning("stems on %s failed (%s: %s); separating on the CPU", dev, type(exc).__name__, exc)
                dev = "cpu"
            finally:
                for w in writers.values():
                    w.close()
        on_progress(0.96, "Splitting the song")
        paths = {}
        for n in STEM_NAMES:
            os.replace(tmp / f"{n}.wav", out_dir / f"{n}.wav")
            paths[n] = out_dir / f"{n}.wav"
        stems = Stems(paths=paths, device=dev)
        meta = tmp / CACHE_NAME
        record = {**stems.model_dump(mode="json"), "paths": {n: f"{n}.wav" for n in STEM_NAMES}}
        meta.write_text(json.dumps({"stamp": stamp, "stems": record}))
        os.replace(meta, out_dir / CACHE_NAME)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    on_progress(1.0, "Stems done")
    return stems

