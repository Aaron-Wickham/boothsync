#!/bin/bash
# Builds the ffmpeg and ffprobe the shared app ships (resources/bin), from FFmpeg's official release.
# LGPL only (no --enable-gpl): the engine uses FFmpeg's own decoders, AAC, Apple's VideoToolbox encoders
# and the lut3d filter, and an LGPL build is free to share. One library from outside: dav1d (VideoLAN,
# BSD), because FFmpeg has no AV1 decoder of its own that works without the chip's, which M1 and M2 lack.
# Static: the binaries link only macOS system libraries and frameworks.
# dav1d is built with meson and ninja, put in a folder of their own here by uv; nothing is installed.
set -euo pipefail

VERSION=9.0.2
SHA256=8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e
DAV1D_VERSION=1.6.0
DAV1D_SHA256=bf6e056c1260cd0de03bacc41a49c738809750c7c3544ec2629070dc512562b7
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$HERE/build/bin"
WORK="${TMPDIR:-/tmp}/boothsync-ffmpeg-$VERSION"

if [[ -x "$OUT/ffmpeg" && -x "$OUT/ffprobe" ]] && "$OUT/ffmpeg" -version | grep -q "version $VERSION" \
  && "$OUT/ffmpeg" -hide_banner -decoders 2>/dev/null | grep -c libdav1d >/dev/null; then
  echo "ffmpeg $VERSION with dav1d already built in $OUT"
  exit 0
fi

mkdir -p "$WORK" "$OUT"
cd "$WORK"
TARBALL="ffmpeg-$VERSION.tar.xz"
[[ -f "$TARBALL" ]] || curl -fsSLO "https://ffmpeg.org/releases/$TARBALL"
echo "$SHA256  $TARBALL" | shasum -a 256 -c -
rm -rf "ffmpeg-$VERSION"
tar xf "$TARBALL"

export MACOSX_DEPLOYMENT_TARGET=13.0

# dav1d first: a static library in a folder of its own
DAV1D_TARBALL="dav1d-$DAV1D_VERSION.tar.xz"
DAV1D="$WORK/dav1d"
[[ -f "$DAV1D_TARBALL" ]] || curl -fsSLO "https://downloads.videolan.org/pub/videolan/dav1d/$DAV1D_VERSION/$DAV1D_TARBALL"
echo "$DAV1D_SHA256  $DAV1D_TARBALL" | shasum -a 256 -c -
rm -rf "dav1d-$DAV1D_VERSION" "$DAV1D" tools
tar xf "$DAV1D_TARBALL"
cat >tools.txt <<'EOT'
meson==1.13.1 --hash=sha256:a00d772ab99f1388b360f9641563927261b27856f61d0f34e3efee791967acf7
ninja==1.13.2 --hash=sha256:fd82e26c0706ad4ab88e5fdd26f3fab0a987a90f810160f6c322e752c6af298b
EOT
uv venv -q --no-project tools
uv pip install -q --python tools/bin/python --only-binary :all: --require-hashes -r tools.txt
PATH="$WORK/tools/bin:$PATH" meson setup "dav1d-$DAV1D_VERSION/build" "dav1d-$DAV1D_VERSION" \
  --prefix="$DAV1D" --libdir=lib --buildtype=release --default-library=static \
  -Denable_tools=false -Denable_tests=false >dav1d.log || { cat dav1d.log >&2; exit 1; }
PATH="$WORK/tools/bin:$PATH" meson install -C "dav1d-$DAV1D_VERSION/build" >>dav1d.log || { cat dav1d.log >&2; exit 1; }

# FFmpeg asks pkg-config where dav1d is. This answers for it, so a Mac without pkg-config can build too.
cat >pkg-config <<EOT
#!/bin/bash
[[ "\$*" == "--version" ]] && { echo 1.0; exit 0; }
[[ "\$*" == *dav1d* ]] || exit 1
case "\$*" in
  *--cflags*) echo "-I$DAV1D/include" ;;
  *--libs*) echo "-L$DAV1D/lib -ldav1d" ;;
  *--modversion*) echo "$DAV1D_VERSION" ;;
esac
EOT
chmod +x pkg-config

cd "ffmpeg-$VERSION"
./configure \
  --prefix="$WORK/prefix" \
  --arch=arm64 --cc=clang \
  --disable-autodetect \
  --enable-videotoolbox --enable-audiotoolbox \
  --enable-zlib --enable-bzlib \
  --enable-libdav1d --pkg-config="$WORK/pkg-config" \
  --disable-network --disable-doc --disable-ffplay --disable-debug \
  --enable-static --disable-shared \
  --extra-cflags="-mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET" \
  --extra-ldflags="-mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET"
make -j"$(sysctl -n hw.ncpu)"

cp ffmpeg ffprobe "$OUT/"
cp COPYING.LGPLv2.1 "$OUT/FFMPEG-LICENSE.txt"
cp "$WORK/dav1d-$DAV1D_VERSION/COPYING" "$OUT/DAV1D-LICENSE.txt"
strip "$OUT/ffmpeg" "$OUT/ffprobe"
codesign --force --sign - "$OUT/ffmpeg" "$OUT/ffprobe"
"$OUT/ffmpeg" -hide_banner -version | head -1
"$OUT/ffmpeg" -hide_banner -decoders 2>/dev/null | grep -c libdav1d >/dev/null || { echo "no AV1 decoder in it" >&2; exit 1; }
otool -L "$OUT/ffmpeg" | grep -v "^/" | grep -Ev "/(usr/lib|System/Library)/" && { echo "unexpected library link" >&2; exit 1; } || true
echo "Built $OUT/ffmpeg and $OUT/ffprobe"
