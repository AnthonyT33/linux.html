# userland/

Our own programs for the guest, with no C library. Milestone 6 builds them up: the system-call layer first (#50), then flat-binary build rules (#51), then `init` and the shell.

## sys.h

`sys.h` is the whole system-call layer, header only. A system call on RISC-V Linux puts the call number in `a7` and the arguments in `a0` to `a5`, then runs `ecall`, which traps into the kernel; the result comes back in `a0`, with a negative errno for a failure (there is no `errno` variable). It holds:
- one `static inline` wrapper per call our `init` and shell need (`read`, `write`, `openat`, `close`, `execve`, `vfork`, `waitid`, `exit`, `pipe2`, `dup3`, `mount`, `getdents64`, `mkdirat`, `unlinkat`, `chdir`, `syslog`), so an unused one costs nothing;
- the string helpers `slen`, `scmp` and `put`;
- `_start`, which hands `argc`, `argv` and `envp` to `main` and passes `main`'s result to `exit`.

RV32 has no `wait4` and no `vfork`: `waitid` and `clone(CLONE_VM|CLONE_VFORK|SIGCHLD)` stand in for them. A program is one `.c` file that includes `sys.h` (two would each define `_start`). Read first: `man 2 syscall` and the kernel's `tools/include/nolibc/arch-riscv.h`.

## hello

`hello.c` is the smallest program on `sys.h`. Here it is a plain static ELF that runs under `qemu-riscv32` (user mode, from the `qemu-user` package in the tools image); flat build rules for the guest arrive in #51. In the container:

```sh
riscv32-buildroot-linux-uclibc-gcc -Os -Wall -Wextra -ffreestanding -fPIC -mno-relax -nostdlib -static \
  -march=rv32ima -mabi=ilp32 -Iuserland -o /tmp/hello userland/hello.c
qemu-riscv32 /tmp/hello
```

These are `tools/flatcc.sh`'s compile flags without the elf2flt parts, plus `-march=rv32ima` because our emulator has no C extension yet. `tests/sys.test.mjs` builds and runs the same way.

## sysnr.sh

`sysnr.sh [HEADER [SYS_H]]` checks every `__NR_` number in `sys.h` against the header the pinned kernel generates for RV32 (`unistd_32.h` in the kernel build volume, after `make kernel`):

```sh
MSYS_NO_PATHCONV=1 docker run --rm -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools sh userland/sysnr.sh
```

It exits 0 when every name and number match, and names each one that does not.
