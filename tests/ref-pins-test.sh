#!/bin/sh
# Tests for the reference-emulator pins (issue #10): tools/ref/PINS,
# tools/ref/SHA256SUMS and the verify step of tools/ref-boot.sh. No network: the
# script skips a download when the file is already in the cache directory.
#
#   docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh tests/ref-pins-test.sh
set -u
cd "$(dirname "$0")/.."
T="$(mktemp -d)"
fails=0
ok()  { echo "PASS $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }

# PINS names exact commits (40 hex), and SHA256SUMS lists the four files.
. tools/ref/PINS
echo "$REF_EMU_COMMIT"    | grep -Eq '^[0-9a-f]{40}$' && ok "PINS: emulator commit is a full hash"    || bad "PINS: emulator commit is a full hash"
echo "$REF_IMAGES_COMMIT" | grep -Eq '^[0-9a-f]{40}$' && ok "PINS: images commit is a full hash"      || bad "PINS: images commit is a full hash"
for f in mini-rv32ima.c mini-rv32ima.h default64mbdtc.h "$REF_IMAGE_ZIP"; do
  grep -Eq "^[0-9a-f]{64}  $f\$" tools/ref/SHA256SUMS && ok "SHA256SUMS lists $f" || bad "SHA256SUMS lists $f"
done

# Fill a cache with stand-in files whose hashes are right, then wrong.
mkdir "$T/cache"
: > "$T/sums"
for f in mini-rv32ima.c mini-rv32ima.h default64mbdtc.h "$REF_IMAGE_ZIP"; do
  echo "stand-in for $f" > "$T/cache/$f"
  echo "$(sha256sum "$T/cache/$f" | cut -d' ' -f1)  $f" >> "$T/sums"
done
run() { REF_FETCH_ONLY=1 REF_DIR="$T/cache" REF_SUMS="$T/sums" tools/ref-boot.sh > "$T/out" 2>&1; }

run && ok "verify accepts matching files" || bad "verify accepts matching files"
echo tampered >> "$T/cache/mini-rv32ima.c"
if run; then bad "verify rejects a tampered file (it succeeded)"
else grep -q 'mini-rv32ima.c' "$T/out" && ok "verify rejects a tampered file and names it" || bad "verify rejects a tampered file and names it"; fi

rm -rf "$T"
[ "$fails" -eq 0 ] && echo "all ok" || { echo "$fails failed"; exit 1; }
