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
FOLDER_EXT = AUDIO_EXT - {".mp4"}  # in a folder an .mp4 is a camera's video, not a track


@dataclass
class Profile:
    beats: np.ndarray  # beat times (s)
    feats: np.ndarray  # beats x (CHROMA + MFCC - 1), normalised (see module docstring)
    bpm: float
    audio: np.ndarray | None = None  # the decoded file (a track's), for its drops


def audio_files(paths: list[str]) -> list[Path]:
    """The audio files among `paths`, a folder's own files included (not its subfolders, nor its
    videos), by name."""
    out = []
    for p in map(Path, paths):
        if p.is_dir():
            out += sorted(q for q in p.iterdir() if q.suffix.lower() in FOLDER_EXT and not q.name.startswith("."))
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
        stem = _LEAD_NUMBER.sub("", path.stem)
        a, sep, t = stem.partition(" - ")
        artist, title = (a.strip(), t.strip()) if sep else (artist, stem.strip())
    return _own_artist(artist, title)


# a track number before the name: "01 ", "3. ", "12) ", "07 - ", "4_" (not the "2" of "2 Unlimited")
_LEAD_NUMBER = re.compile(r"^(?:\d{1,3}\s*(?:[.)_]|\s-)\s*|0\d\s+)")


def _own_artist(artist: str | None, title: str) -> tuple[str | None, str]:
    """A title that reads "Artist - Title" (setcut.tracklist.parse_line's split) drops the artist it
    repeats ("ZUKE" / "ZUKE - San Andreas Dub"), and gives one to a file whose tags have none."""
    from setcut.tracklist import parse_line

    parsed = parse_line(title)
    if parsed is None or not parsed.artist:
        return artist, title
    if artist is None or parsed.artist.casefold() == artist.casefold():
        return parsed.artist if artist is None else artist, parsed.title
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
    return Profile(beats, _features(y, beats), bpm, y)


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
    d = match_detail(s, t)
    return None if d is None else (d["start"], d["end"], d["score"], d["other"])


HEARD_SCORE = 0.35  # an 8-bar stretch this alike is still the track (under a blend, EQ'd): it is heard there


def match_detail(s: Profile, t: Profile) -> dict | None:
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
    # where it is heard at all: the same diagonal, while 8-bar stretches stay HEARD_SCORE alike
    hlo, hhi = lo, hi
    while hlo > 0 and h[hlo - 1] >= HEARD_SCORE:
        hlo -= 1
    while hhi + 1 < len(h) and h[hhi + 1] >= HEARD_SCORE:
        hhi += 1
    heard_first = j0 + hlo + off
    heard_last = min(n - 1, j0 + hhi + min(HOLD, len(j)) - 1 + off)
    return {"start": float(s.beats[max(0, first)]), "end": float(s.beats[last]), "score": score, "other": other,
            "offset": off, "heard": (float(s.beats[max(0, heard_first)]), float(s.beats[heard_last]))}


# ------------------------------------------------------------------ a track's drops, from its own file

DROP_LOW_HZ = 150.0
DROP_QUIET = 0.35  # the low band (kick + bass) under this share of the track's loud level ...
DROP_LOUD = 0.6  # ... for DROP_BEFORE beats, then at least this for DROP_AFTER beats, is a drop
DROP_BEFORE = 16
DROP_AFTER = 16
DROP_STEP = 0.25  # and it comes back as a step: the drop beat this much above the beat before it
DROP_APART = 32  # beats between two drops of one track


def file_drops(t: Profile) -> list[int]:
    """The beats of the track's drops (indices into t.beats), found in its clean file: the kick and
    bass gone for DROP_BEFORE beats, then back as a step and sustained."""
    if t.audio is None or len(t.beats) < DROP_BEFORE + DROP_AFTER + 1:
        return []
    from scipy.signal import butter, sosfiltfilt

    low = sosfiltfilt(butter(4, DROP_LOW_HZ, "low", fs=SR, output="sos"), t.audio).astype(np.float32)
    edges = np.append((t.beats * SR).astype(int), len(low))
    lvl = np.array([np.sqrt(np.mean(low[a:b] ** 2)) if b > a else 0.0 for a, b in zip(edges[:-1], edges[1:])])
    top = float(np.percentile(lvl, 95)) or 1.0
    x = np.clip(lvl / top, 0.0, 1.5)
    out: list[int] = []
    for i in range(DROP_BEFORE, len(x) - DROP_AFTER):
        if (x[i - DROP_BEFORE:i].mean() < DROP_QUIET and x[i:i + DROP_AFTER].mean() >= DROP_LOUD
                and x[i] - x[i - 1] >= DROP_STEP and (not out or i - out[-1] >= DROP_APART)):
            out.append(i)
    return out


DROP_REACH_S = 180.0  # its drops are kept this far either side of where it is heard (the song it names filters them)


def drops_in_set(s: Profile, t: Profile, detail: dict) -> list[float]:
    """The track's drops at their set times, through the beat alignment: those within DROP_REACH_S
    of where it is heard (setcut.analysis.effective keeps the ones inside the song it names)."""
    a, b = detail["heard"]
    a, b = a - DROP_REACH_S, b + DROP_REACH_S
    out = []
    for i in file_drops(t):
        k = i + detail["offset"]
        if 0 <= k < len(s.beats) and a - 1e-6 <= s.beats[k] <= b + 1e-6:
            out.append(round(float(s.beats[k]), 3))
    return out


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


def match_files(tl, paths: list[str], master: Path, beat_times: np.ndarray, progress=None, sung: list | None = None):
    """A Tracklist with the user's files placed in the set (setcut.project.models.Tracklist). A file
    pairs with the list's track of its name (pair_files); a file that pairs with none is added as a
    track of its own only when it is found in the set (and not where a listed track's file already
    plays: another copy of it). One track given twice (an MP3 and a WAV of it: the same artist and
    title) is looked for once. With no list yet, the tracks are the files found, in the order they
    play. Raises ValueError with what to do when no audio file is given, or none of them plays."""
    from setcut.project.models import Track, Tracklist

    master_real = Path(master).resolve()
    files = [f for f in audio_files(paths) if f.resolve() != master_real]  # the set itself is not a track
    if not files:
        raise ValueError("No audio files there. Pick the tracks you played (MP3, WAV, AIFF, FLAC or M4A).")
    say = progress or (lambda f, msg: None)
    say(0.02, "Reading the set")
    sp = set_profile(decode(master), beat_times)
    meta, kept, seen = [], [], set()
    for f in files:  # one file per track: its first, by name
        m = (*read_tags(f), f.stem)
        key = ((m[0] or "").casefold(), m[1].casefold())
        if key not in seen:
            seen.add(key)
            kept.append(f)
            meta.append(m)
    files = kept
    tracks = [t.model_copy() for t in (tl.tracks if tl is not None else [])]
    listed = len(tracks)
    pairs = pair_files(tracks, meta)
    # a "Track n" SoundCloud didn't name is filled by a file that pairs with no named track
    holes = [i for i in range(len(tracks)) if tl is not None and tl.placeholder(i) and i not in pairs.values()]
    filled: dict[int, Track] = {}  # hole index -> its placeholder, back if the file isn't found
    for fi, f in enumerate(files):
        if fi in pairs:
            continue
        if holes:
            i = holes.pop(0)
            filled[i] = tracks[i]
            tracks[i] = tracks[i].model_copy(update={"artist": meta[fi][0], "title": meta[fi][1]})
            pairs[fi] = i
        else:  # a file of a track the list doesn't have: its own track, if it is found
            tracks.append(Track(artist=meta[fi][0], title=meta[fi][1]))
            pairs[fi] = len(tracks) - 1
    found: list = []
    for k, (fi, ti) in enumerate(sorted(pairs.items())):
        f = files[fi]
        say(0.1 + 0.85 * k / len(pairs), f"Finding {meta[fi][1]}")
        t = tracks[ti]
        t.file = str(f)
        try:
            tp = track_profile(f, sp.bpm)
            d = match_detail(sp, tp)
        except ValueError:
            tp, d = None, None
        if d is not None and d["score"] >= MIN_SCORE and d["score"] - d["other"] >= MIN_MARGIN:
            t.found_t, t.found_end, t.found_score, t.found_by = round(d["start"], 2), round(d["end"], 2), round(d["score"], 3), "file"
            t.heard = (round(d["heard"][0], 2), round(d["heard"][1], 2))
            t.drops = drops_in_set(sp, tp, d)
            found.append((t, f, tp, d, sp))
        elif t.found_by == "file":
            t.found_t = t.found_end = t.found_score = t.found_by = None
            t.heard, t.drops, t.sung, t.vocals_checked = None, [], [], False
    for i, placeholder in filled.items():
        if tracks[i].found_by != "file":
            tracks[i] = placeholder
    placed = [(t.found_t, t.found_end) for t in tracks[:listed] if t.found_by == "file"]
    extra = []  # the files' own tracks: found, and not over a listed track's file (a copy of it)
    for t in tracks[listed:]:
        if t.found_by != "file":
            continue
        if any(min(t.found_end, z) - max(t.found_t, a) > 0.5 * min(t.found_end - t.found_t, z - a) for a, z in placed):
            continue
        placed.append((t.found_t, t.found_end))
        extra.append(t)
    tracks = tracks[:listed] + extra
    if not tracks:
        raise ValueError("None of those tracks play in the set.")
    if sung is not None:
        sung.extend(x for x in found if any(x[0] is t for t in tracks))
    if tl is None:  # the files alone: in the order they play
        tracks.sort(key=lambda t: t.found_t)
    say(1.0, "Tracks found")
    source = tl.source if tl is not None else "files"
    # complete once no "Track n" is left
    left = tl is not None and any(t.artist is None and t.title == f"Track {i + 1}" for i, t in enumerate(tracks))
    return Tracklist(tracks=tracks, source=source, complete=not left)


# ------------------------------------------------------------------ where a track is sung, from its own file

SUNG_DB = -12.0  # the vocals stem this close to the whole track (dB, over a bar) is singing: clean tracks
# read about -4 to -9 dB there and -40 dB or less elsewhere
SUNG_MIN_BEATS = 8


def sung_in_set(s: Profile, t: Profile, detail: dict, vocals: np.ndarray, total: np.ndarray) -> list[tuple[float, float]]:
    """The track's sung stretches at their set times (within DROP_REACH_S of where it is heard),
    from its own vocals stem: bars where the vocals are at least SUNG_DB of the whole, runs of at
    least SUNG_MIN_BEATS beats."""
    n = min(len(vocals), len(total))
    edges = np.append((t.beats * SR).astype(int), n)
    sung = np.zeros(len(t.beats), bool)
    for i in range(len(t.beats)):  # a bar from each beat: the 4 beats from it
        a, b = edges[i], edges[min(i + 4, len(t.beats))]
        if b > a:
            v = float(np.mean(vocals[a:b].astype(np.float64) ** 2))
            w = float(np.mean(total[a:b].astype(np.float64) ** 2))
            sung[i] = 10 * np.log10((v + 1e-10) / (w + 1e-10)) >= SUNG_DB
    lo, hi = detail["heard"][0] - DROP_REACH_S, detail["heard"][1] + DROP_REACH_S
    out = []
    i = 0
    while i < len(sung):
        if not sung[i]:
            i += 1
            continue
        j = i
        while j < len(sung) and sung[j]:
            j += 1
        if j - i >= SUNG_MIN_BEATS:
            a, b = i + detail["offset"], j + detail["offset"]
            if 0 <= a < len(s.beats) and 0 < b <= len(s.beats):
                x, y = float(s.beats[a]), float(s.beats[min(b, len(s.beats) - 1)])
                if y > lo and x < hi:
                    out.append((round(x, 2), round(y, 2)))
        i = j
    return out


def sing_pass(found: list, cache_dir: Path, separate, progress=None) -> None:
    """Fill each found track's `sung` from its own vocals stem (`separate(path, out_dir, progress)`,
    setcut.analysis.stems.separate, cached per file in `cache_dir`). `found`: (track, file, track
    profile, match detail, set profile) from match_files."""
    import hashlib

    say = progress or (lambda f, msg: None)
    for k, (tr, f, tp, d, sp) in enumerate(found):
        say(k / max(1, len(found)), f"Finding the vocals in {tr.title}")
        key = hashlib.sha1(f"{Path(f).resolve()}".encode()).hexdigest()[:16]
        try:
            st = separate(Path(f), cache_dir / key, lambda p, m: None)
            vocals = decode(Path(st.paths["vocals"]))
            total = sum(decode(Path(st.paths[x])) for x in ("drums", "bass", "other")) 
            m = min(len(vocals), len(total))
            total = total[:m] + vocals[:m]
            tr.sung = sung_in_set(sp, tp, d, vocals[:m], total)
            tr.vocals_checked = True
        except Exception:  # noqa: BLE001 - a track whose vocals can't be had: the set's own guess stands there
            tr.sung, tr.vocals_checked = [], False
    say(1.0, "Vocals found")
