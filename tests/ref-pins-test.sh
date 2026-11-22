#!/bin/sh
# Tests for the reference tooling (issues #10, #33): the pins tools/ref/PINS and
# tools/ref/SHA256SUMS, the verify and unzip steps of tools/ref-boot.sh, and the
# missing-file behaviour of tests/node-boot.test.mjs. No network: the script skips
# a download when the file is already in the cache directory, and a stub wget on
# PATH fails any run that would download.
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

# --- REF_NO_BOOT re-derives Image from the verified zip, and never calls gcc -----------------
# A restored CI cache is untrusted, so an Image already on disk must be overwritten on every run.
mkdir "$T/bin" "$T/cache2"
printf '#!/bin/sh\necho "$@" >> "%s/gcc.log"\nexit 1\n' "$T" > "$T/bin/gcc"
printf '#!/bin/sh\necho "wget $@" >&2\nexit 1\n' > "$T/bin/wget"
chmod +x "$T/bin/gcc" "$T/bin/wget"
printf 'stand-in kernel image S\n' > "$T/S"
python3 -c 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1], "w"); z.write(sys.argv[2], "Image"); z.close()' "$T/cache2/$REF_IMAGE_ZIP" "$T/S"
: > "$T/sums2"
for f in mini-rv32ima.c mini-rv32ima.h default64mbdtc.h; do echo "stand-in for $f" > "$T/cache2/$f"; done
for f in mini-rv32ima.c mini-rv32ima.h default64mbdtc.h "$REF_IMAGE_ZIP"; do
  echo "$(sha256sum "$T/cache2/$f" | cut -d' ' -f1)  $f" >> "$T/sums2"
done
noboot() { PATH="$T/bin:$PATH" REF_NO_BOOT=1 REF_DIR="$T/cache2" REF_SUMS="$T/sums2" tools/ref-boot.sh > "$T/out2" 2>&1; }

if noboot; then ok "REF_NO_BOOT exits 0 on a verified cache"; else bad "REF_NO_BOOT exits 0 on a verified cache (output: $(cat "$T/out2"))"; fi
cmp -s "$T/cache2/Image" "$T/S" && ok "REF_NO_BOOT unzips Image from the zip" || bad "REF_NO_BOOT unzips Image from the zip"
[ ! -s "$T/gcc.log" ] && ok "REF_NO_BOOT never calls gcc" || bad "REF_NO_BOOT never calls gcc (log: $(cat "$T/gcc.log"))"

echo "poisoned image bytes" > "$T/cache2/Image"
if noboot; then ok "REF_NO_BOOT exits 0 when Image already exists"; else bad "REF_NO_BOOT exits 0 when Image already exists (output: $(cat "$T/out2"))"; fi
cmp -s "$T/cache2/Image" "$T/S" && ok "REF_NO_BOOT overwrites an existing Image with the zip's bytes" || bad "REF_NO_BOOT overwrites an existing Image with the zip's bytes"

printf x >> "$T/cache2/$REF_IMAGE_ZIP"
if noboot; then bad "REF_NO_BOOT rejects a tampered zip (it succeeded)"
else grep -q "$REF_IMAGE_ZIP" "$T/out2" && ok "REF_NO_BOOT rejects a tampered zip and names it" || bad "REF_NO_BOOT rejects a tampered zip and names it"; fi

# --- B1 with a missing input: fails in the container, skips on a host -------------------------
# A copy of the test file runs in a temp tree whose emulator/ is a link to the repo's, so it looks for build/ref/Image and
# build/dts/ref.dtb under that tree. Stand-in inputs are never read: the test stops before reading them, or is skipped.
N="$T/n1"
mkdir -p "$N/tests"
cp tests/node-boot.test.mjs "$N/tests/"
ln -s "$PWD/emulator" "$N/emulator"
n1() {  # n1 MODE: run the copied test with LHTML_IN_CONTAINER=1 (container) or unset (host)
  if [ "$1" = container ]; then LHTML_IN_CONTAINER=1 node --test "$N/tests/node-boot.test.mjs" > "$T/n1.out" 2>&1
  else env -u LHTML_IN_CONTAINER node --test "$N/tests/node-boot.test.mjs" > "$T/n1.out" 2>&1; fi
}
has() { grep -q -- "$1" "$T/n1.out"; }
n1case() {  # n1case LABEL NAMED-IN-CONTAINER...: the files to stand in are already in place
  label="$1"; shift
  if n1 container; then bad "B1 $label, container: fails (it exited 0)"
  else
    has 'make ref-image' && ok "B1 $label, container: fails with the hint" || bad "B1 $label, container: fails with the hint"
    for w in "$@"; do has "$w" && ok "B1 $label, container: names $w" || bad "B1 $label, container: names $w"; done
  fi
  if n1 host; then
    has 'skipped [1-9]' && ok "B1 $label, host: skipped" || bad "B1 $label, host: skipped"
    has 'make ref-image' && ok "B1 $label, host: skip reason has the hint" || bad "B1 $label, host: skip reason has the hint"
  else bad "B1 $label, host: exits 0 (it failed)"; fi
}

n1case "no files" Image ref.dtb

mkdir -p "$N/build/ref"
echo "stand-in Image" > "$N/build/ref/Image"
n1case "Image only" ref.dtb
n1 container; has 'ref/Image' && bad "B1 Image only, container: does not name the Image that exists" || ok "B1 Image only, container: does not name the Image that exists"

rm -rf "$N/build"
mkdir -p "$N/build/dts"
echo "stand-in dtb" > "$N/build/dts/ref.dtb"
n1case "ref.dtb only" Image
n1 container; has 'dts/ref.dtb' && bad "B1 ref.dtb only, container: does not name the dtb that exists" || ok "B1 ref.dtb only, container: does not name the dtb that exists"

rm -rf "$T"
[ "$fails" -eq 0 ] && echo "all ok" || { echo "$fails failed"; exit 1; }
