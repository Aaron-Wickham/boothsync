import pytest
from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from setcut.analysis import models
from setcut.app import create_app


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("SETCUT_HOME", str(tmp_path))
    monkeypatch.setattr(models, "configure_cache", lambda: models.models_dir())
    return tmp_path


def test_models_dir_under_app_dir(home):
    assert models.models_dir() == home / "models"


def test_device_mps_or_cpu(monkeypatch):
    import torch

    monkeypatch.setattr(torch.backends.mps, "is_available", lambda: True)
    assert models.device() == "mps"
    monkeypatch.setattr(torch.backends.mps, "is_available", lambda: False)
    assert models.device() == "cpu"


def test_configure_cache_points_libs_at_models_dir(home, monkeypatch):
    monkeypatch.undo()  # drop the autouse stub; keep SETCUT_HOME
    monkeypatch.setenv("SETCUT_HOME", str(home))
    monkeypatch.setenv("TORCH_HOME", "/elsewhere")
    monkeypatch.setenv("HF_HUB_CACHE", "/elsewhere")
    models.configure_cache()
    import os

    assert os.environ["TORCH_HOME"].startswith(str(home / "models"))
    assert os.environ["HF_HUB_CACHE"].startswith(str(home / "models"))


def test_ensure_downloads_once(monkeypatch):
    calls = []
    monkeypatch.setattr(models, "_download_beat_model", lambda: calls.append("beat"))
    monkeypatch.setattr(models, "_download_demucs_model", lambda: calls.append("demucs"))
    models.ensure_beat_model()
    models.ensure_beat_model()
    models.ensure_demucs_model()
    models.ensure_demucs_model()
    assert calls == ["beat", "demucs"]


def test_ensure_failure_raises_model_unavailable_and_retries(monkeypatch):
    state = {"n": 0}

    def boom():
        state["n"] += 1
        raise OSError("offline")

    monkeypatch.setattr(models, "_download_beat_model", boom)
    with pytest.raises(models.ModelUnavailable) as ei:
        models.ensure_beat_model()
    assert "offline" in ei.value.detail
    with pytest.raises(models.ModelUnavailable):
        models.ensure_beat_model()
    assert state["n"] == 2  # failure is not cached


def test_health_has_analysis_shape():
    body = TestClient(create_app(allowed_hosts=TEST_HOSTS)).get("/api/health").json()
    a = body["analysis"]
    assert isinstance(a["ready"], bool)
    assert a["device"] in ("mps", "cpu")
    assert isinstance(a["detail"], str)


def test_health_not_ready_when_library_missing(monkeypatch):
    monkeypatch.setattr(models, "missing_libraries", lambda: ["demucs"])
    body = TestClient(create_app(allowed_hosts=TEST_HOSTS)).get("/api/health").json()
    assert body["analysis"]["ready"] is False
    assert "demucs" in body["analysis"]["detail"]


def test_main_download_reports_failure(monkeypatch, capsys):
    def boom():
        raise models.ModelUnavailable("no network")

    monkeypatch.setattr(models, "ensure_beat_model", boom)
    assert models.main(["--download"]) == 1
    assert "no network" in capsys.readouterr().err
