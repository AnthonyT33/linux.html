# 0043 Hand-written device tree (#47)

## Summary
Third Milestone 5 slice. `dts/machine.dts` is our own tree. It has only the nodes and properties a kernel needs to find RAM, the CPU and its interrupt controller, the CLINT timer, the UART console and the power-off register. `make dtb` compiles it with dtc to `build/dts/machine.dtb`, and `make test` builds it first. Learning goal: how a kernel discovers hardware. Each node in the DTS has a comment naming the driver that reads it, and the boot test checks one log line per discovered device.
- **Smallest tree that boots, verified live.** It uses 1-cell addresses and sizes, has no `model`, no root `compatible`, no `soc` bus, no `mmu-type`, no `status`, no `cpu-map` and no reboot node, has one CLINT compatible, and its bootargs are only `earlycon`. The console comes from `chosen/stdout-path`, so `console=ttyS0` is not needed. dtc 1.7.2 gives no warnings. The tree is 1058 B raw and 465 B with `gzip -9n`. The reference tree is 1536 B and 629 B gzipped, and it trips two dtc warnings.
- **Alignment finding, verified live.** `machine()` places the DTB at `64 MiB - 192 - length`. At 1058 B that address is not 8-aligned, and the reference kernel booted silently, without even earlycon. The build therefore pads the blob to a multiple of 64 B (1088 B), which keeps the reference tree's 64-B alignment. The emulator is unchanged.
- **Boots, verified live.** The reference 6.1.14 kernel with this tree gives earlycon through `stdout-path`, `Memory: 61392K/65536K`, the CLINT timer at 1000000 Hz and ttyS0 as the console. It then reaches login and a root shell, and `poweroff -f` stops with 0x5555. That run took 11.2 s and 69,133,312 steps, so the boot test joins the default `make test`. Our pinned 6.18.64 kernel reaches `console [ttyS0] enabled` with the same tree. That boot is an opt-in test here, and #48 owns the full boot.
- **Shipped bytes: 0 now.** `make`'s `DTB ?= build/dts/ref.dtb` stays as it is until #48. The payload saving, measured live, comes then: about 257 B gzipped.

## Assumptions & Open Questions
These are defaults applied by the orchestrator (2026-11-22). The owner may object.

1. **The issue text** comes from the dispatch.
2. **Bootargs are `"earlycon"` only [default applied].** `earlycon` with no options takes the UART from `stdout-path` and its 8250 OF earlycon match `ns16550a` (verified live on 6.1.14 and 6.18.64). `console=ttyS0` is dropped because the serial core makes the `stdout-path` port the preferred console (verified live: `console [ttyS0] enabled`). The explicit `uart8250,mmio,…` options are dropped too.
   - **Loglevel.** `CONSOLE_LOGLEVEL_DEFAULT=7` in our config (verified live) and no `quiet` or `loglevel=`, so every boot message up to KERN_INFO prints. That keeps decision #4 (boot messages kept).
   - **Possible cut later.** Dropping bootargs entirely (about 33 B raw) would lose only the early console before the 8250 driver probes. That is a Milestone 7 candidate, not done now: #48's first boot of our kernel needs earlycon to show early crashes.
3. **Only `riscv,isa = "rv32ima"` [default applied; recommendation for #48].** 6.1.14 reads only `riscv,isa`. 6.18.64 with our config has `RISCV_ISA_FALLBACK` unset and prints `this kernel does not parse "riscv,isa"`. It still boots to the console (verified live).
   - Options are: (a) leave it; (b) add `riscv,isa-base = "rv32i"` and `riscv,isa-extensions = "i","m","a"` (about +70 B raw); (c) set `CONFIG_RISCV_ISA_FALLBACK=y` in the fragment (0 DTB bytes).
   - Recommendation: (c) in #48, measured, because the DTB stays the same for both kernels. This slice keeps (a).
4. **`device_type = "cpu"` is kept [default applied].** Dropping it booted 6.1.14 only up to the log head (verified live, 16 B raw, 3 B gzipped). It is not verified on 6.18 or through poweroff, so it goes on the Milestone 7 list.
5. **The power-off node sits beside the syscon node, with `regmap` [default applied].** It is the only form verified through `poweroff -f`. The child form (`"syscon", "simple-mfd"`, about 27 B raw, 2 B gzipped) booted 6.1.14 up to the log head only, so it goes on the Milestone 7 list.
   - Our 6.18 config has no `POWER_RESET` or `MFD_SYSCON` (verified live), so this node binds only on the reference kernel for now. The issue asks for the node, and Milestone 6 decides how our kernel powers off.
6. **Standard node names [default applied].** The names are `uart`, `clint`, `syscon`, `poweroff` and `interrupt-controller`, matching the reference. Shorter names would save about 30 B raw and almost nothing gzipped, at a cost in readability. They go on the Milestone 7 list.
7. **Padding uses dtc's own alignment option (`-a 64`) [ASSUMPTION: present in dtc 1.7.2].** A fixed `-S 1088` is not acceptable, because it breaks as soon as the tree grows. If `-a` is missing, the implementer uses any dtc-native way that pads to a multiple of 64 and keeps header `totalsize` equal to the file length (AC3).
8. **The ttyS0 probe line's exact text [ASSUMPTION, from the format in docs/notes/m1.md].** The expected line is `ttyS0 at MMIO 0x10000000 (irq = 0, base_baud = 1048576) is a 16550A`: base_baud is clock-frequency / 16, and the type comes from `ns16550a`. If the live text differs only in the type name, the orchestrator amends AC9 after checking that the line comes from 8250_of.
9. **`make` stays on the reference DTB [default applied].** The packer and M4's page keep `build/ref/Image` with `build/dts/ref.dtb` until #48 switches both.
10. **Not decomposed.** One data file, one Makefile target and one test file.

## Data Model Delta
There is no persistent data, access control, audit trail or multi-row operation. **Trust boundary:** the tree is a committed input. Every value it states is checked against the emulator's behaviour (AC4 to AC8) and against what a real kernel does (AC9). Nothing comes from a user.

**`dts/machine.dts` (implementer).** These are the nodes and properties, exactly these. The DTS has a comment above every node, and above any property whose reason is not obvious, naming the kernel code that reads it. Comments cost 0 DTB bytes.

| Node | Properties | Read by / why |
|---|---|---|
| `/` | `#address-cells = <1>`, `#size-cells = <1>` | RV32: one cell per address and size. dtc warns if they are absent. |
| `/chosen` | `bootargs = "earlycon"`, `stdout-path = "/uart@10000000"` | kernel command line (OQ2); earlycon and the console find the UART through it |
| `/memory@80000000` | `device_type = "memory"`, `reg = <0x80000000 0x4000000>` | early FDT memory scan; `RAM_BASE` and `DEFAULT_RAM_SIZE` in `emulator/memory.js`. Declares the full 64 MiB: the DTB lies inside RAM and the kernel reserves it itself (verified live, 6.18 `arch/riscv/mm/init.c`) |
| `/cpus` | `#address-cells = <1>`, `#size-cells = <0>`, `timebase-frequency = <1000000>` | `time_init` reads it from `/cpus`. 1 tick per step at 1 MIPS (`machine.js`, `web/loop.js` sleeps d / 1000 ms) |
| `/cpus/cpu@0` | `device_type = "cpu"`, `reg = <0>`, `compatible = "riscv"`, `riscv,isa = "rv32ima"` | hart id 0 = a0 at entry; ISA (OQ3) |
| `/cpus/cpu@0/interrupt-controller` (label `intc`) | `#interrupt-cells = <1>`, `interrupt-controller`, `compatible = "riscv,cpu-intc"` | riscv-intc: the local interrupts the CLINT raises |
| `/uart@10000000` | `compatible = "ns16550a"`, `reg = <0x10000000 0x100>`, `clock-frequency = <0x1000000>` | 8250_of and the 8250 OF earlycon. The clock must be non-zero or the port is refused, and the device ignores the divisor. No `interrupts`: polled (irq 0) |
| `/clint@11000000` | `compatible = "riscv,clint0"`, `reg = <0x11000000 0x10000>`, `interrupts-extended = <&intc 3 &intc 7>` | timer-clint needs both the IPI (3) and timer (7) cells (verified live, 6.18) |
| `/syscon@11100000` (label `syscon`) | `compatible = "syscon"`, `reg = <0x11100000 0x1000>` | regmap for power-off |
| `/poweroff` | `compatible = "syscon-poweroff"`, `regmap = <&syscon>`, `offset = <0>`, `value = <0x5555>` | syscon-poweroff (reference kernel; OQ5) |

The only labels are `intc` and `syscon`, because each is referenced once. dtc runs with its default checks: no `-W` or `-E` flags, and no `-@`.

**Cross-entity invariants** (each one is tested, because a bare reference only proves that its target exists):
- `stdout-path` names exactly the node whose compatible is `ns16550a`;
- both phandles in `interrupts-extended` are the phandle of `/cpus/cpu@0/interrupt-controller`, and not of another node;
- `regmap` is the phandle of `/syscon@11100000`;
- `cpu@0`'s `reg` equals the a0 that `machine()` sets (0);
- the DTB placed by `machine()` lies inside the declared memory range.

**Build: `Makefile` (implementer).**
- A new phony target `dtb` (`## Compile dts/machine.dts into build/dts/machine.dtb (dtc, padded to 64 B)`) runs `$(RUN)` dtc with the default checks and `-a 64` (OQ7).
- `test: riscv-tests ref-image dtb`.
- `all`, `size`, `KERNEL` and `DTB` are unchanged (OQ9).

**Other files**

| File | Change | Owner |
|---|---|---|
| `tests/dts.test.mjs` | new: AC2 to AC10 | test-writer |
| `tests/makefile-test.sh` | AC1 checks | test-writer |
| `tests/README.md` | a `dts.test.mjs` entry, and the `KERNEL_BOOT=1` command | test-writer |
| `dts/README.md` | replace "Empty until Milestone 5": how the kernel discovers each node (which driver, by which property), what was dropped from the reference tree and why, the 64-B padding and why | implementer |
| `docs/notes/m5.md`, `docs/notes/size-candidates.md` | concept notes; OQ2 to OQ6 candidates | orchestrator |
| Unchanged | `emulator/` (no new exports: the tests observe behaviour), `tools/`, `node-boot.test.mjs` and its missing-file pins in `ref-pins-test.sh`, `kernel/`, `web/`, CI workflow | - |

**Pins.** PROJECT.md names no pin registry.
- The literals asserted in AC4 to AC8 are the contract values that behaviour cannot reach:
  - `offset = 0`: the syscon device stops at any offset;
  - timebase 1e6: no emulator code holds a clock rate;
  - `"rv32ima"`, `"earlycon"` and the compatibles: the emulator never reads them.
  
  Each literal gets a comment citing its source. All of them also feed AC9's real boot.
- There is no exact list of nodes or properties: "no unneeded property" is a reviewer check (D1) against the table above. The size limit is the design budget, not a hash.
- There is no migration or schema artifact.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Setup for `tests/dts.test.mjs`.**
- Values are read from the compiled `build/dts/machine.dtb`, never from the DTS text. The test-writer may use `fdtget`, which is in the image (verified live), or a small test-local FDT reader.
- Missing inputs (`build/dts/machine.dtb`, `build/ref/Image`, `dtc`, `fdtget`) follow the `node-boot.test.mjs` convention: the test fails in the container, and is skipped on a host, with the hint `make dtb` or `make ref-image`.
- It is a separate file because `ref-pins-test.sh` pins `node-boot.test.mjs`'s missing-file messages.
- "The bus" means `machine(image, dtb, out).cpu.bus` with a 4-byte image of zeros, and nothing is run.

**AC1 build wiring (`makefile-test.sh`, 3 checks).**
- GIVEN `make help` THEN it lists `dtb` with a description.
- GIVEN the stub docker WHEN `make dtb` runs on the host THEN one non-interactive container run is logged whose command contains `dtc` and `dts/machine.dts`.
- GIVEN the existing `make test` run from a tree without `build/dts` THEN `build/dts/machine.dtb` exists afterwards, AND (host mode) the `dtb` container run comes before `node --test`. The second part extends the existing "runs before node --test" loop.

**AC2 no dtc warnings (2 tests).**
- GIVEN the committed `dts/machine.dts` WHEN dtc compiles it with default checks THEN dtc exits 0 and stderr is empty.
- Bite: GIVEN an in-test copy with one injected warning (a node with `reg` but no unit address) THEN the same check reports non-empty stderr.

**AC3 size and placement (2 tests).**
- GIVEN `build/dts/machine.dtb`:
  - THEN its length is < 2048 and a multiple of 64;
  - its header magic is `d00dfeed`, and header `totalsize` equals the file length;
  - the length goes out as a diagnostic (soft target about 1.1 KiB).
- GIVEN `machine()` built with it:
  - THEN a1 is a multiple of 64;
  - the RAM bytes at a1 equal the file byte for byte (so the 0x13c placeholder patch did not fire);
  - a1 + length is within the declared memory range.

**AC4 memory equals the bus RAM (1 test).** GIVEN `/memory@80000000` THEN `device_type` is `memory`, and `reg` is (`RAM_BASE`, `DEFAULT_RAM_SIZE`) imported from `emulator/memory.js`. AND `bus.load8(base + size - 1)` succeeds, and `bus.load8(base + size)` throws `MemoryAccessError`.

**AC5 UART (1 test).** GIVEN `/uart@10000000` THEN:
- `compatible` is `ns16550a`, and `clock-frequency` is present and non-zero;
- with (base, size) from `reg`, `bus.store8(base, 0x41)` calls `out(0x41)`;
- `bus.load8(base + size - 1)` succeeds, and `bus.load8(base + size)` throws `MemoryAccessError`.

**AC6 CLINT (1 test).** GIVEN `/clint@11000000` THEN:
- `compatible` is `riscv,clint0`;
- with (base, size) from `reg`, after `m.timer.tick(7)` the value of `bus.load32(base + 0xbff8)` is 7, and the base + size - 1 / base + size pair behaves as in AC4;
- `interrupts-extended` is exactly `[P, 3, P, 7]`, where P is the `phandle` of `/cpus/cpu@0/interrupt-controller`, AND that node has `interrupt-controller`, `#interrupt-cells` = 1 and `compatible` `riscv,cpu-intc`.

**AC7 syscon and power-off (1 test).** GIVEN `/syscon@11100000` and `/poweroff` THEN:
- `regmap` equals the syscon node's `phandle`;
- `offset` is 0, a literal citing `syscon.js` "+0 one register";
- `value` is 0x5555;
- a `bus.store32(syscon base + offset, value)` throws the machine's stop, with `m.stopped === 0x5555`;
- the base + size - 1 / base + size pair behaves as in AC4.

**AC8 CPU and chosen (2 tests).**
- GIVEN `/cpus` THEN `timebase-frequency` is 1000000 (a literal citing `machine.js` and `loop.js`). AND `cpu@0` has `reg` equal to `machine().cpu.regs[10]` (0), `compatible` `riscv` and `riscv,isa` `rv32ima`.
- GIVEN `/chosen` THEN `bootargs` is exactly `earlycon`, AND `stdout-path` resolves to an existing node whose `compatible` is `ns16550a` (the AC5 node).

**AC9 the reference kernel boots with our tree (1 test, default suite, 10-minute timeout, 2e9-step guard).** GIVEN `build/ref/Image` and `build/dts/machine.dtb` through `machine()`, run in chunks as `node-boot.test.mjs` does, WHEN it reaches `login: ` THEN the output has:
- `earlycon: ns16550a0 at MMIO 0x10000000`;
- a line `Kernel command line: earlycon` that ends there;
- `/65536K available`;
- `timer running at 1000000 Hz`;
- `ttyS0 at MMIO 0x10000000 (irq = 0, base_baud = 1048576) is a 16550A` (OQ8);
- `console [ttyS0] enabled`.

WHEN `root\n` is typed and then, at `# `, `poweroff -f\n` THEN the output has `reboot: Power down` and `m.stopped === 0x5555`.

On failure the test shows the last 2 KB of output. Steps and wall time go out as diagnostics (expected about 69M steps and 11 s).

**AC10 our 6.18 kernel discovers the same tree (1 test, opt-in: `KERNEL_BOOT=1`; skipped without it, fails with it if `build/kernel/Image` is missing, with the hint `make kernel`).** GIVEN `build/kernel/Image` and the DTB WHEN run up to 4e8 steps, stopping as soon as all markers are seen, THEN the output has:
- `earlycon: ns16550a0 at MMIO 0x10000000`;
- `/65536K available`;
- `timer running at 1000000 Hz`;
- `console [ttyS0] enabled`.

This is about 44 s (verified live). The "no init" stop is #48's.

**Planned tests.** `dts.test.mjs`: 12 (AC2 2, AC3 2, AC4 to AC7 one each, AC8 2, AC9 1, AC10 1 opt-in). `makefile-test.sh`: +3 checks.

**Must-redden** (each traced through the named case with the mutant applied):

| Mutant | Killed by | Survives |
|---|---|---|
| no padding (1058 B) | AC3 (length % 64; a1 % 64); AC9 (silent boot, verified live) | AC2, AC4 to AC8 |
| `-a 8` | AC3 (1064 % 64, a1 % 64) | AC9 (8-aligned boots) |
| `-S 1088` fixed | none until the tree grows; reviewer (OQ7) | all |
| UART base 0x10000100 (node and stdout-path renamed together) | AC5 (store throws, no `out`); AC9 | AC8 (path still resolves) |
| UART size 0x1000 / 0x80 | AC5 (last byte 0x10000fff throws / 0x10000080 does not throw) | AC9 |
| `stdout-path` to `/clint@11000000` or removed | AC8 (wrong compatible / missing); AC9 (no earlycon line) | AC5 |
| compatible `ns16850` | AC5, AC8; AC9 (no `16550A` and no OF earlycon) | AC4, AC6, AC7 |
| no `clock-frequency` / 0x800000 | AC5 (absent) / AC9 (base_baud 524288) | AC5 for the second, which only checks non-zero |
| CLINT base 0x12000000 | AC6 (load throws) | AC4, AC5 |
| `interrupts-extended` without the 3 pair, or pointing at `syscon` | AC6 (exact cells / phandle mismatch); AC10 for the first | AC9 for the first (6.1 not verified to need 3) |
| memory size 0x3ffc000 or base 0x80001000 | AC4 | AC3 (0x13c holds no size word in our layout) |
| no memory `device_type` | AC4; AC9 (no RAM found) | AC5 to AC8 |
| poweroff `value` 0x7777 | AC7 (0x5555 literal and the stop value); AC9 (`stopped` 0x7777) | AC4 to AC6 |
| poweroff `offset` 4 | AC7 literal only (the device stops at any offset) | AC9 |
| `regmap` to `intc` | AC7 (phandle mismatch); AC9 (no power-off) | AC6 |
| timebase 10000000 | AC8; AC9 (`10000000 Hz`) | AC3 |
| cpu `reg` 1 | AC8 | AC4 to AC7 |
| `riscv,isa` `rv32i` | AC8; AC9 (6.1 rejects the hart) | AC5 to AC7 |
| bootargs `earlycon console=ttyS0` or empty | AC8 (exact); AC9 for empty (no earlycon line), and for the first (command-line line does not end at `earlycon`) | AC5 |
| a dtc-warning edit (e.g. `/cpus` without `#size-cells`) | AC2 | AC9 |
| `test:` without `dtb` | AC1 (file absent, no dtb run before node --test); AC3 to AC9 fail in the container after `rm -rf build/dts` | - |
| an extra property (e.g. `model`) | none automatically; D1 and the size diagnostic | all |

**Orchestrator gates.**
- **G1.** In the container: `make test` (fail 0), `sh tests/makefile-test.sh`, `sh tests/ref-pins-test.sh`, `sh tests/ref-dts-test.sh` (all unchanged and passing).
- **G2.** `KERNEL_BOOT=1 node --test tests/dts.test.mjs` with a current `build/kernel/Image`: AC10 passes.
- **G3.** `make` still reports `dtb: 1536` (the reference) and the same total as before.

**Docs (reviewer checks).**
- **D1.** `dts/machine.dts` has exactly the table's nodes and properties, a comment above every node naming its driver, and only the labels `intc` and `syscon`.
- **D2.** `dts/README.md` explains discovery per node, the reference comparison and the 64-B padding.
- **D3.** The `dtb` recipe has no `-W`, `-E` or fixed `-S`.

## Out of Scope
- Extra devices: the reboot node, a PLIC, aliases, `model` and root `compatible`.
- Switching `make`'s `DTB` or `KERNEL` default, and booting our kernel to the "no init" stop (#48).
- `RISCV_ISA_FALLBACK` and the power-off config for our kernel (OQ3, OQ5).
- Changes to `machine.js` placement, and every Milestone 7 cut in OQ2 to OQ6.

## Review tier
`standard`: the tree is the emulator-kernel contract and touches build wiring. A wrong value fails silently, as the misaligned DTB showed.

## Size impact
- **Output file: 0 B now** (`make` still packs `ref.dtb`).
- **Emulator (12,288 B budget): 0 B (0%).**
- **DTB budget (2,048 B):** 1088 B padded (53%), 1058 B before padding, 465 B gzipped alone. The reference is 1536 B / 629 B.
- **When #48 switches:** DTB plus Image gzipped measures 1,560,977 B against 1,561,234 B, so about -257 B in the payload (verified live, unpadded; the 30 padding zeros cost about 1 B gzipped).
- **Cut first (Milestone 7, for `size-candidates.md`, each measured on both kernels):**
  1. bootargs (about 33 B raw);
  2. the child power-off form (27 B raw);
  3. cpu `device_type` (16 B raw);
  4. shorter node names (about 30 B raw).
  
  Gzipped, each is a few bytes.
- **Tooling (not shipped):** one Makefile target, `dts.test.mjs` at about 150 lines, and makefile-test.sh +10 lines.
