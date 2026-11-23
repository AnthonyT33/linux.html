# 0041 Kernel fetch-and-build script for the pinned release (#45)

## Summary
First Milestone 5 slice: build our own kernel from the pinned 6.18.64 tarball, reproducibly, in the toolchain container.
- **`kernel/build.sh`** (new, POSIX sh, runs in the container). One run does, in order:
  - fetch and verify the tarball by calling `kernel/fetch.sh` (reused, unchanged);
  - extract it and apply `kernel/patches/*.patch` in byte order, only when the cached tree does not match (stamp rule, below);
  - `make tinyconfig`, merge `kernel/config.fragment`, `make olddefconfig`, then check every fragment line held;
  - `make Image` out of tree with the Buildroot cross-compiler;
  - copy `Image` and the final `.config` to `build/kernel/`, and print and save one build-time line.
- **Where it builds.** Source tree and objects live in a new Docker volume `lhtml-kernel` mounted at `/kbuild`, not in the repo mount (OQ2). Only the outputs land in the repo, under the already git-ignored `build/kernel/`.
- **`make kernel`** (new target): runs `kernel/build.sh` in the container with the volume. `make`, `make test` and the `KERNEL` default are unchanged.
- **`kernel/config.fragment`** (new): the four lines that turn `tinyconfig` into an RV32, no-MMU, M-mode kernel (OQ6). Choosing real options is #46.
- **Dockerfile:** adds `flex`, `bison`, `libssl-dev` and `libelf-dev` to the distro-tools layer (proc-20261121-kernel-build-host-deps). `bc` is already in the Buildroot prerequisites layer. `tools/versions.sh` reports the new tools.
- **Tests.** `kernel/test-build.sh` (new, run by hand in the container, like `test-fetch.sh`). By default it uses only fakes: a fake source tarball, stub `make` and `wget`, and real GNU `patch`, so it takes seconds. With `KERNEL_REAL_BUILD=1` it also runs a real cold and warm build. `tests/makefile-test.sh` gains the `make kernel` wiring checks.
- **Shipped bytes: 0.** `linux.html` still packs the reference Image.
- **Length.** About 29 KB, over the 25 KB target. The cache rule, the five kinds of patch failure and the fragment check each need their own fixture cases and mutant rows.

## Assumptions & Open Questions
Each item is a default that was applied. The owner may object to any of them.

1. **Issue text.** This role has no shell, so the issue was not read. Scope comes from the dispatch, design.md ("Repo layout": `kernel/` holds the config fragment, patches and build script, and the source is downloaded, not committed; Milestone 5) and m1.md (#9 probe, #82 side findings).
2. **Build in a named volume, not under `/work` [decided].**
   - Docker Desktop's Windows bind mount is case-insensitive. The kernel tarball holds names that differ only in case, such as `include/uapi/linux/netfilter/xt_CONNMARK.h` and `xt_connmark.h`. Extracting it onto `/work` would silently overwrite one file with the other.
   - The mount is also slow for the roughly 90,000 small files.
   - Every earlier kernel build here used a volume: `lhtml-br` for Buildroot, `lhtml-k` for the probes.
   - So: `KERNEL_BUILD` defaults to `/kbuild`, and `make kernel` mounts `lhtml-kernel` there. Docker creates the volume on first use.
   - `make clean` removes `build/` but not the volume. `docker volume rm lhtml-kernel` forces a cold build. Running `kernel/build.sh` inside `make shell` without the volume builds into the container's own filesystem, which is lost on exit. `kernel/README.md` says so.
3. **`.gitignore`: no change.** `kernel/.cache/` (the tarball) and `build/` (the outputs) are already ignored, and the out-of-tree build dir is in the volume. The stale `kernel/linux-*/` line from #8 is harmless and stays.
4. **Volume layout [decided].**
   - `$KERNEL_BUILD/src`: the extracted, patched tree. Kbuild never writes into it.
   - `$KERNEL_BUILD/out`: the `O=` build dir.
   - `$KERNEL_BUILD/stamp`: identifies the tree.
5. **Stamp rule: incremental, and correct when the inputs change.**
   - The stamp text is the pinned `KERNEL_SHA256`, followed by the name and SHA-256 of each patch in application order. `build.sh` computes it on every run.
   - If `stamp` exists and equals that text, `src` and `out` are reused untouched: no extract, no patch.
   - Otherwise `build.sh` removes `stamp`, `src` and `out`, extracts the tarball, applies every patch, and writes `stamp` last.
   - So a version bump or any patch change (added, removed, renamed or edited) rebuilds from scratch. Re-extracting resets every file time anyway, so wiping `out` with it costs nothing extra.
   - A fragment change does **not** wipe anything. The config is regenerated on every run, and kbuild recompiles only what the changed symbols touch. That keeps #46's edit-build loop fast.
6. **Minimal fragment (the four lines `kernel/config.fragment` holds):**
   - `CONFIG_NONPORTABLE=y`, because `ARCH_RV32I` depends on it (it is also in the #9 probe fragment and Buildroot's).
   - `CONFIG_ARCH_RV32I=y`, because the Base ISA choice defaults to RV64I.
   - `# CONFIG_MMU is not set`.
   - `CONFIG_RISCV_M_MODE=y`. `allnoconfig`, which tinyconfig is built on, turns every prompted bool off, including M_MODE (`default y`, `depends on !MMU`). Without it the kernel is S-mode: it expects SBI firmware and has `PAGE_OFFSET` 0x80200000. Our machine has no firmware and loads the image at 0x80000000 (m1.md, entry conditions). With M_MODE the entry conditions match. (Real build, 6.18: there is no `CONFIG_PAGE_OFFSET` symbol, and with `PHYS_RAM_BASE_FIXED` unset the nommu kernel links at address 0 (`_start` is 0x0 in System.map). Fixing the link address at 0x80000000 is #46's job; this slice asserts no link address.)
   - **[ASSUMPTION, not verified live]** tinyconfig plus these four lines links an `Image`. G2/R1 are the proof. If the link fails, the implementer adds only the options the error names, each with a one-line comment saying why, and the orchestrator records them in `docs/notes/m5.md`. No boot is expected: `PRINTK`, the console, `BINFMT_FLAT` and the initramfs are #46's choices.
7. **Config is regenerated every run** (tinyconfig, merge, olddefconfig). It takes seconds, and it avoids a second staleness rule. Kconfig rewrites `.config`, but fixdep keeps per-symbol dependencies, so an identical config recompiles nothing. R2/G2 prove this: a warm run prints no `  CC ` line and gives a byte-identical `Image`. If the real warm run does recompile, the slice goes back to the implementer, who then skips config regeneration when the fragment and the stamp are unchanged.
8. **Fragment check [decided].**
   - `merge_config.sh -m` does not run Kconfig. `olddefconfig` then silently drops any option whose dependencies are unmet. This already happened once: Buildroot's `CONFIG_SLOB=y` was dead on 6.18 (m1.md, #12).
   - So after `olddefconfig`, `build.sh` checks every fragment line. Comment lines other than `# CONFIG_X is not set`, and blank lines, are ignored.
   - A `CONFIG_X=v` line holds only if `.config` has exactly that whole line.
   - A `# CONFIG_X is not set` line holds if `.config` has no line starting `CONFIG_X=`. Either the comment form or no mention at all is fine, because an invisible symbol is n.
   - The first line that does not hold stops the build before `make Image`.
9. **"Missing or failing patch" defined.** There is no series file: the patches are the `*.patch` files in `kernel/patches/`, applied in byte order of their names (`LC_ALL=C`), with `-p1` (git format), and named `NNNN-topic.patch`. Other files there (a README) are ignored. A run stops on any of these:
   - a hunk that does not apply exactly: an offset is fine, but fuzz is not. A fuzzy apply after a version bump can put a change in the wrong place without any warning;
   - a patch that names a file missing from the tree;
   - a zero-byte `.patch` file (a forgotten placeholder);
   - a patch that is already applied, for example one that a version bump made upstream.

   Patching never prompts and never assumes a patch is reversed, so the run cannot hang or silently un-apply a change. A missing or empty `kernel/patches/` means zero patches. Git stores no empty dirs, so the dir does not exist until #46 or later adds a patch.
10. **Failure messages.**
    - On stderr, prefixed `build.sh: `, with a non-zero exit (the `fetch.sh: checksum mismatch` convention).
    - A patch failure: `build.sh: patch <file name> failed`, after patch's own output.
    - A fragment failure: `build.sh: config.fragment: <the line> not in final .config`.
    - A fetch failure keeps `fetch.sh`'s own message. A compile failure keeps kbuild's.
11. **Stale outputs are never left behind.** At the start of each run, `build/kernel/Image`, `config` and `build-time.txt` are deleted. They are written again only after `make Image` succeeds. So `make KERNEL=build/kernel/Image` can never pack an Image from an earlier run without noticing.
12. **Build time [decided]: a log line and a file, not SIZE.md.**
    - The last stdout line is exactly `kernel build: <S>s (<M> min) on <N> cores, Image <B> B, <YYYY-MM-DD>`, for example `kernel build: 95s (1 min) on 8 cores, Image 812345 B, 2026-11-22`. This is `tools/qemu-build.sh`'s shape plus the Image size.
    - S is the whole run's wall time, M = floor(S/60), N = `nproc`, B is the size of the `Image` copy, and the date is UTC.
    - The same line goes to `build/kernel/build-time.txt`.
    - SIZE.md logs size changes, so a time does not belong there. The orchestrator records the cold and warm lines from G2 in `docs/notes/m5.md`.
13. **Trust in the cached tree.** `fetch.sh` re-verifies the tarball on every run, because `build.sh` calls it first. The extracted tree in the volume is trusted once it is stamped, like any kbuild `O=` cache: re-hashing about 90,000 files would defeat the incremental build. `docker volume rm lhtml-kernel` resets it. This is weaker than `ref-image`'s re-derive-every-run rule, and on purpose.
14. **Host deps.**
    - `flex` and `bison` are needed by Kconfig itself (`make tinyconfig` fails with `flex: not found`).
    - `libssl-dev` and `libelf-dev` are listed by the issue and the memory entry. tinyconfig may not need them (no module signing, no objtool on riscv), but #46's options might. They cost image MB, not shipped bytes.
    - They go in the distro-tools RUN, so the 30-minute Buildroot layer stays cached. Node and terser rebuild, which takes minutes.
15. **Tests not in `make test`.** This follows m1.md: shell tests run by hand in the container. The default suite never builds a kernel. The real build is opt-in (`KERNEL_REAL_BUILD=1`) and is otherwise an orchestrator gate. CI is unchanged.
16. **CRLF.** A Windows checkout with `core.autocrlf=true` would give CRLF patches, whose context lines then fail to match, and a CRLF fragment (`CONFIG_X=y\r`). `.gitattributes` gains `*.patch` and `kernel/config.fragment` with `text eol=lf` (the proc-20261121-buildroot-reference-boot CRLF trap).
17. **Not decomposed.** One script, one target, one Dockerfile line and one test file. Every check below was run against each step of the script.

## Data Model Delta
No persistent data, access control or audit trail.

| File | Change | Owner |
| --- | --- | --- |
| `kernel/build.sh` (new, executable) | The operation below | implementer |
| `kernel/config.fragment` (new) | The four lines of OQ6, with a header comment (#46 owns the options) | implementer |
| `Makefile` | `kernel` target `## Fetch, patch, configure and build the pinned kernel into build/kernel/Image`; `RUN_K` = `$(DOCKER) -v lhtml-kernel:/kbuild $(IMAGE)` on the host, empty in the container; `kernel` in `.PHONY`. Not `-it`. No other target depends on it. | implementer |
| `Dockerfile` | distro-tools layer: `flex`, `bison`, `libssl-dev`, `libelf-dev`, each with a why-comment | implementer |
| `tools/versions.sh` | `show flex`, `show bison`, `show bc`, and capability checks that `openssl/ssl.h` and `gelf.h` are installed (MISSING makes it exit 1) | implementer |
| `.gitattributes` | `*.patch` and `kernel/config.fragment` `text eol=lf` | implementer |
| `kernel/README.md` | build.sh, `make kernel`, the volume and why (OQ2), the stamp rule, the patch naming, order and no-fuzz rule, the fragment check, outputs, cold rebuild, the Windows no-make command, test-build.sh and its opt-in | implementer |
| `kernel/test-build.sh` (new, executable) | B1 to B11, R1 and R2 | test-writer |
| `tests/makefile-test.sh` | MK1 to MK3 | test-writer |
| `tests/README.md` | One line for `kernel/test-build.sh` and its run command | test-writer |
| `docs/notes/m5.md`, `docs/notes/m1.md` (versions table) | Times, Image size, flex and bison versions | orchestrator |
| Unchanged | `kernel/fetch.sh`, `kernel/VERSION`, `kernel/test-fetch.sh`, `.gitignore`, `emulator/`, `web/`, `tools/pack.js`, `make all`'s `KERNEL` default, CI | - |

**The operation, `kernel/build.sh` (no arguments; exit 0, or non-zero with a message).**
Env overrides, all of them test hooks: `KERNEL_BUILD` (default `/kbuild`), and `KERNEL_VERSION_FILE` and `KERNEL_CACHE`, which pass through to `fetch.sh`. It reads the same VERSION file `fetch.sh` reads. Paths are relative to the script's own directory, so a copy of `kernel/` in a temp tree is fully isolated, and its outputs go to `<copy>/../build/kernel/`.
1. Delete the three `build/kernel/` outputs.
2. Run `fetch.sh`. Its last stdout line is the tarball path.
3. Stamp rule (OQ5). Extraction strips the top directory into `src`. Patches follow OQ9.
4. Kbuild contract. Every `make` call names exactly one target, runs against `src` (`-C src` or cwd `src`), passes `O=$KERNEL_BUILD/out`, and sees `ARCH=riscv` and `CROSS_COMPILE=riscv32-buildroot-linux-uclibc-` (as arguments or in the environment). In order:
   - `make tinyconfig`;
   - `src/scripts/kconfig/merge_config.sh -m -O <out> <out>/.config <abs path of config.fragment>`;
   - `make olddefconfig`;
   - the fragment check (OQ8);
   - `make -j<nproc> Image`.
5. Copy `out/arch/riscv/boot/Image` to `build/kernel/Image` and `out/.config` to `build/kernel/config`. Print the time line and write it to `build-time.txt` (OQ12).

**Atomicity and integrity invariants.**
- (I1) `stamp` exists only for a tree that was fully extracted and fully patched: it is written last and removed before any wipe.
- (I2) `out` was always built from the stamped `src`: they are wiped together.
- (I3) The `build/kernel/` outputs exist only after a run whose `make Image` succeeded, and come from that run.
- (I4) No `make` runs before every patch has applied.

**Trust boundary.** The stamp and the time line are computed by the script, never read from the environment. The tarball is verified on every run (OQ13). The fragment and patches are committed inputs.

**Pin registry.** PROJECT.md names none. Nothing is pinned: tests drive the script through fixtures and assert files, exit codes and stub call logs. The make-target sequence is the kbuild interface the stubs implement, not a source scan. `makefile-test.sh` keeps its existing docker-args style.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Fixture for B1 to B11** (in `kernel/test-build.sh`; each case gets a fresh temp tree unless it says otherwise):
- `$T/r/kernel/` holds copies (`cp -p`) of `build.sh` and `fetch.sh`, a fixture `VERSION` (`9.9.9`, `http://invalid.test/linux-9.9.9.tar.xz`, the SHA-256 of the fake tarball) and a fixture `config.fragment`.
- Fake tarball `linux-9.9.9.tar.xz` (`tar -cJ`, top dir `linux-9.9.9/`):
  - `hello.txt` is the seven lines `a b c one x y z`, one per line. The lines around each change keep every hunk at 3 lines of distinct context on both sides, so forward, reversed and fuzzy applies are unambiguous;
  - an executable `scripts/kconfig/merge_config.sh` that logs its argv and writes `<O>/.config` = the base config plus only the fragment's `CONFIG_*=` lines. It drops every `#` line, so a `# … is not set` line can appear only if `olddefconfig` adds it.
- A second fake, `linux-9.9.8`, has `hello.txt` = `eight`.
- Stub `make` on PATH logs one line per call (cwd, argv, `$ARCH`, `$CROSS_COMPILE`) and acts on its target:
  - `tinyconfig` writes `<O>/.config` = `CONFIG_TINY=y` and `CONFIG_LHTML_OFF_TOO=y`;
  - `olddefconfig` applies the case's `FAKE_OLDDEF` sed script (default: none);
  - `Image` sleeps `FAKE_SLEEP` seconds (default 0) and writes a 1,234-byte `<O>/arch/riscv/boot/Image`;
  - `FAKE_FAIL=<target>` makes that target exit 2.
- Stub `wget` copies the fake tarball to its `-O` path and logs its arguments. `FAKE_WGET_FAIL=1` makes it exit 1.
- Real GNU `patch`, `tar`, `xz` and `sha256sum` from the image.
- `KERNEL_BUILD=$T/kb`. Each run uses `timeout 60`, `</dev/null` and no TTY.
- The default fragment is: `# comment line`, `CONFIG_LHTML_A=y`, `CONFIG_LHTML_N=1`, `# CONFIG_LHTML_OFF is not set`, and a blank line.
- Patch fixtures (git format, `-p1`) against `hello.txt`; "the inserted lines" below means the lines between `one` and `x`:
  - `0001-a.patch` inserts `two` after `one`;
  - `0002-b.patch` inserts `three` after `two`, so it applies only after 0001;
  - `0003-c.patch` inserts `four` after `three`;
  - `0003-c.patch'` is the same name, inserting `FOUR`.

**Automated: `kernel/test-build.sh` (fast, default)**
- **B1 clean clone, offline (2 tests).** GIVEN no cache, no `$T/kb`, no `$T/r/build` and no `patches/` dir WHEN build.sh runs THEN:
  - (a) exit 0; wget was called once with the VERSION URL; `$T/kb/src/hello.txt` is the original seven lines; `build/kernel/Image` matches `$T/kb/out/arch/riscv/boot/Image` (cmp); `build/kernel/config` matches `$T/kb/out/.config`;
  - (b) the make log's targets are, in order, `tinyconfig`, `olddefconfig`, `Image`. Every call has `O=$T/kb/out`, runs against `$T/kb/src`, and has ARCH and CROSS_COMPILE as in the contract. merge_config.sh ran once, between tinyconfig and olddefconfig, with `-m`, `-O $T/kb/out` and the fragment's absolute path.
- **B2 time line (1 test).** GIVEN B1's tree and `FAKE_SLEEP=2` WHEN it runs THEN:
  - the last stdout line matches `^kernel build: ([0-9]+)s \(([0-9]+) min\) on ([0-9]+) cores, Image ([0-9]+) B, ([0-9]{4}-[0-9]{2}-[0-9]{2})$`;
  - its groups are S ≥ 2, M = floor(S/60), N = `nproc`, B = 1234, and the date equals `date -u +%F` taken at the start or the end of the run;
  - `build/kernel/build-time.txt` holds exactly that line.
- **B3 warm run, unchanged inputs (1 test).** GIVEN B1 done, then `.marker` files planted in `$T/kb/src` and `$T/kb/out`, and `FAKE_WGET_FAIL=1` WHEN it runs again THEN: exit 0; both markers are still there; wget was not called; and make was called again with the same three targets and `O=`.
- **B4 patches in order, once (2 tests).** GIVEN `patches/` = 0001, 0002 and a `README.md` holding `not a patch` WHEN it runs THEN:
  - (a) exit 0, and the inserted lines are exactly `two three`;
  - (b) a second run with a planted src marker: exit 0, `hello.txt` unchanged, and the marker is still there.
- **B5 patch-set change rebuilds (2 tests).** GIVEN B4 done:
  - (a) WHEN 0003 is added and markers are planted in src and out THEN exit 0, both markers are gone, and the inserted lines are `two three four`;
  - (b) WHEN 0003 is then replaced by `0003-c.patch'` (same name) and markers are planted again THEN exit 0, both markers are gone, and the inserted lines are `two three FOUR`.
- **B6 version change rebuilds (1 test).** GIVEN B1 done and markers planted WHEN VERSION is switched to 9.9.8 (with the 9.9.8 fake in the cache) THEN exit 0, both markers are gone, and `hello.txt` = `eight`.
- **B7 fragment change keeps the tree (1 test).** GIVEN B1 done and markers planted WHEN `CONFIG_LHTML_NEW=y` is appended to the fragment THEN exit 0, both markers are still there, and `build/kernel/config` contains the line `CONFIG_LHTML_NEW=y`.
- **B8 patch failures (6 tests).** Each case has a fresh tree, and `build/kernel/Image` is pre-planted as `stale`. The patch sets:
  - (a) `0001-bad.patch`: 0001 with its context line `one` written as `zzz`, so even fuzz 2 cannot apply it;
  - (b) `0001-missing.patch`, against a file `missing.txt` that the tree lacks;
  - (c) a zero-byte `0001-empty.patch`;
  - (d) 0001 plus `0002-dup.patch`, which is a byte copy of 0001;
  - (e) `0001-fuzz.patch`: 0001 with its outermost leading context line `b` written as `B`. Default GNU patch would apply it with fuzz 1.

  WHEN it runs THEN:
  - (a) to (e), 1 test each: exit is non-zero within the timeout; the combined output has the exact line `build.sh: patch <failing file name> failed` (`0002-dup.patch` for (d)); the make log is empty; `build/kernel/Image` does not exist; and a second, unchanged run fails the same way.
  - (f) Recovery: after (a), `0001-bad.patch` is replaced by 0001 and a src marker is planted. WHEN it runs THEN exit 0, the marker is gone, and the inserted lines are exactly `two`.
- **B9 fragment check (5 tests planned; round 1 and 2 of review added B9f to B9q, 16 in all, for an unterminated last line, malformed or CRLF fragment lines and the symbol-name rule).** Each case changes only `FAKE_OLDDEF`:
  - (a) no edit: exit 0;
  - (b) the edit deletes `CONFIG_LHTML_A=y`: non-zero exit, with the line `build.sh: config.fragment: CONFIG_LHTML_A=y not in final .config`;
  - (c) the edit rewrites `CONFIG_LHTML_N=1` as `CONFIG_LHTML_N=10`: non-zero, naming `CONFIG_LHTML_N=1`;
  - (d) the edit adds `CONFIG_LHTML_OFF=y`: non-zero, naming `# CONFIG_LHTML_OFF is not set`;
  - (e) the edit adds the line `# CONFIG_LHTML_OFF is not set`: exit 0, and `build/kernel/config` contains that line.

  In (b) to (d), the make log has no `Image` call and `build/kernel/Image` does not exist.
- **B10 failures leave no stale output (2 tests).**
  - (a) GIVEN stale `Image`, `config` and `build-time.txt` in `build/kernel/` and `FAKE_FAIL=Image` THEN the exit is non-zero, none of the three files exists, and no `kernel build:` line is printed.
  - (b) GIVEN the cached fake tarball and a VERSION whose SHA-256 is 64 zeros THEN the exit is non-zero, the output contains `checksum mismatch`, the make log is empty, and `$T/kb/src` does not exist.
- **B11 zero patches (1 test).** GIVEN an empty `patches/` dir WHEN it runs THEN exit 0 and `hello.txt` is the original seven lines. B1 already covers an absent dir.

**Automated: `tests/makefile-test.sh`** (same stub-docker style):
- **MK1 (1 check).** `make help` lists `kernel` with a description.
- **MK2 (2 checks).** GIVEN host mode WHEN `make kernel` runs THEN the docker args contain `-v lhtml-kernel:/kbuild` and `linuxhtml-tools kernel/build.sh`, and they do not contain ` -it `.
- **MK3 (1 check).** GIVEN host mode WHEN `make test` runs THEN the docker log has no `kernel/build.sh` line.

**Automated, opt-in: `KERNEL_REAL_BUILD=1 sh kernel/test-build.sh`.** It needs the network or a cached tarball, about 1.5 GB of free space, and minutes. It copies the repo's `kernel/` (VERSION, fragment, patches, scripts) to a temp tree, sets `KERNEL_CACHE` to the repo's `kernel/.cache`, and sets `KERNEL_BUILD` to an empty temp dir on the container's own filesystem.
- **R1 cold real build (1 test).** The run exits 0 and `build/kernel/Image` is not empty. `build/kernel/config` has the whole lines `CONFIG_32BIT=y`, `# CONFIG_MMU is not set`, `CONFIG_RISCV_M_MODE=y` and `CONFIG_ARCH_RV32I=y`. `file` on `out/vmlinux` contains `ELF 32-bit` and `RISC-V`. The time line is printed as a diagnostic.
- **R2 warm real build (1 test).** A second run in the same dir exits 0. Its output has no line starting `  CC ` except `init/version.o` and `init/version-timestamp.o`, which kbuild rebuilds on every run (6.18 `init/Makefile` rebuilds both from FORCE'd `utsversion*.h`, which carry a timestamp; found in the real build, so OQ7's send-back rule does not apply to them). `Image` is byte-identical to R1's. The time line is a diagnostic.

**Planned tests:**
- `test-build.sh`, default: 24 at first, 36 after review (B1 2, B2 1, B3 1, B4 2, B5 2, B6 1, B7 1, B8 6, B9 5, B10 2, B11 1).
- `test-build.sh`, opt-in: 2.
- `makefile-test.sh`: 4.

**Must-redden** (each kill traced through the named case with the mutant applied):
| Mutant | Killed by | Survives |
| --- | --- | --- |
| own download, no SHA-256 check (fetch.sh not reused) | B10(b): extracts and runs make | B1 to B9 |
| download every run | B3 (wget fails, or is logged) | B1 |
| patches applied in reverse order | B4(a) (0002 needs `two`) | B1, B11 |
| only the first patch applied | B4(a) (no `three`) | B8(a) to (c), (e) |
| glob `*` instead of `*.patch` | B4(a) (README fed to patch fails) | B1, B8 |
| re-extract on every run | B3 and B4(b) (marker gone) | B1, B4(a) |
| re-apply patches without re-extract | B4(b) (0001 is already applied, so the run fails) | B4(a) |
| stamp keyed on patch names only | B5(b) (`four` kept) | B5(a) |
| stamp ignores the tarball SHA-256 | B6 (old `hello.txt` kept) | B5 |
| fragment in the stamp, or any change wipes | B7 (markers gone) | B5, B6 |
| `out` not wiped with `src` | B5(a) and (b) and B6 (out marker kept) | B3, B7 |
| stamp written before patching | B8(a) to (e) second run (succeeds) | B8 first runs |
| patch assumes reversed (`--batch`/`-R`) | B8(d) (un-applies, exit 0) | B8(a) to (c), (e) |
| fuzz allowed (default patch) | B8(e) (applies, exit 0) | B8(a) to (d) |
| empty patch accepted | B8(c) | B8(a), (b), (d), (e) |
| message missing or names the wrong file | B8(a) to (e) exact line ((d) names 0002) | exit-code checks |
| make before patching | B8(a) to (e) (make log not empty) | B4 |
| in-tree build (no `O=`), or no ARCH / CROSS_COMPILE | B1(b) | B1(a) |
| merge skipped | B9(a) and B7 (`CONFIG_LHTML_A=y`, `CONFIG_LHTML_NEW=y` missing) | B9(b) to (d) |
| olddefconfig skipped | B1(b); B9(b) to (e) (no edit happens, so (b) to (d) pass and (e) lacks the line) | B9(a) |
| fragment check skipped, or run before olddefconfig | B9(b), (c), (d) | B9(a), (e) |
| substring match instead of whole line | B9(c) (`=1` inside `=10`) | B9(b) |
| not-set requires the comment line | B9(a) (the merge dropped it, so it is absent) | B9(e) |
| not-set checked by unanchored or `=`-less name | B9(a) (`CONFIG_LHTML_OFF_TOO=y`) | B9(d) |
| not-set rejects the explicit comment line | B9(e) | B9(a), (d) |
| plain `#` comments treated as requirements | B9(a) (`# comment line`) | B9(b) to (e) |
| config copied before olddefconfig | B9(e) (the merged config lacks the comment line) | B1(a) |
| failure leaves stale outputs | B10(a); B8 and B9(b) to (d) (stale Image) | B1 |
| seconds hard-coded or not measured | B2 (S ≥ 2) | B1 |
| Image bytes from the wrong file | B2 (B = 1234) | B1 |
| no `build-time.txt` | B2 | B1 |
| empty patches dir breaks the glob | B11 | B1 (absent dir) |
| `make kernel` without the volume, or `-it` | MK2 | MK1 |
| `test` depends on `kernel` | MK3 | MK1, MK2 |
| fragment without M_MODE or RV32 | R1 config lines, `ELF 32-bit` | B1 to B11 (fakes) |
| clean or mrproper on every run, or config regeneration recompiles | R2 (`  CC ` lines, Image differs) | R1 |

**Orchestrator gates.**
- **G0 image.**
  - `make image`: the Buildroot layer comes from cache.
  - Then `tools/versions.sh` exits 0, prints `flex`, `bison` and `bc` lines, and reports the two headers as present.
  - Record the flex and bison versions in m1.md's table.
- **G1 suites.** Each runs in the container: `sh kernel/test-build.sh` (24 PASS), `sh kernel/test-fetch.sh` (unchanged, all ok), `sh tests/makefile-test.sh` (all ok), and `make test` (fail 0, skip count unchanged).
- **G2 clean clone, real build.**
  - Make a fresh clone of the branch in a new directory. Run `docker volume rm lhtml-kernel`, ignoring an error if it does not exist.
  - Run `make kernel`. On this Windows host, use `docker run --rm -e LHTML_IN_CONTAINER=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools make kernel`, and run the host-mode wrapper once where make exists.
  - Expect: exit 0, `build/kernel/Image` present, R1's config lines in `build/kernel/config`, and `/kbuild/stamp` present in the volume.
  - Run it a second time: no `  CC ` line, and the `Image` is identical (cmp).
  - `git status` is clean after both runs.
  - Record both time lines and the Image size in `docs/notes/m5.md`.
- **G3 opt-in.** `KERNEL_REAL_BUILD=1 sh kernel/test-build.sh`: R1 and R2 pass.

**Docs (reviewer checks).**
- **D1.** `kernel/README.md` covers every item in its Data Model row.
- **D2.** The Dockerfile comments say why each new package is there.
- **D3.** `.gitattributes` has both new lines.
- **D4.** The `tests/README.md` line.

## Out of Scope
- Choosing kernel options: printk, console, `BINFMT_FLAT`, initramfs, ISA options such as compressed instructions (#46). Booting our kernel, our device tree, and switching `make all`'s `KERNEL` default to `build/kernel/Image` (later M5 slices).
- Any kernel patch: the dir stays absent. PGP signature checking of the tarball (m1.md notes it for before going public).
- Building the kernel in CI or in `make test`, and caching the volume in CI.
- Removing the stale `kernel/linux-*/` ignore line or the `lhtml-k` probe volume. Adding the volume to `make shell`.

## Review tier
`standard`: it adds a build path, a Dockerfile layer change and a cache-invalidation rule (stamp, wipe, stale outputs) whose failure modes are silent wrong builds.

## Size impact
- **Output file: 0 B.** `make` still packs `build/ref/Image`, so `linux.html` is byte-identical.
- **Emulator (12,288 B budget): 0 B (0%).** The inspector and page rows are unchanged.
- **Tooling (not shipped):** `build.sh` about 40 to 60 lines, `test-build.sh` about 200 to 280, the Makefile +4, versions.sh +5, the Dockerfile +4. The image grows by the four packages, roughly 10 to 20 MB.
- **Cut first if anything must give:** the Image size in the time line, then the `build/kernel/config` copy (R1 and B9(e) would then read `out/.config`). The stamp rule, the fragment check and the stale-output rule stay.

## Amendments after review (orchestrator)
- Fragment lines are now classified: blank, `#` alone and `# ` comments are skipped; `CONFIG_X=v` and exactly `# CONFIG_X is not set` (symbol `[A-Za-z0-9_]`, non-empty) are checked against the final `.config`; every other line (including `#foo`, `# CONFIG_X=y`, a not-set line with extra spaces, indented lines) fails with `build.sh: config.fragment: <line> is not a CONFIG_ line`. Kconfig would ignore some of these; failing loudly is deliberate so a typo cannot pass silently. This supersedes OQ8's "comment lines are ignored".
- An unterminated last line is checked; one trailing CR per line is stripped.
