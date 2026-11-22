# 0020 riscv-tests harness under Node.js (rv32ui) (#20)

## Summary
This slice runs the official RISC-V base-instruction conformance tests (riscv-tests `rv32ui-p-*`) against our emulator under `node --test`, which completes Milestone 2. It has three parts:
- **Fetch and build (`tools/`, implementer).**
  - `tools/riscv-tests.sh` downloads the pinned riscv-tests and riscv-test-env source files one by one with `wget` into `build/riscv-tests/src/` and checks every file against `tools/riscv-tests/SHA256SUMS`.
  - It then builds one ELF per test in the upstream list with the Buildroot cross-compiler already in the image.
  - `make test` runs it first through a new `riscv-tests` target.
- **Harness (`tests/`, test-writer).**
  - `tests/elf.mjs` is a small ELF32 loader.
  - `tests/rvtest-env.mjs` is the environment the `p` start-up code needs: a plain CSR store, MRET, ECALL/EBREAK trap entry, and a run loop. It stops on the guest's write to `tohost` and has a step limit.
  - `tests/riscv-tests.test.mjs` reports each test by name and holds the mutation checks.
- **No change to `emulator/` or the Dockerfile.** Verified live: the image has `wget` and `make`. The gcc driver with our flags produces a plain ELF32 little-endian RISC-V executable, with no elf2flt and no compressed instructions.

The official `p` environment (`env/p/riscv_test.h`) runs unmodified. Only what the harness models is stubbed (Open Question 1).

## Assumptions & Open Questions
Defaults applied; the owner may object to any of them.

1. **Stub in the harness, not a custom env (decided).**
   - **What `riscv_test.h` runs.** Read from the pinned `riscv_test.h` (verified live at env commit `6de71edb…`):
     - `csrr a0, mhartid`, at start-up and before MRET. `RISCV_MULTICORE_DISABLE` spins while it is nonzero.
     - `csrw mtvec` (five times), `csrwi mnstatus, 8`, `csrwi satp, 0`, `csrw pmpaddr0`, `csrw pmpcfg0`, `csrwi mie/medeleg/mideleg, 0`, `csrwi mstatus, 0` and `csrw mepc`.
     - Then `mret` into the test body.
     - Pass and fail are `li gp,…; li a7,93; li a0,…; ecall`. The ECALL traps to `trap_vector`, which reads `csrr t5, mcause`, accepts cause 8, 9 or 11, and loops in `write_tohost`: `sw gp, tohost; sw zero, tohost+4; j write_tohost`.
   - **Why stub in the harness.** It runs that code as published, including the trap path and the `tohost` write the issue names. A custom env header would be our own code standing in for the code under test.
   - **Which instruction forms the env uses.** Only CSRRW, CSRRS and CSRRWI. The stub implements all six CSR forms with one read-modify-write rule, because that costs no more than three.
   - **Real and stubbed.**
     - *Real (shipped emulator):* every RV32I instruction, FENCE/FENCE.I, and the ECALL/EBREAK legality and `cpu.ecall` hook from 0019.
     - *Stubbed (harness):* CSRs are plain storage with no side effects. Writes to satp, PMP, mie, the delegation registers, mnstatus and mstatus change nothing, and no mstatus bit is interpreted.
     - *Stubbed (harness):* mhartid reads 0 because nothing can write it.
     - *Stubbed (harness):* MRET only sets pc to mepc. There are no privilege modes and no MIE/MPIE/MPP.
     - *Stubbed (harness):* ECALL and EBREAK set mepc and mcause and jump to mtvec. There is no mtval and no mstatus update.
     - *Not modelled:* other traps. An illegal instruction or memory fault throws out of `step()` and the test fails with that error; it does not go through `trap_vector`.
2. **mcause = 8 for ECALL, 3 for EBREAK.** `csrwi mstatus, 0` sets MPP to U, so after MRET the test body runs in U-mode on real hardware, and cause 8 is what it would see. `trap_vector` accepts 8, 9 and 11 alike. EBREAK's cause 3 sends `trap_vector` down its `other_exception` path, which writes `gp | 1337`, so the test fails honestly.
3. **Read-only CSRs (one rule).** A write to a CSR whose number has bits 11:10 = 3 is passed on to the saved SYSTEM handler, which throws `IllegalInstructionError`. This is what hardware does.
   - "Write" means: CSRRW/CSRRWI always write; CSRRS/CSRRC/CSRRSI/CSRRCI write only when the rs1/uimm field is nonzero.
   - So `csrr a0, mhartid` is legal.
   - `unimp`, which assembles as `csrrw x0, cycle, x0` = `0xC0001073` and ends every test (`RVTEST_CODE_END`), stays illegal instead of silently running.
4. **Pass/fail from `tohost`, polled after every step.**
   - The run loop reads the 32-bit word at the ELF symbol `tohost` after each `step()` and stops at the first nonzero value.
   - Rejected alternatives:
     - a Bus device: `tohost` is inside RAM, and devices cannot overlap RAM (0015);
     - deciding at the ECALL from `gp`: that skips the `trap_vector` path and the `tohost` write.
   - **MRET guard.** A result counts as a pass only if `tohost == 1` **and** an MRET ran first. Reason: the pinned `CHECK_XLEN` (`li a0,1; slli a0,a0,31; bltz a0,1f; RVTEST_PASS`, `riscv_test.h` line 73) runs before the MRET. An emulator with a broken BLT or SLLI would reach `RVTEST_PASS` there and "pass" every test.
5. **"Required or skip" signal: `LHTML_IN_CONTAINER=1`.** Every container run of `make` already sets it (`$(DOCKER)` passes it; on Windows it is set by hand), and a developer's host `node --test` does not.
   - When the build output is absent and it is set, the runner fails (fail closed).
   - When the build output is absent and it is not set, the runner skips with a message telling the developer to run `make riscv-tests`.
   - This needs no new Makefile or docker plumbing. The owner may prefer a dedicated variable.
6. **Fetch per file, with SHA256SUMS as the manifest.**
   - **Why not archives.** `git` and `curl` are not in the image (verified live). GitHub archive tarballs are not guaranteed to be byte-stable, which is the reason `tools/ref-boot.sh` pins files, not archives.
   - **Manifest.** Every line `<sha256>  <path>` in SHA256SUMS names one file to fetch.
   - **URL rule.** Paths under `env/` come from `https://raw.githubusercontent.com/riscv/riscv-test-env/$RVT_ENV_COMMIT/<path without env/>`. All other paths come from `https://raw.githubusercontent.com/riscv-software-src/riscv-tests/$RVT_COMMIT/<path>`.
   - **How the pins were verified (live, via the GitHub API).**
     - `3df703cd52d5f0d8224e3c50bf03c6cb70efff98` is riscv-tests master (2026-10-19).
     - Its `env` entry is a submodule pointing at `https://github.com/riscv/riscv-test-env.git`, commit `6de71edb142be36319e380ce782c3d1830c65d68`.
     - That commit exists in riscv/riscv-test-env (2025-04-01).
   - **How the hashes are checked.** The SHA-256s are recorded from the first fetch, as with ref-boot. The implementer then checks each fetched file once against the git blob SHA-1 in the pinned commit's tree (`gh api …/git/trees/<commit>?recursive=1`; blob id = `sha1("blob <len>\0" + bytes)`) and reports the result. That proves each file is exactly the pinned commit's content.
7. **`-march=rv32i_zicsr_zifencei` instead of upstream's `rv32g`.**
   - The other flags are upstream's (`isa/Makefile` line 77 and the template on line 98): `-mabi=ilp32 -static -mcmodel=medany -fvisibility=hidden -nostdlib -nostartfiles -I env/p -I isa/macros/scalar -T env/p/link.ld`.
   - Our ISA lets the assembler reject any M/A/F/D/C instruction at build time, instead of it showing up as an illegal instruction at run time.
   - Verified live: this assembles `csrr`, `fence.i`, `mret` and `ecall` with no compressed instructions.
8. **Exclusions: none expected.**
   - `ma_data` (read from the pinned `rv64ui/ma_data.S`) expects misaligned `lh/lhu/lw/sh/sw/lb/lbu` to succeed with little-endian values. It has no `mtvec_handler`, so a trap would fail it. That matches 0017's default that misaligned accesses are allowed.
   - `fence_i` (read from the pinned file) rewrites two instructions in `.data` with `sh`, runs `fence.i`, then jumps there. That works because we have no decode cache (0019 Open Question 7).
   - `ld_st` and `st_ld` were not read. [ASSUMPTION] They are plain loads and stores.
   - **If a test fails during green:**
     - a harness gap is fixed in the harness;
     - an emulator bug stops the slice and is reported (no `emulator/` change without the owner);
     - an exclusion needs an owner-approved amendment to this spec.
   - The exclusion list is one map in `tests/riscv-tests.test.mjs` (name to reason) and is empty now.
   - **Milestone 3 consequence.** If misaligned accesses ever trap, `ma_data` needs an exclusion or emulation. Once real CSRs and traps land, the stub in `rvtest-env.mjs` should give way to the emulator's own.
9. **Step limit.**
   - The default is 100,000 steps per test, a large margin over these tests: the longest loops are `fence_i`'s 100 iterations and `ma_data`'s roughly 100 cases.
   - Reaching the limit throws.
   - A `node:test` timeout cannot interrupt a synchronous loop, so the step limit is the only guard against hangs. The real maximum step count is recorded in the notes (AC-D1).
10. **Rebuild every time, cache downloads.** About 42 assembler runs take seconds. Downloads are never repeated once a file verifies. That avoids stale ELFs when flags change. If a warm `make riscv-tests` takes more than about 10 s, report it and leave it as is.
11. **Who writes what.**
    - **Test-writer:** every file in `tests/`, including the harness modules (the hook keeps the implementer out of `tests/`), plus the `tests/README.md` and `tools/README.md` lines (orchestrator's instruction).
    - **Implementer:** `tools/riscv-tests.sh`, `tools/riscv-tests/PINS`, `tools/riscv-tests/SHA256SUMS`, the Makefile and `.gitattributes`.
    - **Red state:**
      - The harness self-tests pass as soon as they are written, because they are test code checking test code.
      - The red tests are `tests/riscv-tests-test.sh`, the new `makefile-test.sh` checks, and the runner failing in the container because there is no build output.
12. **Shell tests stay manual** (run by hand in the container), like `ref-pins-test.sh`. Wiring them into `make test` is a later decision (docs/notes/m1.md).
13. **Test discovery is unchanged.**
    - The new helper names `elf.mjs` and `rvtest-env.mjs` match none of `node --test`'s default patterns (0015 Open Question 2).
    - Nothing in `build/riscv-tests/` has a `.js/.mjs/.cjs` extension.
    - The Makefile's `node --test` line therefore stays as it is.

## Data Model Delta
Artifacts:
- **Added (implementer):** `tools/riscv-tests.sh`, `tools/riscv-tests/PINS`, `tools/riscv-tests/SHA256SUMS`.
- **Added (test-writer):** `tests/elf.mjs`, `tests/rvtest-env.mjs`, `tests/riscv-tests.test.mjs`, `tests/riscv-tests-test.sh`.
- **Changed:**
  - `Makefile`: the `riscv-tests` target, `test: riscv-tests`, and `.PHONY`.
  - `.gitattributes`: `PINS` and `SHA256SUMS` get `text eol=lf`. A CRLF checkout would put `\r` into URLs and checksum paths. `tools/ref/` has the same latent issue and is covered by the same lines.
  - `tests/makefile-test.sh`, `tests/README.md`, `tools/README.md`.
- **Unchanged:** everything in `emulator/`, the Dockerfile and every existing test file. PROJECT.md has no pin registry or baselined units.
- **Outputs (git-ignored, never committed):** `build/riscv-tests/src/<path>` for the fetched sources and `build/riscv-tests/rv32ui-p-<name>` for the ELFs.

### `tools/riscv-tests/PINS` (sourced by sh)
`RVT_COMMIT=3df703cd52d5f0d8224e3c50bf03c6cb70efff98` and `RVT_ENV_COMMIT=6de71edb142be36319e380ce782c3d1830c65d68`, each with a one-line comment giving the repo, branch and date (verified live, Open Question 6).

### `tools/riscv-tests/SHA256SUMS`
One `<64 hex>  <path>` line per fetched file. Paths are relative to `build/riscv-tests/src/`:
- `isa/rv32ui/Makefrag`;
- every `isa/rv32ui/<name>.S` and its `isa/rv64ui/<name>.S`, for each name in `rv32ui_sc_tests` (each rv32ui file only redefines `RVTEST_RV64U` and includes the rv64ui one, verified live);
- `isa/macros/scalar/test_macros.h`;
- `env/p/riscv_test.h`, `env/p/link.ld`, `env/encoding.h`;
- any further include the build turns up.

### `tools/riscv-tests.sh` (runs in the container; `make riscv-tests`)
Steps, in order:
1. For each manifest path missing from the source directory, fetch it with `wget` from the URL in Open Question 6. A file already present is never fetched again.
2. Always run `sha256sum -c` over the whole manifest. On failure, print the output, delete each failed file, name it, and exit nonzero, before any build step.
3. With `RVT_FETCH_ONLY` set, exit 0 after verification.
4. Otherwise, for every name in the verified Makefrag's `rv32ui_sc_tests`, build `rv32ui-p-<name>` from `src/isa/rv32ui/<name>.S` with `riscv32-buildroot-linux-uclibc-gcc` and the flags in Open Question 7. Any compiler failure exits nonzero (`set -eu`).

Overrides, as in ref-boot: `RVT_DIR` (default `build/riscv-tests`, sources under `$RVT_DIR/src`), `RVT_SUMS` (default `tools/riscv-tests/SHA256SUMS`) and `RVT_FETCH_ONLY`. The tools are `wget` and the compiler, called by name through `PATH`, so tests can put stubs first.

### Makefile
- `riscv-tests: ## Fetch, verify and build the rv32ui riscv-tests into build/riscv-tests` with the recipe `@$(RUN) tools/riscv-tests.sh`.
- `test: riscv-tests` keeps its `@$(RUN) node --test` recipe.
- Add `riscv-tests` to `.PHONY`.
- On the host this means two container runs, the build first.

### `tests/elf.mjs` (test-only, not shipped)
`loadElf(bytes, bus)` takes a `Uint8Array` and returns `{ entry, symbols }`.
- **Checks.** The magic is `7f 'E' 'L' 'F'`, `EI_CLASS` (byte 4) = 1 (32-bit), `EI_DATA` (byte 5) = 1 (little-endian), and `e_machine` (u16 at 18) = 243 (RISC-V). Anything else throws, with free wording.
- **Loading.** For every program header with `p_type` = 1 (PT_LOAD), copy `p_filesz` bytes from `p_offset` to `p_paddr` in `bus.ram`, then zero bytes up to `p_memsz`. Other types are ignored. A segment outside RAM throws.
- **Entry.** `entry` is `e_entry`, unsigned.
- **Symbols.** `symbols` is a plain object mapping name to unsigned value, built from the SHT_SYMTAB section (type 2) and its `sh_link` string table.
- The header comment explains the ELF parts the issue's learning goal names: header, program headers versus section headers, PT_LOAD and `p_memsz > p_filesz` (`.bss`), the symbol table, and why the loader uses paddr.

### `tests/rvtest-env.mjs` (test-only)
- **`rvtestEnv(cpu)`** is called after `rv32i(cpu)`. It returns `state = { csr: {}, mret: false }`.
  - It saves `cpu.handlers[0x73]` and registers a new 0x73 handler through `cpu.register`.
  - It sets `cpu.ecall`.
  - Tests read CSR values as `state.csr[n] >>> 0`, and an unset CSR reads 0.
- **`run(bytes, setup = () => {}, limit = 100000)`:**
  - Builds a fresh `Bus` (any RAM size that holds the image) and a `Cpu`, then calls `rv32i` and `rvtestEnv`.
  - Calls `loadElf`, sets `cpu.pc = entry`, then calls `setup(cpu, state)`.
  - Steps until the word at `symbols.tohost` is nonzero, then returns `{ tohost, mret: state.mret, steps }`. A missing `tohost` symbol throws.
  - Reaching `limit` steps throws an Error that names the limit.
  - Errors from `step()` propagate.
- **`passed(r)`** is `r.tohost === 1 && r.mret === true`. Every pass/fail decision goes through it.

**Env semantics** (`w` = SYSTEM word, `f3 = w >> 12 & 7`, `n = w >>> 20`, `rs1`/`rd` the usual fields):

| Word | Effect |
| --- | --- |
| CSR, `f3` in 1,2,3,5,6,7, and it writes (Open Question 3) a CSR with `n >> 10 == 3` | passed to the saved handler (throws `IllegalInstructionError`); nothing changes |
| CSR otherwise | `old = csr[n]` (0 if unset); `src = f3 & 4 ? rs1 field : regs[rs1]`, read before rd is written; new value = `src` (f3&3 = 1), `old \| src` (2), `old & ~src` (3); stored when it writes; `regs[rd] = old` |
| exactly `0x30200073` (MRET) | `state.mret = true`; pc becomes `csr[0x341]` (mepc) through the 0018 `target - 4` convention; no register changes |
| anything else | passed to the saved handler: ECALL/EBREAK reach `cpu.ecall`; everything else throws as in 0019 |
| `cpu.ecall(cpu, word)` | `csr[0x341] = cpu.pc` (the ECALL/EBREAK address); `csr[0x342] = word >> 20 ? 3 : 8`; pc becomes `csr[0x305] & ~3` (mtvec, direct mode) through `target - 4`; no register changes |

### `tests/riscv-tests.test.mjs`
- `RVT_DIR` defaults to `build/riscv-tests`, the same variable as the tool. Names come from `$RVT_DIR/src/isa/rv32ui/Makefrag` (`rv32ui_sc_tests`).
- Each name becomes one test called exactly `rv32ui-p-<name>`. It reads the ELF (a missing file fails that test), calls `run`, and asserts `passed`. The failure message gives `tohost`, the failing case `tohost >> 1`, and `mret`.
- `EXCLUDED` maps a name to a reason. It is empty; an excluded name would show as a skipped test with its reason.
- If the Makefrag is absent: with `LHTML_IN_CONTAINER=1`, one failing test whose message names `make riscv-tests`; otherwise one skipped test with the same message. The tests that need ELFs (AC-R1, R2, M1, M2) follow the same rule.
- The self-tests (AC-E*, AC-V*) always run.

### Trust, integrity and atomicity
- **Downloads are untrusted until verified.** No build step runs unless the whole manifest verifies. A partial or failed download is deleted by the verify step, so the next run fetches it again. The ELFs come only from verified sources.
- **The env stub is host code** in `tests/` and never ships. Guest words and registers are fully defined by the table above.
- **CSR atomicity.** A delegated or illegal word changes no CSR, register or pc. CSR ops read `regs[rs1]` before writing `rd`.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Common setup for AC-V.** As in 0019: `new Bus(4096)`, `new Cpu(bus)`, `rv32i(cpu)`, then `state = rvtestEnv(cpu)`. `PC = RAM_BASE + 0x400` with the word at RAM offset 0x400. x1..x31 are preset to `0x1000 + n` and `state.csr[0x340] = 0x0F0F` (mscratch). Words are literal hex or come from a CSR I-type encoder. Anchor words: `0xF1402573` csrr a0,mhartid; `0x30529073` csrw mtvec,t0; `0x74445073` csrwi mnstatus,8; `0x34202F73` csrr t5,mcause. The *error check* is the one from 0019: `IllegalInstructionError` with `pc === PC`, `instruction === word`, every register and pc unchanged, and `state.csr` deep-equal to a copy taken before the step.

**ELF loader (`tests/riscv-tests.test.mjs`, always run)**
- **AC-E1 PT_LOAD placement (1 test).** GIVEN a hand-built ELF32 LE RISC-V file:
  - segment A: filesz 8, memsz 16, paddr `RAM_BASE+0x100`, vaddr `0x1000`;
  - segment B: filesz 4, paddr `RAM_BASE+0x200`;
  - a PT_NOTE (type 4) whose paddr is `RAM_BASE+0x300`;
  - `e_entry = RAM_BASE+0x100`;
  - a symtab with `tohost = RAM_BASE+0x1000` and `_start`;
  - a `Bus(4096)` whose RAM is pre-filled with `0xAA`.

  WHEN `loadElf` runs, THEN:
  - A's 8 bytes are at `0x100`, followed by 8 zero bytes;
  - B's bytes are at `0x200`;
  - `0x300..` is still `0xAA`;
  - `entry === RAM_BASE+0x100`;
  - `symbols.tohost === RAM_BASE+0x1000`, and `_start` is present.
- **AC-E2 rejection (1 test).** Rows: a bad magic byte; `EI_CLASS` 2; `EI_DATA` 2; `e_machine` 62. Each throws, and RAM is unchanged.

**Env stub (always run)**
- **AC-V1 CSR read-modify-write (1 test).** Rows, written as (word meaning → rd value, `csr[0x340]`):
  - `csrrw x6,mscratch,x5` → 0x0F0F, 0x1005
  - `csrrs x6,…,x5` → 0x0F0F, 0x1F0F
  - `csrrc x6,…,x5` → 0x0F0F, 0x0F0A
  - `csrrwi x6,…,5` → 0x0F0F, 5
  - `csrrsi x6,…,0x10` → 0x0F0F, 0x0F1F
  - `csrrci x6,…,3` → 0x0F0F, 0x0F0C
  - `csrrw x5,mscratch,x5` (rd == rs1) → x5 = 0x0F0F, 0x1005
  - `csrrw x0,mscratch,x5` → regs[0] 0, 0x1005
  - `csrrs x6,0x7C0,x0` (unset CSR) → x6 0, and `state.csr[0x7C0] | 0` is 0
  - `0xF1402573` → x10 = 0

  In every row the other registers keep their presets and pc = PC + 4.
- **AC-V2 MRET (1 test).** `csr[0x341] = RAM_BASE+0x800`, word `0x30200073`. Before the step, `state.mret === false`. THEN pc = `RAM_BASE+0x800`, `state.mret === true`, and no register changed.
- **AC-V3 trap entry (1 test).** `csr[0x305] = (RAM_BASE+0x800) | 1`. Rows: ECALL `0x00000073` → mcause 8; EBREAK `0x00100073` → mcause 3. THEN `csr[0x341] === PC`, pc = `RAM_BASE+0x800`, no register changed, and `state.mret` is still false.
- **AC-V4 delegated words stay illegal (1 test).** Rows: `0x00004073` (funct3 4); `0x10200073` (sret); `0x10500073` (wfi); `0x302000F3` (mret with rd 1); `0x000000F3` (ecall with rd 1); `0xC0001073` (unimp, a write to read-only cycle); `0xF142A073` (csrrs x0,mhartid,x5, a write to read-only mhartid). Each passes the error check.

**Run loop (needs the build; skip or fail per the runner rule)**
- **AC-R1 simple (1 test).** `run(rv32ui-p-simple)` returns `tohost 1` and `mret true`, with `31 < steps < 100000`. Loading the same ELF gives entry `0x80000000` (from `link.ld`), and `symbols.tohost` is 4 KiB-aligned and above the entry.
- **AC-R2 step limit (1 test).** Two rows:
  - `run(simple, () => {}, 50)` throws the limit error;
  - `run(simple, (cpu, s) => { s.csr[0xF14] = 1 }, 10000)` throws the limit error, because `RISCV_MULTICORE_DISABLE` spins.

**Suite**
- **AC-S1 every rv32ui-p test by name (42 + 1 tests).**
  - One test named `rv32ui-p-<name>` for each Makefrag name (the 42 verified live: simple add addi and andi auipc beq bge bgeu blt bltu bne fence_i jal jalr lb lbu lh lhu lw ld_st lui ma_data or ori sb sh sw st_ld sll slli slt slti sltiu sltu sra srai srl srli sub xor xori). Each passes `passed` under the default limit.
  - One cross-check test: the Makefrag name set equals the set of `isa/rv32ui/*.S` basenames in `tools/riscv-tests/SHA256SUMS`.
  - `EXCLUDED` is empty, so nothing is skipped.
- **AC-S2 skip or fail without the build (2 checks, `tests/riscv-tests-test.sh`).** `RVT_DIR` is an empty temporary directory.
  - With `LHTML_IN_CONTAINER=1`: `node --test tests/riscv-tests.test.mjs` exits nonzero, and the output contains `make riscv-tests`.
  - With it unset: exit 0, the output contains `make riscv-tests`, and the skipped count is nonzero.

**Mutation checks: "breaking one instruction makes its test fail" (need the build)**
- **AC-M1 SUB computes ADD (1 test).**
  - Setup wraps the 0x33 handler: words with funct7 `0x20` and funct3 0 run as ADD, by passing the word with bit 30 cleared to the saved handler.
  - THEN `run(rv32ui-p-sub)` gives `tohost === 7` and `mret === true`, and `passed` is false. That is case 3, from the pinned `sub.S` line 21: `1 - 1 = 0`, but ADD gives 2. Case 2 is `0 - 0`, which ADD also gets right.
  - The control rows `rv32ui-p-add` and `rv32ui-p-addi` under the same setup pass `passed`. They show that the mutant breaks only its own instruction.
- **AC-M2 BLT never taken (1 test).**
  - Setup wraps the 0x63 handler: funct3 4 words do nothing.
  - THEN `run(rv32ui-p-simple)` gives `tohost === 1`, `mret === false`, and `passed` is false (the CHECK_XLEN false pass, Open Question 4).

**Tools and Makefile (`tests/riscv-tests-test.sh`, `tests/makefile-test.sh`; run by hand in the container, no network)**
- **AC-T1 pins (2 checks).** After sourcing PINS, `RVT_COMMIT` and `RVT_ENV_COMMIT` each match `^[0-9a-f]{40}$`.
- **AC-T2 manifest (3 checks).**
  - Every line matches `^[0-9a-f]{64}  \S+$`.
  - It lists `isa/rv32ui/Makefrag`, `isa/macros/scalar/test_macros.h`, `env/p/riscv_test.h`, `env/p/link.ld` and `env/encoding.h`.
  - For every `isa/rv32ui/X.S` it lists, it also lists `isa/rv64ui/X.S`.
- **AC-T3 fetch mapping and caching (2 checks).**
  - GIVEN a cache of stand-in files for every manifest path and a matching stand-in SUMS, with `env/p/link.ld` and `isa/rv32ui/add.S` removed, and a stub `wget` first on `PATH` that logs its arguments and writes nothing.
  - WHEN the script runs with `RVT_FETCH_ONLY=1`, THEN the log has exactly two fetches: `…/riscv/riscv-test-env/$RVT_ENV_COMMIT/p/link.ld` and `…/riscv-software-src/riscv-tests/$RVT_COMMIT/isa/rv32ui/add.S`. No present file is fetched, and the script exits nonzero (the two files are missing).
- **AC-T4 verify (3 checks).**
  - With a full matching cache and `RVT_FETCH_ONLY=1`, it exits 0 and the stub `wget` is never called.
  - After appending to one file, it exits nonzero, the output names that file, and the file has been deleted.
  - With a tampered file and no `RVT_FETCH_ONLY`, a stub compiler (`riscv32-buildroot-linux-uclibc-gcc`) first on `PATH` is never called.
- **AC-T5 Makefile (3 checks, added to `makefile-test.sh`).**
  - `make help` lists `riscv-tests`.
  - Host `make riscv-tests` passes docker args containing `linuxhtml-tools tools/riscv-tests.sh`.
  - Host `make test` invokes `tools/riscv-tests.sh` before `node --test`. The stub may append to its log to show the order.
  - Every existing check still passes, including `make test passes with real tests`. That one now also needs network on its first run.

**Gate and docs**
- **AC-G1 (orchestrator gate, 0 new tests).**
  - From a clean `build/`, `make test` in the container fetches, verifies, builds and runs: `fail 0`, `skipped 0`, and all 42 `rv32ui-p-*` names reported as ok.
  - The diff touches nothing under `emulator/` or the Dockerfile.
  - `tests/riscv-tests-test.sh` and `tests/makefile-test.sh` print `all ok`.
  - The implementer reports the blob SHA-1 cross-check (Open Question 6), the cold and warm times of `make riscv-tests`, and the largest step count of any test.
- **AC-D1 (reviewer-checked).**
  - The header of `tests/rvtest-env.mjs` covers:
    - how riscv-tests signals results (TESTNUM in `gp`, RVTEST_PASS/FAIL, ECALL, `trap_vector`, the `tohost` encoding `case << 1 | 1`);
    - the real-versus-stubbed list (Open Question 1);
    - the MRET guard and why it exists.
  - The header of `tests/elf.mjs` covers the ELF structure described above.
  - `tests/README.md` gets one line each for the new test file and the shell test. `tools/README.md` gets one line for `riscv-tests.sh` and its pins. Both are written by the test-writer.
  - The orchestrator's Milestone 2 notes record the pins, timings, step maximum and exclusions (none).

**Must-redden mutants** (traced against the named rows; "not" marks rows the mutant survives)

| Mutant | Killed by |
| --- | --- |
| `passed` accepts any nonzero `tohost` | M1 sub row (7). *Not* M2 |
| MRET guard missing from `passed` | M2. *Not* M1 (its mret is true) |
| `passed` ignores `tohost` (mret only) | M1 sub row |
| Run loop never checks `tohost` | R1 (limit thrown); every S1 test |
| `tohost` read at the wrong address (for example `entry`) | R1 and S1 (an instruction word is nonzero at once and is not 1) |
| Step limit ignored | R2 both rows (row 1 completes instead of throwing; row 2 never returns, which the gate sees as a hung run) |
| CSRRS behaves like CSRRW | V1 csrrs and csrrsi rows |
| CSRRC behaves like CSRRS | V1 csrrc and csrrci rows |
| uimm read as a register | V1 csrrwi (x5 = 0x1005) and csrrsi (x16 = 0x1010) rows |
| rd gets the new value | V1 rows 1 to 7 |
| rs1 read after rd is written | V1 rd == rs1 row |
| Read-only rule missing | V4 `0xC0001073` and `0xF142A073` rows |
| Read-only rule ignores the "writes" predicate | V1 `0xF1402573` row (throws); every S1 test |
| MRET is a no-op (no jump) | V2 (pc PC+4). *Not* S1 (mepc is the next instruction in the env) |
| MRET does not set `state.mret` | V2; every S1 test (`passed` false) |
| Trap entry stores `pc + 4` as mepc | V3. *Not* S1 (`trap_vector` never returns) |
| mcause 11 for ECALL, or 8 for EBREAK | V3 matching row. *Not* S1 for 11 (`trap_vector` accepts it) |
| mtvec mode bits not masked | V3 (`\| 1`). *Not* S1 |
| Env swallows non-CSR SYSTEM words | V4 every row |
| Loader uses vaddr | E1 (A's vaddr `0x1000` is outside RAM, so it throws). *Not* S1 (paddr = vaddr there) |
| Loader skips the zero fill | E1 (`0xAA` after A). *Not* S1 (fresh bus) |
| Loader loads non-PT_LOAD segments | E1 PT_NOTE row |
| Loader skips one header check | E2 matching row |
| Runner skips instead of failing in the container | S2 row 1 |
| Runner fails instead of skipping on a developer machine | S2 row 2 |
| Verify skipped for cached files | T4 tampered row |
| Failed file not deleted | T4 tampered row (file still there) |
| Build runs before verify finishes | T4 stub-compiler row |
| URL rule swaps repos or commits, or keeps `env/` in the path | T3 |
| Cached files fetched again | T3, T4 row 1 |
| `test` does not depend on `riscv-tests` | T5 order check; G1 |
| SUB (real emulator) broken | M1 and S1 `rv32ui-p-sub`. The M1 control rows pass, so the break is attributed to SUB alone |

Equivalent mutants (not gaps): an unset CSR read as `undefined` (the Int32Array stores it as 0); mcause 9 or 11 instead of 8 in the suite alone; RAM size of the run Bus.

Planned tests:
- Node: 53, plus 1 that runs only when the build is absent. E1 1, E2 1, V1 1, V2 1, V3 1, V4 1, R1 1, R2 1, S1 43, M1 1, M2 1.
- Shell: 15 new checks (S2 2, T1 2, T2 3, T3 2, T4 3, T5 3).

Justified pins:
- T1 and T2 check data format and required paths. A no-network check is the only way to catch a malformed manifest before a networked build.
- The S1 cross-check compares two upstream-derived sets, not a hand-written count.

## Out of Scope
- The rv32um, rv32ua, rv32mi, rv32uc and `-v-` (virtual memory) suites. Real CSRs, traps and privilege modes in the emulator (Milestone 3).
- Any `emulator/` or Dockerfile change, and running upstream's `isa/Makefile` (it needs `riscv32-unknown-elf-gcc` and objdump dumps).
- Wiring the shell tests into `make test`. PGP or other signature checks of upstream sources.
- Instruction tracing or the inspector.

Non-functional: harness code is test-only, and its size does not count. Everything downloaded or built stays in `build/`. Scripts are LF and POSIX sh, as in ref-boot.

## Size impact
None.
- Expected shipped bytes: 0 B, 0% of the 12,288 B emulator budget.
- No file under `emulator/` changes, and everything new lives in `tests/` and `tools/`, which do not ship.
- Check: `git diff --stat main...HEAD -- emulator/` is empty (AC-G1). `make size` is not implemented yet.
- Nothing to cut.

## Size tricks
None (no shipped code).

## Review tier
`standard`: it adds an untrusted-download path with integrity checks, a Makefile prerequisite on `make test`, and the conformance gate for Milestone 2.
