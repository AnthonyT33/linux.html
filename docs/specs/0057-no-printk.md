# Spec 0057: version 2, no kernel messages (`PRINTK=n`), for 384 KiB (#81)

## Summary
Version 1 (tag `v1-410k`, 410,042 B) is frozen. Version 2 aims for 384 KiB (393,216 B). The only config route is `CONFIG_PRINTK=n`. The owner's experiment (dispatch, 2026-11-23, no commits) measured it at 410,042 -> 375,899 B with `LOG_BUF_SHIFT` dropped, and at 372,673 B with `INIT_STACK_NONE=y` added. That kernel boots to `# ` in about 6.1M steps, the 8250 console still registers, and `/dev/console` works. The price: the kernel prints nothing at all. There is no boot log, `dmesg` fails, a failed boot shows a blank console, and the page's boot timeline stays `-`. This slice makes three changes, one commit each:
1. the `PRINTK` cut;
2. removing `dmesg`, which can no longer work;
3. `INIT_STACK_NONE`.

It also makes the kernel boot tests assert the silent console exactly, updates decision #4 and the docs, and keeps v1 reproducible through its tag only. Acceptance: `make size CAP=393216`, with the total expected at about 372.2 to 372.8 KB.

## Assumptions & Open Questions
- **OQ1, issues not read.** I have no shell, so `gh issue view 81` and `gh issue view 78` were not run. From `docs/notes/256kib-assessment.md`: #81 is "no kernel messages, `PRINTK=n`", and #78 is listed with #79 as the minimal console/tty lever, which the assessment also names as "a console that does not depend on printk". The experiment shows the 8250 console works without printk, so no new console is needed for this step. Orchestrator: close #81 with this slice. Decide whether #78 is answered (no printk-free console needed) or stays open as the "minimal console in place of 8250 + serial core" lever.
- **OQ2, PROJECT.md is stale after this slice.** Its Decisions line says "Keep kernel boot messages for the 1 MiB build". The owner's direction (2026-11-23) supersedes it for version 2. Orchestrator: update that line (I cannot edit PROJECT.md). Suggested text: "Boot messages: kept in version 1 (tag v1-410k); none from version 2 (`PRINTK=n`, #81)."
- **[ASSUMPTION] A1, the console is exactly `# ` at the first prompt.** This is inferred, not observed byte for byte. With `PRINTK=n` every kernel console write goes away: `printk` is an inline stub, and earlycon and the 8250 console only ever print printk text. `init` writes nothing, and the shell writes `# ` on fd 2. So the first bytes on the UART are `# `. The experiment saw the prompt but did not record whether anything came before it. If the red run shows any other byte, stop and return to the architect: it is a spec gap, not something for the test to tolerate.
- **[ASSUMPTION] A2, the default being replaced is INIT_STACK_ALL_ZERO.** `build/kernel/config` today has `CONFIG_INIT_STACK_ALL_ZERO=y`, `CC_HAS_AUTO_VAR_INIT_ZERO=y` and GCC 14.3 (read from the file in this worktree). The choice has no EXPERT dependency.
- **Decision D1, v1 is reproduced by its tag only.** There is no `PRINTK` make variable: `git checkout v1-410k && make kernel && make size`. A variable would need one of these:
  - a second fragment or a sed step in `build.sh`, with `test-build.sh` cases;
  - a two-mode `kernel-boot.test.mjs`;
  - two sets of docs.

  Even then, HEAD with `PRINTK=y` would not be v1, because `dmesg` and `INIT_STACK` differ. The tag gives v1's exact bytes, up to the hostname noise below, plus v1's own tests. The cost is that v1 gets no fixes, which is acceptable for a frozen version. After switching between the tag and HEAD, `make kernel` recompiles most of the kernel (PRINTK touches nearly every object). The stamp is not affected, because no patches exist.
- **Decision D2, `dmesg` is removed, not stubbed.** `userland/dmesg.c` and its `initramfs.list` line go. A stub would ship bytes that only say "failed", and the failure path already does that. Typing `dmesg` now gives `dmesg: not found`, the shell's normal missing-program text. `sys.h` keeps `syslog` and `__NR_syslog`: a static inline costs 0 B when unused, and `tests/sys.test.mjs` AC9 and `tests/sys-check.c` use it under qemu-user. Size: `dmesg.flt` is 384 B. With its cpio header and name the archive loses about 510 B, and at the programs row's in-file ratio (3,404 / 6,144 = 0.55) that is about 200 to 350 B in the file.
- **Decision D3, the timeline code stays unchanged (0 B).** On our page all four stages stay `-`. It still works on `linux-ref.html`, the reference image, which prints both kernel markers and `login:`. Re-pointing or dropping it is a page and inspector change. That is a cut-first candidate (about 130 B of raw page code: the `K` list, the callback search and the render), for #66 or its own issue. It is not part of this slice.
- **Decision D4, `bootargs = "earlycon"` stays.** Without printk it is inert. Removing it saves a few DTB bytes but changes `dts/` and its tests. It goes to `size-candidates.md`. Only the `machine.dts` comment is corrected, and comments are not in the DTB.
- **Build-host noise.** The banner's `root@<random host>` makes builds differ by a few bytes (`docs/notes/m7.md`). Every figure in this slice is measured with a fixed container hostname, `docker run -h lhtmlmeasure` (#61's method), against a baseline rebuilt the same way. With `PRINTK=n` the banner's only user (`pr_notice` in `init/main.c`) is gone, so `--gc-sections` may drop `linux_banner` and the noise with it. S1 records whether it did. Fixing `KBUILD_BUILD_HOST` in `build.sh` stays #70's.
- **Lost coverage, accepted.** Our kernel's boot no longer proves device discovery by log lines (`/65536K available`, `timer running at 1000000 Hz`, `console [ttyS0] enabled`). The working shell proves the UART, timer and RAM work, and `tests/dts.test.mjs` still checks the tree on the reference kernel.

## Data Model Delta
No data model, schema or access control is involved. The artifacts change as follows.

**`kernel/config.fragment`.** Every option line keeps a why-comment directly above it (`test-build.sh` B12). No comment may start with `# CONFIG_`. The convention is `linux.html -N B (measured in spec 0057)`, matching the #61 lines.
- **Header comment:** "with printk, an 8250 serial console" becomes "with no printk (no kernel messages at all), an 8250 serial console".
- **`CONFIG_PRINTK=y` becomes `# CONFIG_PRINTK is not set`.** Why, in its comment:
  - `printk` becomes a stub, so the boot log, every message string, the log ring and `syslog(2)` go;
  - panics and oopses also print nothing, so a failed boot shows a blank console (the inspector shows where the CPU is);
  - the serial console still registers, so `/dev/console` works;
  - version 1 (tag `v1-410k`) keeps the messages (decision #4);
  - the measured saving (expected about 34,100 B).
- **`CONFIG_LOG_BUF_SHIFT=12` and its comment are deleted.** The symbol depends on PRINTK, so the fragment check would stop the build. The PRINTK comment says so in one clause.
- **`CONFIG_SERIAL_8250_CONSOLE=y`: the comment is rewritten, the line stays.** New reason: it registers ttyS0 as a console, and `/dev/console` (c 5 1) opens the registered console, so without it `/init` gets no fds 0 to 2. It prints no kernel messages now. It still selects the uart8250 earlycon, which has nothing to print.
- **New line `CONFIG_INIT_STACK_NONE=y`**, its own commit, placed after `RISCV_EFFICIENT_UNALIGNED_ACCESS`. Why, in its comment:
  - the default, `INIT_STACK_ALL_ZERO` (our GCC supports `-ftrivial-auto-var-init=zero`), zeroes every stack variable at function entry, which hardens against leaking old stack contents;
  - with no MMU any program can read all memory anyway, so here it protects nothing;
  - the measured saving on top of PRINTK=n (expected about 3,226 B; 3,474 B alone on v1).
- **`CONFIG_SERIAL_EARLYCON=y` guard:** unchanged. It is still selected by `SERIAL_8250_CONSOLE`, and the experiment's build passed the fragment check with it.

**`userland/`.**
- `dmesg.c` is deleted.
- `initramfs.list` loses `file /bin/dmesg ...`, and the header comment keeps its order rule.
- `sys.h` is unchanged.
- `Makefile` is unchanged: it builds `*.c`.

**`dts/machine.dts`.** Only the comment above `bootargs` changes: earlycon prints nothing without printk, and it is kept until a DTB slice. The compiled DTB must be byte-identical; G0 checks this.

**Tests the test-writer edits** (no new test files). Each is listed with its AC below.
- `tests/kernel-boot.test.mjs`
- `tests/tools.test.mjs`
- `tests/userland.test.mjs`
- `kernel/test-build.sh` (R1)
- `kernel/test-breakdown.sh` (DR1)
- `tests/README.md`

**Pin registry.** PROJECT.md names no shared pin manifest or baseline. The only pins touched are existing exact lists, edited by one entry each, and the AC tables justify them.

**Atomicity.** None of the changes are row writes. The only multi-file coupling is that the `initramfs.list` change and the archive-list edits in the tests must land in the same commit (commit 2), or the boot test is red at commit 1.

**Files and who changes them.**

| File | Change | Role |
| --- | --- | --- |
| `kernel/config.fragment` | as above (commits 1 and 3) | implementer |
| `userland/dmesg.c`, `userland/initramfs.list` | delete; drop line (commit 2) | implementer |
| `dts/machine.dts` | comment only | implementer |
| `tests/*.mjs`, `kernel/test-*.sh`, `tests/README.md` | as in the ACs | test-writer |
| `kernel/README.md` | initramfs list without dmesg. The `RISCV_ISA_FALLBACK` paragraph: the log lines it quotes are v1-only, and the option is still needed for ISA detection. | implementer |
| `userland/README.md` | the tools are cat, ls, mkdir, rm. `dmesg` is removed in v2 (in v1 at the tag). `syslog` stays in `sys.h`, unused by shipped programs. | implementer |
| `web/README.md` | Timeline: the "Our 6.18 kernel's line" column now says v2 prints neither kernel marker, so all four stages stay `-` on `linux.html`, and they work on `linux-ref.html`. The paragraph "If boot messages are dropped" becomes the current state. | implementer |
| `README.md` | Status and "What works": no boot log, no dmesg, timeline `-`. A short **Versions** section: v1 = tag `v1-410k` (410,042 B, boot log and dmesg), reproduced by checkout + `make kernel` + `make`; v2 = this. Size figures and the first-prompt step count (about 6.1M). The panic line in Limitations: a panic now leaves no text. | implementer |
| `docs/design.md` | Decision #4 rewritten (text under AC S3). Stretch-table row "No boot messages": measured, about -34 KB in the file (#81). "Read ... the kernel's boot log": version 1 only. | implementer |
| `docs/SIZE.md`, `docs/size-tricks.md`, `docs/notes/m7.md`, `docs/notes/size-candidates.md`, `.claude/PROJECT.md` | SIZE.md: three change-log rows. size-tricks: PRINTK=n and INIT_STACK_NONE (what, bytes, cost). m7.md: the measurements, the `.config` diff, the DR1 count, the banner/noise finding. size-candidates: PRINTK done; the earlycon bootargs and the timeline as open candidates. PROJECT.md: OQ2. | orchestrator |
| `web/`, `emulator/`, `tools/`, `Makefile`, `tests/size-report.test.mjs` | unchanged | - |

## Acceptance Criteria (GIVEN/WHEN/THEN)
Boot tests are opt-in (`KERNEL_BOOT=1`) and run on a kernel from `make kernel` at HEAD. "SESSION'" is today's nineteen commands minus C14 (`dmesg`): eighteen, each with today's exact expected text.

**Kernel config**

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| K1 | GIVEN the edited fragment. WHEN `make kernel` runs. THEN the fragment check passes: there is no `CONFIG_PRINTK=` and no `CONFIG_LOG_BUF_SHIFT=` line in `build/kernel/config`, and `CONFIG_INIT_STACK_NONE=y` is present after commit 3. `kernel/test-build.sh` passes with fakes (B12: every option line has its comment). `KERNEL_REAL_BUILD=1` R1 passes, with `CONFIG_PRINTK=y` removed from its wanted list. No "PRINTK not set" pin is added: B3 observes it. | 0 new; R1 edited |
| K2 | GIVEN R1's wanted initramfs listing and its tools loop. THEN both drop `bin/dmesg` / `dmesg`; the order of the rest is unchanged. | R1 edited |

**Boot, Node runner (`tests/kernel-boot.test.mjs`)**

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| B1 | GIVEN `build/kernel/initramfs.cpio`. THEN its entries, in order, are exactly `dev, dev/console, init, bin, bin/sh, bin/cat, bin/ls, bin/mkdir, bin/rm, proc, tmp`, with today's modes, owners, mtime 0 and `5:1`, and each file equals its `.flt`. | 1 reworked (TOOLS without dmesg) |
| B2 | Unchanged: the archive is stored uncompressed inside the Image. | 1 unchanged |
| B3 | GIVEN our Image and tree in `machine()`. WHEN it runs until the console output first ends with `# `. THEN the whole console output is exactly `# `: no byte before it, so no kernel message, earlycon text or banner. The step count is a diagnostic (about 6.1M expected). The guard's failure text also names `m.steps` and `m.cpu.pc`, because a silent hang leaves no log tail. | in the Node test |
| B4 | GIVEN B3's prompt. WHEN SESSION' is typed, each command after the previous prompt. THEN each command's text is exactly its expected text. At the last prompt the whole console output equals `# ` followed by the eighteen expected texts concatenated, so nothing else was printed at any time, including init's respawn after `exit`. `m.stopped` is 0. The exact whole-output check replaces `MARKERS`, `assertInOrder`, `FORBIDDEN` and the dmesg shape check, which are deleted. | 1 reworked |

**Boot, packed page (same file; each site named separately)**

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| B5 | GIVEN `linux.html` packed from the same Image and tree, opened through `openPage`. WHEN it is pumped until the text ends with `# `. THEN `pre.textContent` is exactly `# `. WHEN SESSION' is typed through `onkeydown`. THEN every key is cancelled, and each command's text is exactly its expected text. | 1 reworked |
| B6 | GIVEN B5's last prompt. WHEN F8 is pressed. THEN the handler does not return false, and the last five lines are exactly `- Linux version`, `- init process`, `- login:`, `- # `, followed by `N now`, where N is a decimal integer of at least 1. WHEN F8 is pressed again. THEN the text still starts with the pre-F8 text, and no `N now` line remains. | in B5's test |
| B7 | Unchanged: the page text at the last prompt equals `term()` over the Node bytes. | 1 unchanged |

**Userland and breakdown**

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| U1 | GIVEN `tests/tools.test.mjs`. THEN AC1 builds and checks cat, ls, mkdir and rm (`NAMES` without dmesg), and AC7, the dmesg syslog test, is deleted together with the header lines about it. | AC1 edited, AC7 deleted |
| U2 | GIVEN `tests/userland.test.mjs`. THEN `programs()` requires `hello, init, sh, cat, ls, mkdir, rm`, and the budget test requires `init, sh, cat, ls, mkdir, rm` in `initramfs.list`. It still sums every `.flt` the list packs against 61,440. | 2 edited |
| U3 | `tests/sys.test.mjs` AC9 (syslog reaches the host kernel under qemu-user) is unchanged and still passes. `sys.h` keeps `syslog`. | 0 |
| D1 | GIVEN `KERNEL_REAL_BUILD=1 kernel/test-breakdown.sh` on the PRINTK-off volume. THEN DR1 passes, with "printk with level counts more than 0 records" relaxed to "the row is present with an integer count of 0 or more", because PRINTK off may leave none. The measured count goes in `m7.md`. | DR1 edited |

**Size, docs and versions (orchestrator gates; records, not unit tests)**

| AC | GIVEN / WHEN / THEN |
| --- | --- |
| S1 | GIVEN every `make kernel` run with `docker run -h lhtmlmeasure ...` (`MSYS_NO_PATHCONV=1 docker run --rm -h lhtmlmeasure -e LHTML_IN_CONTAINER=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools make kernel`, then `make size` the same way). WHEN the baseline (HEAD before commit 1), commit 1, commit 2 and commit 3 are each built and measured. THEN `make size CAP=393216` exits 0 on commit 3, with the total expected at 372,200 to 372,800 B. SIZE.md gets one change-log row per commit, each with the Image raw size and `linux.html` before and after. Expected savings: about 34,100, 200 to 350, and 3,226 B. The `.config` diff of commit 1 (symbols lost) goes in `m7.md`. Also record: whether `Linux version` still occurs in the Image, and whether a build with a random hostname gives an Image identical to the `-h lhtmlmeasure` one. |
| S2 | THEN `make size` (default 1 MiB cap) exits 0. `make test` gives fail 0. `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` passes 5 of 5 at commit 3. `kernel/test-build.sh` passes with fakes, and passes with `KERNEL_REAL_BUILD=1`. The boot test also passes at commit 1 if the test edits are split the same way. Otherwise it is run once at commit 2 or later. |
| S3 | THEN decision #4 in `docs/design.md` reads, in substance: **Boot messages:** kept in version 1 (tag `v1-410k`, 410,042 B). From version 2 (the 384 KiB goal, owner 2026-11-23, #81) the kernel is built with `PRINTK=n`: no boot log, no `dmesg`, and a failed boot shows nothing on the console; the inspector (F8, F9) is how to see a stuck machine. Every doc row of the Files table is done. A grep of `README.md`, `kernel/README.md`, `userland/README.md` and `web/README.md` finds no claim that our current kernel prints a boot log or ships `dmesg`, except where it is marked as version 1. |
| S4 | THEN `README.md`'s Versions section names `v1-410k` and its rebuild commands. `git rev-parse v1-410k` resolves (orchestrator check). No make variable is added. |

**Owner gates**
- **G0 (orchestrator):** `build/dts/machine.dtb` is byte-identical before and after the `machine.dts` comment edit.
- **G1 (owner, decision):** read the new decision #4 and the README Versions text, and accept the trade-off. With no boot log, a failed boot is a blank page, and only the inspector shows where the CPU is.
- **G2 (owner, browser from disk, network off):** open `linux.html`.
  - Before the prompt nothing appears; then exactly `# `. Note the time to the prompt.
  - Run `echo ok`, `ls /bin` (sh, cat, ls, mkdir, rm in some order, no dmesg) and `dmesg` (`dmesg: not found`).
  - F8 shows the register panel, map, hex view and a timeline of four `-` stages with a growing `now`. F9 steps, and F8 resumes.
- **G3 (owner, optional, what a failed boot looks like):** pack an Image cut to its first 524,288 bytes. For example, in `make shell`: `head -c 524288 build/kernel/Image > build/broken-Image && node tools/pack.js build/broken-Image build/dts/machine.dtb build/broken.html`. Open it: the console stays empty, and F8 shows the pc, `mcause` and `mepc` of wherever it stopped. Nothing to fix; it shows what debugging looks like now.

**Must-redden** (each traced to a case in its own AC; shared memory proc-20260902-must-redden-clause-needs-verified-mutant-attribution)

| Mutant | Killed by | Note |
| --- | --- | --- |
| PRINTK left on (fragment reverted) | B3: the console before `# ` holds the whole log. B5: the page text is the log + `\n# `. B6: line 1 is `N Linux version` (the ordered search finds it). B4's whole-output check also fails. | The banner holds `#1`, not `# `, so B3's run-until still stops at the shell prompt, and the exact check then fails. |
| PRINTK=y with a quiet console (`quiet`/`loglevel=0` in bootargs) | S1: the total stays about 410 KB > 393,216 | B3 to B6 pass, because the console is silent. Only size tells it apart. |
| `SERIAL_8250_CONSOLE` dropped | B3: `/dev/console` cannot open, so `# ` never appears and the guard fails (step and pc in the text) | |
| `LOG_BUF_SHIFT=12` left in | K1: the fragment check stops `make kernel` | |
| `/bin/dmesg` still packed | B1: the entry list has `bin/dmesg` | The session does not type `dmesg`, so B4 cannot catch it. |
| `initramfs.list` loses another entry, or reorders | B1 (exact order); B4 (`ls`, `cat`, `rm` texts) for a dropped tool | |
| shell or init prints an extra byte (for example on respawn) | B4: the whole-output equality | Per-command checks miss bytes printed between prompts only if they are outside a command's slice. The whole-output check closes that. |
| timeline made unordered (`# ` matched without `Linux version`) | B6: line 4 is `N # ` | The template is unchanged here; `tests/template.test.mjs` T3 covers the order too. |
| `INIT_STACK_NONE` line missing | S1 only (the commit-3 row shows no saving) | No behaviour differs. The fragment check keeps the line once it is written. |

**Pins.** B1's exact archive list is the guest filesystem, the product. The session cannot observe "no `/bin/dmesg`" without `ls /bin`, whose order (dcache order on ramfs) is unspecified. It is an existing test, edited by one entry. R1's config and listing lists are existing real-build pins, each edited by one entry. No new pin.

**Planned tests:** 0 new. Reworked: B1, the Node boot test (B3, B4) and the page boot test (B5, B6). Edited: tools AC1, userland `programs()` and budget, R1 and DR1. Deleted: tools AC7. Unchanged: B2, B7 and sys AC9.

## Out of Scope
- A printk-free or minimal console in place of 8250, the serial core, tty and n_tty (#78/#79, OQ1); context mixing (#77); kernel patches.
- Changing or dropping the page's boot timeline (D3), and `make INSPECTOR=0` (#66).
- Dropping `bootargs = "earlycon"` from the tree (D4).
- Fixing `KBUILD_BUILD_HOST` in `build.sh` (#70).
- A `PRINTK` make variable, or any build of v1 from HEAD (D1).
- Making the init or shell print a banner or boot marker to feed the timeline (it costs bytes and only replaces log text).
- Hosting and charset (M8).

## Review tier
`standard`: it changes the shipped kernel's configuration, removes a shipped program, and reworks the opt-in boot tests.

## Size impact
- **Kernel:** `PRINTK=n` (with `LOG_BUF_SHIFT` gone) saves about 34,100 B in the file. That is the experiment's 410,042 -> 375,899, in line with the assessment's 25 to 35 KB. `INIT_STACK_NONE` saves about 3,226 B on top (3,474 B alone).
- **User programs:** `dmesg` removed, about 200 to 350 B.
- **Page, unpacker, inspector, emulator:** 0 B. Emulator budget: 0 of 12,288 B (0%).
- **Expected total:** 372,200 to 372,800 B. That is about 20.4 to 21.0 KB under 393,216 and about 676 KB under the 1 MiB cap.
- **Boot time:** the first prompt at about 6.1M steps instead of 6.9M, because no console output is formatted or written.
- **Cut first if S1 misses 393,216** (not expected; there is about 20 KB of margin):
  1. drop the timeline (about 130 B, D3);
  2. drop `bootargs` (D4);
  3. then the patch levers in the assessment.
