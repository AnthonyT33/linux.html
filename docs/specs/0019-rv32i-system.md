# 0019 RV32I system instructions: FENCE, FENCE.I, ECALL, EBREAK (#19)

## Summary
This slice gives the last RV32I opcodes a small, testable behaviour until Milestone 3 brings real traps. `rv32i(cpu)` in `emulator/rv32i.js` registers two more opcodes:
- **MISC-MEM (0x0F).** FENCE (`funct3` 0) and FENCE.I (`funct3` 1) are no-ops: only pc moves to `pc + 4`. Every other field is ignored. `funct3` 2 to 7 throw `IllegalInstructionError`.
- **SYSTEM (0x73).** Only the two exact words ECALL (`0x00000073`) and EBREAK (`0x00100073`) are legal. Each calls an optional host hook, `cpu.ecall(cpu, word)`, which a test harness uses to stop a run or to act as the environment. Every other SYSTEM word (CSR instructions, MRET, SRET, WFI, SFENCE.VMA, nonzero `rd`/`rs1`, any other immediate) throws `IllegalInstructionError` before anything happens.

The hook is called while `cpu.pc` still holds the ECALL/EBREAK address (this is "the current pc" the issue asks for). If it returns, `step()` advances pc by 4 as usual. If it throws, the error leaves `step()` unchanged and pc stays on the instruction. With no hook installed, ECALL and EBREAK throw `IllegalInstructionError`. `cpu.js` and `memory.js` do not change. Tests go in a new `tests/rv32i-system.test.mjs` and run every case through `cpu.step()` with a real `Bus`. This slice does not implement CSRs, MRET, WFI or trap entry.

## Assumptions & Open Questions
The owner may object to any of these defaults.
1. **Hook name and signature (decided by the architect).** The hook is `cpu.ecall`, an optional own property the host sets on the `Cpu` instance after `rv32i(cpu)`. It is read when the instruction runs, not when handlers are registered. It is called as a plain function with `(cpu, word)`. That is the handler signature, so the existing `illegal` helper can stand in when no hook is installed. Arguments:
   - `cpu` lets the harness read `cpu.pc` (the ECALL/EBREAK address) and the registers. riscv-tests reports pass or fail through `gp`, `a0` and `a7` at the ECALL.
   - `word` tells the two instructions apart: it is `0x00000073` for ECALL and `0x00100073` for EBREAK, and `word >> 20` gives 0 or 1.

   `this` inside the hook and its return value are not specified. The name covers EBREAK as well: the RISC-V manual describes both instructions as requests to the "supporting execution environment". The name is part of the tested API, so renaming it later means editing tests. Alternatives and their mangled cost compared with this design:
   - (b) Pass the hook as `rv32i(cpu, hook)`, closed over by the handler. About 2 B smaller, but the hook would be fixed at setup and the `rv32i` signature changes. Rejected: 2 B does not justify losing the ability to install, swap or remove the hook between steps.
   - (c) A dedicated `EnvironmentCallError` class that the harness catches. About +90 to 110 B for the class. Rejected.
   - (d) `step()` returns a status, or `cpu.js` gets a stop flag. About +15 to 25 B, plus a `cpu.js` change and edits to existing tests. Rejected.
   - (e) No hook at all: the harness registers its own 0x73 handler. 0 B, but the emulator would then have no ECALL/EBREAK behaviour or SYSTEM legality of its own, and the issue's acceptance criterion would not be met by shipped code. Rejected.
2. **pc after the hook returns: advance past the instruction (0 B).** Because `step()` already adds 4, a hook that returns normally means "the instruction completed". A host can then emulate a call and carry on (AC-H3, AC-P1), and a harness that stops by setting a flag sees pc past the ECALL. A hook that throws leaves pc on the ECALL/EBREAK (AC-H4), which is what a debugger-style stop wants. The alternative, keeping pc on the instruction, costs about 8 B (`cpu.pc -= 4`) and loops forever for a hook that only sets a flag and keeps stepping. Rejected. The real trap behaviour (mepc = the ECALL address, pc = mtvec) belongs to Milestone 3.
3. **No hook installed: throw `IllegalInstructionError(cpu.pc, word)` and change nothing (about 3 B: `|| illegal`).** Without that fallback, calling a missing hook throws an engine `TypeError` ("not a function"). That looks like an emulator bug and is not an `IllegalInstructionError`, which Milestone 3 will turn into a guest trap. A silent no-op (`cpu.ecall?.(...)`) costs the same bytes but hides an un-hosted ECALL. Both rejected.
4. **Milestone 3 seam (0 B, comment only).** Two existing paths are where trap entry will plug in:
   - Every rejected encoding in every RV32I handler already goes through the one `illegal(cpu, word)` helper. In this slice the un-hosted ECALL/EBREAK path goes through it too. Milestone 3 changes what that helper does: it raises an illegal-instruction trap (cause 2) instead of throwing a JS error. It also puts ECALL/EBREAK trap entry (cause 8 from U-mode or 11 from M-mode, and 3) in the `cpu.ecall || illegal` fallback slot.
   - CSR instructions, MRET and WFI join the SYSTEM handler's legal set. Alternatively, Milestone 3 registers a replacement 0x73 handler through the existing `cpu.register`, which replaces handlers by design (spec 0015).

   A hook can already redirect pc through the `target - 4` convention from spec 0018 (AC-H5), so trap-style redirection needs no new mechanism. A comment at the handler names this seam. Nothing is built for it now. Open for Milestone 3, not for this slice: once trap entry exists, should a host hook still take precedence over a guest ECALL?
5. **#20 harness (riscv-tests rv32ui-p) [ASSUMPTION].** The `p` environment's start-up code runs `csrr`/`csrw`/`mret`, which this slice rejects. #20 stubs those in its own harness. For example, it can save `cpu.handlers[0x73]` (a plain public array, spec 0015), register its own 0x73 handler for CSR and MRET words, and pass every other word to the saved one. This slice adds no API for that. Its RVTEST_PASS/FAIL tail (`fence; li gp,..; li a7,93; li a0,..; ecall`) is exactly what AC-P1 runs.
6. **FENCE fields ignored (as the specification requires).** The unprivileged manual says base implementations shall ignore the unused `rs1`/`rd` fields of FENCE and FENCE.I and the FENCE.I immediate, and treat reserved `fm`/`pred`/`succ` combinations as an ordinary fence. FENCE.TSO (`0x8330000F`) and PAUSE (`0x0100000F`) are FENCE encodings with `funct3` 0, so they are no-ops too (AC-F1). FENCE.I belongs to the Zifencei extension, not the base set. It is included because Linux needs it and it costs nothing beyond the `funct3` 1 case.
7. **Why ignoring fences is correct here (the learning goal).** There is one hart. Every load and store completes in program order before the next instruction starts, and no device sees accesses out of order, so FENCE has nothing to order. Every `step()` fetches through the Bus and there is no decoded-instruction cache, so self-modifying code is already visible and FENCE.I has nothing to flush. **Caveat:** if a later speed slice adds a decode cache, FENCE.I must flush it. Record that in the header comment.
8. **Legality (owner default).** Under SYSTEM only the two exact words are legal. The privileged spec defines `funct3` 0 words with other immediates (MRET, SRET, WFI, URET, SFENCE.VMA), and they are rejected until Milestone 3. CSR instructions (`funct3` 1, 2, 3, 5, 6, 7) are rejected, and so is the reserved `funct3` 4. Under MISC-MEM, `funct3` 2 to 7 are rejected (`funct3` 2 is a CBO extension we do not implement). mini-rv32ima parity was not checked: it traps on ECALL/EBREAK, and our behaviour is meant to differ until Milestone 3.
9. **Supersedes 0018's opcode list.** `rv32i(cpu)` now registers 11 opcodes: 0x03, 0x0F, 0x13, 0x17, 0x23, 0x33, 0x37, 0x63, 0x67, 0x6F, 0x73. No existing test steps a 0x0F or 0x73 word on an `rv32i` CPU (checked by grep), and spec 0015 AC-C4 uses a fresh `Cpu`. The 0015 to 0018 suites therefore pass unmodified.

## Data Model Delta
Artifacts:
- Added: `tests/rv32i-system.test.mjs`.
- Changed: `emulator/rv32i.js` (two opcodes and header-comment text), `emulator/README.md` and `tests/README.md` (one line each).
- Unchanged: the code of `cpu.js` and `memory.js`, the Makefile and every existing test.

The new tests get their own file because the existing rv32i test files are each well past half of the 500-line guideline. `rv32i.js` (174 lines) grows by about 25 lines including comments and stays one cohesive file: it is the whole RV32I base set. A separate `system.js` would need an import of `illegal` and its own export, so it would cost bytes and add a module boundary for no gain. PROJECT.md has no pin registry or baselined units, so there is nothing to mark.

### API
| Surface | Contract |
| --- | --- |
| `rv32i(cpu)` | Unchanged signature. Registers the 11 opcodes in Open Question 9. |
| `cpu.ecall` (new, optional, set by the host) | `undefined` by default (neither `Cpu` nor `rv32i` creates it). Read when an ECALL or EBREAK runs. If set, called once as `(cpu, word)` with `word` unsigned, `cpu.pc` = the instruction's address and the registers as they were before the instruction. The return value is ignored. |

### Semantics (`w` = the unsigned word from `step()`, `PC` = this instruction's address)
| Word | Effect |
| --- | --- |
| MISC-MEM, `w >> 12 & 7` is 0 (FENCE) or 1 (FENCE.I), any other bits | nothing; `pc = PC + 4` |
| MISC-MEM, `funct3` 2..7 | `IllegalInstructionError(PC, w)`, nothing changes |
| `0x00000073` ECALL, `0x00100073` EBREAK, hook set | hook runs. If it returns: x0 re-zeroed and `pc = cpu.pc + 4` (so `PC + 4` unless the hook moved pc). If it throws: the error propagates unchanged |
| ECALL or EBREAK, no hook | `IllegalInstructionError(PC, w)`, nothing changes |
| any other SYSTEM word | `IllegalInstructionError(PC, w)` before the hook would run, nothing changes |

**Design guidance (size, not API).**
- The FENCE handler is only its legality check: `funct3` 0 and 1 are the two values with `funct3` bits 2:1 clear (see `## Size tricks`).
- For SYSTEM, one mask test that is zero only for the two legal words. Then pick the function and call it once: illegal, the hook, or the `illegal` fallback, all with `(cpu, word)`.
- Reuse `illegal`. Use no new error class, no switch, no comparison list, no `cpu.js` change and no `typeof` check on the hook.
- One handler or two, and the registration form, are the implementer's choice.

### Trust, integrity and atomicity
- The word and the registers are guest-controlled and fully defined by the table above. The hook is trusted host code, so there is no further boundary to check.
- **All-or-nothing:**
  - Legality is decided before the hook runs, and no handler path writes a register or memory itself.
  - A FENCE changes only pc.
  - Anything the hook changes is the host's own action and stays changed: the registers on return (AC-H3), and pc if the hook moved it (AC-H5).
- **Ordering:** check legality first, then call the hook, then let `step()` advance pc. That order is what AC-H1, AC-H4 and AC-X2/X3 observe.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness (tests only, `tests/rv32i-system.test.mjs`).**
- **Setup.** As in 0018: `new Bus(4096)`, `new Cpu(bus)` and `rv32i(cpu)`. `PC = RAM_BASE + 0x400`, and the word (or program) is written into `bus.ram` at offset 0x400. x1..x31 are preset to `0x1000 + n`. Unless a row says "no hook", the test then sets `cpu.ecall = spy`. This is always after `rv32i(cpu)`. `spy(...args)` records `args`, plus `cpu.pc` and a copy of `cpu.regs` taken at call time.
- **Step check.** After `step()`: `cpu.pc === want` (strict, so unsigned), the named registers hold `(v | 0)`, every other register keeps its preset, and `regs[0] === 0`.
- **Error check.** The error is an `IllegalInstructionError` with `error.pc === PC` and `error.instruction === word` (unsigned, strict). Afterwards every register and `cpu.pc` are unchanged and the spy has 0 calls.
- **Words** are literal hex in the tests, taken from this spec, which was checked against known assembler output and the bit layout. An `addi` I-encoder (reused from 0016) serves the programs.

**FENCE and FENCE.I (MISC-MEM 0x0F)**
- **AC-F1 FENCE is a no-op (1 test).** Rows: `0x0000000F` (`fence 0,0`); `0x0FF0000F` (`fence iorw,iorw`); `0x0330000F` (`fence rw,rw`); `0x8330000F` (`fence.tso`); `0x0100000F` (`pause`); `0x000F8F8F` (rd = rs1 = x31); `0xFFFF8F8F` (every non-`funct3` bit set). Each row: step check with `want = PC + 4` and no register changed, `bus.ram` equal to a copy taken before the step, and 0 spy calls.
- **AC-F2 FENCE.I is a no-op (1 test).** Rows: `0x0000100F`; `0x000F9F8F` (rd = rs1 = x31); `0xFFFF9F8F` (imm `0xFFF`, rd = rs1 = x31). Same checks as F1.
- **AC-X1 MISC-MEM `funct3` 2..7 illegal (1 test).** Rows: `0x0000200F`, `0x0000300F`, `0x0000400F`, `0x0000500F`, `0x0000600F`, `0x0000700F`, `0xFFFFAF8F` (`funct3` 2, every other bit set), `0xFFFFFF8F` (`funct3` 7, every other bit set). Each passes the error check.

**ECALL and EBREAK with a hook (SYSTEM 0x73)**
- **AC-H1 ECALL calls the hook (1 test).** Word `0x00000073`.
  - The spy is called exactly once, with `args[0] === cpu` and `args[1] === 0x73`.
  - At call time `cpu.pc === PC` and every register holds its preset.
  - After the step: step check with `want = PC + 4` and no register changed.
- **AC-H2 EBREAK calls the hook (1 test).** Word `0x00100073`, the same checks as H1 with `args[1] === 0x00100073`.
- **AC-H3 the hook's effects stay (1 test).** Rows ECALL and EBREAK. The hook writes `args[0].regs[10] = 42` and `args[0].regs[0] = 7`. After the step, x10 = 42, `regs[0] === 0`, `cpu.pc === PC + 4`, and every other register keeps its preset.
- **AC-H4 a throwing hook stops the step (1 test).** Rows ECALL and EBREAK. The hook throws a fresh `Error` object `e`.
  - `step()` throws that same object (identity).
  - Afterwards `cpu.pc === PC` and every register keeps its preset.
  - The test then sets the hook to the plain spy and steps again. The spy is called once with `cpu.pc === PC` at call time (the instruction runs again), and the final pc is `PC + 4`.
- **AC-H5 the hook can redirect (1 test).** Rows ECALL and EBREAK, `T = RAM_BASE + 0x800`. The hook sets `args[0].pc = T - 4`. After the step, `cpu.pc === T` and no register changed. This is the `target - 4` convention from 0018, which Milestone 3 trap entry can use.

**ECALL and EBREAK without a hook**
- **AC-H6 no hook (1 test).** Rows ECALL `0x00000073` and EBREAK `0x00100073`. The setup leaves `cpu.ecall` unset. Each row passes the error check (there is no spy to count).

**Program**
- **AC-P1 the riscv-tests pass tail (1 test).** The program at PC, in order:
  - `fence` (`0x0FF0000F`)
  - `addi x3,x0,1`
  - `addi x17,x0,93`
  - `addi x10,x0,0`
  - `ecall`
  - `addi x5,x0,2`

  The hook records `[args[0].regs[3], args[0].regs[17], args[0].regs[10], args[0].pc]` and sets `done = true`. A loop runs `step()` until `done`, bounded at 20 steps.
  - The loop ends after exactly 5 steps.
  - The record is `[1, 93, 0, PC + 16]`.
  - After the loop, `cpu.pc === PC + 20` and x5 still holds its preset.
  - One more `step()` gives x5 = 2 and pc `PC + 24`.

**Illegal SYSTEM words (each row passes the error check with the spy installed)**
- **AC-X2 CSR, privileged and `funct3` (1 test).** Rows:
  - CSR instructions: `0xF1402573` (`csrr a0,mhartid`, so x10 must keep its preset); `0x30529073` (`csrw mtvec,t0`).
  - Privileged: `0x30200073` (`mret`); `0x10200073` (`sret`); `0x10500073` (`wfi`); `0x12000073` (`sfence.vma x0,x0`).
  - `funct3` 1 to 7 with every other field zero: `0x00001073`, `0x00002073`, `0x00003073`, `0x00004073`, `0x00005073`, `0x00006073`, `0x00007073`.
  - EBREAK's bits plus `funct3` 1: `0x00101073`.
- **AC-X3 nonzero `rd`, `rs1` or immediate (1 test).** Rows:
  - `rd` set: `0x000000F3` (ECALL with rd = 1); `0x00000FF3` (rd = 31); `0x001000F3` (EBREAK with rd = 1).
  - `rs1` set: `0x00008073` (ECALL with rs1 = 1); `0x000F8073` (rs1 = 31); `0x00108073` (EBREAK with rs1 = 1).
  - Immediate: `0x00200073` (`uret`, imm 2); `0x00300073` (imm 3); `0x80000073` (imm `0x800`, bit 31 only); `0x80100073` (bit 31 plus EBREAK's bit); `0xFFF00073` (imm `0xFFF`); `0xFFFFFFF3` (every bit set).

**Docs and suite**
- **AC-D1 (reviewer-checked, 0 tests).** The header comment of `rv32i.js` and the new test file explain:
  - why a single in-order hart with no decode cache can ignore FENCE and FENCE.I, with the decode-cache caveat (Open Question 7);
  - what an environment call is: a request to the execution environment. In Linux that is a user-space system call trapping to the kernel; here the environment is the host hook, until Milestone 3. EBREAK is the debugger breakpoint;
  - the `cpu.ecall` contract, and the Milestone 3 seam (Open Question 4).

  This is the issue's learning goal.
- **AC-D2 (reviewer-checked, 0 tests).** The `emulator/README.md` line for `rv32i.js` names FENCE/FENCE.I (no-ops) and ECALL/EBREAK (the `cpu.ecall` hook). `tests/README.md` names `rv32i-system.test.mjs` in one line.
- **AC-S1 (0 new tests).** `make test` in the container passes with `fail 0`. The suites from 0015 to 0018 pass unmodified.

**Must-redden mutants**
Each mutant was applied by hand to the named rows. Each mask variant was checked against every row of X1, X2 and X3, using JS `>>`/`&` ToInt32 semantics. "Not" marks rows in the same AC that the mutant survives.

| Mutant | Killed by (case) |
| --- | --- |
| FENCE leaves pc on itself (e.g. `cpu.pc -= 4`) | F1, F2 every row; P1 (loop hits the bound) |
| MISC-MEM legality missing | X1 every row |
| FENCE.I rejected (only `funct3` 0 legal) | F2 every row. *Not* F1 |
| Legality tests only `funct3` bit 1 | X1 `0x0000400F`, `0x0000500F`. *Not* `funct3` 2, 3, 6, 7 or the two all-bits rows |
| Legality tests only `funct3` bit 2 | X1 `0x0000200F`, `0x0000300F`, `0xFFFFAF8F`. *Not* `funct3` 4 to 7 or `0xFFFFFF8F` |
| FENCE requires rd/rs1 zero | F1 `0x000F8F8F`, `0xFFFF8F8F`; F2 `0x000F9F8F`, `0xFFFF9F8F` |
| FENCE requires bits 31:20 (fm/pred/succ, FENCE.I imm) zero | F1 `0x0FF0000F`, `0x0330000F`, `0x8330000F`, `0x0100000F`, `0xFFFF8F8F`; F2 `0xFFFF9F8F`. *Not* F1 `0x0000000F`, `0x000F8F8F`; F2 `0x0000100F`, `0x000F9F8F` |
| FENCE writes its rd field (e.g. 0) | F1 `0x000F8F8F`, `0xFFFF8F8F`; F2 `0x000F9F8F`, `0xFFFF9F8F` (x31). *Not* rows with rd 0 |
| FENCE calls the hook, or the MISC-MEM/SYSTEM split is inverted | F1, F2 every row (spy called); H1, H2 |
| ECALL/EBREAK treated as a no-op (hook never called) | H1, H2 (0 calls); H3 (x10); H5 (pc); P1 (loop hits the bound) |
| EBREAK rejected (mask without the bit-20 allowance) | H2; H3, H4, H5 EBREAK rows. *Not* H6 (illegal either way) |
| Hook gets `pc` (or anything but `cpu`) as its first argument | H1, H2 (`args[0] === cpu`); H3, H5, P1 (the hooks act through `args[0]`) |
| Hook gets `word >> 20` or a cause number instead of the word | H1 (0 or 11, not `0x73`); H2 (1 or 3, not `0x00100073`) |
| pc advanced before the hook runs | H1, H2 (pc at call time); H4 (pc after the throw); P1 (recorded pc) |
| pc kept on the instruction after a normal return (`cpu.pc -= 4` after the hook) | H1, H2, H3 (pc `PC`); H5 (`T - 4`); P1 (the extra step re-runs the ECALL, so x5 is not 2) |
| Handler saves pc and restores it after the hook | H5 only. *Not* H1 to H3 |
| Handler catches the hook's error | H4 every row |
| Hook captured when `rv32i(cpu)` runs instead of read at call time | H1 to H5 and P1 (the hook is installed after `rv32i`, so the capture is undefined and the step throws). *Not* H6 |
| No-hook default is a silent optional call (`?.`) | H6 both rows (no throw, pc `PC + 4`) |
| No-hook default is a bare call (`TypeError`) | H6 both rows (wrong error type) |
| SYSTEM legality missing (every word reaches the hook) | X2, X3 every row |
| Legality checked after the hook | X2, X3 every row (spy called) |
| Legality checks only bits 31:20 (imm in {0, 1}) | X2 the two CSR rows and four privileged rows; X3 the six imm rows. *Not* X2 `funct3` rows; X3 rd/rs1 rows |
| Legality checks only `funct3` | X2 the CSR rows and the eight `funct3` rows; X3 `0xFFFFFFF3`. *Not* `mret`, `sret`, `wfi`, `sfence.vma`; the other X3 rows |
| Legality ignores rd (or rs1, or both) | X3 rd rows `0x000000F3`, `0x00000FF3`, `0x001000F3` (or rs1 rows `0x00008073`, `0x000F8073`, `0x00108073`). *Not* X2 or the X3 imm rows |
| Bit-20 allowance too wide (imm 2 and 3 also accepted) | X3 `0x00200073`, `0x00300073`. *Not* `sret` (bit 28 set) or the other X3 rows |
| Bit 31 left out of the mask (31-bit check) | X3 `0x80000073`, `0x80100073`. *Not* `0xFFF00073`, `0xFFFFFFF3` (other bits set) |
| An illegal CSR word writes rd before throwing (a partial CSR stub) | X2 `0xF1402573` (x10) |
| Error carries a signed word | X1 `0xFFFFAF8F`, `0xFFFFFF8F`; X2 `0xF1402573`; X3 `0x80000073`, `0x80100073`, `0xFFF00073`, `0xFFFFFFF3` |
| Error carries `pc + 4` | X1, X2, X3, H6 every row |
| x0 not re-zeroed after the hook (a cpu.js regression) | H3 |

Equivalent mutants (not test gaps):
- `>>> 7` for `>> 7`, or `funct3 > 1` for any bit form of the FENCE test.
- Calling the hook as a method (`this === cpu`).
- Passing a signed word to the hook (both legal words are below 2^31).
- One combined handler versus two, and any registration form.

Planned tests: 12 (F1 1, F2 1, X1 1, H1 1, H2 1, H3 1, H4 1, H5 1, H6 1, P1 1, X2 1, X3 1; 0 for D1, D2 and S1). All are behavioural through `step()`; none is a pin.

## Out of Scope
- CSRs and CSR instructions, MRET/SRET/WFI/SFENCE.VMA, privilege modes, and trap entry (mcause, mepc, mtvec). All Milestone 3.
- Whether a host hook should take precedence over guest trap entry once traps exist (Milestone 3).
- The #20 riscv-tests harness and its CSR/MRET stubs.
- A decode cache, and the FENCE.I flush it would need. Inspector breakpoints built on EBREAK.
- The A extension's `aq`/`rl` ordering bits and CBO instructions.
- Any change to `cpu.js` code, `memory.js` or the Bus API. Any declaration of `ecall` in the `Cpu` constructor.

Non-functional constraints: `rv32i.js` stays browser-safe (no Node APIs); comments explain why; no build outputs are committed.

## Size impact
Measured as in 0016 to 0018: stripped source, before mangling, which overstates the shipped size (local memory proc-20261121-implementer-docker-hook-and-size-measure). Size is the primary goal (proc-20261121-size-first-dev-loop). Budget: 12 KiB = 12,288 bytes.

| Item | Estimate |
| --- | --- |
| `cpu.js`, `memory.js` | 0 B |
| `rv32i.js` growth, stripped, readable names (two short handlers and two registrations) | about 170 to 210 B |
| `rv32i.js` growth, mangled (FENCE about 30 B, SYSTEM about 45 B, registration about 20 to 35 B) | about 90 to 120 B, about 0.8 to 1% of budget |
| Emulator total after this slice, mangled | about 2.55 to 2.7 KB, about 21 to 22% of budget |

Bloat line: stripped growth of `rv32i.js` materially above about 260 B (readable names) is a reviewer finding. It means one of these:
- a new error class or error text;
- a list or switch of legal SYSTEM words, or separate ECALL and EBREAK paths;
- a `typeof` check on the hook;
- an explicit `cpu.pc` write in the handler;
- any `cpu.js` change, or a CSR stub.

Cut first if the budget gets tight. Each cut removes an AC, so it needs an owner-approved spec change.
- The exact-match SYSTEM legality (AC-X2 and AC-X3, about 10 to 12 mangled bytes): any 0x73 word would reach the hook.
- The MISC-MEM `funct3` legality (AC-X1, about 8 B).
- The `|| illegal` fallback (AC-H6, about 3 B).

## Size freedom
The only API is `rv32i(cpu)`, the `cpu.ecall(cpu, word)` hook contract and the behaviour seen through `cpu.step()`. Everything else is the implementer's choice, in the most compact correct form:
- one handler or two, and named or inline;
- how the legality masks are written;
- how the two opcodes are registered.

Tests observe only these:
- the registers, `cpu.pc` and `bus.ram`;
- the hook's arguments, and the `cpu.pc` and registers it sees at call time;
- the thrown error's type, `pc` and `instruction`, or identity (H4).

No test may import anything else from `rv32i.js`, inspect `cpu.handlers`, check the hook's `this` or the number of arguments it gets, or spy on Bus methods.

## Size tricks
New techniques this slice is expected to use. The orchestrator adds them to `docs/size-tricks.md` once they land, with measured bytes:
- **One mask for "exactly these two words".** Once the opcode is 0x73, `word >> 7 & -8193` is zero only for ECALL and EBREAK: bit 20, EBREAK's only extra bit, lands on bit 13 and is masked out. `>>` makes any word with bit 31 set negative, so it is never zero. One expression replaces two comparisons and every field check.
- **Pick the function, then call once.** `(bad ? illegal : cpu.ecall || illegal)(cpu, word)`: one call site serves the illegal word, the hosted call and the un-hosted call. It works because the hook shares the handler signature, so `illegal` doubles as the "no host" default for about 3 B.
- **Two legal `funct3` values in one test.** `word >> 13 & 3` is zero exactly for `funct3` 0 and 1 (FENCE and FENCE.I), about 4 B shorter than `(word >> 12 & 7) > 1`.
- **A no-op is just its legality check.** FENCE's handler has no body beyond rejecting reserved `funct3`; `step()` already advances pc.
- **Redirect for free.** The hook (and Milestone 3 trap entry) moves pc with 0018's `target - 4` convention, so a stop or trap hook needs no return value and no `cpu.js` support.

## Review tier
`standard`: it adds a host-facing hook contract and new legality rules that #20 and the Milestone 3 trap path build on.
