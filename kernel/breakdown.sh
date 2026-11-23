#!/bin/sh
# Where the kernel's bytes go. Reads the tree `make kernel` built and writes
# build/kernel/breakdown.md, then prints it. Runs in the container:
#
#   make kernel-size
#
# Read only: nothing is written under $KERNEL_BUILD (default /kbuild) or the cwd.
#
# Method and its error:
# - Objects are every member of out/vmlinux.a (built-in objects are linked
#   whole), plus each member of a lib.a under out/ that defines a global name
#   vmlinux also defines. On 6.18 kbuild puts every lib.a into vmlinux.a
#   (KBUILD_VMLINUX_OBJS), so its members are linked whole and then gc'd like
#   the rest, and the lib.a pass adds nothing new here. It is kept for trees
#   that link lib.a as a library, where a member is linked only when
#   referenced (one whose names are all defined elsewhere too would be missed).
# - Their sizes are Berkeley `size` before linking: text is code and read-only
#   data, data is other contents, bss has no contents. Image = text + data,
#   because bss is not in the Image.
# - `linker and padding` = Image file bytes - the objects' Image bytes. It holds
#   alignment gaps, linker-made data, objects linked outside vmlinux.a
#   (init/version-timestamp.o), minus discarded input, so the column adds up to
#   the Image exactly. With LD_DEAD_CODE_DATA_ELIMINATION the linker discards
#   every unused section, and RISC-V linker relaxation shrinks code as it links
#   (auipc+jalr to jal), so the row goes negative and the object figures are
#   upper bounds; the Symbols and Strings tables are read after linking.
# - A subsystem is the object's directory, cut to its first two components.
# - Symbols are `nm --size-sort` of vmlinux, of the types that take Image bytes.
# - Strings are read from the Image itself, split at NULs. `printk with level`
#   (a lower bound) is each record that starts with KERN_SOH and a level 0-7 or
#   c, then only TAB, LF or 0x20-0x7e; it misses dev_* formats, level-less
#   printk, panic texts and tail-merged strings. `all strings` (an upper bound)
#   adds every printable record of 8 bytes or more, printk or not. Raw counts
#   each record's NUL; the gzip marginal is gz(Image) - gz(Image without them),
#   both `gzip -9n`.
set -eu
export LC_ALL=C

HERE="$(cd "$(dirname "$0")" && pwd)"
O="${KERNEL_BUILD:-/kbuild}/out"
DOC="$HERE/../build/kernel/breakdown.md"
P=riscv32-buildroot-linux-uclibc-
N=30

# A failed run must not leave an earlier run's document behind.
rm -f "$DOC"
for f in vmlinux vmlinux.a arch/riscv/boot/Image; do
  [ -f "$O/$f" ] || { echo "breakdown.sh: $O/$f not found; run make kernel first" >&2; exit 1; }
done
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT
cd "$O"
IMG=arch/riscv/boot/Image
I=$(wc -c < $IMG)

tbl() { awk -F'|' '{ o = "|"; for (i = 1; i <= NF; i++) o = o " " $i " |"; print o }'; }
pct() { awk -F'|' -v c="$1" -v d="$2" '{ printf "%s|%.1f\n", $0, 100 * $c / d }'; }
# Ties go in name order: sort -rn alone would reverse them.
top() { sort -t'|' -k"$1,$1"nr -k1,1; }

# The counted objects and their Berkeley sizes: path|text|data|bss|image.
"${P}nm" -g --defined-only vmlinux > "$W/g"
find . -name lib.a | sort | while read -r a; do "${P}ar" t "${a#./}"; done \
  | xargs -r "${P}nm" -A -g --defined-only \
  | awk 'NR == FNR { g[$NF]; next } $NF in g { sub(/:.*/, ""); print }' "$W/g" - > "$W/libs"
# sort -u: a lib.a member is also a vmlinux.a member (on 6.18, all 43 the filter finds), and one file links once.
{ "${P}ar" t vmlinux.a; cat "$W/libs"; } | sort -u | xargs "${P}size" -B \
  | awk '$6 != "filename" { print $6 "|" $1 "|" $2 "|" $3 "|" $1 + $2 }' | top 5 > "$W/objs"

{
  echo '# Kernel size breakdown'
  echo
  echo '## Subsystems'
  echo
  echo '| Subsystem | Objects | Text | Data | Bss | Image | % |'
  echo '| --- | ---: | ---: | ---: | ---: | ---: | ---: |'
  {
    awk -F'|' '{ n = split($1, p, "/"); k = n < 2 ? "." : n < 3 ? p[1] : p[1] "/" p[2]
                 c[k]++; t[k] += $2; d[k] += $3; b[k] += $4; i[k] += $5 }
               END { for (k in c) print k "|" c[k] "|" t[k] "|" d[k] "|" b[k] "|" i[k] }' "$W/objs" | top 6
    awk -F'|' -v I="$I" '{ c++; t += $2; d += $3; b += $4; i += $5 }
                         END { print "linker and padding|-|-|-|-|" (I - i); print "total|" c "|" t "|" d "|" b "|" I }' "$W/objs"
  } | pct 6 "$I" | tbl
  echo
  echo "## Objects (top $N)"
  echo
  echo '| Object | Text | Data | Bss | Image | % |'
  echo '| --- | ---: | ---: | ---: | ---: | ---: |'
  head -n $N "$W/objs" | pct 5 "$I" | tbl
  echo
  echo "## Symbols (top $N)"
  echo
  echo '| Symbol | Type | Size | % |'
  echo '| --- | --- | ---: | ---: |'
  # bss (B b) and common (C) symbols take no Image bytes, so only these types count.
  "${P}nm" --radix=d --size-sort vmlinux | awk '$2 ~ /^[TtDdRrGgWV]$/ { print $3 "|" $2 "|" $1 + 0 }' \
    | top 3 | head -n $N | pct 3 "$I" | tbl
  echo
  echo '## Strings'
  echo
  echo '| Strings | Count | Raw | % | Gzip marginal | % of gzip |'
  echo '| --- | ---: | ---: | ---: | ---: | ---: |'
  # A record is a run that ends at a NUL, so a run after the last NUL is not one.
  # The two rest files are the Image with the level records, or with every counted
  # record, cut out with their NULs.
  set -- $(awk -v RS='\000' -v ORS='\000' -v nul="$(tr -cd '\000' < $IMG | wc -c)" -v l="$W/rl" -v a="$W/ra" '
    NR > nul { printf "%s", $0 > l; printf "%s", $0 > a; next }
    /^\001[0-7c][\t\n -~]*$/ { lc++; lr += length($0) + 1; next }
    { print > l }
    length($0) >= 8 && /^[\t\n -~]+$/ { pc++; pr += length($0) + 1; next }
    { print > a }
    END { printf "%d %d %d %d\n", lc, lr, lc + pc, lr + pr }' $IMG)
  z=$(gzip -9n < $IMG | wc -c)
  echo "printk with level|$1|$2|$(( z - $(gzip -9n < "$W/rl" | wc -c) ))
all strings|$3|$4|$(( z - $(gzip -9n < "$W/ra" | wc -c) ))" | pct 3 "$I" | pct 4 "$z" \
    | awk -F'|' '{ print $1 "|" $2 "|" $3 "|" $5 "|" $4 "|" $6 }' | tbl
} > "$W/doc"

mkdir -p "${DOC%/*}"
cp "$W/doc" "$DOC"
cat "$DOC"
