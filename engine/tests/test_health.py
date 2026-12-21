from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from boothsync.app import create_app


def test_health_reports_tools():
    client = TestClient(create_app(allowed_hosts=TEST_HOSTS))
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["ffmpeg"].startswith("ffmpeg version")
    assert body["ffprobe"].startswith("ffprobe version")
    assert isinstance(body["gplog_lut"], bool)
