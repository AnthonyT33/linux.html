# 0053 `make size`: per-component report, cap check and SIZE.md baseline (#59)

## Summary
`make size` already builds `linux.html`, prints eleven `label: N` lines from `tools/pack.js` and fails above 1,048,576 B. What design.md "Size budget" asks for and is missing: one row per component with **raw**, **compressed alone** and **in-file** bytes, set against the budget, and a documented way of splitting one compressed stream between the parts inside it. This slice adds that table to pack.js's report and writes the Milestone 7 baseline into `docs/SIZE.md`.
- **Where:** pack.js gets the table, appended after its existing lines. There is no new tool and no Makefile change. The eleven existing lines stay byte-for-byte the same, and so do the packed file and the page.
- **Rows:** kernel (the Image without the initramfs archive), user programs (the archive inside the Image), DTB, emulator, inspector, page and unpacker, total.
- **Attribution:** marginal (leave-one-out) cost inside the one gzip stream, converted to base64 bytes. The kernel row takes the remainder, so the in-file column adds up to `total` exactly.
- **Already in place (checked):** the cap check (`Makefile` `size`, and `makefile-test.sh` rows "make size exits non-zero while linux.html is over the cap" and "make size KERNEL=<4,096-byte file> exits 0"), and the `1e6 margin` line. Neither changes.
- **Ships:** 0 B. This is build tooling only.

## Assumptions & Open Questions
Each item is a default that was applied; the owner may object to any of them.
1. **Issue text [ASSUMPTION].** I could not run `gh issue view 59` (I have no shell). The scope is the dispatch's summary of #59 plus design.md line 126 ("`make size` prints raw, compressed and in-file bytes for each component, and the build fails if `linux.html` exceeds the cap"). The orchestrator should check the issue against this spec before red.
2. **Extend pack.js, not a new `tools/size.js` [decision].** Every number the table needs (the minified parts, the payload, the DTB length, the file) exists only inside pack's run. A separate tool would have to minify and gzip everything again, or parse pack's stdout. The report is already pack's second job (its header says so), so the table belongs there. Expect about 30 to 40 more lines, which keeps pack.js at about 150 lines.
3. **How the archive is found [decision].** pack reads `initramfs.cpio` from the **directory of IMAGE**, if that file exists, and treats it as opaque bytes. `kernel/build.sh` deletes and writes `build/kernel/Image` and `build/kernel/initramfs.cpio` together, so the pair cannot go stale through the normal build. The CLI stays `IMAGE DTB OUT`.
   - The archive counts only if its bytes occur in IMAGE. The first occurrence is used.
   - Otherwise (the reference Image, the 4 KiB test kernel, a stale file), the user-programs row prints `-` and the kernel row covers the whole Image.
   - Why sibling lookup and not a 4th argument: a `KERNEL=` override would leave a default CPIO path pointing at the wrong kernel. A sibling file pairs itself with its Image.
   - Basis: `CONFIG_INITRAMFS_COMPRESSION_NONE` (kernel/README.md) links the archive into Image byte for byte. G2 proves this on the real build.
4. **Attribution method: marginal, applied in a fixed order [decision].** Let gz(x) be the length of `gzip -9n` of x, G the payload's gzip length (the `gzip` line), B the payload's base64 length (the `base64` line), and A the archive.
   - DTB, compressed share: d = G − gz(Image). This is what the stream would lose without the DTB in front.
   - User programs, compressed share: u = gz(Image) − gz(Image with A cut out). This is what the Image's stream would lose without the archive. It is 0 when there is no archive.
   - Kernel, compressed share: k = gz(Image with A cut out). So d + u + k = G.
   - In-file shares: DTB = round(d × B / G), programs = round(u × B / G), and kernel = B − DTB − programs, the remainder, so the three add up to B. `round` is nearest, with halves rounding up (`Math.round`).
   - Rejected alternatives: proportional to the compressed-alone sizes, which charges the 18 B gzip header twice and ignores the context the parts share; and a fixed 4/3, which drifts from B because the padding is dropped.
   - The method is stated once in pack.js's header, in `tools/README.md` and in `docs/SIZE.md`.
5. **The JavaScript rows use the existing K3 convention [decision].**
   - In file: emulator = the `emulator` line and inspector = the `inspector` line (each minified alone). Page and unpacker = `html + code − emulator − inspector`.
   - Raw = in file, because these parts are stored as plain text (design.md: "stored as plain text").
   - Compressed alone: gz of the same minified-alone text for the emulator and the inspector. For page and unpacker it is `-`, because that row is a remainder and not a text that can be cut out.
   - The minified-alone figures are an approximation of each part's share of the combined minified script. This is documented, not corrected.
6. **The budgets come from design.md, are informative, and never fail the build [decision].** Kernel 778,240 (760 KiB), user programs 61,440, DTB 2,048, emulator 12,288, inspector 16,384, page and unpacker 10,240, total 1,048,576 (the cap). The kernel's 760 KiB is set against the kernel *without* the programs, because design.md budgets the programs separately.
   - The kernel row is over its budget today, so a failing budget would break `make size`.
   - Only the cap fails the build. Milestone 7 replaces the targets with real numbers.
7. **Format [decision].** A Markdown table, so the SIZE.md baseline is a paste. The columns are `Component | Raw | Compressed alone | In file | Budget | Margin`, with Margin = Budget − In file (negative when over).
   - Numbers are plain integers, as in the existing lines. `-` means "not applicable or unknown".
   - The lines start with `|`, so `reportRows` and `makefile-test.sh`'s `^total:` and `^cap margin:` greps never match them.
   - The total row: Raw `-`, Compressed `-`, In file = `total`, Budget 1,048,576, Margin = `cap margin`.
8. **No reserve row and no `make INSPECTOR=0`.** `cap margin` already shows what is left. Both are out of scope.
9. **The report is computed before OUT is written,** as today. A failed measurement fails the build and leaves OUT unchanged.
10. **The SIZE.md baseline is written by the orchestrator** from the real `make size` output at the end of this slice (G3). It is a measurement, not code.

## Data Model Delta
There is no persistent data, access control or audit trail, and PROJECT.md names no pin registry or baselined unit.
- **Trust boundary:** every input is a local build artifact. The archive is used only if its bytes are found in IMAGE, never because a file of that name exists. No number in the table is read from input; each is computed.
- **Atomicity:** this is unchanged. OUT is written once, after every measurement.

| File | Change | Owner |
| --- | --- | --- |
| `tools/pack.js` | One `gzip -9n` helper, used for the payload (with the same command and the same bytes) and for the new measurements. The sibling-archive lookup. The table, after the existing lines, which are unchanged. The header gains the attribution method (OQ4, OQ5) and the archive rule (OQ3). | implementer |
| `tools/README.md` | The table, its columns, the method, the sibling `initramfs.cpio`, and why the budgets do not fail the build. | implementer |
| `tests/size-report.test.mjs` (new) | R1 to R7 | test-writer |
| `tests/pack-page.mjs` | A table parser next to `reportRows`, and a `ROWS` constant with the seven row names in order (the report's interface, like `LABELS`). | test-writer |
| `tests/makefile-test.sh` | 2 checks (M3, M4) | test-writer |
| `tests/README.md` | the new file | test-writer |
| `docs/SIZE.md` | The method paragraph. A "Milestone 7 baseline (#59)" section holding the pasted table. In the change log, the row `(none yet)` is replaced by `2026-11-23 · Baseline (#59), table above · 0`. | orchestrator |
| `docs/notes/m7.md` (new) | the explanation and the result | orchestrator |
| `Makefile`, `web/`, `emulator/`, `kernel/` | unchanged | — |

**The report's interface after this slice.**
- The eleven `label: N` lines, in the same order with the same values as before.
- Then the header line `| Component | Raw | Compressed alone | In file | Budget | Margin |`.
- Then the separator `| --- | ---: | ---: | ---: | ---: | ---: |`.
- Then seven rows, in this order: `kernel`, `user programs`, `dtb`, `emulator`, `inspector`, `page and unpacker`, `total`.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Fixtures** (R tests use the `needsTerser` gate; each pack goes to a fresh temp directory).
- **FA:** F's 100,003-byte image with an archive A (about 2,500 B) written at offset 30,000. A = a 2,000-byte copy of the image bytes at 10,000 to 11,999, followed by 500 bytes of fresh seeded noise. That makes A unique in the Image, and most of it repeats bytes that sit within deflate's 32 KiB window. The tree is F's 1,536-byte DTB. A is written as `initramfs.cpio` next to `Image`.
  - Fixture preconditions, asserted in the test: A occurs exactly once in the Image; gz(A) − u > 500; and gz(DTB) ≠ d.
- **FN:** the same Image with no sibling file. **FS:** the same Image with a sibling `initramfs.cpio` of 2,500 noise bytes that do not occur in it.
- The test computes gz with GNU `gzip -9n`, by the existing `gzip9n` rule.

**Report shape**
- **R1 (1 test).** GIVEN FA packed. WHEN stdout is read:
  - THEN `reportRows` gives exactly `LABELS`, and every one of those lines comes before the header line;
  - THEN the header and separator lines are exactly as in the interface, and the rows that follow are `ROWS`, in order, each with six cells;
  - THEN the user-programs row has numbers, not `-`. This also proves the lookup is relative to IMAGE, not to the cwd: pack runs from `tmpdir()`.

**In-file column**
- **R2 (1 test).** GIVEN FA packed. THEN:
  - emulator in file = the `emulator` line, and inspector in file = the `inspector` line;
  - page and unpacker = html + code − emulator − inspector;
  - kernel + user programs + dtb = the `base64` line;
  - total = the `total` line, which equals the sum of the six in-file cells and the size of OUT.

**Attribution**
- **R3 (1 test).** GIVEN FA, and the test's own d, u, G and B (G and B from the `gzip` and `base64` lines). THEN:
  - dtb in file = round(d × B / G);
  - user programs in file = round(u × B / G);
  - kernel in file = B − both.

**Raw and compressed alone**
- **R4 (1 test).** GIVEN FA. THEN:
  - kernel raw = 100,003 − |A|, and its compressed alone = gz(Image with A cut out);
  - user programs raw = |A|, and its compressed alone = gz(A);
  - dtb raw = 1,536, and its compressed alone = gz(DTB);
  - for the emulator and the inspector, raw = in file, and 0 < compressed alone < raw;
  - for page and unpacker, raw = in file and compressed alone is `-`.

**Budget and margin**
- **R5 (1 test).** GIVEN FA. THEN:
  - the budgets are 778240, 61440, 2048, 12288, 16384, 10240 and 1048576, in row order;
  - every margin = budget − in file, and the total margin equals the `cap margin` line.

**No usable archive**
- **R6 (1 test, 2 cases).** GIVEN FN, and separately FS. THEN:
  - user programs has `-` for raw, compressed alone, in file and margin, and budget 61440;
  - kernel raw = 100,003, kernel compressed alone = gz(Image), and kernel in file = B − round(d × B / G);
  - the dtb cells equal FA's.

**The packed file does not change**
- **R7 (1 test).** GIVEN the same Image and DTB packed from FA's directory and from FN's. THEN the two OUT files are byte-identical, and so are their eleven `label: N` lines.

**Make (`tests/makefile-test.sh`)**
- **M3 (1 check, in the defaults block; skipped like it without `build/kernel/Image`).** The output of `make size` with the defaults contains the table, and its user-programs raw cell equals `wc -c < build/kernel/initramfs.cpio`.
- **M4 (1 check, in the ref-html block).** The output of `make ref-html` contains the table, and its user-programs in-file cell is `-`.
- **Existing rows, unchanged and green:** `make size` exits non-zero over the cap and prints a negative `cap margin`; it exits 0 with the 4 KiB kernel; and "make size with the defaults exits 0".

**Must-redden.** Each kill is traced to a case in its own AC (shared memory: proc-20260902-must-redden-clause-needs-verified-mutant-attribution).

| Mutant | Killed by | Survives |
| --- | --- | --- |
| proportional attribution (shares ∝ compressed-alone sizes) | R3 dtb (about 18 B gz apart) and programs (the gz(A) − u > 500 precondition) | |
| programs share taken from gz(A) alone | R3 programs | R2 (still adds up, because the kernel takes the remainder) |
| dtb share taken from gz(DTB) alone | R3 dtb (the gz(DTB) ≠ d precondition) | R2 |
| shares scaled by 4/3, not B/G | none: under 1 B on any input | equivalent; accepted |
| kernel rounded on its own instead of taking the remainder | R2 sum and R3 kernel, when the rounding differs | may survive on FA if the fractions happen to cancel |
| archive cut at the wrong offset (off by one; last occurrence is equivalent on FA, accepted) | R4 kernel compressed alone, and R3 programs | |
| archive looked up in the cwd, not IMAGE's directory | R1 (the row is `-`); M3 | |
| archive used without checking that it occurs in IMAGE | R6 FS | R6 FN |
| no archive printed as `0` instead of `-` | R6 | |
| kernel raw = whole Image when the archive is found | R4 | |
| a budget wrong (for example 760,000 or 60,000) | R5 | |
| margin sign inverted | R5 | |
| table printed before the label lines, or a label line changed | R1 (order); K3 (values) | |
| the archive changes OUT (packed apart, or stripped) | R7; K1 | |
| page and unpacker not the remainder | R2 | |
| emulator in file not the `emulator` line | R2 | |
| emulator compressed alone = gz of the unminified source | R4 bound (gz of the source is above the minified raw) | if the source happened to gzip below the minified size |
| rows reordered or renamed | R1 | |
| an existing line's value changed (for example a new minify setting) | G1 diff | K3 for some values |
| `make size` passes over the cap | existing M2 rows | |
| a payload gzip command or input changed by the helper refactor | R7, K2, K5, G1 | |

**Planned tests:** R1 to R6 have 1 test each (R6 has 2 cases) and R7 has 1: 7 Node tests. M3 and M4 are 2 shell checks. K1 to K9 are unchanged.

**Pins.** R1's header, separator and row order are the report's interface: SIZE.md is pasted from it and the tests parse it, the same as `LABELS`. They live once in `tests/pack-page.mjs` (`ROWS`), not as a list in each test. R5's budgets are design.md's rows, as K3's are. Every other assertion compares numbers the test computes itself.

**Gates**
- **G1 (orchestrator).**
  - Build `linux.html` at the base commit d43cb25 and at the head with the same inputs. `cmp` shows identical bytes, and the first eleven lines of `make size` are identical. The page size does not change.
  - `make test` gives fail 0, with the skip count unchanged. `makefile-test.sh` reports all ok.
- **G2 (orchestrator, needs `make kernel`).** `make size` with the defaults exits 0. The user-programs row is filled in, and its raw equals the archive size, which proves the archive sits verbatim in Image (OQ3). It also prints `-` for the reference (M4).
- **G3 (orchestrator).** Paste the head's table into `docs/SIZE.md` as the Milestone 7 baseline, together with the method paragraph and the change-log row.
- **AC-Doc (reviewer).** The pack.js header, `tools/README.md` and SIZE.md each state the method, the archive rule and "budgets are informative".

## Out of Scope
- Any size cut (that is the rest of Milestone 7), a failing per-component budget, a reserve row, `make INSPECTOR=0`, and the README's two sizes.
- Splitting the kernel further (code, data, boot messages), and per-binary rows. The per-binary list stays in SIZE.md, from `build/userland/*.flt`.
- Parsing cpio, and hardening against an empty archive or one that occurs twice in the Image (deferred hardening).
- Changes to the Makefile's help text. A CI size job.

## Review tier
`standard`: it changes the build tool that writes the shipped file (the gzip refactor must keep the payload byte-identical), and it adds a test helper that other tests share.

## Size impact
- **Shipped bytes: 0.** `linux.html` is byte-identical (G1 and R7). This uses 0% of the 12 KiB emulator budget.
- **Tool:** about 30 to 40 lines in pack.js. Build time goes up by two `gzip -9n` runs over the about 1.9 MB Image (about 0.5 s each), plus four small ones.
- **Expected baseline (G3):** total 986,314 B. The kernel row in file is about 970 KB against 778,240, a margin of about −190 KB. User programs is about 4 KB in file against 61,440. The emulator, inspector and page rows are under budget.
- **Cut first, if pack.js has to stay smaller:** (1) the compressed-alone cells for the JavaScript rows; (2) the Margin column, since it can be worked out from the other two.
