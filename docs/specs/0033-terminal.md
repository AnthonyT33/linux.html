# 0033 Terminal page (#36)

## Summary
This slice adds a small terminal of our own, with no library. It has two parts:
- **`web/term.js`**, a browser-safe ES module with no imports, no DOM and no Node APIs. It exports one factory, `term()`, which returns `write(bytes)`. Each call feeds UART bytes into the model and returns the screen as an array of line strings.
- **`web/template.html`**, the page: inline CSS, a single `<pre>` and an inline classic script. The script defines `show(bytes)`, which feeds the model and puts the lines in the `<pre>`.

The model handles printable text, CR, LF, BS, TAB, a scrollback limit and exactly the escape sequences that the reference boot, login and shell session emit. These were verified live by scanning a real capture: `ESC[H`, `ESC[J` and SGR `ESC[...m`. SGR is swallowed because colours are out of scope. Any other CSI sequence and any 2-byte ESC sequence is swallowed with no effect.

Tests come first:
- the model in Node (bytes in, lines out), on synthetic bytes and on a committed 4,010-byte capture of the reference boot and a shell session;
- the page without a browser, by a static scan of `template.html` plus its inline script run in `node:vm` against a stub `<pre>`.

Expected size: `term.js` about 300 to 450 B mangled, `template.html` at most about 350 B. That is about 8% of the 10 KiB budget for the terminal page and unpacker.

## Assumptions & Open Questions
Each item is a recommended default. The owner may overrule any of them.

1. **Escape table [verified live: `build/cap1.txt`, the in-process capture of boot, `root` login, `uname -a`, `ls /`, `cat /proc/cpuinfo`, `echx<DEL>o hi`, `clear`, `echo done`].**
   - Every ESC in the output is one of these:
     - `ESC[1;34m` (15), `ESC[m` (18), `ESC[1;32m` (1), `ESC[1;36m` (2), all from `ls` colours;
     - `ESC[J` (2): ash's backspace redraw `\b ESC[J`, and `clear`;
     - `ESC[H` (1): `clear` sends `ESC[H ESC[J`.
   - There is no `ESC[6n`, `ESC[K`, `ESC[2J` or `ESC[3J`.
   - Control bytes seen: BS 1, TAB 12, LF 69, CR 72, ESC 39. Nothing at or above 0x80, and no NUL, BEL or DEL.
   - Bare LF: 0. Bare CR: 3 (a blank line written as `\r\r\n`, `\rbuildroot login: `, `'console'\r\r\n`).
   - So: implement `H` and `J`, swallow SGR, and swallow everything else that parses as an escape.
2. **No screen height. `ESC[H` homes to the first line of the buffer [recommended].**
   - The model is one list of logical lines (scrollback plus screen).
   - `ESC[H` moves to line 0, column 0. `ESC[J` erases from the cursor to the end of the buffer.
   - So `clear` also erases the scrollback. That is what xterm's `clear` does with `E3`, and what BusyBox 1.37's `clear` does.
   - A screen height would add code for a behaviour no observed sequence needs.
3. **No width. The browser wraps [recommended].**
   - The longest line is 204 characters (the `Linux version` banner, verified live). The model keeps it as one logical line.
   - CSS wraps it visually (`white-space: pre-wrap` plus a break-anywhere rule).
   - BusyBox assumes 80 columns because the serial port reports no window size. Nothing observed depends on a width: `ls /` fits in 80.
   - Line editing past column 80 (ash's space-then-BS wrap trick) is checked in #37, where typing exists.
4. **Scrollback is 1,000 lines, hard-coded [recommended].** The session is 70 lines. A parameter would be API surface nobody uses.
5. **LF keeps the column (VT semantics) [recommended].** It costs nothing extra, because CR is its own byte, and bare LF never occurs in practice (verified live).
6. **The page glue.**
   - The inline script defines a top-level `show(bytes)` that #37's run loop will call.
   - It expects `term` in the same script scope. #38's packer inlines `term.js` (with `export` dropped) ahead of it.
   - This slice adds no placeholder or marker. #38 chooses how to inline.
   - Until then the page renders an empty `<pre>`.
7. **No visible cursor in this slice.** It belongs with keyboard input (#37).
8. **No HTML or CSS comments in `template.html`.** They would ship unless #38 strips them. Explanations go in a JS comment inside the inline script (a minifier drops it) or in `web/README.md`.
9. **Unspecified, because it is not emitted (verified live):**
   - bytes 0x7F to 0xFF (DEL, Latin-1, UTF-8);
   - parameters on `H` or `J` (for example `ESC[5;10H`, `ESC[2J`);
   - C0 bytes that arrive inside a CSI sequence.

   The implementer takes the cheapest behaviour, and no test constrains it.
10. **The fixture** is the capture `build/term-capture.bin`: 4,010 B, SHA-256 `1f232b02afe574675480b20764cdabce79b1f415d28c76457baf6d3582b30b04`, 72,417,280 steps.
    - Two runs gave the same hash (verified live), so it is regenerable byte-identical.
    - The orchestrator copies it to `tests/term-capture.bin`, and the test-writer commits its generator.

## Data Model Delta
No persistent data, no access control, no multi-row operation, no pin registry (PROJECT.md names none) and no baselined units.

| File | Change | Owner |
| --- | --- | --- |
| `web/term.js` (new) | `export const term` (or `function term`), header comment: contract, escape table with its verified-live source, OQ2 to OQ5 | implementer |
| `web/template.html` (new) | doctype, `meta charset`, `title`, one `<style>`, one empty `<pre>`, one inline `<script>` defining `show` | implementer |
| `web/README.md` | what each file is; `show`/`term` contract; "term.js must stay free of imports, DOM and Node APIs" | implementer |
| `.gitattributes` | `*.bin binary` (otherwise `core.autocrlf` normalises the fixture's CRLF at `git add` and the hash differs on a Linux checkout); `*.html text eol=lf` (the measured template bytes must not include CRs) | implementer |
| `tests/term-capture.bin` (new fixture) | copied unchanged from `build/term-capture.bin` | orchestrator |
| `tests/term-capture.mjs` (new, not a test: not matched by `node --test`) | the capture script from the live query, writing `tests/term-capture.bin`; header says run it in the container after `make ref-image`, and that the result must keep the hash in R0 unless the emulator or image changes on purpose | test-writer |
| `tests/term.test.mjs` (new) | T1 to T10, R0 to R2 | test-writer |
| `tests/template.test.mjs` (new) | P1 to P4 | test-writer |
| `tests/README.md` | the three new files | test-writer |
| `docs/notes/m4.md`, `docs/size-tricks.md` | measured bytes, tricks used | orchestrator |

**Model contract (`web/term.js`).**
- `term()` takes no arguments and returns `write`. Each call to `term()` has its own state.
- `write(bytes)` takes an Array or typed array (anything with `forEach`) of integers 0 to 255; a bare iterator is not accepted (reviewer-approved narrowing, about 6 B). It processes them in order and returns the current lines: an Array of strings, at least one, with no `\n` inside a string.
- State persists across `write` calls, so a sequence may be split anywhere.
- The cursor is (row, col). A fresh model is `[""]` at (0, 0). col may exceed the line's length.

| Byte(s) | Effect |
| --- | --- |
| 0x20 to 0x7E | Written at (row, col), replacing the character there. If col is past the end, the gap is filled with spaces. Then col + 1. |
| CR 0x0D | col = 0 |
| LF 0x0A | row + 1, col unchanged. If that row does not exist, append `""`. If that makes 1,001 lines, drop line 0, so the cursor stays on the new last line. |
| BS 0x08 | col - 1, not below 0. Erases nothing. |
| TAB 0x09 | col = the next multiple of 8 strictly greater than col. Writes nothing. |
| ESC `[`, then any bytes 0x20 to 0x3F, then one final byte 0x40 to 0x7E | A CSI sequence: final `H` moves to (0, 0); final `J` cuts the cursor's line at col and removes every line below it; every other final (`m` included) has no effect |
| ESC followed by a byte other than `[` | Both bytes are swallowed, with no effect |
| any other byte below 0x20 | Ignored |

**Page contract (`web/template.html`).**
- The tags are exactly: `<!doctype html>`, `<meta charset=...>`, `<title>`, one `<style>`, one `<pre>` (empty, and the first element in body), and one `<script>` with no attributes. Optional `html`, `head` and `body` tags are allowed.
- The inline script:
  - creates one model with `term()`, once;
  - defines `show(bytes)`, which feeds the bytes and then sets the `<pre>`'s `textContent` to the lines joined with `\n`;
  - after that, sets the `<pre>`'s `scrollTop` to at least its `scrollHeight`, so the last line is in view.
- The `<pre>` is found by one of `document.body.firstChild`, `document.body.firstElementChild`, `document.body.children[0]`, `document.querySelector('pre')` or `document.getElementsByTagName('pre')[0]`. A tagged-template call with `pre` is fine.
- CSS (reviewer-checked, not tested): margin 0 on body; the `<pre>` fills the viewport, has its own `overflow: auto`, a dark background and light text (a dark canvas from `color-scheme:dark` counts), and wraps long lines anywhere (pre-wrap plus `word-break: break-all` or `overflow-wrap: anywhere`).

**Trust boundary.** Every byte is guest-controlled.
- Guest text reaches the DOM only through `textContent`: never `innerHTML`, `insertAdjacentHTML`, `document.write` or `eval`. So `<b>` or `<script>` in the output is shown as text (P3 c).
- The model never interprets bytes as code.
- Lines are capped at 1,000 but their length is not (OQ, Out of Scope).

**Size measure.**
- `term.js`: terser `--module -c -m` bytes plus `gzip -9` bytes, the same convention as #30.
- `template.html`: raw bytes, LF only, plus bytes with the inline script terser-minified.

## Acceptance Criteria (GIVEN/WHEN/THEN)
Notation: strings are JS literals. `\x1b` is ESC. `w(s)` means `term()` fed `Buffer.from(s, 'latin1')` in one call. "→" gives the returned lines exactly (`deepStrictEqual`).

**Model, synthetic (`tests/term.test.mjs`)**
- **T1 print and overwrite (1 test).**
  - (a) `w("hi")` → `["hi"]`.
  - (b) `w("abc\rX")` → `["Xbc"]`.
  - (c) a fresh `term()`, `write([])` → `[""]`.
- **T2 LF (1 test).**
  - (a) `w("a\nb")` → `["a", " b"]`.
  - (b) `w("a\r\n")` → `["a", ""]`.
  - (c) `w("a\r\nb\x1b[Hc\nd")` → `["c", "bd"]`.
- **T3 BS (1 test).**
  - (a) `w("ab\b\bc")` → `["cb"]`.
  - (b) `w("\bab")` → `["ab"]`.
  - (c) `w("ab\b")` → `["ab"]`.
- **T4 TAB (1 test).**
  - (a) `w("a\tb")` → `["a" + " ".repeat(7) + "b"]`.
  - (b) `w("abcdefgh\tx")` → `["abcdefgh" + " ".repeat(8) + "x"]`.
  - (c) `w("\t\tx")` → `[" ".repeat(16) + "x"]`.
  - (d) `w("a\t\r\n")` → `["a", ""]`.
- **T5 other C0 ignored (1 test).** `w("a\x00\x07\x0b\x0c\x0e\x1fb")` → `["ab"]`.
- **T6 escapes (1 test).** Each row is a fresh model:

  | Input | Lines |
  | --- | --- |
  | `"\x1b[1;34mbin\x1b[m ok"` | `["bin ok"]` |
  | `"x\x1b[?25ly"` | `["xy"]` |
  | `"abc\r\x1b[Kd"` | `["dbc"]` (K is not implemented) |
  | `"a\r\nb\x1b[Ac"` | `["a", "bc"]` |
  | `"a\x1bcb"` | `["ab"]` |
  | `"ab\r\ncd\x1b[HX"` | `["Xb", "cd"]` |
  | `"abc\r\ndef\r\nghi\x1b[H\nd\x1b[J"` | `["abc", "d"]` |

- **T7 split writes (1 test).**
  - (a) One model fed `"a\x1b"`, `"[1;3"`, `"4mb"` in three calls → `["ab"]`.
  - (b) The fixture's first 3,950 bytes fed one byte per call give the same lines as the same bytes fed in one call.
- **T8 scrollback (1 test).**
  - Feed `"x" + i + "\r\n"` for i = 0 to 1499 (one call or many) → length 1000, `[0]` is `"x501"`, `[998]` is `"x1499"`, `[999]` is `""`.
  - Then `write` `"y"` → length 1000 and `[999]` is `"y"`.
- **T9 independent instances (1 test).** `a = term()`, `b = term()`. `a` fed `"a"` and `b` fed `"b"` → `a`'s lines are `["a"]` and `b`'s are `["b"]`.
- **T10 input types (1 test).**
  - The same bytes as a Uint8Array and as an Array give equal lines.
  - Every element of the result is a string.

**Reference log (`tests/term.test.mjs`, fixture `tests/term-capture.bin`, read as bytes; `pre(n)` = lines after one fresh model is fed bytes [0, n))**
- **R0 fixture integrity (1 test).** The file is 4,010 bytes with SHA-256 `1f232b02afe574675480b20764cdabce79b1f415d28c76457baf6d3582b30b04`.
- **R1 boot log renders (1 test) [verified live: bytes [0, 3394) hold only printable bytes, CR and LF; every LF follows a CR].**
  - `pre(3394)` equals the oracle: those bytes as Latin-1, with every `\r` deleted, split on `\n`. That gives 50 lines.
  - Named lines:
    - `[0]` = `[    0.000000] Linux version 6.1.14 (cnlohr@cnlohr-1520) (riscv32-buildroot-linux-uclibc-gcc.br_real (Buildroot 2023.02-145-gf6c5488ad2) 12.2.0, GNU ld (GNU Binutils) 2.38) #4 Sat Mar 25 09:20:08 EDT 2023` (204 chars);
    - `[1]` = `[    0.000000] Machine model: riscv-minimal-nommu,qemu`;
    - `[44]` = `[   34.758656] Run /init as init process`;
    - `[45]` = `""`;
    - `[46]` = `Welcome to Buildroot`;
    - `[47]` = `buildroot login: root`;
    - `[48]` = `Jan  1 00:00:59 login[29]: root login on 'console'`;
    - `[49]` = `~ # `.
- **R2 shell session renders (1 test).** Each offset is the end of the k-th `~ # ` in the fixture (k = 2 to 7). Each row asserts the last lines of `pre(offset)`, or the whole array where it says "exactly":

  | Offset | After | Last lines |
  | --- | --- | --- |
  | 3482 | `uname -a` | `~ # uname -a`, `Linux buildroot 6.1.14 #4 Sat Mar 25 09:20:08 EDT 2023 riscv32 GNU/Linux`, `~ # ` |
  | 3822 | `ls /` (SGR swallowed; every name but the last in a row is left-aligned in a 9-column cell) | `~ # ls /`, `bin      init     linuxrc  opt      run      tmp`, `dev      lib      media    proc     sbin     usr`, `etc      lib32    mnt      root     sys      var`, `~ # ` |
  | 3950 | `cat /proc/cpuinfo` (TAB: `: ` starts at column 16 in each row) | `~ # cat /proc/cpuinfo`, `processor       : 0`, `hart            : 0`, `isa             : rv32ima`, `mmu             : none`, `mvendorid       : 0x0`, `marchid         : 0x0`, `mimpid          : 0x0`, `""`, `~ # ` |
  | 3972 | `echx`, DEL, `o hi` (`\b` then `ESC[J`) | `~ # echo hi`, `hi`, `~ # ` |
  | 3989 | `clear` (`ESC[H ESC[J`) | exactly `["~ # "]` |
  | 4010 | `echo done` | exactly `["~ # echo done", "done", "~ # "]` |

  In the cpuinfo rows, the names are padded with 7, 12, 13, 13, 7, 9 and 10 spaces.

**Page (`tests/template.test.mjs`; no browser exists under Node, so P1, P2 and P4 are justified source scans, OQ pin note below)**
- **P1 no external resources (1 test).**
  - A checker function finds no match in `web/template.html`, case-insensitive, for any of: `src`, `href`, `url(`, `@import`, `import`, `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, `http:`, `https:`, `<link`, `<iframe`, `<img`, `<object`, `<embed`.
  - The same checker flags each of these in-test snippets: `<script src=a.js>`, `<link href=x.css>`, `body{background:url(x.png)}`, `@import "x.css"`, `import("./term.js")`, `fetch("x")`, `<img src=x>`, `new XMLHttpRequest`, `<a href="https://x">`. This proves each rule bites.
- **P2 minimal DOM (1 test).**
  - Every tag in the file (opening or closing, case-insensitive) is one of `!doctype`, `html`, `head`, `body`, `meta`, `title`, `style`, `pre`, `script`.
  - `<pre` occurs once, `<style` once, and `<script>` exactly once, with no attributes.
  - `<!--` does not occur.
- **P3 glue behaviour in `node:vm` (1 test).**
  - The inline script's text, from `<script>` to `</script>`, runs in a context whose globals are: `term`, imported from `web/term.js`, and a stub `document` that answers every lookup named in the page contract with one stub `pre`.
  - The stub `pre`: `textContent` is a plain property starting `""`; `scrollTop` is a property starting 0 whose setter stores Math.min(value, scrollHeight), as a browser clamps it; `scrollHeight` is a getter returning 16 times the number of `\n`-separated lines in the current `textContent`; setting `innerHTML`, `outerHTML` or calling `insertAdjacentHTML` throws.
  - Then `show` is taken from the context:
    - (a) `show(Uint8Array.from(Buffer.from("a\r\nb")))` → `textContent` is `"a\nb"` and `scrollTop` ≥ 32.
    - (b) `show([0x63])` → `textContent` is `"a\nbc"`, so one model across calls.
    - (c) `show` of `Buffer.from("\r\n<b>&amp;</b>")` → `textContent` ends with `"\n<b>&amp;</b>"`, nothing throws, and `scrollTop` ≥ `scrollHeight` after the call.
- **P4 term.js is browser-safe (1 test).** With `//` and `/* */` comments removed, `web/term.js` contains no `import`, `require`, `process`, `Buffer`, `document`, `window`, `globalThis`, `self` or `navigator`, and does contain `export`. (Node cannot observe "browser-safe": the module runs under Node either way.)

**Size and gates**
- **Z1 size (implementer report; reviewer and orchestrator).**
  - The implementer reports the measures from "Size measure" for `term.js` and `template.html`.
  - `term.js` above 600 B mangled, or `template.html` above 450 B raw, is a rework before review. The reviewer flags bloat with byte estimates.
  - The orchestrator records the numbers in `docs/notes/m4.md` and the tricks in `docs/size-tricks.md`.
- **G1 (orchestrator).**
  - `make test` in the container: fail 0, and the skip count unchanged. Host `node --test tests/term.test.mjs tests/template.test.mjs` passes.
  - `git ls-files --eol tests/term-capture.bin` shows `-text`.
- **G2 real browser (orchestrator; required unless no browser is available in the session, then moved to #38's done-when and noted in m4.md).**
  - Build a throwaway `build/term-demo.html`: the template with `term.js` (export dropped) inlined ahead of the script, plus a call `show(<fixture bytes up to 3950>)`.
  - Open it from disk with the network off. Check:
    - the 204-char banner wraps inside the window;
    - the `ls` rows show no escape text;
    - the cpuinfo columns line up;
    - the view sits at the bottom;
    - DevTools shows 0 network requests.
- **AC-Doc (reviewer).**
  - The `term.js` header states the byte table, OQ2 to OQ5 and the verified-live source.
  - The CSS meets the page contract.
  - `web/README.md` and `tests/README.md` are updated.
  - The `tests/term-capture.mjs` header has the regenerate command.

**Must-redden.** Each kill was traced against the named case (proc-20260902-must-redden-clause-needs-verified-mutant-attribution). "Not" names cases the mutant survives.

| Mutant | Killed by | Survives |
| --- | --- | --- |
| LF also resets col | T2 (a) | R1, R2 (no bare LF) |
| LF always appends a line | T2 (c) | R2 clear row (cursor already on the last line) |
| CR ignored | T1 (b); R1 (every line after the first is padded by the previous col) | |
| write inserts instead of overwriting | T1 (b); T3 (a) | |
| no padding past line end | T4 (a), (b), (c); R2 cpuinfo | |
| BS writes a space | T3 (c) | R2 echo row (`ESC[J` cuts anyway) |
| BS below 0 | T3 (b) | T3 (a) |
| TAB = col + 8 | T4 (a); R2 cpuinfo | |
| TAB stays on a stop (round up, not strictly greater) | T4 (b), (c); R2 cpuinfo `hart` row | T4 (a) |
| TAB writes spaces | T4 (d) | T4 (a) to (c), R2 |
| other C0 written as text | T5 | R1, R2 (none present) |
| escape state reset per `write` | T7 (a), (b) | R2 (one call) |
| CSI ends at the first byte 0x30 or above | T6 row 1; R2 ls | |
| CSI params limited to digits and `;` | T6 row 2 | T6 row 1; R2 |
| non-CSI ESC prints its second byte | T6 row 5 | |
| every non-H final acts as J | T6 row 3 (`"d"`) | R2 ls (J at the end of the line changes nothing) |
| H sets row only | T6 row 6 (`"abX"`) | R2 clear (col already 0) |
| J keeps lines below | T6 row 7; R2 clear row | |
| J does not cut the current line | T6 row 7 (`"def"`); R2 clear row (banner tail kept) | R2 echo row (`o` overwrites `x`) |
| scrollback 1001, or none | T8 length | |
| drops the newest line, not the oldest | T8 `[0]` | |
| no row adjustment after the drop | T8 `y` row | |
| module-level state | T9; P3 (b) indirectly | |
| model per `show` call | P3 (b) | P3 (a) |
| `innerHTML` used | P3 (a) (stub throws) | |
| no scroll, or scroll before the text is set | P3 (a), (c) (getter grows with the text) | |
| external-resource checker that matches nothing | P1 snippets | |

**Planned tests:** T1 to T10 (10), R0 to R2 (3), P1 to P4 (4), 17 in all.

**Pins:**
- R0 pins the fixture's hash because R1 and R2 offsets are tied to its exact bytes, and a CRLF-normalised checkout must fail loudly.
- P1, P2 and P4 are source scans because Node has no DOM or network to observe; their subjects are properties of the shipped file itself.
- T8's 1,000 is the specified scrollback behaviour, not a structure count.

## Out of Scope
- Colours (SGR swallowed). Full VT100:
  - cursor moves (`A B C D`), `H`/`J` with parameters, `K`, `2J`/`3J`;
  - scroll regions, insert and delete, the alternate screen, a cursor-position reply.
- UTF-8 decoding, DEL and high bytes (OQ9). A visible cursor.
- Keyboard input, the run loop, batching renders per frame, a reply to `ESC[6n`, and line editing past 80 columns (#37).
- Inlining `term.js` into the template, minifying the page, and the stage-1 packer (#38).
- Deferred hardening: a cap on line length (a guest that writes megabytes with no LF, or thousands of TABs, grows one string). This is not on the common path.

## Review tier
`standard`: new shipped module, plus guest-controlled bytes reaching the DOM.

## Size impact
- Budget: 10,240 B for the terminal page plus unpacker (design.md Size budget). Keyboard handling (#37) and decode (#38) share it.
- `web/term.js` estimate: 300 to 450 B mangled, about 3 to 4%. Reasons:
  - one closure;
  - one loop with a chained ternary over the byte;
  - state as spare default parameters of the returned function's factory;
  - no tables needed, given three acted-on escapes.
- `web/template.html` estimate: 250 to 350 B raw. Skeleton about 70 B, CSS about 130 B, script about 100 B.
- Total about 8% of the budget.
- Cut first, if it is tight:
  1. the break-anywhere CSS rule, letting long lines scroll sideways (about 25 B);
  2. ignoring other C0 bytes (T5, about 8 B);
  3. the 2-byte non-CSI swallow (about 5 B).

  Each cut needs its AC relaxed first.

## Size tricks
Candidates for the implementer (measure, keep what pays). The orchestrator logs the ones taken.
- CSI final detected as `b > 63`, because params and intermediates are all 0x20 to 0x3F.
- Next tab stop as `(c | 7) + 1`.
- `push()` returns the new length, so the scrollback test is `L.push('') > 1e3 && (L.shift(), r--)`.
- State as spare default parameters (size-tricks "Spare parameters as local variables"). The caller passes none: the page calls `term()` with no arguments, and that rule goes in the header.
- One `write` that returns the live lines array, so no getter and no second method.
