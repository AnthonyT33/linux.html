# 0029 RV32IMA disassembler (#30)

## Summary
This slice adds `emulator/disasm.js`, which exports one pure function, `disasm(word, pc = 0)`. It returns one line of standard assembler text for a 32-bit instruction word: canonical mnemonics (objdump's `-M no-aliases` form), ABI register names, the names of the 13 CSRs the emulator implements, and branch and jump targets as absolute addresses (`pc + offset`, mod 2^32), the way objdump prints them. It covers RV32I, M, A and Zicsr, plus ECALL, EBREAK, MRET, WFI, FENCE and FENCE.I. Every word the emulator rejects as an illegal encoding prints as `.word 0x<hex>`, and so do compressed (C) words and unknown opcodes. It keeps no state, uses no symbols and has no other exports. No emulator module imports it, so the hot loop never calls it. It is the first code charged to the 16 KiB inspector budget.

Correctness is checked three ways:
- a golden table generated once with the container's `objdump` and committed;
- hand rows for every reserved encoding and every deliberate difference from objdump;
- an agreement sweep against the emulator's own illegal-instruction trap.

Expected size is about 1,050 B mangled, about 6.4% of the inspector budget. Tests come first.

## Assumptions & Open Questions
The defaults below are recommendations. The owner may object to any of them.
1. **Issue text [ASSUMPTION].** The requirements of issue #30 are taken as the dispatch summarises them: one pure function, standard text, ABI and CSR names, RV32IMA plus Zicsr and the system words, `.word` for unknown words, a separate module, no symbols, no C, and a check against `objdump -d` on a sample binary. The issue body was not read by the architect; the orchestrator has read it and it matches (golden cases per format checked against `objdump -d`, unknown words print as `.word 0x...`, symbols out of scope).
2. **Canonical forms, no aliases [recommended default].** The output is `objdump -d -M no-aliases`: `addi a0,zero,5`, not `li a0,5`, and `jalr zero,0(ra)`, not `ret`. The reasons:
   - Size: objdump's default prints about 30 aliases (`li`, `mv`, `nop`, `ret`, `j`, `jr`, `beqz`, `bnez`, `blez`, `bgez`, `bltz`, `bgtz`, `csrr`, `csrw`, `csrs`, `csrc`, `csrwi`, `not`, `neg`, `seqz`, `snez`, `sltz`, `sgtz`, `fence` with no operands, and so on). Each needs a match rule, roughly 250 to 400 B in total.
   - Teaching: the inspector then shows the instruction the CPU actually runs.
   - Checking: `-M no-aliases` is a standard objdump mode, so the golden table is still objdump's own output.
   Alias output is a candidate for later (`docs/notes/size-candidates.md`).
3. **Text format (objdump's, with one change).**
   - Lowercase, one space between mnemonic and operands (objdump prints a tab), no spaces after commas.
   - I and S immediates, JALR offsets and CSR uimm values are signed or plain decimal (`-16`, `8`).
   - Shift amounts, U immediates (the 20-bit field), branch and jump targets, unknown CSR numbers and `.word` values are `0x` followed by lowercase hex with no leading zeros. One formatter serves them all.
   - Control-flow targets are absolute. objdump prints `beq a0,a1,0x80000010` when there are no symbols. Our targets wrap mod 2^32, as the emulator's do.
4. **`pc` defaults to 0 [dispatch].** With no `pc`, a target is the offset mod 2^32 (for example `0xfffffffc`). `pc` affects only branch and JAL targets; AUIPC prints its raw field, as objdump does. Cut candidate: make `pc` required (about 4 B).
5. **Legality matches the emulator's encoding rules [recommended default].** `.word` means "this word traps as an illegal instruction in M-mode, whatever the CPU state". So these print as `.word`: an unregistered opcode, a reserved funct3, funct7 or funct5, LR with rs2 != 0, SYSTEM funct3 4, and any SYSTEM funct3-0 word other than the exact ECALL, EBREAK, MRET and WFI words. Zicsr words always decode, whatever the CSR number, because whether a CSR exists and the current privilege are runtime matters. This is cut-first item 2 (Size impact).
6. **CSR names: the 13 implemented ones only [recommended default].** These are mstatus, misa, mie, mtvec, mscratch, mepc, mcause, mtval, mip, mvendorid, marchid, mimpid and mhartid, which is the same set as the inspector's CSR view. Any other number prints as hex (`0x180`). objdump knows hundreds of names, so `satp` and `cycle` are deliberate differences (AC-D8). Candidate: add pmpcfg0 and pmpaddr0, which Linux's M-mode `head.S` touches, for about 25 B.
7. **FENCE fields follow the emulator [recommended default].**
   - funct3 0 always prints as `fence <pred>,<succ>`, using the letters `iorw`, or `0` when no bits are set. funct3 1 always prints `fence.i`.
   - fm, rd, rs1 and FENCE.I's immediate are ignored, as the emulator ignores them.
   - So `fence.tso` (0x8330000f) prints `fence rw,rw` and PAUSE (0x0100000f) prints `fence w,0`. objdump differs on these (AC-D7).
8. **No `# 0x...` comments.** objdump appends an address comment after `addi` and loads when an earlier `lui` or `auipc` set the base register, or when the base is zero, gp or tp. That needs state across calls. `disasm` is stateless, so the generator strips these comments.
9. **Placement.** The file is `emulator/disasm.js`, as the dispatch says. `docs/design.md` puts inspector UI code in `web/`. The decoder fits in `emulator/` because the Node runner's trace hook (M3) can use it as well. It is charged to the inspector budget, and since no core module imports it, `make INSPECTOR=0` (later) just leaves it out.
10. **Golden table: generated once, committed [recommended default].**
    - The container's Buildroot toolchain provides `riscv32-buildroot-linux-uclibc-objdump`, binutils 2.44, on PATH from `/opt/riscv32-nommu/bin` (Dockerfile; version per proc-20261121-elf2flt-riscv-relocs).
    - Tests read only the committed table, so they run on the host and need no objdump at run time.
    - The exact text forms in this spec (the JALR operand order, for instance) are expected objdump 2.44 behaviour [ASSUMPTION]. For every golden row, the generated table is the authority.
    - If objdump prints a sample word in a form this spec does not expect (an alias, a symbol, `.insn`, or an extension mnemonic), the test-writer removes the word from the sample and reports it. It must not hand-edit the table.

## Data Model Delta
There is no pin registry and there are no baselined units.

| File | Change | Owner |
| --- | --- | --- |
| `emulator/disasm.js` (new) | `disasm(word, pc = 0)`, the only export. The header explains formats, legality and the objdump relation | implementer |
| `emulator/README.md` | one line for `disasm.js` | implementer |
| `tests/disasm.test.mjs` (new) | AC-D1 to D10 | test-writer |
| `tests/disasm-sample.s` (new) | golden sample source, covering AC-D1's list | test-writer |
| `tests/disasm-golden.sh` (new) | generator, run by hand in the container like `makefile-test.sh` | test-writer |
| `tests/disasm-golden.txt` (new, generated, committed) | golden rows | test-writer (generated) |
| `tests/README.md` | list the new files and the regeneration command | test-writer |
| `.gitattributes` | `*.s text eol=lf` and `tests/disasm-golden.txt text eol=lf` | test-writer |
| `docs/size-tricks.md` | entries from `## Size tricks`, with measured bytes | orchestrator |

`cpu.js`, `rv32i.js`, `memory.js`, the devices, the `Makefile` and the `Dockerfile` do not change.

**Function contract.**
- `word` is a Number whose ToUint32 is the instruction, so uint32 (what `bus.go` returns) and int32 inputs give the same text.
- `pc` is a uint32 Number.
- The function returns a string and never throws, for any 32-bit `word`.
- It allocates nothing that outlives the call and keeps no module-level state that changes.

**Operand forms** (canonical; `rd`, `rs1` and `rs2` are ABI names, with x8 as `s0`):

| Group | Form | Example |
| --- | --- | --- |
| OP, M | `op rd,rs1,rs2` | `mulhsu a0,a1,a2` |
| OP-IMM | `op rd,rs1,imm` (decimal) | `addi sp,sp,-16` |
| shift immediates | `op rd,rs1,0xSHAMT` | `srai a0,a0,0x1f` |
| LOAD | `op rd,imm(rs1)` | `lw a0,-4(s0)` |
| STORE | `op rs2,imm(rs1)` | `sw ra,12(sp)` |
| BRANCH | `op rs1,rs2,0xTARGET` | `bne a0,zero,0x80000008` |
| LUI, AUIPC | `op rd,0xIMM20` | `lui a0,0xfffff` |
| JAL | `jal rd,0xTARGET` | `jal zero,0x80000100` |
| JALR | `jalr rd,imm(rs1)` | `jalr zero,0(ra)` |
| Zicsr, register | `op rd,CSR,rs1` | `csrrs a0,mstatus,zero` |
| Zicsr, immediate | `op rd,CSR,uimm` (decimal) | `csrrwi zero,mtvec,8` |
| AMO, SC | `op[.aq/.rl/.aqrl] rd,rs2,(rs1)` | `amoswap.w.aqrl a0,a2,(a1)` |
| LR | `lr.w[...] rd,(rs1)` | `lr.w.aq a0,(a1)` |
| FENCE | `fence PRED,SUCC` | `fence rw,w` |
| bare | `fence.i`, `ecall`, `ebreak`, `mret`, `wfi` (no trailing space) | |
| unknown | `.word 0xHEX` | `.word 0x4501` |

The 68 mnemonics:
- RV32I (37): lui auipc jal jalr beq bne blt bge bltu bgeu lb lh lw lbu lhu sb sh sw addi slti sltiu xori ori andi slli srli srai add sub sll slt sltu xor srl sra or and.
- System (6): fence fence.i ecall ebreak mret wfi.
- M (8): mul mulh mulhsu mulhu div divu rem remu.
- A (11): lr.w sc.w amoswap.w amoadd.w amoxor.w amoand.w amoor.w amomin.w amomax.w amominu.w amomaxu.w.
- Zicsr (6): csrrw csrrs csrrc csrrwi csrrsi csrrci.

**Legal set** (everything else is `.word`):
- opcodes 0x03, 0x0f, 0x13, 0x17, 0x23, 0x2f, 0x33, 0x37, 0x63, 0x67, 0x6f and 0x73;
- LOAD funct3 0, 1, 2, 4 and 5; STORE funct3 0 to 2; BRANCH funct3 other than 2 and 3; JALR funct3 0;
- OP funct7 0 or 1 with any funct3, and 0x20 with funct3 0 or 5;
- OP-IMM: funct3 1 needs funct7 0, funct3 5 needs 0 or 0x20, and the other funct3 values take any immediate;
- MISC-MEM funct3 0 and 1;
- AMO funct3 2 with funct5 0 to 3 or a multiple of 4, and LR with rs2 0;
- SYSTEM funct3 1 to 3 and 5 to 7 (any CSR), and exactly 0x00000073, 0x00100073, 0x30200073 and 0x10500073.

This is the emulator's rule set from the `rv32i.js` header. The immediate bit layouts (I, S, B, J, U) are the ones decoded there.

**Golden generator** (`tests/disasm-golden.sh`). The test-writer runs it inside the container. If it cannot, the orchestrator runs it. The output is committed. It must keep these properties; the exact commands are the test-writer's and go in the script header:
- Input is `tests/disasm-sample.s`, written with canonical mnemonics.
- It is assembled with `-march=rv32ima_zicsr_zifencei -mabi=ilp32`, so objdump's ISA comes from the object's arch attribute and no other extension (pause, Zicbop, Zihintntl, Zb*) can claim a word. Relaxation is off.
- It is linked with `.text` at 0x80000000 and all symbols stripped, so targets print as `0x...` with no `<sym>`.
- It is disassembled with `objdump -d -M no-aliases`.
- Post-processing: objdump's tab after the mnemonic becomes one space, and any ` # ...` comment is dropped. The script exits non-zero if a line has a `<`, a 2-byte instruction, a directive mnemonic (`.insn`, `.word`, ...) or an address that is not base + 4i.
- Output (`tests/disasm-golden.txt`): one row per line, `PPPPPPPP WWWWWWWW text`, with pc and word as 8-digit lowercase hex and the text running to the end of the line. Lines starting with `#` are comments. The first comment line records `objdump --version`'s first line, and the second records the command.

**Trust.** The input is guest memory, which is untrusted, and the inspector may point the pc at data. Every word must give a string without throwing, and the output never contains `undefined` or `NaN` (AC-D10). No value is server-derived; there is no write path.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness.**
- `import { disasm } from '../emulator/disasm.js'`.
- "->" means `disasm(...)` returns exactly that string.
- Hand-row words are given in hex. For a `.word` row the expected text is `.word 0x` plus the word in lowercase hex, unpadded.
- The table parser strips `\r`, because Windows checkouts may add CR (proc-20261121-buildroot-reference-boot).

**Golden**
- **AC-D1 golden table (1 test).** For every row of `tests/disasm-golden.txt`, `disasm(word, pc)` and `disasm(word | 0, pc)` both equal the row's text. Fixture guard: the table must not be vacuous. The rows' first tokens, with any `.aq`, `.rl` or `.aqrl` removed, include all 68 mnemonics, and each of the three suffixes appears. This is a check on test data, which behaviour cannot observe. The sample must contain:
  - (a) every mnemonic;
  - (b) a register sweep: 32 `add` rows with rd = i, rs1 = (i+1) % 32 and rs2 = (i+2) % 32;
  - (c) `addi` immediates -2048, -1024, -1, 0, 1 and 2047, plus a negative immediate on `andi` and on `sltiu`;
  - (d) shift amounts 0, 1 and 31 on each of `slli`, `srli` and `srai`;
  - (e) load offsets -2048, -4, 0 and 2047, and store offsets -2048, 12 and 2047, with rs2 != imm[4:0] on every store row;
  - (f) every branch at least once, with offsets +4, -4, +2048, -2048, -4096 and +4094 across them;
  - (g) `jal` offsets +2048, +0x1000, +0x80000, -1048576, +1048574 and -4, with rd `zero` and `ra`;
  - (h) `jalr` offsets -2048, 0 and 2047;
  - (i) `lui` and `auipc` fields 0, 1, 0x80000 and 0xfffff;
  - (j) all six Zicsr ops, each of the 13 named CSRs at least once, uimm 0, 8 and 31, and rd both `zero` and non-zero;
  - (k) all 11 A ops with rd, rs1 and rs2 all different, and each suffix at least once on an AMO, on `lr.w` and on `sc.w`;
  - (l) `fence iorw,iorw`, `fence rw,rw`, `fence r,rw`, `fence rw,w`, `fence i,o` and `fence.i`;
  - (m) `ecall`, `ebreak`, `mret` and `wfi`.

**Unknown and reserved (hand rows)**
- **AC-D2 unknown opcodes and C words (1 test).**
  - 0x00000000 -> `.word 0x0`, 0xffffffff -> `.word 0xffffffff`, and `disasm(-1)` -> `.word 0xffffffff`;
  - 0x00004501 -> `.word 0x4501`;
  - 0x0000006b, 0x00000007, 0x00000053, 0x0000001b, 0x0000003b and 0x0000007f -> `.word` rows.
- **AC-D3 OP and OP-IMM funct7 (1 test).** Each of these -> `.word`:
  - OP: 0x42b50533 (add form with funct7 0x21), 0x04b50533 (0x02), 0x80b50533 (0x40), 0x40b51533 (sll with 0x20) and 0x40b52533 (slt with 0x20);
  - OP-IMM: 0x40351513 (slli with 0x20), 0x02351513 (slli with shamt bit 5), 0x02355513 (srli with 0x01) and 0x42355513 (srli/srai with 0x21).
- **AC-D4 LOAD, STORE, BRANCH and JALR funct3 (1 test).** Each -> `.word`:
  - LOAD 0x00053503, 0x00056503 and 0x00057503;
  - STORE 0x00b53023, 0x00b54023, 0x00b55023, 0x00b56023 and 0x00b57023;
  - BRANCH 0x00b52063 and 0x00b53063;
  - JALR 0x000510e7 and 0x000570e7.
- **AC-D5 AMO (1 test).** Each -> `.word`:
  - 0x00c5b52f (funct3 3) and 0x00c5952f (funct3 1);
  - funct5 5, 7, 9 and 31: 0x28c5a52f, 0x38c5a52f, 0x48c5a52f and 0xf8c5a52f;
  - 0x10c5a52f (LR with rs2 = a2).
- **AC-D6 SYSTEM (1 test).** Each -> `.word`:
  - 0x00004073 (funct3 4);
  - 0x10200073 (sret), 0x00200073 (uret), 0x12000073 (sfence.vma), 0x7b200073 (dret) and 0x00d00073 (wrs.nto);
  - 0x000000f3 (ecall with rd), 0x00008073 (ecall with rs1), 0x302000f3 (mret with rd), 0x10508073 (wfi with rs1) and 0x80000073 (bit 31).

**Deliberate differences from objdump (hand rows)**
- **AC-D7 MISC-MEM (1 test).**
  - 0x0000000f -> `fence 0,0`, 0x0100000f -> `fence w,0`, 0x8330000f -> `fence rw,rw` and 0x0ff5050f -> `fence iorw,iorw`;
  - 0x0010100f -> `fence.i` and 0x0005150f -> `fence.i`;
  - 0x0000200f, 0x0000300f and 0x0000700f -> `.word` rows.
- **AC-D8 CSR numbers without a name (1 test).**
  - 0x18002573 -> `csrrs a0,0x180,zero` and 0xc0002573 -> `csrrs a0,0xc00,zero`;
  - 0x3b051073 -> `csrrw zero,0x3b0,a0` and 0x7c045073 -> `csrrwi zero,0x7c0,8`;
  - the next numbers on each side of the named ranges: 0x30202573 -> `csrrs a0,0x302,zero`, plus the same form for 0x30302573 (`0x303`), 0x30602573 (`0x306`), 0x30802573 (`0x308`), 0x33f02573 (`0x33f`), 0x34502573 (`0x345`), 0x34802573 (`0x348`), 0xf1002573 (`0xf10`) and 0xf1502573 (`0xf15`);
  - 0x00002573 -> `csrrs a0,0x0,zero`.

**pc, state, robustness**
- **AC-D9 targets, default pc and statelessness (1 test).**
  - `disasm(0x010000ef)` -> `jal ra,0x10`, `(0x010000ef, 0x80000000)` -> `jal ra,0x80000010` and `(0x010000ef, 0xfffffff8)` -> `jal ra,0x8`;
  - `disasm(0xfeb50ee3)` -> `beq a0,a1,0xfffffffc` and `(0xfeb50ee3, 0x80000004)` -> `beq a0,a1,0x80000000`;
  - `(0x00b50533, 0x1234)` -> `add a0,a0,a1`;
  - in order: `(0x00000517, 0x80000000)` -> `auipc a0,0x0`, then `(0x01050513, 0x80000004)` -> `addi a0,a0,16` (no comment), then the first call again returns the same string.
- **AC-D10 agreement with the emulator, never throws (1 test).**
  - Word set:
    - every opcode 0 to 127 x funct3 0 to 7 x funct7 in {0x00, 0x01, 0x20, 0x21, 0x7f} x rs2 in {0, 12}, with rd = a0 and rs1 = a1;
    - each of the four exact SYSTEM words and its 32 single-bit flips;
    - 4,096 words from a fixed-seed generator.
  - For every word, `disasm` returns a non-empty string without throwing, and the string contains neither `undefined` nor `NaN`.
  - Emulator check, for every word except SYSTEM words with funct3 in {1, 2, 3, 5, 6, 7}:
    - put the word at the pc of a fresh M-mode Cpu with `rv32i` and `step()` once;
    - the text starts with `.word ` exactly when the step traps with mcause (`cpu.c[0x342]`) 2.
  - For the excluded Zicsr words, the text never starts with `.word `.

**Gates**
- **AC-G (orchestrator).**
  - `make test` from a clean `build/` gives fail 0, with the skip count unchanged.
  - Re-running `tests/disasm-golden.sh` in the container leaves `git diff --exit-code tests/disasm-golden.txt` clean.
  - The implementer reports the measured mangled size and the gzip size of `disasm.js`.
- **AC-Doc (reviewer).**
  - The `disasm.js` header has the format table above, the legal-set summary, and the deviations: no aliases, no `#` comments, `.word`, CSR names limited to 13, FENCE fields ignored, targets mod 2^32 and the default pc 0.
  - It names the objdump command that the golden table matches.
  - No emulator module other than `disasm.js` mentions `disasm` (emulator/README.md does, as the data-model delta requires). That is a review check, not a test, because no behaviour can show that something is absent from the hot loop.
  - `disasm` is the only export.
  - `tests/README.md` gives the regeneration command.

**Must-redden.** Each row's killer was traced by applying the mutant to that row's fixture (proc-20260902-must-redden-clause-needs-verified-mutant-attribution). "Not" names cases the mutant survives.

| Mutant | Killed by |
| --- | --- |
| numeric names (`x10`) | D1, every row with a register |
| x8 named `fp` | D1 sweep rows i = 6, 7, 8 |
| register table shifted by one | D1 every sweep row |
| rs1/rs2 or rd/rs1 swapped | D1 sweep (all three always differ); D1 A rows (k) |
| I immediate unsigned (`>>> 20`) | D1 (c) negative rows, (e) negative loads. Not positive immediates |
| funct7 test applied to every OP-IMM | D1 `addi -1024` and the negative `andi`/`sltiu` rows |
| S offset read as the I offset | D1 every store row (rs2 != imm[4:0]) |
| B imm[11] dropped, or taken from the sign | D1 branch +2048. Not -2048 or -4 (sign = bit 7 there) |
| J imm[11], [12] or [19] misplaced | D1 `jal` +2048, +0x1000 and +0x80000 respectively |
| target = offset (pc ignored) | D1 every branch/`jal` row; D9 `0x80000010` row |
| target not taken mod 2^32 | D9 `(..., 0xfffffff8)` -> `0x8`; D9 `0xfffffffc` row (`0x-4` without `>>> 0`) |
| no `pc = 0` default (NaN -> `0x0`) | D9 `jal ra,0x10` |
| decimal targets | D1 branch/`jal` rows |
| shift amount in decimal, or with funct7 bits (`0x403`) | D1 (d) every shift row; `srai` rows for the funct7 form |
| U field printed as the full value or signed | D1 (i) rows with a non-zero field; `0xfffff` for signed |
| one CSR name wrong or missing | D1 (j) that CSR's row |
| CSR number via `>> 20` (negative) | D1 mvendorid to mhartid rows; D8 `0xc00`, `0xf10`, `0xf15` |
| CSR uimm printed as a register, or `i` dropped | D1 (j) every immediate-form row (uimm 0 too: `zero` != `0`) |
| hole in a CSR name string prints `''` | D8 `0x302`, `0x303`, `0x306` |
| unnamed CSR -> `.word`, or decimal | D8 every row |
| aq and rl swapped | D1 `.aq` and `.rl` rows. Not `.aqrl` or unsuffixed |
| aq/rl ignored | D1 every suffixed row |
| LR prints rs2 | D1 `lr.w` rows |
| tab separator, or `, ` | D1 every row with operands |
| FENCE letters reversed (`wroi`) | D1 every fence row with operands |
| pred and succ swapped | D1 `fence r,rw`, `rw,w`, `i,o`. Not `rw,rw` or `iorw,iorw` |
| empty set prints `''` | D7 `fence 0,0` and `fence w,0` |
| FENCE needs fm, rd and rs1 = 0 (objdump's rule) | D7 0x8330000f and 0x0ff5050f |
| FENCE.I needs zero fields | D7 0x0010100f and 0x0005150f |
| MISC-MEM funct3 >= 2 decoded | D7 `.word` rows; D10 |
| OP tests only bit 30 | D3 0x42b50533 (`sub`), 0x04b50533 and 0x80b50533 (`add`) |
| OP picks M when funct7 != 0 | D3 0x04b50533, 0x42b50533 and 0x80b50533; D1 `sub` and `sra` rows |
| funct7 0x20 allowed with any funct3 | D3 0x40b51533 and 0x40b52533 |
| `slli` allows 0x20, or shamt bit 5 allowed | D3 0x40351513; D3 0x02351513 and 0x02355513 |
| `srli`/`srai` allow 0x21 | D3 0x42355513 |
| reserved LOAD, STORE or BRANCH funct3 decoded | D4 each group's rows; D10 |
| JALR funct3 != 0 allowed | D4 0x000510e7 and 0x000570e7 |
| AMO funct3 != 2 allowed | D5 0x00c5b52f and 0x00c5952f |
| reserved funct5 decoded | D5 funct5 rows; D10 (`undefined`) |
| LR with rs2 allowed | D5 0x10c5a52f |
| SYSTEM funct3 0 matched on bits 31:20 only | D6 0x000000f3, 0x00008073, 0x302000f3 and 0x10508073. Not sret/uret (other bits 31:20) |
| sret, uret, sfence.vma, dret or wrs.nto decoded | D6 that row |
| bit 31 lost in the exact-word test | D6 0x80000073 |
| SYSTEM funct3 4 treated as Zicsr | D6 0x00004073; D10 |
| unknown opcode decoded | D2 the opcode rows; D10 |
| C words decoded | D2 0x4501 |
| `.word` zero-padded | D2 `0x0`, `0x4501` and `0x6b`. Not 0xffffffff |
| `.word` signed for int32 input | D2 `disasm(-1)` |
| int32 word mis-decoded (`>>` on funct7 or CSR) | D1 int32 pass on rows with bit 31 set |
| state kept across calls (objdump's comment) | D9 the `auipc` then `addi` pair |
| AUIPC adds pc | D9 `auipc a0,0x0` at 0x80000000; D1 (i) |
| any legality slip not listed | D10 emulator agreement |

Planned tests: 10 new, one per AC from D1 to D10. All of them test behaviour. D1's coverage guard is a justified fixture check, and nothing is a source pin.

## Out of Scope
- Alias output (`li`, `ret`, `beqz`, ...) and an option to switch it on (OQ2).
- Symbols, the `# address` comment, multi-word or address-tracking output (OQ8).
- C (compressed) decoding (Milestone 7). A C word prints as `.word`.
- CSR names beyond the 13 (OQ6). F, D, V, Zb*, hypervisor and debug instructions.
- The inspector panel, trace hook wiring, `make INSPECTOR=0` and `make size` (M4 and later).
- Any change to the emulator or its legality.

## Review tier
`standard`: a new module that parses untrusted guest words, with its own legality rules that must match the emulator, plus new golden-table tooling.

## Size impact
Mangled. The inspector budget is 16,384 B, and this is the first code charged to it.
- **disasm.js, about 1,050 B (range 850 to 1,300), about 6.4% of the budget:**
  - register names, one split string or generated: about 100;
  - mnemonic tables per opcode group, as strings: about 300;
  - CSR names with the number mapping: about 110;
  - field and immediate decode plus operand formatting, table-driven: about 350;
  - the shared hex formatter: about 30;
  - FENCE letters: about 45;
  - aq/rl suffix: about 30;
  - legality beyond empty table slots (funct7, JALR, LR rs2, the exact SYSTEM words): about 80.
  - Report the gzip size too: string tables compress well (size-tricks "Measure compressed size too").
- **Bloat line:** above 1,400 B is a finding. Likely causes are:
  - a `switch` or `if` chain per opcode with its own string building;
  - one object entry per mnemonic;
  - quoted array literals for names;
  - any alias handling;
  - a larger CSR table;
  - zero-padding;
  - a second hex helper;
  - module-level state;
  - input validation (the function takes any Number).
- **Cut first:**
  1. CSR names (about 110 B): every CSR number prints as hex.
  2. Exact legality beyond empty table slots (about 80 B): reserved funct7 forms and non-exact SYSTEM words would print as the nearest instruction. This breaks AC-D3, D5 (LR), D6 and D10's "exactly when".
  3. FENCE letters (about 45 B): pred and succ as hex.
  4. A required `pc` (about 4 B).

## Size tricks
For the orchestrator to add, with measured bytes:
- **Table-driven decode.** Each opcode group has one name list indexed by its funct field and one operand template (binutils-style letters such as `d,s,t`, expanded by one `replace`), so there is no code path per format.
- **A reserved encoding is an empty name slot.** Holes in the LOAD, STORE, BRANCH, MISC-MEM, AMO funct5 and SYSTEM funct3 tables print `.word` with no legality code.
- **One hex formatter.** `'0x' + (n >>> 0).toString(16)` serves targets, U fields, shift amounts, CSR numbers and `.word`. The same `>>> 0` makes int32 input and target wrap free.
- **Names built from names.** The OP-IMM names are the OP names plus `i`, with `sltu` becoming `sltiu` by putting `i` before a final `u`. The Zicsr immediate forms are the register forms plus `i`. The AMO names are `amo` + op + `.w`.
- **Immediates from one `word >> 20`.** The I, S, B and J offsets come from the same sign-extended base and bit patches as `rv32i.js` (size-tricks "One shared `word >> 20`").
- **FENCE sets in one replace.** Each letter of `iorw` is kept if its bit is set, and an empty result becomes `0`.
- **Canonical forms only.** No alias rules, which saves an estimated 250 to 400 B against objdump's default output.
