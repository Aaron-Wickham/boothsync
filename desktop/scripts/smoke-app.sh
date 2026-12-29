#!/bin/bash
# Does the packed BoothSync.app open? Runs the app electron-builder just made (or the one given as $1) the way a
# person's first launch does, on scratch settings and a port of its own (never ~/.boothsync, never 8765): its engine
# must start and its first screen must be drawn, which the app notes in <settings>/desktop/opened (scratch runs only,
# src/main.js). The small installer's engine is given to it from build/ instead of being downloaded: that pack may not
# be published yet. `npm run dist` and `npm run dist:runtime` run this last, so an app that doesn't open is never
# published. Not covered: the .dmg itself, macOS's own check of a downloaded copy, and the engine's download.
#   BOOTHSYNC_SMOKE_WAIT: seconds the first screen may take (default 240).
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
APP="${1:-$HERE/dist/mac-arm64/BoothSync.app}"
WAIT="${BOOTHSYNC_SMOKE_WAIT:-240}"
PARTS="${BOOTHSYNC_SMOKE_PARTS:-$HERE/build}"
RUN="$APP/Contents/MacOS/BoothSync"
[[ -x "$RUN" ]] || { echo "app smoke test: no app at $APP" >&2; exit 1; }

SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/boothsync-app.XXXXXX")"
DATA="$SCRATCH/home/desktop"
APID=""
cleanup() {
  if [[ -n "$APID" ]] && kill -0 "$APID" 2>/dev/null; then
    kill "$APID" 2>/dev/null || true  # it stops its engine and quits
    for _ in $(seq 1 20); do kill -0 "$APID" 2>/dev/null || break; sleep 1; done
    kill -9 "$APID" 2>/dev/null || true  # its engine sees it go and leaves too
  fi
  wait 2>/dev/null || true
  rm -rf "$SCRATCH" 2>/dev/null || { sleep 3; rm -rf "$SCRATCH"; } || true
}
trap cleanup EXIT

fail() {
  echo "app smoke test FAILED: $1" >&2
  echo "---- the app's output ----" >&2
  tail -n 20 "$SCRATCH/app.log" >&2 || true
  echo "---- its engine's ----" >&2
  tail -n 40 "$DATA/logs/engine.log" >&2 || true
  exit 1
}

mkdir -p "$DATA"
PACK="$(node -e 'const c = require(process.argv[1]); if (c.mode === "runtime") console.log(c.runtime.key, c.runtime.sha256)' "$APP/Contents/Resources/engine.json")"
if [[ -n "$PACK" ]]; then
  read -r KEY SHA <<<"$PACK"
  mkdir -p "$DATA/runtime/$KEY"
  for part in engine models bin; do
    cp -cR "$PARTS/$part" "$DATA/runtime/$KEY/" 2>/dev/null || cp -R "$PARTS/$part" "$DATA/runtime/$KEY/"
  done
  echo "$SHA" >"$DATA/runtime/$KEY/.complete"
fi

PORT="$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
env -u BOOTHSYNC_UI_DIST BOOTHSYNC_HOME="$SCRATCH/home" BOOTHSYNC_PORT="$PORT" "$RUN" >"$SCRATCH/app.log" 2>&1 &
APID=$!
for _ in $(seq 1 "$WAIT"); do
  if [[ -s "$DATA/opened" ]]; then
    echo "app smoke test passed: BoothSync $(cat "$DATA/opened") opened"
    exit 0
  fi
  kill -0 "$APID" 2>/dev/null || fail "the app ended before its first screen"
  sleep 1
done
fail "no first screen in $WAIT s"
