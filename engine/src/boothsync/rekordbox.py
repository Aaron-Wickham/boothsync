"""rekordbox's own phrase analysis of the user's tracks, read from the files it keeps on this Mac.

rekordbox saves what it worked out about each track in "ANLZ" files (ANLZ0000.DAT, .EXT) under its
share folder. Three of their tags say what BoothSync needs:
- PPTH: the audio file's name (this Mac's files hold only the name, "?/Song.mp3")
- PQTZ (.DAT): every beat's time in the track
- PSSI (.EXT): the phrases -- the beat each starts on and its kind, which depends on the track's mood
  (high, mid or low) -- and the beat the last one ends on
The format is not published by AlphaTheta; its layout is known from interoperability work (Deep
Symmetry's "DJ Link Ecosystem Analysis"), and this is our own reader of those three tags.

Only ever reads, only these files (never rekordbox's database, which is encrypted), only while the
user has turned it on (MusicSettings.rekordbox_phrases), and nothing leaves this Mac. A phrase is kept
under rekordbox's word; `kind_of` says what BoothSync calls it (boothsync.analysis.phrases names the
rest from what the set itself plays).
"""
from __future__ import annotations

import logging
import struct
import threading
import time
import unicodedata
from bisect import bisect_left
from dataclasses import dataclass
from pathlib import Path

from boothsync import paths

log = logging.getLogger(__name__)

SAME_LENGTH_S = 5.0  # an analysis is of this file when its last beat is this close to the file's end ...
TAIL_S = 30.0  # ... or before it by up to this much (a track that ends beatless)
HEAD_BYTES = 4096  # the PPTH tag is the first of a file
MAX_FILE = 64 * 1024 * 1024
MASK = bytes.fromhex("CBE1EEFAE5EEADEEE9D2E9EBE1E9F3E8E9F4E1")
MASK_FROM = 18  # the masked bytes start at the mood
MOODS = {1: "high", 2: "mid", 3: "low"}
WORDS = {
    "high": {1: "intro", 2: "up", 3: "down", 5: "chorus", 6: "outro"},
    "mid": {1: "intro", **{k: "verse" for k in range(2, 8)}, 8: "bridge", 9: "chorus", 10: "outro"},
    "low": {1: "intro", **{k: "verse" for k in range(2, 8)}, 8: "bridge", 9: "chorus", 10: "outro"},
}


@dataclass(frozen=True)
class Phrase:
    start: float  # seconds in the track
    end: float
    word: str  # rekordbox's: intro, up, down, chorus, verse, bridge, outro


@dataclass(frozen=True)
class TrackPhrases:
    mood: str
    beats: tuple[float, ...]
    phrases: tuple[Phrase, ...]


def share_dir() -> Path:
    """Where rekordbox keeps its analysis files on this Mac (BOOTHSYNC_REKORDBOX: another folder)."""
    own = paths.env("REKORDBOX")
    return Path(own) if own else Path.home() / "Library" / "Pioneer" / "rekordbox" / "share" / "PIONEER" / "USBANLZ"


def available() -> bool:
    return share_dir().is_dir()


# ------------------------------------------------------------------ the files

def _tags(data: bytes) -> dict[str, bytes]:
    """The first tag of each kind. Anything that doesn't add up ends the reading."""
    out: dict[str, bytes] = {}
    if len(data) < 12 or data[:4] != b"PMAI":
        return out
    at = struct.unpack_from(">I", data, 4)[0]
    while 12 <= at <= len(data) - 12:
        name, _, size = struct.unpack_from(">4sII", data, at)
        if size < 12:
            break
        out.setdefault(name.decode("latin-1"), data[at: at + size])
        at += size
    return out


def _name(tag: bytes | None) -> str | None:
    if tag is None or len(tag) < 16:
        return None
    n = struct.unpack_from(">I", tag, 12)[0]
    text = tag[16: 16 + n].decode("utf-16-be", "replace").rstrip("\0")
    return text.replace("\\", "/").rsplit("/", 1)[-1] or None


def _beats(tag: bytes | None) -> list[float]:
    """Every beat's time, s."""
    if tag is None or len(tag) < 24:
        return []
    n = min(struct.unpack_from(">I", tag, 20)[0], (len(tag) - 24) // 8)
    return [struct.unpack_from(">HHI", tag, 24 + 8 * i)[2] / 1000.0 for i in range(n)]


def _song_structure(tag: bytes | None) -> tuple[str, list[tuple[int, str]], int] | None:
    """(mood, [(first beat, word)], end beat); beats count from 1. None: no phrases, or not readable."""
    if tag is None or len(tag) < 32:
        return None
    head, size, n = struct.unpack_from(">4xI4xIH", tag, 0)
    if size < 6 or n == 0:
        return None
    if struct.unpack_from(">H", tag, MASK_FROM)[0] not in MOODS:  # as exported to a USB stick: masked
        tag = tag[:MASK_FROM] + bytes(b ^ ((MASK[i % len(MASK)] + n) & 0xFF) for i, b in enumerate(tag[MASK_FROM:]))
    mood = MOODS.get(struct.unpack_from(">H", tag, MASK_FROM)[0])
    if mood is None or len(tag) < head + n * size:
        return None
    end = struct.unpack_from(">H", tag, 26)[0]
    out: list[tuple[int, str]] = []
    for i in range(n):
        _, beat, kind = struct.unpack_from(">HHH", tag, head + i * size)
        word = WORDS[mood].get(kind)
        if word is None or beat < 1 or (out and beat <= out[-1][0]):
            return None
        out.append((beat, word))
    return (mood, out, end) if end > out[-1][0] else None


def _read(path: Path, limit: int = MAX_FILE) -> bytes:
    with open(path, "rb") as f:
        return f.read(limit)


def read_analysis(ext: Path) -> TrackPhrases | None:
    """The phrases of one track, from its ANLZ .EXT file and the .DAT beside it."""
    try:
        got = _song_structure(_tags(_read(ext)).get("PSSI"))
        if got is None:
            return None
        beats = _beats(_tags(_read(ext.with_suffix(".DAT"))).get("PQTZ"))
    except (OSError, struct.error) as exc:
        log.warning("rekordbox analysis not read: %s", type(exc).__name__)
        return None
    mood, starts, end = got
    if len(beats) < 2 or starts[-1][0] > len(beats):
        return None
    period = (beats[-1] - beats[0]) / (len(beats) - 1)

    def at(beat: int) -> float:
        return beats[beat - 1] if beat <= len(beats) else beats[-1] + (beat - len(beats)) * period

    edges = [b for b, _ in starts] + [end]
    return TrackPhrases(mood, tuple(beats), tuple(Phrase(round(at(a), 3), round(at(z), 3), w)
                                                  for (a, w), z in zip(starts, edges[1:])))


# ------------------------------------------------------------------ finding a track

_lock = threading.Lock()
_index: tuple[tuple, dict[str, list[Path]]] | None = None
_looked: tuple[str, float] = ("", 0.0)  # the folder last walked, and when
LOOK_EVERY_S = 20.0


def _key(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()


def _files() -> dict[str, list[Path]]:
    """{audio file name: its analysis files}, kept until rekordbox analyses more tracks."""
    global _index, _looked
    root = share_dir()
    with _lock:
        if _index is not None and _looked[0] == str(root) and 0 <= time.monotonic() - _looked[1] < LOOK_EVERY_S:
            return _index[1]  # asked track by track: thousands of folders are not walked for each
    found = sorted(root.rglob("ANLZ0000.EXT")) if root.is_dir() else []
    stamp = (str(root), len(found), max((p.stat().st_mtime_ns for p in found), default=0))
    with _lock:
        if _index is not None and _index[0] == stamp:
            _looked = (str(root), time.monotonic())
            return _index[1]
        names: dict[str, list[Path]] = {}
        for p in found:
            try:
                name = _name(_tags(_read(p, HEAD_BYTES)).get("PPTH"))
            except (OSError, struct.error):
                continue
            if name:
                names.setdefault(_key(name), []).append(p)
        _index, _looked = (stamp, names), (str(root), time.monotonic())
        return names


def knows(audio: Path) -> bool:
    """Whether rekordbox has analysed a track of this file's name."""
    return _key(Path(audio).name) in _files()


def phrases_for(audio: Path, duration_s: float) -> TrackPhrases | None:
    """rekordbox's phrases of this audio file: the analysis under its name whose beats fit its length
    (two tracks can share a name). None when rekordbox has none."""
    best = None
    for ext in _files().get(_key(Path(audio).name), []):
        got = read_analysis(ext)
        if got is None:
            continue
        gap = duration_s - got.beats[-1]
        if -SAME_LENGTH_S <= gap <= TAIL_S and (best is None or abs(gap) < best[0]):
            best = (abs(gap), got)
    return best[1] if best else None


# ------------------------------------------------------------------ in the set

def phrases_in_set(got: TrackPhrases, track_beats, set_beats, offset: int) -> list[tuple[float, float, str]]:
    """(start, end, word) of each phrase at its set times. `track_beats` are the beats the track was
    matched by (boothsync.trackfiles), `offset` what the match found: set beat = track beat + offset. A
    phrase start is placed between the two matched beats around it, so a half-beat difference between
    rekordbox's beats and ours carries over and the DJ's tempo doesn't matter. Phrases outside the set
    are left out."""
    n, m = len(track_beats), len(set_beats)
    if n < 2 or m < 2:
        return []

    def place(t: float) -> float | None:
        i = min(max(bisect_left(track_beats, t) - 1, 0), n - 2)
        x = i + (t - track_beats[i]) / (track_beats[i + 1] - track_beats[i]) + offset
        if not 0.0 <= x <= m - 1:
            return None
        k = min(int(x), m - 2)
        return float(set_beats[k] + (x - k) * (set_beats[k + 1] - set_beats[k]))

    out = []
    for p in got.phrases:
        a, z = place(p.start), place(p.end)
        if a is None and z is not None:
            a = float(set_beats[0])
        if z is None and a is not None:
            z = float(set_beats[-1])
        if a is not None and z is not None and z > a:
            out.append((round(a, 3), round(z, 3), p.word))
    return out
