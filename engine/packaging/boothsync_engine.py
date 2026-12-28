"""The app's engine entry point: frozen by PyInstaller into resources/engine/boothsync-engine for the
shared app, and run from source (`--source`, engine/src on PYTHONPATH) by this Mac's own copy.

Same server as `uvicorn boothsync.app:create_app --factory`, with the app's --host and --port, and it
leaves when the app does.
"""
import argparse
import multiprocessing
import os
import sys

# The small installer: this is the libraries alone, and BoothSync's code is in the app. First of all, since a helper process
# (boothsync.aside) starts here too. The app is signed, so nothing is written into it: what Python compiles goes elsewhere.
if getattr(sys, "frozen", False) and os.environ.get("BOOTHSYNC_CODE"):
    if os.environ.get("BOOTHSYNC_CODE_CACHE"):
        sys.pycache_prefix, sys.dont_write_bytecode = os.environ["BOOTHSYNC_CODE_CACHE"], False  # a frozen Python keeps none
    else:
        sys.dont_write_bytecode = True
    sys.path.insert(0, os.environ["BOOTHSYNC_CODE"])


def trust_macos_certificates() -> None:
    """HTTPS for the first-run model downloads (the stem model). The frozen Python's own certificate path points at the
    machine it was built on, so use the Mac's keychain (truststore), else certifi's bundle."""
    try:
        import truststore

        truststore.inject_into_ssl()
    except Exception:
        import os

        import certifi

        os.environ.setdefault("SSL_CERT_FILE", certifi.where())


def exit_with_the_app() -> None:
    """The app stops the engine when it quits; if the app is killed or crashes instead, the engine would
    keep the port and the projects. Watch the parent and leave with it, taking along what the engine
    started (ffmpeg): the app runs the engine as the leader of its own process group."""
    import os
    import signal
    import threading
    import time

    parent = os.getppid()

    def watch() -> None:
        while os.getppid() == parent:
            time.sleep(2)
        if os.getpgrp() == os.getpid():  # only a group of our own: never the terminal's or the app's
            try:
                os.killpg(os.getpgrp(), signal.SIGKILL)
            except OSError:
                pass
        os._exit(0)

    threading.Thread(target=watch, name="boothsync-parent-watch", daemon=True).start()


SELF_TEST_IMPORTS = ("numpy", "librosa", "torch", "demucs", "demucs.apply", "demucs.hf", "yaml", "beat_this", "beat_this.inference")


def _default_models_dir():
    """Where the app keeps the weights beside this engine: BOOTHSYNC_BUNDLED_MODELS, else `models/` next to
    the engine's folder (resources/engine + resources/models in the app; <key>/engine + <key>/models in
    a runtime pack). None when neither is there."""
    import os
    import sys
    from pathlib import Path

    env = os.environ.get("BOOTHSYNC_BUNDLED_MODELS") or os.environ.get("SETCUT_BUNDLED_MODELS")
    if env:
        return Path(env)
    beside = Path(sys.executable).resolve().parent.parent / "models"
    return beside if getattr(sys, "frozen", False) and beside.is_dir() else None


def check_torch_checkpoint(path) -> None:
    """A PyTorch checkpoint (a zip): its table of contents only, with the pickle that indexes the weights."""
    import zipfile

    with zipfile.ZipFile(path) as z:
        if not any(name.endswith("/data.pkl") or name == "data.pkl" for name in z.namelist()):
            raise ValueError("no data.pkl inside")


def check_stem_downloader() -> None:
    """The stem model is downloaded on first use, not shipped: its source is pinned to one revision of
    its author's Hugging Face page, with a SHA-256 for each file."""
    import re

    from boothsync.analysis import stem_model as sm

    if not re.fullmatch(r"[0-9a-f]{40}", sm.REVISION):
        raise ValueError(f"the stem model's revision {sm.REVISION!r} is not a commit hash")
    if sm.BASE_URL != f"https://huggingface.co/{sm.REPO}/resolve/{sm.REVISION}/":
        raise ValueError(f"the stem model downloads from {sm.BASE_URL}")
    for name, (size, digest) in sm.FILES.items():
        if not (isinstance(size, int) and size > 0 and re.fullmatch(r"[0-9a-f]{64}", digest)):
            raise ValueError(f"{name} has no pinned size and SHA-256")


def self_test(models=None) -> int:
    """`--self-test`: the libraries the analysis needs import, the stem model's downloader is pinned, and
    the bundled weights' headers read: the beat tracker's checkpoint must be there, and the stem model's
    weights must not (BoothSync doesn't ship them). Prints one line per check and OK at the end; 1 on the
    first failure (`scripts/smoke-engine.sh`)."""
    import importlib
    from pathlib import Path

    try:
        for name in SELF_TEST_IMPORTS:
            importlib.import_module(name)
            print(f"import {name}: ok", flush=True)
        check_stem_downloader()
        print("stem model download: pinned", flush=True)
        folder = Path(models) if models else _default_models_dir()
        if folder is None:
            print("models: none beside this engine (not checked)", flush=True)
        else:
            if not folder.is_dir():
                raise FileNotFoundError(f"no models folder at {folder}")
            found = 0
            for f in sorted(folder.rglob("*")):
                if "htdemucs" in str(f.relative_to(folder)).lower() or f.suffix == ".safetensors":
                    raise ValueError(f"the stem model is bundled ({f.relative_to(folder)}): it must be downloaded, not shipped")
                if f.suffix == ".ckpt" and f.is_file():
                    check_torch_checkpoint(f)
                    found += 1
                    print(f"model {f.relative_to(folder)}: ok", flush=True)
            if not found:
                raise FileNotFoundError(f"no .ckpt weights (the beat tracker) in {folder}")
    except Exception as exc:  # anything at all: the build must stop, saying what
        print(f"self-test FAILED: {type(exc).__name__}: {exc}", flush=True)
        return 1
    print("OK", flush=True)
    return 0


def main() -> None:
    multiprocessing.freeze_support()
    parser = argparse.ArgumentParser(prog="boothsync-engine")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--source", action="store_true", help="run from the source folder: Python's own certificates")
    parser.add_argument("--self-test", action="store_true", help="check the libraries, the stem model download and the bundled weights, print OK, exit")
    parser.add_argument("--models", help="with --self-test: the models folder to check (default: the one beside the engine)")
    args = parser.parse_args()
    if args.self_test:
        raise SystemExit(self_test(args.models))
    if not args.source:
        trust_macos_certificates()
    exit_with_the_app()

    import uvicorn

    from boothsync.app import create_app

    # a video still open in the window must not hold up the shutdown, which puts the exports back in line: the
    # app waits 5 s for it, then ends everything
    uvicorn.run(create_app(), host=args.host, port=args.port, log_level="info", timeout_graceful_shutdown=1)


if __name__ == "__main__":
    main()
