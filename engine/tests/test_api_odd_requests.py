"""Requests no screen of the app sends, or only by accident: each gets an answer that says what is wrong, never a bare 500."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import rig  # noqa: F401

NUL, LONG, DEEP = "/tmp/a\0b", "/tmp/" + "x" * 5000, "/" + "a/" * 3000
MANY = "1" + "0" * 400

ODD = [("PUT", "{p}/master", {"path": x}) for x in (NUL, LONG, DEEP)]
ODD += [("POST", "{p}/cameras/{c}/files", {"paths": [x]}) for x in (NUL, LONG)]
ODD += [("POST", "{p}/sort-folder", {"path": x}) for x in (NUL, LONG)]
ODD += [("PATCH", "{p}/export/settings", {"folder": x}) for x in (NUL, LONG)]
ODD += [("PATCH", "/api/defaults", {"export_folder": x}) for x in (NUL, LONG)]
ODD += [("POST", "{p}/export/reveal", {"path": x}) for x in (NUL, LONG, DEEP)]
ODD += [("PATCH", "/api/music/settings", {"library_folder": x}) for x in (NUL, LONG)]
ODD += [("POST", "{p}/colour/files", {"paths": [x]}) for x in (NUL, LONG)]
ODD += [("POST", "/api/projects", {"name": "x", "folder": NUL}), ("POST", "/api/projects/open", {"folder": NUL}), ("POST", "/api/projects/open", {"folder": LONG})]
ODD += [("PATCH", "/api/music/settings", {"learn_from_answers": None}), ("PATCH", "/api/music/settings", {"rekordbox_phrases": None})]
ODD += [("PATCH", "{p}/colour/look", {"locked": []}), ("PATCH", "{p}/colour/look", {"name": "warm", "locked": [], "cut_t": 5}),
        ("PUT", "{p}/colour/grade", {"grade": {}, "look": [], "camera_id": None}), ("PUT", "{p}/colour/grade", {"grade": {}, "locked": {}, "cut_t": 5}),
        ("POST", "{p}/colour/file", {"profile": [], "path": None}), ("PATCH", "{p}/colour/files/abc", {"made_for": []})]
ODD += [("GET", "{p}/export/poster?t=1e308", None), ("GET", "{p}/export/video/frame?t=1e308", None), ("GET", "{p}/frame?t=1e308", None), ("GET", "{p}/frame?t=nan", None)]
ODD += [("PATCH", "{p}/edit/settings", '{"ratios": {"{c}": %s}}' % MANY), ("PATCH", "{p}/edit/effects", '{"motion": {"on": true, "intensity": 50, "params": {"zoom_pct": 1e308}}}'),
        ("PATCH", "{p}/edit/effects", '{"motion": {"on": true, "intensity": 50, "params": {"zoom_pct": %s}}}' % MANY)]


@pytest.mark.parametrize(("method", "path", "body"), ODD, ids=lambda v: str(v)[:60].replace("\0", "NUL"))
def test_an_odd_request_is_answered(client, rig, method, path, body):
    pid, loud, _ = rig
    gen(client, pid)
    plain = TestClient(client.app, raise_server_exceptions=False, base_url=client.base_url, headers=client.headers)
    path = path.replace("{p}", f"/api/projects/{pid}").replace("{c}", loud)
    sent = {} if body is None else {"content": body.replace("{c}", loud), "headers": {"content-type": "application/json"}} if isinstance(body, str) else {"json": body}
    r = plain.request(method, path, **sent)
    assert 400 <= r.status_code < 500, (r.status_code, r.text)
    said = r.json()
    assert said.get("detail") or said.get("error"), said
    assert client.get(f"/api/projects/{pid}").status_code == 200
