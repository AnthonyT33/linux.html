#!/bin/sh
# sysnr.sh [HEADER [SYS_H]]: check every "#define __NR_<name> <n>" in sys.h
# against the header our RV32 kernel build generates. That header, not
# asm-generic/unistd.h, is the truth: asm-generic still defines __NR_wait4 260,
# but only for ABIs that build it, and RV32 does not.
# Name and number are compared as whole fields, so __NR_read never matches
# __NR_readahead and 6 never matches 63.
hdr=${1:-${KERNEL_BUILD:-/kbuild}/out/arch/riscv/include/generated/uapi/asm/unistd_32.h}
sys=${2:-$(dirname "$0")/sys.h}
[ -f "$hdr" ] || { echo "sysnr.sh: no $hdr; run make kernel first" >&2; exit 1; }
# FILENAME, not NR == FNR: an empty header would make NR == FNR true for sys.h.
awk 'FILENAME == ARGV[1] { if ($1 == "#define") nr[$2] = $3; next }
  $1 == "#define" && $2 ~ /^__NR_/ { n++; if (!($2 in nr) || nr[$2] != $3) { print "sysnr.sh: " $2 " " $3 " is not in the kernel header" > "/dev/stderr"; bad = 1 } }
  END { if (!n) { print "sysnr.sh: no __NR_ line in " ARGV[2] > "/dev/stderr"; bad = 1 } exit bad }' "$hdr" "$sys"
