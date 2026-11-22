# 0031 Node runner and headless boot of the reference image (#32)

## Summary
This slice adds `emulator/node-runner.js`, the host-only Node program that turns the M3 parts into a machine and boots the pinned mini-rv32ima image (Linux 6.1.14, 3,476,752 B `Image`) to a BusyBox shell. It has two layers:
- **`machine(image, dtb, out)`**, exported and Node-free. It loads the image and DTB at the reference offsets, sets a0/a1 and wires Bus, Cpu, rv32i, CLINT, UART and syscon at the reference addresses. Its `run(n, f)` advances the CLINT by a fixed rule: 1 tick per step, in 1024-step chunks.
- **A CLI**, run only when the file is the entry script. It covers stdin (raw mode on a TTY), stdout, exit codes and the debugging flags `--trace[=N]`, `--step`, `--until-trap[=C,...]` and `--max-insns=N`.

`make node-boot` fetches the image, extracts the DTB and boots it interactively. A headless boot test (`tests/node-boot.test.mjs`) drives `machine()` in-process. It logs in as root at `login: `, reaches `~ # `, runs one command, and reports the step counts and wall time (#34's measurement). It is skipped when the image is absent. Making it mandatory in `make test` and CI is #33 (Remaining Slices).

Emulator bugs that the boot exposes are fixed in this slice, each with its own red unit regression test (AC-F), under a stop rule. The runner ships 0 B. Each fix's bytes are reported. This spec is above 25 KB because it carries literal instruction words and trace lines for the CLI tests.

## Assumptions & Open Questions
These are recommended defaults. The owner may object to any of them.
1. **Issue text.** The architect could not run `gh issue view 32/33/34`, so this spec follows the dispatch's summary of those issues. The orchestrator has read #32's body and it matches (flags, `make node-boot`, regression test per bug, trace flags during boot). If #34 asks for more than "count steps and time to the prompt" (for example a step-count bound or boot-stage markers), that extra part goes back to the architect. A bound needs this slice's measurement first.
2. **Use the reference DTB as is [verified against `docs/notes/ref-machine.dts`].**
   - Our devices match the tree: UART `0x10000000` size `0x100` with no `interrupts` (polled), as `uart.js` assumes. CLINT `0x11000000` size `0x10000` (mtimecmp +0x4000, mtime +0xBFF8). Syscon `0x11100000` size `0x1000` with values 0x5555 and 0x7777. Memory at `0x80000000`. timebase 1 MHz.
   - No patched DTB is needed.
   - The runner applies mini-rv32ima's start-up patch: if the big-endian word at DTB offset 0x13c is `0x03ffc000`, it becomes the DTB's RAM offset. The kernel then sees RAM end where the DTB starts, and our `Zone ranges` line matches the reference log (proc-20261121-reference-dtb-layout).
3. **Where the files come from.**
   - The `Image` is unzipped by `tools/ref-boot.sh` into `build/ref/Image`. A new `REF_NO_BOOT=1` mode exits after the unzip: no gcc, no mini-rv32ima.
   - The DTB is `build/dts/ref.dtb`, from `tools/ref-dts.sh`. It runs only when that file is missing, because it also rewrites the committed `docs/notes/ref-machine.dts` with identical content.
   - Both are git-ignored, and the zip is SHA-256-verified on every fetch.
   - The runner's default paths resolve against the repo root, not the cwd.
4. **`make node-boot` runs inside the container, interactively.** The recipe is `@$(RUN_IT) tools/node-boot.sh`, which fetches, extracts and then `exec`s the runner. It is a human target (`-it`), not for CI.
   - The Windows host has no make, so use `docker run --rm -it -e LHTML_IN_CONTAINER=1 -v "$PWD":/work -w /work linuxhtml-tools make node-boot` (proc-20261121-makefile-container-wrapper).
   - Flags: run `tools/node-boot.sh --trace=...` or `node emulator/node-runner.js ...` inside `make shell`.
   - The CLI tests also run under a host Node, because they use synthetic images.
5. **No pty is needed.** mini-rv32ima needed `script` because of its own stdin handling (proc-20261121-reference-emulator-pty). Our guest's terminal is the emulated UART, and the runner reads stdin with Node stream events, so a pipe and a TTY both work.
   - On a TTY, stdin is put in raw mode: bytes go one at a time, with no local echo and no line editing, and the guest echoes.
   - A pipe is read as is. EOF on a pipe is ignored, and the guest keeps running.
6. **Ctrl-C [recommended default].** In raw mode, byte 0x03 from the TTY ends the run with exit 130, and the guest never sees it. This matches mini-rv32ima, which keeps ISIG. From a pipe, 0x03 is ordinary data. The alternative (pass Ctrl-C to the guest and quit with Ctrl-A x, like QEMU) costs a second key state and is declined.
7. **Restart (0x7777) exits with code 3 [recommended default].** It does not reboot in place: re-running is the reboot. This is fewer moving parts, and a headless run can never loop.
8. **Time: 1 CLINT tick per step, in 1024-step chunks [recommended default].**
   - `tick(1024)` is called each time the machine's total step count reaches a multiple of 1024. So mtime = 1024*floor(steps/1024), whatever the `run` calls are split into. A step that takes a trap counts.
   - mtime is never wall time, so a run is deterministic, and input enters `rx` only between `run` calls.
   - The 1024 is mini-rv32ima's batch size. The guest believes it runs at 1 MIPS, so kernel printk timestamps read as steps / 10^6 and a guest sleep costs only idle steps.
   - Cost: one timer interrupt per jiffy, which is every 10,000 steps at HZ=100. If #34's numbers show tick overhead dominating, the ratio is one constant to change.
9. **WFI stays a no-op.** An idle guest spins at 100% host CPU. Idle sleep belongs to M4's browser loop.
10. **The syscon stop is precise.** `stop` throws a private sentinel (never a Number, never an object with `kind`, as the 0028 contract requires). It unwinds `cpu.run` at the store, so no later guest instruction runs. The cost: the fast loop cannot count the steps it ran, so after a stop or a host error `steps` is unspecified for that last chunk. Every other path counts exactly. Calling `run` again after a stop is unspecified; the CLI never does it.
11. **Performance expectations [ASSUMPTION, measured by AC-B1].**
    - The reference reaches `/init` at 0.16 s of mini-rv32ima's native-speed real-time clock, which suggests roughly 0.5*10^8 to 5*10^8 steps to the shell prompt.
    - Node at an assumed 20 to 60 M steps/s (`tests/bench-run.mjs` gives the real figure) means 2 to 30 s.
    - The CLI's `--max-insns` default is unlimited. AC-B1's hang guard is 2*10^9 steps with a 10-minute test timeout.
    - The runner yields to the event loop at least once per 2^20 steps, so typed input is seen promptly.
12. **Finding bugs by running (guidance, not ACs) [ASSUMPTION; read the pinned `mini-rv32ima.h` before relying on this].**
    - (a) Diff the console log against the annotated reference log in `docs/notes/m1.md`, ignoring timestamps. The first missing or different line localises the subsystem.
    - (b) `--until-trap=1,5,7` finds the first access fault, and `=2` the first illegal instruction. Expect one deliberate illegal trap very early: head.S probes `pmpaddr0`, and our CSR file has no PMP.
    - (c) `--trace=N --max-insns=M` shows a window.
    - (d) An exact pc-stream diff with mini-rv32ima (`-s` dumps, `-l` locked time) can only hold until the first divergence by design: the PMP probe, interrupts taken only at its batch starts, and `>` versus `>=` for MTIP.
    - Assumptions that this boot confirms or refutes: UART probe needs nothing beyond `uart.js` (0027 OQ3); syscon read-modify-write reads 0 (0028 OQ4); CLINT write order (0026 OQ5).
13. **Step mode is line-driven.** stdin carries commands, not guest input, and is not raw. Ctrl-C is then a normal SIGINT (exit 130).

## Data Model Delta
There is no pin registry, no baselined units, no persistent data and no multi-row action.

| File | Change | Owner |
| --- | --- | --- |
| `emulator/node-runner.js` (new) | `machine()`, the CLI, a header (layout, tick rule, exit codes, flags, why) | implementer |
| `tools/node-boot.sh` (new) | `REF_NO_BOOT=1 tools/ref-boot.sh`; `tools/ref-dts.sh` if `build/dts/ref.dtb` is missing; `exec node emulator/node-runner.js "$@"` | implementer |
| `tools/ref-boot.sh` | `REF_NO_BOOT` exits 0 right after the unzip and Image hash line; listed in the overrides comment | implementer |
| `Makefile` | `node-boot: ## ...` with `@$(RUN_IT) tools/node-boot.sh`; `.PHONY` | implementer |
| `emulator/README.md`, `tools/README.md` | a line each; the README's "avoid Node-only APIs" names `node-runner.js` as the one Node-only file, which nothing imports and nothing ships | implementer |
| `tests/node-runner.test.mjs` (new) | AC-M1 to M7, C1 to C9 | test-writer |
| `tests/node-boot.test.mjs` (new) | AC-B1 | test-writer |
| `tests/makefile-test.sh` | AC-T1 rows | test-writer |
| `tests/README.md` | both new files | test-writer |
| emulator files and their unit tests | AC-F fixes, one red test each | implementer, test-writer |
| `docs/notes/m3.md` | the B1 numbers, bugs found, the OQ12 recipe | orchestrator |

**`machine(image, dtb, out)` contract.** `image` and `dtb` are Uint8Arrays. `out(byte)` is the UART's out. It returns `{cpu, rx, steps, stopped, run(n, f)}`:
- RAM is `DEFAULT_RAM_SIZE` (64 MiB). The image is at offset 0. The DTB is at `D = ramSize - 192 - dtb.length`, which is `0x3fff940` for the 1536-B reference.
- The OQ2 patch applies only when the DTB is at least 0x140 bytes and the word matches.
- pc = RAM_BASE, p = 3, a0 = 0, a1 = RAM_BASE + D. `rv32i(cpu)` is registered.
- Devices: `uart(out, rx)` at 0x10000000/0x100, `clint(cpu)` at 0x11000000/0x10000, `syscon(stop)` at 0x11100000/0x1000.
- `rx` is the UART's own array.
- `steps` is the total number of steps run.
- `stopped` is 0 until the guest stores 0x5555 or 0x7777, then that value.
- `run(n, f)` runs up to `n` more steps under the OQ8 tick rule. `f` works as in `cpu.run`: called before each step, and a truthy return stops before that step.
  - It returns at once after a stop.
  - A host error propagates unchanged.
  - `steps` is exact except after a stop or a throw (OQ10).
- Importing the module has no side effects: no stdin, no raw mode, no exit.

**CLI.** `node emulator/node-runner.js [flags] [image [dtb]]`. The defaults are `<repo>/build/ref/Image` and `<repo>/build/dts/ref.dtb`. Flag values use `=`.
- Guest output goes raw to stdout, untranslated.
- Trace, trap, dump and summary lines go to stderr.
- All of both streams is written before exit on every path. Windows pipes are asynchronous, so `process.exit` with a write still pending loses bytes there.
- Free-run stdin bytes are pushed to `rx` unchanged, at yields.

| Exit | When | Summary reason |
| --- | --- | --- |
| 0 | the guest stores 0x5555 | `poweroff` |
| 0 | EOF on stdin in step mode | `end of input` |
| 1 | usage error, missing file, or a host error in a step (an emulator bug: message, stack, the line at pc and the dump) | `error` |
| 2 | `--max-insns` reached, without `--step` | `max-insns` |
| 3 | the guest stores 0x7777 | `restart` |
| 4 | `--until-trap` hit, without `--step` | `trap` |
| 130 | 0x03 from a raw TTY | `interrupted` |

- **Summary**: the last stderr line, `node-runner: <reason>, <steps> steps, <secs> s`.
- **Trace line**: `<pc> <word> <disasm(word, pc)>`, each field 8 lowercase hex digits, the same format as `tests/disasm-golden.txt` rows. If the fetch at pc throws, the line is `<pc> ????????`.
- **Trap line**: `trap <mcause> <mepc> <mtval>`, each 8 hex digits, unsigned.
- **Dump**: whitespace-separated `name value` pairs with 8-hex values:
  - `pc`, the 32 ABI register names (`zero ra sp gp tp t0 t1 t2 s0 s1 a0`...`a7 s2`...`s11 t3`...`t6`);
  - `mstatus mie mip mtvec mscratch mepc mcause mtval`;
  - `priv`.

  The layout is free.

**Flags.**
- `--trace[=N]`: a trace line before every step from step N on (default 0, so the first step traced has N steps before it), plus a trap line after every trap entry. A trace line followed by a trap line with the same pc means that instruction did not run.
- `--max-insns=N` (integer >= 0): at N steps, print the dump and exit 2.
- `--until-trap[=C,...]`: stop at the trap-entry pc, before the handler's first instruction, at the first trap whose int32 mcause is in the decimal list (negative for interrupts), or at any trap if there is no list. Print exactly one trap line for it, then the dump, and exit 4.
- `--step`: step mode, from the start or when `--max-insns`/`--until-trap` would exit (after their trap line and dump). Before each command, print the trace line at pc (the next instruction, not run yet). Commands:
  - an empty line runs 1 step;
  - a decimal N runs N steps;
  - `r` prints the dump;
  - any other line prints a one-line help and runs nothing;
  - EOF exits 0.

  Stops (0x5555/0x7777) behave as in free run.
- Bad flag, bad value or more than two paths: `usage:` on stderr, exit 1. A missing file: stderr names the path and `make node-boot`, exit 1.

**Trust.** The guest controls RAM, registers and which traps happen. It cannot choose the exit code (fixed map from two syscon values; others are ignored by `syscon.js`), mtime (host step count only; guest stores cannot move it, 0026 AC-C2), a0/a1/pc (from the layout, never from the image) or the dump. stdin bytes are user input passed through verbatim, except 0x03 on a raw TTY. The image and DTB files are trusted as given; the default ones are SHA-256-verified at fetch.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Programs** (little-endian words from RAM_BASE; the test-writer checks each with `disasm`). Each has an image file and, for CLI tests, a 16-byte DTB file of zeros in a temp dir. The CLI is spawned as `process.execPath emulator/node-runner.js ... img dtb` with piped stdio and a 30 s guard.
- **HELLO**:
  - `100002b7` lui t0,0x10000
  - `06800313` addi t1,zero,104
  - `00628023` sb t1,0(t0)
  - `06900313` addi t1,zero,105
  - `00628023` sb
  - `00a00313` addi t1,zero,10
  - `00628023` sb
  - `111003b7` lui t2,0x11100
  - `00005e37` lui t3,0x5
  - `555e0e13` addi t3,t3,1365
  - `01c3a023` sw t3,0(t2) (the poweroff, at +40)
  - `05800313` addi t1,zero,88 ('X')
  - `00628023` sb
  - `0000006f` jal zero,0

  **REBOOT** is HELLO with `00007e37` and `777e0e13` at +32 and +36 (0x7777).
- **REGS**: `00500513` `00600593` `00700613` `00800693` `0000006f` (a0..a3 = 5..8, then a loop at +16).
- **TRAP**:
  - `00000297` auipc t0,0
  - `02028293` addi t0,t0,32
  - `30529073` csrrw zero,mtvec,t0
  - `00000000` (illegal at +12)
  - zeros to +28
  - +32: `10000337` lui t1,0x10000
  - `04800393` addi t2,zero,72 ('H')
  - `00730023` sb t2,0(t1)
  - `00000073` ecall at +44, which loops through mtvec
- **TIMER**:
  - `110042b7` lui t0,0x11004
  - `0002a223` sw zero,4(t0)
  - `7d000313` addi t1,zero,2000
  - `0062a023` sw t1,0(t0)
  - `08000393` `30439073` (mie = 0x80)
  - `00800393` `30039073` (mstatus = 8)
  - `0000006f` at +32
- **FAULT**: `00000067` jalr zero,0(zero) (mtvec stays 0).
- **ECHO** (the test-writer assembles it):
  - store '>' (0x3e) once;
  - loop: wait for LSR bit 0, load RBR into b; if b is 0x71 ('q'), store 0x5555 to syscon; else store b+1 to THR.

**machine() in-process (`node-runner.test.mjs`)**
- **AC-M1 layout (1 test).**
  - (a) A 10-byte image and a 1536-B DTB filled with 0xAB whose BE word at 0x13c is 0x12345678 give:
    - RAM[0..9] = the image;
    - RAM[0x3fff940..+1536] = the DTB, unchanged;
    - pc 0x80000000, p 3, a0 0, `a1>>>0` 0x83fff940.
  - (b) A 100-B DTB gives `a1>>>0` 0x83fffedc, RAM[0x3fffedc..+100] = the DTB, and RAM from D+100 to the end all 0.
- **AC-M2 memory-size patch (1 test).** A 1536-B DTB with BE 0x03ffc000 at 0x13c gives bytes `03 ff f9 40` at RAM D+0x13c, and every other DTB byte copied unchanged.
- **AC-M3 devices and input (1 test).** ECHO.
  - `run(1e5)` gives out [0x3e].
  - Then push 0x61 and 0x0a to `m.rx` and `run(1e5)`: out is [0x3e, 0x62, 0x0b].
  - Then push 0x71 and `run(1e5)`: `stopped` is 0x5555.
- **AC-M4 tick rule (1 test).** The image is `0000006f`, and mtime is `m.cpu.bus.go(0x1100bff8, 4)`.
  - On one machine:

    | Call | mtime after |
    | --- | --- |
    | run(1023) | 0 |
    | run(1) | 1024 |
    | run(5000) | 5120 |

  - A fresh `run(6024)` also gives 5120.
  - A fresh `run(2000, f)`, where `f` returns true on its 1500th call, gives steps 1499 and mtime 1024. Then `run(1000)` gives steps 2499 and mtime 2048.
- **AC-M5 stops (1 test).** Each row is checked after `run(100)`:

  | Image | stopped | out |
  | --- | --- | --- |
  | HELLO | 0x5555 | "hi\n" (no 'X') |
  | REBOOT | 0x7777 | "hi\n" |

- **AC-M6 step count (1 test).** REGS with `run(10, f)`, where `f` returns true on its 4th call: steps 3 and a0..a3 = 5, 6, 7, 0. Then `run(5)`: steps 8.
- **AC-M7 host error (1 test).** `m.cpu.register(0x0b, () => { throw E })` with the image `0000000b`: `run(10)` throws exactly E.

**CLI (`node-runner.test.mjs`)**
- **AC-C1 poweroff and flush (1 test).** HELLO: stdout is exactly "hi\n", exit 0, and the summary contains `poweroff`.
- **AC-C2 restart (1 test).** REBOOT: stdout "hi\n", exit 3, summary `restart`.
- **AC-C3 piped stdin (1 test).**
  - (a) ECHO, stdin "a\nbq": stdout ">b\x0bc", exit 0.
  - (b) ECHO with `--max-insns=16777216`, stdin "ab" then EOF: exit 2 and stdout ">bc".
- **AC-C4 max-insns (1 test).**
  - (a) REGS `--max-insns=3`: exit 2, summary `3 steps`, dump `pc 8000000c`, `a0 00000005`, `a2 00000007`, `a3 00000000`, `priv 00000003`.
  - (b) `--max-insns=0`: dump `pc 80000000`, `a0 00000000`, summary `0 steps`.
- **AC-C5 trace (2 tests).**
  - (a) HELLO `--trace`: stderr's trace lines are exactly the 11 lines +0 to +40, for example `80000000 100002b7 lui t0,0x10000`, `80000024 555e0e13 addi t3,t3,1365` and `80000028 01c3a023 sw t3,0(t2)`. No `8000002c` line.
  - (b) REGS `--trace=2 --max-insns=4`: exactly `80000008 00700613 addi a2,zero,7` and `8000000c 00800693 addi a3,zero,8`.
  - (c) FAULT `--trace --max-insns=3`: exactly these lines, then exit 2:
    - `80000000 00000067 jalr zero,0(zero)`
    - `00000000 ????????`
    - `trap 00000001 00000000 00000000`
    - `00000000 ????????`
    - `trap 00000001 00000000 00000000`
  - (d) TRAP `--trace --max-insns=6` contains, in order, `8000000c 00000000 .word 0x0`, `trap 00000002 8000000c 00000000` and `80000020 10000337 lui t1,0x10000`.
- **AC-C6 until-trap (1 test).** Each row exits 4:

  | Run | Trap line | Dump pc | stdout |
  | --- | --- | --- | --- |
  | TRAP `--until-trap` | `trap 00000002 8000000c 00000000` (exactly once) | 80000020 | "" |
  | TRAP `--until-trap=11` | `trap 0000000b 8000002c 00000000` | 80000020 | "H" |
  | TRAP `--until-trap=2,11` | the cause 2 line | | "" |
  | TIMER `--until-trap=-2147483641` | `trap 80000007 80000020 00000000`, summary `2049 steps` | | |

  Then TIMER `--until-trap=7 --max-insns=5000` exits 2, not 4.
- **AC-C7 step mode (1 test).** Each "where" line is the trace line at pc.
  - (a) REGS `--step`, stdin "\n\n2\nr\n" then EOF:
    - the where lines are, in order, `80000000...`, `80000004...`, `80000008...`, `80000010 0000006f jal zero,0x80000010`, `80000010...`;
    - after `r`, the dump shows `a3 00000008`;
    - exit 0, summary `end of input` and `4 steps`.
  - (b) REGS `--max-insns=2 --step`, stdin "\n": where lines `80000008...` then `8000000c...`, exit 0.
  - (c) TRAP `--until-trap --step`, stdin "": where line `80000020...`, exit 0.
- **AC-C8 usage (1 test).**
  - `--bogus`, `--max-insns=x`, `--until-trap=a` and three paths each exit 1, with stderr containing `usage:`.
  - A missing image path exits 1, and stderr contains that path and `make node-boot`.
- **AC-C9 raw TTY (1 test; skipped on win32 or when `script` is absent).**
  - Spawn `script -qfec "<node> emulator/node-runner.js img dtb" /dev/null` running ECHO, and wait for '>'.
  - Write "a" with no newline: within 10 s the output contains 'b' and no 'a'.
  - Write "\x03": exit 130.

**Headless boot (`node-boot.test.mjs`)**
- **AC-B1 prompt reached (1 test; skipped with a reason naming `make node-boot` when `build/ref/Image` or `build/dts/ref.dtb` is missing).**
  - Given `machine(Image, ref.dtb, collect)` and `run(65536)` in a loop, with the 2*10^9-step guard and a 10-minute timeout. On failure, report the last 2 KB of output.
  - Output contains `Linux version 6.1.14` and then ends with `login: `. Push "root\n", and output after that ends with `# `.
  - Push "echo $((6*7))\n", and output after that contains `42` and ends with `# `.
  - `stopped` stays 0.
  - `t.diagnostic` reports the steps to `login: `, the steps to the first `# `, the wall seconds and the steps per second. The orchestrator records them in `docs/notes/m3.md` (#34).

**Tooling**
- **AC-T1 (`makefile-test.sh` rows).**
  - `help` lists `node-boot`.
  - On the host (stub docker), `node-boot` passes `-it` and runs `linuxhtml-tools tools/node-boot.sh`.

**Bug fixes**
- **AC-F (each bug the boot exposes).** For each fix:
  - The test-writer first adds a synthetic unit test in that unit's existing file (`rv32i*.test.mjs`, `zicsr`, `trap`, `clint`, `uart` or `syscon`), red at the base. It does not depend on the image, and its title names the symptom.
  - The implementer makes the smallest fix and reports the mangled bytes.
  - The orchestrator logs symptom, finding method, cause and bytes in `docs/notes/m3.md`.
  - **Stop rule.** Return to the architect if any of these is true:
    - a fix changes a documented contract (0025 to 0030 headers) or adds a feature (a new CSR, counters, a device register);
    - more than 3 fixes are needed;
    - the fixes total more than 150 B.

  B1 then waits for the follow-up slice.

**Gates**
- **AC-G (orchestrator).**
  - Inside the container: `REF_NO_BOOT=1 tools/ref-boot.sh && tools/ref-dts.sh`, then `make test` from a clean `build/riscv-tests`. Fail 0. B1 runs (not skipped) and passes, and the skip count is otherwise unchanged.
  - Host `node --test tests/node-runner.test.mjs` passes, with C9 skipped.
  - Interactive `make node-boot` (docker `-it`) is the M3 "done when": log in as root, run `uname -a`, then `poweroff` gives exit 0.
- **AC-Doc (reviewer).**
  - The header covers OQ2 and OQ8 to OQ10, the exit table, the flags, the line formats and the flush rule.
  - At most 2^20 steps run between yields.
  - Raw mode is used only on a TTY and outside step mode.
  - Free run without `--trace` or `--until-trap` uses `run(n)` without `f`.
  - A host error prints the message, the stack, the line at pc and the dump, then exits 1.
  - No emulator module imports `node-runner.js`, and `cpu.js` stays free of `disasm`.
  - `ref-boot.sh` is unchanged without `REF_NO_BOOT`, and the README lines are updated.

**Must-redden.** Each killer was traced against its own fixture (proc-20260902-must-redden-clause-needs-verified-mutant-attribution). "Not" names cases the mutant survives.

| Mutant | Killed by |
| --- | --- |
| DTB at a fixed 0x3fff940 | M1 (b). Not M1 (a), M2 |
| DTB at end - len (no 192 gap) | M1 (a), (b); M2 |
| a1 unset, or set to D without RAM_BASE | M1 (a), (b) |
| patch skipped | M2 |
| patch applied whatever the old word | M1 (a) (0x12345678 changed) |
| patch written little-endian, or as RAM_BASE + D | M2 |
| image at a wrong offset | M1 (a); C1 |
| `rx` copied, not shared | M3 (pushes unseen); C3 |
| tick of n per call (mtime = steps) | M4 rows 1 and 3, fresh 6024 row. Not row 2 |
| tick before a chunk instead of after it | M4 row 1 (1024); C6 TIMER (1025 steps) |
| chunks counted per call, partial chunks never tick | M4 row 2 (0); M4 f row's second call (1024, not 2048) |
| no tick on the `f` path | M4 f row (0); C6 TIMER (no interrupt, so the 30 s guard fails) |
| wall-clock mtime | M4 exact rows; C6 TIMER count |
| stop as a flag checked after the chunk | M5 ('X' in out); C1; C5 (a) (`8000002c` line) |
| restart exits 0 or reboots | C2 |
| steps not counted, or off by one, on the `f` path | M6; C6 TIMER (`2049 steps`) |
| host error swallowed | M7 |
| exit with stdout still pending | C1, on a Windows-host run only (Linux pipes are synchronous) |
| EOF ends the run | C3 (b) (exit 0, not 2) |
| stdin translated (LF to CR) | C3 (a) (`\x0b`) |
| max-insns off by one, or the wrong code | C4 (a) |
| trace printed after each step, at the new pc | C5 (a) first line; C5 (b) |
| no trap lines | C5 (c), (d) |
| unguarded fetch in trace | C5 (c) (exit 1) |
| `--trace=N` off by one | C5 (b) |
| until-trap stops after the handler's first instruction | C6 rows 1 and 2 (dump pc 80000024) |
| cause filter ignored | C6 row 2 (stops at cause 2) |
| cause compared unsigned | C6 TIMER `=-2147483641` row (never matches, guard fails) |
| cause masked to the low bits | C6 TIMER `=7` row (exits 4, not 2) |
| a trap line printed twice on a hit | C6 row 1 "exactly once" |
| step mode `N` parsed as 1, or EOF exit != 0 | C7 (a) |
| `--max-insns` or `--until-trap` with `--step` exits instead | C7 (b), (c) |
| unknown flag ignored | C8 |
| no raw mode | C9 ('a' echoed by the pty, 'b' only after a newline) |
| Ctrl-C passed to the guest | C9 (no exit; the guest echoes 0x04) |

Planned tests: M1 to M7 (7), C1 to C9 (10, with C5 as 2), B1 (1), all behavioural, plus the T1 shell rows, plus one per AC-F fix. None is a pin: the line formats are the CLI's user contract, and tests check named values, not the full dump list.

## Out of Scope
- Making B1 mandatory in `make test`, fetching in CI and caching `build/ref` (#33).
- A step-count bound or stage markers (#34, after these numbers).
- Rebooting in place. WFI sleep or idle fast-forward. A wall-clock time mode. Changing the tick ratio.
- A mini-rv32ima trace converter or diff tool (OQ12 is manual). Symbol names. The browser loop and inspector (M4). Our own DTS (M5).
- Optimising the hot loop. Guarding against an image that overlaps the DTB. Re-running `run` after a stop.

## Review tier
`standard`: a new host program with exit-code, stdin and flush contracts, plus emulator bug fixes on the trap and CSR paths.

## Size impact
- `node-runner.js`, `node-boot.sh` and the tests ship nothing in `linux.html` (0 B). The runner should stay about 150 to 250 lines.
- AC-F fixes count against the 12,288 B emulator budget, which is about 2.3 KB used. The implementer reports mangled bytes per fix. Above 150 B in total, the stop rule applies.
- Cut first, if a fix grows: prefer a fix in the boot path's data (a mask or table entry) over new code.

## Size tricks
None from the runner (host tooling). Any trick a fix uses is logged by the orchestrator in `docs/size-tricks.md`.

## Remaining Slices
- **#33 mandatory boot test.** Add a `ref-image` prerequisite to `make test`. B1 switches to the needsBuild convention (fail in the container, skip on the host), and CI caches `build/ref` keyed on `tools/ref/SHA256SUMS`, with `ci-workflow.test.mjs` rows. The forcing constraint: the CI change can only be verified by a push, and its time budget depends on B1's measured boot time.
