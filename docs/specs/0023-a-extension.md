# 0023 A extension: LR/SC and the AMOs (#24)

## Summary
Adds the RV32A word ops: opcode AMO (0x2f), funct3 2, and funct5 picks LR, SC, AMOSWAP, AMOADD, AMOXOR, AMOAND, AMOOR, AMOMIN, AMOMAX, AMOMINU or AMOMAXU. One handler in `emulator/rv32i.js` reuses the private `alu` table and `illegal`, as 0022 did. There is one reservation per Cpu. The official `rv32ua-p-*` tests join the harness. Tests come first, starting with "SC without a reservation fails".

## Assumptions & Open Questions
Defaults applied; the owner may object.
1. **Placement.** Extend `rv32i.js`; `rv32i(cpu)` now registers RV32IMA. A separate module would need `alu` and `illegal` exported. The file grows to about 300 lines, still one concern.
2. **Reservation.** It is a property on the Cpu, set by the handler. "None" is any value that no int32 equals under `===`: `undefined` on a fresh Cpu, so `cpu.js` does not change. It records the rs1 value, so SC needs the exact address, the smallest reservation set the ISA allows. Property names survive minification, so the name is short and the header names it.
3. **Clear on trap.** No trap exists yet: illegal words and bus faults throw to the host, which ends the run. So nothing clears now, and there is no test. Milestone 3 seam: trap entry sets the reservation to none (one assignment). The privileged spec does not require this (xRET may keep the reservation), and Linux clears it on exception return with a dummy SC. The header names the seam.
4. **Misaligned addresses: not checked** (the default, the same as loads and stores). The ISA wants an address-misaligned or access-fault exception for misaligned LR/SC, and for AMOs without Zam. Linux's atomics are always aligned, and rv32ua does not test misalignment. Milestone 3 decides, together with rv32mi.
5. **Not modelled.** Ordinary stores and AMOs neither break nor set a reservation; on one hart the ISA allows that. A failing SC does not touch the bus. aq/rl are ignored, because one hart runs in order.
6. **rv32ua layout [ASSUMPTION].** The expected `rv32ua_sc_tests` are amoadd_w amoand_w amomax_w amomaxu_w amomin_w amominu_w amoor_w amoswap_w amoxor_w lrsc. Each `rv32ua/X.S` is expected to include `../rv64ua/X.S`. Rule (as in 0022 OQ4): the implementer reads every fetched `rv32ua/*.S` and adds to SHA256SUMS each file it includes beyond `riscv_test.h` and `test_macros.h`. A missing include fails the real build loudly, so no twin check is added. The implementer reports any other Makefrag name; it goes into `EXCLUDED` only with an out-of-scope reason the owner accepts.
7. **One `-march`:** `rv32ima_zicsr_zifencei` for all three suites. rv32ui and rv32um contain no A ops.
8. **Step limit unchanged (100,000).** lrsc runs 1024 six-instruction LR/SC loops, about 7 to 9 K steps in all. An SC that never succeeds runs into the limit and fails; it cannot hang. The implementer reports lrsc's step count.

## Data Model Delta
No pin registry or baselined units. No `cpu.js` or `memory.js` change.

| File | Change | Owner |
| --- | --- | --- |
| `emulator/rv32i.js` | AMO handler on 0x2f; header comment (AC-Doc) | implementer |
| `emulator/README.md` | names the A ops | implementer |
| `tools/riscv-tests.sh` | suites `rv32ui rv32um rv32ua`; `-march` per OQ7; comments | implementer |
| `tools/riscv-tests/SHA256SUMS` | `isa/rv32ua/Makefrag`, each `isa/rv32ua/<name>.S` and its includes (OQ6); hashes cross-checked against git blob SHA-1 (0020 OQ6) | implementer |
| `Makefile` | `riscv-tests` help text names rv32ua | implementer |
| `tests/rv32a.test.mjs` | new | test-writer |
| `tests/riscv-tests.test.mjs` | `SUITES` adds `rv32ua`; `EXCLUDED.rv32ua = {}`; mutation check; header | test-writer |
| `tests/riscv-tests-test.sh` | required paths add `isa/rv32ua/Makefrag`; `mkcache` writes a stand-in rv32ua Makefrag listing `amoadd_w`; the build check also expects `rv32ua/amoadd_w.S` and `rv32ua-p-amoadd_w` | test-writer |
| `tests/README.md`, `tools/README.md` | one line each | test-writer |

Semantics: `A = regs[rs1]` (the address), `b = regs[rs2]`, and `m` is the word at A read as int32. Both sources are read before anything is written.

| funct5 | Op | memory | rd |
| --- | --- | --- | --- |
| 00010 | LR | unchanged; reservation = A | m |
| 00011 | SC | b if reservation === A, else unchanged | 0 on success, 1 on failure; the reservation is none afterwards either way |
| 00001 / 00000 | SWAP / ADD | b / m + b | m |
| 00100 / 01100 / 01000 | XOR / AND / OR | m ^ b / m & b / m \| b | m |
| 10000 / 10100 | MIN / MAX | signed min / max | m |
| 11000 / 11100 | MINU / MAXU | unsigned min / max | m |

**Reuse (required).** ADD, XOR, OR and AND are the existing `alu` entries. MIN, MAX, MINU and MAXU pick m or b using the existing SLT and SLTU entries. There is no second copy of these operations. The Bus returns loads unsigned, so m must become int32 before the signed compares.

**Legality** (checked before any Bus call or register write):
- funct3 must be 2.
- funct5 must be 0 to 3, or have bits 1:0 clear. So 5 to 7, 9 to 11, …, 29 to 31 are reserved, Zacas 00101 among them.
- LR's rs2 must be 0.
- aq (bit 26) and rl (bit 25) are ignored.

**Atomicity.** Each op is one step on one hart. The load comes before the store, at the same address and width, so a fault (on the load) changes nothing. rd is written last. There is no trust boundary: every input is guest-controlled and fully defined above.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness (`tests/rv32a.test.mjs`).**
- Setup as in 0022: `Bus(4096)`, `rv32i(cpu)`, `PC = RAM_BASE+0x400`, x1..x31 preset to `0x1000+n`.
- D = `RAM_BASE+0x800`, x2 = D, x4 = D+4. Defaults: rd x1, rs1 x2, rs2 x3.
- Each row starts fresh. A sequence places words at PC, PC+4, … and steps each one.
- Step check: rd and memory as stated, every other register at its preset, x0 = 0, and pc 4 further per step.
- Expected values are worked out by hand.

**Encoder, AMO ops and faults**
- **AC-E1 (1 test).** These encode:
  - `0x100120AF` lr.w x1,(x2)
  - `0x183120AF` sc.w x1,x3,(x2)
  - `0x083120AF` amoswap.w x1,x3,(x2)
  - `0x003120AF` amoadd.w x1,x3,(x2)
- **AC-A1 AMO ops (1 test).** x1 = the old m in every row. Two rows: p1 (m 0x80000001, x3 3) and p2 (m 5, x3 0xFFFFFFFE). New word at D, p1 / p2:
  - ADD 0x80000004 / 3
  - SWAP 3 / 0xFFFFFFFE
  - XOR 0x80000002 / 0xFFFFFFFB
  - OR 0x80000003 / 0xFFFFFFFF
  - AND 1 / 4
  - MIN 0x80000001 / 0xFFFFFFFE
  - MAX 3 / 5
  - MINU 3 / 5
  - MAXU 0x80000001 / 0xFFFFFFFE
- **AC-A2 register fields (1 test).** With m = 10 and x3 = 7:
  - `amoadd.w x2,x3,(x2)` gives D = 17, x2 = 10;
  - `amoswap.w x3,x3,(x2)` gives D = 7, x3 = 10;
  - `amoadd.w x0,x3,(x2)` gives D = 17 and changes no register;
  - `amoor.w x1,x0,(x2)` gives D = 10, x1 = 10.
- **AC-A3 aq/rl ignored (1 test).** amoadd (p1) and an LR-then-SC pair, each with (aq, rl) = (1,0), (0,1) and (1,1), give the same results as with aq = rl = 0.
- **AC-A4 faults (1 test).** With x2 = 0x1000, amoadd and LR each throw `MemoryAccessError` with kind `'load'`. x1, pc and RAM are unchanged.
- **AC-A5 misaligned default (1 test).** With x2 = D+1, amoadd reads and writes bytes D+1 to D+4, little-endian. LR then SC at D+1 succeeds.

**Reservation**
- **AC-S1 SC without a reservation, written first (1 test).** On a fresh Cpu, `sc.w` gives x1 = 1 and leaves D unchanged.
- **AC-S2 (1 test).** With m = 0x80000001, LR gives x1 = 0x80000001 and leaves D unchanged. Then `sc.w x1,x3,(x2)` gives x1 = 0 and D = x3.
- **AC-S3 SC always clears (1 test).**
  - (a) LR D; SC D gives 0; SC D again, with a new x3, gives 1, and D keeps the first value.
  - (b) LR D; `sc.w x1,x3,(x4)` gives 1, with D+4 unchanged; then SC D gives 1, with D unchanged.
- **AC-S4 the latest LR wins (1 test).**
  - (a) LR D; LR via x4; SC D gives 1.
  - (b) LR D; LR via x4; SC via x4 gives 0, and D+4 = x3.
- **AC-S5 AMO sets no reservation (1 test).** amoadd D, then SC D: 1, and D holds the amoadd result.
- **AC-S6 one reservation per Cpu (1 test).** LR D on one Cpu, then SC D on a second Cpu that shares the Bus: 1, and D is unchanged.
- **AC-S7 address, not register (1 test).**
  - (a) `lr.w x2,(x2)` with m = 0x55; the test then sets x5 = D; `sc.w x1,x3,(x5)` gives 0, D = x3 and x2 = 0x55.
  - (b) LR D; `sc.w x3,x3,(x2)` gives x3 = 0 and D = the old x3.

**Legality**
- **AC-G1 funct3 (1 test).** amoadd with funct3 0, 1, 3 and 6 is illegal (the AC-G4 checks).
- **AC-G2 funct5 (1 test).** funct5 5, 7, 9, 17 and 31 (rs2 x3) are illegal (the AC-G4 checks).
- **AC-G3 LR rs2 (1 test).** LR with rs2 = 1, 2, 4, 8 and 16 is illegal (the AC-G4 checks). Afterwards a valid SC D gives 1, so the illegal LR set no reservation.
- **AC-G4 the illegal checks (inside G1 to G3).** Each word runs twice:
  - with x2 = D: `IllegalInstructionError` with `pc === PC` and the unsigned word; registers, D and pc unchanged;
  - with x2 = 0x1000: still `IllegalInstructionError`, never `MemoryAccessError`.

**riscv-tests harness**
- **AC-T1 (10 + 1 + 1 tests, `riscv-tests.test.mjs`).**
  - One test named `rv32ua-p-<name>` per Makefrag name, each passing `passed`.
  - One cross-check: the rv32ua Makefrag names equal the `isa/rv32ua/*.S` basenames in SHA256SUMS.
  - One mutation check: wrap 0x2f so that SC (funct5 3) always stores b and writes 0. Then `rv32ua-p-lrsc` has `mret` true, an odd `tohost` above 1, and `passed` false. `amoadd_w` and `amoswap_w` still pass under the same wrap.
  - The rv32ui and rv32um tests are unchanged.
- **AC-T2 (2 shell checks modified, `riscv-tests-test.sh`).** The required-paths check and the build check change as in the Data Model Delta. The script still prints `all ok`.

**Gate and docs**
- **AC-G (orchestrator gate).**
  - From a clean `build/`, `make test` in the container gives fail 0 and skipped 0, with every rv32ui, rv32um and rv32ua name ok.
  - Both shell tests print `all ok`.
  - The 0016 to 0022 suites pass unmodified.
  - The implementer reports the include files, the blob cross-check, lrsc's step count and the measured size.
- **AC-Doc (reviewer).** The `rv32i.js` header covers:
  - the A ops and the funct5 map;
  - the reservation: where it lives, what "none" is, the exact-address match, and that every SC clears it;
  - why aq/rl are ignored;
  - the not-checked misaligned default;
  - the Milestone 3 trap-clear seam;
  - that the loaded word is made int32 for the signed compares.

**Must-redden** ("not" lists rows in the same AC that the mutant survives)

| Mutant | Killed by |
| --- | --- |
| m left unsigned for MIN/MAX | A1 p1 MIN and MAX. Not p2, not MINU/MAXU |
| funct5 read with `>>` and no mask | G2 rows 17 and 31 (A1 MIN to MAXU rows too, depending on the form) |
| MIN and MINU, or MIN and MAX, swapped | A1 p1 and p2 of each op |
| XOR/OR/AND mapped wrongly | A1 rows of the ops involved |
| rd gets the new value, or memory is not written | A1 every row except MIN p1, MAXU p1, MAX p2, MINU p2 |
| Operands swapped, op(b, m) | A1 SWAP rows only |
| rd written before rs2 / before rs1 is read | A2 row 2 and S7(b) / A2 row 1 |
| aq/rl bits read as part of funct5 | A3 |
| SC always succeeds | S1; S3(b); T1 lrsc |
| SC succeeds with any reservation | S3(b) first SC; S4(a) |
| SC success / failure leaves the reservation | S3(a) / S3(b) second SC |
| The first LR is kept | S4(a) and S4(b) |
| AMO sets the reservation | S5 |
| Reservation shared across CPUs (module-level) | S6 |
| Reservation keyed on the rs1 number or on rd's new value | S7(a) |
| funct3 checked by bit 1 / as `> 2` / as `& 3` | G1 rows 3 and 6 / rows 0 and 1 / row 6 |
| funct5 5 to 7 accepted | G2 rows 5 and 7 |
| LR rs2 unchecked, or only one bit checked | G3 every row / the other rows |
| rs2 check also applied to SC and AMOs | S2; A1 |
| Legality checked after the Bus call | G4 runs with 0x1000 and with D |

Equivalent mutants (not gaps):
- LR storing m back: unobservable on RAM.
- Setting the reservation before LR's load: it differs only on a fault, which Milestone 3 turns into a trap.
- `| 0` on stored results.

Planned tests: 16 new in `rv32a.test.mjs` (E1, A1 to A5, S1 to S7, G1 to G3, with G4 inside G1 to G3), plus 12 new in the harness and 2 shell checks modified. All are behavioural. The only pins are the T2 manifest-path check (justified in 0020) and the T1 cross-check, which compares two upstream-derived sets.

## Out of Scope
- The Zacas, Zabha and Zam extensions, and the `.D` (RV64) forms.
- Misaligned or access-fault traps, and an access check on a failing SC.
- Reservations broken by stores, by timeouts or by other harts.
- The trap-clear code itself (Milestone 3), and the rv32mi suite.
- Any change to `cpu.js` or `memory.js`.

## Size impact
Stripped measure; it overstates the shipped size. Budget 12,288 B.
- **Growth, stripped, readable names:** about 0.4 to 0.55 KB.
- **Mangled:** about 0.22 to 0.3 KB, about 2% of the budget:
  - decode and legality, about 60 B;
  - SC, about 45 B;
  - load, LR and store, about 50 B;
  - op select, about 60 B: the alu index comes from funct5 >> 2 through a packed constant, and min/max from `alu[2|k>>1&1]` plus bit 0;
  - registration, about 20 B.
- **Emulator total:** about 3.0 to 3.3 KB mangled, about 26% of the budget.
- **Bloat line:** more than 0.65 KB stripped is a finding. It suggests a switch, new ADD/XOR/OR/AND or compare code, a second handler, or a reservation field added to `cpu.js`.
- **Cut first:** the LR rs2 = 0 check (about 12 B; Linux never emits that encoding). The ops themselves stay, because Linux is built for `rv32ima`.

## Size tricks
For the orchestrator to add to `docs/size-tricks.md`, with measured bytes:
- the AMO ops from the existing ALU table;
- min/max from the SLT/SLTU entries plus one flip bit;
- the legal funct5 set as "0 to 3, or the low two bits clear";
- "none" as an unset property, so the constructor does not change.

## Review tier
`standard`: a new opcode handler, new per-CPU state, legality rules, and a harness extension.
