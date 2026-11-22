# 0034 Yielding run loop and keyboard input (#37)

## Summary
The browser gets a run loop and keyboard input. The emulator changes by about 20 B. Most of the logic sits in a new browser-safe module that Node tests drive with fake host functions.
- **`web/loop.js`** (new; no imports, DOM or Node APIs) exports:
  - `loop(m, o, show, now, later, cancel)`. It runs time-sliced batches and yields. On WFI it sleeps until the guest's timer deadline, or until input wakes it. It returns `send(text)`, which queues input bytes into the UART and wakes the loop.
  - `key(e)`, which turns a KeyboardEvent into the bytes a serial terminal sends.
- **`web/template.html`**: the inline script gains `boot(image, dtb)`, the entry point #38's unpacker will call. `boot` wires the machine, the loop, `keydown` and `paste`.
- **Emulator:**
  - WFI also sets `cpu.w`, a hint that the guest is idle.
  - The CLINT exposes `timer.r`, the ticks left until mtimecmp.
  - `machine()` moves unchanged from `node-runner.js` to a browser-safe `emulator/machine.js` and also returns `timer`.
- **Time.** Guest time stays step-driven (1 tick per step, so Node stays deterministic). The browser adds only the idle time it skips: on WFI it calls `tick(r)` and then sleeps r µs of wall time.
- **Tests.**
  - Node tests with fakes, plus one boot of the reference image through the loop on a virtual clock (LB).
  - The real browser is checked by the orchestrator (G2).
- **Size.** About +20 B in the emulator. In the page: `loop.js` about 400 to 550 B, and the template about +150 to 200 B. That is about 6 to 7% of the 10 KiB page budget.
- **Length.** About 26 KB, slightly over the 25 KB target, because of the five hosts' contracts (cpu, CLINT, machine, loop, page) and the integration test.

## Assumptions & Open Questions
Each item is a recommended default. The owner may overrule any of them.

1. **How WFI is detected [decided].**
   - Today WFI is a no-op in `rv32i.js`. The last arm of the SYSTEM handler stores 0 into x0, nothing reports the WFI, and `cpu.run`'s fast loop has no early exit.
   - Options:
     - A per-step check in `cpu.run`: rejected by #31's rule of no test per step on the hot path.
     - Throwing to unwind, like the syscon STOP: rejected, because it loses the chunk's step count, which breaks the 1024-step tick rule.
     - **Chosen:** WFI sets `cpu.w`, and the loop checks it after each 1024-step sub-batch.
   - Cost: about 5 B. The hot loop is untouched. At most 1,023 idle-spin steps are wasted per wake.
2. **Time model [recommended].** mtime is `1024·floor(steps/1024) + Σ skipped ticks`.
   - Node never skips, so it is unchanged and deterministic.
   - Browser:
     - A busy guest believes it runs at 1 MIPS, as today.
     - Idle time is real time. The loop fast-forwards mtime to mtimecmp (`tick(r)`), then sleeps r/1000 ms.
     - Skipping before sleeping is unobservable, because the guest does not run during the sleep. A wake on input therefore lands the guest exactly at its deadline, with no extra code.
   - Wall-clock mtime is rejected for three reasons:
     - it needs a second tick path in `machine`;
     - it is not deterministic;
     - with a polled UART, echo would wait for two real poll periods.
   - Cost: a busy guest's clock runs at host speed divided by 1 MIPS. That is harmless.
3. **UART receive needs no interrupt [verified in code: `uart.js` header; `docs/notes/m1.md`: `irq = 0`, polled, the timer is the only interrupt].**
   - The guest sees a byte only at its next 8250 poll, which a CLINT event drives. So:
     - (a) a key must bring guest time to the deadline, and skip-then-sleep does that;
     - (b) while `rx` is non-empty, idle never sleeps: the loop keeps fast-forwarding until the guest reads the byte;
     - (c) after each `send`, one more idle sleep is skipped. The polled driver sends the echo at the *following* poll, and this keeps that echo from waiting a full poll period.
   - [ASSUMPTION; measured later by LB: P is 4 to 7 ms] P was first estimated at 50 to 75 ms. That figure comes from `uart_poll_timeout` at 9600 baud with a 128-byte FIFO. LB reports the real figure.
   - If LB shows P ≤ 30 ms, (c) is the first thing to cut (about 15 B).
4. **Yield with `setTimeout` [recommended].**
   - The browser's 4 ms clamp on nested timers costs about 15 to 20% of throughput while the guest is busy (S = 20).
   - `MessageChannel` avoids the clamp, but a posted message cannot be cancelled. Wake-on-key would then need a generation guard: about +60 to 80 B.
   - Declined for now (goes in size-candidates). Revisit if G2's boot takes more than 30 s (the guideline in m3.md).
5. **Slice S [recommended 20 ms; allowed 10 to 25].** Echo during a busy loop is at most about 3S plus 2 polls of steps.
6. **Keys [recommended].**
   - **Events:**
     - `keydown` on window or document. Not `keypress`, which is deprecated, and not `input`, which needs an editable element.
     - `paste`, reading the clipboard's `text`.
   - **Browser keeps:**
     - Ctrl+V and Meta combinations go to the browser, so paste and the Mac shortcuts work.
     - Unmapped keys (F5, F12, Shift and the like) are not prevented.
   - **Guest gets:**
     - Ctrl+C is always 0x03: there is no copy shortcut, so copy uses the context menu.
     - Ctrl+R and Ctrl+L also go to the guest (ash uses them). Ctrl+W, T and N are reserved by the browser and cannot be captured.
     - AltGr (Ctrl+Alt) characters such as `@` and `{` type normally.
   - **What ash needs:**
     - erase is DEL 0x7F (n_tty's default VERASE is `^?`, and lineedit accepts BS too);
     - Enter is CR (ICRNL, and lineedit accepts both);
     - history and cursor keys are `ESC [ A` to `ESC [ D`;
     - TAB completes.
   - Non-ASCII input is unspecified (UTF-8 is out of scope).
7. **Move `machine()` to `emulator/machine.js` now [recommended].**
   - `node-runner.js` imports `node:fs`, `node:path` and `node:readline`, so the browser cannot load it, and G2 needs the machine in a page.
   - `node-runner.js` imports it and re-exports it, so the existing tests do not change.
   - Alternative: #38 extracts it, and G2 moves to #38.
8. **Extension point for #39 [recommended]: the hold flag `m.h`.**
   - The loop reads it once at the start of each batch. A truthy value stops the loop there.
   - While the loop is held, #39 may call `m.run(1)` to step and read state.
   - To resume: clear `m.h` and call `send('')`.
   - No other inspector cost exists.
9. **Poweroff or restart in the page:** the loop stops and the last output stays on screen. There is no reboot.
10. **Deferred from 0033.**
    - The visible cursor (0033 OQ7) stays out of scope: it needs a cursor API in `term.js` plus CSS.
    - Line editing past column 80 (0033 OQ3):
      - LB7 checks that a 90-character command runs.
      - G2 looks at how the line renders.
      - Editing back across the wrap uses `ESC[A` and `ESC[nC`, which `term.js` swallows. That is a known limit, unless the owner wants it now.
11. **The `boot(image, dtb)` contract for #38.** `image` and `dtb` are Uint8Arrays. #38 calls `boot` once, after decoding.

## Data Model Delta
No persistent data, access control, pin registry or baselined units. Every change is single-threaded JS, so no operation needs to be atomic.

| File | Change | Owner |
| --- | --- | --- |
| `emulator/rv32i.js` | WFI also sets `cpu.w` (truthy); comment | implementer |
| `emulator/clint.js` | `r` property; header (Time, mip) | implementer |
| `emulator/machine.js` (new) | `machine()` and `STOP` moved verbatim from `node-runner.js`, plus `timer` in the returned object; the layout, Time and Stops header moves too; Time adds the skipped-ticks term | implementer |
| `emulator/node-runner.js` | `import { machine } from './machine.js'` and re-export it; header points to `machine.js`; "WFI stays a no-op" becomes "sets `cpu.w`, unused here" | implementer |
| `emulator/README.md` | `machine.js` listed as browser-safe | implementer |
| `web/loop.js` (new) | `loop`, `key`; header: contracts, time model, OQ1 to OQ4 and OQ8 | implementer |
| `web/template.html` | `boot` plus the `keydown` and `paste` handlers in the one inline script | implementer |
| `web/README.md` | `loop.js`, the `boot` contract (#38), the hold flag (#39), "loop.js stays free of imports, DOM and Node APIs" | implementer |
| `tests/trap.test.mjs` | W1 | test-writer |
| `tests/clint.test.mjs` | C1 | test-writer |
| `tests/machine.test.mjs` (new) | M1, E1 | test-writer |
| `tests/loop.test.mjs` (new) | L1 to L7, K1, K2 | test-writer |
| `tests/template.test.mjs` | P5, P6 | test-writer |
| `tests/loop-boot.test.mjs` (new) | LB (needsBuild convention, as in `node-boot.test.mjs`) | test-writer |
| `tests/README.md` | the new files | test-writer |
| `docs/notes/m4.md`, `docs/size-tricks.md`, `docs/notes/size-candidates.md` | measured bytes, LB diagnostics, tricks, declined ideas | orchestrator |

**WFI flag.**
- The exact word 0x10500073, in M or U, still retires as a no-op (pc + 4, no register, CSR or privilege change) and additionally sets `cpu.w` to a truthy value.
- Nothing in `emulator/` reads or clears it. ECALL, EBREAK, MRET and every illegal word leave it unchanged.
- Node runs set it and ignore it.

**CLINT `r`.**
- After every `tick(n)` and every store, `timer.r = (mtimecmp hi·2^32 + lo, unsigned) − mtime`.
- It is NaN while either mtimecmp word is unset. Before the first tick or store it is not > 0.
- MTIP (mip bit 7) is still exactly "mtime ≥ mtimecmp", which equals r ≤ 0.

**`machine(image, dtb, out)`.** Same contract as 0031, now also returning `timer`: the CLINT device mapped at 0x11000000.

**`loop(m, o, show, now, later, cancel)` → `send`.**
- Call it with exactly these six arguments; spare parameters may hold state.
- It runs the first batch before it returns.
- Arguments:
  - `m` is the machine. The loop uses only `m.run(1024)`, `m.stopped`, `m.cpu.w`, `m.timer.r`, `m.timer.tick`, `m.rx` and `m.h`.
  - `o` is the Array onto which the machine's `out` pushes bytes.
  - `show(bytes)` is the page's `show`.
  - `now()` returns milliseconds.
  - `later(fn, ms)` calls `fn()` once, after `ms` (0 or omitted means "soon"), and returns an id.
  - `cancel(id)` cancels it. It must accept an id that has already fired or is undefined.

A batch:
1. If `m.h` is truthy, the batch does nothing else: no steps, no `show` and no `later`. `m.h` is read once per batch.
2. Clear `m.cpu.w`, then note t0 = `now()`.
3. Run sub-batches of `m.run(1024)`, at least one.
   - Stop after a sub-batch if `m.stopped` is nonzero (0x5555 or 0x7777), or `m.cpu.w` is truthy, or `now() − t0 ≥ S`.
   - S is a constant with 10 ≤ S ≤ 25.
4. If `o` is non-empty, call `show` once with an Array of all its bytes in order, and empty `o`. `show` is never called with no bytes.
5. If `m.stopped` is nonzero, schedule nothing.
6. Otherwise `later(go, delay)`:
   - If the batch ended on `m.cpu.w` and d = `m.timer.r` > 0:
     - call `m.timer.tick(d)` once;
     - the delay is 0 if `m.rx` is non-empty, else 0 if the skip is armed (and disarm it), else d/1000.
   - In every other case (no WFI, or d ≤ 0, NaN or undefined): no tick, and the delay is 0.
   - The skip is unarmed at start, `send` arms it, and it is only used up when `rx` is empty.

At most one scheduled callback is live at any time.

`send(text)`:
- Replace each CRLF and each lone LF with CR.
- Push each character's code onto `m.rx`, in order. Codes above 0xFF are unspecified.
- Arm the skip.
- `cancel` the pending id.
- Run a batch synchronously.

`send('')` is the wake and resume call.

**`key(e)`.**
- It reads `e.key`, `e.ctrlKey`, `e.altKey` and `e.metaKey`. Fixtures always pass all four modifier flags as booleans, as real events do.
- It returns a string of bytes, or a falsy value meaning "not ours".

| Input | Result |
| --- | --- |
| `metaKey`, or Ctrl with key `v`/`V` | falsy (the browser handles it) |
| a 1-character key >= `@` (letters, `[ \ ] ^ _`), `ctrlKey` and not `altKey` | that character's code & 31 (`c` and `C` give 0x03) |
| a 1-character key below `@` (digits, `- = + Space`), `ctrlKey` and not `altKey` | falsy: Ctrl+- zoom, Ctrl+0 must not reach the guest (default applied after review, owner may object) |
| any other 1-character key (AltGr included) | the key itself |
| `Enter`, `Backspace`, `Tab`, `Escape` | `\r`, `\x7f`, `\t`, `\x1b` |
| `ArrowUp`, `ArrowDown`, `ArrowRight`, `ArrowLeft` | `\x1b[A`, `\x1b[B`, `\x1b[C`, `\x1b[D` |
| any other key value from the UI Events list (Shift, F5, Home, Delete, Dead, Process, …) | falsy |

A plain-object lookup is acceptable here. None of the UI Events key values are names on `Object.prototype` (proc-20260829-prototype-chain-lookup-on-untrusted-key was considered). Synthetic keys such as `constructor` are unspecified.

**Page glue (`template.html`).** It is still one attribute-less `<script>`, and P1, P2 and P3 still hold. The script also defines a global `boot(image, dtb)`. `boot`:
- creates `o = []` and `m = machine(image, dtb, byte => o.push(byte))`;
- creates `s = loop(m, o, show, now, setTimeout, clearTimeout)`, where `now` is `Date.now` or `() => performance.now()`;
- sets the `keydown` handler on the global object or on `document`:
  - k = `key(e)`;
  - if k is truthy, `e.preventDefault()` and `s(k)`;
  - otherwise nothing, so the default is not prevented;
- sets the `paste` handler: `s(e.clipboardData.getData('text'))`. The argument may be `'text'` or `'text/plain'`, as a string or a one-element template array.

**Trust boundary.**
- Keys and paste come from the local user and become guest input. Any byte is allowed.
- The guest controls mtimecmp and therefore the sleep length. A key always wakes the loop.
- r above 2^31 ticks is unspecified. Linux's CLINT driver caps its delta at 0x7fffffff, and mtime is exact only up to 2^53 (deferred hardening).
- Guest output still reaches the DOM only through `textContent`.

**Size measure.** Same conventions as 0033:
- `.js` files: terser `--module -c -m` bytes and `gzip -9` bytes;
- the template: raw LF bytes.

`machine.js` now ships, so it is counted in the emulator budget.

## Acceptance Criteria (GIVEN/WHEN/THEN)
"Falsy" and "not > 0" are what the tests assert, so the code may pick the cheapest form.

**Emulator**
- **W1 WFI flag (`trap.test.mjs`, 1 test).**
  - (a) In p 3 and in p 0, one WFI step gives a truthy `cpu.w`, pc + 4 and no trap (mcause unchanged).
  - (b) Fresh CPUs that step ECALL (M), EBREAK (U), MRET (M) or `addi x0,x0,0`, or the illegal word 0x105000f3, leave `cpu.w` falsy.
  - The existing WFI test stays green.
- **C1 CLINT r (`clint.test.mjs`, 1 test).** On a fresh device:
  - (a) `tick(5)` → `r` is NaN.
  - (b) Store CMP_LO 1000, then CMP_HI 0 → `r === 995`.
  - (c) `tick(990)` → r 5, MTIP clear; `tick(5)` → r 0, MTIP set; `tick(3)` → r −3, MTIP set.
  - (d) Store CMP_HI 1 → `r === 2**32 + 1000 − 1003`, MTIP clear.
- **M1 machine timer (`machine.test.mjs`, 1 test).**
  - `machine` from `emulator/machine.js`, with a 4-byte image and a 1,536-byte zero DTB.
  - `m.cpu.bus.go(0x11004000, 4, 7000)` and `go(0x11004004, 4, 0)` → `m.timer.r === 7000`.
  - `m.timer.tick(9)` → the bus load at 0x1100bff8 is 9.
  - `node-runner.js`'s exported `machine` is the same function.
- **E1 machine is browser-safe (`machine.test.mjs`, 1 test).**
  - With comments removed, `machine.js` and every module it imports, transitively, contain no `node:`, `require`, `process` or `Buffer`.
  - `machine.js` contains `export`.

**Loop (`loop.test.mjs`).**
The fake machine has:
- `rx`, `stopped: 0`, `cpu: {}` and `timer: {r, tick}`, with `tick` recording its arguments;
- `run(n)`, which records n, adds the clock step to the fake clock, runs a per-test script (push to `o`, set `cpu.w`, set `stopped`, shift `rx`) and throws after 10,000 calls;
- `h` as a counting getter.

The fake `now()` returns the clock. The fake `later` records `[ms]` and returns an increasing id, and it fails the test if it is called while an earlier callback is still pending (neither run nor cancelled). The fake `cancel` marks an id cancelled. "Run pending" adds `ms > 0 ? ms : 0` to the clock and calls the callback.

- **L1 time slice (1 test).**
  - (a) Clock +1 ms per run, no WFI. When `loop()` returns:
    - `run` was called 10 to 26 times, always with exactly 1024 (and no second argument);
    - `later` was called once, with a delay that is not > 0;
    - the return value is a function.
  - (b) Clock +7 ms per run → 2 to 5 runs.
  - (c) Clock +100 ms per run → exactly 1 run per batch, over 3 batches.
- **L2 output flush (1 test).**
  - Run 1 pushes [104, 105] and run 3 pushes [33] → `show` is called once, with [104, 105, 33], and `o` is empty afterwards.
  - A batch with no output → `show` is not called.
  - A later batch pushing [1] → `show` gets [1].
- **L3 idle (1 test).** WFI is set in run 3 of the first batch.
  - (a) r 5000, rx empty → 3 runs, `tick` [5000], delay 5. Run pending → that batch is not ended by the old flag: it runs at least 10 runs and its delay is not > 0.
  - (b) Rows r = 0, −3, NaN, undefined → 3 runs, no `tick`, delay not > 0.
  - (c) r 5000 and rx [65], never consumed → `tick` [5000], delay not > 0.
  - (d) Skip after input. Every batch's run 1 sets WFI, every run empties rx, r 5000. The sequence `loop()`, `send('a')`, run pending gives delays [5, 0, 5] and ticks [5000, 5000, 5000].
  - (e) The skip survives an rx skip. As (d), but rx is emptied only from the run after `send`'s batch. `send('a')`, then run pending twice → delays [0, 0, 5].
- **L4 send (1 test).**
  - rx [1], after `loop()`: `send('ab')` → rx [1, 97, 98], and `run` was called before `send` returned.
  - The single-pending invariant held throughout, so `send` cancelled the pending callback.
  - `send('a\r\nb\nc\rd')` appends [97, 13, 98, 13, 99, 13, 100].
  - `send('')` leaves rx unchanged and runs a batch.
- **L5 hold flag (1 test).**
  - One busy batch reads `m.h` exactly once.
  - With h true, run pending → no `run`, no `show`, no `later`.
  - h false, then `send('')` → the batch runs and schedules again.
  - Reads total 1 per batch attempted.
- **L6 stop (1 test).** Rows `stopped` 0x5555 and 0x7777, set in run 2 with run 1 having pushed [7]:
  - 2 runs, `show` [7], no `later`;
  - then `send('x')` → rx ends with 120 and there is still no `later`.
- **L7 loop.js is browser-safe (1 test).**
  - With comments removed, it contains no `import`, `require`, `process`, `Buffer`, `document`, `window`, `globalThis`, `self` or `navigator`.
  - It contains `export`.
  - This is the 0033 P4 pattern.
- **K1 mapped keys (1 test).** Each row gives exactly this string:
  - `a` → `a`; `A`+shift → `A`; space → space; `~`+shift → `~`;
  - `@` and `{` with ctrl+alt → themselves;
  - Enter `\r`, Backspace `\x7f`, Tab `\t`, Escape `\x1b`;
  - the four arrows as in the table;
  - ctrl `c` → `\x03`, ctrl+shift `C` → `\x03`, ctrl `a` → `\x01`, ctrl `d` → `\x04`, ctrl `l` → `\x0c`, ctrl `z` → `\x1a`.
- **K2 unmapped keys (1 test).** Falsy for:
  - Shift, Control, Alt, Meta, CapsLock, F5, F12, Home, Delete, PageUp, Dead, Unidentified, Process;
  - ctrl `v`, ctrl+shift `V`, meta `v`, meta `c`, meta `a`.

**Page (`template.test.mjs`, node:vm as in P3).**
The context holds:
- the real `term`, `loop` and `key`;
- `Date` and `performance`;
- the P3 `document` stub;
- fake `setTimeout` and `clearTimeout`, recording calls, returning ids and never firing;
- a fake `machine(i, d, out)`, which records its arguments and returns a fake m whose `run` calls `out(104)` and `out(105)` on its first call only.

The tests call `boot(I, D)`. The handler is read from the context global or from the `document` stub, whichever is a function.

- **P5 boot and keydown (1 test).**
  - `machine` was called once, with I, D and a function.
  - `pre.textContent === 'hi'`.
  - `setTimeout` was called.
  - (a) The `a` event with a preventDefault spy → rx ends with 97, the spy was called once, and `clearTimeout` got the id `setTimeout` returned.
  - (b) Shift → the spy is not called and rx is unchanged.
  - (c) ctrl `c` → rx ends with 3, and the event was prevented.
- **P6 paste (1 test).** `getData` records its argument and returns `'ls\r\n'`. The paste handler → rx gains [108, 115, 13], and `String(arg)` is `'text'` or `'text/plain'`.

**Reference boot through the loop (`loop-boot.test.mjs`, 1 test, needsBuild, 600 s timeout).**
Setup:
- `machine(Image, ref.dtb, b => o.push(b))`;
- `now = () => slept + m.steps / 1e4`, a virtual 10 MIPS host;
- `later` stores one pending `{fn, ms}`, and fails if another is still pending;
- `cancel` clears it;
- `show` appends to a text log and feeds `term()`;
- `pump(cond, guard)` runs pending callbacks, adding ms > 0 to `slept`, until cond holds, and fails with the output tail on a guard or a stop.

Keys are sent as `send(key(event))`. Stages, each with its own failure message:
- **LB1.** The output ends with `login: `. Guard 2e9 steps.
- **LB2.** `root` then Enter → the output ends with `# `.
- **LB3 idle.** From here, pump until `slept` has grown by at least 2,000 ms → at most 2,000,000 steps ran (the reference guest costs about 1.02 M: P is 4 to 7 ms, not the 50 to 75 ms first assumed). Guard 2e6 steps. Diagnostics: idle steps per second, and the minimum, median and maximum delay (P).
- **LB4 idle echo.** `e` → `e` appears within 100 virtual ms, measured with `now()`. Then Backspace → the term's last line is `~ # `. Diagnostic: the latency.
- **LB5 busy echo.**
  - Type `while :; do :; done`, then Enter.
  - After the echoed `\r\n`, pump 200 virtual ms → `slept` does not grow and no `# ` appears.
  - Then `x` → `x` appears within 100 virtual ms. Diagnostic: the latency.
- **LB6 Ctrl-C.** ctrl `c` → the output ends with `# ` within 2,000 virtual ms.
- **LB7 long line.** `echo` plus 90 `x`, then Enter → the output after the mark contains `\r\n` + 90 `x` + `\r\n` and ends with `# `. Diagnostic: the term lines holding the input.
- **LB8 multi-line send.** `send('echo a\necho b\n')` → the output gets `a` and `b` lines and two prompts.

**Must-redden.** Each kill was traced against the named case (proc-20260902-must-redden-clause-needs-verified-mutant-attribution). "Survives" names cases the mutant passes.

| Mutant | Killed by | Survives |
| --- | --- | --- |
| WFI does not set w | W1 a; LB3 guard | |
| w set by every funct3-0 word | W1 b (ECALL, EBREAK, MRET) | |
| r not updated on tick | C1 c | C1 b (the store recomputes) |
| r taken before `t += n` | C1 b (1000), c | |
| r = mtime − cmp | C1 b | |
| r ignores the high word | C1 d | C1 b, c |
| MTIP becomes `r < 0` | C1 c (r 0) | |
| `m.timer` missing or a different device | M1 | |
| sub-batch size ≠ 1024 | L1 a | |
| no clock check | L1 a (fake throws) | |
| fixed count instead of time | L1 b | L1 a (when the count is in 10 to 26) |
| busy yield with a delay > 0 | L1 a | |
| show per sub-batch | L2 (one call) | |
| show with no bytes | L2 | |
| o not emptied | L2 (last batch) | |
| WFI does not end the batch | L3 a (3 runs) | |
| w not cleared per batch | L3 a, the run-pending part | |
| no tick on idle | L3 a, c, d | LB3, LB4 |
| delay d, not d/1000 | L3 a | |
| sleeps or ticks when d ≤ 0 or NaN | L3 b | |
| sleeps with rx pending | L3 c, e | |
| no skip after input | L3 d, e | LB4 if P < 100 ms |
| skip always, or twice | L3 d (first and third delays) | |
| skip used up while rx is pending | L3 e | L3 d |
| send does not cancel | L4, LB (single-pending invariant) | |
| send does not wake | L4 | LB |
| no CRLF/LF conversion | L4; LB8 (doubled prompts are not checked) | |
| h ignored, or read per sub-batch | L5 | |
| schedules after a stop | L6 | |
| Backspace sends 0x08 | K1 | LB4 (ash accepts BS) |
| Enter sends `\n` | K1 | LB2 |
| ctrl mapping ignores alt (AltGr breaks) | K1 `@` and `{` rows | |
| ctrl+v or meta not excluded | K2 | |
| named key passed through as text | K2 | |
| no preventDefault, or prevents unmapped keys | P5 a, b | |
| paste not wired | P6 | |
| wrong scheduler passed | P5 (`setTimeout` called) | |

**Planned tests:** W1 1, C1 1, M1 1, E1 1, L1 to L7 7, K1 and K2 2, P5 and P6 2, LB 1. 16 in all.

**Pins:**
- L5's single `m.h` read is the AC itself: the inspector's cost is one check per batch.
- L1's 1024 is the machine's tick chunk and the bound on idle cost.
- E1 and L7 are source scans, because Node cannot observe that a file is browser-safe.
- No pin lists files or functions.

**Size and gates**
- **Z1 size (implementer report; reviewer and orchestrator).**
  - Report the size-measure figures for `loop.js` and the template, the emulator delta, and the new `machine.js` total.
  - Rework before review if any of these is exceeded:
    - `loop.js` above 650 B mangled;
    - the template above 289 + 250 B raw;
    - the `rv32i.js`, `clint.js` and `machine` additions above 35 B mangled.
- **G1 (orchestrator).**
  - Container `make test`: fail 0, skip count unchanged.
  - `tests/term-capture.mjs` regenerated in the container gives the same SHA-256 `1f232b02…0b04`.
  - B1's steps to login and to the prompt equal m3.md's 61,472,768 and 65,273,856. This shows the Node path is unchanged.
- **G2 real browser (orchestrator; required, or moved to #38's done-when with a note in m4.md if no browser is available).**
  - **The demo.** Build a throwaway `build/run-demo.html` and do not commit it:
    - serve the worktree on localhost (dev only);
    - load the page with a module script that imports `machine`, `term`, `loop` and `key` and puts them on `globalThis`;
    - inject the template's inline script;
    - before `boot`, wrap `show` to log the time from the last `keydown` to output;
    - fetch `build/ref/Image` and `ref.dtb`, then call `boot`;
    - expose `m` so the console can read `m.steps`.
  - **G2a boot.** It reaches `login:`. Record the wall seconds to the prompt (the guideline is ≤ 30 s, m3.md) and the busy steps per second.
  - **G2b typing.**
    - Log in as root.
    - Typing echoes at the prompt (record the logged latency).
    - Backspace erases.
    - Up recalls the previous command.
    - Tab completes `ec`.
    - A 90-character `echo` runs and the line wraps visually. Note any garbling.
  - **G2c busy loop.**
    - `while :; do :; done`, then type: each logged latency is under 100 ms.
    - Ctrl-C returns the prompt (0x03 delivered).
  - **G2d idle.**
    - Over 10 s at the prompt, the steps run are under 10% of the busy steps per second times 10.
    - DevTools shows low CPU.
  - **G2e other input.**
    - Pasting `echo a` and `echo b` on two lines with Ctrl+V or Cmd+V runs both.
    - F5 and F12 still reach the browser.
    - The console shows no errors.
- **AC-Doc (reviewer).**
  - The headers state the contracts and the time model.
  - The `node-runner.js` and `machine.js` headers are consistent.
  - `web/README.md` documents `boot`, `m.h`, `send('')` and the "spare parameters, exact arity" rule.

## Out of Scope
- Mobile keyboards and IME. UTF-8 input. A copy shortcut. A visible cursor. Editing across the 80-column wrap (cursor-move escapes in `term.js`).
- `MessageChannel` yielding. Faster output that takes the guest's TX-pending state (IER THRI) into account. Idle sleep in the Node CLI.
- Rebooting in the page. The inspector UI (#39). The packer and the caller of `boot` (#38). Cross-browser checks from disk (#43).
- Deferred hardening:
  - WFI with MTIE clear and a past deadline spins at 100%;
  - huge mtimecmp values;
  - paste size;
  - a host error inside a batch ends the loop.

## Review tier
`standard`: it changes the WFI path, CLINT state and machine wiring, and adds a shipped module on the guest's input path.

## Size impact
- **Emulator (12,288 B budget).**
  - `rv32i.js` about +5 B: `&&` becomes `?:` with `cpu.w=1`.
  - `clint.js` about +7 B: `r` assigned inside the MTIP comparison.
  - `machine` about +8 B: `timer`.
  - In all about 0.2%, plus `machine.js` now counted as shipped (moved code, roughly 350 to 450 B; measure it).
- **Page (10,240 B budget).**
  - `loop.js` 400 to 550 B. The template +150 to 200 B.
  - About 6 to 7%. The running page total is about 1.3 KB.
- **Cut first:**
  1. the skip after input (about 15 B);
  2. the CRLF/LF to CR conversion (about 25 B; Windows pastes would then double Enter);
  3. the AltGr guard (about 5 B);
  4. the Escape row (about 8 B).

  Each cut needs its AC relaxed first.

## Size tricks
Candidates for the implementer: measure each and keep what pays. The orchestrator logs the ones taken.
- **Loop state.**
  - Spare default parameters for `go`, the skip flag and the timer id.
  - `send('')` doubles as wake and resume, with no other API.
- **Arrays and scheduling.**
  - `0 in o` and `0 in m.rx` as non-empty tests.
  - `o.splice(0)` returns the bytes and empties the array.
  - `later(go)` with the delay omitted.
  - `Date.now` passed unbound.
- **Emulator.**
  - The WFI flag rides in the handler's result slot (x0 is reset anyway).
  - `r` is computed inside the existing MTIP comparison, with no new method.
- **Keys.**
  - Ctrl as `code & 31`.
  - Arrows from `'UDRL'.indexOf(k[5])` into `ABCD`.
  - The AltGr guard as `e.ctrlKey > e.altKey`.
- **Page.** `getData` as a tagged template.
