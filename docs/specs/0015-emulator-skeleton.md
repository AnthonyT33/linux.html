# 0015 Emulator skeleton: CPU state, RAM bus, fetch-decode-execute (#15)

## Summary
This slice adds the first emulator code. `emulator/memory.js` provides a `Bus` that maps guest RAM at 0x80000000 (64 MiB by default) and does little-endian 8/16/32-bit loads and stores. The bus has a hook for registering memory-mapped device ranges, and any access outside RAM and the devices fails with a distinct `MemoryAccessError` that carries the address. `emulator/cpu.js` provides a `Cpu` with an `Int32Array(32)` register file in which x0 is forced to 0, an unsigned `pc`, and a per-instance dispatch table keyed by bits [6:0] of the instruction. `step()` fetches one word, dispatches it, executes it and then advances pc by 4. An opcode with no registered handler raises `IllegalInstructionError`, which carries pc and the instruction word.

There are no real instructions yet: tests register a handler on a custom opcode. The tests are `tests/*.test.mjs`, which `node --test` (and so `make test`) discovers. A root `package.json` with `"type": "module"` makes the `.js` sources ES modules.

The memory map comes from docs/notes/m1.md "Reference device tree and RAM layout (#11)" and proc-20261121-reference-dtb-layout: RAM at 0x80000000, UART at 0x10000000/0x100, CLINT at 0x11000000/0x10000.

**Amended 2026-11-21** for the owner's "Size is the primary goal" directive (PROJECT.md): added `## Size impact`, relaxed constraints that forced extra code (error text, dispatch-table shape, Bus internals), settled the `hex` coupling question, and added four reviewer-found test gaps (AC-M5, AC-M12, AC-M15, AC-C2). Every other AC and API is unchanged.

## Assumptions & Open Questions
Defaults applied, owner may object.
1. **Existing `tests/makefile-test.sh` breaks.** Line 34 asserts that `make test` reports `tests 0`, and line 10 says "make test must pass with zero tests". Once this slice adds tests, that check fails. The dispatch puts "the existing shell tests" out of scope. [ASSUMPTION] The minimal edit in AC-P2 is still in scope, because without it the slice turns an existing test red. If you disagree, drop AC-P2 and accept a red `makefile-test.sh`.
2. **Test discovery scope.** `make test` runs a bare `node --test`. On Node 24.22.3 (the Dockerfile pin) that globs the whole repo for `**/*.test.{js,mjs,cjs}`, `**/*-test.*`, `**/*_test.*`, `**/test-*.*`, `**/test.*` and `**/test/**/*.*` (js/mjs/cjs), skipping node_modules. That includes the git-ignored `build/` (downloads in `build/ref`, `build/cx`). No file there matches today, and `tools/*.mjs` do not match either. [ASSUMPTION] The Makefile stays unchanged. If stray matches ever appear, narrow the recipe to `node --test "tests/**/*.test.mjs"`. That change still satisfies makefile-test.sh line 52's substring check.
3. **Module format.** [ASSUMPTION] Add a root `package.json` containing exactly `{"private": true, "type": "module"}`: no dependencies, no scripts (make stays the entry point). The `.js` sources then load as ESM without depending on Node's syntax-detection fallback. Tests are `.mjs`, which matches `tools/*.mjs`. `.mjs` files are always ESM, so tools are unaffected. The Milestone 4 packer must handle `import`/`export` when inlining (out of scope here).
4. **Misaligned accesses.** [ASSUMPTION] The bus serves misaligned accesses inside one region transparently, byte by byte and little-endian. The RISC-V spec lets the execution environment either do this or trap. Whether load/store *instructions* raise misaligned exceptions is a trap decision for Milestone 3, and nobody has checked what mini-rv32ima does here.
5. **Handlers that set pc** (jumps and branches, later): `step()` always adds 4 after the handler runs. How a jump suppresses that is decided when the first control-flow instruction lands, not here.
6. **Fetch alignment:** this slice does no pc alignment check. Instruction-address-misaligned is a Milestone 3 trap.
7. **Shared `hex` helper (decided).** cpu.js imports a `hex` export from memory.js rather than keeping its own copy. Reason: it is the smaller option (a duplicate costs about 55 bytes; one extra import name costs almost nothing once modules are inlined and names mangled), it removes duplicated logic, and it keeps coupling one-directional (cpu.js to memory.js; memory.js still imports nothing). There is no forcing reason for two copies: both files ship together and `hex` is used now by both error classes, so it is not API "for later".

## Data Model Delta
Artifacts added: `package.json`, `emulator/memory.js`, `emulator/cpu.js`, `tests/memory.test.mjs`, `tests/cpu.test.mjs`. Changed: `tests/makefile-test.sh` (lines 10 and 33-35 only), `tests/README.md`, `emulator/README.md`. The Makefile is unchanged. PROJECT.md has no pin registry or baselined units, so there is nothing to mark.

**Size freedom (applies to everything below).** Only the names, fields and behaviours listed are API. Anything not listed (internal helpers, table shapes, message wording beyond the required hex values, RangeError messages) is the implementer's choice and should be the most compact correct form. Tests must observe behaviour only: no test may assert on internal helpers, the dispatch table's type or length, or error text other than the required hex values.

### `emulator/memory.js` (ES module) exports
- `RAM_BASE` = `0x80000000` (Number, unsigned).
- `DEFAULT_RAM_SIZE` = `0x4000000` (67,108,864: the 64 MB of the reference machine).
- `hex(n)`: returns `'0x'` plus the 8 lowercase hex digits of `n >>> 0`, zero-padded. Shared by both error classes (Open Question 7). Not tested directly; observed only through error messages (AC-M5, AC-C4).
- `class MemoryAccessError extends Error`
  - Fields: `address` (unsigned 32-bit Number, the *requested start address* of the access), `size` (1, 2 or 4), `kind` (`'load'` or `'store'`).
  - `name === 'MemoryAccessError'`.
  - `message` contains the address as `0x` plus 8 lowercase hex digits, for example `0x84000000`. No other message text is required; shorter is better.
- `class Bus`
  - `constructor(ramSize = DEFAULT_RAM_SIZE)`: `ramSize` is a positive integer byte count; validating it is out of scope.
  - `ram`: `Uint8Array(ramSize)`, zero-filled. The guest byte at `RAM_BASE + i` is `ram[i]`. It is exposed so tests and the future loader can place bytes directly.
  - `load8(addr)`, `load16(addr)`, `load32(addr)` return a Number, zero-extended and unsigned: `0 <= v < 2**(8*size)`. `load32` of an all-ones word returns `0xFFFFFFFF`, never `-1`.
  - `store8(addr, value)`, `store16(addr, value)`, `store32(addr, value)` return `undefined`. They write only the low 8, 16 or 32 bits of `value` (negative values are allowed) and never touch other bytes.
  - `addDevice(base, size, device)` returns `undefined`. It maps `[base, base+size)` to `device`, an object with:
    - `load(offset, size)`, which returns a Number;
    - `store(offset, size, value)`.
  - These are the only public members. Internal helpers (for example one generic sized load/store the six methods delegate to, or a region list) are private by convention, are not API and must not be tested.
- Bus rules (these are the invariants):
  - **Address normalisation.** Every `addr` and `base` argument is taken as `addr >>> 0`, so the signed int32 form from an `Int32Array` register (for example `-2147483648`) addresses the same byte as `0x80000000`. Guest-derived addresses are never trusted to be in unsigned form.
  - **One region per access.** An access is served only if all `size` bytes `[addr, addr+size)` lie inside RAM `[RAM_BASE, RAM_BASE+ramSize)` or inside a single device range. Otherwise it throws `MemoryAccessError` with the requested `addr`, `size` and `kind`.
  - **Atomic access.** A failing store writes no bytes and calls no device. A failing load calls no device.
  - **Device calls.**
    - `offset = addr - base` (unsigned).
    - A load returns `device.load(offset, size)` masked to `size` bytes, then made unsigned.
    - A store calls `device.store(offset, size, value)` with `value` masked to `size` bytes and made unsigned.
    - Device accesses never read or write `ram`.
    - Exactly one handler method is called, once, per served device access.
  - **No overlaps.** `addDevice` throws `RangeError` if the new range overlaps RAM or an already registered device. Ranges are half-open, so adjacent ranges (one's end equals the other's base) are accepted. A rejected call leaves existing mappings unchanged and adds no mapping of its own. The RangeError message is unconstrained (only the type is tested).
  - **Region lookup freedom.** Internally RAM may be just another mapped region (for example a built-in device over `ram` in the same list as real devices, which also makes the RAM-overlap check fall out of the device-overlap check), provided every invariant above holds: no overlaps, atomic stores, device values masked and unsigned, and `ram` exposed as the guest bytes.

### `emulator/cpu.js` (ES module; imports `RAM_BASE` and `hex` from `./memory.js`) exports
- `class IllegalInstructionError extends Error`
  - Fields: `pc` (unsigned), `instruction` (unsigned 32-bit word).
  - `name === 'IllegalInstructionError'`. It is not a `MemoryAccessError`.
  - `message` contains both values as `0x` plus 8 lowercase hex digits. No other message text is required.
- `class Cpu`
  - `constructor(bus)` sets:
    - `this.bus = bus`;
    - `this.regs = new Int32Array(32)`, all zero;
    - `this.pc = RAM_BASE`, an unsigned Number (pc is always kept unsigned via `>>> 0`);
    - an empty per-instance dispatch table keyed by bits [6:0]. Any structure works (array, sparse array, object, Map); it need not have 128 entries. Its name and shape are not API.
  - `register(opcode, handler)` returns `undefined`.
    - `opcode` must be an integer from 0 to 127; anything else throws `RangeError` (message unconstrained).
    - `handler(cpu, instruction)` returns nothing; `instruction` is the unsigned word.
    - Registering the same opcode again replaces the earlier handler.
  - `step()` returns `undefined`. In order:
    1. `instruction = bus.load32(pc)`. A `MemoryAccessError` propagates unchanged and the state is unchanged.
    2. `handler = table[instruction & 0x7F]`. If there is none, throw `IllegalInstructionError(pc, instruction)` with pc and regs unchanged.
    3. Call `handler(this, instruction)`. During the call, `cpu.pc` is still the address of this instruction.
    4. Set `regs[0] = 0`. Handlers write `cpu.regs[rd]` directly, and this one store enforces x0 for every instruction.
    5. `pc = (pc + 4) >>> 0`.
- Coupling is one-directional: `cpu.js` uses only `bus.load32`, `RAM_BASE` and `hex`, and `memory.js` imports nothing.
- Test handlers use opcode `0x0B` (RISC-V *custom-0*, never used by RV32IMA). The tests' illegal words are `0x00000000` (defined illegal), `0xFFFFFFFF`, `0x00000013` (unregistered) and `0x0000004B` (an F-extension opcode, never ours). These tests stay valid once real instructions are registered.

### Trust and atomicity
The bus has no external callers. Guest-controlled inputs (addresses and values) are normalised and masked as stated above. The only multi-byte mutation is a store, and it is all-or-nothing (AC-M10).

## Acceptance Criteria (GIVEN/WHEN/THEN)
In the memory ACs, `E = 0x80001000` is the end of a `new Bus(4096)`, and `DEV` is a recording fake device (it logs each call, and `load` returns a configured value). Bullets marked **(added)** are the four reviewer-found gaps; each is one new test.

**Memory (`tests/memory.test.mjs`)**
- **AC-M1 (default RAM, 2 tests).**
  - GIVEN `new Bus()`, WHEN `load8(0x83FFFFFF)` and then `load8(0x84000000)`, THEN the first returns 0 and the second throws `MemoryAccessError` with `address === 0x84000000`.
  - GIVEN `new Bus(4096)`, WHEN `store8(RAM_BASE+5, 0xAB)`, THEN `ram[5] === 0xAB` and `load8(RAM_BASE+5) === 0xAB`.
- **AC-M2 (little-endian 16/32-bit, 3 tests).**
  - WHEN `store32(RAM_BASE, 0x11223344)`, THEN `ram[0..3]` is `44 33 22 11`, and `load16(RAM_BASE) === 0x3344` and `load16(RAM_BASE+2) === 0x1122`.
  - GIVEN `ram[8..11] = 78 56 34 12`, WHEN `load32(RAM_BASE+8)`, THEN the result is `0x12345678`.
  - WHEN `store16(RAM_BASE+4, 0xBEEF)`, THEN `ram[4] === 0xEF`, `ram[5] === 0xBE` and `ram[6] === 0`.
- **AC-M3 (zero-extension and truncation, 2 tests).**
  - Loads: GIVEN `ram[0] = 0x80` and `ram[2..3] = FF FF`, THEN `load8(RAM_BASE) === 0x80` and `load16(RAM_BASE+2) === 0xFFFF`. After `store32(RAM_BASE+4, -1)`, `load32(RAM_BASE+4) === 0xFFFFFFFF`.
  - Stores: WHEN `store8(RAM_BASE+8, 0x1FF)`, THEN `ram[8] === 0xFF` and `ram[9] === 0`. WHEN `store16(RAM_BASE+10, 0x12345)`, THEN `ram[10..11]` is `45 23` and `ram[12] === 0`.
- **AC-M4 (signed address form, 2 tests).**
  - GIVEN `ram[0] = 0x5A`, WHEN `load8(-2147483648)`, THEN the result is `0x5A`. WHEN `store32(-2147483648 + 4, 0x01020304)`, THEN `ram[4..7]` is `04 03 02 01`.
  - WHEN `load8(-1)`, THEN it throws `MemoryAccessError` with `address === 0xFFFFFFFF`.
- **AC-M5 (out-of-range loads 8/16/32, 3 tests).**
  - WHEN `load8`, `load16` and `load32` each at `E`, THEN each throws `MemoryAccessError` with `address === E`, matching `size` (1, 2, 4), `kind === 'load'`, and `message` containing `0x80001000`.
  - WHEN each size loads at `0x7FFFFFFF` and at `0x00000000`, THEN each throws with that address.
  - **(added)** WHEN `load8(0)`, THEN the error's `message` contains `0x00000000` (zero padding to 8 digits).
- **AC-M6 (out-of-range stores 8/16/32, 2 tests).**
  - WHEN `store8`, `store16` and `store32` each at `E`, THEN each throws with `address === E`, matching `size` and `kind === 'store'`.
  - WHEN each size stores at `0x7FFFFFFF` and at `0x00000000`, THEN each throws with that address, and `ram` is still all zeros.
- **AC-M7 (misaligned in range, 2 tests).**
  - WHEN `store32(RAM_BASE+1, 0x11223344)`, THEN `ram[1..4]` is `44 33 22 11`, `ram[0] === 0`, `ram[5] === 0`, and `load32(RAM_BASE+1) === 0x11223344`.
  - Then `load16(RAM_BASE+3) === 0x1122`.
- **AC-M8 (last valid accesses at the RAM end, 2 tests).**
  - Aligned: WHEN `store32(E-4, 0xA1B2C3D4)`, THEN `load32(E-4) === 0xA1B2C3D4`, `load16(E-2) === 0xA1B2` and `load8(E-1) === 0xA1`.
  - Misaligned: `load32(E-5)` and `load16(E-3)` succeed and return the little-endian bytes at those positions.
- **AC-M9 (straddling the RAM end: loads, 1 test).** WHEN `load16(E-1)`, `load32(E-3)`, `load32(E-2)` and `load32(E-1)`, THEN each throws `MemoryAccessError` whose `address` is the requested start (not `E`), with matching `size` and `kind === 'load'`.
- **AC-M10 (straddling the RAM end: stores are atomic, 1 test).** GIVEN `ram[4092..4095]` set to `0x5A`, WHEN `store32(E-2, 0xAABBCCDD)` and `store16(E-1, 0xBEEF)`, THEN each throws with the requested address and `kind === 'store'`, and `ram[4092..4095]` are all still `0x5A`.
- **AC-M11 (device load dispatch, 2 tests).**
  - GIVEN `addDevice(0x10000000, 0x100, DEV)` with `DEV.load` returning `0x12345678`, WHEN `load8(0x10000005)`, `load16(0x10000002)` and `load32(0x100000FC)`, THEN:
    - `DEV.load` is called once per access with `(5,1)`, `(2,2)` and `(0xFC,4)`;
    - the results are `0x78`, `0x5678` and `0x12345678`;
    - `DEV.store` is never called.
  - GIVEN `DEV.load` returns `-1`, WHEN `load32(0x10000000)`, THEN the result is `0xFFFFFFFF`.
- **AC-M12 (device store dispatch, 2 tests).**
  - WHEN `store8(0x10000000, 0x1FF)`, `store16(0x10000010, 0xABCDE)` and `store32(0x10000004, -559038737)`, THEN `DEV.store` receives `(0,1,0xFF)`, `(0x10,2,0xBCDE)` and `(4,4,0xDEADBEEF)` in that order.
  - Then `DEV.load` was never called and `ram` is still all zeros.
  - **(added, folded into case 2, 0 new tests)** Case 2 also asserts `DEV.store`'s call list is non-empty, so it cannot pass vacuously when no store reached the device.
- **AC-M13 (device range edges, 2 tests).**
  - `load8(0x100000FF)` calls `DEV.load(0xFF,1)`.
  - Each of the following throws `MemoryAccessError` with that address and calls neither `DEV` method:
    - `load8(0x10000100)`;
    - `load32(0x100000FE)`, which straddles the device's end;
    - `store16(0x100000FF, 1)` (`kind === 'store'`).
- **AC-M14 (two devices stay independent, 1 test).**
  - GIVEN a UART-like `A` at `0x10000000/0x100` and a CLINT-like `B` at `0x11000000/0x10000`:
    - WHEN `load32(0x11004000)`, THEN only `B.load(0x4000,4)` is called.
    - WHEN `store8(0x10000000, 0x41)`, THEN only `A.store(0,1,0x41)` is called.
- **AC-M15 (addDevice rejects overlaps, 3 tests).**
  - GIVEN `new Bus(4096)`, WHEN `addDevice(0x80000FF0, 0x100, X)`, THEN it throws `RangeError`. GIVEN `A` at `0x10000000/0x100`, WHEN `addDevice(0x100000F0, 0x100, B)`, THEN it throws `RangeError`, and `load8(0x100000F0)` still reaches `A` with offset `0xF0`.
  - Adjacent ranges are accepted and reached: `C` at `0x10000100/0x100` receives `load8(0x10000100)` as `(0,1)`, and `D` at `0x7FFFFF00/0x100` receives `load8(0x7FFFFFFF)` as `(0xFF,1)`.
  - **(added)** GIVEN `A` at `0x10000000/0x100` and the rejected `addDevice(0x100000F0, 0x100, B)`, WHEN `load8(0x10000100)` (inside the rejected range, outside `A`), THEN it throws `MemoryAccessError` and `B` is never called.

**CPU (`tests/cpu.test.mjs`; `new Bus(4096)` unless stated)**
- **AC-C1 (initial state, 1 test).** GIVEN `new Cpu(bus)`, THEN:
  - `cpu.bus === bus`;
  - `cpu.regs` is an `Int32Array` of length 32, all 0;
  - `cpu.pc === 0x80000000`, with strict equality to the unsigned value.
- **AC-C2 (pc advances by 4, opcode bits [6:0], 3 tests).**
  - GIVEN `ram[0..3]` holds the word `0x0000000B` and `register(0x0B, h)`, WHEN `step()`, THEN:
    - `h` is called once with `(cpu, 0x0000000B)`;
    - `cpu.pc === 0x80000004`.
  - GIVEN the words `0x0000000B` and `0x0000008B` at `RAM_BASE` and `RAM_BASE+4`, WHEN `step()` runs twice, THEN:
    - `h` is called twice, with instructions `0x0B` then `0x8B`;
    - `cpu.pc` as seen inside `h` is `0x80000000` then `0x80000004`;
    - the final `cpu.pc === 0x80000008`.
  - **(added)** GIVEN the word `0x8000008B` at `RAM_BASE` and `register(0x0B, h)`, WHEN `step()`, THEN `h` receives `instruction === 0x8000008B` (unsigned, strict equality).
- **AC-C3 (x0 stays zero, 2 tests).**
  - GIVEN `h` sets `cpu.regs[0] = 7` and `cpu.regs[5] = 9`, WHEN `step()`, THEN `regs[0] === 0` and `regs[5] === 9`.
  - GIVEN `h` sets `regs[0] = -1` on its first call and records `regs[0]` when it is entered, WHEN `step()` runs twice, THEN the recorded value on the second entry is 0 and `regs[0] === 0` at the end.
- **AC-C4 (unknown opcode raises illegal instruction, 3 tests).**
  - GIVEN no handlers, word `0` at `RAM_BASE` and `regs[1] = 42`, WHEN `step()`, THEN:
    - it throws `IllegalInstructionError` with `pc === 0x80000000` and `instruction === 0`;
    - the error is not an `instanceof MemoryAccessError`;
    - `cpu.pc` is unchanged and `regs[1] === 42`.
  - GIVEN `cpu.pc = 0x80000008` and word `0xFFFFFFFF` there, WHEN `step()`, THEN:
    - `error.pc === 0x80000008` and `error.instruction === 0xFFFFFFFF`, unsigned;
    - `message` contains `0x80000008` and `0xffffffff`.
  - GIVEN `register(0x0B, h)` and the word `0x00000013` (and, in a second run, `0x0000004B`), WHEN `step()`, THEN it throws `IllegalInstructionError` and `h` is not called.
- **AC-C5 (fetch outside memory, 2 tests).**
  - GIVEN `cpu.pc = 0`, WHEN `step()`, THEN it throws `MemoryAccessError` with `address === 0`, `size === 4` and `kind === 'load'`, and `cpu.pc === 0` afterwards.
  - GIVEN `cpu.pc = E-2`, THEN the error's `address === E-2`.
- **AC-C6 (register validation and replacement, 2 tests).**
  - `register(128, h)`, `register(-1, h)` and `register(1.5, h)` each throw `RangeError` (type only; no message assertion).
  - GIVEN `register(0x0B, h1)` and then `register(0x0B, h2)`, WHEN `step()` on `0x0B`, THEN only `h2` is called.

**Packaging and docs**
- **AC-P1 (discovery, 0 dedicated tests).** GIVEN the root `package.json` from Data Model Delta, WHEN `make test` runs in the container (`LHTML_IN_CONTAINER=1`, proc-20261121-makefile-container-wrapper), THEN Node runs both `tests/*.test.mjs` files with no module-type warning, exits 0 and reports `fail 0`. Checked by AC-P2 and by every test importing the `.js` sources.
- **AC-P2 (makefile-test.sh, 1 edited check).** Replace the "passes with zero tests" check with one that passes only when `make test` exits 0, the output contains `fail 0`, and the output does not contain `tests 0`. Update the line 10 comment to match. Nothing else in the file changes.
- **AC-D1 (header comments, reviewer-checked, 0 tests).** Each of `emulator/memory.js`, `emulator/cpu.js`, `tests/memory.test.mjs` and `tests/cpu.test.mjs` opens with a comment saying what the file is for and how it fits the fetch-decode-execute cycle or the memory map (the learning goal). `package.json` is JSON and is exempt. This is pin-only: a comment has no runtime behaviour, and "explains its role" cannot be checked by machine. A pin on comment syntax would catch nothing real, so the reviewer checks it.
- **AC-D2 (READMEs, reviewer-checked, 0 tests).** `emulator/README.md` drops "Empty until Milestone 2" and names the two files. `tests/README.md` names the two test files and says how they are run.

**Must-redden mutants**

| Mutant | Killed by (case) |
| --- | --- |
| Big-endian composition | M2 (all three cases) |
| `load32` returns signed (`\|0`) | M3 loads (`0xFFFFFFFF`); C4 case 2 (`instruction`); C2 case 3 |
| `load8`/`load16` sign-extend | M3 loads (`0x80`, `0xFFFF`) |
| A store writes extra bytes | M2 case 3 (`ram[6]`), M3 stores (`ram[9]`, `ram[12]`), M7 (`ram[5]`) |
| No `>>> 0` on addresses | M4 both cases |
| Upper bound checks the start only | M9 (all), M10; *not* M5 (its start is `E` either way) |
| Off by one (`addr+size >= end`) | M8 aligned (`load32(E-4)`, `load8(E-1)`), M1 (`0x83FFFFFF`) |
| Lower bound check dropped | M5/M6 at `0x7FFFFFFF` and `0` (would return `undefined` instead of throwing) |
| Partial store before the bound check | M10 (`0x5A` sentinels); *not* M6 (out-of-range typed-array writes are no-ops) |
| Alignment rounding (`addr & ~3`) or misaligned throws | M7, M8 misaligned |
| Error `address` is the first bad byte | M9 (`E-2`, `E-3`); C5 case 2 |
| `hex` not zero-padded (bare `toString(16)`) | M5 case 3 only (`0x0`); every other message value already has 8 digits |
| Wrong `kind` on stores | M6, M10, M13 (`store16`) |
| Device gets an absolute address or no size | M11, M12 |
| Device load or store value not masked or not unsigned | M11 (`0x78`, `0xFFFFFFFF`), M12 (`0xFF`, `0xDEADBEEF`) |
| Device store dropped (no call) | M12 case 1; M12 case 2 via its non-empty guard |
| Device range end inclusive | M13 `load8(0x100000FF+1)` i.e. `load8(0x10000100)` |
| Device check covers the start only | M13 `load32(0x100000FE)` |
| Only the first device is searched, or every device is called | M14 |
| No overlap check, or no RAM overlap check | M15 case 1 |
| Overlap check inclusive (rejects adjacent ranges) | M15 case 2 |
| Rejected device still mapped (added before the check) | M15 case 3; *not* M15 case 1 when lookup finds `A` first |
| Wrong default RAM size (smaller or larger) | M1 case 1 |
| pc not advanced, or `+1` | C2 cases 1 and 2 |
| pc advanced before execute | C2 case 2 (pc seen inside `h`); C4 case 1 if it advances before dispatch |
| pc kept signed | C1, C2 |
| Handler gets a signed instruction (`\|0` in `step`) | C2 case 3 only; C4 case 2 does not reach a handler |
| Dispatch mask `0xFF` | C2 case 2 (`0x8B`), C2 case 3 |
| Dispatch mask `0x3F` | C4 case 3 (`0x4B`) |
| Dispatch on bits [31:25] | C2 case 1 |
| x0 zeroed before execute | C3 case 1 |
| All registers cleared | C3 case 1 (`regs[5]`) |
| Unknown opcode skipped or sent to a fallback handler | C4 cases 1 and 3 |
| Illegal error carries the advanced pc | C4 cases 1 and 2 |
| Fetch error swallowed or converted | C5 |
| `register` not validated | C6 case 1 |
| First registration wins | C6 case 2 |

Planned tests: the 39 existing tests plus 3 new ones (M5 case 3, M15 case 3, C2 case 3) and one strengthened assertion (M12 case 2), plus one edited shell check.

## Out of Scope
- Real instruction semantics, immediate decoding and sign-extension helpers.
- Traps and exceptions as guest-visible state, CSRs and privilege.
- Jump/branch pc conventions (Open Question 5) and alignment traps (Open Questions 4 and 6).
- Real devices (UART, CLINT, syscon) and the run loop, trace and single-step hooks (Milestone 3).
- Validating `ramSize`, or the `size` and type of `addDevice` arguments.
- Removing devices.
- Browser packing of ES modules, and `make size` (no `linux.html` exists).
- Converting the existing shell tests, apart from the one check in AC-P2.

Non-functional constraints:
- `emulator/*.js` must stay browser-safe: no `node:` imports, `require`, `Buffer` or `fs`. Only typed arrays and DataView are allowed.
- Comments explain why.
- Each file stays well under 500 lines.
- No build outputs are committed.

## Size impact
Measured as source with comments and whitespace stripped, before name mangling (no `make size` for the emulator yet). Budget: 12 KiB = 12,288 bytes.

| File | First version (3ba2f6a) | Target (compact sketch) |
| --- | --- | --- |
| `emulator/memory.js` | about 2.1 KB | about 1.2 KB (includes the shared `hex`) |
| `emulator/cpu.js` | about 0.9 KB | about 0.55 KB (0.6 KB sketch less the duplicate `hex`) |
| Total | about 3.0 KB, 24% of budget | about 1.75 KB, about 14% of budget; name mangling should bring it near 1.3 KB (about 11%) |

A total materially above about 1.9 KB stripped is a bloat finding for the reviewer. The size directive is met by the relaxations above: one generic sized access behind the six methods, RAM as one region in the device list, any dispatch structure, and messages that are the hex values and little else.

Cut first if the budget gets tight (each would need an owner-approved spec change, since it removes an AC):
1. `register` opcode validation (AC-C6 case 1): it guards only against our own programming errors, never guest input.
2. The `size` and `kind` fields of `MemoryAccessError` (AC-M5/M6/M9/M10/M13 assertions on them), keeping only `address`, which Milestone 3 traps need for `mtval`.
3. The `addDevice` overlap check (AC-M15 cases 1 and 3): devices are registered by our own code at fixed addresses.

## Review tier
`standard`: this slice sets up the core emulator API contract, adds the module/package setup and edits an existing test.
