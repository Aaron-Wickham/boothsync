#!/usr/bin/env bash
# BoothSync setup: checks tools, installs engine and UI dependencies, creates ~/.boothsync/luts.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

need() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required tool: $1. $2" >&2
    exit 1
  fi
}

need brew "Install Homebrew from https://brew.sh"
need ffmpeg "Run: brew install ffmpeg"
need ffprobe "Run: brew install ffmpeg"
need uv "Run: brew install uv"
need node "Run: brew install node"

# the versions in the lock files, which setup never changes
echo "Syncing engine dependencies..."
(cd "$ROOT/engine" && uv sync --frozen)

if [ -f "$ROOT/ui/package.json" ]; then
  echo "Installing UI dependencies..."
  (cd "$ROOT/ui" && npm ci)
fi

echo "Downloading analysis models (beat_this, Demucs; ~170 MB, one time)..."
if ! (cd "$ROOT/engine" && uv run python -m boothsync.analysis.models --download); then
  echo "Model download failed; analysis will retry on first use. Re-run: cd engine && uv run python -m boothsync.analysis.models --download" >&2
fi

# the app folder (~/.boothsync, or BOOTHSYNC_HOME)
mkdir -p "$(cd "$ROOT/engine" && uv run python -m boothsync.paths | tail -n 1)/luts"
echo "Setup complete."
