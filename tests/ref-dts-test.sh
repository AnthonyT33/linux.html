#!/bin/sh
# Tests for the reference device tree notes (issue #11): tools/ref-dts.sh pulls
# the DTB out of mini-rv32ima's default64mbdtc.h and decompiles it with dtc.
# The saved docs/notes/ref-machine.dts must match what the script produces, and
# the addresses in the memory map must also appear in the emulator's own source.
#
#   docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh tests/ref-dts-test.sh
set -u
cd "$(dirname "$0")/.."
fails=0
ok()  { echo "PASS $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

tools/ref-dts.sh > /tmp/ref-dts.out 2>&1 && ok "ref-dts.sh runs" || { bad "ref-dts.sh runs"; cat /tmp/ref-dts.out; }
DTB=build/dts/ref.dtb
check "DTB starts with the magic d00dfeed" '[ "$(od -An -tx1 -N4 $DTB | tr -d " \n")" = d00dfeed ]'
# totalsize (big-endian, bytes 4..7) equals the file length: nothing cut off or extra.
check "DTB header totalsize equals file size" '[ "$(od -An -tu1 -j4 -N4 $DTB | awk "{print (\$1*16777216)+(\$2*65536)+(\$3*256)+\$4}")" -eq "$(wc -c < $DTB)" ]'

DTS=docs/notes/ref-machine.dts
check "saved DTS exists" '[ -s $DTS ]'
check "saved DTS matches a fresh decompile" 'dtc -I dtb -O dts $DTB 2>/dev/null | cmp -s - $DTS'
for pat in 'memory@80000000' 'riscv,isa = "rv32ima"' 'mmu-type = "riscv,none"' 'clint@11000000' 'ns16550a\|ns16850' 'uart@10000000' 'syscon@11100000' 'syscon-poweroff' 'syscon-reboot' 'timebase-frequency'; do
  check "DTS has $pat" 'grep -q "$pat" $DTS'
done

# Cross-check with the emulator's source: every device address and syscon code.
SRC=build/ref/mini-rv32ima.c
for a in 0x10000000 0x11004000 0x1100bff8 0x11100000 0x5555 0x7777; do
  check "emulator source mentions $a" 'grep -qi "$a" $SRC'
done
check "emulator loads the image at 0x80000000" 'grep -q "MINIRV32_RAM_IMAGE_OFFSET" build/ref/mini-rv32ima.h && grep -q "0x80000000" build/ref/mini-rv32ima.h'
check "a0 is the hart id 0, a1 the DTB address" 'grep -q "regs\[10\] = 0x00" $SRC && grep -q "regs\[11\] = dtb_ptr" $SRC'

[ "$fails" -eq 0 ] && echo "all ok" || { echo "$fails failed"; exit 1; }
