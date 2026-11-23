# Linux in One HTML File (under 1 MB): Design Document

Nov 20, 2026 · @Anthony

## Summary

The project is one HTML file, under 1 MiB (1,048,576 bytes), that boots a real Linux kernel to an interactive shell in a browser tab with no network and no install.

The file contains four things: a RISC-V CPU emulator written from scratch in JavaScript, a stripped-down Linux kernel, a tiny set of user programs, and a terminal page. The emulator is the small part. Almost the whole byte budget goes to the kernel, so most of the sizecoding work is deciding what Linux can live without. An inspector mode lets you pause the machine and watch it work.

The second purpose is learning. Claude Code writes the code, and Anthony learns by reviewing it and asking questions at each step. Anthony has not worked at the OS level before, so the milestones are ordered to teach one layer at a time: how a CPU executes instructions, how a machine boots, what a kernel needs from hardware, and what a kernel gives to programs.

## Goals and non-goals

The project is done when all of these are true:

- **One file.** `linux.html` is at most 1,048,576 bytes on disk and makes zero network requests. It works opened from disk with the network off.
- **Real Linux.** The kernel is built from kernel.org source with a custom config. Any patches live in the repo and are listed in the README.
- **Interactive.** It boots to a shell prompt where you can type commands and run a small set of familiar tools.
- **Inspectable.** An inspector lets you pause the machine, step one instruction at a time, and view registers, memory and boot stages.
- **Honest rules.** The file may use only what a browser already ships: JavaScript and the built-in decompression API. Nothing is fetched, and no size is hidden in a server's transfer compression.
- **Reproducible.** One command rebuilds the file from source and prints a per-component size report.
- **Readable.** The emulator source is commented and understandable; the minified version is build output only.

Two targets sit beyond the cap. 512 KiB is expected once stage-2 packing is in. 256 KiB is a research stretch with its own section below.

Out of scope: networking, graphics, a persistent disk, multiple CPU cores, memory protection between programs, running programs built for desktop Linux, and matching the speed of larger emulators.

## What the finished system can do

It is a real but very small Linux machine: a kernel, a shell and a handful of tools, all held in RAM.

- Run shell commands, start processes and connect them with pipes.
- Read and write files in a RAM filesystem, and (in version 1, tag `v1-410k`) read the kernel's boot log. `/proc` is included if the budget allows.
- Run small C programs that you write and bake into the image.
- Show its own workings: pause at any instruction and see the CPU's registers, the memory and the current boot stage.

It cannot reach a network, keep files after the tab closes, or run software built for desktop Linux.

Practical uses are modest, and this is closer to a showpiece than a product. The realistic ones are a zero-install, offline lab for teaching Linux basics and how a computer boots; a live terminal embedded in documentation; and reuse of the emulator to test other small RISC-V programs. For Anthony the main return is working knowledge of boot chains, system calls and minimal kernels, which carries over to attack-surface and hardening work.

## Prior art

Booting Linux in a browser has been done several times. I found no project that combines a single file, a hard cap under 1 MiB and a purpose-built emulator, so that combination is what this project can claim.

| Project | What it is | What we take from it |
| --- | --- | --- |
| [mini-rv32ima](https://github.com/cnlohr/mini-rv32ima/) by Charles Lohr | A RISC-V emulator in one C header of about 400 lines that boots Linux without an MMU. Its prebuilt Linux image is about 1 MB. | The machine design: RV32IMA, no MMU, one serial port, one timer. It is our reference and answer key. |
| [r2](https://github.com/bokuweb/r2) by bokuweb ([write-up, in Japanese](https://bokuweb.github.io/undefined/articles/20230523.html)) | The same machine in about 1,000 lines of Rust, compiled to WebAssembly and run in a browser. | Proof the design works in a tab, and its lesson that keyboard input can be starved by the emulator loop. |
| [789 KB Linux without MMU on RISC-V](https://popovicu.com/posts/789-kb-linux-without-mmu-riscv/) by Uros Popovic | A kernel 6.5.5 build from `tinyconfig` for 64-bit RISC-V without an MMU: 789 KB raw, 472 KB gzipped, with a hand-written `init`. | The kernel-shrinking recipe and the one-program userland. |
| [LEAHHF](https://github.com/superwibr/LEAHHF) | Linux in a single HTML file, built on the v86 x86 emulator. | Its custom text encoding for packing binary data into HTML. |
| [LinuxPDF](https://github.com/ading2210/linuxpdf) ([coverage](https://www.theregister.com/2025/02/16/dev_linux_pdf/)) | The TinyEMU emulator compiled to JavaScript inside a PDF. Boot takes up to a minute. | A reminder that boot time needs a budget as well as bytes. |

Two facts set the difficulty. The reference image is already about 1 MB before any HTML encoding, so reusing it unchanged will not fit. And the 789 KB kernel has no serial console driver (its `init` writes to the hardware directly), so a kernel with a working terminal will be larger.

## Architecture

&#91;embedded content: architecture · 4 build outputs, 1 file, 1 emulated machine\]

At build time, four outputs are produced separately and the packer joins them into `linux.html`. At run time the page unpacks them into one byte array that serves as the guest machine's RAM, and the emulator starts executing at the kernel's first instruction.

Control passes through five steps at boot:

1. The page decodes and decompresses the payload into guest RAM, with the kernel at the start and the device tree near the end.
2. The emulator sets two CPU registers, the CPU number and the device tree's address, then jumps to the start of RAM.
3. The kernel reads the device tree to find its memory, serial port and timer, then unpacks the initramfs built into it.
4. The kernel starts `init` as process 1, and `init` starts the shell.
5. Each keystroke travels from the page to the serial port to the kernel to the shell, and output travels back the same way.

## Key design decisions

Each choice trades emulator bytes, kernel bytes and learning value. The kernel dominates the file, so most choices favour whatever shrinks it.

| Decision | Choice | Why |
| --- | --- | --- |
| CPU | 32-bit RISC-V (RV32IMA plus control registers), one core | Open specification, about 65 instructions, and 32-bit maths maps directly onto JavaScript integers |
| Memory management | No MMU; the kernel runs in machine mode with no firmware underneath | The emulator needs no page-table logic, and the kernel drops its virtual-memory code |
| Emulator language | Purpose-built JavaScript over typed arrays | Easiest to read and review, no compile step, and it minifies to a few KB |
| Run loop | Run a batch of instructions, then yield to the browser; sleep when the guest is idle | Keystrokes must get through; r2 hit exactly this blocking problem |
| Devices | One 8250-style serial port, one timer (CLINT), one power-off register | The least hardware Linux needs to show a console, and it matches the reference machine |
| Kernel | Mainline, pinned to one long-term release, built up from `tinyconfig` | Start from nothing and add only what booting requires |
| User programs | Our own `init` and small shell in C with no C library, in the flat (bFLT) binary format | A few KB where BusyBox plus a C library would cost far more; teaches system calls directly |
| Packing | One compression pass over everything, then text-encode into the HTML | The kernel and initramfs stay uncompressed inside, so nothing is compressed twice |

Running without an MMU has three visible consequences. There is no `fork()`, so programs use `vfork()` followed by `exec`. There is no memory protection between programs. And programs must be flat binaries; ordinary ELF executables do not load.

Packing happens in two stages. Stage 1 uses gzip, base64 and the browser's built-in `DecompressionStream`, which costs no decoder bytes but inflates the payload by one third. Stage 2 is part of the main plan: XZ compression with the RISC-V branch filter, and a byte-per-character text encoding, with a small decoder of our own in the page.

One optimisation is planned from the start: the RISC-V compressed-instruction extension (C). The reference emulator leaves it out. Supporting it adds emulator code but lets the compiler use 16-bit forms of common instructions, which typically shrinks compiled code by around a quarter. We measure the file both ways before committing.

## Inspector mode

Inspector mode makes the machine visible: you can stop it at any instruction and see what the CPU and kernel are doing. It is what turns the file from a demonstration into a teaching tool.

The first version shows five things:

- **Run controls.** Pause, resume, step one instruction, and run until the next trap or interrupt.
- **CPU state.** Program counter, the 32 registers, privilege mode, the main control registers, and instructions per second.
- **Current instruction.** The raw 32-bit word and its decoded, readable form.
- **Memory.** A hex view at any address, and a map of guest RAM showing where the kernel, device tree and initramfs sit.
- **Boot timeline.** Markers as boot passes each stage: first instruction, console up, `init` started, shell prompt.

Three rules keep it from hurting the rest of the project:

1. **No cost when closed.** The run loop checks one flag between batches. Stepping is a batch of one instruction, so the hot loop is untouched.
2. **A fixed byte budget.** 16 KiB in the file, taken from the reserve. `make INSPECTOR=0` builds the file without it, and the README reports both sizes.
3. **No wasted work.** The trace and single-step hooks are built in Milestone 3 as debugging aids for the emulator. The inspector panel is a user interface over those same hooks.

Kernel function names are left out of the first version, because a symbol table would cost far more than the inspector itself. A later option is to let the user load a symbol file from their own disk, which adds nothing to the file.

## Size budget

The kernel gets about three quarters of the file. These are targets, not measurements; Milestone 7 replaces them with real numbers.

| Component | Target in the file (KiB) | Basis |
| --- | --- | --- |
| Kernel | 760 | About 570 KiB gzipped, then base64. Reference point: 472 KB gzipped for a kernel with no console. |
| Reserve | 164 | Unallocated until measurements exist |
| User programs | 60 | `init`, shell and a few tools |
| Inspector | 16 | Run controls, register and memory views, instruction decoder, boot timeline |
| Emulator | 12 | Minified JavaScript, stored as plain text |
| Terminal page and unpacker | 10 | HTML, styling, keyboard handling, decode and decompress |
| Device tree | 2 | Compiled binary |
| **Total** | **1,024** |  |

Size is measured by the build, never by hand. `make size` prints raw, compressed and in-file bytes for each component, and the build fails if `linux.html` exceeds the cap. Every size-reducing change gets one line in `SIZE.md`: date, change, bytes saved.

The 512 KiB target is out of reach with base64 alone. It needs stage-2 packing and probably compressed instructions. The 256 KiB target needs everything in the next section.

## The 256 KiB stretch

256 KiB is a research goal: no single technique gets there, and stacking all of them might. The plan keeps a current kernel and applies older size tricks to it, and each lever is measured alone before it is kept.

| Lever | Where it comes from | Expected effect | Cost |
| --- | --- | --- | --- |
| XZ in place of gzip | Standard kernel practice | Kernel about 30% smaller than with gzip ([source](https://lore.kernel.org/lkml/20240320183846.19475-12-lasse.collin@tukaani.org/)) | A decoder of a few KB in the page |
| RISC-V branch filter before XZ | Added to XZ in 2024 | A further 7 to 8% ([source](https://lore.kernel.org/lkml/20240320183846.19475-12-lasse.collin@tukaani.org/)) | A small un-filter step in the page |
| Byte-per-character text encoding | Single-file HTML packers | Removes most of base64's 33% overhead | Encoding edge cases to test per browser |
| Context-mixing compression with a RISC-V instruction model | Demoscene packers such as [Roadroller](https://deno.land/x/roadroller) | Unmeasured on kernels. Roadroller reports up to 15% over the best DEFLATE on JavaScript. | Slow unpacking, and a model to design |
| Console through an emulator call | Paravirtual drivers | Unmeasured. Removes the serial driver stack. | Departs from the reference machine |
| Minimal terminal layer | A 2017 kernel-shrinking experiment that was never merged | Unmeasured | A kernel patch to carry |
| Link-time dead-code removal | The same 2017 kernel-shrinking work | Unmeasured on RISC-V | Longer builds and possible toolchain trouble |
| No boot messages | A long-standing kernel option (`PRINTK=n`) | Measured: about 34 KB less in the file (#81). Removes every message string and the log ring. | Loses the visible boot log, `dmesg` and any panic text |

The arithmetic shows the gap. The console-less reference kernel is 472 KB under gzip, so about 330 KB under XZ and about 305 KB with the branch filter. A 256 KiB file leaves roughly 235 KB for the compressed kernel. The remaining levers must therefore find about another quarter, and also pay for adding a console.

An older kernel is the fallback, and it is less of a shortcut than it sounds. The no-MMU Linux of the late 1990s advertised a kernel [under 512 KB](https://mail.coreboot.org/pipermail/coreboot/2002-November/000995.html), which is close to what a minimal build reaches today, and it would need a different CPU emulator and a period toolchain. The first Linux releases of 1991 and 1992 were much smaller still, but they need a 386-style emulator with an MMU, which is a harder emulator than ours.

The first experiment costs an afternoon and no new code: compress the reference kernel offline with XZ plus the filter and with a general context-mixing compressor. That gives the ceiling for the compression levers before any of them is built.

## Milestones

Eight milestones, each ending in something that runs and each teaching one layer of the machine. Milestone 4 is a complete, shareable result on its own.

1. **Reference boot.** Build nothing new. Set up the toolchain container, then boot the prebuilt reference image in the C emulator and a kernel in QEMU. Also run XZ and a context-mixing compressor over the reference kernel to learn how small it can go.
   - Done when: you reach a shell prompt in both.
   - You learn: what a kernel image, a device tree and an initramfs are, and how to read a boot log.
2. **A CPU in JavaScript.** Implement the base integer instructions and run the official RISC-V test programs under Node.js.
   - Done when: the base-instruction tests pass.
   - You learn: the fetch, decode, execute cycle; registers; how memory is addressed.
3. **A whole machine.** Add multiply and divide, atomic instructions, control registers, traps, the timer and the serial port. Build trace and single-step into the Node.js runner as debugging aids; the same hooks later drive the inspector.
   - Done when: the reference image boots to a shell under Node.js.
   - You learn: interrupts, exceptions, privilege levels and memory-mapped devices.
4. **Into the browser.** Add the terminal page, keyboard input, the yielding run loop, the stage-1 packer and the first inspector panel.
   - Done when: one HTML file boots the reference image offline, at any size, and you can pause it and step through instructions.
   - You learn: how a blocking machine is fitted into an event-driven host.
5. **Our own kernel.** Build mainline from `tinyconfig` and write the device tree by hand.
   - Done when: our kernel prints its boot log and stops because there is no `init` program.
   - You learn: kernel configuration, the boot handoff, and how a kernel discovers its hardware.
6. **Our own user programs.** Write `init`, then a small shell, using raw system calls, and pack them into an initramfs.
   - Done when: you can type commands at our shell on our kernel.
   - You learn: system calls, file descriptors, process creation and what process 1 does.
7. **Under the cap.** Measure everything, then cut: kernel options, compressed instructions, denser packing.
   - Done when: the file is at most 1,048,576 bytes and still passes the boot test.
   - You learn: where a kernel's bytes go, and how to trade one layer's size against another's.
8. **Publish.** Cross-browser checks, a README with the size table, the source offer for the GPL parts, and a write-up. Then the 512 KiB stretch.
   - Done when: a stranger can open the file and reach a prompt, and rebuild it from the repo.
   - You learn: what it takes to make a build reproducible by someone else.

## Risks

The largest risk is that Linux without an MMU is a shrinking niche, so the kernel version must be pinned early.

| Risk | Evidence | Response |
| --- | --- | --- |
| No-MMU kernel support is being wound down | RV32 no-MMU support was [accepted in March 2023](https://lkml.iu.edu/hypermail/linux/kernel/2303.3/05108.html). A 2024 patch to deprecate RISC-V no-MMU was [dropped after objections](https://lkml.iu.edu/2403.3/07604.html). A [September 2025 report](https://lwn.net/Articles/1035727/) pencils in removal of no-MMU support around 2028. | Pin one long-term kernel release and confirm it builds in Milestone 1. If that path closes, add an Sv32 MMU to the emulator and use a standard kernel build. |
| The flat-binary toolchain for RV32 is fragile | In 2022 it [needed patches](https://lists.buildroot.org/pipermail/buildroot/2022-November/341510.html) to elf2flt, uClibc and the kernel | Use Buildroot's toolchain as the reference project does, and keep our programs free of a C library |
| A kernel with a console exceeds its budget | The 789 KB reference kernel has no serial driver | Compressed instructions first, then kernel option cuts, then stage-2 packing |
| Boot is too slow in JavaScript | LinuxPDF takes up to a minute to boot | Count instructions to the prompt in Milestone 3, optimise the hot loop, and fall back to WebAssembly if needed |
| Browser limits when the file is opened from disk | Not yet tested | Avoid features that need a server; test Chrome, Firefox and Safari from disk in Milestone 4 |
| Licence obligations | The kernel is GPL-2.0, and the HTML file distributes a kernel binary | Publish the config, patches and exact source version alongside the file. This is not legal advice; confirm before a public release. |
| Scope | Eight milestones in an unfamiliar field | Milestone 4 is a satisfying place to stop or pause |

## Decisions

All six open decisions were settled on 21 November 2026 (issues #1 to #6). Three earlier ones: the project is tiny Linux in the browser, inspector mode is in scope, and Claude Code writes all the code while Anthony reviews.

- [x] **Name:** Linux.html (#1). The file it produces stays `linux.html`.
- [x] **Cap definition:** 1,048,576 bytes is the cap. `make size` also prints the margin to 1,000,000 so the stricter claim can be made if it holds (#2).
- [x] **User programs:** our own shell and tools only. Revisit a trimmed BusyBox only if Milestone 7 leaves enough reserve (#3).
- [x] **Boot messages:** kept in version 1 (tag `v1-410k`, 410,042 B). From version 2 (the 384 KiB goal, owner 2026-11-23, #81) the kernel is built with `PRINTK=n`: no boot log, no `dmesg`, and a failed boot shows nothing on the console; the inspector (F8, F9) is how to see a stuck machine (#4).
- [x] **Build machine:** Linux, native or a cloud container. The toolchain stays in one container (#5).
- [x] **Licence:** MIT for our own code. Kernel parts stay GPL-2.0, with the config, patches and exact source version published (#6).

## Repo layout and handoff to Claude Code

The repo is organised by component so that each one can be built, tested and measured alone.

| Path | Contents |
| --- | --- |
| `emulator/` | CPU core, devices, and a Node.js runner for headless boots |
| `kernel/` | Config fragment, patches and build script. Kernel source is downloaded by the build, not committed. |
| `userland/` | `init.c`, `sh.c` and their build rules |
| `dts/` | Device tree source for our machine |
| `web/` | HTML template, terminal and inspector code |
| `tools/` | Packer and size report |
| `tests/` | RISC-V instruction tests, and a boot test that waits for a prompt |
| `docs/` | This design, `SIZE.md`, and one notes file per milestone |
| top level | `Makefile`, `Dockerfile`, `README.md`, `CLAUDE.md` |

The toolchain lives in one container: a RISC-V cross-compiler, QEMU, the device tree compiler, Node.js and `cpio`. Nothing is installed on the host.

`CLAUDE.md` should tell Claude Code how to work on this project:

- Claude Code writes all the code. Anthony learns by reviewing it and asking questions, so every change must be easy to follow.
- Before writing a component, explain the concept behind it in plain language and point to the relevant part of the RISC-V or kernel documentation.
- After writing it, walk through the code in small pieces and invite questions before moving on.
- Keep changes small and reviewable: one idea per commit, with comments that explain why, not only what.
- Work one milestone at a time and stop at each "done when" check for review.
- Write tests first wherever a test suite exists.
- Run `make size` after every change that touches the output file.
- Record what was explained and learned in `docs/` at the end of each milestone.
- Never commit build outputs or kernel source.

Suggested first prompt: "Read docs/design.md. We are starting Milestone 1. Before building anything, confirm which long-term kernel release still builds for RV32 without an MMU, then set up the Dockerfile."

## References

- [mini-rv32ima](https://github.com/cnlohr/mini-rv32ima/), Charles Lohr: the reference emulator and Linux image
- [Writing a RISC-V emulator in Rust and running no-MMU Linux in a browser](https://bokuweb.github.io/undefined/articles/20230523.html), bokuweb (Japanese), and the [r2 repo](https://github.com/bokuweb/r2)
- [789 KB Linux without MMU on RISC-V](https://popovicu.com/posts/789-kb-linux-without-mmu-riscv/), Uros Popovic, October 2023
- [Add RISC-V 32 NOMMU support](https://lkml.iu.edu/hypermail/linux/kernel/2303.3/05108.html), kernel mailing list, March 2023
- [riscv: deprecate CONFIG\_MMU=n](https://lkml.iu.edu/2403.3/07604.html), kernel mailing list thread, 2024
- [The future of 32-bit support in the kernel](https://lwn.net/Articles/1035727/), LWN, September 2025
- [RISC-V 32-bit NO MMU support](https://lists.buildroot.org/pipermail/buildroot/2022-November/341510.html), Buildroot mailing list, November 2022
- [LEAHHF](https://github.com/superwibr/LEAHHF): Linux in a single HTML file on the v86 emulator
- [Linux boots inside a PDF](https://www.theregister.com/2025/02/16/dev_linux_pdf/), The Register, February 2025
- Sizecoding examples that prompted this project: [k15](https://github.com/FileSherlock/k15), [Voidstruck](https://github.com/vitaminclaude/voidstruck), [Abyssal Garden](https://github.com/Noniv/abyssal-garden)
