# Emulator size candidates

Savings we chose not to take yet. Revisit if the 12 KiB emulator budget gets tight (see `docs/SIZE.md` and the "size is the primary goal" rule in `docs/design.md`). Numbers are estimates of minified bytes; re-measure before acting.

## From #15 (skeleton: `memory.js`, `cpu.js`)

- Shorter error messages: the reviewer's optional trim was about 12 B. Not taken.
- Switch the spec's size threshold to a mangled measure once `make size` can minify the emulator. The rough "stripped" figure overstates real size because it keeps descriptive local names.

## From #16 (`rv32i.js`, about 673 B stripped, roughly 450 to 500 B mangled)

| Idea | Saves | Cost |
|---|---|---|
| Replace the 8 arrow functions in `alu` with one arrow returning an 8-entry array literal, indexed by funct3 | about 50 B | Computes all 8 results and allocates an array on every ALU instruction, in the hottest loop. Benchmark first. |
| Fold LUI/AUIPC into `arith` with a branch on opcode bit 2, dropping the `upper` handler | 15 to 20 B | Mixes two formats in one handler; less readable. |
| Inline `arith` and `upper` into the registration loop | about 15 B | Anonymous handlers; harder to read and debug. |
| Drop legality checks for reserved encodings (OP `funct7` other than 0x00/0x20, shift `funct7`) | an estimated 80 to 100 B | Reserved encodings would run as a valid instruction instead of trapping. Real compilers never emit them, so boot is unaffected. Needs the spec and the X1 to X3 tests relaxed. |

## Habits that keep paying

- Registration loops beat repeated `register` calls.
- One shared decode/ALU path for formats that differ only in operand source.
- Short error text; every message string ships.

## From #17 (loads/stores in `rv32i.js`, +360 B stripped, about 195 B mangled)

| Idea | Saves | Cost |
|---|---|---|
| Already taken: out-of-range `regs[rd + 32]` read/write unifies load and store into one Bus call | about 20 B vs if/else | Relies on `regs` being exactly 32 entries and on no-throw typed-array writes (all engines with DecompressionStream). Costs 3 to 5% of step speed; revisit if the Bus gets a fast RAM path. The if/else version is the readable fallback. |
| Shared `illegal(cpu, word)` helper | TAKEN in #18 (saved 8 B mangled, 14 compressed) | Third throw site made it pay. |
| Compute `word >> 20` once | about 4 B mangled, about 0 after compression | Not worth it. |

## Declined in #25 (CSRs)
- Read-only as "implemented but not in the mask table" instead of CSR bits 11:10 (-8 B): breaks as soon as a read-only CSR (mconfigptr, the counters) becomes a table entry, since writes to it would be ignored instead of illegal.

## Noted in #26 (traps)
- The CPU fetch now calls `bus.go` directly, so the six Bus wrappers `load8` to `store32` are used only by tests (about 173 B mangled in memory.js, more than #26 added). Removing them means migrating the tests to `go`. Do it as a small slice when sizing the final build.
- Known limit: a store or AMO-write fault at an address equal to pc would be reported as a fetch fault (cause 1). Not reachable until a device rejects stores at its own code address.

## Declined in #27 (CLINT)
- Dropping `& 8` on the msip term (-2 B): a stray msip value of 0x100 or more would set MEIP (bit 11), which the CPU takes as an external interrupt.

## Declined in #31 (run and trace hooks)
- A dedicated until-trap mode (step returns the cause, `run` takes a third argument): +20 B, and it changes `step()`'s return value. The hook-plus-callback recipe does the same at 0 B.
- `f(word, pc)` with a fetch inside `run`: +40 B plus a guard for a fetch fault at a bad pc. The consumer does `disasm(cpu.bus.go(cpu.pc, 4), cpu.pc)` itself.
- Reusing the catch's `e` for the hook's cause (-3 B mangled, +1 B gzip): changes `step()` beyond the hook call.
- One loop with `f?.()` (about -25 B): a test per instruction on the hot path.
- Known limit: a negative or fractional `n` hangs `run`; callers pass a non-negative integer or Infinity.

## Declined in #36 (terminal)
- Reversed comparisons (`x-8 ? ... : ...` for `x==8 ? ...`): 5 B smaller minified, 1 B larger gzipped, harder to read.
- Trimming the scrollback once per `write` instead of per LF: 3 to 4 B, but it differs from the spec inside one write.
- Let the document scroll instead of the `<pre>` (drop `height:100vh;overflow:auto`, use `scrollTo(0,1e9)`): about 28 B raw. Breaks the spec contract "own overflow:auto" and the P3 stub; revisit with the inspector layout in #39.
- `<pre id=p>` named access instead of `document.body.firstChild`: about 22 B. Fragile once #38 inlines and mangles.
- Known limit: line length is unbounded (a guest can grow one string with no LF or with thousands of TABs); cap it only if the inspector shows a real problem.

## Declined in #37 (run loop)
- `MessageChannel` instead of `setTimeout(0)` for yields: avoids the 4 ms nested-timer floor (about 17% of busy throughput) but costs about 40 B and a second code path; revisit only if G2 shows a visible slowdown.
- `"UDRL".indexOf` arrow table: 1 B smaller minified, 15 B worse gzipped.
- Making `s` a global and setting the handlers outside `boot` (-2 B): a keydown before `boot` would throw a ReferenceError.
- Moving the 20 ms slice into the default (`t = now() + 20`): 0 B net.
- Known limits: on non-Latin layouts Ctrl+V and Ctrl+C map to the wrong control codes (`e.key` is not ASCII; `e.code` would fix it for about 15 B); Ctrl+Space, Ctrl+/ and Ctrl+? go to the browser; a hidden tab pauses the guest (the browser throttles timers; guest time is step-driven, so nothing jumps on return).

## Declined in #38 (packer)
- `DecompressionStream('deflate-raw')` with the gzip header and trailer stripped: +7 B code, -24 B base64, net -17 B (Chrome 103, Firefox 113, Safari 16.4). Needs K2 relaxed first.
- Raw ESC/DEL bytes instead of escapes (-18 B) and `Uint8Array.fromBase64` (-20 B): wait for #43's browser matrix and a Node that has it.
- The emulator code inside the gzip payload, run with `Function` (about -2.2 KB in the file for about 30 B of glue): a Milestone 7 candidate.
- zopfli instead of `gzip -9n` (3 to 8% smaller again, same decoder; about 60 to 125 KB): only if stage 2 slips.
- terser `unsafe_arrows` (-4 B, turns `machine` into an arrow): better done in the source as `export const machine = (...) =>`.
- Image first and `boot(t, t.slice(-1536))` (about -13 B): breaks K1's byte-identical image argument.
- Known limits: a corrupt payload leaves a blank page and a console error; no loading text; browser floor is set by `Response.bytes()` (Chrome 132+, Firefox 128+, Safari 18+).

## Declined in #39 (run controls)
- A pause/step button or an on-page "paused" marker: about 40 to 80 B for the button (plus an inline handler), 25 to 35 B for a title marker. Revisit with #40's panel, which can show it for free.
- Calling `preventDefault` on F8/F9: 0 B saved, and Firefox's F9 Reader View is still to check in #43.
- Skipping the re-render on a step with no new output: a few bytes more code for a scroll-to-bottom nicety.

## Declined in #40 (CPU panel)
- ABI register names (about +10 to 15 B), CSR names (about +55 B), an M/U letter for the privilege mode (about +8 B): the legend in the README does the job.
- Instructions per second and a step counter: need a running counter and a clock read per refresh.
- A low-rate panel refresh while running: costs a timer and breaks "nothing runs while the guest runs"; revisit with the boot timeline (#42).
- A mnemonic-only mini decoder (about 300 to 500 B) in place of `disasm.js` (1,317 B): loses operands and duplicates a decoder that is golden-tested.
- The fetch-fault guard (about 20 B) stays; it was the first thing to cut if the budget had been tight.

## Declined in #41 (memory view)
- pc and sp lines in the map (about +25 to 50 B): the CPU panel shows both and Home and End jump to them.
- Showing the initramfs: needs a symbol table or a scan of the image.
- Typing hex digits to navigate instead of `prompt()`: a key state machine, more bytes than the one-line prompt.
- A PgUp and PgDn only window (no F2): about 35 B cheaper, but then the view cannot reach "any address" (design.md).
- `preventDefault` instead of the false return on the window keys: +18 B.
- 32-bit word rows or a different window size: no clear gain over 16 bytes per row with ASCII.

## Declined in #42 (boot timeline)
- CPU-event markers (a hook on the first instruction, the first trap, the first userland pc): more bytes and touches the emulator; text markers already pass through the page. Taken in #93 (spec 0063): the page sets the existing `cpu.t` hook and records init at the first ECALL from U-mode (+41 B), and the search became unordered (-4 B); the emulator is unchanged.
- Wall-clock times next to counts: a clock read per stage and a format; counts are exact and repeatable.
- First-instruction and rootfs-mounted stages: no reliable text marker; first instruction is always count 0.
- Unordered search: would let the userland stages work without boot messages, but `# ` could then be recorded before `login:` and the search also never ends when a stage is missing (the ordered form does not end either).
- Dropping the "now" line: -19 B, first on the cut-first list if the budget ever gets tight.
- Recording at F9: spec leaves it unspecified; costs bytes in a second arm.

## Kernel cut candidates found in #46 (for Milestone 7)
Baseline Image 1,913,772 B raw, 731,786 B gzip. Default-y extras pulled in by TTY/EXPERT-hidden options: VT (selects INPUT, serio, PS/2 keyboard and mouse, HID), all seven `RD_*` initramfs decompressors with `DECOMPRESS_*`, `XZ_DEC` and its BCJ filters (only one is needed), `LOG_BUF_SHIFT=17`, legacy PTYs, `SERIAL_8250_16550A_VARIANTS`, `PRINTK` strings. Turning on `EXPERT` makes most of these settable.

Status after #61 (measured figures in `docs/notes/m7.md`, "#61"):
- DONE in #61: `VT` off (with `INPUT`, serio, PS/2, HID), all seven `RD_*` off (with `XZ_DEC` and the other decompressors), `LOG_BUF_SHIFT=12`, legacy and Unix98 PTYs off. Also `BINFMT_ELF_FDPIC` off, `RISCV_EFFICIENT_UNALIGNED_ACCESS` and `INITRAMFS_PRESERVE_MTIME` off (from #60's list).
- REJECTED in #61: `SERIAL_8250_16550A_VARIANTS=n` (+11 B: the probe code stays compiled because of the run-time `UPF_FULL_PROBE` test) and `SERIAL_8250_NR_UARTS=1` (+36 B: it sizes only a bss array).
- DONE in #81 (version 2): `PRINTK` off (-34,143 B), `INIT_STACK_NONE` (-3,201 B), `dmesg` removed (-107 B). See `docs/notes/m7.md`.
- Open after #81: the page boot timeline code (about 130 B) is the first thing to cut if bytes are short (since #93 it does find two stages on our kernel, init and the shell prompt); earlycon `bootargs` in the DTB (D4) is now dead text; the 8250 console and tty layer are the next big lever (#78, #79).

## Found in #52 (for Milestone 7)
- DONE in #61 (linux.html -75,664 B). All seven RD_* decompressors (and XZ_DEC) are unneeded now that the initramfs is uncompressed. Measured, not committed: raw Image 1,913,772 -> 1,799,084 (-114,688 B), gzip 731,859 -> 675,070 (-56,789 B).

## Deferred in #53
- /proc mount in init: PROC_FS is off, so the call (about 28 B) goes in with the slice that enables it.
- Slower emulator mtime rate (less than 1 tick per step) instead of HZ_100: an emulator and size decision, possible M7 item. Would let HZ be raised again.
- Trick: init shares one "/bin/sh" literal between argv[0] and the path (saves a string).

## Deferred in #54
- Signal-killed child shown as [exit S] (distinct format costs about 12 B); slash paths for external commands (no PATH search); cd error text reuses not found.
- A bare exit status, status above 127, av size and console Ctrl-D have no tests (reviewer minor findings).

## Found in #55 (for Milestone 7)
- `-fno-asynchronous-unwind-tables -fno-unwind-tables` in tools/flatcc.sh drops the 40 B .eh_frame per program (about 280 B over seven programs, before 32 B text rounding).
- One multi-call binary instead of five tools would save about 800 B (the issue asks for one .c per tool, so not done).
- ps is out: CONFIG_PROC_FS is off.
- Deferred behaviours: tools print one fixed `<operand>: failed` text; mkdir/rm with no operand do nothing; ls skips dot names and is unsorted; dmesg prints raw `<N>` prefixes (stripping them costs about 40 B); cat with no operand reports a stdin error as argv[0].
- Test gap (reviewer, minor): mkdir mode 0775 vs 0777 is not distinguished at umask 002 (run M1 at umask 0); the budget test hard-codes the program list.

## Findings from #56 (pipes and redirection)
- Test-spec finding: rows C16 and C17 of the boot test attribute a failure to the same cause; P13 and P18 only check middle targets of a pipeline. Minor, left as is.
- A failed `pipe2` leaves `pf` uninitialised on the first pipeline; the spec puts it out of scope (any behaviour except a hang), and no path hangs.
- `tools.test AC2 K1` race: cat with operands exits before the test writes stdin (EPIPE from spawnSync). Re-run is green; fix would be to ignore EPIPE in that test.
- Docker volume `lhtml-impl56` was created by the implementer; remove with `docker volume rm lhtml-impl56` when done.

## Declined: remove the empty `/proc` (#94, spec 0062)
Removing `dir /proc` from the initramfs takes 116 B out of the cpio contents but makes `linux.html` **9 B larger** (303,229 B): the CM stream shrinks 5 B and the page's byte-per-char escapes grow 14 B. The keep rule (at least 1 B smaller) rejects it, so `/proc` stays as an empty mount point and README Example 1 still lists it. The visible dead end (`ls /proc` is empty) costs a user a moment; keeping the change would cost 9 B. Owner may overrule. `PROC_FS=y` and a `uname` tool were not measured.
