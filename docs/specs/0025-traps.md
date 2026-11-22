# 0025 Traps, interrupts and privilege modes (#26)

## Summary
Every illegal instruction, ECALL, EBREAK and bus fault becomes a precise M-mode trap through one trap-entry routine in `cpu.js`. MRET and WFI become legal, the CPU gains U-mode (`cpu.p`), and interrupts from `mip & mie` are taken at the start of a step. The riscv-tests stub goes and rv32mi runs. `IllegalInstructionError` and the `cpu.ecall` hook are deleted, which pays for much of the new code. This is one slice, because removing the stub needs trap entry, MRET and U-mode together: rv32ui enters its body in U-mode (MPP 0). Interrupts reuse trap entry, about 70 B. Tests first.

## Assumptions & Open Questions
Defaults applied; the owner may object.
1. **Trap signal.** Handlers keep throwing, because `regs[rd] = bad ? illegal() : v` needs `illegal` never to return. `illegal` throws the cause number 2, ECALL throws 8 + p, EBREAK throws 3. step() catches:
   - a number is an exception cause;
   - a `MemoryAccessError` maps to 1 (fetch) when `address === pc`, else 5 for `kind` load and 7 for store;
   - anything else propagates untouched, so emulator and host bugs are never hidden as guest traps.

   Why `address === pc` is a fetch: if the fetch at pc succeeded, any load of 4 bytes or fewer at pc succeeds too.
2. **mtval** is 0 for illegal instructions, ECALL, EBREAK and interrupts (the priv spec allows zero, and rv32mi `illegal` accepts it). It is the guest address for access faults, which Linux's oops prints.
3. **No misaligned traps [ASSUMPTION].** Loads, stores and AMOs keep their hardware misaligned support, and 2-aligned jump targets keep running (M7's C makes them legal). Two deviations, both documented in the header:
   - the A spec wants a misaligned AMO to trap without Zam;
   - an AMO whose read faults reports 5 (spike reports 7).

   Linux's atomics are aligned and never fault. Fixing both costs about 30 B.
4. **WFI is a no-op** in M and U. TW is not implemented and there is no S, so WFI in U is legal. A host idle hint is for #27 or a speed slice, not API here.
5. **Privilege is `cpu.p`:** 3 for M, 0 for U. Every implemented CSR is M-level (bits 9:8 = 3), so "bits 9:8 above p is illegal" is the same as "every Zicsr word in U is illegal". Implement the smaller form. The header says the field rule takes over once a U-level CSR (a counter) exists.
6. **MPP is WARL with legal values 0 (U) and 3 (M).** After any guest CSR write, MPP bit 11 equals bit 12, so 1 reads as 0 and 2 as 3. Trap entry and MRET only write legal values.
7. **The CSR file and p move into the `Cpu` constructor**, because step() reads them, so a bare Cpu (as in `cpu.test.mjs`) has them. misa becomes 0x40001101 | U (bit 20) = 0x40101101.
8. **Devices raise interrupts by setting or clearing bits in `cpu.c[0x344]` directly**, as 0024's host contract says: MSIP is bit 3, MTIP 7, MEIP 11. No new function is added.
9. **A fault at mtvec loops**, as on hardware. There is no double-fault detection; the harness step limit catches the loop.
10. **The rv32mi classification in AC-T3 is from memory of the upstream sources, not read.** Red-phase runs decide it, under AC-T3's reason rule.

## Data Model Delta
No pin registry or baselined units.

| File | Change | Owner |
| --- | --- | --- |
| `emulator/cpu.js` | CSR file, p, trap entry, interrupt check, catch in step(); error class deleted | implementer |
| `emulator/rv32i.js` | SYSTEM funct3 0 (MRET, WFI, cause throws), U gate, MPP WARL, `illegal` throws 2, header | implementer |
| `emulator/README.md`, `tests/README.md` | contract and rv32mi list | implementer, test-writer |
| `tests/trap.test.mjs` (new), plus a shared test-only trap-check helper | AC-T1 to W1 | test-writer |
| `tests/{cpu,rv32i,rv32i-mem,rv32i-jump,rv32m,rv32a,zicsr,rv32i-system}.test.mjs` | AC-P | test-writer |
| `tests/rvtest-env.mjs`, `tests/riscv-tests.test.mjs`, `tools/riscv-tests.sh`, `tools/riscv-tests/SHA256SUMS`, `tests/riscv-tests-test.sh` if needed | AC-H1 to T3 | test-writer (tests), implementer (tools) |

**State.** `new Cpu(bus)` creates:
- `c`: an Int32Array(4096), with misa 0x40101101;
- `p`: 3.

Host code may read both. It writes only mip bits (devices) and test presets.

**Trap entry, one routine for every cause.** Its effects:
1. mepc = pc and mcause = cause.
2. mtval = tval.
3. In mstatus: MPIE = MIE, then MIE = 0, then MPP = p. Other bits keep their values.
4. p = 3, and `cpu.r` is set to none (a value no int32 equals).
5. pc = mtvec, unsigned.

The trap ends the step: nothing retires and pc does not advance. Every handler throws before its first write (the rule of 0016 to 0024), so the registers, RAM and the other CSRs are unchanged.

**Causes**

| Cause | Meaning |
| --- | --- |
| 1 | fetch access fault |
| 2 | illegal: reserved encodings, an unregistered opcode, MRET or Zicsr in U |
| 3 | EBREAK |
| 5 | load access fault (an AMO's read too) |
| 7 | store access fault (SC, an AMO's write) |
| 8 | ECALL from U |
| 11 | ECALL from M |
| 0x80000000 \| 3, 7, 11 | interrupts |

**Interrupts.** The check runs at the start of every step, before the fetch.
- x = mip & mie. The interrupt is taken when x ≠ 0 and (p < 3 or mstatus.MIE).
- Code: 11 if MEIP is in x, else 3 if MSIP, else 7.
- mepc is the pc of the instruction that has not run yet, and mtval is 0. mip is left as it was, because the device clears it.

**SYSTEM funct3 0.** Exactly four words are legal:
- ECALL `0x00000073`;
- EBREAK `0x00100073`;
- WFI `0x10500073`;
- MRET `0x30200073`, in M only.

Every other word is illegal.

**MRET:**
- pc = mepc and p = MPP;
- MIE = MPIE, MPIE = 1 and MPP = 0;
- the other mstatus bits keep their values.

**Atomicity and trust.** One step either retires one instruction or takes one trap, and all trap writes happen after the throw. Every input comes from the guest; the host's only input is mip bits. There is no trust boundary.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness.**
- Setup as in 0024: `Bus(4096)`, `rv32i(cpu)`, PC = RAM_BASE+0x400 and x1..x31 = 0x1000+n.
- mtvec = V = RAM_BASE+0x800 and mtval = 0x5A5A (a stale value) unless stated.
- E = RAM_BASE+0x1000 is the end of RAM.
- **Trap check (c, t)**, one shared helper:
  - pc === V, and mepc = PC read unsigned unless stated;
  - mcause = c and mtval = t;
  - p = 3;
  - registers, RAM and every other `cpu.c` entry are unchanged, except mstatus where stated.

**Trap entry (`trap.test.mjs`)**
- **AC-T1 (1 test).** `new Cpu(bus)` without rv32i has p === 3, c an Int32Array(4096) with misa 0x40101101 and every other entry 0. Two Cpus do not share c.
- **AC-X1 causes (1 test).** Each row passes the trap check:

  | Step | c | t |
  | --- | --- | --- |
  | word 0x00000000, which has no handler | 2 | 0 |
  | word 0x0000200f (MISC-MEM funct3 2) | 2 | 0 |
  | ECALL with p 3 | 11 | 0 |
  | EBREAK | 3 | 0 |
  | lw x6,0(x5) `0x0002A303`, x5 = 0x1000 | 5 | 0x1000 |
  | sw x6,0(x5) `0x0062A023`, x5 = 0x1000 | 7 | 0x1000 |
  | amoadd.w x6,x6,(x5) `0x0062A32F`, x5 = 0x1000 | 5 | 0x1000 |
  | pc = 0x1000, a fetch outside memory; mepc 0x1000 | 1 | 0x1000 |
  | pc = E-2, a fetch that straddles the end of RAM; mepc E-2 | 1 | E-2 |

- **AC-X2 mstatus on entry (1 test).** EBREAK with mstatus and p preset:

  | mstatus before, p | mstatus after |
  | --- | --- |
  | 0x00000008, 3 | 0x00001880 |
  | 0x80000080, 3 | 0x80001800 |
  | 0x00001808, 0 | 0x00000080 |

  Every row leaves p = 3.
- **AC-X3 reservation (1 test).** x5 = V.
  - Program: lr.w x6,(x5) `0x1002A32F` at PC, ECALL at PC+4, and sc.w x7,x6,(x5) `0x1862A3AF` at V.
  - After three steps: x7 = 1.
- **AC-X4 non-trap errors (1 test).** A handler on 0x0b throws `new Error()`.
  - step() throws that same object.
  - pc, registers, all of `cpu.c` and p are unchanged.

**Interrupts (`trap.test.mjs`).** The word at PC is addi x6,x0,1 (`0x00100313`).
- **AC-I1 taken (1 test).** p 3, mstatus 0x8 (MIE 1). Each row passes the trap check with mstatus 0x1880: x6 is unchanged and mip is unchanged.

  | mip | mie | mcause |
  | --- | --- | --- |
  | 0x80 | 0x80 | 0x80000007 |
  | 0x08 | 0x888 | 0x80000003 |
  | 0x88 | 0x88 | 0x80000003 |
  | 0x888 | 0x888 | 0x8000000B |

- **AC-I2 not taken (1 test).** In each case the step runs the addi (x6 = 1, pc = PC+4) and changes no `cpu.c` entry:
  - MIE 0, mip = mie = 0x80;
  - MIE 1, mip 0x80, mie 0x08;
  - MIE 1, mip 0, mie 0x888.
- **AC-I3 U ignores MIE (1 test).** p 0, mstatus 0, mip = mie = 0x80. The interrupt is taken with mcause 0x80000007 and mstatus 0, and p = 3.
- **AC-I4 after MRET (1 test).** p 3, mstatus 0x1880, mepc = PC+0x100, mip = mie = 0x80, MRET at PC.
  - Step 1 gives pc = PC+0x100 and mstatus.MIE = 1.
  - Step 2 traps with mepc = PC+0x100 and mcause 0x80000007.

**MRET, WFI and privilege (`trap.test.mjs`)**
- **AC-R1 MRET (1 test).** mepc = T = PC+0x100.

  | mstatus before | mstatus after | p after |
  | --- | --- | --- |
  | 0x00000080 | 0x00000088 | 0 |
  | 0x80001808 | 0x80000080 | 3 |

  pc = T, the registers and mepc are unchanged, and nothing traps.
- **AC-R2 WFI (1 test).** `0x10500073`:
  - with p 3, with p 0, and with p 3, MIE 0 and mip = mie = 0x80;
  - each gives pc = PC+4 and no other change.
- **AC-R3 U-mode illegal (1 test).** With p 0, each of these words passes the trap check (2, 0) with MPP 0 and leaves the CSR it names unchanged:
  - MRET;
  - `0x34002373` (csrr x6,mscratch);
  - `0xF1402373` (csrr x6,mhartid);
  - `0x30529073` (csrw mtvec,t0).
- **AC-R4 ECALL by mode (1 test).**
  - ECALL with p 0 gives cause 8 and MPP 0.
  - ECALL with p 3 gives cause 11 and MPP 3.
  - EBREAK with p 0 gives cause 3 and MPP 0.
- **AC-R5 still illegal (1 test).** With p 3, each of these passes the trap check (2, 0):
  - SRET `0x10200073`, URET `0x00200073`, SFENCE.VMA `0x12000073`;
  - MRET with rd = x1 `0x302000F3`;
  - WFI with rd = x1 `0x105000F3`, and WFI with rs1 = x1 `0x10508073`;
  - ECALL with rd = x1 `0x000000F3`;
  - funct3 4 `0x00004073`.
- **AC-W1 MPP WARL (1 test).** csrw mstatus,x5, then a read:

  | x5 | read |
  | --- | --- |
  | 0x0800 | 0 |
  | 0x1000 | 0x1800 |
  | 0x1888 | 0x1888 |
  | 0x0808 | 0x0008 |

  Also, `csrs mstatus` with x5 = 0x800 on mstatus 0 reads 0, and MRET after the 0x1000 write gives p = 3.

**Existing suites**
- **AC-P parallel sites (8 test files modified).** In each file below, the illegal-instruction assertion becomes the shared trap check (2, 0) and every other expectation stays. The `IllegalInstructionError` imports go.
  - `cpu.test.mjs`: unregistered opcode, the two-Cpus test, the 0x13 and 0x4B rows; fetch faults become (1, address).
  - `rv32i.test.mjs`.
  - `rv32i-mem.test.mjs`: bus faults become (5 or 7, address).
  - `rv32i-jump.test.mjs`: the fetch after a jump becomes (1, target) or (2, 0), with mepc = target.
  - `rv32m.test.mjs`.
  - `rv32a.test.mjs`: faults become 5 or 7.
  - `zicsr.test.mjs`: also F1 and M1 misa = 0x40101101.
  - `rv32i-system.test.mjs`: the hook tests are deleted (AC-R4 and X1 replace them), and the pass-tail test ends in a cause-11 trap with mepc = PC+16.
- **AC-H1 stub removed (`rvtest-env.mjs`).**
  - The MRET emulation, `cpu.ecall` and the Zicsr trap are deleted.
  - `rvtestEnv` keeps only an observer: `state.mret` turns true after the real 0x73 handler completes 0x30200073 without trapping.
  - The header says that everything is real.
- **AC-H2 harness tests (4 deleted, 1 new).** The four stub self-tests go, because trap.test.mjs covers them. A new test checks that the observer sets `mret` after an MRET with p 3, and leaves it false when MRET runs with p 0 (that MRET traps).
- **AC-H3 (1 test modified).** The old H5 mutation, which makes `csrw mtvec` a no-op, now makes `run(simple)` throw at the step limit. The cpu captured in setup then has mcause 1, mepc 0 and mtval 0.
- **AC-H4.** Every rv32ui, rv32um and rv32ua test passes, now running in U-mode, and their EXCLUDED lists stay empty.
- **AC-T3 rv32mi.**
  - `tools/riscv-tests.sh` builds rv32mi, and SHA256SUMS gains every source that the rv32mi Makefrag's tests include. -march may add only extensions the assembler needs (for example `_zicntr`), never F, D or C.
  - `riscv-tests.test.mjs` adds rv32mi to SUITES, with its Makefrag-equality test.
  - Expected to pass: illegal, mcsr, sbreak, scall, shamt, lh-misaligned, lw-misaligned, sh-misaligned, sw-misaligned and ma_addr.
  - Expected in EXCLUDED, each with its reason:
    - csr, zicntr and instret_overflow: counters;
    - pmpaddr: PMP;
    - ma_fetch: misaligned-fetch traps, moot after C;
    - breakpoint: the trigger CSRs.
  - **Rule.** An EXCLUDED reason must be one of S-mode, counters, PMP, triggers or misaligned traps. A test that fails for any other reason is a defect fixed in this slice. An expected exclusion that passes moves to the pass set. The final lists go in `tests/README.md`.
- **AC-G (orchestrator gate).** As in 0024: `make test` from a clean `build/` gives fail 0 and skipped = the 6 EXCLUDED entries (a skip with its reason is the agreed form, spec 0020), and the implementer reports the measured mangled size.
- **AC-Doc (reviewer).** The `cpu.js` and `rv32i.js` headers cover:
  - the trap signal (OQ1) and the cause table;
  - the entry and MRET effects;
  - p and the U rule (OQ5) with its future field rule;
  - MPP WARL;
  - the device mip contract and the interrupt priority;
  - the mtval rules;
  - the misaligned deviations;
  - the reservation clear;
  - why non-trap errors propagate.

  The old "Milestone 3 seam" comments go.

**Must-redden** ("not" lists rows in the same AC that the mutant survives)

| Mutant | Killed by |
| --- | --- |
| MPIE not set from MIE | X2 every row |
| MIE not cleared | X2 row 1; I1 every row |
| MPP not written | X2 every row |
| MPP always 3 | X2 row 3; I3; R3 |
| p not set to 3 | X2 row 3; I3; R3 |
| mepc = pc + 4, or step() adds 4 after a trap | X1 every row |
| pc = mtvec as int32 | X1 every row (V is above 2^31) |
| mtval kept stale | X1 every row |
| Reservation not cleared, or set to mtvec | X3 |
| Every error trapped | X4 |
| Load fault always 1 | X1 lw and amoadd rows |
| Load fault never 1 | X1 both fetch rows |
| Store fault reported as 5 | X1 sw row |
| Interrupt priority by bit order (11, 7, 3) | I1 row 3. Not rows 1, 2, 4 |
| mip alone (mie ignored) | I2 case 2. Not I1 |
| MIE ignored in M | I2 case 1; R2 case 3 |
| MIE also required in U | I3 |
| No bit 31 in the interrupt mcause | I1 every row |
| Interrupt checked after the instruction | I1 (x6 = 1); I4 step 1 |
| ECALL cause constant | R4 rows 1, 2 |
| MRET: MPIE not set to 1 | R1 row 2. Not row 1 |
| MRET: MPP not cleared | R1 row 2. Not row 1 |
| MRET: MIE not from MPIE | R1 both rows |
| MRET or Zicsr legal in U | R3 |
| WFI illegal | R2 |
| WFI fields not checked | R5 WFI rows |
| No MPP legalisation | W1 rows 1, 2, 4 and the csrs case. Not row 3 |
| Stub still emulating | H2; H3 |

Planned tests: 15 new in trap.test.mjs (one per AC: T1, X1 to X4, I1 to I4, R1 to R5, W1) and 1 new in the harness; 4 harness tests deleted; H3 and the 8 AC-P files modified; the rv32mi names run dynamically. All of them test behaviour; none is a pin.

## Out of Scope
- S-mode, delegation, PMP, MPRV and TW, counters, triggers, vectored mtvec.
- Misaligned traps (OQ3).
- The CLINT device (#27).
- WFI sleeping.
- Double-fault detection.
- Changing the Bus error shape.

## Size impact
Mangled. The emulator is 1736 B now, and the budget is 12,288 B.
- **cpu.js, about +140 B:**
  - the catch, cause mapping and rethrow, about 75;
  - trap entry, about 105;
  - the interrupt check, about 70;
  - p, about 6;
  - deleting `IllegalInstructionError` and `hex`, about -115.
- **rv32i.js, about +70 B:**
  - the four-word SYSTEM path with MRET, about 90;
  - the U gate, about 10;
  - MPP legalisation, about 30;
  - `illegal()` throwing 2 with no arguments, and its call sites, about -30;
  - the hook removed, about -8;
  - the CSR file moved out, 0.
- **Growth:** about 0.15 to 0.26 KB, so the emulator is about 1.9 to 2.0 KB, about 16% of the budget.
- **Bloat line:** a net above 0.35 KB is a finding. It suggests a per-cause trap path, a second catch, a new device API, or tval code for illegal instructions.
- **Cut first:**
  1. Interrupt priority by bit order (about 8 B). It is wrong only when MSIP and MTIP pend together, which single-hart Linux never does.
  2. mtval 0 for access faults (about 5 B).

## Size tricks
For the orchestrator to add, with measured bytes:
- a trap is a thrown cause number, and one catch turns it into trap entry;
- `e.address` of a thrown number is undefined, which stores as 0, so one mtval write serves every cause;
- a fetch fault is the load fault whose address is pc;
- the ECALL cause is 8 + p, and MPP is p << 11.

## Review tier
`standard`: new trap path, privilege state, harness rewrite and an 8-file test migration.
