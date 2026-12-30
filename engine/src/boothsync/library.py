"""The user's music library, indexed on this Mac, and which of its tracks play in a set.

Index (`index_folder`): every audio file under the folder the user picked (subfolders included) is
described once -- the harmony and timbre boothsync.trackfiles compares tracks by, once a second
(STEP_S) -- and kept in app_dir()/library/: one small .npz a file (float16, about 25 kilobytes),
named by the file's path, size and date, and a manifest (index.json) of path -> (key, name, length,
or why it couldn't be read). A file already described, unchanged, is not
read again, so a second pass over thousands of files takes seconds; a cancelled pass keeps what it
did (the manifest is written every SAVE_EVERY files). Files are only read.

Find (`find_in_set`): each indexed track is slid along the set (described the same way), at each
DJ speed in STRETCH, and the best WINDOW_STEPS run along one diagonal is its score; one that is
clearly the track (COARSE_MIN, and COARSE_MARGIN over its best fit elsewhere in the set) is a
candidate. About a tenth of a second a track: a few minutes for a library of thousands. Candidates are handed to the track-file matcher
(boothsync.trackfiles.match_files, through the existing find-tracks job), which places them beat by
beat and finds their drops and vocals, exactly as files the user picked by hand.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import threading
import time
from pathlib import Path

import numpy as np

from boothsync import trackfiles
from boothsync.paths import app_dir
from boothsync.tracklist import clean_name

log = logging.getLogger(__name__)

STEP_S = 1.0  # a file and the set are described once a second
MAX_SECONDS = 9 * 60  # a file is described over its first this-many seconds (a long one's start is enough)
SAVE_EVERY = 25
RETRY_AFTER_S = 24 * 3600
WINDOW_STEPS = 28  # a track is compared over 28-second stretches (16 bars at 140 BPM) ...
DETREND_STEPS = 8  # ... of how its sound moves (each step less its 8-second mean: boothsync.trackfiles.detrend)
STRETCH = np.arange(0.92, 1.0801, 0.02)  # track seconds a set second: the DJ's pitch, -8 % .. +8 %
# a track plays in the set when its best stretch is this alike and this much more than anywhere else. On
# #013 against 40 tracks of the same genre that weren't played: the 15 played scored 0.57-0.95 (margin
# 0.31-0.66), the others at most 0.39 (margin 0.09)
COARSE_MIN = 0.5
COARSE_MARGIN = 0.2
MAX_CANDIDATES = 60
_lock = threading.Lock()


def library_dir() -> Path:
    return app_dir() / "library"


def _manifest_path() -> Path:
    return library_dir() / "index.json"


def _key(path: Path, st: os.stat_result) -> str:
    return hashlib.sha1(f"{path}|{st.st_size}|{st.st_mtime_ns}".encode()).hexdigest()[:20]


def load_manifest() -> dict[str, dict]:
    try:
        raw = json.loads(_manifest_path().read_text(encoding="utf-8"))
        files = raw.get("files") if isinstance(raw, dict) else None
        return {p: e for p, e in files.items() if isinstance(e, dict)} if isinstance(files, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_manifest(files: dict[str, dict], folder: str | None) -> None:
    d = library_dir()
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / f".index.{os.getpid()}.tmp"
    tmp.write_text(json.dumps({"version": 1, "folder": folder, "files": files}), encoding="utf-8")
    tmp.replace(_manifest_path())


def walk(folder: Path) -> list[Path]:
    """The audio files under `folder` (subfolders too, hidden ones and videos left out), by path."""
    out = []
    for root, dirs, files in os.walk(folder):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        for f in files:
            if not f.startswith(".") and Path(f).suffix.lower() in trackfiles.FOLDER_EXT:
                out.append(Path(root) / f)
    return sorted(out)


def describe(path: Path) -> dict:
    """A file's index entry: its harmony and timbre every STEP_S seconds (trackfiles' features on a
    fixed time grid, not its beats: a track's own tempo can't be read reliably without knowing the
    set's -- a shuffle reads as two thirds of it -- and the set's speed is searched when matching)."""
    y = trackfiles.decode(path)
    y = y[: int(MAX_SECONDS * trackfiles.SR)]
    if len(y) < trackfiles.SR * 20:
        raise ValueError(f"{path.name} is too short to find.")
    grid = np.arange(0, len(y) / trackfiles.SR - STEP_S, STEP_S)
    feats = trackfiles._features(y, grid)
    artist, title = trackfiles.read_tags(path)
    return {"feats": feats.astype(np.float16), "artist": artist, "title": title,
            "duration_s": round(len(y) / trackfiles.SR, 2)}


def _can_be_read(path: Path) -> bool:
    """Whether the file's bytes come off its disk: when they don't, it is the disk that failed, not the file."""
    try:
        with open(path, "rb") as f:
            while f.read(1 << 20):
                pass
        return True
    except OSError:
        return False


def _try_again(entry: dict) -> bool:
    """A file that failed is read again a day later, or right away when its disk was what failed."""
    tried = entry.get("tried")
    return not isinstance(tried, (int, float)) or not 0 <= time.time() - tried < RETRY_AFTER_S


def index_folder(folder: Path, progress=None, describe_fn=None) -> dict:
    """Bring the index up to date with `folder` (module docstring). Returns counts: files, new (read
    now), kept (already described), failed. `progress(f, message)` may raise to cancel: what was read
    up to then is kept."""
    folder = Path(folder).expanduser()
    if not folder.is_dir():
        raise ValueError("That music folder isn't there. Pick it again.")
    describe_fn = describe_fn or describe
    say = progress or (lambda f, m: None)
    say(0.0, "Looking through the music folder")
    paths = walk(folder)
    with _lock:
        files = load_manifest()
    d = library_dir()
    d.mkdir(parents=True, exist_ok=True)
    new = kept = failed = 0
    todo = []
    for p in paths:
        try:
            st = p.stat()
        except OSError:
            continue
        k = _key(p, st)
        e = files.get(str(p))
        if e is not None and e.get("key") == k and (not _try_again(e) if e.get("error") else (d / f"{k}.npz").is_file()):
            kept += 1
            continue
        todo.append((p, k))
    try:
        for n, (p, k) in enumerate(todo):
            say(n / max(1, len(todo)), f"Reading {p.name} ({n + 1} of {len(todo)})")
            try:
                info = describe_fn(p)
                tmp = d / f".{k}.tmp.npz"
                np.savez(tmp, feats=info["feats"])
                tmp.replace(d / f"{k}.npz")
                files[str(p)] = {"key": k, "artist": info.get("artist"), "title": info.get("title") or p.stem,
                                 "duration_s": info.get("duration_s")}
                new += 1
            except Exception as exc:  # noqa: BLE001 - one unreadable file doesn't stop the index
                if type(exc).__name__ == "JobCancelled":
                    raise
                files[str(p)] = {"key": k, "error": str(exc)[:200] or type(exc).__name__,
                                 "tried": time.time() if _can_be_read(p) else 0}
                failed += 1
            if (n + 1) % SAVE_EVERY == 0:
                with _lock:
                    _save_manifest(files, str(folder))
    finally:
        # files that are gone from the folder leave the index
        present = {str(p) for p in paths}
        root = str(folder)
        for path in [x for x in files if x.startswith(root + os.sep) and x not in present]:
            e = files.pop(path)
            (d / f"{e.get('key')}.npz").unlink(missing_ok=True)
        with _lock:
            _save_manifest(files, str(folder))
    say(1.0, "Music folder read")
    return {"files": len(paths), "new": new, "kept": kept, "failed": failed}


def status(folder: str | None) -> dict:
    files = load_manifest()
    if folder:
        root = str(Path(folder).expanduser())
        files = {p: e for p, e in files.items() if p.startswith(root + os.sep)}
    return {"folder": folder, "indexed": sum(1 for e in files.values() if not e.get("error")),
            "failed": sum(1 for e in files.values() if e.get("error"))}


# ------------------------------------------------------------------ finding library tracks in a set

def _diag_best(sim: np.ndarray, w: int) -> tuple[float, int, np.ndarray]:
    """(best w-long mean along any diagonal, its offset (set row - track row), the best per offset)."""
    n, m = sim.shape
    if m < w or n < w:
        return -1.0, 0, np.zeros(0)
    offs = np.arange(-(m - w), n - w + 1)
    j = np.arange(m)
    rows = offs[:, None] + j[None, :]
    ok = (rows >= 0) & (rows < n)
    v = np.where(ok, sim[np.clip(rows, 0, n - 1), j[None, :]], 0.0)
    zero = np.zeros((len(offs), 1))
    c = np.cumsum(np.concatenate([zero, v], axis=1), axis=1)
    win = (c[:, w:] - c[:, :-w]) / w
    cnt = np.cumsum(np.concatenate([zero, ok.astype(float)], axis=1), axis=1)
    win = np.where((cnt[:, w:] - cnt[:, :-w]) >= w, win, -1.0)
    per = win.max(axis=1)
    k = int(np.argmax(per))
    return float(per[k]), int(offs[k]), per


def _stretched(sim0: np.ndarray, k: float) -> np.ndarray:
    """The similarity with the track played at 1/k of its own speed: its columns resampled."""
    m = sim0.shape[1]
    idx = np.round(np.arange(0, m / k) * k).astype(int)
    return sim0[:, idx[idx < m]]


def coarse_score(set_feats: np.ndarray, feats: np.ndarray) -> tuple[float, float, int, float]:
    """(score, best elsewhere, set step where the track's start falls, speed) of a track's per-step
    features against the set's (both detrended, `set_grid`), over every speed in STRETCH."""
    tr = trackfiles.detrend(np.asarray(feats, np.float32), DETREND_STEPS)
    if len(tr) < WINDOW_STEPS:
        return -1.0, -1.0, 0, 1.0
    sim0 = set_feats @ tr.T
    best = (-1.0, -1.0, 0, 1.0)
    for k in STRETCH:
        sim = _stretched(sim0, float(k))
        score, off, per_off = _diag_best(sim, WINDOW_STEPS)
        if score > best[0]:
            offs = np.arange(-(sim.shape[1] - WINDOW_STEPS), sim.shape[0] - WINDOW_STEPS + 1)
            far = np.abs(offs - off) > max(WINDOW_STEPS, sim.shape[1])
            best = (score, float(per_off[far].max()) if far.any() else -1.0, off, float(k))
    return best


_SET_CACHE: dict = {}


def set_grid(master: Path) -> np.ndarray:
    """The set's per-step features, detrended (kept for this master file)."""
    master = Path(master).resolve()
    st = master.stat()
    key = (str(master), st.st_mtime_ns, st.st_size)
    got = _SET_CACHE.get(key)
    if got is None:
        _SET_CACHE.clear()
        y = trackfiles.decode(master)
        grid = np.arange(0, max(0.0, len(y) / trackfiles.SR - STEP_S), STEP_S)
        got = _SET_CACHE[key] = trackfiles.detrend(trackfiles._features(y, grid), DETREND_STEPS).astype(np.float32)
    return got  # not read back: another set may have taken its place


def find_in_set(master: Path, folder: str | None = None, progress=None, set_feats: np.ndarray | None = None) -> list[dict]:
    """The indexed tracks (under `folder`, or all) that play in the set: {path, artist, title, score,
    margin, at (set s where the track's start falls), speed}, the clearest first, at most MAX_CANDIDATES."""
    files = load_manifest()
    if folder:
        root = str(Path(folder).expanduser())
        files = {p: e for p, e in files.items() if p.startswith(root + os.sep)}
    say = progress or (lambda f, m: None)
    say(0.0, "Listening to the set")
    sf = set_feats if set_feats is not None else set_grid(master)
    out = []
    items = [(p, e) for p, e in files.items() if not e.get("error")]
    for n, (p, e) in enumerate(items):
        if n % 25 == 0:
            say(n / max(1, len(items)), f"Listening for your tracks ({n} of {len(items)})")
        try:
            with np.load(library_dir() / f"{e['key']}.npz") as z:
                feats = z["feats"].astype(np.float32)
        except (OSError, ValueError, KeyError):
            continue
        score, other, off, k = coarse_score(sf, feats)
        if score >= COARSE_MIN and score - other >= COARSE_MARGIN and Path(p).is_file():
            # (an index made before names were cleaned holds them as the upload had them)
            artist, title = clean_name(e.get("artist"), e.get("title") or Path(p).stem)
            out.append({"path": p, "artist": artist, "title": title, "score": round(score, 3),
                        "margin": round(score - other, 3), "at": round(off * STEP_S, 1), "speed": round(1 / k, 3)})
    out.sort(key=lambda r: -r["margin"])
    say(1.0, "Listened")
    return out[:MAX_CANDIDATES]
