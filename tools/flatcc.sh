#!/bin/sh
# flatcc.sh: compile and link freestanding C into a bFLT flat binary that runs
# on a no-MMU RISC-V Linux kernel. Usage: tools/flatcc.sh [cc flags] -o out src.c...
#
# Why each flag (details and evidence: docs/notes/m1.md, "elf2flt recipe"):
#   -fPIC       Code reaches globals through a table (the GOT) and calls with
#               PC-relative instructions, so it works wherever the kernel loads
#               it. Buildroot builds every no-MMU RISC-V package this way.
#   -mno-relax  Stops the linker "relaxing" PC-relative address loads into
#               absolute ones, which would hard-code a load address of 0.
#   -Wl,-u,_GLOBAL_OFFSET_TABLE_
#               elf2flt picks its mode by looking for a GOT in the link. Only the
#               GOT mode leaves code alone (good: code needs no patching) and
#               patches data pointers. Without a GOT it tries to patch code
#               and fails with "reloc type ... unsupported". A program that
#               touches no global would otherwise end up in the wrong mode.
#   -Wl,-elf2flt=-r   Same elf2flt option Buildroot passes: load into RAM.
#   -ffreestanding -nostdlib -static   No libc: we bring our own _start.
#
# Add -O2/-Os etc. yourself. The flthdr check at the end fails loudly if
# elf2flt ever stops producing a GOT-PIC binary.
set -eu

CC="${FLATCC_CC:-riscv32-buildroot-linux-uclibc-gcc}"
FLTHDR="${FLATCC_FLTHDR:-riscv32-buildroot-linux-uclibc-flthdr}"

out=
prev=
for arg in "$@"; do
  [ "$prev" = "-o" ] && out="$arg"
  prev="$arg"
done
[ -n "$out" ] || { echo "flatcc.sh: need -o <output>" >&2; exit 2; }

"$CC" -ffreestanding -fPIC -mno-relax -nostdlib -static \
  -Wl,-u,_GLOBAL_OFFSET_TABLE_ -Wl,-elf2flt=-r "$@"

"$FLTHDR" -p "$out" | grep -q 'Has-PIC-GOT' || {
  echo "flatcc.sh: $out is not a GOT-PIC flat binary" >&2
  exit 1
}
