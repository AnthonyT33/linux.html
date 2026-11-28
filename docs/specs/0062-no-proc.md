# 0062 Version 3, part 5: no empty `/proc` in the initramfs (issue #94)

## Summary
The guest's root holds an empty `/proc` directory (`userland/initramfs.list` line 20). Nothing can ever use it: `CONFIG_PROC_FS` is off (spec 0060 D1), so there is no procfs to mount there, and init mounts nothing (`userland/init.c` line 8). Yet `ls /` lists it, and README Example 1 shows it as if the guest had a `/proc`. This slice takes the owner-recorded default for issue #94: **remove `/proc`** from the archive, and remove every comment, README line and test that says it exists. `PROC_FS=y` and a `uname` tool are not specced (Out of Scope, "Considered, not taken").
- **One slice.** The change is one line of a build input, plus the documents and tests that name it.
- **Expected bytes (computed, not measured).** The newc entry for `proc` is 116 B (a 110 B header, then `proc` and its NUL padded to 4). The archive's content up to the end of `TRAILER!!!` goes from 5,068 to 4,952 B. kbuild pads to 512 B blocks, so `initramfs.cpio` stays at **5,120 B raw** (10 blocks), and the Image raw size should not change. The saving comes only from 116 B of ASCII header turning into zero padding, which the CM coder packs almost for free. Expected `linux.html`: about 5 to 30 B smaller than 303,220 B. The sign is very likely negative, but the size is unknown, so keep rule K decides.
- **Keep rule K** is the one from specs 0060 and 0061, measured against 303,220 B.

## Assumptions & Open Questions
Defaults are applied to every question. The orchestrator may overturn any of them before red.
1. **OQ1: issue text not read [scope taken from the dispatch].** The architect has no shell, so it could not run `gh issue view 94`. The title and the owner's default (remove) come from the dispatch. If the issue names other places that say `/proc` exists, add them to D2 before red.
2. **OQ2: a null result [default: revert and record, as the dispatch says].** If K(a) fails (0 B saved or bytes added), revert the list, docs and tests, and record the figures in `m7.md` and `size-candidates.md`. The owner may prefer to keep the change at 0 B, because it fixes a misleading directory listing. That is an owner call, and it is not taken here.
3. **OQ3: repo-root `linux.html` and `versions/` [default: a new version file].** `linux.html` is tracked at the repo root, and README says it "is the same file as `versions/linux-v3c-303220.html`". If K holds, the orchestrator:
   - commits the new `linux.html`;
   - adds `versions/linux-v3d-<bytes>.html` with a versions-table row ("version 3d: no empty `/proc`");
   - updates every README figure.

   Earlier size changes (v3b, v3c) were each a new version, so this follows them. Overturn this to fold the change into a later version.
4. **OQ4: `docs/design.md` line 34 [no edit].** "`/proc` is included if the budget allows" means procfs, and procfs stays off. This slice does not contradict it. The decision is recorded in the milestone notes, not in the design doc.
5. **OQ5: path [hook].** The write hook blocks the m5 worktree, so this file is in the main checkout at `docs/specs/0062-no-proc.md` (as with 0060 and 0061). The orchestrator moves it into m5 (branch m8).
6. **A1: the order of `ls /` [ASSUMPTION].** ramfs lists the newest entry first. README Example 1 (`tmp proc bin init dev`) is the archive's order reversed. So the expected output after the change is `tmp`, `bin`, `init`, `dev`. The test-writer confirms HEAD's actual output during red. The expected value is HEAD's output with only the `proc` line removed.
7. **A2: nothing at run time needs `/proc` [ASSUMPTION; K(b) is the gate].**
   - `sh` gets the working directory from the `getcwd` syscall.
   - No program opens a `/proc` path.
   - The kernel creates nothing under `/` at boot (no devtmpfs, no `prepare_namespace` with an initramfs).
8. **A3: statements that stay true are kept.** Some lines say init mounts no `/proc` because `PROC_FS` is off:
   - `userland/init.c` line 8;
   - `userland/README.md` line 33;
   - `docs/notes/m6.md` line 52.

   `tests/sh.test.mjs` lines 10 to 11 ("the guest has no /proc") also stay true. None of these claims that `/proc` exists, so none is edited. The `/proc` lines that describe the *reference* (Buildroot) boot are history and are not edited either:
   - `tests/term.test.mjs` lines 140 and 147;
   - `tests/term-capture.*`;
   - `tools/ref-boot.mjs`;
   - `web/term.js` line 33;
   - `docs/notes/m1.md` and `m4.md`.

## Data Model Delta
There is no persistent data, access control, audit trail, migration or pin registry (PROJECT.md names none). Every input is a build-time file the owner controls, so no value crosses a trust boundary.

### D1. The bytes (computed from spec 0061's measured `.flt` sizes; M0 measures them)
| Entry | Header and name (padded) | Data | Total |
| --- | ---: | ---: | ---: |
| dev, bin, tmp | 116 each | 0 | 348 |
| dev/console | 124 | 0 | 124 |
| init | 116 | 328 | 444 |
| bin/sh | 120 | 1,840 | 1,960 |
| bin/cat, bin/ls | 120 each | 400, 464 | 1,104 |
| bin/mkdir, bin/rm | 120 each | 304 each | 848 |
| **proc (removed)** | **116** | **0** | **116** |
| TRAILER!!! | 124 | 0 | 124 |
| **content** | | | **5,068 now, 4,952 after** |

Both totals pad to 5,120 B. The file only shrinks by a block if the content falls to 4,608 B or below, which this change does not reach. That is unlike spec 0057's `dmesg` removal, which went from 6,144 to 5,632 B.

### D2. Files
| File | Change | Owner |
| --- | --- | --- |
| `userland/initramfs.list` | Delete line 20 (`dir /proc 0755 0 0`). Reword the end of line 10's comment so it no longer calls `/proc` (or `/tmp`) a mount point. Say instead that `/tmp` is an empty directory, mode 1777, and that there is no `/proc` because `CONFIG_PROC_FS` is off (a slice that turns procfs on adds the directory back). | implementer |
| `kernel/README.md` line 40 | "the empty `/proc` and `/tmp`" becomes "the empty `/tmp`" | implementer |
| `userland/README.md` line 27 | the same edit | implementer |
| `tests/kernel-boot.test.mjs` | AC L1 and AC L2 | test-writer only |
| `kernel/test-build.sh` | `initramfs_listing` (lines 226 to 235: the comment, the `want` list and the `k < 11` bound) and R1's line 574 (AC L3). The implementer hook's pattern does not match this path, but by convention only the test-writer edits it. | test-writer only |
| `tests/README.md` lines 26 and 74 | drop `proc` from the two listing descriptions, and the command count if L1 changes it | test-writer only |
| `README.md` | Example 1's `ls /` output (AC D3). If K holds, also every `303,220` / `303220` figure and the versions table (OQ3). Grep every occurrence (shared memory `proc-20260903-figure-correction-must-grep-every-occurrence-not-just-remeasure`): lines 5, 13, 31, 35, 43, 49 and 215 at HEAD. | orchestrator |
| `docs/SIZE.md` | one change-log row after line 90, in its format (date, `#94 (spec 0062)`, what, archive content 5,068 to 4,952 B with the file unchanged at 5,120 B, Image raw and non-zero bytes, `linux.html` before and after, bytes saved) | orchestrator |
| `docs/notes/size-candidates.md` line 114 | add: the slice that turns procfs on must also add back `dir /proc` (116 B of archive content) | orchestrator |
| `docs/notes/m7.md` | a section "Spec 0062 no `/proc`" holding C1's record | orchestrator |
| `docs/size-tricks.md` | no entry: this removes something unused, not a technique | - |
| `emulator/*`, `web/*`, `dts/*`, `kernel/config.fragment`, `tools/*`, `userland/*.c`, `userland/*.h` | unchanged | - |

- **Atomicity.** Commits:
  - the test-writer's commit (L1, L2, L3, `tests/README.md`);
  - one implementer commit (the list and the two READMEs);
  - the orchestrator's doc commit.

  If K fails, all three are reverted together (OQ2).

## Acceptance Criteria (GIVEN/WHEN/THEN)
- **How builds run.** On the Windows host, `make` runs in the container (memory `proc-20261121-makefile-container-wrapper`):
  `MSYS_NO_PATHCONV=1 docker run --rm -e LHTML_IN_CONTAINER=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools make <target>`
- **Keep rule K** (specs 0060 and 0061). Keep the change only if all of these hold:
  - (a) `linux.html` is at least 1 B below 303,220 B;
  - (b) `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` passes 5 of 5, with L1 and L2 applied;
  - (c) the first prompt is within 5,963,776 ± 131,072 steps (the last prompt is recorded and does not gate; L1 adds a command, so it moves);
  - (d) all of `tests/userland.test.mjs` passes;
  - (e) two consecutive full builds give a byte-identical `linux.html`.

  If any part fails, revert and record (OQ2).

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| M0 | **Baseline.** GIVEN HEAD of the slice's base (nothing that ships has changed since `43d1fc6`). WHEN built and measured. THEN:<br>- `linux.html` is 303,220 B;<br>- `initramfs.cpio` is 5,120 B, and its content to the end of `TRAILER!!!` is 5,068 B (D1);<br>- the Image is 1,004,824 B raw (795,609 non-zero);<br>- the prompts are at 5,963,776 / 11,010,048 steps.<br>Any difference: stop and report it. | 0 |
| L1 | **`ls /` lists no `proc`, in the Node runner and in the page.** GIVEN `SESSION` in `tests/kernel-boot.test.mjs`. THEN it gains the command `ls /` directly before `rm /init` (C11), so `/init` is still there. Its expected text is `ls /\ntmp\nbin\ninit\ndev\n# ` (HEAD's output with only the `proc` line removed, A1). This one `SESSION` entry is checked at each of the three places the session is checked:<br>- (i) the Node-runner boot test's per-command equality;<br>- (ii) the page boot test's per-command equality, through its keydown handler;<br>- (iii) the page-equals-Node test.<br>The test names and the header comment change "eighteen" to "nineteen". Red at HEAD: (i) and (ii) see `proc`, and (iii) fails with no log. | 0 new, 1 edited constant (3 tests) |
| L2 | **The archive holds no `proc`.** GIVEN the archive-listing gate test (`kernel-boot.test.mjs` line 100). THEN its exact expected list drops `['proc', '40755']` and keeps every other entry, mode, owner, time and order as now, and its name no longer says "proc". Red at HEAD. | 1 edited |
| L3 | **The real-build listing has no `proc`.** GIVEN `kernel/test-build.sh`'s `initramfs_listing` and R1's line 574. THEN the want list, the count bound (11 to 10), the comment and R1's `need` text and expected value all drop `proc`. Red at HEAD under `KERNEL_REAL_BUILD=1`: the HEAD listing has `proc` before `tmp`, so the retargeted subsequence check does not see the order it now expects. | 1 edited |
| I1 | **The list.** GIVEN D2. THEN:<br>- `userland/initramfs.list` has no `/proc` line and no comment saying a `/proc` exists or is a mount point;<br>- `kernel/README.md` line 40 and `userland/README.md` line 27 no longer list `/proc`;<br>- `grep -n '/proc' userland/initramfs.list kernel/README.md userland/README.md` prints nothing except `userland/README.md` line 33's "mounts no `/proc`" (A3).<br>L1, L2 and L3 turn green. | 0 (L1 to L3) |
| D3 | **README Example 1 and `docs/SIZE.md`.** THEN:<br>- README Example 1's `ls /` block prints `tmp`, `bin`, `init`, `dev`, the same text L1 asserts;<br>- `docs/SIZE.md` has D2's row with C1's measured figures;<br>- if K holds, OQ3's README figures and versions row equal C1's `make size` total;<br>- `grep -n 303,220` over README finds only the v3c row of the versions table. | 0 (reviewer reads the diff) |
| C1 | **Measure and keep or reject.** GIVEN M0 plus I1. WHEN a full build runs, then a second full build. THEN the record holds:<br>- `initramfs.cpio` raw (expected 5,120) and its content length (expected 4,952);<br>- the Image raw size (expected 1,004,824) and its non-zero bytes;<br>- the `make size` total and its kernel and user-programs rows;<br>- both prompt counts;<br>- the sha256 of `linux.html` from both builds (K(e)).<br>Apply K. | 0 |
| E1 | **Existing gates on the final state.** THEN all of these pass:<br>- `make test` with fail 0;<br>- `kernel/test-build.sh` with fakes;<br>- `KERNEL_REAL_BUILD=1 kernel/test-build.sh` R1 to R5 (R1 as L3 retargets it; R2's identical warm rebuild unchanged);<br>- `tests/userland.test.mjs` in full (its budget test reads only the `file` lines, so it is unaffected);<br>- `make size` with exit 0;<br>- `node tools/netcheck.js linux.html`, clean. | 0 (existing) |

**Must-redden** (each mutant is traced to the case that kills it)
| Mutant | Killed by | Not killed by |
| --- | --- | --- |
| list unchanged (`dir /proc` kept) | L1 (i) and (ii) on the `ls /` line, then (iii) with no log; L2's exact list; L3's listing | E1's other suites |
| `dir /tmp` deleted in place of `/proc` | L1 (i): C2 `cd /tmp; pwd` fails before `ls /` is reached; L2 (`proc` present, `tmp` missing) | L3 only if the bound is also wrong |
| `/proc` renamed or moved (for example `dir /mnt`) | L1 (`ls /` shows the new name); L2's exact list | L3 (a subsequence check passes an extra entry) |
| entries reordered while removing `/proc` | L1 (the order of `ls /` changes); L2 (the exact order) | |
| L3's `k < 11` left as it is | not a defect: with 10 wanted names `want[11]` is empty, and nothing more is collected | |
| comment or README still says `/proc` exists | I1's grep and D3, in review | any test (comments and docs are not pinned) |
| kept without saving bytes, or not reproducible | K(a) and K(e) in C1's record | any test |

**Pins.** None are added. L2 and L3 are existing exact-list tests of the archive's contents, and they are retargeted, not added. `ls /` (L1) observes the root directory, but not the archive's modes, owners or order, which only those two tests cover. No test pins comments or README text. **Planned tests: 0 new, 3 edited** (the L1 `SESSION` entry, which three tests read; L2; L3), plus `tests/README.md`. All three are red at HEAD. The implementer must not touch `tests/` or `kernel/test-build.sh`.

## Out of Scope
- Any kernel config change, emulator, DTS, `web/` or CM change, and any new userland program.
- Editing history notes (`m1.md`, `m4.md`, `m6.md`) or reference-boot captures and tests (A3).

### Considered, not taken
- **`CONFIG_PROC_FS=y` plus a `/proc` mount in init.** It would make `/proc` real. The kernel's size cost is unmeasured (procfs core, `/proc/<pid>`, and whatever it selects), and init's mount call is about 28 B (`size-candidates.md` line 114). It is a feature, not a cleanup, so it needs its own measured slice.
- **A `uname` tool.** It needs a new program in the archive and the shell's path. Its cost is unmeasured (about 300 B of `.flt` by analogy with `mkdir`/`rm`), and it is unrelated to `/proc` in this slice.

## Review tier
`light`: one line removed from a build input, plus docs. No emulator, kernel config or program code changes, and the existing boot gates (K(b), K(e)) cover the run-time risk.

## Size impact
- **Archive:** content -116 B (5,068 to 4,952, computed), file unchanged at 5,120 B raw.
- **Image:** raw unchanged at 1,004,824 B expected; about 110 non-zero bytes fewer.
- **`linux.html`:** expected 303,220 to about 303,190 to 303,215 B (-5 to -30, not measured). K(a) decides.
- **Emulator:** 0 of 12,288 B (0%).
- **Runtime:** the kernel unpacks one entry fewer, so the first prompt is unchanged within K(c).
- **Cut first:** nothing is left in this scope. The next levers stay those of spec 0061 (the KCFLAGS probe, then the Goldfish TTY).

## Amendment (test-writer finding, applied by the orchestrator)

L3 as written is not red at HEAD: the `initramfs_listing` check is a subsequence match, so a listing with `proc` still passes. R1 therefore gains one explicit line, `need "stdout lists no proc entry (no procfs to mount there)" test -z "$(grep ' proc$' "$RT/o")"`, which is the check that goes red. The implementer needs nothing more than the `userland/initramfs.list` change.

## Results (2026-11-27, measured; K(a) fails, change reverted)
Every build is a full build (`make clean`, `make kernel`, `make size`) in `linuxhtml-tools`.

| Figure | M0 (82d56bb) | With I1, build 1 | With I1, build 2 |
| --- | ---: | ---: | ---: |
| `linux.html` (`make size` total) | 303,220 | **303,229** | **303,229** |
| sha256 of `linux.html` | `65da42d1...48ccd6` | `4bb35565...d3d381` | `4bb35565...d3d381` |
| `initramfs.cpio` raw | 5,120 | 5,120 | 5,120 |
| archive content to the end of `TRAILER!!!` | 5,068 | 4,952 | 4,952 |
| Image raw | 1,004,824 | 1,004,824 | 1,004,824 |
| Image non-zero bytes | 795,609 | 795,495 | 795,495 |
| cm stream | 290,277 | 290,272 | 290,272 |
| payload (byte-per-char, with escapes) | 292,433 | 292,442 | 292,442 |
| `make size` kernel row, in file | 290,729 | 290,746 | 290,746 |
| `make size` user-programs row, compressed alone / in file | 1,460 / 1,294 | 1,451 / 1,286 | 1,451 / 1,286 |
| first / last prompt (steps) | 5,963,776 / 11,010,048 (spec figures; the red L1 stops the run before the diagnostic) | 5,898,240 / 11,206,656 | not run |

- **Gates with I1:** `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` 5 of 5 pass (at M0: 1 pass, 4 fail, as L1 and L2 predict). `KERNEL_REAL_BUILD=1 sh kernel/test-build.sh` 43 of 43 pass, R1 to R5 included (at M0: R1 fails on "stdout lists no proc entry").
- **Keep rule K:** (a) fails: `linux.html` is 9 B larger, not at least 1 B smaller. (b) holds, (c) holds (5,898,240 is inside 5,963,776 ± 131,072), and (e) holds (both builds give the same sha256). (d) was not run, since (a) already decides.
- **Why it grew.** The 116 B of header became zero padding as D1 computed, and the CM stream did shrink, by 5 B. But the page stores the stream as bytes in a windows-1252 page, where some byte values cost an escape (spec 0056). The payload minus the stream is 2,156 B at M0 and 2,170 B with I1, so the changed stream needs 14 B more in escapes, so the payload grows by 9 B. At this size the escape cost is noise that the coder's saving cannot beat.
- **Action (OQ2).** The list and README change is committed and then reverted, so the measured state stays in history. The tests (L1, L2, L3, `tests/README.md`) still expect no `proc` and are red again. Reverting them is the test-writer's or orchestrator's job, along with the `m7.md` and `size-candidates.md` records. No `docs/SIZE.md` row, since nothing is saved. Keeping the change at +9 B for the honest `ls /` is the owner's call (OQ2).
