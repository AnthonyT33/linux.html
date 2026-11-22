# tests/

RISC-V instruction tests and a boot test that waits for a shell prompt, run with `node --test` (`make test`). Today that covers:

- `memory.test.mjs`: the bus in `emulator/memory.js` (byte order, RAM bounds, devices).
- `cpu.test.mjs`: the CPU in `emulator/cpu.js` (pc, opcode dispatch, x0, illegal instructions).
- `rv32i.test.mjs`: the RV32I arithmetic and logic instructions in `emulator/rv32i.js` (LUI, AUIPC, OP-IMM, OP, reserved encodings).

The shell tests (`makefile-test.sh` and the other `*-test.sh` files) are not found by `node --test`. `makefile-test.sh` checks the Makefile itself and is run by hand inside the container:

    docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh tests/makefile-test.sh
