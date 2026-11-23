# 0054 Kernel size breakdown: subsystems, objects, symbols and printk strings (#60)

## Summary
The Milestone 7 baseline (spec 0053, `docs/SIZE.md`) shows the kernel is 975,523 B in the file, 197,283 B over its 778,240 B budget. It does not show *where* those bytes are. This slice adds a script that reads the kernel tree `make kernel` already built and writes one Markdown document with four tables: subsystems, the 30 largest objects, the 30 largest symbols, and the share taken by printk strings. The orchestrator then writes ten cut candidates with estimated savings into `docs/notes/m7.md`, measured from that document. No cut is made.
- **Where:** `kernel/breakdown.sh`, run by a new `make kernel-size` in the container with the `lhtml-kernel` volume (`$(RUN_K)`). It writes `build/kernel/breakdown.md` and prints the same bytes.
- **Inputs, read only:** `$KERNEL_BUILD/out` (default `/kbuild/out`): `vmlinux`, `vmlinux.a` (the thin archive of every `built-in.a` member), each `lib.a`, and `arch/riscv/boot/Image`.
- **Tested** without a kernel build by `kernel/test-breakdown.sh` on a small fixture tree. The fixture is real RV32 objects assembled with `.space`, so every size is known by construction. A `KERNEL_REAL_BUILD=1` block runs the script on the real volume.
- **Ships:** 0 B. `linux.html` stays byte-identical (G1).

## Assumptions & Open Questions
Each item is a default that was applied. The owner may object to any of them.
1. **Issue text [ASSUMPTION].** I have no shell, so I could not run `gh issue view 60`. The scope is the dispatch's summary of #60. The orchestrator should check the issue against this spec before red.
2. **Live facts about the 6.18 tree [ASSUMPTION; gate G0 before red].** I inferred these from 6.x kbuild and could not observe them:
   - `out/vmlinux.a` exists, and `ar t` on it lists every built-in object as a path relative to `out/`;
   - lib-y objects live in `out/lib/lib.a` and `out/arch/riscv/lib/lib.a`;
   - `vmlinux` has a symbol table (R3 of test-build.sh reads `System.map`, which comes from it).
   G0 lists the read-only commands that settle these. If any fails, return to the architect before red.
3. **Script in `kernel/`, not `tools/` [decision].** It reads only the kernel tree and follows `build.sh`'s conventions: `KERNEL_BUILD` override, output in `$HERE/../build/kernel/`, `LC_ALL=C`, cross prefix `riscv32-buildroot-linux-uclibc-`. The test copies it into a temp tree the same way `test-build.sh` does, so the repo's `build/` is never touched.
4. **Make target `kernel-size` [decision].** It runs `@$(RUN_K) kernel/breakdown.sh` (memory proc-20261121-makefile-container-wrapper), with a `## ` help line. It does not depend on `kernel`, because that build takes minutes. `size` does not depend on it either.
5. **Object sizes: Berkeley `size` of each linked object [decision].** text = allocated sections that are code or read-only, data = other allocated sections with contents, bss = allocated sections without contents. The Image column is text + data, because bss is not in the Image.
   - Objects counted: every member of `vmlinux.a` (built-in objects are linked whole), plus every member of any `lib.a` under `out/` that defines a global symbol whose name is also defined in `vmlinux` (`nm`). A lib.a member is linked only when something references it.
   - **Error, stated in the README and the notes:** these are sizes before linking. The `linker and padding` row = Image bytes − Σ object Image bytes. It holds section alignment gaps, linker-generated data (for example kallsyms, if it is on), objects linked outside `vmlinux.a` (`init/version-timestamp.o`), and minus any discarded input (`.exit.*`). That row makes the column add up to the Image exactly, so the error is shown, not hidden. A lib.a member whose global names are also defined elsewhere would be misclassified. I accept that error.
   - Rejected: a link map (`CONFIG_VMLINUX_MAP`). It needs `EXPERT=y`, which changes defaults and so the Image (the size impact must be none), and a config change is out of scope.
6. **Subsystem key [decision]:** the object's directory, cut to at most its first two components. So `init/main.o` → `init`, `kernel/time/timer.o` → `kernel/time`, `drivers/tty/serial/8250/x.o` → `drivers/tty`, and `arch/riscv/kernel/head.o` and `arch/riscv/lib/memcpy.o` → `arch/riscv`. An object with no directory → `.`. I chose one uniform rule over a list of subsystems.
7. **Symbols [decision]:** `nm --size-sort` of `vmlinux`, with sizes converted to decimal. Only these types count (a positive list): `T t D d R r G g W V`. That excludes `B b S s` (bss, 0 bytes in the Image) and anything else.
8. **printk string share [decision]: a lower and an upper bound, both from the Image's own bytes.** Split the Image at every NUL. A *record* is a maximal run of non-NUL bytes that ends at a NUL, so a run at end of file with no NUL is not a record.
   - **`printk with level`** (lower bound): a record whose first byte is 0x01 (KERN_SOH), whose second byte is one of `0`–`7` or `c`, and whose remaining bytes are all TAB, LF or 0x20–0x7e. These are the format strings that carry a `KERN_*` level: every `pr_*` and every `printk(KERN_…)`.
     - Missed: `printk()` with no level, the `dev_*` and `netdev_*` formats (their level is passed separately), panic and BUG texts, `__func__` and other string arguments, and a format the linker tail-merged into another string.
   - **`all strings`** (upper bound): the level records, plus every record of 8 or more bytes made only of TAB, LF or 0x20–0x7e. That includes non-printk text such as sysfs names, option strings and the programs' strings in the initramfs. A run of 8 printable bytes in code or data is also counted; that is rare in RV32 code, and it is part of this bound's error.
   - **Columns:**
     - Count: number of records.
     - Raw: Σ(record length + 1 for its NUL).
     - %: Raw against the Image.
     - Gzip marginal: gz(Image) − gz(Image with every counted record and its NUL cut out), where gz is GNU `gzip -9n`. This is the marginal method of spec 0053 OQ4, reused so the numbers compare with the size table.
     - % of gzip: the marginal against gz(Image).
   - The linker merges identical strings, so each one counts once, as it ships.
   - Rejected: a `CONFIG_PRINTK=n` rebuild. It is exact, but it is a config change and takes minutes. Settled decision #4 also keeps boot messages for the 1 MiB build, so this is a measurement only, never a cut.
9. **bloat-o-meter: not in this slice [decision].** It compares two builds. This slice has one build and makes no cut, so a two-build mode would be API surface for later (PROJECT.md). The first cut slice, which has a before and an after, decides how to run it.
10. **Top N = 30** for objects and symbols, from the issue. It is one constant in the script.
11. **Format [decision]:** Markdown, plain integers, `%` with one decimal (`printf "%.1f"` of 100 × value ÷ denominator), and `-` for "not applicable". Sorting is by the Image (or Size) column descending, then by name ascending in byte order. Note that `sort -rn` alone puts ties in reverse name order.
12. **The ten cut candidates are a docs deliverable (CD), not a test.** The orchestrator or implementer writes them from the real document. The reviewer checks them against CD's rules.

## Data Model Delta
There is no persistent data, access control or audit trail, and PROJECT.md names no pin registry or baselined unit.
- **Trust boundary:** every input is a local build artifact, read only. No number is read from a file as a number: each one is computed from the tree's bytes and from `size` and `nm`.
- **Atomicity:** `build/kernel/breakdown.md` is deleted first (as `build.sh` does with its outputs) and written once, after every measurement. A failed run leaves no file. Temporary files go to `mktemp`, never into `$KERNEL_BUILD` or the cwd.

| File | Change | Owner |
| --- | --- | --- |
| `kernel/breakdown.sh` (new) | the script (OQ3 to OQ11), with a header comment that states the method and its error | implementer |
| `Makefile` | the `kernel-size` target (`$(RUN_K) kernel/breakdown.sh`), the `## ` help line, `.PHONY` | implementer |
| `kernel/README.md` | a "Size breakdown" section: what it reads, the four tables, the method and error from OQ5 and OQ8, and `make kernel-size` | implementer |
| `kernel/test-breakdown.sh` (new) | D1 to D9 and DR1 | test-writer |
| `tests/makefile-test.sh` | M5 | test-writer |
| `tests/README.md` | the new test, and M5 | test-writer |
| `docs/notes/m7.md` | the "#60" section (CD) | orchestrator |
| `tools/`, `web/`, `emulator/`, `kernel/build.sh`, `config.fragment` | unchanged | — |

**The document's interface** (this is what tests parse and the notes paste; the strings are defined once as constants in the test):
- `# Kernel size breakdown`, then four sections in this order, each a `## ` heading, a blank line, a header row, a separator row and the rows.
- `## Subsystems`
  - header `| Subsystem | Objects | Text | Data | Bss | Image | % |`
  - separator `| --- | ---: | ---: | ---: | ---: | ---: | ---: |`
  - one row per key, sorted;
  - then `linker and padding` with `-` in Objects, Text, Data and Bss, Image = I − Σ object Image, and its %;
  - then `total`: Objects = number counted, Text, Data and Bss = sums, Image = I (the Image file's bytes), % = `100.0`.
- `## Objects (top 30)`
  - header `| Object | Text | Data | Bss | Image | % |`
  - separator `| --- | ---: | ---: | ---: | ---: | ---: |`
  - the object path is relative to `out/`.
- `## Symbols (top 30)`
  - header `| Symbol | Type | Size | % |`
  - separator `| --- | --- | ---: | ---: |`
- `## Strings`
  - header `| Strings | Count | Raw | % | Gzip marginal | % of gzip |`
  - separator `| --- | ---: | ---: | ---: | ---: | ---: |`
  - rows `printk with level`, then `all strings`.
- stdout is exactly the file's bytes.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Fixture F** (`kernel/test-breakdown.sh`; runs in the container; built once per run in a temp `KERNEL_BUILD`):
- **How it is built:**
  - objects assembled by the cross toolchain from `.S` sources whose sections are filled with `.space N` and whose symbols carry `.size`;
  - `vmlinux.a` and the two `lib.a` built from `out/` with `ar cDPrST`, the same thin-archive command kbuild uses;
  - `vmlinux` linked by the cross `ld` from `--whole-archive vmlinux.a` and the two `lib.a`;
  - `arch/riscv/boot/Image` is bytes the test writes (it need not be the objcopy of `vmlinux`).
- **Contents:**
  - at least 32 counted objects;
  - keys at depth 1 (`init/…`), depth 2 (`kernel/time/…`) and depth 4 (`drivers/tty/serial/8250/…`);
  - `arch/riscv/kernel/head.o` in `vmlinux.a` plus a referenced member of `arch/riscv/lib/lib.a`;
  - `lib/lib.a` with one referenced member (`used`) and one unreferenced member (`unused`);
  - one object whose bss is larger than every other object's Image bytes, while its own Image bytes are small;
  - two subsystem keys with equal Image sums, and two objects with equal Image bytes;
  - Σ object Image < I, so the linker row is positive.
- **Symbols:** at least 32 sized symbols of the allowed types, with T, t, D, d, R, r, W and V each present in the top 30. One `B` and one `b` symbol, each larger than every allowed symbol. A tie pair of equal size. Distinct sizes at ranks 30 and 31.
- **Image records**, among filler of seeded bytes 0x80–0xff split by NULs:
  - level records using levels `0`, `7` and `c`;
  - a short level record `\x01c\n`;
  - `\x01` `9` "bad level";
  - a level record holding a 0x80 byte;
  - a 7-byte and an 8-byte printable record;
  - a longer printable record;
  - a record `ABC\x01` `4` `x\n`;
  - a level record at end of file with no NUL.
  - Precondition, asserted: for each strings row, the marginal ≠ gz(the cut bytes alone).
- **Oracle:** every expected number comes from the fixture's construction constants and the test's own `gzip -9n`, never from running the cross `size` or `nm`.

**Shape**
- **D1 (1 test).** GIVEN F, WHEN `breakdown.sh` runs:
  - THEN it exits 0, and stdout equals `build/kernel/breakdown.md` byte for byte;
  - THEN the title, the four headings, the headers and the separators are exactly the interface, in order;
  - THEN Objects has 30 rows, Symbols 30 and Strings 2;
  - THEN in Subsystems, `linker and padding` is the second-to-last row and `total` the last.

**Subsystems**
- **D2 (1 test).** GIVEN F:
  - THEN each key row equals the sums over its fixture objects: Objects, Text, Data, Bss, and Image = Text + Data;
  - THEN the rows `init`, `kernel/time`, `drivers/tty` and `arch/riscv` exist, and `arch/riscv` holds both its objects;
  - THEN the `lib` row has `used` and not `unused`;
  - THEN the rows are sorted by Image descending, and the equal pair is in name order.
- **D3 (1 test).** GIVEN F:
  - THEN `total` has Objects = the number counted, and Text, Data and Bss = the sums;
  - THEN `total` Image = I, the Image file's size;
  - THEN `linker and padding` Image = I − Σ object Image (positive);
  - THEN every `%` = `printf "%.1f"` of 100 × Image ÷ I.

**Objects**
- **D4 (1 test).** GIVEN F:
  - THEN the rows are the 30 counted objects with the largest Image, sorted descending, with the equal pair in name order;
  - THEN each row's cells equal the fixture constants;
  - THEN the bss-heavy object is ranked by its Image bytes, not by its bss;
  - THEN `lib/unused`'s object never appears, and the `arch/riscv/lib` member does when its size ranks;
  - THEN every `%` is against I.

**Symbols**
- **D5 (1 test).** GIVEN F:
  - THEN the rows are the 30 largest symbols of types `T t D d R r G g W V`, with Size in decimal, sorted descending, and the tie pair in name order;
  - THEN neither the `B` nor the `b` symbol appears;
  - THEN each row's Type is its nm letter;
  - THEN every `%` is against I.

**Strings**
- **D6 (1 test, 2 rows).** GIVEN F:
  - THEN `printk with level` has Count and Raw equal to the level records (the levels `0`, `7` and `c`, the short record included);
  - THEN `all strings` covers those plus the printable records of 8 bytes or more (the 8-byte one, not the 7-byte one);
  - THEN `\x01` `9`…, the 0x80 record, `ABC\x01`… and the unterminated record count in neither row;
  - THEN %, Gzip marginal (the test cuts the records and their NULs out of its own copy of the Image) and % of gzip are as defined in OQ8.

**Failure and side effects**
- **D7 (1 test, 3 cases).** GIVEN F, each time with one of `vmlinux`, `vmlinux.a` or `arch/riscv/boot/Image` removed, and with a stale `breakdown.md` planted:
  - THEN the exit is non-zero (not a timeout);
  - THEN stderr names the missing path and `make kernel`;
  - THEN there is no `breakdown.md`.
- **D8 (1 test).** GIVEN F, with `build/kernel/Image`, `config`, `initramfs.cpio` and `build-time.txt` planted in the temp repo, WHEN the script runs from a fresh empty cwd:
  - THEN the SHA-256 of every file under `KERNEL_BUILD`, and the list of those files, are unchanged;
  - THEN the four planted files are byte-identical;
  - THEN the cwd is still empty.
- **D9 (1 test).** GIVEN F, run twice. THEN the two documents are byte-identical.

**Real tree (opt-in, `KERNEL_REAL_BUILD=1`; needs `make kernel` and `-v lhtml-kernel:/kbuild`; otherwise a `SKIP` line)**
- **DR1 (1 test).** WHEN the script runs on the real `KERNEL_BUILD` (copied script, temp output dir):
  - THEN it exits 0, and the document has the interface's shape with 30, 30 and 2 rows;
  - THEN every Objects path exists as a file under `out/`;
  - THEN `total` Image = `wc -c` of `out/arch/riscv/boot/Image`;
  - THEN the `usr` row's Image ≥ `wc -c` of `/work/build/kernel/initramfs.cpio` (the archive sits in `usr/initramfs_data.o`);
  - THEN `printk with level` Count > 0, which proves the KERN_SOH form on 6.18;
  - THEN `/work/build/kernel/Image` is byte-identical before and after.

**Make (`tests/makefile-test.sh`)**
- **M5 (2 checks).**
  - `make help` lists `kernel-size`.
  - On the host with the stub docker, `make kernel-size` is one run with `-v lhtml-kernel:/kbuild` of `linuxhtml-tools kernel/breakdown.sh`, with no ` -it `, and with no `kernel/build.sh`, no `make -C userland` and no `pack.js` in the log.

**Must-redden.** Each kill is traced to a case in its own AC (shared memory: proc-20260902-must-redden-clause-needs-verified-mutant-attribution).

| Mutant | Killed by | Survives |
| --- | --- | --- |
| key cut at 1 component (`drivers`) | D2 `drivers/tty`, `kernel/time` and `arch/riscv` rows | |
| key cut at 3 components (`drivers/tty/serial`) | D2 `drivers/tty` row | `init` and `kernel/time` rows |
| key includes the file name | D2 `init` row | |
| lib.a members ignored | D2 `lib` and `arch/riscv` rows; D3 totals | |
| every lib.a member counted | D2 `lib` row; D4 `unused` absent; D3 Objects | |
| only `lib/lib.a` searched | D2 `arch/riscv` row | D2 `lib` row |
| bss counted in Image | D4 bss-heavy rank; D2 its row; D3 | |
| `sort -rn` with ties reversed | D2 equal keys; D4 equal objects; D5 tie pair | |
| top 29 or 31 | D1 row counts; D4 rank 30/31 | |
| no truncation | D1 counts (32 or more objects and symbols) | |
| bss symbols kept | D5 (`B` and `b` are the largest) | |
| only uppercase types | D5 (`t`, `d`, `r` in the top 30) | |
| sizes left in hex | D5 | |
| linker row sign inverted | D3 (positive by construction) | |
| total Image = Σ objects | D3 | |
| % against Σ objects or gz | D3, D4, D5 | |
| SOH anywhere in the record | D6 `ABC\x01…` | |
| level set without `c` | D6 short record (in both rows) | |
| level set `[1-6]` or with `9` | D6 levels `0`/`7`, and the `9` record | |
| high bytes allowed | D6 0x80 record | |
| unterminated record counted | D6 end-of-file record | |
| NUL left out of Raw | D6 Raw | |
| threshold 7 or 9 | D6 7-byte or 8-byte record | |
| marginal = gz(cut bytes alone) | D6 (precondition) | |
| stale file kept on failure | D7 | |
| temp files in the tree or cwd | D8 | |
| output not deterministic | D9 | |
| stdout differs from the file | D1 | |
| wrong volume, `-it`, or a kernel build | M5 | |

**Planned tests:** D1 to D9, 9 tests (D6 has 2 rows, D7 3 cases). DR1, 1 opt-in test. M5, 2 shell checks.

**Pins.** The headers, separators, headings, the row names `linker and padding`, `total`, `printk with level` and `all strings`, N = 30 and the type list are the document's interface: the notes paste it and the tests parse it. They live once as constants at the top of `test-breakdown.sh`. Every number is computed from the fixture's construction. That has the same justification as spec 0053's `ROWS`.

**Gates**
- **G0 (orchestrator, before red, read-only; settles OQ2).** In `docker run --rm -v lhtml-kernel:/kbuild linuxhtml-tools sh -c '…'`:
  1. `ls -l /kbuild/out/vmlinux /kbuild/out/vmlinux.a /kbuild/out/lib/lib.a /kbuild/out/arch/riscv/lib/lib.a /kbuild/out/arch/riscv/boot/Image`
  2. `cd /kbuild/out && riscv32-buildroot-linux-uclibc-ar t vmlinux.a | head -3 && riscv32-buildroot-linux-uclibc-ar t lib/lib.a | head -3`. The paths should be relative to `out/` and should exist.
  3. `cd /kbuild/out && riscv32-buildroot-linux-uclibc-size $(riscv32-buildroot-linux-uclibc-ar t vmlinux.a | head -3)`
  4. `riscv32-buildroot-linux-uclibc-nm --size-sort /kbuild/out/vmlinux | tail -3`
  If any of these fails or differs, return to the architect.
- **G1 (orchestrator).** `linux.html` built at the base commit and at the head is identical under `cmp`, and so are the first lines of `make size`. `kernel/test-build.sh` is all ok. `makefile-test.sh` is all ok.
- **G2 (orchestrator, needs `make kernel`).** `make kernel-size` exits 0. DR1 passes.
- **CD (orchestrator; reviewer checks it against these rules).** A "#60 Where the kernel's bytes go" section in `docs/notes/m7.md` holds:
  - the Subsystems table, the 30 symbols and the Strings rows, pasted from `build/kernel/breakdown.md`;
  - the method and its error (OQ5, OQ8), in plain words;
  - **ten cut candidates**, sorted by the estimated in-file saving.

  Each candidate gives: the change (config symbol(s) or other); the rows of the document it removes, as evidence; the estimated raw saving (the Σ of those rows' Image bytes, or a measured figure with its source); the estimated in-file saving = raw × 975,523 ÷ 1,907,372 (the #59 kernel row ratio, about 0.511); and the cost or risk.

  Rules for the candidates:
  - a measured figure taken from an older Image (for example #52's RD_* −114,688 B on the 1,913,772 B Image) is labelled with that Image and re-measured or marked "to re-measure" (memory proc-20260903-figure-correction-must-grep-every-occurrence-not-just-remeasure);
  - bss-only items (for example `LOG_BUF_SHIFT`, whose buffer is bss) are not file savings unless the table shows Image bytes;
  - *(amended after review)* zero-filled or bss-like items (for example the printk ring's `_printk_rb_static_*` arrays) use a measured gzip marginal, not the ratio; the other candidates may use the ratio without that zero-filled ring, 975,523 ÷ (1,907,372 − 409,600) ≈ 0.651;
  - nothing may contradict a settled decision: boot messages stay (#4), so `PRINTK=n` is listed only as a stretch note, never among the ten; the 8250 console, `BINFMT_FLAT` and the initramfs stay;
  - the notes state that the savings overlap and do not add up exactly.
- **AC-Doc (reviewer).** The `breakdown.sh` header and `kernel/README.md` state the method, the error rows and how to run it. `tests/README.md` lists `test-breakdown.sh` with its run lines (plain, and `KERNEL_REAL_BUILD=1` with the volume).

## Out of Scope
- Making any cut, any change to `config.fragment` or `build.sh`, and any change to the packed file.
- A bloat-o-meter or two-build comparison mode (OQ9). A link map or `CONFIG_VMLINUX_MAP`. A `PRINTK=n` measurement build.
- Per-object compressed sizes (only the strings rows get a marginal figure). A `make size` integration. A CI job.
- Hardening against a tree half-built by an interrupted `make kernel`, and lib.a symbol-name collisions (deferred hardening).

## Review tier
`standard`: new build tooling, a new test harness with a fixture toolchain build, and a Makefile target. Nothing ships, but the method decides which cuts Milestone 7 makes.

## Size impact
- **Shipped bytes: 0.** `linux.html` is byte-identical (G1). This uses 0% of the 12 KiB emulator budget.
- **Tool:** `breakdown.sh` about 60 to 90 lines of sh and awk, and `test-breakdown.sh` about 200 to 250 lines. Run time is seconds, plus three `gzip -9n` passes over the about 1.9 MB Image (about 0.5 s each).
- **Cut first, if the script must be smaller:** (1) the `all strings` row (keep the lower bound only); (2) the Gzip marginal columns (keep the raw share).
