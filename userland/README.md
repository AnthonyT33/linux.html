# userland/

Our own programs for the guest, with no C library. Milestone 6 builds them up: the system-call layer first (#50), then flat-binary build rules (#51, `make userland` below), then `init` and the shell.

## sys.h

`sys.h` is the whole system-call layer, header only. A system call on RISC-V Linux puts the call number in `a7` and the arguments in `a0` to `a5`, then runs `ecall`, which traps into the kernel; the result comes back in `a0`, with a negative errno for a failure (there is no `errno` variable). It holds:
- one `static inline` wrapper per call our `init` and shell need (`read`, `write`, `openat`, `close`, `execve`, `vfork`, `waitid`, `exit`, `pipe2`, `dup3`, `mount`, `getdents64`, `mkdirat`, `unlinkat`, `chdir`, `syslog`), so an unused one costs nothing;
- the string helpers `slen`, `scmp` and `put`;
- `_start`, which hands `argc`, `argv` and `envp` to `main` and passes `main`'s result to `exit`.

RV32 has no `wait4` and no `vfork`: `waitid` and `clone(CLONE_VM|CLONE_VFORK|SIGCHLD)` stand in for them. A program is one `.c` file that includes `sys.h` (two would each define `_start`). Read first: `man 2 syscall` and the kernel's `tools/include/nolibc/arch-riscv.h`.

## Building: make userland

`make userland` (from the repo root; `make -C userland` inside the container) builds every `userland/*.c` into `build/userland/`:
- `<name>.flt`, the bFLT flat binary for the guest, with `<name>.flt.gdb` (its debug ELF, from elf2flt) next to it;
- `<name>.elf`, a static ELF of the same code for `qemu-riscv32` tests.

To add a program, drop `name.c` here; it must include `sys.h`. To put it in the guest, also add a `file` line for it to `initramfs.list` (below). Every run, rebuilt or not, ends with one line per program, `name.flt: <bytes>`, the size of the flat binary. Both outputs come from `tools/flatcc.sh` with one flag list (`-march=rv32ima`, since our emulator has no C extension until Milestone 7) and `CFLAGS = -Os -Wall -Wextra`; `-Os` is required, as `vfork` relies on it. A program that does not compile fails the build.

**Why `_start` calls `main` through the GOT.** With the `Has-PIC-GOT` flag the kernel's flat loader treats the start of the data segment as the GOT: it relocates every non-zero word there up to a `0xffffffff` terminator and refuses an address outside the program. A program that uses no non-static global (like `hello`) has an empty GOT and no terminator there, so the loader "relocated" the bytes of its string `hello` and refused it (`binfmt_flat: reloc outside program 0x6c6c6568`, the bytes of `hell`). `_start` reaching `main` through `main`'s GOT entry gives every program one entry; it costs `hello.flt` 64 B (240 to 304), of which 8 B are instructions and 4 B the entry, the rest elf2flt's layout. `flatcc.sh` also replays the loader's walk on every flat build, so a binary the kernel would refuse fails the build, not the boot.

## initramfs.list

`initramfs.list` is the guest's root filesystem, in `gen_init_cpio`'s format, which `make kernel` packs into `Image` (see `kernel/README.md`, "Initramfs"): `/dev`, the `/dev/console` node, `/init` (`hello.flt` for now), and the empty `/bin`, `/proc` and `/tmp`. A `file` line names its source by its container path, `/work/build/userland/<name>.flt`. Directories come before what is in them, because the kernel's unpacker creates no parents.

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
