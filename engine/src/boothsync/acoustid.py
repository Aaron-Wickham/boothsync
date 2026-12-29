"""Online song lookup through AcoustID (opt-in: off until the user enters their own AcoustID key).

For each song of the set nobody named yet, SAMPLE_S seconds from the middle of it are cut from the
master (ffmpeg, to a temporary WAV that is deleted right after), fingerprinted on this Mac by
Chromaprint's `fpcalc`, and only that fingerprint (a string of numbers, never audio) and its length
are sent to api.acoustid.org with the user's key. An answer scored at least MIN_SCORE names the song
(artist, title, the AcoustID score). BoothSync doesn't install fpcalc: without it the lookup says so
(`FpcalcMissing`) and sends nothing.

AcoustID matches whole recordings best; a stretch of a DJ mix (other tracks blended in, the pitch
moved) is found less often, so a song it can't name is simply left as it was.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from boothsync.media.ffmpeg import TEXT

LOOKUP_URL = "https://api.acoustid.org/v2/lookup"
SAMPLE_S = 20.0
MIN_SCORE = 0.5
TIMEOUT_S = 15.0
MAX_SONGS = 60
GIVE_UP_AFTER = 3  # lookups that fail in a row: the connection or the key, not the song


class LookupError_(RuntimeError):
    """What went wrong, said for the user."""

    job_error_code = "said"  # boothsync.jobs.failure


class FpcalcMissing(LookupError_):
    pass


def fpcalc_path() -> str | None:
    """Chromaprint's fpcalc, if this Mac has it (on the PATH, or where Homebrew puts it)."""
    found = shutil.which("fpcalc")
    if found:
        return found
    for p in ("/opt/homebrew/bin/fpcalc", "/usr/local/bin/fpcalc"):
        if Path(p).is_file():
            return p
    return None


def available(key: str | None) -> dict:
    """{ready, key_set, fpcalc, detail}: whether a lookup would run."""
    fp = fpcalc_path()
    key_set = bool(key and key.strip())
    detail = None
    if not key_set:
        detail = "Enter your AcoustID key in Settings to look songs up online."
    elif fp is None:
        detail = "Looking songs up needs Chromaprint's fpcalc. Install it (brew install chromaprint), then try again."
    return {"ready": key_set and fp is not None, "key_set": key_set, "fpcalc": fp is not None, "detail": detail}


def _run(cmd: list[str], timeout: float) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(cmd, capture_output=True, **TEXT, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        raise LookupError_("That part of the music couldn't be looked up.") from None


def fingerprint(master: Path, start: float, seconds: float = SAMPLE_S, fpcalc: str | None = None) -> tuple[int, str]:
    """(duration s, fingerprint) of `seconds` of the master from `start`."""
    fp = fpcalc or fpcalc_path()
    if fp is None:
        raise FpcalcMissing("Looking songs up needs Chromaprint's fpcalc. Install it (brew install chromaprint), then try again.")
    with tempfile.TemporaryDirectory(prefix="boothsync-fp-") as d:
        wav = Path(d) / "sample.wav"
        cut = _run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-ss", f"{max(0.0, start):.3f}",
                    "-t", f"{seconds:.3f}", "-i", str(master), "-vn", "-ac", "2", "-ar", "44100", str(wav)], 120)
        if cut.returncode != 0 or not wav.is_file():
            raise LookupError_("BoothSync couldn't read that part of the music.")
        out = _run([fp, "-json", "-length", str(int(seconds) + 1), str(wav)], 60)
    if out.returncode != 0:
        raise LookupError_("That part of the music couldn't be looked up.")
    try:
        data = json.loads(out.stdout)
        return int(round(float(data["duration"]))), str(data["fingerprint"])
    except (ValueError, KeyError, TypeError):
        raise LookupError_("fpcalc gave an answer BoothSync can't read.") from None


def lookup(key: str, duration: int, fp: str, timeout: float = TIMEOUT_S) -> dict | None:
    """The best recording AcoustID names for a fingerprint: {artist, title, score, id}, or None."""
    body = urllib.parse.urlencode({"client": key, "meta": "recordings", "duration": str(duration),
                                   "fingerprint": fp, "format": "json"}).encode()
    req = urllib.request.Request(LOOKUP_URL, data=body, headers={"User-Agent": "BoothSync",
                                                                 "Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = json.loads(r.read(2_000_000))
    except urllib.error.HTTPError as e:
        raise LookupError_("AcoustID said no to that key. Check it in Settings." if e.code in (400, 401, 403)
                           else f"AcoustID said no ({e.code}). Try again later.") from None
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        raise LookupError_("Couldn't reach AcoustID. Check the connection and try again.") from None
    if not isinstance(data, dict):
        raise LookupError_("AcoustID sent something BoothSync couldn't read. Try again later.")
    if data.get("status") != "ok":
        msg = (data.get("error") or {}).get("message") or "unknown error"
        if "key" in msg.lower():
            raise LookupError_("AcoustID said no to that key. Check it in Settings.")
        raise LookupError_(f"AcoustID couldn't look that up ({msg}).")
    best = None
    for res in data.get("results") or []:
        score = float(res.get("score") or 0.0)
        for rec in res.get("recordings") or []:
            title = rec.get("title")
            if not title:
                continue
            artists = rec.get("artists") or []
            artist = " & ".join(a.get("name", "") for a in artists if a.get("name")) or None
            if best is None or score > best["score"]:
                best = {"artist": artist, "title": str(title)[:200], "score": round(score, 3), "id": rec.get("id")}
    return best if best is not None and best["score"] >= MIN_SCORE else None


def identify_songs(master: Path, songs: list[tuple[str, float, float]], key: str, progress=None,
                   fpcalc: str | None = None) -> list[dict]:
    """For each (song id, start, end): {song_id, start, end, found: {...} | None, error?}. Only songs
    at least SAMPLE_S long are looked up; each sample is taken from the song's middle. One that fails says
    why in `error` and the rest go on; LookupError_ when every one of them failed."""
    if not key or not key.strip():
        raise LookupError_("Enter your AcoustID key in Settings to look songs up online.")
    fp_bin = fpcalc or fpcalc_path()
    if fp_bin is None:
        raise FpcalcMissing("Looking songs up needs Chromaprint's fpcalc. Install it (brew install chromaprint), then try again.")
    say = progress or (lambda f, m: None)
    out: list[dict] = []
    first: LookupError_ | None = None
    in_a_row = 0
    todo = [s for s in songs if s[2] - s[1] >= SAMPLE_S][:MAX_SONGS]
    for n, (sid, a, b) in enumerate(todo):
        say(n / max(1, len(todo)), f"Looking up song {n + 1} of {len(todo)}")
        mid = (a + b) / 2
        song = {"song_id": sid, "start": a, "end": b, "found": None}
        try:
            dur, fp = fingerprint(master, mid - SAMPLE_S / 2, SAMPLE_S, fp_bin)
            song["found"] = lookup(key.strip(), dur, fp)
            in_a_row = 0
        except LookupError_ as exc:  # this song's: the names found for the others are kept
            first, song["error"] = first or exc, str(exc)
            in_a_row += 1
        out.append(song)
        if in_a_row >= GIVE_UP_AFTER:
            break
    if first is not None and all("error" in s for s in out):
        raise first
    say(1.0, "Looked up")
    return out
