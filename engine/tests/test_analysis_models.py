import pytest
from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from setcut.analysis import models
from setcut.app import create_app

_real_warm_device = models.warm_device  # conftest stubs it per test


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


@pytest.fixture
def restore_cache_state(monkeypatch):
    import huggingface_hub.constants as c
    import torch.hub

    old_hub, old_hf = torch.hub.get_dir(), c.HF_HUB_CACHE
    yield
    torch.hub.set_dir(old_hub)
    c.HF_HUB_CACHE = old_hf


def test_configure_cache_points_libs_at_models_dir(home, monkeypatch, restore_cache_state):
    monkeypatch.undo()  # drop the autouse stub; keep SETCUT_HOME
    monkeypatch.setenv("SETCUT_HOME", str(home))
    monkeypatch.setenv("TORCH_HOME", "/elsewhere")
    monkeypatch.setenv("HF_HUB_CACHE", "/elsewhere")
    models.configure_cache()
    import os

    assert os.environ["TORCH_HOME"].startswith(str(home / "models"))
    assert os.environ["HF_HUB_CACHE"].startswith(str(home / "models"))


def test_ensure_downloads_once(monkeypatch):
    monkeypatch.setattr(models, "_marker_valid", lambda n: models._marker(n).is_file())
    calls = []
    monkeypatch.setattr(models, "_download_beat_model", lambda: calls.append("beat"))
    monkeypatch.setattr(models, "_download_demucs_model", lambda: calls.append("demucs"))
    models.ensure_beat_model()
    models.ensure_beat_model()
    models.ensure_demucs_model()
    models.ensure_demucs_model()
    assert calls == ["beat", "demucs"]


def test_ensure_copies_the_apps_own_weights_instead_of_downloading(home, tmp_path_factory, monkeypatch):
    shipped = tmp_path_factory.mktemp("shipped")
    (shipped / "torch" / "hub" / "checkpoints").mkdir(parents=True)
    (shipped / "torch" / "hub" / "checkpoints" / "beat.ckpt").write_bytes(b"w")
    (shipped / ".beat_this.ready").write_text("ok")
    monkeypatch.setenv("SETCUT_BUNDLED_MODELS", str(shipped))
    monkeypatch.setattr(models, "_download_beat_model", lambda: pytest.fail("downloaded"))
    models.ensure_beat_model()
    assert (models.models_dir() / "torch" / "hub" / "checkpoints" / "beat.ckpt").read_bytes() == b"w"
    assert models._marker_valid("beat_this")


def test_ensure_downloads_what_the_app_does_not_ship(home, tmp_path_factory, monkeypatch):
    monkeypatch.setenv("SETCUT_BUNDLED_MODELS", str(tmp_path_factory.mktemp("empty")))
    monkeypatch.setattr(models, "_marker_valid", lambda n: models._marker(n).is_file())
    calls = []
    monkeypatch.setattr(models, "_download_demucs_model", lambda: calls.append("demucs"))
    models.ensure_demucs_model()
    assert calls == ["demucs"]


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


def _fake_cache(name):
    sub = models.models_dir() / ("torch" if name == "beat_this" else "hf")
    sub.mkdir(parents=True, exist_ok=True)
    (sub / "w.bin").write_text("x")
    models._marker(name).write_text("ok")


def test_existing_marker_still_configures_cache(monkeypatch):
    _fake_cache("beat_this")
    called = []
    monkeypatch.setattr(models, "configure_cache", lambda: called.append(1))
    monkeypatch.setattr(models, "_download_beat_model", lambda: called.append("dl"))
    models.ensure_beat_model()
    assert called == [1]


def test_existing_demucs_marker_still_configures_cache(monkeypatch):
    _fake_cache("demucs")
    called = []
    monkeypatch.setattr(models, "configure_cache", lambda: called.append(1))
    monkeypatch.setattr(models, "_download_demucs_model", lambda: called.append("dl"))
    models.ensure_demucs_model()
    assert called == [1]


def test_marker_ignored_when_cache_empty(monkeypatch):
    models.models_dir().mkdir(parents=True, exist_ok=True)
    models._marker("demucs").write_text("ok")
    calls = []
    monkeypatch.setattr(models, "_download_demucs_model", lambda: calls.append(1))
    models.ensure_demucs_model()
    assert calls == [1]


def test_concurrent_ensure_downloads_once(monkeypatch):
    import threading

    calls = []
    done = threading.Event()
    second_started = threading.Event()
    errors = []

    def download():
        calls.append(threading.current_thread().name)
        # Hold the first download until the second caller is running, then give it
        # time to reach (and, without a lock, pass) the marker check.
        assert second_started.wait(5)
        done.wait(0.3)

    def marker_valid(name):
        return len(calls) > 0 and not_downloading.is_set()

    not_downloading = threading.Event()
    real_download = download

    def download_and_finish():
        real_download()
        not_downloading.set()

    monkeypatch.setattr(models, "_download_beat_model", download_and_finish)
    monkeypatch.setattr(models, "_marker_valid", marker_valid)

    def worker(announce):
        try:
            if announce:
                second_started.set()
            models.ensure_beat_model()
        except BaseException as exc:  # surfaced below, never swallowed
            errors.append(exc)

    t1 = threading.Thread(target=worker, args=(False,), name="t1")
    t2 = threading.Thread(target=worker, args=(True,), name="t2")
    t1.start()
    while not calls:
        pass
    t2.start()
    t1.join(10)
    t2.join(10)
    assert not t1.is_alive() and not t2.is_alive()
    assert errors == []
    assert calls == ["t1"]


def test_warm_device_detects_in_a_background_thread_and_caches(monkeypatch):
    import threading

    seen = []
    monkeypatch.setattr(models, "device", lambda: seen.append(threading.current_thread().name) or "cpu")
    models._device_cached.cache_clear()
    try:
        t = _real_warm_device()
        t.join(5)
        assert seen and seen[0] != threading.main_thread().name
        assert models.analysis_status()["device"] == "cpu" and len(seen) == 1  # health reads the cache
    finally:
        models._device_cached.cache_clear()


def test_app_start_warms_the_device(monkeypatch):
    calls = []
    monkeypatch.setattr(models, "warm_device", lambda: calls.append(1))
    with TestClient(create_app(allowed_hosts=TEST_HOSTS)):
        assert calls == [1]
