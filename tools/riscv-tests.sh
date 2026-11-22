#!/bin/sh
# Fetch, verify and build the official rv32ui, rv32um, rv32ua and rv32mi
# riscv-tests (issues #20, #23, #24, #26). Runs INSIDE the toolchain container; use
# `make riscv-tests`.
#
# Nothing downloaded is committed: sources go to build/riscv-tests/src/
# (git-ignored), one file at a time from the commits in tools/riscv-tests/PINS.
# SHA256SUMS is both the checksum list and the list of files to fetch. Every
# run checks every file, cached or not, and nothing is compiled unless all of
# them pass, so an ELF is only ever built from verified sources.
# Overrides, used by tests/riscv-tests-test.sh: RVT_DIR, RVT_SUMS, RVT_FETCH_ONLY.
set -eu
cd "$(dirname "$0")/.."
. tools/riscv-tests/PINS

DIR="${RVT_DIR:-build/riscv-tests}"
SUMS="${RVT_SUMS:-tools/riscv-tests/SHA256SUMS}"
case "$DIR"  in /*) ;; *) DIR="$PWD/$DIR";;  esac
case "$SUMS" in /*) ;; *) SUMS="$PWD/$SUMS";; esac
SRC="$DIR/src"
mkdir -p "$SRC"

# env/ is a git submodule upstream, so its files live in their own repo, at the
# commit the riscv-tests pin points to, without the env/ prefix.
url() {
  case "$1" in
    env/*) echo "https://raw.githubusercontent.com/riscv/riscv-test-env/$RVT_ENV_COMMIT/${1#env/}";;
    *)     echo "https://raw.githubusercontent.com/riscv-software-src/riscv-tests/$RVT_COMMIT/$1";;
  esac
}

# A failed download is removed rather than fatal here: the verify step below
# then names it, and the next run fetches it again.
awk '{print $2}' "$SUMS" | while read -r p; do
  [ -f "$SRC/$p" ] && continue
  mkdir -p "$(dirname "$SRC/$p")"
  wget -nv -O "$SRC/$p" "$(url "$p")" || rm -f "$SRC/$p"
done

# Verify always, even for cached files. Delete any that fail, and say which.
if ! out="$(cd "$SRC" && sha256sum -c --strict "$SUMS" 2>&1)"; then
  echo "$out" | grep -v ': OK$' >&2
  echo "$out" | sed -n 's/: FAILED.*$//p' | while read -r f; do rm -f "$SRC/$f"; echo "removed $f" >&2; done
  echo "riscv-tests.sh: checksum mismatch (failed files removed)" >&2
  exit 1
fi
echo "verified: riscv-tests $RVT_COMMIT, env $RVT_ENV_COMMIT ($(grep -c . "$SUMS") files)"
[ -z "${RVT_FETCH_ONLY:-}" ] || exit 0

# Upstream's flags (isa/Makefile), except -march: rv32ima_zicsr_zifencei
# instead of rv32g makes the assembler reject any F/D/C instruction at build
# time. rv32ui and rv32um have no A ops, so one -march serves all four suites.
for s in rv32ui rv32um rv32ua rv32mi; do
  # The test names follow `<suite>_sc_tests = \` in the suite's Makefrag:
  # tab-indented, several per line, each line but the last ending in a backslash.
  names="$(awk -v v="^${s}_sc_tests[ \t]*=" '
    $0 ~ v { on = 1 }
    on { l = $0; sub(v, "", l); more = (l ~ /\\[ \t]*$/)
         gsub(/\\/, " ", l); print l; if (!more) exit }
  ' "$SRC/isa/$s/Makefrag")"
  [ -n "$(echo $names)" ] || { echo "riscv-tests.sh: no ${s}_sc_tests names in the Makefrag" >&2; exit 1; }

  n=0
  for t in $names; do
    riscv32-buildroot-linux-uclibc-gcc -march=rv32ima_zicsr_zifencei -mabi=ilp32 \
      -static -mcmodel=medany -fvisibility=hidden -nostdlib -nostartfiles \
      -I "$SRC/env/p" -I "$SRC/isa/macros/scalar" -T "$SRC/env/p/link.ld" \
      "$SRC/isa/$s/$t.S" -o "$DIR/$s-p-$t"
    n=$((n + 1))
  done
  echo "built $n $s-p tests into $DIR"
done
