# tests/

RISC-V instruction tests and a boot test that waits for a shell prompt, run with `node --test` (`make test`). Today that covers:

- `memory.test.mjs`: the bus in `emulator/memory.js` (byte order, RAM bounds, devices).
- `cpu.test.mjs`: the CPU in `emulator/cpu.js` (pc, opcode dispatch, x0, an unregistered opcode and a fetch outside memory taking traps).
- `trap.test.mjs` and `trap-check.mjs`: traps, interrupts and privilege (issue #26). The test file covers the CPU state `cpu.c` and `cpu.p`, each cause and its mtval, mstatus on trap entry, the LR reservation cleared by a trap, errors that are not traps propagating, interrupt priority and masking in M and U, MRET, WFI, the U-mode rule for MRET and Zicsr, ECALL by mode, the words that stay illegal, and the MPP WARL rule. `trap-check.mjs` is the shared check of what a trapping step leaves behind (pc = mtvec, mepc, mcause, mtval, mstatus, p = 3, registers, RAM and every other CSR unchanged); the other test files use it for their illegal-instruction and bus-fault cases.
- `rv32i.test.mjs`: the RV32I arithmetic and logic instructions in `emulator/rv32i.js` (LUI, AUIPC, OP-IMM, OP, reserved encodings).
- `rv32m.test.mjs`: the RV32M multiply and divide instructions in `emulator/rv32i.js` (MUL low word, the three high-word signedness rules, rounding toward zero, x / 0 without a trap, the 0x80000000 / -1 overflow, rd == rs1, and funct7 legality for OP and OP-IMM).
- `rv32a.test.mjs`: the RV32A instructions in `emulator/rv32i.js` (LR and SC with one reservation per Cpu, the nine AMOs with signed and unsigned min and max, rd == rs1 or rs2, aq and rl ignored, load faults, the misaligned default, and funct3, funct5 and LR rs2 legality checked before any Bus access).
- `zicsr.test.mjs`: the six Zicsr instructions and the CSR file `cpu.c` in `emulator/rv32i.js` (old value to rd, the three ops and their immediate forms, the rs1 field deciding whether CSRRS and CSRRC write, read-only and unimplemented CSRs illegal, per-CSR write masks that keep the other bits, a CSR file per Cpu, reserved funct3 4).
- `rv32i-mem.test.mjs`: the RV32I loads and stores in `emulator/rv32i.js` (widths, sign and zero extension, S-type offsets, little-endian order, misaligned accesses, address wrap, Bus faults, reserved encodings).
- `rv32i-jump.test.mjs`: the RV32I branches and jumps in `emulator/rv32i.js` (BEQ to BGEU decisions, B and J immediate bits, JAL and JALR links, rd == rs1, bit 0 cleared, pc wrap, faults at the target, reserved encodings).
- `rv32i-system.test.mjs`: the RV32I system instructions in `emulator/rv32i.js` (FENCE and FENCE.I as no-ops, the riscv-tests pass tail ending in an ECALL trap, illegal MISC-MEM and SYSTEM words).
- `riscv-tests.test.mjs`: the official riscv-tests `rv32ui-p-*`, `rv32um-p-*`, `rv32ua-p-*` and `rv32mi-p-*` programs built by `make riscv-tests` and run on the emulator, one test per name, plus self-tests of the harness (`elf.mjs`, the ELF32 loader, and `rvtest-env.mjs`, an observer that notes the first MRET, with the run loop) and five checks that a broken SUB, BLT, DIV-by-zero, SC that always succeeds or `csrw mtvec` is noticed. The traps, MRET and U-mode that run the start-up code are the emulator's own. Without a suite's build output its tests fail in the container and skip on a host.
- `clint.test.mjs`: the CLINT in `emulator/clint.js` (issue #27): mtime as two words moved only by `tick` (carry, fractions, one device per instance), mtime read-only to the guest, MTIP as a 64-bit unsigned `mtime >= mtimecmp` recomputed on every tick and every store in either word order, MSIP from msip bit 0, and a timer and a software interrupt taken through `cpu.step()` with the handler clearing the timer by writing mtimecmp.
- `uart.test.mjs`: the 8250-style serial port in `emulator/uart.js` (issue #28): a THR store calling `out` (byte 0 included), no output from other offsets, the divisor latch dropped while LCR bit 7 is set (0x83 and 0xBF) with LCR and `out` kept per device, RBR shifting the host's `rx` array in order with LSR 0x60 or 0x61, IIR and the other registers reading 0, and a guest `sb` and `lbu` pair through `cpu.step()` with no trap and no interrupt.
- `syscon.test.mjs`: the power-off and restart register in `emulator/syscon.js` (issue #29): a 32-bit store of exactly 0x5555 or 0x7777 calling `stop(value)` each time with one stop per device, every other value (0x3333, upper-bit forms, 0xFFFFFFFF) ignored, loads always reading 0, a guest `lw` then `sw` through `cpu.step()` retiring with no trap, and a throwing `stop` unwinding the step with pc and the trap CSRs unchanged.
- `ci-workflow.test.mjs`: structural checks of `.github/workflows/test.yml` through a small YAML-subset reader (triggers, image build and layer cache, `build/riscv-tests` cache, `make test` step, step order, pinned actions, no secrets, read-only token, no commits, timeout). Offline, so it runs on the host and in `make test`; each rule is proved to bite by edits to an in-test fixture.
- `disasm.test.mjs`: the disassembler in `emulator/disasm.js` (issue #30): every row of the golden table `disasm-golden.txt` (objdump's `-M no-aliases` text, for uint32 and int32 input), `.word` for unknown opcodes, C words and every reserved encoding, FENCE sets and FENCE.I, CSR numbers without a name printed as hex, branch and jump targets as pc plus offset mod 2^32 with pc defaulting to 0, no state kept between calls, and a sweep that checks `.word` appears exactly when a fresh `Cpu` traps on the word with mcause 2. It reads only the committed table, so it runs on the host and needs no objdump.
- `run.test.mjs`: `cpu.run(n, f)` and the trap hook `cpu.t(cause, pc)` in `emulator/cpu.js` (issue #31): `run(n)` leaving the same state as n `step()` calls (and `run(1)` as one, two batches as one), a Proxy count showing the no-callback loop reads no more properties per instruction than a `step()` loop, the trace callback `f` called before every step and a truthy return stopping the batch before that step, `run(0)` and `run(Infinity, f)`, the hook called once per trap for every cause with the int32 cause and uint32 mepc after entry is complete (and on the `step()`, `run(n)` and `run(n, f)` paths alike, off when set to undefined), host errors not reaching the hook, a throwing hook or `f` propagating, and run-until-trap and run-until-interrupt built from the hook and `f` with no code of their own.
- `bench-run.mjs`: a manual benchmark, not a test (its name is not matched by `node --test`). `node tests/bench-run.mjs` prints the median ns per step of a loop that never traps, as a `step()` loop and as `run(n)` (when it exists), over 7 interleaved rounds of 2,000,000 steps. Run it at the base commit and at the head on one machine; the head `run(n)` median should be within 1.02 times the base `step()` median.
- `disasm-sample.s`, `disasm-golden.sh` and `disasm-golden.txt`: the golden table's source, generator and output. The sample is one canonical instruction per line; the script assembles and links it at 0x80000000, runs the container's `objdump -d -M no-aliases`, and writes one row per instruction (`pc word text`). The table is generated, never edited by hand. To regenerate it, run this inside the container from the repo root and commit the result (a change to the table must come with a reason):

      docker run --rm -e LHTML_IN_CONTAINER=1 -v "$PWD":/work -w /work linuxhtml-tools sh tests/disasm-golden.sh

The shell tests (`makefile-test.sh` and the other `*-test.sh` files) are not found by `node --test`. `makefile-test.sh` checks the Makefile itself and is run by hand inside the container. `riscv-tests-test.sh` checks `tools/riscv-tests.sh` and its pins (no network, stub `wget` and compiler) the same way:

    docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh tests/makefile-test.sh
    docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh tests/riscv-tests-test.sh

## rv32mi

`rv32mi-p-*` is the machine-mode suite. It has 16 tests, and the emulator passes 10 of them. The other 6 sit in `EXCLUDED` in `riscv-tests.test.mjs` and show as skipped, each with a reason from a fixed list: S-mode, counters, PMP, triggers or misaligned traps. A test that fails for any other reason is a defect to fix, not to exclude.

| Test | Result | Why |
| --- | --- | --- |
| illegal, mcsr, sbreak, scall, shamt | pass | illegal instruction, CSR reads, EBREAK, ECALL from U, shamt[5] |
| lh-misaligned, lw-misaligned, sh-misaligned, sw-misaligned, ma_addr | pass | misaligned loads and stores run in hardware, which the tests allow |
| csr | EXCLUDED: counters | writes `mcounteren` and reads `cycle` |
| zicntr | EXCLUDED: counters | reads `cycle`, `instret` and their high halves |
| instret_overflow | EXCLUDED: counters | writes `minstret` and `mcountinhibit` |
| pmpaddr | EXCLUDED: PMP | writes `pmpcfg0` and `pmpaddr0` |
| ma_fetch | EXCLUDED: misaligned traps | expects a jump to a 2-aligned address to trap, which stops being true once C exists |
| breakpoint | EXCLUDED: triggers | writes `tselect`, `tdata1` and `tdata2` |

The sources of the 16 tests come from `isa/rv32mi/`, which includes its twin from `rv64mi` (or `rv64si` for csr, ma_fetch, sbreak and scall), so `tools/riscv-tests/SHA256SUMS` lists both. Upstream's `rv32mi_sc_tests` has these 16 names and no others.
