#!/bin/bash
# Freezes the engine (its Python, libraries and code) into build/engine/boothsync-engine, the folder the
# shared app ships as resources/engine. Needs the engine's uv environment (scripts/setup.sh).
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ENGINE="$HERE/../engine"
WORK="$HERE/build/pyinstaller"  # kept between builds: its cache is what makes a re-freeze quicker

STAMP="$HERE/build/engine/.inputs"

# What the frozen engine is made of, as git sees it: its code, packaging and locked libraries. Only when
# none of it has uncommitted changes (a clean copy of main, as the auto-release builds from) is it a key:
# the same key as the last freeze means the same engine, and the freeze (about 2 minutes) is skipped.
cd "$ENGINE"
KEY=""
if [[ -z "$(git status --porcelain -- . 2>/dev/null)" ]]; then
  KEY=$(git rev-parse HEAD:engine/src HEAD:engine/packaging HEAD:engine/pyproject.toml HEAD:engine/uv.lock 2>/dev/null | shasum | cut -d' ' -f1) || KEY=""
fi
# For the small installer (BOOTHSYNC_CODE_APART=1) BoothSync's own code stays out of it: the app has that, and the freeze
# is only the libraries, the same as long as the runtime pack's key is.
APART="${BOOTHSYNC_CODE_APART:-}"
if [[ "$APART" == "1" ]]; then KEY="apart-$(node "$HERE/scripts/runtime-pack.js" key)"; fi
if [[ -n "$KEY" && -x "$HERE/build/engine/boothsync-engine" && "$(cat "$STAMP" 2>/dev/null)" == "$KEY" ]]; then
  echo "Engine unchanged since its last freeze: reusing $HERE/build/engine"
  exit 0
fi

uv sync --group bundle --frozen
# no --clean: PyInstaller's cache of the libraries' analysis (the slow part) carries over between builds
uv run --group bundle --frozen pyinstaller --noconfirm \
  --distpath "$WORK/dist" --workpath "$WORK/work" packaging/boothsync-engine.spec
rm -rf "$HERE/build/engine"
mkdir -p "$HERE/build/engine"
cp -R "$WORK/dist/boothsync-engine/." "$HERE/build/engine/"
if [[ "$APART" == "1" ]]; then touch "$HERE/build/engine/.apart"; fi
[[ -n "$KEY" ]] && echo "$KEY" >"$STAMP"
echo "Engine frozen into $HERE/build/engine ($(du -sh "$HERE/build/engine" | cut -f1))"
