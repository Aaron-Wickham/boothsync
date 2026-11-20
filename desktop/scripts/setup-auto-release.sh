#!/bin/bash
# Sets up scripts/auto-release.sh on this Mac, once: two clean copies of main (their own clones, detached:
# nobody edits them), ~/.multicut/build for the shared installer and ~/.multicut/app for this Mac's
# MultiCut. Clones, not worktrees: macOS keeps background jobs out of ~/Documents, where a worktree's git
# data would live. Seeded with the slow build parts this checkout already has (ffmpeg, the models); then a
# launchd agent that runs the auto-release every 15 minutes and at login. Safe to run again.
# Undo: launchctl bootout gui/$(id -u)/app.multicut.auto-release; rm ~/Library/LaunchAgents/app.multicut.auto-release.plist
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"     # desktop/ of the checkout this runs from
REPO="$(cd "$HERE/.." && pwd)"
ROOT="$HOME/.multicut"
LABEL="app.multicut.auto-release"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
mkdir -p "$ROOT/state"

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

cp "$HERE/scripts/auto-release.sh" "$ROOT/auto-release.sh" && chmod +x "$ROOT/auto-release.sh"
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
</dict>
</plist>
PL
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "auto-release on: every 15 minutes. Log: $ROOT/auto-release.log"
