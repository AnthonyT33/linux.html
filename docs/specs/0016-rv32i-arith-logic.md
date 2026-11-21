# 0016 RV32I arithmetic and logic: LUI, AUIPC, OP-IMM, OP (#16)

## Summary
This slice adds the first real instructions: the 21 RV32I register/immediate arithmetic and logic instructions in four opcode families, LUI (0x37), AUIPC (0x17), OP-IMM (0x13) and OP (0x33). They live in a new `emulator/rv32i.js` that exports one function, `rv32i(cpu)`, which registers one handler per family on a `Cpu` from #15 through the existing `cpu.register(opcode, handler)`. The handlers decode rd, rs1, rs2, funct3, funct7 and the I-type and U-type immediates, compute the result and write `cpu.regs[rd]`; `step()` still discards writes to x0 and advances pc. Encodings inside these four opcodes that RV32I does not define (including the M-extension `funct7 = 0x01` in OP, which is Milestone 3) raise `IllegalInstructionError` and change nothing. Tests are a new `tests/rv32i.test.mjs` with a test-only instruction encoder and table-driven cases, each with a directly computed expected value.

## Assumptions & Open Questions
Defaults applied; the owner may object to any.
1. **Shape (decided).** `rv32i.js` exports `rv32i(cpu)`, which returns nothing and registers exactly the four opcodes above. The `Cpu` constructor does not call it: this keeps `cpu.js` free of instruction knowledge, and keeps spec 0015's AC-C4 case 3 (a fresh `Cpu` treats `0x00000013` as illegal) valid and unmodified. Later RV32I slices (loads, stores, branches, jumps) are expected to add their handlers in the same file and function; that is a note, not API.
2. **Coupling.** `rv32i.js` imports only `IllegalInstructionError` from `./cpu.js`. `cpu.js` and `memory.js` do not import `rv32i.js`. Direction: rv32i to cpu to memory.
3. **Which encodings are illegal (decided).** RV32I leaves the following reserved; we raise `IllegalInstructionError(cpu.pc, instruction)` for them, before any register write:
   - OP (0x33): `funct7` (bits 31:25) is anything other than `0x00`, or `0x20` with `funct3` 0 (SUB) or 5 (SRA). So `0x01` (all of M), `0x20` with `funct3` 1, 2, 3, 4, 6 or 7, and every other `funct7` value are illegal.
   - OP-IMM (0x13), shifts only: SLLI (`funct3` 1) needs `funct7 = 0x00`; SRLI/SRAI (`funct3` 5) need `funct7` `0x00` or `0x20`. This rejects `shamt[5]` (bit 25) set, which RV32 reserves.
   - OP-IMM non-shifts (`funct3` 0, 2, 3, 4, 6, 7) and LUI/AUIPC have no illegal encodings: bits 31:20 or 31:12 are pure immediate.
   - HINT encodings (rd = x0, for example NOP `0x00000013`) are legal and execute with the write discarded.
   [ASSUMPTION] Nobody has checked whether mini-rv32ima raises on these reserved encodings. Compilers never emit them, so the choice cannot affect booting the reference image; it only affects what a hand-written bad word does.
4. **Shift masking is free in JavaScript.** `<<`, `>>` and `>>>` already use only the low 5 bits of the right operand, so the shift amount needs no explicit `& 31`, and OP-IMM may pass the whole sign-extended I immediate as operand b (the `funct7` bits sit above bit 4). Removing a mask is therefore an equivalent mutant, not a test gap (shared memory proc-20260919-must-redden-clause-needs-target-language-truthiness-check: check mutants against the target language's own semantics). The behaviour that is tested is "a shift amount of 32 or more uses its low 5 bits", which kills the realistic mutant (a C-style "amount above 31 gives 0" guard).
5. **Booleans and wrap-around.** Writing a JS boolean or an out-of-range Number into the `Int32Array` stores `1`/`0` or the value mod 2^32 as int32. Compact code may rely on both (no `| 0`, no `? 1 : 0`, no `>>> 0` on results). Unsigned compares still need `>>> 0` on both operands (or an equivalent) because the stored registers are signed.
6. **Encoder trust.** The test encoder is written by the same model family that writes the decoder, so a shared misunderstanding of field positions could pass. AC-E1 anchors the encoder to six words taken from the RISC-V specification's bit layout (checked by hand), so the encoder is not trusted on its own.
7. **x0 as source.** Reading x0 gives 0 because `step()` re-zeroes it after every handler (spec 0015). This slice adds no x0 logic.

## Data Model Delta
Artifacts added: `emulator/rv32i.js`, `tests/rv32i.test.mjs`. Changed: `emulator/README.md`, `tests/README.md` (one line each naming the new file). `cpu.js`, `memory.js`, their tests and the Makefile are unchanged. PROJECT.md has no pin registry or baselined units, so there is nothing to mark.

**Size freedom (applies to everything below).** The only API is the export `rv32i` and the observable behaviour of the four handlers through `cpu.step()`. Everything else (handler count, table shape, decode helpers, whether OP and OP-IMM share one handler factory) is the implementer's choice and should be the most compact correct form. Tests observe behaviour only: registers, pc, and the thrown error's type and `pc`/`instruction` fields. No test may import anything else from `rv32i.js`, count handlers, or inspect `cpu.handlers`.

### `emulator/rv32i.js` (ES module) exports
- `rv32i(cpu)`: registers handlers on `cpu` for opcodes `0x37`, `0x17`, `0x13` and `0x33`, and nothing else. Returns `undefined` (not asserted).

### Decoding (from the unsigned instruction word `i` that `step()` passes)
| Field | Bits | Notes |
| --- | --- | --- |
| rd | 11:7 | 5 bits |
| funct3 | 14:12 | 3 bits |
| rs1 | 19:15 | 5 bits |
| rs2 | 24:20 | 5 bits; also the shamt of SLLI/SRLI/SRAI |
| funct7 | 31:25 | only bit 30 selects SUB/SRA/SRAI; the others are legality-only |
| I-imm | 31:20 | sign-extended from bit 31 (range -2048..2047) |
| U-imm | 31:12 | placed in bits 31:12, low 12 bits zero |

### Semantics (a = `regs[rs1]`, b = `regs[rs2]` for OP or the I-imm for OP-IMM, both int32)
| funct3 | bit 30 clear | bit 30 set |
| --- | --- | --- |
| 0 | ADD/ADDI: a + b mod 2^32 | SUB (OP only): a - b mod 2^32; in OP-IMM it is imm bit 10, still ADDI |
| 1 | SLL/SLLI: a << (b & 31) | illegal |
| 2 | SLT/SLTI: signed a < b gives 1, else 0 | illegal in OP; imm bit in OP-IMM |
| 3 | SLTU/SLTIU: unsigned a < b gives 1, else 0 (SLTIU compares the sign-extended imm as unsigned) | as row 2 |
| 4 | XOR/XORI | as row 2 |
| 5 | SRL/SRLI: logical right shift by b & 31 | SRA/SRAI: arithmetic right shift by b & 31 |
| 6 | OR/ORI | as row 2 |
| 7 | AND/ANDI | as row 2 |
- LUI: `regs[rd] = U-imm`. AUIPC: `regs[rd] = cpu.pc + U-imm mod 2^32`, where `cpu.pc` is this instruction's address (still unadvanced during the handler, spec 0015 step 3).
- **Design guidance (size, not API).** OP and OP-IMM share one ALU table keyed by funct3, with bit 30 choosing SUB/SRA, and differ only in operand b (`regs[rs2]` versus the I immediate) and the legality rule. No per-instruction handler functions. No checks beyond the legality rule in Open Question 3: no rd = 0 test, no explicit shift mask, no result normalisation.

### Trust, integrity and atomicity
- Every input is guest-controlled (the instruction word and register contents) and is fully determined by the decode table; there is no caller-supplied state to trust or distrust.
- Each legal instruction writes exactly one register (`rd`) and nothing else; pc is advanced only by `step()`.
- **Illegal encoding is all-or-nothing:** the legality check comes before the register write, so a raised `IllegalInstructionError` leaves every register and pc unchanged (pc is unchanged anyway because `step()` advances only after the handler returns).

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness (tests only, `tests/rv32i.test.mjs`).** Each case builds `new Bus(4096)`, `new Cpu(bus)`, calls `rv32i(cpu)`, writes the word into `bus.ram` at the pc offset (as `putWord` in cpu.test.mjs does), presets registers, and calls `step()` once. A shared run helper presets every register x1..x31 that the row does not name to a distinct nonzero background value (for example `0x1000 + n`) and, after `step()`, asserts: `regs[rd] === (expected | 0)`; every other register equals its preset; `cpu.pc === pc + 4`. Rows are `{instruction, inputs, expected}` tables. The encoder provides R(funct7, rs2, rs1, funct3, rd, opcode), I(imm, rs1, funct3, rd, opcode) (shifts pass `funct7 << 5 | shamt` as imm) and U(imm20, rd, opcode), returning unsigned words. Unless a row says otherwise, pc is `0x80000000`, rs1 = x2, rs2 = x3, rd = x1. "x2 = v" means `regs[2] = v | 0`.

**Encoder anchor**
- **AC-E1 (1 test).** GIVEN the encoder, THEN it produces exactly `0x00100093` for `addi x1,x0,1`; `0xFFF00093` for `addi x1,x0,-1`; `0x002081B3` for `add x3,x1,x2`; `0x402081B3` for `sub x3,x1,x2`; `0x40315093` for `srai x1,x2,3`; `0x123452B7` for `lui x5,0x12345`. (Tests only, no shipped code.)

**U-type**
- **AC-U1 LUI (2 tests).** WHEN `lui x5,0x12345`, THEN x5 = `0x12345000`. WHEN `lui x31,0xFFFFF`, THEN x31 = `0xFFFFF000` (int32 -4096).
- **AC-U2 AUIPC (2 tests).** Case 1: GIVEN `cpu.pc = 0x80000008` (word at ram offset 8), WHEN `auipc x1,0`, THEN x1 = `0x80000008` and `cpu.pc === 0x8000000C`; WHEN `auipc x2,1` there, THEN x2 = `0x80001008`. Case 2: GIVEN pc `0x80000000`, WHEN `auipc x3,0x80000`, THEN x3 = 0 (wraps); WHEN `auipc x4,0xFFFFF`, THEN x4 = `0x7FFFF000`.

**OP-IMM (0x13)**
- **AC-I1 ADDI (2 tests).** Case 1 table (x2, imm, result): (10, 5, 15); (0, -2048, -2048); (0, 2047, 2047); (0, -1, -1); (`0x7FFFFFFF`, 1, `0x80000000`). Case 2: x2 = 1, imm `0x400` (instruction bit 30 set) gives `0x401`.
- **AC-I2 SLTI/SLTIU (2 tests).** Case 1, SLTI (x2, imm, result): (-5, -4, 1); (-4, -4, 0); (3, -1, 0); (-1, 1, 1); (`0x80000000`, 1, 1). Case 2, SLTIU: (0, 1, 1); (5, 1, 0); (1, -1, 1); (`0x80000000`, -1, 1); (`0xFFFFFFFF`, -1, 0); (`0x80000000`, 1, 0).
- **AC-I3 XORI/ORI/ANDI (2 tests).** Case 1, x2 = 12: XORI 10 gives 6, ORI 10 gives 14, ANDI 10 gives 8. Case 2 (sign extension): x2 = `0x12345678`, XORI -1 gives `0xEDCBA987`; x2 = 0, ORI -2048 gives `0xFFFFF800`; x2 = `0x12345678`, ANDI -1 gives `0x12345678`; x2 = -1, ANDI `0x7FF` gives `0x7FF`.
- **AC-I4 SLLI/SRLI/SRAI (2 tests).** Case 1 (funct7 0): SLLI 1 by 31 gives `0x80000000`; SLLI `0x12345678` by 4 gives `0x23456780`; SRLI `0x80000000` by 31 gives 1; SRLI -16 by 2 gives `0x3FFFFFFC`; SRLI -1 by 0 gives -1. Case 2 (funct7 `0x20`): SRAI -16 by 2 gives -4; SRAI `0x80000000` by 31 gives -1; SRAI `0x7FFFFFF0` by 4 gives `0x07FFFFFF`.

**OP (0x33)**
- **AC-O1 ADD/SUB (2 tests).** Case 1, x2 = 12, x3 = 10: ADD gives 22, SUB gives 2, and SUB with rs1 = x3, rs2 = x2 gives -2. Case 2 (wrap): ADD `0x7FFFFFFF` + 1 gives `0x80000000`; SUB 0 - 1 gives -1; SUB `0x80000000` - 1 gives `0x7FFFFFFF`.
- **AC-O2 SLT/SLTU (2 tests).** Case 1 table (x2, x3, SLT, SLTU): (-1, 1, 1, 0); (1, `0x80000000`, 0, 1); (`0x80000000`, `0x7FFFFFFF`, 1, 0); (7, 7, 0, 0). Case 2 (`snez`): SLTU x1, x0, x3 with x3 = 5 gives 1; with x3 = 0 gives 0.
- **AC-O3 XOR/OR/AND (1 test).** x2 = 12, x3 = 10: XOR 6, OR 14, AND 8. x2 = `0xF0F0F0F0`, x3 = `0xFF00FF00`: XOR `0x0FF00FF0`, OR `0xFFF0FFF0`, AND `0xF000F000`.
- **AC-O4 SLL/SRL/SRA (2 tests).** Case 1 (x2, x3): SLL (1, 31) gives `0x80000000`; SRL (-16, 2) gives `0x3FFFFFFC`; SRA (-16, 2) gives -4. Case 2 (amount uses the low 5 bits of rs2): SLL (1, 33) gives 2; SLL (`0x12345678`, 32) gives `0x12345678`; SRL (-1, `0xFFFFFFE4`) gives `0x0FFFFFFF`; SRA (`0x80000000`, 63) gives -1; SRA (-16, 34) gives -4.

**Register fields and x0**
- **AC-F1 (1 test).** WHEN `sub x31,x30,x29` with x30 = 100, x29 = 7, THEN x31 = 93; WHEN `addi x17,x16,-1` with x16 = 0, THEN x17 = -1; WHEN `lui x16,1`, THEN x16 = `0x1000`. In each, every other register keeps its background value.
- **AC-Z1 rd = x0, one row per family (2 tests).** Case 1 table: `lui x0,0x12345`; `auipc x0,1`; `addi x0,x2,5`; `srai x0,x2,1`; `add x0,x2,x3`; NOP `0x00000013`: THEN nothing throws, `regs[0] === 0`, every other register is unchanged and `cpu.pc` advanced by 4. Case 2: GIVEN `addi x0,x0,-1` at `RAM_BASE` and `add x5,x0,x0` at `RAM_BASE+4`, WHEN `step()` twice, THEN x5 = 0.

**Illegal encodings (each asserts `IllegalInstructionError`, `error.pc` equal to `cpu.pc` before the step, `error.instruction === word`)**
- **AC-X1 OP (2 tests).** Case 1 table at pc `0x80000008`: funct7 `0x01` with funct3 0 (MUL) and 7 (REMU); funct7 `0x20` with funct3 1, 2, 3, 4, 6, 7; funct7 `0x40` funct3 0 (word has bit 31 set); `0x21` funct3 0; `0x02` funct3 5. Case 2: GIVEN x1 = `0x5A5A5A5A` and x2, x3 set, WHEN MUL `0x023100B3` (`R(1,3,2,0,1,0x33)`), THEN it throws, every register (x1 included) is unchanged and `cpu.pc` is unchanged.
- **AC-X2 OP-IMM shifts (2 tests).** Case 1 table: SLLI with funct7 `0x20`, `0x01`, `0x40`; SRLI/SRAI (funct3 5) with funct7 `0x01`, `0x21`, `0x40`, `0x10`. Case 2: GIVEN x1 = `0x5A5A5A5A`, WHEN SLLI x1,x2 with funct7 `0x20`, THEN it throws and every register and `cpu.pc` are unchanged.
- **AC-X3 OP-IMM look-alikes stay legal (1 test).** Through the run helper (x2, imm, result): ADDI (1, 32, 33) (funct7 field `0x01`); ANDI (-1, `0x400`, `0x400`) (funct7 field `0x20`, funct3 7); ORI (0, -1, -1) (funct7 field `0x7F`); SLTI (0, `0x400`, 1) (funct7 field `0x20`, funct3 2). None throws.

**Docs and suite**
- **AC-D1 (reviewer-checked, 0 tests).** `emulator/rv32i.js` and `tests/rv32i.test.mjs` open with a comment explaining the R/I/U formats, sign extension of immediates and two's-complement compares (the issue's learning goal). A comment has no runtime behaviour, so only the reviewer can check it.
- **AC-D2 (reviewer-checked, 0 tests).** `emulator/README.md` and `tests/README.md` each name the new file in one line.
- **AC-P1 (0 new tests).** `make test` in the container passes with `fail 0`; spec 0015's tests, including AC-C4 case 3, pass unmodified.

**Must-redden mutants**
Attribution was checked by applying each mutant to the named rows (shared memory proc-20260902-must-redden-clause-needs-verified-mutant-attribution). "Not" marks a row in the same AC that the mutant survives.

| Mutant | Killed by (case) |
| --- | --- |
| I-imm zero-extended (`i >>> 20`) | I1 case 1 (-2048 and -1 rows); I2 SLTI (3, -1), SLTIU (1, -1) and (`0x80000000`, -1); I3 case 2 first three rows. *Not* ANDI (-1, `0x7FF`): positive imm |
| SLTU/SLTIU compare signed | O2 case 1 rows 1, 2 and 3; I2 SLTIU (1, -1) and (`0x80000000`, 1). *Not* SLTIU (`0x80000000`, -1) or (`0xFFFFFFFF`, -1): same answer signed |
| SLT/SLTI compare unsigned | O2 case 1 rows 1, 2 and 3; I2 SLTI (3, -1), (-1, 1) and (`0x80000000`, 1). *Not* SLTI (-5, -4): same order either way |
| rs1 and rs2 swapped in OP | O1 case 1 (2 versus -2); O2 case 1 rows 1 to 3; O4 case 1 SLL (31 << 1 = 62) |
| Bit 30 ignored in OP (no SUB, no SRA) | O1 case 1 SUB (gives 22); O4 case 1 SRA (gives `0x3FFFFFFC`) |
| funct3 5 always arithmetic | O4 case 1 SRL; I4 case 1 SRLI rows 3 and 4. *Not* SRLI (-1, 0) |
| SRAI treated as SRLI | I4 case 2 rows 1 and 2. *Not* row 3 (positive value) |
| Bit 30 applied to ADDI (ADDI subtracts) | I1 case 2 (1 - `0x400`); I1 case 1 (-2048) and (-1) rows, since a negative imm sets bit 30 |
| OP shift amount from the rs2 field (3), not `regs[rs2]` | O4 case 1 all three rows (amount 3 versus 31 or 2); O4 case 2 every row |
| "Amount above 31 gives 0" guard | O4 case 2 every row |
| "Amount above 31 gives sign fill" guard on SRA | O4 case 2 SRA (-16, 34): -1 versus -4. *Not* SRA (`0x80000000`, 63) |
| OP-IMM reads `regs[rs2]` instead of the immediate | I1 case 1 row 1 (reads x5's background value); every I table |
| ALU table entries swapped (XOR/OR/AND, SLT/SLTU) | I3 case 1; O3 (6, 14, 8 are distinct); O2 case 1 |
| LUI keeps the low 12 bits, or omits `<< 12` | U1 both cases |
| AUIPC uses pc + 4 | U2 case 1 (`0x8000000C`, `0x8000100C`) and case 2 |
| AUIPC uses `RAM_BASE` instead of pc | U2 case 1 only (case 2 runs at `RAM_BASE`) |
| AUIPC ignores pc (acts as LUI) | U2 both cases |
| rd/rs1/rs2 field masked to 4 bits or shifted wrongly | F1 (x31, x30, x29, x17, x16); the harness "other registers unchanged" in every row |
| OP accepts every funct7 (no legality check) | X1 case 1 every row; X1 case 2 |
| OP accepts funct7 `0x01` (M extension early) | X1 case 1 MUL and REMU rows |
| OP accepts funct7 `0x20` for any funct3 | X1 case 1 funct3 1, 2, 3, 4, 6, 7 rows |
| Legality reads only bit 30 (other funct7 bits ignored) | X1 `0x01`, `0x40`, `0x21`, `0x02` rows; X2 `0x01`, `0x21`, `0x40`, `0x10` rows. *Not* X1 `0x20` rows or X2 SLLI `0x20` (bit 30 alone already rejects them) |
| SLLI accepts funct7 `0x20` | X2 case 1 SLLI `0x20` row; X2 case 2 |
| OP-IMM shift legality skipped | X2 case 1 every row |
| OP's funct7 rule applied to non-shift OP-IMM | X3 every row throws; I1 case 1 (-1) and (-2048) rows; I3 case 2 first three rows |
| Write before the legality check | X1 case 2 and X2 case 2 (`0x5A5A5A5A` sentinel in x1) |
| Error carries pc + 4 | X1 case 1 every row (`error.pc` at `0x80000008`) |
| Error carries a signed word (`i \| 0`) | X1 case 1 funct7 `0x40` row only (the one word with bit 31 set); X2 SLLI/SRxI `0x40` rows |
| Extra write to another register | the harness "other registers unchanged" in every row |

Equivalent mutants (not test gaps): removing an explicit `& 31` on shift amounts (JS masks) and removing `| 0` or boolean-to-number conversion on results (the `Int32Array` store does both); see Open Questions 4 and 5.

Planned tests: 28 (E1 1, U1 2, U2 2, I1 2, I2 2, I3 2, I4 2, O1 2, O2 2, O3 1, O4 2, F1 1, Z1 2, X1 2, X2 2, X3 1), all behavioural through `step()`, none a pin.

## Out of Scope
- Loads, stores, branches, JAL/JALR, FENCE, ECALL/EBREAK and CSRs, and the M, A and C extensions (OP `funct7 = 0x01` stays illegal until Milestone 3).
- Traps as guest-visible state: an illegal encoding throws the existing JS error, as in spec 0015.
- Running the official riscv-tests programs (the Milestone 2 "done when" needs loads, stores and branches first).
- Any change to `cpu.js` or `memory.js`, an auto-registering `Cpu`, or a disassembler (Inspector, Milestone 4).
- Asserting that other opcodes stay unregistered (later slices register them; spec 0015 AC-C4 already covers unknown opcodes).

Non-functional constraints: `emulator/rv32i.js` stays browser-safe (no Node APIs); comments explain why; the file stays far under 500 lines; no build outputs are committed.

## Size impact
Measured as in spec 0015: source with comments and whitespace stripped, before name mangling, which overstates the shipped size because descriptive local names vanish (local memory proc-20261121-implementer-docker-hook-and-size-measure). Budget: 12 KiB = 12,288 bytes.

| Item | Estimate |
| --- | --- |
| `rv32i.js`, stripped, readable names | about 0.8 to 1.0 KB |
| `rv32i.js`, mangled (compact sketch: one 8-entry ALU table, one handler factory for OP/OP-IMM, two one-line U handlers, one combined legality test) | about 0.5 to 0.6 KB, about 5% of budget |
| Emulator total after this slice, mangled | about 1.9 KB (#15's about 1.3 KB plus this), about 15% of budget |

A stripped `rv32i.js` materially above about 1.1 KB (readable names) is a bloat finding for the reviewer: it means per-instruction handlers, a separate OP-IMM table, explicit shift masks, rd = 0 checks or result normalisation that the semantics above make unnecessary.

Cut first if the budget gets tight (each removes an AC, so it needs an owner-approved spec change): the legality checks (AC-X1, AC-X2 and the write-before-check rows), roughly 60 to 80 bytes mangled. Compilers never emit those encodings, so this is the only cut that cannot affect booting; the M-extension slice will revisit OP's funct7 handling anyway.

## Review tier
`standard`: first real instruction semantics and a new decode/legality contract that later RV32I and M slices build on.
