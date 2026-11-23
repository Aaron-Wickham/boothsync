#!/bin/bash
# Fetches the analysis weights (beat tracker, Demucs) into build/models, laid out like ~/.setcut/models,
# for the shared app to ship as resources/models: its first analysis copies them in (no download, works
# offline). Starts from this Mac's own copy when it has one; the engine's ensure_* checks and completes it.
#
# What ships is checked, not trusted: each weight file must have the SHA-256 written below, wherever it
# came from (a download, this Mac's ~/.setcut/models, an earlier build). build/models is reused only
# while it still passes that check. When the engine moves to new weights, the check fails and names the
# file: read its new checksum with `shasum -a 256 <file>`, make sure it is the file you meant, and
# update WEIGHTS.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$HERE/build/models-home"

# "<sha256> <path inside build/models>": Demucs htdemucs (Hugging Face snapshot) and beat_this final0
WEIGHTS=(
  "d9fa14133cfcc034a6758923bb3a8ca9f8dfd0b582134643bbf83f72c17576dd hf/models--adefossez--HTDemucs/snapshots/cbc8a9b1a87023b7fd74e7b3412e6321c0eab003/955717e8.safetensors"
  "8c328b45f59d8dd3dff219253ff6a8d6482be57d0133a29140e2febbf8eb8331 torch/hub/checkpoints/beat_this-final0.ckpt"
)

# verify <folder> [quiet]: every weight file is there with its checksum, and both models are marked ready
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
  [[ -f "$dir/.beat_this.ready" && -f "$dir/.demucs.ready" ]]
}

if [[ -f "$HERE/build/models/.complete" ]] && verify "$HERE/build/models" quiet; then
  echo "Models already in $HERE/build/models (checksums match)"
  exit 0
fi

mkdir -p "$OUT/models"
if [[ -d "$HOME/.setcut/models" && ! -f "$OUT/models/.demucs.ready" ]]; then
  cp -R "$HOME/.setcut/models/." "$OUT/models/"
fi
cd "$HERE/../engine"
SETCUT_HOME="$OUT" uv run --frozen python -c \
  "from setcut.analysis import models; models.ensure_beat_model(); models.ensure_demucs_model()"
rm -rf "$HERE/build/models"
cp -RL "$OUT/models" "$HERE/build/models"   # plain files: the HF cache links its snapshots to blobs
chmod -R u+w,a+r "$HERE/build/models"
find "$HERE/build/models" -name "*.lock" -delete
# the snapshots hold the real files now: the blob stores they linked to are copies
rm -rf "$HERE/build/models/hf/blobs" "$HERE"/build/models/hf/models--*/blobs
if ! verify "$HERE/build/models"; then
  echo "models: build/models did not pass its checksums; nothing is shipped from it (see the top of $0)." >&2
  echo "models: to fetch them afresh, delete $OUT and run this again." >&2
  exit 1
fi
touch "$HERE/build/models/.complete"
echo "Models in $HERE/build/models ($(du -sh "$HERE/build/models" | cut -f1)), checksums match"
