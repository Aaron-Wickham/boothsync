#!/usr/bin/env bash
# A scratch engine on a copy of a project. The real project and ~/.boothsync are only read.
#   scratch.sh start "<project folder>" [port]   copy the project (if not copied yet), build the UI if stale, start the engine
#   scratch.sh stop [port]                       stop that engine
#   scratch.sh reset "<project folder>" [port]   stop, throw the copy away, copy again, start
# The copy lives in <repo>/.scratch/<port>/ (ignored by git). Prints the URL and the project id.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
CMD="${1:-}"; SRC="${2:-}"; PORT="${3:-8766}"
if [ "$CMD" = "stop" ]; then PORT="${2:-8766}"; fi
case "$PORT" in "" | *[!0-9]*) echo "The port is digits only: $PORT" >&2; exit 1 ;; esac
[ "$PORT" != "8765" ] || { echo "Port 8765 is the real app's. Pick another." >&2; exit 1; }
DIR="$ROOT/.scratch/$PORT"; HOME_DIR="$DIR/home"; PIDFILE="$DIR/engine.pid"; URL="http://127.0.0.1:$PORT"

stop() {
  if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then kill "$(cat "$PIDFILE")"; fi
  rm -f "$PIDFILE"
}

case "$CMD" in
  stop) stop; echo "Stopped."; exit 0 ;;
  reset) stop; rm -rf "$DIR" ;;
  start) ;;
  *) sed -n 2,6p "${BASH_SOURCE[0]}"; exit 1 ;;
esac
[ -f "$SRC/project.json" ] || { echo "No project.json in: $SRC" >&2; exit 1; }

mkdir -p "$HOME_DIR"
COPY="$DIR/project"
if [ ! -f "$COPY/project.json" ]; then
  cp -c -R "$SRC" "$COPY"   # APFS clone: almost no space
  # the copy's proxies are its own (the engine refuses a proxy outside the project), and the copy is registered in the scratch home
  python3 - "$SRC" "$COPY" "$HOME_DIR" <<'PY'
import json, sys, pathlib
src, copy, home = (pathlib.Path(p).resolve() for p in sys.argv[1:4])
pj = copy / "project.json"
text = pj.read_text(encoding="utf-8")
p = json.loads(text)
for cam in p.get("cameras", []):
    for rec in cam.get("recordings", []):
        if rec.get("proxy_path"):
            rec["proxy_path"] = str(copy / "proxies" / pathlib.Path(rec["proxy_path"]).name)
# exports of the copy stay in the copy, not in the folder the real project saves to
(p.get("export_settings") or {}).pop("folder", None)
pj.write_text(json.dumps(p, indent=2), encoding="utf-8")
reg = {p["id"]: {"folder": str(copy), "name": p.get("name", copy.name), "created_at": p.get("created_at")}}
(home / "projects.json").write_text(json.dumps(reg, indent=2), encoding="utf-8")
PY
fi
PID_ID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$COPY/project.json")"

# the engine serves ui/dist: build it when a source file is newer
DIST="$ROOT/ui/dist/index.html"
if [ ! -f "$DIST" ] || [ -n "$(find "$ROOT/ui/src" "$ROOT/ui/index.html" -type f -newer "$DIST" -print -quit)" ]; then
  (cd "$ROOT/ui" && npm run build >/dev/null) || { echo "UI build failed: cd ui && npm run build" >&2; exit 1; }
fi

if ! curl -fs --max-time 2 "$URL/api/health" >/dev/null 2>&1; then
  cd "$ROOT/engine"
  BOOTHSYNC_HOME="$HOME_DIR" BOOTHSYNC_PORT="$PORT" nohup uv run uvicorn boothsync.app:create_app --factory \
    --host 127.0.0.1 --port "$PORT" >"$DIR/engine.log" 2>&1 &
  echo $! >"$PIDFILE"
  for _ in $(seq 1 80); do curl -fs --max-time 2 "$URL/api/health" >/dev/null 2>&1 && break; sleep 0.5; done
  curl -fs --max-time 2 "$URL/api/health" >/dev/null || { echo "The engine didn't start. See $DIR/engine.log" >&2; exit 1; }
fi
echo "url=$URL"
echo "project=$PID_ID"
echo "copy=$COPY"
echo "dev: cd ui && BOOTHSYNC_ENGINE=127.0.0.1:$PORT npm run dev   (then http://127.0.0.1:5173)"
