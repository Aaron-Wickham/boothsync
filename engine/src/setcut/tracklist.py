"""The set's tracklist: what was played, in order (optional; the user's own list).

A tracklist tells the analysis how many songs there are and what they are called. `parse_text`
reads a pasted list, one track per line: "Artist - Title" (also "–", "—"), with an optional
leading number ("1.", "01)", "#3") and an optional time ("12:34", "1:02:03", "[12:34]") where the
track starts in the set. `fetch_soundcloud` reads the track names of a public SoundCloud playlist
(set) page; SoundCloud puts only the first few tracks' names in the page, so the rest come back
as "Track n" placeholders with `complete` False.

How the analysis uses it (setcut.analysis.effective): with times on every track, the songs start
at those times (snapped to downbeats); without, the set is cut into exactly that many songs by
how they sound (structure.song_bounds_k). The songs then take the tracks' names, in order, when
there are as many songs as tracks.
"""
from __future__ import annotations

import html
import json
import re
import urllib.error
import urllib.request

from setcut.project.models import Track, Tracklist

MAX_TRACKS = 200
MAX_TEXT = 40_000
_TIME = r"(?:(\d{1,2}):)?(\d{1,2}):(\d{2})"
_LEAD = re.compile(r"^\s*(?:#?\d{1,3}\s*[.)\]:-]\s+|#\d{1,3}\s+)")
_TIME_AT = re.compile(r"^\s*[\[(]?" + _TIME + r"[\])]?\s*[-–—|.]?\s*")
_SEP = re.compile(r"\s+[-–—]\s+")


class TracklistError(ValueError):
    pass


def _secs(h: str | None, m: str, s: str) -> float:
    return int(h or 0) * 3600 + int(m) * 60 + int(s)


def parse_line(line: str) -> Track | None:
    s = line.strip()
    if not s or s.startswith(("//", "#!")):
        return None
    t = None
    for _ in range(2):  # "1. 12:34 Artist - Title" or "12:34 1. Artist - Title"
        m = _TIME_AT.match(s)
        if m and (m.group(1) or len(m.group(2)) <= 2) and m.end() < len(s):
            t = _secs(m.group(1), m.group(2), m.group(3))
            s = s[m.end():]
        s = _LEAD.sub("", s, count=1)
    s = s.strip(" \t-–—|")
    if not s:
        return None
    parts = _SEP.split(s, maxsplit=1)
    if len(parts) == 2 and parts[0].strip() and parts[1].strip():
        return Track(artist=parts[0].strip()[:120], title=parts[1].strip()[:200], t=t)
    return Track(artist=None, title=s[:200], t=t)


def parse_text(text: str) -> list[Track]:
    if len(text) > MAX_TEXT:
        raise TracklistError("That list is too long. Paste one track per line.")
    tracks = [x for x in (parse_line(l) for l in text.splitlines()) if x is not None]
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


def tracks_from_hydration(page: str) -> tuple[list[Track], bool, str | None]:
    """(tracks, complete, playlist title) from a SoundCloud set page's hydration data."""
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
    out, complete = [], True
    for i, t in enumerate(pl["tracks"][:MAX_TRACKS]):
        title = (t or {}).get("title") if isinstance(t, dict) else None
        if not title:
            complete = False
            out.append(Track(artist=None, title=f"Track {i + 1}"))
            continue
        meta = t.get("publisher_metadata") or {}
        artist = meta.get("artist") or (t.get("user") or {}).get("username")
        title = html.unescape(str(title))
        # a title that already reads "Artist - Title" keeps its own artist
        parsed = parse_line(title)
        if parsed is not None and parsed.artist:
            out.append(Track(artist=parsed.artist, title=parsed.title))
        else:
            out.append(Track(artist=str(artist)[:120] if artist else None, title=title[:200]))
    if not out:
        raise TracklistError("That playlist has no tracks.")
    return out, complete, pl.get("title")


def fetch_soundcloud(url: str, timeout: float = 10.0) -> tuple[list[Track], bool]:
    url = url.strip()
    if not is_soundcloud_set(url):
        raise TracklistError("Paste a SoundCloud playlist link (soundcloud.com/…/sets/…), or the list itself.")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (Macintosh) MultiCut"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            page = r.read(4_000_000).decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        raise TracklistError("SoundCloud couldn't find that playlist. Is it public?" if e.code == 404
                             else f"SoundCloud said no ({e.code}). Paste the list instead.") from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise TracklistError("Couldn't reach SoundCloud. Check the connection, or paste the list instead.") from None
    tracks, complete, _ = tracks_from_hydration(page)
    return tracks, complete


def make_tracklist(text: str | None, url: str | None) -> Tracklist:
    """A Tracklist from pasted text or a SoundCloud link (TracklistError with what to do instead)."""
    if text and text.strip():
        stripped = text.strip()
        if is_soundcloud_set(stripped) and "\n" not in stripped:
            url = stripped
        else:
            return Tracklist(tracks=parse_text(text), source="paste", complete=True)
    if url and url.strip():
        tracks, complete = fetch_soundcloud(url)
        return Tracklist(tracks=tracks, source=url.strip(), complete=complete)
    raise TracklistError("Paste the tracklist, or a SoundCloud playlist link.")
