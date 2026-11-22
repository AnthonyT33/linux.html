# emulator/

RV32IMA(+C) CPU core, devices (CLINT, 8250 serial, RAM) and a Node.js runner for headless boots. Plain, readable JavaScript over typed arrays.

- `memory.js`: the guest memory map. `Bus` maps RAM at 0x80000000 and registered devices, does little-endian 8/16/32-bit loads and stores, and throws `MemoryAccessError` for anything outside them.
- `cpu.js`: `Cpu` with 32 registers, a pc and a fetch-decode-execute `step()`. Instruction handlers are registered per opcode; an opcode with no handler throws `IllegalInstructionError`.
- `rv32i.js`: `rv32i(cpu)` registers the RV32I arithmetic and logic handlers (LUI, AUIPC, OP-IMM, OP) and the loads and stores (LB, LH, LW, LBU, LHU, SB, SH, SW; misaligned allowed), and the branches and jumps (BEQ, BNE, BLT, BGE, BLTU, BGEU, JAL, JALR; no alignment check on targets), FENCE and FENCE.I (no-ops) and ECALL and EBREAK (call the host hook `cpu.ecall(cpu, word)`, illegal without one), plus the M extension (MUL, MULH, MULHSU, MULHU, DIV, DIVU, REM, REMU; x / 0 does not trap) and the A extension (LR.W, SC.W, AMOSWAP.W, AMOADD.W, AMOXOR.W, AMOAND.W, AMOOR.W, AMOMIN.W, AMOMAX.W, AMOMINU.W, AMOMAXU.W; one reservation per `Cpu` in `cpu.r`, aq/rl ignored, misaligned allowed) on a `Cpu`; reserved encodings in those opcodes throw `IllegalInstructionError`.

All of these files are ES modules (see the root `package.json`) and avoid Node-only APIs so the emulator can later run in a browser.
