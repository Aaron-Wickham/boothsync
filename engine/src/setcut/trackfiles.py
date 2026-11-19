"""Finding the set's own track files in the master, by their sound (harmony and timbre).

The user points MultiCut at the files of the tracks they played. Each file and the master are
described beat by beat: CHROMA chroma bins (the harmony, scaled to unit length so loudness and EQ
don't count) and the MFCCs 1..MFCC (the timbre, without the level coefficient), each scaled to
the source's own mean and spread. Beats make the comparison tempo-proof: the master's beats come
from its beat grid, a file's from librosa's beat tracker (a file tracked at half or double the
set's tempo is resampled to it). A track that plays in the set lies on one diagonal of the
beat-by-beat similarity (set beat = file beat + offset); the offset whose diagonal holds the longest
strongly alike run (at least MIN_RUN beats) is where it plays, from the first to the last beat of
that run. It counts when its run is clearly more alike than the best other offset (MIN_SCORE,
MIN_MARGIN), so a track that wasn't played, or was played too briefly, is not placed.

Everything runs on this Mac; a file is only read.
"""
from __future__ import annotations

import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np

SR = 11025
HOP = 512
CHROMA = 12
MFCC = 13
MIN_SCORE = 0.6  # a track is placed when its best 16 bars are this alike (unrelated music: ~0.2) ...
MIN_MARGIN = 0.15  # ... and this much more than anywhere else (more than AWAY beats from it)
AWAY = 64
AUDIO_EXT = {".mp3", ".wav", ".aif", ".aiff", ".flac", ".m4a", ".aac", ".ogg", ".alac", ".mp4"}


@dataclass
class Profile:
    beats: np.ndarray  # beat times (s)
    feats: np.ndarray  # beats x (CHROMA + MFCC - 1), normalised (see module docstring)
    bpm: float


def audio_files(paths: list[str]) -> list[Path]:
    """The audio files among `paths`, a folder's own files included (not its subfolders), by name."""
    out = []
    for p in map(Path, paths):
        if p.is_dir():
            out += sorted(q for q in p.iterdir() if q.suffix.lower() in AUDIO_EXT and not q.name.startswith("."))
        elif p.suffix.lower() in AUDIO_EXT:
            out.append(p)
    return out


def read_tags(path: Path) -> tuple[str | None, str]:
    """(artist, title) from the file's tags, else from its name ("Artist - Title.mp3")."""
    artist = title = None
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format_tags=artist,title", "-of",
                              "default=noprint_wrappers=1", str(path)], capture_output=True, text=True, timeout=20).stdout
        for line in out.splitlines():
            k, _, v = line.partition("=")
            k = k.lower().removeprefix("tag:")
            if k == "artist" and v.strip():
                artist = v.strip()
            elif k == "title" and v.strip():
                title = v.strip()
    except (OSError, subprocess.SubprocessError):
        pass
    if not title:
        stem = re.sub(r"^\d{1,3}[\s._-]+", "", path.stem)
        a, sep, t = stem.partition(" - ")
        artist, title = (a.strip(), t.strip()) if sep else (artist, stem.strip())
    return artist, title


def _features(y: np.ndarray, beats: np.ndarray) -> np.ndarray:
    import librosa

    chroma = librosa.feature.chroma_stft(y=y, sr=SR, hop_length=HOP, n_fft=4096, n_chroma=CHROMA)
    mfcc = librosa.feature.mfcc(y=y, sr=SR, hop_length=HOP, n_mfcc=MFCC)[1:]
    m = min(chroma.shape[1], mfcc.shape[1])
    frames = np.clip((beats * SR / HOP).astype(int), 0, m)
    edges = np.append(frames, m)
    c = np.zeros((len(beats), chroma.shape[0]))
    f = np.zeros((len(beats), mfcc.shape[0]))
    cs = np.concatenate([np.zeros((chroma.shape[0], 1)), np.cumsum(chroma[:, :m], axis=1)], axis=1)
    fs = np.concatenate([np.zeros((mfcc.shape[0], 1)), np.cumsum(mfcc[:, :m], axis=1)], axis=1)
    for i in range(len(beats)):
        a, b = edges[i], max(edges[i + 1], edges[i] + 1)
        b = min(b, m)
        if b > a:
            c[i] = (cs[:, b] - cs[:, a]) / (b - a)
            f[i] = (fs[:, b] - fs[:, a]) / (b - a)
    c = c / (np.linalg.norm(c, axis=1, keepdims=True) + 1e-9)
    c = c - c.mean(0)
    f = (f - f.mean(0)) / (f.std(0) + 1e-9)
    x = np.hstack([c * 2.0, f * 0.5])
    return x / (np.linalg.norm(x, axis=1, keepdims=True) + 1e-9)


def decode(path: Path) -> np.ndarray:
    proc = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(path), "-vn", "-ac", "1",
                           "-ar", str(SR), "-f", "f32le", "-"], capture_output=True)
    if proc.returncode != 0 or not proc.stdout:
        raise ValueError(f"MultiCut can't read {path.name}.")
    raw = proc.stdout[: len(proc.stdout) - len(proc.stdout) % 4]
    return np.frombuffer(raw, dtype="<f4").copy()


def set_profile(y: np.ndarray, beat_times: np.ndarray) -> Profile:
    beats = np.asarray(beat_times, float)
    bpm = 60.0 / float(np.median(np.diff(beats))) if len(beats) > 1 else 120.0
    return Profile(beats, _features(y, beats), bpm)


TEMPO_RANGE = (0.9, 1.1)  # a track is looked for within this much of the set's tempo


def steady_beats(y: np.ndarray, set_bpm: float) -> tuple[np.ndarray, float]:
    """Evenly spaced beats for a track with a steady tempo (dance music): the period is the
    onset-strength autocorrelation peak within TEMPO_RANGE of the set's tempo (a DJ plays a track
    near it), refined to a fraction of a frame; the phase is where the onsets fold strongest."""
    import librosa

    oenv = librosa.onset.onset_strength(y=y, sr=SR, hop_length=HOP)
    fps = SR / HOP
    lo, hi = int(fps * 60 / (set_bpm * TEMPO_RANGE[1])), int(np.ceil(fps * 60 / (set_bpm * TEMPO_RANGE[0])))
    ac = librosa.autocorrelate(oenv - oenv.mean(), max_size=hi + 2)
    k = lo + int(np.argmax(ac[lo:hi + 1]))
    if 0 < k < len(ac) - 1:  # parabolic peak
        a, b, c = ac[k - 1], ac[k], ac[k + 1]
        d = 0.5 * (a - c) / (a - 2 * b + c) if (a - 2 * b + c) != 0 else 0.0
        period = (k + float(np.clip(d, -0.5, 0.5))) / fps
    else:
        period = k / fps
    steps = np.arange(0, len(oenv) / fps, period)
    phases = np.linspace(0, period, 32, endpoint=False)
    fold = [oenv[np.clip(((steps + ph) * fps).astype(int), 0, len(oenv) - 1)].sum() for ph in phases]
    beats = steps + phases[int(np.argmax(fold))]
    return beats[beats < len(y) / SR], 60.0 / period


def track_profile(path: Path, set_bpm: float) -> Profile:
    y = decode(path)
    if len(y) < SR * 20:
        raise ValueError(f"{path.name} is too short to find.")
    beats, bpm = steady_beats(y, set_bpm)
    return Profile(beats, _features(y, beats), bpm)


WINDOW = 64  # beats: a track is compared with the set over 16-bar stretches
HOLD = 32  # beats: where it plays, from the first to the last 8-bar stretch at least HOLD_SCORE alike
HOLD_SCORE = 0.5
DETREND = 16  # beats: each feature less its local mean, so what is compared is how the music moves


def detrend(x: np.ndarray, w: int = DETREND) -> np.ndarray:
    """Each beat's features less their mean over the `w` beats around it, unit length: two tracks in
    the same key with the same drums stop looking alike; the same track keeps its moves."""
    k = np.ones(w) / w
    m = np.array([np.convolve(x[:, j], k, mode="same") for j in range(x.shape[1])]).T
    d = x - m
    return d / (np.linalg.norm(d, axis=1, keepdims=True) + 1e-9)


def _windowed(v: np.ndarray, w: int) -> np.ndarray:
    return np.convolve(v, np.ones(w) / w, mode="valid") if len(v) >= w else np.zeros(0)


def match(s: Profile, t: Profile) -> tuple[float, float, float, float] | None:
    """(set start s, set end s, score, best score at another offset) where the track plays, or None.
    Both profiles' features are detrended here. The score is the best WINDOW-beat mean similarity
    along one diagonal (set beat = track beat + offset); where it plays runs from the first to the
    last HOLD-beat stretch on that diagonal at least HOLD_SCORE alike, around that window."""
    a, b = detrend(s.feats), detrend(t.feats)
    sim = a @ b.T  # set beats x track beats
    n, m = sim.shape
    w = min(WINDOW, m)
    per_off = []  # (score, offset, window start in track beats)
    for off in range(-m + w, n - w + 1):
        j0, j1 = max(0, -off), min(m, n - off)
        if j1 - j0 < w:
            continue
        j = np.arange(j0, j1)
        c = _windowed(sim[j + off, j], w)
        k = int(np.argmax(c))
        per_off.append((float(c[k]), off, j0 + k))
    if not per_off:
        return None
    best = max(per_off)
    score, off, k = best
    # how far it plays: along the best diagonal, the HOLD-beat stretches that stay alike
    j0, j1 = max(0, -off), min(m, n - off)
    j = np.arange(j0, j1)
    h = _windowed(sim[j + off, j], min(HOLD, len(j)))
    centre = k - j0
    lo = hi = min(centre, len(h) - 1)
    while lo > 0 and h[lo - 1] >= HOLD_SCORE:
        lo -= 1
    while hi + 1 < len(h) and h[hi + 1] >= HOLD_SCORE:
        hi += 1
    first, last = j0 + lo + off, min(n - 1, j0 + hi + min(HOLD, len(j)) - 1 + off)
    # the best fit elsewhere in the set: further than the track's own length from where it plays (a
    # track that repeats its drop, or plays on past the span found, fits there too: not "elsewhere")
    other = max((p[0] for p in per_off if not (first - m <= p[1] + p[2] <= last + m)), default=0.0)
    return float(s.beats[max(0, first)]), float(s.beats[last]), score, other


# ------------------------------------------------------------------ pairing files with the tracklist

_DROP_WORDS = {"original", "mix", "extended", "radio", "edit", "feat", "ft", "featuring", "the", "and", "x", "vs", "mp3", "wav"}


def _tokens(*parts: str | None) -> set[str]:
    text = " ".join(p for p in parts if p).lower().replace("&", " ")
    return {w for w in re.findall(r"[a-z0-9]+", text) if w not in _DROP_WORDS}


def pair_files(tracks: list, files: list[tuple[str | None, str, str]]) -> dict[int, int]:
    """{file index: track index} by their names: (artist, title, file name) of each file against
    each track's artist and title, the most alike pairs first (a share of the track's words the
    file has, at least PAIR_MIN). Two tracks with one title ("Alive" and "Alive (… Remix)") part
    on their other words."""
    scores = []
    for fi, (fa, ft, fname) in enumerate(files):
        ftok = _tokens(fa, ft, fname)
        for ti, t in enumerate(tracks):
            ttok = _tokens(t.artist, t.title)
            if not ttok:
                continue
            share = len(ttok & ftok) / len(ttok)
            extra = len(_tokens(ft) - ttok) / max(1, len(_tokens(ft)))  # words of the file's title the track lacks
            scores.append((share - 0.3 * extra, fi, ti))
    out: dict[int, int] = {}
    used: set[int] = set()
    for sc, fi, ti in sorted(scores, reverse=True):
        if sc >= PAIR_MIN and fi not in out and ti not in used:
            out[fi] = ti
            used.add(ti)
    return out


PAIR_MIN = 0.5


def match_files(tl, paths: list[str], master: Path, beat_times: np.ndarray, progress=None):
    """A Tracklist with the user's files placed in the set (setcut.project.models.Tracklist). A file
    pairs with the list's track of its name (pair_files); a file that pairs with none is added as a
    track of its own. With no list yet, the tracks are the files, in the order they play. Raises
    ValueError with what to do when no audio file is given."""
    from setcut.project.models import Track, Tracklist

    master_real = Path(master).resolve()
    files = [f for f in audio_files(paths) if f.resolve() != master_real]  # the set itself is not a track
    if not files:
        raise ValueError("No audio files there. Pick the tracks you played (MP3, WAV, AIFF, FLAC or M4A).")
    say = progress or (lambda f, msg: None)
    say(0.02, "Reading the set")
    sp = set_profile(decode(master), beat_times)
    meta = [(*read_tags(f), f.stem) for f in files]
    tracks = [t.model_copy() for t in (tl.tracks if tl is not None else [])]
    pairs = pair_files(tracks, meta)
    # a "Track n" SoundCloud didn't name is filled by a file that pairs with no named track
    holes = [i for i in range(len(tracks)) if tl is not None and tl.placeholder(i) and i not in pairs.values()]
    for fi, f in enumerate(files):
        if fi in pairs:
            continue
        if holes:
            i = holes.pop(0)
            tracks[i] = tracks[i].model_copy(update={"artist": meta[fi][0], "title": meta[fi][1]})
            pairs[fi] = i
        else:  # a file of a track the list doesn't have: its own track
            tracks.append(Track(artist=meta[fi][0], title=meta[fi][1]))
            pairs[fi] = len(tracks) - 1
    for k, (fi, ti) in enumerate(sorted(pairs.items())):
        f = files[fi]
        say(0.1 + 0.85 * k / len(pairs), f"Finding {meta[fi][1]}")
        t = tracks[ti]
        t.file = str(f)
        try:
            r = match(sp, track_profile(f, sp.bpm))
        except ValueError:
            r = None
        if r is not None and r[2] >= MIN_SCORE and r[2] - r[3] >= MIN_MARGIN:
            t.found_t, t.found_end, t.found_score, t.found_by = round(r[0], 2), round(r[1], 2), round(r[2], 3), "file"
        elif t.found_by == "file":
            t.found_t = t.found_end = t.found_score = t.found_by = None
    if tl is None:  # the files alone: in the order they play, the ones not found last
        tracks.sort(key=lambda t: (t.found_t is None, t.found_t or 0.0))
    say(1.0, "Tracks found")
    source = tl.source if tl is not None else "files"
    # complete once no "Track n" is left
    left = tl is not None and any(t.artist is None and t.title == f"Track {i + 1}" for i, t in enumerate(tracks))
    return Tracklist(tracks=tracks, source=source, complete=not left)
