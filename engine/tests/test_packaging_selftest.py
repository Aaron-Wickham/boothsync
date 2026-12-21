"""boothsync-engine --self-test (engine/packaging/boothsync_engine.py): the libraries import, the stem model's
download is pinned, the bundled beat tracker's checkpoint reads and the stem model is not bundled; OK, else
exit 1 (desktop/scripts/smoke-engine.sh runs it on the frozen engine)."""
from __future__ import annotations

import importlib.util
import json
import struct
import zipfile
from pathlib import Path

import pytest

ENTRY = Path(__file__).resolve().parents[1] / "packaging" / "boothsync_engine.py"


@pytest.fixture
def entry(monkeypatch):
    spec = importlib.util.spec_from_file_location("boothsync_engine_under_test", ENTRY)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    monkeypatch.setattr(mod, "SELF_TEST_IMPORTS", ("json", "numpy"))  # the real list imports PyTorch: slow
    monkeypatch.delenv("BOOTHSYNC_BUNDLED_MODELS", raising=False)
    return mod


def _safetensors(path: Path, header: dict) -> None:
    raw = json.dumps(header).encode()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(struct.pack("<Q", len(raw)) + raw + b"\0" * 16)


def _ckpt(path: Path, inner: str = "archive/data.pkl") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(inner, b"\x80\x02}q\x00.")


def _models(root: Path) -> Path:
    """What the installer ships now: the beat tracker only."""
    _ckpt(root / "torch" / "hub" / "checkpoints" / "beat_this-final0.ckpt")
    (root / ".beat_this.ready").write_text("ok")
    return root


def test_ok_with_good_weights(entry, tmp_path, capsys):
    assert entry.self_test(str(_models(tmp_path / "models"))) == 0
    out = capsys.readouterr().out
    assert out.rstrip().endswith("OK")
    assert "import numpy: ok" in out and "beat_this-final0.ckpt: ok" in out
    assert "stem model download: pinned" in out


def test_models_from_the_apps_variable(entry, tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_BUNDLED_MODELS", str(_models(tmp_path / "m")))
    assert entry.self_test() == 0


def test_the_stem_model_in_the_bundle_fails(entry, tmp_path, capsys):
    """Its weights have no stated licence: BoothSync downloads them on first use and must never ship them."""
    root = _models(tmp_path / "models")
    _safetensors(root / "hf" / "models--adefossez--HTDemucs" / "snapshots" / "x" / "955717e8.safetensors",
                 {"w": {"dtype": "F32", "shape": [2], "data_offsets": [0, 8]}})
    assert entry.self_test(str(root)) == 1
    assert "the stem model is bundled" in capsys.readouterr().out
    other = _models(tmp_path / "other")
    (other / "htdemucs").mkdir()
    (other / "htdemucs" / "htdemucs.yaml").write_text("models: []")
    assert entry.self_test(str(other)) == 1


def test_an_unpinned_stem_download_fails(entry, tmp_path, monkeypatch, capsys):
    from boothsync.analysis import stem_model

    monkeypatch.setattr(stem_model, "REVISION", "main")
    assert entry.self_test(str(_models(tmp_path / "models"))) == 1
    assert "not a commit hash" in capsys.readouterr().out
    monkeypatch.undo()
    monkeypatch.setattr(entry, "SELF_TEST_IMPORTS", ("json",))
    monkeypatch.setattr(stem_model, "FILES", {"htdemucs.yaml": (21, "")})
    assert entry.self_test(str(_models(tmp_path / "m2"))) == 1
    assert "no pinned size and SHA-256" in capsys.readouterr().out


def test_a_checkpoint_without_its_index_fails(entry, tmp_path):
    root = _models(tmp_path / "models")
    _ckpt(root / "torch" / "hub" / "checkpoints" / "beat_this-final0.ckpt", inner="other.bin")
    assert entry.self_test(str(root)) == 1


def test_missing_weights_or_a_library_fail(entry, tmp_path, monkeypatch, capsys):
    no_beat_tracker = tmp_path / "models"
    no_beat_tracker.mkdir()
    (no_beat_tracker / ".beat_this.ready").write_text("ok")
    assert entry.self_test(str(no_beat_tracker)) == 1
    assert entry.self_test(str(tmp_path / "nowhere")) == 1
    monkeypatch.setattr(entry, "SELF_TEST_IMPORTS", ("no_such_library_here",))
    assert entry.self_test(str(_models(tmp_path / "m2"))) == 1
    assert "ModuleNotFoundError" in capsys.readouterr().out
