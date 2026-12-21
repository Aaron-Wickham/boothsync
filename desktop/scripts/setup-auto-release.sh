#!/bin/bash
# Sets up scripts/auto-release.sh on this Mac, once: two clean copies of main (their own clones, detached:
# nobody edits them), ~/.multicut/build for the shared installer and ~/.multicut/app for this Mac's
# BoothSync. Clones, not worktrees: macOS keeps background jobs out of ~/Documents, where a worktree's git
# data would live. Seeded with the slow build parts this checkout already has (ffmpeg, the models); then a
# launchd agent that runs the auto-release every 15 minutes and at login (it releases at most once a day:
# see auto-release.sh). Safe to run again.
#   --demo "<project name>": also copy that project to ~/.multicut/demo, the set the website's product
#   images are taken from on each release (its proxies are linked, read-only; ~/.boothsync and ~/.setcut are never touched).
#   Run it again to refresh the copy from the project as it is now.
# Undo: launchctl bootout gui/$(id -u)/app.multicut.auto-release; rm ~/Library/LaunchAgents/app.multicut.auto-release.plist
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"     # desktop/ of the checkout this runs from
REPO="$(cd "$HERE/.." && pwd)"
ROOT="$HOME/.multicut"
LABEL="app.multicut.auto-release"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
mkdir -p "$ROOT/state"
DEMO=""
if [[ "${1:-}" == "--demo" ]]; then DEMO="${2:?--demo needs a project name}"; fi

ORIGIN="$(git -C "$REPO" remote get-url origin)"
for dir in build app; do
  if [[ -f "$ROOT/$dir/.git" ]]; then  # a worktree from an earlier setup: its git data is in ~/Documents
    git -C "$REPO" worktree remove --force "$ROOT/$dir"
  fi
  if [[ ! -d "$ROOT/$dir/.git" ]]; then
    git clone -q "$ORIGIN" "$ROOT/$dir"
    git -C "$ROOT/$dir" checkout -q --detach origin/main
    echo "made $ROOT/$dir"
  fi
done
# the parts that take longest to make, if this checkout has them: ffmpeg (a source build) and the models
for part in bin models-home; do
  if [[ -d "$HERE/build/$part" && ! -d "$ROOT/build/desktop/build/$part" ]]; then
    cp -R "$HERE/build/$part" "$ROOT/build/desktop/build/$part"
  fi
done

if [[ -n "$DEMO" ]]; then
  # the project, as the registry names it: a copy of its folder, the proxies linked rather than copied
  FIND='import json,os,sys; h=os.path.expanduser("~/.boothsync"); h=h if os.path.isdir(h) else os.path.expanduser("~/.setcut"); r=json.load(open(h+"/projects.json")); m=[(k,v["folder"]) for k,v in r.items() if v["name"]==os.environ["DEMO"]]; m or sys.exit(1); print(m[0][int(sys.argv[1])])'
  PID="$(DEMO="$DEMO" python3 -c "$FIND" 0)" || { echo "no project named $DEMO in the projects list (~/.boothsync/projects.json)"; exit 1; }
  SRC="$(DEMO="$DEMO" python3 -c "$FIND" 1)"
  DST="$ROOT/demo/projects/$(basename "$SRC")"
  rm -rf "$ROOT/demo/projects"
  mkdir -p "$DST"
  rsync -a --exclude proxies --exclude exports "$SRC/" "$DST/"
  ln -s "$SRC/proxies" "$DST/proxies"
  DST="$DST" PID="$PID" DEMO="$DEMO" python3 -c 'import json,os; json.dump({os.environ["PID"]: {"folder": os.environ["DST"], "name": os.environ["DEMO"], "created_at": "2026-01-01T00:00:00+00:00"}}, open(os.path.expanduser("~/.multicut/demo/projects.json"), "w"))'
  echo "{\"project\": \"$PID\", \"name\": \"$DEMO\"}" >"$ROOT/demo.json"
  echo "demo copy of $DEMO in $ROOT/demo (the website's images)"
fi

cp "$HERE/scripts/auto-release.sh" "$ROOT/auto-release.sh" && chmod +x "$ROOT/auto-release.sh"
# the auto-release's settings, when they are set as this runs, go into the agent's environment:
#   MULTICUT_RELEASE_EVERY_HOURS=12 MULTICUT_CAPTURE_PORT=8811 npm run setup-auto-release
SETTINGS=""
for name in MULTICUT_RELEASE_EVERY_HOURS MULTICUT_CAPTURE_PORT; do
  value="${!name:-}"
  if [[ "$value" =~ ^[0-9]+$ ]]; then
    SETTINGS="$SETTINGS<key>$name</key><string>$value</string>"
  elif [[ -n "$value" ]]; then
    echo "$name must be a whole number (got: $value)" >&2
    exit 1
  fi
done
if [[ -n "$SETTINGS" ]]; then SETTINGS="<key>EnvironmentVariables</key><dict>$SETTINGS</dict>"; fi
mkdir -p "$(dirname "$PLIST")"
cat >"$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$ROOT/auto-release.sh</string></array>
  <key>StartInterval</key><integer>900</integer>
  <key>RunAtLoad</key><true/>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key><string>$ROOT/launchd.log</string>
  <key>StandardErrorPath</key><string>$ROOT/launchd.log</string>
  $SETTINGS
</dict>
</plist>
PL
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "auto-release on: main is checked every 15 minutes and released at most once a day. Log: $ROOT/auto-release.log"
