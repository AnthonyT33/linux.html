#!/bin/sh
# Tests for kernel/build.sh (issue #45). By default only fakes are used: a fake
# kernel tarball, stub `make` and `wget`, and the real GNU patch, so it takes
# seconds and needs no network.
#
#   docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh kernel/test-build.sh
#
# KERNEL_REAL_BUILD=1 also runs a real cold and warm kernel build and checks its
# result (R1 to R5): it needs the network or a cached tarball, about 1.5 GB of
# space and minutes, and /work/build/userland/init.flt and sh.flt (make userland) because
# the committed fragment packs the initramfs from /work/userland/initramfs.list.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
G="$(cd "$(mktemp -d)" && pwd -P)"
fails=0
total=0
n=0

ok()  { echo "PASS $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }

# One test is one PASS or FAIL line: t names it, need records each failed
# assertion, fin prints the verdict with the assertions that failed.
t()    { cur="$1"; why=""; total=$((total + 1)); }
need() { d="$1"; shift; "$@" >/dev/null 2>&1 || why="$why; $d"; }
fin()  { if [ -z "$why" ]; then ok "$cur"; else bad "$cur  [${why#; }]"; fi; }

exit0()   { [ "$rc" -eq 0 ]; }
failed()  { [ "$rc" -ne 0 ] && [ "$rc" -ne 124 ]; }  # 124 is timeout(1): a hang is not a failure
same()    { [ "$1" = "$2" ]; }
hasline() { grep -qxF -- "$2" "$1"; }                 # hasline FILE WHOLE-LINE
inserted() { sed -n '/^one$/,/^x$/p' "$1" | sed '1d;$d' | paste -sd' ' -; }

# --- the fake world --------------------------------------------------------
mkdir -p "$G/bin" "$G/p" "$G/tb"

# merge_config.sh stand-in: base config plus only the fragment's CONFIG_X=v lines.
# It drops every "#" line, so "# ... is not set" can only come from olddefconfig.
cat > "$G/merge_config.sh" <<'EOF'
#!/bin/sh
{ printf 'merge'; for a in "$@"; do printf '|%s' "$a"; done; echo; } >> "$FAKE_LOG"
out=.
while [ $# -gt 0 ]; do
  case $1 in -O) out=$2; shift 2;; -*) shift;; *) break;; esac
done
base=$1; shift
cp "$base" "$out/.config.new"
for f in "$@"; do
  grep -E '^CONFIG_[A-Za-z0-9_]+=' "$f" | while IFS= read -r l; do
    grep -v "^${l%%=*}=" "$out/.config.new" > "$out/.config.tmp"
    mv "$out/.config.tmp" "$out/.config.new"
    echo "$l" >> "$out/.config.new"
  done
done
mv "$out/.config.new" "$out/.config"
EOF
chmod +x "$G/merge_config.sh"

# make stand-in: logs one normalised line per call, then acts on its one target.
cat > "$G/bin/make" <<'EOF'
#!/bin/sh
# newc MODE NAME DATA: one cpio newc entry, the 110-byte header then name and data each padded to 4 bytes.
newc() {
  ns=$((${#2} + 1)); ds=${#3}
  printf '070701%08x%08x%08x%08x%08x%08x%08x%08x%08x%08x%08x%08x%08x' 1 "$1" 0 0 1 0 "$ds" 0 0 0 0 "$ns" 0
  printf '%s' "$2"; printf '\0'; head -c $(((4 - (110 + ns) % 4) % 4)) /dev/zero
  printf '%s' "$3"; head -c $(((4 - ds % 4) % 4)) /dev/zero
}
dir=.; o=; arch=${ARCH-}; cross=${CROSS_COMPILE-}; target=; cnt=0; prev=; jobs=
for a in "$@"; do
  if [ "$prev" = -C ]; then dir=$a; prev=; continue; fi
  if [ "$prev" = -j ]; then prev=; case $a in [0-9]*) jobs=$a; continue;; esac; fi
  case $a in
    -C) prev=-C;;
    -C?*) dir=${a#-C};;
    --directory=*) dir=${a#--directory=};;
    -j) prev=-j;;
    -j?*) jobs=${a#-j};;
    --jobs=*) jobs=${a#--jobs=};;
    -*) ;;
    O=*) o=${a#O=};;
    ARCH=*) arch=${a#ARCH=};;
    CROSS_COMPILE=*) cross=${a#CROSS_COMPILE=};;
    *=*) ;;
    *) target=$a; cnt=$((cnt + 1));;
  esac
done
wd=$(cd "$dir" && pwd -P) || exit 3
echo "make $target dir=$wd O=$o ARCH=$arch CROSS_COMPILE=$cross n=$cnt jobs=$jobs" >> "$FAKE_LOG"
if [ "${FAKE_FAIL-}" = "$target" ]; then exit 2; fi
case $target in
  tinyconfig)
    mkdir -p "$o"
    printf 'CONFIG_TINY=y\nCONFIG_LHTML_OFF_TOO=y\n' > "$o/.config";;
  olddefconfig)
    if [ -n "${FAKE_OLDDEF-}" ]; then sed -i "$FAKE_OLDDEF" "$o/.config"; fi;;
  Image)
    sleep "${FAKE_SLEEP:-0}"
    mkdir -p "$o/arch/riscv/boot"
    head -c 1234 /dev/zero | tr '\0' 'I' > "$o/arch/riscv/boot/Image"
    mkdir -p "$o/usr"
    { newc 0x41ed lhtml-a ""; newc 0x81a4 lhtml-b lhtml-data; newc 0 'TRAILER!!!' ""; } > "$o/usr/initramfs_data.cpio";;
esac
exit 0
EOF

cat > "$G/bin/wget" <<'EOF'
#!/bin/sh
echo "wget $*" >> "$FAKE_WGET_LOG"
out=; url=
while [ $# -gt 0 ]; do
  case $1 in -O) out=$2; shift 2;; -*) shift;; *) url=$1; shift;; esac
done
if [ -n "${FAKE_WGET_FAIL-}" ]; then exit 1; fi
cp "$FAKE_TARBALLS/$(basename "$url")" "$out"
EOF
chmod +x "$G/bin/make" "$G/bin/wget"

HELLO='a\nb\nc\none\nx\ny\nz\n'
printf "$HELLO" > "$G/hello.orig"
mkfake() {  # mkfake VERSION HELLO-PRINTF-FORMAT
  d="$G/src/$1/linux-$1"
  mkdir -p "$d/scripts/kconfig"
  printf "$2" > "$d/hello.txt"
  cp -p "$G/merge_config.sh" "$d/scripts/kconfig/merge_config.sh"
  tar -C "$G/src/$1" -cJf "$G/tb/linux-$1.tar.xz" "linux-$1"
}
mkfake 9.9.9 "$HELLO"
mkfake 9.9.8 'eight\n'
sha9="$(sha256sum "$G/tb/linux-9.9.9.tar.xz" | cut -d' ' -f1)"
sha8="$(sha256sum "$G/tb/linux-9.9.8.tar.xz" | cut -d' ' -f1)"

# Git-format patches against hello.txt, each hunk with three distinct context
# lines on both sides.
cat > "$G/p/0001-a.patch" <<'EOF'
diff --git a/hello.txt b/hello.txt
--- a/hello.txt
+++ b/hello.txt
@@ -2,6 +2,7 @@
 b
 c
 one
+two
 x
 y
 z
EOF
cat > "$G/p/0002-b.patch" <<'EOF'
diff --git a/hello.txt b/hello.txt
--- a/hello.txt
+++ b/hello.txt
@@ -3,6 +3,7 @@
 c
 one
 two
+three
 x
 y
 z
EOF
cat > "$G/p/0003-c.patch" <<'EOF'
diff --git a/hello.txt b/hello.txt
--- a/hello.txt
+++ b/hello.txt
@@ -4,6 +4,7 @@
 one
 two
 three
+four
 x
 y
 z
EOF
sed 's/^+four$/+FOUR/' "$G/p/0003-c.patch" > "$G/p/0003-c.alt"
sed 's/^ one$/ zzz/' "$G/p/0001-a.patch" > "$G/p/0001-bad.patch"
sed 's/hello\.txt/missing.txt/g' "$G/p/0001-a.patch" > "$G/p/0001-missing.patch"
sed 's/^ b$/ B/' "$G/p/0001-a.patch" > "$G/p/0001-fuzz.patch"
: > "$G/p/0001-empty.patch"
cp "$G/p/0001-a.patch" "$G/p/0002-dup.patch"
printf 'not a patch\n' > "$G/p/README.md"

# --- per-case helpers -------------------------------------------------------
mkver() {  # mkver FILE VERSION SHA
  printf 'KERNEL_VERSION=%s\nKERNEL_URL=http://invalid.test/linux-%s.tar.xz\nKERNEL_SHA256=%s\n' "$2" "$2" "$3" > "$1"
}

newcase() {  # a fresh copy of kernel/ in its own temp tree, outputs in $R/build/kernel
  n=$((n + 1)); T="$G/c$n"; R="$T/r"; K="$R/kernel"; KB="$T/kb"; OUT="$R/build/kernel"
  mkdir -p "$K"
  cp -p "$HERE/build.sh" "$HERE/fetch.sh" "$K/" 2>/dev/null
  mkver "$K/VERSION" 9.9.9 "$sha9"
  printf '# comment line\n#\nCONFIG_LHTML_A=y\nCONFIG_LHTML_N=1\n# CONFIG_LHTML_OFF is not set\n\n' > "$K/config.fragment"
  : > "$T/calls.log"; : > "$T/wget.log"
}

run() {  # run [VAR=value ...]: one build.sh run, no TTY, 60 s limit; sets rc
  env PATH="$G/bin:$PATH" KERNEL_BUILD="$KB" FAKE_LOG="$T/calls.log" FAKE_WGET_LOG="$T/wget.log" \
      FAKE_TARBALLS="$G/tb" "$@" timeout 60 "$K/build.sh" </dev/null >"$T/o" 2>"$T/e"
  rc=$?
  cat "$T/o" "$T/e" > "$T/all"
}

putp() { mkdir -p "$K/patches"; cp "$G/p/$1" "$K/patches/${2:-$1}"; }
mark() { mkdir -p "$KB/src" "$KB/out"; : > "$KB/src/.marker"; : > "$KB/out/.marker"; }
clearlogs() { : > "$T/calls.log"; : > "$T/wget.log"; }

targets() { awk '/^make /{printf "%s%s", s, $2; s=" "} END{print ""}' "$T/calls.log"; }
calls()   { awk '/^make /{printf "%s%s", s, $2; s=" "} /^merge\|/{printf "%s%s", s, "merge"; s=" "} END{print ""}' "$T/calls.log"; }

# Every make call names one target, runs against src, builds into out, and sees ARCH and CROSS_COMPILE.
contract() {
  [ -n "$(grep '^make ' "$T/calls.log")" ] || return 1
  for p in "dir=$KB/src " " O=$KB/out " " ARCH=riscv " " CROSS_COMPILE=riscv32-buildroot-linux-uclibc- " " n=1"; do
    [ -z "$(grep '^make ' "$T/calls.log" | grep -vF -- "$p")" ] || return 1
  done
}

mergeok() {
  m="$(grep '^merge|' "$T/calls.log")"
  [ -n "$m" ] && [ "$(echo "$m" | wc -l | tr -d ' ')" -eq 1 ] || return 1
  case "$m" in *"|-m|"*) ;; *) return 1;; esac
  case "$m" in *"|-O|$KB/out|"*) ;; *) return 1;; esac
  case "$m" in *"|$K/config.fragment") ;; *) return 1;; esac
}

# initramfs_listing FILE: which of dev, dev/console, init, bin, bin/sh, bin/cat, bin/ls, bin/mkdir, bin/rm, tmp appear as `cpio -tv` lines (ls -l shape) in that
# order, each only after the one before it; dev/console only counts when its line starts with c.
initramfs_listing() {
  awk '
    BEGIN { split("dev dev/console init bin bin/sh bin/cat bin/ls bin/mkdir bin/rm tmp", want, " ") }
    /^[-dclbps][-rwxsStT]+ / && k < 10 {
      w = want[k + 1]
      if ($0 ~ (" " w "$") && (w != "dev/console" || substr($0, 1, 1) == "c")) { got = got (k ? " " : "") w; k++ }
    }
    END { print got }' "$1"
}
nofile()  { [ ! -e "$1" ]; }
nonempty() { [ -s "$1" ]; }
emptyfile() { [ -f "$1" ] && [ ! -s "$1" ]; }

# --- B1 clean clone, offline -----------------------------------------------
newcase; run
t "B1a clean clone: fetch, extract, build and copy the outputs"
need "exit 0" exit0
need "wget called once" same "$(wc -l < "$T/wget.log" | tr -d ' ')" 1
need "wget got the VERSION URL" grep -q 'http://invalid.test/linux-9.9.9.tar.xz' "$T/wget.log"
need "src/hello.txt is the original" cmp -s "$KB/src/hello.txt" "$G/hello.orig"
need "build/kernel/Image is out's Image" cmp -s "$OUT/Image" "$KB/out/arch/riscv/boot/Image"
need "build/kernel/config is out/.config" cmp -s "$OUT/config" "$KB/out/.config"
need "the Image is not empty" nonempty "$OUT/Image"
need "build/kernel/initramfs.cpio is out's usr/initramfs_data.cpio" cmp -s "$OUT/initramfs.cpio" "$KB/out/usr/initramfs_data.cpio"
need "the archive is not empty" nonempty "$OUT/initramfs.cpio"
fin
t "B1b clean clone: make targets, merge_config.sh and the kbuild contract"
need "targets tinyconfig, olddefconfig, Image" same "$(targets)" "tinyconfig olddefconfig Image"
need "merge_config.sh ran once between tinyconfig and olddefconfig" same "$(calls)" "tinyconfig merge olddefconfig Image"
need "every make call: one target, src, O=out, ARCH, CROSS_COMPILE" contract
need "merge_config.sh got -m, -O out and the fragment path" mergeok
need "make Image runs with -j equal to nproc" same "$(grep '^make Image ' "$T/calls.log" | sed 's/.* jobs=//')" "$(nproc)"
fin

# --- B2 time line ----------------------------------------------------------
# A zone whose local date differs from the UTC date right now, so `date +%F` cannot pass for `date -u +%F`.
uh="$(date -u +%H)"; case $uh in 0?) uh=${uh#0};; esac
if [ "$uh" -ge 10 ]; then tz=UTC-14; else tz=UTC+12; fi
newcase; d0="$(date -u +%F)"; run FAKE_SLEEP=2 TZ=$tz; d1="$(date -u +%F)"
line="$(tail -n 1 "$T/o")"
parsed="$(printf '%s\n' "$line" | sed -n 's/^kernel build: \([0-9][0-9]*\)s (\([0-9][0-9]*\) min) on \([0-9][0-9]*\) cores, Image \([0-9][0-9]*\) B, \([0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}\)$/\1 \2 \3 \4 \5/p')"
set -- $parsed
S="${1:--1}"; M="${2:--1}"; N="${3:--1}"; B="${4:--1}"; D="${5:-}"
t "B2 the last stdout line is the build-time line, also saved in build-time.txt"
need "exit 0" exit0
need "last stdout line has the contract shape" test -n "$parsed"
need "seconds measured (>= 2 with a 2 s Image step)" test "$S" -ge 2
need "minutes = floor(seconds / 60)" test "$M" -eq "$((S / 60))"
need "cores = nproc" test "$N" -eq "$(nproc)"
need "Image size = 1234" test "$B" -eq 1234
need "the test zone's local date differs from UTC's" test "$(TZ=$tz date +%F)" != "$(date -u +%F)"
need "date is UTC today, not the local date" test "$D" = "$d0" -o "$D" = "$d1"
need "build-time.txt is exactly that one line" same "$(cat "$OUT/build-time.txt")" "$line"
need "build-time.txt has one line" same "$(wc -l < "$OUT/build-time.txt" | tr -d ' ')" 1
fin

# --- B3 warm run -----------------------------------------------------------
newcase; run; mark; clearlogs; run FAKE_WGET_FAIL=1
t "B3 warm run with unchanged inputs keeps the tree and never downloads"
need "exit 0" exit0
need "src marker kept" test -e "$KB/src/.marker"
need "out marker kept" test -e "$KB/out/.marker"
need "wget not called" emptyfile "$T/wget.log"
need "make ran the same three targets again" same "$(targets)" "tinyconfig olddefconfig Image"
need "with the same O= and src" contract
fin

# --- B4 patches in order, once ---------------------------------------------
newcase; putp 0001-a.patch; putp 0002-b.patch; putp README.md; run
t "B4a patches apply in name order and the README is ignored"
need "exit 0" exit0
need "inserted lines are two three" same "$(inserted "$KB/src/hello.txt")" "two three"
fin
mark; run
t "B4b a second run does not re-extract or re-apply"
need "exit 0" exit0
need "inserted lines unchanged" same "$(inserted "$KB/src/hello.txt")" "two three"
need "src marker kept" test -e "$KB/src/.marker"
fin

# --- B5 patch-set change rebuilds ------------------------------------------
newcase; putp 0001-a.patch; putp 0002-b.patch; run
putp 0003-c.patch; mark; run
t "B5a adding a patch rebuilds src and out from scratch"
need "exit 0" exit0
need "src marker gone" nofile "$KB/src/.marker"
need "out marker gone" nofile "$KB/out/.marker"
need "inserted lines are two three four" same "$(inserted "$KB/src/hello.txt")" "two three four"
fin
newcase; putp 0001-a.patch; putp 0002-b.patch; putp 0003-c.patch; run
putp 0003-c.alt 0003-c.patch; mark; run
t "B5b editing a patch under the same name rebuilds from scratch"
need "exit 0" exit0
need "src marker gone" nofile "$KB/src/.marker"
need "out marker gone" nofile "$KB/out/.marker"
need "inserted lines are two three FOUR" same "$(inserted "$KB/src/hello.txt")" "two three FOUR"
fin

# --- B6 version change rebuilds --------------------------------------------
newcase; run; mark
mkver "$K/VERSION" 9.9.8 "$sha8"; mkdir -p "$K/.cache"; cp "$G/tb/linux-9.9.8.tar.xz" "$K/.cache/"
run
t "B6 switching the pinned version rebuilds from the new tarball"
need "exit 0" exit0
need "src marker gone" nofile "$KB/src/.marker"
need "out marker gone" nofile "$KB/out/.marker"
need "hello.txt is the 9.9.8 one" same "$(cat "$KB/src/hello.txt")" eight
fin

# --- B7 fragment change keeps the tree -------------------------------------
newcase; run; mark
printf 'CONFIG_LHTML_NEW=y\n' >> "$K/config.fragment"
run
t "B7 a fragment change keeps src and out and reaches the final config"
need "exit 0" exit0
need "src marker kept" test -e "$KB/src/.marker"
need "out marker kept" test -e "$KB/out/.marker"
need "build/kernel/config has the new line" hasline "$OUT/config" "CONFIG_LHTML_NEW=y"
fin

# --- B8 patch failures -----------------------------------------------------
patchfail() {  # patchfail TEST-NAME FAILING-FILE: patches are already in place
  mkdir -p "$OUT"; printf stale > "$OUT/Image"
  run
  t "$1"
  need "non-zero exit (not a timeout)" failed
  need "says which patch failed" hasline "$T/all" "build.sh: patch $2 failed"
  need "no make or merge_config call" emptyfile "$T/calls.log"
  need "the stale Image is gone" nofile "$OUT/Image"
  run
  need "an unchanged second run fails the same way" failed
  need "and names the patch again" hasline "$T/all" "build.sh: patch $2 failed"
  need "and still runs no make" emptyfile "$T/calls.log"
  fin
}
newcase; putp 0001-bad.patch;     patchfail "B8a a hunk that cannot apply stops the run" 0001-bad.patch
newcase; putp 0001-missing.patch; patchfail "B8b a patch for a file the tree lacks stops the run" 0001-missing.patch
newcase; putp 0001-empty.patch;   patchfail "B8c a zero-byte patch stops the run" 0001-empty.patch
newcase; putp 0001-a.patch; putp 0002-dup.patch; patchfail "B8d an already-applied patch stops the run" 0002-dup.patch
newcase; putp 0001-fuzz.patch;    patchfail "B8e a patch that needs fuzz stops the run" 0001-fuzz.patch
newcase; putp 0001-bad.patch; run
rm "$K/patches/0001-bad.patch"; putp 0001-a.patch; mkdir -p "$KB/src"; : > "$KB/src/.marker"
run
t "B8f after a failed patch, fixing it rebuilds src from scratch"
need "exit 0" exit0
need "the leftover src marker is gone" nofile "$KB/src/.marker"
need "inserted lines are exactly two" same "$(inserted "$KB/src/hello.txt")" two
fin

# --- B9 fragment check -----------------------------------------------------
fragcase() {  # fragcase [OLDDEF]: a stale Image is planted, FAKE_OLDDEF is the one difference
  newcase; mkdir -p "$OUT"; printf stale > "$OUT/Image"
  if [ $# -gt 0 ]; then run FAKE_OLDDEF="$1"; else run; fi
}
fragfail() {  # fragfail LINE [REASON]: the failure line is "build.sh: config.fragment: LINE REASON"
  need "non-zero exit (not a timeout)" failed
  need "names the fragment line" hasline "$T/all" "build.sh: config.fragment: $1 ${2:-not in final .config}"
  need "make Image never ran" test -z "$(grep '^make Image ' "$T/calls.log")"
  need "the stale Image is gone" nofile "$OUT/Image"
}
fragcase
t "B9a a fragment that survives olddefconfig builds"
need "exit 0" exit0
need "the stale Image was replaced" cmp -s "$OUT/Image" "$KB/out/arch/riscv/boot/Image"
fin
fragcase '/^CONFIG_LHTML_A=y$/d'
t "B9b an option olddefconfig dropped stops the build"
fragfail "CONFIG_LHTML_A=y"
fin
fragcase 's/^CONFIG_LHTML_N=1$/CONFIG_LHTML_N=10/'
t "B9c an option whose value changed (=1 became =10) stops the build"
fragfail "CONFIG_LHTML_N=1"
fin
fragcase '$a CONFIG_LHTML_OFF=y'
t "B9d an option the fragment turns off but olddefconfig turned on stops the build"
fragfail "# CONFIG_LHTML_OFF is not set"
fin
fragcase '$a # CONFIG_LHTML_OFF is not set'
t "B9e the explicit not-set comment form is accepted and kept in the config"
need "exit 0" exit0
need "build/kernel/config has the not-set line" hasline "$OUT/config" "# CONFIG_LHTML_OFF is not set"
fin

fragwith() {  # fragwith FRAGMENT-PRINTF-FORMAT [OLDDEF]: like fragcase, with the fragment's exact bytes
  newcase; mkdir -p "$OUT"; printf stale > "$OUT/Image"
  printf "$1" > "$K/config.fragment"
  if [ $# -gt 1 ]; then run FAKE_OLDDEF="$2"; else run; fi
}
NOTCONFIG="is not a CONFIG_ line"
CR="$(printf '\r')"
nocr() { ! grep -q "$CR" "$1"; }

# The last fragment line has no trailing newline: it must be checked like any other.
fragwith '# comment line\nCONFIG_LHTML_A=y\nCONFIG_LHTML_LAST=y' '/^CONFIG_LHTML_LAST=y$/d'
t "B9f an option on an unterminated last line that olddefconfig dropped stops the build"
fragfail "CONFIG_LHTML_LAST=y"
fin
fragwith '# comment line\nCONFIG_LHTML_A=y\n# CONFIG_LHTML_OFF is not set' '$a CONFIG_LHTML_OFF=y'
t "B9g a not-set line on an unterminated last line that olddefconfig turned on stops the build"
fragfail "# CONFIG_LHTML_OFF is not set"
fin
fragwith '# comment line\nCONFIG_LHTML_A=y\nCONFIG_LHTML_LAST=y'
t "B9h an unterminated last line that holds builds"
need "exit 0" exit0
need "the stale Image was replaced" cmp -s "$OUT/Image" "$KB/out/arch/riscv/boot/Image"
need "the last option reached the final config" hasline "$OUT/config" "CONFIG_LHTML_LAST=y"
fin

# A line that is neither a CONFIG_ line, a not-set line nor a blank or "# " comment is an error, never skipped.
# Each is harmless in .config, so only the line check can stop the build.
fragwith '# comment line\nCONFIG_LHTML_A=y\n  CONFIG_LHTML_A=y\n'
t "B9i an indented CONFIG_ line is rejected, not skipped"
fragfail "  CONFIG_LHTML_A=y" "$NOTCONFIG"
fin
fragwith '# comment line\nCONFIG_LHTML_A=y\nFOO=y\n'
t "B9j an unprefixed FOO=y line is rejected, not skipped"
fragfail "FOO=y" "$NOTCONFIG"
fin
fragwith '# comment line\nCONFIG_LHTML_A=y\n#CONFIG_LHTML_OFF is not set\n'
t "B9k a not-set line without the space after # is rejected, not skipped"
fragfail "#CONFIG_LHTML_OFF is not set" "$NOTCONFIG"
fin
fragwith '# comment line\nCONFIG_LHTML_A=y\n# CONFIG_LHTML_OFF is not set \n'
t "B9l a not-set line with a trailing space is rejected, not skipped"
fragfail "# CONFIG_LHTML_OFF is not set " "$NOTCONFIG"
fin
fragwith '# comment line\nCONFIG_LHTML_A=y\n# CONFIG_LHTML_OFF  is not set\n' '$a CONFIG_LHTML_OFF=y'
t "B9q a not-set line with two spaces before "is", over an option olddefconfig turned on, is rejected whole"
fragfail "# CONFIG_LHTML_OFF  is not set" "$NOTCONFIG"
fin

# CRLF lines (a Windows checkout) mean the same as LF lines, and no message or config line keeps the CR.
CRLFRAG='# comment line\r\nCONFIG_LHTML_A=y\r\nCONFIG_LHTML_N=1\r\n# CONFIG_LHTML_OFF is not set\r\n\r\n'
fragwith "$CRLFRAG"
t "B9m a CRLF fragment whose options all hold builds, and the final config has no CR"
need "exit 0" exit0
need "the stale Image was replaced" cmp -s "$OUT/Image" "$KB/out/arch/riscv/boot/Image"
need "config has CONFIG_LHTML_A=y as a whole LF line" hasline "$OUT/config" "CONFIG_LHTML_A=y"
need "config has CONFIG_LHTML_N=1 as a whole LF line" hasline "$OUT/config" "CONFIG_LHTML_N=1"
need "no CR anywhere in build/kernel/config" nocr "$OUT/config"
fin
fragwith "$CRLFRAG" '/^CONFIG_LHTML_A=y/d'
t "B9n a CRLF fragment whose option was dropped stops the build, naming the line without a CR"
fragfail "CONFIG_LHTML_A=y"
fin
fragwith "$CRLFRAG" '$a CONFIG_LHTML_OFF=y'
t "B9o a CRLF not-set line that olddefconfig turned on stops the build, naming the line without a CR"
fragfail "# CONFIG_LHTML_OFF is not set"
fin
newcase; mkdir -p "$OUT"; printf stale > "$OUT/Image"; cp "$HERE/config.fragment" "$K/config.fragment"; run
t "B9p the committed kernel/config.fragment passes the line check"
need "exit 0" exit0
need "the stale Image was replaced" cmp -s "$OUT/Image" "$KB/out/arch/riscv/boot/Image"
fin

# --- B10 failures leave no stale output ------------------------------------
newcase; mkdir -p "$OUT"
printf stale > "$OUT/Image"; printf stale > "$OUT/config"; printf stale > "$OUT/build-time.txt"; printf stale > "$OUT/initramfs.cpio"
run FAKE_FAIL=Image
t "B10a a failed make Image leaves none of the four outputs"
need "non-zero exit (not a timeout)" failed
need "no Image" nofile "$OUT/Image"
need "no config" nofile "$OUT/config"
need "no build-time.txt" nofile "$OUT/build-time.txt"
need "no initramfs.cpio" nofile "$OUT/initramfs.cpio"
need "no kernel build: line printed" test -z "$(grep '^kernel build:' "$T/all")"
fin
newcase; mkdir -p "$K/.cache"; cp "$G/tb/linux-9.9.9.tar.xz" "$K/.cache/"
mkver "$K/VERSION" 9.9.9 0000000000000000000000000000000000000000000000000000000000000000
run
t "B10b a tarball that fails its checksum stops before any extract or make"
need "non-zero exit (not a timeout)" failed
need "fetch.sh's checksum mismatch message" grep -q 'checksum mismatch' "$T/all"
need "no make or merge_config call" emptyfile "$T/calls.log"
need "nothing was extracted" nofile "$KB/src"
fin

# --- B11 zero patches ------------------------------------------------------
newcase; mkdir -p "$K/patches"; run
t "B11 an empty patches/ dir means zero patches"
need "exit 0" exit0
need "hello.txt is the original" cmp -s "$KB/src/hello.txt" "$G/hello.orig"
fin

# --- B12 every option has a why-comment ------------------------------------
# An option line is a CONFIG_X=v line or an exact not-set line; the line directly
# above it must be a "#" or "# ..." comment that is not itself a not-set line.
uncommented() {  # uncommented FILE: each option line whose line above is not a comment
  tr -d '\r' < "$1" | awk '
    function notset(x) { return x ~ /^# CONFIG_[A-Za-z0-9_]+ is not set$/ }
    function comment(x) { return (x == "#" || x ~ /^# /) && !notset(x) }
    function option(x) { return x ~ /^CONFIG_[A-Za-z0-9_]+=/ || notset(x) }
    option($0) { n++; if (!comment(prev)) print "line " NR ": " $0 }
    { prev = $0 }
    END { if (!n) print "no option line found" }'
}
off="$(uncommented "$HERE/config.fragment")"
t "B12 every option line of the committed fragment has a comment line directly above it"
need "no option line without a comment directly above it: ${off:-none}" test -z "$off"
fin

# --- B13 the archive listing, between the build and the build-time line ----
newcase; run
listing="$(awk '
  { last = NR }
  /^d.* lhtml-a$/ && !a { a = NR }
  /^-.* lhtml-b$/ && a && !b && NR > a { b = NR }
  END { print a + 0, b + 0, last }' "$T/o")"
set -- $listing
t "B13 the cpio listing of the archive is printed before the build-time line"
need "exit 0" exit0
need "a directory line ending in ' lhtml-a' (starts with d) is printed" test "$1" -gt 0
need "a regular-file line ending in ' lhtml-b' (starts with -) follows it" test "$2" -gt "$1"
need "both come before the last stdout line" test "$3" -gt "$2"
need "the last stdout line is still the build-time line" same "$(tail -n 1 "$T/o" | cut -c1-13)" "kernel build:"
fin

# --- R1 to R5: a real build, opt-in ----------------------------------------
if [ "${KERNEL_REAL_BUILD-}" = 1 ]; then
  RT="$(cd "$(mktemp -d)" && pwd -P)"; RK="$RT/r/kernel"; mkdir -p "$RK" "$RT/kb"
  cp -p "$HERE/build.sh" "$HERE/fetch.sh" "$HERE/VERSION" "$HERE/config.fragment" "$RK/" 2>/dev/null
  [ -d "$HERE/patches" ] && cp -pr "$HERE/patches" "$RK/"
  rrun() {  # rrun [VAR=value ...]: extra variables are the caller's environment
    env KERNEL_BUILD="$RT/kb" KERNEL_CACHE="$HERE/.cache" "$@" timeout 3600 "$RK/build.sh" </dev/null >"$RT/o" 2>&1
    rrc=$?
  }
  rrun
  t "R1 cold real build: an RV32 no-MMU M-mode Image with the wanted options"
  need "exit 0" test "$rrc" -eq 0
  need "/work/build/userland/init.flt exists (run make userland)" test -f /work/build/userland/init.flt
  need "/work/build/userland/sh.flt exists (run make userland)" test -f /work/build/userland/sh.flt
  for tool in cat ls mkdir rm; do
    need "/work/build/userland/$tool.flt exists (run make userland)" test -f "/work/build/userland/$tool.flt"
  done
  need "Image is not empty" nonempty "$RT/r/build/kernel/Image"
  for l in 'CONFIG_32BIT=y' 'CONFIG_ARCH_RV32I=y' '# CONFIG_MMU is not set' 'CONFIG_RISCV_M_MODE=y' \
           'CONFIG_PHYS_RAM_BASE_FIXED=y' 'CONFIG_PHYS_RAM_BASE=0x80000000' 'CONFIG_CLINT_TIMER=y' \
           'CONFIG_TTY=y' 'CONFIG_LITEX_SOC_CONTROLLER=y' 'CONFIG_SERIAL_LITEUART=y' \
           'CONFIG_SERIAL_LITEUART_CONSOLE=y' 'CONFIG_SERIAL_EARLYCON=y' 'CONFIG_BLK_DEV_INITRD=y' \
           'CONFIG_BINFMT_FLAT=y' 'CONFIG_RISCV_ISA_FALLBACK=y' \
           'CONFIG_INITRAMFS_SOURCE="/work/userland/initramfs.list"' 'CONFIG_INITRAMFS_COMPRESSION_NONE=y'; do
    need "config has $l" hasline "$RT/r/build/kernel/config" "$l"
  done
  need "config has no CONFIG_SERIAL_8250= line" test -z "$(grep '^CONFIG_SERIAL_8250=' "$RT/r/build/kernel/config")"
  need "vmlinux is ELF 32-bit" sh -c "file '$RT/kb/out/vmlinux' | grep -q 'ELF 32-bit'"
  need "vmlinux is RISC-V" sh -c "file '$RT/kb/out/vmlinux' | grep -q 'RISC-V'"
  need "stdout lists dev, dev/console (a c line), init, bin, bin/sh, bin/cat, bin/ls, bin/mkdir, bin/rm, tmp, in that order" same "$(initramfs_listing "$RT/o")" "dev dev/console init bin bin/sh bin/cat bin/ls bin/mkdir bin/rm tmp"
  # initramfs_listing skips lines that are not next in its order, so an extra proc entry would pass it.
  need "stdout lists no proc entry (no procfs to mount there)" test -z "$(grep ' proc$' "$RT/o")"
  fin
  echo "  cold: $(tail -n 1 "$RT/o")"
  cp "$RT/r/build/kernel/Image" "$RT/Image1" 2>/dev/null
  cp "$RT/r/build/kernel/initramfs.cpio" "$RT/initramfs1.cpio" 2>/dev/null
  rm -f "$RT/kb/out/usr/initramfs_data.cpio"
  sleep 1; touch /work/build/userland/init.flt
  rrun KBUILD_BUILD_TIMESTAMP=@12345
  # kbuild always rebuilds these two (build number and date), so they are the only CC lines allowed.
  t "R2 warm real build with a touched init.flt and a caller timestamp: only the version objects recompile, the Image and the initramfs archive are identical"
  need "exit 0" test "$rrc" -eq 0
  need "no '  CC ' line except init/version.o and init/version-timestamp.o" test -z "$(grep '^  CC ' "$RT/o" | grep -vE '^  CC +init/(version|version-timestamp)\.o *$')"
  need "Image identical to the cold build's" cmp -s "$RT/Image1" "$RT/r/build/kernel/Image"
  need "the regenerated initramfs.cpio is not empty" nonempty "$RT/r/build/kernel/initramfs.cpio"
  need "initramfs.cpio identical to the cold build's although init.flt was touched and the caller set KBUILD_BUILD_TIMESTAMP=@12345" cmp -s "$RT/initramfs1.cpio" "$RT/r/build/kernel/initramfs.cpio"
  fin
  echo "  warm: $(tail -n 1 "$RT/o")"

  # 0x80000000 is where our machine's RAM starts: emulator/memory.js RAM_BASE, and the reference tree's memory@80000000.
  startsyms="$(awk '$3 == "_start"' "$RT/kb/out/System.map")"
  t "R3 the kernel is linked at the RAM base: exactly one _start, at 80000000"
  need "exactly one _start line (got: ${startsyms:-none})" same "$(printf '%s\n' "$startsyms" | grep -c .)" 1
  need "its address is 80000000 (got: ${startsyms:-none})" same "${startsyms%% *}" 80000000
  fin

  readelf_bin=riscv32-buildroot-linux-uclibc-readelf
  command -v "$readelf_bin" >/dev/null 2>&1 || readelf_bin=readelf
  flags="$("$readelf_bin" -h "$RT/kb/out/vmlinux" 2>&1 | grep 'Flags:')"
  t "R4 modules, networking, the block layer, C and relocation are off, and vmlinux has no RVC flag"
  for sym in MODULES NET BLOCK RISCV_ISA_C RELOCATABLE; do
    need "config has no CONFIG_$sym= line" test -z "$(grep "^CONFIG_$sym=" "$RT/r/build/kernel/config")"
  done
  need "readelf prints a Flags line (got: ${flags:-none})" test -n "$flags"
  need "the Flags line has no RVC (got: $flags)" test -z "$(printf '%s\n' "$flags" | grep RVC)"
  fin

  # Same temp dir, last: a fragment change keeps the tree, and the check stops the run before make Image.
  t "R5 a dropped dependency is flagged on the real Kconfig and no Image is built"
  need "the real fragment has the CONFIG_TTY=y line to drop" hasline "$RK/config.fragment" "CONFIG_TTY=y"
  grep -vxF 'CONFIG_TTY=y' "$RK/config.fragment" > "$RT/frag.notty"
  cp "$RT/frag.notty" "$RK/config.fragment"
  rrun
  need "non-zero exit, not a timeout (rc $rrc)" test "$rrc" -ne 0 -a "$rrc" -ne 124
  need "names CONFIG_SERIAL_LITEUART=y as not in the final .config" hasline "$RT/o" "build.sh: config.fragment: CONFIG_SERIAL_LITEUART=y not in final .config"
  need "no '  CC ' line: make Image never ran" test -z "$(grep '^  CC ' "$RT/o")"
  need "build/kernel/Image does not exist" nofile "$RT/r/build/kernel/Image"
  fin
  rm -rf "$RT"
else
  echo "SKIP R1, R2, R3, R4, R5 (real build; set KERNEL_REAL_BUILD=1)"
fi

rm -rf "$G"
echo "$total tests"
[ "$fails" -eq 0 ] && echo "all ok" || { echo "$fails failed"; exit 1; }
