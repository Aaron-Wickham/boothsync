"""Drop scores that learn from the user's answers, across every project on this Mac.

Each answer about a drop the analysis found is a label for that candidate: confirmed, promoted,
moved or added back where it was (a real drop) or removed, or dismissed as "not a drop" (not one).
A candidate is described by FEATURES -- what made the analysis score it (its kind, confidence,
timing, build length), how the low end and the arrangement change there, and the build into it
(boothsync.analysis.builds) -- read from the stored analysis, so the answers of every project count,
whatever the version of the analysis that found them.

A logistic regression (numpy, L2-regularised, fit by Newton steps on standardised features) learns
how likely a candidate with those features is a real drop. It is kept in
app_dir()/learning/drops.json and used only when at least MIN_DECISIONS answers stand behind it,
and then blended with the analysis' own score (structure.SCORE): the learned share grows with the
answers, up to MAX_SHARE (`blend`). It reorders the possible drops ("Maybe") and is what the
user sees as a drop's score. It never shows or hides a drop by itself: on #013 (26 answers), learnt
song by song (each song's drops scored by a model of the other songs' answers) it ranked the answers
a little better than the analysis' own scores (AUC 0.90 -> 0.92), but still put a dismissed drop
(31:23) above two real ones, so showing on a learned score would cost right answers.
Switched off with MusicSettings.learn_from_answers (on by default). It keeps itself up to date
(`AutoLearner`): a few seconds after an answer changes, and at engine start, it learns again in the
background when the answers changed.
"""
from __future__ import annotations

import json
import logging
import math
import os
import threading
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from pydantic import BaseModel, Field

from boothsync.analysis.builds import SetLevels, bar_index, build_at, intensity_at
from boothsync.analysis.structure import Drop

log = logging.getLogger(__name__)

MIN_DECISIONS = 20
MAX_SHARE = 0.5  # the learned score's share of the blend at most ...
HALF_SHARE_AT = 40  # ... and half of that with this many answers
L2 = 1.0
MATCH_BEATS = 2.0  # an answer names a candidate within this many beats (as boothsync.analysis.effective)
FEATURES = ("prior", "full", "high", "timed", "absence", "low_jump", "other_fall", "riser", "roll", "sweep", "gap",
            "post", "low_gain", "return")


class DropModel(BaseModel):
    version: int = 1
    names: list[str] = Field(default_factory=lambda: list(FEATURES))
    mean: list[float]
    std: list[float]
    w: list[float]
    b: float
    n: int  # answers behind it
    positives: int
    projects: int
    trained_at: datetime

    def predict(self, x: np.ndarray) -> np.ndarray:
        z = (np.atleast_2d(x) - np.array(self.mean)) / np.array(self.std)
        return 1.0 / (1.0 + np.exp(-(z @ np.array(self.w) + self.b)))


# ------------------------------------------------------------------ features and labels

def _period(stored) -> float:
    beats = stored.grid.beats
    return (beats[-1].t - beats[0].t) / (len(beats) - 1) if len(beats) > 1 else 0.5


def candidate_features(stored, d, levels: SetLevels | None = None) -> np.ndarray:
    """The FEATURES of a drop (a structure.Drop or an EffectiveDrop) in the stored analysis."""
    feats = stored.features
    if not feats:
        return np.zeros(len(FEATURES))
    i = bar_index(feats, d.t)
    n = len(feats)
    levels = levels or SetLevels(feats)
    low, other = levels.low, levels.other
    after, before = slice(i, min(n, i + 4)), slice(max(0, i - 4), i)
    run = max(1, int(d.absence_bars))
    absent = slice(max(0, i - run), i)
    b = build_at(feats, i, levels)
    it = intensity_at(feats, i, b, d.absence_bars, levels)
    prior = float(np.clip(getattr(d, "score", 0.5) or 0.5, 0.02, 0.98))
    x = {
        "prior": math.log(prior / (1 - prior)),
        "full": float(d.kind == "full"),
        "high": float(d.confidence == "high"),
        "timed": float(bool(d.timed)),
        "absence": math.log1p(min(run, 32)) / math.log(33),
        "low_jump": float(low[after].mean() - low[before].mean()) if i > 0 else 0.0,
        "other_fall": float(other[after].mean() - other[absent].mean()) if i > 0 else 0.0,
        "riser": b.riser, "roll": b.roll, "sweep": b.sweep, "gap": b.gap,
        "post": it.post or 0.0, "low_gain": it.low_gain or 0.0,
        "return": float(getattr(d, "shape", "return") == "return"),
    }
    return np.array([x[k] for k in FEATURES], dtype=float)


def labelled(stored, ov) -> list[tuple[Drop, int]]:
    """(candidate, 1 real / 0 not) for each drop the analysis found that the user answered about."""
    tol = MATCH_BEATS * _period(stored)
    bar = 4 * _period(stored)

    def near(ts, t, within):
        return any(abs(x - t) <= within + 1e-6 for x in ts)

    removed = [e.t for e in ov.drops_removed]
    dismissed = [e.t for e in ov.drops_dismissed]
    promoted = [e.t for e in ov.drops_promoted]
    confirmed = [e.t for e in ov.drops_confirmed]
    moved = [e.from_t for e in ov.drops_moved]
    added = [e.t for e in ov.drops_added]
    out = []
    for d in stored.drops:
        if near(removed, d.t, tol) or near(dismissed, d.t, tol):
            if near(promoted, d.t, tol):  # promoted after a dismissal: the later yes wins
                out.append((d, 1))
            else:
                out.append((d, 0))
        elif near(promoted, d.t, tol) or near(confirmed, d.t, tol) or near(moved, d.t, tol) or near(added, d.t, bar):
            out.append((d, 1))
    return out


def project_samples(folder: Path) -> tuple[np.ndarray, np.ndarray, list[float]] | None:
    """(X, y, times) of one project folder's answers, or None (no analysis, no answers, unreadable)."""
    from boothsync.analysis.store import load_analysis
    from boothsync.project.models import Project

    try:
        project = Project.model_validate(json.loads((Path(folder) / "project.json").read_text(encoding="utf-8")))
        stored = load_analysis(Path(folder))
    except (OSError, ValueError) as exc:
        log.info("learning: skipping %s: %s", folder, exc)
        return None
    if stored is None or not stored.features:
        return None
    pairs = labelled(stored, project.analysis_overrides)
    if not pairs:
        return None
    levels = SetLevels(stored.features)
    X = np.array([candidate_features(stored, d, levels) for d, _ in pairs])
    return X, np.array([y for _, y in pairs], dtype=float), [d.t for d, _ in pairs]


# ------------------------------------------------------------------ fitting

def fit(X: np.ndarray, y: np.ndarray, l2: float = L2, iters: int = 50) -> tuple[np.ndarray, np.ndarray, np.ndarray, float]:
    """(mean, std, w, b) of an L2 logistic regression on standardised X (the bias not penalised)."""
    X = np.asarray(X, float)
    y = np.asarray(y, float)
    mean = X.mean(0)
    std = X.std(0)
    std[std < 1e-6] = 1.0
    Z = np.hstack([(X - mean) / std, np.ones((len(X), 1))])
    k = Z.shape[1]
    w = np.zeros(k)
    reg = np.eye(k) * l2
    reg[-1, -1] = 0.0
    for _ in range(iters):
        p = 1.0 / (1.0 + np.exp(-np.clip(Z @ w, -30, 30)))
        g = Z.T @ (p - y) + reg @ w
        H = (Z * (p * (1 - p))[:, None]).T @ Z + reg + 1e-9 * np.eye(k)
        step = np.linalg.solve(H, g)
        w -= step
        if np.max(np.abs(step)) < 1e-7:
            break
    return mean, std, w[:-1], float(w[-1])


def train(folders: list[Path]) -> DropModel | None:
    """A model from the answers in these project folders; None with fewer than MIN_DECISIONS or one
    class only."""
    return train_samples([s for s in (project_samples(Path(f)) for f in folders) if s is not None])


def train_samples(samples: list[tuple[np.ndarray, np.ndarray, list[float]]]) -> DropModel | None:
    """A model from per-project (X, y, times) (`project_samples`); None as `train`."""
    samples = [s for s in samples if len(s[1])]
    if not samples:
        return None
    X, y = np.vstack([s[0] for s in samples]), np.concatenate([s[1] for s in samples])
    if len(y) < MIN_DECISIONS or y.min() == y.max():
        return None
    mean, std, w, b = fit(X, y)
    return DropModel(mean=mean.tolist(), std=std.tolist(), w=w.tolist(), b=b, n=int(len(y)),
                     positives=int(y.sum()), projects=len(samples), trained_at=datetime.now(timezone.utc))


def share(n: int) -> float:
    """The learned score's share of the blend with `n` answers (0 under MIN_DECISIONS)."""
    return 0.0 if n < MIN_DECISIONS else MAX_SHARE * n / (n + HALF_SHARE_AT)


def blend(prior: float, learned: float, n: int) -> float:
    s = share(n)
    return float((1 - s) * prior + s * learned)


# ------------------------------------------------------------------ the kept model

def model_path() -> Path:
    from boothsync.paths import app_dir

    return app_dir() / "learning" / "drops.json"


_cache: dict = {}
_cache_lock = threading.Lock()


def load_model() -> DropModel | None:
    path = model_path()
    try:
        st = path.stat()
    except OSError:
        return None
    key = (str(path), st.st_mtime_ns, st.st_size)
    with _cache_lock:
        if _cache.get("key") == key:
            return _cache["model"]
    try:
        m = DropModel.model_validate_json(path.read_text(encoding="utf-8"))
        if m.names != list(FEATURES):  # made by another version: ignored until trained again
            m = None
    except (OSError, ValueError) as exc:
        log.warning("ignoring unreadable %s: %s", path, exc)
        m = None
    with _cache_lock:
        _cache.update(key=key, model=m)
    return m


def save_model(m: DropModel, path: Path | None = None) -> Path:
    path = path or model_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".drops.{os.getpid()}.tmp")
    tmp.write_text(m.model_dump_json(indent=2), encoding="utf-8")
    tmp.replace(path)
    return path


def forget_model(path: Path | None = None) -> None:
    (path or model_path()).unlink(missing_ok=True)


def active_model() -> DropModel | None:
    """The kept model when learning is on and it stands on enough answers, else None."""
    from boothsync.music_settings import load_settings

    if not load_settings().learn_from_answers:
        return None
    m = load_model()
    return m if m is not None and m.n >= MIN_DECISIONS else None


def model_stamp() -> tuple:
    """What the learned drop scores depend on outside a project: the learning switch and the kept model
    file's (mtime, size). A cache of drop scores keyed by it refreshes when either changes."""
    from boothsync.music_settings import load_settings

    try:
        st = model_path().stat()
        file = (st.st_mtime_ns, st.st_size)
    except OSError:
        file = None
    return load_settings().learn_from_answers, file


# ------------------------------------------------------------------ the answers, counted and kept up to date

def _folders(store) -> list[Path]:
    folders = []
    for pid in store.names():
        try:
            folders.append(Path(store.project_dir(pid)))
        except KeyError:
            continue
    return folders


def _file_key(path: Path):
    try:
        st = path.stat()
    except OSError:
        return None
    return st.st_mtime_ns, st.st_size


def _folder_key(folder: Path) -> tuple:
    from boothsync.analysis.store import analysis_path

    return _file_key(folder / "project.json"), _file_key(analysis_path(folder))


_samples_cache: dict[str, tuple[tuple, tuple | None]] = {}  # folder -> (its files' key, project_samples)


def cached_samples(folder: Path):
    """`project_samples(folder)`, read again only when its project.json or stored analysis changed."""
    key = _folder_key(folder)
    with _cache_lock:
        hit = _samples_cache.get(str(folder))
    if hit is not None and hit[0] == key:
        return hit[1]
    s = project_samples(folder)
    with _cache_lock:
        _samples_cache[str(folder)] = (key, s)
    return s


def forgotten_path(path: Path | None = None) -> Path:
    return (path or model_path()).with_name("forgotten.json")


def _pair(t: float, y: float) -> tuple[float, int]:
    return round(float(t), 3), int(y)


def _load_forgotten(path: Path | None = None) -> dict[str, set]:
    try:
        raw = json.loads(forgotten_path(path).read_text(encoding="utf-8"))
        return {k: {_pair(t, y) for t, y in v} for k, v in raw.items()}
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, TypeError) as exc:
        log.warning("ignoring unreadable %s: %s", forgotten_path(path), exc)
        return {}


def collect(store, path: Path | None = None) -> list[tuple[np.ndarray, np.ndarray, list[float]]]:
    """Every registered project's (X, y, times) of the answers not forgotten (`forget`)."""
    forgotten = _load_forgotten(path)
    out = []
    for f in _folders(store):
        s = cached_samples(f)
        if s is None:
            continue
        gone = forgotten.get(str(f), set())
        keep = [i for i, (t, y) in enumerate(zip(s[2], s[1])) if _pair(t, y) not in gone]
        if keep:
            out.append((s[0][keep], s[1][keep], [s[2][i] for i in keep]))
    return out


def summary(store, path: Path | None = None) -> dict:
    """How many answers there are now (not forgotten), how many say "a real drop", in how many projects."""
    samples = collect(store, path)
    return {"answers": int(sum(len(s[1]) for s in samples)),
            "positives": int(sum(s[1].sum() for s in samples)), "projects": len(samples)}


def answers_stamp(store, path: Path | None = None) -> tuple:
    """What the answers depend on: every registered project's files and the forgotten list."""
    return (tuple((str(f), _folder_key(f)) for f in _folders(store)), _file_key(forgotten_path(path)))


def retrain(store, path: Path | None = None) -> DropModel | None:
    """Train on every registered project (boothsync.project.store.ProjectStore) and keep the model
    (a model too thin to use is removed: the defaults stand)."""
    m = train_samples(collect(store, path))
    if m is None:
        forget_model(path)
    else:
        save_model(m, path)
    return m


def forget(store, path: Path | None = None) -> None:
    """Forget what was learned: the model goes and the answers given so far stop counting (each project
    keeps them); answers given after this are learned from again."""
    forget_model(path)
    forgotten = _load_forgotten(path)
    for f in _folders(store):
        s = cached_samples(f)
        if s is not None:
            forgotten.setdefault(str(f), set()).update(_pair(t, y) for t, y in zip(s[2], s[1]))
    fp = forgotten_path(path)
    fp.parent.mkdir(parents=True, exist_ok=True)
    tmp = fp.with_name(f".forgotten.{os.getpid()}.tmp")
    tmp.write_text(json.dumps({k: sorted(v) for k, v in forgotten.items()}), encoding="utf-8")
    tmp.replace(fp)


AUTO_DELAY_S = 3.0  # quiet time after an answer before learning again ...
AUTO_MAX_WAIT_S = 30.0  # ... but never put off longer than this by answers that keep coming


class AutoLearner:
    """Keeps the model up to date with the answers, in the background: `schedule` (after an answer
    changed, and at engine start) learns again once things are quiet for `delay` s, only when learning
    is on and the answers changed since it last learned. Never blocks the caller. The model file and the
    settings are the ones of the app directory when it was made (BOOTHSYNC_HOME then), so a learner
    outliving its test never writes anywhere else."""

    def __init__(self, store, delay: float | None = None):
        from boothsync.music_settings import settings_path

        self.store = store
        self.delay = AUTO_DELAY_S if delay is None else delay
        self.path = model_path()
        self.settings = settings_path()
        self._lock = threading.Lock()
        self._timer: threading.Timer | None = None
        self._since: float | None = None  # when the pending timer was first asked for
        self._running = False
        self._again = False
        self._stopped = False
        self._trained: tuple | None = None  # answers_stamp it last learned from
        self._idle = threading.Event()
        self._idle.set()

    def _start_timer(self, delay: float) -> None:  # under _lock
        import time

        if self._timer is not None:
            self._timer.cancel()
        if self._since is None:
            self._since = time.monotonic()
        t = threading.Timer(max(0.0, delay), self._fire)
        t.daemon = True
        self._timer = t
        self._idle.clear()
        t.start()

    def schedule(self, delay: float | None = None) -> None:
        """Learn again after `delay` s of quiet (default self.delay)."""
        import time

        with self._lock:
            if self._stopped:
                return
            if self._running:
                self._again = True
                self._idle.clear()
                return
            if self._timer is not None and self._since is not None and time.monotonic() - self._since >= AUTO_MAX_WAIT_S:
                return  # waited long enough: let the pending one fire
            self._start_timer(self.delay if delay is None else delay)

    def stale(self) -> bool:
        """The answers changed since it last learned (or it never did)."""
        try:
            return answers_stamp(self.store, self.path) != self._trained
        except Exception:  # an unreadable registry: nothing to learn from now
            return False

    def nudge(self) -> None:
        """`schedule` when the answers changed and nothing is pending (a read: never puts it off)."""
        with self._lock:
            pending = self._timer is not None or self._running
        if not pending and self.stale():
            self.schedule()

    def _fire(self) -> None:
        with self._lock:
            self._timer = None
            self._since = None
            if self._stopped:
                self._idle.set()
                return
            self._running = True
        try:
            self.run_once()
        except Exception:
            log.exception("learning from the answers failed")
        finally:
            with self._lock:
                self._running = False
                if self._again and not self._stopped:
                    self._again = False
                    self._start_timer(self.delay)
                else:
                    self._again = False
                    if self._timer is None:
                        self._idle.set()

    def run_once(self) -> DropModel | None:
        from boothsync.music_settings import load_settings

        if not load_settings(self.settings).learn_from_answers:
            return None
        stamp = answers_stamp(self.store, self.path)
        if stamp == self._trained:
            return None
        m = retrain(self.store, self.path)
        self._trained = stamp
        log.info("learned from %d drop answers", m.n if m else 0)
        return m

    def wait(self, timeout: float | None = None) -> bool:
        """Until nothing is pending or running (tests)."""
        return self._idle.wait(timeout)

    def busy(self) -> bool:
        return not self._idle.is_set()

    def stop(self, timeout: float = 10.0) -> None:
        with self._lock:
            self._stopped = True
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            running = self._running
            if not running:
                self._idle.set()
        if running:
            self._idle.wait(timeout)
