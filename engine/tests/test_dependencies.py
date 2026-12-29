"""What the engine imports is what it asks for: a package that only comes along with another one goes when that one drops it."""
from __future__ import annotations

import ast
import re
import sys
import tomllib
from importlib.metadata import packages_distributions
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
PROJECT = tomllib.loads((ENGINE / "pyproject.toml").read_text(encoding="utf-8"))
PART_OF = {"pydantic-core": "pydantic", "pyobjc-core": "pyobjc-framework-quartz"}  # never without it


def _plain(name: str) -> str:
    return re.sub(r"[-_.]+", "-", re.split(r"[\[<>=~! ;]", name, maxsplit=1)[0]).lower()


def _imported() -> set[str]:
    out = set()
    for f in [*(ENGINE / "src").rglob("*.py"), ENGINE / "packaging" / "boothsync_engine.py"]:
        for node in ast.walk(ast.parse(f.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                out |= {a.name.split(".")[0] for a in node.names}
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                out.add(node.module.split(".")[0])
    return out - set(sys.stdlib_module_names) - {"boothsync"}


def test_every_package_imported_is_declared():
    declared = {_plain(d) for d in PROJECT["project"]["dependencies"]}
    comes_from = packages_distributions()
    missing = {}
    for module in _imported():
        dists = {_plain(d) for d in comes_from.get(module, [])}
        if dists and not any(PART_OF.get(d, d) in declared for d in dists):
            missing[module] = dists
    assert missing == {}
    assert {"pyyaml", "anyio", "truststore", "certifi"} <= declared


def test_the_beat_tracker_is_one_commit_and_the_lock_has_it():
    rev = PROJECT["tool"]["uv"]["sources"]["beat-this"]["rev"]
    assert re.fullmatch(r"[0-9a-f]{40}", rev)
    locked = next(p for p in tomllib.loads((ENGINE / "uv.lock").read_text(encoding="utf-8"))["package"] if p["name"] == "beat-this")
    assert locked["source"]["git"].endswith(f"#{rev}")
