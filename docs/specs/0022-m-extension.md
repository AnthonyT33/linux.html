# 0022 M extension: MUL, MULH, MULHSU, MULHU, DIV, DIVU, REM, REMU (#23)

## Summary
Adds the eight RV32M ops. They are OP (0x33) words with funct7 = 0x01, and funct3 selects the op. **Placement (decided): extend `emulator/rv32i.js`.** The M ops share `arith`'s opcode, its R decode and its single `regs[rd]` write. `arith`'s legality check has to change anyway, because it rejects funct7 1 today. A separate module would add an export, an import, a wrapper chaining the saved 0x33 handler, and a second decode (about 40 to 60 B more), and it would still touch `rv32i.js`. The official `rv32um-p-*` tests join the riscv-tests harness. Tests come first.

## Assumptions & Open Questions
Defaults applied; the owner may object.
1. **Placement and name.** The export stays `rv32i(cpu)`, which now registers RV32IM. A rename saves 0 B and would touch every test import.
2. **High word (decided).** `hi = Math.round((a*b - lo) / 2**32)`, where `lo = Math.imul(a,b) >>> 0`. The operands are int32 or `>>> 0`, as each op requires. Exactness: |P| < 2^64, so the double `a*b` is off by at most 2^10 and the subtraction adds at most 2^10 more. After the exact divide by 2^32 the error is under 2^-21, so rounding gives the exact `hi`. One helper serves MULH(a,b), MULHSU(a,b>>>0) and MULHU(a>>>0,b>>>0). Rejected: BigInt (an allocation per call, slow, about 35 B per op) and a 16-bit split with sign fixups (larger).
3. **Division needs no `| 0`.** The Int32Array store applies ToInt32, which truncates toward zero and wraps 2^31 to -2^31, so DIV overflow = 0x80000000 comes free. REM overflow is JS `-0`, stored as 0. A double quotient of two int32 values never rounds across an integer. The only special case is a zero divisor: DIV and DIVU give -1, REM and REMU give the dividend, and nothing traps (the ISA decision; software tests for zero with one branch).
4. **rv32um layout [ASSUMPTION].** At the pinned commit, `isa/rv32um/Makefrag` is expected to list `rv32um_sc_tests` = div divu mul mulh mulhsu mulhu rem remu. It is not known whether each `rv32um/X.S` includes an `rv64um` twin. Rule: the implementer reads each fetched `rv32um/*.S` and adds to SHA256SUMS every file it includes, beyond `riscv_test.h` and `test_macros.h`. If the name count differs, the implementer reports it, and the actual Makefrag decides. PINS is unchanged.
5. **One `-march` (decided).** Both suites build with `rv32im_zicsr_zifencei`. rv32ui has no M ops, and A/F/D/C are still rejected at build time.
6. **Mutation check:** "DIV by zero gives 0" (AC-T1).

## Data Model Delta
No pin registry or baselined units.

| File | Change | Owner |
| --- | --- | --- |
| `emulator/rv32i.js` | M ops in the OP path; legality admits funct7 0x01 for OP only; header comment | implementer |
| `emulator/README.md` | names the M ops | implementer |
| `tools/riscv-tests.sh` | loops over suites `rv32ui rv32um`: parses `<suite>_sc_tests` from `isa/<suite>/Makefrag` and builds `<suite>-p-<name>` from `isa/<suite>/<name>.S`; the "no names" error names the suite; `-march` per OQ5 | implementer |
| `tools/riscv-tests/SHA256SUMS` | adds `isa/rv32um/Makefrag`, each `isa/rv32um/<name>.S`, and their includes (OQ4); hashes from the first fetch, cross-checked against git blob SHA-1 (0020 OQ6). The CI cache key hashes this file, so the cache invalidates on its own | implementer |
| `Makefile` | `riscv-tests` help text says "rv32ui and rv32um" | implementer |
| `tests/rv32m.test.mjs` | new file (`rv32i.test.mjs` is already 336 lines) | test-writer |
| `tests/rv32i.test.mjs` | flips the two tests that treat M as illegal (AC-F1) | test-writer |
| `tests/riscv-tests.test.mjs` | a list of suites; each suite gets its own Makefrag path, names regex `^<suite>_sc_tests\s*=`, ELF name `<suite>-p-<name>`, needs-build rule (missing Makefrag: fail in the container, skip on the host) and SHA256SUMS cross-check; placeholder titles name the suite | test-writer |
| `tests/riscv-tests-test.sh` | required paths add `isa/rv32um/Makefrag`; `mkcache` writes a stand-in rv32um Makefrag listing `mul`; the build check also expects `rv32um/mul.S` and `rv32um-p-mul` in the compiler log; the twin check stays rv32ui-only | test-writer |
| `tests/README.md`, `tools/README.md` | one line each | test-writer |

Semantics: `a = regs[rs1]`, `b = regs[rs2]` (int32), `u(x) = x >>> 0`.

| funct3 | Op | rd |
| --- | --- | --- |
| 0 | MUL | low 32 bits of a·b |
| 1 / 2 / 3 | MULH / MULHSU / MULHU | high 32 bits of a·b / a·u(b) / u(a)·u(b) |
| 4 / 5 | DIV / DIVU | b = 0 gives -1; otherwise trunc(a/b) / trunc(u(a)/u(b)); 0x80000000 / -1 = 0x80000000 |
| 6 / 7 | REM / REMU | b = 0 gives a; otherwise the remainder, sign of the dividend / u(a) mod u(b); 0x80000000 rem -1 = 0 |

**Legality.** OP funct7 must be 0x00, 0x01, or 0x20 with funct3 0 or 5. OP-IMM is unchanged: funct7 0x01 in a shift is illegal, and in a non-shift those bits are just immediate bits. The check runs before the write. Both sources are read before rd is written. One register changes and no memory is touched, so each op is atomic by construction. All inputs are guest-controlled and fully defined above; there is no trust boundary.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness (`tests/rv32m.test.mjs`).**
- Setup as in 0018: `Bus(4096)`, `rv32i(cpu)`, `PC = RAM_BASE+0x400`, x1..x31 preset to `0x1000+n`. Defaults: rd x1, rs1 x2, rs2 x3.
- Step check: x1 holds `want | 0`, the other registers keep their presets, x0 is 0, and pc is PC+4.
- Every listed op in a row runs from the same preset.
- Expected values are worked out by hand.

**Encoder**
- **AC-E1 (1 test).** funct7 1 encodes: `0x023100B3` mul, `0x023110B3` mulh, `0x023120B3` mulhsu, `0x023130B3` mulhu, `0x023140B3` div, `0x023150B3` divu, `0x023160B3` rem, `0x023170B3` remu (all `x1,x2,x3`).

**Multiply**
- **AC-M1 MUL (1 test).** Rows (x2, x3 → x1): (6, 7 → 42); (-6, 7 → -42); (-6, -7 → 42); (0x10000, 0x10000 → 0); (0x10001, 0x10001 → 0x20001); (0x80000000, -1 → 0x80000000); (0x80000001, 0x7FFFFFFF → 0xFFFFFFFF); (0x7FFFFFFF, 0x7FFFFFFF → 1).
- **AC-M2 high words, written first (1 test).** Rows (x2, x3 → MULH, MULHSU, MULHU):
  - r1 (6, 7 → 0, 0, 0)
  - r2 (-1, -1 → 0, 0xFFFFFFFF, 0xFFFFFFFE): MULHSU with negative rs1
  - r3 (-2, 3 → 0xFFFFFFFF, 0xFFFFFFFF, 2)
  - r4 (2, -1 → 0xFFFFFFFF, 1, 1)
  - r5 (0x80000000, 0x80000000 → 0x40000000, 0xC0000000, 0x40000000)
  - r6 (0x80000000, 0x7FFFFFFF → 0xC0000000, 0xC0000000, 0x3FFFFFFF)
  - r7 (0x80000001, 0x7FFFFFFF → 0xC0000000, 0xC0000000, 0x3FFFFFFF)

**Divide**
- **AC-D1 (1 test).** Rows (x2, x3 → DIV, DIVU, REM, REMU):
  - d1 (20, 6 → 3, 3, 2, 2)
  - d2 (-20, 6 → -3, 0x2AAAAAA7, -2, 2)
  - d3 (20, -6 → -3, 0, 2, 20)
  - d4 (-20, -6 → 3, 0, -2, 0xFFFFFFEC)
  - d5 (-7, 2 → -3, 0x7FFFFFFC, -1, 1)
  - d6 (0x80000000, 2 → 0xC0000000, 0x40000000, 0, 0)
  - d7 (0, 5 → 0, 0, 0, 0)
- **AC-D2 x / 0, written first (1 test).** x3 = 0, with x2 each of 20, -20, 0, 0x80000000, -1: DIV and DIVU give -1, and REM and REMU give x2. `div x1,x2,x0` and `remu x1,x2,x0` with x2 = 20 give -1 and 20.
- **AC-D3 0x80000000 / -1, written first (1 test).** Rows (x2, x3 → DIV, REM): o1 (0x80000000, -1 → 0x80000000, 0); o2 (0x80000000, 1 → 0x80000000, 0); o3 (0x80000001, -1 → 0x7FFFFFFF, 0); o4 (0x7FFFFFFF, -1 → 0x80000001, 0). For o1, DIVU gives 0 and REMU gives 0x80000000.

**Register fields and legality**
- **AC-R1 (1 test).** Rows:
  - `mul x2,x2,x2` with x2 = 7 gives x2 = 49;
  - `div x3,x3,x2` with x3 = 20 and x2 = 6 gives x3 = 3;
  - `remu x31,x30,x29` with 23 and 5 gives x31 = 3;
  - `mulhu x17,x31,x31` with x31 = -1 gives x17 = 0xFFFFFFFE;
  - `mul x0,x2,x3` changes no register.
- **AC-L1 (1 test).** funct7 0x21 with funct3 0, 5 and 7, and funct7 0x03, 0x41 and 0x09 with funct3 0, each throw `IllegalInstructionError` with `pc === PC` and the unsigned word. x1 = 0x5A5A5A5A and pc are unchanged.
- **AC-L2 OP-IMM unchanged (1 test).** With imm[11:5] = 0x01:
  - `slti x1,x2,0x20` with x2 = 5 gives 1;
  - `sltiu …,0x20` with x2 = 1 gives 1;
  - `xori …,0x20` with x2 = 0x0F gives 0x2F;
  - `ori …,0x21` with x2 = 1 gives 0x21;
  - `andi …,0x20` with x2 = -1 gives 0x20.
- **AC-F1 (2 tests modified, `rv32i.test.mjs`).**
  - Rows `[ADD,0x01]` and `[AND,0x01]` leave the OP-illegal test, and its title drops "M-extension".
  - The "illegal OP word" test uses `0x423100B3` (funct7 0x21) instead of mul.
  - The OP-IMM shift rows with funct7 0x01 stay.

**riscv-tests harness**
- **AC-T1 (8 + 1 + 1 tests, `riscv-tests.test.mjs`).**
  - One test named `rv32um-p-<name>` per Makefrag name, each passing `passed`.
  - One cross-check: the rv32um Makefrag names equal the `isa/rv32um/*.S` basenames in SHA256SUMS.
  - One mutation check: wrap 0x33 so that DIV (funct7 1, funct3 4) with `regs[rs2] == 0` writes 0. Then `run(rv32um-p-div)` has `mret` true, an odd `tohost` above 1, and `passed` false. `rv32um-p-mul` and `rv32um-p-rem` still pass under the same wrap.
  - The 42 rv32ui tests are unchanged.
- **AC-T2 (2 shell checks modified, `riscv-tests-test.sh`).** The required-paths check and the build check change as in the Data Model Delta. The script still prints `all ok`.

**Gate and docs**
- **AC-G1 (orchestrator gate).**
  - From a clean `build/`, `make test` in the container gives fail 0 and skipped 0, with all 42 rv32ui names and all rv32um names ok.
  - The two shell tests print `all ok`.
  - The 0016 to 0019 suites and `cpu.test.mjs` pass unmodified.
  - The implementer reports the blob cross-check, the OQ4 include files and the measured size.
- **AC-Doc (reviewer).** The `rv32i.js` header covers:
  - the M ops;
  - the high-word method and its error bound;
  - why x/0 does not trap, and what it returns;
  - the overflow result;
  - why ToInt32 makes `| 0` unnecessary.

**Must-redden** ("not" lists rows in the same AC that the mutant survives)

| Mutant | Killed by |
| --- | --- |
| MUL as the double `a*b` | M1 rows 7 and 8 (they give 0). Not rows 1 to 6 |
| `Math.floor(a*b/2**32)`, no low-word correction | M2 r7 (0xC0000001 and 0x40000000). Not r1 to r6 |
| The same with round or truncation | M2 r3 (MULH gives 0) and r6 |
| MULHSU reads rs1 unsigned | M2 r2, r3, r5, r6, r7. Not r1, r4 |
| MULHSU reads rs2 signed | M2 r2, r4, r5. Not r1, r3, r6, r7 |
| MULHSU operands swapped | M2 r3, r4, r6, r7. Not r1, r2, r5 |
| MULH unsigned, or MULHU signed | M2 r2, r3, r4, r6, r7. Not r1, r5 |
| Floor division or floor modulo | D1 d2, d3, d5 |
| Signedness swapped in DIV/DIVU or REM/REMU | D1 d2 to d5 |
| Operands swapped | D1 d1 |
| No zero check | D2 every DIV row; every REM row except x2 = 0 |
| Zero check reads rs1 | D1 d7; D2 rows with x2 ≠ 0 |
| Overflow saturates to 0x7FFFFFFF | D3 o1 |
| Overflow guard on dividend alone / divisor alone | D3 o2 and D1 d6 / D3 o3 and o4 |
| funct7 bits 0 and 5 checked separately | L1 0x21 rows |
| Any odd funct7 accepted | L1 0x03, 0x41, 0x09 |
| M ops reached from OP-IMM | L2 every row; existing `addi` imm 32 row |
| funct7 0x01 still illegal | every row of M1 to D3 and R1; T1 |
| rd written before sources are read | R1 rows 1 and 2 |
| rv32um not built or not parsed | T1 names and cross-check; T2 build check |

Equivalent mutants (not gaps): BigInt or any other exact high-word form; `| 0` on results; testing `u(b)` for zero; REM producing `-0`.

Planned tests: 9 new, plus 10 new in the harness, 2 modified, and 2 shell checks modified. All are behavioural. The pins are the T2 manifest-path check (justified in 0020) and the T1 cross-check, which compares two upstream-derived sets.

## Out of Scope
Zmmul, Zb*, the RV64 *W ops, the A extension, CSRs and traps (Milestone 3). Any `cpu.js` or `memory.js` change. The rv32ua, rv32mi and rv32uc suites. A faster or constant-time multiply.

## Size impact
Stripped measure; it overstates the shipped size. Budget 12,288 B.
- **`rv32i.js` growth, stripped, readable names:** about 0.35 to 0.5 KB.
- **Mangled:** about 0.2 to 0.3 KB, about 2% of the budget: 8 table entries (MUL can be `Math.imul` itself), a high-word helper of about 55 B, and about 20 B of legality and indexing changes.
- **Emulator total:** about 2.8 to 3 KB mangled, about 24% of the budget.
- **Bloat line:** more than 0.6 KB stripped is a finding. It suggests a second handler or module, BigInt, a switch, repeated `>>> 0` that a shared form would remove, or an explicit overflow check.
- **Cut first:** nothing. Linux builds `rv32ima`, so M is mandatory. If the budget gets tight, DIV/DIVU and REM/REMU can share one expression keyed on `funct3 & 1`.

## Size tricks
For the orchestrator to add to `docs/size-tricks.md`, with measured bytes:
- a built-in as a table entry (`Math.imul`);
- the exact high word from a double plus the `imul` low word;
- Int32Array ToInt32 gives truncating division and the overflow wrap for free.

## Review tier
`standard`: new arithmetic in the hottest handler, a legality change, and a harness extension.
