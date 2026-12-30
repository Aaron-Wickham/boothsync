"""The set's tracklist: what was played, in order (optional; the user's own list).

A tracklist tells the analysis how many songs there are and what they are called. `parse_text`
reads a pasted list, one track per line: "Artist - Title" (also "–", "—"), with an optional
leading number ("1.", "01)", "#3") and an optional time ("12:34", "1:02:03", "[12:34]") where the
track starts in the set. `fetch_soundcloud` reads the track names of a public SoundCloud playlist
(set) page; SoundCloud puts only the first few tracks' names in the page, so the rest come back
as "Track n" placeholders with `complete` False.

A track read from SoundCloud also brings its length and its public waveform (a peak level per
1/1800 of the track). `locate` finds each such track in the set by sliding the shape of its
waveform (its middle 60 %: a DJ trims intros and outros) along the master's level (RMS) at one
value per second, at tempos from -8 % to +8 %; the best match is kept when it is clearly better than the
next one elsewhere. Playlists are not always in play order, so this is where each song's name
comes from (boothsync.analysis.effective names a song after the found track that covers most of it).

How the analysis uses it (boothsync.analysis.effective): with times on every track, the songs start
at those times (snapped to downbeats); without, the set is cut into exactly that many songs by
how they sound (structure.song_bounds_k); with times on some (an "ID - ID" line has none), the
timed tracks start where the list says and the stretches between them are cut by sound into the
songs of the untimed ones. Songs are named from the tracks found there, the rest
in list order.
"""
from __future__ import annotations

import html
import json
import re
import urllib.error
import urllib.request

import numpy as np

from boothsync import soundcloud
from boothsync.project.models import Track, Tracklist, track_name

MAX_TRACKS = 200
MAX_TEXT = 40_000
_TIME = r"(?:(\d{1,2}):)?(\d{1,3}):(\d{2})"  # h:mm:ss, or minutes alone past 99 ("100:05")
_LEAD = re.compile(r"^\s*(?:#?\d{1,3}\s*[.)\]:-]\s+|#\d{1,3}\s+)")
_TIME_AT = re.compile(r"^\s*[\[(]?" + _TIME + r"[\])]?\s*[-–—|.]?\s*")
_SEP = re.compile(r"\s+[-–—]\s+")


class TracklistError(ValueError):
    pass


def _secs(h: str | None, m: str, s: str) -> float:
    return int(h or 0) * 3600 + int(m) * 60 + int(s)


_NUMBER_DASH = re.compile(r"^\s*(\d{1,3})\s*[-–—]\s+")


def _numbered(s: str, place: int | None) -> re.Match | None:
    """The number a line of the list starts with. "311 - Amber" is an artist and a title, unless it is the 311th line."""
    m = _LEAD.match(s)
    dash = _NUMBER_DASH.match(s)
    if m is not None and dash is not None and int(dash.group(1)) != place and not _SEP.search(s[dash.end():]):
        return None
    return m


def parse_line(line: str, place: int | None = None) -> Track | None:
    """One line of a list; `place`: which track of the list it is, from 1."""
    s = line.strip()
    if not s or s.startswith(("//", "#!")):
        return None
    t = None
    number = False
    for _ in range(2):  # "1. 12:34 Artist - Title" or "12:34 1. Artist - Title"
        m = _TIME_AT.match(s)
        if m and (not m.group(1) or len(m.group(2)) <= 2):
            if m.end() == len(s):
                return None  # a time and nothing else names no track
            t = _secs(m.group(1), m.group(2), m.group(3))
            s = s[m.end():]
        if not number and (m := _numbered(s, place)) is not None:
            number, s = True, s[m.end():]
    s = s.strip(" \t-–—|")
    if not s:
        return None
    parts = _SEP.split(s, maxsplit=1)
    if len(parts) == 2 and parts[0].strip() and parts[1].strip():
        return Track(artist=parts[0].strip()[:120], title=parts[1].strip()[:200], t=t)
    return Track(artist=None, title=s[:200], t=t)


# what an upload adds to a song's name, and no mix is called
_PROMO = (r"(?:(?:out\s+now|free\s+(?:download|dl)|buy\s*=\s*free(?:\s+(?:download|dl))?|premiere|exclusive|remapped|"
          r"(?:full\s+)?preview|snippet|official\s+(?:audio|video|visuali[sz]er))(?:\s+(?:on|via|at|from)\s+[^\[\]()]+)?)")
_LABEL = r"(?:records|recordings|music\s+group|label)"
# in brackets at the end: "[FREE DL]", "(Out Now)", a label's name or number ("[Cold Plate Records]", "[CPR012]")
_PROMO_TAG = re.compile(rf"\s*(?:\[\s*(?:{_PROMO}|[^\[\]]*\b{_LABEL}|(?-i:[A-Z]{{2,8}}-?\d{{2,4}}))\s*[!.*]*\s*\]|\(\s*{_PROMO}\s*[!.*]*\s*\))\s*$", re.I)
# on its own at the end: after a bracket or a mark. After a plain word it can be the song's ("Get Out Now")
_PROMO_END = re.compile(rf"(?:(?<=[\])])\s*|\s+[-–—|/*•~:]+\s*|\s*[|*•]+\s*){_PROMO}[\s!.*]*$", re.I)
_PROMO_ONLY = re.compile(rf"{_PROMO}[\s!.*]*", re.I)
_FREE_END = re.compile(r"\s+free\s+(?:download|dl)[\s!.*]*$", re.I)
_MIX_WORD = re.compile(r"\b(?:(?:re)?mix(?:ed)?|edit|dub|version|live|rework|bootleg|vip|instrumental|acapella|remaster(?:ed)?|"
                       r"original|extended|radio|club|intro|outro|interlude|reprise|part|pt|vol|flip|mashup)\b", re.I)
_SEVERAL = re.compile(r"\s(?:&|x|vs\.?|feat\.?|ft\.?)\s|,\s", re.I)
_IS_LABEL = re.compile(rf"\b{_LABEL}$", re.I)


def clean_name(artist: str | None, title: str) -> tuple[str | None, str]:
    """A track file's artist and title without what its upload added: words like "Out Now" and "[FREE DL]" at the
    end, double spaces, and a label where the artist goes ("Cold Plate Records" / "Perry Nolan - Turn It Down").
    What could be the song's own stays: a mix in brackets, and any other artist whose title has a dash in it."""
    title = " ".join(title.split())
    artist = " ".join(artist.split()) or None if artist else None
    while True:
        shorter = title
        for ends in (_PROMO_TAG, _PROMO_END, _FREE_END):
            shorter = ends.sub("", shorter).rstrip()
        if shorter == title or not re.search(r"\w", shorter):
            break
        title = shorter
    if artist:
        head, tail = (*_SEP.split(title, maxsplit=1), "")[:2]
        # a label by its name, or in capitals over a title that starts with several people's names
        label = _IS_LABEL.search(artist) or (artist.isupper() and not head.isupper() and _SEVERAL.search(head))
        if label and head and tail and not _MIX_WORD.search(re.sub(r"[\[(].*", "", tail)) and not _PROMO_ONLY.fullmatch(tail):
            return head, tail
    return artist, title


def parse_text(text: str) -> list[Track]:
    if len(text) > MAX_TEXT:
        raise TracklistError("That list is too long. Paste one track per line.")
    tracks: list[Track] = []
    for line in text.splitlines():
        if (track := parse_line(line, len(tracks) + 1)) is not None:
            tracks.append(track)
    if not tracks:
        raise TracklistError("No tracks found. Paste one track per line, like “Artist - Title”.")
    if len(tracks) > MAX_TRACKS:
        raise TracklistError(f"That's {len(tracks)} tracks; a set can have at most {MAX_TRACKS}.")
    return tracks


# ------------------------------------------------------------------ SoundCloud

_SC = re.compile(r"^https?://(?:www\.|m\.)?soundcloud\.com/[^/\s]+/sets/[^/\s?#]+", re.I)
_HYDRATION = re.compile(r"window\.__sc_hydration\s*=\s*(\[.*?\]);\s*</script>", re.S)


def is_soundcloud_set(url: str) -> bool:
    return bool(_SC.match(url.strip()))


def tracks_from_hydration(page: str) -> tuple[list[Track], bool, str | None, list[str | None]]:
    """(tracks, complete, playlist title, each track's waveform image URL) from a SoundCloud set
    page's hydration data."""
    m = _HYDRATION.search(page)
    if not m:
        raise TracklistError("SoundCloud didn't share that playlist's tracks. Is it public? You can paste the list instead.")
    try:
        data = json.loads(m.group(1))
    except ValueError:
        raise TracklistError("SoundCloud's page couldn't be read. Paste the list instead.") from None
    pl = next((d.get("data") for d in data if isinstance(d, dict) and d.get("hydratable") == "playlist"), None)
    if not isinstance(pl, dict) or not isinstance(pl.get("tracks"), list):
        raise TracklistError("That link isn't a SoundCloud playlist. Paste the list instead.")
    out, complete, waves = [], True, []
    for i, t in enumerate(pl["tracks"][:MAX_TRACKS]):
        title = (t or {}).get("title") if isinstance(t, dict) else None
        if not title:
            complete = False
            out.append(Track(artist=None, title=f"Track {i + 1}"))
            waves.append(None)
            continue
        meta = t.get("publisher_metadata") or {}
        artist = meta.get("artist") or (t.get("user") or {}).get("username")
        title = html.unescape(str(title))
        ms = t.get("full_duration") or t.get("duration")
        dur = round(ms / 1000, 3) if isinstance(ms, (int, float)) and ms > 0 else None
        # a title that already reads "Artist - Title" keeps its own artist
        parsed = parse_line(title)
        if parsed is not None and parsed.artist:
            out.append(Track(artist=parsed.artist, title=parsed.title, duration_s=dur))
        else:
            out.append(Track(artist=str(artist)[:120] if artist else None, title=title[:200], duration_s=dur))
        waves.append(t.get("waveform_url"))
    if not out:
        raise TracklistError("That playlist has no tracks.")
    return out, complete, pl.get("title"), waves


def track_from_api(t: dict, timeout: float = 10.0) -> tuple[Track, str | None]:
    """A Track (and its waveform image URL) from a SoundCloud API track object. A Go+ track
    the API gives only as a 30-second preview takes its whole length from its public page: the
    waveform covers the whole track, so the length must too (or it can't be found in the set)."""
    title = html.unescape(str(t.get("title") or "Untitled"))
    artist = t.get("metadata_artist") or (t.get("publisher_metadata") or {}).get("artist") or (t.get("user") or {}).get("username")
    ms = t.get("full_duration") or t.get("duration")
    dur = round(ms / 1000, 3) if isinstance(ms, (int, float)) and ms > 0 else None
    if dur is not None and abs(dur - PREVIEW_S) < 0.5 and t.get("permalink_url"):
        dur = full_duration(str(t["permalink_url"]), timeout)  # None: unknown, so it isn't matched
    parsed = parse_line(title)
    if parsed is not None and parsed.artist:
        return Track(artist=parsed.artist, title=parsed.title, duration_s=dur), t.get("waveform_url")
    return Track(artist=str(artist)[:120] if artist else None, title=title[:200], duration_s=dur), t.get("waveform_url")


PREVIEW_S = 30.0  # SoundCloud reports a Go+ track (to a key without Go+) as a 30-second preview


def full_duration(permalink: str, timeout: float = 10.0) -> float | None:
    """A track's whole length from its public page (the API gives a Go+ track's preview length)."""
    try:
        req = urllib.request.Request(permalink.split("?")[0], headers={"User-Agent": "Mozilla/5.0 (Macintosh) BoothSync"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            page = r.read(4_000_000).decode("utf-8", errors="replace")
        m = _HYDRATION.search(page)
        snd = next((d.get("data") for d in json.loads(m.group(1)) if isinstance(d, dict) and d.get("hydratable") == "sound"), None) if m else None
        ms = (snd or {}).get("full_duration") or (snd or {}).get("duration")
        return round(ms / 1000, 3) if isinstance(ms, (int, float)) and ms / 1000 > PREVIEW_S + 1 else None
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return None


def _with_waveforms(pairs: list[tuple[Track, str | None]], timeout: float) -> list[Track]:
    for tr, url_ in pairs:
        if url_ and tr.duration_s:
            tr.waveform = fetch_waveform(url_, timeout)
    return [tr for tr, _ in pairs]


def fetch_soundcloud(url: str, timeout: float = 10.0) -> tuple[list[Track], bool]:
    """A playlist's tracks: every one through the official API when SoundCloud is connected
    (boothsync.soundcloud), else the few the public page names."""
    url = url.strip()
    if not is_soundcloud_set(url):
        raise TracklistError("Paste a SoundCloud playlist link (soundcloud.com/…/sets/…), or the list itself.")
    if soundcloud.status()["connected"]:
        try:
            items = soundcloud.playlist_tracks(url)
        except soundcloud.SoundCloudError as exc:
            raise TracklistError(str(exc)) from None
        if not items:
            raise TracklistError("That playlist has no tracks.")
        return _with_waveforms([track_from_api(t) for t in items[:MAX_TRACKS]], timeout), True
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (Macintosh) BoothSync"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            page = r.read(4_000_000).decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        raise TracklistError("SoundCloud couldn't find that playlist. Is it public?" if e.code == 404
                             else f"SoundCloud said no ({e.code}). Paste the list instead.") from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise TracklistError("Couldn't reach SoundCloud. Check the connection, or paste the list instead.") from None
    tracks, complete, _, waves = tracks_from_hydration(page)
    return _with_waveforms(list(zip(tracks, waves)), timeout), complete


_SC_TRACK = re.compile(r"^https?://(?:www\.|m\.)?soundcloud\.com/[^/\s]+/(?!sets/)[^/\s?#]+/?(?:\?\S*)?$", re.I)


def is_soundcloud_track(url: str) -> bool:
    return bool(_SC_TRACK.match(url.strip()))


def fetch_track_links(links: list[str], timeout: float = 10.0) -> list[Track]:
    """One Track per SoundCloud track link, in the order pasted: through the API when connected,
    else from each track's public page."""
    pairs = []
    for link in links[:MAX_TRACKS]:
        if soundcloud.status()["connected"]:
            try:
                t = soundcloud.resolve(link)
            except soundcloud.SoundCloudError as exc:
                raise TracklistError(f"{link}: {exc}") from None
            pairs.append(track_from_api(t))
            continue
        req = urllib.request.Request(link.split("?")[0], headers={"User-Agent": "Mozilla/5.0 (Macintosh) BoothSync"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                page = r.read(4_000_000).decode("utf-8", errors="replace")
        except (urllib.error.URLError, TimeoutError, OSError):
            raise TracklistError(f"Couldn't read {link}. Is it public?") from None
        m = _HYDRATION.search(page)
        data = json.loads(m.group(1)) if m else []
        snd = next((d.get("data") for d in data if isinstance(d, dict) and d.get("hydratable") == "sound"), None)
        if not isinstance(snd, dict):
            raise TracklistError(f"Couldn't read {link}. Is it a public SoundCloud track?")
        pairs.append(track_from_api(snd))
    return _with_waveforms(pairs, timeout)


def fetch_waveform(png_url: str, timeout: float = 10.0) -> list[int] | None:
    """The public waveform of a SoundCloud track (its .json twin of the waveform image), or None."""
    url = re.sub(r"\.png$", ".json", png_url)
    if not re.match(r"^https://wave\.sndcdn\.com/[\w-]+_m\.json$", url):
        return None
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "BoothSync"}), timeout=timeout) as r:
            data = json.loads(r.read(1_000_000))
        samples = data.get("samples")
        return [int(x) for x in samples][:4000] if isinstance(samples, list) and len(samples) >= 100 else None
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return None


# ------------------------------------------------------------------ locating tracks in the set

ENV_RATE = 1.0  # master level samples per second
LOCATE_SR = 4000  # the master is decoded at this rate to measure its level
LOCATE_STRETCH = np.arange(0.92, 1.0801, 0.01)  # track time per set second: DJ tempo -8 % .. +8 %
LOCATE_MIDDLE = (0.2, 0.8)  # the part of the track compared (a DJ trims intros and outros)
LOCATE_MIN = 0.6  # a match at least this alike ...
LOCATE_MARGIN = 0.05  # ... and this much better than its best match elsewhere (> 2 min away)
OVERLAP_MAX = 0.5  # two found tracks may overlap by at most this share of the shorter one (a blend)
# second pass: the tracks left are looked for only in the gaps the found ones leave (a fit at most
# FREE_MAX covered), where fewer places compete; one is kept when it is this alike and this much
# better than its next fit there (more than GAP_AWAY_S away), the best first, gaps updated each time
FREE_MAX = 0.25
GAP_MIN = 0.7
GAP_MARGIN = 0.05
GAP_AWAY_S = 60.0


def master_envelope(audio: np.ndarray, sr: int) -> np.ndarray:
    """The master's level (RMS) per 1/ENV_RATE s. Not its peak: a mastered or limited recording
    peaks at full scale every second, breakdowns included, so the peak has no shape to match; the
    RMS still falls where the arrangement thins, as the track's own waveform does."""
    hop = int(sr / ENV_RATE)
    n = len(audio) // hop
    if not n:
        return np.zeros(0)
    return np.sqrt(np.mean(np.square(audio[: n * hop].astype(np.float64)).reshape(n, hop), axis=1))


def _match(env: np.ndarray, track: Track, covered: np.ndarray | None = None,
           away_s: float = 120.0) -> tuple[float, float, float, float] | None:
    """(start, end, score, best score more than `away_s` away) of the track's best fit in `env`,
    or None. With `covered` (a bool per env sample), a fit whose compared part is more than
    FREE_MAX covered is not considered: the gaps the found tracks leave."""
    if not track.waveform or not track.duration_s or len(env) < 30:
        return None
    w = np.asarray(track.waveform, float)
    tt = np.arange(len(w)) * track.duration_s / len(w)
    n = len(env)
    csum, csq = np.concatenate([[0.0], np.cumsum(env)]), np.concatenate([[0.0], np.cumsum(env * env)])
    ccov = np.concatenate([[0.0], np.cumsum(covered.astype(float))]) if covered is not None else None
    curve = np.full(n, -1.0)  # best score by start second
    span = np.zeros(n)
    for k in LOCATE_STRETCH:
        L = int(track.duration_s / k * ENV_RATE)
        if L < 20:
            continue
        trk = np.interp(np.arange(L) * k / ENV_RATE, tt, w)
        a, b = int(L * LOCATE_MIDDLE[0]), int(L * LOCATE_MIDDLE[1])
        seg = trk[a:b]
        m = len(seg)
        if m < 10 or m >= n:
            continue
        seg = (seg - seg.mean()) / (seg.std() + 1e-9)
        dots = np.correlate(env, seg, mode="valid")  # sum over the window of env * seg
        mu = (csum[m:] - csum[:-m]) / m
        sd = np.sqrt(np.maximum((csq[m:] - csq[:-m]) / m - mu * mu, 0.0)) + 1e-9
        score = dots / (m * sd)  # Pearson: seg is centred, so the window's mean drops out
        if ccov is not None:
            score = np.where((ccov[m:] - ccov[:-m]) / m > FREE_MAX, -1.0, score)
        starts = np.arange(len(score)) - a
        # the starts before the set's own are all its first second: the best of them stands for it, and what
        # the set holds of the track is what is left of it
        ok = (starts > 0) & (starts < n)
        ok[int(np.argmax(np.where(starts <= 0, score, -2.0)))] = True
        idx = np.clip(starts, 0, n - 1)
        better = ok & (score > curve[idx])
        curve[idx[better]] = score[better]
        span[idx[better]] = (L + np.minimum(starts[better], 0)) / ENV_RATE
    i = int(np.argmax(curve))
    if curve[i] <= -1:
        return None
    away = np.abs(np.arange(n) - i) > away_s * ENV_RATE
    second = float(curve[away].max()) if away.any() else -1.0
    start = (i - 0) / ENV_RATE
    return start, start + float(span[i]), float(curve[i]), second


def locate(tracks: list[Track], env: np.ndarray) -> list[Track]:
    """The tracks with `found_*` set where each was clearly found in the set (see the module
    docstring); the most alike first, and none overlapping one already placed by more than
    OVERLAP_MAX of the shorter."""
    # a track found by its own file (boothsync.trackfiles) keeps its place: it is surer than any waveform
    out = [t.model_copy() if t.found_by == "file" else
           t.model_copy(update={"found_t": None, "found_end": None, "found_score": None, "found_by": None,
                                "found_margin": None, "heard_spans": []}) for t in tracks]
    hits = []
    for i, t in enumerate(out):
        if t.found_by == "file":
            continue
        r = _match(env, t)
        if r is not None and r[2] >= LOCATE_MIN and r[2] - r[3] >= LOCATE_MARGIN:
            hits.append((r[2], i, r[0], r[1], r[3]))
    placed: list[tuple[float, float]] = [(t.found_t, t.found_end) for t in out
                                         if t.found_by == "file" and t.found_t is not None and t.found_end is not None]

    def place(i: int, s: float, e: float, score: float, other: float) -> None:
        placed.append((s, e))
        out[i].found_t, out[i].found_end, out[i].found_score = round(max(0.0, s), 2), round(e, 2), round(score, 3)
        out[i].found_by = "waveform"
        out[i].found_margin = round(score - max(other, 0.0), 3)  # how much better than its best fit elsewhere
        out[i].heard_spans = [(out[i].found_t, out[i].found_end)]

    for score, i, s, e, other in sorted(hits, reverse=True):
        clash = any(min(e, z) - max(s, a) > OVERLAP_MAX * min(e - s, z - a) for a, z in placed)
        if not clash:
            place(i, s, e, score, other)
    # second pass: the rest, in the gaps
    while placed:
        covered = np.zeros(len(env), bool)
        for s, e in placed:
            covered[int(max(0, s) * ENV_RATE):int(e * ENV_RATE)] = True
        best = None
        for i, t in enumerate(out):
            if t.found_t is not None:
                continue
            r = _match(env, t, covered, GAP_AWAY_S)
            if r is not None and r[2] >= GAP_MIN and r[2] - r[3] >= GAP_MARGIN and (best is None or r[2] > best[1][2]):
                best = (i, r)
        if best is None:
            break
        i, (s, e, score, other) = best
        place(i, s, e, score, other)
    return out


def make_tracklist(text: str | None, url: str | None) -> Tracklist:
    """A Tracklist from pasted text or a SoundCloud link (TracklistError with what to do instead)."""
    if text and text.strip():
        stripped = text.strip()
        lines = [l.strip() for l in stripped.splitlines() if l.strip()]
        if is_soundcloud_set(stripped) and "\n" not in stripped:
            url = stripped
        elif lines and all(is_soundcloud_track(l) for l in lines):
            return Tracklist(tracks=fetch_track_links(lines), source="links", complete=True)
        else:
            return Tracklist(tracks=parse_text(text), source="paste", complete=True)
    if url and url.strip():
        tracks, complete = fetch_soundcloud(url)
        return Tracklist(tracks=tracks, source=url.strip(), complete=complete)
    raise TracklistError("Paste the tracklist, or a SoundCloud playlist link.")


_BLANK = Track(title="")
# what a track brought from SoundCloud or its own file (boothsync.trackfiles), and where it was found
KEPT_FIELDS = ("duration_s", "waveform", "found_t", "found_end", "found_score", "found_by", "file", "heard",
               "drops", "drop_hints", "sung", "vocals_checked", "found_margin", "heard_spans", "file_hint", "rekordbox")


def _key(t: Track) -> str:
    """A track as the list names it ("NOVA – Night Bus Dub" and "NOVA - NOVA - Night Bus Dub" are one)."""
    return track_name(t.artist, t.title).casefold()


def _unlisted(not_found: list[Track], tracks: list[Track]) -> list[Track]:
    """The files that weren't found, less those the list now names itself."""
    listed = {_key(t) for t in tracks}
    return [t for t in not_found if _key(t) not in listed]


def keep_waveforms(new: Tracklist, old: Tracklist | None) -> Tracklist:
    """`new` with each track's SoundCloud length and waveform, its file and where it was found
    (KEPT_FIELDS) carried over from `old` when the same artist and title are there: editing a list
    as text, even unchanged, keeps what its tracks brought and where they play."""
    if old is None:
        return new
    by: dict = {}
    for t in [*old.tracks, *old.not_found]:
        by.setdefault(_key(t), t)
    tracks = []
    for t in new.tracks:
        o = by.get(_key(t))
        # each field the new track hasn't brought itself (a fresh SoundCloud read brings its waveform)
        keep = {k: getattr(o, k) for k in KEPT_FIELDS if getattr(t, k) == getattr(_BLANK, k)} if o else {}
        tracks.append(t.model_copy(update=keep, deep=True) if keep else t)
    return new.model_copy(update={"tracks": tracks, "not_found": _unlisted(old.not_found, tracks)})


def merge_found(current: Tracklist, found: Tracklist) -> Tracklist:
    """`current` with what `found` (a finding of the track files, boothsync.trackfiles) says about each
    of its tracks that has a file there, by artist and title: the list changed while the files were
    being found, so the finding goes onto the list as it is now."""
    by = {_key(t): t for t in found.tracks if t.file}
    tracks = []
    for t in current.tracks:
        o = by.get(_key(t))
        keep = {k: getattr(o, k) for k in KEPT_FIELDS if k not in ("duration_s", "waveform")} if o else {}
        tracks.append(t.model_copy(update=keep, deep=True) if keep else t)
    return current.model_copy(update={"tracks": tracks, "not_found": _unlisted(found.not_found, tracks)})
