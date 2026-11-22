# 0017 RV32I loads and stores: LB, LH, LW, LBU, LHU, SB, SH, SW (#17)

## Summary
This slice adds the eight RV32I memory instructions in two opcode families: LOAD (0x03, I-type: LB, LH, LW, LBU, LHU) and STORE (0x23, S-type: SB, SH, SW). `rv32i(cpu)` in `emulator/rv32i.js` registers handlers for both, next to the four families from #16. The effective address is `regs[rs1]` plus a sign-extended 12-bit offset, wrapping modulo 2^32. Loads read 1, 2 or 4 bytes through the `Bus` and sign- or zero-extend them into `rd`. Stores write the low 1, 2 or 4 bytes of `regs[rs2]`. The S-type offset is split across bits 31:25 and 11:7. Misaligned accesses are allowed and just work, because the Bus already moves bytes one at a time in little-endian order at any address. A Bus fault (`MemoryAccessError`) propagates unchanged and changes nothing. Reserved `funct3` values throw `IllegalInstructionError` before any memory access. Tests go in a new `tests/rv32i-mem.test.mjs` and run every case through `cpu.step()` with a real `Bus`.

## Assumptions & Open Questions
Defaults applied; the owner may object to any.
1. **Misaligned accesses are allowed (owner default).** A load or store at any byte address inside RAM (or inside one device) succeeds, with the same little-endian byte order as an aligned one. No alignment check and no trap: the RISC-V spec lets an execution environment support misaligned accesses fully, and the Bus already does it with no extra code. Milestone 3 (traps) may revisit this. A misaligned access that straddles the end of RAM is a Bus fault like any other straddle (spec 0015 AC-M9). [ASSUMPTION] Nobody has checked whether mini-rv32ima traps on misaligned accesses. Allowing them does everything a trapping machine does and more, so a kernel that boots on a trapping machine also boots here.
2. **Bus faults propagate unchanged (owner default).** A `MemoryAccessError` thrown by the Bus reaches the caller of `step()` with its `address` (the wrapped, unsigned effective address) and `kind` (`'load'` or `'store'`). A failed load leaves every register (including `rd`) and `pc` unchanged. A failed store writes no byte, because the Bus checks the whole range before writing (spec 0015). Milestone 3 will turn these errors into access-fault traps, with `mtval` set to the address.
3. **Address wraps modulo 2^32 (owner default).** `regs[rs1] + offset` may fall outside int32 or uint32 as a JS Number. The Bus normalises every address with `>>> 0`, so no `| 0` or `>>> 0` is needed in `rv32i.js`, and adding one would be an equivalent mutant.
4. **rd = x0 (owner default).** A load into x0 still performs the access, so it can still fault (the RISC-V spec requires this). The value is dropped because `step()` re-zeroes x0. No rd = 0 check.
5. **Reserved `funct3` (owner default).** LOAD `funct3` 3, 6 and 7 (LD, LWU and an unused value, none of them in RV32I) and STORE `funct3` 3 to 7 throw `IllegalInstructionError(cpu.pc, word)` before any Bus call. So they never fault on memory and never write anything.
6. **Calling `bus.go` directly ([ASSUMPTION], size).** `Bus.go(addr, size, value)` is the single access path the Bus already has (a load when `value` is undefined). The `load8`/`store32` names are thin wrappers around it. `rv32i.js` may call `cpu.bus.go(addr, 1 << (funct3 & 3)[, value])` instead of choosing one of six named methods, which saves about 20 to 30 mangled bytes. If it does, the comment above `go` in `memory.js` gains one line naming that caller. This is a comment-only change that costs nothing in the shipped file. The owner may object, in which case use the named methods. Tests never call `go`.
7. **Supersedes 0016's "and nothing else".** Spec 0016 said `rv32i(cpu)` registers exactly four opcodes. It now registers six (0x13, 0x17, 0x33, 0x37, 0x03, 0x23). No 0016 test asserts the other opcodes stay unregistered (0016 Out of Scope), and spec 0015 AC-C4 case 3 uses a fresh `Cpu` without `rv32i`, so both suites pass unmodified.
8. **Devices.** Loads and stores reach device regions through the same Bus call, but memory-mapped devices are Milestone 3, so they are not tested here.

## Data Model Delta
Artifacts added: `tests/rv32i-mem.test.mjs`. Changed: `emulator/rv32i.js` (two more opcodes registered, plus header comment), `emulator/README.md` and `tests/README.md` (one line each), and optionally a one-line comment in `memory.js` (Open Question 6). `cpu.js`, the existing tests and the Makefile are unchanged. The new tests go in their own file because `tests/rv32i.test.mjs` is already 336 lines and this slice would push it past 500. `rv32i.js` stays far below 500 lines. PROJECT.md has no pin registry or baselined units, so there is nothing to mark.

### `emulator/rv32i.js` export (unchanged signature)
- `rv32i(cpu)`: registers handlers for opcodes `0x13`, `0x17`, `0x33`, `0x37`, `0x03` and `0x23`. Returns `undefined` (not asserted).

### Decoding (unsigned word `w` from `step()`)
| Field | Bits | Notes |
| --- | --- | --- |
| rd (loads) | 11:7 | destination |
| funct3 | 14:12 | bits 1:0 give the width `1 << (funct3 & 3)`; bit 2 means zero-extend (loads only) |
| rs1 | 19:15 | base address register |
| rs2 (stores) | 24:20 | value register |
| I-imm (loads) | 31:20 | sign-extended from bit 31, range -2048..2047 |
| S-imm (stores) | 31:25 then 11:7 | imm[11:5] = w[31:25], imm[4:0] = w[11:7]; sign-extended from bit 31 |

### Semantics (address `a = regs[rs1] + imm`, wrapped modulo 2^32 by the Bus)
| funct3 | LOAD 0x03 | STORE 0x23 |
| --- | --- | --- |
| 0 | LB: 1 byte, sign-extended from bit 7 | SB: low 8 bits of `regs[rs2]` |
| 1 | LH: 2 bytes, sign-extended from bit 15 | SH: low 16 bits |
| 2 | LW: 4 bytes | SW: all 32 bits |
| 3 | illegal | illegal |
| 4 | LBU: 1 byte, zero-extended | illegal |
| 5 | LHU: 2 bytes, zero-extended | illegal |
| 6, 7 | illegal | illegal |
- Byte order is little-endian: the Bus puts byte 0 at the lowest address. `rv32i.js` passes the width and nothing else, and must not reorder bytes itself.
- A store writes no register: the S-type `rd` field is imm[4:0].
- **Design guidance (size, not API).** Use one handler for both opcodes, selected by opcode bit 5 (`w & 32`, set only for STORE 0x23). This is the same convention #16's `arith` uses for OP versus OP-IMM, and `upper` for LUI versus AUIPC. The shared handler should do one legality test, one address computation (choosing the I or S immediate), one Bus call, and for loads a sign or zero extension. No per-instruction functions, no alignment check, no rd = 0 check, no try/catch, and no address normalisation. Loads may extend with a shift pair, and JS shift amounts are taken mod 32, so `v << -8*n >> -8*n` works for n = 1, 2 and 4. Writing the result into the `Int32Array` wraps an unsigned LW result for free.

### Trust, integrity and atomicity
- Every input is guest-controlled (the word, register and memory contents) and fully set by the tables above. There is no external caller state to trust.
- **A load is all-or-nothing:** `rd` is written only after the Bus call returns. A fault or an illegal word leaves every register and `pc` unchanged.
- **A store is all-or-nothing:** it makes exactly one Bus call for the whole width. The Bus checks the full range before writing, so a straddling store writes no byte. Splitting a store into several Bus calls (for example a byte loop) is a spec violation (AC-F2).
- **Legality comes before access:** an illegal `funct3` throws before the Bus is called, so it neither faults nor writes.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness (tests only, `tests/rv32i-mem.test.mjs`).**
- **Setup.** Each case builds `new Bus(4096)` and `new Cpu(bus)`, then calls `rv32i(cpu)`. It sets `cpu.pc = RAM_BASE + 0x400` and writes the word (or program) into `bus.ram` at offset 0x400 directly, as `putWord` does. It presets x1..x31 to background values `0x1000 + n` unless the row names them, and presets data bytes by writing `bus.ram` directly, not through the CPU.
- **Names.** `A = RAM_BASE + 0x100` (load data), `C = RAM_BASE + 0x200` (store target), `B = RAM_BASE + 0x800` (S-imm base) and `E = RAM_BASE + 0x1000` (end of RAM). Every store case first fills `ram[0x1F0..0x21F]` with `0xAA` sentinels. Unless a row says otherwise, rs1 = x2, rs2 = x3 and rd = x1.
- **Load check.** After one `step()`: `regs[rd] === (want | 0)`, every other register is unchanged, `regs[0] === 0` and `cpu.pc === pc + 4`.
- **Store check.** After one `step()`: no register changed, `cpu.pc === pc + 4`, the listed bytes hold the listed values, and every other byte of `bus.ram` equals its value before the step.
- **Fault check.** `step()` throws the named error type with the named fields. Afterwards every register and `cpu.pc` are unchanged and `bus.ram` equals its value before the step.
- **Encoder.** Tests reuse an I encoder (as in #16) and add `S(imm, rs2, rs1, funct3, opcode)`, which returns unsigned words.

**Encoder anchor**
- **AC-E1 (1 test).** The encoders produce exactly `0x00012083` for `lw x1,0(x2)`, `0xFFF10083` for `lb x1,-1(x2)`, `0x00014083` for `lbu x1,0(x2)`, `0x00112023` for `sw x1,0(x2)`, `0x00112623` for `sw x1,12(x2)`, `0xFE310FA3` for `sb x3,-1(x2)` and `0x7E311023` for `sh x3,2016(x2)`. All seven were worked out by hand from the specification's bit layout. Tests only; no shipped code.

**Loads: width and signedness**
- **AC-L1 LB/LBU (1 test).** With `ram[A..A+4] = 80 7F FF 01 AA` and x2 = A, rows are (offset, LB, LBU): (0, -128, `0x80`), (1, `0x7F`, `0x7F`), (2, -1, `0xFF`), (3, 1, 1).
- **AC-L2 LH/LHU (1 test).** With `ram[A..A+9] = 00 80 FF 7F FF FF 34 12 AA AA` and x2 = A, rows are (offset, LH, LHU): (0, `0xFFFF8000`, `0x8000`), (2, `0x7FFF`, `0x7FFF`), (4, -1, `0xFFFF`), (6, `0x1234`, `0x1234`).
- **AC-L3 LW (1 test).** With `ram[A..A+11] = 78 56 34 12 00 00 00 80 FF FF FF FF` and x2 = A: LW at 0 gives `0x12345678`, at 4 gives `0x80000000` and at 8 gives -1.
- **AC-L4 load offsets (1 test).** With `ram[A..A+3] = 78 56 34 12` and `ram[0x7FF] = 0xE7`: `lw x1,-16(x2)` with x2 = A + 0x10 gives `0x12345678`; `lhu x1,-2048(x2)` with x2 = `RAM_BASE + 0x900` gives `0x5678`; `lbu x1,2047(x2)` with x2 = `RAM_BASE` gives `0xE7`.
- **AC-L5 accesses that end exactly at the end of RAM succeed (1 test).** With `ram[0xFFC..0xFFF] = 12 34 FE 80`: LB at E-1 gives -128, LBU at E-1 gives `0x80`, LH at E-2 gives `0xFFFF80FE`, LHU at E-2 gives `0x80FE` and LW at E-4 gives `0x80FE3412`.

**Stores: S-immediate, width and truncation**
- **AC-S1 S-imm split (1 test).** With x2 = B and x3 = `0x5A`, each `sb x3,off(x2)` writes `0x5A` at exactly one RAM offset and nothing else changes. Rows are (off, RAM offset): (0, `0x800`), (31, `0x81F`) where only imm[4:0] is set, (2016, `0xFE0`) where only imm[11:5] is set, (-2048, `0x000`), (-1, `0x7FF`) and (2047, `0xFFF`).
- **AC-S2 widths and a negative value (1 test).** x2 = C and x3 = `0xF1E2D3C4`, a negative int32. SB writes only `ram[C] = C4`. SH writes only `ram[C..C+1] = C4 D3`. SW writes only `ram[C..C+3] = C4 D3 E2 F1`. In each row `ram[C-1]` and the byte after the written bytes stay `0xAA`.

**Endianness through the Bus**
- **AC-N1 SW then byte loads (1 test).** GIVEN x2 = C, x3 = `0x12345678` and a seven-word program at pc: `sw x3,0(x2)`, `lb x4,0(x2)`, `lb x5,1(x2)`, `lb x6,2(x2)`, `lb x7,3(x2)`, `lhu x8,2(x2)`, `lw x9,0(x2)`. WHEN `step()` runs 7 times, THEN `ram[C..C+3] = 78 56 34 12`, x4 = `0x78`, x5 = `0x56`, x6 = `0x34`, x7 = `0x12`, x8 = `0x1234`, x9 = `0x12345678` and `cpu.pc === RAM_BASE + 0x41C`.

**Misaligned accesses (allowed)**
- **AC-M1 misaligned loads (1 test).** With `ram[A..A+8] = 11 22 33 44 55 66 77 88 99` and x2 = A, rows are (op, offset, want): (LW, 1, `0x55443322`), (LW, 2, `0x66554433`), (LW, 3, `0x77665544`), (LH, 1, `0x3322`), (LHU, 3, `0x5544`), (LH, 7, `0xFFFF9988`). None throws.
- **AC-M2 misaligned stores (1 test).** With x2 = C and x3 = `0xA1B2C3D4`: SW at offset 1 writes only `ram[C+1..C+4] = D4 C3 B2 A1`; SW at offset 2 writes only `ram[C+2..C+5]` with the same bytes; SH at offset 1 writes only `ram[C+1..C+2] = D4 C3`. The neighbouring bytes stay `0xAA`.

**Address wrap**
- **AC-W1 wrap that lands in RAM (1 test).** With `ram[0x100] = 0xC3`: `lbu x1,0x101(x2)` with x2 = `0x7FFFFFFF` gives `0xC3`, an address of `0x80000100` that crosses the int32 sign boundary. `sb x3,0x201(x2)` with x2 = `0x7FFFFFFF` and x3 = `0x1E` writes only `ram[0x200] = 0x1E`.
- **AC-W2 wrap that lands outside RAM (1 test, fault check).** Each row throws `MemoryAccessError` with `kind === 'load'` and the given `address`: `lb x1,-1(x2)` with x2 = `0x80000000` gives `0x7FFFFFFF`; `lb x1,1(x2)` with x2 = -1 gives `0` (not `2**32`); `lw x1,-2048(x0)` gives `0xFFFFF800`. In each row x1 holds the sentinel `0x5A5A5A5A` and keeps it.

**Bus faults**
- **AC-F1 failed load (1 test, fault check).** With x1 = `0x5A5A5A5A`: `lw x1,0(x2)` with x2 = E-2 (straddles the end) throws `MemoryAccessError` with `address === E-2` and `kind === 'load'`. `lbu x1,0(x2)` with x2 = E throws with `address === E`. Neither error is an `IllegalInstructionError`, and in both x1 still holds `0x5A5A5A5A`.
- **AC-F2 failed store writes nothing (1 test, fault check).** With `ram[0xFF8..0xFFF] = AA` and x3 = -1: `sw x3,0(x2)` with x2 = E-2 throws `MemoryAccessError` with `address === E-2` and `kind === 'store'`. `sh x3,1(x2)` with x2 = E-2 (address E-1) throws with `address === E-1`. In both, every byte of `bus.ram` is unchanged.

**rd = x0**
- **AC-Z1 (2 tests).** Case 1: `lw x0,0(x2)` with x2 = A (data `78 56 34 12`) does not throw, `regs[0] === 0`, every other register is unchanged and `cpu.pc` advances by 4. Case 2: `lb x0,0(x2)` with x2 = 0 throws `MemoryAccessError` with `address === 0`, and `cpu.pc` is unchanged.

**Register fields**
- **AC-R1 (1 test).** With `ram[A..A+3] = 78 56 34 12`: `lw x31,0(x30)` with x30 = A gives x31 = `0x12345678`; `lbu x17,3(x16)` with x16 = A gives x17 = `0x12`; `lw x2,0(x2)` with x2 = A gives x2 = `0x12345678` (rd equals rs1, so the address uses the old value). With x28 = C + 4 and x29 = `0x0BADF00D`, `sw x29,-4(x28)` writes only `ram[C..C+3] = 0D F0 AD 0B`. In every row all other registers keep their values.

**Illegal encodings (each asserts `IllegalInstructionError`, `error.pc === RAM_BASE + 0x400`, `error.instruction === word`, and the fault check)**
- **AC-X1 LOAD funct3 3, 6, 7 (1 test).** With x1 = `0x5A5A5A5A` and x2 = A (a valid address), rows are: funct3 3, 6 and 7 at offset 0; funct3 6 at offset -1, a word with bit 31 set (x2 = A + 1); and funct3 3 with x2 = 0, where the error must be `IllegalInstructionError`, not `MemoryAccessError`.
- **AC-X2 STORE funct3 3 to 7 (1 test).** With x2 = C and x3 = -1, rows are: funct3 3, 4, 5, 6 and 7 at offset 0, where all sentinel bytes stay `0xAA`; funct3 4 at offset -1, a word with bit 31 set (x2 = C + 1); and funct3 5 with x2 = 0, where the error must be `IllegalInstructionError`.

**Docs and suite**
- **AC-D1 (reviewer-checked, 0 tests).** The header comment of `emulator/rv32i.js` and of `tests/rv32i-mem.test.mjs` covers the S-type layout and why its immediate is split (rs1, rs2 and funct3 stay where every other format puts them), sign versus zero extension, little-endian byte order, and the misaligned decision with its Milestone 3 revisit. This is the issue's learning goal. Only the reviewer can check comments.
- **AC-D2 (reviewer-checked, 0 tests).** The `emulator/README.md` line for `rv32i.js` names loads and stores and states "misaligned allowed". `tests/README.md` names `rv32i-mem.test.mjs` in one line.
- **AC-P1 (0 new tests).** `make test` in the container passes with `fail 0`. The tests for specs 0015 and 0016 pass unmodified.

**Must-redden mutants**
Attribution was checked by applying each mutant to the named rows (shared memory proc-20260902-must-redden-clause-needs-verified-mutant-attribution). Mutants were also checked against JS shift and `Int32Array` semantics (proc-20260919-must-redden-clause-needs-target-language-truthiness-check). "Not" marks a row in the same AC that the mutant survives.

| Mutant | Killed by (case) |
| --- | --- |
| LB/LH zero-extend | L1 offsets 0 and 2 (LB); L2 offsets 0 and 4 (LH); L5 LB and LH; M1 (LH, 7). *Not* L1 offsets 1 and 3, L2 offsets 2 and 6 |
| LBU/LHU sign-extend (bit 2 of funct3 ignored) | L1 offsets 0 and 2 (LBU); L2 offsets 0 and 4 (LHU); L5 LBU and LHU |
| Sign bit taken from the wrong width (byte from bit 15, half from bit 7) | L1 LB offsets 0 and 2; L2 LH offsets 0, 2 and 6 |
| Width always 4 (funct3 ignored for size) | L1 LBU offset 0 (`0x01FF7F80`); L5 LB, LBU, LH and LHU (fault at the end of RAM); S2 SB and SH rows. *Not* L1 LB rows (the shift pair drops the extra bytes) |
| Width off by one step (`2 << f`) | L5 every non-LW row; S2 SB row (writes 2 bytes) |
| All loads act as LW | L1, L2 every row |
| Bytes reordered in `rv32i.js` (big-endian assembly) | L2 offsets 0, 2 and 6; L3 rows 0 and 4; N1 x4 to x7; S2 SH and SW rows |
| Address rounded down to the width | M1 and M2 every row |
| Misaligned access throws | M1 and M2 every row |
| I-imm zero-extended | L4 offsets -16 and -2048 (fault); W2 rows 1 (no fault at `0x80000FFF`) and 3 (address `0x800`). *Not* L4 offset 2047, W2 row 2 |
| Loads decode the S-imm | L1 offset 0 rows (S-imm = rd field 1); L4 every row |
| Stores decode the I-imm | S1 every row (I field low bits = rs2 = 3) |
| S-imm drops imm[4:0] | S1 offsets 31, -1 and 2047. *Not* 0, 2016, -2048 |
| S-imm drops imm[11:5] | S1 offsets 2016, -2048, -1 and 2047. *Not* 0, 31 |
| S-imm high part zero-extended | S1 offsets -2048 and -1 (fault). *Not* the positive rows |
| Store value from `regs[rs1]` | S1 every row (low byte of B is `0x00`); S2 every row |
| Store value from the rd field (imm[4:0]) | S1 every row (x0, or x31 = `0x101F`) |
| Store also writes `regs[rd field]` | S1 offsets 31, -1 and 2047 (x31 changes). *Not* rows where imm[4:0] = 0 (x0 is re-zeroed) |
| Store split into bottom-up byte writes | F2 both rows (bytes before the end get written). *Not* a top-down byte loop, which faults on its first byte |
| rd written before the access, or cleared on fault | F1 both rows; W2 every row (`0x5A5A5A5A` sentinel) |
| Fault caught or turned into another error | F1 (`instanceof MemoryAccessError`, no `IllegalInstructionError`); W2; Z1 case 2 |
| Bypassing the Bus (indexing `bus.ram` directly) | W2 every row and F1 (no fault); Z1 case 2 |
| Load skipped when rd = 0 | Z1 case 2 (no fault) |
| Register fields masked to 4 bits | R1 (x31, x30, x29, x28, x17, x16); the harness "other registers unchanged" check |
| Store passes no value (acts as a load) | S1, S2 every row (nothing written) |
| No LOAD legality check | X1 every row |
| LOAD legality rejects only funct3 3 | X1 rows for funct3 6 and 7 |
| STORE rule applied to LOAD (rejects 4, 5) | L1 and L2 LBU/LHU rows throw |
| LOAD rule applied to STORE (accepts 4, 5) | X2 rows for funct3 4 and 5 (sentinels overwritten, no throw) |
| Legality checked after the Bus call | X1 and X2 rows with x2 = 0 (`MemoryAccessError` first) |
| Error carries pc + 4 or a signed word | X1 and X2 every row (pc); X1 and X2 offset -1 rows only (bit 31) |

Equivalent mutants (not test gaps): adding `| 0` or `>>> 0` to the address, reading `regs[rs1] >>> 0` (the Bus applies `>>> 0` anyway), sign- versus zero-extending LW (the `Int32Array` store wraps), and skipping only the write (not the access) when rd = 0 (`step()` re-zeroes x0). W1 kills no realistic mutant of the current design. It is a regression guard for a future fast path that bypasses the Bus. W2 rows 1 and 2 do kill the bypass mutant.

Planned tests: 21 (E1 1, L1 1, L2 1, L3 1, L4 1, L5 1, S1 1, S2 1, N1 1, M1 1, M2 1, W1 1, W2 1, F1 1, F2 1, Z1 2, R1 1, X1 1, X2 1, plus 0 for D1, D2 and P1). All are behavioural through `step()`; none is a pin.

## Out of Scope
- Branches, JAL/JALR, FENCE, ECALL/EBREAK and CSRs, and the M, A and C extensions.
- Alignment traps and access-fault traps as guest-visible state (Milestone 3). Faults stay JS errors here.
- Memory-mapped devices through loads and stores (Milestone 3). The path exists but is not tested.
- Any change to `cpu.js`, to `memory.js` behaviour, or to the Bus API.
- A test-shared helper module. Duplicating `putWord`/`setup` in the new test file is fine, and extracting a shared module is a separate refactor if wanted.

Non-functional constraints: `rv32i.js` stays browser-safe (no Node APIs); comments explain why; no build outputs are committed.

## Size impact
Measured as in 0016: stripped source (no comments or whitespace), before mangling, which overstates the shipped size (local memory proc-20261121-implementer-docker-hook-and-size-measure). Budget: 12 KiB = 12,288 bytes.

| Item | Estimate |
| --- | --- |
| `rv32i.js` growth, stripped, readable names | about 0.35 to 0.5 KB |
| `rv32i.js` growth, mangled (one shared handler: one legality test, I/S immediate select, one `bus.go` call, shift-pair extension, plus 2 `register` calls) | about 0.2 to 0.3 KB, about 2% of budget |
| Emulator total after this slice, mangled | about 2.1 to 2.2 KB, about 18% of budget |

Bloat line: stripped growth of `rv32i.js` materially above about 0.55 KB (readable names) is a reviewer finding. It means one of these: separate load and store handlers with duplicated decode, per-instruction or per-width functions, a six-way method choice instead of a width, an alignment check, an rd = 0 check, a try/catch, or explicit address normalisation.

Cut first if the budget gets tight (each cut removes an AC, so it needs an owner-approved spec change): the reserved-`funct3` legality test (AC-X1, AC-X2), about 30 to 40 mangled bytes. Compilers never emit those words.

## Size freedom
The only API is the `rv32i` export and the observable behaviour through `cpu.step()`. Everything else is the implementer's choice, in the most compact correct form: one handler or two, how legality is expressed, how the I or S immediate is selected, sign extension by shift pair or otherwise, and `bus.go` versus the named Bus methods (Open Question 6). Tests observe only registers, `pc`, `bus.ram` bytes, and the thrown error's type and its `pc`/`instruction` or `address`/`kind` fields. No test may import anything else from `rv32i.js`, inspect `cpu.handlers`, spy on Bus methods, or count Bus calls.

## Review tier
`standard`: a new write path into guest memory, with all-or-nothing and ordering rules (legality before access, fault before write) that traps in Milestone 3 build on.
