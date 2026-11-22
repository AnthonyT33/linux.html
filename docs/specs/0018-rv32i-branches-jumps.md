# 0018 RV32I branches and jumps: JAL, JALR, BEQ, BNE, BLT, BGE, BLTU, BGEU (#18)

## Summary
This slice adds RV32I control flow, which completes the base integer set: JAL (0x6F, J-type), JALR (0x67, I-type) and the six conditional branches in BRANCH (0x63, B-type). `rv32i(cpu)` in `emulator/rv32i.js` registers them next to the six opcodes from #16 and #17. A taken jump or branch moves `pc` to its target, wrapped modulo 2^32. A branch that is not taken goes to `pc + 4`. JAL and JALR write the link `pc + 4` (wrapped) to `rd`. JALR computes `regs[rs1] + imm` from the old `rs1`, clears bit 0, and only then writes the link, so `rd == rs1` works. **Pc design (decided): `cpu.js` does not change.** A handler that takes a jump sets `cpu.pc = target - 4`, and the `pc + 4 >>> 0` that `step()` already runs finishes the move and keeps `pc` an unsigned Number. All 14 tests in `tests/cpu.test.mjs` are unaffected. Reserved encodings (BRANCH `funct3` 2 and 3, JALR `funct3` other than 0) throw `IllegalInstructionError` before any state changes. Tests go in a new `tests/rv32i-control.test.mjs` and run every case through `cpu.step()` with a real `Bus`.
Over the 25 KB target (about 27 KB): three opcodes and two scrambled immediates need per-bit mutant attribution.

## Assumptions & Open Questions
Defaults applied; the owner may object to any.
1. **How a taken jump moves pc (decided by the architect, owner may object).** Handlers set `cpu.pc = target - 4` and `step()` adds 4. That costs about 2 to 4 mangled bytes (one `- 4` per target expression) and adds nothing to `cpu.js`. Alternatives rejected:
   - (b) The handler returns the next pc. `step()` would need a check of about 12 B. The expression-bodied handlers `upper` and `memory` already return the value they assign, so they would have to become blocks. The `h` handler in `tests/cpu.test.mjs` returns `calls.push(...)`, a number, so tests 3 ("advances pc by 4") and 4 ("two steps") would fail and need edits.
   - (c) Advancing pc before the handler runs. This breaks cpu test 4 ("pc is the current instruction address inside the handler"), AUIPC (spec 0016 AC-U2) and the `error.pc` of every handler's `IllegalInstructionError`.
   - (d) `step()` compares pc before and after the handler. This adds code for no gain.
   What the guest sees stays the same: between steps `cpu.pc` is always the unsigned target. An error thrown by the next step's fetch or decode reports that target as its pc, and a failed fetch leaves `pc` unchanged (AC-N1). `cpu.pc` only holds `target - 4` (which may be negative or not yet wrapped) for the rest of the handler, where nothing reads it. A one-line comment in `cpu.js` `step()` may name this convention. That is a comment-only change and costs nothing in the shipped file.
2. **No instruction-address-misaligned trap (owner default).** Targets are not checked for alignment. A target outside memory faults naturally on the next step's fetch with `MemoryAccessError`. A target that is 2-aligned but not 4-aligned inside RAM fetches and runs the word found there, because the Bus reads any byte address. Revisit at Milestone 3 (traps) and Milestone 7 (C extension, where 2-aligned targets become legal). [ASSUMPTION] Nobody has checked what mini-rv32ima does: it may trap on `pc & 3`. The RV32IMA kernel never jumps to a misaligned target, so booting is not affected.
3. **Wrap (owner default).** Every target and every link value is taken modulo 2^32. The `>>> 0` in `step()` normalises pc, and the `Int32Array` wraps the link. The handler needs no `>>> 0` or `| 0` of its own; adding one is an equivalent mutant.
4. **Legality (owner default).** BRANCH `funct3` 2 and 3, and JALR `funct3` 1 to 7, throw `IllegalInstructionError(cpu.pc, word)` before `rd` or `pc` changes. JAL has no illegal encodings: bits 31:12 are immediate, including the bits where `funct3` sits in other formats. Opcode 0x6B (reserved, it sits between JALR and JAL) stays unregistered (AC-X3).
5. **rd = x0 (owner default).** `jal x0` (the `j` pseudo-instruction) and `jalr x0` (`ret`, `jr`) discard the link. There is no rd = 0 check: `step()` re-zeroes x0. A taken jump to itself (offset 0) is legal.
6. **Supersedes 0017's opcode list.** `rv32i(cpu)` now registers nine opcodes: 0x03, 0x13, 0x17, 0x23, 0x33, 0x37, 0x63, 0x67, 0x6F. No earlier test asserts those three stay unregistered, and spec 0015 AC-C4 uses a fresh `Cpu`, so the 0015, 0016 and 0017 suites pass unmodified.
7. **Test devices for wrap rows ([ASSUMPTION]).** A pc near 2^32 or near 0 needs fetchable memory there. AC-W1 maps two small test devices through the existing public `Bus.addDevice`, at `0x00000000` and at `0xFFFFF000`. This is still a real `Bus`, and the emulator gets no new API.
8. **mini-rv32ima parity on reserved `funct3`.** Not checked (as in 0016 and 0017). Compilers never emit these words.

## Data Model Delta
Artifacts added: `tests/rv32i-control.test.mjs`. Changed: `emulator/rv32i.js` (three opcodes and a header comment), `emulator/README.md` and `tests/README.md` (one line each), and optionally the comment in `cpu.js` `step()` (Open Question 1). No code in `cpu.js` or `memory.js` changes, and neither does the Makefile or any existing test. The new tests get their own file because the existing rv32i test files are each well past half of the 500-line guideline. `rv32i.js` (115 lines) stays far below 500. PROJECT.md has no pin registry or baselined units, so there is nothing to mark.

### `emulator/rv32i.js` export (unchanged signature)
- `rv32i(cpu)` registers the nine opcodes in Open Question 6. Returns `undefined` (not asserted).

### Decoding (unsigned word `w` from `step()`)
| Field | Bits | Notes |
| --- | --- | --- |
| rd (JAL, JALR) | 11:7 | link destination. In BRANCH these bits are imm[4:1] and imm[11] |
| funct3 (BRANCH, JALR) | 14:12 | in JAL these are imm[14:12] |
| rs1, rs2 (BRANCH); rs1 (JALR) | 19:15, 24:20 | |
| I-imm (JALR) | 31:20 | sign-extended, -2048..2047 (`w >> 20`) |
| B-imm | imm[12] = w[31], imm[11] = w[7], imm[10:5] = w[30:25], imm[4:1] = w[11:8], imm[0] = 0 | sign-extended from w[31], even, -4096..4094 |
| J-imm | imm[20] = w[31], imm[19:12] = w[19:12], imm[11] = w[20], imm[10:1] = w[30:21], imm[0] = 0 | sign-extended from w[31], even, -1048576..1048574 |

### Semantics (`pc` = this instruction's address, `a = regs[rs1]`, `b = regs[rs2]`)
| Instruction | Condition / target | Link |
| --- | --- | --- |
| JAL | `pc + J-imm` | `rd = pc + 4` |
| JALR | `(a + I-imm) & ~1`, using `a` from before the link write | `rd = pc + 4` |
| BEQ f3=0 / BNE f3=1 | `a == b` / `a != b` | none |
| BLT f3=4 / BGE f3=5 | signed `a < b` / `a >= b` | none |
| BLTU f3=6 / BGEU f3=7 | unsigned `a < b` / `a >= b` | none |
| BRANCH f3=2, 3; JALR f3!=0 | illegal | none |
- A taken branch goes to `pc + B-imm`; one not taken goes to `pc + 4`. A branch writes no register.
- **Design guidance (size, not API).** Use one handler for all three opcodes. Opcode bit 2 (`w & 4`) is set for JAL and JALR (they link), and bit 3 (`w & 8`) only for JAL (J-imm, pc base). Read `a` before any write. Do one legality test (a bitmask, see `## Size tricks`), and compute one target for the jumps, so `& -2` on the JAL target is harmless. The branch condition may reuse the existing `alu` table: entries 2 (SLT) and 3 (SLTU) are BLT and BLTU through `funct3 >> 1`, and `funct3 & 1` inverts the result. Use no per-call array literal, no per-instruction functions, no switch on `funct3`, no alignment check, no rd = 0 check, and no `>>> 0` in the handler. Register the three opcodes with the fewest bytes, but do not use a stride loop that also registers 0x6B (AC-X3).

### Trust, integrity and atomicity
- Every input (the word and the registers) is guest-controlled and fully defined by the tables above. There is no caller state to trust.
- **All-or-nothing:** the instruction touches no memory, so it cannot fault mid-way. Legality is checked first. For JAL and JALR the link write and the pc change happen together in the one handler, and a branch changes only pc.
- **Ordering:** for JALR, compute the target from the old `rs1` before writing `rd`. That is the one ordering rule (AC-J4).

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness (tests only, `tests/rv32i-control.test.mjs`).**
- **Setup.** As in 0017: `new Bus(4096)`, `new Cpu(bus)` and `rv32i(cpu)`. `PC = RAM_BASE + 0x400` and the word (or program) goes into `bus.ram` at offset 0x400 directly. x1..x31 are preset to `0x1000 + n` unless the row names them. Unless stated, rs1 = x2, rs2 = x3 and rd = x1. `E = RAM_BASE + 0x1000`.
- **Step check.** After `step()`: `cpu.pc === want` (strict, so unsigned), the named registers hold `(v | 0)`, every other register keeps its preset and `regs[0] === 0`. "Taken" means `want = PC + off`; "not taken" means `want = PC + 4`. Targets need not be mapped, because the handler never fetches them.
- **Error check.** The error has the named type and fields. Afterwards every register and `cpu.pc` are unchanged.
- **Encoders.** Tests reuse I (0016/0017) and add `B(imm, rs2, rs1, funct3)` and `J(imm, rd)`, both returning unsigned words. AC-E1 anchors them.

**Encoder anchor**
- **AC-E1 (1 test).** The encoders produce exactly: `0x008000EF` `jal x1,8`; `0x0000006F` `jal x0,0`; `0xFFDFF06F` `jal x0,-4`; `0x0010006F` `jal x0,2048`; `0x0000106F` `jal x0,4096`; `0x00008067` `jalr x0,0(x1)`; `0xFFC100E7` `jalr x1,-4(x2)`; `0xFE029EE3` `bne x5,x0,-4`; `0x00310863` `beq x2,x3,16`; `0x003160E3` `bltu x2,x3,2048`; `0x80315063` `bge x2,x3,-4096`. All were worked out by hand from the specification's bit layout. Tests only, no shipped code.

**Branch decisions (offset +16; each row runs both instructions of the pair from the same preset)**
- **AC-B1 BEQ/BNE (1 test).** Rows (x2, x3, BEQ taken): (5, 5, yes); (5, 6, no); (0, `0x80000000`, no); (-1, -1, yes); (`0x80000000`, `0x80000000`, yes). BNE is the opposite in every row.
- **AC-B2 BLT/BGE (1 test).** Rows (x2, x3, BLT taken): (5, 6, yes); (6, 5, no); (5, 5, no); (-1, 1, yes); (1, -1, no); (`0x80000000`, `0x7FFFFFFF`, yes); (`0x7FFFFFFF`, `0x80000000`, no); (`0x80000000`, -1, yes). BGE is the opposite.
- **AC-B3 BLTU/BGEU (1 test).** Rows (x2, x3, BLTU taken): (5, 6, yes); (6, 5, no); (5, 5, no); (-1, 1, no); (1, -1, yes); (`0x80000000`, `0x7FFFFFFF`, no); (`0x7FFFFFFF`, `0x80000000`, yes); (`0x80000000`, -1, yes); (-1, -1, no). BGEU is the opposite.

**Branch targets and the B-immediate**
- **AC-B4 (1 test).** With x2 = x3 = 5, `beq` taken rows (off, want): (16, `PC+16`); (-16, `PC-16`) (backward); (0, `PC`) (jump to itself, run twice, still `PC`); (4094, `0x800013FE`) (max); (-4096, `0x7FFFF400`) (min). `bne` with offset -4096 and with 16: not taken, `PC+4`.
- **AC-B5 bit scrambling (1 test).** `beq x0,x0,off` for each B-imm bit set on its own, off = 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048 and -4096 (bit 12, the sign), plus off = -2 (every bit set). Each gives `want = PC + off` and no register changes.

**JAL**
- **AC-J1 (1 test).** Rows (instruction, want pc, link): `jal x1,8` (`PC+8`, x1 = `PC+4`); `jal x1,-8` (`PC-8`, x1 = `PC+4`) (backward); `jal x0,0x100` (`PC+0x100`, none: no register changes); `jal x5,0` (`PC`, x5 = `PC+4`) (jump to itself); `jal x1,4` (`PC+4`, x1 = `PC+4`); `jal x1,0xFFFFE` (`0x801003FE`, x1 = `PC+4`) (max); `jal x1,-0x100000` (`0x7FF00400`, x1 = `PC+4`) (min); `jal x0,0x7000` (`PC+0x7000`, none) (word bits 14:12 = 7, still legal).
- **AC-J2 bit scrambling (1 test).** `jal x0,off` for each J-imm bit set on its own, off = 2^k for k = 1..19 and -2^20 (the sign), plus off = -2 (every bit set). Each gives `want = PC + off` and no register changes. None throws (rows 2^12, 2^13 and 2^14 put 1, 2 and 4 in the `funct3` field; row -2 puts 7 there).

**JALR**
- **AC-J3 (1 test).** Rows (instruction, preset, want pc): `jalr x1,0(x2)` with x2 = `RAM_BASE+0x600` (`0x80000600`, x1 = `PC+4`); `jalr x1,-2048(x2)` with x2 = `RAM_BASE+0x900` (`0x80000100`); `jalr x1,2047(x2)` with x2 = `RAM_BASE` (`0x800007FE`); `jalr x1,0x100(x0)` (`0x100`); `jalr x0,0(x1)` (`ret`) with x1 = `RAM_BASE+0x500` (`0x80000500`, no register changes). Every row except the last writes x1 = `PC+4`.
- **AC-J4 rd == rs1 (1 test).** Rows: `jalr x1,0(x1)` with x1 = `RAM_BASE+0x600` gives pc `0x80000600`; `jalr x5,8(x5)` with x5 = `RAM_BASE+0x700` gives pc `0x80000708`; `jalr x31,1(x31)` with x31 = `RAM_BASE+0x600` gives pc `0x80000600`. In every row the register then holds `PC+4`.
- **AC-J5 low bit cleared (1 test).** `jalr x1,imm(x2)` rows (x2, imm, want): (`RAM_BASE+0x500`, 1, `0x80000500`); (`RAM_BASE+0x501`, 0, `0x80000500`); (`RAM_BASE+0x501`, 1, `0x80000502`); (`RAM_BASE+0x503`, 0, `0x80000502`). x1 = `PC+4` in every row.

**Wrap**
- **AC-W1 (1 test, device harness).** The test maps two 4096-byte test devices with `bus.addDevice`, LO at `0x00000000` and HI at `0xFFFFF000`. Each is backed by its own `Uint8Array` with a little-endian load and an ignored store. Rows: (1) `jal x1,8` at pc `0xFFFFFFFC` gives pc `4` and x1 = 0, because the link wraps. (2) `jalr x1,0(x2)` at pc `0xFFFFFFFC` with x2 = `RAM_BASE+0x100` gives pc `0x80000100` and x1 = 0. (3) `beq x0,x0,-8` at pc 0 gives pc `0xFFFFFFF8`, not -8. (4) `jal x0,-4` at pc 0 gives pc `0xFFFFFFFC`; a second `step()` runs the `jal x0,8` stored in HI at offset 0xFFC and gives pc `4`.
- **AC-W2 (1 test).** `jalr x1,imm(x2)` rows (x2, imm, want): (`0x7FFFFFFF`, 1, `0x80000000`); (-1, `0x401`, `0x400`); (`0x80000000`, -1, `0x7FFFFFFE`). x1 = `PC+4`.

**After the jump (the next step sees the target)**
- **AC-N1 faults at the target (1 test).** Each row runs two `step()`s. The first must not throw and leaves pc at the target. The second throws, and afterwards `cpu.pc` still equals the target and every register is unchanged since the first step. Rows: `jal x0,0x100` (the word at `PC+0x100` is 0) then `IllegalInstructionError` with `pc === PC+0x100` and `instruction === 0`; `jalr x0,0(x2)` with x2 = 0 then `MemoryAccessError` with `address === 0` and `kind === 'load'`; `jalr x0,0(x2)` with x2 = E-2 then `MemoryAccessError` with `address === E-2`; `beq x0,x0,-2048` then `MemoryAccessError` with `address === 0x7FFFFC00`.
- **AC-N2 a 2-aligned target runs (1 test).** `jalr x0,0(x2)` with x2 = `RAM_BASE+0x503` and `addi x5,x0,7` written at ram offset 0x502. Step 1 gives pc `0x80000502`. Step 2 does not throw and gives x5 = 7 and pc `0x80000506`.

**Programs**
- **AC-P1 backward loop (1 test).** Program at PC: `addi x5,x0,3`; `addi x5,x5,-1`; `bne x5,x0,-4`; `addi x6,x0,7`. After step 3, pc = `PC+4`. After 8 steps, x5 = 0, x6 = 7 and pc = `PC+16`.
- **AC-P2 call and return (1 test).** Program at PC: `jal x1,12`; `addi x6,x0,9`; `jal x0,0`; `addi x5,x0,5`; `jalr x0,0(x1)`. After 6 steps, x1 = `PC+4`, x5 = 5, x6 = 9 and pc = `PC+8`.

**Register fields**
- **AC-R1 (1 test).** Rows: `jal x31,8` gives x31 = `PC+4`; `jalr x17,0(x30)` with x30 = `RAM_BASE+0x600` gives pc `0x80000600` and x17 = `PC+4`; `blt x29,x28,16` with x29 = -1 and x28 = 0 is taken; `bltu x29,x28,16` with the same values is not taken.

**Illegal encodings (each asserts `IllegalInstructionError`, `error.pc === PC`, `error.instruction === word` (unsigned) and the error check)**
- **AC-X1 BRANCH funct3 2, 3 (1 test).** Rows: funct3 2 and 3 with offset 16 and x2 = x3 = 5; funct3 2 with offset -16 (bit 31 set); funct3 3 with x2 = -1, x3 = 1, offset 16.
- **AC-X2 JALR funct3 1..7 (1 test).** With x1 = `0x5A5A5A5A` and x2 = `RAM_BASE+0x600`: `jalr x1,0(x2)` with funct3 1 to 7; funct3 4 with imm -4 (bit 31 set); `jalr x2,0(x2)` with funct3 1. x1 and x2 keep their values.
- **AC-X3 opcode 0x6B stays illegal (1 test).** The words `0x0000006B` and `0x0000706B` throw as above.

**Docs and suite**
- **AC-D1 (reviewer-checked, 0 tests).** The header comments of `rv32i.js` and the new test file cover the B and J layouts and why their bits are shuffled (the sign is always bit 31, and most bits sit where S and I keep theirs, so the hardware's immediate selection stays small). They also cover pc-relative targets, call and return (`jal ra` / `jalr x0,0(ra)`, `j` = `jal x0`), why JALR clears bit 0, the misaligned-target default with its Milestone 3 and 7 revisits, and the `target - 4` convention. This is the issue's learning goal.
- **AC-D2 (reviewer-checked, 0 tests).** The `emulator/README.md` line for `rv32i.js` names branches and jumps. `tests/README.md` names `rv32i-control.test.mjs` in one line.
- **AC-S1 (0 new tests).** `make test` in the container passes with `fail 0`. `tests/cpu.test.mjs` (14 tests), the 0016 and 0017 suites and `memory.test.mjs` pass unmodified.

**Must-redden mutants**
Attribution was checked by applying each mutant to the named rows (shared memory proc-20260902-must-redden-clause-needs-verified-mutant-attribution). Mutants were also checked against JS `>>`, `&` ToInt32 and `Int32Array` semantics (proc-20260919-must-redden-clause-needs-target-language-truthiness-check). "Not" marks a row in the same AC that the mutant survives.

| Mutant | Killed by (case) |
| --- | --- |
| Target base `pc + 4` (branch or JAL), or handler sets `cpu.pc = target` without the `- 4` | every taken row in B1 to B5 and J1 to J5 (off by 4); W1; P1; P2. *Not* not-taken rows |
| Not-taken branch stays at `pc` (the `- 4` applied on both paths) | the not-taken rows in B1 to B3 and B4 (`bne` rows); R1 `bltu` row |
| `funct3 & 1` inversion dropped | B1 to B3 every BNE, BGE and BGEU row. *Not* the BEQ, BLT, BLTU rows |
| BEQ and BNE swapped | B1 every row |
| BLT/BGE compare unsigned | B2 (-1, 1), (1, -1), (`0x80000000`, `0x7FFFFFFF`), (`0x7FFFFFFF`, `0x80000000`); R1 `blt`. *Not* (5, 6), (6, 5), (5, 5), (`0x80000000`, -1) |
| BLTU/BGEU compare signed | B3 (-1, 1), (1, -1), (`0x80000000`, `0x7FFFFFFF`), (`0x7FFFFFFF`, `0x80000000`); R1 `bltu`. *Not* (5, 6), (6, 5), (5, 5), (`0x80000000`, -1), (-1, -1) |
| BGE/BGEU strict (`>`) | B2 (5, 5); B3 (5, 5) and (-1, -1) |
| rs1 and rs2 swapped in compares | B2 and B3 every row with x2 != x3. *Not* B1 (symmetric) |
| rs2 read from the rd field (x16 for offset 16) | B1 rows (5, 5), (-1, -1), (`0x80000000`, `0x80000000`); B4 every `beq` row (rd field 16, 17, 0, 31, 0) |
| Branch writes a link to the rd field | B1 to B3 every row (x16 changes); B5 rows 2 to 16, 2048 and -2. *Not* B5 rows 32 to 1024 and -4096 (rd field 0) |
| B-imm decoded as the S-imm (`w >> 20 & -32 \| rd`) | B4 -16 (gives -15), 4094 (gives 2047), -4096 (gives -2048); B5 rows 2048, -4096, -2. *Not* B4 16, B5 rows 2 to 1024, or B1 to B3 |
| B-imm loses its sign (zero-extended) | B4 -16, -4096; B5 -4096, -2; P1 (`bne -4` does not loop back) |
| imm[11] read from w[31] or w[7] ignored | B5 row 2048; B4 4094 |
| J-imm decoded as the I-imm (`w >> 20`) | J1 -8 (gives -7), max, min, `0x7000`; J2 rows 2^11 to 2^19, -2^20, -2. *Not* J1 8, 4, 0 and `0x100`, J2 rows 2 to 1024 |
| J-imm loses its sign | J1 -8, min; J2 -2^20, -2 |
| J-imm field misplaced (any one of the four groups) | J2 the rows of that group |
| Link from the new pc (written after `cpu.pc` changes) | J1 rows 8, -8, 0 (link `PC`), max, min; J3, J4 (link = target); R1 `jal`, `jalr`; P2. *Not* J1 row `jal x1,4` |
| Link = `pc` (no + 4), or link not written | every link row in J1, J3 to J5, W2, R1 and P2 |
| JALR writes the link before reading rs1 | J4 every row (target `PC+4+imm`). *Not* J3 (rd != rs1) |
| JALR uses the pc as its base | J3, J4, J5 and W2 every row |
| JALR I-imm zero-extended | J3 -2048 row; W2 row 3. *Not* J3 2047 row |
| JALR bit 0 not cleared | J5 rows 1, 2 and 4; J3 2047 row; J4 x31 row; N2 (fetch at `0x80000503`). *Not* J5 row 3 |
| Bit 0 cleared on rs1 only, before the add | J5 rows 1 (`0x501`) and 3 (`0x501`). *Not* rows 2 and 4 |
| Bit 0 cleared on the imm only | J5 rows 2, 3 and 4. *Not* row 1 |
| Two bits cleared (`& -4`) | J5 rows 3 and 4; N2 (fetches at 0x500, whose opcode bits are 0: illegal). *Not* J5 rows 1 and 2 |
| JALR target masked to 31 bits | W2 row 1 (gives 0) |
| `step()` loses its `>>> 0` (a cpu.js regression) | W1 rows 1 (`2**32 + 4`) and 3 (-8); J3 to J5 every RAM target if the handler uses `& -2` (a negative int32) |
| Alignment check or trap on the target | N2; J5 rows 3 and 4; B4 4094; B5 row 2; J2 row 2 |
| Target rounded to 4 | N2; J5 rows 3 and 4 |
| Offset-0 jump treated as not taken | B4 offset-0 row; J1 `jal x5,0`; P2 |
| Handler fetches or touches the target | N1 rows 2 to 4 (step 1 would throw) |
| BRANCH legality missing, or rejects only one of 2 and 3 | X1 every row, or the rows for the other value |
| JALR legality missing | X2 every row |
| JALR rule applied to JAL | J2 rows 2^12, 2^13, 2^14, -2; J1 `0x7000` row |
| BRANCH rule applied to JAL | J2 row 2^13 (`funct3` 2) |
| Legality checked after the link write or the pc change | X2 every row (x1 sentinel, pc); X1 every row (pc) |
| Error carries the target, pc + 4 or a signed word | X1 and X2 every row (pc); X1 -16 row and X2 imm -4 row (bit 31) |
| Registration also covers 0x6B (stride loop) | X3 both rows |
| Register fields masked to 4 bits | R1 `jal x31`, `jalr x17,0(x30)`, `blt x29,x28`; J4 x31 row |

Equivalent mutants (not test gaps): `>>> 0` or `| 0` on the target or link in the handler (`step()` and the `Int32Array` do it); `& -2` applied to JAL or branch targets (pc and offsets are always even here); skipping the link write when rd = 0 (`step()` re-zeroes x0); reading `regs[rs1]` for JAL; any B-imm or J-imm formula that gives the same values.

Planned tests: 21 (E1 1, B1 1, B2 1, B3 1, B4 1, B5 1, J1 1, J2 1, J3 1, J4 1, J5 1, W1 1, W2 1, N1 1, N2 1, P1 1, P2 1, R1 1, X1 1, X2 1, X3 1; 0 for D1, D2 and S1). The test-writer may split a large table into two tests. All are behavioural through `step()`; none is a pin.

## Out of Scope
- The instruction-address-misaligned exception, and traps as guest-visible state (Milestone 3). Errors stay JS errors.
- Compressed jumps and branches (C.J, C.JAL, C.JR, C.JALR, C.BEQZ, C.BNEZ), Milestone 7.
- FENCE, ECALL/EBREAK, CSRs, and the M and A extensions.
- Any change to `cpu.js` code, `memory.js` behaviour or the Bus API. Return-address prediction, a disassembler, or inspector hooks.
- A shared test-helper module (duplicating `putWord`/`setup` is fine, as in 0017).

Non-functional constraints: `rv32i.js` stays browser-safe (no Node APIs); comments explain why; no build outputs are committed.

## Size impact
Measured as in 0016 and 0017: stripped source (no comments or whitespace), before mangling, which overstates the shipped size (local memory proc-20261121-implementer-docker-hook-and-size-measure). Budget: 12 KiB = 12,288 bytes.

| Item | Estimate |
| --- | --- |
| `cpu.js` | 0 B (comment only, if any) |
| `rv32i.js` growth, stripped, readable names | about 0.55 to 0.7 KB |
| `rv32i.js` growth, mangled (one handler: one legality bitmask, B-imm and J-imm expressions of about 55 to 60 B each, one shared jump target, a branch condition through `alu`, plus registration) | about 0.3 to 0.4 KB, about 3% of budget |
| Emulator total after this slice, mangled | about 2.45 to 2.6 KB, about 20 to 21% of budget |

Bloat line: stripped growth of `rv32i.js` materially above about 0.8 KB (readable names) is a reviewer finding. It means one of these: separate handlers per opcode or per branch, a switch or six-way table on `funct3`, an array literal built on every branch, any `step()` change or pc-override flag, an alignment check, an rd = 0 check, or explicit `>>> 0` on targets or links.

Cut first if the budget gets tight (each cut removes an AC, so it needs an owner-approved spec change): the BRANCH and JALR reserved-`funct3` legality test (AC-X1, AC-X2), about 25 to 35 mangled bytes. Compilers never emit those words.

## Size freedom
The only API is the `rv32i` export and the observable behaviour through `cpu.step()`. Everything else is the implementer's choice, in the most compact correct form: handler count, how legality is expressed, the immediate formulas, whether the condition reuses `alu`, how the opcodes are registered (only 0x6B must stay free), and whether the third `throw new IllegalInstructionError(cpu.pc, word)` site justifies the shared `illegal` helper listed in `docs/notes/size-candidates.md`. Take the helper only if it measures smaller; otherwise the orchestrator notes the measurement there. Tests observe only registers, `pc`, and the thrown error's type and its `pc`/`instruction` or `address`/`kind` fields. They may use `Bus.addDevice` (AC-W1). No test may import anything else from `rv32i.js`, inspect `cpu.handlers` or `cpu.pc` during a handler, or spy on Bus methods.

## Size tricks
New techniques this slice is expected to use, for the orchestrator to add to `docs/size-tricks.md` once they land (with measured bytes):
- **Jump by `target - 4`.** A taken jump sets `cpu.pc = target - 4`, and the `pc + 4 >>> 0` that every step already runs finishes it and wraps it to an unsigned value. There is no override flag and no return value, and `step()` does not change. Saves about 12 B or more against a "handler returns next pc" design, and keeps every existing handler and test as is. Cost: `cpu.pc` holds a not-yet-final value for the rest of the handler.
- **Three look-alike opcodes, two opcode bits.** BRANCH, JALR and JAL (0x63, 0x67, 0x6F) share one handler: bit 2 means "links", bit 3 means "JAL (J-imm, pc base)". This extends the existing one-bit pairing trick.
- **Bitmask indexed past its set bits.** `0xFE0C >> funct3 + (word & 12) * 2 & 1` is 1 for BRANCH `funct3` 2 and 3 (bits 2 and 3) and for JALR `funct3` 1 to 7 (bits 9 to 15). For JAL the index lands in bits 24 to 31, which are clear, so one expression covers all three opcodes, including the one with no `funct3`. This extends the existing bitmask trick. The implementer may find a smaller form.
- **Branch compares reuse the ALU table.** `alu[funct3 >> 1]` is SLT for BLT/BGE and SLTU for BLTU/BGEU, and `^ funct3 & 1` gives the inverted branch. Only BEQ/BNE need their own `==`.
- **One target expression for JAL and JALR.** `(isJal ? pc + J : a + I) & -2` clears bit 0 for both. That is harmless for JAL, whose target is always even, and saves a second `- 4` and assignment.

## Review tier
`standard`: new control-flow semantics and a pc-update convention that every later handler and the Milestone 3 trap path depend on.
