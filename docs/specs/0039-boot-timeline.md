# 0039 Inspector boot timeline (#42)

## Summary
While the machine is held (F8 pause, F9 step, the five window keys), the held text gets a fifth block after the hex view: a **boot timeline** of 5 lines. Four lines are the boot stages in order, each with the instruction count (`m.steps`) at which the console first showed that stage's marker text, or `-` if it has not yet. The fifth line is the instruction count now.

| Stage | Marker (also its label) | Reference image line that carries it |
| --- | --- | --- |
| kernel up, console up | `Linux version` | `[    0.000000] Linux version 6.1.14 ...` |
| init started | `init process` | `Run /init as init process` |
| login prompt | `login:` | `buildroot login: ` |
| shell prompt | `# ` | `~ # ` |

**The signal is console text plus the existing step counter.** Zero emulator change: `m.steps` already exists, and the markers are matched on the terminal text the page already builds. The matching runs only when the loop hands a batch's output to the page. It stops for good once the shell stage is recorded. Nothing runs per instruction. Rendering happens only while held, as in #40 and #41.

Shipped change: `web/template.html` only (the script). Docs: `web/README.md`. Size: page row about +150 to +200 B, rework above +240 B. Emulator, `disasm.js`, `loop.js`, `term.js`, `unpack.js` and `tools/pack.js` do not change.

## Assumptions & Open Questions
Each item is a default that was applied, and the owner may object to any of them.

1. **Issue text.** This role has no shell, so `gh issue view 42` was not read. Scope comes from the dispatch, design.md ("Boot timeline. Markers as boot passes each stage: first instruction, console up, `init` started, shell prompt"), m4.md and size-candidates.md. If #42 asks for more, the orchestrator raises it before red.
2. **Console-text markers, not counters or guest state.** The console already says, in plain text, every stage design.md names. A visitor can check the timeline against the lines above it. Counters would need emulator bytes and hot-path work for the same information (see the declined alternatives).
3. **Instruction count, not time.** The count is `m.steps`: exact, deterministic under a fixed clock, and free to read. It is not guest seconds, because the page fast-forwards idle time (#37). The printk timestamps in the log already show guest time. It is also not the Node runner's count: the runner spins through WFI, so its 61,472,768 to login is larger. The count is decimal and unpadded, because it is a count, and decimal costs nothing while `h` (hex) costs a call.
4. **Precision: one batch.** A stage is recorded with `m.steps` at the end of the batch that printed its marker, so it can be up to one batch late (at most 20 ms of instructions; about 20,480 steps under K9's virtual clock). The README says so.
5. **Ordered stages.** Stage k is looked for only after stages 0 to k−1 are recorded. Several stages can be recorded in one batch, and they then share one count. Why ordered: `# ` is not recorded before `login:` (it can still match an earlier line once login is recorded; the reference image has none), and the search ends for good after the last stage. Cost: if a stage never appears, the later ones stay `-`. That is honest, and the README documents it.
6. **The whole terminal text is searched, not only the new bytes.** A marker split across two batches is still found, at the batch that completes it. The terminal text is what `show` puts before its suffix (the term model's lines joined by `\n`). It never includes the held suffix, so the panel, the hex view's ASCII column and the timeline's own labels can never trigger a stage.
7. **Markers are the labels.** The marker text is printed as the stage's label, so the page ships no second name table (−25 B against `kernel init login shell`). The README has the legend.
8. **Held only, last block.** The timeline comes after the hex view, so it is the last thing in sight. The held text becomes 34 panel lines. There is no live display while running (declined below, first candidate to add).
9. **A "now" line.** It is the current `m.steps`, so a paused visitor can see how far the boot has got against the stage counts. #40 declined a step counter because it "needs a running counter", but `m.steps` already is one. This is the first thing cut if the budget is tight.
10. **No "first instruction" stage.** It is always step 0, so it carries no information (about +12 B). This differs from design.md's list, so it is the first item to revisit if the owner wants it.
11. **No "mounting rootfs" stage.** The reference kernel prints no line when it unpacks the initramfs. The nearest line, `Freeing unused kernel image`, comes about 30 ms of guest time before `Run /init`, so it adds nothing.
12. **Markers are for the reference image.** Milestone 5's own kernel (6.18) still prints `Linux version` and `Run %s as init process`. Milestone 6's own init and shell may have no `login:` and a different prompt, so the table is revisited there. That table edit is outside this slice.
13. **An F9 step that completes a marker.** The stage may be recorded at that F9 or at the next loop batch with output. This is unspecified, and tests must not assert either.
14. **Known limit: typed echo counts.** Text that is typed and echoed before a stage is reached can trigger it, for example `# ` typed at `login:`. The timeline reads the console, and the README says so. This is deferred hardening.
15. **Where the bytes count.** In the page row, as for all of #39 to #41's glue (0038 OQ11).
16. **`make INSPECTOR=0` is not in this slice. It goes in the M4 close-out.** It is a `tools/pack.js` and `make` change with its own tests, and it should strip all five views at once now that they exist. For this slice, the close-out must reduce the loop callback back to plain `show` and drop the marker list, the counts and the timeline render.
17. **Not decomposed.** This is one slice of glue in one file. Every check below was run on every stage, line and render site without truncation.

**Issue items NOT covered (as far as the dispatch and design.md state them):**
- a "first instruction" stage (OQ10) and a "mounting rootfs" stage (OQ11);
- virtual or wall-clock time per stage (OQ3);
- a live timeline or progress display while running (OQ8);
- markers for M5's and M6's own kernel and userland (OQ12);
- recording precise to the instruction, for example at an F9 (OQ4, OQ13);
- `make INSPECTOR=0` and the closed-cost benchmark as a measured number (OQ16; Z4 below is the stated per-batch cost instead);
- run until trap or interrupt (still open on #39);
- symbol names.

**Declined alternatives (with costs):**
| Alternative | Why not |
| --- | --- |
| Emulator counters or hooks (UART byte counter, a "first U-mode" flag in `cpu.js`) | Emulator bytes, and work on the hot path or on every batch, for information the console already prints |
| Guest-state detection (first `cpu.p == 0` means init started), about +15 B | A check on every batch, not only on batches with output. The console line marks the same moment, at most one batch apart. |
| Stages from pc ranges or kernel symbols (`start_kernel`, `__initramfs_start`) | design.md leaves symbol tables out |
| Scanning only each batch's new bytes | Misses a marker split across batches (T2), and is not smaller |
| Unordered (independent) search, about the same bytes | `# ` could be recorded before `login:`; (a missing stage also keeps the search going in the ordered form) |
| Guest time (CLINT mtime) per stage, about +15 to +20 B | printk already timestamps every kernel line |
| Wall-clock time (`Date.now`) per stage, about +15 B | Not deterministic or testable to the digit, and distorted by background-tab throttling |
| Live display: `document.title` set per recorded stage (about +20 B), or a status line (+30 to +40 B) | Bytes, and DOM writes while running. Cheapest add-on if the owner wants progress without pausing. |
| Separate friendly names (about +25 B) | The marker text explains itself, with the README legend |
| Low-rate panel refresh while running (size-candidates #40, "revisit with #42") | Needs a timer and breaks "nothing renders while the guest runs". Declined again. |
| Hex counts through `h` | A call per line, and less readable for a count |

## Data Model Delta
There is no persistent data, access control or audit trail. Everything is single-threaded page JS: the loop's callback and the key handlers run between batches, so nothing needs to be atomic.

| File | Change | Owner |
| --- | --- | --- |
| `web/template.html` | Three new `boot` locals (spare parameters): the marker list K, the recorded counts C (in stage order), and the next stage index (may be C's length). The loop gets a callback in place of bare `show`: it calls `show(bytes)` and then records stages. The held builder appends TL after V. | implementer |
| `web/README.md` | The timeline format, the marker table and legend, the ordered rule, the precision rule, count versus time versus the Node runner, held only, the known limits (OQ5, OQ12, OQ14), `m.steps` added to the fields read, and the loop callback in the `boot` contract | implementer |
| `tests/template.test.mjs` | Harness (below), T1 to T5, and the REV revisions | test-writer |
| `tests/pack-boot.test.mjs` | K9b revised | test-writer |
| `docs/notes/m4.md`, `docs/size-tricks.md`, `docs/notes/size-candidates.md` | Measured bytes, G2 results, and the declined alternatives above | orchestrator |
| Unchanged | `emulator/*`, `web/loop.js`, `web/term.js`, `web/unpack.js`, `tools/*`, `tests/pack-page.mjs` (`LABELS`), `tests/pack.test.mjs` | - |

**Held text (the contract the tests assert).** The held text is the terminal text + P + M + V (all unchanged from 0038) + TL.
- **TL, 5 lines.**
  - For k = 0 to 3 in the order `Linux version`, `init process`, `login:`, `# `: `"\n" + (C[k] in decimal, or "-" if not recorded) + " " + marker[k]`.
  - Then `"\n" + m.steps + " now"`, with `m.steps` in decimal, read at render time.
- Whitespace after the last value is still unspecified (tests compare `trimEnd()`). Line 4's trailing space is not at the end, so it is asserted.

**Recording rule.**
- "Terminal text" means the term model's lines joined by `"\n"`: exactly what `show` writes before its suffix. It never includes P, M, V or TL.
- Whenever the loop hands output to its callback (a batch whose `o` was non-empty, including the F8-resume batch), the callback first shows the bytes as today. Then, while a next stage k exists and the terminal text, now including those bytes, contains marker[k], it sets C[k] = `m.steps` (read then) and moves to k + 1.
- C entries are never changed or cleared after they are set. Nothing records from user input, from the held suffix, or at render time, except the OQ13 option for an F9 step.
- The recorded value comes only from `m.steps`, never from text. The labels are constants.

**Cost rule (the per-batch cost, Z4).**
- A batch with no output does no timeline work: the loop does not call its callback.
- A batch with output does at most (stages recorded in that batch + 1) substring searches of the terminal text, plus one read of it, while a stage is pending.
- Once `# ` is recorded, the callback does one index test and no search.
- Nothing runs per instruction or inside `m.run`, and the emulator and `loop.js` are byte-identical.

**State.** The stage index is in 0..4 and only increases. "Held" means `m.h` is truthy, the loop's own predicate, unchanged. TL is rendered exactly where P is (F8 pause, F9, PageDown, PageUp, Home, End and F2 while held) and never while running.

**Trust boundary.**
- No input sets timeline state, except through the guest's own echo (OQ14).
- Rendering is `textContent` only: the stub still throws on `innerHTML`, `outerHTML` and `insertAdjacentHTML`.
- No new page global (R5).
- `boot` is still called with two arguments and P with none. The loop is still called with six arguments, the third now being the callback.
- The callback is called by `loop` with one argument (bytes). Its spare parameters, if any, follow the exact-arity rule.

**Names the template may use** (unchanged from 0038): `term`, `loop`, `key`, `machine`, `disasm`, `hex`, `prompt`. From the machine it may read 0038's list plus `m.steps`. P1 still scans the raw template, so no name or comment may contain `src`, `href`, `url(`, `import` or `fetch`.

**Existing patterns reused.**
- `boot` spare parameters for state.
- `show`'s second argument for held-only text.
- The `concat` and single `join` in P (#41).
- `m.h` as the hold predicate.
- The `-`/`??` convention for "no value".
- `split` as a tagged template for the label list.

**Pin registry.** No new pin, list or source scan. `LABELS` and K3 are unchanged. No size or report row is added.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Harness (`template.test.mjs`).** The test-writer chooses the form.
- `fakeMachine` gains `steps`, starting at 0. Every `run(n)` adds n before calling `onStep` or `onBatch`, as the real machine counts. `bootedPage`'s fake needs no change.
- A helper turns a string into `out` calls (one char code each), so `onBatch(out, k)` can print text.
- `TL(counts, now)` builds the TL literal. `TL0(now)` is the all-`-` form: `\n- Linux version\n- init process\n- login:\n- # \n<now> now`.
- `viewOf` takes the 16 lines before the last 5.
- Text is printed with CRLF line ends, as the guest does.

**REV: existing tests, new text (other assertions unchanged).** Each test that compares the whole held text gains TL0(m.steps), evaluated right after the render:
- R1, R2, C1, C3, C5, C5b (all 4 pcs), C5c, M1, M2 (`at0`, `at100`, `below`), M3 (both), M4 (`edge`, `withView`), M6 and M8;
- C2: PANEL_A and PANEL_B gain TL0, with now 1024 after F8 and 1025, 1026, 1027, 1028 after the four F9s. The now line counts each real step.
- M5 and M7 change through `viewOf` only.
- R5 is unchanged and must stay green, so the new state adds no global.
- 15 tests revised.

**New (template.test.mjs).** The default fake counts 1024 steps per batch, so after batch k `m.steps` is 1024k.
- **T1 Stages recorded at the batch that prints them, shown only while held, kept over resume (1 test).**
  - GIVEN the default fake, whose `onBatch` prints:
    - k=2: `Linux version 6\r\n`;
    - k=3: `Run /init as init process\r\n`;
    - k=4: `login: `;
    - k=5: `~ # `;
    - nothing otherwise.
  - WHEN fire three times, F8, F8 (resume), fire once, F8.
  - THEN:
    - after the three fires, `textContent` equals the terminal text alone (no TL, no panel);
    - after the first F8, the trimEnd text is the terminal text + D + S + `\n2048 Linux version\n3072 init process\n4096 login:\n- # \n4096 now`;
    - after the resume, the text is the terminal text alone;
    - after the last F8, the text ends with `\n2048 Linux version\n3072 init process\n4096 login:\n5120 # \n6144 now`. The resume batch records the shell, and the earlier counts are kept.
- **T2 A marker split across batches, and two stages in one batch (1 test).**
  - GIVEN `onBatch` prints k=2 `Linux ver`, k=3 `sion 6\r\nRun /init as init process\r\n`, k=4 `z`.
  - WHEN fire three times, F8.
  - THEN TL is `\n3072 Linux version\n3072 init process\n- login:\n- # \n4096 now`.
- **T3 Stages are recorded only in order (1 test).**
  - GIVEN `onBatch` prints k=2 `login: \r\n# \r\n`, then k=3 `Linux version 6\r\n`.
  - WHEN fire twice, F8.
  - THEN TL is `\n3072 Linux version\n- init process\n- login:\n- # \n3072 now`.
- **T4 Counts are fixed when recorded, and "now" is read at each render (1 test).**
  - GIVEN `onBatch` prints k=2 `Linux version\r\n`.
  - WHEN fire, F8, F9, F9, PageDown.
  - THEN:
    - after F8, TL is `\n2048 Linux version\n- init process\n- login:\n- # \n2048 now`;
    - after each F9, the now line is 2049, then 2050, and line 1 stays `2048 Linux version`;
    - after PageDown, TL is still the 2050 form.
- **T5 The held text never feeds the scan (1 test).**
  - GIVEN the default fake with `ram[0..12]` = the bytes of `Linux version`, and `onBatch` printing `x` on every batch from k=2.
  - WHEN F8, PageDown, PageUp, Home, F9, F8 (resume: batch 2 prints `x` while the held text is still on screen), fire, F8.
  - THEN every held render's TL is TL0(m.steps), so `Linux version` is never recorded, though both the label and V row 0's ASCII (`Linux version...`) are on screen.

**K9b revised (`pack-boot.test.mjs`, no new boot).**
- After `# `, F8. The text after the prompt is `\n` plus 34 lines:
  - lines 1 to 29 as in 0038;
  - lines 30 to 33 match `^([1-9][0-9]*) (Linux version|init process|login:|# )$`, with the labels in exactly that order and the counts strictly increasing;
  - line 34 matches `^([0-9]+) now$`, with a value ≥ line 33's count.
- `checkPanel` takes 34 lines.
- After 0038's F9, line 34's value is the pre-F9 value + 1, and lines 30 to 33 are unchanged.
- Then the Home, End, F8 and `echo ok` steps, unchanged. This also proves the real kernel's text carries all four markers.

**Planned tests:** 5 new (T1 to T5), 15 revised (REV) and K9b extended. P1 to P7, R3, R4, R7, C4 and K1 to K8 are unchanged and green.

**Must-redden.** Each kill is traced to the named case with the mutant applied.
| Mutant | Killed by | Survives |
| --- | --- | --- |
| scan only the batch's new bytes | T2 (the split banner gives kernel `-`, and then init `-` by order) | T1, T3, T4 (whole markers per batch), T5 |
| one stage per output batch (`if`, not `while`) | T2 (init 4096, not 3072) | T1 (one marker per batch), T3, T4 |
| unordered search | T3 (login and `# ` at 2048) | T1, T2, T4 |
| scan the held text, or `show`'s whole output including the suffix | T5 (first F8 finds its own label `Linux version` and the view's ASCII); REV M2 to M4 (their second render) may also fail, not relied on | T1 to T4 |
| scan `p.textContent` before `show(bytes)` in the callback (one batch late) | T1 (kernel 3072, not 2048); T3 (kernel `-`); T4 (kernel `-`); T5 (the resume batch sees the held text) | T2 (by coincidence: kernel and init 4096, not 3072; also killed) — none survive |
| count read at render, not at the batch | T1 (4096, not 2048); T2 (4096, not 3072); T4 (2049 after F9) | T3 (render count equals batch count) |
| count read before the batch's run | T1 (1024 for the kernel); T2 (2048); T3 (2048) | |
| now line cached at pause, or omitted | T4 (2049, 2050); REV C2 (1025 to 1028) | T1 to T3 |
| unreached shown as 0, blank or omitted | T1 (`- # `), T3, T5, REV | K9b (all reached) |
| hex counts or hex now | T1 (`2048`, not `00000800`); T4; every REV now line | |
| TL rendered while running | T1 (after the fires); REV M2 (`'q'` after resume) | T2 to T4 |
| counts reset on resume or pause | T1 (2048 kept after the resume) | T2 to T5 |
| stage order or labels changed | T1 (exact text); K9b (label order) | |
| a marker the real kernel does not print, or minification breaks the callback | K9b | template tests |
| new state leaked as a page global | REV R5 | T1 to T5 |

**Size, cost and gates.**
- **Z3 size (implementer report; reviewer and orchestrator).**
  - Pack fixture F before and after, and report every row.
  - Estimate: page row +150 to +200 B (2,240 to about 2,420).
  - Rework before review if:
    - the page row grows more than 240 B or is above 2,480 B;
    - `inspector` is not 1,317 B;
    - `emulator` changed at all.
  - Per-part ceilings the reviewer checks: marker list ≤ 50 B, callback (show + scan + record) ≤ 80 B, TL render with the now line ≤ 65 B, state ≤ 12 B.
- **Z4 per-batch cost (reviewer, by inspection).** The diff meets the cost rule:
  - no timeline code on a batch without output;
  - at most (recorded in the batch + 1) searches while a stage is pending;
  - no search after `# `;
  - no DOM write beyond `show`'s own, and no per-instruction work.
  - Optional (orchestrator): K9's `wall … to login` diagnostic at base and head. It is informational, with no threshold.
- **G1 (orchestrator).**
  - Container `make test`: fail 0, skip count unchanged.
  - The B1 and LB step counts are unchanged.
  - No file under `emulator/`, `web/loop.js` or `tools/` is in the diff.
- **G2 real browser (orchestrator; required; load the built-in-browser skill first).**
  - Run `make`, then open `linux.html` from localhost.
  - Press F8 once early in the boot log. Some stages show `-`, and now is a large number.
  - At `login:`, F8: the first three stages have increasing counts, `- # ` is shown, and the timeline is the last block in sight.
  - Log in as root, then F8: all four counts are increasing. F9: now goes up by 1.
  - F8 resume: typing works.
  - No console errors. Note the browser and OS.
- **AC-Doc (reviewer).** `web/README.md` covers:
  - the TL format and the marker legend;
  - the ordered rule (OQ5);
  - the whole-terminal search (OQ6);
  - the one-batch precision (OQ4);
  - count versus guest time versus the Node runner (OQ3);
  - held only;
  - the F9 case (OQ13);
  - the typed-echo and M5/M6 limits;
  - `m.steps` in the fields read;
  - the loop callback in the `boot` contract.

## Out of Scope
- `make INSPECTOR=0` and its README size pair: the M4 close-out (OQ16).
- Live display while running, guest or wall time per stage, a first-instruction or rootfs stage, and symbols.
- Marker lists for M5's kernel and M6's userland (OQ12).
- Run until trap or interrupt (#39).
- Any change to the emulator, `loop.js`, `key()`, `term.js` or `pack.js`.
- Deferred hardening: typed echo triggering a stage (OQ14), a marker erased within the batch that printed it, more than 1,000 lines printed after a marker in one batch.

## Review tier
`standard`: it replaces the loop's output callback, which every batch with output passes through, and adds state that the guest's text drives.

## Size impact
- **Emulator (12,288 B): 0 B (0%).**
- **Inspector row (16,384 B): unchanged at 1,317 B** (the decoder only; the glue counts in the page row, OQ15).
- **Page row (10,240 B; 2,240 B today):**

  | Part | Estimate |
  | --- | --- |
  | marker list, `'Linux version|init process|login:|# '.split` | about +45 to +50 B |
  | callback: show, then the ordered scan and record | about +60 to +80 B |
  | TL: four stage lines and the now line, joined into P's concat | about +50 to +65 B |
  | state (counts, index) | about +5 to +12 B |
  | **Total** | **about +150 to +200 B** |

- **Whole inspector so far:** about 2,065 + 175, so about 2,240 B (13.7% of 16 KiB), which leaves about 14 KiB, part of it for the `INSPECTOR=0` glue.
- **Cut first, in this order:**
  1. the now line (about −17 B);
  2. the `-` lines, so that only reached stages are shown (about −6 B; pending stages become invisible);
  3. the `login:` stage (about −8 B; M6 may have no login anyway);
  4. last, the whole timeline (this fails design.md's boot timeline).

## Size tricks
Candidates for the implementer. Measure each and keep what pays; the orchestrator logs the ones taken.
- **Markers as labels:** one list serves both the scan and the render.
- **The counts array's length as the stage index:** `C.push(m.steps)` and `K[C.length]`, with no separate counter. Measure this against an index variable.
- **Read the terminal text from `p.textContent` after `show(b)`:** while running, `show` has no suffix, so this is exactly the terminal text. Measure it against threading the joined string out of `show` (which must not break `show`'s truthy return, used by `!show(...)`).
- **`for(show(b); K[i] && text.includes(K[i]);) C[i++] = m.steps`:** `show` goes in the for-init, and an undefined `K[4]` ends the loop for good.
- **`K.map((k, j) => '\n' + (C[j] ?? '-') + ' ' + k)` and `'\n' + m.steps + ' now'`** as two more elements of P's existing `concat`, before its single `join`.
