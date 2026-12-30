"""Finding the set's own track files in the master, by their sound (harmony and timbre).

The user points BoothSync at the files of the tracks they played. Each file and the master are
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

import hashlib
import json
import logging
import re
import shutil
import subprocess
import unicodedata
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from boothsync.media.audio_clip import real_numbers
from boothsync.media.ffmpeg import TEXT, one_shot

log = logging.getLogger(__name__)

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
    span: tuple[float, float] | None = None  # a set's slowest and fastest tempo (BPM)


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
    """(artist, title) from the file's tags, else from its name ("Artist - Title.mp3"), without what an
    upload added to them (boothsync.tracklist.clean_name)."""
    from boothsync.tracklist import clean_name

    artist = title = None
    try:
        # Ogg and Opus keep them with the sound, not with the file
        out = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "format_tags:stream_tags", "-of",
                                         "json", str(path)], capture_output=True, **TEXT, timeout=20).stdout)
        for tags in (s.get("tags") or {} for s in (*(out.get("streams") or [])[:1], out.get("format") or {})):
            said = {k.lower(): v.strip() for k, v in tags.items()}
            artist, title = said.get("artist") or artist, said.get("title") or title
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    if not title:
        stem = _LEAD_NUMBER.sub("", path.stem)
        a, sep, t = re.sub(r"\s+[-–—]\s+", " - ", stem).partition(" - ")
        artist, title = (a.strip(), t.strip()) if sep else (artist, stem.strip())
    return clean_name(*_own_artist(artist, title))


# a track number before the name: "01 ", "3. ", "12) ", "07 - ", "4_" (not the "2" of "2 Unlimited")
_LEAD_NUMBER = re.compile(r"^(?:\d{1,3}\s*(?:[.)_]|\s-)\s*|0\d\s+)")


def _own_artist(artist: str | None, title: str) -> tuple[str | None, str]:
    """A title that reads "Artist - Title" (boothsync.tracklist.parse_line's split) drops the artist it
    repeats ("NOVA" / "NOVA - Night Bus Dub"), and gives one to a file whose tags have none."""
    from boothsync.tracklist import parse_line

    parsed = parse_line(title)
    if parsed is None or not parsed.artist:
        return artist, title
    if artist is None or parsed.artist.casefold() == artist.casefold():
        return parsed.artist if artist is None else artist, parsed.title
    return artist, title


BLOCK_S = 120.0  # audio described at a time: memory is a block's, however long the set is
PAD_S = 2.0  # extra audio either side of a block, so its frames see whole windows


def _frames(y: np.ndarray) -> np.ndarray:
    """Chroma (CHROMA rows) then MFCCs 1..MFCC-1 per HOP frame, measured block by block: the same
    frames as the whole signal at once (blocks start on a frame; boothsync.analysis.features scales
    nothing to the block), without its gigabytes of spectrogram for a whole set."""
    from boothsync.analysis.features import _tone_frames

    block, pad = int(BLOCK_S * SR) // HOP * HOP, int(PAD_S * SR) // HOP * HOP
    out = []
    for a in range(0, max(len(y), 1), block):
        lo, hi = max(0, a - pad), min(len(y), a + block + pad)
        fr = _tone_frames(y[lo:hi], y[lo:hi])
        f0 = (a - lo) // HOP
        last = a + block >= len(y)
        out.append(fr[:, f0:] if last else fr[:, f0 : f0 + block // HOP])
    x = np.hstack(out).astype(np.float32)
    return np.vstack([x[:CHROMA], x[CHROMA + 1 :]])


def _features(y: np.ndarray, beats: np.ndarray) -> np.ndarray:
    x = _frames(np.asarray(y, dtype=np.float32))
    chroma, mfcc = x[:CHROMA], x[CHROMA:]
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
    proc = one_shot(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(path), "-vn", "-ac", "1",
                           "-ar", str(SR), "-f", "f32le", "-"], timeout=600)
    if proc.returncode != 0 or not proc.stdout:
        raise ValueError(f"BoothSync can't read {path.name}.")
    raw = proc.stdout[: len(proc.stdout) - len(proc.stdout) % 4]
    return real_numbers(np.frombuffer(raw, dtype="<f4").copy())


SPAN_BEATS = 32  # the set's tempo is read over stretches this long for its slowest and fastest


def set_profile(y: np.ndarray, beat_times: np.ndarray) -> Profile:
    beats = np.asarray(beat_times, float)
    bpm = 60.0 / float(np.median(np.diff(beats))) if len(beats) > 1 else 120.0
    span = (bpm, bpm)
    if len(beats) > 2 * SPAN_BEATS:  # a set that changes pace: a track is looked for near any tempo it holds
        d = np.diff(beats)
        local = 60.0 / np.array([np.median(d[i : i + SPAN_BEATS]) for i in range(0, len(d) - SPAN_BEATS + 1, SPAN_BEATS)])
        span = (float(np.percentile(local, 2)), float(np.percentile(local, 98)))
    return Profile(beats, _features(y, beats), bpm, span=span)


_SET_CACHE: dict[tuple, Profile] = {}


def master_profile(master: Path, beat_times: np.ndarray) -> Profile:
    """The set's profile, kept for this master and these beats: finding more files, or the same ones
    again, doesn't decode and describe the whole set each time."""
    master = Path(master).resolve()
    beats = np.asarray(beat_times, float)
    st = master.stat()
    key = (str(master), st.st_mtime_ns, st.st_size, hashlib.blake2b(beats.tobytes(), digest_size=16).digest())
    got = _SET_CACHE.get(key)
    if got is None:
        _SET_CACHE.clear()  # one set at a time: a profile is tens of megabytes
        got = _SET_CACHE[key] = set_profile(decode(master), beats)
        return got  # not read back: another set may have taken its place
    return got


TEMPO_RANGE = (0.9, 1.1)  # a track is looked for within this much of the set's tempo(s)
REFINE_DRIFT = 0.25  # periods are tried this many onset frames of drift over the whole track apart ...
REFINE_STEPS = 12  # ... and the best one's neighbours, this many either side, compared exactly
PHASES = 32


def _fold(oenv: np.ndarray, fps: float, period: float) -> np.ndarray:
    """The onset strength summed on a beat every `period` seconds through the whole track, for each
    of PHASES phases: high at one phase when the track's beats really are that far apart."""
    frames = np.arange(len(oenv), dtype=float)
    steps = np.arange(0, max(0.0, (len(oenv) - 1) / fps - period), period)
    at = (steps[None, :] + np.linspace(0, period, PHASES, endpoint=False)[:, None]) * fps
    return np.interp(at, frames, oenv).sum(axis=1)


FINE = 4  # onset points per frame, for _peak: with one a frame, a beat of a whole number of frames
ROUGH_PHASES = 16  # ... leaves phases empty, and that alone made a wrong tempo stand out


def _peak(fine: np.ndarray, rate: float, period: float) -> float:
    """How far the onsets (`fine`: `rate` points a second) stand out at one phase of `period`: _fold's
    peak over its mean, each point put in its phase. Rougher and faster, so every tempo can be tried."""
    at = (np.arange(len(fine)) / (rate * period) % 1.0 * ROUGH_PHASES).astype(int)
    n = np.bincount(at, minlength=ROUGH_PHASES)
    held = np.bincount(at, weights=fine, minlength=ROUGH_PHASES) / np.maximum(1, n)
    return float(held.max() - held.mean())


def steady_beats(y: np.ndarray, set_bpm: float, span: tuple[float, float] | None = None) -> tuple[np.ndarray, float]:
    """Evenly spaced beats for a track with a steady tempo (dance music). The period is the one, within
    TEMPO_RANGE of the set's tempo (a DJ plays a track near it; `span`: the set's slowest and fastest
    tempo, for a set that changes pace), at which the onsets of the whole track fold on top of one
    another: a period off by a quarter frame over the track already folds worse. Every period in the
    range is tried, never one outside it: a broken beat's strongest repeat can be 3/4 or 5/4 of a beat,
    just past the range, and a track read at that tempo is found nowhere. The phase is where they fold
    strongest."""
    import librosa

    oenv = librosa.onset.onset_strength(y=y, sr=SR, hop_length=HOP)
    fps = SR / HOP
    slow, fast = span or (set_bpm, set_bpm)
    shortest, longest = 60 / (fast * TEMPO_RANGE[1]), 60 / (slow * TEMPO_RANGE[0])
    step = REFINE_DRIFT / fps / max(1.0, len(oenv) / fps / shortest)
    cands = np.arange(shortest, longest, step)
    fine = np.interp(np.arange(len(oenv) * FINE) / FINE, np.arange(len(oenv)), oenv)
    rough = float(cands[int(np.argmax([_peak(fine, fps * FINE, c) for c in cands]))])
    near = np.clip(rough + step * np.arange(-REFINE_STEPS, REFINE_STEPS + 1), shortest, longest)
    period = float(near[int(np.argmax([_fold(oenv, fps, c).max() for c in near]))])
    phase = np.linspace(0, period, PHASES, endpoint=False)[int(np.argmax(_fold(oenv, fps, period)))]
    beats = np.arange(0, len(oenv) / fps, period) + phase
    return beats[beats < len(y) / SR], 60.0 / period


def track_profile(path: Path, set_bpm: float, span: tuple[float, float] | None = None) -> Profile:
    y = decode(path)
    if len(y) < SR * 20:
        raise ValueError(f"{path.name} is too short to find.")
    beats, bpm = steady_beats(y, set_bpm, span)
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
    # every stretch of that diagonal it is heard in (a track dropped back in after another, a long blend)
    w_h = min(HOLD, len(j))
    spans = []
    for a_, z_ in _runs(h >= HEARD_SCORE):
        if z_ - a_ + w_h - 1 < HOLD:
            continue
        x0, x1 = j0 + a_ + off, min(n - 1, j0 + z_ - 1 + w_h - 1 + off)
        if spans and x0 - spans[-1][1] <= SPAN_JOIN:
            spans[-1][1] = x1
        else:
            spans.append([max(0, x0), x1])
    return {"start": float(s.beats[max(0, first)]), "end": float(s.beats[last]), "score": score, "other": other,
            "offset": off, "heard": (float(s.beats[max(0, heard_first)]), float(s.beats[heard_last])),
            "spans": [(float(s.beats[x0]), float(s.beats[x1])) for x0, x1 in spans]}


SPAN_JOIN = 16  # beats: two stretches it is heard in this close are one


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    out, i, n = [], 0, len(mask)
    while i < n:
        if mask[i]:
            k = i
            while k < n and mask[k]:
                k += 1
            out.append((i, k))
            i = k
        else:
            i += 1
    return out


# ------------------------------------------------------------------ a track's drops, from its own file

DROP_LOW_HZ = 150.0
DROP_QUIET = 0.35  # the low band (kick + bass) under this share of the track's loud level ...
DROP_LOUD = 0.6  # ... for DROP_BEFORE beats, then at least this for DROP_AFTER beats, is a drop
DROP_BEFORE = 16
DROP_AFTER = 16
DROP_STEP = 0.25  # and it comes back as a step: the drop beat this much above the beat before it
DROP_APART = 32  # beats between two drops of one track


# A return (file_returns): the chorus after a shorter breakdown, or one that comes back in stages.
RETURN_BEFORE = 8  # beats with the low band under DROP_QUIET
RETURN_REACH = 64  # beats after them within which the full low end is back
RETURN_STEP = 0.15  # the four beats from it this much above the four before


def _low_levels(t: Profile) -> np.ndarray | None:
    """The low band's level on each beat, as a share of the track's loud level (None: too short, or no sound)."""
    if t.audio is None or len(t.beats) < DROP_BEFORE + DROP_AFTER + 1:
        return None
    from scipy.signal import butter, sosfiltfilt

    low = sosfiltfilt(butter(4, DROP_LOW_HZ, "low", fs=SR, output="sos"), t.audio).astype(np.float32)
    edges = np.append((t.beats * SR).astype(int), len(low))
    lvl = np.array([np.sqrt(np.mean(low[a:b] ** 2)) if b > a else 0.0 for a, b in zip(edges[:-1], edges[1:])])
    top = float(np.percentile(lvl, 95)) or 1.0
    return np.clip(lvl / top, 0.0, 1.5)


def file_drops(t: Profile, x: np.ndarray | None = None) -> list[int]:
    """The beats of the track's drops (indices into t.beats), found in its clean file: the kick and
    bass gone for DROP_BEFORE beats, then back as a step and sustained. `x`: its _low_levels, when read."""
    x = _low_levels(t) if x is None else x
    if x is None:
        return []
    out: list[int] = []
    for i in range(DROP_BEFORE, len(x) - DROP_AFTER):
        if (x[i - DROP_BEFORE:i].mean() < DROP_QUIET and x[i:i + DROP_AFTER].mean() >= DROP_LOUD
                and x[i] - x[i - 1] >= DROP_STEP and (not out or i - out[-1] >= DROP_APART)):
            out.append(i)
    return out


def file_returns(t: Profile, x: np.ndarray | None = None) -> list[int]:
    """The beats where the track's full low end is first back after each breakdown, however short
    (RETURN_BEFORE) and even when it comes back in stages (RETURN_REACH). Looser than file_drops: a
    fill or a DJ tool's gap passes too, so on its own it makes no drop (Track.drop_hints)."""
    x = _low_levels(t) if x is None else x
    if x is None:
        return []
    out: list[int] = []
    quiet = None  # the last beat a breakdown not yet answered was heard up to
    for i in range(RETURN_BEFORE, len(x) - DROP_AFTER):
        if x[i - RETURN_BEFORE:i].mean() < DROP_QUIET:
            quiet = i
        if quiet is None or i - quiet > RETURN_REACH:
            continue
        if (x[i:i + DROP_AFTER].mean() >= DROP_LOUD and x[i] - x[i - 1] >= RETURN_STEP
                and x[i:i + 4].mean() - x[i - 4:i].mean() >= RETURN_STEP):
            out.append(max(range(i, i + 4), key=lambda j: x[j] - x[j - 1]))
            quiet = None
    return out


DROP_REACH_S = 180.0  # its drops are kept this far either side of where it is heard (the song it names filters them)


def drops_in_set(s: Profile, t: Profile, detail: dict, beats: list[int] | None = None) -> list[float]:
    """The track's drops (or `beats` of it) at their set times, through the beat alignment: those within DROP_REACH_S
    of where it is heard (boothsync.analysis.effective keeps the ones inside the song it names)."""
    a, b = detail["heard"]
    a, b = a - DROP_REACH_S, b + DROP_REACH_S
    out = []
    for i in file_drops(t) if beats is None else beats:
        k = i + detail["offset"]
        if 0 <= k < len(s.beats) and a - 1e-6 <= s.beats[k] <= b + 1e-6:
            out.append(round(float(s.beats[k]), 3))
    return out


def phrases_of(path: Path, s: Profile, t: Profile, detail: dict):
    """rekordbox's phrases of this file at their set times (boothsync.project.models.TrackPhrases; its mood
    None when rekordbox has none). Reads the user's rekordbox files, so only while they have turned it on."""
    from boothsync import rekordbox
    from boothsync.media.probe import probe_file
    from boothsync.project.models import TrackPhrases

    try:
        got = rekordbox.phrases_for(path, probe_file(path).duration_s)
    except Exception:  # someone else's file format: a surprise in it never stops a track from being found
        log.warning("rekordbox phrases not read", exc_info=True)
        got = None
    if got is None:
        return TrackPhrases()
    return TrackPhrases(mood=got.mood, phrases=rekordbox.phrases_in_set(got, t.beats, s.beats, detail["offset"]))


def add_rekordbox(tracks: list, master: Path, beat_times: np.ndarray, progress=None) -> None:
    """Fill `rekordbox` in place on tracks found by their own file before the user turned rekordbox on.
    The file is matched again only when rekordbox knows its name; a track that no longer lands where it
    was found gets none."""
    from boothsync import rekordbox
    from boothsync.project.models import TrackPhrases

    say = progress or (lambda f, msg: None)
    sp = None
    todo = [t for t in tracks if t.found_by == "file" and t.file and t.rekordbox is None and Path(t.file).is_file()]
    for k, t in enumerate(todo):
        say(0.05 + 0.95 * k / len(todo), "Reading rekordbox")
        if not rekordbox.knows(Path(t.file)):
            t.rekordbox = TrackPhrases()
            continue
        sp = sp or master_profile(master, beat_times)
        try:
            tp = track_profile(Path(t.file), sp.bpm, sp.span)
            d = match_detail(sp, tp)
        except ValueError:
            d = None
        same = d is not None and t.found_t is not None and abs(d["start"] - t.found_t) <= 1.0
        t.rekordbox = phrases_of(Path(t.file), sp, tp, d) if same else TrackPhrases()


# ------------------------------------------------------------------ pairing files with the tracklist

_DROP_WORDS = {"original", "mix", "extended", "radio", "edit", "feat", "ft", "featuring", "the", "and", "x", "vs", "mp3", "wav"}


def _tokens(*parts: str | None) -> set[str]:
    """The words of a name, in any script (Cyrillic, Japanese, accented Latin: letters and digits of
    every alphabet, compatibility forms folded), less the ones every title carries."""
    text = unicodedata.normalize("NFKC", " ".join(p for p in parts if p)).casefold().replace("&", " ")
    return {w for w in re.findall(r"[^\W_]+", text) if w not in _DROP_WORDS}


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
    """A Tracklist with the user's files placed in the set (boothsync.project.models.Tracklist). A file
    pairs with the list's track of its name (pair_files); a file that pairs with none is added as a
    track of its own only when it is found in the set (and not where a listed track's file already
    plays: another copy of it); one that plays nowhere is named in `not_found`. One track given
    twice (an MP3 and a WAV of it: the same artist and title) is looked for once. With no list yet, the tracks are the files found, in the order they
    play. Raises ValueError with what to do when no audio file is given, or none of them plays."""
    from boothsync.music_settings import load_settings
    from boothsync.project.models import Track, Tracklist, track_name

    master_real = Path(master).resolve()
    files = [f for f in audio_files(paths) if f.resolve() != master_real]  # the set itself is not a track
    if not files:
        raise ValueError("No audio files there. Pick the tracks you played (MP3, WAV, AIFF, FLAC or M4A).")
    say = progress or (lambda f, msg: None)
    say(0.02, "Reading the set")
    sp = master_profile(master, beat_times)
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
    use_rekordbox = load_settings().rekordbox_phrases
    for k, (fi, ti) in enumerate(sorted(pairs.items())):
        f = files[fi]
        say(0.1 + 0.85 * k / len(pairs), f"Finding {meta[fi][1]}")
        t = tracks[ti]
        t.file = str(f)
        try:
            tp = track_profile(f, sp.bpm, sp.span)
            d = match_detail(sp, tp)
        except ValueError:
            tp, d = None, None
        if d is not None and d["score"] >= MIN_SCORE and d["score"] - d["other"] >= MIN_MARGIN:
            t.found_t, t.found_end, t.found_score, t.found_by = round(d["start"], 2), round(d["end"], 2), round(d["score"], 3), "file"
            t.heard = (round(d["heard"][0], 2), round(d["heard"][1], 2))
            t.found_margin = round(d["score"] - d["other"], 3)
            t.heard_spans = [(round(x, 2), round(y, 2)) for x, y in d["spans"]] or [t.heard]
            low = _low_levels(tp)
            hits = file_drops(tp, low)
            t.drops = drops_in_set(sp, tp, d, hits)
            t.drop_hints = drops_in_set(sp, tp, d, [i for i in file_returns(tp, low) if all(abs(i - j) >= DROP_BEFORE for j in hits)])
            t.rekordbox = phrases_of(f, sp, tp, d) if use_rekordbox else None
            found.append((t, f, tp, d, sp))
        elif t.found_by == "file":
            t.found_t = t.found_end = t.found_score = t.found_by = None
            t.heard, t.drops, t.drop_hints, t.sung, t.vocals_checked = None, [], [], [], False
            t.found_margin, t.heard_spans, t.rekordbox = None, [], None
    tried = []  # files that filled an unnamed track and aren't in the set
    for i, placeholder in filled.items():
        if tracks[i].found_by != "file":
            tried.append(tracks[i])
            tracks[i] = placeholder
    placed = [(t.found_t, t.found_end) for t in tracks[:listed] if t.found_by == "file"]
    extra = []  # the files' own tracks: found, and not over a listed track's file (a copy of it)
    unlisted = tracks[listed:]
    for t in unlisted:
        if t.found_by != "file":
            continue
        if any(min(t.found_end, z) - max(t.found_t, a) > 0.5 * min(t.found_end - t.found_t, z - a) for a, z in placed):
            continue
        placed.append((t.found_t, t.found_end))
        extra.append(t)
    tracks = tracks[:listed] + extra
    if not tracks:
        raise ValueError("None of those tracks play in the set.")
    # the files that play nowhere, by name, so none of them goes missing without a word: these, and the
    # ones of an earlier batch that weren't given again
    have = {track_name(t.artist, t.title).casefold() for t in tracks}
    given = {track_name(m[0], m[1]).casefold() for m in meta}
    again = {str(f) for f in files}  # by its file too: an older version kept the name as the upload had it
    lost = [t for t in (tl.not_found if tl is not None else [])
            if track_name(t.artist, t.title).casefold() not in have | given and t.file not in again]
    lost += [Track(artist=t.artist, title=t.title, file=t.file) for t in [*tried, *unlisted] if t.found_by != "file"]
    if sung is not None:
        sung.extend(x for x in found if any(x[0] is t for t in tracks))
    if tl is None or tl.source == "files":  # the files alone: in the order they play
        tracks.sort(key=lambda t: float("inf") if t.found_t is None else t.found_t)
    say(1.0, "Tracks found")
    source = tl.source if tl is not None else "files"
    # complete once no "Track n" is left
    left = tl is not None and any(t.artist is None and t.title == f"Track {i + 1}" for i, t in enumerate(tracks))
    # how a DJ history's times were put on the set stays with the list (its tracks are the same ones)
    return Tracklist(tracks=tracks, source=source, complete=not left, not_found=lost,
                     alignment=tl.alignment if tl is not None else None)


# ------------------------------------------------------------------ where a track is sung, from its own file

SUNG_DB = -12.0  # the vocals stem this close to the whole track (dB, over a bar) is singing: clean tracks
# read about -4 to -9 dB there and -40 dB or less elsewhere
SUNG_MIN_BEATS = 8


def sung_in_set(s: Profile, t: Profile, detail: dict, vocals: np.ndarray, total: np.ndarray,
                rate: float = SR) -> list[tuple[float, float]]:
    """The track's sung stretches at their set times (within DROP_REACH_S of where it is heard),
    from its own vocals stem: bars where the vocals are at least SUNG_DB of the whole, runs of at
    least SUNG_MIN_BEATS beats. `vocals` and `total` are the signals at SR, or their levels (RMS)
    at `rate` values a second (`_vocal_levels`)."""
    n = min(len(vocals), len(total))
    edges = np.append((t.beats * rate).astype(int), n)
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


LEVEL_RATE = SR / HOP  # the kept vocal levels: one RMS value per HOP samples


def _rms(y: np.ndarray) -> np.ndarray:
    n = len(y) // HOP
    return np.sqrt(np.mean(np.square(y[: n * HOP].astype(np.float64)).reshape(n, HOP), axis=1)).astype(np.float32)


def _vocal_levels(f: Path, cache_dir: Path, separate) -> tuple[np.ndarray, np.ndarray]:
    """(vocals, whole track) levels of a track file at LEVEL_RATE, from its stems. Only these are
    kept (a few kilobytes, by the file's path, size and date): the stems themselves -- tens of
    megabytes a track -- are deleted as soon as they are read."""
    f = Path(f).resolve()
    st = f.stat()
    key = hashlib.sha1(f"{f}|{st.st_mtime_ns}|{st.st_size}".encode()).hexdigest()[:16]
    kept = cache_dir / f"{key}.npz"
    try:
        with np.load(kept) as z:
            return z["vocals"], z["total"]
    except (OSError, ValueError, KeyError):
        pass
    out = cache_dir / key
    try:
        stems = separate(f, out, lambda p, m: None)
        vocals = decode(Path(stems.paths["vocals"]))
        total = vocals.copy()
        for x in ("drums", "bass", "other"):
            y = decode(Path(stems.paths[x]))
            m = min(len(total), len(y))
            total = total[:m] + y[:m]
        v, w = _rms(vocals[: len(total)]), _rms(total)
    finally:
        shutil.rmtree(out, ignore_errors=True)
    cache_dir.mkdir(parents=True, exist_ok=True)
    tmp = cache_dir / f".{key}.tmp.npz"
    np.savez(tmp, vocals=v, total=w)
    tmp.replace(kept)
    return v, w


def sing_pass(found: list, cache_dir: Path, separate, progress=None) -> None:
    """Fill each found track's `sung` from its own vocals stem (`separate(path, out_dir, progress)`,
    boothsync.analysis.stems.separate; the levels read from it are kept per file in `cache_dir`, the
    stems are not). `found`: (track, file, track profile, match detail, set profile) from
    match_files. A track whose vocals can't be had keeps the set's own guess, and why is logged."""
    from boothsync.analysis.models import ModelUnavailable

    say = progress or (lambda f, msg: None)
    cache_dir = Path(cache_dir)
    if cache_dir.is_dir():  # stems left by an earlier version or a run that died
        for d in cache_dir.iterdir():
            if d.is_dir():
                shutil.rmtree(d, ignore_errors=True)
    for k, (tr, f, tp, d, sp) in enumerate(found):
        say(k / max(1, len(found)), f"Finding the vocals in {tr.title}")
        try:
            vocals, total = _vocal_levels(Path(f), cache_dir, separate)
            tr.sung = sung_in_set(sp, tp, d, vocals, total, rate=LEVEL_RATE)
            tr.vocals_checked = True
        except ModelUnavailable:  # no separation model: none of the tracks can be read, and the user is told why
            raise
        except Exception as exc:  # noqa: BLE001 - a track whose vocals can't be had: the set's own guess stands there
            log.warning("vocals of %s not read: %s: %s", Path(f).name, type(exc).__name__, exc)
            tr.sung, tr.vocals_checked = [], False
    say(1.0, "Vocals found")
