"""SoundCloud's official API, with the user's own key (Artist Pro accounts can create one).

The key (client id and secret) is kept in `app_dir()/soundcloud.json`, readable by this user only,
with the current access token so a restart doesn't spend another (SoundCloud allows 50 tokens per
12 hours per app). The secret never leaves the engine: `status()` says only whether a key is set.

Client Credentials flow (developers.soundcloud.com/docs/api/guide):
- token: POST https://secure.soundcloud.com/oauth/token, `Authorization: Basic base64(id:secret)`,
  form `grant_type=client_credentials`; about an hour, then a new one.
- calls: `Authorization: OAuth <token>`; GET /resolve?url=… turns a soundcloud.com link into its
  object; GET /playlists/{urn}/tracks?linked_partitioning=true pages through every track
  (`next_href`), `access=playable,preview,blocked` so Go+ and other preview-only tracks come too.
"""
from __future__ import annotations

import base64
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from boothsync.paths import app_dir

TOKEN_URL = "https://secure.soundcloud.com/oauth/token"
API = "https://api.soundcloud.com"
KEY_HELP = "https://developers.soundcloud.com/docs/api/register-app"
HOSTS = frozenset({"api.soundcloud.com", "soundcloud.com"})  # the only places the key's token is sent
PAGE = 200
MAX_PAGES = 10


class SoundCloudError(ValueError):
    pass


def _path() -> Path:
    return app_dir() / "soundcloud.json"


def _read() -> dict:
    try:
        d = json.loads(_path().read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _write(d: dict) -> None:
    p = _path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(d, f)
    os.replace(tmp, p)
    os.chmod(p, 0o600)


def status() -> dict:
    d = _read()
    return {"connected": bool(d.get("client_id") and d.get("client_secret")), "key_help": KEY_HELP}


def forget() -> None:
    try:
        _path().unlink()
    except FileNotFoundError:
        pass


def _ours(url: str) -> bool:
    try:
        to = urllib.parse.urlsplit(url)
        return to.scheme == "https" and to.hostname in HOSTS and to.username is None and to.port in (None, 443)
    except ValueError:
        return False


class _StaysOnSoundCloud(urllib.request.HTTPRedirectHandler):
    """A redirect carries the key's token with it: followed to SoundCloud's own addresses, and nowhere else."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not _ours(newurl):
            raise SoundCloudError("SoundCloud sent a link BoothSync won't follow. Try again.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _request(req: urllib.request.Request, timeout: float):
    try:
        with urllib.request.build_opener(_StaysOnSoundCloud).open(req, timeout=timeout) as r:
            return json.loads(r.read(8_000_000))
    except urllib.error.HTTPError as e:
        raise _http(e) from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise SoundCloudError("Couldn't reach SoundCloud. Check the connection and try again.") from None
    except SoundCloudError:
        raise
    except ValueError:
        raise SoundCloudError("SoundCloud sent something BoothSync couldn't read. Try again.") from None


def _http(e: urllib.error.HTTPError) -> SoundCloudError:
    if e.code in (400, 401) and "oauth/token" in (e.url or ""):
        return SoundCloudError("SoundCloud didn't accept that key. Check the Client ID and Secret.")
    if e.code == 401:
        return SoundCloudError("SoundCloud didn't accept the key. Connect SoundCloud again.")
    if e.code == 404:
        return SoundCloudError("SoundCloud couldn't find that link. Is it public?")
    if e.code == 429:
        return SoundCloudError("SoundCloud is limiting requests right now. Try again in a few minutes.")
    return SoundCloudError(f"SoundCloud said no ({e.code}). Try again.")


def _new_token(cid: str, secret: str, timeout: float) -> dict:
    basic = base64.b64encode(f"{cid}:{secret}".encode()).decode()
    req = urllib.request.Request(
        TOKEN_URL, data=b"grant_type=client_credentials", method="POST",
        headers={"Authorization": f"Basic {basic}", "Content-Type": "application/x-www-form-urlencoded",
                 "Accept": "application/json"})
    tok = _request(req, timeout)
    if not isinstance(tok, dict) or not tok.get("access_token"):
        raise SoundCloudError("SoundCloud didn't accept that key. Check the Client ID and Secret.")
    return {"access_token": tok["access_token"], "expires_at": time.time() + float(tok.get("expires_in") or 3600) - 60}


def connect(client_id: str, client_secret: str, timeout: float = 10.0) -> dict:
    """Check the key by getting a token with it, then keep both (SoundCloudError when refused)."""
    cid, secret = client_id.strip(), client_secret.strip()
    if not cid or not secret:
        raise SoundCloudError("Enter both the Client ID and the Client Secret.")
    tok = _new_token(cid, secret, timeout)
    _write({"client_id": cid, "client_secret": secret, **tok})
    return status()


def _token(timeout: float) -> str:
    d = _read()
    if not d.get("client_id") or not d.get("client_secret"):
        raise SoundCloudError("Connect SoundCloud first.")
    if d.get("access_token") and float(d.get("expires_at") or 0) > time.time():
        return d["access_token"]
    tok = _new_token(d["client_id"], d["client_secret"], timeout)
    _write({**d, **tok})
    return tok["access_token"]


def get(url: str, timeout: float = 15.0):
    """GET an API URL (absolute, or a path under API) with the key's token."""
    full = f"{API}{url}" if url.startswith("/") else url
    if not _ours(full):  # a page's next_href names where to go next: never anywhere but SoundCloud
        raise SoundCloudError("SoundCloud sent a link BoothSync won't follow. Try again.")
    req = urllib.request.Request(full, headers={"Authorization": f"OAuth {_token(timeout)}", "Accept": "application/json"})
    return _request(req, timeout)


def resolve(link: str, timeout: float = 15.0) -> dict:
    obj = get(f"/resolve?url={urllib.parse.quote(link.split('?')[0], safe='')}", timeout)
    if not isinstance(obj, dict):
        raise SoundCloudError("SoundCloud couldn't find that link. Is it public?")
    return obj


def playlist_tracks(link: str, timeout: float = 15.0) -> list[dict]:
    """Every track of a playlist link, in playlist order (Go+ and preview-only ones included)."""
    pl = resolve(link, timeout)
    if pl.get("kind") != "playlist":
        raise SoundCloudError("That link isn't a SoundCloud playlist.")
    ref = pl.get("urn") or pl.get("id")
    url = f"/playlists/{urllib.parse.quote(str(ref), safe='')}/tracks?linked_partitioning=true&limit={PAGE}&access=playable,preview,blocked"
    out: list[dict] = []
    for _ in range(MAX_PAGES):
        page = get(url, timeout)
        if isinstance(page, list):  # an answer without paging
            out += page
            break
        out += page.get("collection") or []
        url = page.get("next_href")
        if not url:
            break
    if not out and isinstance(pl.get("tracks"), list):
        out = pl["tracks"]
    return out
