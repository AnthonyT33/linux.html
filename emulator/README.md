# emulator/

RV32IMA(+C) CPU core, devices (CLINT, 8250 serial, RAM) and a Node.js runner for headless boots. Plain, readable JavaScript over typed arrays.

- `memory.js`: the guest memory map. `Bus` maps RAM at 0x80000000 and registered devices, does little-endian 8/16/32-bit loads and stores, and throws `MemoryAccessError` for anything outside them.
- `cpu.js`: `Cpu` with 32 registers, a pc and a fetch-decode-execute `step()`. Instruction handlers are registered per opcode; an opcode with no handler throws `IllegalInstructionError`.

Both files are ES modules (see the root `package.json`) and avoid Node-only APIs so the emulator can later run in a browser.
