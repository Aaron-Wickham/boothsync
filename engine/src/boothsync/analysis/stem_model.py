"""The stem separation model (Demucs htdemucs): found in the model folder, or downloaded once from its
author's Hugging Face page.

BoothSync does not ship these weights: their author states no licence for them (the Demucs README:
"The license of the weights is not clear"). The first analysis that needs them downloads exactly the
two files the model loads, from one pinned revision of https://huggingface.co/adefossez/HTDemucs, and
checks each against its pinned SHA-256 before it is used:

- each file is written to `<name>.part` beside its final place and renamed only once its checksum
  matches, so a half-written or damaged file is never taken for the model;
- an interrupted download (a cancel, a dropped connection, the app quitting) keeps its `.part` and
  carries on from there next time (an HTTP Range request); each file is tried RETRIES times;
- progress goes to the analyze job's `on_progress`, and a cancel raised from it stops the download
  between blocks (the `.part` stays for next time);
- any failure is a ModelDownloadFailed whose detail says what went wrong in plain words.

Copies already on this Mac are used as they are, never downloaded again: BoothSync's own folder
(`models_dir()/htdemucs/<revision>`) or the Hugging Face cache layout earlier versions wrote
(`models_dir()/hf/models--adefossez--HTDemucs/snapshots/<revision>`), each checked against the same
checksums (once per process).
"""
from __future__ import annotations

import errno
import hashlib
import logging
import os
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable

from boothsync.analysis import models

log = logging.getLogger(__name__)

REPO = "adefossez/HTDemucs"
PAGE = f"https://huggingface.co/{REPO}"
REVISION = "cbc8a9b1a87023b7fd74e7b3412e6321c0eab003"  # the repo's commit, read from its API on 2026-11-23
BASE_URL = f"{PAGE}/resolve/{REVISION}/"
BAG = "htdemucs.yaml"
# name -> (size in bytes, sha256): the bag definition first (tiny), then its one model's weights
FILES: dict[str, tuple[int, str]] = {
    BAG: (21, "239c445d0b14454d541ad8bd9bb271c9e536d267e8a4625208744cbb2e7bb66c"),
    "955717e8.safetensors": (84025440, "d9fa14133cfcc034a6758923bb3a8ca9f8dfd0b582134643bbf83f72c17576dd"),
}
TOTAL_BYTES = sum(size for size, _ in FILES.values())
SIZE_LABEL = f"{round(TOTAL_BYTES / 1_000_000)} MB"
MESSAGE = f"Downloading the song splitter ({SIZE_LABEL}) once…"
RETRIES = 3
TIMEOUT_S = 30.0
BLOCK = 1 << 20
USER_AGENT = "BoothSync"

ProgressFn = Callable[[float, str], None]
Opener = Callable[..., object]  # urllib.request.urlopen's shape: (request, timeout=) -> response


class ModelDownloadFailed(models.ModelUnavailable):
    """The stem model isn't on this Mac and couldn't be downloaded; .detail is user-presentable."""

    job_error_code = "download_failed"  # boothsync.jobs.failure


_lock = threading.Lock()
_verified: dict[tuple[str, int, int], bool] = {}  # (path, size, mtime_ns) -> checksum matched


def own_dir() -> Path:
    """Where BoothSync downloads the model to."""
    return models.models_dir() / "htdemucs" / REVISION


def _candidates() -> list[Path]:
    legacy = models.models_dir() / "hf" / f"models--{REPO.replace('/', '--')}" / "snapshots" / REVISION
    return [own_dir(), legacy]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(BLOCK), b""):
            h.update(block)
    return h.hexdigest()


def _good(path: Path, name: str) -> bool:
    """`path` is `name` with its pinned size and checksum (hashed once per process per file version)."""
    size, digest = FILES[name]
    try:
        st = path.stat()
    except OSError:
        return False
    if st.st_size != size:
        return False
    key = (str(path), st.st_size, st.st_mtime_ns)
    if key not in _verified:
        try:
            _verified[key] = sha256(path) == digest
        except OSError:
            return False
        if not _verified[key]:
            log.warning("stem model: %s does not match its checksum; not used", path)
    return _verified[key]


def locate() -> dict[str, Path] | None:
    """The model's files on this Mac (name -> path), all from one folder and all matching their
    checksums, or None."""
    for folder in _candidates():
        paths = {name: folder / name for name in FILES}
        if all(_good(p, n) for n, p in paths.items()):
            return paths
    return None


def is_present() -> bool:
    return locate() is not None


def ensure(on_progress: ProgressFn | None = None, opener: Opener | None = None) -> dict[str, Path]:
    """The model's files, downloading what is missing first (see the module doc). Raises
    ModelDownloadFailed, or whatever `on_progress` raises (a cancel)."""
    report = on_progress or (lambda f, m="": None)
    with _lock:
        found = locate()
        if found is not None:
            return found
        folder = own_dir()
        folder.mkdir(parents=True, exist_ok=True)
        done = 0
        for name, (size, _) in FILES.items():
            dest = folder / name
            if not _good(dest, name):
                _download(name, dest, done, report, opener or urllib.request.urlopen)
            done += size
        report(1.0, MESSAGE)
        found = locate()
        if found is None:  # every file was checked as it landed: only a vanished folder gets here
            raise ModelDownloadFailed("The song splitter was downloaded but then couldn't be found. Try again.")
        return found


def _download(name: str, dest: Path, before: int, report: ProgressFn, opener: Opener) -> None:
    size, digest = FILES[name]
    part = dest.with_name(dest.name + ".part")
    last: Exception | None = None
    for attempt in range(RETRIES):
        if attempt:
            time.sleep(min(2.0 ** attempt, 8.0))
        try:
            _fetch(BASE_URL + name, part, size, before, report, opener)
        except (urllib.error.URLError, OSError, ValueError) as exc:  # HTTPError is a URLError
            last = exc
            log.warning("stem model: %s, attempt %d of %d: %s", name, attempt + 1, RETRIES, exc)
            continue
        if sha256(part) != digest:
            part.unlink(missing_ok=True)  # a damaged copy is no use to resume from
            last = None
            log.warning("stem model: %s did not match its checksum, attempt %d of %d", name, attempt + 1, RETRIES)
            continue
        os.replace(part, dest)
        return
    if last is None:
        raise ModelDownloadFailed(
            f"The song splitter downloaded from {PAGE} didn't match the expected file, so it wasn't used. Try again later.")
    why = _plain(last)
    hint = "Free some space and try again." if why == "the disk is full" else "Check the internet connection and try again."
    raise ModelDownloadFailed(f"Couldn't download the song splitter ({SIZE_LABEL}) from {PAGE}: {why}. {hint}") from last


def _plain(exc: Exception) -> str:
    if isinstance(exc, urllib.error.HTTPError):
        return f"the server answered {exc.code}"
    reason = exc.reason if isinstance(exc, urllib.error.URLError) else exc
    if isinstance(reason, TimeoutError):
        return "the connection timed out"
    if isinstance(reason, OSError) and reason.errno == errno.ENOSPC:
        return "the disk is full"
    if isinstance(reason, (ConnectionError, OSError)) and not isinstance(reason, FileNotFoundError):
        return "huggingface.co couldn't be reached (is this Mac offline?)"
    return str(reason) or type(reason).__name__


def _fetch(url: str, part: Path, size: int, before: int, report: ProgressFn, opener: Opener) -> None:
    """Bring `part` up to `size` bytes from `url`, resuming from what it already holds."""
    have = part.stat().st_size if part.exists() else 0
    if have > size:
        part.unlink()
        have = 0
    if have == size:
        return
    headers = {"User-Agent": USER_AGENT}
    if have:
        headers["Range"] = f"bytes={have}-"
    resp = opener(urllib.request.Request(url, headers=headers), timeout=TIMEOUT_S)
    try:
        status = getattr(resp, "status", 200)
        if have and status != 206:  # the server sent the whole file: start again
            have = 0
        with open(part, "ab" if have else "wb") as out:
            report((before + have) / TOTAL_BYTES, MESSAGE)
            while True:
                block = resp.read(BLOCK)
                if not block:
                    break
                out.write(block)
                have += len(block)
                if have > size:
                    raise ValueError(f"{part.name[:-5]} is larger than expected")
                report((before + have) / TOTAL_BYTES, MESSAGE)
    finally:
        close = getattr(resp, "close", None)
        if close:
            close()
    if have < size:
        raise ValueError("the download stopped before the end")


def load(dev: str):
    """The htdemucs bag of models on `dev`, from the files `ensure` gives (no other download)."""
    import yaml
    from demucs.apply import BagOfModels
    from demucs.hf import load_safetensors_model

    paths = locate()
    if paths is None:
        raise models.ModelUnavailable("The song splitter isn't on this Mac.")
    bag = yaml.safe_load(paths[BAG].read_text())
    loaded = [load_safetensors_model(paths[f"{sig}.safetensors"]) for sig in bag["models"]]
    model = BagOfModels(loaded, bag.get("weights"), bag.get("segment"))
    model.to(dev)
    model.eval()
    return model
