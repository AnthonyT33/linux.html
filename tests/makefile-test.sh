#!/bin/sh
# Tests for the top-level Makefile (issue #8). Run inside the toolchain image:
#
#   docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh tests/makefile-test.sh
#
# Two modes of the Makefile are checked:
#   - "in container" (LHTML_IN_CONTAINER=1): recipes run directly;
#   - "on host": recipes are wrapped in `docker run`. A stub `docker` on PATH
#     records its arguments so we can check the wrapper without Docker.
# Not a `node --test` file on purpose: this script drives `make test` itself, and `make test` must pass with the real tests present.
set -u
cd "$(dirname "$0")/.."
T="$(mktemp -d)"
fails=0
ok()  { echo "PASS $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }
inside() { LHTML_IN_CONTAINER=1 make "$@"; }

# A fake docker: append the arguments to a file (one line per run, so `make test` shows the order of its two runs), succeed.
mkdir "$T/bin"
printf '#!/bin/sh\necho "$@" >> "$DOCKER_LOG"\n' > "$T/bin/docker"
chmod +x "$T/bin/docker"
onhost() {  # onhost TARGET: run make as if on the host, with the stub docker
  DOCKER_LOG="$T/docker.log" PATH="$T/bin:$PATH" env -u LHTML_IN_CONTAINER DOCKER_LOG="$T/docker.log" make "$@"
}

# --- help lists every target with a description -----------------------------
inside help > "$T/help" 2>&1
for t in help shell test size clean all image qemu-image qemu-boot ref-boot riscv-tests node-boot; do
  grep -Eq "^ *$t +[A-Za-z]" "$T/help" && ok "help lists $t" || bad "help lists $t"
done

# --- test runs the real tests and they pass ----------------------------------
if inside test > "$T/test" 2>&1 && grep -q 'fail 0' "$T/test" && ! grep -q 'tests 0' "$T/test"; then ok "make test passes with real tests"
else bad "make test passes with real tests"; fi

# --- size and the default target refuse clearly ------------------------------
for t in size ""; do
  if inside $t > "$T/nyi" 2>&1; then bad "make ${t:-<default>} exits non-zero"
  else grep -qi 'not yet implemented' "$T/nyi" && ok "make ${t:-<default>} says not yet implemented" || bad "make ${t:-<default>} message"; fi
done

# --- clean removes build outputs, and only those ------------------------------
mkdir -p build && : > build/x && : > linux.html
inside clean > /dev/null 2>&1
{ [ ! -e build ] && [ ! -e linux.html ]; } && ok "make clean removes build/ and linux.html" || bad "make clean removes build/ and linux.html"
inside clean > /dev/null 2>&1 && ok "make clean works when there is nothing to clean" || bad "make clean works when there is nothing to clean"

# --- host mode: docker run wrapper -------------------------------------------
onhost test > /dev/null 2>&1
log="$(cat "$T/docker.log" 2>/dev/null)"
for want in "run" "--rm" "LHTML_IN_CONTAINER=1" "-w /work" "linuxhtml-tools node --test"; do
  case "$log" in *"$want"*) ok "host test: docker args contain '$want'";; *) bad "host test: docker args contain '$want' (got: $log)";; esac
done
case "$log" in *"-v "*":/work"*) ok "host test: repo mounted at /work";; *) bad "host test: repo mounted at /work";; esac

rm -f "$T/docker.log"
onhost shell > /dev/null 2>&1
log="$(cat "$T/docker.log" 2>/dev/null)"
case "$log" in *"-it"*"linuxhtml-tools bash"*) ok "host shell: interactive bash in the image";; *) bad "host shell: interactive bash in the image (got: $log)";; esac

# The QEMU targets keep their Buildroot output in a named volume, not in the repo.
for t in qemu-image qemu-boot; do
  rm -f "$T/docker.log"
  onhost $t > /dev/null 2>&1
  log="$(cat "$T/docker.log" 2>/dev/null)"
  case "$log" in *"-v lhtml-br:/br"*"linuxhtml-tools tools/"*) ok "host $t: runs a tools/ script with the lhtml-br volume";; *) bad "host $t: runs a tools/ script with the lhtml-br volume (got: $log)";; esac
done

# ref-boot downloads into build/ in the repo, so it needs no extra volume.
rm -f "$T/docker.log"
onhost ref-boot > /dev/null 2>&1
log="$(cat "$T/docker.log" 2>/dev/null)"
case "$log" in *"linuxhtml-tools tools/ref-boot.sh"*) ok "host ref-boot: runs tools/ref-boot.sh";; *) bad "host ref-boot: runs tools/ref-boot.sh (got: $log)";; esac

# node-boot is a human target: interactive (-it), and it runs the runner script, not a bare make recipe.
rm -f "$T/docker.log"
onhost node-boot > /dev/null 2>&1
log="$(cat "$T/docker.log" 2>/dev/null)"
case "$log" in *"-it"*"linuxhtml-tools tools/node-boot.sh"*) ok "host node-boot: interactive, runs tools/node-boot.sh";; *) bad "host node-boot: interactive, runs tools/node-boot.sh (got: $log)";; esac

# riscv-tests downloads into build/ in the repo too, so it needs no extra volume either.
rm -f "$T/docker.log"
onhost riscv-tests > /dev/null 2>&1
log="$(cat "$T/docker.log" 2>/dev/null)"
case "$log" in *"linuxhtml-tools tools/riscv-tests.sh"*) ok "host riscv-tests: runs tools/riscv-tests.sh";; *) bad "host riscv-tests: runs tools/riscv-tests.sh (got: $log)";; esac

# make test builds the riscv-tests first: the two container runs happen in that order.
rm -f "$T/docker.log"
onhost test > /dev/null 2>&1
build_line="$(grep -n 'tools/riscv-tests.sh' "$T/docker.log" 2>/dev/null | head -n 1 | cut -d: -f1)"
test_line="$(grep -n 'node --test' "$T/docker.log" 2>/dev/null | head -n 1 | cut -d: -f1)"
{ [ -n "$build_line" ] && [ -n "$test_line" ] && [ "$build_line" -lt "$test_line" ]; } && ok "host test: tools/riscv-tests.sh runs before node --test" || bad "host test: tools/riscv-tests.sh runs before node --test (build line '$build_line', test line '$test_line')"

rm -f "$T/docker.log"
onhost help > /dev/null 2>&1
[ ! -e "$T/docker.log" ] && ok "host help does not need docker" || bad "host help does not need docker"

# --- layout: every component directory has a README --------------------------
for d in emulator kernel userland dts web tools tests docs; do
  [ -s "$d/README.md" ] && ok "$d/README.md exists" || bad "$d/README.md exists"
done

rm -rf "$T"
[ "$fails" -eq 0 ] && echo "all ok" || { echo "$fails failed"; exit 1; }
