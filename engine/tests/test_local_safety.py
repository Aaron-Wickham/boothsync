"""Local endpoint safety (final review #5): Host allowlist, Origin allowlist on writes and /ws."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketDenialResponse

from conftest import TEST_HOSTS
from boothsync.app import create_app

EVIL = "https://evil.example"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("BOOTHSYNC_PORT", raising=False)
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        yield c


def test_foreign_origin_cannot_post(client):
    r = client.post("/api/projects", json={"name": "x"}, headers={"Origin": EVIL})
    assert r.status_code == 403 and r.json()["error"] == "forbidden_origin"
    assert client.get("/api/projects").json() == []
    for method in ("PUT", "PATCH", "DELETE"):
        assert client.request(method, "/api/projects/p1/master", headers={"Origin": EVIL}).status_code == 403
    assert client.post("/api/projects", json={"name": "x"}, headers={"Origin": "null"}).status_code == 403


@pytest.mark.parametrize("origin", [
    None, "http://127.0.0.1:8765", "http://localhost:8765", "http://127.0.0.1:5173", "http://localhost:5173",
])
def test_app_and_dev_origins_can_post(client, origin):
    headers = {"Origin": origin} if origin else {}
    assert client.post("/api/projects", json={"name": "x"}, headers=headers).status_code == 200


def test_origin_allowlist_follows_the_port(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("BOOTHSYNC_PORT", "9001")
    with TestClient(create_app(data_dir=tmp_path / "p", allowed_hosts=TEST_HOSTS)) as c:
        ok = c.post("/api/projects", json={"name": "x"}, headers={"Origin": "http://127.0.0.1:9001"})
        bad = c.post("/api/projects", json={"name": "y"}, headers={"Origin": "http://127.0.0.1:8765"})
    assert (ok.status_code, bad.status_code) == (200, 403)


def test_reads_are_not_origin_checked(client):
    assert client.get("/api/projects", headers={"Origin": EVIL}).status_code == 200


def test_foreign_origin_cannot_open_the_websocket(client):
    with pytest.raises(WebSocketDenialResponse) as exc:
        with client.websocket_connect("/ws", headers={"Origin": EVIL}):
            pass
    assert exc.value.status_code == 403
    with client.websocket_connect("/ws", headers={"Origin": "http://127.0.0.1:8765"}):
        pass
    with client.websocket_connect("/ws"):  # no Origin: not a browser
        pass


def test_bad_host_is_400(client):
    assert client.get("/api/health", headers={"Host": "evil.example"}).status_code == 400
    assert client.get("/api/projects", headers={"Host": "127.0.0.1:8765"}).status_code == 200
    assert client.get("/api/projects", headers={"Host": "localhost:8765"}).status_code == 200


def test_default_hosts_are_loopback_only(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    c = TestClient(create_app(data_dir=tmp_path / "p"))
    assert c.get("/api/projects").status_code == 400  # Host: testserver
    assert c.get("/api/projects", headers={"Host": "127.0.0.1:8765"}).status_code == 200


@pytest.fixture
def keyed(tmp_path, monkeypatch):
    """The engine as the Mac app starts it: with a per-launch key."""
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("BOOTHSYNC_PORT", raising=False)
    monkeypatch.setenv("BOOTHSYNC_TOKEN", "k3y")
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        yield c


def test_with_a_key_nothing_answers_without_it_but_the_health_check(keyed):
    assert keyed.get("/api/health").status_code == 200
    for r in (keyed.get("/api/projects"), keyed.get("/"), keyed.post("/api/projects", json={"name": "x"}),
              keyed.get("/api/projects", headers={"x-boothsync-token": "wrong"})):
        assert r.status_code == 403 and r.json()["error"] == "forbidden_token"
    with pytest.raises(WebSocketDenialResponse):
        with keyed.websocket_connect("/ws"):
            pass


def test_the_windows_cookie_or_the_apps_header_opens_it(keyed):
    assert keyed.get("/api/projects", headers={"x-boothsync-token": "k3y"}).json() == []
    keyed.cookies.set("boothsync_token", "k3y")
    assert keyed.post("/api/projects", json={"name": "x"}).status_code == 200
    with keyed.websocket_connect("/ws"):
        pass


def test_without_a_key_the_browser_version_works_as_before(client):
    assert client.get("/api/projects").status_code == 200
