#!/bin/bash
# Builds boothsync-color, which draws the color of a saved video on the graphics chip (native/color/main.swift), into
# build/bin beside ffmpeg. Apple's own frameworks only. Without it a save still works, at ffmpeg's pace.
#   --optional: no Swift on this Mac is no error (running the app from source).
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$HERE/native/color/main.swift"
OUT="$HERE/build/bin/boothsync-color"

if [[ -x "$OUT" && "$OUT" -nt "$SRC" && "$OUT" -nt "$0" ]]; then
  echo "boothsync-color already built in $HERE/build/bin"
  exit 0
fi
if ! xcrun --find swiftc >/dev/null 2>&1; then
  echo "boothsync-color needs Xcode's command line tools (xcode-select --install)" >&2
  [[ "${1:-}" == "--optional" ]] && exit 0
  exit 1
fi
mkdir -p "$HERE/build/bin"
TMP="$OUT.$$"
trap 'rm -f "$TMP"' EXIT
xcrun swiftc -O -swift-version 5 -target arm64-apple-macos13.0 -framework Metal -framework Foundation "$SRC" -o "$TMP"
strip "$TMP"
codesign --force --sign - --identifier boothsync-color "$TMP"
if otool -L "$TMP" | tail -n +2 | grep -Ev "^\s+/(usr/lib|System/Library)/"; then echo "unexpected library link" >&2; exit 1; fi
mv "$TMP" "$OUT"
echo "Built $OUT"
