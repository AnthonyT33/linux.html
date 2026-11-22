# 0026 CLINT: machine timer and software interrupt (#27)

## Summary
This slice adds `emulator/clint.js`, which exports `clint(cpu)`. It returns a Bus device `{load, store, tick}`, and the host maps it with `bus.addDevice(0x11000000, 0x10000, dev)`. The device has three registers: msip (hart 0), mtimecmp (64-bit, two words) and mtime (64-bit, read-only to the guest). Time moves only when the host calls `dev.tick(n)`. The core never reads a clock, so every test is deterministic. After every tick and every guest store, the device writes MSIP (mip bit 3) and MTIP (mip bit 7, `mtime >= mtimecmp`) into `cpu.c[0x344]`, which is the mip contract from 0025. Cpu, Bus and rv32i do not change. Expected size is about 140 B mangled. Tests come first.

## Assumptions & Open Questions
These are defaults. The owner may object to any of them.
1. **Address and offsets.** The base is 0x11000000 and the size is 0x10000, as in the reference DTS (`clint@11000000`, `sifive,clint0`) and the `memory.js` map (proc-20261121-reference-dtb-layout). The offsets are the SiFive ones: msip 0x0000, mtimecmp 0x4000 (lo) and 0x4004 (hi), mtime 0xBFF8 (lo) and 0xBFFC (hi). No base constant is exported. The host that wires the device (the runner slice) decides where the number lives.
2. **Time source.** `tick(n)` adds n to mtime. n is any Number >= 0, and fractions are allowed: reads return the floor, so a browser can pass elapsed microseconds. The Node runner will pass a count derived from instructions. The rate and the DTS `timebase-frequency` belong to the runner and DTS slices. Time stays fixed inside a batch of steps, so a guest busy-wait ends at the next tick, because a batch is a bounded number of steps. mtime is one double and is exact up to 2^53 ticks (285 years at 1 MHz).
3. **MTIP is `mtime >= mtimecmp` over the full 64 bits** (priv spec). mini-rv32ima uses `>` and never fires while mtimecmp is 0. Both behave the same for Linux.
4. **mtimecmp at reset is unspecified until the guest has stored both words.** Linux clears mie at boot and sets MTIE only next to a mtimecmp write, with interrupts off, so either reset choice is safe. Tests always program both words first.
5. **When the device recomputes.** It recomputes after every store anywhere in its window and on every `tick`. A load never recomputes. Recomputing after each 32-bit store makes either write order correct. On RV32, Linux's `writeq` is two `writel` stores. The dispatch says hi then lo, and my memory of `io-64-nonatomic-lo-hi.h` says lo then hi. Neither source was read. AC-C5 covers both orders, so the answer does not matter.
6. **The device owns mip [ASSUMPTION].** It may write the whole of `cpu.c[0x344]`, because no other interrupt source exists: there is no PLIC and the UART is polled (m1 notes). If an external source is ever added, preserving the other bits costs about 14 B. Tests start with mip at 0 and check the whole value, which passes with either form.
7. **What Linux needs.** It uses aligned 32-bit accesses only:
   - it reads mtime as hi, lo, hi;
   - it writes mtimecmp as two words;
   - it writes msip only with SMP.

   Everything below is unspecified and untested, so the implementer is free to pick the smallest form:
   - loads anywhere except the two mtime words, which includes msip and mtimecmp readback;
   - sub-word and misaligned accesses;
   - msip values other than 0 and 1;
   - msip for other harts;
   - what a guest store to mtime does to anything other than mtime.

   The `clint.js` header documents what the code actually does.
8. **Guest stores never change mtime.** The host is the only source of time.
9. **WFI stays a no-op.** Fast-forwarding an idle guest to mtimecmp is a run-loop concern.

## Data Model Delta
There is no pin registry and there are no baselined units.

| File | Change | Owner |
| --- | --- | --- |
| `emulator/clint.js` (new) | `clint(cpu)` device, with a header explaining why | implementer |
| `emulator/README.md` | one line for `clint.js` | implementer |
| `tests/clint.test.mjs` (new) | AC-C1 to C9 | test-writer |
| `tests/README.md` | list the new file | test-writer |

`cpu.js`, `memory.js` and `rv32i.js` do not change. The `memory.js` map already lists the CLINT.

**Device shape.** It matches the existing Bus device convention exactly:
- `load(offset, size)` and `store(offset, size, value)`;
- the Bus masks values in both directions, so the device does no masking;
- `tick(n)` is the only method the host calls.

**State.** Per instance and held in a closure, so two devices share nothing:
- msip and the two mtimecmp words, written only by the guest;
- mtime, written only by `tick`.

**mip.** Bit 3 = msip bit 0, and bit 7 = (mtime >= mtimecmp hi·2^32 + lo, with both words unsigned).

**Trust.** The guest controls msip and mtimecmp. The host controls only time. mtime is never taken from a guest store (AC-C2). Each store is a single action, so there is no atomicity concern. A pair of mtimecmp stores is deliberately not atomic, and the transient value between them is defined (AC-C5).

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness.**
- Setup: `bus = new Bus(4096)`, `cpu = new Cpu(bus)`, `dev = clint(cpu)`, `bus.addDevice(B = 0x11000000, 0x10000, dev)`.
- Host accesses use `bus.go(addr, 4[, v])`, which survives the later removal of the wrappers.
- `lo`/`hi` means the two reads of B+0xBFF8 and B+0xBFFC.
- "cmp ← (h, l) hi-first" means a store of h to B+0x4004, then l to B+0x4000. lo-first is the reverse.
- `mip` is `cpu.c[0x344]` read unsigned, and it starts at 0.
- AC-C2, C8 and C9 add `rv32i(cpu)` with PC = RAM_BASE+0x400. C8 and C9 also use `arm` and `expectTrap` from `tests/trap-check.mjs` (V = mtvec).

**Registers (`clint.test.mjs`)**
- **AC-C1 mtime reads (1 test).** Each row runs in order on one fresh device:

  | Action | lo | hi |
  | --- | --- | --- |
  | none | 0 | 0 |
  | tick(5) | 5 | 0 |
  | tick(2^32 - 6) | 0xFFFFFFFF | 0 |
  | tick(1) | 0 | 1 |
  | tick(2^40) | 0 | 0x101 |

  Then:
  - a second `clint(cpu2)` on its own Bus reads lo 0 and hi 0;
  - a third fresh device after tick(2.5) reads lo 2, and after tick(0.5) more reads lo 3.
- **AC-C2 guest reads and mtime is read-only (1 test).**
  - Given: rv32i, tick(2^32 + 7), x5 = B+0xBFF8 and x8 = 0x12345678.
  - Program: `sw x8,0(x5)` `0x0082A023`, `sw x8,4(x5)` `0x0082A223`, `lw x6,0(x5)` `0x0002A303`, `lw x7,4(x5)` `0x0042A383`.
  - After 4 steps: x6 = 7 and x7 = 1, with no trap (pc = PC+16).
- **AC-C3 MTIP on tick (1 test).** cmp ← (0, 100) hi-first. Then:
  - tick(99) gives mip 0;
  - tick(1) gives mip 0x80;
  - tick(1) gives mip 0x80.
- **AC-C4 64-bit compare (1 test).** cmp ← (1, 0) lo-first. Then:
  - (a) tick(2^32 - 1) gives mip 0;
  - (b) tick(1) gives 0x80;
  - (c) a store of 10 to B+0x4000, with no tick, gives 0;
  - (d) tick(10) gives 0x80;
  - (e) cmp ← (0xFFFFFFFF, 0xFFFFFFFF) hi-first gives 0.
- **AC-C5 store order and recompute per store (1 test).** cmp ← (0, 100), then tick(150) gives mip 0x80. Then, with no tick between stores:

  | Step | mip after |
  | --- | --- |
  | hi-first: store 0 to B+0x4004 | 0x80 |
  | then store 200 to B+0x4000 | 0 |
  | tick(100) (mtime 250) | 0x80 |
  | lo-first: store 0 to B+0x4000 (transient 0:0) | 0x80 |
  | then store 1 to B+0x4004 | 0 |

- **AC-C6 exact words (1 test).** cmp ← (0xFFFFFFFF, 0xFFFFFFFF) hi-first, then tick(15) gives 0. Then cmp ← (0, 16) lo-first gives 0, and tick(1) gives 0x80.
- **AC-C7 MSIP (1 test).** cmp ← (0xFFFFFFFF, 0xFFFFFFFF). Then:
  - (a) a store of 1 to B gives mip 0x08;
  - (b) tick(1) gives 0x08;
  - (c) a store of 0 to B gives 0;
  - (d) cmp ← (0, 0) gives 0x80, then a store of 1 to B gives 0x88;
  - (e) a store of 0 to B gives 0x80.

**Through the CPU (`clint.test.mjs`)**
- **AC-C8 timer interrupt and handler clear (1 test).**
  - Given: `arm(cpu)`, mie 0x80, mstatus 0x8, `addi x6,x0,1` `0x00100313` at PC, cmp ← (0, 100) and tick(100).
  - Step 1 passes the trap check (0x80000007, 0) with mstatus 0x1880, and mip stays 0x80.
  - At V, `sw x8,0(x5)` `0x0082A023` with x5 = B+0x4000 and x8 = 200. Step 2 gives pc = V+4 and mip 0.
- **AC-C9 software interrupt (1 test).**
  - Given: `arm(cpu)`, mie 0x08, mstatus 0x8, cmp ← (0xFFFFFFFF, 0xFFFFFFFF), x5 = B, x8 = 1, and `sw x8,0(x5)` at PC.
  - Step 1 gives pc = PC+4 and mip 0x08.
  - Step 2 passes the trap check (0x80000003, 0) with mepc PC+4 and mstatus 0x1880.

**Gates**
- **AC-G (orchestrator).** `make test` from a clean `build/` gives fail 0 and the same skip count as before this slice. The implementer reports the measured mangled size of `clint.js`.
- **AC-Doc (reviewer).** The `clint.js` header covers:
  - the register map and the DTS match;
  - that time comes only from `tick` and the core never reads a clock;
  - the `>=` rule and when the device recomputes (OQ5);
  - mip ownership (OQ6);
  - the unspecified accesses and what the code actually does with them (OQ7);
  - the reset state (OQ4);
  - the Linux access pattern.

  The `README.md` line names the wiring (`addDevice(0x11000000, 0x10000, clint(cpu))`) and `tick`.

**Must-redden** ("not" lists rows in the same AC that the mutant survives)

| Mutant | Killed by |
| --- | --- |
| hi read returns the lo word (`offset & 4` ignored, or `t >>> 32`) | C1 every row after "none". Not "none" |
| lo and hi swapped | C1 row tick(5) |
| tick assigns instead of adds | C1 rows tick(2^32-6), tick(1), tick(2^40), fractional second read. Not tick(5) |
| hi rounded (`Math.round`) | C1 row tick(2^32-6). Not tick(5) |
| hi ceiled | C1 row tick(5) |
| lo rounded | C1 fractional tick(2.5) |
| state at module level | C1 second device and fractional device |
| guest store sets mtime | C2 x6 and x7 |
| `>` instead of `>=` | C3 row 2; C6 last row; C8 step 1. Not C3 row 3 |
| no recompute on tick | C3 row 2; C4 (b), (d) |
| recompute before adding n | C3 row 2. Not row 3 |
| compare on lo word only | C4 (a) |
| compare on hi word only | C3 row 1; C4 (c); C5 row 2 |
| cmp words stored signed (Int32), or combined as `hi << 32 \| lo` | C4 (e); the shift form also C4 (a) |
| no recompute on store | C4 (c); C5 row 2; C7 (a); C8 step 2 |
| recompute only on hi-word stores | C4 (c); C5 row 2; C7 (a) |
| recompute only on lo-word stores | C5 row 5; C7 (a) |
| recompute uses the value before the store | C5 rows 2, 5 |
| mtimecmp held as one double (inexact above 2^53) | C6 "cmp ← (0, 16)" row |
| MSIP in the wrong bit | C7 (a); C9 |
| tick drops MSIP | C7 (b) |
| an msip store clobbers MTIP | C7 (d), (e) |
| MSIP never cleared | C7 (c) |
| mip not written to `cpu.c[0x344]` | C8 step 1; C9 step 2; every mip row |

Planned tests: 9 new, one per AC from C1 to C9. All of them test behaviour; none is a pin.

## Out of Scope
- The run loop, the tick rate and where the host calls `tick`, which belong to the runner slice.
- The DTS `timebase-frequency` (M5).
- WFI sleep and idle fast-forward.
- msip for harts above 0, and SMP.
- Readback of msip and mtimecmp, sub-word access, and guest writes to mtime (OQ7).
- The syscon and power-off device, and the UART.
- Counter CSRs (`time`, `rdtime`), which M-mode Linux does not use.

## Size impact
Mangled. The emulator is about 1.86 KB now (1736 + 126 B), and the budget is 12,288 B.
- **clint.js, about 140 B (range 120 to 170), about 1.1% of the budget:**
  - closure state and the device object, about 20;
  - the mtime load, about 22;
  - store with recompute, about 30;
  - tick with the MSIP/MTIP write, about 65.
- **Bloat line:** above 200 B is a finding. It suggests a decode table, size handling, readback code, mtimecmp reset code, carry code for a 2-word mtime, or a read-modify-write of mip.
- **Cut first:** MSIP (about 12 B). Single-hart Linux without SMP never writes msip. Cutting it removes C7 and C9 and leaves the DTS untouched.
- Nothing else is optional. Fractional ticks, per-instance state and the exact 64-bit compare all come free with the smallest form.

## Size tricks
For the orchestrator to add, with measured bytes:
- mtime is one double, so a tick has no carry. The Bus's own mask floors and truncates for both words: lo is `t` and hi is `t / 2**32`.
- The register file can be a plain object keyed by offset, so there is no decode for stores. A mtimecmp that has never been written gives NaN, and the compare is false ("never fires"), with no reset code.
- The device owns mip, so it does one assignment and no read-modify-write.
- A store recomputes by calling `tick(0)`.

## Review tier
`standard`: a new device on the interrupt path, and it writes CPU state.
