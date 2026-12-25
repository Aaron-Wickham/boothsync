"""ML model cache and device selection for music analysis.

Weights live under app_dir()/models (never in the repo). Nothing is downloaded at
import or health-check time; only ensure_* fetch, and they are idempotent. The beat tracker's
weights ship with the app (BOOTHSYNC_BUNDLED_MODELS, MIT); the stem model's do not and are downloaded
once from their author's page (stem_model).
"""
from __future__ import annotations

import importlib.util
import logging
import os
import shutil
import sys
import threading
from functools import lru_cache
from pathlib import Path

from boothsync import aside, paths

BEAT_CHECKPOINT = "final0"
DEMUCS_MODEL = "htdemucs"
_REQUIRED_LIBS = ("torch", "beat_this", "demucs", "librosa")


log = logging.getLogger(__name__)
_lock = threading.RLock()


class ModelUnavailable(RuntimeError):
    """Analysis models or libraries cannot be loaded; .detail is user-presentable."""

    job_error_code = "model_missing"  # boothsync.jobs.failure

    def __init__(self, detail: str):
        super().__init__(detail)
        self.detail = detail


def models_dir() -> Path:
    return paths.app_dir() / "models"


def _marker(name: str) -> Path:
    return models_dir() / f".{name}.ready"


def configure_cache() -> Path:
    with _lock:
        return _configure_cache()


def _configure_cache() -> Path:
    """Point torch hub and the HuggingFace hub (used by beat_this / demucs) at models_dir()."""
    root = models_dir()
    torch_home = root / "torch"
    hf_cache = root / "hf"
    torch_home.mkdir(parents=True, exist_ok=True)
    hf_cache.mkdir(parents=True, exist_ok=True)
    os.environ["TORCH_HOME"] = str(torch_home)
    os.environ["HF_HUB_CACHE"] = str(hf_cache)
    if "torch" in sys.modules:
        import torch.hub

        torch.hub.set_dir(str(torch_home / "hub"))
    if "huggingface_hub" in sys.modules:  # constants are read at import time
        try:
            import huggingface_hub.constants as c

            c.HF_HUB_CACHE = str(hf_cache)
        except (ImportError, AttributeError):
            pass
    return root


def device() -> str:
    try:
        import torch

        return "mps" if torch.backends.mps.is_available() else "cpu"
    except Exception:  # torch missing or broken: analysis reports not ready elsewhere
        log.warning("torch unavailable, analysis on the CPU", exc_info=True)
        return "cpu"


_MODEL_LIBS = ("torch", "torchaudio", "demucs", "beat_this", "einops", "julius", "rotary_embedding_torch")


def gpu_error(exc: BaseException) -> bool:
    """Whether `exc` is the Apple GPU failing at the model's work -- an operation MPS doesn't have,
    the GPU out of memory, a failed MPS call -- so the same work is worth doing on the CPU. A full
    disk, an unreadable file, a missing model or a cancel is not: that is the cause to report, and
    a CPU run would only hide it for some minutes. Told by where it was raised (inside torch or a
    model library) or by torch naming MPS in it."""
    if isinstance(exc, (OSError, MemoryError, ModelUnavailable)) or not isinstance(exc, (RuntimeError, NotImplementedError)):
        return False
    if "mps" in str(exc).lower():
        return True
    tb = exc.__traceback__
    while tb is not None and tb.tb_next is not None:
        tb = tb.tb_next
    module = tb.tb_frame.f_globals.get("__name__", "") if tb is not None else ""
    return module.split(".")[0] in _MODEL_LIBS


def _download_beat_model() -> None:
    from beat_this.inference import load_checkpoint

    load_checkpoint(BEAT_CHECKPOINT)


def _marker_valid(name: str) -> bool:
    root = models_dir()
    if not _marker(name).is_file():
        return False
    sub = root / "torch"
    return sub.is_dir() and any(p.is_file() for p in sub.rglob("*"))


def _seed_from_app(name: str) -> bool:
    """The shared app ships the weights (BOOTHSYNC_BUNDLED_MODELS, laid out like models_dir): copy them in
    rather than download them, so the first analysis needs no internet. True when that gave `name`."""
    src = paths.env("BUNDLED_MODELS")
    if not src or not (Path(src) / f".{name}.ready").is_file():
        return False
    shutil.copytree(src, models_dir(), dirs_exist_ok=True)
    return _marker_valid(name)


def _ensure(name: str, download) -> None:
    try:
        with _lock:
            configure_cache()  # always: loaders in this process must hit models_dir
            if _marker_valid(name) or _seed_from_app(name):
                return
            download()
            models_dir().mkdir(parents=True, exist_ok=True)
            _marker(name).write_text("ok")
    except ModelUnavailable:
        raise
    except Exception as exc:
        raise ModelUnavailable(f"Could not load the {name} model: {exc}") from exc


def ensure_beat_model() -> None:
    _ensure("beat_this", _download_beat_model)


def ensure_demucs_model(on_progress=None) -> None:
    """The stem model on this Mac, downloaded once from its author's page if it isn't (see
    stem_model). Raises stem_model.ModelDownloadFailed (a ModelUnavailable) when it can't be."""
    from boothsync.analysis import stem_model

    with _lock:
        configure_cache()
    stem_model.ensure(on_progress)


def missing_libraries() -> list[str]:
    return [m for m in _REQUIRED_LIBS if importlib.util.find_spec(m) is None]


@lru_cache(maxsize=1)
def _device_cached() -> str:
    """`device()`, asked in the helper process: importing torch is seconds of solid work, and at app start it
    would hold up every first answer (an Undo right after opening a project). The analysis imports it itself."""
    return aside.run(device) if "torch" not in sys.modules else device()


def warm_device() -> threading.Thread:
    """Detect the device in the background (it imports torch: seconds), so the first /api/health does not
    wait for it. Called at app start."""
    t = threading.Thread(target=lambda: _device_cached(), name="boothsync-device-warm", daemon=True)
    t.start()
    return t


def analysis_status() -> dict:
    """Health payload: libraries importable (no model download, no model load)."""
    missing = missing_libraries()
    if missing:
        return {"ready": False, "device": "cpu", "detail": f"missing libraries: {', '.join(missing)}"}
    dev = _device_cached()
    return {"ready": True, "device": dev, "detail": f"models in {models_dir()}"}


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if "--download" not in args:
        print("usage: python -m boothsync.analysis.models --download", file=sys.stderr)
        return 2
    try:
        ensure_beat_model()
        last = [-1]

        def show(f: float, msg: str) -> None:
            if int(f * 100) != last[0]:
                last[0] = int(f * 100)
                print(f"\r{msg} {last[0]}%", end="", file=sys.stderr, flush=True)

        ensure_demucs_model(show)
        print(file=sys.stderr)
    except ModelUnavailable as exc:
        print(f"Model download failed: {exc.detail}", file=sys.stderr)
        return 1
    print(f"Analysis models ready in {models_dir()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
