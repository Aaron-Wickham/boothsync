#!/bin/bash
# Builds the ffmpeg and ffprobe the shared app ships (resources/bin), from FFmpeg's official release.
# LGPL only (no --enable-gpl, no external libraries): the engine uses FFmpeg's own decoders, AAC,
# Apple's VideoToolbox H.264 encoder and the lut3d filter, so nothing else is needed, and an LGPL
# build is free to share. Static: the binaries link only macOS system libraries and frameworks.
set -euo pipefail

VERSION=9.0.2
SHA256=8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$HERE/build/bin"
WORK="${TMPDIR:-/tmp}/boothsync-ffmpeg-$VERSION"

if [[ -x "$OUT/ffmpeg" && -x "$OUT/ffprobe" ]] && "$OUT/ffmpeg" -version | grep -q "version $VERSION"; then
  echo "ffmpeg $VERSION already built in $OUT"
  exit 0
fi

mkdir -p "$WORK" "$OUT"
cd "$WORK"
TARBALL="ffmpeg-$VERSION.tar.xz"
[[ -f "$TARBALL" ]] || curl -fsSLO "https://ffmpeg.org/releases/$TARBALL"
echo "$SHA256  $TARBALL" | shasum -a 256 -c -
rm -rf "ffmpeg-$VERSION"
tar xf "$TARBALL"
cd "ffmpeg-$VERSION"

export MACOSX_DEPLOYMENT_TARGET=13.0
./configure \
  --prefix="$WORK/prefix" \
  --arch=arm64 --cc=clang \
  --disable-autodetect \
  --enable-videotoolbox --enable-audiotoolbox \
  --enable-zlib --enable-bzlib \
  --disable-network --disable-doc --disable-ffplay --disable-debug \
  --enable-static --disable-shared \
  --extra-cflags="-mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET" \
  --extra-ldflags="-mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET"
make -j"$(sysctl -n hw.ncpu)"

cp ffmpeg ffprobe "$OUT/"
cp COPYING.LGPLv2.1 "$OUT/FFMPEG-LICENSE.txt"
strip "$OUT/ffmpeg" "$OUT/ffprobe"
codesign --force --sign - "$OUT/ffmpeg" "$OUT/ffprobe"
"$OUT/ffmpeg" -hide_banner -version | head -1
otool -L "$OUT/ffmpeg" | grep -v "^/" | grep -Ev "/(usr/lib|System/Library)/" && { echo "unexpected library link" >&2; exit 1; } || true
echo "Built $OUT/ffmpeg and $OUT/ffprobe"
