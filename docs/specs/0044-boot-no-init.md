# 0044 Boot to the no-init panic (#48, Milestone 5 done-when)

## Summary
This is the last Milestone 5 slice. Our kernel (`build/kernel/Image`) and our tree (`build/dts/machine.dtb`) boot to `Kernel panic - not syncing: No working init found.` in two places, the Node runner's `machine()` and the stage-1 page, and then go silent. An opt-in test file asserts both boots. `make` switches to these inputs, so the shipped file is our kernel for the first time. One kernel option, `CONFIG_RISCV_ISA_FALLBACK=y`, makes the log report the ISA honestly. Learning goal: how to read a whole boot log, from the first line to the panic, and what the kernel does when there is no process 1.
- **No emulator change is needed (verified live).** The unchanged emulator reaches the panic both ways. The issue's "every emulator fix has a regression test" is therefore vacuous here. Any diff under `emulator/` in this slice is out of scope and a REQUEST CHANGES finding.
- **The page fits the cap (verified live).** A real pack of our inputs gives 984,134 B, which is 64,442 B under the cap and 15,866 B under 1e6. `make size` therefore passes with the new defaults. The over-cap failure path is still tested with the reference inputs.
- **The two boots give the same log (verified live).** The page's terminal text equals the Node log rendered by `term()`, byte for byte. This config prints no timestamps (no `PRINTK_TIME`), so the equality holds exactly, and the test asserts it.
- **Step counts are not stable across builds (verified live).** The fallback build panics at 240,648,192 steps, against 304,939,008 without it. Tests stop on the text, under a generous guard, and assert no step count.

## Assumptions & Open Questions
These are defaults applied with the orchestrator's approval (2026-11-22). The owner may object to any of them.

1. **The issue text comes from the dispatch.**
2. **Set `CONFIG_RISCV_ISA_FALLBACK=y` [default applied; verified live].**
   - Without it, 6.18 ignores `riscv,isa`, and both `riscv: base ISA extensions` and `riscv: ELF capabilities` print an empty list.
   - With it, the build is unchanged in raw size (1,913,772 B) and 20 B smaller gzipped (731,766 B). It survives `olddefconfig` and still reaches the panic.
   - With it, the log adds `Falling back to deprecated "riscv,isa"`, and both lines read `aim`.
   - It is a settable option, not a `Guard:` line, so it needs its own why-comment (rule B12).
   - The DTB is unchanged (0 B), so 0043 OQ3 option (c) is closed.
3. **`make`'s defaults switch to our inputs [default applied].** `KERNEL ?= build/kernel/Image`, `DTB ?= build/dts/machine.dtb`, and `all: dtb`.
   - `all` does not build the kernel. `make kernel` is a separate build of minutes in its own volume, and `make test` must never build a kernel.
   - With no `build/kernel/Image`, `make` exits non-zero and writes no `linux.html`. The error is pack.js's ENOENT line, which names `build/kernel/Image`. This path is already covered by pack.test.mjs K6 (missing input).
   - `make help`'s `all` line names `make kernel` as the prerequisite, so no custom message code is needed.
4. **The reference stays the vehicle for login and the shell until Milestone 6 [default applied].** None of these move to our kernel: node-boot, loop-boot, dts AC9, K8, K9/K9b, term-capture, the Node runner's CLI defaults, `make node-boot` and its `ref-pins-test.sh` pins.
   - K9/K9b call `pack()` with `REF_IMAGE` and `REF_DTB` explicitly, so switching `make`'s defaults does not touch them.
   - Our kernel has no userland, so it cannot replace them.
   - The Node runner boots ours through explicit paths (documented in AC7).
5. **Both new boots are opt-in (`KERNEL_BOOT=1`) [default applied].** They need a built kernel, which `make test` and CI never build (makefile-test.sh pins that). Each takes about 30 s (verified live: 31.5 s Node, 33.0 s page). This follows the existing AC10 convention.
6. **dts.test.mjs AC10 is removed [default applied].** Its four discovery markers are a subset of AC3 below, and keeping both costs a duplicate boot of about 44 s per opt-in run.
7. **The browser check is a manual orchestrator gate, not a test (G4).** The built-in browser cannot open `file://` (m4-browser-checks.md, Caveats), so the page is served from localhost, as for the M4 row. The owner's from-disk Chrome, Firefox and Safari rows remain his, under #43/#44. The automated browser-side check is AC4's node:vm run with the real `DecompressionStream`.
8. **After the panic the guest busy-waits forever [known limit].** `panic_timeout` is 0 and the panic loop uses `mdelay`, not WFI. The page therefore keeps one core busy until the tab is closed, and the Node runner runs until Ctrl-C or `--max-insns`. Milestone 6's init removes the panic. Not addressed here.
9. **makefile-test.sh's `clean` check deletes `build/kernel/` (existing behaviour).** AC2d runs before it. Afterwards, rerun `make kernel` (warm, in the `lhtml-kernel` volume).
10. **Not decomposed.** One option, two Makefile lines, one test file and docs.

## Data Model Delta
There is no persistent data, access control, audit trail or multi-row operation.

**Trust boundary.** All inputs are committed sources or local build outputs. Nothing is supplied by a user.

**Atomicity.** pack.js already writes OUT once, at the end.

**`kernel/config.fragment` (implementer).**
- Append `CONFIG_RISCV_ISA_FALLBACK=y`.
- Directly above it goes a why-comment: 6.18 parses only `riscv,isa-base` and `riscv,isa-extensions` unless this is set; our tree has the older `riscv,isa = "rv32ima"` (0 DTB bytes against about 70 for the new properties).
- The existing fragment check makes the build fail if the option is dropped.

**`Makefile` (implementer).**
- `KERNEL ?= build/kernel/Image`, `DTB ?= build/dts/machine.dtb`.
- Rewrite the comment above them to say "since Milestone 5, our kernel and tree; `make kernel` first".
- `all: dtb`, replacing `ref-image`. The help text says it packs `KERNEL` (default `build/kernel/Image`, from `make kernel`) and `DTB`.
- `size` keeps its recipe (it depends on `all`).

**New `tests/kernel-boot.test.mjs` (test-writer).** It holds AC3 to AC5.
- **Opt-in rule (AC10's):**
  - skipped unless `KERNEL_BOOT=1`;
  - with it, a missing `build/kernel/Image` fails with the hint `make kernel`, and a missing `build/dts/machine.dtb` with `make dtb`;
  - the page tests also follow `pack-page.mjs`'s terser gate (fail in the container, skip on a host).
- **Shared constants:**
  - `V` is `KERNEL_VERSION` read from `kernel/VERSION`.
  - The ordered marker list **L** is:
    1. `Linux version ${V}`
    2. `earlycon: ns16550a0 at MMIO 0x10000000`
    3. `riscv: base ISA extensions aim`
    4. `timer running at 1000000 Hz`
    5. `/65536K available` (printed once, in the console replay, after the ISA and timer lines)
    6. `console [ttyS0] enabled`
    7. `Run /sbin/init as init process`
    8. `Run /etc/init as init process`
    9. `Run /bin/init as init process`
    10. `Run /bin/sh as init process`
    11. `Kernel panic - not syncing: No working init found.`
    12. `---[ end Kernel panic - not syncing: No working init found.`
  - **"In order"** means each marker is found at or after the end of the previous one's first match. The log is printed twice (the earlycon copy, then the console replay), and first matches in sequence are valid in both copies (verified live).
  - **E** is marker 12.
- **Run rules:**
  - Stop on the text, never after a fixed step count.
  - The guard is 1e9 steps for the Node boot and 100,000 `fire()` calls for the page (measured: 2.4e8 to 3.05e8 steps and 14,890 calls).
  - Each test has a 10-minute timeout.
  - On failure, show the last 2 KB of output.
  - Steps and wall time go out as diagnostics.

**Other files**

| File | Change | Owner |
|---|---|---|
| `kernel/test-build.sh` | R1's wanted list gains `CONFIG_RISCV_ISA_FALLBACK=y` (opt-in) | test-writer |
| `tests/makefile-test.sh` | AC2 | test-writer |
| `tests/dts.test.mjs` | remove the 6.18 test (AC10) and its `KERNEL_IMAGE` constant, and the "opt-in" sentence of the header | test-writer |
| `tests/README.md` | new `kernel-boot.test.mjs` entry with the `KERNEL_BOOT=1` command moved from `dts.test.mjs`'s entry; the makefile-test paragraph (reference pinned, default wiring, conditional `make size`) | test-writer |
| `tools/README.md` line 17 | new defaults; `make size` now passes with our kernel; how to pack the reference | implementer |
| `kernel/README.md` | the option and why | implementer |
| `web/README.md`, timeline | the 6.18 lines that carry `Linux version` and `init process`; `login:` and `# ` stay `-` until Milestone 6 | implementer |
| `emulator/README.md` or the node-runner header | how to boot ours: `node emulator/node-runner.js build/kernel/Image build/dts/machine.dtb` (runs until Ctrl-C or `--max-insns`; OQ8) | implementer |
| `docs/notes/m4-browser-checks.md`, "Prepare" step 1 | `make ref-image`, then `make KERNEL=build/ref/Image DTB=build/dts/ref.dtb`, so the open from-disk rows still test the login build | implementer |
| `docs/notes/m5.md` | annotated log (D1); G4 row | orchestrator |
| `docs/SIZE.md` | first real page line (D2) | orchestrator |
| Unchanged | `emulator/`, `web/*.js`, `web/template.html`, `tools/pack.js`, `dts/`, `node-boot`, `loop-boot`, `pack*.test.mjs`, `ref-pins-test.sh`, CI | - |

**Pins.** PROJECT.md names no pin registry, and there is no migration or schema artifact.
- The markers in L are kernel output, so they are behaviour, not pins.
- AC2a asserts the command text of a stub-docker run. Host-mode wiring cannot be observed without Docker, and this is the existing makefile-test pattern.
- AC2d asserts the report's `image:` and `dtb:` rows against `wc -c` of the files, not literals.
- No test asserts a step count, a size literal or a hash.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**AC1 ISA fallback (R1, +1 assertion, opt-in `KERNEL_REAL_BUILD=1`).**
- GIVEN the real build THEN `build/kernel/config` has `CONFIG_RISCV_ISA_FALLBACK=y`.
- The default-suite B12 (one why-comment per option line) covers the new line with no edit.
- Behaviour is observed by AC3's marker 4.

**AC2 make defaults (`makefile-test.sh`, 5 checks).**
- **a.** GIVEN the stub docker WHEN `make` runs on the host with no overrides THEN the log has:
  - a `dtc` run on `dts/machine.dts`;
  - after it, a run whose command contains `node tools/pack.js build/kernel/Image build/dts/machine.dtb linux.html`;
  - no `tools/ref-image.sh` run and no `kernel/build.sh` run.

  That is 2 checks: the order and pack arguments, and the absent runs.
- **b.** GIVEN `make help` THEN the `all` line contains `make kernel` (1 check).
- **c.** The existing make and size block passes `KERNEL=build/ref/Image DTB=build/dts/ref.dtb` to every `inside` and `inside size` call. Its expectations are unchanged: exit 0 at any size, a total equal to the file, byte-identical twice, `make size` non-zero with a negative `cap margin`, and the 4,096-byte `KERNEL` case. This edits the existing checks and adds none.
- **d.** GIVEN `build/kernel/Image` exists (checked before the `clean` block) WHEN `inside size` runs with no overrides THEN:
  - it exits 0;
  - it prints `image:` equal to `wc -c` of `build/kernel/Image` and `dtb:` equal to `wc -c` of `build/dts/machine.dtb`;
  - it prints a non-negative `cap margin`.

  Otherwise the script prints `SKIP make size with build/kernel/Image (run make kernel)`, which counts as neither pass nor fail. That is 2 checks: exit and margin, and the image and dtb rows.

**AC3 Node boot to the panic (1 test, opt-in).**
- GIVEN `machine(Image, machine.dtb, out)` WHEN it runs in 65,536-step chunks until the output contains E (guard 1e9) THEN:
  - every marker of L appears in order;
  - the last non-empty line of the output starts with E;
  - `m.stopped === 0`.
- WHEN 2e7 more steps run THEN the output gains no byte and `m.stopped` stays 0. That is "stops because there is no init".
- The test keeps the output bytes for AC4b.

**AC4 page boot to the panic (2 tests, opt-in plus terser).**
- **a.** GIVEN `pack(REPO, build/kernel/Image, build/dts/machine.dtb, <temp OUT>)` THEN it exits 0. The report's `total` and `cap margin` go out as diagnostics.
  - WHEN `openPage(OUT)` is pumped with `fire()` until the page text includes E (guard 100,000) THEN `loadError` is null, the text includes marker 11, and its last non-empty line starts with E.
  - WHEN 300 more callbacks fire (or until nothing is scheduled) THEN the page text is unchanged.
- **b.** GIVEN AC3's output bytes and AC4a's final page text THEN `pageText.trimEnd() === term()(bytes).join('\n').trimEnd()` (verified live).
  - If AC3 or AC4a did not finish, b fails with a message that names which. It is not skipped.

**AC5 the timeline on our kernel (in AC4a's test, after the silence check: the page session is shared).** WHEN F8 is pressed through the page's `onkeydown` THEN the last 5 lines of the text are:
- `<a> Linux version`, then `<b> init process`, with 0 < a < b;
- `- login:`, then `- # `;
- `<n> now`, with n ≥ b.

WHEN F8 is pressed again THEN the page text equals the text before the first F8 (the panel is removed).

**AC6 dts AC10 removed.** `KERNEL_BOOT=1 node --test tests/dts.test.mjs` runs 11 tests and boots no 6.18 kernel. This is a reviewer check (D4), with no new test.

**AC7 docs.** Each row of the Other files table is done, checked by reviewer D3.

**Planned tests.**
- `kernel-boot.test.mjs`: 3 (AC3 1, AC4 2; AC5 sits inside AC4a).
- `makefile-test.sh`: +5 checks and the AC2c edits.
- R1: +1 line.
- `dts.test.mjs`: −1.

**Must-redden** (each traced through the named case with the mutant applied):

| Mutant | Killed by | Survives |
|---|---|---|
| fragment without the fallback line | AC3 marker 4 (empty list); R1 | default suite, AC4b (the same kernel on both sides) |
| `KERNEL ?=` left at `build/ref/Image` | AC2a (pack arguments); AC2d (`image:` 3,476,752 ≠ `wc -c`; negative margin, non-zero exit) | AC2c (pins its own inputs) |
| `DTB ?=` left at `build/dts/ref.dtb` | AC2a; AC2d (`dtb:` 1536 ≠ 1088) | AC3 to AC5 (they read the paths themselves) |
| `all: ref-image` kept beside the new defaults | AC2a (ref-image.sh run logged) | AC2d |
| `all:` without `dtb` | AC2a (no dtc run before pack) | AC2d (machine.dtb is left over from `make test`) |
| `all: kernel dtb` | AC2a (kernel/build.sh logged) | AC2d |
| help line for `all` without `make kernel` | AC2b | all others |
| bootargs `earlycon panic=1` | dts AC8 (exact bootargs); AC3 (no E: the restart spins, so the guard fails) | AC2 |
| the page callback drops a batch's bytes before `show` | AC4b (inequality); AC4a if the dropped batch held E | AC3 |
| timeline marker `init process` renamed | AC5 (`- init process`); K9b | AC3, AC4 |
| a test that runs a fixed step count and then checks | reviewer: guard plus text stop (Data Model Delta) | - |

**Orchestrator gates.**
- **G1.** In the container, run `make test` (fail 0), `sh tests/makefile-test.sh` (with `build/kernel/Image` present, so AC2d runs, not SKIP) and `sh kernel/test-build.sh`.
- **G2.** Run `make kernel` with the new fragment, then `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` (3 pass, about 1 minute) and `KERNEL_REAL_BUILD=1 sh kernel/test-build.sh` (R1 passes).
- **G3.** Run `make size` with the defaults. It exits 0. Record the report in `docs/SIZE.md`: expected about 984,107 B (984,134 measured before the fallback, which saves about 20 B gzipped).
- **G4 (browser).** Serve the G3 `linux.html` from localhost to the built-in browser (the M4 procedure), and read the text with `get_page_text`.
  - It includes marker 11 and E within about 60 s.
  - The Network tab or `performance.getEntriesByType('resource').length` shows 0.
  - Record SHA-256, size, date and seconds to the panic as an `m5.md` row marked "localhost, not from disk".

**Docs (reviewer checks).**
- **D1.** `docs/notes/m5.md` has the full G2 log, annotated. The annotation covers:
  - the earlycon copy and the replay once `console [ttyS0]` registers (`printk: legacy bootconsole [ns16550a0] disabled`);
  - `OF: reserved mem: No reserved-memory node in the DT` (none needed: the kernel reserves the DTB itself);
  - `Falling back to deprecated "riscv,isa"` and `base ISA extensions aim`;
  - `Calibrating delay loop (skipped) ... lpj=4000` (from the 1 MHz timebase);
  - `of_serial 10000000.uart: error -6: IRQ index 0 not found` (no `interrupts` property, so the port is polled; benign);
  - `check access for rdinit=/init failed: -2` (the built-in default initramfs has no `/init`);
  - `This architecture does not have kernel memory protection.` (no MMU);
  - the four `Run ... as init process` tries, in `init/main.c` order;
  - the panic and end lines;
  - no timestamps (no `PRINTK_TIME`; the reference had them);
  - the steps to each stage (from G2's diagnostics), and the note that they move between builds;
  - "no emulator fix was needed".
- **D2.** `docs/SIZE.md` gets "Stage 1, our kernel (#48)": image, dtb, gzip, base64, code, html, total, cap margin, 1e6 margin (G3), and the fallback's −20 B gzip.
- **D3.** Every row of the Other files table is done; the m4 "Prepare" step names the reference inputs.
- **D4.** `dts.test.mjs` has no 6.18 boot, and `tests/README.md` no longer says it does.
- **D5.** No code diff under `emulator/` (its README may change).

## Out of Scope
- Any userland, initramfs content or `init=` bootargs (Milestone 6).
- Stopping the post-panic busy loop (OQ8), and power-off for our kernel (`POWER_RESET`/`MFD_SYSCON`, Milestone 6).
- Moving the login and shell tests off the reference kernel, and changing the Node runner's CLI defaults or `make node-boot`.
- Milestone 7 cuts: xz, the RISC-V filter, byte-per-char, the 0043 DTB cuts, and dropping boot messages.
- The owner's from-disk browser rows (#43/#44).

## Review tier
`standard`: it changes what `make` ships, the kernel config and the build wiring, and the done-when of Milestone 5 rests on these tests.

## Size impact
- **Output file (`make` default): about 2,089,502 → 984,107 B (−1,105,395 B, verified live before the fallback's −27 B of base64).** Cap margin is about +64,469 B, and the 1e6 margin about +15,893 B.
- **Emulator (12,288 B budget): 0 B (0%).** Code and HTML are unchanged (7,656 + 200 B).
- **Kernel:** 731,766 B gzipped, about 975,700 B as base64 (about 953 KiB). That is about 193 KiB over the design's 760 KiB kernel target. It fits only because the reserve (164 KiB) and unspent budgets absorb it. Milestone 6's userland (target 60 KiB) has about 63 KB of room.
- **DTB:** 1088 B, against 1536 B for the reference.
- **Fallback option:** 0 B raw, −20 B gzipped.
- **Cut first if the budget gets tight (Milestone 7):** xz with the RISC-V filter on the payload (about −27% against gzip, `docs/SIZE.md`), then byte-per-char packing; kernel option cuts after that. This slice adds nothing to cut.
- **Tooling (not shipped):** `kernel-boot.test.mjs` is about 120 lines; makefile-test.sh grows by about 15 lines and dts.test.mjs shrinks by about 16.
