#!/bin/bash
# Does the frozen engine start? Runs build/engine/boothsync-engine (or the engine given as $1) the way the
# shared app does: its own ffmpeg first on the PATH, a spare port, and a scratch BOOTHSYNC_HOME (never
# ~/.boothsync). First `boothsync-engine --self-test` (the analysis libraries import, the stem model's
# first-use download is pinned to a revision and checksums, and build/models, or $BOOTHSYNC_SMOKE_MODELS,
# holds the beat tracker's checkpoint with a readable index and none of the stem model, which is never
# shipped: it prints OK). Then the engine itself:
# asks /api/health, checks the answer, stops the engine. Exit 0 only when:
#   - the self-test printed OK and exited 0;
#   - the engine answered within BOOTHSYNC_SMOKE_WAIT seconds (default 120: a cold start imports PyTorch);
#   - "ok" is true, ffmpeg and ffprobe were found, and the analysis libraries are all there;
#   - boothsync-color finds the graphics chip and draws with it;
#   - PyTorch itself imported (the engine logs "torch unavailable" when it didn't: the one sign that a
#     part the spec leaves out, engine/packaging/boothsync-engine.spec, was needed after all).
# `npm run dist` runs it right after the freeze, so a broken engine never reaches the installer.
#   BOOTHSYNC_SMOKE_PORT: the port to use (default: a free one).
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ENGINE="${1:-$HERE/build/engine/boothsync-engine}"
WAIT="${BOOTHSYNC_SMOKE_WAIT:-120}"
COLOR="${BOOTHSYNC_SMOKE_COLOR:-$HERE/build/bin/boothsync-color}"
[[ -x "$ENGINE" ]] || { echo "smoke test: no engine at $ENGINE (run scripts/build-engine.sh)" >&2; exit 1; }
"$COLOR" --check || { echo "smoke test FAILED: the color program ($COLOR) doesn't run on this Mac" >&2; exit 1; }

SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/boothsync-smoke.XXXXXX")"
LOG="$SCRATCH/engine.log"
EPID=""
cleanup() {
  if [[ -n "$EPID" ]]; then
    kill "$EPID" 2>/dev/null || true
    wait "$EPID" 2>/dev/null || true
  fi
  rm -rf "$SCRATCH"
}
trap cleanup EXIT

# an engine without BoothSync's own code (the small installer's) is given it, as the app does
if [[ -e "$(dirname "$ENGINE")/.apart" ]]; then
  export BOOTHSYNC_CODE="$HERE/../engine/src" BOOTHSYNC_CODE_CACHE="$SCRATCH/code-cache"
fi

# the libraries and the weights, before anything is served
MODELS="${BOOTHSYNC_SMOKE_MODELS:-$HERE/build/models}"
MODEL_ARGS=()
[[ -d "$MODELS" ]] && MODEL_ARGS=(--models "$MODELS")
if ! selftest="$(PATH="$HERE/build/bin:/usr/bin:/bin:/usr/sbin:/sbin" BOOTHSYNC_HOME="$SCRATCH/home" \
      "$ENGINE" --self-test ${MODEL_ARGS[@]+"${MODEL_ARGS[@]}"} 2>&1)" || [[ "$(tail -n 1 <<<"$selftest")" != "OK" ]]; then
  echo "smoke test FAILED: the engine's self-test" >&2
  echo "$selftest" | tail -n 20 >&2
  exit 1
fi
echo "self-test passed$([[ ${#MODEL_ARGS[@]} -gt 0 ]] && echo " (weights in $MODELS)")"

PORT="${BOOTHSYNC_SMOKE_PORT:-$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')}"
URL="http://127.0.0.1:$PORT/api/health"
mkdir -p "$SCRATCH/home"

PATH="$HERE/build/bin:/usr/bin:/bin:/usr/sbin:/sbin" BOOTHSYNC_HOME="$SCRATCH/home" BOOTHSYNC_PORT="$PORT" \
  BOOTHSYNC_UI_DIST="$HERE/../ui/dist" PYTHONUNBUFFERED=1 \
  "$ENGINE" --host 127.0.0.1 --port "$PORT" >"$LOG" 2>&1 &
EPID=$!

fail() {
  echo "smoke test FAILED: $1" >&2
  echo "---- the engine's output ----" >&2
  tail -n 40 "$LOG" >&2 || true
  exit 1
}

answer=""
for _ in $(seq 1 "$WAIT"); do
  if answer="$(curl -fs --max-time 60 "$URL" 2>/dev/null)" && [[ -n "$answer" ]]; then break; fi
  answer=""
  kill -0 "$EPID" 2>/dev/null || fail "the engine stopped before it answered"
  sleep 1
done
[[ -n "$answer" ]] || fail "no answer from $URL in $WAIT s"

problem="$(node -e '
  let h;
  try { h = JSON.parse(process.argv[1]); } catch { console.log("the answer was not JSON"); process.exit(0); }
  const a = h.analysis || {};
  const bad = [];
  if (h.ok !== true) bad.push("ok is not true");
  for (const tool of ["ffmpeg", "ffprobe"]) if (!h[tool] || /not found/.test(h[tool])) bad.push(tool + " not found");
  if (a.ready !== true) bad.push("analysis not ready: " + (a.detail || "no detail"));
  console.log(bad.join("; "));
' "$answer")"
[[ -z "$problem" ]] || fail "$problem"
if grep -q "torch unavailable" "$LOG"; then fail "PyTorch didn't import in the frozen engine"; fi

echo "smoke test passed: $(node -e 'const h=JSON.parse(process.argv[1]); console.log(`${h.ffmpeg}; analysis on ${h.analysis.device}`)' "$answer")"
