#!/bin/bash
# Sets up scripts/auto-release.sh on this Mac, once: two clean copies of main (their own clones, detached:
# nobody edits them), ~/.boothsync-release/build for the shared installer and ~/.boothsync-release/app for this Mac's
# BoothSync. Clones, not worktrees: macOS keeps background jobs out of ~/Documents, where a worktree's git
# data would live. Seeded with the slow build parts this checkout already has (ffmpeg, the models); then a
# launchd agent that runs the auto-release every 15 minutes and at login (it releases at most once a day:
# see auto-release.sh). Safe to run again.
#   --demo "<project name or folder>": also copy that project to ~/.boothsync-release/demo, the set the website's
#   product images are taken from on each release (scripts/make-demo.py: its previews are copies of its own;
#   ~/.boothsync and ~/.setcut are never touched). The website shows it as "Friday Night Set", or the
#   --demo-title "<title>" given, and its music file as "Mixer recording". Its footage and music must be
#   on this Mac at each release: with any of it offline the images are not retaken (the last ones stand).
#   Run it again to refresh the copy from the project as it is now.
# Undo: launchctl bootout gui/$(id -u)/app.boothsync.auto-release; rm ~/Library/LaunchAgents/app.boothsync.auto-release.plist
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"     # desktop/ of the checkout this runs from
REPO="$(cd "$HERE/.." && pwd)"
ROOT="$HOME/.boothsync-release"
LABEL="app.boothsync.auto-release"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

# Before the rename to BoothSync all of this lived in ~/.multicut, run by app.multicut.auto-release. The first
# setup after it stops that agent and carries the folder over, cloned (APFS: instant, no extra space), so the
# builds, the release state, the website's state and the demo copy go on where they were. The old folder
# is left as it was: delete it once the new one has run.
OLD_ROOT="$HOME/.multicut"
OLD_LABEL="app.multicut.auto-release"
if [[ -d "$OLD_ROOT" && ! -d "$ROOT" ]]; then
  if pgrep -qf "$OLD_ROOT/auto-release.sh"; then
    echo "a release is running from $OLD_ROOT: run this again once it has finished ($OLD_ROOT/auto-release.log)" >&2
    exit 1
  fi
  launchctl bootout "gui/$(id -u)/$OLD_LABEL" 2>/dev/null || true
  rm -f "$HOME/Library/LaunchAgents/$OLD_LABEL.plist"
  rm -rf "$ROOT.copying"
  cp -cR "$OLD_ROOT" "$ROOT.copying" 2>/dev/null || { rm -rf "$ROOT.copying"; cp -R "$OLD_ROOT" "$ROOT.copying"; }
  # the Python environments' scripts name the old folder: uv makes them again on the next run
  rm -rf "$ROOT.copying/build/engine/.venv" "$ROOT.copying/app/engine/.venv"
  # this Mac's BoothSync runs from app/: installed again, from the new folder, on the next run
  rm -f "$ROOT.copying/state/app-installed" "$ROOT.copying/state/app-failed" "$ROOT.copying/auto-release.sh"
  if [[ -f "$ROOT.copying/demo/projects.json" ]]; then
    sed -i '' "s#$OLD_ROOT/#$ROOT/#g" "$ROOT.copying/demo/projects.json"
  fi
  mv "$ROOT.copying" "$ROOT"
  echo "carried $OLD_ROOT over to $ROOT; $OLD_ROOT is left as it was (delete it once the new one has run)"
fi
mkdir -p "$ROOT/state"
DEMO=""
DEMO_TITLE="Friday Night Set"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --demo) DEMO="${2:?--demo needs a project name or folder}"; shift 2 ;;
    --demo-title) DEMO_TITLE="${2:?--demo-title needs a title}"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 1 ;;
  esac
done

# the repo is Aaron-Wickham/boothsync now (GitHub redirects the old name)
ORIGIN="$(git -C "$REPO" remote get-url origin | sed -E 's#/multicut(\.git)?$#/boothsync\1#')"
for dir in build app; do
  if [[ -f "$ROOT/$dir/.git" ]]; then  # a worktree from an earlier setup: its git data is in ~/Documents
    git -C "$REPO" worktree remove --force "$ROOT/$dir"
  fi
  if [[ ! -d "$ROOT/$dir/.git" ]]; then
    git clone -q "$ORIGIN" "$ROOT/$dir"
    git -C "$ROOT/$dir" checkout -q --detach origin/main
    echo "made $ROOT/$dir"
  fi
  git -C "$ROOT/$dir" remote set-url origin "$ORIGIN"
done
# the parts that take longest to make, if this checkout has them: ffmpeg (a source build) and the models
for part in bin models-home; do
  if [[ -d "$HERE/build/$part" && ! -d "$ROOT/build/desktop/build/$part" ]]; then
    cp -R "$HERE/build/$part" "$ROOT/build/desktop/build/$part"
  fi
done

if [[ -n "$DEMO" ]]; then
  # a project folder as given, else the project of that name in the projects list (read, never changed)
  if [[ -f "$DEMO/project.json" ]]; then
    SRC="$DEMO"
  else
    FIND='import json,os,sys; h=os.path.expanduser("~/.boothsync"); h=h if os.path.isdir(h) else os.path.expanduser("~/.setcut"); r=json.load(open(h+"/projects.json")); m=[v["folder"] for v in r.values() if v["name"]==os.environ["DEMO"]]; m or sys.exit(1); print(m[0])'
    SRC="$(DEMO="$DEMO" python3 -c "$FIND")" || { echo "no project folder at $DEMO, and no project of that name in the projects list (~/.boothsync/projects.json)"; exit 1; }
  fi
  python3 "$HERE/scripts/make-demo.py" "$SRC" "$ROOT" "$DEMO_TITLE"
fi

cp "$HERE/scripts/auto-release.sh" "$ROOT/auto-release.sh" && chmod +x "$ROOT/auto-release.sh"
# the auto-release's settings, when they are set as this runs, go into the agent's environment:
#   BOOTHSYNC_RELEASE_EVERY_HOURS=12 BOOTHSYNC_CAPTURE_PORT=8811 npm run setup-auto-release
SETTINGS=""
for name in BOOTHSYNC_RELEASE_EVERY_HOURS BOOTHSYNC_CAPTURE_PORT; do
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
