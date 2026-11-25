# 0061 Version 3, part 4: smaller and reproducible flat programs (tools/flatcc.sh)

## Summary
One idea in `tools/flatcc.sh`: make the flat programs smaller and reproducible. It has two parts, and they ship together.
1. **The unwind flags.** Add `-fno-asynchronous-unwind-tables -fno-unwind-tables`, the same pair the kernel passes (`arch/riscv/Makefile:103`, verified live). The Buildroot gcc turns both tables on by default, so every program carries an `.eh_frame` that nothing reads. elf2flt keeps it in the data segment.
2. **Zero the elf2flt gap.** elf2flt aligns `.data` to 0x20, never writes the padding between the end of `.text` and `data_start`, and fills it from un-zeroed heap memory. With the flags alone, AC5 (two builds byte-identical) fails. Even the shipped `sh.flt` then differs by 2 B between runs, so `linux.html` is not reproducible.
- **Measured (implementer prototype, container).**

  | Variant | `linux.html` | Change from 303,364 | Note |
  | --- | ---: | ---: | --- |
  | flags only | 303,255 | -109 | not reproducible |
  | flags and zeroing | 303,220 | -144 | userland tests 28 pass, 0 fail |
  | zeroing only | 303,371 | +7 | recorded in R1 |

  The flags change only the `.flt` data segment. The six packed programs drop from 3,992 to 3,640 B raw. Every other flag candidate gives byte-identical `.flt` files (R1). The kernel has nothing fragment-only or Makefile-only left to cut (R2).
- **Keep rule K (spec 0060) is measured against 303,364 B; the expected value is 303,220 B.** If K fails, the whole change and its tests are reverted and the result is recorded.
- **Revision.** This revises the first version of 0061 after the implementer found the AC5 gap.

## Assumptions & Open Questions
Defaults are applied to every question. The orchestrator may overturn any of them before red.
1. **OQ1: both flags [default: keep both].** Both tables are `[enabled]` by default (verified live). The pair matches the kernel, and flags ship no bytes. If red shows one flag is enough, record it and keep both anyway.
2. **OQ2: zeroing needs the flags [default: one slice].** The zeroing is what keeps AC5 and reproducibility with the flags, so it is not optional. Zeroing alone is +7 B, and it is only a measurement, not a candidate.
3. **OQ3: a null result [default: revert and record].** If K fails, revert `flatcc.sh` and the three tests, and record the figures in `m7.md` and `size-candidates.md`.
4. **OQ4: stale `build/userland/dmesg.elf` [no action].** There is no `userland/dmesg.c`; it is a leftover build output. Flagged only.
5. **OQ5: path [hook].** The write hook blocks the m5 worktree, so this file is in the main checkout. The orchestrator moves it into m5 (branch m7).
6. **A1: no other unwritten region [ASSUMPTION].** `relocStart == dataEnd` (AC2), so there is no gap after the data. The text-to-data gap is the only one known. K(e), two identical full builds, is the check that would catch another one.
7. **A2: nothing reads `.eh_frame` [ASSUMPTION].** The programs link with `-nostdlib` and no libgcc, and the probe shows `Reloc Count 0x0` for every program. The boot test is the run-time gate (measured: 5 of 5).

## Data Model Delta
There is no persistent data, access control, audit trail, migration or pin registry. Every input is a build-time file the owner controls.

### D1. The bytes (verified live, HEAD 8e7a16e)
| Program | `.flt` now | `.eh_frame` | `.flt` with the flags | `.text` | text end (file) | `data_start` | Gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| init | 368 | 0x28 | 328 | 0xb0 | 0xf0 | 0x100 | 16 B |
| sh | 1,992 | 0x98 | 1,840 | 0x658 | 0x698 | 0x6a0 | 8 B |
| cat | 440 | 0x28 | 400 | 0xf4 | 0x134 | 0x140 | 12 B |
| ls | 504 | 0x28 | 464 | 0x140 | 0x180 | 0x180 | 0 |
| mkdir, rm | 344 each | 0x28 | 304 each | 0xa0 | 0xe0 | 0xe0 | 0 |
| **packed** | **3,992** | | **3,640** | | | | |

`hello` is not packed. Its gap is 24 B with the flags (implementer).

- `.eh_frame` sits after `.data` in the data segment (verified live, `readelf -l`). So the flags move neither the text nor `data_start`, and the gaps are the same before and after them.
- `initramfs.cpio` goes from 5,632 to 5,120 B (measured). kbuild pads the archive to 512 B blocks, so it goes from 11 blocks to 10.
- `make size`'s user-programs row (in the file) goes from 1,424 to 1,294 B (measured).

### D2. The design (tools/flatcc.sh, implementer; one commit)
- **Flags.** Both go in the shared list `B`, so the flat build and the `FLATCC_ELF=1` build stay one code. The header gets one why-entry in the existing per-flag style. It says:
  - gcc's default emits `.eh_frame`;
  - a freestanding program never reads it;
  - elf2flt keeps it in the data segment;
  - this is the kernel's pair;
  - the measured figure.
- **Zeroing: firm design.**
  1. *Where.* On the flat path only, after the `flthdr` check. It reuses the GOT guard's existing header read (`od ... -j12 -N12`), which already gives `data_start` as `$1`, so there is no second read. It runs before the GOT walk.
  2. *data_start.* The big-endian word at offset 12. The uapi `struct flat_hdr` is magic, then rev, entry, data_start (12), data_end, bss_end, and so on. The header is 64 B (0x40).
  3. *Text end.* `te = 0x40 + size of the section named exactly .text in $out.gdb`. Two facts make this valid.
     - `.text` starts at address 0 (elf2flt.ld line 252; every program's `.text` is at `00000000`, verified live).
     - A `.flt` file offset is the ELF address plus 0x40, also verified live:
       - `flthdr` Entry 0x44 is `_start` at address 4 (after the script's `. = . + 4`) plus 0x40, which is AC2's rule;
       - init's Data Start 0x100 is `.data` at 0xc0 plus 0x40;
       - sh's 0x6a0 is 0x660 plus 0x40.

     The row is matched by its name field, never by `.rela.text` or position.
  4. *readelf.* The fixed name `riscv32-buildroot-linux-uclibc-readelf`, the same toolchain prefix as the defaults of `CC` and `FLTHDR`, with no new override variable. `${CC%gcc}readelf` is rejected because it follows `FLATCC_CC`, which in the tests is a stub, so the name would point at no tool. readelf only reads section headers, so the fixed tool works whatever compiler made the ELF.
  5. *The stub case.* No `$out.gdb` means skip the zeroing. The GOT-guard tests' stub compiler writes only the `.flt`. A real build always has the `.gdb`, and U2 fails if one is ever missing.
  6. *No gap* (`data_start == te`: ls, mkdir, rm): write nothing. `data_start < te` is not checked: the linker script places `.data` after `.text`, so it cannot happen.
  7. *How.* Overwrite `[te, data_start)` with zero bytes in place. The file's length does not change, and the form is the implementer's choice.
- **Comments and docs.**
  - The `SOURCE_DATE_EPOCH` paragraph in `flatcc.sh` gains one sentence: elf2flt leaves the alignment gap unwritten, so it is zeroed for byte-identical builds.
  - `userland/sys.h` line 184: drop the "its .eh_frame entry" wording and keep the 60 to 120 B history.
  - `userland/README.md` line 21: name the flags.
- **Unchanged:** `emulator/*`, `dts/*`, `web/*`, `kernel/*`, `userland/Makefile`, `userland/*.c`.
- **Orchestrator docs.**
  - `docs/SIZE.md`: one row.
  - `docs/size-tricks.md`: two entries, the flags and the zeroed gap.
  - `size-candidates.md`: mark #55's unwind line DONE, and add the R1 and R2 rejects.
  - `m7.md`: a section with D1, C1's record, R1 and R2.
  - Grep current-state documents for the old figures (`1,992`, `3,992`, `5,632`, `1,424`, `303,364`) before editing them (shared memory `proc-20260903-figure-correction-must-grep-every-occurrence-not-just-remeasure`).

## Acceptance Criteria (GIVEN/WHEN/THEN)
- **How builds run.** On the Windows host, `make` runs in the container (memory `proc-20261121-makefile-container-wrapper`):
  `MSYS_NO_PATHCONV=1 docker run --rm -e LHTML_IN_CONTAINER=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools make <target>`
- **Keep rule K.** Keep the change only if all of these hold:
  - (a) `linux.html` is at least 1 B below 303,364 B (expected 303,220);
  - (b) `KERNEL_BOOT=1` kernel-boot passes 5 of 5: `# `, echo, pipes, redirects, respawn;
  - (c) the first prompt is within 5,963,776 ± 131,072 steps (measured 5,963,776; the last prompt, 11,010,048, is recorded and does not gate);
  - (d) all of `tests/userland.test.mjs` passes;
  - (e) two consecutive full builds give a byte-identical `linux.html`.

  If any fails, revert and record (OQ3).

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| M0 | **Baseline.** GIVEN HEAD 8e7a16e (nothing that ships has changed since 0060: verified live). WHEN built and measured. THEN:<br>- the `.flt` files match D1's "now" column;<br>- `initramfs.cpio` is 5,632 B;<br>- the Image is 1,004,824 B raw (795,787 non-zero);<br>- `linux.html` is 303,364 B;<br>- the prompts are at 5,963,776 / 11,141,120 steps.<br>Any difference: stop and report it. | 0 |
| U1a | **No unwind tables from `make userland`.** GIVEN the shared build tree (`builtTree`). THEN no program's `<p>.flt.gdb` or `<p>.elf` has an `.eh_frame` or `.eh_frame_hdr` section. Red at HEAD (verified live). | 1 new |
| U1b | **No unwind tables from a direct `flatcc.sh` call.** GIVEN `userland/hello.c`. WHEN it is built by `sh tools/flatcc.sh -Os -o <tmp>/hello.flt`, and by the same command with `FLATCC_ELF=1`, with no other flags. THEN neither `hello.flt.gdb` nor `hello.elf` has those sections. | 1 new |
| U2 | **The text-to-data gap is zero, and the text is the ELF's text.** GIVEN the shared build tree. For every program: `te` = 0x40 plus the size of `.text` in `<p>.flt.gdb`, and `ds` = the big-endian word at offset 12 of `<p>.flt`, both computed independently of `flatcc.sh` (as `gotWalk` is). THEN `te <= ds`, every byte in `[te, ds)` is 0, and bytes `[0x40, te)` equal the bytes of `.text` in `<p>.flt.gdb`. elf2flt leaves code alone in GOT-PIC mode, so that last part holds at HEAD; the test-writer confirms it. Red at HEAD: the gaps of init (16 B), sh (8 B) and cat (12 B) hold heap bytes. | 1 new |
| C1 | **Measure and keep or reject.** GIVEN M0 plus D2. WHEN the M0 commands run, then a second full build. THEN the record holds:<br>- each `.flt` size (D1's right-hand column);<br>- each `.text` size (unchanged);<br>- `initramfs.cpio` (expected 5,120);<br>- the Image raw size and non-zero bytes;<br>- the `make size` total (expected 303,220) and its kernel and user-programs rows (expected 1,294);<br>- both prompt counts;<br>- the sha256 of `linux.html` from both builds (K(e)).<br>Apply K. | 0 |
| E1 | **Existing gates on the final state.** THEN all of these pass:<br>- `tests/userland.test.mjs` in full: AC1 (no RVC), AC2 (header), AC3 (the GOT walk for every program), AC4, **AC5 (two `hello.flt` builds byte-identical)**, the budget test, every GOT-guard stub case, and AC6 to AC9. Run the file twice, because AC5's failure mode was intermittent.<br>- `kernel/test-build.sh` with fakes;<br>- `make test` with fail 0;<br>- `make size` with exit 0;<br>- `node tools/netcheck.js linux.html`, clean. | 0 (existing) |
| R1 | **Userland rejects, recorded and not applied** (verified live: byte-identical `.flt` totals of 3,992 B, or 3,640 B with the flags):<br>- `-ffunction-sections -fdata-sections -Wl,--gc-sections`: one file per program and `static inline` helpers, so nothing is left to collect;<br>- `-Wl,--build-id=none`: no build-id is passed, so there is no note section;<br>- `-fno-ident`: `.comment` is not allocated, and elf2flt.ld line 431 places it at 0, outside `flatmem`;<br>- `-Oz`: identical output, and `-Os` stays required for `vfork`.<br>Zeroing without the flags measured +7 B (303,371); it is recorded as a measurement only. | 0 |
| R2 | **Kernel, recorded.** Two findings:<br>- The unwind pair is already passed (`arch/riscv/Makefile:103`).<br>- The 84 B allocated `.notes` section ships in `Image`. It holds the 20 B SHA-1 `NT_GNU_BUILD_ID` from `LDFLAGS_vmlinux += --build-id=sha1` (`Makefile:1142`). That flag comes after `KBUILD_LDFLAGS` in the link, and setting `LDFLAGS_vmlinux` on the command line would wipe `--gc-sections` too. So removing it needs a kernel patch, which is out of scope (at most about 25 B). | 0 |

**Must-redden** (each mutant is traced to the case that kills it)
| Mutant | Killed by | Not killed by |
| --- | --- | --- |
| no flags | U1a, U1b | U2 |
| flags only on the elf2flt line (not in `B`) | U1a's `.elf` half; U1b's `FLATCC_ELF=1` build | the `.flt.gdb` halves |
| flags only on the `FLATCC_ELF=1` line | U1a's `.flt.gdb` half; U1b's flat build | the `.elf` halves |
| flags in `userland/Makefile` CFLAGS | U1b | U1a (it builds through the Makefile) |
| only one of the two flags | expected U1a and U1b (both tables are on by default). The test-writer runs both single-flag mutants during red. If one flag alone suffices, record the row as "not a kill target" (OQ1) | |
| no zeroing | U2 (init, sh, cat); AC5 intermittently | U1 |
| `te` without the 0x40 (zeroes the last 64 B of code) | U2's text-equality part; K(b) | U2's zero part |
| `te` from `.rela.text`'s size | U2's text-equality part (init's `.rela.text` is 0x60, under `.text`'s 0xb0) | U2's zero part |
| `ds` read from offset 16 (`data_end`): zeroes the GOT | the GOT walk refuses the build, so U1, U2 and AC3 fail | |
| no `$out.gdb` check | the accepted GOT-guard stub cases (readelf fails under `set -e`) | U2 |
| `${CC%gcc}readelf` | the same stub cases, only if the `.gdb` check is also missing; otherwise not a defect | |
| kept without saving bytes, or not reproducible | K(a) and K(e) in C1's record | any test |

**Pins.** None. U1 asserts that a section is absent from the build output, and U2 asserts the values of output bytes. Both are behaviour of the tool's output, not source text or a list, and a size test would see neither property. **Planned tests: 3 new (U1a, U1b, U2), 0 edited.** All three are red at HEAD. If a test needs readelf, it uses `riscv32-buildroot-linux-uclibc-readelf`, gated like the file's `nm`; parsing the ELF in JS is also fine.

## Out of Scope
- `-march=rv32imac` for userland: the emulator has no C extension (`kernel/config.fragment` line 22), and AC1 asserts there is no RVC.
- Any kernel patch (R2); KCFLAGS probes such as `-Oz`; emulator, DTS, `web/` or CM changes; a multi-call binary (size-candidates #55).
- Patching elf2flt itself to zero its buffer: the toolchain layer is a 30-minute rebuild, and the cause is outside our tree.
- Removing the stale `build/userland/dmesg.elf` (OQ4).

## Review tier
`standard`: it changes the build flags and rewrites bytes of every shipped program, next to the GOT and data layout the loader checks.

## Size impact
- **Programs:**
  - -352 B raw over the six packed `.flt` files (verified live);
  - `initramfs.cpio` 5,632 to 5,120 B (measured);
  - user-programs row 1,424 to 1,294 B in the file (measured).
- **`linux.html`:** expected 303,364 to 303,220 B (-144, the prototype's measurement); the flags alone give -109.
- **Emulator:** 0 of 12,288 B (0%). **Runtime:** first prompt unchanged at 5,963,776 steps (measured).
- **Cut first:** nothing is left in this scope. Next come the KCFLAGS probe (0059 rank 5), then the Goldfish TTY (rank 2).

## Results (measured 2026-11-24, implementer)
**Kept.** K holds on all five parts: `linux.html` is 303,220 B, 144 B below 303,364 B and equal to the prototype's figure. Code commit `43d1fc6`. M0 was not rebuilt here; its figures are spec 0060's results (Image sha256 `3b58695b739a6095...`).

### C1 record
Each build removed `build/userland`, then ran `make kernel` and `make size` in the container. Both rebuilt the programs, `usr/initramfs_data.cpio` and `vmlinux`.

| Program | `.flt` | `.text` |
| --- | ---: | ---: |
| init | 328 | 0xb0 |
| sh | 1,840 | 0x658 |
| cat | 400 | 0xf4 |
| ls | 464 | 0x140 |
| mkdir, rm | 304 each | 0xa0 |
| hello (not packed) | 264 | 0x68 |
| **packed** | **3,640** | |

- `initramfs.cpio` 5,120 B (10 blocks).
- Image 1,004,824 B raw (unchanged, padded), 795,609 non-zero (-178), sha256 `5ecaf80be7b6b5df...`.
- `make size` exit 0, total 303,220. Rows (raw / alone / in file): kernel 999,704 / 288,570 / 290,729 (in file -14); user programs 5,120 / 1,460 / 1,294 (in file -130); dtb, emulator, inspector and the page unchanged.
- K(e): both builds give `linux.html` sha256 `65da42d1c260a9bb67491e2402f0db3ca64096da4c34303fd4882a816048ccd6`, and the same Image and `.flt` hashes.
- K(b), K(c): `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` 5 of 5. First prompt 5,963,776 steps (unchanged), last prompt 11,010,048 (M0 11,141,120; recorded, does not gate).

### E1 (implementer's part)
- `tests/userland.test.mjs` run twice in the container: 30 tests, 29 pass, 0 fail, 1 opt-in skip (AC11) both times, with U1a, U1b, U2 and AC5 passing.
- `node tools/netcheck.js linux.html` exits 0.
- `kernel/test-build.sh` and `make test` are the orchestrator's run.
