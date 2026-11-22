# 0030 Run batches, trace callback, trap hook, run-until-trap (#31)

## Summary
This slice adds two things to `emulator/cpu.js`, and no new module:
- **`cpu.run(n, f)`.** It runs up to `n` steps (a step retires one instruction or takes one trap, exactly as `step()` does now), and `run(1)` has the same effect as `step()`. Without `f` it is the fast loop: the counter and a bare `this.step()` call, with no other work per instruction. With `f` it is the slow loop: `f` is called before each step, and a truthy return stops the batch before that step runs. The choice between the two loops is made once per batch, which is the "one flag between batches" of design rule 1.
- **The trap hook `cpu.t(cause, pc)`.** It is an optional property, called at the end of trap entry for every cause, on every path (`step()`, the fast loop and the slow loop). `cause` is the int32 now in mcause, and `pc` is the uint32 mepc.

Run-until-trap (and run-until-interrupt) needs no code of its own: the hook sets a flag, and the trace callback returns it. The batch then stops at the trap-entry pc, before the handler's first instruction (OQ2). `step()` is unchanged apart from the hook call at the end of its catch. `cpu.js` does not import `disasm.js`, and the Node runner (#32) is not built here.

Expected growth is about 90 B mangled, about 0.7% of the 12 KiB emulator budget. The 2% hot-loop rule is checked structurally (OQ7):
- a deterministic Proxy test shows the fast loop reads no property per instruction beyond what a `step()` loop reads;
- a reviewer check covers the loop body;
- a manual benchmark script records the numbers, outside `make test`.

Tests come first.

## Assumptions & Open Questions
These are recommended defaults. The owner may object to any of them.
1. **Issue text.** The architect could not run `gh issue view 31`; the orchestrator checked the issue body and it matches: `run(n)` runs a batch and `step()` is a batch of one; a per-instruction trace callback only on a slow path; run until next trap or interrupt; a trap event hook; tests first for "`step()` runs exactly one instruction" and "run-until-trap stops at the trap entry pc"; a benchmark showing the hot loop within 2% with tracing off.
2. **Run-until-trap is a composition, with no dedicated mode [recommended default].** The inspector or runner writes `hit = 0; cpu.t = () => hit = 1; cpu.run(n, () => hit)`. The hook fires inside the trapping step, the next `f` call returns 1, and the batch stops with pc = mtvec, before the handler runs. For "until interrupt", the hook sets `hit = cause < 0`. This costs 0 B. The alternative is for `step()` to return the cause from its catch and for `run` to take a third "until trap" argument, about 20 B more. It would also change `step()`'s return value, which `cpu.test.mjs` asserts is `undefined`. That alternative is declined (it goes in size-candidates).
3. **`f` gets no arguments [recommended default].** The caller already holds the cpu. `f(cpu)` would cost 4 B. `f(word, pc)` would need a fetch in `run` plus a guard for a fetch fault at a bad pc, about 40 B. The trace consumer formats with `disasm(cpu.bus.go(cpu.pc, 4), cpu.pc)`, calling `disasm` with exactly `(word, pc)`, since its spare parameters are locals. That fetch throws `MemoryAccessError` at an unmapped pc, so the consumer guards it; that is inspector or runner code, not this slice. Tests do not check `f`'s arguments, so the implementer picks the smallest form.
4. **The hook is named `cpu.t` [recommended default].** It is short, like `c`, `p` and `r`, because property names survive minification (`onTrap` would cost 5 B more at every mention, consumers included). It is an unset property until the host sets it, like `cpu.r`, so the constructor does not change.
5. **Hook arguments: `(cause, pc)` [dispatch].**
   - `cause` is `===` the int32 now in `cpu.c[0x342]`, so interrupts are negative (MTIP is -2147483641).
   - `pc` is the uint32 Number of the step's starting pc, which is mepc read unsigned. It prints directly with `disasm` and hex.
   - mtval and the rest are read from `cpu.c`. Cut candidate: no arguments, saving about 8 B (Size impact).
6. **The hook runs on every trap, including the fast path [recommended default].** It costs one property read per trap and nothing per instruction. A Linux boot traps far less often than once per thousand instructions. A runner can log every trap at full speed with `run(Infinity)`.
   - The hook is called after trap entry is complete: pc = mtvec, p = 3, mstatus, mepc, mcause and mtval are written, and the reservation is cleared.
   - It is never called for a host error that `step()` rethrows.
   - If the hook throws, the error propagates out of `step()` (and `run`) with trap entry complete. Even a thrown Number propagates, because the hook runs inside the catch and not the try.
7. **Hot-loop check: structural, no timing test in `make test` [recommended default].** 2% is well inside run-to-run timing noise on a shared CI runner. A timing test with a generous margin could not detect 2% and would still flake. Three checks cover it instead:
   - (a) AC-R2, a Proxy count of property reads. It is deterministic and catches the likely regression, a per-instruction property check such as `this.t`, `this.f` or `this.n--`.
   - (b) The reviewer confirms that the fast loop body is only the counter and `this.step()`, and that the diff to `step()` is confined to the tail of the catch. This catches a per-instruction test of a local (`f?.()`), which no behaviour can show.
   - (c) `tests/bench-run.mjs`, a manual benchmark the orchestrator runs at base and at head (AC-B).
8. **The `n` contract.** `n` is a non-negative integer or `Infinity`, which runs until `f` stops the batch or something throws (this suits #32). Any other `n` is unspecified. `run`'s return value is unspecified and not tested.
9. **`f` may change machine state** (for example, raise a mip bit), and the next step sees it (AC-U2). A throw from `f` propagates out of `run` unchanged, with that step not run.
10. **`tests/rvtest-env.mjs` keeps its own loop.** Migrating it to `run` is out of scope.

## Data Model Delta
There is no pin registry and there are no baselined units. There is no persistent data, no write path and no multi-row action.

| File | Change | Owner |
| --- | --- | --- |
| `emulator/cpu.js` | `run(n, f)` method; one hook call as the last statement of `step()`'s catch; a header paragraph "Running" (the contract below, the recipes from OQ2, and why there are two loops) | implementer |
| `emulator/README.md` | the `cpu.js` line names `run(n, f)` and `cpu.t(cause, pc)` | implementer |
| `tests/run.test.mjs` (new) | AC-R1, R2, F1 to F3, H1 to H3, U1, U2 | test-writer |
| `tests/bench-run.mjs` (new, not matched by `node --test`) | AC-B benchmark script | test-writer |
| `tests/README.md` | list both files and the bench command | test-writer |
| `docs/size-tricks.md`, `docs/notes/size-candidates.md` | entries from `## Size tricks` and the declined designs in OQ2 and OQ3 | orchestrator |

`rv32i.js`, `memory.js`, the devices, `disasm.js` and `trap-check.mjs` do not change.

**Contract.**
- `run(n, f)`:
  - Without `f`, it calls `this.step()` exactly `n` times and never stops early at a trap.
  - With `f`, before each step it calls `f`, and if `f` returns truthy it returns without running that step. So `f` is called once per step that runs, plus once for the step it stops. With `n` 0, `f` is never called.
  - `step()` is always called with no arguments. Its default parameters are its locals (size-tricks "Spare parameters as local variables").
- `cpu.t`: if set when a trap is taken, it is called once, after entry, as `cpu.t(cause, pc)` (OQ5, OQ6). Setting it to `undefined` turns it off.

**Trust.** Guest code decides which traps happen and the values `cause` and `pc` take. `f` and `cpu.t` are trusted host code. Nothing is server-derived.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness (`tests/run.test.mjs`).**
- A rig is `bus = new Bus(4096)`, `cpu = new Cpu(bus)`, `rv32i(cpu)`, then `arm(cpu)` from `trap-check.mjs`, which sets mtvec = V = RAM_BASE+0x800 and mtval = STALE.
- PC = RAM_BASE = 0x80000000. Words are written little-endian into `bus.ram`.
- A "twin" is a second rig built the same way and advanced with plain `step()` calls.
- "State equals" means `snapshot()` (pc, regs, every CSR, RAM) plus `p` are deep-equal.
- **Program L**, at PC:

  | Address | Word | Instruction |
  | --- | --- | --- |
  | +0 | 0x00300513 | `addi a0,zero,3` |
  | +4 | 0x00158593 | `addi a1,a1,1` |
  | +8 | 0xfff50513 | `addi a0,a0,-1` |
  | +12 | 0xfe051ce3 | `bne a0,zero,-8` |
  | +16 | 0x00000073 | `ecall`, cause 11 |
  | V | 0x00160613 | `addi a2,a2,1` |
  | V+4 | 0 | illegal, cause 2, back to V |

- **Path P13**, the pc before each of L's first 13 steps: PC, +4, +8, +12, +4, +8, +12, +4, +8, +12, +16, V, V+4.
- After 13 steps: pc = V, a0 = 0, a1 = 3, a2 = 1, mcause 2 and mepc V+4.

**Batches**
- **AC-R1 run equals step (1 test).** Program L. Each of these gives equal state:
  - (a) `run(13)` and a twin after 13 `step()` calls;
  - (b) `run(1)` and a twin after one `step()`;
  - (c) `run(5)` then `run(8)`, and a twin after `run(13)`.
- **AC-R2 no per-instruction property reads on the fast loop (1 test).**
  - Wrap a fresh rig's cpu in `new Proxy(cpu, { get })`, where `get` counts the reads and returns `Reflect.get(target, key, receiver)`.
  - Measure G_loop(N), the reads made by N calls of `proxy.step()`, and G_run(N), the reads made by `proxy.run(N)`. Use fresh rigs with program L for each N in {13, 26}.
  - Assert G_run(26) - G_run(13) <= G_loop(26) - G_loop(13).
  - Pin justification: the 2% speed rule cannot be observed reliably by timing (OQ7), and the read count is its deterministic behavioural proxy. The check constrains no shipped code, and a per-batch constant is allowed.

**Trace callback**
- **AC-F1 called before every step (1 test).** Program L, `run(13, f)`, where `f` pushes `cpu.pc` and returns `undefined`. The pushed list is exactly P13 (13 calls), and the state equals a twin after 13 `step()` calls.
- **AC-F2 a truthy return stops before that step (1 test).** Program L, `run(13, f)`, where `f` returns true on its 5th call. `f` is called exactly 5 times, and the state equals a twin after 4 steps: pc = PC+4, a0 = 2, a1 = 1.
- **AC-F3 zero and Infinity (1 test).**
  - (a) `run(0)` and (b) `run(0, f)` leave the state unchanged, and `f` is never called.
  - (c) `run(Infinity, f)`, where `f` returns true on its 12th call and throws on any later call (a hang guard): `f` is called 12 times, and the state equals a twin after 11 steps (pc = V, a2 = 0, mcause 11).

**Trap hook**
- **AC-H1 every cause, after entry is complete (1 test).**
  - Setup: one fresh rig per row, `cpu.t = spy`, then one `cpu.step()`.
  - `spy` records its arguments and, at call time, `cpu.pc`, `cpu.p`, `c[0x341] >>> 0`, `c[0x342]` and `c[0x343] >>> 0`.
  - In every row, `spy` is called exactly once with the row's `(cause, pc)` (`===`, int32 cause, uint32 pc). At call time pc === V, p === 3, mepc === pc, mcause === cause and mtval === 0.

  | Row | Setup | Cause | pc |
  | --- | --- | --- | --- |
  | (a) fetch fault | `cpu.pc = 0` | 1 | 0 |
  | (b) unregistered opcode | word 0 at PC | 2 | PC |
  | (c) ECALL from M | 0x00000073 | 11 | PC |
  | (d) load fault | `lw a0,0(zero)` 0x00002503 | 5 | PC |
  | (e) store fault | `sw a0,0(zero)` 0x00a02023 | 7 | PC |
  | (f) MTIP | mstatus = 8, mie = 0x80, mip = 0x80, word 0x00300513 | -2147483641 | PC |

- **AC-H2 each path calls it the same, and it can be turned off (1 test).** Program L, with `spy` recording `[cause, pc]`. In each of these runs, `spy`'s calls are exactly `[[11, 0x80000010], [2, 0x80000804]]`:
  - (i) 13 `step()` calls;
  - (ii) `run(13)`;
  - (iii) `run(13, () => 0)`.

  (iv) On a rig where `cpu.t = spy` is set and then `cpu.t = undefined`, `run(13)` does not throw, `spy` is never called, and the state equals (i)'s.
- **AC-H3 errors (1 test).**
  - (1) **Host error.** A handler on opcode 0x0b throws a fresh Error E, and word 0x0000000b is at PC, with `cpu.t = spy`. `step()` throws exactly E, `spy` is never called, pc === PC and mcause === 0.
  - (2) **Hook throws.** Word 0 at PC, with a hook that throws a fresh Error E2. `step()` throws exactly E2, and afterwards pc === V, mcause === 2 and mepc === PC. On a fresh identical rig, `run(5)` throws E2 and leaves the same state, so only one step ran (no second trap at V).
  - (3) **`f` throws.** Program L, `run(13, f)`, where `f` throws a fresh Error E3 on its 3rd call. `run` throws exactly E3, and the state equals a twin after 2 steps.

**Run-until-trap (composition, OQ2)**
- **AC-U1 until trap (1 test).** Program L, `hit = 0`, `cpu.t = () => { hit = 1 }`, then `run(100, () => hit)`. `f` is called 12 times, and the state equals a twin after 11 steps: pc = V, a2 = 0 (the handler's first instruction has not run), mcause 11 and mepc PC+16.
- **AC-U2 until interrupt (1 test).**
  - Setup: program L with mstatus = 8 and mie = 0x80, and `hit = 0`.
  - The hook is `cause => { hit = cause < 0 }`.
  - `f` sets `c[0x344] |= 0x80` on its 3rd call and always returns `hit`.
  - Then `run(100, f)`. `f` is called 4 times, pc = V, a2 = 0, mepc = PC+8, mcause = -2147483641, a0 = 3 and a1 = 1: two instructions retired, the third step took the interrupt, and nothing ran at V.

**Gates**
- **AC-B benchmark (orchestrator, manual, not in `make test`).**
  - `node tests/bench-run.mjs` warms up, then runs 7 interleaved rounds of 2,000,000 steps of a fixed loop that never traps and mixes ALU, load/store and a taken branch (the test-writer picks the words and documents them).
  - It prints the median ns per step for a plain `step()` loop and, when `Cpu.prototype.run` exists, for `run(n)`.
  - The orchestrator runs it at the base commit and at the head on the same machine, and records the numbers in the milestone notes.
  - Pass: the head `run(n)` median is at most 1.02 times the base `step()`-loop median. On a miss, rerun twice. A miss that persists is a reviewer finding, not a CI failure.
- **AC-G (orchestrator).** `make test` from a clean `build/` gives fail 0, with the skip count unchanged. The existing `cpu.test.mjs` and `trap.test.mjs` pass unedited, including the assertion that `step()` returns `undefined`. The implementer reports `cpu.js`'s mangled and gzip size before and after.
- **AC-Doc (reviewer).**
  - The `cpu.js` header documents the contract, OQ2's two recipes, the `n` contract, the "call `step()` with no arguments" rule, the hook's timing and argument types, and that a throw from `f` or the hook propagates.
  - The fast loop body is only the counter and `this.step()`: no test of `f` and no property read per iteration.
  - `step()`'s diff is only the hook call at the end of the catch, after the rethrow test and after `this.pc` is set.
  - `cpu.js` does not import or mention `disasm`, and `Cpu` gains no member other than `run`.
  - The README line is updated.

**Must-redden.** Each row's killer was traced by applying the mutant to that row's fixture (proc-20260902-must-redden-clause-needs-verified-mutant-attribution). "Not" names cases the mutant survives.

| Mutant | Killed by |
| --- | --- |
| fast loop passes an argument to `step` (`this.step(n)`) | R1 (a): at the step-11 ecall, trap entry writes CSRs on a Number (TypeError in strict class code) |
| the same in the slow loop | F1; U1. Not F2 (no trap in its 4 steps) |
| fast loop off by one (n+-1 steps) | R1 (a), (b), (c) |
| slow loop off by one | F1 (count and P13); F3 (b) for the n+1 form |
| at least one step when n is 0 (do-while) | F3 (a) fast loop, F3 (b) slow loop, each for its own loop |
| fast loop stops at a trap | R1 (a) (stops after step 11 with a2 = 0); H2 (ii) |
| fast loop reads a property each instruction (`this.t`, `this.n--`) | R2. Not caught by any test: a per-instruction test of a local (`f?.()`); that is AC-Doc and AC-B |
| one loop calling `f()` unguarded when absent | R1 (TypeError) |
| `f` called after each step | F1 (first entry PC+4); F2 (5 steps run: pc PC+8) |
| `f`'s return ignored | F2; F3 (c) (the hang guard throws); U1; U2 |
| stop checked, but the flagged step still runs | F2 (a1 = 2); U1 (a2 = 1); U2 (pc V+4, a2 = 1) |
| `f` tested before the counter (`!f() && n--`) | F1 (14 calls); F3 (b) (one call) |
| `n` truncated to an int (`n \| 0`, `n >>> 0`) | F3 (c) (no steps run) |
| hook never called | H1 every row; H2; U1; U2 |
| hook called before trap entry's writes | H1 every row (pc not V; mtval still STALE). Not U1 or U2 |
| hook called before the rethrow test | H3 (1); H1 every row (before entry) |
| hook gets `e` instead of the cause | H1 (a), (d), (e) (an object). Not (b), (c) or (f), where `e` is the cause |
| hook cause made unsigned (`>>> 0`) | H1 (f) only |
| hook pc as int32 mepc (`c[0x341]`) | H1 (b) to (f); H2 (both pcs are at least 2^31). Not H1 (a), with pc 0 |
| hook pc as `cpu.pc` after entry (mtvec) | H1 every row |
| hook only in `run` (trap detected by the loop) | H1 every row; H2 (i) and (ii) |
| hook in rv32i's `illegal()` instead of trap entry | H1 (a), (b), (d), (e), (f) (never called); H1 (c) by the after-entry checks (`illegal` runs before entry) |
| hook called with no existence check | H2 (iv); every existing trap test without a hook |
| hook fires twice per trap | H2 (exact call list) |
| hook's throw swallowed | H3 (2) |
| `run` catches throws and continues | H3 (2) `run` row (a second trap at V makes mepc V and no throw escapes); H3 (3) |
| interrupt check skipped in the slow loop (its own step variant) | U2 only |

Planned tests: 10 new (R1, R2, F1 to F3, H1 to H3, U1, U2), all behavioural. R2 is the one justified count assertion. AC-B is a script, not a test.

## Out of Scope
- The Node runner (#32), the browser's yielding loop and the inspector panel (M4). `make INSPECTOR=0`.
- Trace formatting (the consumer calls `disasm(word, pc)`). `cpu.js` never imports `disasm.js`.
- A dedicated until-trap mode or step return value (OQ2), and `f` arguments (OQ3). Breakpoint tables, instruction counters and instructions per second.
- Migrating `rvtest-env.mjs` to `run`. Any change to step's try block, `rv32i.js` or the devices.

## Review tier
`standard`: this changes the hot loop and trap entry, and both hooks have propagation contracts that #32 and the inspector depend on.

## Size impact
Mangled (terser mangle, as measured in #30). The emulator was about 2.2 KB before this slice (0028's base plus syscon's measured 73 B), and the budget is 12,288 B.
- **`cpu.js` growth, about 90 B (range 75 to 110), about 0.7% of the budget:**
  - `run(n,f){...}`, two `for` loops chosen by one `if`: about 69;
  - hook call at the end of the catch, `this.t?.(c[834],pc)` plus its separator: about 20 (26 with `&&` in place of `?.`).
- **Emulator total after:** about 2.3 KB, about 19% of the budget.
- **Bloat line:** above 120 B is a finding. Likely causes:
  - a return value from `run` or `step`;
  - storing `f` on the instance;
  - an until-trap flag or a third argument;
  - a fetch or try/catch inside `run`;
  - passing `(word, pc)` or `this` to `f`;
  - hook arguments beyond `(cause, pc)`;
  - checks on `n` or on the callback types;
  - a halted or stopped state;
  - extra methods (`trace`, `until`);
  - initialising `t` in the constructor.
- **Cut first:**
  1. The hook arguments (about 8 B): consumers read `c[0x342]` and `c[0x341] >>> 0`. This breaks H1 and H2's argument checks.
  2. Nothing else is optional. `run` is the minimum for (1) and (2), and the hook is the only way to observe (3) and (4).

## Size tricks
For the orchestrator to add, with measured bytes:
- **Two loops, chosen once per batch.** The trace callback costs nothing when off because the fast loop is the old caller loop moved inside `run`; it has no per-instruction test. Choosing between the two loops costs about 25 B over one loop with `f?.()`, bought for speed.
- **Run-until-trap with no code of its own.** The trap hook sets a flag and the trace callback returns it, so stopping at the trap-entry pc costs 0 B.
- **A stop signal from a callback's return is free.** `n-- && !f()` is the same length as `f(), ...`.
- **`n--` as the counter.** `Infinity - 1` is `Infinity`, so `run(Infinity, f)` runs until stopped, at no cost.
- **The hook is an unset property, called with `?.`** No constructor change, as with `cpu.r`. It reads the cause back from the CSR array, so no extra local is needed.
- **The callback gets no arguments.** The caller already holds the cpu (4 B).
