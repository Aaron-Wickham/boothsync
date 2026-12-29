#!/usr/bin/env bash
# BoothSync launcher: rebuilds the UI if stale, starts the engine, opens the browser.
# Env: BOOTHSYNC_PORT (default 8765), BOOTHSYNC_HOME (default ~/.boothsync), BOOTHSYNC_NO_OPEN=1 (skip opening the browser).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${BOOTHSYNC_PORT:-8765}"
URL="http://127.0.0.1:$PORT"
HOME_DIR="$(cd "$ROOT/engine" && uv run python -m boothsync.paths)"
LOG="$HOME_DIR/engine.log"
LOCK="$HOME_DIR/engine.lock"
source "$ROOT/scripts/engine-lock.sh"  # one engine at a time on the same projects

open_browser() {
  if [ "${BOOTHSYNC_NO_OPEN:-}" = "1" ]; then
    echo "(BOOTHSYNC_NO_OPEN=1: not opening $URL)"
  else
    open "$URL"
  fi
}

# the app's own engine is already on these projects: a second one could lose what the first saves
app_is_open() { [[ "$(engine_lock_holder "$LOCK")" == *" app" ]]; }
stop_for_app() {
  echo "BoothSync is open in the app. Use its window, or quit it first." >&2
  exit 1
}
if app_is_open; then stop_for_app; fi

healthy() { curl -fs --max-time 2 "$URL/api/health" >/dev/null 2>&1; }

if healthy; then
  echo "BoothSync is already running at $URL."
  open_browser
  exit 0
fi

if [ ! -d "$ROOT/engine/.venv" ]; then
  echo "BoothSync is not set up yet. Run: $ROOT/scripts/setup.sh" >&2
  exit 1
fi

# Rebuild the UI when dist is missing or any source file is newer than the built index.
DIST_INDEX="$ROOT/ui/dist/index.html"
needs_build=0
if [ ! -f "$DIST_INDEX" ]; then
  needs_build=1
elif [ -n "$(find "$ROOT/ui/src" "$ROOT/ui/index.html" "$ROOT/ui/package.json" -type f -newer "$DIST_INDEX" -print -quit 2>/dev/null)" ]; then
  needs_build=1
fi
if [ "$needs_build" = 1 ]; then
  echo "Building the UI..."
  (cd "$ROOT/ui" && npm run build)
fi

mkdir -p "$HOME_DIR"

if ! engine_lock_take "$LOCK" "$PORT"; then
  if app_is_open; then stop_for_app; fi
  echo "BoothSync is already starting in another window ($(engine_lock_holder "$LOCK"))." >&2
  exit 1
fi
trap 'engine_lock_release "$LOCK"' EXIT

# Background waiter: poll /api/health for up to 30 s, then open the browser.
(
  for _ in $(seq 1 60); do
    if healthy; then
      open_browser
      exit 0
    fi
    sleep 0.5
  done
  echo "BoothSync engine did not answer on $URL within 30 s. Check $LOG." >&2
) &
WAITER=$!
trap 'kill "$WAITER" 2>/dev/null || true; engine_lock_release "$LOCK"' EXIT
trap 'exit 130' INT TERM

echo "Starting BoothSync engine on $URL (log: $LOG). Press Ctrl-C to stop."
cd "$ROOT/engine"
set +e
uv run uvicorn boothsync.app:create_app --factory --host 127.0.0.1 --port "$PORT" 2>&1 | tee -a "$LOG"
status=${PIPESTATUS[0]}
exit "$status"
