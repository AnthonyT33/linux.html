# 0064 Unpack progress: the CM decode runs in slices and the page shows a dot per slice (#95)

## Summary
Today the page shows a static `Unpacking...` for the whole CM decode. That takes about 8 s on a desktop and longer on phones, all in one task, so nothing repaints and Firefox may offer to stop the script (spec 0058 OQ8). This slice cuts the decode into slices of at most 65,536 bytes. After each slice that is not the last, it appends one `.` to the `<pre>` and yields to the event loop. Then `boot` runs from the last slice's callback, as today.

The mechanism is a generator. `model` yields at slice boundaries, `uncm` delegates to it, and the encoder drains it. The arithmetic does not change, so the stream and the decoded bytes are byte-identical to today's (K(f)). The expected cost is about +75 to +90 B in `linux.html`. That is above the 60 B default budget (OQ2), so the slice starts with a throwaway measurement spike (C0), and the owner decides before red. If the cost goes over budget and the owner does not raise it, the slice is declined and recorded in `docs/notes/size-candidates.md`.

The browser matrix and the 2^22-table experiment are out of scope (Remaining Slices).

## Assumptions & Open Questions
Defaults apply to every question. The orchestrator may overturn any of them before red.
1. **OQ1: the issue text [not read].** This role has no shell, so `gh issue view 95` was not run. Scope comes from the dispatch: visible progress, yields between slices, decoded bytes unchanged, a byte budget with decline-and-record above it, and the keep rule. If #95 asks for more, the orchestrator raises it before red.
2. **OQ2: byte budget [owner decision; default 60 B].** K(a) is at most 60 B, the dispatch's figure. The estimate in Size impact (+75 to +90 B) is above it. **Recommendation: run C0 before the test-writer.** C0 is about 15 minutes of implementer time on a scratch branch, and it avoids a full red/green loop for a change the budget would reject. If C0 measures more than 60 B, the orchestrator asks the owner to pick one:
   - (i) raise the budget to C0's figure (at most 90 B);
   - (ii) decline: record C0's figures in `size-candidates.md` (a new "Declined: unpack progress (#95, spec 0064)" section) and change no code or test.
   
   (ii) is the default when there is no answer, per the issue's AC.
3. **OQ3: generator over the alternatives [decision].**

   | Design | Est. B | Verdict |
   | --- | ---: | --- |
   | `model` and `uncm` as generators; the unpacker drives `next()` from a timer chain | +75 to +90 | **taken**: smallest; the model's arithmetic is unchanged; the encoder only drains |
   | async `model` with `await` on a timer promise | about the same or more | rejected: `model` would call timers, and `compress` and `pack.js` would become async |
   | A resumable model with every loop local moved into closure state, decoding k bytes per call | more (many locals) | rejected |
   | A Web Worker from a Blob URL | +80 or more | rejected: `netcheck` flags `Worker` (rule `api`) |
   | A CSS animation on the compositor, no yield | about 55 + removal | rejected: no yield, so the slow-script risk stays and the dispatch's yield requirement is unmet |
4. **OQ4: slice size 2^16 bytes [ASSUMPTION].** Our payload is n = 1,005,912 B, so 15 yields and 15 dots: about 0.5 s per slice on a desktop and about 1.5 to 2.5 s on a phone. 2^15 costs the same bytes (30 dots, smoother on phones, +15 timer gaps). The owner may switch after H2; G1's bounds and U2e's callback limit would then halve.
5. **OQ5: dots, not a percentage [decision].** `.` appended to the static text costs about 13 B. A percentage (`NN%`, which replaces the text) costs about +27 B more and does not fit any budget here.
6. **OQ6: inter-slice delay 20 ms [ASSUMPTION].** The HTML standard does not require a browser to render before running a timer that is already due. A 0 ms timer can therefore win against an overdue frame, and the dot would never paint. With 20 ms the event loop is idle across at least one 60 Hz vsync. The cost is about 15 × 20 ms = 0.3 s, about 4% on a desktop and about 1% on a phone, and +3 B over the undefined-delay form. That form is the first cut (Size impact), and only if H1 and H2 show the dots still advance.
7. **OQ7: generator speed [UNVERIFIED; gated].** The hot bit loop sits inline in `model`. Engines do not all optimize long-running generator frames as well as plain functions (V8 OSR in generators, Warp, JSC: not checked). The gate is a Node decode of our kernel's payload within +10% of M0 (C0, C1), plus browser times in H1 and H2 within +10% of the M0 build. Fallback: move the per-byte body into an inner plain arrow that the generator calls per byte (about +10 B). The implementer may take it up front if C0 shows a slowdown.
8. **OQ8: Firefox slow-script warning (spec 0058 OQ8).** The slicing resolves it: each task is one slice. H1 and H2 confirm that no dialog appears.
9. **A1: hidden tab [known limit].** Browsers throttle timers in hidden tabs to about 1 per second, so a decode left hidden throughout takes up to about +15 s. H3 records this. Chrome's intensive throttling needs chains of more than 100 timers, and this one has 16.
10. **A2: no new browser floor.** Generators are ES2015. `Element.append` is in Chrome 54, Firefox 49 and Safari 10. The page already ships `??=` (ES2021).
11. **A3: a corrupt payload.** As today, the decode throws, now from inside a slice callback. The dots stop, there is a console error and there is no boot. The slice count depends on n only, never on the stream's bytes.
12. **OQ9: path [hook].** `scripts/restrict-architect-writes.sh` allows only `$CLAUDE_PROJECT_DIR/docs/specs/`, which is the main checkout, so it blocked the m5 worktree path (as in 0063 OQ9). This file is therefore in the main checkout's `docs/specs/`, and the orchestrator moves it into the worktree (branch m9; the latest spec there is 0063).

## Data Model Delta
There is no persistent data, access control, audit trail or migration. The pin registry is unaffected: S1 (`web/cm.js` at most 3,100 B) and S2 (`web/unpack.js` at most 340 B) keep their thresholds.

### D1. Interfaces
| Item | Today | After |
| --- | --- | --- |
| `model(n, io)` (web/cm.js) | runs to completion and returns x | a **generator function**. Iterating it runs the same model; each `next()` that is not the last decodes one slice and returns `{done: false}` (value unspecified). The last returns `{done: true, value: x}`, byte-identical to today's x. |
| Slice rule | none | Every slice except the last codes 49,152 to 65,536 bytes; the last codes 0 to 65,536. Default: suspend when the byte index `p` (x offset, from 16) is a multiple of 65,536. n ≤ 49,151 is one slice. |
| `uncm(d, n, f)` | returns the n bytes | a **generator** that delegates to `model`'s slices (same suspension points). Its done value is the n bytes, as today (inverse filter, `subarray`). Corrupt input throws from some `next()` or returns exactly n bytes (T1's rule). |
| `encode` / `compress` (tools/cm-encode.js) | call `model` | **drain** `model` (encoder side, not shipped). The stream is byte-identical to today's for every input. |
| Unpacker (web/unpack.js) | one 99 ms timer: decode, then `boot` | the 99 ms timer runs slice 1. After each slice that is not the last, it appends exactly one `.` to the `<pre>` (the template's global `p`, through `textContent` or `append`) and schedules the next slice with `setTimeout` and a delay of 17 to 50 ms (default 20). The last slice's callback calls `boot(image, dtb)` once, as today, and appends nothing. At most one callback is pending at any time. |

### D2. Rules
- **Integrity.** The model's arithmetic and table set-up are unchanged, and slicing only suspends and resumes. All state stays per call (0058's "every table is made fresh in each call"). Two generators alive at once share nothing (G3).
- **Atomicity.** `boot` runs once, with the complete bytes, from one callback. A decode that throws never calls `boot`, as today.
- **Trust boundary.** There is no new input. The payload is a build artifact, and the slice count is a function of n alone.
- **Globals.** The template's `p`, `t` and `show` stay unchanged (U2's existing checks). The driver's state is the implementer's choice: the timer callback's closure, or new globals. Any new global name is added to `tools/pack.js` "Reserved names" and must not be one of the template's globals.
- **Reuse.** The 99 ms first timer and the default-parameter PAYLOAD form stay (unpack.js comments). The progress write uses the `<pre>` the way `show` does: text only, never `innerHTML`.
- **No emulator change.** `emulator/*`, `web/loop.js` and `web/template.html` are unchanged. The static message stays `Unpacking...` (U1).

### D3. Files
| File | Change | Owner |
| --- | --- | --- |
| `web/cm.js` | `model` and `uncm` become generators; the header comment ("calls it once, from a timer"), the determinism paragraph (slicing does not change the arithmetic) and the slice rule's why are updated | implementer |
| `web/unpack.js` | the timer chain, the dot and the delay; the "Why this shape" bullets for the timer are rewritten (one timer becomes a chain; why 20 ms; why a dot) | implementer |
| `tools/cm-encode.js` | `encode` drains `model`; comment says why | implementer |
| `tools/pack.js` | "Reserved names" if new globals; "Why CM" mentions the sliced decode | implementer |
| `tools/README.md`, `web/README.md` (lines 3 to 10, the decode paragraph), `README.md` lines 64 and 145 (dots while unpacking) | current-state text | implementer |
| `tests/cm.test.mjs`, `tests/pack.test.mjs`, `tests/pack-page.mjs`, `tests/text-payload.test.mjs`, `tests/README.md` | ACs below | test-writer only |
| `docs/SIZE.md` (one change-log row, a cost), `docs/notes/size-candidates.md` (a decline record if declined), the current milestone notes (C1 record, H1 to H3), spec 0058 OQ8 (resolved by this slice) | orchestrator, from the implementer's figures and the owner's hand checks | orchestrator |

Before editing, grep every current-state doc for `one timer`, `calls it once`, `from a timer` and `Unpacking` (shared memory `proc-20260903-figure-correction-must-grep-every-occurrence-not-just-remeasure`). `docs/notes/m7.md` is history and stays as it is.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Conventions.** "Drain" means calling `next()` until `done` and taking `value`. The test-writer may put one shared helper in `pack-page.mjs` or `cm.test.mjs`. A "slice" is the work between two `next()` calls. At the model level its byte count is (io calls in it) / 8. In page tests a delay is converted as WebIDL `long` converts it (ToNumber, NaN to 0, truncate). The `openPage` stub gains `pre.append(...strings)`, which appends the strings to `textContent`, and `fire` passes the pending call's extra `setTimeout` arguments to the callback, as a browser does. Neither forces page code.

**Keep rule K.** Keep the change only if all of these hold:
- (a) the cost is at most 84 B in `linux.html` (OWNER DECISION, 2026-12-01: budget raised from 60 B to 84 B after spike C0 measured +84 B for variant G: global `g`/`s` driver, 20 ms gap, 2^16 or 2^15 slices; payload identical; no decode slowdown; C0 results: A +89, A with 0 ms +88, G +84). Build variant G. Write generators as `function *model` (pack.js strips `export` only before `function ` with a space);
- (b) `KERNEL_BOOT=1` kernel-boot passes 5 of 5;
- (c) the first prompt is within 5,963,776 ± 131,072 steps (expected exactly 5,963,776, since the guest sees the same bytes);
- (d) two consecutive full builds give a byte-identical `linux.html`;
- (e) `make test` passes with fail 0;
- (f) the payload X (`payloadOf`) is byte-identical to M0's (same sha256), so the stream, and therefore the decoded bytes, are unchanged;
- (g) the Node decode of our payload takes at most 1.10 times M0's (median of 3).

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| M0 | **Baseline.** GIVEN the slice's base. WHEN `make` and `make size` run. THEN record: `linux.html` bytes (expected 303,256), the page-and-unpacker row (5,352), the first-prompt steps, the sha256 of X, and the median of 3 Node decodes of X (today's synchronous `uncm`). | 0 |
| C0 | **Spike, before red (OQ2).** GIVEN M0. WHEN the implementer builds the minimal form on a scratch branch. THEN report the cost in B and the decode median against M0's. If the cost is above 60 B or the decode is above 1.10 times M0's, the orchestrator stops for the owner (OQ2, OQ7). The scratch code is thrown away and green starts from the tests. | 0 |
| G1 | **Model slices.** GIVEN `model(n, io)`, where io returns bits from a seeded source and counts its calls. WHEN it is driven by `next()`, counting io calls per slice. THEN (n = 140,000) every slice's count is a multiple of 8; every slice before the last codes 49,152 to 65,536 bytes; the last codes at most 65,536; the bytes add up to n; and the done value's x[16..16+n) equals the bytes the io bits spell, most significant bit first. Also (n = 1,000) the first `next()` is done. | 1 new (`cm.test.mjs`) |
| G2 | **uncm delegates; same bytes.** GIVEN x of 140,000 B that `compress` codes with f = 1 and that `filter` changes (both are asserted as preconditions; the test-writer plants JAL x1 words if needed). WHEN `uncm(stream, n, 1)` is driven by `next()`. THEN it suspends at least 2 times before done, and the done value equals x byte for byte (length n). | 1 new |
| G3 | **No shared state between live decodes.** GIVEN two different inputs of 70,000 B each, compressed. WHEN their two `uncm` generators are advanced alternately, one `next()` at a time, to done. THEN each done value equals its own input. | 1 new |
| E2 | **Existing callers drain.** CM1 to CM5, T1, D1 and K2 (pack.test) drain `uncm`; their assertions are otherwise unchanged and pass. M1's child drains, and fails unless its result has length n (otherwise a generator that is never driven would pass M1 with no decode). `roundTrip`'s callback limit becomes `ceil(n / 49,152) + 2` for the packed n (K8's 3.5 MB reference needs about 55). | edits only |
| U2e | **Page: slices, dots, one boot (U2 edited, text-payload).** GIVEN fixture F packed (n = 101,539). WHEN the page loads. THEN, as today, boot has not been called and one callback is pending at 16 to 99 ms. WHEN callbacks are fired one at a time until boot is called. THEN all of these hold: boot is called exactly once, with F's image and DTB, by callback 2 or 3 (counting the 99 ms one); boot is not called by callback 1; after each callback that does not call boot, the text is the static text followed by one `.` per such callback, and exactly one callback is pending with a converted delay of 17 to 50; the callback that calls boot leaves the text unchanged and schedules nothing; `p`, `t` and `show` are unchanged. The title says "slices" in place of "the one timer". | 1 edited |
| KR | **Round trips and boots (existing).** K1, K8 (with E2's limit), E1 (text-payload) and K9 in `pack-boot.test.mjs` (the static message is gone at `login: `, after about 55 slices) pass. S1 and S2 pass at their thresholds. U1 passes unedited. | 0 (existing) |
| KB | **Our kernel boots.** `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` passes 5 of 5, including the packed-page test (it fires every callback). | 0 (existing) |
| C1 | **Measure and keep or decline.** GIVEN M0. WHEN the implementer builds the final change and then a second full build of it. THEN the record holds: `linux.html` bytes and the page row for each build; the cost against M0; the sha256 of X (equal to M0's, K(f)); the sha256 of both builds (equal, K(d)); the first-prompt steps; the Node decode median against M0's (K(g)); the minified unpacker and the `model`/`uncm` diff. Apply K. If it fails K(a) and the owner keeps the budget, the slice is declined: the code is reverted, and the orchestrator writes the `size-candidates.md` record. | 0 |
| H1 | **By hand, desktop (owner).** Chrome and Firefox, `linux.html` opened from disk. Dots appear one at a time while unpacking (at least 5 distinct visible states), then `# `; no slow-script or "page is slowing down" dialog. Record the time to `# ` against the M0 build in the same browser (within +10%, OQ7). | 0 |
| H2 | **By hand, phone (owner).** At least one of Android Chrome and iOS Safari, both if available: the same checks as H1, plus no "page unresponsive" prompt. Record the time and the device. If the dots do not visibly advance, the slice fails (A), and the fix is OQ6's delay or OQ4's size. | 0 |
| H3 | **By hand, hidden tab (owner, desktop).** Switch away during unpacking and come back. The decode continues or has finished, and `# ` appears. Record the time (A1). | 0 |
| E1 | **Existing gates.** `make test` fail 0; `make size` exit 0; `node tools/netcheck.js linux.html` clean. Template tests are untouched (the template is unchanged). | 0 (existing) |

**Must-redden.** Each mutant is traced to the case that changes outcome under it.
| Mutant | Killed by | Not killed by |
| --- | --- | --- |
| `model` never yields | G1 (one slice of 140,000), G2 (0 suspensions), U2e (callback 1 boots) | G3 (each `next()` runs to done; the outputs are still right) |
| mask 2^17 (slice 131,072) | G1 (first slice 131,056 > 65,536), G2 (1 suspension), U2e (F has no suspension, so callback 1 boots) | G3 |
| mask 2^15 | G1 (first slice 32,752 < 49,152), U2e (4 callbacks > 3) | G2 (3 suspensions are allowed) |
| suspend after every byte | G1 (1-byte slices), U2e (callback limit) | G2 |
| an empty slice before the first byte | G1 (a 0-byte slice that is not the last; n = 1,000 is not done at once) | G2 (more suspensions are allowed) |
| `uncm` drains `model` internally (no delegation) | G2 (0 suspensions), U2e (callback 1 boots) | G1 (`model` itself is right) |
| the encoder does not drain `model` (1-byte stream) | E2's CM1 to CM3 non-empty round trips, K2 | CM1's empty case (stream `01` either way) |
| tables at module scope, reset at each call | G3 (the second call's reset corrupts the first) | G1, G2, D1 (sequential calls still decode) |
| `uncm` returns before the inverse filter | G2 (`filter` changed x, a precondition), K1 | G1, G3 if the inputs have no filtered words |
| no dot | U2e (the text is still static after callback 1) | G1 to G3 |
| the dot replaces the text | U2e | |
| a dot on the last slice too | U2e (the boot callback must leave the text unchanged) | |
| delay 0, undefined or NaN | U2e (17 to 50) | H checks are not mutant kills |
| a second timer for the dot | U2e (`openPage` asserts one pending callback) | |
| boot on every callback | U2e (exactly once), K1 | |
| M1's child does not drain (a test-side mutant) | M1's length-n check (E2) | |

**Pins.** No new pins. S1 and S2 are the project's existing size checks, at the same thresholds. G1's bounds and U2e's callback count are behaviour: slice sizes are observed through io calls, and callbacks through the scheduler. They come from the slice rule, not from source text. **Planned tests: 3 new (G1, G2, G3), 1 behaviour edit (U2e), and drain or limit edits in about 9 existing tests (E2).** At HEAD, G1, G2, G3 and U2e are red: today's `model` and `uncm` return arrays with no `next`, and U2e's callback 1 boots.

## Out of Scope
- A percentage, an ETA or any other progress format; a CSS spinner (OQ5, OQ3).
- Any change to the model, its constants, the table size (the 2^22 experiment) or the stream format. X must stay byte-identical.
- A Worker, streaming decode, or booting before the decode ends.
- Recording the browser matrix (follow-up below). H1 to H3 are this slice's minimum.
- Background-tab speed (A1) and corrupt-payload UX (A3): known limits, not hardened.
- The template's static message and `boot`'s signature.

## Review tier
`standard`: it changes the shipped decoder's control flow and the encoder that shares its model, under the size rule, and needs a byte-identical payload.

## Size impact
- **`linux.html`:** about +75 to +90 B, all in the page-and-unpacker row.
  - `web/cm.js`: two `function*` (+2), the suspension test (+14 to +16), `yield*` (+6).
  - `web/unpack.js`: the `next()` driver, the done test, the `.value` reuse, the chained `setTimeout` with a 20 ms delay, and the `.` append (+55 to +65, against today's 42 B boot wrapper).
  - The payload is 0 B (K(f)). C0 and C1 measure the real figures.
- **Emulator:** 0 of 12,288 B (0%). The inspector is unchanged.
- **Runtime:** 15 timer gaps of 20 ms (+0.3 s), plus any generator overhead (OQ7, gated at +10%). Memory is unchanged.
- **Cut first:**
  1. The delay literal (-3 B; the undefined delay becomes 0 ms). Only if H1 and H2 still show the dots advance.
  2. The global form of the driver's state, if the implementer used the closure (about -5 B; adds names to "Reserved names").
  3. Below that there is nothing to cut that keeps (A): without the dot there is no visible progress. Decline instead (OQ2 (ii)).

## Remaining Slices
- Browser matrix: record decode time, dot cadence and slow-script behaviour per browser and device (desktop Chrome, Firefox, Safari; Android, iOS) in the notes, as a follow-up to H1 and H2.
- 2^22 table experiment: measure `model`'s `T` at 2^22 entries (half the memory, which matters for phones) against the stream size cost on our kernel, with a keep rule on bytes.
