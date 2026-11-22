#!/bin/sh
# Fetch, verify, build and boot the reference machine (issue #10): the
# mini-rv32ima emulator and its prebuilt no-MMU Linux image. Runs INSIDE the
# toolchain container; use `make ref-boot`.
#
# Nothing downloaded is committed: files go to build/ref/ (git-ignored). Each is
# checked against tools/ref/SHA256SUMS, and a file that fails is deleted so the
# next run downloads it again. We do not modify mini-rv32ima; we build it as
# its own Makefile does (gcc -O2) and run the image with `-f`.
# Overrides, used by tests/ref-pins-test.sh: REF_DIR, REF_SUMS, REF_FETCH_ONLY.
# REF_NO_BOOT (set by tools/ref-image.sh and its tests) stops after the unzip: no gcc, no boot.
set -eu
cd "$(dirname "$0")/.."
. tools/ref/PINS

DIR="${REF_DIR:-build/ref}"
SUMS="${REF_SUMS:-tools/ref/SHA256SUMS}"
case "$DIR"  in /*) ;; *) DIR="$PWD/$DIR";;  esac
case "$SUMS" in /*) ;; *) SUMS="$PWD/$SUMS";; esac
mkdir -p "$DIR"

emu="https://raw.githubusercontent.com/cnlohr/mini-rv32ima/$REF_EMU_COMMIT/mini-rv32ima"
img="https://github.com/cnlohr/mini-rv32ima-images/raw/$REF_IMAGES_COMMIT/images/$REF_IMAGE_ZIP"
fetch() { [ -f "$DIR/$1" ] || wget -nv -O "$DIR/$1" "$2"; }
for f in mini-rv32ima.c mini-rv32ima.h default64mbdtc.h; do fetch "$f" "$emu/$f"; done
fetch "$REF_IMAGE_ZIP" "$img"

# Verify always, even for cached files. Delete any that fail, and say which.
if ! out="$(cd "$DIR" && sha256sum -c --strict "$SUMS" 2>&1)"; then
  echo "$out" >&2
  echo "$out" | sed -n 's/: FAILED$//p' | while read -r f; do rm -f "$DIR/$f"; done
  echo "ref-boot.sh: checksum mismatch (failed files removed)" >&2
  exit 1
fi
echo "verified: emulator commit $REF_EMU_COMMIT, image $REF_IMAGE_ZIP"
[ -z "${REF_FETCH_ONLY:-}" ] || exit 0

cd "$DIR"
unzip -oq "$REF_IMAGE_ZIP"
echo "Image sha256: $(sha256sum Image | cut -d' ' -f1) ($(stat -c %s Image) bytes)"
[ -z "${REF_NO_BOOT:-}" ] || exit 0
gcc -O2 -Wall -o mini-rv32ima mini-rv32ima.c
cd - > /dev/null
REF_DIR="$DIR" exec node tools/ref-boot.mjs
