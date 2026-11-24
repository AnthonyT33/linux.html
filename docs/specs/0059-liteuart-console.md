# 0059 Version 3, part 2: our kernel's console on LiteUART instead of the 8250 driver

## Summary
Our kernel stops building the 8250 serial driver: `8250_core`, `8250_port`, `8250_of` with its 3.7 KB match table, and `8250_early`. It builds mainline's much smaller LiteUART driver instead (`drivers/tty/serial/liteuart.c`, plus the LiteX SoC-controller stub that its Kconfig needs). The serial core, tty core and n_tty stay.
- **Emulator.** The UART in `emulator/uart.js` gains two LiteX CSR registers at the same address, RXEMPTY (+0x08) and EV_PENDING (+0x10). The existing registers (data at +0, TXFULL at +4) already answer the way LiteUART expects. The device keeps all of its 8250 behaviour, because the reference 6.1 kernel (`linux-ref.html`, the reference boot tests) still uses it.
- **Device tree.** The uart node lists both compatibles, `"ns16550a", "litex,liteuart"`. Each kernel binds the driver it has, and nothing else in the tree changes. The tree is shared by both kernels (spec 0043; `tests/dts.test.mjs` boots the reference kernel with it).
- **Owner's limits.** It is all our code: config fragment, DTS and emulator, with no kernel patch. The shell does not change. The boot must still reach exactly `# ` and run the 18 commands typed in `kernel-boot.test.mjs`.
- **Expected effect.** 311,549 B to about 305.5 KB (303,000 to 308,100 B), so about -6 KB (-3.5 to -8.5 KB). The emulator grows by 32 B or less.
- **Keep rule.** Keep the change only if G1 measures a saving of 1,000 B or more. Otherwise revert, and record the result as a rejected cut, as #61 did.
- **Why this lever.** It is the largest saving within the owner's limits (no kernel patch) for small effort and contained risk. The other options are ranked, with reasons, under Remaining Slices.

## Assumptions & Open Questions
1. **OQ1: kernel facts to confirm before red [OPEN, orchestrator].** I have no shell and the kernel source is in the `lhtml-kernel` volume. These facts come from my reading of mainline and are not verified. Confirm them with one read-only run:
   ```
   docker run --rm -v lhtml-kernel:/kbuild -w /kbuild/src linuxhtml-tools sh -c 'sed -n "/^config SERIAL_LITEUART/,/^config SERIAL_[A-KM-Z]/p" drivers/tty/serial/Kconfig; cat drivers/soc/litex/Kconfig; grep -n "OFF_\|EV_\|irq\|timer\|EARLYCON\|compatible\|fifosize\|start_tx" drivers/tty/serial/liteuart.c; grep -n -A4 "litex_read8\|litex_write8\|_litex_subregister" include/linux/litex.h; size /kbuild/out/drivers/tty/serial/8250/*.o'
   ```
   - **F1.** `SERIAL_LITEUART` depends on `OF`, `HAS_IOMEM` and `LITEX || COMPILE_TEST`. `LITEX` is a hidden bool that `LITEX_SOC_CONTROLLER` selects, and `LITEX_SOC_CONTROLLER` depends only on what our config already has: it is visible today, `.config` line 878. `SERIAL_LITEUART_CONSOLE` selects `SERIAL_CORE_CONSOLE` and `SERIAL_EARLYCON`.
   - **F2.** With no `interrupts` property, probe still succeeds (`platform_get_irq_optional`, -ENXIO), and the port polls from a timer.
   - **F3.** The registers are RXTX 0x00, TXFULL 0x04, RXEMPTY 0x08, EV_STATUS 0x0c, EV_PENDING 0x10 and EV_ENABLE 0x14, with EV_TX = 1 and EV_RX = 2. Polled receive reads `EV_PENDING & irq_reg`, then reads RXTX while RXEMPTY reads 0. Transmit waits while TXFULL is non-zero, then writes RXTX. In polling mode, `start_tx` does NOT transmit directly (amended after OQ1): it only sets EV_TX in `irq_reg`; the poll timer then calls the handler, which transmits only when `EV_PENDING & irq_reg` has EV_TX. So EV_PENDING bit 0 must read 1 (A4 is required, not optional), and output is delayed by up to one poll period.
   - **F4.** `OF_EARLYCON_DECLARE(liteuart, "litex,liteuart", ...)` exists.
   - **F5.** `litex_read8` and `litex_write8` are 32-bit `readl`/`writel` at the register address when `LITEX_SUBREG_SIZE` = 4, and byte accesses otherwise. The device answers either width.
   - **F6.** `litex_soc_ctrl` only registers a platform driver at init, so it touches no hardware without a node.

   **Decision rule.**
   - If F2 fails, the slice is void: no polling means an interrupt controller would be needed. Re-dispatch the architect; the next pick is Remaining Slices rank 1.
   - If F3 differs (another offset, a polarity, TX needing EV_TX), the orchestrator amends the values in U1 to U3 before red and records why. Any other failure: re-dispatch.
   - Record the `size` lines of the 8250 objects. They are the measured pre-link upper bound for the estimate.
2. **OQ2: the breakdown in the worktree is stale [orchestrator].** `build/kernel/breakdown.md` is from the #61 tree (Image 1,157,440 B, `kernel/printk` 4.4%). Run `make kernel-size` on the current tree before green, and again after, so G2 compares like with like. Version 2 and later have no banner, so builds carry no build-host noise (`docs/notes/m7.md`).
3. **A1: "our code only" means no kernel source patch [ASSUMPTION].** Choosing a different mainline driver through Kconfig is allowed; `kernel/patches/` stays absent. If the owner meant something stricter (no departure from the reference machine's device set), this slice needs the owner's sign-off. The device stays the reference 8250 for the reference kernel.
4. **A2: one tree for two kernels [decision].** `dts/machine.dts` is booted by the reference 6.1 kernel in `tests/dts.test.mjs` AC9. Its markers are the 8250 earlycon, `ttyS0 ... is a 16550A`, the command line `earlycon` and `poweroff -f` -> 0x5555. So:
   - `ns16550a` stays and is listed first;
   - `clock-frequency` stays, because the 8250 refuses a port without it;
   - `bootargs = "earlycon"`, `/syscon@11100000` and `/poweroff` stay. For our kernel they are dead, but the reference kernel still reads them.
   With two compatibles, each kernel binds the one driver it has. The order is our choice: the reference binding comes first, and a single tree string list is the smallest form. The DTB is padded to a multiple of 64 B (dts/README.md). 1,058 + 15 B still fits in 1,088, so the blob's size should not change.
5. **A3: one device, two register sets [decision].**
   - **Shared offsets.** +0 (data) and +4 already agree: 8250 MCR reads 0, and so does LiteUART's TXFULL.
   - **New offsets.** The new registers sit at offsets the 8250 driver never reads. With no reg-shift it uses +0 to +7.
   - **Writes.** LiteUART never writes +3 (LCR), so DLAB never blocks its output.
   - **Rejected alternative.** A separate LiteUART device at another address would cost an `addDevice` line, a second object and a second tree node: about +50 B, not +30.
6. **A4: EV_PENDING bit 0 [decision].** EV_PENDING reads 1, plus 2 while rx is non-empty. Bit 0 (EV_TX: the TX FIFO is never full) models a real LiteUART, and it is safe whether or not polled transmit consults it (F3). It costs about 2 B and is REQUIRED (OQ1 showed polled transmit only runs when EV_PENDING & EV_TX is set; without it the console never prints).
7. **A5: device name and termios [ASSUMPTION].**
   - **Name.** The console becomes `ttyLXU0` in place of `ttyS0`. Nothing in `userland/` names a tty: `/init` inherits fds 0 to 2 from `/dev/console` (c 5 1, the registered console).
   - **Termios.** Both drivers take the serial core's default termios and n_tty, so the echo and CR/LF handling the boot test checks do not change.
8. **A6: unchanged [ASSUMPTION].**
   - **Other kernels.** The smoke kernel (`tools/flat-test/smoke.sh`), `tools/kernel-probe.sh` and `tools/qemu-boot.mjs` (Buildroot) keep their own 8250 configs. QEMU's `virt` machine has a 16550, so they must stay as they are.
   - **Page.** The packer, CM and the page do not change.
9. **A7: a lighter form of the design's "console through an emulator call" lever (`docs/design.md`, 256 KiB table).** The machine still matches the reference machine for the reference kernel. The orchestrator may add one line to that table: "LiteUART registers beside the 8250 ones, measured in 0059".
10. **OQ3 (owner, light).** Check once from disk in one browser: the page boots to `# `, and typed keys and Enter work (`echo ok`). The page path itself is unchanged. B2 covers it headlessly.
11. **OQ4: the spec's path [hook].** The write hook blocked the m5 worktree path (`.claude\worktrees\m5\docs\specs\`), as it did for 0058. So this file is in the main checkout at `docs/specs/0059-liteuart-console.md`. The orchestrator copies it into the worktree (branch m7; the latest spec there is 0058).

**OQ1 result (orchestrator, 2026-11-24).** F1 true (SERIAL_LITEUART needs OF, HAS_IOMEM and LITEX; LITEX_SOC_CONTROLLER selects LITEX; SERIAL_LITEUART_CONSOLE selects SERIAL_CORE_CONSOLE and SERIAL_EARLYCON). F2 true (`platform_get_irq_optional`, polls from a timer). F3 offsets and EV bits true; polled start_tx correction above; the rx handler also STORES EV_RX to +0x10 after each read byte (must be ignored, as U3 already requires). F4 true (`OF_EARLYCON_DECLARE(liteuart, "litex,liteuart")`). F5 true (readl/writel 32-bit at the register). 8250 objects pre-link text+data: 8250_port 20,010, 8250_core 7,847, 8250_of 6,042, 8250_early 2,168, 8250_platform 2,160 (about 38 KB total, before dead-code removal and the serial core they share).

## Data Model Delta
There is no persistent data, access control or audit trail. Every input is a local build artifact, and PROJECT.md names no pin registry or baselined unit.
- **Trust boundary.** The guest drives the device, and every new register is a side-effect-free load: reading +0x08 or +0x10 never consumes rx. The only load that consumes rx is +0, as today.
- **Integrity across artifacts.** These must agree, and the boot gates check them together:
  - the fragment must build LiteUART and its console, and must not build 8250;
  - the tree must name both compatibles at the device's address;
  - the device must answer both register sets.
  A mismatch shows as a boot with no `# ` (B1). A broken reference binding fails AC9 and PB.
- **Atomicity.** Not applicable. G1's keep rule acts on the whole slice: revert every commit, or keep every commit.

### Emulator device (`emulator/uart.js`, normative)
Offsets are from the device base (0x10000000, size 0x100). A load behaves the same at sizes 1, 2 and 4, and returns the value below; the Bus masks it.

| Offset | Load | Store |
| --- | --- | --- |
| +0x00 | pops rx (RBR / RXTX), as today | `out(v)` unless the last LCR store had bit 7 set, as today |
| +0x03 | 0 | kept as LCR, as today |
| +0x05 | 0x60, plus 1 while rx is non-empty (LSR), as today | ignored |
| +0x01, +0x02, +0x04, +0x06, +0x07 | 0, as today (IIR = 0 at +2 is load-bearing for 8250 polling; TXFULL = 0 at +4) | ignored |
| **+0x08 (new)** | **1 while rx is empty, 0 while it is non-empty** (RXEMPTY). It does not pop rx | ignored |
| **+0x10 (new)** | **1, plus 2 while rx is non-empty** (EV_PENDING: EV_TX, EV_RX). It does not pop rx | ignored (W1C on real hardware; nothing is latched here) |
| any other offset | **unspecified value**. It must not pop rx and must not throw (was "reads 0"; relaxed so that the implementer can pick the smallest decode) | ignored |

- "Non-empty" means `rx` holds at least one entry, and a queued byte 0 counts (dense array, as today).
- The file header is rewritten:
  - the device now has two personalities, and why;
  - which driver uses which offsets;
  - word accesses from `litex_read8`/`litex_write8` (F5);
  - the polled LiteUART flow (F2, F3).
- `machine.js`, `memory.js` and the device's address do not change.

### Device tree (`dts/machine.dts`)
- `/uart@10000000`: `compatible = "ns16550a", "litex,liteuart";`. `reg` and `clock-frequency` are unchanged.
- The comments name both bindings. Nothing else changes.

### Kernel config (`kernel/config.fragment`)
These lines replace the three 8250 lines, in this order, each with a why-comment above it (B12):
1. `# CONFIG_SERIAL_8250 is not set`. The comment names what goes (core, port, OF glue, match table, early console) and why the reference kernel still gets an 8250 (the device's two personalities, A3). The measured G1 figure is added once known.
2. `CONFIG_LITEX_SOC_CONTROLLER=y`. The comment says it is only there to satisfy LiteUART's `depends on LITEX`, and that it never probes because the tree has no `litex,soc-controller` node.
3. `CONFIG_SERIAL_LITEUART=y`. It finds the UART from the tree's second compatible and polls it, because the node has no interrupts.
4. `CONFIG_SERIAL_LITEUART_CONSOLE=y`. The comment carries over the why from today's `SERIAL_8250_CONSOLE` comment: `/dev/console` is the registered console, and without it `/init` gets no fds 0 to 2.
5. The `CONFIG_SERIAL_EARLYCON=y` guard stays, with its comment changed to "selected by SERIAL_LITEUART_CONSOLE".

`CONFIG_SERIAL_8250_CONSOLE=y` and `CONFIG_SERIAL_OF_PLATFORM=y` are removed: they cannot be set once 8250 is off. The comments of `CONFIG_TTY` and `# CONFIG_VT` that say "ttyS0" are reworded. Lines 1 to 4 come straight after the PTY lines, so `CONFIG_SERIAL_LITEUART=y` is the first line, after `CONFIG_TTY=y`, that depends on TTY (C2).

### Files
| File | Change | Owner |
| --- | --- | --- |
| `kernel/config.fragment` | As above | implementer |
| `dts/machine.dts`, `dts/README.md` | Two compatibles; the README's `/chosen` and `/uart` rows name both bindings, and the console name is `ttyLXU0` for our kernel | implementer |
| `emulator/uart.js` | +0x08 and +0x10; header rewritten | implementer |
| `README.md`, `kernel/README.md` | Only where they name the 8250 as our kernel's console | implementer |
| `tests/uart.test.mjs` | U1 to U4 | test-writer |
| `tests/dts.test.mjs` | D1 (two existing tests reworked); AC9 unchanged | test-writer |
| `kernel/test-build.sh` | C1 (R1's list), C2 (R5's message) | test-writer |
| `tests/README.md` | Updated entries for uart and dts | test-writer |
| `docs/SIZE.md`, `docs/size-tricks.md`, `docs/notes/m7.md`, `docs/notes/size-candidates.md`, `.claude/PROJECT.md` vocabulary (LiteUART), `docs/design.md` (A7, optional) | Change row, technique entry, gate records, rejected or deferred ideas | orchestrator |
| `emulator/machine.js`, `memory.js`, `web/*`, `tools/*`, `userland/*`, smoke and probe configs | Unchanged | - |

## Acceptance Criteria (GIVEN/WHEN/THEN)
Unit cases build a fresh `uart(out, rx)` (or a fresh `machine()` bus at 0x10000000) and use the Bus's load and store at the stated size.

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| U1 | **RXEMPTY.** (a) GIVEN rx empty, THEN loads at +0x08 of size 1 and 4 read 1. (b) GIVEN rx = [0], THEN +0x08 reads 0 (size 1 and 4) and rx still holds [0]; then a load at +0 reads 0, and +0x08 reads 1. (c) GIVEN rx = [0x41, 0x0A], THEN the sequence +0x08, +0, +0x08, +0, +0x08 reads 0, 0x41, 0, 0x0A, 1. | 1 |
| U2 | **EV_PENDING.** (a) GIVEN rx empty, THEN +0x10 reads 1 (size 1 and 4). (b) GIVEN rx = [0], THEN +0x10 reads 3 and rx still holds [0]. (c) After one load at +0, +0x10 reads 1. | 1 |
| U3 | **The LiteUART access pattern, at word size.** GIVEN a fresh device. WHEN store32 +0x14 = 2 (EV_ENABLE), store32 +0x10 = 0x83 (EV_PENDING, W1C), load32 +0x04, then store32 +0 = 0x41. THEN the load at +4 reads 0, `out` was called exactly once, with 0x41, and later stores at +0 still reach `out`: neither store at +0x10 or +0x14 acts as LCR. WHEN rx = [0x68, 0x69] and the driver's polled loop runs (load32 +0x10 & 2 is non-zero, then while load32 +0x08 is 0: load32 +0, store32 +0x10 = 2), THEN it yields [0x68, 0x69] and ends with rx empty. | 1 |
| U4 | **The 8250 contract is unchanged.** Today's uart tests stand with one change: the "other offsets read 0" case covers exactly +1, +2, +3, +4, +6 and +7, with rx empty and with rx non-empty. Offsets 0x09 to 0xFF other than +0x10 are only checked not to pop rx: after a load at each of them, with rx = [0x55], a load at +0 still reads 0x55. THR, DLAB (0x83, 0xBF), LSR 0x60/0x61 and the guest `sb`/`lbu` case are unchanged. | 1 reworked |
| D1 | **Tree.** GIVEN `build/dts/machine.dtb`. THEN `/uart@10000000` has `compatible` exactly the string list ["ns16550a", "litex,liteuart"] in that order, `reg` and a non-zero `clock-frequency` as today, and a store through the bus at its base reaches `out()`. `/chosen` keeps `bootargs` = `earlycon`, and `stdout-path` names that node. | 2 reworked |
| D2 | **The reference kernel with our tree.** `dts.test.mjs` AC9 is unchanged and passes: 8250 earlycon, `ttyS0 ... is a 16550A`, `console [ttyS0] enabled`, the `earlycon` command line, login, and `poweroff -f` -> 0x5555. | 0 (existing) |
| C1 | **Real build config (R1, `KERNEL_REAL_BUILD=1`).** R1's list holds `CONFIG_LITEX_SOC_CONTROLLER=y`, `CONFIG_SERIAL_LITEUART=y` and `CONFIG_SERIAL_LITEUART_CONSOLE=y` in place of the three 8250 lines. `CONFIG_TTY=y` and `CONFIG_SERIAL_EARLYCON=y` are kept. New: the final `.config` has no line starting `CONFIG_SERIAL_8250=`. | 1 reworked |
| C2 | **The dropped-dependency check (R5).** Dropping `CONFIG_TTY=y` stops the build with `build.sh: config.fragment: CONFIG_SERIAL_LITEUART=y not in final .config`, before any CC line and with no Image. | 1 reworked |
| B1 | **Our kernel, Node runner (`KERNEL_BOOT=1`).** `kernel-boot.test.mjs` is unchanged and passes: the console is exactly `# ` at the first prompt, the 18 commands give their exact texts (keyboard input through RXEMPTY and RXTX, Ctrl-D included), and nothing else appears. | 0 (existing) |
| B2 | **Our kernel, packed page.** The page boot in the same file is unchanged and passes, including the F8 timeline lines. | 0 (existing) |
| B3 | **Page equals Node.** The equality test is unchanged and passes. | 0 (existing) |
| B4 | **The reference image.** `make test` (node-boot, loop-boot, pack-boot PB, the riscv tests) gives fail 0, with none of those files edited. | 0 (existing) |

**Gates**
- **G1 (orchestrator).** `make size` after `make kernel`, with OQ1 done first.
  - Expected total: 303,000 to 308,100 B. Record the `cm` line, the kernel and dtb rows, and the emulator row, which must be at most the baseline + 32 B.
  - Keep only if the total is at least 1,000 B under 311,549. Otherwise revert the slice and record it as rejected in `docs/notes/m7.md`.
  - `node tools/netcheck.js linux.html` is clean, and `make test` gives fail 0.
- **G2 (orchestrator).**
  - `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` 5 of 5. Record the steps to the first prompt and to the last (today 6,029,312 to the first).
  - `KERNEL_REAL_BUILD=1 kernel/test-build.sh` (R1 to R5).
  - `kernel/test-build.sh` with fakes; B12 checks the new comments.
  - `make kernel-size` before and after. Record the `drivers/tty` row, and record that no `8250` object remains in `vmlinux.a`.
- **G3 (owner, OQ3).** One browser, from disk: `echo ok` works.

**Must-redden** (each mutant is traced to the case in its own AC that kills it)

| Mutant | Killed by | Note |
| --- | --- | --- |
| +0x08 reads 0 always (today's code) | U1 (a); B1 (the polled loop pops 0s forever) | |
| +0x08 inverted | U1 (a), (b) | |
| +0x08 as `!rx[0]` (truthiness, not `0 in rx`) | U1 (b) only (byte 0 queued) | (a) and (c) pass under it |
| a load at +0x08 pops rx | U1 (b) (rx still [0]), (c) sequence | |
| +0x08 decoded as `o & 8` (so +0x09 to +0x0F read RXEMPTY too) | none | allowed: those offsets are unspecified (U4 checks only that they do not pop) |
| +0x10 reads 0 always | U2 (a), (b); U3 polled loop (no bytes) | |
| +0x10 without bit 0 (`2 * non-empty`) | U2 (a), (c) | |
| +0x10 without bit 1 | U2 (b); U3 polled loop | |
| +0x10 as truthiness of `rx[0]` | U2 (b) (byte 0) | |
| a store at +0x10 or +0x14 kept as LCR | U3 (later store at +0 reaches `out`) | |
| a load at an unspecified offset pops rx | U4 (rx = [0x55] still read at +0) | |
| the 8250 offsets disturbed (IIR non-zero, LSR changed) | U4; D2 (the reference kernel's polling) | |
| compatible "litex,liteuart" only | D1; D2 (no ttyS0) | |
| compatible order swapped | D1 only | pin, below |
| `clock-frequency` dropped | D1; D2 | |
| 8250 left on beside LiteUART | C1 (`CONFIG_SERIAL_8250=` line); G1 (no saving) | |
| `SERIAL_LITEUART_CONSOLE` missing | C1; B1 (no `/dev/console`, so no `# `) | |
| `LITEX_SOC_CONTROLLER` missing | C1 (the fragment check fails because olddefconfig drops LITEUART) | |
| fragment order: the guard before LITEUART | C2 (R5 names `CONFIG_SERIAL_EARLYCON=y`) | |

**Pins.**
- D1's exact compatible list and order: the order cannot be observed by behaviour, because neither kernel has both drivers. The existing dts tests already pin the compatible, so this is a reworked assertion, not a new list.
- C1's config lines: removing 8250 is the size property, and it cannot be observed by a boot, which works either way. R1's existing list is the project's shared config check, so the lines go there.
- G1's emulator bound is a bound, not a structure.

**Planned tests.** New: U1, U2, U3 (3 tests). Reworked: U4, D1 (2), C1, C2 (5 tests). Unchanged and gating: D2, B1 to B4.

## Out of Scope
- Dropping the 8250 personality from `uart.js`: the reference kernel needs it.
- Dropping `earlycon`, `/syscon@11100000` or `/poweroff` from the tree: dts AC9 pins them for the reference kernel.
- An interrupt-driven console (a PLIC in the emulator), Goldfish TTY, or anything that removes the serial core: Remaining Slices rank 2.
- Kernel patches (minimal tty #78/#79, COMMON_CLK, irqchips, scheduler).
- Other Kconfig cuts (BASE_SMALL, LEGACY_TIOCSTI, LDISC_AUTOLOAD, CPU_MITIGATIONS): rank 1, measured one at a time as in #61, so this slice's figure stays clean.
- The smoke and probe kernels, and the Buildroot QEMU boot.
- CM model re-tuning for the new Image. G1 measures with today's model.

## Review tier
`standard`: it changes the kernel configuration, the emulated device both kernels boot through, and the shared device tree.

## Size impact
- **Kernel stream.**
  - Removed: the 8250 objects. They are about 30 to 35 KB pre-link (8250_port.o alone is 20,485 B in the #61 breakdown) and an estimated 22 to 26 KB post-link. About 3 KB of that is the zero-heavy match table and `uart_config`.
  - Added: liteuart (about 2.5 to 3 KB) and litex_soc_ctrl (about 0.7 to 1 KB).
  - Net: about -19 to -22 KB of non-zero raw bytes.
  - At CM's roughly 0.30 B of file per non-zero kernel code byte (derived from the PRINTK and INIT_STACK cuts, scaled by CM/xz = 0.83), that is **about -6 KB (-3.5 to -8.5 KB)**. OQ1's `size` lines refine the upper bound before green.
- **DTB.** +15 B before padding, and 0 B after (the blob stays 1,088 B).
- **Emulator.** About +25 to 32 B minified (two compares and two `0 in rx` tests). That is 0.26% or less of the 12,288 B emulator budget.
- **Total.** About 305.5 KB (303,000 to 308,100 B), from 311,549.
- **Runtime.** Neutral: both drivers poll every jiffy (`uart_poll_timeout` gives 1 at HZ=100). G2 records the step counts.
- **Cut first if the emulator bound is tight.** Bit 0 of +0x10 (about -2 B), if OQ1 shows nothing reads it.

## Remaining Slices
Ranked by expected bytes saved per risk and effort. Each one is measured alone, with `make size`, before the next.

| Rank | Lever | Est. saving in file | Risk / effort | Why not this slice |
| ---: | --- | ---: | --- | --- |
| 1 | Kconfig sweep, one at a time as in #61: `BASE_SMALL` (6.x inverted BASE_FULL, so tinyconfig no longer gets the small structures), `LEGACY_TIOCSTI`, `LDISC_AUTOLOAD`, `CPU_MITIGATIONS`; plus `-fno-asynchronous-unwind-tables` in `tools/flatcc.sh` (size-candidates #55) | 0.4 to 1.8 KB | low / low | A few hundred bytes each; next. |
| 2 | Console through the emulator: Goldfish TTY (or a similar tty_port driver) with a minimal PLIC, removing most of the serial core and earlycon | 4 to 8 KB on top of this slice | high / large (IRQ path, a DMA-style device, +300 to 400 B emulator; Kconfig selects unverified) | Do it only if this slice's measured bytes per KB of driver code bear out the estimate. |
| 3 | CM model: re-tune, or add RISC-V contexts (immediate fields, the previous instruction's rd as the next rs1) | 2 to 9 KB | low to medium / medium research | Already 5 instruction-field contexts and an opcode mixer, so the gain is uncertain; every context adds about 6% to the 8 s decode. |
| 4 | C extension (#62/#63): emulator RVC, `RISCV_ISA_C`, programs, and a halfword-aware filter and contexts | 10 to 25 KB gross, minus about 1 KB of emulator | high / very large, 3 slices or more | The first slice adds bytes. The word-aligned filter and the contexts must be redone, and so must R4's no-RVC pin and the hot loop. |
| 5 | KCFLAGS probe (`-Oz`, switch tables, inline limits) | unknown, 0 to 5 KB | medium (flags untested on this kernel) / low | Unmeasured; one probe build would decide. |
| 6 | Inspector off in the shipped file (#66) | 1.3 to 2.3 KB | owner decision | The design keeps the inspector in the file; `INSPECTOR=0` is a second build, so it does not shrink the default file. |
| 7 | Boot timeline code removed | 0.13 to 0.17 KB | owner decision | Changes the inspector on `linux-ref.html`, where it still works. |
| 8 | `earlycon` bootargs out of the tree | under 0.03 KB | low | dts AC9 pins it for the reference kernel. |
| 9 | Kernel patches: minimal tty, scheduler, COMMON_CLK, PLIC/APLIC/IMSIC, syscall table; DCE beyond `--gc-sections` (#80) | 9 to 35 KB each | high plus upkeep | Excluded: not our code (A1). GCC has no LTO for the RISC-V kernel. |
| 10 | Packed-file boot test in CI (#67) | 0 B | low | Quality, not size. |
