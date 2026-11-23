"""multicut-engine --self-test (engine/packaging/multicut_engine.py): the libraries import and the bundled
weights' headers read; OK, else exit 1 (desktop/scripts/smoke-engine.sh runs it on the frozen engine)."""
from __future__ import annotations

import importlib.util
import json
import struct
import zipfile
from pathlib import Path

import pytest

ENTRY = Path(__file__).resolve().parents[1] / "packaging" / "multicut_engine.py"


@pytest.fixture
def entry(monkeypatch):
    spec = importlib.util.spec_from_file_location("multicut_engine_under_test", ENTRY)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    monkeypatch.setattr(mod, "SELF_TEST_IMPORTS", ("json", "numpy"))  # the real list imports PyTorch: slow
    monkeypatch.delenv("SETCUT_BUNDLED_MODELS", raising=False)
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
    _safetensors(root / "hf" / "snap" / "955717e8.safetensors", {"w": {"dtype": "F32", "shape": [2], "data_offsets": [0, 8]}})
    _ckpt(root / "torch" / "hub" / "checkpoints" / "beat_this-final0.ckpt")
    return root


def test_ok_with_good_weights(entry, tmp_path, capsys):
    assert entry.self_test(str(_models(tmp_path / "models"))) == 0
    out = capsys.readouterr().out
    assert out.rstrip().endswith("OK")
    assert "import numpy: ok" in out and "beat_this-final0.ckpt: ok" in out


def test_models_from_the_apps_variable(entry, tmp_path, monkeypatch):
    monkeypatch.setenv("SETCUT_BUNDLED_MODELS", str(_models(tmp_path / "m")))
    assert entry.self_test() == 0


def test_a_damaged_header_fails(entry, tmp_path, capsys):
    root = _models(tmp_path / "models")
    (root / "hf" / "snap" / "955717e8.safetensors").write_bytes(b"\xff" * 64)
    assert entry.self_test(str(root)) == 1
    assert "self-test FAILED" in capsys.readouterr().out


def test_a_checkpoint_without_its_index_fails(entry, tmp_path):
    root = _models(tmp_path / "models")
    _ckpt(root / "torch" / "hub" / "checkpoints" / "beat_this-final0.ckpt", inner="other.bin")
    assert entry.self_test(str(root)) == 1


def test_missing_weights_or_a_library_fail(entry, tmp_path, monkeypatch, capsys):
    only_one = tmp_path / "models"
    _ckpt(only_one / "x.ckpt")
    assert entry.self_test(str(only_one)) == 1
    assert entry.self_test(str(tmp_path / "nowhere")) == 1
    monkeypatch.setattr(entry, "SELF_TEST_IMPORTS", ("no_such_library_here",))
    assert entry.self_test(str(_models(tmp_path / "m2"))) == 1
    assert "ModuleNotFoundError" in capsys.readouterr().out
