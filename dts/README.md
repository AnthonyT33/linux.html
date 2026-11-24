# dts/

`machine.dts` is the device tree for our machine. `make dtb` compiles it with `dtc` into `build/dts/machine.dtb`, and `make test` builds it first. Since #48, `make` packs it (with our kernel) by default.

## How the kernel finds each device

The boot loader (here `machine()`) passes the blob's address in a1. The kernel walks it twice: once very early, straight from the flattened blob, and once after it unflattens it into `struct device_node`s, when drivers bind to nodes by `compatible`.

| Node | Read by | Through |
|---|---|---|
| `/` | the FDT code | `#address-cells` and `#size-cells` = 1: how many 32-bit cells each child's `reg` address and size take |
| `/chosen` | early FDT scan, then the OF earlycon (8250 for the reference kernel, LiteUART for ours) and the serial core | `bootargs` is the command line. `stdout-path` names the UART, which bare `earlycon` uses for the early console and the serial core makes the preferred console (ttyS0 on the reference kernel, ttyLXU0 on ours) |
| `/memory@80000000` | early FDT memory scan | `device_type = "memory"` and `reg`: RAM base and size (`emulator/memory.js`) |
| `/cpus` | `time_init` | `timebase-frequency`: mtime ticks per second (1 MHz, one tick per step at 1 MIPS) |
| `/cpus/cpu@0` | arch/riscv cpu enumeration | `reg` = hart id (a0), `compatible = "riscv"`, `riscv,isa` (6.18 reads this older property only with `CONFIG_RISCV_ISA_FALLBACK=y`, see `kernel/README.md`) |
| `.../interrupt-controller` | `irq-riscv-intc` | `compatible = "riscv,cpu-intc"`: the hart's local interrupts |
| `/uart@10000000` | `8250_of` and the 8250 OF earlycon (reference kernel); `liteuart` and its OF earlycon (our kernel) | `compatible = "ns16550a", "litex,liteuart"`: each kernel binds the driver it has, and the device answers both register sets. `reg`, a non-zero `clock-frequency` (the 8250 refuses a port without it). No `interrupts`: polled |
| `/clint@11000000` | `timer-clint` | `compatible = "riscv,clint0"`, `reg`, `interrupts-extended` = intc software (3) and timer (7) |
| `/syscon@11100000` | `syscon` (MFD) | `compatible = "syscon"`, `reg`: a regmap over `emulator/syscon.js` |
| `/poweroff` | `syscon-poweroff` | `regmap`, `offset`, `value`: power-off writes 0x5555, and the machine stops |

Our 6.18 config has no `POWER_RESET` or `MFD_SYSCON` yet, so the last two bind only on the reference 6.1 kernel for now.

## What was dropped from the reference tree

The reference (`docs/notes/ref-machine.dts`, 1536 B, two dtc warnings) became 1058 B before padding. The cut tree was booted live: the reference 6.1 kernel to a shell and `poweroff -f`, our 6.18 kernel to the ttyS0 console.

- **2-cell addresses and sizes.** RV32 addresses fit in one cell.
- **`model` and the root `compatible`.** No driver matches on them.
- **The `soc` simple-bus.** The kernel turns children of `/` with a `compatible` into platform devices just as it does children of a simple-bus.
- **`mmu-type`, `status`, `cpu-map`.** A no-MMU kernel does not need the first, `status` defaults to okay, and one hart has no topology.
- **The reboot node.** Nothing reboots the machine.
- **`sifive,clint0`.** `riscv,clint0` alone binds `timer-clint`.
- **The `ns16850` compatible.** `ns16550a` is the one the 8250 OF earlycon matches.
- **The bootargs options.** `earlycon=uart8250,mmio,...` and `console=ttyS0` are both replaced by `stdout-path`.
- **Explicit `phandle`s.** dtc makes them from the labels `intc` and `syscon`.

The memory node declares the full 64 MiB, where the reference stated a smaller size that its emulator patched at start-up. The blob lies inside RAM and the kernel reserves it itself.

## Padding to 64 B

`machine()` places the blob at `64 MiB - 192 - length`. At 1058 B that address is not 8-aligned, and the reference kernel then booted silently, without even earlycon. `dtc -a 64` pads the blob to a multiple of 64 B (1088 B) and keeps the header `totalsize` equal to the file length, so the address stays 64-aligned as the tree grows. A fixed size (`-S`) would break the first time the tree outgrew it.
