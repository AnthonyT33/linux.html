# 0047 Pack the initramfs into the kernel image (#52, Milestone 6)

## Summary
`make kernel` now builds the userland first. The kernel build then packs a fixed root filesystem into `Image`, through `CONFIG_INITRAMFS_SOURCE` and with no compression. The filesystem is `/dev`, `/dev/console`, `/init` (= `build/userland/hello.flt`) and the `/bin`, `/proc` and `/tmp` mount points. Every entry has mtime 0, so two builds give the same archive bytes.

`kernel/build.sh` keeps a copy of the archive as `build/kernel/initramfs.cpio` and prints its `cpio -tv` listing just before the build-time line.

Our kernel no longer stops at "No working init found". It runs `/init`, which prints `hello` and exits 0, and the kernel then panics with `Attempted to kill init! exitcode=0x00000000`. That holds both in the Node runner and in the packed page.

Learning goal: what an initramfs is (a newc cpio that the kernel unpacks into its RAM root before it runs process 1), how kbuild builds one from a `gen_init_cpio` list, and why the console device has to be in the archive when there is no devtmpfs. Read first:
- kernel `Documentation/driver-api/early-userspace/early_userspace_support.rst` and `buffer-format.rst`;
- `usr/gen_init_cpio.c` (its usage text), `usr/gen_initramfs.sh` and `usr/Makefile`;
- in `init/main.c`: `console_on_rootfs` and `kernel_init`;
- `Documentation/kbuild/reproducible-builds.rst` (the "Timestamps" section).

Facts from the repo (read, not inferred):
- The current `build/kernel/config` has `CONFIG_BLK_DEV_INITRD=y`, `CONFIG_INITRAMFS_SOURCE=""`, all seven `CONFIG_RD_*=y`, `CONFIG_INITRAMFS_PRESERVE_MTIME=y`, `# CONFIG_DEVTMPFS is not set` and `# CONFIG_PROC_FS is not set`.
- No devtmpfs means `/dev/console` must be a static node in the archive. Without it, `console_on_rootfs` cannot open a console and `/init` has no stdout.
- 0046 F1 (smoke kernel, QEMU) showed that `hello.flt` as `/init` with a `/dev/console` node (c 5 1) prints `hello` and panics with `exitcode=0x00000000`.

## Assumptions & Open Questions
Each item is a decision with a default already applied. The owner may object to any of them. None of them blocks the slice.

1. **The list lives in `userland/initramfs.list` [decision].** It describes the guest's root filesystem, and it changes when the userland changes (#53 adds `file /bin/sh ...` beside `sh.c`). The kernel build only reads it. Putting it in `kernel/` would mean every new program edits two directories.
2. **Absolute container paths [decision].**
   - The fragment says `CONFIG_INITRAMFS_SOURCE="/work/userland/initramfs.list"`, and the list's file line reads `/work/build/userland/hello.flt`.
   - kbuild runs `gen_initramfs.sh` in the objtree (`/kbuild/out`, a volume), so a relative path would resolve against the volume, not the repo. Every container run already mounts the repo at `/work` (Makefile `DOCKER`, CI, every README), so absolute paths need no new code in `build.sh`.
   - Rejected: having `build.sh` generate the fragment line or the list (more code, and a second source of truth), and `${VAR}` expansion in the list (it works for file locations only, not for `INITRAMFS_SOURCE`).
   - Cost: `kernel/test-build.sh`'s real-build block reads the repo's list and `hello.flt` even though it works in a temp copy of `kernel/`.
3. **Fixed time through `KBUILD_BUILD_TIMESTAMP=@0`, exported unconditionally by `build.sh` [decision].**
   - kbuild passes it to `gen_initramfs.sh -d`, which becomes `gen_init_cpio -t 0`. Kbuild ignores `SOURCE_DATE_EPOCH`.
   - This follows 0046 OQ4, where flatcc.sh sets `SOURCE_DATE_EPOCH=0` unconditionally. A caller's environment cannot change it.
   - Side effect: kbuild puts `KBUILD_BUILD_TIMESTAMP` into the banner verbatim, so it ends `#1 @0` (about 26 B shorter; raw Image size is unchanged), and `KBUILD_BUILD_VERSION=1` is also exported so a relink does not bump the build counter (spec gap found in #52). No marker checks the date.
   - It is still unconfirmed for 6.18 that `-t` also sets regular-file mtimes (gate G0a). If it does not, stop and re-dispatch the architect. Do not touch `build/userland/hello.flt`'s mtime, because that breaks make's incremental rules.
4. **Entry order follows the issue [decision]:** `dev`, `dev/console`, `init`, `bin`, `proc`, `tmp`. `dev` must come before `dev/console`, because the unpacker does not create parent directories. Modes:
   - `/dev`, `/bin` and `/proc`: 0755;
   - `/dev/console`: 0600, c 5 1 (as in the kernel's own `default_cpio_list`);
   - `/init`: 0755;
   - `/tmp`: 1777.

   uid and gid are 0 everywhere. `/bin` stays empty until #53, and nothing mounts `/proc` or `/tmp` until init does (#53). `PROC_FS` stays off here.
5. **`make kernel` depends on `make userland` through the root Makefile (`kernel: userland`) [decision].** This is the existing prerequisite pattern (`all: dtb`, `test: riscv-tests ref-image dtb`). On the host it means two container runs. `build.sh` does not run make itself.
   - If `hello.flt` is missing when `build.sh` runs directly, kbuild's `gen_init_cpio` fails with an error naming the file, and `set -e` stops the run with no Image. No extra check is added.
   - Kbuild's `.initramfs_data.cpio.d` lists `hello.flt`, so a rebuilt `hello.flt` regenerates the archive (gate G2).
6. **Uncompressed, `CONFIG_INITRAMFS_COMPRESSION_NONE=y` [issue].** The page compresses everything once (design "Packing"). The choice would default to GZIP because `RD_GZIP=y`, so the fragment must set NONE.
7. **The `RD_*` decompressors are not cut here [default: out of scope].**
   - All seven are on, and with a built-in uncompressed archive and no external initrd, none of them is needed. They are likely tens of KB of `Image`.
   - The issue's scope is fixed, and kernel option cuts are Milestone 7. G0e measures the saving, and the orchestrator logs it in `docs/notes/size-candidates.md`. The same goes for `INITRAMFS_PRESERVE_MTIME` and `BINFMT_ELF_FDPIC` (we load only bFLT).
8. **No emulator change is expected [ASSUMPTION; G0c].**
   - Our kernel has never run user code on our emulator. U-mode entry and `ecall` from U are covered by 0025, but no boot has exercised them.
   - Default if G0c fails: stop and open an emulator issue that blocks #52. The slice does not widen.
   - Any diff under `emulator/` in this slice is a REQUEST CHANGES finding.
9. **The timeline is unchanged.** `Run /init as init process` still matches the `init process` marker. `login:` and `# ` stay `-` until #53.
10. **Not decomposed.** The slice is a list file, two fragment lines, about 6 lines in `build.sh`, one Makefile word, and test and doc edits.

## Data Model Delta
There is no persistent data, access control, audit trail or multi-row transaction. Inputs are committed files plus `build/userland/hello.flt`.

**Trust boundary.**
- `KBUILD_BUILD_TIMESTAMP` is fixed by `build.sh`. A caller's value is overwritten, and AC4 proves it with a caller value of `@12345`.
- The list is a committed file. The only payload it names is `/init`, a build output of `make userland`.

**Atomicity.** `build.sh` already deletes its outputs before any work, so a failed run leaves none of them. `initramfs.cpio` joins that list.

**New `userland/initramfs.list` (implementer).**
- It uses gen_init_cpio's format, with a short why-comment header (`#` lines are allowed).
- It has six entry lines, in OQ4's order and modes: `dir /dev`, `nod /dev/console 0600 0 0 c 5 1`, `file /init /work/build/userland/hello.flt 0755 0 0`, `dir /bin`, `dir /proc`, `dir /tmp 1777 0 0`.
- No other entries.

**`kernel/config.fragment` (implementer).** Append two option lines, each with a why-comment directly above it (rule B12):
- `CONFIG_INITRAMFS_SOURCE="/work/userland/initramfs.list"`: built in from our list (`/work` is where every container run mounts the repo, OQ2).
- `CONFIG_INITRAMFS_COMPRESSION_NONE=y`: the page compresses once, and the choice would otherwise default to GZIP.

Also update the header comment's "Milestone 6 supplies the archive" line above `BLK_DEV_INITRD`. The existing fragment check fails the build if either new line does not hold.

**`kernel/build.sh` (implementer).**
- `export KBUILD_BUILD_TIMESTAMP=@0`, unconditionally, next to `LC_ALL=C`. Its why-comment names the initramfs mtimes and reproducibility.
- The `rm -f` at the start also removes `$OUT/initramfs.cpio`.
- After `make Image`:
  - copy `$KB/out/usr/initramfs_data.cpio` to `$OUT/initramfs.cpio` (G0b confirms the path);
  - print its `cpio -tv` listing to stdout, one line per entry;
  - then print the build-time line as today, which stays the last stdout line and the only line in `build-time.txt`.
- About 6 lines.

**Root `Makefile` (implementer).**
- `kernel: userland ## Build userland, then fetch, patch, configure and build the pinned kernel (with its initramfs) into build/kernel/Image`.
- The recipe is unchanged.

**`tests/kernel-boot.test.mjs` (test-writer).** Same opt-in and gating rules as 0044.
- The new panic is `P = 'Kernel panic - not syncing: Attempted to kill init! exitcode=0x00000000'`, and `E = '---[ end ' + P`.
- The ordered marker list L becomes:
  1. to 6. as in 0044 (`Linux version ${V}` through `console [ttyS0] enabled`);
  7. `Run /init as init process`;
  8. a whole line equal to `hello` (a trailing CR is ignored);
  9. P;
  10. E.
- **Forbidden substrings N:**
  - `No working init found`;
  - `Failed to execute`;
  - `unable to open an initial console`;
  - `Run /sbin/init`.
- **The initramfs tests** need `build/kernel/initramfs.cpio` (hint `make kernel`) and `build/userland/hello.flt` (hint `make userland`).
  - They parse newc in the test as an independent oracle: a 110-byte ASCII header of magic `070701` and 13 hex fields; the name padded to 4 B from the header start; the data padded to 4 B. The walk stops at `TRAILER!!!`.
  - They never use kbuild's or the build's own listing.
- About +45 lines; the file stays under 250.

**Other files**

| File | Change | Owner |
|---|---|---|
| `kernel/test-build.sh` | fake `make`'s `Image` target also writes a real newc archive at `$o/usr/initramfs_data.cpio` with a dir `lhtml-a` then a file `lhtml-b`; B1a, B10a, B13 (new), R1, R2 edits (AC1 to AC4) | test-writer |
| `tests/makefile-test.sh` | AC11 | test-writer |
| `tests/README.md` | kernel-boot entry: hello and the kill-init panic, the initramfs tests, needs `make userland` | test-writer |
| `kernel/README.md` | an "Initramfs" section covering the list's location, NONE, `KBUILD_BUILD_TIMESTAMP=@0`, the new output `initramfs.cpio`, the listing, `make kernel` building userland first, and the `/work` path rule | implementer |
| `userland/README.md` | the root filesystem in `initramfs.list`; adding a program now also means adding a `file` line | implementer |
| `README.md` line 27, `web/README.md` lines 102 and 120 | our kernel now runs `/init` (hello) and panics when it exits; the timeline row's 6.18 column reads `Run /init as init process` | implementer |
| `docs/notes/m6.md`, `docs/SIZE.md`, `docs/notes/size-candidates.md` | the G0, G2 and G3 results; RD_* candidate (OQ7) | orchestrator |
| Unchanged | `emulator/`, `web/*.js`, `web/template.html`, `tools/`, `dts/`, `userland/*.c`, `userland/sys.h`, `userland/Makefile`, CI | - |

**Pins.** PROJECT.md names no pin registry, and there is no migration or schema artifact.
- AC5's exact entry list is the guest filesystem the kernel unpacks, read from the build output. No guest program can stat `/bin`, `/proc` or `/tmp` yet (that needs init or a shell, #53), so behaviour cannot observe it. That is why it is a pin.
- R1's lines are the existing wanted-config pattern.
- AC11 is the existing stub-docker log pattern.
- No test asserts a size, a hash or a step count.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**AC1 config (R1, opt-in `KERNEL_REAL_BUILD=1`, +3 assertions).**
- GIVEN `/work/build/userland/hello.flt` exists (otherwise R1 fails with the hint `make userland`) WHEN the cold real build runs THEN:
  - it exits 0;
  - `build/kernel/config` has `CONFIG_INITRAMFS_SOURCE="/work/userland/initramfs.list"` and `CONFIG_INITRAMFS_COMPRESSION_NONE=y`;
  - its stdout has lines ending in ` dev`, ` dev/console`, ` init`, ` bin`, ` proc` and ` tmp`, in that order, and the `dev/console` line starts with `c`.

**AC2 build.sh keeps the archive (default suite, B1a and B10a edits, +2 assertions).**
- **a.** B1a: `build/kernel/initramfs.cpio` is byte-equal to `$KB/out/usr/initramfs_data.cpio`.
- **b.** B10a: after a failed `make Image`, a stale `build/kernel/initramfs.cpio` is gone.

**AC3 the listing (default suite, B13 new, 1 test).**
- GIVEN the fake build WHEN `build.sh` exits 0 THEN stdout has a line ending in ` lhtml-a` that starts with `d`, and after it a line ending in ` lhtml-b`.
- Both come before the last stdout line, which is still the build-time line. B2 is unchanged and still passes.

**AC4 two builds, same archive (R2 edit, +2 assertions).**
- GIVEN the cold build's `initramfs.cpio` is saved WHEN:
  - `$RT/kb/out/usr/initramfs_data.cpio` is deleted;
  - `/work/build/userland/hello.flt` is touched (after a 1 s sleep);
  - the warm build runs with the caller environment `KBUILD_BUILD_TIMESTAMP=@12345`;
- THEN:
  - it exits 0 (existing);
  - the warm `initramfs.cpio` is byte-identical to the cold one;
  - the existing "Image identical" assertion still holds.

**AC5 archive content (kernel-boot, 1 test, opt-in).**
- GIVEN `build/kernel/initramfs.cpio` THEN it starts with `070701`, and its entries before `TRAILER!!!` are exactly, in order:

  | name | mode | rdev |
  |---|---|---|
  | `dev` | 040755 | |
  | `dev/console` | 020600 | 5:1 |
  | `init` | 0100755 | |
  | `bin` | 040755 | |
  | `proc` | 040755 | |
  | `tmp` | 041777 | |

- Every entry has uid 0, gid 0 and mtime 0.
- The data of `init` is byte-equal to `build/userland/hello.flt`.

**AC6 uncompressed (kernel-boot, 1 test, opt-in).** GIVEN `build/kernel/Image` and `build/kernel/initramfs.cpio` THEN the whole archive occurs verbatim in `Image`: `Buffer.indexOf` of the archive bytes is ≥ 0. The offset goes out as a diagnostic.

**AC7 Node boot runs hello (kernel-boot test 1, rewritten).**
- GIVEN `machine(Image, machine.dtb)` WHEN it runs until E plus a line break (guard 1e9) THEN:
  - L's markers appear in order;
  - no substring of N appears;
  - the last non-empty line starts with E;
  - `m.stopped === 0`.
- WHEN 2e7 more steps run THEN no byte is added and `m.stopped` stays 0.
- The bytes are kept for AC9.

**AC8 page boot runs hello (kernel-boot test 2, edited).**
- GIVEN `pack(...)` of our Image and DTB (exit 0) WHEN it is pumped until E (guard 100,000) THEN:
  - `loadError` is null;
  - the text has a whole line `hello` and P, and no substring of N;
  - the last non-empty line starts with E;
  - 300 more callbacks leave it unchanged.
- The F8 timeline checks of 0044 AC5 are unchanged and still pass.

**AC9 same text twice (kernel-boot test 3, unchanged).** The page text equals `term()` of AC7's bytes.

**AC10 docs.** Every row of the Other files table is done (reviewer D1).

**AC11 make kernel builds userland first (`makefile-test.sh`, 1 check).**
- GIVEN the stub docker WHEN `make kernel` runs on the host THEN the log has a `linuxhtml-tools make -C userland` run on an earlier line than the `kernel/build.sh` run.
- The existing two `host kernel` checks are unchanged and still pass.

**Planned tests:**
- `kernel/test-build.sh`: +1 test (B13), plus assertions in B1a, B10a, R1 and R2;
- `kernel-boot.test.mjs`: +2 (AC5, AC6), and tests 1 and 2 rewritten;
- `makefile-test.sh`: +1 check.

**Must-redden** (each traced through the named case with the mutant applied; shared `proc-20260902-must-redden-clause-needs-verified-mutant-attribution`):

| Mutant | Killed by | Survives |
|---|---|---|
| list without the `nod /dev/console` line | AC7 and AC8 (no `hello` line; N's "unable to open an initial console"); AC5 | AC4, AC6 |
| `dev/console` listed before `dev` | AC5 (order); AC7 (mknod fails, so there is no console) | AC6 |
| list without `/init` | AC7 and AC8 (no marker 7; "No working init found"); AC5; AC1 listing | AC6 |
| `/init` mode 0644 | AC7 (N's "Failed to execute", then no init); AC5 | AC1, AC6 |
| `/tmp` 0755, or `/bin`, `/proc` or `/tmp` missing, or entries reordered (`dev` still first) | AC5 only; AC1 listing for a missing or reordered entry | AC7, AC8 |
| console `c 4 1` | AC7 (no console, no `hello`); AC5 (rdev) | AC6 |
| fragment `INITRAMFS_COMPRESSION_GZIP=y` instead of NONE | AC6 (the raw archive is not in Image); AC1 (config line) | AC5 (the kept archive is the same), AC7 |
| fragment without the `INITRAMFS_SOURCE` line | AC1 (the fragment check fails on NONE, a hidden choice, so the build exits non-zero) | the default suite |
| no `KBUILD_BUILD_TIMESTAMP` | AC5 (mtimes are the build time); AC4 (the warm dirs' mtimes differ from the cold) | AC7, AC6 |
| timestamp only as a default (`${KBUILD_BUILD_TIMESTAMP:-@0}`) | AC4 (the warm run's mtimes are 12345; the Image banner differs) | AC5 (the build has no caller value) |
| fixed time reaches dirs but not files | AC5 (`init` mtime ≠ 0); AC4 (the touched `hello.flt`) | AC7 |
| `build.sh` does not copy the archive | AC2a; AC5 and AC6 (missing, hint) | AC7 |
| stale `initramfs.cpio` not deleted at start | AC2b | AC2a |
| listing printed after the build-time line | B2 (last line); AC3 (order) | AC2 |
| no listing, or the list file printed instead of the archive | AC3 (`lhtml-a` and `lhtml-b` are in no list); AC1 | AC2 |
| `kernel:` without the `userland` prerequisite | AC11 | the in-container and real-build checks (`hello.flt` left by earlier runs) |
| a diff under `emulator/` | reviewer D2 | - |

**Reviewer checks.**
- **D1.** Every Other files row is done.
- **D2.** No code diff under `emulator/`.
- **D3.** Each new fragment line, and the `KBUILD_BUILD_TIMESTAMP` export, has a why-comment. The list has its header comment.
- **D4.** No variable "for later" (no list-path override, no `INITRAMFS=`).

**Orchestrator gates.**
- **G0 (before red, scratch build):**
  - **a.** All six entries show mtime 0, `/init` included (`cpio -tv`: `Jan  1  1970`). If not, OQ3's fallback applies.
  - **b.** The archive path is `/kbuild/out/usr/initramfs_data.cpio`, and its bytes are found in `Image`.
  - **c.** Node boot of the result: markers 7 to 10 appear. If not, OQ8's fallback applies.
  - **d.** Image raw and gzip delta.
  - **e.** Image raw and gzip with all seven `RD_*` off, for OQ7.
- **G1.** In the container: `make test` (fail 0), `sh tests/makefile-test.sh` and `sh kernel/test-build.sh`.
- **G2.**
  - `make kernel` prints the listing.
  - `KERNEL_REAL_BUILD=1 sh kernel/test-build.sh` (R1 to R5 pass).
  - `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` (5 pass).
  - Edit `hello.c` locally (unstaged), then run `make kernel` and check that `initramfs.cpio` changed. Revert.
  - Run makefile-test before `make kernel`: its clean block deletes `build/`.
- **G3.** `make size` exits 0. Record it in `docs/SIZE.md`.
- **G4.** The browser pane boot (the 0044 G4 procedure) shows `hello` and P.

## Out of Scope
- Persistent disk.
- Our own `init`, mounting `/proc` and `/tmp`, the shell, `/bin` contents (#53), and `PROC_FS` and tmpfs options.
- Kernel option cuts: `RD_*`, `INITRAMFS_PRESERVE_MTIME`, `BINFMT_ELF_FDPIC` (OQ7, Milestone 7). Making the whole `Image` reproducible (`KBUILD_BUILD_USER`/`HOST`).
- Any emulator change (OQ8). Moving the login/shell tests off the reference kernel.
- Power-off and stopping the post-panic busy loop.

## Review tier
`standard`: it changes the kernel config and build path, what `make` ships, and the boot behaviour the milestone rests on.

## Size impact
- **`linux.html`: about +600 to +1,000 B.**
  - The archive is about 1,536 B: 6 entries plus a trailer, padded to 512 B by gen_init_cpio. It replaces the default archive of about 512 B (`/dev`, `/dev/console`, `/root`), so the raw Image grows by about 1 KB.
  - The ASCII-hex headers gzip well, and `hello.flt` is 304 B. That gives about +450 to +750 B gzipped, times 4/3 for base64.
  - The margin today is about 64 KB under the cap. G0d and G3 measure it.
- **Emulator (12,288 B budget): 0 B (0%).**
- **The banner date** changes text but keeps the same length: 0 B.
- **Cut first if tight:**
  - the seven `RD_*` decompressors (OQ7, likely tens of KB raw, measured in G0e);
  - then `INITRAMFS_PRESERVE_MTIME` and `BINFMT_ELF_FDPIC`;
  - nothing in this slice's own additions can be cut: six entries is the minimum the issue names.
- **Tooling (not shipped):** `build.sh` gains about 6 lines, `kernel-boot.test.mjs` about 45, and `test-build.sh` about 25.

Memory used:
- `proc-20261121-makefile-container-wrapper` (`$(RUN)`, prerequisite targets, `##` help);
- `proc-20261121-size-first-dev-loop` (Size impact);
- `proc-20261121-kernel-pin-618` (6.18.64 behaviour);
- shared `proc-20260902-must-redden-clause-needs-verified-mutant-attribution`.
