# tests/

RISC-V instruction tests and a boot test that waits for a shell prompt, run with `node --test` (`make test`). Today that covers:

- `memory.test.mjs`: the bus in `emulator/memory.js` (byte order, RAM bounds, devices).
- `cpu.test.mjs`: the CPU in `emulator/cpu.js` (pc, opcode dispatch, x0, illegal instructions).
- `rv32i.test.mjs`: the RV32I arithmetic and logic instructions in `emulator/rv32i.js` (LUI, AUIPC, OP-IMM, OP, reserved encodings).
- `rv32m.test.mjs`: the RV32M multiply and divide instructions in `emulator/rv32i.js` (MUL low word, the three high-word signedness rules, rounding toward zero, x / 0 without a trap, the 0x80000000 / -1 overflow, rd == rs1, and funct7 legality for OP and OP-IMM).
- `rv32a.test.mjs`: the RV32A instructions in `emulator/rv32i.js` (LR and SC with one reservation per Cpu, the nine AMOs with signed and unsigned min and max, rd == rs1 or rs2, aq and rl ignored, load faults, the misaligned default, and funct3, funct5 and LR rs2 legality checked before any Bus access).
- `zicsr.test.mjs`: the six Zicsr instructions and the CSR file `cpu.c` in `emulator/rv32i.js` (old value to rd, the three ops and their immediate forms, the rs1 field deciding whether CSRRS and CSRRC write, read-only and unimplemented CSRs illegal, per-CSR write masks that keep the other bits, a CSR file per Cpu, reserved funct3 4).
- `rv32i-mem.test.mjs`: the RV32I loads and stores in `emulator/rv32i.js` (widths, sign and zero extension, S-type offsets, little-endian order, misaligned accesses, address wrap, Bus faults, reserved encodings).
- `rv32i-jump.test.mjs`: the RV32I branches and jumps in `emulator/rv32i.js` (BEQ to BGEU decisions, B and J immediate bits, JAL and JALR links, rd == rs1, bit 0 cleared, pc wrap, faults at the target, reserved encodings).
- `rv32i-system.test.mjs`: the RV32I system instructions in `emulator/rv32i.js` (FENCE and FENCE.I as no-ops, ECALL and EBREAK through the `cpu.ecall` hook, the riscv-tests pass tail, illegal MISC-MEM and SYSTEM words).
- `riscv-tests.test.mjs`: the official riscv-tests `rv32ui-p-*`, `rv32um-p-*` and `rv32ua-p-*` programs built by `make riscv-tests` and run on the emulator, one test per name, plus self-tests of the harness (`elf.mjs`, the ELF32 loader, and `rvtest-env.mjs`, the MRET and trap stub with the run loop) and five checks that a broken SUB, BLT, DIV-by-zero, SC that always succeeds or `csrw mtvec` is noticed. Without a suite's build output its tests fail in the container and skip on a host.
- `ci-workflow.test.mjs`: structural checks of `.github/workflows/test.yml` through a small YAML-subset reader (triggers, image build and layer cache, `build/riscv-tests` cache, `make test` step, step order, pinned actions, no secrets, read-only token, no commits, timeout). Offline, so it runs on the host and in `make test`; each rule is proved to bite by edits to an in-test fixture.

The shell tests (`makefile-test.sh` and the other `*-test.sh` files) are not found by `node --test`. `makefile-test.sh` checks the Makefile itself and is run by hand inside the container. `riscv-tests-test.sh` checks `tools/riscv-tests.sh` and its pins (no network, stub `wget` and compiler) the same way:

    docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh tests/makefile-test.sh
    docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh tests/riscv-tests-test.sh
