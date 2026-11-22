# 0037 Inspector CPU state and current-instruction panels (#40)

## Summary
While the machine is held (F8 pause, F9 step, from #39), the page shows a 7-line panel under the terminal text in the same `<pre>`:
- the current instruction: pc, raw word and `disasm(word, pc)`, in the node runner's trace-line format;
- x0 to x31, the eight trap CSRs and the privilege, in the node runner's dump order, as 8-digit hex.

The panel is built only inside the F8 and F9 handler branches, so nothing runs per instruction or per batch while the machine runs. F8 resume removes it at once.

Shipped changes:
- `web/template.html`: `show` takes an optional second argument that it appends. A panel builder lives in a spare parameter of `boot`. F8 and F9 render through `show`.
- `tools/pack.js`: inlines `emulator/disasm.js` and adds an `inspector` row to the report.
- `emulator/disasm.js`: its top-level `hex` is renamed. It clashes with `memory.js`'s exported `hex` once both are in one script, and the build would fail.

Size:
- `inspector` row: the decoder, about 1,337 B (measured in #30).
- Page row (`html + code − emulator − inspector`): +220 to +270 B, ceiling +300 B and 1,850 B.
- The file grows by about 1.6 KB. The emulator row does not change.

## Assumptions & Open Questions
Each item is a default that was applied, and the owner may object to any of them.

1. **Issue text.** This role has no shell, so `gh issue view 40` was not read. Scope comes from the dispatch, design.md ("Inspector mode") and m4.md. If #40 asks for more (for example IPS, a separate toggle, `INSPECTOR=0` or labels), the orchestrator raises it before red.
2. **The panel is open exactly while held.** There is no separate open/close toggle: F8 is the toggle. A panel shown while running would be stale at once, and a live one would cost per-batch work, which breaks design.md rule 1. The m4 note "an inspector open/close toggle belongs with #40" is met by this rule. A separate toggle would cost about 20 to 30 B.
3. **Same `<pre>`, panel appended at the bottom.**
   - `show` already scrolls to the end, so the panel is in view with no CSS, no new element and no P2 change.
   - Rejected: a second `<pre>` or a fixed overlay. It costs about 40 to 60 B of CSS and markup plus a second lookup, P2's one-`<pre>` rule changes, and it covers terminal text.
4. **Unlabelled values, in the node runner's order (size).**
   - Order: pc, then x0 to x31, then mstatus mie mip mtvec mscratch mepc mcause mtval (`CSRS` in `emulator/node-runner.js`), then priv as a number (3 is M, 0 is U).
   - The legend goes in `web/README.md`.
   - Costed and declined:
     - ABI register names by exporting disasm's `R`: about +10 to 15 B, and it couples the page to a decoder internal;
     - CSR names: about +55 B;
     - an `M`/`U` letter: about +8 B.
   - This is the first thing to revisit if the owner finds the panel unreadable.
5. **The disassembler ships.**
   - `disasm.js` is 1,337 B minified (898 B gzipped, measured in #30). That is 8.2% of design.md's 16 KiB inspector budget, and design.md lists the "instruction decoder" in that budget. The decoder was built for this (0029: "a pure function for the inspector").
   - Declined:
     - hex word only (−1,337 B): fails "the raw 32-bit word and its decoded, readable form";
     - a mnemonic-only mini decoder (about 300 to 500 B): it loses operands and targets, and it is a second decoder next to a golden-tested one.
   - Cut order if the budget tightens is under Size impact.
6. **The honest budget.**
   - design.md gives the inspector its own 16 KiB, so the decoder's bytes move out of the page row into a new `inspector` report row.
   - The panel glue (about 250 B) and the #39 run controls (about 73 B) live inside the template script. They cannot be measured apart until `INSPECTOR=0` exists, so they stay counted in the page row. They move to the inspector side when that switch lands.
   - The 1,650 B threshold from 0035 Z1 is replaced by Z2 below.
7. **No `make INSPECTOR=0` in this slice.** The template's F-key branch would need a build-time variant. The `inspector` row already gives the "without" figure for the decoder. Recommended to land with or after #42, once all five views exist. This is not a remaining slice of #40.
8. **"Current instruction" is the next one to run**, the word at pc. If an interrupt is pending and enabled (mip & mie, with mstatus.MIE), the next step takes the trap instead. The README says so, and no code handles it.
9. **Fetch fault.** The node runner prints `<pc> ????????` when the word at pc cannot be read, and the page follows it (C5, about +20 B). Stepping a fault loop (mtvec 0, so pc 0) is the first thing M5's own kernel will need to see. A pc inside a device region, or in the last 3 bytes of RAM, is unspecified.
10. **Instructions per second and the step count are not shown.** IPS needs timing in the loop and means nothing while paused. A step count is about +12 B and was not asked for.
11. **The F9 re-render still scrolls to the bottom**, the #39 wart. It is kept: the panel is at the bottom, so scrolling there is now the useful behaviour.

## Data Model Delta
There is no persistent data, access control or audit trail. Everything is single-threaded page JS: a handler runs between batches, so nothing needs to be atomic.

| File | Change | Owner |
| --- | --- | --- |
| `emulator/disasm.js` | Rename the top-level `hex` (any unique name). Nothing else changes. | implementer |
| `tools/pack.js` | Inline `emulator/disasm` after the seven emulator modules and before `web/term`. Add an `inspector` report row after `emulator`: the minified size of `disasm.js` alone, the same way as `emulator`, with `top_retain=disasm`. Update the header's pipeline list. | implementer |
| `web/template.html` | `show(bytes, x)` appends x when given; the loop's one-argument call renders exactly as today. A panel builder sits in a `boot` spare parameter. F8 pause and F9 render with the panel; F8 resume re-renders without it. | implementer |
| `web/README.md`, `tools/README.md` | The panel format and legend, the "next instruction" note (OQ8), the `inspector` row, and which inlined names the template may use | implementer |
| `tests/template.test.mjs` | C1 to C5; R1, R2, R5 and R6 revised (harness below) | test-writer |
| `tests/pack-page.mjs` (`LABELS`), `tests/pack.test.mjs` (K3), `tests/pack-boot.test.mjs` (K9) | The `inspector` label; K3 budgets; K9b | test-writer |
| `docs/notes/m4.md`, `docs/size-tricks.md`, `docs/notes/size-candidates.md` | Measured bytes, G2 results, declined ideas from OQ3, OQ4, OQ5 and OQ10 | orchestrator |

**Panel text P (the contract the tests assert).** h(v) is v as uint32 in exactly 8 lowercase hex digits, zero-padded, so negative registers show in two's complement. P is `"\n"`, then L1, then V. P never creates DOM nodes and reaches the page only through `show`, that is through `textContent`.
- **L1**, from the CPU after any step this key press ran:
  - when the 4 bytes at pc are in RAM (0x80000000 ≤ pc ≤ 0x83fffffc): `h(pc) + " " + h(word) + " " + disasm(word, pc)`, where word is `cpu.bus.go(pc, 4)`. This is the runner's trace line.
  - when no bus region maps pc, so a fetch would throw (for example pc 0): `h(pc) + " ????????"`, and the handler does not throw.
  - in any other case it is unspecified.
- **V** is 41 values in this order:
  - `cpu.regs[0..31]`;
  - `cpu.c` at 0x300, 0x304, 0x344, 0x305, 0x340, 0x341, 0x342, 0x343;
  - `cpu.p`.

  Value i is written as `"\n" + h(v)` when i % 8 is 0, else as `" " + h(v)`. That gives 6 more lines: four register rows, a CSR row, and priv alone on the last line.
- Whitespace after the last value is unspecified, so tests compare `trimEnd()`.

**Page behaviour (`template.html`).**
- **While held after F8 or F9:** `pre.textContent` is the terminal text (`term` lines joined with `\n`) + P, and `scrollTop` is at the end.
- **F8 resume:** before the handler returns, `pre.textContent` is exactly the terminal text, including anything the resume batch printed, and the panel is gone.
- **Other keys and paste while held:** nothing is rendered, so the panel stays. Their state is unchanged until a step.
- **While running:** the loop's `show(bytes)` calls render the terminal text only. The panel builder, `disasm` and `cpu.bus.go` (from the page) are never called (C4).
- **Everything else from 0036 holds:** hold, resume, step, flush, queueing, no globals (R5) and P1 to P7.

**Trust boundary.**
- F8 and F9 come from the local user.
- Everything in P is derived from machine state: numbers formatted as hex, and disasm text of a guest word. It reaches the DOM only through `textContent`, and the stub throws on `innerHTML`, `outerHTML` and `insertAdjacentHTML`.
- No value in the panel is taken from the event.

**Names the template may use from the inlined script:** `term`, `loop`, `key`, `machine`, `disasm`, and `hex` from `memory.js` (optional). There is no new page global. The panel builder and any helper are `boot` spare parameters or locals (R5). `boot(image, dtb)` is still called with exactly two arguments.

**Existing patterns reused.**
- L1 is the node runner's `where()` line, including `????????`.
- The CSR set and order are the runner's `CSRS`, and priv comes last as in its `dump()`.
- Rendering goes through `show` and flushing through `o.splice`, as in #39.
- The decoder is the golden-tested `disasm(word, pc)`, called with exactly two arguments (its exact-arity rule). There is no second decoder.
- The `inspector` row is measured the way the `emulator` row is.

**Pin registry.**
- `LABELS` in `tests/pack-page.mjs` gains `inspector` after `emulator`. This pin already exists: the report's rows are `make size`'s interface, and K3 already holds design.md's budgets.
- No new list, source scan or function list is added.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness (`template.test.mjs`).** The test-writer chooses the form.
- **Context.** Every `controlPage` context also offers `disasm`, as the real function or a counting wrapper around it, and `hex` from `emulator/memory.js`, nothing more (proc-20261122-window-has-no-onpaste: a stub is only as strict as what it offers).
- **`fakeMachine` cpu.** It gains:
  - `regs`, an Int32Array(32);
  - `pc` 0x80000000 and `p` 3;
  - `c`, an Int32Array(4096) with `c[0x301] = 0x40101101`;
  - `bus.go(a, n)`, which counts calls, returns the word set for address a (0x00000013 by default) for RAM addresses, and throws a `MemoryAccessError` (from `memory.js`) for any address outside [0x80000000, 0x84000000).
- **Default panel D.** The default fake gives a fixed panel D. The test-writer writes it once as a literal: `\n80000000 00000013 addi zero,zero,0`, four rows of eight `00000000`, a CSR row of eight `00000000`, then `00000003`.
- **Fixture checks.** Every disasm text in a fixture is checked against `disasm` at load, as `PRINT_X` is.

**Revised (same tests, new text expectations; their other assertions unchanged).**
- **R1.** After the pausing F8 and after the held fire, the text is `D` (trimEnd). After the resuming F8, the text is exactly `''`.
- **R2.** After each F9, the text is `'x' + D`, trimEnd, and the second F9 gives the same text.
- **R5.** It runs with the extended fake. The own property names after the key sequence still equal those after `boot`. The panel code now runs on every F-key press, so a leaked helper global is caught.
- **R6 (this is C2 below).**

**New and extended behaviour.**
- **C1 F8 pause shows the full panel in the right order (1 test).**
  - GIVEN a fake with:
    - pc 0x80000010, and `bus.go` returning 0x00051463 there (`bne a0,zero,0x80000018`) and 0x00000013 at every other address;
    - `regs[i] = -i` for i from 1 to 31;
    - `c[0x300, 0x304, 0x344, 0x305, 0x340, 0x341, 0x342, 0x343] = 1, 2, 3, 4, 5, 6, 7, 8`, and `c[0x301] = 0x40101101`;
    - `p = 0`.
  - WHEN F8 is pressed after `boot`.
  - THEN the trimEnd of `pre.textContent` equals this literal, and `scrollTop >= scrollHeight`:
    - `\n80000010 00051463 bne a0,zero,0x80000018`;
    - `\n00000000 ffffffff fffffffe fffffffd fffffffc fffffffb fffffffa fffffff9`;
    - `\nfffffff8` … `fffffff1`, `\nfffffff0` … `ffffffe9`, `\nffffffe8` … `ffffffe1` (the test writes all values out);
    - `\n00000001 00000002 00000003 00000004 00000005 00000006 00000007 00000008`;
    - `\n00000000`.
- **C2 = R6 revised: real machine, F8 then F9 shows the state after each step (1 test).**
  - GIVEN the R6 setup (real `machine`, `PRINT_X`, a 1,536-byte zero dtb).
  - Let A be the panel for `80000008 00b50023 sb a1,0(a0)` and B the panel for `8000000c ffdff06f jal zero,0x80000008`. Both have:
    - register rows of `00000000` except x10 = `10000000` and x11 = `00000078` (row 2: `00000000 00000000 10000000 00000078 00000000 00000000 00000000 00000000`);
    - an all-zero CSR row;
    - `00000003` last.
  - THEN:
    - (a) after F8 and a fire, the text (trimEnd) is `'x'.repeat(511) + A`;
    - (b) after each of four F9 presses, R6's existing `[M.steps, terminal length, M.cpu.pc]` triples hold, where the terminal length is the text before the first `\n`, and the whole text (trimEnd) is `'x'.repeat(len) + (B, A, B, A)[k]`;
    - (c) after F8, `M.steps === 2052` and the text is exactly `'x'.repeat(1025)`.
- **C3 F8 resume removes the panel even when the resume batch prints nothing (1 test).**
  - GIVEN the default fake, whose `run(1024)` prints nothing.
  - WHEN F8, then a fire, then F8.
  - THEN after the second F8 the text is exactly `''`, the run log gained one `1024` (resumed), and a further fire leaves the text `''`.
- **C4 No panel work while running (1 test).**
  - GIVEN a fake whose `run(1024)` prints one byte per call, and counting `disasm` and `bus.go`.
  - THEN:
    - after `boot` and three fires, the text is 4 bytes with no `\n` and both counts are 0;
    - F8 (pause): `disasm` count ≥ 1;
    - F8 (resume), then three fires: both counts are unchanged from just before the resume, and the text is the terminal bytes only.
- **C5 Fetch fault shows `????????` and does not throw (1 test).**
  - GIVEN the default fake with pc 0, whose `run(1)` prints 120 on the first step.
  - THEN:
    - F8 does not throw, and the text (trimEnd) is D with its first line replaced by `\n00000000 ????????`;
    - F9 does not throw, the run log ends with `1`, and the text (trimEnd) is `'x'` + that same panel.
- **K3 revised: report and budgets (`pack.test.mjs`).**
  - The rows equal `LABELS`, with `inspector` after `emulator`.
  - `0 < r.inspector` and `r.emulator + r.inspector < r.code`.
  - `r.inspector <= 16384` (design.md's inspector row).
  - `r.html + r.code − r.emulator − r.inspector <= 10240`.
  - The emulator bound is unchanged.
- **K9b the packed page shows a real panel and resumes (extends the K9 test, no new boot; `pack-boot.test.mjs`).**
  - After `# `, call `onkeydown` with F8.
  - The text after the last `# ` is `\n` plus 7 lines:
    - line 1 matches `^([0-9a-f]{8}) ([0-9a-f]{8}) (.+)$`, and group 3 equals the test's own `disasm(parseInt(g2, 16), parseInt(g1, 16))`;
    - lines 2 to 6 are 8 tokens of `^[0-9a-f]{8}$` each;
    - line 7 is `00000000` or `00000003`.
  - F9 does not throw, and the text after `# ` still has that shape.
  - F8: the text ends with `# ` exactly.
  - Type `echo ok` and Enter, then pump until the text ends with `ok\n~ # ` (the shell's prompt shows the working directory).

**Planned tests:** C1, C3, C4 and C5 are new (4). Revised: R1, R2, R5, R6 (C2), K3 and K9 (6). P1 to P7, R3, R4 and R7 stay unchanged and green (R3 and R4 make no text assertions).

**Must-redden.** Each kill is traced to the named case with the mutant applied (as in 0036; truthiness of `m.h` as in 0036).

| Mutant | Killed by | Survives |
| --- | --- | --- |
| F8 pause does not render the panel | C1; R1; C2 a | C3 |
| F9 renders without the panel | C2 b (B missing); R2 | C1 |
| panel built before `m.run(1)` | C2 b (first F9 shows A, not B) | C1, C5 |
| resume does not re-render (stale panel) | C3; R1 (text not `''`) | C2 c (the resume batch's own `show` replaces the text) |
| `disasm(word)` without pc | C1 (target 0x18); C2 b (jal target 0xfffffffc) | C5 |
| word read at pc + 4 or pc − 4 | C1 (addi shown); C2 a | |
| values not zero-padded | C1 (`1`); C2 (`78`) | |
| signed hex (`-1`) | C1 | C2 (no negatives) |
| registers start at x1 or end at x30 | C1; C2 | |
| CSRs in number order, or `c[0x300..0x305]` as a slice (misa shows) | C1 (distinct 1 to 8, misa 0x40101101) | C2 (all zero) |
| priv missing, always 3, or always 0 | C1 (p 0, line count); C2 (`00000003`) | |
| panel replaces or precedes the terminal text | C2 (`x` run missing or after) | C1 (terminal empty) |
| no leading `\n` | C1 (exact compare); C2 | |
| panel built per batch or per `show` while running | C4 | C1 to C3 |
| no fetch-fault guard | C5 (throws) | C1 to C4 |
| step output not flushed in the new F9 form | C2 b (lengths stay 511); C5 (`x` missing) | C1 |
| a helper or panel as a page global | R5 | C1 to C5 |
| panel through `innerHTML` | C1 (stub throws) | |
| `disasm` not inlined by `pack.js` | K9b (F8 throws in the packed page) | K3 (row read from source) |
| disasm `hex` clash left in | every K test (build fails) | template tests |
| `inspector` row missing or misplaced | K3 (`LABELS`) | |

**Size and gates.**
- **Z2 size (implementer report; reviewer and orchestrator).**
  - Pack fixture F before and after, and report every row.
  - Rework before review if:
    - the page row (`html + code − emulator − inspector`) grew more than 300 B or is above 1,850 B (base 1,542 B);
    - `inspector` is above 1,400 B;
    - `emulator` changed at all;
    - `disasm.js` changed beyond the rename.
  - Estimate: page row +220 to +270 B; inspector about 1,337 B.
- **G1 (orchestrator).**
  - Container `make test`: fail 0, skip count unchanged.
  - The B1 and LB step counts are unchanged.
  - `loop.js`, `cpu.js` and `machine.js` are not in the diff. This is the closed-cost benchmark: the hot loop and the batch code are byte-identical.
- **G2 real browser (orchestrator; required; load the built-in-browser skill first).**
  - Run `make`, then open `linux.html` from localhost as in #38/#39. At `login:`:
    - F8: the panel appears at the bottom, its first line shows pc, word and a sensible instruction, and priv shows 3;
    - F9 five times: the pc line changes, and holding F9 keeps stepping with no errors;
    - F8: the panel disappears and typing works.
  - Repeat at the root prompt.
  - Narrow the window: the lines wrap and nothing overlaps.
  - No console errors. Note the browser and OS.
- **AC-Doc (reviewer).**
  - `web/README.md` has the panel format and legend (order, priv 3/0, the `????????` case), OQ8's note, `show`'s second argument, and the allowed inlined names.
  - `tools/README.md` has the `inspector` row.

## Out of Scope
- Memory view (#41) and the boot timeline (#42).
- Instructions per second and a step count (OQ10).
- Run until trap or interrupt (open on #39).
- `make INSPECTOR=0` (OQ7). A separate open/close toggle (OQ2).
- Register or CSR labels, ABI names and highlighting of changed values (OQ4).
- Preserving the scroll position on F9 (OQ11).
- Any change to `loop.js`, `key()`, the CPU or the machine.
- Deferred hardening: pc in a device region or at the end of RAM, F-keys with modifiers, and the panel during a host error.

## Review tier
`standard`: it changes the packer and the report, renames a symbol in a shipped module, and reworks the keydown/render path that every key and batch passes through.

## Size impact
- **Emulator (12,288 B): 0 B.**
- **Inspector (16,384 B, new row):** `disasm.js`, about 1,337 B (8.2%). The rename is 0 B after mangling.
- **Page row (10,240 B; 1,542 B today):**
  - `show`'s appended argument: about +4 B;
  - the panel builder (L1, 41 values, the hex form): about +180 to +215 B;
  - the fetch-fault guard: about +20 B;
  - F8 render and resume re-render: about +15 to +20 B;
  - F9's panel argument: about +4 B.
  - Total +220 to +270 B, so about 1,790 B.
- **Whole inspector so far:** about 1,337 + 73 + 250, so about 1,660 B, 10% of 16 KiB.
- **Cut first:**
  - the fetch-fault guard (−20 B; C5 dropped);
  - disasm's CSR names (−100 B, already listed in size-tricks; CSRs then print as hex);
  - as a last resort, the decoder itself (−1,337 B; L1 becomes pc and word only, which fails design.md).

## Size tricks
Candidates for the implementer. Measure each and keep what pays; the orchestrator logs the ones taken.
- **`+[x]` instead of a default parameter in `show`:** `[undefined] + ''` is `''`. The loop's one-argument call then appends nothing, and the resume path can pass `s('')`'s undefined as x. The caller must never pass 0 or false, which would print.
- **Reuse `memory.js`'s `hex(v).slice(2)`** (`0x` plus 8 digits) instead of a new padStart helper, which saves about 30 B. Otherwise use `(v >>> 0).toString(16).padStart(8, 0)`.
- **One array of 41 values** (`[...c.regs, ...[768, 772, 836, 773, 832, 833, 834, 835].map(n => c.c[n]), c.p]`) with one `map((v, i) => (i % 8 ? ' ' : '\n') + h(v)).join('')`. The i % 8 rule gives priv its own line for free.
- **F8 as `show([], (m.h ^= 1) ? P() : s(''))`:** arguments are evaluated left to right, so the resume batch runs before the clean re-render, and `o` is always empty at F8, because every batch and step flushes it. Check that the handler never returns `false` (proc-20261122-on-handler-false-return-cancels).
- **The fetch guard as a RAM range test** (`pc - 2**31 < 67108861`-style, unsigned) rather than try/catch. Either meets C5; keep the shorter one.
