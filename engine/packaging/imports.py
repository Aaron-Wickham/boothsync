"""Every module BoothSync's code imports from elsewhere, one per line, sorted: what decides which libraries the frozen
engine holds (PyInstaller goes by the same import statements). Part of the runtime pack's key
(desktop/scripts/runtime-pack.js), so a new import gets a new pack and other changes to the code don't. Standard library
only: it runs before anything is installed (uv has the Python).

    uv run --no-project --python 3.12 python -I engine/packaging/imports.py engine/src engine/packaging/boothsync_engine.py
"""
import ast
import sys
from pathlib import Path


def imported(source: str) -> set[str]:
    out: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            out |= {a.name for a in node.names}
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            # a name may be a module of its own (from scipy import signal)
            out |= {node.module, *(f"{node.module}.{a.name}" for a in node.names)}
    return {n for n in out if n.split(".")[0] != "boothsync"}


if __name__ == "__main__":
    files = [f for a in sys.argv[1:] for f in ([Path(a)] if Path(a).is_file() else Path(a).rglob("*.py"))]
    if not files:
        sys.exit("no Python files there")
    print("\n".join(sorted(set().union(*(imported(f.read_text(encoding="utf-8")) for f in files)))))
