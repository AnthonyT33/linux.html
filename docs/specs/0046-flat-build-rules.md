# 0046 bFLT build rules for user programs (#51, Milestone 6)

## Summary
`make userland` builds every `userland/*.c` into two files in `build/userland/`:
- `<name>.flt`, a bFLT for the guest;
- `<name>.elf`, a static ELF for `qemu-riscv32` tests.

It prints one size line per flat binary. `tools/flatcc.sh` stays the only flat build path. It gains five things:
- `-march=rv32ima -mabi=ilp32` (no C extension until M7);
- an 8 KiB stack in the header;
- a fixed build date of 0, so builds are reproducible;
- an ELF mode, so both outputs come from one flag list;
- a check that rejects any flat binary the kernel's GOT walk would refuse.

`sys.h`'s `_start` calls `main` through the GOT. That gives every program at least one GOT entry. Without one, our `hello` does not load (finding F1).

Learning goal: what a bFLT header holds, and how the no-MMU loader relocates a program (the GOT walk and its terminator). Read first: the kernel's `fs/binfmt_flat.c` (`load_flat_file`, `skip_got_header`, `calc_reloc`, `create_flat_tables`) and `include/uapi/linux/flat.h`. Then read docs/notes/m1.md, "elf2flt recipe".

Facts verified live (orchestrator batch, 2026-11-22):
- **Tools.** `riscv32-buildroot-linux-uclibc-elf2flt` and `-flthdr` are in `/opt/riscv32-nommu/bin`, which is on PATH. elf2flt takes `-s stacksize`, and flthdr takes `-s size` and `-p`.
- **hello through flatcc.sh** (`-march=rv32ima -mabi=ilp32 -Os -Wall -Wextra`):
  - exit 0, empty stderr, 240 B;
  - header: magic `bFLT`, rev 4, entry 0x44, data start 0xa0, data end and BSS end 0xf0, stack 0x1000 (elf2flt's default), reloc start 0xf0, reloc count 0, flags 0x3 (Load-to-Ram, Has-PIC-GOT);
  - the `.flt.gdb` has `_start` at 0x4, so entry = `_start` + 0x40, the header size. File size = reloc start + 4 × reloc count.
- **RVC.** The `.flt.gdb` ELF flags are 0x0 with `-march=rv32ima` and 0x1 (RVC) without it. The file is 240 B both ways for hello.
- **Stack.** All three ways of setting the stack give `Stack Size: 0x2000` with the flags kept: `'-Wl,-elf2flt=-r -s 8192'`, a second `-Wl,-elf2flt=-s 8192`, and `flthdr -s 8192`.
- **Reproducibility.** Two builds differ only in bytes 40 to 43 (`build_date`). With `SOURCE_DATE_EPOCH=0`, two builds are byte-identical and those bytes are 0.
- **F1: hello does not load.** On the throwaway no-MMU kernel (`/k/Image` in volume `lhtml-k`, QEMU virt), `hello.flt` as `/init` fails with `binfmt_flat: reloc outside program 0x6c6c6568 ... Failed to execute /init (error -8)`. 0x6c6c6568 is the bytes of `hell`.
  - A program with one referenced non-static global (`int g = 7;`) runs. It prints `G=7`, and the panic shows `exitcode=0x00000000`.
  - So `_start`, `argc` and exit status already work on the flat loader.
  - Cause: with GOT-PIC set, the kernel treats the start of the data segment as the GOT. It relocates each non-zero word until a 0xffffffff terminator. With an empty GOT, the data segment starts with `.rodata` and there is no terminator, so it relocates the string bytes.
  - flatcc.sh's `Has-PIC-GOT` check does not catch this. The forced `-u _GLOBAL_OFFSET_TABLE_` turns elf2flt's loud build error into this silent load failure.

## Assumptions & Open Questions
Defaults below are applied. The owner may object to any of them.

1. **The GOT fix lives in `sys.h` [decision].** `_start` reaches `main` through `main`'s GOT entry (a GOT-relocated `auipc`+`lw`, then `jalr`) instead of `jal main`.
   - `_start` is the one piece of code every program has, so every sys.h program gets a non-empty GOT with no per-program discipline.
   - The entry does real work: if the loader ever mis-relocated the GOT, the program would crash at its first instruction instead of later.
   - Cost per program: +8 B of code, +4 B for the entry, and whatever padding elf2flt's linker script puts around a non-empty GOT. Measured in green (Size impact).
   - Rejected alternatives:
     - a dummy global: same bytes, but dead;
     - editing elf2flt's linker script: it belongs to the toolchain, and the layout is not ours to pin;
     - relying on programs to have a global: the size-first style makes everything `static`.
2. **flatcc.sh gets a guard that applies the kernel's rule [decision].** Every flat build checks the output. Programs that do not use sys.h (`tools/flat-test/init.c`) are covered too, and a future regression fails the build, not the boot. The `Has-PIC-GOT` check stays.
3. **Stack 8,192 B, declared once in `tools/flatcc.sh` [decision; the issue puts "stack size" under the Makefile, and the owner may object].**
   - flatcc.sh is the only flat build path, so `smoke.sh` and every future program get the same value. A Makefile variable would be a second place to keep in sync.
   - It costs 0 file bytes, because it is a header field.
   - On no-MMU an overflow silently runs into bss. The extra RAM is trivial against 64 MiB.
   - It differs from elf2flt's 4,096 default, so a test can see that the setting arrives.
   - There is no per-program override, so no API for later. The shell slice adds one only if it needs one.
4. **`SOURCE_DATE_EPOCH=0` is set inside flatcc.sh, unconditionally [decision].** It makes builds reproducible before the initramfs (#52) packs them, which keeps the existing "second `make` gives the same bytes" check working then.
5. **ELF mode is the env var `FLATCC_ELF=1` [decision].** This follows the existing `FLATCC_CC`/`FLATCC_FLTHDR` pattern. One flag list serves both outputs, so the code tested under QEMU is the code that gets flattened (spec 0045's aim). ELF mode drops only the `-u _GLOBAL_OFFSET_TABLE_`, the `-elf2flt` option and the checks.
6. **OQ4 of 0045, `andi sp,sp,-16`: not added [ASSUMPTION; evidence gate G4].**
   - From source: `create_flat_tables` rounds `sp` down to `FLAT_STACK_ALIGN`, which is at least 8 on RISC-V. ILP32 with no F/D needs at most 8.
   - Live: argc, argv and exit status already work on the flat loader (F1).
   - Remaining evidence: G4 re-runs the orchestrator's sp probe after the fix. If it prints `sp&15` of 0 or 8, the decision holds and goes in m6 notes. Any other value adds the `andi` in this slice (+4 B).
   - Standing constraint: userland uses no `long double` and no `aligned(16)` locals.
7. **The boot-level proof is opt-in and uses the throwaway smoke kernel [decision].** Our own kernel has no initramfs until #52. The always-on proof is the test's own replay of the kernel's GOT walk (AC3) plus flatcc.sh's guard (AC4).
8. **`-mabi=ilp32` is equivalent to the toolchain default.** It is kept for explicitness and costs 0 B shipped. Its "dropped" mutant cannot be killed (reviewer R3).
9. **`-mno-relax` is already in flatcc.sh** and stays. No change.
10. **Not decomposed.** The slice is one script edit, one asm change, one new Makefile and one root target.

## Data Model Delta
There is no persistent data, access control, audit trail or multi-row operation. Inputs are committed sources and the pinned image.

**Trust boundary.** The build reads only repo files. The guard reads only the output it just wrote.
- `SOURCE_DATE_EPOCH` and the stack size are fixed by flatcc.sh. A caller's environment cannot change the date.
- Caller flags come after flatcc.sh's flags, so a caller `-march` still wins. That is deliberate, for M7 experiments, and untested.

**`tools/flatcc.sh` (implementer).**
- **Base flags B,** used in both modes: `-ffreestanding -fPIC -mno-relax -nostdlib -static -march=rv32ima -mabi=ilp32`, then the caller's arguments.
- **`FLATCC_ELF=1`:** `$CC B "$@"` and nothing else. The output is a static ELF.
- **Default (flat):**
  - `SOURCE_DATE_EPOCH=0` exported, then `$CC B -Wl,-u,_GLOBAL_OFFSET_TABLE_` plus elf2flt options `-r -s 8192` (any spelling verified above), then `"$@"`.
  - Then the existing `Has-PIC-GOT` check.
  - Then the **GOT guard G**, which follows the kernel's rule:
    - Read the big-endian header words: data_start at byte 12, data_end at 16, bss_end at 20 (bytes 0 to 8 are magic and rev, 8 is the entry).
    - Let p = data_start, and read the little-endian words w0 at p and w1 at p+4.
    - If both are 0xffffffff, p += 16. Otherwise, if only w0 is, p += 8. This is `skip_got_header`.
    - Then read little-endian words from p. Stop with success at 0xffffffff. Every non-zero word before it must be ≤ bss_end - 64 (`calc_reloc`'s limit: the kernel drops the 64-byte header from text_len first, so the limit is bss_end - 64). The terminator must come before data_end.
    - On failure, exit non-zero with `flatcc.sh: <out>: GOT ...` on stderr.
    - GNU `od` with `--endian` is in the image.
- Comments say why for each new flag and for G, citing F1.
- About 25 lines added.

**`userland/sys.h` (implementer).**
- `_start` is unchanged except for one thing: `main` is called through its GOT entry instead of `jal main`. That means a GOT relocation (`lga`, or `la` under `.option pic`, whichever binutils 2.44 assembles with no warning), then `jalr`.
- The comment "jal reaches main PC-relatively" is replaced by the reason: the flat loader needs a non-empty GOT (F1).
- The existing comment about no realign stays and gains a pointer to G4.

**`userland/Makefile` (implementer, new).**
- `PROGS` = the basenames of `$(wildcard *.c)`. Outputs go in `../build/userland/`: `<n>.flt` (with flatcc.sh's `<n>.flt.gdb` next to it) and `<n>.elf`.
- `CFLAGS = -Os -Wall -Wextra`. `-Os` is required, because the vfork safety in 0045 relies on it. A comment says so.
- Each output depends on `<n>.c`, `sys.h` and `../tools/flatcc.sh`.
- The rules run `sh ../tools/flatcc.sh $(CFLAGS) -o $@ $<`, with `FLATCC_ELF=1` for the ELF. It is run with `sh`, so a checkout without the exec bit still works.
- After the builds, every run prints one line per program, `<n>.flt: <bytes>`, where bytes is the `.flt` file size. Order is unspecified.
- The default target builds everything, then prints.
- No variables for later (no `O=`, no `STACK=`).

**Root `Makefile` (implementer).**
- `userland: ## Build every userland/*.c as a bFLT (and an ELF for qemu-riscv32) into build/userland`
- The recipe is `@$(RUN) make -C userland`.
- `userland` is added to `.PHONY`. A `userland/` directory exists, so without it make would report the target up to date.
- `make clean` already removes `build/`.

**Other files**

| File | Change | Owner |
|---|---|---|
| `userland/README.md` | `make userland`, the outputs, "drop `name.c` here to add a program", the size line; the hello ELF command now `FLATCC_ELF=1 sh tools/flatcc.sh ...`; F1 in one paragraph | implementer |
| `tools/README.md` | flatcc.sh line mentions ELF mode and the GOT guard | implementer |
| `docs/notes/m1.md` | "default stack 0x1000" now says flatcc.sh sets 0x2000 (#51) | implementer |
| `tests/userland.test.mjs` | AC1 to AC9 and AC11, with inline fixtures | test-writer |
| `tests/makefile-test.sh` | AC10 | test-writer |
| `tests/README.md` | entry for `userland.test.mjs` with the `FLATBOOT=1` command | test-writer |
| Unchanged | `tools/flat-test/*` (picks up the new flags; G3 reruns it), `tests/sys.test.mjs` (its own flags equal B; it reruns as regression), `emulator/`, `web/`, `kernel/`, `tools/pack.js`, CI | - |

**Test rules for `userland.test.mjs`.**
- A temp tree T holds copies of `userland/Makefile`, `userland/*.c`, `userland/*.h` and `tools/flatcc.sh` at the same relative paths. Builds run `make -C T/userland`, so the repo's `build/` is never touched. This follows `pack.test.mjs`'s `tree()` pattern.
- Gating follows `sys.test.mjs`: if the cross gcc, flthdr, `make` or `qemu-riscv32` is missing, the test fails when `LHTML_IN_CONTAINER=1` (hint `make image`) and is skipped on a host.
- Header fields are read from the file bytes: big-endian u32 at offsets 0 to 44.
- The "kernel GOT walk" W in AC3 is the test's own copy of rule G, written as an independent oracle, never imported from flatcc.sh.
- The size of `hello.flt` goes out as a diagnostic.

**Pins.** PROJECT.md names no pin registry. There is no migration and no schema artifact.
- AC2's exact values (magic, rev, flags, stack 0x2000, date 0, entry = `_start`+0x40) are the format the kernel consumes, observed in the build output. They are not source text.
- No test asserts a size, a hash or a list of files.

## Acceptance Criteria (GIVEN/WHEN/THEN)
GIVEN tree T built once with `make -C T/userland` (exit 0), unless an AC says otherwise.

**AC1 no C extension, both outputs (1 test).**
- **a.** The ELF header `e_flags` bit 0 (RVC) is clear in `hello.flt.gdb`.
- **b.** It is also clear in `hello.elf`.
- Verified live: it is set without `-march`.

**AC2 valid header (1 test).** `hello.flt` has:
- magic `bFLT`, rev 4;
- flags with bits 0 and 1 set and bit 2 (gzip) clear;
- stack_size 0x2000 and build_date 0;
- entry equal to `_start`'s value in `hello.flt.gdb` (from the cross `nm`) plus 0x40;
- data_start ≤ data_end ≤ bss_end, reloc_start = data_end, and file size = reloc_start + 4 × reloc_count.

Also, `flthdr -p hello.flt` exits 0, and its output has `Stack Size:` with `0x2000` and `Has-PIC-GOT`.

**AC3 the loader's GOT walk accepts hello (1 test).** W over `hello.flt` ends at a 0xffffffff before data_end. It sees at least one non-zero word, and every non-zero word is ≤ bss_end.

**AC4 the guard (1 test, two fixtures written by the test, each with its own `_start` doing a raw write ecall and no sys.h).**
- **a.** Fixture N has no non-static global and writes the string `hello\n`. Then `sh tools/flatcc.sh -Os -o N.flt N.c` exits non-zero, and stderr contains `N.flt` and `GOT`.
- **b.** Fixture Y is N plus `int g = 7;`, with `g` read and written in `_start`. Then the same command exits 0.

**AC5 reproducible (1 test).** Two flatcc.sh builds of `hello.c` into two paths are byte-identical, and bytes 40 to 43 are zero. The second assertion fails a mutant even when both builds fall in the same second.

**AC6 a new program (1 test).**
- GIVEN T plus `T/userland/two.c` (sys.h, `put(1,"two\n")`, return 3).
- WHEN `make -C T/userland` runs, THEN:
  - it exits 0 with empty stderr;
  - `two.flt` and `two.elf` exist;
  - `two.flt` passes AC3's W;
  - stdout has lines `hello.flt: <n>` and `two.flt: <m>`, with n and m equal to the files' byte sizes;
  - `qemu-riscv32 two.elf` prints `two\n` and exits 3.

**AC7 hello ELF (1 test).** `qemu-riscv32 build/userland/hello.elf` in T prints exactly `hello\n`, stderr is empty, and the status is 0. The file's first 4 bytes are `\x7fELF`.

**AC8 incremental (1 test).**
- **a.** A second `make -C T/userland` leaves the mtimes of `hello.flt` and `hello.elf` unchanged and still prints `hello.flt: <n>`.
- **b.** After `sys.h`'s mtime is set 2 s in the future, a third run gives `hello.flt` and `hello.elf` mtimes later than before.

**AC9 a broken program fails the build (1 test).** GIVEN T plus `bad.c` containing `int main(void){ return x; }`. THEN `make -C T/userland` exits non-zero, and stderr contains `bad.c`.

**AC10 root target (`makefile-test.sh`, 5 checks).**
- `make help` lists `userland`.
- On the host with the stub docker, `make userland` logs exactly one non-`-it` run containing `linuxhtml-tools make -C userland`.
- In the container, after `rm -rf build/userland`, `make userland` exits 0 and leaves `build/userland/hello.flt` and `build/userland/hello.elf`.
- Its stdout has `hello.flt: N`, with N = `wc -c` of that file.

**AC11 boots on a real flat loader (1 test, opt-in `FLATBOOT=1`).**
- Needs `${KDIR:-/k}/Image`, the smoke kernel from `tools/flat-test/smoke.sh`: `docker run --rm -e LHTML_IN_CONTAINER=1 -e FLATBOOT=1 -v lhtml-k:/k -v "$PWD":/work -w /work linuxhtml-tools node --test tests/userland.test.mjs`.
- The test packs T's `hello.flt` as `/init` with `/dev/console` (c 5 1) into a newc cpio in a temp dir. It boots it with smoke.sh's exact `qemu-system-riscv32` line and a 60 s timeout.
- The output has a line `hello` and `exitcode=0x00000000`, and no `reloc outside program`.
- With `FLATBOOT=1` and no Image, it fails with the hint `tools/flat-test/smoke.sh`. Without `FLATBOOT=1` it is skipped with that hint.

**AC12 docs.** Each Other files row is done (reviewer D1).

**Planned tests:**
- `userland.test.mjs`: 10, namely AC1 to AC9 one each, plus AC11 (opt-in).
- `makefile-test.sh`: 5 checks.

**Must-redden** (each traced through the named case with the mutant applied; shared memory `proc-20260902-must-redden-clause-needs-verified-mutant-attribution`):

| Mutant | Killed by | Survives |
|---|---|---|
| no `-march=rv32ima` in B | AC1a and b (flags 0x1, verified live) | AC2 to AC9 |
| `-march` only in flat mode | AC1b | AC1a |
| `-march` only in ELF mode | AC1a | AC1b |
| no `-s 8192` | AC2 (0x1000, verified default) | others |
| `-elf2flt=-s 8192` replacing `-r` | AC2 (flags bit 0 clear) | AC3 |
| no `SOURCE_DATE_EPOCH=0` | AC2 and AC5 (date ≠ 0) | AC5 identity in the same second |
| sys.h back to `jal main` | AC2 to AC8 (G rejects hello, so the build fails); with G also removed, AC3 (W reads `hell`); AC11 | AC1 if the build still ran |
| G removed | AC4a (exit 0) | AC4b, AC2, AC3 |
| G reads data words big-endian | AC2 to AC8 (hello's GOT entry, a small LE word, reads above bss_end) | AC4a (still rejected) |
| G limit data_start, not bss_end | AC4b (`g`'s entry points into data) | AC4a; hello if its entry is text only |
| G rejects everything | AC2 to AC8, AC4b | AC4a |
| G skips no header | none (reviewer R1) | all: our files' first GOT word decides |
| G accepts a walk past data_end | none (reviewer R1) | AC4a (first word already over the limit) |
| Makefile lists only `hello` | AC6 (no `two.flt`) | AC2, AC7 |
| no `sys.h` prerequisite | AC8b | AC8a |
| size line from the ELF or `size` text | AC6 and AC10 (N ≠ `.flt` bytes) | AC8 |
| size lines only when rebuilt | AC8a | AC6 |
| a failing compile ignored (`-` or `|| true`) | AC9 | others |
| `FLATCC_ELF` still runs elf2flt | AC7 (no ELF magic; qemu fails), AC6 | AC1a |
| `FLATCC_ELF` still runs flthdr or G | AC6 and AC7 (the build exits non-zero) | AC1a |
| root `userland` not `.PHONY` | AC10 in the container (up to date, no `hello.flt`) | host log check |
| root recipe without `$(RUN)` | AC10 host check (no docker run logged) | in-container checks |
| `-mabi=ilp32` dropped | none (equivalent, OQ8) | all |
| `-Os` dropped from CFLAGS | none (reviewer R2) | all |

**Reviewer checks.**
- **R1.** G matches `skip_got_header` and `calc_reloc` as written above: the 16 B and 8 B skip, the terminator before data_end, and the limit bss_end - 64. A rejected output file is deleted. Word 0 is range-checked even when there is no header to skip.
- **R2.** `CFLAGS` has `-Os`, with a why-comment pointing at 0045's vfork note.
- **R3.** B includes `-mabi=ilp32` and `-mno-relax`, and each new flag has a why-comment.
- **R4.** flatcc.sh stays under 500 lines. No Makefile variable or env var exists beyond `FLATCC_ELF`.
- **D1.** Every Other files row is done.

**Orchestrator gates.**
- **G1.** In the container: `make test` (fail 0, `sys.test.mjs` unchanged and passing), then `sh tests/makefile-test.sh` (all ok).
- **G2.** The AC11 command passes.
- **G3.** `tools/flat-test/smoke.sh` still passes 7/7 with the new flags (its `init.c` has globals, so G accepts it).
- **G4 (OQ6).** Re-run the earlier sp probe harness with the fixed sys.h. It reports `sp&15`: if that is 0 or 8, record "no realign" in m6 notes; otherwise add `andi sp,sp,-16` and rerun G2.
- **G5.** `make size` is unchanged from the base commit.

## Out of Scope
- Packing programs into an initramfs, `/init`, and booting our own kernel with them (#52).
- `init` and the shell (#52, #53). Per-program stack sizes.
- C extension builds (M7). The `-march` default is revisited there.
- Moving `sys.test.mjs` onto flatcc.sh ELF mode. It keeps its own equal flags; a later tidy-up can switch it.
- Stripping or compressing `.flt` files (`-z`). This is a size candidate for M7, to be logged in `docs/notes/size-candidates.md`.
- Fixing the kernel or elf2flt for empty GOTs (deferred-hardening note: an upstream report could be filed).

## Review tier
`standard`: it changes the build path every user program goes through, and the `_start` every program runs.

## Size impact
- **`linux.html`: 0 B.** Nothing ships until #52.
- **Emulator (12,288 B budget): 0 B (0%).**
- **User programs (60 KiB budget):**
  - `hello.flt` is 240 B today, but that file does not load (F1).
  - The GOT call adds about 8 B of code and a 4 B entry, plus the padding elf2flt's script puts around a non-empty GOT. The estimate is 260 to 320 B; the implementer reports the measured figure.
  - The stack and build date are header fields: 0 B.
  - `-march=rv32ima` costs about 25% of `.text` against RVC in larger programs (0 B for hello, verified). That is the price of the emulator having no C extension until M7.
- **Cut first if tight:** the per-program GOT cost cannot be avoided while the loader needs a GOT. After that comes `-z` compression of `.flt` files (M7 candidate). The `andi` stays out unless G4 says otherwise.

Memory used:
- `proc-20261121-elf2flt-riscv-relocs` (flags, forced GOT, `-mno-relax`);
- `proc-20261121-makefile-container-wrapper` (`$(RUN)`, `##` help);
- `proc-20261121-size-first-dev-loop` (Size impact);
- `proc-20261121-implementer-docker-hook-and-size-measure` (the orchestrator runs the container suite);
- shared `proc-20260902-must-redden-clause-needs-verified-mutant-attribution`.
