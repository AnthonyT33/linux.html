# 0036 Inspector run controls: pause, resume, single step (#39)

## Summary
Two keys in the page drive the run loop through the hold flag that #37 left for this issue (0034 OQ8):
- **F8** toggles pause and resume. Pause sets `m.h`. Resume clears it and calls `send('')`.
- **F9** steps one instruction with `m.run(1)` and flushes any output to the terminal at once. Stepping while running pauses first.

The only shipped change is the inline script in `web/template.html`: `boot` keeps the machine in a spare parameter `m`, and the keydown handler gains two branches. `loop.js`, `key()` and the emulator do not change. The tests run the template in `node:vm` against a fake machine (R1 to R5) and one real `machine()` running a 4-word program (R6).

Size: about +70 B minified on the `html + code − emulator` row (1,468 B today, per m4.md: 200 + 5,402 − 4,134), with a hard ceiling of +85 B and the 1,650 B threshold from 0035 Z1 (Z1).

## Assumptions & Open Questions
Each item is a default that was applied. The owner may object to any of them.

1. **Issue text.** This role has no shell, so `gh issue view 39` was not read. Scope comes from the dispatch, design.md ("Run controls") and M4's done-when. If #39 asks for more than this, the orchestrator should raise it before red.
2. **Keys only, no button (default applied, owner may object).**
   - A `<button>` costs markup, CSS and an inline handler or a lookup: about 40 to 80 B for one, more for two. It also breaks 0035 OQ2's "no inline handlers" premise for top-level mangling, and P2's allowed-tag list would change.
   - Keys cost about 70 B for both controls. The panels in #40 and #41 can add visible controls later, if the owner wants them.
3. **F8 and F9 (default applied, owner may object).**
   - They follow Chrome DevTools: F8 is pause/resume and F9 is step.
   - `key()` already returns falsy for them, so they never reach the guest, and today they are left to the browser.
   - Neither key has a default action on a plain page in Chrome or Safari. In Firefox on Windows, F9 toggles Reader View, which is unavailable on this page. G2 checks this.
   - Rejected alternatives:
     - F7: Chrome and Firefox show a caret-browsing prompt.
     - F10: moves focus to the browser menu on Windows, so later keys miss the page.
     - F11: full screen.
     - Ctrl+digit: browser tab switching, which cannot be captured.
     - Alt+letter: macOS turns it into another character.
     - `Pause`: missing on most laptops.
   - Known limit: a Mac keyboard needs Fn+F8 and Fn+F9.
4. **preventDefault for F8 and F9 is unspecified.** It costs about 18 B and no browser default is known to matter. The implementer leaves it out unless G2 finds a visible default action.
5. **Step while running pauses (default applied).** F9 always leaves the machine held. The other choice is one extra instruction between batches while the loop keeps running, which is not a useful control. This costs about 3 B (cut first, see Size impact).
6. **Input while paused is queued, not dropped.** Keys and paste go to `send`, which pushes onto `m.rx`. The held batch does nothing (0034 L5). The guest reads the bytes when stepping or after resume. This needs no code.
7. **No on-page paused indicator and no on-page key hint (default applied, owner may object).**
   - While paused, the terminal simply stops changing.
   - A `document.title` indicator would cost about 25 to 35 B, and a hint text costs its length.
   - The keys are documented in `web/README.md` and m4.md. The visible state (pc, registers) is #40.
8. **What a step shows.** A step shows only guest output: one instruction rarely prints anything, so you cannot see the step itself until #40's CPU panel exists. M4's done-when ("pause it and step through instructions") is therefore checked at the end of the milestone, together with #40. This slice's G2 proves stepping through `m.steps` on a demo page.
9. **Run until trap or interrupt** (design.md's fourth run control) is not in this slice. It needs a stop inside a batch: `cpu.t` with the `run(n, f)` path, about 40 to 60 B. It is not in M4's done-when, so it stays a follow-up. If #39's text includes it, it becomes the next slice. It is not a reason to grow this one.
10. **Stopped machine.** After poweroff, F8 and F9 do no harm: `m.run` returns at once while `m.stopped` is set, and a resume schedules nothing (0034 L6). No AC covers this, because it adds no code.
11. **No `inspector` report row and no `make INSPECTOR=0`.** design.md counts run controls in the 16 KiB inspector budget. Until an inspector row exists they are measured inside `html + code − emulator`. Adding the row now would be scope creep in `pack.js`.

## Data Model Delta
No persistent data, access control, pin registry or baselined units. Everything is single-threaded page JS, so nothing needs to be atomic: a handler runs between batches, never inside one.

| File | Change | Owner |
| --- | --- | --- |
| `web/template.html` | `boot` keeps the machine as spare parameter `m`; the keydown handler handles F8 and F9 before the `key()` path | implementer |
| `web/README.md` | run controls: F8 and F9, "step pauses", "input queues while paused", no page indicator; resume is `m.h` falsy plus `send('')`; the handler's locals stay local | implementer |
| `tests/template.test.mjs` | R1 to R6 (the helper's fake timers record callbacks; fake `Date`) | test-writer |
| `docs/notes/m4.md`, `docs/size-tricks.md`, `docs/notes/size-candidates.md` | measured bytes, G2 results, OQ2/OQ4/OQ7/OQ9 as candidates | orchestrator |

**Unchanged contracts that this slice relies on.** The tests treat these as fixed:
- **The loop (0034).** It reads `m.h` once per batch. A truthy value makes the batch do nothing: no steps, no `show` and no `later`. `send(text)` pushes, cancels the pending callback and runs one batch synchronously, and `send('')` is the resume call. `cancel` accepts an id that has already fired.
- **The machine (0031, 0034).** `m.run(1)` runs exactly one step. It counts `m.steps` and ticks the CLINT at multiples of 1024, so guest time stays consistent. `m.run` does nothing while `m.stopped` is set. `machine()` never defines `h`, so it starts undefined.
- **The UART (`uart.js`).** A THR store calls `out` synchronously, so a step that stores to the UART has pushed its byte onto `o` before `m.run(1)` returns.

**Page behaviour (`template.html`).** It is still one attribute-less `<script>`, P1 to P7 stay green, and no new page global is created (R5). `keydown`, with e.key exactly:
- **`F8`.**
  - If `m.h` is truthy: make it falsy, then `send('')` (resume, a batch runs now).
  - Otherwise make `m.h` truthy (pause). The loop's pending callback then fires as a no-op and schedules nothing.
- **`F9`.**
  - Make `m.h` truthy.
  - Call `m.run(1)` exactly once.
  - Then pass every byte in `o` to `show` and empty `o`, all before the handler returns. `show` may be called with no bytes, which is harmless because `term` returns the same lines.
  - Never call `send`, `later` or `cancel`.
- **Any other key.** Unchanged: `k = key(e)`; if k is truthy, `preventDefault()` and `send(k)`.
- **Modifiers.** F8 and F9 with modifiers are unspecified. Whether F8 and F9 are prevented is unspecified (OQ4).

`m.h` takes only truthy and falsy values (`^= 1`, `!m.h`, `1`/`0` and `true`/`false` all qualify). The loop tests `!m.h` (proc-20260919-must-redden-clause-needs-target-language-truthiness-check: `undefined ^ 1` is 1 and `false ^ 1` is 1, so a toggle from the undefined start works).

**Trust boundary.**
- F8 and F9 come from the local user. They change only host state (`m.h`) and run guest code the user already runs. No guest-controlled value decides whether the machine is paused.
- Guest output still reaches the DOM only through `show` and `textContent`.

**Existing patterns reused, not reinvented.**
- Hold and resume follow 0034 OQ8 exactly (`m.h`, then `send('')`).
- The flush follows the loop's own `show(o.splice(0))` shape.
- The step is `m.run(1)`, not `m.cpu.step()`, so steps and guest time are counted (R2 and R6 kill `cpu.step()`).
- The handler keeps its locals as default parameters, the P7 rule from 0035 OQ2.

## Acceptance Criteria (GIVEN/WHEN/THEN)
"Truthy" and "falsy" are what the tests assert.

**Harness (`template.test.mjs`).** The existing `bootedPage()` changes as follows (test-writer's choice of form):
- The context `Date` is `{ now }`, a fake clock that advances 100 ms per call, so every batch is exactly one `run(1024)`.
- Fake `setTimeout` records `[fn, ms]` and returns an increasing id. "Fire pending" calls the most recent uncancelled callback that has not run yet. Fake `clearTimeout` marks an id cancelled.
- The fake m has no own `h` at the start, as the real machine. Its `run(n)` appends n to a run log and, for n === 1, runs a per-test script (for example, `out(120)` on the first step only).
- Events are `keyEvent(...)` with all four modifier flags false.
- The `window has keydown only` handler rule stays strict (proc-20261122-window-has-no-onpaste).
- After `boot`, the run log is `[1024]` and exactly one callback is pending.

- **R1 pause and resume (1 test).**
  - (a) F8: `m.h` is truthy, the run log is still `[1024]`, rx is unchanged, and `pre.textContent` is unchanged.
  - (b) Fire pending: no `run`, no new `setTimeout`, and the text is unchanged.
  - (c) F8: `m.h` is falsy, and before the handler returns the run log gained exactly one `1024` and `setTimeout` was called once more.
  - (d) Fire pending: the run log gains another `1024`, so the loop is running again.
- **R2 step while paused (1 test).** Pause with F8, then fire pending.
  - (a) F9 (the script pushes 120): before the handler returns, the run log gained exactly one entry, `1`; `pre.textContent` ends with `x`; `m.h` is truthy; no `setTimeout` was called.
  - (b) F9 again (no output): one more `1`, the text is unchanged, `m.h` is truthy, and no `setTimeout`.
  - (c) After (a) and (b) no callback is pending.
  - (d) F8: the run log gains `1024` (resume after stepping).
- **R3 step while running pauses (1 test).** A fresh boot, with one callback pending.
  - F9: `m.h` is truthy, and the run log gained exactly `1`.
  - Fire pending: no `run`.
- **R4 input while paused queues (1 test).** Pause with F8, then fire pending.
  - (a) Key `a`: rx ends with 97, the event was prevented once, and the run log is unchanged.
  - (b) Paste `'b\n'`: rx gains [98, 13], and the run log is unchanged.
  - (c) F8: the run log gains `1024` while rx still holds the queued bytes (the fake run does not shift rx).
- **R5 the control keys stay out of the guest and leave no globals (1 test).**
  - Record the context's own property names after `boot`.
  - Then send F8, F9, F8, F9, F9, F8 and `a`. Across the six F-key events rx is unchanged, and after `a` it ends with 97.
  - The own property names of the context are then exactly the set recorded after `boot`. This compares two observed sets, not a hand-written list.
- **R6 real machine: one step is one instruction, and its output is flushed (1 test).**
  - Setup:
    - Same harness, but `machine` is a wrapper around the real `machine` from `emulator/machine.js` that keeps the returned M.
    - The dtb is 1,536 zero bytes (as 0034 M1).
    - The image is 4 words. Check them with `emulator/disasm.js`:
      - `lui a0,0x10000` (0x10000537);
      - `addi a1,x0,120` (0x07800593);
      - `sb a1,0(a0)` (0x00b50023);
      - `jal x0,-4` (0xffdff06f).
    - The real `term`, `loop` and `key`.
  - (a) After `boot`, `M.steps === 1024` and `pre.textContent` is 511 `x` characters (2 setup steps, then 511 sb/jal pairs).
  - (b) F8, then fire pending: `M.steps` is still 1024.
  - (c) F9 four times. After each press, `[M.steps, pre.textContent.length, M.cpu.pc]` is, in order:
    - `[1025, 512, 0x8000000c]`;
    - `[1026, 512, 0x80000008]`;
    - `[1027, 513, 0x8000000c]`;
    - `[1028, 513, 0x80000008]`.
  - (d) F8: before the handler returns, `M.steps === 2052` and the text length is 1025.

**Must-redden.** Each kill was traced against the named case with the mutant applied mentally (proc-20260902-must-redden-clause-needs-verified-mutant-attribution). "Survives" names cases that the mutant passes.

| Mutant | Killed by | Survives |
| --- | --- | --- |
| F8 ignored (no hold) | R1 a (`m.h` falsy); R1 b (pending runs 1024) | R5 |
| F8 always pauses, never resumes | R1 c (no run, no `setTimeout`) | R1 a, b |
| F8 always resumes (`m.h = 0; send('')`) | R1 a (`m.h` falsy, run log gains 1024) | |
| resume clears `m.h` but does not call `send('')` | R1 c (no synchronous run, no new `setTimeout`) | R1 a, b |
| resume calls `send('')` before clearing `m.h` | R1 c (the batch sees the hold: no run) | |
| resume with `later` instead of `send` (not immediate) | R1 c (run log unchanged before return) | R1 d |
| keys swapped (F9 toggles, F8 steps) | R1 a (run log gains 1), R2 a | |
| step runs `m.run(1024)` or `m.run(n≠1)` | R2 a (entry is not 1); R6 c (steps) | |
| step calls `m.cpu.step()` instead of `m.run(1)` | R2 a (the fake cpu has no `step`, so it throws); R6 c (`M.steps` does not grow) | |
| step does not flush (output waits for resume) | R2 a (no `x` before return); R6 c (lengths stay 511) | R2 b |
| step flushes before running | R2 a (`x` not shown); R6 c (lengths 511, 512, 512, 513) | R2 b |
| step resumes (calls `send('')`) | R2 a (`m.h` falsy, `setTimeout` called, extra 1024); R6 c (`M.steps` jumps by a batch) | |
| step clears `m.h` | R2 a (`m.h` falsy) | |
| step does not pause when running | R3 (`m.h` falsy; pending fires `run(1024)`) | R2 (already paused) |
| step runs twice per press | R2 a (two entries); R6 c | |
| typing while paused resumes the loop | R4 a (run log gains 1024) | |
| paste bypasses the hold | R4 b | R4 a |
| F8 or F9 text sent to the guest (for example `send(e.key)`) | R5 (rx changes); R1 a (rx changes) | R2, R3, R6 (no rx check after F-keys) |
| a handler local leaks as a page global (for example an undeclared `c = e.key`) | R5 (own property names differ) | R1 to R4, R6 |
| `m` not kept (handler reads an undefined `m`) | R1 a (throws) | |
| F-key branch placed after `k && send(k)` | none: equivalent, as `key()` is falsy for F8/F9 | all |

**Planned tests:** R1 to R6, 6 tests in `template.test.mjs`. P1 to P7 stay unchanged and green.

**Pins.**
- R6 a's 511 and 1024 come from the fixture program and the loop's fixed 1024-step sub-batch (0034 L1), which the fake clock forces to one per batch.
- R5 compares two observed property sets, not a list.
- No source scan, file list or function list is added. The size bound is the Z1 gate, not a test, because K3 already asserts design.md's budget.

**Size and gates.**
- **Z1 size (implementer report; reviewer and orchestrator).**
  - Pack fixture F (0035) before and after, and report the `html`, `code` and `emulator` rows and the `html + code − emulator` delta.
  - Rework before review if the delta is above 85 B, if `html + code − emulator` is above 1,650 B, or if `emulator` changes at all.
  - Estimate: +66 to +75 B.
- **G1 (orchestrator).**
  - Container `make test`: fail 0, skip count unchanged.
  - K9 (the packed page boots to `# `) is still green.
  - B1 and LB step counts are unchanged.
- **G2 real browser (orchestrator; required; the built-in-browser skill first).**
  - **G2a built file.** `make`, then open `linux.html` (from disk, or served alone on localhost as in #38). At the `login:` prompt:
    - F8, then type `root` and Enter: nothing echoes;
    - F8 again: the echo and the login complete within about 1 s;
    - F8 and F9 cause no visible browser action (no menu, Reader View or prompt) and no console errors.
    - Note the browser and OS. A Mac needs Fn.
  - **G2b stepping (demo page as in 0034 G2, not committed; it wraps `machine` to expose `m`).**
    - After F8, five F9 presses raise `m.steps` by exactly 5, and `m.cpu.pc` changes.
    - Holding F9 (autorepeat) keeps stepping with no errors.
    - F8 resumes the boot or the shell.
  - **G2c busy loop.** Run `while :; do :; done`, then F8: CPU use drops to idle in DevTools. Then F8, then Ctrl-C: the prompt returns.
- **AC-Doc (reviewer).** `web/README.md` documents:
  - F8 and F9;
  - "step pauses";
  - that input queues while paused;
  - that `m` is a `boot` local;
  - the absence of an on-page indicator (OQ7).

## Out of Scope
- CPU state, current instruction and memory panels (#40, #41). The boot timeline. Instructions per second.
- Run until trap or interrupt (OQ9). Buttons or any visible control (OQ2). A paused indicator or a key hint (OQ7).
- `make INSPECTOR=0` and an `inspector` report row (OQ11). Any change to `loop.js`, `key()` or the emulator.
- Touch and mobile controls. Remapping keys.
- Deferred hardening: F8/F9 with modifiers, and stepping during a host error.

## Review tier
`standard`: a single-file change, but it alters the run/pause semantics on the guest's input path and the keydown handler that every key passes through.

## Size impact
- **Emulator (12,288 B budget):** 0 B.
- **Page row (`html + code − emulator`, today 1,468 B).** These count toward design.md's inspector budget (16 KiB, see OQ11):
  - `m` kept as a `boot` spare parameter, about +4 B;
  - the `e.key` local, about +8 B;
  - F8 toggle and resume, about +23 B;
  - F9 hold, step and flush, about +32 to 38 B.
  - Total about +66 to +75 B, so about 1,540 B after this slice. That is 0.45% of the inspector budget, and 15% of the 10 KiB page row if counted there.
- **Cut first:** "step pauses when running" (about −3 B; R3 relaxed first). Nothing else can go without failing M4's done-when.

## Size tricks
Candidates for the implementer: measure each and keep what pays. The orchestrator logs the ones taken.
- `m.h ^= 1` as the toggle, with `|| s('')` on the falsy result: one expression does pause and resume.
- `m.run(m.h = 1)`: the assignment's value is the step count (−3 B against `m.h = 1, m.run(1)`).
- `show(o.splice(m.run(...)))`: `m.run` returns undefined, and `splice` with one undefined argument deletes from 0 to the end. That relies on `machine.run` returning nothing on every path; check before using it.
- The F-key test as one ternary chain ahead of the existing `k && s(k, e.preventDefault())`. Compare `c == 'F8'` against a shared `c[1]`/`c[0]` test, and keep what is shorter after terser.
- No `preventDefault` for F8/F9 (OQ4).
