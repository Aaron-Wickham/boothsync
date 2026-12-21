"""The user's SoundCloud key: kept privately, tokens reused, whole playlists read (stubbed SoundCloud)."""
from __future__ import annotations

import json
import stat

import pytest
from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from boothsync import soundcloud
from boothsync.app import create_app
from boothsync.tracklist import make_tracklist


class Fake:
    """Stands in for SoundCloud: records each request, answers by URL."""

    def __init__(self, pages=None, token_ok=True):
        self.calls = []
        self.pages = pages or {}
        self.token_ok = token_ok

    def __call__(self, req, timeout):
        url = req.full_url
        self.calls.append((req.get_method(), url, dict(req.header_items())))
        if url == soundcloud.TOKEN_URL:
            if not self.token_ok:
                raise soundcloud.SoundCloudError("SoundCloud didn't accept that key. Check the Client ID and Secret.")
            return {"access_token": f"tok{len(self.calls)}", "expires_in": 3599}
        for key, answer in self.pages.items():
            if key in url:
                return answer
        raise soundcloud.SoundCloudError("SoundCloud couldn't find that link. Is it public?")


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    return tmp_path / "home"


def test_a_key_is_checked_kept_privately_and_its_secret_never_comes_back(home, monkeypatch):
    fake = Fake()
    monkeypatch.setattr(soundcloud, "_request", fake)
    assert soundcloud.status()["connected"] is False
    st = soundcloud.connect(" id1 ", " sec ")
    assert st["connected"] is True and "client_secret" not in json.dumps(st)
    method, url, headers = fake.calls[0]
    assert method == "POST" and headers["Authorization"].startswith("Basic ")
    f = home / "soundcloud.json"
    assert stat.S_IMODE(f.stat().st_mode) == 0o600 and json.loads(f.read_text())["client_id"] == "id1"
    soundcloud.forget()
    assert soundcloud.status()["connected"] is False


def test_a_refused_key_is_not_kept(monkeypatch):
    monkeypatch.setattr(soundcloud, "_request", Fake(token_ok=False))
    with pytest.raises(soundcloud.SoundCloudError, match="Client ID and Secret"):
        soundcloud.connect("id", "bad")
    assert soundcloud.status()["connected"] is False


def test_a_whole_playlist_comes_through_paged_with_go_plus_tracks_and_one_token(monkeypatch):
    t = lambda i, **kw: {"title": f"Song {i}", "user": {"username": f"dj{i}"}, "duration": 200000, "waveform_url": None, **kw}
    fake = Fake(pages={
        "/resolve?url=": {"kind": "playlist", "urn": "soundcloud:playlists:9"},
        "next=2": {"collection": [t(3, access="preview", metadata_artist="Go Plus Artist")]},
        "/playlists/soundcloud%3Aplaylists%3A9/tracks": {"collection": [t(1), t(2)], "next_href": "https://api.soundcloud.com/x?next=2"},
    })
    monkeypatch.setattr(soundcloud, "_request", fake)
    soundcloud.connect("id", "sec")
    tl = make_tracklist("https://soundcloud.com/backdrp-fm/sets/012?si=abc", None)
    assert [(x.artist, x.title) for x in tl.tracks] == [("dj1", "Song 1"), ("dj2", "Song 2"), ("Go Plus Artist", "Song 3")]
    assert tl.complete is True
    page1 = next(u for _, u, _ in fake.calls if "/tracks" in u)
    assert "access=playable,preview,blocked" in page1 and "limit=200" in page1
    assert sum(1 for _, u, _ in fake.calls if u == soundcloud.TOKEN_URL) == 1  # the connect's token is reused
    assert all(h["Authorization"].startswith("OAuth ") for _, u, h in fake.calls if u != soundcloud.TOKEN_URL)


def test_track_links_one_per_line_are_read_in_order(monkeypatch):
    fake = Fake(pages={"/resolve?url=https%3A%2F%2Fsoundcloud.com%2Fa%2Fone": {"kind": "track", "title": "A - One", "duration": 1000},
                       "/resolve?url=https%3A%2F%2Fsoundcloud.com%2Fb%2Ftwo": {"kind": "track", "title": "Two", "user": {"username": "B"}}})
    monkeypatch.setattr(soundcloud, "_request", fake)
    soundcloud.connect("id", "sec")
    tl = make_tracklist("https://soundcloud.com/a/one\nhttps://soundcloud.com/b/two?si=1\n", None)
    assert [(x.artist, x.title) for x in tl.tracks] == [("A", "One"), ("B", "Two")] and tl.source == "links"


def test_the_routes_connect_say_connected_and_disconnect(tmp_path, monkeypatch):
    monkeypatch.setattr(soundcloud, "_request", Fake())
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        assert c.get("/api/soundcloud").json()["connected"] is False
        r = c.put("/api/soundcloud", json={"client_id": "id", "client_secret": "sec"})
        assert r.status_code == 200 and r.json()["connected"] is True and "sec" not in r.text
        assert c.delete("/api/soundcloud").json()["connected"] is False
    monkeypatch.setattr(soundcloud, "_request", Fake(token_ok=False))
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        r = c.put("/api/soundcloud", json={"client_id": "id", "client_secret": "bad"})
        assert r.status_code == 400 and r.json()["error"] == "soundcloud_refused"
