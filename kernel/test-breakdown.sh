#!/bin/sh
# Tests for kernel/breakdown.sh (issue #60). By default it runs on a small fixture
# kernel tree built here from real RV32 objects, so it needs no kernel build:
#
#   docker run --rm -e LHTML_IN_CONTAINER=1 -v "$PWD":/work -w /work linuxhtml-tools sh kernel/test-breakdown.sh
#
# KERNEL_REAL_BUILD=1 also runs the script on the real tree (DR1). It needs
# `make kernel` first and the kernel volume mounted:
#
#   docker run --rm -e KERNEL_REAL_BUILD=1 -e LHTML_IN_CONTAINER=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools sh kernel/test-breakdown.sh
#
# Every expected number comes from the construction constants in the table below and
# from this file's own gzip -9n, never from the cross size or nm.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
G="$(cd "$(mktemp -d)" && pwd -P)"
P=riscv32-buildroot-linux-uclibc-
fails=0
total=0
n=0

ok()  { echo "PASS $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }

t()    { cur="$1"; why=""; total=$((total + 1)); }
need() { d="$1"; shift; "$@" >/dev/null 2>&1 || why="$why; $d"; }
fin()  { if [ -z "$why" ]; then ok "$cur"; else bad "$cur  [${why#; }]"; fi; }

exit0()  { [ "$rc" -eq 0 ]; }
failed() { [ "$rc" -ne 0 ] && [ "$rc" -ne 124 ]; }  # 124 is timeout(1): a hang is not a failure
same()   { [ "$1" = "$2" ]; }
isint()  { case "$1" in ''|*[!0-9]*) return 1;; esac; }
nofile() { [ ! -e "$1" ]; }
hasrow() { grep -qxF -- "$2" "$1"; }                 # hasrow FILE WHOLE-LINE
# eqf DESC ACTUAL EXPECTED: files must be identical; a mismatch prints its first differing lines.
eqf() {
  if ! cmp -s "$2" "$3"; then
    why="$why; $1"
    echo "  mismatch: $1 (< actual, > expected)"
    diff "$2" "$3" | head -n 8 | sed 's/^/    /'
  fi
}
csort() { LC_ALL=C sort "$@"; }
gzs()   { gzip -9n < "$1" | wc -c | tr -d ' '; }
size_of() { wc -c < "$1" | tr -d ' '; }

# --- the interface: the document's strings, defined once --------------------
TOPN=30
TITLE='# Kernel size breakdown'
H_SUB='## Subsystems'
HDR_SUB='| Subsystem | Objects | Text | Data | Bss | Image | % |'
SEP_SUB='| --- | ---: | ---: | ---: | ---: | ---: | ---: |'
H_OBJ='## Objects (top 30)'
HDR_OBJ='| Object | Text | Data | Bss | Image | % |'
SEP_OBJ='| --- | ---: | ---: | ---: | ---: | ---: |'
H_SYM='## Symbols (top 30)'
HDR_SYM='| Symbol | Type | Size | % |'
SEP_SYM='| --- | --- | ---: | ---: |'
H_STR='## Strings'
HDR_STR='| Strings | Count | Raw | % | Gzip marginal | % of gzip |'
SEP_STR='| --- | ---: | ---: | ---: | ---: | ---: |'
ROW_LINK='linker and padding'
ROW_TOTAL='total'
ROW_PL='printk with level'
ROW_ALL='all strings'
ALLOWED='T t D d R r G g W V'
NEED_TYPES='T t D d R r W V'

# norm: table rows to bare cells, "a|b|c", whatever the padding between the bars.
norm() { awk -F'|' '{ o = ""; for (i = 2; i < NF; i++) { c = $i; gsub(/^ +| +$/, "", c); o = o (i > 2 ? "|" : "") c } print o }'; }
# sec DOC HEADING: that section's rows after its header and separator, normalised.
sec() {
  awk -v h="$2" '
    $0 == h { on = 1; skip = 2; next }
    /^#/ { on = 0 }
    on && /^\|/ { if (skip > 0) { skip--; next } print }
  ' "$1" | norm
}
# cell FILE ROWNAME COLUMN: one cell of a normalised row.
cell() { awk -F'|' -v r="$2" -v c="$3" '$1 == r { print $c }' "$1"; }

shape_needs() {  # shape_needs DOC: the document's shape, as need lines
  need "the first line is the title" same "$(head -n 1 "$1")" "$TITLE"
  need "the headings are the title and four sections in order" same "$(grep '^#' "$1")" "$(printf '%s\n' "$TITLE" "$H_SUB" "$H_OBJ" "$H_SYM" "$H_STR")"
  for s in SUB OBJ SYM STR; do
    eval "h=\$H_$s hd=\$HDR_$s sp=\$SEP_$s"
    need "$s: heading, blank line, header, separator" same "$(awk -v h="$h" '$0 == h { k = NR } k && NR > k && NR <= k + 3' "$1")" "$(printf '\n%s\n%s' "$hd" "$sp")"
  done
  need "Objects has $TOPN rows" same "$(sec "$1" "$H_OBJ" | wc -l | tr -d ' ')" "$TOPN"
  need "Symbols has $TOPN rows" same "$(sec "$1" "$H_SYM" | wc -l | tr -d ' ')" "$TOPN"
  need "Strings has 2 rows" same "$(sec "$1" "$H_STR" | wc -l | tr -d ' ')" 2
  need "Subsystems ends with the linker row, then total" same "$(sec "$1" "$H_SUB" | tail -n 2 | cut -d'|' -f1 | paste -sd'|' -)" "$ROW_LINK|$ROW_TOTAL"
}

# --- the fixture tree ---------------------------------------------------------
# One counted or uncounted object per row. ar: the archives holding it, as letters: v = vmlinux.a,
# l = lib/lib.a, a = arch/riscv/lib/lib.a. As on Linux 6.18, where the top-level Makefile links every
# lib.a into vmlinux.a, the linked lib members (vl, va) are in both archives; the unlinked ones are lib.a only.
# cnt: y = linked into vmlinux, n = a lib.a member nothing references. C O D B are the bytes of the
# code, read-only, data and bss sections. tk ok dk bk are the nm letters of each section's one symbol
# (- when the section is empty). ref is a symbol the data section points at (it is the first word of D);
# def is a global label at the start of the code.
cat > "$G/tbl" <<'EOF'
usr           usr/initramfs_data.o                    v y 0     0    22000 0     -  -  D  -  -               -
init          init/main.o                             v y 4200  1800 600   40    T  r  d  b  lib_used_fn     -
init          init/version.o                          v y 120   60   20    0     t  R  D  -  -               -
init          init/bigbuf.o                           v y 1500  0    1500  60000 T  -  d  B  -               -
init          init/calibrate.o                        v y 900   80   40    50000 t  r  D  b  -               -
kernel/time   kernel/time/timer.o                     v y 3800  200  900   16    W  r  D  b  -               -
kernel/time   kernel/time/clock.o                     v y 2500  150  300   4     T  R  d  b  -               -
kernel/time   kernel/time/tick.o                      v y 1700  90   210   0     t  r  D  -  -               -
kernel        kernel/fork.o                           v y 6100  1600 700   24    T  r  d  B  -               -
kernel        kernel/exit.o                           v y 3300  120  150   0     t  R  d  -  -               -
kernel/sched  kernel/sched/core.o                     v y 9800  700  1500  64    W  R  V  b  -               -
kernel/sched  kernel/sched/idle.o                     v y 600   30   50    0     T  r  d  -  -               -
kernel/printk kernel/printk/printk.o                  v y 7000  2100 800   100   T  R  d  b  -               -
kernel/printk kernel/printk/index.o                   v y 152   20   10    0     t  r  d  -  -               -
drivers/tty   drivers/tty/tty_io.o                    v y 8800  600  1200  32    t  r  D  b  -               -
drivers/tty   drivers/tty/serial/serial_core.o        v y 5200  400  500   12    T  R  d  B  -               -
drivers/tty   drivers/tty/serial/8250/8250_core.o     v y 4400  300  400   0     t  r  d  -  -               -
drivers/tty   drivers/tty/serial/8250/8250_port.o     v y 6500  350  650   20    W  r  D  b  -               -
drivers/of    drivers/of/base.o                       v y 3100  700  400   0     T  R  d  -  -               -
drivers/of    drivers/of/fdt.o                        v y 2800  500  300   0     t  r  V  -  -               -
mm            mm/zeta.o                               v y 2000  100  300   0     T  r  d  -  -               -
fs            fs/alpha.o                              v y 1800  400  200   0     W  r  d  -  -               -
lib           lib/string.o                            v y 1300  100  0     0     T  r  -  -  -               -
lib           lib/used.o                              vl y 2600  40   20    0     T  r  d  -  -               lib_used_fn
arch/riscv    arch/riscv/kernel/head.o                v y 900   60   200   8192  T  r  d  b  riscv_memcpy_fn -
arch/riscv    arch/riscv/lib/memcpy.o                 va y 3052  0    0     0     T  -  -  -  -               riscv_memcpy_fn
drivers/base  drivers/base/core.o                     v y 2200  150  250   8     T  r  d  b  -               -
drivers/base  drivers/base/dd.o                       v y 1400  90   130   0     t  r  d  -  -               -
kernel/irq    kernel/irq/handle.o                     v y 1252  60   140   0     T  r  d  -  -               -
kernel/irq    kernel/irq/manage.o                     v y 2700  130  360   12    t  r  d  b  -               -
kernel/locking kernel/locking/mutex.o                 v y 1100  40   60    0     T  r  d  -  -               -
kernel/rcu    kernel/rcu/update.o                     v y 1900  110  330   0     t  r  d  -  -               -
security      security/commoncap.o                    v y 1000  70   100   0     T  r  d  -  -               -
block         block/genhd.o                           v y 800   50   0     0     T  r  -  -  -               -
crypto        crypto/api.o                            v y 700   35   25    0     T  r  d  -  -               -
ipc           ipc/util.o                              v y 600   25   15    0     T  r  d  -  -               -
-             lib/unused.o                            l n 30000 0    0     0     T  -  -  -  -               lib_unused_fn
-             arch/riscv/lib/memset.o                 a n 15000 0    0     0     T  -  -  -  -               riscv_memset_fn
EOF
GAP=9137

symname() { printf '%s' "${1%.o}" | tr -c 'A-Za-z0-9' '_'; }
# sect SECTION NAME KIND SIZE [REF]: one symbol the whole size of its section.
sect() {
  printf '.section %s\n' "$1"
  case $3 in T|D|R|B) printf '.globl %s\n' "$2";; W|V) printf '.weak %s\n' "$2";; esac
  case $3 in T|t|W) ty=function;; *) ty=object;; esac
  printf '.type %s,@%s\n%s:\n' "$2" "$ty" "$2"
  if [ -n "${5-}" ] && [ "$5" != - ]; then printf '.word %s\n.space %s\n' "$5" "$(($4 - 4))"; else printf '.space %s\n' "$4"; fi
  printf '.size %s,%s\n' "$2" "$4"
}

KB="$G/kb"
OUT="$KB/out"
SRC="$G/asm"
mkdir -p "$OUT" "$SRC"
while read -r key path ar cnt C O D B tk ok dk bk ref def; do
  b="$(symname "$path")"
  mkdir -p "$OUT/$(dirname "$path")"
  {
    [ "$def" = - ] || printf '.text\n.globl %s\n%s:\n' "$def" "$def"
    [ "$tk" = - ] || sect .text "${b}_t" "$tk" "$C"
    [ "$ok" = - ] || sect .rodata "${b}_o" "$ok" "$O"
    [ "$dk" = - ] || sect .data "${b}_d" "$dk" "$D" "$ref"
    [ "$bk" = - ] || sect .bss "${b}_b" "$bk" "$B"
  } > "$SRC/$b.s"
  "${P}as" "$SRC/$b.s" -o "$OUT/$path" || { echo "fixture: assembling $path failed"; exit 2; }
done < "$G/tbl"
(
  cd "$OUT" || exit 1
  "${P}ar" cDPrST vmlinux.a $(awk '$3 ~ /v/ { print $2 }' "$G/tbl")
  # lib.a keeps a symbol index (s, as kbuild's own lib.a rule does): ld takes only the members something references.
  "${P}ar" cDPrsT lib/lib.a $(awk '$3 ~ /l/ { print $2 }' "$G/tbl")
  "${P}ar" cDPrsT arch/riscv/lib/lib.a $(awk '$3 ~ /a/ { print $2 }' "$G/tbl")
  "${P}ld" -e 0 -o vmlinux --whole-archive vmlinux.a --no-whole-archive lib/lib.a arch/riscv/lib/lib.a
) || { echo "fixture: archiving or linking failed"; exit 2; }

# --- the Image: seeded high bytes split by NULs, with the records among them -----
PT="$G/parts"; mkdir -p "$PT"; : > "$PT/manifest"
part() { cat > "$PT/$2"; echo "$1 $2" >> "$PT/manifest"; }   # part KIND NAME, bytes on stdin
# KIND: x filler, l a printk level record, p a printable record only "all strings" counts, n a record neither row counts.
rec()  { { printf "$3" | tr '@~' '\001\200'; printf '\000'; } | part "$1" "$2"; }   # '@' is 0x01 and '~' is 0x80 in the format
fill() { { awk -v n="$2" -v s="$3" 'BEGIN { srand(s); for (i = 0; i < n; i++) printf "%c", 128 + int(rand() * 128) }'; printf '\000'; } | part x "$1"; }
# A long level record and a long printable one, so the percentages differ at one decimal whether they divide by the Image or by its gzip.
text() {  # text KIND NAME PREFIX BYTES SEED: PREFIX ('@' is 0x01), then BYTES seeded characters from 0x20 to 0x7e, then a NUL
  { printf '%s' "$3" | tr '@' '\001'; awk -v n="$4" -v s="$5" 'BEGIN { srand(s); for (i = 0; i < n; i++) printf "%c", 32 + int(rand() * 95) }'; printf '\000'; } | part "$1" "$2"
}
fill 01 300 1;  rec l 02 '@0emerg: out of memory\n'
fill 03 300 2;  rec l 04 '@3error\tcode\n'
fill 05 300 3;  rec l 06 '@6hello info\n'
fill 07 300 4;  rec l 08 '@7debug text\n'
fill 09 300 5;  rec l 10 '@cmore of the line\n'
fill 11 300 6;  rec l 12 '@c\n'
fill 13 300 7;  rec n 14 '@9bad level\n'
fill 15 300 8;  rec n 16 '@3abc~def\n'
fill 17 300 9;  rec n 18 'ABC@4x\n'
fill 19 300 10; rec n 20 'printable\177'
fill 21 300 11; rec n 22 '1234567'
fill 23 300 12; rec p 24 '12345678'
fill 25 300 13; rec p 26 '/sys/devices/platform/serial\tvalue\nnext line'
fill 27 300 14; rec p 28 'console=ttyS0,115200 earlycon'
fill 29 300 15; text l 30 '@6' 2500 16
fill 31 300 17; text p 32 '' 6000 18
fill 33 300 19; printf '@6end of file, no nul\n' | tr '@' '\001' | part n 99
ord() { sort -k2,2 "$PT/manifest"; }
# kinds KINDS: the parts of those kinds, in file order; notkinds KINDS: all the others.
kinds()    { ord | while read -r k nm; do case " $1 " in *" $k "*) cat "$PT/$nm";; esac; done; }
notkinds() { ord | while read -r k nm; do case " $1 " in *" $k "*) ;; *) cat "$PT/$nm";; esac; done; }
SUMIMG="$(awk '$4 == "y" { s += $5 + $6 + $7 } END { print s }' "$G/tbl")"
I=$((SUMIMG + GAP))
rest="$(notkinds 'none' | wc -c | tr -d ' ')"
fill 00 $((I - rest - 1)) 99
mkdir -p "$OUT/arch/riscv/boot"
IMG="$OUT/arch/riscv/boot/Image"
notkinds 'none' > "$IMG"
# D8 runs on its own copy, taken before any run, so a file an earlier run left behind cannot hide in its "before" listing.
cp -a "$KB" "$G/kb_pristine"

# --- the oracle: expected rows, from the table and the parts -------------------
addpct() { awk -F'|' -v c="$1" -v d="$2" '{ printf "%s|%.1f\n", $0, 100 * $c / d }'; }   # addpct COLUMN DENOMINATOR
awk '$4 == "y" { n[$1]++; t[$1] += $5 + $6; d[$1] += $7; b[$1] += $8; i[$1] += $5 + $6 + $7 }
     END { for (k in n) print k "|" n[k] "|" t[k] "|" d[k] "|" b[k] "|" i[k] }' "$G/tbl" | csort -t'|' -k6,6nr -k1,1 | addpct 6 "$I" > "$G/e_keys"
NCOUNT="$(awk '$4 == "y"' "$G/tbl" | wc -l | tr -d ' ')"
{
  cat "$G/e_keys"
  echo "$ROW_LINK|-|-|-|-|$GAP|$(awk -v g="$GAP" -v i="$I" 'BEGIN { printf "%.1f", 100 * g / i }')"
  awk -v n="$NCOUNT" -v i="$I" '$4 == "y" { t += $5 + $6; d += $7; b += $8 } END { print "total|" n "|" t "|" d "|" b "|" i "|100.0" }' "$G/tbl"
} > "$G/e_sub"
awk '$4 == "y" { t = $5 + $6; print $2 "|" t "|" $7 "|" $8 "|" t + $7 }' "$G/tbl" | csort -t'|' -k5,5nr -k1,1 > "$G/e_objs_all"
head -n "$TOPN" "$G/e_objs_all" | addpct 5 "$I" > "$G/e_objs"
awk '$4 == "y" {
    b = $2; sub(/\.o$/, "", b); gsub(/[^A-Za-z0-9]/, "_", b)
    if ($5 > 0) print b "_t|" $9 "|" $5
    if ($6 > 0) print b "_o|" $10 "|" $6
    if ($7 > 0) print b "_d|" $11 "|" $7 }' "$G/tbl" | csort -t'|' -k3,3nr -k1,1 > "$G/e_syms_all"
head -n "$TOPN" "$G/e_syms_all" | addpct 3 "$I" > "$G/e_syms"
GZI="$(gzs "$IMG")"
strrow() {  # strrow NAME KINDS: the expected Strings row
  kinds "$2" > "$G/cut_$$"
  notkinds "$2" > "$G/rest_$$"
  cnt="$(ord | awk -v ks=" $2 " 'index(ks, " " $1 " ") { c++ } END { print c }')"
  raw="$(size_of "$G/cut_$$")"
  marg=$((GZI - $(gzs "$G/rest_$$")))
  alone="$(gzs "$G/cut_$$")"
  echo "$1|$cnt|$raw|$(awk -v r="$raw" -v i="$I" 'BEGIN { printf "%.1f", 100 * r / i }')|$marg|$(awk -v m="$marg" -v z="$GZI" 'BEGIN { printf "%.1f", 100 * m / z }')" > "$G/row_$$"
  [ "$marg" != "$alone" ] || { echo "fixture: the marginal of $1 equals gz of the cut bytes alone" >&2; exit 2; }
  cat "$G/row_$$"
}
{ strrow "$ROW_PL" l; strrow "$ROW_ALL" 'l p'; } > "$G/e_str"

# The fixture must keep its edges, or a wrong implementation could pass.
fixture_ok() {
  bad_fix() { echo "fixture: $1" >&2; exit 2; }
  [ "$NCOUNT" -ge 32 ] || bad_fix "fewer than 32 counted objects"
  [ "$GAP" -gt 0 ] || bad_fix "the linker row must be positive"
  # A percentage on a rounding tie would make the cells depend on how an implementation orders its arithmetic.
  nearhalf() { awk -F'|' -v c="$1" -v d="$2" '{ x = 1000 * $c / d; f = x - int(x); if (f > 0.49999 && f < 0.50001) b = 1 } END { exit b }'; }
  nearhalf 6 "$I" < "$G/e_keys" && nearhalf 5 "$I" < "$G/e_objs_all" && nearhalf 3 "$I" < "$G/e_syms_all" \
    && nearhalf 3 "$I" < "$G/e_str" && nearhalf 5 "$GZI" < "$G/e_str" && nearhalf 1 "$I" < "$G/gap" || bad_fix "a percentage sits on a rounding tie"
  [ -z "$(awk '$5 % 4' "$G/tbl")" ] || bad_fix "a code size is not a multiple of 4 (the assembler pads the section)"
  [ "$(sed -n "${TOPN}p" "$G/e_objs_all" | cut -d'|' -f5)" != "$(sed -n "$((TOPN + 1))p" "$G/e_objs_all" | cut -d'|' -f5)" ] || bad_fix "objects at ranks $TOPN and $((TOPN + 1)) tie"
  [ "$(sed -n "${TOPN}p" "$G/e_syms_all" | cut -d'|' -f3)" != "$(sed -n "$((TOPN + 1))p" "$G/e_syms_all" | cut -d'|' -f3)" ] || bad_fix "symbols at ranks $TOPN and $((TOPN + 1)) tie"
  [ "$(wc -l < "$G/e_syms_all" | tr -d ' ')" -ge 32 ] || bad_fix "fewer than 32 allowed symbols"
  for ty in $NEED_TYPES; do
    [ -n "$(head -n "$TOPN" "$G/e_syms_all" | awk -F'|' -v t="$ty" '$2 == t')" ] || bad_fix "no $ty symbol in the top $TOPN"
  done
  [ -n "$(head -n "$TOPN" "$G/e_syms_all" | awk -F'|' '$3 == prev { f = 1 } { prev = $3 } END { if (f) print 1 }')" ] || bad_fix "no tied symbol pair in the top $TOPN"
  [ -n "$(head -n "$TOPN" "$G/e_objs_all" | awk -F'|' '$5 == prev { f = 1 } { prev = $5 } END { if (f) print 1 }')" ] || bad_fix "no tied object pair in the top $TOPN"
  [ -n "$(awk -F'|' '$6 == prev { f = 1 } { prev = $6 } END { if (f) print 1 }' "$G/e_keys")" ] || bad_fix "no tied subsystem pair"
  max_img="$(head -n 1 "$G/e_objs_all" | cut -d'|' -f5)"
  max_sym="$(head -n 1 "$G/e_syms_all" | cut -d'|' -f3)"
  [ -n "$(awk -v m="$max_img" '$4 == "y" && $8 > m && $5 + $6 + $7 < 4000' "$G/tbl")" ] || bad_fix "no small object has bss above every object's Image"
  for ty in B b; do
    [ -n "$(awk -v m="$max_sym" -v t="$ty" '$4 == "y" && $12 == t && $8 > m' "$G/tbl")" ] || bad_fix "no $ty symbol above every allowed symbol"
  done
  for k in $(awk '$4 == "y" { print $9, $10, $11 }' "$G/tbl" | tr ' ' '\n' | sort -u); do
    [ "$k" = - ] || case " $ALLOWED " in *" $k "*) ;; *) bad_fix "symbol letter $k is not an allowed type";; esac
  done
  [ -z "$(awk '($5 > 0) != ($9 != "-") || ($6 > 0) != ($10 != "-") || ($7 > 0) != ($11 != "-") || ($8 > 0) != ($12 != "-")' "$G/tbl")" ] || bad_fix "a section's size and its symbol kind disagree"
  big="$(awk '$4 == "y" && $8 > 50000 { print $2 }' "$G/tbl" | head -n 1)"
  [ -n "$(head -n "$TOPN" "$G/e_objs_all" | grep -F "$big|")" ] || bad_fix "the bss-heavy object is not in the top $TOPN"
  [ -n "$(head -n "$TOPN" "$G/e_objs_all" | grep -F 'lib/used.o|')" ] || bad_fix "lib/used.o is not in the top $TOPN"
  [ -n "$(head -n "$TOPN" "$G/e_objs_all" | grep -F 'arch/riscv/lib/memcpy.o|')" ] || bad_fix "arch/riscv/lib/memcpy.o is not in the top $TOPN"
  [ "$(awk '$3 ~ /v/ && $3 ~ /[la]/' "$G/tbl" | wc -l | tr -d ' ')" -ge 2 ] || bad_fix "fewer than 2 lib members are in both vmlinux.a and their lib.a"
  [ -n "$(awk '$3 ~ /[la]/ && $3 !~ /v/ && $4 == "n"' "$G/tbl")" ] || bad_fix "no lib.a-only member for the lib.a filter"
  [ -n "$(awk -v m="$max_img" '$4 == "n" && $5 > m' "$G/tbl")" ] || bad_fix "an unreferenced lib.a member must be large enough to rank first if counted"
}
echo "$GAP" > "$G/gap"
( fixture_ok ) || exit 2

# --- per-case helpers -----------------------------------------------------------
newrepo() {  # a fresh temp repo holding a copy of the script, and an empty cwd
  n=$((n + 1)); T="$G/c$n"; R="$T/r"; K="$R/kernel"; C="$T/cwd"
  mkdir -p "$K" "$R/build/kernel" "$C"
  cp -p "$HERE/breakdown.sh" "$K/" 2>/dev/null
}
bd() {  # bd [VAR=value ...]: one run of the copied script from an empty cwd, no TTY, 120 s limit; sets rc
  rm -rf "$C"; mkdir -p "$C"
  ( cd "$C" && env KERNEL_BUILD="$KB" "$@" timeout "${LIMIT:-120}" "$K/breakdown.sh" ) </dev/null >"$T/o" 2>"$T/e"
  rc=$?
}
DOCF() { echo "$R/build/kernel/breakdown.md"; }

# --- D1 shape ---------------------------------------------------------------------
[ -f "$HERE/breakdown.sh" ] || echo "NOTE kernel/breakdown.sh does not exist yet"
newrepo; bd
DOC="$T/doc.md"; cp "$(DOCF)" "$DOC" 2>/dev/null || : > "$DOC"
t "D1 the document: exit 0, stdout is the file, the interface's headings, headers, separators and row counts"
need "exit 0" exit0
need "stdout equals build/kernel/breakdown.md byte for byte" cmp -s "$T/o" "$(DOCF)"
need "stdout is not empty" test -s "$T/o"
shape_needs "$DOC"
fin
sec "$DOC" "$H_SUB" > "$G/a_sub"
sec "$DOC" "$H_OBJ" > "$G/a_objs"
sec "$DOC" "$H_SYM" > "$G/a_syms"
sec "$DOC" "$H_STR" > "$G/a_str"

# --- D2 subsystems --------------------------------------------------------------------
t "D2 subsystem rows: each key sums its objects, lib members count only when linked, rows sorted by Image then name"
for k in init kernel/time drivers/tty arch/riscv lib; do
  need "the $k row" hasrow "$G/a_sub" "$(grep "^$k|" "$G/e_sub")"
done
need "the key rows are the expected keys, in order, with the expected cells" same "$(head -n -2 "$G/a_sub")" "$(head -n -2 "$G/e_sub")"
need "fs and mm tie on Image and come in name order" same "$(grep -E '^(fs|mm)\|' "$G/a_sub" | cut -d'|' -f1 | paste -sd, -)" "fs,mm"
fin

# --- D3 totals ---------------------------------------------------------------------------
t "D3 the linker and padding row and the total: Image is the file's bytes, every % is against it"
need "the total row" hasrow "$G/a_sub" "$(grep '^total|' "$G/e_sub")"
need "the linker and padding row is the Image minus the objects' Image, positive" hasrow "$G/a_sub" "$(grep "^$ROW_LINK|" "$G/e_sub")"
need "total Image is the size of arch/riscv/boot/Image" same "$(cell "$G/a_sub" "$ROW_TOTAL" 6)" "$(size_of "$IMG")"
need "total Objects is the number of counted objects" same "$(cell "$G/a_sub" "$ROW_TOTAL" 2)" "$NCOUNT"
need "every % is 100 x Image / the Image file, one decimal" same "$(cut -d'|' -f7 "$G/a_sub" | paste -sd, -)" "$(cut -d'|' -f7 "$G/e_sub" | paste -sd, -)"
fin

# --- D4 objects -----------------------------------------------------------------------------
t "D4 objects: the 30 counted objects with the largest Image, ties by name, bss out of the Image, unlinked lib members out"
eqf "the Objects rows are the expected 30, in order, with the expected cells" "$G/a_objs" "$G/e_objs"
need "lib/unused.o is not listed" test -z "$(grep -F 'lib/unused.o|' "$G/a_objs")"
need "arch/riscv/lib/memset.o is not listed" test -z "$(grep -F 'arch/riscv/lib/memset.o|' "$G/a_objs")"
need "arch/riscv/lib/memcpy.o is listed" hasrow "$G/a_objs" "$(grep -F 'arch/riscv/lib/memcpy.o|' "$G/e_objs")"
need "init/bigbuf.o is ranked by its 3000 Image bytes, not its 60000 of bss" hasrow "$G/a_objs" "$(grep -F 'init/bigbuf.o|' "$G/e_objs")"
need "fs/alpha.o comes before mm/zeta.o, which has the same Image" same "$(grep -E '^(fs/alpha|mm/zeta)\.o\|' "$G/a_objs" | cut -d'|' -f1 | paste -sd, -)" "fs/alpha.o,mm/zeta.o"
fin

# --- D5 symbols ---------------------------------------------------------------------------------
t "D5 symbols: the 30 largest of the allowed types, decimal sizes, nm letters, ties by name, no bss"
eqf "the Symbols rows are the expected 30, in order, with the expected cells" "$G/a_syms" "$G/e_syms"
need "no B or b symbol is listed" test -z "$(cut -d'|' -f2 "$G/a_syms" | grep -E '^[Bb]$')"
need "the listed Types are an nm letter each" test -z "$(cut -d'|' -f2 "$G/a_syms" | grep -Ev '^[A-Za-z]$')"
fin

# --- D6 strings ------------------------------------------------------------------------------------
t "D6 strings: level records for the lower bound, plus 8-byte printable records for the upper bound, as Image bytes"
need "the printk with level row" hasrow "$G/a_str" "$(grep "^$ROW_PL|" "$G/e_str")"
need "the all strings row" hasrow "$G/a_str" "$(grep "^$ROW_ALL|" "$G/e_str")"
need "the rows come in the order printk with level, all strings" same "$(cut -d'|' -f1 "$G/a_str" | paste -sd'|' -)" "$ROW_PL|$ROW_ALL"
fin

# --- D7 failure ------------------------------------------------------------------------------------------
t "D7 a missing vmlinux, vmlinux.a or Image: non-zero exit, the path and make kernel on stderr, no stale document"
errnames() { case $1 in vmlinux) sed 's/vmlinux\.a//g' "$T/e" | grep -q vmlinux;; *) grep -qF -- "$1" "$T/e";; esac; }
for f in vmlinux vmlinux.a arch/riscv/boot/Image; do
  newrepo
  printf 'stale\n' > "$(DOCF)"
  mv "$OUT/$f" "$OUT/$f.held"
  bd
  mv "$OUT/$f.held" "$OUT/$f"
  need "$f missing: the exit is non-zero, and not a timeout" failed
  need "$f missing: stderr names $f" errnames "$f"
  need "$f missing: stderr says make kernel" grep -qF 'make kernel' "$T/e"
  need "$f missing: no breakdown.md is left" nofile "$(DOCF)"
done
fin

# --- D8 read only -----------------------------------------------------------------------------------------
treehash() { ( cd "$KB" && find . | csort; find . -type f -exec sha256sum {} + | csort -k2 ); }
t "D8 the script only reads KERNEL_BUILD, leaves the repo's other build outputs alone and writes nothing in the cwd"
newrepo
KB="$G/kb8"; cp -a "$G/kb_pristine" "$KB"
for f in Image config initramfs.cpio build-time.txt; do printf 'planted %s\n' "$f" > "$R/build/kernel/$f"; cp "$R/build/kernel/$f" "$T/planted_$f"; done
treehash > "$T/tree_before"
bd
treehash > "$T/tree_after"
need "the run exits 0" exit0
eqf "the file list and every SHA-256 under KERNEL_BUILD are unchanged" "$T/tree_before" "$T/tree_after"
for f in Image config initramfs.cpio build-time.txt; do
  need "build/kernel/$f is byte-identical" cmp -s "$R/build/kernel/$f" "$T/planted_$f"
done
need "the cwd is still empty" test -z "$(ls -A "$C")"
fin
KB="$G/kb"

# --- D9 determinism ----------------------------------------------------------------------------------------
t "D9 two runs on the same tree give byte-identical documents"
newrepo; bd; cp "$(DOCF)" "$T/first.md" 2>/dev/null || : > "$T/first.md"
bd
need "both runs exit 0" exit0
need "the first document is not empty" test -s "$T/first.md"
need "the second document equals the first" cmp -s "$T/first.md" "$(DOCF)"
fin

# --- DR1 the real tree --------------------------------------------------------------------------------------
if [ "${KERNEL_REAL_BUILD-}" = 1 ]; then
  KB="${KERNEL_BUILD:-/kbuild}"
  newrepo
  before="$(sha256sum /work/build/kernel/Image 2>&1)"
  LIMIT=900 bd
  after="$(sha256sum /work/build/kernel/Image 2>&1)"
  RD="$T/real.md"; cp "$(DOCF)" "$RD" 2>/dev/null || : > "$RD"
  t "DR1 real tree: the document's shape, existing object paths, the Image size, usr holds the initramfs, the printk row is there"
  need "exit 0" exit0
  shape_needs "$RD"
  sec "$RD" "$H_OBJ" | cut -d'|' -f1 > "$T/real_objs"
  need "Objects lists $TOPN paths" same "$(wc -l < "$T/real_objs" | tr -d ' ')" "$TOPN"
  need "every Objects path is a file under out/" test -z "$(while read -r p; do [ -f "$KB/out/$p" ] || echo "$p"; done < "$T/real_objs")"
  sec "$RD" "$H_SUB" > "$T/real_sub"
  sec "$RD" "$H_STR" > "$T/real_str"
  need "total Image is the byte size of out/arch/riscv/boot/Image" same "$(cell "$T/real_sub" "$ROW_TOTAL" 6)" "$(size_of "$KB/out/arch/riscv/boot/Image")"
  need "the usr row's Image is at least the size of build/kernel/initramfs.cpio" test "$(cell "$T/real_sub" usr 6)" -ge "$(size_of /work/build/kernel/initramfs.cpio)"
  need "the printk with level row is present with an integer count of 0 or more" isint "$(cell "$T/real_str" "$ROW_PL" 2)"
  need "/work/build/kernel/Image is byte-identical before and after" same "$after" "$before"
  fin
else
  echo "SKIP DR1 (real tree; set KERNEL_REAL_BUILD=1, run make kernel first and mount -v lhtml-kernel:/kbuild)"
fi

rm -rf "$G"
echo "$total tests"
[ "$fails" -eq 0 ] && echo "all ok" || { echo "$fails failed"; exit 1; }
