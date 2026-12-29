"""A DJ's own history of the set, as a tracklist with times on the set's clock.

Reads what DJ software writes down as it plays:
- rekordbox XML (File > Export Collection in xml format): a playlist's tracks, in order -- the
  newest "HISTORY ..." playlist unless one is named. No times: rekordbox keeps only the order.
- rekordbox .txt (a playlist exported as text): tab-separated, UTF-16 or UTF-8, a header row; the
  order, and a start time when a column has one ("Start Time", "Time Played", "Played").
- Serato history CSV (History > Export): "name, artist, start time, end time, ..." per track, the
  first row the session itself; wall-clock times ("22:01:23", "10:01:23 PM", dates allowed).
- Traktor history NML (Traktor's History folder): the playlist's ENTRY elements in order, each with
  its EXTENDEDDATA STARTDATE / STARTTIME (seconds after midnight), names from the COLLECTION.
- CUE sheets: TRACK / TITLE / PERFORMER / INDEX 01 mm:ss:ff -- times already on the recording's clock.
Every format may name each track's file (rekordbox Location, Traktor LOCATION, a CUE FILE per track).

History times are the clock on the DJ's laptop, not the recording's. `align` finds the offset (set
time = history time - offset) from anchors: the tracks the project already knows the place of
(placed by their own file or their SoundCloud waveform, or timed in the pasted list: the anchors the
tracklist already uses) and, in the job, a few of the history's own files found in the set by their
sound (boothsync.trackfiles: where the file's first beat falls in the set, the surest anchor). The
offset most anchors agree on (within AGREE_S, weighted by how sure each is) wins; `confidence` says
how many agreed. With nothing to check against, the first track starts where the music does.

Everything here only reads files.
"""
from __future__ import annotations

import csv
import io
import re
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote, urlparse

import numpy as np
from pydantic import BaseModel

from boothsync.project.models import HistoryAlignment, Track, Tracklist

MAX_BYTES = 50 * 1024 * 1024
MAX_TRACKS = 200
AGREE_S = 30.0  # anchors this close to an offset agree with it (a DJ starts a track up to half a minute before it is heard)
HIGH_ANCHORS = 3
HIGH_SPREAD_S = 20.0
DAY = 86400.0


class HistoryError(ValueError):
    """What is wrong with the file, said for the user."""

    job_error_code = "said"  # boothsync.jobs.failure


class Entry(BaseModel):
    artist: str | None = None
    title: str
    at: float | None = None  # seconds on the history's own clock (relative: only differences count)
    file: str | None = None
    duration_s: float | None = None


class History(BaseModel):
    format: str
    entries: list[Entry]
    clock: str = "wall"  # "wall": the laptop's clock; "recording": the recording's own (CUE)

    @property
    def timed(self) -> bool:
        return bool(self.entries) and all(e.at is not None for e in self.entries)


# ------------------------------------------------------------------ reading

def _text(raw: bytes) -> str:
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", errors="replace")  # one cut off mid-letter still names its tracks
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw[3:].decode("utf-8", errors="replace")
    if len(raw) > 2 and raw[1:2] == b"\x00":  # UTF-16 LE without a BOM
        return raw.decode("utf-16-le", errors="replace")
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("latin-1")


def _file_url(loc: str | None) -> str | None:
    if not loc:
        return None
    if loc.startswith("file:"):
        p = unquote(urlparse(loc).path)
        return p or None
    return loc


_DAY_FIRST = ("%d/%m/%Y %H:%M:%S", "%d/%m/%Y %I:%M:%S %p")
_MONTH_FIRST = ("%m/%d/%Y %H:%M:%S", "%m/%d/%Y %I:%M:%S %p")


def _clocks(column: list[str]) -> list[float | None]:
    """Every time of a history. 05/06 is the fifth of June or the sixth of May by the Mac it was written on: the
    whole column is read the one way that makes sense of the most of it, then the one that makes the shorter set."""
    def fit(times: list[float | None]) -> tuple[int, float]:
        got = [t for t in times if t is not None]
        return -len(got), max(got, default=0.0) - min(got, default=0.0)

    return min(([_clock(s, order) for s in column] for order in (_DAY_FIRST, _MONTH_FIRST)), key=fit)


def _clock(s: str, order: tuple[str, ...] = _DAY_FIRST) -> float | None:
    """Seconds after midnight (or since the date's midnight when a date is there) of a time as DJ
    software writes it."""
    s = s.strip()
    if not s:
        return None
    for fmt in ("%Y/%m/%d %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y/%m/%d %I:%M:%S %p", "%Y-%m-%dT%H:%M:%S", *order):
        try:
            d = datetime.strptime(s, fmt)
            return d.timestamp()
        except ValueError:
            pass
    m = re.match(r"^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([AaPp][Mm])?$", s)
    if not m:
        return None
    h, mi, se = int(m.group(1)), int(m.group(2)), int(m.group(3) or 0)
    if m.group(4):
        h = h % 12 + (12 if m.group(4).lower() == "pm" else 0)
    return float(h * 3600 + mi * 60 + se)


def _unwrap(times: list[float | None]) -> list[float | None]:
    """Times of day that pass midnight keep rising (23:58, 00:03 -> 00:03 + a day)."""
    out, add, last = [], 0.0, None
    for t in times:
        if t is None:
            out.append(None)
            continue
        if last is not None and t + add < last - 6 * 3600 and t < DAY:
            add += DAY
        out.append(t + add)
        last = t + add
    return out


def _in_order(name: str) -> list:
    """A name's sorting key with its numbers read as numbers: "HISTORY 2026-05-01 (10)" comes after "(9)"."""
    return [int(x) if x.isdecimal() else x for x in re.split(r"(\d+)", name)]


def read_rekordbox_xml(text: str, playlist: str | None = None) -> History:
    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        raise HistoryError(f"That rekordbox file can't be read ({exc}).") from None
    tracks = {}
    for t in root.iter("TRACK"):
        if t.get("TrackID") is not None and (t.get("Name") is not None or t.get("Location")):
            tracks[t.get("TrackID")] = t
    by_loc = {t.get("Location"): t for t in tracks.values() if t.get("Location")}
    lists = [n for n in root.iter("NODE") if n.get("Type") == "1"]
    if not lists:
        raise HistoryError("That rekordbox file has no playlists. Export the collection with its history.")
    if playlist:
        chosen = next((n for n in lists if (n.get("Name") or "").casefold() == playlist.casefold()), None)
        if chosen is None:
            raise HistoryError(f"No playlist called “{playlist}” in that file.")
    else:
        hist = [n for n in lists if (n.get("Name") or "").upper().startswith("HISTORY") and len(n.findall("TRACK"))]
        chosen = max(hist, key=lambda n: _in_order(n.get("Name") or "")) if hist else next(
            (n for n in reversed(lists) if len(n.findall("TRACK"))), None)
        if chosen is None:
            raise HistoryError("That rekordbox file's playlists are empty.")
    by_key = by_loc if chosen.get("KeyType") == "1" else tracks
    out = []
    for ref in chosen.findall("TRACK"):
        t = by_key.get(ref.get("Key"))
        if t is None:
            continue
        dur = t.get("TotalTime")
        out.append(Entry(artist=t.get("Artist") or None, title=t.get("Name") or Path(_file_url(t.get("Location")) or "?").stem,
                         file=_file_url(t.get("Location")), duration_s=float(dur) if dur and dur.isdigit() else None))
    return History(format="rekordbox_xml", entries=out)


_TIME_COLS = ("start time", "time played", "played", "start", "played at")


def _col(header: list[str], *names: str) -> int | None:
    low = [h.strip().casefold() for h in header]
    for n in names:
        if n in low:
            return low.index(n)
    return None


def read_rekordbox_txt(text: str) -> History:
    rows = [r for r in csv.reader(io.StringIO(text), delimiter="\t") if any(c.strip() for c in r)]
    if len(rows) < 2:
        raise HistoryError("That text file has no tracks.")
    head = rows[0]
    ti, ar = _col(head, "track title", "title", "name"), _col(head, "artist")
    tm, loc = _col(head, *_TIME_COLS), _col(head, "location", "file", "path")
    if ti is None:
        raise HistoryError("That text file has no “Track Title” column. Export the playlist from rekordbox as text.")
    out, at = [], []
    for r in rows[1:]:
        get = lambda i: r[i].strip() if i is not None and i < len(r) else ""  # noqa: E731
        if not get(ti):
            continue
        out.append(Entry(artist=get(ar) or None, title=get(ti), file=get(loc) or None))
        at.append(get(tm))
    times = _unwrap(_clocks(at))
    for e, t in zip(out, times):
        e.at = t
    return History(format="rekordbox_txt", entries=out)


def read_serato_csv(text: str) -> History:
    rows = [r for r in csv.reader(io.StringIO(text)) if any(c.strip() for c in r)]
    if len(rows) < 2:
        raise HistoryError("That CSV has no tracks.")
    head = rows[0]
    nm, ar, st = _col(head, "name", "title"), _col(head, "artist"), _col(head, "start time", "start")
    loc = _col(head, "location", "file", "path")
    if nm is None or st is None:
        raise HistoryError("That CSV isn't a Serato history (it needs “name” and “start time” columns).")
    out, at = [], []
    for k, r in enumerate(rows[1:]):
        get = lambda i: r[i].strip() if i is not None and i < len(r) else ""  # noqa: E731
        if k == 0 and not get(ar) and len(rows) > 2:  # the session's own row
            continue
        if not get(nm):
            continue
        artist, title = get(ar) or None, get(nm)
        if artist is None and " - " in title:
            artist, title = (x.strip() for x in title.split(" - ", 1))
        out.append(Entry(artist=artist, title=title, file=get(loc) or None))
        at.append(get(st))
    times = _unwrap(_clocks(at))
    for e, t in zip(out, times):
        e.at = t
    return History(format="serato_csv", entries=out)


def _traktor_date(v: str | None) -> float:
    try:
        x = int(v or 0)
        y, m, d = x >> 16, (x >> 8) & 0xFF, x & 0xFF
        return datetime(y, m, d).timestamp() if y > 1900 and 1 <= m <= 12 and 1 <= d <= 31 else 0.0
    except (ValueError, OverflowError, OSError):
        return 0.0


def _traktor_path(loc) -> str | None:
    if loc is None:
        return None
    return (loc.get("DIR") or "").replace("/:", "/") + (loc.get("FILE") or "") or None


def read_traktor_nml(text: str) -> History:
    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        raise HistoryError(f"That Traktor file can't be read ({exc}).") from None
    coll = {}
    for e in root.iter("ENTRY"):
        loc = e.find("LOCATION")
        if loc is None or e.get("TITLE") is None and e.get("ARTIST") is None:
            continue
        key = (loc.get("VOLUME") or "") + (loc.get("DIR") or "") + (loc.get("FILE") or "")
        coll[key] = e
    out = []
    for pl in root.iter("PLAYLIST"):
        for e in pl.findall("ENTRY"):
            pk = e.find("PRIMARYKEY")
            ext = e.find("EXTENDEDDATA")
            if pk is None:
                continue
            src = coll.get(pk.get("KEY") or "")
            if src is None:
                continue
            at = None
            if ext is not None and re.fullmatch(r"\d{1,9}(\.\d+)?", (ext.get("STARTTIME") or "").strip()):
                at = _traktor_date(ext.get("STARTDATE")) + float(ext.get("STARTTIME"))
            dur = (src.find("INFO").get("PLAYTIME") if src.find("INFO") is not None else None)
            out.append(Entry(artist=src.get("ARTIST") or None, title=src.get("TITLE") or Path(_traktor_path(src.find("LOCATION")) or "?").stem,
                             at=at, file=_traktor_path(src.find("LOCATION")),
                             duration_s=float(dur) if dur and dur.replace(".", "", 1).isdigit() else None))
    if not out:
        raise HistoryError("That Traktor file has no played tracks. Pick a file from Traktor's History folder.")
    if all(e.at is not None for e in out):
        out.sort(key=lambda e: e.at)
    return History(format="traktor_nml", entries=out)


_CUE_LINE = re.compile(r'^\s*(\w+)\s+(.*?)\s*$')


def _unquote(s: str) -> str:
    s = s.strip()
    if len(s) >= 2 and s[0] == s[-1] == '"':
        return s[1:-1]
    return s


def read_cue(text: str, base: Path | None = None) -> History:
    out: list[Entry] = []
    cur: dict | None = None
    file_ = None
    for line in text.splitlines():
        m = _CUE_LINE.match(line)
        if not m:
            continue
        cmd, arg = m.group(1).upper(), m.group(2)
        if cmd == "FILE":
            name = _unquote(re.sub(r"\s+(WAVE|MP3|AIFF|BINARY|MOTOROLA|FLAC)$", "", arg, flags=re.I))
            file_ = str((base / name) if base is not None and not Path(name).is_absolute() else name)
        elif cmd == "TRACK":
            if cur is not None:
                out.append(Entry(**cur))
            cur = {"title": "", "artist": None, "at": None, "file": None}
        elif cur is not None and cmd == "TITLE":
            cur["title"] = _unquote(arg)
        elif cur is not None and cmd == "PERFORMER":
            cur["artist"] = _unquote(arg) or None
        elif cur is not None and cmd == "INDEX":
            parts = arg.split()
            if len(parts) == 2 and parts[0] == "01":
                mm = re.match(r"^(\d+):(\d{2}):(\d{2})$", parts[1])
                if mm:
                    cur["file"] = file_
                    cur["at"] = int(mm.group(1)) * 60 + int(mm.group(2)) + int(mm.group(3)) / 75.0
    if cur is not None:
        out.append(Entry(**cur))
    out = [e if e.title else e.model_copy(update={"title": f"Track {i + 1}"}) for i, e in enumerate(out)]
    if not out:
        raise HistoryError("That CUE sheet has no tracks.")
    if len({e.file for e in out if e.file}) > 1:
        # a file per track: each time counts from its own file's start, not the recording's. Only the order is known.
        out = [e.model_copy(update={"at": None}) for e in out]
    else:  # the one file is the recording itself, not the track's
        out = [e.model_copy(update={"file": None}) for e in out]
    return History(format="cue", entries=out, clock="recording")


def read_history(path: Path, playlist: str | None = None) -> History:
    """The history in a file, by its contents (and extension). HistoryError says what's wrong."""
    path = Path(path)
    try:
        if path.stat().st_size > MAX_BYTES:
            raise HistoryError("That file is too big to be a DJ history.")
        raw = path.read_bytes()
    except OSError:
        raise HistoryError("That file can't be opened.") from None
    text = _text(raw)
    head = text.lstrip()[:2000]
    ext = path.suffix.lower()
    if "<DJ_PLAYLISTS" in head:
        h = read_rekordbox_xml(text, playlist)
    elif "<NML" in head:
        h = read_traktor_nml(text)
    elif ext == ".cue" or re.search(r"^\s*TRACK\s+\d+\s+AUDIO", text, re.M | re.I):
        h = read_cue(text, path.parent)
    elif ext == ".csv" or (head.count(",") > head.count("\t") and "start time" in head.casefold()):
        h = read_serato_csv(text)
    elif "\t" in head:
        h = read_rekordbox_txt(text)
    else:
        raise HistoryError("That isn't a DJ history BoothSync reads: rekordbox XML or text, Serato CSV, Traktor NML or a CUE sheet.")
    # the same track loaded twice in a row is one play
    entries: list[Entry] = []
    for e in h.entries[: MAX_TRACKS * 2]:
        if entries and (entries[-1].artist, entries[-1].title) == (e.artist, e.title):
            continue
        entries.append(e)
    if not entries:
        raise HistoryError("That history has no tracks.")
    return h.model_copy(update={"entries": entries[:MAX_TRACKS]})


# ------------------------------------------------------------------ putting it on the set's clock

class Anchor(BaseModel):
    entry: int  # index into the history's entries
    t: float  # where that track starts in the set (master s)
    weight: float  # how sure: 3 its own file found by sound, 2 its file or waveform placed, 1 a listed time
    how: str


def _same(a_artist: str | None, a_title: str, b_artist: str | None, b_title: str) -> bool:
    from boothsync.trackfiles import _tokens

    x, y = _tokens(a_artist, a_title), _tokens(b_artist, b_title)
    if not x or not y:
        return False
    common = len(x & y)
    return common / len(x) >= 0.6 and common / len(y) >= 0.6


def tracklist_anchors(h: History, tl: Tracklist | None) -> list[Anchor]:
    """Anchors from the tracks the project already places: by its own file (where it is first heard),
    its SoundCloud waveform (where the track starts), or the pasted list's own time."""
    if tl is None:
        return []
    out = []
    for i, e in enumerate(h.entries):
        t = next((t for t in tl.tracks if _same(e.artist, e.title, t.artist, t.title)), None)
        if t is None:
            continue
        if t.found_by == "file" and t.heard is not None:
            out.append(Anchor(entry=i, t=float(t.heard[0]), weight=2.0, how="file"))
        elif t.found_by == "waveform" and t.found_t is not None:
            out.append(Anchor(entry=i, t=float(t.found_t), weight=2.0, how="waveform"))
        elif t.t is not None:
            out.append(Anchor(entry=i, t=float(t.t), weight=1.0, how="list"))
    return out


def align(h: History, anchors: list[Anchor], music_start: float = 0.0) -> HistoryAlignment:
    """The offset (set time = history time - offset) most anchors agree on (module docstring)."""
    if not h.timed:
        return HistoryAlignment(format=h.format, timed=False, confidence="low", anchors=0)
    times = [e.at for e in h.entries]
    default = 0.0 if h.clock == "recording" else float(times[0]) - music_start
    cands = [(float(times[a.entry]) - a.t, a.weight) for a in anchors if times[a.entry] is not None]
    if not cands:
        return HistoryAlignment(format=h.format, offset_s=round(default, 3),
                                confidence="medium" if h.clock == "recording" else "low", anchors=0)
    offs = np.array([c for c, _ in cands])
    ws = np.array([w for _, w in cands])
    support = np.array([ws[np.abs(offs - o) <= AGREE_S].sum() for o in offs])
    # the recording's own clock (a CUE sheet) is an anchor in itself
    if h.clock == "recording":
        own = ws[np.abs(offs - default) <= AGREE_S].sum() + 2.0
        if own >= support.max():
            inl = np.abs(offs - default) <= AGREE_S
            spread = float(np.median(np.abs(offs[inl] - default))) if inl.any() else None
            return HistoryAlignment(format=h.format, offset_s=0.0, confidence="high" if inl.sum() >= 1 else "medium",
                                    anchors=int(inl.sum()), spread_s=None if spread is None else round(spread, 1))
    best = offs[int(np.argmax(support))]
    inl = np.abs(offs - best) <= AGREE_S
    # the weighted median of the anchors that agree
    o, w = offs[inl], ws[inl]
    order = np.argsort(o)
    cum = np.cumsum(w[order])
    offset = float(o[order][np.searchsorted(cum, cum[-1] / 2)])
    spread = float(np.median(np.abs(o - offset)))
    n = int(inl.sum())
    strong = any(a.weight >= 3 for a, ok in zip(anchors, inl) if ok)
    if n >= HIGH_ANCHORS and spread <= HIGH_SPREAD_S:
        conf = "high"
    elif n >= 2 or strong:
        conf = "medium"
    else:
        conf = "low"
    return HistoryAlignment(format=h.format, offset_s=round(offset, 3), confidence=conf, anchors=n, spread_s=round(spread, 1))


def to_tracklist(h: History, al: HistoryAlignment, set_end: float | None = None) -> Tracklist:
    """The history as the project's tracklist: each track at its set time (when timed), the tracks
    that finished before the recording started left out (the one playing as it started starts it)."""
    entries = h.entries
    ts: list[float | None] = [None] * len(entries)
    if al.timed and h.timed:
        ts = [float(e.at) - al.offset_s for e in entries]
        first = 0
        for k in range(len(ts)):
            if ts[k] <= 0.0:
                first = k  # the last one started before the recording: playing as it starts
        entries, ts = entries[first:], ts[first:]
        ts[0] = max(0.0, ts[0])
        if set_end is not None:
            keep = [k for k, t in enumerate(ts) if t < set_end]
            entries, ts = [entries[k] for k in keep], [ts[k] for k in keep]
        if not entries:
            raise HistoryError("None of that history's tracks play while this set was recorded.")
    tracks = [Track(artist=(e.artist or None) and e.artist[:120], title=e.title[:200],
                    t=None if t is None else round(t, 2),
                    file_hint=e.file if e.file and Path(e.file).is_file() else None)
              for e, t in zip(entries, ts)]
    return Tracklist(tracks=tracks, source=h.format, complete=True, alignment=al)


def file_start_in_set(set_profile, track_profile, detail: dict) -> float:
    """Where the file's own start (time 0) falls in the set, through the beat alignment of
    boothsync.trackfiles.match_detail (set beat = file beat + offset), extrapolated past either end."""
    sb = np.asarray(set_profile.beats, float)
    tb = np.asarray(track_profile.beats, float)
    k = detail["offset"]  # set beat index of the file's beat 0
    period = float(np.median(np.diff(sb))) if len(sb) > 1 else 0.5
    t_beat0 = float(sb[k]) if 0 <= k < len(sb) else (float(sb[0]) + k * period if k < 0 else float(sb[-1]) + (k - len(sb) + 1) * period)
    file_period = float(np.median(np.diff(tb))) if len(tb) > 1 else period
    return t_beat0 - float(tb[0]) * period / file_period  # the file's first beat sits tb[0] seconds in, at the set's tempo


def audio_anchors(h: History, master: Path, beat_times, progress=None, limit: int = 5) -> list[Anchor]:
    """Up to `limit` of the history's own files found in the set by their sound (boothsync.trackfiles),
    spread over the list: each the surest kind of anchor."""
    from boothsync import trackfiles

    have = [i for i, e in enumerate(h.entries) if e.file and Path(e.file).is_file() and e.at is not None]
    if not have:
        return []
    pick = [have[int(round(k))] for k in np.linspace(0, len(have) - 1, min(limit, len(have)))]
    pick = list(dict.fromkeys(pick))
    say = progress or (lambda f, m: None)
    sp = trackfiles.master_profile(Path(master), np.asarray(beat_times, float))
    out = []
    for n, i in enumerate(pick):
        e = h.entries[i]
        say(n / len(pick), f"Finding {e.title} in the set")
        try:
            tp = trackfiles.track_profile(Path(e.file), sp.bpm, sp.span)
            d = trackfiles.match_detail(sp, tp)
        except ValueError:
            continue
        if d is not None and d["score"] >= trackfiles.MIN_SCORE and d["score"] - d["other"] >= trackfiles.MIN_MARGIN:
            out.append(Anchor(entry=i, t=round(file_start_in_set(sp, tp, d), 2), weight=3.0, how="sound"))
    return out
