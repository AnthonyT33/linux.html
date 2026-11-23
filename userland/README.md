# userland/

Our own programs for the guest, with no C library. Milestone 6 builds them up: the system-call layer first (#50), then flat-binary build rules (#51, `make userland` below), then `init`, the shell and the tools (#55).

## sys.h

`sys.h` is the whole system-call layer, header only. A system call on RISC-V Linux puts the call number in `a7` and the arguments in `a0` to `a5`, then runs `ecall`, which traps into the kernel; the result comes back in `a0`, with a negative errno for a failure (there is no `errno` variable). It holds:
- one `static inline` wrapper per call our `init`, shell and tools need (`read`, `write`, `openat`, `close`, `execve`, `vfork`, `waitid`, `exit`, `kill`, `pipe2`, `dup3`, `mount`, `getdents64`, `mkdirat`, `unlinkat`, `chdir`, `getcwd`, `syslog`), with `waitid`'s `P_ALL` and `WEXITED`, so an unused one costs nothing;
- the open and pipe flags `O_WRONLY`, `O_CREAT`, `O_TRUNC`, `O_APPEND` and `O_CLOEXEC`, from the kernel's `include/uapi/asm-generic/fcntl.h` (RISC-V has no override; `O_RDONLY` is 0 and has no name);
- the string helpers `slen`, `scmp` and `put`, and `fail`, the tools' error report (below);
- `_start`, which hands `argc`, `argv` and `envp` to `main` and passes `main`'s result to `exit`.

RV32 has no `wait4` and no `vfork`: `waitid` and `clone(CLONE_VM|CLONE_VFORK|SIGCHLD)` stand in for them. A program is one `.c` file that includes `sys.h` (two would each define `_start`). Read first: `man 2 syscall` and the kernel's `tools/include/nolibc/arch-riscv.h`.

## Building: make userland

`make userland` (from the repo root; `make -C userland` inside the container) builds every `userland/*.c` into `build/userland/`:
- `<name>.flt`, the bFLT flat binary for the guest, with `<name>.flt.gdb` (its debug ELF, from elf2flt) next to it;
- `<name>.elf`, a static ELF of the same code for `qemu-riscv32` tests.

To add a program, drop `name.c` here; it must include `sys.h`. To put it in the guest, also add a `file` line for it to `initramfs.list` (below). Every run, rebuilt or not, ends with one line per program, `name.flt: <bytes>`, the size of the flat binary. Both outputs come from `tools/flatcc.sh` with one flag list (`-march=rv32ima`, since our emulator has no C extension until Milestone 7) and `CFLAGS = -Os -Wall -Wextra`; `-Os` is required, as `vfork` relies on it. A program that does not compile fails the build. The pattern rules list only `<name>.c`, `sys.h` and `tools/flatcc.sh` as prerequisites, so the Makefile adds `tok.h` to `sh.flt` and `sh.elf` by hand: only the shell includes it, so a change to it rebuilds only the shell.

**Why `_start` calls `main` through the GOT.** With the `Has-PIC-GOT` flag the kernel's flat loader treats the start of the data segment as the GOT: it relocates every non-zero word there up to a `0xffffffff` terminator and refuses an address outside the program. A program that uses no non-static global (like `hello`) has an empty GOT and no terminator there, so the loader "relocated" the bytes of its string `hello` and refused it (`binfmt_flat: reloc outside program 0x6c6c6568`, the bytes of `hell`). `_start` reaching `main` through `main`'s GOT entry gives every program one entry; it costs `hello.flt` 64 B (240 to 304), of which 8 B are instructions and 4 B the entry, the rest elf2flt's layout. `flatcc.sh` also replays the loader's walk on every flat build, so a binary the kernel would refuse fails the build, not the boot.

## initramfs.list

`initramfs.list` is the guest's root filesystem, in `gen_init_cpio`'s format, which `make kernel` packs into `Image` (see `kernel/README.md`, "Initramfs"): `/dev`, the `/dev/console` node, `/init` (`init.flt`), `/bin`, `/bin/sh` (`sh.flt`), the tools `/bin/cat`, `/bin/dmesg`, `/bin/ls`, `/bin/mkdir` and `/bin/rm` (alphabetical, after the shell), and the empty `/proc` and `/tmp`. `hello.flt` is still built but not packed. A `file` line names its source by its container path, `/work/build/userland/<name>.flt`. Directories come before what is in them, because the kernel's unpacker creates no parents.

## init

`init.c` is `/init`, process 1. Forever: it vforks, the child runs `/bin/sh` (argv `{"/bin/sh", NULL}`, init's own envp), and init blocks in `waitid(P_ALL, 0, si, WEXITED)`, reaping every child that exits, until the reaped pid is the shell's (or `waitid` fails); then it starts the shell again. It never returns, because the kernel panics when pid 1 exits. Orphans are reparented to pid 1, so this one loop reaps them too.

It does not open `/dev/console` (the kernel's `console_on_rootfs` already gave it fds 0, 1 and 2), mounts no `/proc` (`CONFIG_PROC_FS` is off) and touches no signal: SIGCHLD set to SIG_IGN would make the kernel reap children itself, and `waitid` would fail with `-ECHILD`. Read first: the kernel's `init/main.c` (`kernel_init`, `run_init_process`), `kernel/exit.c` (`find_new_reaper`, `do_wait`), and `man 2 waitid`.

## sh

`sh.c` is `/bin/sh`, our shell. A shell is a loop of read, split and run. Forever:
1. it prints the prompt `# ` on fd 2 (as dash and bash print PS1, so stdout holds only command output);
2. it reads one line from fd 0, one byte at a time;
3. it splits the line with `tok` (`tok.h`, below) into stages at `;` and `|`, and each stage into words and redirections;
4. it runs each stage. The builtins are `cd [dir]` (no argument goes to `/`), `pwd`, `echo [args]` (joined by single spaces, no `-n`) and `exit [n]`. Any other name runs as `/bin/<name>` (no PATH search) through `vfork` and `execve`, with the shell's own envp, and the shell reaps it with `waitid(P_ALL, 0, si, WEXITED)`.

**Pipes and redirection.** `a | b | c` runs the stages at the same time, each one's fd 1 the next one's fd 0. `< file` opens the file for reading as fd 0, `> file` as fd 1, created with mode 0666 less the umask and truncated, and `>> file` the same but appended. Redirections apply left to right and need no blanks (`echo z>f;cat<f`). There are no fd numbers (`2>f` is the word `2` and `> f`), no `<<`, `&`, `>|` or `<>`, and no syntax errors: an empty stage runs nothing, and a redirection with no command still opens its file (`> f` creates `f`). A redirection that fails to open prints `<target>: not found` (whatever the reason, as for `cd`) and skips its stage's command; earlier redirections stay done and the other stages still run. A missing target is the empty name, which fails.

All the fd work happens in the shell itself, before `vfork`: it moves the pipe ends and the opened files onto its own fds 0 and 1 with `dup3`, closes the originals, and only then forks, so the child stays `execve`, else `exit(127)`. That is also why a builtin needs no special case: `echo x > f` and `echo hi | cat` just run `echo` in the shell with fd 1 already moved. So `cd` and `exit` inside a pipeline act on the shell itself, as POSIX allows. At start-up the shell keeps its own fds 0 and 1 as copies on fds 10 and 11. Before each stage it puts fd 1 back from 11, which drops its copy of the previous pipe's write end, so the reader sees end of file once the writer is done. After a pipeline's last stage it puts fd 0 back from 10, which drops its copy of the read end, so a writer whose reader has exited gets EPIPE, and then reaps. The saved fds and the pipe (`pipe2` flags both ends) are close-on-exec (`O_CLOEXEC`). The read end and the saved fds stay open in the shell while a child is forked; the write end is moved onto fd 1 and closed first. A child inherits only 0, 1 and 2. Every stage starts before any wait, because a writer blocks when the pipe (64 KiB) is full until its reader runs; the shell then calls `waitid(P_ALL, ...)` until it fails, which reaps every child it has (it has no background jobs). Read first: `man 2 pipe2`, `man 2 dup3`, `man 7 pipe`, POSIX "Shell Command Language" 2.7 and 2.9.2, and the kernel's `fs/pipe.c`.

The last stage's exit status tells the shell what happened, if that stage ran a command: 127 prints `<name>: not found` (the child calls `exit(127)` when `execve` returns), any other non-zero value prints `[exit N]`, both on fd 2. Earlier stages are not reported (`nosuch | cat` prints nothing), as POSIX's `$?` is the last stage's. A child killed by signal S also prints `[exit S]`, and a program that itself exits 127 reads as not found. The status is the only channel because under `qemu-user` vfork is a plain fork, so a child's store to the shell's memory never reaches the shell. A failed `cd` prints `<dir>: not found`, whatever the reason.

The shell does no echo and no line editing: the kernel's tty does both (`n_tty` with ICANON and ECHO) and turns Enter's CR into `\n` (ICRNL) before `read` returns the line. A line is cut at 1,023 bytes; the rest is read as the next line, after another prompt. At end of input (a pipe closing, or Ctrl-D at the start of a line on the console; Ctrl-D after typed text only flushes it) the shell drops a partial line and exits 0, and init starts a new one. Every buffer is static and sized so no typed line can overrun it: the line (`LINE`, 1,024 bytes), the word vector (`LINE/2+1` pointers), the redirection vector (`2*LINE-1` pointers) and the exec path (`LINE+5` bytes). Read first: `man 2 execve`, `man 2 waitid`, `man 2 getcwd`, `man 3 termios` and the kernel's `drivers/tty/n_tty.c`.

## Tools

`cat.c`, `dmesg.c`, `ls.c`, `mkdir.c` and `rm.c` are `/bin/cat`, `/bin/dmesg`, `/bin/ls`, `/bin/mkdir` and `/bin/rm`, one small program each on `sys.h`. They take no options.
- `cat [file...]` copies each file to fd 1 in order, or fd 0 when there is no operand. File bytes go through counted writes (`write(1, buf, n)` with a 4 KiB buffer), never a NUL scan, so binary files copy whole. There is no `-` operand. A directory fails, because its `read` gives `-EISDIR`; bytes already written before a read error stay written, and write errors are ignored.
- `ls [dir...]` prints one name per line for each directory in turn, in the kernel's order (unsorted), with no `dir:` headers. Names that start with `.` are skipped (`.`, `..` and dotfiles, as `ls` without `-a`). No operand lists `.`. A file operand fails, because `getdents64` gives `-ENOTDIR`. `getdents64` fills a buffer with packed records, as many whole ones as fit: the record's length is a u16 at byte 16 and the NUL-terminated name starts at byte 19, so ls walks the records by that length and calls again until it returns 0.
- `mkdir dir...` makes each directory with mode 0777, and the kernel takes the umask off (no `-p`). `rm file...` unlinks files only: `unlinkat` with flags 0 fails on a directory with `-EISDIR` and leaves it (no `-r`). With no operand, both do nothing and exit 0, with no usage text.
- `dmesg` reads the kernel's whole log ring with `syslog(3, buf, 1 << 17)`, action 3 being `SYSLOG_ACTION_READ_ALL`, and writes exactly the count it returned. It is raw, as `dmesg -r` prints it: every line starts with its `<N>` priority prefix. READ_ALL neither consumes the log (READ, 2, would) nor clears it (READ_CLEAR, 4), so dmesg can run again. The buffer is 128 KiB, the ring's size at `CONFIG_LOG_BUF_SHIFT=17`. Our kernel config now sets 12, a 4 KiB ring (#61), so the buffer is far larger than anything the ring can return: harmless, it costs only bss, and shrinking it is a separate decision (the tool tests pin at least 128 KiB). Should the text ever be longer than the buffer, the kernel returns the newest records that fit. Operands are ignored.

Errors: a failed operand prints `<operand>: failed` on fd 2 (`dmesg: failed` for dmesg), with no errno text, and the tool goes on with the next operand. The status is 1 if any operand failed, else 0. The text comes from one helper, `fail` in `sys.h`, which every tool uses.

The buffers are static, so they cost bss (RAM while the program runs), not file bytes: 4 KiB for cat and ls (ls's is 8-aligned for the records' u64 fields), and 128 KiB for dmesg. No tool calls `close`: exit closes every fd, and the shell passes at most 511 operands, well under the 1,024-fd limit. No operand is ever copied into a buffer: each goes to the kernel as a path pointer, so a long one gets `-ENAMETOOLONG` from the kernel. Read first: `man 2 getdents64`, `man 2 unlinkat`, `man 2 mkdirat`, `man 2 syslog`, and in the kernel `fs/readdir.c` (`filldir64`), `fs/libfs.c` (`dcache_readdir`) and `kernel/printk/printk.c` (`syslog_print_all`).

## tok.h

`tok.h` is the shell's tokeniser, `static int tok(char **s, char **av, char **rv)`. It splits the stage that starts at `*s` in place, fills `av` with one pointer per word and a 0, and fills `rv` with the stage's redirections in source order, as pairs of an operator (`"<"`, `">"` or `">>"`) and its target, then a 0. It returns `'|'` or `';'` for the separator that ended the stage, with `*s` just past it, or 0 at the end of the string; calling it again yields the next stage, empty ones included.

Outside quotes every byte from 1 to 32 separates words, `;` and `|` end a stage, and `<`, `>` and `>>` (two adjacent `>`) are redirections whose target is the next word. All of these also end the word before them, so none needs blanks around it. A target missing before the stage's end is `""`, never a null pointer; operators in a row with no word between them have unspecified targets. `'...'` and `"..."` both keep everything up to the matching quote as it is, operators included, and parts next to each other join into one word (`a"b c"d` is `ab cd`, `''` is an empty word). There are no backslash escapes, no `$` and no globbing. The bounds: a string of fewer than `LINE` bytes has at most `LINE/2` words and 1,023 redirections, so `av` needs `LINE/2+1` slots and `rv` `2*LINE-1`.

It is a header, not a `.c` file, because every `.c` here is a program of its own. It includes nothing, so `tests/tok-check.c` builds it with the host's `cc` under ASan and UBSan. Read first: POSIX "Shell Command Language" 2.2 (quoting), 2.7 (redirection), 2.9.2 (pipelines) and 2.9.3 (lists).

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
