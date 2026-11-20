#!/bin/bash
# Freezes the engine (its Python, libraries and code) into build/engine/multicut-engine, the folder the
# shared app ships as resources/engine. Needs the engine's uv environment (scripts/setup.sh).
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ENGINE="$HERE/../engine"
WORK="${TMPDIR:-/tmp}/multicut-pyinstaller"

cd "$ENGINE"
uv sync --group bundle --frozen
uv run --group bundle --frozen pyinstaller --noconfirm --clean \
  --distpath "$WORK/dist" --workpath "$WORK/work" packaging/multicut-engine.spec
rm -rf "$HERE/build/engine"
mkdir -p "$HERE/build/engine"
cp -R "$WORK/dist/multicut-engine/." "$HERE/build/engine/"
echo "Engine frozen into $HERE/build/engine ($(du -sh "$HERE/build/engine" | cut -f1))"
