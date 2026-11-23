# 0042 Kernel config fragment: RV32, no MMU, M-mode, serial console (#46)

## Summary
Second Milestone 5 slice. `kernel/config.fragment` grows from the four lines of #45 to the options the issue names, with a why-comment directly above every option line. The result is a kernel that is linked where our machine loads it (0x80000000), runs on our CPU (no compressed instructions), has printk, an 8250 serial console with earlycon, initramfs support and flat binaries, and no modules, networking or block layer.
- **Link address (finding from #45), verified live.** `PHYS_RAM_BASE_FIXED=y` turns off `RELOCATABLE` (arch/riscv/Kconfig:214 is `select RELOCATABLE if !MMU && !PHYS_RAM_BASE_FIXED`). `KERNEL_LINK_ADDR` (pgtable.h:15-18) is then `CONFIG_PHYS_RAM_BASE` instead of 0, and `vmlinux.lds.S` starts at `. = LOAD_OFFSET` (= `KERNEL_LINK_ADDR`). A trial build gave `80000000 T _start`.
- **The fragment check from #45 already covers every new line.** It is generic: each `CONFIG_X=v` line must appear whole in the final `.config`, and each not-set line must have no `CONFIG_X=` line. A trial through the real `build.sh` passed with all the new lines (verified live). One new opt-in test, R5, proves on the real Kconfig that dropping a dependency gets flagged.
- **Tests.** The main ones are opt-in real builds (`KERNEL_REAL_BUILD=1`). R1 is amended, and R3 to R5 are new. The default suite gains one test, B12 (the comment rule).
- **Baseline size, verified live.** `Image` is 1,913,772 B raw and 731,782 B with `gzip -9n`. The #45 tinyconfig base was 1,208,800 / 690,700. These become the first lines of `docs/SIZE.md`. No cuts here: those are Milestone 7.
- **Shipped bytes: 0.** `make` still packs the reference Image. Switching to ours, and booting it, are later M5 slices (#48 and the DTS slice).

## Assumptions & Open Questions
Every item is a default that was applied; the orchestrator applies the recommendations and the owner may object.

1. **The issue text** comes from the dispatch, which quotes the issue's scope, acceptance and out-of-scope lines.
2. **`# CONFIG_RISCV_ISA_C is not set` is added, though the issue does not name it [decided].** `RISCV_ISA_C` is a bool, default y, with no dependencies (verified live). The emulator implements no C extension: `cpu.js` always advances pc by 4, and `disasm.js` prints C words as `.word`. A kernel built with C would trap on its first 16-bit instruction. This is also why raw size went up. C is a Milestone 7 lever: emulator support plus the kernel option, measured both ways (design, Key design decisions).
3. **Guard lines [recommended: keep].** `CLINT_TIMER` (it has a prompt only `if COMPILE_TEST`, and the arch selects it) and `SERIAL_EARLYCON` (a bool with no prompt, selected by `SERIAL_8250_CONSOLE`) cannot be set by a fragment line, only checked. They are listed so that the fragment check fails if a future change stops selecting them. `# CONFIG_RELOCATABLE is not set` is the same kind of guard: it holds in the live trial and turns a kernel linked at 0 into a build-time failure on every `make kernel`, not only in the opt-in R3. Each guard's comment starts with `Guard:` and names what selects the symbol (or turns it off).
4. **Default-y extras stay in the baseline [recommended].** Enabling TTY, initramfs support and the console makes olddefconfig switch on new default-y options (verified live): `VT` (which selects `INPUT`, so serio, HID and PS/2 come with it), all seven `RD_*` decompressors with `DECOMPRESS_*`, `XZ_DEC` and its BCJ filters, and `LOG_BUF_SHIFT=17`. The issue puts size cuts out of scope (Milestone 7), and PROJECT.md's "no features the milestone does not need" pulls the other way. Recommendation: follow the issue. This slice sets a measured baseline. The orchestrator lists the extras in `docs/notes/size-candidates.md` as M7's starting list (see Size impact).
5. **`INITRAMFS_SOURCE` stays `""` [recommended].** Milestone 6 sets it to our cpio. With `BLK_DEV_INITRD=y` and an empty source, kbuild builds its default initramfs (`/dev/console`, `/root`), so the kernel finds no init and stops. That is the M5 done-when.
6. **No `PRINTK_TIME` [recommended: leave off].** The issue does not name it. Spec 0039's rationale mentions printk timestamps, but its markers match line text only. The boot slice can add it if the timeline needs guest seconds.
7. **No `CMDLINE` [decided].** `earlycon` and `console=ttyS0` come from the device tree's `chosen/bootargs` (the DTS slice), as on the reference machine. Verified live: `8250_early.c` has `EARLYCON_DECLARE(uart8250, …)` and is built under `SERIAL_8250_CONSOLE`. `8250_of.c` (built under `SERIAL_OF_PLATFORM`) matches `ns16850`, the reference tree's UART.
8. **R5's expected line [ASSUMPTION, from Kconfig structure].** #45's final config has an explicit `# CONFIG_TTY is not set` (tinyconfig with `EXPERT=y`), and the 8250 options sit under `if TTY`. So with the TTY line removed, the first fragment line that does not hold is `CONFIG_SERIAL_8250=y`. If the real run names a different TTY-dependent line, the orchestrator amends R5's expected line after checking that it does depend on TTY.
9. **The RVC check uses the cross `readelf` [ASSUMPTION].** `riscv32-buildroot-linux-uclibc-readelf -h` prints `RVC` in its Flags line when objects were built with C (EF_RISCV_RVC). If the image lacks that binary, the test-writer uses any `readelf` the container has. If none prints the flag, R4 keeps only its config-line check.
10. **Who measures SIZE.md [decided].** The implementer does, after a real `make kernel`, with the command in the Data Model Delta. No new tool or script. A few bytes of drift from the trial's numbers is expected, because the version objects embed the build.
11. **Not decomposed** (dispatch). One file of options, three or four test additions, and docs.

## Data Model Delta
No persistent data, access control, audit trail or atomic multi-row operation. The trust boundary is unchanged: the fragment is a committed input, and every value is checked against kconfig's own output.

**`kernel/config.fragment` (implementer).** These are the option lines, in this order, each with a why-comment directly above it. Every line was verified live as surviving olddefconfig, except the RELOCATABLE guard, whose not-set state was verified live. The header comment drops "chosen in #46" and states the comment rule and the guard convention.

| # | Line | Why (the comment says this, in a few words) |
|---|---|---|
| 1 | `CONFIG_NONPORTABLE=y` | ARCH_RV32I and PHYS_RAM_BASE_FIXED depend on it |
| 2 | `CONFIG_ARCH_RV32I=y` | 32-bit: the Base ISA choice defaults to RV64I |
| 3 | `# CONFIG_MMU is not set` | the emulator has no MMU |
| 4 | `CONFIG_RISCV_M_MODE=y` | no firmware; tinyconfig turns it off |
| 5 | `# CONFIG_RISCV_ISA_C is not set` | the emulator has no C extension (OQ2) |
| 6 | `CONFIG_PHYS_RAM_BASE_FIXED=y` | link at the RAM base, not 0 (#45 finding) |
| 7 | `CONFIG_PHYS_RAM_BASE=0x80000000` | RAM base of our machine: `emulator/memory.js` `RAM_BASE`, reference tree `memory@80000000` |
| 8 | `# CONFIG_RELOCATABLE is not set` | Guard: line 6 turns it off; if it is on, the kernel links at 0 |
| 9 | `CONFIG_CLINT_TIMER=y` | Guard: the timer, selected by the arch in M-mode |
| 10 | `CONFIG_PRINTK=y` | keep boot messages for the 1 MiB build (#4) |
| 11 | `CONFIG_TTY=y` | the serial console and `/dev/console` need it |
| 12 | `CONFIG_SERIAL_8250=y` | our UART is 8250-style |
| 13 | `CONFIG_SERIAL_8250_CONSOLE=y` | kernel messages on ttyS0; also builds the uart8250 earlycon |
| 14 | `CONFIG_SERIAL_OF_PLATFORM=y` | finds the UART from the device tree (`ns16850`) |
| 15 | `CONFIG_SERIAL_EARLYCON=y` | Guard: earlycon, selected by line 13 |
| 16 | `CONFIG_BLK_DEV_INITRD=y` | initramfs support (Milestone 6 supplies the archive) |
| 17 | `CONFIG_BINFMT_FLAT=y` | no MMU means bFLT user programs |
| 18 | `# CONFIG_MODULES is not set` | everything is built in; guards against a select |
| 19 | `# CONFIG_NET is not set` | no networking (out of scope) |
| 20 | `# CONFIG_BLOCK is not set` | no block layer: the root is an initramfs |

**Other files**

| File | Change | Owner |
| --- | --- | --- |
| `kernel/test-build.sh` | B12; R1 amended; R3, R4, R5 new; the line-500 "no assertion about the link address" comment replaced by R3 | test-writer |
| `kernel/README.md` | under "config.fragment" or "The fragment check": one comment per option directly above it, the `Guard:` convention, and the RAM base and why | implementer |
| `docs/SIZE.md` | first lines (below), directly under `# Size log`, before the existing intro paragraph | implementer |
| `docs/notes/m5.md`, `docs/notes/size-candidates.md` | concept and finding notes, and the M7 cut list from Size impact | orchestrator |
| Unchanged | `kernel/build.sh`, `fetch.sh`, `VERSION`, `Makefile`, `Dockerfile`, `emulator/`, `web/`, `tools/`, `make all`'s `KERNEL` default | - |

**SIZE.md first lines.** One line each, with real numbers from the implementer's build:
- `Kernel baseline (#46, <YYYY-MM-DD>): Linux 6.18.64, tinyconfig + kernel/config.fragment. Image <raw> B raw, <gz> B gzip -9n.`
- `Measured after make kernel with: docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh -c 'wc -c < build/kernel/Image; gzip -9n < build/kernel/Image | wc -c'`

**Pins.** PROJECT.md names no pin registry, and nothing is pinned against one.
- B12 is a rule over the committed file: comments are invisible to Kconfig, so no build behaviour can observe them. It enumerates no option names, so it never needs updating when options change.
- R1's list is the acceptance criterion: a containment check on the built config ("has at least these"), not an exact list.
- No migration or schema artifact exists.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Automated, default: `kernel/test-build.sh`** (37 tests after this slice; B1 to B11 unchanged).
- **B12 every option has a comment (1 test).** GIVEN the committed `kernel/config.fragment` WHEN each option line is examined THEN the line directly above it exists and is a comment line. An option line is a `CONFIG_*=` line or an exact `# CONFIG_X is not set` line. A comment line is `#` alone or starts with `# `, and is not itself a not-set line. On failure the test names the offending line. B9p, unchanged, still proves that the committed fragment passes build.sh's line classifier.

**Automated, opt-in: `KERNEL_REAL_BUILD=1 sh kernel/test-build.sh`**. Same setup as #45: a temp copy of the repo's `kernel/` with the real fragment. R3 and R4 read the R1 build. R5 runs last, in the same temp dir.
- **R1 cold real build has the wanted options (1 test, amended).** As in #45 (exit 0, non-empty Image, `file` says ELF 32-bit RISC-V), and `build/kernel/config` has each of these whole lines: `CONFIG_32BIT=y`, `CONFIG_ARCH_RV32I=y`, `# CONFIG_MMU is not set`, `CONFIG_RISCV_M_MODE=y`, `CONFIG_PHYS_RAM_BASE_FIXED=y`, `CONFIG_PHYS_RAM_BASE=0x80000000`, `CONFIG_CLINT_TIMER=y`, `CONFIG_PRINTK=y`, `CONFIG_TTY=y`, `CONFIG_SERIAL_8250=y`, `CONFIG_SERIAL_8250_CONSOLE=y`, `CONFIG_SERIAL_OF_PLATFORM=y`, `CONFIG_SERIAL_EARLYCON=y`, `CONFIG_BLK_DEV_INITRD=y`, `CONFIG_BINFMT_FLAT=y`. The list is written in the test, not read from the fragment, so a line deleted from the fragment is caught.
- **R2 warm real build (1 test, unchanged).**
- **R3 linked at the RAM base (1 test).** GIVEN R1's `out/System.map` THEN exactly one line has `_start` as its symbol name, and its address field is `80000000`. The type letter is not asserted. 0x80000000 is written in the test with a comment citing `emulator/memory.js` and the reference tree.
- **R4 what is off (1 test).** GIVEN R1's `build/kernel/config` THEN no line starts with `CONFIG_MODULES=`, `CONFIG_NET=`, `CONFIG_BLOCK=`, `CONFIG_RISCV_ISA_C=` or `CONFIG_RELOCATABLE=`, AND `readelf -h out/vmlinux` has a Flags line without `RVC` (OQ9).
- **R5 a dropped dependency is flagged on the real Kconfig (1 test).** GIVEN the R1/R2 temp dir WHEN the temp fragment loses only its `CONFIG_TTY=y` line and build.sh runs again THEN:
  - the exit is non-zero (not a timeout);
  - the output has the exact line `build.sh: config.fragment: CONFIG_SERIAL_8250=y not in final .config` (OQ8);
  - the output has no `  CC ` line from the Image step, and `build/kernel/Image` does not exist.

  This runs in seconds: a fragment change does not wipe the tree, and the check stops the run before `make Image`.

**Planned tests.** Default suite: 36 → 37 (B12). Opt-in: 2 → 5 (R1, R2, R3, R4, R5). `makefile-test.sh`: unchanged (MK2 already proves `make kernel` runs `kernel/build.sh`, and build.sh merges `kernel/config.fragment`).

**Must-redden** (each traced through the named case with the mutant applied):

| Mutant | Killed by | Survives |
| --- | --- | --- |
| no `PHYS_RAM_BASE_FIXED=y` line | R3 (`_start` 00000000); R4 (`CONFIG_RELOCATABLE=y` returns); R1 (line missing); and the fragment check itself, via line 8 | R2 |
| `PHYS_RAM_BASE` set to another value (e.g. 0x80200000) | R3 (`_start` 80200000), R1 (whole line differs). The fragment check passes, because the line holds as written. | B12, R4 |
| no ISA_C line, so C is on | R4 (`CONFIG_RISCV_ISA_C=y`, RVC flag) | R1, R3 |
| ISA_C line dropped and the RVC part of R4 skipped | R4's config-line check alone still kills it | - |
| no `PRINTK`, `TTY`, `SERIAL_8250`, `SERIAL_8250_CONSOLE`, `SERIAL_OF_PLATFORM`, `BLK_DEV_INITRD` or `BINFMT_FLAT` line | R1 (tinyconfig leaves each off or invisible, so the whole line is absent). For TTY, the fragment check also fails on line 12. | R3, R4 |
| `CONFIG_MODULES=y`, `CONFIG_NET=y` or `CONFIG_BLOCK=y` added, or the off line removed and something selects it | R4 | R1, R3 |
| an option line with no comment directly above it, or two option lines under one comment | B12 | every R test (comments do not reach `.config`) |
| a guard line (9 or 15) removed | none: the symbol is still selected, so R1 still sees `=y`. This is accepted, because a guard only adds checking and is not a behaviour. | all |
| fragment check accepts a dropped line, or runs before olddefconfig | R5 (exit 0, Image built); also B9b to B9d | R1 to R4 |
| build.sh merges a different file, or none | R1 (wanted lines absent) | B12 |

**Orchestrator gates.**
- **G1 suites.** In the container: `sh kernel/test-build.sh` (37 PASS, R1 to R5 skipped), `sh kernel/test-fetch.sh`, `sh tests/makefile-test.sh`, and `make test` (fail 0).
- **G2 real build through `make kernel`.** On a fresh clone of the branch, use the README's Windows command. Expect: exit 0, `build/kernel/config` with R1's lines, and System.map `_start` at `80000000` (read from the volume's `/kbuild/out/System.map`). Then `git status` is clean.
- **G3 opt-in.** `KERNEL_REAL_BUILD=1 sh kernel/test-build.sh`: R1 to R5 pass.

**Docs (reviewer checks).**
- **D1.** Every option line in the fragment has a why-comment directly above it. The three guards start with `Guard:`. The header no longer says the options come later.
- **D2.** `docs/SIZE.md` opens, directly under `# Size log`, with the two baseline lines, real numbers and the date.
- **D3.** `kernel/README.md` states the comment rule, the guard convention and the RAM base.

## Out of Scope
- Every size cut, including turning off the default-y extras (OQ4) and the C extension (Milestone 7).
- Booting our kernel on the emulator (#48), writing our device tree and bootargs (the DTS slice), `INITRAMFS_SOURCE` and the userland (Milestone 6), and switching `make all`'s `KERNEL` default.
- Changes to `build.sh`'s check, the build-time line (no gzip size in it), or CI.

## Review tier
`standard`: the fragment decides the link address and the instruction set of the shipped kernel, and both fail silently (a kernel that builds but cannot run on our machine).

## Size impact
- **Output file: 0 B now.** `linux.html` still packs the reference Image.
- **Emulator (12,288 B budget): 0 B (0%).**
- **Kernel baseline, verified live:** 1,913,772 B raw and 731,782 B `gzip -9n`. The #45 tinyconfig base was 1,208,800 / 690,700. The design's kernel target is about 570 KiB gzipped (583,680 B), so this baseline is about 148 KB over it, before any Milestone 7 lever. The raw growth comes mostly from C off (no 16-bit forms), plus the console stack and the extras below.
- **Cut first in Milestone 7 (for `docs/notes/size-candidates.md`, with each one measured alone):**
  1. the `RD_*` decompressors, with `DECOMPRESS_*` and the `XZ_DEC` BCJ filters, because our initramfs is uncompressed by design;
  2. `VT` and what it selects (`INPUT`, serio, HID, PS/2), which tinyconfig's `EXPERT=y` makes settable;
  3. the C extension, with emulator support;
  4. the PLIC, APLIC and IMSIC drivers (our machine has none) and `BINFMT_ELF_FDPIC`;
  5. `SERIAL_8250_NR_UARTS`/`RUNTIME_UARTS` and the legacy and Unix98 PTYs;
  6. `LOG_BUF_SHIFT=17`: a 128 KiB log buffer, which costs guest RAM, not file bytes.
- **Tooling (not shipped):** the fragment grows by about 16 option lines plus comments, and `test-build.sh` grows by about 40 lines.
