#!/bin/sh
# Generates tests/disasm-golden.txt, the golden table for tests/disasm.test.mjs (issue #30).
# Run it by hand inside the toolchain image, from the repo root, and commit the output:
#
#   docker run --rm -v "$PWD":/work -w /work -e LHTML_IN_CONTAINER=1 linuxhtml-tools sh tests/disasm-golden.sh
#
# The tests read only the committed table, so they need no objdump. The table is objdump's own
# output and is never edited by hand: if objdump prints a form the spec does not expect, take that
# word out of tests/disasm-sample.s instead.
#
# What it does:
#   1. assembles tests/disasm-sample.s for rv32ima + Zicsr + Zifencei with relaxation off, so
#      objdump's ISA comes from the object's arch attribute and no other extension (pause, Zicbop,
#      Zihintntl, Zb*) can claim a word, and every instruction is one 4-byte word;
#   2. links .text at 0x80000000 and strips all symbols, so branch and jump targets print as
#      0xADDRESS with no <symbol> after them;
#   3. disassembles with `objdump -d -M no-aliases` (canonical forms: addi a0,zero,5, not li a0,5);
#   4. turns objdump's tab after the mnemonic into one space and drops the trailing "# 0x..."
#      address comment (it depends on earlier instructions, which a stateless disasm cannot see);
#   5. writes one row per instruction, "PPPPPPPP WWWWWWWW text" (pc and word as 8-digit lowercase
#      hex), after two comment lines naming the objdump version and this command.
# It exits non-zero if any line has a <symbol>, a 2-byte instruction, a directive mnemonic such as
# .insn or .word, or an address that is not 0x80000000 + 4 * row.
set -eu
cd "$(dirname "$0")/.."

P=riscv32-buildroot-linux-uclibc-
BASE=2147483648
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT

${P}as -march=rv32ima_zicsr_zifencei -mabi=ilp32 -mno-relax -o "$T/sample.o" tests/disasm-sample.s
${P}ld -m elf32lriscv -Ttext=0x80000000 --no-relax -nostdlib -s -e 0x80000000 -o "$T/sample.elf" "$T/sample.o"
${P}objdump -d -M no-aliases "$T/sample.elf" > "$T/dump.txt"

# "ADDR: RAW   <tab>mnemonic<tab>operands # comment"  becomes  "ADDR RAW mnemonic operands"
sed -n 's/^\([0-9a-f]*\):\t\([0-9a-f]*\) *\t\(.*\)$/\1 \2 \3/p' "$T/dump.txt" \
  | sed 's/\t/ /; s/ #.*$//; s/ *$//' > "$T/rows.txt"

{
  echo "# $(${P}objdump --version | head -1)"
  echo "# ${P}objdump -d -M no-aliases, from tests/disasm-sample.s via tests/disasm-golden.sh"
  n=0
  while read -r addr word text; do
    want=$(printf '%08x' $((BASE + 4 * n)))
    pc=$(printf '%08x' $((0x$addr)))
    [ "$pc" = "$want" ] || { echo "row $n: address $addr, want $want" >&2; exit 1; }
    [ ${#word} -eq 8 ] || { echo "row $n: $word is not a 4-byte instruction" >&2; exit 1; }
    case "$text" in
      \.*|*\<*|'') echo "row $n: unexpected text '$text'" >&2; exit 1 ;;
    esac
    echo "$pc $word $text"
    n=$((n + 1))
  done < "$T/rows.txt"
  [ "$n" -gt 0 ] || { echo "no instructions found" >&2; exit 1; }
} > "$T/golden.txt"

cp "$T/golden.txt" tests/disasm-golden.txt
echo "wrote tests/disasm-golden.txt: $(grep -vc '^#' tests/disasm-golden.txt) rows"
