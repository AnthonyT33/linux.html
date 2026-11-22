# 0028 Syscon: power-off and restart register (#29)

## Summary
This slice adds `emulator/syscon.js`, which exports `syscon(stop)`. It returns a plain Bus device `{load, store}`, and the host maps it where the reference device tree puts it: `bus.addDevice(0x11100000, 0x1000, syscon(stop))`. A store of exactly 0x5555 (the tree's `syscon-poweroff` value) or 0x7777 (`syscon-reboot`) calls `stop(value)` synchronously inside the guest's store. Any other value is ignored. Every load reads 0, which Linux's read-modify-write needs (OQ4). The device has no state. It never resets or halts anything itself: the host decides what "stop" means. The Node runner is #32 and is not built here. Cpu, Bus, rv32i, the CLINT and the UART do not change. Expected size is about 75 B mangled, the smallest device so far. Tests come first.

## Assumptions & Open Questions
These are defaults. The owner may object to any of them.
1. **Address and layout (reference DTS, `docs/notes/ref-machine.dts`).** `syscon@11100000` has `reg` size 0x1000 and compatible `syscon`. The `poweroff` node (`syscon-poweroff`) and the `reboot` node (`syscon-reboot`) both point at it with `regmap`, `offset = 0` and no `mask`. With no `mask`, both drivers default it to 0xFFFFFFFF, so they write the whole value. The syscon regmap has 32-bit registers and no `reg-io-width`, so it uses the default width of 4. Linux therefore makes one aligned 32-bit access at offset 0. The m1 notes (memory map table) record that mini-rv32ima handles a store to 0x11100000 the same way: 0x5555 prints `POWEROFF` and stops, and 0x7777 restarts.
2. **Callback: `stop(value)` gets the raw stored value [recommended default].** The issue asks for "reason and exit code". The value already is the reason: 0x5555 means power off and 0x7777 means restart. The host maps it to an exit code, for example power-off to 0, and #32 decides what restart does (restart the machine or exit). The device carries no strings or codes. That costs 0 B, against about 25 B for something like `stop(v == 0x5555 ? 'poweroff' : 'reboot', 0)`. Neither Linux path carries a guest-chosen code, so a second argument would always be a constant. A side benefit: the host only ever sees one of two values, so it needs no validation of its own (AC-S3).
3. **No sifive test finisher codes (0x3333 | code << 16) [recommended default].** The reference tree does not use `sifive,test`, and `syscon-poweroff` cannot express a fail code. Linux never writes 0x3333 to this register. The boot test (#32) detects failure by a timeout or a missing prompt, not by an exit code. So 0x3333 and any value with upper bits set are ignored like every other value. If guest-reported exit codes are wanted later, that is a new candidate of about 15 B (it goes in `docs/notes/size-candidates.md`), and it needs a DTS change.
4. **Loads read 0 [ASSUMPTION, checked by the M3 boot test].** In the pinned kernel 6.18.64 (proc-20261121-kernel-pin-618), both `syscon-poweroff` and `syscon-reboot` call `regmap_update_bits(map, 0, 0xFFFFFFFF, value)`. The mmio regmap has no `reg_update_bits` and no cache, so it reads the register first (`readl`). It writes only if `(old & ~mask | value) != old`, which is `value != old` here. A load that reads 0 differs from both values, so the write always happens, including on a second attempt. The smallest form, `load(){}`, returns undefined, which the Bus mask turns into 0. A load must exist, though. If it were missing, the Bus would throw a TypeError at power-off, and that would surface as a host error.
5. **What happens after `stop`.** `stop` is called once for each matching store, synchronously, before the store instruction retires.
   - If `stop` returns, the store completes and the guest keeps running (pc advances, no trap). Linux would then wait 1 s and print "Unable to poweroff system", so the host must stop stepping. That is #32's job.
   - If `stop` throws, the error propagates out of `cpu.step()` with pc still at the store and no trap entry, because cpu.js rethrows anything that is not a trap.
   - The host must not throw a Number, or an object with a truthy `kind`. cpu.js would take either one for a guest trap (cause number, or MemoryAccessError).
   - There is no latch: a repeated store calls `stop` again.
6. **Other offsets and widths: unspecified, not tested.** The code ignores the offset and the width. A matching value stops at any offset in the window. An `sh` of 0x5555 or 0x7777 stops as well. An `sb` can never match, because the Bus masks it to 8 bits. Linux only does the one 32-bit store at offset 0. The header documents all of this.
7. **Name: `syscon.js` / `syscon(stop)` [recommended default].** The dispatch suggested `poweroff(stop)`, but the device also restarts. The name matches the DTS node, as `clint` and `uart` do. Export names are not shortened when minified, so `syscon` (6 characters) costs 2 B more than `uart` and 2 B less than `poweroff`.
8. **Which Linux paths write which value [ASSUMPTION, documentation only].** `poweroff` writes 0x5555. So does halt: on RISC-V, `machine_halt()` calls `do_kernel_power_off()`, as `machine_power_off()` does. `reboot` writes 0x7777. Our own init (M6) calls `reboot(2)` with POWER_OFF.
9. **For M5, not this slice.** Our DTS must keep `syscon@11100000` and the poweroff node with value 0x5555. The reboot node with 0x7777 is optional: dropping it saves DTB bytes and makes `reboot` fall back to a hang. The kernel config needs `CONFIG_MFD_SYSCON`, `CONFIG_POWER_RESET`, `CONFIG_POWER_RESET_SYSCON` and `CONFIG_POWER_RESET_SYSCON_POWEROFF`.

## Data Model Delta
There is no pin registry and there are no baselined units.

| File | Change | Owner |
| --- | --- | --- |
| `emulator/syscon.js` (new) | `syscon(stop)` device, with a header explaining why | implementer |
| `emulator/memory.js` | one comment line in the header map: `0x11100000 .. +0x1000 syscon (device, added with addDevice)` (0 B shipped) | implementer |
| `emulator/README.md` | one line for `syscon.js` | implementer |
| `tests/syscon.test.mjs` (new) | AC-S1 to S6 | test-writer |
| `tests/README.md` | list the new file | test-writer |

`cpu.js`, `rv32i.js`, `clint.js` and `uart.js` do not change.

**Device shape.** It follows the convention of `clint(cpu)` and `uart(out, rx)`:
- the device is an exported factory, and `stop` lives per instance in the closure;
- it has `load(offset, size)` and `store(offset, size, value)`, and the Bus masks values in both directions;
- `store` returns undefined, which SC.W needs (`memory.js`), so it is a method with braces and `stop`'s return value is discarded;
- there are no other methods and no state.

**Trust.** The guest controls the stored value. The device passes `stop` only 0x5555 or 0x7777, never anything else the guest wrote (AC-S3). There is nothing the host sets, nothing kept, and no multi-row action, so there is no atomicity concern.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness.**
- Setup: `bus = new Bus(4096)`, `log = []`, `bus.addDevice(S = 0x11100000, 0x1000, syscon(v => log.push(v)))`.
- Host accesses are `bus.go(S, 4[, v])`. Every store is a 32-bit store at offset 0, the only access Linux makes.

**Register (`syscon.test.mjs`)**
- **AC-S1 power-off value calls stop, per device (1 test).** In order:
  - (1) a store of 0x5555 returns `undefined`, and `log` is [0x5555];
  - (2) a second store of 0x5555 gives [0x5555, 0x5555] (no latch);
  - (3) device B, a second `syscon` built now on its own Bus with its own `logB`, takes a store of 0x5555: `logB` is [0x5555] and `log` is unchanged;
  - (4) a store of 0x7777 to device A gives `log` [0x5555, 0x5555, 0x7777], and `logB` is still [0x5555].
- **AC-S2 restart value calls stop (1 test).** On a fresh rig, a store of 0x7777 returns `undefined`, and `log` is [0x7777].
- **AC-S3 every other value is ignored (1 test).** On a fresh rig, store each of 0, 1, 0x1111, 0x3333, 0x5554, 0x5556, 0x7776, 0x7778, 0x15555, 0x17777 and 0xFFFFFFFF. Each store returns `undefined`, and `log` stays [] after all of them.
- **AC-S4 loads read 0 (1 test).** On a fresh rig:
  - (1) a load reads 0;
  - (2) after a store of 0x1234, it still reads 0;
  - (3) after a store of 0x5555, `log` is [0x5555] and the load still reads 0.

**Through the CPU (`syscon.test.mjs`)**
- **AC-S5 guest read-then-write, as regmap_update_bits does (1 test).**
  - Given: `rv32i(cpu)` on the harness bus, PC = RAM_BASE+0x400, x5 = S, x6 = -1, x8 = 0x5555.
  - Program: `lw x6,0(x5)` `0x0002A303`, `sw x8,0(x5)` `0x0082A023`.
  - After 2 steps: x6 = 0, `log` = [0x5555], pc = PC+8, and mcause (`cpu.c[0x342]`) is 0. The store retires and the guest keeps running.
- **AC-S6 a throwing stop unwinds the step (1 test).**
  - Given: the same CPU setup, but the device is `syscon(() => { throw E })` with `E = new Error('off')`, and x8 = 0x7777.
  - Program: `sw x8,0(x5)` at PC.
  - Then `cpu.step()` throws exactly E, pc is still PC, and mepc (`c[0x341]`) and mcause (`c[0x342]`) are both 0, so no trap was entered.

**Gates**
- **AC-G (orchestrator).** `make test` from a clean `build/` gives fail 0 and the same skip count as before this slice. The implementer reports the measured mangled size of `syscon.js`.
- **AC-Doc (reviewer).** The `syscon.js` header covers:
  - the register: base 0x11100000, size 0x1000, one 32-bit register at offset 0;
  - the DTS match: `syscon`, plus `syscon-poweroff` 0x5555 and `syscon-reboot` 0x7777, both offset 0 with the default mask (OQ1);
  - the `stop` contract: the raw value, synchronous, once per store, what a return does and what a throw does, and never throw a Number or an object with a `kind` (OQ2, OQ5);
  - why loads read 0: regmap reads before it writes (OQ4);
  - that any other value is ignored, 0x3333 and upper-bit codes included (OQ3);
  - what the code does with other offsets and widths (OQ6).

  The README line names the wiring `addDevice(0x11100000, 0x1000, syscon(stop))`.

**Must-redden** ("not" lists rows in the same AC that the mutant survives). Each row's killer was traced by applying the mutant to that row's fixture (proc-20260902-must-redden-clause-needs-verified-mutant-attribution).

| Mutant | Killed by |
| --- | --- |
| `stop` never called | S1 rows 1 to 4; S2; S5 `log`; S6 (no throw) |
| no value filter (stop on every store) | S3 every row; S4 row 3 (`log` would be [0x1234, 0x5555]) |
| `v && stop(v)` (any nonzero) | S3 every row except 0 |
| only 0x5555 handled | S1 row 4; S2; S6 |
| only 0x7777 handled | S1 row 1; S4 row 3; S5 |
| low 16 bits compared (`v & 0xFFFF`) | S3 0x15555 and 0x17777. Not the other rows |
| `v % 0x2222 == 0x1111` (odd multiples of 0x1111) | S3 0x1111 and 0x3333. Not 0, 0x15555 or 0x17777 (remainder 1) |
| `v % 0x1111 == 0` | S3 0, 0x1111, 0x3333 and 0xFFFFFFFF (= 0x1111 × 0xF000F) |
| range test `v >= 0x5555 && v <= 0x7777` | S3 0x5556 and 0x7776. Not 0x5554, 0x7778 or the 0x1xxxx rows |
| `stop()` without the value | S1 row 1; S2 |
| constant `stop(0x5555)` for both values | S1 row 4; S2. Not S1 rows 1 to 3 |
| `store` returns a value (expression arrow) | S3 return checks (`0 && ...` is 0); S1 row 1 and S2 return checks (`log.push` returns a number) |
| `stop` latched after the first call | S1 row 2 |
| `stop` held at module level (last device built wins) | S1 row 4 (A's call lands in `logB`). Not rows 1 to 3, which run before B is built or store to B itself |
| `load` missing | S4 row 1 (TypeError); S5 `lw` |
| load reads back the last store | S4 rows 2 (0x1234) and 3 (0x5555). Not S4 row 1 or S5, whose loads run on a fresh device |
| device catches `stop`'s throw | S6 |

Planned tests: 6 new, one per AC from S1 to S6. All of them test behaviour; none is a pin.

## Out of Scope
- The Node runner, the browser page and the run loop: they act on `stop`, map an exit code and restart (#32).
- Guest-chosen exit codes (the sifive test finisher's 0x3333 protocol) (OQ3).
- Our own DTS and the kernel config symbols (M5) (OQ9).
- Halting or resetting the CPU from inside the device. Interrupts, and a readable register.

## Size impact
Mangled. The emulator was about 2.1 KB before this slice (0027's base plus the UART's measured 105 B), and the budget is 12,288 B.
- **syscon.js, about 75 B (range 65 to 95), about 0.6% of the budget:**
  - the export, factory and object, about 30;
  - `load(){}`, about 9;
  - `store`: two exact compares joined with `|`, then `&&` the call, about 36.
- **Bloat line:** above 100 B is a finding. Likely causes are:
  - an offset or size check;
  - reason strings or exit codes built in the device;
  - a table or object of values;
  - a halted flag or a latch;
  - a try/catch around `stop`;
  - a register that reads back;
  - extra methods such as `halt` or `reset`.
- **Cut first:** the value filter (about 20 B). Without it, every store calls `stop` with the raw value and the host filters. Linux never stores anything else there, but that would move the check to the host (which then has three cases, not two) and break AC-S3. Nothing else is optional: a missing `load` crashes power-off (OQ4).

## Size tricks
For the orchestrator to add, with measured bytes:
- The device has no state: two methods and the host's callback. `load(){}` returns undefined, which the Bus mask turns into 0. That 0 is also exactly what regmap's read-modify-write needs to always issue the write.
- The raw value is the reason. No strings and no exit codes in the device; the host maps 0x5555 and 0x7777.
- Two exact values are one test, `a == v | b == v && stop(v)`. `|` on booleans is 1 B shorter than `||`, and it binds tighter than `&&`, so no parentheses are needed.
- No offset or width decode: Linux makes one 32-bit store at offset 0, and an `sb` can never match.
- The braced `store` method returns undefined for SC.W, and `stop`'s own return value is discarded at no cost.

## Review tier
`standard`: a new guest-facing device with a host-callback contract that #32 relies on (return and throw semantics through `cpu.step`).
