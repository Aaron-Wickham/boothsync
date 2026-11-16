from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from setcut.app import create_app


def _dist(tmp_path):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>setcut-ui</html>")
    (dist / "assets" / "app.js").write_text("console.log(1)")
    return dist


def test_serves_index_assets_and_spa_fallback(tmp_path):
    client = TestClient(create_app(data_dir=tmp_path / "d", ui_dist=_dist(tmp_path), allowed_hosts=TEST_HOSTS))
    assert "setcut-ui" in client.get("/").text
    assert client.get("/assets/app.js").text == "console.log(1)"
    deep = client.get("/p/abc123/timeline")
    assert deep.status_code == 200 and "setcut-ui" in deep.text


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
    monkeypatch.setenv("SETCUT_UI_DIST", str(_dist(tmp_path)))
    client = TestClient(create_app(data_dir=tmp_path / "d", allowed_hosts=TEST_HOSTS))
    assert "setcut-ui" in client.get("/anything").text
