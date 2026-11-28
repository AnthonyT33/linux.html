# Linux.html

A real Linux kernel running in one HTML file, in a browser tab. No network, no install, no server: open the file from disk.

**The file is [`linux.html`](linux.html) in this folder (303,256 B, about 303 KB). Download it, open it in a browser, wait about 8 seconds, and type at the `# ` prompt.** [Try it](#try-it) walks through a few things to type. Earlier, larger builds are in [`versions/`](versions/).

**To watch the kernel boot, open [`versions/linux-v1-410297.html`](versions/linux-v1-410297.html) (410 KB) instead.** It prints the full boot log, starting `Linux version 6.18.64`, and has `dmesg`. The 303 KB file is the size record and prints nothing until the prompt.

The file holds four things: a RISC-V CPU emulator written from scratch in JavaScript, a stripped-down Linux kernel built from kernel.org source, a tiny set of our own user programs, and a terminal page with an inspector that can pause the machine and show its registers, memory and boot stages. Almost all of the byte budget goes to the kernel, so most of the work is deciding what Linux can live without.

It is also a learning project. The code is written with Claude Code and reviewed by the owner, one layer at a time: how a CPU executes instructions, how a machine boots, what a kernel needs from hardware, and what a kernel gives to programs. Each milestone ends with notes on what was explained and learned (`docs/notes/`).

## Why it is notable

- **A current Linux kernel, with its machine, in 303 KB.** `linux.html` is 303,220 bytes and boots Linux 6.18.64, a long-term release built from kernel.org source, to an interactive shell. For scale: the prebuilt kernel image this project started from (Linux 6.1.14 with its root filesystem) is 1,066,968 B after xz with the RISC-V filter, over 1 MB before any page is put around it (`docs/SIZE.md`).
- **Almost all of the file is kernel.** The compressed payload (kernel, user programs and device tree) takes 292,433 of the 303,220 bytes, 96.4%. Everything else is 10,787 bytes: the HTML, the RISC-V emulator (about 4 KB), the inspector, the terminal, the unpacker and the decompressor.
- **Its own compressor.** The payload is packed by a context-mixing coder written for this project, whose model knows the layout of RISC-V instructions, with a 2.8 KB decoder in the page. On this kernel it gives 298,415 B where xz with its RISC-V filter gives 359,902 B, 17% smaller (`docs/SIZE.md`, 2026-11-24). The model was tuned on this one kernel image, so the gain on other kernels is not yet measured (#97).
- **Nothing borrowed at run time.** The emulator was written for this machine, not compiled from an existing emulator. The page uses no browser decompression API and makes no network request; the build checks the second point (`tools/netcheck.js`).
- **Built to be checked.** The emulator passes the official RISC-V test programs, and boot tests type commands at the shell in Node and in a simulated page. The same inputs give the same file, byte for byte. Every size change is in `docs/SIZE.md` with the bytes it saved, every technique is in `docs/size-tricks.md`, and the ideas that were tried and dropped are in `docs/notes/size-candidates.md`.
- **It shows its workings.** F8 stops the machine at any instruction and shows the registers, a memory map and the bytes in memory; F9 runs one instruction at a time.

What it is not: a system to do work on. There is no network and no disk, and the userland is a shell and four tools. It is a demonstration, a teaching aid and a record of size techniques.

We have not found a smaller Linux in a single HTML file, and we have not finished looking (#96). If you know of one, please open an issue.

## Status

Milestones 1 to 7 are done and merged: the page boots our own kernel to our own shell, at 303,256 B (version 3). Milestone 8 (publish) is in progress.

| Milestone | State |
|---|---|
| 1. Reference boot (a known-good kernel booted outside our emulator) | done |
| 2. CPU: RV32IMA instructions, CSRs, traps, CLINT timer, UART, power-off | done |
| 3. Boots the reference kernel to a shell in Node, with trace and single-step | done |
| 4. Stage-1 page: the whole thing in one HTML file, terminal, inspector, zero-network check | done |
| 5. Our own kernel: built from source, our config, our device tree; boots to the "no init" panic | done |
| 6. Our own `init` and shell | done (init, shell, tools, pipes and redirection) |
| 7. Size work to fit and shrink | done: 410 KB (version 1), 373 KB (version 2), 303 KB (version 3); lever issues #62, #63, #66, #67 remain open |
| 8. Publish | in progress: `linux.html` and `versions/` in the repo, this README |

What works today:

- **The reference kernel** (a prebuilt Linux 6.1.14 image from a third-party project, fetched and checksum-verified) boots to a login prompt and a root shell in the packed page and in Node.
- **Our kernel** (Linux 6.18.64, our config, our device tree) boots in our emulator with its initramfs packed in, and runs our own `init` as `/init`. Init starts `/bin/sh`, our own shell (#54), reaps every child that exits and starts the shell again whenever it exits. The shell prints the prompt `# ` and runs `cd`, `pwd`, `echo` and `exit` itself and any other name as `/bin/<name>`. `/bin` also holds our own tools (#55): `ls`, `cat`, `mkdir` and `rm`, with no options. The shell also runs pipelines (`a | b | c`) and redirections (`< file`, `> file`, `>> file`), builtins included (#56).
- **Our kernel prints nothing** (version 2, `PRINTK=n`, #81). There is no boot log and no `dmesg` (typing it gives `dmesg: not found`): the first thing on the console is the shell's `# `, at about 6.0 million instructions. The boot timeline in the inspector shows init (its first system call) and the shell's first prompt; the kernel-text stage and `login:` stay `-`, and all four still work on `linux-ref.html`.
- The packed page is about 303 KB with our kernel (303,256 B), which fits the cap with about 745 KB to spare and 320 KiB (327,680 B) with about 24 KB. It has been booted in a phone browser by the owner; the desktop Chrome, Firefox and Safari runs are still to be recorded (the checklist is `docs/notes/m4-browser-checks.md`).

## Versions

Every version's finished page is in [`versions/`](versions/), so you can open any of them without building anything. `linux.html` in the repo root is the same file as `versions/linux-v3d-303256.html`.

| File | Bytes | What changed |
|---|---|---|
| [`versions/linux-v1-410297.html`](versions/linux-v1-410297.html) | 410,297 | version 1: the kernel prints its boot log, `dmesg` works |
| [`versions/linux-v2-372591.html`](versions/linux-v2-372591.html) | 372,591 | version 2: no kernel printing, no `dmesg` |
| [`versions/linux-v3-311549.html`](versions/linux-v3-311549.html) | 311,549 | version 3: our own context-mixing packer |
| [`versions/linux-v3b-303364.html`](versions/linux-v3b-303364.html) | 303,364 | version 3b: LiteUART console |
| [`versions/linux-v3c-303220.html`](versions/linux-v3c-303220.html) | 303,220 | version 3c: smaller flat programs |
| [`versions/linux-v3d-303256.html`](versions/linux-v3d-303256.html) | 303,256 | version 3d: the inspector timeline records init and the shell prompt on our kernel (+36 B). **This is `linux.html`.** |

The notes below say what each version is and how to rebuild it.

- **Version 1**, tag `v1-410k`: 410,042 B. The kernel prints its boot log on the console, and `/bin/dmesg` reads it back. It is frozen and gets no fixes. To rebuild it: `git checkout v1-410k`, then `make kernel` and `make` (or `make size`). Switching between the tag and the current branch recompiles most of the kernel, because `PRINTK` touches nearly every object.
- **Version 2**, tag `v2-372k`: 372,591 B, for the 384 KiB goal (#81). The kernel is built with `PRINTK=n` and `INIT_STACK_NONE=y`, and `dmesg` is gone. Nothing is printed before the first `# `, at about 6.0 million instructions, and a failed boot leaves the console blank: the inspector (F8, F9) shows where the CPU is. The payload is xz (RISC-V BCJ, then LZMA2). To rebuild it: `git checkout v2-372k`, then `make kernel` and `make`.
- **Version 3**, the current branch: about 303.2 KB (303,256 B), for the 320 KiB goal (#77). Version 2's kernel with the payload in our own context-mixing format over our own RISC-V filter (a decode of seconds instead of under one), and the serial console switched from the 8250 driver to the much smaller LiteUART driver (spec 0059; the console is `ttyLXU0`, and the emulator answers both register sets).

There is no make variable to switch between them: the tags are the only way to build versions 1 and 2.

## Try it

You need only a browser; nothing is built or installed.

1. **Get the file.** Clone this repo, or download [`linux.html`](linux.html) alone (on GitHub, open it and choose "Download raw file").
2. **Open it from disk**: double-click it, or drag it onto a browser window (a current desktop browser). Do not serve it from a web server that adds `charset=utf-8` (see below).
3. **Wait about 8 seconds.** The page says `Unpacking...` while it decompresses the kernel, then boots it. The first thing the machine prints is the prompt `# `.
4. **Click the page and type.** There is no login. The machine is only in memory, so a reload starts you over with nothing saved.

Below, lines starting with `# ` are what you type after the prompt (do not type the `# `); the other lines are what the machine prints back.

### Example 1: the shell and the file system

```
# echo hello world
hello world
# pwd
/
# ls /
tmp
proc
bin
init
dev
# ls /bin
rm
mkdir
ls
cat
sh
```

`/init` is the program the kernel started; `/bin` holds the whole set of programs, all written for this project. `ls` prints in the kernel's order, not alphabetical.

### Example 2: make, write, read and delete files

```
# echo hi > /tmp/greeting
# cat /tmp/greeting
hi
# mkdir /tmp/d
# echo a > /tmp/d/a
# echo b >> /tmp/d/a
# cat /tmp/d/a
a
b
# ls /tmp/d
a
# rm /tmp/d/a
# ls /tmp/d
# cd /tmp
# pwd
/tmp
```

`>` writes a file (replacing it), `>>` adds to the end. `/tmp` lives in memory and is empty again after a reload.

### Example 3: pipes and error messages

```
# echo one two three | cat
one two three
# ls /bin | cat
rm
mkdir
ls
cat
sh
# cat /nope
/nope: failed
[exit 1]
# nosuch
nosuch: not found
```

A pipe (`|`) feeds one program's output to the next one's input. The shell reports a program that failed (`[exit 1]`) and a name it cannot find. There is no `dmesg`: this kernel is built to print nothing.

### Example 4: pause the machine and look inside

1. Press **F8**. The machine stops, and a panel shows the CPU registers, the boot stages, a memory map and a hex view of memory.
2. Press **F9** a few times. Each press runs exactly one RISC-V instruction, and the registers change (`pc` is the address of the next instruction).
3. Press **F8** again to carry on; the prompt works as before.

On a Mac laptop hold Fn for F8 and F9. The panel and its memory window keys are described in `web/README.md`.

## How to use it

Open `linux.html` in any current desktop browser. The page shows `Unpacking...` while it decompresses the kernel with its own context-mixing decoder (no browser decompression API), then boots it and shows the console. Click the page and type. The decode takes about 8 s in Node and Chromium on a fast machine (longer on a slow one) and about 42 MB of memory.

The page is declared windows-1252 and carries the compressed kernel as raw bytes, one byte per character, so the browser must decode it as windows-1252 (`document.characterSet` shows it). From disk nothing overrides that. A web server that sends `Content-Type: text/html; charset=utf-8` (GitHub Pages does) overrides the page's own declaration, and the page then fails to boot, so serve it with no charset or with `windows-1252`, or offer it as a download.

With our kernel: type at the `# ` prompt (there is no login). With the reference kernel (`linux-ref.html`, from `make ref-html`): log in as `root` at the `buildroot login:` prompt, then use the shell. Paste works. The terminal is a plain text model (no colours, 1,000 lines of scrollback).

Keys:

| Key | Action |
|---|---|
| F8 | Pause or resume. While paused, a panel shows registers, the boot timeline, a memory map and a hex view. |
| F9 | While paused or running: execute one instruction and update the panel. |
| Other keys | Go to the guest as serial input. Browser keys (F5, F12, Ctrl+V, zoom, Meta shortcuts) keep working. On a Mac laptop, hold Fn for F8 and F9. |

The window keys for the memory view and the full list of controls are in `web/README.md`.

After a power-off or a kernel panic the page leaves the last output on screen. Our kernel prints no panic text (version 2), so a panic leaves only what was already there, and F8 shows where the CPU stopped. There is no reboot, and after a panic the guest keeps spinning, so the tab keeps a CPU core busy until it is closed.

## Building it

Everything builds inside one Docker image (the RISC-V cross-compiler, `dtc`, Node.js, QEMU and the test tools). Nothing is installed on the host, and a Windows host does not need `make`.

```
make image        # build the toolchain image once (about 30 minutes)
make ref-image    # fetch and verify the reference kernel image and device tree
make kernel       # fetch, patch, configure and build our kernel (build/kernel/Image)
make kernel-size  # where that kernel's bytes go (build/kernel/breakdown.md)
make dtb          # compile dts/machine.dts into build/dts/machine.dtb
make              # pack the page: linux.html, with a per-component size report
make size         # same, and fail if the file is above 1,048,576 bytes
make test         # run the test suite in the container (node --test)
make ref-html     # pack the reference kernel into linux-ref.html; linux.html is left alone
make help         # list every target
```

`make` packs the kernel and device tree named by the `KERNEL` and `DTB` variables. They default to our own kernel and tree (`build/kernel/Image`, `build/dts/machine.dtb`); `make` compiles the tree but never builds the kernel, so run `make kernel` first. To pack the reference kernel (the one with a login) into its own page, run `make ref-html`: it fetches the reference inputs itself and writes `linux-ref.html`, which is over the cap. To pack other inputs into `linux.html`, pass `KERNEL=` and `DTB=` paths under the repo to `make`.

The size report ends with a table: one row per component (kernel, user programs, DTB, emulator, inspector, page and unpacker, total) with its raw, compressed-alone and in-file bytes, its budget from `docs/design.md` and the margin. The budgets are informative; only the 1,048,576-byte cap fails `make size`. How the one compressed stream is split between its parts is described in `tools/README.md`.

On a Windows host with Git Bash, run a target inside the container instead, for example:

```
MSYS_NO_PATHCONV=1 docker run --rm -e LHTML_IN_CONTAINER=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools make kernel
```

The kernel builds in the Docker volume `lhtml-kernel`, because a Windows bind mount is case-insensitive and the kernel source has file names that differ only in case. `make kernel-size` reads the built tree there and writes a breakdown of the kernel by subsystem, object, symbol and printk string. See `kernel/README.md`.

## Where things are

| Path | What is there |
|---|---|
| `emulator/` | The RISC-V emulator: CPU (`cpu.js`, `rv32i.js`), memory and devices (`memory.js`, `uart.js`, CLINT, power-off syscon), the assembled machine (`machine.js`), the Node runner (`node-runner.js`), a disassembler. Plain JavaScript, readable, commented with why. |
| `web/` | The page: HTML template, terminal model, run loop and keyboard map, the context-mixing decoder and the unpacker. |
| `kernel/` | How our kernel is built: pinned version, fetch script, config fragment (one why-comment per option), build script. Kernel source is never committed. |
| `dts/` | Our hand-written device tree (`machine.dts`), what the kernel reads to find memory, CPU, timer and serial port. |
| `userland/` | Our own `init` and shell (no libc), built as flat binaries.  |
| `tools/` | Build tooling that ships: the page packer (`pack.js`), the zero-network check, flat-binary compiler wrapper, and the reference-image scripts. |
| `tests/` | The test suite: RISC-V instruction tests, emulator and page tests, build-script tests. See `tests/README.md`. |
| `docs/design.md` | The design document: goals, decisions, size budget, milestones, risks. The source of truth. |
| `docs/notes/` | One notes file per milestone: what was explained, found and learned. |
| `docs/SIZE.md` | Size log: the kernel baseline and every size-saving change. |
| `docs/size-tricks.md` | Every size-reducing technique used, for anyone who wants to reuse them. |
| `docs/specs/` | One spec per piece of work, with acceptance criteria. |

## Limitations

By design:

- **No MMU.** This is a no-MMU kernel (`uClinux` style) with no memory protection: a wild pointer in any program can corrupt the kernel or other programs. There is no `fork`, only `vfork`, and programs are flat binaries built with our own wrapper, not desktop Linux programs.
- **One CPU, 64 MiB of RAM, no network, no graphics, no persistent disk.** The root filesystem is an in-memory initramfs; nothing you do survives a reload.
- **Our own small userland** (own `init`, shell and a few tools), not BusyBox or a full distribution.
- **Speed.** It is a JavaScript interpreter. The reference kernel boots to the login prompt in about 60 million instructions; a real boot in the browser takes a noticeable moment, and our kernel reaches its `# ` prompt in about 6 million (6,029,312 measured in the boot test; the count moves between kernel builds).

Today:

- The kernel is now within its size plan: our Image is 1,004,824 B raw, 290 KB with our RISC-V filter and context-mixing model (it was 360 KB with xz). The packed page is about 303 KB (303,256 B), 745 KB under the 1 MiB cap and 24 KB under 320 KiB (`make size CAP=327680`). The payload is raw bytes in a windows-1252 page; see the charset note below for hosting.
- The compressed instruction extension (C) is not implemented, so our kernel is built without it.
- Our kernel's serial port is polled (no interrupt), and `poweroff` does not work on our kernel until we add the power-off driver or write it from `init`.
- Browser coverage: tested in Node and a simulated page; real-browser runs from disk (Chrome, Firefox, Safari) are still to be done.

## Licence and sources

Our code is MIT-licensed (see `LICENSE`). The Linux kernel is GPL-2.0; the exact version (6.18.64), its checksum, our config and any patches are in `kernel/`, which is the source offer for the build. The reference image used in the early milestones is a third-party prebuilt kernel pinned by checksum in `tools/ref/`.
