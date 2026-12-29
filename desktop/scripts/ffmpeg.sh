#!/bin/bash
# The shared app's ffmpeg, built again when build-ffmpeg.sh changed since it was made. That script only looks at the
# version, so new configure flags alone would have kept the old binaries, and the license page (written from the
# script) would describe a build that isn't the one shipped. This is a file of its own because build-ffmpeg.sh is part
# of the runtime pack's key: any edit there makes everyone download the pack again.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$HERE/build/bin"
MADE_BY="$OUT/.ffmpeg-made-by"
NOW="$(shasum -a 256 "$HERE/scripts/build-ffmpeg.sh" | cut -d' ' -f1)"

if [[ "$(cat "$MADE_BY" 2>/dev/null || true)" != "$NOW" ]]; then rm -f "$OUT/ffmpeg" "$OUT/ffprobe" "$MADE_BY"; fi
"$HERE/scripts/build-ffmpeg.sh"
echo "$NOW" >"$MADE_BY"
