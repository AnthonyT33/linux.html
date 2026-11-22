# 0038 Inspector memory hex view and RAM map (#41)

## Summary
While the machine is held (F8 pause, F9 step), the panel from #40 gets two more blocks under it, in the same `<pre>` and through the same `show` second argument:
- a **RAM map** of 6 lines: the four bus regions (ram, uart, clint, syscon) taken from the bus itself, then where the kernel image and the DTB were loaded;
- a **hex view** of 16 lines: a fixed 256-byte window, 16 bytes per line, as address, bytes and ASCII. It reads `bus.ram` directly and never a device, so it has no side effects.

While held, five keys move the window: PageDown and PageUp (±256 B), Home (jump to pc), End (jump to sp) and F2 (prompt for a hex address). They re-render and cancel the event. While the machine runs, those keys are untouched and nothing is built.

Shipped change: `web/template.html` only (the script). Docs: `web/README.md`. Size: page row about +380 to +470 B, rework above +520 B. Emulator, `disasm.js`, `loop.js`, `term.js`, `unpack.js` and `tools/pack.js` do not change.

## Assumptions & Open Questions
Each item is a default that was applied, and the owner may object to any of them.

1. **Issue text.** This role has no shell, so `gh issue view 41` was not read. Scope comes from the dispatch, design.md ("Inspector mode": "a hex view at any address, and a map of guest RAM showing where the kernel, device tree and initramfs sit") and m4.md. If #41 asks for more, the orchestrator raises it before red.
2. **Always shown while held, after the CPU panel.** The held text is the terminal text, then the #40 panel, then the map, then the view: 29 panel lines. A separate toggle for the memory part would cost state and about 20 to 30 B. `show` already scrolls to the end, so the view (the part you navigate) is the part in sight.
3. **Keys: PageUp, PageDown, Home, End, F2, only while held.** `key()` maps none of them, so none ever reaches the guest, and the #39 rule that keys typed while held queue for the guest is untouched. Letters would conflict with that rule. F2 has no browser default in Chrome, Firefox or Safari. While held, each of the five is cancelled, so the browser does not scroll the `<pre>` away from the view (Home and End would). A Mac needs Fn+Up, Fn+Down, Fn+Left, Fn+Right and Fn+F2.
4. **The window base** starts at 0x80000000 (RAM start, where the image starts). It persists across F9, resume and the next pause. There is no alignment: the window starts exactly at the target, so after Home the first 4 bytes are the instruction at pc in little-endian order.
5. **Bytes outside RAM** show `??` in hex and `.` in ASCII. This follows #40's `????????`. Devices are never read: a UART read takes a byte off the receive queue (the #40 review note). Device register contents are therefore not shown.
6. **ASCII column:** a byte from 0x20 to 0x7e shows as its character, and anything else as `.`. That keeps CR, LF, ESC and NUL from guest memory out of the `<pre>`, where they would break the line layout.
7. **Map lines.** The four regions come from `m.cpu.bus.regions`, in bus order, named by position `ram uart clint syscon`. Then come the image at [0x80000000, 0x80000000 + image.length) and the DTB at [A, A + dtb.length), where A is a1 (`cpu.regs[11]`) as `machine()` set it, read once in `boot` before the first batch. machine.js already sets a1 to the DTB address: it is the RISC-V Linux boot protocol (proc-20261121-reference-dtb-layout: DTB at 0x83fff940 for the 1,536-B tree). So the DTB address costs no emulator bytes and copies no formula.
8. **pc and sp have no map lines of their own.** Their values are already in the CPU panel (line 1 and x2), and Home and End show the memory at them. Costed and declined: two value lines (about +25 B), or tagging the region that holds each (about +50 B). This differs from the dispatch's wording, so it is the first thing to revisit.
9. **Initramfs is not shown.** In the reference image it is linked into the kernel image, so it lies inside the `image` range. Finding it needs a symbol (`__initramfs_start`) or a scan of the image, and design.md leaves symbol tables out. Revisit with M5's own kernel.
10. **F2 address entry uses `prompt()`.** It is a browser built-in, offline and modal, about 35 B. The text is parsed with `parseInt(text, 16)`, so a leading `0x` is accepted. Cancel (null) or text that gives NaN leaves the base unchanged. An entry of 0 is unspecified: it may jump to 0 or leave the base unchanged. More than 8 digits is unspecified. The prompt's message text is unspecified (the cheapest form has none). The README documents F2.
11. **Where the bytes count.** All of this is template glue, so it counts in the page row, as #40's glue did (0037 OQ6). The `inspector` row stays the decoder alone until `INSPECTOR=0` exists.
12. **Top of the address space.** A window that crosses 0xffffffff to 0 is unspecified (deferred hardening). Every address is shown and read as (base + offset) mod 2^32.
13. **Not decomposed.** One slice: one file of glue, and every check below was run on every key and line without truncation.

**Issue items NOT covered (as far as the dispatch and design.md state them):**
- the initramfs location (OQ9);
- separate pc and sp entries in the map (OQ8);
- device register contents (OQ5);
- a window size other than 256 B, live refresh while running, mouse or scroll navigation, memory editing or search;
- symbol names.

**Declined alternatives (with costs):**
| Alternative | Why not |
| --- | --- |
| A fixed window with PgUp/PgDn only (about −90 B) | 64 MiB is 262,144 pages. It fails the issue's jump to pc, sp and an address. |
| No address entry, pc and sp jumps only (−35 B) | It fails design.md's "a hex view at any address". It is kept as the last cut. |
| Typing hex digits while held, or an input element | Letters while held queue for the guest (#39, decided). P2 allows no new tags. It needs more state. |
| Reading through `bus.go` or `load8`, with try/catch | Device side effects (UART RBR pops `rx`), it throws outside the regions, and it is no smaller. |
| A side-effect-free device "peek" API in the emulator | Emulator bytes, for a feature not asked for. |
| 32-bit word rows that reuse `h` (about −40 B) | Hides byte order and drops ASCII. The dispatch asks for bytes. |
| A hard-coded map literal (about the same size) | Drifts from machine.js. The bus is the one source. |
| `machine()` exposing the DTB offset (emulator +2 to 4 B) | a1 at reset already is it. |
| Window centred on or 16-aligned to the target (+4 to 15 B), or following pc on every step (+about 10 B) | Costs bytes, and following pc loses your place. |
| Sorting the map by address (+about 25 B) | Bus order is free. |

## Data Model Delta
There is no persistent data, access control or audit trail. Everything is single-threaded page JS: handlers run between batches, so nothing needs to be atomic.

| File | Change | Owner |
| --- | --- | --- |
| `web/template.html` | Two new `boot` locals (spare parameters): the window base B, set to 0x80000000, and A, a1 read once after `machine()` and before `loop` starts. The panel builder appends map M and view V after #40's panel. One new handler arm for the five keys, guarded by `m.h`. | implementer |
| `web/README.md` | The memory view and map format, the keys, the `??` and `.` rules, the base rules (OQ4), where each map line comes from (OQ7), "devices are never read", the initramfs note, F2 parsing, and `prompt` among the names used | implementer |
| `tests/template.test.mjs` | Harness (below), M1 to M8, and the revisions in REV | test-writer |
| `tests/pack-boot.test.mjs` | K9b revised | test-writer |
| `docs/notes/m4.md`, `docs/size-tricks.md`, `docs/notes/size-candidates.md` | Measured bytes, G2 results, and the declined alternatives above | orchestrator |
| Unchanged | `emulator/*` (including `disasm.js` and `machine.js`), `web/loop.js`, `web/term.js`, `web/unpack.js`, `tools/*`, `tests/pack-page.mjs` (`LABELS`), `tests/pack.test.mjs` | - |

**Held text (the contract the tests assert).** h8(v) is v mod 2^32 as exactly 8 lowercase hex digits (#40's `h`). The held text is the terminal text + P (unchanged from 0037) + M + V. Every line starts with `"\n"`. Whitespace after the last value is unspecified (tests compare `trimEnd()`).
- **M, 6 lines.** Each line is `h8(start) + " " + h8(end) + " " + name`, with end exclusive:
  - `m.cpu.bus.regions[k]`'s [base, end] for k = 0 to 3, named `ram`, `uart`, `clint`, `syscon`;
  - `image`: [0x80000000, 0x80000000 + image.length);
  - `dtb`: [A, A + dtb.length), where A is `m.cpu.regs[11]` as uint32, read once after `machine()` returns and before `loop` runs its first batch.
- **V, 16 lines.** Line k (0 to 15) is `h8(B + 16k)`, then 16 times `" " + T(a)`, then `" "` and 16 characters C(a), for a = B + 16k + j (j = 0 to 15, mod 2^32).
  - "a is in RAM" means 0x80000000 ≤ a < 0x80000000 + `bus.ram.length`. The byte is `bus.ram[a − 0x80000000]`, read directly. `bus.go`, device objects and `m.rx` are never touched by M or V.
  - T(a): the RAM byte as 2 lowercase hex digits, or `??` outside RAM.
  - C(a): the byte as a character when 0x20 ≤ byte ≤ 0x7e, else `.`; also `.` outside RAM.

**State and keys.**
- B (window base) starts at 0x80000000 and is changed only by the five keys while held.
- "Held" means `m.h` is truthy, the loop's own predicate.
- While held:

  | Key | Effect on B |
  | --- | --- |
  | `PageDown` | B + 256 |
  | `PageUp` | B − 256 |
  | `Home` | `cpu.pc` |
  | `End` | `cpu.regs[2]` (sp), as uint32 |
  | `F2` | `prompt()` once, then parseInt(text, 16) if not NaN (OQ10), else B is unchanged |

  After each of the five keys:
  - the text is the terminal text + P + M + V, and `scrollTop` is at the end;
  - the event is cancelled: `defaultPrevented` is true, by a false return or by `preventDefault()`;
  - no step, no batch, no resume and no timer happens, and `m.rx` is unchanged.
- While not held, the five keys behave exactly as today: not cancelled, nothing rendered, `prompt` not called and B unchanged.
- F8 pause and F9 render with the current B. F9 re-reads memory after its step. F8 resume renders the terminal only (0037, unchanged).
- Everything else from 0036 and 0037 holds.

**Trust boundary.**
- The only state that input sets is B: from local keys and from the prompt's text, which is only ever passed to `parseInt` and never reaches the DOM.
- Everything rendered comes from machine state, as hex or filtered ASCII, through `textContent` only. The stub throws on `innerHTML`, `outerHTML` and `insertAdjacentHTML`.
- A guest byte `<` or `&` shows as that character (M1).

**Names the template may use:** `term`, `loop`, `key`, `machine`, `disasm`, `hex`, and now `prompt` (a browser global; the stub must offer it, proc-20261122-window-has-no-onpaste: a stub is only as strict as what it offers).
- From the machine it may read: `cpu.pc`, `cpu.regs`, `cpu.c`, `cpu.p`, `cpu.bus.go` (line 1 of P only), `cpu.bus.ram` and `cpu.bus.regions`.
- There is no new page global (R5). `boot(image, dtb)` is still called with two arguments, and the panel builder with none.
- P1 scans the raw template, so no comment or name may contain `src`, `href`, `url(`, `import` or `fetch`.

**Existing patterns reused.**
- `h` for every 8-digit field.
- `??` after #40's `????????`.
- `show`'s second argument.
- `boot` spare parameters for state.
- `bus.regions` as the one region source.
- a1 as machine.js's documented DTB pointer.
- `m.h` as the hold predicate.
- Cancel by a false return (proc-20261122-on-handler-false-return-cancels; the stub's `handlerOf` already models it).

**Pin registry.** No new pin, list or source scan. `LABELS` and K3 are unchanged.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness (`template.test.mjs`).** The test-writer chooses the form.
- `fakeCpu` bus gains:
  - `ram`: a Uint8Array, 0x4000000 bytes by default, with an option for another one;
  - `regions`: by default the real four `[base, end]` pairs (0x80000000/0x84000000, 0x10000000/0x10000100, 0x11000000/0x11010000, 0x11100000/0x11101000), with an option to replace them.
- `fakeMachine`'s `onStep` and `onBatch` can reach the cpu, so a test can write RAM or a1.
- `controlPage`'s context offers `prompt`: a fake that returns queued answers and counts its calls.
- `bootedPage`'s `cpu: {}` becomes a `fakeCpu()`, so a boot-time read of a1 works. P5 to P7 assertions are unchanged.
- **S** is the default suffix, written once as a literal: M for the default fake, then V at 0x80000000 of all zeros. The default fake has image Uint8Array(3), dtb Uint8Array(4) and a1 0.
  - The map lines are `80000000 84000000 ram`, `10000000 10000100 uart`, `11000000 11010000 clint`, `11100000 11101000 syscon`, `80000000 80000003 image` and `00000000 00000004 dtb`.
  - Then 16 rows of the form `80000000 00 00 … 00 ................`, with addresses 80000000 to 800000f0.
- Fixtures must not end the last row with a 0x20 byte (trimEnd).

**REV: existing tests, new text (other assertions unchanged).**
- R1, R2, C3, C5, C5b (all 4 pcs) and C5c: each expected panel gains `+ S`.
- C1 gains S with its dtb line `fffffff5 fffffff9 dtb`. Its a1 is −11 from construction, so this line also checks the uint form. Its window is still at 0x80000000, though pc is 0x80000010.
- C2: PANEL_A and PANEL_B gain S_X, the real-machine suffix:
  - the four region lines as in S, then `80000000 80000010 image` and `83fff940 83ffff40 dtb`;
  - V row 0 is `80000000 37 05 00 10 93 05 80 07 23 00 b5 00 6f f0 df ff 7.......#...o...`;
  - the other rows are zero rows.
  - C2's a1 is 0x78 at render time, so the dtb line also proves the boot-time read.
- R5: the key sequence becomes F8 F9 PageDown PageUp Home End F2 F8 PageDown Home End F2 F9 F8, with prompt answering `80000000`. Then `rx` is `[]` after each key, and the own property names are unchanged.
- 9 tests revised.

**New (template.test.mjs).**
- **M1 Format: map and view on F8 (1 test).**
  - GIVEN a fake with:
    - pc 0x80000040;
    - `ram[j] = j` for j from 0 to 255;
    - a1 0x83fff000 at construction, set to 0x78 by the boot batch;
    - image Uint8Array(0x123) and dtb Uint8Array(0x100).
  - WHEN F8.
  - THEN the trimEnd text equals a literal:
    - P, line 1 `80000040 00000013 addi zero,zero,0`, with x11 shown as `00000078`;
    - then the four region lines, `80000000 80000123 image` and `83fff000 83fff100 dtb`;
    - then rows 80000000 to 800000f0 with bytes `00` to `ff`. The ASCII is `.` for 0x00 to 0x1f, `` !"#$%&'()*+,-./`` up to `pqrstuvwxyz{|}~.` (0x7f is `.`), and `.` for 0x80 to 0xff.
  - AND `scrollTop` is at the end, `bus.calls` are all `[pc, 4]`, and `disasm` arity is 2.
- **M2 PageDown and PageUp while held (1 test).**
  - GIVEN the default fake with `ram[0] = 0x11` and `ram[0x100] = 0xaa`, after F8 and a fire.
  - WHEN PageDown, F8 (resume), fire, F8 (pause), PageUp, PageUp.
  - THEN:
    - after PageDown, the whole text is D's P + M + V from 0x80000100, with row 0 `80000100 aa 00 …`;
    - after the pause, V again starts at 0x80000100 (the base persists);
    - after the two PageUps, V's row addresses are `7fffff00` to `7ffffff0`, and every byte is `??` and `.`;
    - each PageUp and PageDown is cancelled, `m.runs` gains nothing from those keys, `m.rx` is `[]`, and no timer is added.
- **M3 Home and End (1 test).**
  - GIVEN a fake with:
    - pc 0x80000010, word 0x00051463 there, and ram bytes 63 14 05 00 at offset 0x10;
    - regs[1] 0x80002000, regs[2] 0x80ffe000 and regs[3] 0x80003000 (Int32Array, so negative);
    - ram de ad be ef at 0xffe000, and distinct bytes at 0x2000 and 0x3000.
  - WHEN F8, Home, End.
  - THEN:
    - after Home, V row 0 is `80000010 63 14 05 00 00 …`;
    - after End, V row 0 is `80ffe000 de ad be ef 00 …`;
    - both are cancelled and run no step.
- **M4 F2 address entry (1 test).**
  - GIVEN the default fake with `ram[0x3fffff8..0x3ffffff]` = 0x41 to 0x48, and prompt answers `83fffff8`, null, `zz`, `0x10000000`.
  - WHEN F8, then F2 four times.
  - THEN:
    - (a) V row 0 is `83fffff8 41 42 43 44 45 46 47 48 ?? ?? ?? ?? ?? ?? ?? ?? ABCDEFGH........`, and rows 1 to 15 (`84000008` onwards) are all `??` and `.`;
    - (b) and (c) leave the text identical to (a);
    - (d) gives V rows 10000000 to 100000f0, all `??`;
    - prompt was called exactly 4 times, every F2 is cancelled, `bus.calls` are all `[pc, 4]`, and `m.runs` is unchanged.
- **M5 Real machine: a device is never read (1 test).**
  - GIVEN the C2 setup (real `machine`, PRINT_X, 1,536-B zero dtb), F8 and a fire.
  - WHEN `a` is typed (so `M.rx` is `[97]`), then F2 with the answer `10000000`.
  - THEN V is rows 10000000 to 100000f0, all `??`, `M.rx` is still `[97]` and `M.steps` is still 1024.
- **M6 The five keys while running do nothing (1 test).**
  - GIVEN the default fake, running after boot.
  - WHEN each of PageDown, PageUp, Home, End and F2 is pressed.
  - THEN each one:
    - has `prevented` 0 and `defaultPrevented` false;
    - leaves prompt with 0 calls, the text unchanged (`''`), `rx` `[]` and `m.runs` unchanged.
  - THEN F8 shows exactly D + S (trimEnd): the base is still 0x80000000.
- **M7 F9 shows live memory at the kept base (1 test).**
  - GIVEN the default fake whose `onStep` sets `ram[0x100] = 0x41`.
  - WHEN F8, PageDown, F9.
  - THEN:
    - after PageDown, V row 0 is `80000100 00 …` with ASCII `................`;
    - after F9, V row 0 is `80000100 41 00 …` with ASCII `A...............`, so V still starts at 0x80000100.
- **M8 The map and the view's RAM extent come from the bus (1 test).**
  - GIVEN a fake with:
    - ram Uint8Array(0x10000), with `ram[0xfff8..0xffff]` = 0x41 to 0x48;
    - regions [0x80000000, 0x80010000], [0x20000000, 0x20000100], [0x21000000, 0x21010000], [0x21100000, 0x21101000];
    - prompt answer `8000fff8`.
  - WHEN F8, F2.
  - THEN:
    - the map's first four lines are `80000000 80010000 ram`, `20000000 20000100 uart`, `21000000 21010000 clint` and `21100000 21101000 syscon`;
    - V row 0 is `8000fff8 41 42 43 44 45 46 47 48 ?? ?? ?? ?? ?? ?? ?? ?? ABCDEFGH........`.

**K9b revised (`pack-boot.test.mjs`, no new boot).**
- After `# `, F8. The text after the last `# ` is `\n` plus 29 lines:
  - lines 1 to 7 as in 0037;
  - lines 8 to 11 exactly the four region lines;
  - line 12 `80000000 h8(0x80000000 + image.length) image`;
  - line 13 `h8(0x84000000 − 192 − dtb.length) h8(0x84000000 − 192) dtb`;
  - lines 14 to 29 match `^[0-9a-f]{8}( ([0-9a-f]{2}|\?\?)){16} [\x20-\x7e]{16}$`, with addresses 0x80000000 + 16k.
- Do not trimEnd: an ASCII column can end in spaces.
- Home: line 14's address equals line 1's pc, and its first four byte tokens, reversed and joined, equal line 1's word.
- End: line 14's address equals line 2's third token (x2).
- Then 0037's F9, F8 and `echo ok` steps, unchanged.

**Planned tests:** 8 new (M1 to M8); 9 revised (REV) and K9 extended. P5 to P7 have harness changes only. P1 to P4, R3, R4, R7, C4 and K1 to K8 are unchanged and green.

**Must-redden.** Each kill is traced to the named case with the mutant applied.
| Mutant | Killed by | Survives |
| --- | --- | --- |
| view reads through `bus.go` | M5 (the UART pops `rx` to `[]`); M1 and M4 (`bus.calls` not all `[pc,4]`, and the fake's bytes become `13`) | M6 |
| initial base = pc, not 0x80000000 | M1 (pc 0x80000040); REV C1 (pc 0x80000010) | M2 (pc = base by default) |
| PageDown/PageUp step ±16, ±4096 or swapped | M2 (row addresses) | M3, M4 |
| Home and End swapped, or End uses x1 or x3 | M3 (distinct pc, x1, x2, x3) | M2 |
| sp index taken signed (`sp − 2**31` without uint) | M3 (`??` instead of `de`) | M2, K9b (it checks only End's address) |
| keys act while running (no `m.h` test) | M6 (cancelled, prompt called or text set) | M2 to M4 |
| a key not cancelled while held | M2 (PageUp, PageDown), M3 (Home, End), M4 (F2) | M6 |
| a key steps, resumes or schedules | M2 (`runs`, timers); M3 and M4 (`runs`) | M1 |
| prompt cancel or NaN sets the base | M4 b, c (text changed) | M4 a, d |
| parse decimal or `Number()` | M4 a (`83fffff8`) | M4 d (Number accepts `0x`) |
| outside-RAM byte shown as `00` | M2 (the 7fffff00 page); M4 a, d; M5 | M1, M7 |
| ASCII boundary off by one (0x1f, 0x20, 0x7e, 0x7f), or control bytes passed | M1 (all 256 values) | M2 to M8 |
| byte not zero-padded | M1; REV S (`0`, not `00`) | |
| uppercase hex | M1 (`ff`); M3 (`de`) | REV S (zeros) |
| a1 read at render, or after `loop` starts | M1 (0x78 from the boot batch); REV C2 (PRINT_X sets a1 in batch 1) | M8 |
| a1 shown signed | REV C1 (`fffffff5`) | M1, REV C2 |
| dtb end = RAM end − 192, or A + 1536 | M1 (0x83fff100) | REV C2 (consistent values) |
| image end off by one or taken from dtb | M1 (80000123) | |
| map hard-coded, not from `bus.regions` | M8 | M1, REV C2 |
| region names misordered | M1; REV C2 | |
| base reset on resume, pause or F9 | M2 (persists over resume and pause); M7 (F9) | M3, M4 |
| view cached at F8, not re-read on F9 | M7 (`41` appears) | M1 |
| a key re-render drops P or the terminal text | M2 (exact whole text) | M3 (only row 0 is checked) |
| base or helper leaked as a page global | REV R5 | M1 to M8 |
| view or map missing from the packed page, or `prompt` breaks after minification | K9b | template tests |

**Size and gates.**
- **Z3 size (implementer report; reviewer and orchestrator).**
  - Pack fixture F before and after, and report every row.
  - Estimate: page row +380 to +470 B (1,767 B to about 2,200 B).
  - Rework before review if:
    - the page row grows more than 520 B or is above 2,287 B;
    - `inspector` is not 1,317 B;
    - `emulator` changed at all.
  - Per-part targets the reviewer checks against: view ≤ 190 B, map ≤ 160 B, the key arm with prompt ≤ 140 B, state and glue ≤ 30 B.
- **G1 (orchestrator).**
  - Container `make test`: fail 0, skip count unchanged.
  - The B1 and LB step counts are unchanged.
  - No file under `emulator/`, `web/loop.js` or `tools/` is in the diff (closed cost: the hot loop and the batch code are byte-identical).
- **G2 real browser (orchestrator; required; load the built-in-browser skill first).**
  - Run `make`, then open `linux.html` from localhost. At `login:`:
    - F8: the map shows six lines with sensible image and dtb ranges, and the view is at 80000000;
    - PageDown, PageUp: the view moves and stays in sight, with no browser scroll jump;
    - Home: row 0 starts with the line-1 word's bytes reversed;
    - End: row 0 is at x2;
    - F2: type the dtb line's start, and row 0 begins `d0 0d fe ed` (the FDT magic); F2 then Esc leaves the view unchanged;
    - F8 resume: typing works, and PageUp while running does what it did before.
  - Repeat at the root prompt.
  - Narrow the window: lines wrap and nothing overlaps.
  - No console errors. Note the browser and OS.
- **AC-Doc (reviewer).** `web/README.md` covers:
  - M and V's format;
  - the five keys and "held only";
  - the `??` and `.` rules;
  - the base rules (OQ4);
  - each map line's source (OQ7, a1 at boot);
  - "devices are never read";
  - the initramfs note;
  - F2 parsing (OQ10);
  - `prompt` among the names used.

## Out of Scope
- The boot timeline (#42) and `make INSPECTOR=0`.
- The initramfs location, map lines for pc and sp, device register contents and symbol names (OQ5, OQ8, OQ9).
- Editing memory, search, live refresh while running, mouse navigation, and window sizes other than 256 B.
- Run until trap or interrupt (open on #39).
- Any change to the emulator, `loop.js`, `key()` or `pack.js`.
- Deferred hardening: a window across 0xffffffff, F2 with more than 8 digits, an entry of 0, the keys with modifiers.

## Review tier
`standard`: it adds a handler arm on the keydown path every key passes through, page state set from user input (the prompt), and a no-side-effect memory-read rule that the tests must hold.

## Size impact
- **Emulator (12,288 B): 0 B (0%).**
- **Inspector row (16,384 B): unchanged at 1,317 B** (the decoder only; the glue counts in the page row, OQ11).
- **Page row (10,240 B; 1,767 B today):**

  | Part | Estimate |
  | --- | --- |
  | view V | about +150 to +190 B |
  | map M (bus regions, names string, image and dtb) | about +120 to +160 B |
  | key arm with the held guard, five keys, prompt and cancel | about +100 to +140 B |
  | B and A state, plus appending M and V to P | about +15 to +30 B |
  | **Total** | **about +380 to +470 B** |

- **Whole inspector so far:** 1,317 + 73 (#39) + 225 (#40) + about 450, so about 2,065 B (12.6% of 16 KiB). That leaves about 14 KiB for #42 and the `INSPECTOR=0` glue.
- **Cut first, in this order:**
  1. the map's four region lines (about −70 B; the README holds the bus map; image and dtb stay);
  2. the ASCII column (about −50 B);
  3. End (about −20 B; sp is still reachable by typing it into F2);
  4. last, the F2 prompt (about −35 B; this fails design.md's "any address").

## Size tricks
Candidates for the implementer. Measure each and keep what pays; the orchestrator logs the ones taken.
- **`ram[a ^ 1 << 31]`** maps any int32 or uint32 address straight to its RAM index. Below RAM the index is negative, and at or past `ram.length` it is too large, and either way the read is `undefined`, with no range test. Then `v < 256 ? hex(v).slice(8) : '??'` gives the hex token and `v > 31 & v < 127 ? v : 46` the ASCII code, since `undefined` fails both tests.
- **One `String.fromCharCode(...codes)` per row** for the ASCII column.
- **Reuse `h`:** `h(x)` gives a newline and 8 digits (row address, map start), and `h(x, 1)` a space and 8 digits (map end).
- **The map as one array** `[...m.cpu.bus.regions, [2**31, 2**31 + i.length], [A, A + d.length]]` mapped with a split name string (`split` as a tagged template). Building M once at boot (a string) or at each render are both allowed; measure. Boot-time reads must come before `s = loop(...)`.
- **One key lookup**, an object keyed by `e.key` or a ternary chain (`e.key < 'PageUp'` is true for `PageDown`); measure both. The arm must call `P` with no arguments (exact arity).
- **Cancel by `!show(...)`:** `show` returns 1e9, so `!` gives false, which cancels the event (1 B against about 20 for `preventDefault`).
- **`parseInt(prompt(), 16) || B`** covers cancel and NaN. It also turns 0 into "unchanged" (allowed by OQ10).
