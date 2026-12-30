"""Connect an AI: who gets in at /mcp, what the key opens, the launcher an AI app starts, and the protocol."""
from __future__ import annotations

import json
import logging
import os
import socket
import stat
import subprocess
import sys
import threading
import time

import pytest
import uvicorn
from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from boothsync.ai import launcher, server, settings, tools
from boothsync.app import create_app

APP = {"x-boothsync-token": "k3y"}


@pytest.fixture
def app(tmp_path, monkeypatch):
    """The engine as the Mac app starts it."""
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("BOOTHSYNC_PORT", raising=False)
    monkeypatch.setenv("BOOTHSYNC_TOKEN", "k3y")
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        yield c


def ask(method: str, params: dict | None = None, rid=1) -> dict:
    return {"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}


def turn_on(app) -> str:
    return app.patch("/api/ai", json={"on": True}, headers=APP).json()["key"]


def bearer(key: str) -> dict:
    return {"authorization": f"Bearer {key}"}


# -- the guard -----------------------------------------------------------------------


def test_it_is_off_until_turned_on(app):
    v = app.get("/api/ai", headers=APP).json()
    assert v["on"] is False and v["key"] is None and v["apps"] == []
    r = app.post("/mcp", json=ask("ping"), headers=bearer("anything"))
    assert r.status_code == 403 and r.json() == {"error": "ai_off"}
    assert not launcher.folder().exists()


def test_only_the_key_gets_in(app):
    key = turn_on(app)
    assert app.post("/mcp", json=ask("ping"), headers=bearer(key)).json() == {"jsonrpc": "2.0", "id": 1, "result": {}}
    for bad in ({}, bearer(""), bearer("nope"), bearer(key + "x"), bearer(key[:-1]), {"authorization": key}, {"authorization": f"Basic {key}"},
                APP, {"authorization": "Bearer clé".encode()}):
        r = app.post("/mcp", json=ask("ping"), headers=bad)
        assert r.status_code == 401 and r.json() == {"error": "wrong_key"}, bad
    app.cookies.set("boothsync_token", "k3y")  # the app's own window has no business here either
    assert app.post("/mcp", json=ask("ping")).status_code == 401


def test_turning_it_off_and_a_new_key_count_at_once(app):
    key = turn_on(app)
    app.patch("/api/ai", json={"on": False}, headers=APP)
    assert app.post("/mcp", json=ask("ping"), headers=bearer(key)).status_code == 403
    assert turn_on(app) == key  # what was set up before works again
    new = app.post("/api/ai/key", headers=APP).json()["key"]
    assert new != key and len(new) > 40
    assert app.post("/mcp", json=ask("ping"), headers=bearer(key)).status_code == 401
    assert app.post("/mcp", json=ask("ping"), headers=bearer(new)).status_code == 200


@pytest.mark.parametrize("origin", ["https://evil.example", "null", "http://127.0.0.1:8765", "http://localhost:5173"])
def test_no_page_gets_in_not_even_with_the_key(app, origin):
    key = turn_on(app)
    for method in ("post", "get", "options"):
        r = getattr(app, method)("/mcp", headers={**bearer(key), "origin": origin})
        assert r.status_code == 403 and r.json() == {"error": "forbidden_origin"}
        assert not any(h.startswith("access-control") for h in r.headers)


def test_another_host_name_is_refused(app):
    key = turn_on(app)
    assert app.post("/mcp", json=ask("ping"), headers={**bearer(key), "host": "evil.example"}).status_code == 400


def test_the_ai_key_opens_nothing_else(app):
    key = turn_on(app)
    for path in ("/api/ai", "/api/projects", "/api/jobs", "/", "/mcp/", "/mcp/x", "/MCP", "/%6dcp/x", "/mcp%2f"):
        for h in (bearer(key), {"x-boothsync-token": key}, {"cookie": f"boothsync_token={key}"}):
            assert app.get(path, headers=h).status_code == 403, (path, h)
    assert app.patch("/api/ai", json={"on": True}, headers=bearer(key)).status_code == 403
    assert app.post("/api/ai/key", headers=bearer(key)).status_code == 403
    with pytest.raises(Exception), app.websocket_connect("/ws", headers=bearer(key)):  # noqa: B017
        pass
    with pytest.raises(Exception), app.websocket_connect("/mcp", headers=bearer(key)):  # noqa: B017
        pass


def test_the_key_stays_out_of_the_log_and_its_file_is_the_users_alone(app, caplog):
    with caplog.at_level(logging.DEBUG):
        key = turn_on(app)
        app.post("/mcp", json=ask("ping"), headers=bearer(key))
        app.post("/mcp", json=ask("ping"), headers=bearer(key + "x"))
        path = settings.settings_path()
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        path.write_text('{"on": true, "key": ["' + key + '"]}')
        assert settings.load().on is False
    assert key not in caplog.text
    assert key not in launcher.command().read_text() and key not in (launcher.folder() / "hello.json").read_text()


# -- the protocol ----------------------------------------------------------------------


def test_the_protocol(app):
    h = bearer(turn_on(app))
    send = lambda body: app.post("/mcp", json=body, headers=h)  # noqa: E731
    first = send(ask("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "x", "version": "1"}})).json()["result"]
    assert first["protocolVersion"] == "2025-06-18" and first["capabilities"] == {"tools": {"listChanged": False}}
    assert send(ask("initialize", {"protocolVersion": "1999-01-01"})).json()["result"]["protocolVersion"] == server.VERSIONS[0]
    assert send({"jsonrpc": "2.0", "method": "notifications/initialized"}).status_code == 202
    assert send(ask("server/discover")).json()["error"]["code"] == -32601  # a newer AI app then falls back to initialize
    assert send(ask("tools/call", {"name": "rm", "arguments": {}})).json()["error"]["code"] == -32602
    assert send([1]).json()["error"]["code"] == -32600
    assert app.post("/mcp", content=b"{", headers=h).status_code == 400
    assert app.post("/mcp", content=b" " * (server.MOST + 1), headers=h).status_code == 413
    assert app.get("/mcp", headers=h).status_code == 405
    raw = send(ask("tools/list"))
    assert "\n" not in raw.text
    assert [t["name"] for t in raw.json()["result"]["tools"]] == [t["name"] for t in tools.listed()]


def test_the_start_of_the_instructions_stands_alone():
    start = server.INSTRUCTIONS[:512]
    assert "ask_user_to_check_drops and STOP" in start and "undo_last_change.\n\n" in start


def _kinds(s: dict):
    yield s
    for x in [*s.get("properties", {}).values(), *([s["items"]] if "items" in s else [])]:
        yield from _kinds(x)


def test_every_tool_is_described_in_what_every_ai_app_takes():
    for t in tools.listed():
        assert t["description"].endswith((".", '"')) and set(t["annotations"]) >= {"readOnlyHint"}
        for s in _kinds(t["inputSchema"]):
            assert set(s) <= {"type", "description", "enum", "minimum", "maximum", "items", "maxItems", "properties", "required", "additionalProperties"}
            assert isinstance(s["type"], str)


def test_no_tool_deletes_a_file():
    """What they take out of a project, or off the list, stays on the disk (test_ai_control tries it)."""
    assert not [n for n in tools.TOOLS if any(w in n for w in ("delete", "remove", "forget", "erase"))]


def test_wrong_arguments_are_said_not_raised(app):
    h = bearer(turn_on(app))

    def use(tool, **args):
        r = app.post("/mcp", json=ask("tools/call", {"name": tool, "arguments": args}), headers=h).json()["result"]
        return r["isError"], r["content"][0]["text"]

    assert use("project_status") == (True, "Missing: project_id.")
    assert use("project_status", project_id="nope")[0]
    assert "Not known: path" in use("list_projects", path="/etc")[1]
    assert use("wait", project_id="x", seconds=9999) == (True, "seconds must be from 1 to 40.")
    assert use("wait", project_id="x", seconds=True)[1] == "seconds must be a number."
    err, said = use("create_project", name="Set 1")
    pid = json.loads(said)["project_id"]
    assert not err and json.loads(use("list_projects")[1])["projects"][0]["id"] == pid
    assert use("import_media", project_id=pid)[1] == "Give a folder, or the files to add."
    assert "/nowhere.wav" in use("import_media", project_id=pid, music="/nowhere.wav")[1]
    assert use("undo_last_change", project_id=pid) == (True, "There is nothing of yours to undo.")
    assert json.loads(use("wait", project_id=pid)[1])["done"] is True


# -- the launcher ------------------------------------------------------------------------


@pytest.fixture
def live(tmp_path, monkeypatch):
    """A real engine on a port of its own, turned on, and what starts the launcher against it."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("BOOTHSYNC_PORT", str(port))
    monkeypatch.setenv("BOOTHSYNC_TOKEN", "k3y")
    settings.switch(True)
    engine = uvicorn.Server(uvicorn.Config(create_app(data_dir=tmp_path / "projects"), host="127.0.0.1", port=port, log_level="warning"))
    thread = threading.Thread(target=engine.run)
    thread.start()
    until = time.monotonic() + 20
    while not engine.started and time.monotonic() < until:
        time.sleep(0.05)

    def stop():
        engine.should_exit = True
        thread.join(20)

    yield stop
    stop()


def talk(*messages: dict | str, key: str | None = None) -> dict:
    """What the launcher prints for those lines, by id."""
    env = {**os.environ, "BOOTHSYNC_AI_KEY": settings.load().key if key is None else key}
    lines = "".join((m if isinstance(m, str) else json.dumps(m)) + "\n" for m in messages)
    done = subprocess.run([str(launcher.command())], input=lines, env=env, capture_output=True, text=True, timeout=60)
    assert done.returncode == 0 and done.stderr == ""
    return {m["id"]: m for m in map(json.loads, done.stdout.splitlines())}


has_curl = pytest.mark.skipif(not os.path.exists("/usr/bin/curl"), reason="no curl")
on_a_mac = pytest.mark.skipif(sys.platform != "darwin", reason="answers with osascript while BoothSync is closed")


@has_curl
def test_the_launcher_passes_everything_on(live):
    got = talk(ask("initialize", {"protocolVersion": "2025-06-18"}, 1), {"jsonrpc": "2.0", "method": "notifications/initialized"},
               ask("tools/list", rid=2), "", ask("tools/call", {"name": "list_projects", "arguments": {}}, "três \\ 'x'"), ask("nope", rid=4))
    assert set(got) == {1, 2, "três \\ 'x'", 4}
    assert got[1]["result"]["protocolVersion"] == "2025-06-18" and len(got[2]["result"]["tools"]) == len(tools.TOOLS)
    assert json.loads(got["três \\ 'x'"]["result"]["content"][0]["text"]) == {"projects": []} and got[4]["error"]["code"] == -32601


@has_curl
def test_a_long_wait_holds_nothing_else_up(live):
    """Many at once come back whole, each on its own line."""
    got = talk(*(ask("tools/list", rid=i) for i in range(12)))
    assert set(got) == set(range(12)) and all(len(m["result"]["tools"]) == len(tools.TOOLS) for m in got.values())


@on_a_mac
def test_the_launcher_says_what_is_wrong(live):
    use = ask("tools/call", {"name": "list_projects", "arguments": {}}, 3)
    said = lambda **k: talk(use, **k)[3]["result"]  # noqa: E731
    assert said(key="bsync_old")["isError"] and "key was replaced" in said(key="bsync_old")["content"][0]["text"]
    assert "key was replaced" in said(key='x"\nurl = "http://evil.example')["content"][0]["text"]
    settings.switch(False)
    assert "turned off" in said()["content"][0]["text"]
    settings.switch(True)
    live()  # BoothSync is closed: an AI app that starts now still gets the tools
    assert not (launcher.folder() / "engine").exists()
    got = talk(ask("initialize", {"protocolVersion": "2025-03-26"}, 1), {"jsonrpc": "2.0", "method": "notifications/initialized"}, ask("tools/list", rid=2), use, ask("ping", rid=4),
               ask("server/discover", rid=5))
    assert set(got) == {1, 2, 3, 4, 5} and got[1]["result"]["protocolVersion"] == "2025-03-26"
    assert got[2]["result"]["tools"] == tools.listed() and "isn't open" in got[3]["result"]["content"][0]["text"] and got[5]["error"]["code"] == -32601


def test_what_to_paste_has_the_key_and_the_launcher(app):
    key = turn_on(app)
    apps = {a["id"]: a for a in app.get("/api/ai", headers=APP).json()["apps"]}
    assert list(apps) == ["claude", "claude-code", "chatgpt", "cursor", "gemini", "other"]
    for a in apps.values():
        assert key in a["text"] and str(launcher.command()) in a["text"]
    for one in ("claude", "cursor", "gemini", "other"):
        assert json.loads(apps[one]["text"])["mcpServers"]["boothsync"]["env"] == {"BOOTHSYNC_AI_KEY": key}
    import tomllib
    assert tomllib.loads(apps["chatgpt"]["text"])["mcp_servers"]["boothsync"]["env"] == {"BOOTHSYNC_AI_KEY": key}
    assert os.access(launcher.command(), os.X_OK)
