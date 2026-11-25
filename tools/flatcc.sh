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
#   -march=rv32ima  No C (compressed) extension: our emulator has none until
#               Milestone 7, and the toolchain's default would emit it.
#   -mabi=ilp32 The toolchain default already; spelled out so the ABI is in
#               one visible place next to -march.
#   -Wl,-u,_GLOBAL_OFFSET_TABLE_
#               elf2flt picks its mode by looking for a GOT in the link. Only the
#               GOT mode leaves code alone (good: code needs no patching) and
#               patches data pointers. Without a GOT it tries to patch code
#               and fails with "reloc type ... unsupported". A program that
#               touches no global would otherwise end up in the wrong mode.
#   -Wl,-elf2flt=-r -s 8192
#               -r: same option Buildroot passes, load into RAM. -s: an 8 KiB
#               stack in the header instead of elf2flt's 4 KiB. With no MMU an
#               overflow runs silently into bss, and the field costs no file bytes.
#   -ffreestanding -nostdlib -static   No libc: we bring our own _start.
#   -fno-asynchronous-unwind-tables -fno-unwind-tables
#               gcc emits an .eh_frame by default, which a freestanding program
#               never reads and elf2flt keeps in the data segment. The kernel
#               passes the same pair. Measured: linux.html 109 B smaller.
#
# SOURCE_DATE_EPOCH=0 makes elf2flt write a build date of 0, so two builds of
# the same source are byte-identical (it would otherwise stamp the current time).
# elf2flt also leaves the alignment gap before the data unwritten, so it is
# zeroed below for the same reason.
#
# Add -O2/-Os etc. yourself; they come after ours, so they win. The flthdr check
# at the end fails loudly if elf2flt ever stops producing a GOT-PIC binary.
#
# FLATCC_ELF=1 builds a plain static ELF instead (for qemu-riscv32 tests) with
# the same compile flags, so the code tested there is the code that gets
# flattened. It drops only the elf2flt parts and the checks on the .flt.
set -eu

CC="${FLATCC_CC:-riscv32-buildroot-linux-uclibc-gcc}"
FLTHDR="${FLATCC_FLTHDR:-riscv32-buildroot-linux-uclibc-flthdr}"
B="-ffreestanding -fPIC -mno-relax -nostdlib -static -march=rv32ima -mabi=ilp32
 -fno-asynchronous-unwind-tables -fno-unwind-tables"
[ "${FLATCC_ELF:-}" = 1 ] && exec "$CC" $B "$@"

out=
prev=
for arg in "$@"; do
  [ "$prev" = "-o" ] && out="$arg"
  prev="$arg"
done
[ -n "$out" ] || { echo "flatcc.sh: need -o <output>" >&2; exit 2; }

export SOURCE_DATE_EPOCH=0
"$CC" $B -Wl,-u,_GLOBAL_OFFSET_TABLE_ '-Wl,-elf2flt=-r -s 8192' "$@"

# Each refusal deletes $out: make would otherwise see a fresh file and treat
# the next run as up to date, so a refused binary would build "successfully".
"$FLTHDR" -p "$out" | grep -q 'Has-PIC-GOT' || {
  echo "flatcc.sh: $out is not a GOT-PIC flat binary" >&2
  rm -f "$out"
  exit 1
}

# The GOT guard: replay the kernel's GOT walk (fs/binfmt_flat.c) so a binary it
# would refuse fails here, not at boot. With Has-PIC-GOT the loader treats the
# start of the data segment as the GOT: skip_got_header skips 16 bytes if the
# first two words are -1, 8 if only the first is, then calc_reloc relocates
# each non-zero word up to a -1 terminator and refuses one past the program's
# end. A program with an empty GOT has no terminator there, so its string
# bytes get "relocated" ("reloc outside program"; see userland/README.md).
# That end is bss_end - 64, not bss_end: load_flat_file drops the 64-byte flat
# header from text_len before calc_reloc compares an entry with the length.
# Header words are big-endian: data_start at byte 12, data_end 16, bss_end 20.
set -- $(od -An -v -tu4 --endian=big -j12 -N12 "$out")

# Zero the gap: elf2flt aligns the data to 0x20 but never writes the bytes
# between the end of the code and data_start, so they hold whatever its heap
# held and two builds differed (even the shipped sh.flt, by 2 B). The code
# starts at address 0 and a .flt offset is the address plus the 64-byte header.
# Measured: linux.html 35 B smaller again. A stub compiler writes no .gdb.
if [ -f "$out.gdb" ]; then
  te=$((0x40 + 0x$(riscv32-buildroot-linux-uclibc-readelf -SW "$out.gdb" |
    awk '{ for (i = 1; i < NF; i++) if ($i == ".text") print $(i + 4) }')))
  [ "$1" -le "$te" ] ||
    dd if=/dev/zero of="$out" bs=1 seek="$te" count=$(($1 - te)) conv=notrunc status=none
fi

od -An -v -tu4 --endian=little -j"$1" -N$(($2 - $1)) "$out" | awk -v end="$(($3 - 64))" '
  { for (i = 1; i <= NF; i++) w[n++] = $i }
  END {
    # p must start numeric: an unset p subscripts w[""], not w[0], skipping word 0.
    t = 4294967295; p = 0
    if (w[0] == t) p = w[1] == t ? 4 : 2
    for (; p < n; p++) { if (w[p] == t) exit 0; if (w[p] > end) exit 1 }
    exit 1
  }' || {
  echo "flatcc.sh: $out: GOT walk fails (no -1 terminator, or an entry outside the program); the kernel would refuse it" >&2
  rm -f "$out"
  exit 1
}
