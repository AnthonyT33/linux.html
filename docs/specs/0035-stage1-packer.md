# 0035 Stage-1 packer: gzip, base64 and DecompressionStream (#38)

## Summary
`make` now produces `linux.html`. One file, the reference image (stand-in until Milestone 5), boots offline.
- **`tools/pack.js`** (new, Node, no npm imports). `node tools/pack.js IMAGE DTB OUT`:
  - builds ONE payload, the DTB bytes followed by the image bytes;
  - gzips it ONCE with `gzip -9n` (GNU gzip, a child process; see OQ8), then base64-encodes it;
  - writes OUT: the template, with its one classic `<script>` holding the inlined, minified browser modules, the template's own glue and the unpacker;
  - prints a per-component size report.
- **The inlined modules.** The emulator files that ship (memory, cpu, rv32i, clint, uart, syscon, machine), plus `web/term.js` and `web/loop.js`. `import` lines are removed and the `export` keyword is dropped.
- **`web/unpack.js`** (new, about 150 to 210 B in the file). One classic-script statement:
  - base64-decode the payload string;
  - pipe it through `DecompressionStream('gzip')`;
  - split it at the DTB length, which pack writes into the script as a number;
  - call `boot(image, dtb)` once.
- **Minifier.** terser, pinned in the toolchain image as a build tool (like `dtc`). pack.js runs it as a child process.
- **Tests.** Node runs the packed script in `node:vm` with the real `DecompressionStream`:
  - boot receives byte-identical inputs, and the RAM is identical to `machine(Image, ref.dtb)`;
  - the payload is one gzip pass;
  - the packed page boots the reference image to a root prompt.
- **G2.** The real browser opens the built file from disk.
- **Size.** About 2.09 MB in all, of which about 5.9 KB is code. That is about 1.04 MB over the cap, which is expected: Milestone 4 is "at any size".

## Assumptions & Open Questions
Each item is a default that was applied; the owner may object to any of them.

1. **Minification: terser in the container.**
   - Today terser is used only for measuring, and the image does not have it. Node ships no minifier, and mangling needs a real parser, so there is no zero-dependency way to get it.
   - Options:
     - (a) **Chosen:** pin terser exactly, with a committed `package-lock.json` (integrity hashes), installed in a new last layer of the Dockerfile and put on PATH. pack.js runs the `terser` CLI. pack.js itself imports no npm package.
     - (b) pack.js only strips comments and whitespace. That ships about 1.5 times the mangled size: #15 measured 2,352 B stripped against about 1,500 B mangled (proc-20261121-implementer-docker-hook-and-size-measure). That is about +3 KB here.
     - (c) Ship the source unminified but inside the gzip payload: about 18 KB of base64, worse than (a).
   - (a) also keeps PROJECT.md's premise ("the minifier shortens names") true. It turns the memory entry's "rough until a minifier exists" into real numbers.
2. **Inlining into one classic script.**
   - Remove every `import { a, b } from './x.js';` line (single-line named imports; `as` is not accepted and must fail the build, K6). Drop `export` from `export const|let|function|class`.
   - Order: every module comes after the modules it imports. Then `term.js` and `loop.js`, then the template's script text, then `unpack.js`.
   - Any other import or export form must make the build fail: a leftover `export` is a SyntaxError in a classic script.
   - The combined code must compile as a classic script before it is written, so that a duplicate top-level `const`, `let` or `class` name fails the build (two same-named `function` declarations are NOT caught; only `machine` is a function today). The current shipped top-level names (verified by grep) have no duplicates and none is a page global: RAM_BASE, DEFAULT_RAM_SIZE, hex, MemoryAccessError, mask, Bus, Cpu, illegal, csrMasks, high, unsigned, div, rem, alu, arith, upper, memory, jump, rv32i, clint, uart, syscon, STOP, machine, term, loop, keys, key.
   - **Reserved page globals.** The template assigns `t`, `p`, `show` and `boot` as implicit globals at load. A top-level declaration of one of these names in a module would throw at load, which K1 catches.
   - The template's `k` is assigned only on the first keydown, so a clash there would surface only when a key is typed. It becomes a handler default parameter instead (+1 B; this is the review note from #37). It is the only template change.
   - terser runs with top-level mangling. That is safe because nothing outside the script refers to its names: there are no inline handlers and no second script. terser never mangles undeclared globals (`t`, `p`, `show`, `boot`, `document` and the rest) and never shadows them.
   - The inlined modules lose module strictness and run as sloppy classic-script code. K9 (a full boot through the packed page) is the proof that nothing depended on strict mode.
3. **Layout header: nothing in the payload [checked against `machine.js`].**
   - `machine(image, dtb, out)` already places both parts: the image at RAM offset 0 and the DTB at RAM size − 192 − `dtb.length`, with a1 and the 0x13c patch (proc-20261121-reference-dtb-layout). So the page needs only the split point.
   - Payload = DTB ‖ image. The split is `dtb.length`, written by pack as a decimal literal in the unpacker: 4 digits for the reference tree's 1,536 B. Image-first would need 7 digits.
   - An in-payload length field costs 4 payload bytes plus reading code. The DTB's own `totalsize` field (`ref-dts.sh` keeps exactly that many bytes) would work too, but costs about 6 B more code than the literal.
4. **Payload placement: a string literal inside the script [decided].**
   - It costs 2 quote bytes, with no DOM read and no extra element.
   - A tail after `</script>` would either render 2 MB of text or need a non-rendered element plus a DOM read (about 30 B), and the script would have to wait for it.
   - The base64 alphabet has no `<`, `\` or quotes, so the payload cannot end the string or the script.
   - pack inserts it byte-for-byte after minification, so the minifier never sees it.
5. **Raw ESC and DEL bytes.**
   - By default terser prints `'\x1b'` and `'\x7f'` (the five ESC keys and Backspace in `loop.js`'s `keys`) as raw bytes. HTML keeps them but flags them as parse errors ("control-character-in-input-stream"). Raw NUL and CR would be altered: the parser turns NUL into U+FFFD in script data and normalises CR to LF. terser always escapes those two.
   - Default: escape all of them (terser's `ascii_only`), so every byte of the file is printable ASCII or LF (K4). Cost about 18 B.
   - Raw bytes are a size candidate (-18 B) once #43's browser matrix has run.
6. **Base64 decode with `atob` [default].** `Uint8Array.fromBase64` would save about 20 B, but Node 24 (the container) lacks it, so the Node tests could not run the real unpacker. Its browser support (Safari 18.2+, Chrome 140+) also waits for #43. This is a size candidate.
7. **The emulator stays as plain text in the script.** That follows the design's budget row ("stored as plain text") and the issue's wording. Moving the code into the gzip payload and running it with `Function` would save about 2.2 KB in the file (5.9 KB → about 2.6 KB gzipped → about 3.5 KB base64) for about 30 B of glue. It is a size candidate for Milestone 7.
8. **GNU `gzip -9n`, not Node zlib (changed after review).** Node 24 bundles Chromium's zlib fork: level 9 gave 1,587,997 B on the reference payload; GNU gzip 1.13 `-9n` gives 1,561,234 B (-26,763 B, about -35.7 KB in the file). Issue #38 never names zlib. pack.js runs `gzip -9n` with a raised `maxBuffer`; `-n` drops name and time and the OS byte is fixed, so the output no longer depends on the host's Node (a Windows host wrote OS byte 10). gzip is Debian Essential, so it is in the image. zopfli (3 to 8% smaller again, same decoder) stays a size candidate, useful only if stage 2 slips; so does `DecompressionStream('deflate-raw')` with the gzip header and trailer stripped (net -17 B, needs K2 relaxed).
9. **`make size` lands now.**
   - It runs the build and exits non-zero while the file is above 1,048,576 B. So it fails until Milestone 7, which is honest.
   - `make` alone always succeeds at any size, as M4 allows.
   - `KERNEL` and `DTB` make variables (defaults `build/ref/Image`, `build/dts/ref.dtb`) let `makefile-test.sh` prove the under-cap path. Milestone 5 will also point them at our own kernel.
   - `IMAGE` is already the Docker image name, so it is not reused.
10. **"Nothing compressed twice" means pack's own single pass.**
    - The reference Image is mini-rv32ima's prebuilt kernel with its initramfs built in. Whether that initramfs is compressed inside the kernel is not ours to change until Milestones 5 and 6 (our own config, uncompressed initramfs).
    - The JS is not compressed at all.
11. **No loading text and no decode-error display.** The page is blank until the first output (about 0.1 to 0.3 s of decode at 2 MB is expected). A corrupt payload leaves an empty page and a console error. Both are deferred.
12. **CRLF checkouts.** The `.js` files have no `eol=lf` rule. This Windows worktree has CRLF in `emulator/machine.js` (checked by grep). pack's output must be identical for LF and CRLF sources (K5) (shared memory: proc-20261009-windows-autocrlf-legal-source-tests-verify-in-lf-worktree).
13. **Sources are found relative to `tools/pack.js`** (`../emulator`, `../web`), so a copied tree packs its own copy (K5, K6).

## Data Model Delta
There is no persistent data, access control, pin registry or baselined unit (PROJECT.md names none). Trust boundary:
- every input is a local build artifact;
- the split point is computed from the DTB that was read, never passed in;
- the payload text is base64 only;
- guest bytes still reach the DOM only through `textContent`.

Atomicity: pack writes OUT once, at the end, so a failed build leaves OUT unchanged (K6).

| File | Change | Owner |
| --- | --- | --- |
| `tools/pack.js` (new) | the CLI below; header: pipeline, layout, inlining rules, reserved names, why terser, why a string literal, why escaped | implementer |
| `web/unpack.js` (new) | the unpacker statement, with a placeholder for the payload text and one for the split; header: contract, OQ3 to OQ6 | implementer |
| `web/template.html` | keydown handler keeps `k` local (`(e,k=key(e))=>…`) | implementer |
| `web/README.md` | `unpack.js`; inlining rules (single-line named imports, no `as`, the `export` forms); reserved page globals `t p show boot`; `k` now local; `boot` is called by the unpacker | implementer |
| `tools/README.md` | `pack.js`, the payload layout, the report rows, `make` and `make size` | implementer |
| `tools/terser/package.json`, `tools/terser/package-lock.json` (new) | terser at one exact version; lockfile with integrity hashes | implementer |
| `Dockerfile` | a new last layer: `npm ci` of `tools/terser` outside `/work`, with its `.bin` on PATH; comment on why | implementer |
| `tools/versions.sh` | also prints terser's version | implementer |
| `.gitignore` | `node_modules/` | implementer |
| `Makefile` | `all` (default): ref-image, then `$(RUN) node tools/pack.js $(KERNEL) $(DTB) linux.html`; `size`: the same, then fail above the cap; help texts | implementer |
| `tests/pack.test.mjs` (new) | K1 to K6, K8 | test-writer |
| `tests/pack-boot.test.mjs` (new) | K9 | test-writer |
| `tests/template.test.mjs` | P7 | test-writer |
| `tests/makefile-test.sh` | M1, M2 replace the "size and default refuse" block | test-writer |
| `tests/README.md` | the new files | test-writer |
| `docs/notes/m4.md`, `docs/SIZE.md` (first real stage-1 table), `docs/size-tricks.md`, `docs/notes/size-candidates.md` | measured numbers, tricks, OQ5 to OQ8 candidates | orchestrator |

**`node tools/pack.js IMAGE DTB OUT`.**
- Reads IMAGE, DTB, `web/template.html` and the modules named in OQ2, relative to its own location.
- P = DTB ‖ IMAGE. G = one gzip member of P made by `gzip -9n`. B = base64 of G; padding may be dropped, because `atob` accepts both.
- The code is minified as one classic script with terser (top-level mangling, `ascii_only`). Then B goes into the unpacker's string, unchanged.
- OUT = the template bytes before its `<script>`, then `<script>`, then the code with B inside, then `</script>`, then whatever followed in the template (nothing today).
- Exit 0, with the report on stdout, one `label: N` line each, in this order:

| Label | N |
| --- | --- |
| `image` | IMAGE bytes |
| `dtb` | DTB bytes |
| `gzip` | G bytes |
| `base64` | B bytes, as in the file |
| `code` | script bytes in the file, without B |
| `emulator` | the seven emulator modules alone, stripped and minified the same way (the 12 KiB budget row) |
| `html` | file bytes outside the script content |
| `total` | OUT bytes |
| `cap margin` | 1,048,576 − total (negative when over) |
| `1e6 margin` | 1,000,000 − total |

- **Failure.** It fails with a non-zero exit, a message on stderr and OUT left unchanged when:
  - the combined code does not compile as a classic script;
  - terser fails;
  - an input is missing.

**The unpacker contract.**
- At script load it decodes B with `atob`, decompresses with `DecompressionStream('gzip')`, and then calls `boot(P.subarray(n), P.subarray(0, n))` exactly once, where n = the DTB length. Equivalent forms are fine.
- Both arguments are Uint8Arrays.
- It uses no DOM, no `fetch` and no network API.

**Make.**
- `make`: builds `build/ref/Image` and `ref.dtb` (ref-image), then `linux.html`, through `$(RUN)` (proc-20261121-makefile-container-wrapper). Exit 0 at any size.
- `make size`: the same, then exit non-zero iff `cap margin` < 0, after printing the report.

## Acceptance Criteria (GIVEN/WHEN/THEN)
"Pack" means spawning `node tools/pack.js` into a temp OUT.

**Runner rules.**
- The pack tests need `terser` on PATH. In the container they fail without it; on a host they skip with the hint "run in the container (make test)". That is the riscv-tests and node-boot rule.
- K8 and K9 also need `build/ref/Image` and `build/dts/ref.dtb`, with the same rule and the `make ref-image` hint.
- Every vm decode has its own timeout of 60 s, because a realm mismatch between host stream classes and context arrays can hang rather than throw (shared memory: proc-20260826-vitest-jsdom-blob-formdata-realm-mismatch-hangs-supabase-upload). The context may borrow host constructors (`Uint8Array` included) to avoid it.

**The page context** for K1, K8 and K9. Run the text between `<script>` and `</script>` of OUT with `node:vm`. The globals are:
- the P3 `document` stub (one `pre`; `document.onpaste` assignable; window has no `onpaste`, proc-20261122-window-has-no-onpaste);
- `atob`, `Blob`, `Response`, `DecompressionStream`;
- fake `setTimeout`/`clearTimeout`, and `Date`.

There is no `fetch`, `XMLHttpRequest` or `WebSocket`. In K1 and K8, `boot` is captured by a spy: for example, a non-writable context global, so the page's own `boot=` assignment is a silent no-op in sloppy mode.

**Packed output (`tests/pack.test.mjs`).**
Fixture F:
- image: 100,003 B from a seeded PRNG mixed with repeated text;
- dtb: 1,536 B with the big-endian word 0x03ffc000 at offset 0x13c, so `machine`'s patch path runs.

The tests:
- **K1 round trip (1 test).** Pack F, then run the page context.
  - `boot` is called exactly once, within the timeout.
  - Both arguments are Uint8Arrays (checked independently of the realm).
  - They are byte-equal to F's image and F's dtb.
  - `machine(arg0, arg1, ()=>{})` and `machine(image, dtb, ()=>{})` from `emulator/machine.js` have equal `cpu.bus.ram` (all 64 MiB) and equal `cpu.regs[11]`. This is the issue's stated criterion; the byte-equal arguments imply it.
  - Loading the script threw nothing. That covers modules, template and unpacker, and the reserved names.
- **K2 one compression pass (1 test).** From the K1 OUT, take the payload: the one run of at least 1,000 base64-alphabet characters.
  - (a) `zlib.gunzipSync(atob-decoded)` equals DTB ‖ image exactly.
  - (b) The last 4 bytes, read little-endian (ISIZE), equal 101,539: one member over the whole payload.
  - (c) Its length is at most the length of `gzip -9n` run on the same bytes (on F, `gzip -9n` can be larger than Node zlib level 9, so level 9 is no longer the bound there; K2b uses a near-repeat fixture where zlib level 9 is clearly worse). On K8 it must also be at most zlib level 9.
  - (d) No second run of 1,000 or more base64 characters exists in the file.
- **K3 report (1 test).** From the K1 run, every label in the table appears once, in order.
  - `image` 100,003, `dtb` 1,536.
  - `gzip` = the K2 decoded length. `base64` = the payload run length.
  - `total` = OUT's size, and `html + code + base64 = total`.
  - `cap margin` = 1,048,576 − total, and `1e6 margin` = 1,000,000 − total.
  - `0 < emulator < code`.
  - **Budgets (design.md):** `emulator` ≤ 12,288, and `html + code − emulator` ≤ 10,240.
- **K4 output bytes (1 test).** On the K1 OUT:
  - (a) every byte is 0x0A or 0x20 to 0x7E;
  - (b) case-insensitive, `<script` occurs once, as exactly `<script>`; `</script` occurs once and ends the file; `<!--` does not occur;
  - (c) the bytes before `<script>` equal `web/template.html`'s bytes before its `<script>`.
- **K5 deterministic, line-ending independent (1 test).** Copy `tools/pack.js`, `emulator/`, `web/` and the root `package.json` into two temp trees: one with every `.js` normalised to LF, one to CRLF.
  - (a) Packing F twice in the LF tree gives identical OUT bytes.
  - (b) The CRLF tree gives the same bytes as the LF tree.
- **K6 build failures (1 test).** Each case is a fresh temp tree (as in K5) with a fresh OUT path:
  - (a) `export default 0;` appended to `web/term.js`;
  - (b) `const term = 0;` appended to `web/loop.js`;
  - (c) `import { Bus as B } from './memory.js';` added to a module (an `as` import must fail, not be silently deleted), also over an existing OUT, which stays unchanged;
  - (d) control: an extra plain `import { hex } from './memory.js';` still packs.

  Each gives a non-zero exit, non-empty stderr, and no OUT file.
- **K8 reference round trip (1 test, needsBuild).** K1 and K2 with `build/ref/Image` and `build/dts/ref.dtb`:
  - the arguments are byte-identical and the RAM is equal;
  - `gzip` ≤ the level-9 size and ≤ the `gzip -9n` size;
  - `dtb` is 1,536.
  - Diagnostics: the full report.

**The packed page boots (`tests/pack-boot.test.mjs`, 1 test, needsBuild, 600 s).**
- **K9.** Pack the reference inputs, then run the page context with no `boot` spy.
  - Virtual clock: the fake `Date.now` advances 1 ms per call plus the slept time. The fake timers keep one pending callback and fail on a second (as in LB).
  - The test pumps callbacks until `pre.textContent` ends with `login: ` (guard: 200,000 callbacks).
  - Then it calls the context's `onkeydown` for `r`, `o`, `o`, `t` and `Enter`, with all four modifier flags false and a `preventDefault` spy. The text then ends with `# ` (same guard), and the spy was called 5 times.
  - Diagnostics: wall seconds to login.

**Page (`tests/template.test.mjs`).**
- **P7 no global key (1 test).** After P5's `a` keydown in the vm, the context has no own property `k`. P1 to P6 are unchanged and green.

**Make (`tests/makefile-test.sh`, run by hand in the container).**
- **M1.**
  - `make` (in the container) exits 0. `linux.html` exists, and its size equals the printed `total`.
  - A second `make` gives the same bytes.
  - `make help` lists `all` and `size` with the new descriptions.
- **M2.**
  - `make size` exits non-zero, and its output has a negative `cap margin` (the reference image is over the cap).
  - `make size KERNEL=<a 4,096-byte temp file>` exits 0.

**Must-redden.** Each kill was traced against the named case (shared memory: proc-20260902-must-redden-clause-needs-verified-mutant-attribution).

| Mutant | Killed by | Survives |
| --- | --- | --- |
| unpacker swaps image and dtb | K1 (arguments) | |
| split at n ± 1 | K1 (both arguments) | |
| pack puts the image first, unpacker expects the DTB first | K1 | |
| an ArrayBuffer passed instead of Uint8Arrays | K1 (type; also RAM, since `ram.set` copies nothing) | |
| boot called twice, or before the decode | K1 (count, arguments) | |
| unpacker uses `fetch` of a `data:` URL | K1 (no `fetch` in the context, so no call before the timeout) | |
| DTB and image gzipped as two members | K2 b (ISIZE = 100,003) | K1, if Node's stream accepts members |
| image gzipped, then the whole gzipped again | K2 a; K1 | |
| Node zlib instead of `gzip -9n` | K2b (and K8 on the real Image) | |
| `import { a as b }` deleted silently | K6 c | |
| level below 9 | K8 (c) on the real Image | K2 c on F (sizes may tie) |
| imports or `export` not stripped | K1 (pack fails) | |
| the strip only matches `\n` line ends | K5 b (pack fails or output differs) | K5 a |
| no compile check | K6 b | equivalent if terser itself rejects the duplicate |
| OUT written before validation | K6 (OUT exists) | |
| no `ascii_only` (raw ESC/DEL) | K4 a (`loop.js` keys) | |
| template skeleton rewritten | K4 c | |
| terser `inline_script` off | none today | K4 b (no source string holds `</script`) |
| report row wrong or missing | K3 | |
| `node-runner.js` shipped | K1 (`process` undefined at load) | |
| unminified source shipped | K3 budget (emulator source far above 12,288) | |
| stripped-only, not mangled | Z1 | K3 (about 6.5 KB fits the budget) |
| `disasm.js` shipped | Z1 (about +1.3 KB) | K1 to K9 |
| timestamp in the output | K5 a | K5 a if both runs share a clock tick |
| minifier breaks semantics at run time | K9 | K1 (load only) |
| `k` stays global | P7 | K9 |
| default target still refuses, or `size` passes over the cap | M1, M2 | |

**Planned tests.** K1 to K6, K2b (near-repeat fixture where Node zlib level 9 is clearly worse than `gzip -9n`) and K8: 8. K5 also checks the gzip header (OS byte 3, no time). K9: 1. P7: 1. Nine Node tests, plus the M1 and M2 shell checks.

**Pins.**
- K4 a and b are scans of the build output: Node has no HTML parser, and the properties (byte set, one script element) belong to the shipped file itself.
- K4 c compares against the template, not against a hand-written list.
- The K3 budgets are design.md's rows, as the test-writer rule "add a size check once make size measures the emulator" asks.
- No pin lists files or functions.

**Size and gates**
- **Z1 size (implementer report; reviewer and orchestrator).**
  - Report every row of the report for F and for the reference build, plus `code` with `unpack.js` emptied (which gives the unpacker's own cost).
  - Rework before review if:
    - the unpacker costs more than 230 B;
    - `html + code − emulator` is above 1,650 B (today's parts are 298 + 572 + 484 B);
    - `emulator` is above 4,800 B. The code is unchanged, so an excess means a terser setting is wrong.
- **G1 (orchestrator).**
  - Rebuild the image. In the container, `make test` gives fail 0, and the skip count is unchanged apart from host-only skips.
  - On the host, `node --test tests/pack.test.mjs` skips with the hint.
  - `makefile-test.sh` says all ok.
  - The B1 and LB step counts are unchanged (the Node path is untouched).
- **G2 real browser (orchestrator; required; the built-in-browser skill first).**
  - **G2a from disk.** Run `make` in the container. Open `linux.html` as a `file://` URL, with the network off if the pane allows. It reaches `login:`. Record:
    - the wall seconds from load to `login:` (#37 measured 9.7 to 18.7 s);
    - whether there are console errors (expect none).
  - **G2b.** Log in as root. `uname -a` prints the 6.1.14 line. Typing and Backspace work.
  - **G2c F5.** The page reloads, decodes again and reaches `login:` again, with no errors.
  - **G2d.** If DevTools is available, the Network panel shows only the document. The formal zero-network check is #43.
  - **Fallbacks.**
    - If the pane cannot open `file://`, serve only `linux.html` from a localhost static server and note in m4.md that from-disk moves to #43.
    - If no browser is available, G2 moves to #43 with a note.
    - Either way, M4's done-when still needs it, together with pause and step (#39 onwards).
- **AC-Doc (reviewer).**
  - The `pack.js` and `unpack.js` headers state the pipeline, the layout, the inlining rules and the reserved names.
  - `web/README.md` and `tools/README.md` are updated.
  - The Dockerfile comment says why terser is pinned with a lockfile.

## Out of Scope
- Stage-2 packing: xz, the branch filter, byte-per-char (Milestone 7). The inspector (#39 to #42). Zero-network and cross-browser checks from disk (#43). Our own kernel and DTS (Milestone 5).
- The size candidates (OQ5 to OQ8): raw ESC/DEL, `fromBase64`, the emulator inside the payload, zopfli. Dropping the test-only Bus wrappers (size-candidates #26). `make INSPECTOR=0`.
- Decoding straight into guest RAM (it needs a `machine` API change), loading text, a decode-error display, and splitting the page into several scripts.
- Deferred hardening: a corrupt or truncated payload, and a terser version drift beyond the lockfile.

## Review tier
`standard`: a new build path and Dockerfile layer, a new shipped unpacker, and inlined code that changes scope and strictness.

## Size impact
- **Emulator (12,288 B budget).** The code is unchanged. Estimated at 4.3 KB minified: memory 1,016, cpu 741, rv32i about 1,800, clint 158, uart 105, syscon 73, machine about 400. That is about 35%, and `emulator` is now measured on every build.
- **Page and unpacker (10,240 B budget).** Today term 298 + loop 572 + template 484 B. Added:
  - the unpacker, 150 to 210 B;
  - `k` local, +1 B;
  - escapes, +18 B.

  That is about 1.55 KB in all, about 15%.
- **Payload.** gzip about 1,561,000 B (the Image alone is 1,560,139 at -9, SIZE.md, proc-20261121-compression-ceiling, plus the DTB). base64 is about 2,081,000 B.
- **Total.** About 2,087,000 B, about 1,039,000 over the cap (expected; Milestone 7).
- **Cut first:**
  1. raw ESC/DEL (-18 B, after #43);
  2. `fromBase64` (-20 B, after #43);
  3. dropped base64 padding (0 to 2 B).

  Each needs its AC relaxed first.

## Size tricks
Candidates for the implementer: measure each and keep what pays. The orchestrator logs the ones taken.
- The split as a literal of the DTB length, with the DTB first (4 digits against 7).
- `new Response(u8).body.pipeThrough(...)` instead of `new Blob([u8]).stream()`. `Response.bytes()` instead of `new Uint8Array(await arrayBuffer())`, if Node 24 has it (K1 shows whether it does).
- `Uint8Array.from(atob(s), c => c.charCodeAt())`.
- A `.then` chain instead of `async`.
- terser's `--toplevel`, so the module names (`MemoryAccessError`, `DEFAULT_RAM_SIZE`, and the rest) shrink and unused ones drop.
