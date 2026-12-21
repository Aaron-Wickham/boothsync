#!/bin/bash
# Fetches the beat tracker's weights (beat_this final0, MIT like its code) into build/models, laid out like
# ~/.boothsync/models, for the shared app to ship as resources/models: its first analysis copies them in (no
# download for the beat tracker). Starts from this Mac's own copy when it has one; the engine's
# ensure_beat_model checks and completes it.
#
# The stem model (Demucs htdemucs) is NOT shipped: its author states no licence for its weights. The
# engine downloads it once, on first need, from its author's Hugging Face page, pinned and checked
# (engine/src/boothsync/analysis/stem_model.py). Nothing of it may be in build/models; verify() refuses it.
#
# What ships is checked, not trusted: each weight file must have the SHA-256 written below, wherever it
# came from (a download, this Mac's ~/.boothsync/models, an earlier build). build/models is reused only
# while it still passes that check. When the engine moves to new weights, the check fails and names the
# file: read its new checksum with `shasum -a 256 <file>`, make sure it is the file you meant, and
# update WEIGHTS.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$HERE/build/models-home"

# "<sha256> <path inside build/models>": beat_this final0
WEIGHTS=(
  "8c328b45f59d8dd3dff219253ff6a8d6482be57d0133a29140e2febbf8eb8331 torch/hub/checkpoints/beat_this-final0.ckpt"
)

# verify <folder> [quiet]: every weight file is there with its checksum, the beat tracker is marked ready,
# and nothing of the stem model is there
verify() {
  local dir="$1" quiet="${2:-}" line sum file got
  for line in "${WEIGHTS[@]}"; do
    sum="${line%% *}"
    file="${line#* }"
    if [[ ! -f "$dir/$file" ]]; then
      [[ -n "$quiet" ]] || echo "models: missing $file" >&2
      return 1
    fi
    got="$(shasum -a 256 "$dir/$file" | cut -d' ' -f1)"
    if [[ "$got" != "$sum" ]]; then
      [[ -n "$quiet" ]] || echo "models: $file has checksum $got, expected $sum" >&2
      return 1
    fi
  done
  if [[ -e "$dir/hf" || -e "$dir/htdemucs" || -e "$dir/.demucs.ready" ]]; then
    [[ -n "$quiet" ]] || echo "models: the stem model (Demucs) is in $dir: it must not ship" >&2
    return 1
  fi
  [[ -f "$dir/.beat_this.ready" ]]
}

if [[ -f "$HERE/build/models/.complete" ]] && verify "$HERE/build/models" quiet; then
  echo "Models already in $HERE/build/models (checksums match)"
  exit 0
fi

mkdir -p "$OUT/models/torch"
# this Mac's app folder (~/.boothsync; ~/.setcut on a Mac whose app hasn't run since the rename)
MINE="$HOME/.boothsync"; [[ -d "$MINE" ]] || MINE="$HOME/.setcut"
if [[ -d "$MINE/models/torch" && ! -f "$OUT/models/.beat_this.ready" ]]; then
  cp -R "$MINE/models/torch/." "$OUT/models/torch/"   # read only: the beat tracker's copy
fi
cd "$HERE/../engine"
BOOTHSYNC_HOME="$OUT" uv run --frozen python -c \
  "from boothsync.analysis import models; models.ensure_beat_model()"
rm -rf "$HERE/build/models"
mkdir -p "$HERE/build/models"
cp -RL "$OUT/models/torch" "$HERE/build/models/torch"   # the beat tracker only: never hf/ (the stem model)
cp "$OUT/models/.beat_this.ready" "$HERE/build/models/"
chmod -R u+w,a+r "$HERE/build/models"
find "$HERE/build/models" -name "*.lock" -delete
if ! verify "$HERE/build/models"; then
  echo "models: build/models did not pass its checksums; nothing is shipped from it (see the top of $0)." >&2
  echo "models: to fetch them afresh, delete $OUT and run this again." >&2
  exit 1
fi
touch "$HERE/build/models/.complete"
echo "Models in $HERE/build/models ($(du -sh "$HERE/build/models" | cut -f1)), checksums match"
