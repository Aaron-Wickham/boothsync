#!/bin/bash
# Fetches the analysis weights (beat tracker, Demucs) into build/models, laid out like ~/.setcut/models,
# for the shared app to ship as resources/models: its first analysis copies them in (no download, works
# offline). Starts from this Mac's own copy when it has one; the engine's ensure_* checks and completes it.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$HERE/build/models-home"
# the weights never change: once build/models is complete, it is reused as it is
if [[ -f "$HERE/build/models/.complete" ]]; then
  echo "Models already in $HERE/build/models"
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
touch "$HERE/build/models/.complete"
echo "Models in $HERE/build/models ($(du -sh "$HERE/build/models" | cut -f1))"
