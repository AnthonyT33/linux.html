# 0060 Version 3, part 3: the Kconfig sweep (fragment only, measured one option at a time)

## Summary
This slice sweeps the options our kernel still builds and turns off those that cost bytes and change nothing our boot needs. "What our boot needs" is boot to `# `, the 18 typed commands (including pipes and redirects) and init's respawn and reaping. Every change is a `kernel/config.fragment` line with a why-comment. Each one is measured alone, on top of the changes kept before it (#61's chain method). It is kept only if `linux.html` gets smaller and the boot gates hold. Otherwise it is reverted and recorded as rejected, not explained away. The slice also closes spec 0059's open G2 item: the `drivers/tty` rows from `make kernel-size`, before and after LiteUART.
- **The sweep is mostly done already.** I read the real `.config` of HEAD (`build/kernel/config` in this worktree; its `build-time.txt` says Image 1,004,824 B, which is spec 0059's result). tinyconfig and the earlier cuts have already turned off nearly every category the dispatch names (table D1). Five user-settable candidates are left: `BASE_SMALL`, `CPU_MITIGATIONS`, `LEGACY_TIOCSTI`, `LDISC_AUTOLOAD` and `CMODEL_MEDLOW`.
- **Expected effect: 0 to about 0.5 KB (revised down).** Spec 0059 estimated 0.4 to 1.8 KB, but that range included `-fno-asynchronous-unwind-tables` in `tools/flatcc.sh`, which is out of scope here. Two of the five candidates should give an identical Image (A3). So the acceptance figure, a total below 303,364 B, may not be met. If it is not, the slice ends as a recorded null result (OQ5).
- **No decomposition.** The five candidates share one procedure and one set of gates, and each one is a one-line change.

## Assumptions & Open Questions
Defaults are applied to every question. The orchestrator may overturn any of them before red.
1. **OQ1: which boot test [default: both].** `tests/pack-boot.test.mjs` and `tests/pack.test.mjs` K8 boot the *reference* Image (`build/ref/Image`), so the fragment cannot affect them. The test that boots *our* kernel and runs echo, pipes, redirects and init's respawn is `tests/kernel-boot.test.mjs` (`KERNEL_BOOT=1`, 5 tests). Default: kernel-boot 5 of 5 gates every candidate. `make test`, which includes pack-boot and K8, gates the final state.
2. **OQ2: the step margin [default: ±131,072 steps].** The Node boot measures steps in 65,536-step chunks (`CHUNK`), so a figure has no finer resolution than that. The baseline first prompt is 5,963,776 steps (91 chunks, `docs/SIZE.md` 0059 row). A candidate is reverted if its first prompt is more than 2 chunks (about 2.2%) from 5,963,776, in either direction. Every candidate is compared with that baseline, not with the state before it, so drift cannot add up. The last-prompt count is recorded but does not gate.
3. **OQ3: the keep threshold [default: at least 1 B saved].** Version 2 and later builds carry no build-host noise: a random-hostname rebuild was byte-identical (`docs/notes/m7.md`, #81). The CM coder is deterministic. So any drop in `linux.html` is real, and a change that saves 0 B or adds bytes is rejected (#61 rejected +11 B and +36 B this way). Fragment comments do not ship, so a small kept saving costs nothing in the file.
4. **OQ4: `CMODEL_MEDLOW` is in scope [default: included, measured last].** It is not in the dispatch's list of categories. It is still a fragment-only change with no behaviour change, like #61's `RISCV_EFFICIENT_UNALIGNED_ACCESS`: it changes code generation only. Drop C5 if the owner reads it as widening scope.
5. **OQ5: a null result [default: record it, do not substitute].** If no candidate saves bytes, nothing is committed to the fragment. The rejections are recorded (F2), and the orchestrator reports that "lower than 303,364 B" was not met. It does not reach for a cut outside this scope (flatcc flags, DTS, CM).
6. **A1: the HEAD `.config` is current [read, not verified live].** `build/kernel/config` matches spec 0059's Image size and the fragment at 1e42cc3. M0 rebuilds it and checks the Image size before any candidate. If M0 differs, stop.
7. **A2: only "is not set" lines are user-settable.** Kconfig writes `# CONFIG_X is not set` only for symbols with a prompt. Selected, hidden symbols (`CRC32` from `OF_FLATTREE`, `COMMON_CLK`, the irqchips, `DEBUG_KERNEL` from `EXPERT`, `SERIAL_EARLYCON`) cannot be set from a fragment. The build's fragment check catches any assumption here that is wrong.
8. **A3: two expected no-ops [ASSUMPTION, measured anyway].** With `MULTIUSER` off, `capable()` is a constant true inline. So `LEGACY_TIOCSTI` reduces to a condition that is always false, and the compiler folds it away. With `MODULES` off, `request_module` is a stub, so `LDISC_AUTOLOAD` has nothing to remove. I expect an identical Image from both, so they would be rejected. They are measured because spec 0059 ranked them, and a measured rejection settles them for good.
9. **A4: `BASE_SMALL` [ASSUMPTION].** In 6.18 it is the user option that replaced `BASE_FULL`, and tinyconfig leaves it off (`.config` line 164). For us it changes `XA_CHUNK_SHIFT` (6 to 4: xarray and radix-tree nodes of 16 slots), `PID_MAX_DEFAULT` (0x8000 to 0x1000) and `UIDHASH_BITS` (bss only). Functionally nothing changes: no file in the guest is larger than 64 KiB, and the boot uses far fewer than 4,096 pids.
10. **A5: `CMODEL_MEDLOW` [ASSUMPTION].** On RV32 every address is reachable with `lui`+`addi`. The kernel runs at its link address (`PHYS_RAM_BASE_FIXED`, 0x80000000), so absolute addressing is correct from the first instruction. Calls still use `auipc`+`jalr`, relaxed to `jal`. The sign of the size effect is unknown. Medany's data references are `auipc` pairs, which our CM filter already rewrites to an absolute form. Medlow's `lui` pairs are absolute already, but the filter does not touch them. If the packer prints that it fell back to f=0, that is a measured result, and a rejection.
11. **OQ6: the spec's path [hook].** The write hook blocked the worktree path, so this file is in the main checkout at `docs/specs/0060-kconfig-sweep.md`. The orchestrator moves it into the m5 worktree (branch m7).

## Data Model Delta
There is no persistent data, access control or audit trail. Every input is a build-time file the owner controls, so no value crosses a trust boundary. PROJECT.md names no pin registry. No migration, schema or baselined unit is touched.

### D1. The sweep, read from HEAD's `.config` (this is the record; F2 copies it into `m7.md`)
| Category | State at HEAD | Action |
| --- | --- | --- |
| fs | `PROC_FS`, `SYSFS`, `DEVTMPFS`, `FILE_LOCKING`, `DNOTIFY`, `INOTIFY_USER`, `FANOTIFY`, `AIO`, `IO_URING`, `EPOLL`, `SIGNALFD`, `TIMERFD`, `EVENTFD`, `BINFMT_SCRIPT`, `BINFMT_MISC`, `COREDUMP`, `MISC_FILESYSTEMS` all off; the rootfs is ramfs (no `SHMEM` without an MMU) | none |
| block, net, modules | off | none |
| crypto | `CRYPTO` off; `lib/crypto` (blake2s) is built because `drivers/char/random.c` is always built | none (not a Kconfig) |
| lib, hash/crc, string helpers | `CRC32` and `BITREVERSE` are selected by `OF_FLATTREE` (hidden); `CRC_OPTIMIZATIONS`, `XZ_DEC`, `PACKING`, `CORDIC`, `PRIME_NUMBERS` off; `RATIONAL` selected | none (a patch) |
| security | no LSM (`SECURITY` needs `SYSFS` and `MULTIUSER`), `KEYS` off, `INIT_STACK_NONE`, `FORTIFY_SOURCE`, `HARDENED_USERCOPY`, `LIST_HARDENED`, `STACKPROTECTOR`, `SECCOMP` and `RANDOMIZE_KSTACK_OFFSET` off; `PROC_MEM_*` and `DEFAULT_SECURITY_DAC` are code-free choices | none |
| debug, tracing | `DEBUG_KERNEL` is selected by `EXPERT` (it is only a menu gate); `FTRACE`, `STACKTRACE`, `KALLSYMS`, `DEBUG_FS`, `MAGIC_SYSRQ`, `KUNIT`, `DEBUG_INFO` off; `BUG` off | none |
| sysctl | `SYSCTL` is hidden and off (it needs `PROC_SYSCTL`) | none |
| init/ misc | `MULTIUSER`, `POSIX_TIMERS`, `FUTEX`, `SYSVIPC`, `MEMBARRIER`, `RSEQ`, `KCMP`, `ADVISE_SYSCALLS`, `CACHESTAT`, `FHANDLE`, `SGETMASK`, `SYSFS_SYSCALL` off; `TINY_RCU`, `TINY_SRCU`, `HZ_PERIODIC`, `HIGH_RES_TIMERS` off, `PREEMPT_NONE`, `SLUB_TINY`, `CC_OPTIMIZE_FOR_SIZE`, `LD_DEAD_CODE_DATA_ELIMINATION` already the small choices; **`BASE_SMALL` off** | **C1** |
| arch | **`CPU_MITIGATIONS=y`**, **`CMODEL_MEDANY=y`**; `TUNE_GENERIC` and `RISCV_TICKET_SPINLOCKS` are the only choices left | **C2, C5** |
| tty | **`LEGACY_TIOCSTI=y`**, **`LDISC_AUTOLOAD=y`**; `SERIAL_EARLYCON` is selected by `SERIAL_LITEUART_CONSOLE`; `SERIAL_LITEUART_MAX_PORTS=1` already | **C3, C4** |
| not tried | `SLAB_MERGE_DEFAULT` (a run-time default with no code behind it; turning it off costs memory); `KERNEL_XZ` (only affects compressed boot images, and we ship `Image`); `INITRAMFS_ROOT_*`, `PANIC_TIMEOUT`, `CONSOLE_LOGLEVEL_*` (values, no code) | record only |

### D2. Fragment lines (only kept candidates land; each is its own commit)
| # | Line | Placement | Why-comment must say |
| --- | --- | --- | --- |
| C1 | `CONFIG_BASE_SMALL=y` | after the `CONFIG_INIT_STACK_NONE=y` block | the core structures it shrinks (A4), why that is safe here, and the measured figure |
| C2 | `# CONFIG_CPU_MITIGATIONS is not set` | after C1's place | there is no speculative-execution attack surface on our emulator, a single address space with no MMU; and the figure |
| C3 | `# CONFIG_LEGACY_TIOCSTI is not set` | after `# CONFIG_LEGACY_PTYS is not set` | nothing we ship uses TIOCSTI; and the figure |
| C4 | `# CONFIG_LDISC_AUTOLOAD is not set` | after C3's place | there are no modules to autoload, and n_tty is built in; and the figure |
| C5 | `CONFIG_CMODEL_MEDLOW=y` | after `CONFIG_RISCV_EFFICIENT_UNALIGNED_ACCESS=y` | the absolute addressing and why it is valid at the fixed link address (A5), what would break (a kernel linked above 2 GiB on RV64, which does not apply here), and the figure |

- **Rules for every line**, matching the existing convention (#61, spec 0057, spec 0059):
  - The comment sits directly above the line (B12), and no comment line starts with `# CONFIG_`.
  - The figure is written `Image -N B raw, linux.html -M B (measured in spec 0060)`. If the raw Image is unchanged, say "Image raw unchanged (non-zero bytes -K)", as #61's PRESERVE_MTIME line does.
- **R5 holds.** None of C1 to C5 depends on `TTY` as an `=y` line. C3 and C4 are not-set lines, which pass when `TTY` is dropped. So R5's first failure is still `CONFIG_SERIAL_LITEUART=y`.
- **Atomicity.** Each kept candidate is one commit: the fragment line, its comment and the measured figure. A rejected candidate is reverted in the working tree (`git checkout -- kernel/config.fragment`) before anything is committed, so there is nothing to undo. Documentation rows go in the orchestrator's doc commit.

### D3. Files
| File | Change | Owner |
| --- | --- | --- |
| `kernel/config.fragment` | kept lines from D2 | implementer |
| `kernel/README.md` | only if it lists fragment options that change here | implementer |
| `README.md` | the size figure, only if the total changes | implementer |
| `docs/SIZE.md` | one change-log row per kept candidate | orchestrator |
| `docs/size-tricks.md` | an entry per kept technique | orchestrator |
| `docs/notes/m7.md` | a section "Spec 0060 Kconfig sweep": D1, the chain table, the rejected table, the `.config` diffs, the step counts and T1's rows | orchestrator |
| `docs/notes/size-candidates.md` | DONE and REJECTED in 0060; flatcc flags still open | orchestrator |
| any test, `emulator/*`, `dts/*`, `web/*`, `tools/*`, `userland/*` | unchanged | - |

## Acceptance Criteria (GIVEN/WHEN/THEN)
- **How every build is run.** On the Windows host, `make` runs in the container (memory `proc-20261121-makefile-container-wrapper`): `MSYS_NO_PATHCONV=1 docker run --rm -e LHTML_IN_CONTAINER=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools make <target>`.
- **What every candidate records.** "Measure" means all of these, in one row:
  - `make kernel`: the fragment check passes, and the Image raw size;
  - the Image's non-zero bytes (`tr -d '\0' < build/kernel/Image | wc -c`);
  - the `.config` diff against the state before (symbols gained, lost or changed);
  - `make size`: the total, and the kernel row;
  - `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs`: 5 of 5, with the first-prompt and last-prompt steps.
- **Keep rule K.** Keep a candidate only if all four hold:
  - (a) `linux.html` is at least 1 B smaller than the state it was measured on;
  - (b) the boot test passes 5 of 5;
  - (c) the first prompt is within 5,963,776 ± 131,072 steps;
  - (d) the `.config` diff holds only the symbols the AC names, plus any symbol that only depends on them, each listed in the record.

  If any of them fails, revert and record it as rejected, with the measured figures and which part failed.

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| M0 | **Baseline.** GIVEN HEAD 1e42cc3 with a clean tree. WHEN measured. THEN the Image is 1,004,824 B raw, `linux.html` is 303,364 B, the boot passes 5 of 5 with the first prompt at 5,963,776 steps, and the kernel, dtb and emulator rows are recorded. If any figure differs, stop and report it: either the snapshot is stale or the build is not reproducible. | 0 (existing gates) |
| T1 | **Spec 0059 G2, the tty rows.** GIVEN the fragment at `1909850^` (`git show 1909850^:kernel/config.fragment`), put in place for this measurement only and never committed. WHEN `make kernel` then `make kernel-size`. THEN the Image is 1,037,728 B (the identity check). The `drivers/tty` row (objects, text, data, bss, Image) and every `8250` object line of `breakdown.md` are recorded as "before". WHEN the HEAD fragment is restored (`git checkout -- kernel/config.fragment`) and `make kernel` then `make kernel-size` run. THEN the `drivers/tty` row is recorded as "after", along with the `liteuart.o` and `litex_soc_ctrl.o` lines and the fact that no `8250` object is in `vmlinux.a`, and the Image is 1,004,824 B again. Run T1 before M0, so the volume ends on HEAD. | 0 |
| C1 | **`BASE_SMALL` on.** GIVEN M0's state. WHEN D2's C1 line is added and measured. THEN the `.config` gains `CONFIG_BASE_SMALL=y` and nothing else changes. Apply rule K. Expected: 0 to 200 B saved. | 0 |
| C2 | **`CPU_MITIGATIONS` off.** GIVEN the state after C1 (kept or reverted). WHEN C2's line is added and measured. THEN `CONFIG_CPU_MITIGATIONS=y` becomes not set, and no other symbol changes except ones that depend only on it, each listed. Apply rule K. Expected: 0 to 50 B. | 0 |
| C3 | **`LEGACY_TIOCSTI` off.** GIVEN the state after C2. WHEN C3's line is added and measured. THEN only `LEGACY_TIOCSTI` changes. Apply rule K. Expected: an identical Image and 0 B, so rejected with the A3 reason recorded. If the Image is not identical, record the size of the change. | 0 |
| C4 | **`LDISC_AUTOLOAD` off.** GIVEN the state after C3. WHEN C4's line is added and measured. THEN only `LDISC_AUTOLOAD` changes. Apply rule K. Expected: an identical Image, so rejected with the A3 reason. | 0 |
| C5 | **Code model medlow.** GIVEN the state after C4. WHEN C5's line is added and measured. THEN `CONFIG_CMODEL_MEDLOW=y` is set and `CMODEL_MEDANY` is not. `make size`'s output is checked for the packer's fallback line (filter f=0) and the result recorded. R4's no-RVC check still holds (F1). Apply rule K. Expected: between -1.5 and +1.5 KB, sign unknown. The whole kernel recompiles. | 0 |
| F1 | **Final gates.** GIVEN the final fragment (any subset of C1 to C5 kept). THEN all of these hold: `kernel/test-build.sh` with fakes passes, including B9p (the committed fragment passes the line check) and B12 (every option line has its comment); `KERNEL_REAL_BUILD=1 kernel/test-build.sh` passes R1 to R5 with R1's list unchanged; `KERNEL_BOOT=1` passes 5 of 5; `make test` gives fail 0 (including pack-boot and pack K8 on the reference image); `make size` exits 0; and `node tools/netcheck.js linux.html` is clean. | 0 (existing) |
| F2 | **Size acceptance and record.** THEN the total is below 303,364 B if at least one candidate was kept. Otherwise it is exactly 303,364 B and the slice is reported as a null result (OQ5). The chain table in `m7.md` has a row for each of C1 to C5: Image raw, non-zero bytes, `linux.html`, saving, first and last prompt steps, and kept or rejected (with which part of K failed). Every kept change has a `SIZE.md` row and a size-tricks entry, and its fragment comment carries the same figures. D1 and T1's before and after rows are in `m7.md`. | 0 |

**Must-redden** (each mutant is traced to the case that kills it)

| Mutant | Killed by | Note |
| --- | --- | --- |
| a kept line with no comment directly above it | F1: B12 (fakes) | B12 checks the committed file |
| a why-comment that starts with `# CONFIG_` | F1: B9p (build.sh rejects the line as "is not a CONFIG_ line"; the fakes run that check) | B12 alone passes it: it counts the line as a comment |
| an `=y` symbol spelled wrong (`CONFIG_BASE_SMAL=y`) | the real `make kernel` fragment check in C1's measurement; F1 R1 | the fakes do not resolve symbols |
| a not-set symbol spelled wrong (`# CONFIG_LEGACY_TIOCST is not set`) | C3 itself: the Image is identical, so K(a) fails and it is rejected | the fragment check accepts an absent symbol, so only the size shows it |
| a cut that breaks the console, init or the pipes | K(b): the kernel-boot Node test (no `# ` before the guard, or a command's text differs) | the page and equality tests fail too |
| a cut kept despite a first-prompt drift of more than 2 chunks | K(c): the step figure in the record | a gate, not a unit test |
| a candidate kept with a saving of 0 or more bytes added | K(a): the record | as #61's +11 B and +36 B rejections |
| C5 makes the packer fall back to f=0 | C5: `make size`'s total rises, so K(a) fails | |
| a candidate measured on the wrong base (on M0 rather than on the chain) | F2: the chain table's "before" column must equal the previous row's `linux.html` | |

**Pins.** None are added. Whether a kept line is in `.config` is already enforced by build.sh's fragment check, the project's shared config check. Adding the lines to R1's list would repeat that check per slice. **Planned tests: 0 new, 0 edited.** Red does not apply: by design this slice changes no behaviour, and the existing gates are its tests. The test-writer only confirms that F1's suites are green at M0.

## Out of Scope
- `-fno-asynchronous-unwind-tables -fno-unwind-tables` in `tools/flatcc.sh` (about 280 B raw over seven programs, size-candidates #55). It is not a fragment change, so it should be the next small slice.
- Any emulator, DTS, `web/` or CM change: Goldfish TTY, a PLIC, CM re-tuning, dropping `earlycon` from bootargs.
- Selected and hidden symbols that need a kernel patch: `COMMON_CLK`, `RISCV_APLIC`/`IMSIC`/`SIFIVE_PLIC`, `CRC32` via `OF_FLATTREE`, `SERIAL_EARLYCON`, `SPARSE_IRQ`.
- KCFLAGS probes (`-Oz` and others; spec 0059 rank 5): not a fragment option.
- `SLAB_MERGE_DEFAULT`, `HZ` or `PANIC_TIMEOUT` values: no code is removed.
- The smoke, probe and Buildroot kernels.

## Review tier
`standard`: it changes the shipped kernel's configuration, and C5 recompiles the whole kernel with a different code model.

## Size impact
- **Kernel stream.** C1 0 to 200 B; C2 0 to 50 B; C3 and C4 0 B (A3); C5 between -1.5 and +1.5 KB, sign unknown. Only kept rows count, so the expected total is **0 to about 0.5 KB**, giving 302,860 to 303,364 B.
- **Emulator, inspector, page, DTB, programs.** 0 B. The emulator uses 0 of its 12,288 B budget (0%).
- **Runtime.** C1 may change the steps slightly (smaller xarray nodes); C5 changes instruction selection. Rule K(c) bounds both.
- **Cut first.** Nothing is left to cut inside this scope. The next levers, in order, are the flatcc unwind flags (Out of Scope), spec 0059 rank 5 (the KCFLAGS probe), then rank 2 (the Goldfish TTY).

## Results (measured 2026-11-24, implementer)
**Null result (OQ5).** No candidate saved bytes, so nothing is committed to `kernel/config.fragment` and the total stays at 303,364 B. "Lower than 303,364 B" is not met.

### M0 and T1
- **M0 holds.** Image 1,004,824 B raw (795,787 non-zero, sha256 `3b58695b739a6095...`), `linux.html` 303,364 B, kernel-boot 5 of 5, first prompt 5,963,776 steps, last prompt 11,141,120. Rows (raw / alone / in file): kernel 999,192 / 288,570 / 290,743; dtb 1,088 / 408 / 410; emulator 4,154 / 2,235 / 4,154.
- **T1, the `drivers/tty` rows.** The identity checks hold: 1,037,728 B with the `1909850^` fragment, then 1,004,824 B with HEAD's. `breakdown.md` lists only the top 30 objects. So the per-object lines below come from `size -B` over `vmlinux.a`, the same source `breakdown.sh` uses.

| State | Objects | Text | Data | Bss | Image | % |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| before (8250, `1909850^`) | 21 | 109,766 | 2,702 | 2,585 | 112,468 | 10.8 |
| after (LiteUART, HEAD) | 17 | 78,014 | 2,305 | 293 | 80,319 | 8.0 |
| change | -4 | -31,752 | -397 | -2,292 | -32,149 | |

| Object (text / data / bss) | Before | After |
| --- | --- | --- |
| `8250/8250_port.o` (the only 8250 line in `breakdown.md`'s top 30) | 19,774 / 236 / 0 | - |
| `8250/8250_of.o` | 5,930 / 112 / 0 | - |
| `8250/8250_core.o` | 5,311 / 260 / 2,276 | - |
| `8250/8250_early.o` | 2,168 / 0 / 0 | - |
| `8250/8250_platform.o` | 2,019 / 125 / 16 | - |
| `serial/liteuart.o` | - | 3,450 / 336 / 0 |
| `drivers/soc/litex/litex_soc_ctrl.o` (not under `drivers/tty`) | - | 1,089 / 112 / 0 |

After the change, `vmlinux.a` holds no `8250` object. The other 16 `drivers/tty` objects are byte-for-byte the same size in both states.

### Chain table
Every candidate was measured on M0, because each earlier one was rejected. The "before" figure is 303,364 B in every row.

| # | Image raw | Non-zero | `linux.html` | Saving | First prompt | Last prompt | `.config` diff | Verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| C1 `BASE_SMALL=y` | 1,004,824 | 795,503 (-284) | 303,399 | +35 | 5,963,776 | 11,010,048 | `BASE_SMALL` only | rejected, K(a) |
| C2 `CPU_MITIGATIONS` off | - | - | - | - | - | - | - | rejected: cannot be set (below) |
| C3 `LEGACY_TIOCSTI` off | 1,004,824 | 795,787 | 303,364 | 0 | 5,963,776 | 11,141,120 | `LEGACY_TIOCSTI` only | rejected, K(a); A3 holds |
| C4 `LDISC_AUTOLOAD` off | 1,004,824 | 795,787 | 303,364 | 0 | 5,963,776 | 11,141,120 | `LDISC_AUTOLOAD` only | rejected, K(a); A3 holds |
| C5 `CMODEL_MEDLOW=y` | 1,004,824 | 801,250 (+5,463) | 309,423 | +6,059 | 5,963,776 | 11,010,048 | `CMODEL_MEDLOW=y`, `CMODEL_MEDANY` not set, `ARCH_SUPPORTS_LTO_CLANG` lost | rejected, K(a) |

- **C1.** The raw Image stays the same size (it is padded), but its non-zero bytes fall by 284. The CM payload compresses it 35 B worse. Boot passes 5 of 5, and only the last prompt moves (2 chunks earlier).
- **C2: A2 was wrong for this symbol.** In 6.18 `CPU_MITIGATIONS` is a `def_bool y` with no prompt (`arch/Kconfig:16`, inside `if !ARCH_CONFIGURES_CPU_MITIGATIONS`, which only x86 selects). `make kernel` stopped at the fragment check: `# CONFIG_CPU_MITIGATIONS is not set not in final .config`. Turning it off needs a kernel patch, which is out of scope.
- **C3, C4.** Each Image is byte-identical to M0's (sha256 `3b58695b739a6095...` for M0, C3, C4 and the final rebuild).
- **C5.** The packer printed no fallback line, so the filter stayed on (f is not 0). The kernel stream in the file grew from 290,743 to 296,779 B. `ARCH_SUPPORTS_LTO_CLANG` is a hidden symbol that depends only on `CMODEL_MEDANY`, so K(d) holds and K(a) is the part that fails. This fits A5 (not verified by disassembly): the CM filter rewrites medany's `auipc` pairs, but it does not touch medlow's `lui` pairs. C5 was rejected, so R4 was not run on it.

### F1 on the final fragment (byte-identical to 1e42cc3)
`kernel/test-build.sh` with fakes passes 38 of 38, including B9p and B12. The final rebuild gives Image 1,004,824 B (same sha256) and `make size` gives 303,364 B, exit 0. `node tools/netcheck.js linux.html` exits 0. KERNEL_BOOT passes 5 of 5 (5,963,776 / 11,141,120 steps). `KERNEL_REAL_BUILD=1 kernel/test-build.sh` passes R1 to R5, and R1's list is unchanged. `make test` is the orchestrator's run.
