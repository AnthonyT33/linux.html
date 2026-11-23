# userland/

Our own programs for the guest, with no C library. Milestone 6 builds them up: the system-call layer first (#50), then flat-binary build rules (#51, `make userland` below), then `init` and the shell.

## sys.h

`sys.h` is the whole system-call layer, header only. A system call on RISC-V Linux puts the call number in `a7` and the arguments in `a0` to `a5`, then runs `ecall`, which traps into the kernel; the result comes back in `a0`, with a negative errno for a failure (there is no `errno` variable). It holds:
- one `static inline` wrapper per call our `init` and shell need (`read`, `write`, `openat`, `close`, `execve`, `vfork`, `waitid`, `exit`, `kill`, `pipe2`, `dup3`, `mount`, `getdents64`, `mkdirat`, `unlinkat`, `chdir`, `getcwd`, `syslog`), with `waitid`'s `P_ALL` and `WEXITED`, so an unused one costs nothing;
- the string helpers `slen`, `scmp` and `put`;
- `_start`, which hands `argc`, `argv` and `envp` to `main` and passes `main`'s result to `exit`.

RV32 has no `wait4` and no `vfork`: `waitid` and `clone(CLONE_VM|CLONE_VFORK|SIGCHLD)` stand in for them. A program is one `.c` file that includes `sys.h` (two would each define `_start`). Read first: `man 2 syscall` and the kernel's `tools/include/nolibc/arch-riscv.h`.

## Building: make userland

`make userland` (from the repo root; `make -C userland` inside the container) builds every `userland/*.c` into `build/userland/`:
- `<name>.flt`, the bFLT flat binary for the guest, with `<name>.flt.gdb` (its debug ELF, from elf2flt) next to it;
- `<name>.elf`, a static ELF of the same code for `qemu-riscv32` tests.

To add a program, drop `name.c` here; it must include `sys.h`. To put it in the guest, also add a `file` line for it to `initramfs.list` (below). Every run, rebuilt or not, ends with one line per program, `name.flt: <bytes>`, the size of the flat binary. Both outputs come from `tools/flatcc.sh` with one flag list (`-march=rv32ima`, since our emulator has no C extension until Milestone 7) and `CFLAGS = -Os -Wall -Wextra`; `-Os` is required, as `vfork` relies on it. A program that does not compile fails the build. The pattern rules list only `<name>.c`, `sys.h` and `tools/flatcc.sh` as prerequisites, so the Makefile adds `tok.h` to `sh.flt` and `sh.elf` by hand: only the shell includes it, so a change to it rebuilds only the shell.

**Why `_start` calls `main` through the GOT.** With the `Has-PIC-GOT` flag the kernel's flat loader treats the start of the data segment as the GOT: it relocates every non-zero word there up to a `0xffffffff` terminator and refuses an address outside the program. A program that uses no non-static global (like `hello`) has an empty GOT and no terminator there, so the loader "relocated" the bytes of its string `hello` and refused it (`binfmt_flat: reloc outside program 0x6c6c6568`, the bytes of `hell`). `_start` reaching `main` through `main`'s GOT entry gives every program one entry; it costs `hello.flt` 64 B (240 to 304), of which 8 B are instructions and 4 B the entry, the rest elf2flt's layout. `flatcc.sh` also replays the loader's walk on every flat build, so a binary the kernel would refuse fails the build, not the boot.

## initramfs.list

`initramfs.list` is the guest's root filesystem, in `gen_init_cpio`'s format, which `make kernel` packs into `Image` (see `kernel/README.md`, "Initramfs"): `/dev`, the `/dev/console` node, `/init` (`init.flt`), `/bin`, `/bin/sh` (`sh.flt`), and the empty `/proc` and `/tmp`. `hello.flt` is still built but not packed. A `file` line names its source by its container path, `/work/build/userland/<name>.flt`. Directories come before what is in them, because the kernel's unpacker creates no parents.

## init

`init.c` is `/init`, process 1. Forever: it vforks, the child runs `/bin/sh` (argv `{"/bin/sh", NULL}`, init's own envp), and init blocks in `waitid(P_ALL, 0, si, WEXITED)`, reaping every child that exits, until the reaped pid is the shell's (or `waitid` fails); then it starts the shell again. It never returns, because the kernel panics when pid 1 exits. Orphans are reparented to pid 1, so this one loop reaps them too.

It does not open `/dev/console` (the kernel's `console_on_rootfs` already gave it fds 0, 1 and 2), mounts no `/proc` (`CONFIG_PROC_FS` is off) and touches no signal: SIGCHLD set to SIG_IGN would make the kernel reap children itself, and `waitid` would fail with `-ECHILD`. Read first: the kernel's `init/main.c` (`kernel_init`, `run_init_process`), `kernel/exit.c` (`find_new_reaper`, `do_wait`), and `man 2 waitid`.

## sh

`sh.c` is `/bin/sh`, our shell. A shell is a loop of read, split and run. Forever:
1. it prints the prompt `# ` on fd 2 (as dash and bash print PS1, so stdout holds only command output);
2. it reads one line from fd 0, one byte at a time;
3. it splits the line with `tok` (`tok.h`, below) into commands at `;` and each command into words;
4. it runs each command. The builtins are `cd [dir]` (no argument goes to `/`), `pwd`, `echo [args]` (joined by single spaces, no `-n`) and `exit [n]`. Any other name runs as `/bin/<name>` (no PATH search) through `vfork` and `execve`, with the shell's own envp, and the shell reaps it with `waitid(P_ALL, 0, si, WEXITED)`.

The child's exit status tells the shell what happened: 127 prints `<name>: not found` (the child calls `exit(127)` when `execve` returns), any other non-zero value prints `[exit N]`, both on fd 2. A child killed by signal S also prints `[exit S]`, and a program that itself exits 127 reads as not found. The status is the only channel because under `qemu-user` vfork is a plain fork, so a child's store to the shell's memory never reaches the shell. A failed `cd` prints `<dir>: not found`, whatever the reason.

The shell does no echo and no line editing: the kernel's tty does both (`n_tty` with ICANON and ECHO) and turns Enter's CR into `\n` (ICRNL) before `read` returns the line. A line is cut at 1,023 bytes; the rest is read as the next line, after another prompt. At end of input (a pipe closing, or Ctrl-D at the start of a line on the console; Ctrl-D after typed text only flushes it) the shell drops a partial line and exits 0, and init starts a new one. Every buffer is static and sized so no typed line can overrun it: the line (`LINE`, 1,024 bytes), the word vector (`LINE/2+1` pointers) and the exec path (`LINE+5` bytes). Read first: `man 2 execve`, `man 2 waitid`, `man 2 getcwd`, `man 3 termios` and the kernel's `drivers/tty/n_tty.c`.

## tok.h

`tok.h` is the shell's tokeniser, `static char *tok(char *s, char **av)`. It splits the first command of the string `s` in place, fills `av` with one pointer per word and a 0, and returns the byte after the `;` that ended the command, or 0 at the end of the string; calling it again on that pointer yields the next command, empty ones included. Outside quotes every byte from 1 to 32 separates words and `;` ends a command. `'...'` and `"..."` both keep everything up to the matching quote as it is, and parts next to each other join into one word (`a"b c"d` is `ab cd`, `''` is an empty word). There are no backslash escapes, no `$` and no globbing.

It is a header, not a `.c` file, because every `.c` here is a program of its own. It includes nothing, so `tests/tok-check.c` builds it with the host's `cc` under ASan and UBSan. Read first: POSIX "Shell Command Language" 2.2 (quoting) and 2.9.3 (lists).

## hello

`hello.c` is the smallest program on `sys.h`. Its ELF runs under `qemu-riscv32` (user mode, from the `qemu-user` package in the tools image). In the container:

```sh
FLATCC_ELF=1 sh tools/flatcc.sh -Os -Wall -Wextra -o /tmp/hello userland/hello.c
qemu-riscv32 /tmp/hello
```

`tests/sys.test.mjs` builds and runs it with the same flags, spelled out.

## sysnr.sh

`sysnr.sh [HEADER [SYS_H]]` checks every `__NR_` number in `sys.h` against the header the pinned kernel generates for RV32 (`unistd_32.h` in the kernel build volume, after `make kernel`):

```sh
MSYS_NO_PATHCONV=1 docker run --rm -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools sh userland/sysnr.sh
```

It exits 0 when every name and number match, and names each one that does not.
