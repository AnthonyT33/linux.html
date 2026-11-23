# 0045 Raw system-call layer and `_start`, no C library (#50, Milestone 6)

## Summary
`userland/sys.h` is a header-only system-call layer:
- one `ecall` wrapper per call our `init` and shell need;
- an assembly `_start` that hands `argc`, `argv` and `envp` to `main`;
- three string helpers.

A script, `userland/sysnr.sh`, checks every syscall number in `sys.h` against the header the pinned kernel generates for RV32. A `hello` program and a test-only checker program build with `-nostdlib -ffreestanding` and no warnings, and run under `qemu-riscv32` user mode as static ELFs. The tools image gains `qemu-user` for this.

Learning goal: what a system call is at the instruction level.
- The number goes in `a7` and the arguments in `a0` to `a5`.
- `ecall` traps into the kernel.
- The result comes back in `a0`, with a negative errno for a failure.
- Read first: `man 2 syscall` (the riscv rows of its two tables), and the kernel's own `tools/include/nolibc/arch-riscv.h`, which is in the pinned tree.

Facts verified live (orchestrator batch, 2026-11-22):
- **RV32 has no `wait4` and no `vfork`.**
  - `scripts/syscall.tbl` lists `260 time32 wait4` and `260 64 wait4`.
  - `arch/riscv/kernel/Makefile.syscalls` adds only `riscv memfd_secret` to the 32-bit ABIs, so `time32` is not built.
  - `include/uapi/asm-generic/unistd.h` still defines `__NR_wait4 260`, but inside `#if defined(__ARCH_WANT_TIME32_SYSCALLS) || __BITS_PER_LONG != 32`. **A grep of asm-generic would therefore pass a number our kernel rejects.**
  - The source of truth is the generated `/kbuild/out/arch/riscv/include/generated/uapi/asm/unistd_32.h`, which `arch/riscv/include/uapi/asm/unistd.h` includes when `__BITS_PER_LONG` is 32.
- **The numbers in that header:** dup3 24, mkdirat 34, unlinkat 35, mount 40, chdir 49, openat 56, close 57, pipe2 59, getdents64 61, read 63, write 64, exit 93, waitid 95, syslog 116, clone 220, execve 221.
  - Each is one line in the form `#define __NR_<name> <decimal>`, separated by single spaces.
- **The flat loader's stack is the ELF layout.** `create_flat_tables` writes `argc`, then `argv[]` and a NULL, then `envp[]` and a NULL. The extra `argvp`/`envp` words appear only with `CONFIG_BINFMT_FLAT_ARGVP_ENVP_ON_STACK`, which our `.config` does not set (it has `CONFIG_BINFMT_FLAT=y`). One `_start` therefore serves both the ELF here and the bFLT in #51.
- **`qemu-riscv32` is not in the image.** The pinned snapshot's candidate is `qemu-user 1:10.0.13+ds-0+deb13u1`, the same QEMU as `qemu-system-misc`.
- **The Buildroot wrapper links a plain static ELF when `-Wl,-elf2flt` is absent.** With the flags below the result is `ELF 32-bit LSB executable ... statically linked`, Type `EXEC`, Flags `0x0` (no RVC), and the link gets `--no-relax`.
- **In this container, on x86_64, `mount` and `syslog(10,0,0)` return -1 with errno 1 (EPERM).** A program under `qemu-riscv32` gets the host's answer.

## Assumptions & Open Questions
Defaults below are applied. The owner may object to any of them.

1. **The issue's `wait4` becomes `waitid` [decision; verified live that RV32 has no `wait4`; the owner may object].**
   - `sys.h` has `waitid(which, id, info, options)`, which passes 0 as the fifth argument (`rusage`).
   - The caller reads the child's pid at byte 12 and its exit status at byte 20 of a 128-byte `siginfo` buffer.
   - This is how glibc and musl implement `wait4` on RV32. No convenience `wait()` is added ("no API surface for later"); the shell slice adds one if it needs it.
2. **`vfork` is `clone(CLONE_VM|CLONE_VFORK|SIGCHLD = 0x4111, 0)` [decision; verified live that there is no `__NR_vfork`].**
   - `SIGCHLD` is required: without it the child is a "clone child", and `waitid` without `__WALL` never reaps it. musl's RISC-V `vfork.s` uses the same `0x4111`.
   - The vfork contract goes in a comment in `sys.h`: after `vfork` returns 0, the child may only call `execve` or `exit`, because it runs on the parent's stack.
3. **`_start` lives in `sys.h` as top-level asm [ASSUMPTION].** Each program is then one `.c` file, as with the kernel's nolibc, whose `_start` is also in a header.
   - The limit: a program built from two `.c` files that both include `sys.h` would define `_start` twice. Our programs are one file each.
   - `_start` sets no `gp`. Every build uses `-mno-relax`, so code never addresses through `gp` (memory `proc-20261121-elf2flt-riscv-relocs`: the kernel leaves `gp` at 0 for flat programs).
4. **`_start` does not realign `sp` to 16 [ASSUMPTION, saves 4 B per program].**
   - The ELF loader gives a 16-aligned `sp`. The flat loader rounds it down to `FLAT_STACK_ALIGN` (verified live: `& -FLAT_STACK_ALIGN`).
   - ILP32 soft-float code needs at most 8-byte alignment, and our emulator does misaligned accesses in hardware.
   - If #51's on-kernel run shows a fault, add `andi sp,sp,-16` there.
5. **`_start` ends with `exit(main(argc, argv, envp))`, using `__NR_exit` (93) [ASSUMPTION].** The programs are single-threaded, so `exit` and `exit_group` behave the same, and the issue names `exit`.
6. **Wrappers return the kernel's raw result [decision].** A failure is -errno, with no `errno` variable. Every wrapper and helper is `static inline`, so an unused one costs 0 B and draws no `-Wunused-function` warning.
7. **Names [ASSUMPTION].**
   - Each wrapper has its syscall's name.
   - The helpers are `slen`, `scmp` and `put`. They are not `strlen` and friends, which avoids GCC built-in declaration warnings and clashes.
   - The only constant besides the `__NR_` numbers is `AT_FDCWD` (-100), which every `*at` caller needs. Other flags (`O_*`, `P_PID`, `WEXITED`) are added by the slice that first uses them in shipped code. This slice's test program defines its own.
8. **`hello` is ELF-only and ships nowhere.** Flat build rules are #51. Building on the earlier note in Summary: #51 must add `-march=rv32ima -mabi=ilp32` to `tools/flatcc.sh`, because our emulator has no C extension until Milestone 7 and the toolchain defaults to `rv32imac`. This slice's flags already use it.
9. **QEMU facts taken from its source, not verified live.** The red run confirms them; if one is false, the test-writer reports it and the affected case is re-specced.
   - `qemu-riscv32` emulates `clone` with `CLONE_VFORK` as a fork.
   - It returns `-EINVAL` when the exit signal is not `SIGCHLD`.
   - It passes `execve` of a host binary (`/bin/sh`, `/usr/bin/env`) to the host.
   - It passes the guest the environment it was given, in order.
10. **The real number check is opt-in (`SYSNR=1`).** It needs the `lhtml-kernel` volume, which `make test` and CI never mount. The fixture self-tests of the script run in the default suite.
11. **Not decomposed.** The slice is one header, one script, one demo program, one image line and one test file.

## Data Model Delta
There is no persistent data, access control, audit trail or multi-row operation. Every input is a committed source, the pinned image or a local build output.

**Trust boundary.**
- The guest's `argv`, `envp` and syscall results are data, never trusted for control beyond what each AC states.
- `sysnr.sh` reads only the two files it is given.

**`userland/sys.h` (implementer), the public surface the tests compile against.**
- `#define __NR_<name> <n>` for exactly the 16 calls below. These lines are the only place a syscall number appears; every wrapper uses the macro. That is a reviewer check.
- `#define AT_FDCWD -100`.
- Wrappers, all `static inline`, returning `long` unless noted:

| Wrapper | Arguments | Call |
|---|---|---|
| `read` | `int fd, void *buf, long n` | read 63 |
| `write` | `int fd, const void *buf, long n` | write 64 |
| `openat` | `int dfd, const char *path, int flags, int mode` | openat 56 |
| `close` | `int fd` | close 57 |
| `execve` | `const char *path, char *const argv[], char *const envp[]` | execve 221 |
| `vfork` | none | clone 220 with `a0` = 0x4111, `a1` = 0 |
| `waitid` | `int which, int id, void *info, int options` (`a4` = 0) | waitid 95 |
| `exit` | `int status`; returns `void`, never returns | exit 93 |
| `pipe2` | `int fd[2], int flags` | pipe2 59 |
| `dup3` | `int oldfd, int newfd, int flags` | dup3 24 |
| `mount` | `const char *src, const char *dst, const char *type, unsigned long flags, const void *data` | mount 40 |
| `getdents64` | `int fd, void *buf, long n` | getdents64 61 |
| `mkdirat` | `int dfd, const char *path, int mode` | mkdirat 34 |
| `unlinkat` | `int dfd, const char *path, int flags` | unlinkat 35 |
| `chdir` | `const char *path` | chdir 49 |
| `syslog` | `int type, char *buf, int n` | syslog 116 |

- Helpers:
  - `long slen(const char *s)`;
  - `int scmp(const char *a, const char *b)`, which is 0 if and only if the strings are equal, and otherwise has the sign of the first differing byte taken as unsigned. Plain `char` is unsigned on RISC-V, so this costs nothing extra;
  - `long put(int fd, const char *s)`, which is `write(fd, s, slen(s))`.
- `_start`, as top-level asm in `.text` with `.globl`:
  - `a0` is the word at `sp`, `a1` is `sp+4`, and `a2` is `a1 + 4*(argc+1)`;
  - then it calls `main` and passes `main`'s result to exit 93.
- Comments say why: the register convention, the vfork contract (OQ2), why there is no `gp` (OQ3) and no realign (OQ4), and the `waitid` field offsets (OQ1).
- **vfork safety (reviewer check R1).** In `objdump -d` of the checker program, the code from the `clone` `ecall` to the branch on its result has no store. A `ret` is allowed only from a frameless leaf (ra never spilled), or the wrapper is inlined.

**`userland/sysnr.sh [HEADER [SYS_H]]` (implementer, POSIX sh).**
- `HEADER` defaults to `${KERNEL_BUILD:-/kbuild}/out/arch/riscv/include/generated/uapi/asm/unistd_32.h`, the same `KERNEL_BUILD` convention as `kernel/build.sh`. `SYS_H` defaults to the `sys.h` next to the script.
- For every line of `SYS_H` whose first two tokens are `#define` and `__NR_*`, `HEADER` must have a line whose first three tokens are equal: `#define`, the same name and the same number, compared whole.
- It exits 0 if every line matches. It exits non-zero and names each failing `__NR_` name on stderr if any line does not.
- It also exits non-zero if `SYS_H` has no `__NR_` line (so it can never pass vacuously), or if `HEADER` is missing, in which case the message contains `make kernel`.
- About 10 lines.

**`userland/hello.c` (implementer).** `int main(void)` that `put`s `hello\n` to fd 1 and returns 0.

**Build flags F (used by the tests; documented in `userland/README.md`):**
`riscv32-buildroot-linux-uclibc-gcc -Os -Wall -Wextra -ffreestanding -fPIC -mno-relax -nostdlib -static -march=rv32ima -mabi=ilp32 -Iuserland -o OUT SRC.c`
- These are `tools/flatcc.sh`'s compile flags minus `-Wl,-elf2flt=-r`, `-Wl,-u,_GLOBAL_OFFSET_TABLE_` and the `flthdr` check, so the code run here is the code #51 flattens.

**Other files**

| File | Change | Owner |
|---|---|---|
| `Dockerfile` | add `qemu-user` to the distro tools list, with a why-line (`qemu-riscv32` runs one RV32 Linux program on the host's kernel; tests `sys.h`). The edit rebuilds that layer and the ones after it; the Buildroot layer stays cached | implementer |
| `tools/versions.sh` | `show qemu-user qemu-riscv32 --version` | implementer |
| `docs/notes/m1.md` | the versions table and line 89 gain qemu-user 10.0.13 | implementer |
| `userland/README.md` | what `sys.h` is; the build and run commands for `hello` in the container; flat build rules arrive in #51, `hello` here is ELF only; the `sysnr.sh` command with the volume (G2) | implementer |
| `tests/sys-check.c` | the checker program (AC4 to AC9), using only `sys.h` plus its own constants (`O_RDONLY` 0, `O_WRONLY` 1, `O_CREAT` 0100, `O_DIRECTORY` 0200000, `AT_REMOVEDIR` 0x200, `P_PID` 1, `WEXITED` 4, `CLD_EXITED` 1) | test-writer |
| `tests/sys.test.mjs` | AC2 to AC11 | test-writer |
| `tests/README.md` | entry for `sys.test.mjs`, with the `SYSNR=1` command | test-writer |
| Unchanged | `emulator/`, `web/`, `tools/pack.js`, `tools/flatcc.sh`, `Makefile`, `kernel/`, `dts/`, CI | - |

**Run rules for `sys.test.mjs`.**
- Each program is built with F into a temp dir and run as `qemu-riscv32 PROG ...` with a 10 s timeout per run.
- The same gate as the riscv-tests files: if the cross gcc or `qemu-riscv32` is missing, the test fails when `LHTML_IN_CONTAINER=1` (hint `make image`) and is skipped on a host.
- `sys-check.c` prints one `PASS <name>` or `FAIL <name>` line per check, then `DONE`. An AC holds when its named lines are all `PASS`, there is no `FAIL` line, and `DONE` is printed.
- The hello ELF's text size (from `riscv32-buildroot-linux-uclibc-size`) goes out as a diagnostic.

**Pins.** PROJECT.md names no pin registry, and there is no migration or schema artifact.
- No test asserts a syscall number, a size, a hash or the list of wrappers. The numbers are checked by `sysnr.sh` against the kernel's own header, and behaviour is observed under QEMU.
- AC8c reads QEMU's `-strace` text. That is a behaviour observation of the syscall actually made, not a source pin, and it is the only way to see the clone flags under user mode (OQ9).

## Acceptance Criteria (GIVEN/WHEN/THEN)
**AC1 tools image.** GIVEN the rebuilt image WHEN `tools/versions.sh` runs THEN it exits 0 and prints a `qemu-user:` line containing `10.0.13`. This is gate G1, with no new test.

**AC2 build, no warnings (2 tests).**
- **a.** WHEN `hello.c` and `sys-check.c` are each built with F THEN each exits 0 with empty stderr, and the output is an ELF (magic `\x7fELF`).
- **b.** WHEN a TU holding only `#include "sys.h"` and `int main(void){return 0;}` is built with F THEN it exits 0 with empty stderr. Unused wrappers and helpers give no warning, and `_start` is found as the entry point.

**AC3 hello (1 test).** WHEN `qemu-riscv32 hello` runs THEN stdout is exactly `hello\n`, stderr is empty, and the exit status is 0.

**AC4 `_start` (2 tests, `sys-check args` mode: one stdout line per `argv[i]`, then one per `envp[i]`, then `main` returns `argc`).** The environment is exactly `{A: '1', B: '2'}`.
- **a.** WHEN it runs with `x yz` THEN the stdout lines are `PROG`, `args`, `x`, `yz`, `A=1`, `B=2` and the status is 4.
- **b.** WHEN it runs with no extra arguments (mode word only) THEN the lines are `PROG`, `args`, `A=1`, `B=2` and the status is 2.

**AC5 exit (1 test, `sys-check exit` mode).** A function two calls deep calls `exit(42)` and then `put`s `after`. THEN the status is 42 and stdout has no `after`.

**AC6 files and helpers (1 test, `sys-check files` mode, cwd = a fresh temp dir).** All of these PASS:
- Helpers:
  - `slen("")` is 0 and `slen("abc")` is 3;
  - `scmp("x","x")` is 0, `scmp("a","b")` is < 0, `scmp("ab","a")` is > 0 and `scmp("a","ab")` is < 0.
- `mkdirat(AT_FDCWD,"d",0755)` is 0, and a second call is -17;
- `chdir("d")` is 0;
- `openat(AT_FDCWD,"f",O_CREAT|O_WRONLY,0644)` is ≥ 3;
- `write` of `abcde` is 5;
- `close` is 0, and the same `close` again is -9;
- reopening `f` read-only, `read(fd,buf,16)` is 5 with bytes `abcde`, and the next `read` is 0;
- `openat(".",O_RDONLY|O_DIRECTORY)` then `getdents64(fd,buf,512)` is > 0, and walking the records by `d_reclen` (u16 at byte 16), with names from byte 19, finds `f`;
- `openat` of `f` with `O_DIRECTORY` is -20;
- `unlinkat(AT_FDCWD,"f",0)` is 0, after which opening `f` is -2;
- `chdir("..")` is 0, and `unlinkat(AT_FDCWD,"d",AT_REMOVEDIR)` is 0.

**AC7 pipe2 and dup3 (1 test, `sys-check pipes` mode).**
- `pipe2(p,0)` is 0 with two distinct fds ≥ 3.
- Writing `hi` to `p[1]` and reading `p[0]` gives `hi`.
- `dup3(p[1],9,0)` is 9, and writing through 9 reaches `p[0]`.
- `dup3(9,9,0)` is -22 (EINVAL, which is how dup3 differs from dup2).

**AC8 vfork, execve, waitid (2 tests, `sys-check procs` mode).**
- **a.** All of these PASS:
  - `vfork()` returns a pid > 0 in the parent;
  - the child runs `execve("/bin/sh", {"sh","-c","exit 7",0}, envp)`;
  - `waitid(P_PID,pid,si,WEXITED)` is 0, with `si` int[3] (si_pid) equal to the pid, `si` int[2] (si_code) equal to `CLD_EXITED`, and `si` int[5] (si_status) equal to 7.
- **b.** All of these PASS:
  - a child with its stdout `dup3`'d onto a pipe runs `execve("/usr/bin/env",{"env",0},{"SYS_T=1",0})`, and the parent reads exactly `SYS_T=1\n` from the pipe before EOF;
  - a child whose `execve("/nonexistent",...)` returns -2 calls `exit(5)`, and the parent's `waitid` sees status 5.
- **c.** (inside test b) WHEN the same mode runs under `qemu-riscv32 -strace` THEN the stderr line(s) for `clone(` show the flags CLONE_VM, CLONE_VFORK and the exit signal SIGCHLD (as names or as `0x4111`, whichever QEMU 10.0.13 prints). The test-writer fixes the exact pattern in red.

**AC9 mount and syslog reach the kernel (1 test, `sys-check privileged` mode).**
- `mount("none", <temp dir>, "tmpfs", 0, 0)` is -1 or 0. -1 is verified live for this container; 0 would mean a privileged run.
- `syslog(10,0,0)` is -1 or > 0.
- Neither is -38 (ENOSYS, a wrong or unknown number).

**AC10 sysnr.sh logic (1 test, 7 cases, synthetic files in a temp dir, default suite).**
- **a.** A `sys.h` with `__NR_read 63` and `__NR_close 57`, and a header with both plus others: exit 0.
- **b.** A header with `__NR_read 62`: non-zero, and stderr names `__NR_read`.
- **c.** A header with no `__NR_close`: non-zero, and stderr names `__NR_close`.
- **d.** A `sys.h` with `__NR_read 6` against a header with `63`: non-zero (number compared whole).
- **e.** A header with `__NR_readahead 63` and no `__NR_read`: non-zero (name compared whole).
- **f.** A `sys.h` with no `__NR_` line: non-zero.
- **g.** A missing header path: non-zero, and stderr contains `make kernel`.

**AC11 real numbers (1 test, opt-in `SYSNR=1`, needs `-v lhtml-kernel:/kbuild`).**
- WHEN `sh userland/sysnr.sh` runs with its defaults THEN it exits 0.
- If the header is absent, it fails with the `make kernel` hint. Without `SYSNR=1` it is skipped with that hint.

**AC12 docs.** Each row of the Other files table is done (reviewer D1).

**Planned tests (`sys.test.mjs`): 12.** That is AC2 2, AC3 1, AC4 2, AC5 1, AC6 1, AC7 1, AC8 2, AC9 1 and AC10 1, plus AC11 1 (opt-in).

**Must-redden** (each traced through the named case with the mutant applied):

| Mutant | Killed by | Survives |
|---|---|---|
| `__NR_read 62` in sys.h | AC6 (62 is lseek: the read check gets an offset, not `abcde`); AC11 | AC10 (synthetic) |
| `__NR_wait4 260` and a `wait4` wrapper in place of waitid | AC11 (not in the header) | AC8 if QEMU's riscv32 table maps 260 |
| `vfork` flags without SIGCHLD (`0x4100`) | AC8a (QEMU returns -22, so pid ≤ 0; OQ9); AC8c | - |
| `vfork` flags with SIGCHLD only (a plain fork) | AC8c (no CLONE_VM/CLONE_VFORK in strace) | AC8a and b (QEMU forks either way); on the kernel, #51/#52 |
| `waitid` leaving `a4` unset | - | all (QEMU ignores rusage); reviewer check R2 |
| `_start` `envp = argv + argc` (no NULL skip) | AC4a and b (the first env line is empty, and there is no `A=1`) | AC3 |
| `_start` `argv = sp` | AC4a and b (argv[0] is argc read as a pointer: fault, wrong status) | - |
| `_start` exits 0 instead of main's result | AC4a (status 4), AC4b (2) | AC3 |
| `_start` falls through after `main` | AC3 and AC4 (fault: status not 0, 4 or 2) | - |
| `_start` without `.globl` | AC2a and b (ld warns "cannot find entry symbol": stderr not empty) | - |
| `scmp` or `put` as plain `static` | AC2b (`-Wunused-function`; `slen` is referenced by `put`, so only R4 guards it) | AC3 |
| `scmp` stops at the shorter string | AC6 (`scmp("ab","a")` and `scmp("a","ab")` give 0) | AC3 |
| `scmp` returns 0/1 (no sign) | AC6 (`scmp("a","b")` < 0, `scmp("a","ab")` < 0) | AC3 |
| `put` writes `slen-1` bytes | AC3 (`hello` without `\n`) | - |
| `dup3` number 23 (dup) | AC7 (`dup3(p[1],9,0)` is not 9; `dup3(9,9,0)` is not -22); AC11 | - |
| `openat` swaps `flags` and `mode` | AC6 (`O_CREAT|O_WRONLY` passed as mode: open of a missing file gives -2) | AC7 |
| `mount` number to an unused slot | AC9 (-38) | - |
| `sysnr` matches by name prefix | AC10e | AC10a to d, f, g |
| `sysnr` matches a number substring | AC10d | others |
| `sysnr` passes with no defines | AC10f | others |
| `sysnr` exits 0 on a missing header | AC10g | others |
| `sysnr` checks names only | AC10b | AC10c (a missing name still fails) |

**Reviewer checks.**
- **R1.** The vfork safety disassembly rule (Data Model Delta).
- **R2.** `waitid` and `mount` pass all 5 arguments in `a0` to `a4`.
- **R3.** No syscall number appears outside the `__NR_` lines.
- **R4.** `sys.h` is under 500 lines, and every wrapper and helper is `static inline`.
- **D1.** Each Other files row is done.

**Orchestrator gates.**
- **G1.** `make image`, then `tools/versions.sh` exits 0 (AC1).
- **G2.** In the container, run `make test` (fail 0), then:
  `MSYS_NO_PATHCONV=1 docker run --rm -e LHTML_IN_CONTAINER=1 -e SYSNR=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools node --test tests/sys.test.mjs`
  All 12 tests pass.
- **G3.** `make size` is unchanged from the base commit, because `linux.html` gains nothing.

## Out of Scope
- Flat-binary build rules, `-march` in `flatcc.sh`, initramfs packing and Makefile targets (#51).
- `init` and the shell, and any convenience wrappers over `waitid` (#52 and later).
- A C library, `errno`, `printf`, number formatting, and `O_*` constants in `sys.h`.
- Running on our kernel or our emulator. True shared-memory vfork behaviour is first observable there.
- `sp` realignment (OQ4) and `gp` setup (OQ3).

## Review tier
`standard`: it adds a package to the tools image, and it sets up the system-call layer that every later userland slice builds on.

## Size impact
- **`linux.html`: 0 B.** Nothing enters the initramfs or the page in this slice.
- **Emulator (12,288 B budget): 0 B (0%).**
- **User programs (60 KiB budget): 0 B shipped.** Per program the layer costs about:
  - `_start`: 6 to 7 instructions, about 28 B;
  - each call site: about 8 to 16 B (`li a7`, argument moves, `ecall`);
  - `slen`, `scmp` and `put`: about 16, 28 and 12 B where used.
  - Unused wrappers cost 0 B, because they are `static inline`.
  - `hello`'s `.text` is expected under 100 B and goes out as a diagnostic.
- **Cut first if tight:** the `sp` realign is already omitted (−4 B per program, OQ4); then `exit` noreturn without a trailing loop.
- **Tooling (not shipped):** `qemu-user` adds to the image only. `sysnr.sh` is about 10 lines, `sys.test.mjs` about 150, and `sys-check.c` about 150.

Memory used: `proc-20261121-elf2flt-riscv-relocs` (flags, `-mno-relax`, `gp` 0), `proc-20261121-kernel-pin-618` (6.18.64 tree in the volume), `proc-20261121-size-first-dev-loop` (Size impact), `proc-20261121-implementer-docker-hook-and-size-measure` (orchestrator runs the container suite, G2), and shared `proc-20260902-must-redden-clause-needs-verified-mutant-attribution` (table traced per case).
