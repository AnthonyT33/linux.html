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
for t in help shell test size clean all image qemu-image qemu-boot ref-boot ref-image ref-html riscv-tests node-boot kernel kernel-size dtb userland; do
  grep -Eq "^ *$t +[A-Za-z]" "$T/help" && ok "help lists $t" || bad "help lists $t"
done
line="$(grep -E "^ *ref-html +[A-Za-z]" "$T/help")"
case "$line" in *"linux-ref.html"*) ok "help: the ref-html line names linux-ref.html";; *) bad "help: the ref-html line names linux-ref.html (got: $line)";; esac

# --- test makes the reference inputs itself, with no gcc, and runs the boot test ----------
# The zip and the three sources may stay cached (no network needed then); Image, the built emulator and the DTB are removed.
# A gcc that fails proves the recipe never builds mini-rv32ima, and the saved .dts proves the DTB step leaves the committed file as it was.
mkdir "$T/nogcc"
printf '#!/bin/sh\nexit 1\n' > "$T/nogcc/gcc"
chmod +x "$T/nogcc/gcc"
rm -rf build/ref/mini-rv32ima build/dts; mkdir -p build/ref; echo stale > build/ref/Image  # a stale Image must be re-derived from the verified zip
cp docs/notes/ref-machine.dts "$T/ref-machine.dts"
if (PATH="$T/nogcc:$PATH"; inside test) > "$T/test" 2>&1 && grep -q 'fail 0' "$T/test" && ! grep -q 'tests 0' "$T/test"; then ok "make test passes with real tests and no gcc"
else bad "make test passes with real tests and no gcc"; fi
grep -q 'steps to login:' "$T/test" && ok "make test ran the boot test (its diagnostic is in the output)" || bad "make test ran the boot test (its diagnostic is in the output)"
[ -f build/ref/Image ] && ok "make test left build/ref/Image" || bad "make test left build/ref/Image"
[ -f build/dts/ref.dtb ] && ok "make test left build/dts/ref.dtb" || bad "make test left build/dts/ref.dtb"
[ -f build/dts/machine.dtb ] && ok "make test left build/dts/machine.dtb" || bad "make test left build/dts/machine.dtb"
cmp -s docs/notes/ref-machine.dts "$T/ref-machine.dts" && ok "make test leaves docs/notes/ref-machine.dts byte-identical" || bad "make test leaves docs/notes/ref-machine.dts byte-identical"

# --- make builds linux.html at any size; make size fails above the cap ----------
# The inputs are the reference inputs the block above left in build/, named explicitly: the defaults are our own kernel and tree
# since Milestone 5, and this block's expectations (over the cap, a total equal to the file) are those of the reference image.
# The report is pack.js's `label: N` lines.
REFIN="KERNEL=build/ref/Image DTB=build/dts/ref.dtb"
total_of() { sed -n 's/^total: \([0-9][0-9]*\)$/\1/p' "$1"; }
# The size table after those lines: its header, and one cell of a row (FILE ROW COLUMN: 1 raw, 2 compressed alone, 3 in file, 4 budget, 5 margin).
SIZE_HEADER='| Component | Raw | Compressed alone | In file | Budget | Margin |'
cell_of() { awk -F'|' -v row="$2" -v n="$(($3 + 2))" '{ name = $2; gsub(/^ +| +$/, "", name) } name == row { v = $n; gsub(/ /, "", v); print v }' "$1"; }
inside $REFIN > "$T/make1" 2>&1 && ok "make exits 0 although linux.html is over the cap" || bad "make exits 0 although linux.html is over the cap"
grep -qi 'not yet implemented' "$T/make1" && bad "make no longer says not yet implemented"
[ -f linux.html ] && ok "make writes linux.html" || bad "make writes linux.html"
[ -f linux.html ] && [ "$(total_of "$T/make1")" = "$(wc -c < linux.html | tr -d ' ')" ] && ok "make prints a total equal to the size of linux.html" || bad "make prints a total equal to the size of linux.html (printed '$(total_of "$T/make1")')"
cp linux.html "$T/first.html" 2>/dev/null
inside $REFIN > /dev/null 2>&1
cmp -s linux.html "$T/first.html" && ok "a second make gives the same bytes" || bad "a second make gives the same bytes"
for t in all size; do
  line="$(grep -E "^ *$t +[A-Za-z]" "$T/help")"
  { [ -n "$line" ] && ! echo "$line" | grep -qi 'not yet implemented'; } && ok "help describes $t without 'not yet implemented'" || bad "help describes $t without 'not yet implemented' (got: $line)"
done

if inside size $REFIN > "$T/size1" 2>&1; then bad "make size exits non-zero while linux.html is over the cap"
else ok "make size exits non-zero while linux.html is over the cap"; fi
grep -Eq '^cap margin: -[0-9]+$' "$T/size1" && ok "make size prints a negative cap margin for the reference image" || bad "make size prints a negative cap margin for the reference image"

head -c 4096 /dev/zero > "$T/kernel4k"
if inside size KERNEL="$T/kernel4k" DTB=build/dts/ref.dtb > "$T/size2" 2>&1; then ok "make size KERNEL=<4,096-byte file> exits 0"
else bad "make size KERNEL=<4,096-byte file> exits 0"; fi
grep -q '^image: 4096$' "$T/size2" && grep -Eq '^cap margin: [0-9]+$' "$T/size2" && ok "make size with a 4,096-byte KERNEL packs that file and prints a non-negative cap margin" || bad "make size with a 4,096-byte KERNEL packs that file and prints a non-negative cap margin"

# --- ref-html packs the reference pair into linux-ref.html and leaves linux.html alone -------------
# Runs on the reference inputs and $T/first.html left by the blocks above, before the clean block deletes build/.
rm -f linux-ref.html
printf 'sentinel' > linux.html
printf 'sentinel' > "$T/sentinel"
inside ref-html > "$T/refhtml" 2>&1; rc=$?
[ "$rc" -eq 0 ] && ok "make ref-html exits 0 although the page is over the cap" || bad "make ref-html exits 0 although the page is over the cap (exit $rc)"
cmp -s linux-ref.html "$T/first.html" && ok "make ref-html writes linux-ref.html byte-identical to the reference pack" || bad "make ref-html writes linux-ref.html byte-identical to the reference pack"
{ [ -f linux-ref.html ] && [ -n "$(total_of "$T/refhtml")" ] && [ "$(total_of "$T/refhtml")" = "$(wc -c < linux-ref.html | tr -d ' ')" ]; } && ok "make ref-html prints a total equal to the size of linux-ref.html" || bad "make ref-html prints a total equal to the size of linux-ref.html (printed '$(total_of "$T/refhtml")')"
{ [ -f linux-ref.html ] && cmp -s linux.html "$T/sentinel"; } && ok "make ref-html leaves linux.html untouched" || bad "make ref-html leaves linux.html untouched"
{ grep -qxF "$SIZE_HEADER" "$T/refhtml" && [ "$(cell_of "$T/refhtml" "user programs" 3)" = "-" ]; } && ok "make ref-html prints the size table with '-' as the user-programs in-file cell" || bad "make ref-html prints the size table with '-' as the user-programs in-file cell (got '$(cell_of "$T/refhtml" "user programs" 3)')"

# --- the defaults are our kernel and tree -------------------------------------------
# This runs before the clean block, which deletes build/kernel/. Without a built kernel it is skipped, which counts as neither.
if [ -f build/kernel/Image ]; then
  inside size > "$T/size3" 2>&1; rc=$?
  { [ "$rc" -eq 0 ] && grep -Eq '^cap margin: [0-9]+$' "$T/size3"; } && ok "make size with the defaults exits 0 and prints a non-negative cap margin" || bad "make size with the defaults exits 0 and prints a non-negative cap margin (exit $rc)"
  want_image="$(wc -c < build/kernel/Image | tr -d ' ')"
  want_dtb="$(wc -c < build/dts/machine.dtb 2>/dev/null | tr -d ' ')"
  { [ -n "$want_dtb" ] && grep -qx "image: $want_image" "$T/size3" && grep -qx "dtb: $want_dtb" "$T/size3"; } && ok "make size with the defaults packs build/kernel/Image and build/dts/machine.dtb" || bad "make size with the defaults packs build/kernel/Image ($want_image bytes) and build/dts/machine.dtb ($want_dtb bytes) (got: $(grep -E '^(image|dtb):' "$T/size3" | tr '
' ' '))"
  want_cpio="$(wc -c < build/kernel/initramfs.cpio 2>/dev/null | tr -d ' ')"
  { [ -n "$want_cpio" ] && grep -qxF "$SIZE_HEADER" "$T/size3" && [ "$(cell_of "$T/size3" "user programs" 1)" = "$want_cpio" ]; } && ok "make size with the defaults prints the size table with the user-programs raw cell equal to build/kernel/initramfs.cpio" || bad "make size with the defaults prints the size table with the user-programs raw cell equal to build/kernel/initramfs.cpio (cpio '$want_cpio', cell '$(cell_of "$T/size3" "user programs" 1)')"
else
  echo "SKIP make size with build/kernel/Image (run make kernel)"
fi

# --- clean removes build outputs, and only those ------------------------------
mkdir -p build && : > build/x && : > linux.html
inside clean > /dev/null 2>&1
{ [ ! -e build ] && [ ! -e linux.html ]; } && ok "make clean removes build/ and linux.html" || bad "make clean removes build/ and linux.html"
inside clean > /dev/null 2>&1 && ok "make clean works when there is nothing to clean" || bad "make clean works when there is nothing to clean"
mkdir -p build && : > linux-ref.html
inside clean > /dev/null 2>&1
[ ! -e linux-ref.html ] && ok "make clean removes linux-ref.html" || bad "make clean removes linux-ref.html"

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

# ref-image runs in the container like the other fetch targets, and not with -it: CI has no TTY, so `docker run -it` fails there.
rm -f "$T/docker.log"
onhost ref-image > /dev/null 2>&1
log="$(cat "$T/docker.log" 2>/dev/null)"
case "$log" in *"linuxhtml-tools tools/ref-image.sh"*) ok "host ref-image: runs tools/ref-image.sh";; *) bad "host ref-image: runs tools/ref-image.sh (got: $log)";; esac
case "$log" in *"tools/ref-image.sh"*" -it "*|*" -it "*"tools/ref-image.sh"*) bad "host ref-image: is not interactive (got: $log)";; *"tools/ref-image.sh"*) ok "host ref-image: is not interactive";; *) bad "host ref-image: is not interactive (no run logged)";; esac

# ref-html needs the reference inputs first, packs exactly the reference pair into linux-ref.html in one non-interactive run, and never touches linux.html or builds a kernel.
rm -f "$T/docker.log"
onhost ref-html > /dev/null 2>&1
log="$(cat "$T/docker.log" 2>/dev/null)"
ri_line="$(grep -n 'tools/ref-image.sh' "$T/docker.log" 2>/dev/null | head -n 1 | cut -d: -f1)"
rp_line="$(grep -nF 'linuxhtml-tools node tools/pack.js build/ref/Image build/dts/ref.dtb linux-ref.html' "$T/docker.log" 2>/dev/null | head -n 1 | cut -d: -f1)"
{ [ -n "$ri_line" ] && [ -n "$rp_line" ] && [ "$ri_line" -lt "$rp_line" ]; } && ok "host ref-html: tools/ref-image.sh runs before pack.js packs build/ref/Image and build/dts/ref.dtb into linux-ref.html" || bad "host ref-html: tools/ref-image.sh runs before pack.js packs build/ref/Image and build/dts/ref.dtb into linux-ref.html (ref-image line '$ri_line', pack line '$rp_line', log: $log)"
{ [ -n "$log" ] && ! grep -q ' -it ' "$T/docker.log"; } && ok "host ref-html: is not interactive" || bad "host ref-html: is not interactive (got: $log)"
{ [ -n "$log" ] && ! grep -q 'kernel/build.sh' "$T/docker.log" && ! grep -Eq 'pack\.js .* linux\.html *$' "$T/docker.log"; } && ok "host ref-html: runs no kernel/build.sh and never packs into linux.html" || bad "host ref-html: runs no kernel/build.sh and never packs into linux.html (got: $log)"

# kernel builds in the lhtml-kernel volume (not the repo mount: Docker Desktop's case-insensitive mount would merge files whose names differ in case) and, like ref-image, never with -it.
rm -f "$T/docker.log"
onhost kernel > /dev/null 2>&1
log="$(cat "$T/docker.log" 2>/dev/null)"
case "$log" in *"-v lhtml-kernel:/kbuild"*"linuxhtml-tools kernel/build.sh"*) ok "host kernel: runs kernel/build.sh with the lhtml-kernel volume";; *) bad "host kernel: runs kernel/build.sh with the lhtml-kernel volume (got: $log)";; esac
case "$log" in *" -it "*) bad "host kernel: is not interactive (got: $log)";; *"kernel/build.sh"*) ok "host kernel: is not interactive";; *) bad "host kernel: is not interactive (no run logged)";; esac

# The initramfs list names build/userland/hello.flt, so make kernel builds userland in an earlier container run than build.sh.
ul_line="$(grep -n 'linuxhtml-tools make -C userland' "$T/docker.log" 2>/dev/null | head -n 1 | cut -d: -f1)"
kb_line="$(grep -n 'kernel/build.sh' "$T/docker.log" 2>/dev/null | head -n 1 | cut -d: -f1)"
{ [ -n "$ul_line" ] && [ -n "$kb_line" ] && [ "$ul_line" -lt "$kb_line" ]; } && ok "host kernel: make -C userland runs before kernel/build.sh" || bad "host kernel: make -C userland runs before kernel/build.sh (userland line '$ul_line', build.sh line '$kb_line', log: $log)"

# kernel-size reads the same volume as kernel but builds nothing: one non-interactive run of the breakdown script, no userland, no build.sh, no pack.js.
rm -f "$T/docker.log"
onhost kernel-size > /dev/null 2>&1
log="$(cat "$T/docker.log" 2>/dev/null)"
runs="$(grep -c . "$T/docker.log" 2>/dev/null)"
{ [ "$runs" = 1 ] && case "$log" in *"-v lhtml-kernel:/kbuild"*"linuxhtml-tools kernel/breakdown.sh"*) true;; *) false;; esac \
  && ! grep -q ' -it ' "$T/docker.log" && ! grep -q 'kernel/build.sh' "$T/docker.log" && ! grep -q 'make -C userland' "$T/docker.log" && ! grep -q 'pack.js' "$T/docker.log"; } \
  && ok "host kernel-size: one non-interactive run of kernel/breakdown.sh with the lhtml-kernel volume, and no kernel, userland or pack build" \
  || bad "host kernel-size: one non-interactive run of kernel/breakdown.sh with the lhtml-kernel volume, and no kernel, userland or pack build (runs '$runs', got: $log)"

# dtb compiles our own tree in the container, like ref-image: one run, never with -it.
rm -f "$T/docker.log"
onhost dtb > /dev/null 2>&1
log="$(cat "$T/docker.log" 2>/dev/null)"
case "$log" in *"linuxhtml-tools"*"dtc"*"dts/machine.dts"*) ok "host dtb: runs dtc on dts/machine.dts in the image";; *) bad "host dtb: runs dtc on dts/machine.dts in the image (got: $log)";; esac
runs="$(grep -c . "$T/docker.log" 2>/dev/null)"
case "$log" in *" -it "*) bad "host dtb: is not interactive (got: $log)";; *) [ "$runs" = 1 ] && ok "host dtb: one non-interactive container run" || bad "host dtb: one non-interactive container run (runs: '$runs')";; esac

# userland builds in the container like dtb: one run, never with -it, and the recipe is the sub-make in userland/.
rm -f "$T/docker.log"
onhost userland > /dev/null 2>&1
log="$(cat "$T/docker.log" 2>/dev/null)"
case "$log" in *"linuxhtml-tools make -C userland"*) ok "host userland: runs make -C userland in the image";; *) bad "host userland: runs make -C userland in the image (got: $log)";; esac
runs="$(grep -c . "$T/docker.log" 2>/dev/null)"
case "$log" in *" -it "*) bad "host userland: is not interactive (got: $log)";; *) [ "$runs" = 1 ] && ok "host userland: one non-interactive container run" || bad "host userland: one non-interactive container run (runs: '$runs')";; esac

# In the container the target must build although a userland/ directory exists (it is not a file target), and print the .flt size.
rm -rf build/userland
inside userland > "$T/userland" 2>&1; rc=$?
{ [ "$rc" -eq 0 ] && [ -f build/userland/hello.flt ] && [ -f build/userland/hello.elf ]; } && ok "make userland exits 0 and leaves build/userland/hello.flt and hello.elf" || bad "make userland exits 0 and leaves build/userland/hello.flt and hello.elf (exit $rc)"
want_flt="$(wc -c < build/userland/hello.flt 2>/dev/null | tr -d ' ')"
{ [ -n "$want_flt" ] && grep -qx "hello.flt: $want_flt" "$T/userland"; } && ok "make userland prints hello.flt: <its size in bytes>" || bad "make userland prints 'hello.flt: $want_flt' (got: $(grep 'hello.flt' "$T/userland" | tr '
' ' '))"

# make with no overrides compiles our tree, then packs our kernel and tree: no reference fetch, no kernel build.
rm -f "$T/docker.log"
onhost > /dev/null 2>&1
log="$(cat "$T/docker.log" 2>/dev/null)"
dtc_line="$(grep -n 'dts/machine.dts' "$T/docker.log" 2>/dev/null | head -n 1 | cut -d: -f1)"
pack_line="$(grep -n 'node tools/pack.js build/kernel/Image build/dts/machine.dtb linux.html' "$T/docker.log" 2>/dev/null | head -n 1 | cut -d: -f1)"
{ [ -n "$dtc_line" ] && [ -n "$pack_line" ] && [ "$dtc_line" -lt "$pack_line" ]; } && ok "host make: dtc on dts/machine.dts, then pack.js on build/kernel/Image and build/dts/machine.dtb" || bad "host make: dtc on dts/machine.dts, then pack.js on build/kernel/Image and build/dts/machine.dtb (dtc line '$dtc_line', pack line '$pack_line', log: $log)"
{ [ -n "$log" ] && ! grep -q 'tools/ref-image.sh' "$T/docker.log" && ! grep -q 'kernel/build.sh' "$T/docker.log"; } && ok "host make: runs neither tools/ref-image.sh nor kernel/build.sh" || bad "host make: runs neither tools/ref-image.sh nor kernel/build.sh (log: $log)"

# `all` needs a built kernel and says how to get it.
line="$(grep -E "^ *all +[A-Za-z]" "$T/help")"
case "$line" in *"make kernel"*) ok "help: the all line names make kernel";; *) bad "help: the all line names make kernel (got: $line)";; esac

# make test never builds a kernel: the default suite stays fast.
rm -f "$T/docker.log"
onhost test > /dev/null 2>&1
{ grep -q 'node --test' "$T/docker.log" 2>/dev/null && ! grep -q 'kernel/build.sh' "$T/docker.log"; } && ok "host test: does not run kernel/build.sh" || bad "host test: does not run kernel/build.sh"

# make test builds the riscv-tests and makes the reference inputs first: those container runs happen before node --test.
rm -f "$T/docker.log"
onhost test > /dev/null 2>&1
test_line="$(grep -n 'node --test' "$T/docker.log" 2>/dev/null | head -n 1 | cut -d: -f1)"
for script in tools/riscv-tests.sh tools/ref-image.sh dts/machine.dts; do
  build_line="$(grep -n "$script" "$T/docker.log" 2>/dev/null | head -n 1 | cut -d: -f1)"
  { [ -n "$build_line" ] && [ -n "$test_line" ] && [ "$build_line" -lt "$test_line" ]; } && ok "host test: $script runs before node --test" || bad "host test: $script runs before node --test (build line '$build_line', test line '$test_line')"
done

rm -f "$T/docker.log"
onhost help > /dev/null 2>&1
[ ! -e "$T/docker.log" ] && ok "host help does not need docker" || bad "host help does not need docker"

# --- layout: every component directory has a README --------------------------
for d in emulator kernel userland dts web tools tests docs; do
  [ -s "$d/README.md" ] && ok "$d/README.md exists" || bad "$d/README.md exists"
done

rm -rf "$T"
[ "$fails" -eq 0 ] && echo "all ok" || { echo "$fails failed"; exit 1; }
