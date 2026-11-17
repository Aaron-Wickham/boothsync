"""Source separation with Demucs (htdemucs; MPS, CPU fallback) into a deletable stem cache.

Stems are written to <project>/analysis/stems/ (`stems_dir`) as mono 16-bit WAV at STEM_SR, one per
source, plus `stems.json` naming the master stamp (resolved path + mtime_ns + model) they were made
from; a replaced or edited master invalidates them. Mono at 22.05 kHz is all the analysis needs
(per-bar features and the kick-onset envelope) and keeps a 35-min set at ~350 MB instead of
~1.3 GB. The master is separated in CHUNK_S pieces (with PAD_S of context either side and an
XF_S crossfade between pieces), so progress is reported -- and a cancel raised from `on_progress`
is honoured -- between pieces, and memory stays bounded.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Callable

import numpy as np
import soundfile as sf
from pydantic import BaseModel
from scipy.signal import resample_poly

from setcut.analysis import models
from setcut.media.ffmpeg import FFmpegError

ProgressFn = Callable[[float, str], None]

STEM_NAMES = ("drums", "bass", "other", "vocals")
MODEL_SR = 44100  # htdemucs works at 44.1 kHz stereo
STEM_SR = 22050  # stored rate (MODEL_SR / 2)
MODEL_VERSION = f"demucs:{models.DEMUCS_MODEL}"
CACHE_NAME = "stems.json"
CHUNK_S = 60.0  # separated per piece (progress / cancel granularity)
PAD_S = 5.0  # context either side of a piece (> half an htdemucs segment)
XF_S = 1.0  # crossfade between consecutive pieces


class Stems(BaseModel):
    paths: dict[str, Path]
    sr: int = STEM_SR
    model: str = MODEL_VERSION
    device: str = "cpu"


def stems_dir(project_dir: Path) -> Path:
    return Path(project_dir) / "analysis" / "stems"


def master_stamp(master_path: Path) -> str:
    p = Path(master_path).resolve()
    return f"{p}|{p.stat().st_mtime_ns}|{MODEL_VERSION}"


def delete_stems(project_dir: Path) -> bool:
    """Remove the project's stem cache; True if there was one."""
    d = stems_dir(project_dir)
    if not d.exists():
        return False
    shutil.rmtree(d)
    return True


def _decode_stereo(path: Path, sr: int = MODEL_SR) -> np.ndarray:
    """Whole file to (2, n) float32 at `sr` via ffmpeg (mono sources are duplicated)."""
    proc = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(path),
         "-vn", "-ac", "2", "-ar", str(sr), "-f", "f32le", "-"],
        capture_output=True,
    )
    if proc.returncode != 0 or not proc.stdout:
        raise FFmpegError(proc.stderr.decode("utf-8", "replace")[-2000:] or "no audio decoded")
    raw = proc.stdout[: len(proc.stdout) - len(proc.stdout) % 8]
    return np.frombuffer(raw, dtype="<f4").reshape(-1, 2).T.copy()


def _load_model(dev: str):
    """The htdemucs model on `dev`. Separate so tests can replace it."""
    from demucs.pretrained import get_model

    model = get_model(models.DEMUCS_MODEL)
    model.to(dev)
    model.eval()
    return model


def _apply(model, mix: np.ndarray, dev: str) -> np.ndarray:
    """(2, n) normalised mix -> (len(STEM_NAMES), 2, n) stems, in STEM_NAMES order."""
    import torch
    from demucs.apply import apply_model

    with torch.no_grad():
        out = apply_model(model, torch.from_numpy(mix)[None], device=dev, split=True, overlap=0.25,
                          progress=False)[0]
    order = [list(model.sources).index(n) for n in STEM_NAMES]
    return out[order].float().cpu().numpy()


def _read_cache(out_dir: Path, stamp: str) -> Stems | None:
    try:
        data = json.loads((out_dir / CACHE_NAME).read_text())
        if data.get("stamp") != stamp:
            return None
        stems = Stems(**data["stems"])
        if set(stems.paths) != set(STEM_NAMES) or not all(Path(p).is_file() for p in stems.paths.values()):
            return None
        return stems
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _separate_into(mix: np.ndarray, model, dev: str, writers: dict, on_progress: ProgressFn) -> None:
    """Separate `mix` piece by piece, writing mono STEM_SR audio to `writers` (one per stem)."""
    n = mix.shape[1]
    ref = mix.mean(0)
    mean, std = float(ref.mean()), float(ref.std()) or 1.0
    step = int(CHUNK_S * MODEL_SR) // 2 * 2
    pad = int(PAD_S * MODEL_SR) // 2 * 2
    xf = int(XF_S * STEM_SR)
    starts = list(range(0, n, step)) or [0]
    tail = None  # previous piece's output over the next crossfade region, per stem
    for k, c0 in enumerate(starts):
        on_progress(0.1 + 0.85 * k / len(starts), f"Separating stems ({k + 1}/{len(starts)})")
        c1 = min(n, c0 + step)
        a, b = max(0, c0 - pad), min(n, c1 + pad)
        out = _apply(model, ((mix[:, a:b] - mean) / std).astype(np.float32), dev) * std + mean
        mono = resample_poly(out.mean(1), 1, 2, axis=-1)  # (stems, m) at STEM_SR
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
        tail = mono[:, hi : hi + xf].copy() if c1 < n else None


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

    on_progress(0.0, "Loading separation model")
    models.ensure_demucs_model()  # also configures the cache dirs
    on_progress(0.03, "Decoding audio")
    mix = _decode_stereo(master_path)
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
            progress(0.08, "Loading separation model" + (" (CPU)" if dev == "cpu" else ""))
            writers = {n: sf.SoundFile(str(tmp / f"{n}.wav"), "w", STEM_SR, 1, "PCM_16") for n in STEM_NAMES}
            try:
                _separate_into(mix, _load_model(dev), dev, writers, progress)
                break
            except Exception as exc:
                if dev == "cpu" or any(exc is r for r in raised):
                    raise
                dev = "cpu"  # MPS op unsupported / out of memory: start again on the CPU
            finally:
                for w in writers.values():
                    w.close()
        on_progress(0.96, "Saving stems")
        paths = {}
        for n in STEM_NAMES:
            os.replace(tmp / f"{n}.wav", out_dir / f"{n}.wav")
            paths[n] = out_dir / f"{n}.wav"
        stems = Stems(paths=paths, device=dev)
        meta = tmp / CACHE_NAME
        meta.write_text(json.dumps({"stamp": stamp, "stems": stems.model_dump(mode="json")}))
        os.replace(meta, out_dir / CACHE_NAME)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    on_progress(1.0, "Stems done")
    return stems

