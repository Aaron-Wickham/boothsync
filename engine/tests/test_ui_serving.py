from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from boothsync.app import create_app


def _dist(tmp_path):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>boothsync-ui</html>")
    (dist / "assets" / "app.js").write_text("console.log(1)")
    return dist


def test_serves_index_assets_and_spa_fallback(tmp_path):
    client = TestClient(create_app(data_dir=tmp_path / "d", ui_dist=_dist(tmp_path), allowed_hosts=TEST_HOSTS))
    assert "boothsync-ui" in client.get("/").text
    assert client.get("/assets/app.js").text == "console.log(1)"
    deep = client.get("/p/abc123/timeline")
    assert deep.status_code == 200 and "boothsync-ui" in deep.text


def test_api_and_ws_paths_are_not_swallowed(tmp_path):
    client = TestClient(create_app(data_dir=tmp_path / "d", ui_dist=_dist(tmp_path), allowed_hosts=TEST_HOSTS))
    assert client.get("/api/health").json()["ok"] is True
    assert client.get("/api/nope").status_code == 404
    assert client.get("/api/nope").headers["content-type"].startswith("application/json")
    assert client.get("/ws").status_code == 404


def test_path_traversal_falls_back_to_index(tmp_path):
    (tmp_path / "secret.txt").write_text("secret")
    client = TestClient(create_app(data_dir=tmp_path / "d", ui_dist=_dist(tmp_path), allowed_hosts=TEST_HOSTS))
    res = client.get("/..%2fsecret.txt")
    assert "secret" not in res.text


def test_no_ui_mounted_without_built_dist(tmp_path):
    client = TestClient(create_app(data_dir=tmp_path / "d", ui_dist=tmp_path / "missing", allowed_hosts=TEST_HOSTS))
    assert client.get("/").status_code == 404
    assert client.get("/api/health").status_code == 200


def test_env_var_selects_dist(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_UI_DIST", str(_dist(tmp_path)))
    client = TestClient(create_app(data_dir=tmp_path / "d", allowed_hosts=TEST_HOSTS))
    assert "boothsync-ui" in client.get("/anything").text


def test_a_missing_asset_is_a_404_not_the_page(tmp_path):
    """A window left open across an update asks for the old build's script: it got the page (200,
    HTML) where it expected JavaScript."""
    client = TestClient(create_app(data_dir=tmp_path / "d", ui_dist=_dist(tmp_path), allowed_hosts=TEST_HOSTS))
    assert client.get("/assets/index-oldhash.js").status_code == 404


def test_the_page_is_never_cached(tmp_path):
    client = TestClient(create_app(data_dir=tmp_path / "d", ui_dist=_dist(tmp_path), allowed_hosts=TEST_HOSTS))
    assert client.get("/").headers["cache-control"] == "no-cache"
    assert client.get("/p/abc123/cuts").headers["cache-control"] == "no-cache"


def test_the_page_carries_a_content_security_policy(tmp_path):
    """Only the engine's own files, API and socket: no inline script, no other site, no plugins or frames."""
    client = TestClient(create_app(data_dir=tmp_path / "d", ui_dist=_dist(tmp_path), allowed_hosts=TEST_HOSTS))
    for path in ("/", "/p/abc123/cuts", "/settings", "/index.html"):
        csp = client.get(path).headers["content-security-policy"]
        rules = dict((part.split(" ", 1) + [""])[:2] for part in csp.split("; "))
        assert rules["default-src"] == "'self'"
        assert rules["script-src"] == "'self'" and "unsafe" not in csp
        assert rules["connect-src"] == "'self' ws://testserver"
        assert rules["object-src"] == "'none'" and rules["frame-ancestors"] == "'none'"
    # the build's files are not pages: no policy of their own
    assert "content-security-policy" not in client.get("/assets/app.js").headers


def test_a_strange_host_never_reaches_the_policy():
    from boothsync.app import ui_csp

    assert "connect-src 'self';" in ui_csp('evil"; script-src *')
    assert "connect-src 'self';" in ui_csp(None)
    assert "connect-src 'self' ws://127.0.0.1:8123;" in ui_csp("127.0.0.1:8123")
