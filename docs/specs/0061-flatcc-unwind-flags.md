# 0061 Version 3, part 4: drop the unwind tables from the flat programs (tools/flatcc.sh)

## Summary
`tools/flatcc.sh` gets two more compile flags: `-fno-asynchronous-unwind-tables -fno-unwind-tables`. They are the same pair the kernel already passes (`arch/riscv/Makefile:103`, verified live). The Buildroot gcc turns both tables on by default, so every user program carries an `.eh_frame` that nothing reads: no libgcc, no unwinder, no C++. elf2flt's script keeps it (`KEEP(*(.eh_frame))`) in the data segment, after the GOT and `.data`.
- **Measured before speccing.** The orchestrator ran a probe at HEAD 8e7a16e. It is the source of every "verified live" figure below.
  - Only this pair changes a `.flt`. The six packed programs drop from 3,992 to 3,640 B raw (-352 B).
  - Every other candidate in the dispatch gives byte-identical `.flt` files. They are recorded as measured rejects (R1). The kernel has nothing fragment-only or Makefile-only left to cut here (R2).
- **One change, one keep or reject decision.** Rule K (from spec 0060) applies: the change is kept only if `linux.html` gets at least 1 B smaller and the boot gates hold. Otherwise it is reverted, together with its test, and recorded.
- **No decomposition.** It is one flag line plus one test.

## Assumptions & Open Questions
Defaults are applied to every question. The orchestrator may overturn any of them before red.
1. **OQ1: keep both flags, even if one turns out to be enough [default: both].** Both are `[enabled]` by default in this toolchain (verified live: `gcc -Os -Q --help=common`). The pair matches the kernel's convention, and flags cost no shipped bytes. If red shows that one flag alone removes `.eh_frame`, record it and keep both anyway.
2. **OQ2: `hello` [default: it gets the flags too].** It is built but not packed (`userland/initramfs.list` has no `hello`), so it changes no shipped byte. It is the fixture of AC2, AC5 and U1b, and its `.flt` should drop from 304 to 264 B.
3. **OQ3: a null result [default: revert and record].** The kernel stream is compressed by CM. Spec 0060's C1 removed 284 non-zero bytes and still came out 35 B larger, so a smaller raw input does not guarantee a smaller file. If K fails:
   - revert `flatcc.sh` and U1 (the test-writer removes U1);
   - record the figures in `m7.md` and `size-candidates.md`;
   - report that the dispatch's size goal was not met.
4. **OQ4: a stale `build/userland/dmesg.elf` [observed, no action].** The probe's `size -A` listed it, but there is no `userland/dmesg.c`. It is a leftover build output that nothing packs and no test reads. A clean `make userland` does not make it. Flagged only.
5. **OQ5: the spec's path [hook].** The write hook blocked the m5 worktree path, so this file is in the main checkout at `docs/specs/0061-flatcc-unwind-flags.md`. The orchestrator moves it into the m5 worktree (branch m7).
6. **A1: the code is unchanged [ASSUMPTION, recorded].** On RISC-V these flags only stop gcc from emitting CFI. `.text` should keep its size in every program (verified live baseline: init 0xb0, sh 0x658, cat 0xf4, ls 0x140, mkdir and rm 0xa0). C1 records the `.text` sizes. If any differs, record it; the boot and step gates still decide.
7. **A2: nothing reads `.eh_frame` [ASSUMPTION].**
   - The programs link with `-nostdlib` and use no libgcc.
   - There is no `__EH_FRAME_BEGIN__` or `__register_frame` user.
   - The probe shows `Reloc Count: 0x0` for every program, so the loader never patched it.
   - The kernel-boot test is the run-time gate.

## Data Model Delta
There is no persistent data, access control, audit trail or migration. Every input is a build-time file the owner controls, so no value crosses a trust boundary. `PROJECT.md` names no pin registry, and the slice adds no baselined unit.

### D1. Where the bytes are (verified live, HEAD 8e7a16e)
| Program | `.flt` now | `.eh_frame` | `.flt` with the flags | Delta |
| --- | ---: | ---: | ---: | ---: |
| init | 368 | 0x28 | 328 | -40 |
| sh | 1,992 | 0x98 | 1,840 | -152 |
| cat | 440 | 0x28 | 400 | -40 |
| ls | 504 | 0x28 | 464 | -40 |
| mkdir | 344 | 0x28 | 304 | -40 |
| rm | 344 | 0x28 | 304 | -40 |
| **packed total** | **3,992** | | **3,640** | **-352** |

- **The deltas are exact.** Each delta equals that program's `.eh_frame` size. `.eh_frame` sits in the data segment (`readelf -l`: segment 02 is `.data .eh_frame .bss`), after the GOT's `LONG(-1)` terminator (elf2flt.ld lines 295 to 304, 388). So removing it moves neither text nor the GOT. It lowers `data_end` and `bss_end` and the reloc table's offset.
- **The archive.** `initramfs.cpio` is 5,632 B now (verified live). Every `.flt` size is a multiple of 4, so the newc padding does not change, and the archive should become 5,280 B.

### D2. The change (one commit, implementer)
| File | Change |
| --- | --- |
| `tools/flatcc.sh` | Both flags go in the shared flag list `B`, which the flat path and the `FLATCC_ELF=1` path both use. That keeps the file's rule: "the code tested there is the code that gets flattened". The header gains one why-entry in the existing per-flag style. It says: gcc's default emits `.eh_frame`; nothing in a freestanding program reads it; elf2flt keeps it in the data segment; this is the pair `arch/riscv/Makefile` uses; and the measured figure, written `-352 B over the six packed programs, linux.html -M B (spec 0061)`. |
| `userland/sys.h` (comment only, line 184) | Do not say that an out-of-line copy costs "its .eh_frame entry" any more. Keep the measured 60 to 120 B rationale as history. |
| `userland/README.md` | The flag-list sentence (line 21) names the unwind flags. |
| any `emulator/*`, `dts/*`, `web/*`, `kernel/*`, `userland/Makefile`, `userland/*.c` | unchanged |

- **Atomicity.** The flag line, its comment and the figure are one commit. The test is the test-writer's commit (red), and the docs are the orchestrator's commit. If K fails, both code commits are reverted before anything is pushed (OQ3).
- **Figures in documents.** When the orchestrator writes the new `.flt` and total figures, it greps every current-state document for the old ones (`1,992`, `3,992`, `5,632`, `303,364`). Historical milestone notes stay as they are (shared memory `proc-20260903-figure-correction-must-grep-every-occurrence-not-just-remeasure`).
- **Docs (orchestrator):**
  - `docs/SIZE.md`: one row;
  - `docs/size-tricks.md`: one entry;
  - `docs/notes/size-candidates.md`: mark #55's unwind line DONE with the measured figure, and add the R1 and R2 rejects;
  - `docs/notes/m7.md`: a section "Spec 0061 flatcc unwind flags" with the D1 table, C1's row, R1 and R2.

## Acceptance Criteria (GIVEN/WHEN/THEN)
- **How builds run.** On the Windows host, `make` runs in the container (memory `proc-20261121-makefile-container-wrapper`):
  `MSYS_NO_PATHCONV=1 docker run --rm -e LHTML_IN_CONTAINER=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools make <target>`
- **Keep rule K (spec 0060, unchanged).** The change is kept only if all of these hold:
  - (a) `linux.html` is at least 1 B smaller than 303,364 B;
  - (b) `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` passes 5 of 5: boot to `# `, then echo, pipes, redirects and init's respawn;
  - (c) the first prompt is within 5,963,776 ± 131,072 steps;
  - (d) every existing `tests/userland.test.mjs` test passes.

  If any fails, revert and record (OQ3).

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| M0 | **Baseline.** GIVEN HEAD 8e7a16e with a clean tree. Nothing that ships has changed since spec 0060's figures (verified live: `git log 1e42cc3..8e7a16e` over `tools`, `userland`, `kernel`, `emulator`, `web` and `Makefile` is empty). WHEN `make userland`, `make kernel` and `make size` run and the boot test runs. THEN the `.flt` sizes match D1's "now" column and `initramfs.cpio` is 5,632 B. The Image is 1,004,824 B raw (795,787 non-zero), `linux.html` is 303,364 B, and the prompts are at 5,963,776 / 11,141,120 steps. If any figure differs, stop and report it. | 0 |
| U1a | **No unwind tables in what `make userland` builds.** GIVEN the build tree the existing tests share (`builtTree`). WHEN every program it builds is read. THEN for each program, neither `<p>.flt.gdb` nor `<p>.elf` has a section named `.eh_frame` or `.eh_frame_hdr`. Red at HEAD: every `.flt.gdb` and every `.elf` has a 40 B or larger `.eh_frame` (verified live). | 1 new |
| U1b | **No unwind tables when `flatcc.sh` is called directly.** GIVEN `userland/hello.c`. WHEN it is built by `sh tools/flatcc.sh -Os -o <tmp>/hello.flt` and by `FLATCC_ELF=1 sh tools/flatcc.sh -Os -o <tmp>/hello.elf`, with no other flags. THEN neither `hello.flt.gdb` nor `hello.elf` has an `.eh_frame` or `.eh_frame_hdr` section. This proves the flags live in `flatcc.sh` itself, not in a caller's CFLAGS. | 1 new |
| C1 | **Measure and keep or reject.** GIVEN M0 plus D2. WHEN the M0 commands run again. THEN the record holds all of these:<br>- each `.flt` size (expected: D1's right-hand column; hello 264);<br>- the `.text` size of each program (A1);<br>- the `initramfs.cpio` size (expected 5,280);<br>- the Image raw size and non-zero bytes;<br>- the `make size` total and kernel row;<br>- the first and last prompt steps.<br>Apply rule K. Expected: `linux.html` -60 to -250 B. | 0 |
| E1 | **Existing gates hold on the final state.** THEN all of these pass:<br>- `tests/userland.test.mjs`: AC1 (no RVC bit), AC2 (header: rev 4, GOT-PIC, stack 0x2000, date 0, entry), AC3 (the GOT walk for every program), AC4, AC5 (two builds byte-identical, date 0), the budget test, every GOT-guard case, and AC6 to AC9;<br>- `kernel/test-build.sh` with fakes;<br>- `make test` with fail 0;<br>- `make size` with exit 0;<br>- `node tools/netcheck.js linux.html`, clean. | 0 (existing) |
| R1 | **Userland rejects, recorded and not applied.** These candidates are not applied; each is recorded with its reason. Verified live: each gave byte-identical `.flt` files for all six programs (total 3,992 B; with the unwind pair also applied, the total is 3,640 B, so none adds anything to it):<br>- `-ffunction-sections -fdata-sections -Wl,--gc-sections`: each program is one file, and its helpers are `static inline`, so nothing unreferenced is left to collect;<br>- `-Wl,--build-id=none`: the driver spec passes no `--build-id`, and the `.flt.gdb` has no note section;<br>- `-fno-ident`: `.comment` is not allocated, and elf2flt.ld line 431 places it at 0, outside `flatmem`;<br>- `-Oz`: identical output, and `-Os` stays required for `vfork` (`userland/Makefile`). | 0 |
| R2 | **Kernel side, recorded.** THEN `m7.md` records two findings:<br>- The kernel already passes the unwind pair (`arch/riscv/Makefile:103`), so the kernel has no unwind cut to make.<br>- `vmlinux` has an 84 B allocated `.notes` section, which ships in `Image`. It holds the 20 B SHA-1 `NT_GNU_BUILD_ID` from `LDFLAGS_vmlinux += --build-id=sha1` (`Makefile:1142`). `link-vmlinux.sh` puts `LDFLAGS_vmlinux` after `KBUILD_LDFLAGS`, so an earlier `--build-id=none` loses. Setting `LDFLAGS_vmlinux` on the make command line would replace the whole variable, `--gc-sections` included. So it cannot be dropped through the fragment or the make command line: it needs a kernel patch, which is out of scope. Expected value: at most about 25 B. | 0 |

**Must-redden** (each mutant is traced to the case that kills it)
| Mutant | Killed by | Not killed by |
| --- | --- | --- |
| the flags are not added | U1a (every `.flt.gdb` and `.elf`) and U1b (both modes) | |
| the flags go only on the elf2flt line (line 52), not in `B` | U1a's `.elf` half; U1b's `FLATCC_ELF=1` build | U1a's and U1b's `.flt.gdb` halves |
| the flags go only on the `FLATCC_ELF=1` exec line | U1a's `.flt.gdb` half; U1b's flat build | the `.elf` halves |
| the flags go in `userland/Makefile` CFLAGS instead of `flatcc.sh` | U1b only (it calls `flatcc.sh` without the Makefile) | U1a (it builds through the Makefile) |
| only one of the two flags | expected U1a and U1b, since both tables are on by default (OQ1). The test-writer runs both single-flag mutants during red and records the outcome. If one flag alone removes `.eh_frame`, that mutant is not a defect (OQ1), and the row is recorded as "not a kill target" | |
| the flags drop something the loader needs | E1: AC2 and AC3 (header and GOT walk); K(b): the boot | U1 |
| kept although `linux.html` did not shrink | K(a): C1's record | any test |

**Pins.** U1 asserts that a named section is absent from the build's output files. That is what the tool produces, not its source text, a list or a count. A size assertion would observe the same property only through figures that change with every program edit. **Planned tests: 2 new (U1a, U1b), 0 edited.** U1 is red at HEAD (verified live). If U1 needs `readelf`, it uses `riscv32-buildroot-linux-uclibc-readelf`, gated like the file's `nm`; the test-writer may parse the ELF section table in JS instead.

## Out of Scope
- `-march=rv32imac` for userland: the emulator has no C extension yet (`kernel/config.fragment` line 22), and AC1 asserts there is no RVC.
- A kernel patch for the build-id note or anything else (R2); KCFLAGS probes such as `-Oz` (spec 0059 rank 5); any emulator, DTS, `web/` or CM change.
- One multi-call binary in place of the tools (size-candidates #55, about 800 B): it changes the program layout, not flags.
- Removing the stale `build/userland/dmesg.elf` (OQ4).

## Review tier
`standard`: it changes the build flags of every shipped program and moves the data layout of each `.flt`, and the GOT guard and the loader depend on that layout.

## Size impact
- **Programs:** -352 B raw over the six packed `.flt` files (verified live); the archive should drop from 5,632 to 5,280 B.
- **`linux.html`:** expected -60 to -250 B, which would give 303,104 to 303,304 B. The six `.eh_frame` blobs are near-identical CIE and FDE records, so CM already compresses them well, and the in-file saving is well below 352 B. Only C1's measurement decides.
- **Emulator:** 0 of 12,288 B (0%). **Runtime:** expected the same step count, since `.text` is unchanged (A1); K(c) bounds it.
- **Cut first:** nothing is left in this scope. The next levers are the ones spec 0060 named: the KCFLAGS probe (rank 5), then the Goldfish TTY (rank 2).
