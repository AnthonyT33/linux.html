#!/bin/sh
# Tests for the riscv-tests tooling (issue #20): tools/riscv-tests/PINS,
# tools/riscv-tests/SHA256SUMS, the fetch and verify steps of tools/riscv-tests.sh,
# and what tests/riscv-tests.test.mjs does when the build output is absent.
# No network: stub `wget` and compiler programs go first on PATH and only log
# their arguments, so a real download or build can never happen here.
#
#   docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh tests/riscv-tests-test.sh
set -u
cd "$(dirname "$0")/.."
T="$(mktemp -d)"
fails=0
ok()  { echo "PASS $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }

PINS=tools/riscv-tests/PINS
MANIFEST=tools/riscv-tests/SHA256SUMS
RVT_COMMIT= RVT_ENV_COMMIT=
[ -f "$PINS" ] && . "./$PINS"

# --- PINS names exact commits -------------------------------------------------
echo "$RVT_COMMIT"     | grep -Eq '^[0-9a-f]{40}$' && ok "PINS: riscv-tests commit is a full hash"    || bad "PINS: riscv-tests commit is a full hash"
echo "$RVT_ENV_COMMIT" | grep -Eq '^[0-9a-f]{40}$' && ok "PINS: riscv-test-env commit is a full hash" || bad "PINS: riscv-test-env commit is a full hash"

# --- SHA256SUMS is a usable manifest --------------------------------------------
if [ -s "$MANIFEST" ] && ! grep -Evq '^[0-9a-f]{64}  [^ ]+$' "$MANIFEST"; then ok "SHA256SUMS: every line is '<sha256>  <path>'"
else bad "SHA256SUMS: every line is '<sha256>  <path>'"; fi

missing=
for p in isa/rv32ui/Makefrag isa/rv32um/Makefrag isa/rv32ua/Makefrag isa/rv32mi/Makefrag isa/macros/scalar/test_macros.h env/p/riscv_test.h env/p/link.ld env/encoding.h; do
  grep -Eq "^[0-9a-f]{64}  $p\$" "$MANIFEST" 2>/dev/null || missing="$missing $p"
done
[ -z "$missing" ] && ok "SHA256SUMS: lists the rv32ui, rv32um, rv32ua and rv32mi Makefrags, test_macros.h, riscv_test.h, link.ld and encoding.h" || bad "SHA256SUMS: lists the required files (missing:$missing)"

# Each rv32ui test only redefines RVTEST_RV64U and includes its rv64ui twin.
twins=0; unpaired=
for p in $(awk '{print $2}' "$MANIFEST" 2>/dev/null | grep '^isa/rv32ui/.*\.S$'); do
  twins=$((twins + 1))
  grep -Eq "^[0-9a-f]{64}  isa/rv64ui/${p#isa/rv32ui/}\$" "$MANIFEST" || unpaired="$unpaired $p"
done
[ "$twins" -gt 0 ] && [ -z "$unpaired" ] && ok "SHA256SUMS: every rv32ui source has its rv64ui twin" || bad "SHA256SUMS: every rv32ui source has its rv64ui twin ($twins found, unpaired:$unpaired)"

# Each rv32mi test includes its twin from rv64mi, or from rv64si for the four S-mode tests that
# upstream also runs from M-mode; shamt.S is the one rv32mi source that stands alone.
mi=0; unpaired=
for p in $(awk '{print $2}' "$MANIFEST" 2>/dev/null | grep '^isa/rv32mi/.*\.S$'); do
  mi=$((mi + 1)); b="${p#isa/rv32mi/}"
  [ "$b" = shamt.S ] && continue
  grep -Eq "^[0-9a-f]{64}  isa/rv64(mi|si)/$b\$" "$MANIFEST" || unpaired="$unpaired $p"
done
[ "$mi" -gt 0 ] && [ -z "$unpaired" ] && ok "SHA256SUMS: every rv32mi source has its rv64mi or rv64si twin" || bad "SHA256SUMS: every rv32mi source has its rv64mi or rv64si twin ($mi found, unpaired:$unpaired)"

# --- stubs and a stand-in cache --------------------------------------------------
mkdir "$T/bin"
printf '#!/bin/sh\necho "$@" >> "$WGET_LOG"\n' > "$T/bin/wget"
printf '#!/bin/sh\necho "$@" >> "$CC_LOG"\n' > "$T/bin/riscv32-buildroot-linux-uclibc-gcc"
chmod +x "$T/bin/wget" "$T/bin/riscv32-buildroot-linux-uclibc-gcc"
WGET_LOG="$T/wget.log"; CC_LOG="$T/cc.log"; export WGET_LOG CC_LOG

# mkcache: one stand-in file per manifest path under $T/rvt/src, and $T/sums listing their real hashes.
# The stand-in Makefrags list two rv32ui tests, one rv32um test, one rv32ua test and one rv32mi test in upstream's layout, so a full run has five builds to do.
mkcache() {
  rm -rf "$T/rvt" "$T/sums" "$WGET_LOG" "$CC_LOG"; mkdir -p "$T/rvt/src"; : > "$T/sums"
  for p in $(awk '{print $2}' "$MANIFEST" 2>/dev/null); do
    mkdir -p "$T/rvt/src/$(dirname "$p")"
    echo "stand-in for $p" > "$T/rvt/src/$p"
    [ "$p" = isa/rv32ui/Makefrag ] && printf 'rv32ui_sc_tests = \\\n\tadd addi\n' > "$T/rvt/src/$p"
    [ "$p" = isa/rv32um/Makefrag ] && printf 'rv32um_sc_tests = \\\n\tmul\n' > "$T/rvt/src/$p"
    [ "$p" = isa/rv32ua/Makefrag ] && printf 'rv32ua_sc_tests = \\\n\tamoadd_w\n' > "$T/rvt/src/$p"
    [ "$p" = isa/rv32mi/Makefrag ] && printf 'rv32mi_sc_tests = \\\n\tillegal\n' > "$T/rvt/src/$p"
    echo "$(sha256sum "$T/rvt/src/$p" | cut -d' ' -f1)  $p" >> "$T/sums"
  done
}
rvt() { RVT_DIR="$T/rvt" RVT_SUMS="$T/sums" PATH="$T/bin:$PATH" sh tools/riscv-tests.sh; }

# --- fetch: only missing files, from the right repo and commit ---------------------
mkcache
rm "$T/rvt/src/env/p/link.ld" "$T/rvt/src/isa/rv32ui/add.S"
RVT_FETCH_ONLY=1 rvt > "$T/out" 2>&1; rc=$?
urls="$(grep -o 'https://[^ ]*' "$WGET_LOG" 2>/dev/null)"
[ "$(echo "$urls" | grep -c .)" -eq 2 ] && [ "$rc" -ne 0 ] && ok "fetch: only the two missing files are fetched, and the run fails while they are missing" || bad "fetch: only the two missing files are fetched, and the run fails while they are missing (rc $rc, urls: $urls)"
echo "$urls" | grep -Fxq "https://raw.githubusercontent.com/riscv/riscv-test-env/$RVT_ENV_COMMIT/p/link.ld" && echo "$urls" | grep -Fxq "https://raw.githubusercontent.com/riscv-software-src/riscv-tests/$RVT_COMMIT/isa/rv32ui/add.S" \
  && ok "fetch: env/ files come from riscv-test-env without the env/ prefix, all others from riscv-tests" || bad "fetch: URL mapping (urls: $urls)"

# --- verify: every run checks the whole manifest before any build -----------------
mkcache
RVT_FETCH_ONLY=1 rvt > "$T/out" 2>&1; rc=$?
[ "$rc" -eq 0 ] && [ ! -e "$WGET_LOG" ] && ok "verify: a full matching cache passes with no fetch" || bad "verify: a full matching cache passes with no fetch (rc $rc)"

echo tampered >> "$T/rvt/src/env/encoding.h"
RVT_FETCH_ONLY=1 rvt > "$T/out" 2>&1; rc=$?
[ "$rc" -ne 0 ] && grep -q 'env/encoding.h' "$T/out" && ok "verify: a tampered cached file fails the run and is named" || bad "verify: a tampered cached file fails the run and is named (rc $rc)"
[ -e "$T/rvt/src/isa/rv32ui/add.S" ] && [ ! -e "$T/rvt/src/env/encoding.h" ] && ok "verify: the tampered file is deleted so the next run fetches it again" || bad "verify: the tampered file is deleted so the next run fetches it again"

mkcache
rvt > "$T/out" 2>&1; rc=$?
[ "$rc" -eq 0 ] && grep -q 'rv32ui/add.S' "$CC_LOG" 2>/dev/null && grep -q 'rv32ui-p-addi' "$CC_LOG" 2>/dev/null && grep -q 'rv32um/mul.S' "$CC_LOG" 2>/dev/null && grep -q 'rv32um-p-mul' "$CC_LOG" 2>/dev/null && grep -q 'rv32ua/amoadd_w.S' "$CC_LOG" 2>/dev/null && grep -q 'rv32ua-p-amoadd_w' "$CC_LOG" 2>/dev/null && grep -q 'rv32mi/illegal.S' "$CC_LOG" 2>/dev/null && grep -q 'rv32mi-p-illegal' "$CC_LOG" 2>/dev/null && ok "build: a verified cache builds every name in the rv32ui, rv32um, rv32ua and rv32mi Makefrags with the compiler" || bad "build: a verified cache builds every name in the rv32ui, rv32um, rv32ua and rv32mi Makefrags with the compiler (rc $rc)"

mkcache
echo tampered >> "$T/rvt/src/isa/macros/scalar/test_macros.h"
rvt > "$T/out" 2>&1; rc=$?
[ "$rc" -ne 0 ] && grep -q 'test_macros.h' "$T/out" && [ ! -e "$CC_LOG" ] && ok "verify: nothing is compiled when the manifest does not verify" || bad "verify: nothing is compiled when the manifest does not verify (rc $rc)"

# --- the Node runner without a build -----------------------------------------------
mkdir "$T/empty"
RVT_DIR="$T/empty" LHTML_IN_CONTAINER=1 node --test tests/riscv-tests.test.mjs > "$T/in" 2>&1; rc=$?
[ "$rc" -ne 0 ] && grep -q 'make riscv-tests' "$T/in" && ok "runner: fails and says 'make riscv-tests' when the build is missing in the container" || bad "runner: fails and says 'make riscv-tests' when the build is missing in the container (rc $rc)"

RVT_DIR="$T/empty" env -u LHTML_IN_CONTAINER node --test tests/riscv-tests.test.mjs > "$T/host" 2>&1; rc=$?
[ "$rc" -eq 0 ] && grep -q 'make riscv-tests' "$T/host" && grep -Eq 'skipped [1-9]' "$T/host" && ok "runner: skips and says 'make riscv-tests' when the build is missing on a host" || bad "runner: skips and says 'make riscv-tests' when the build is missing on a host (rc $rc)"

rm -rf "$T"
[ "$fails" -eq 0 ] && echo "all ok" || { echo "$fails failed"; exit 1; }
