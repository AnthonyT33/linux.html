# 0058 Version 3, part 1: a context-mixing payload with our own RISC-V filter (#77)

## Summary
The payload stream X changes. Before, it was raw xz (RISC-V BCJ, then LZMA2, spec 0055). Now it is our own context-mixing (CM) stream over our own word-aligned RISC-V filter. The page decodes it with a new `web/cm.js` (3,100 B or less), which replaces `web/lzma.js` (1,948 B). The byte-per-character layer of spec 0056 is unchanged, except for one lead byte.
- **Encoder.** The new `tools/cm-encode.js` holds the range encoder, the forward filter and `compress`. The model exists once, in `web/cm.js`, and the encoder imports it.
- **Any input round-trips.** If the input holds a word the filter cannot represent, pack codes it without the filter and tells the decoder through a `FILTER` flag (about 7 B), and prints a warning.
- **Report.** The `xz` line becomes `cm`. In-file shares come from one encode: the stream bytes written while each part is coded. "Compressed alone" is CM of each part alone.
- **UX.** A static message sits in the `<pre>`, and the decode waits for one timer so the message can paint (about 30 B).
- **Deleted.** `web/lzma.js`, `tests/lzma.test.mjs` and the xz payload path. Version 2 is rebuilt from tag `v2-372k`.
- **Expected effect.** 372,591 B to about 311.6 KB (310,500 to 313,500 B). Acceptance: `make size CAP=327680` and the boot tests. Decode takes about 8 s in Node (was under 0.3 s) and about 42 MB.
- This spec is about 30 KB, because the encoder, the decoder, the filter and the page contract have to change together.

## Assumptions & Open Questions
1. **Issue #77 not read [ASSUMPTION].** I have no shell. The scope is the dispatch's text. The orchestrator checks #77 against this spec before red.
2. **The research sources are in a temp scratchpad [OPEN, orchestrator, before red].** They are `...\scratchpad\cm\final\`: `cm.js`, `codec.js`, `filter_enc.js`, `unfilter.js`, `mkdec2.js`, `decoder.min.js` and `payload.cm`. A reboot or cleanup can delete them. Copy them somewhere durable (outside the repo, or `docs/notes/cm/`) before the implementer runs. What the implementer ports:
   - the model, from `cm.js`;
   - the coder, from `codec.js` and mkdec2's `U`;
   - the forward filter, variant `hA0` of `filter_enc.js` (no LUI);
   - the inverse filter, from `unfilter.js`.
3. **D1: one model copy, in `web/cm.js` [decision; differs from the dispatch].** The dispatch moves `cm.js` into `tools/`. But the encoder and decoder must run the same model bit for bit. Two copies would drift without any warning and corrupt the page. So the model ships in `web/cm.js` (readable, commented, the page's code), and `tools/cm-encode.js` imports it. Only encoder-only code lives in `tools/`. It goes there and not in `scripts/` because `scripts/` holds agent tooling that is stripped from history before the repo goes public, while `tools/` is build tooling that produces what ships.
4. **D2: the filter is total, through a fallback [decision].** The research filter cannot represent one case: an unpaired `auipc x2` word at a scanned position. The encoder asserts against it.
   - **Fail loudly** costs 0 B, but it breaks real inputs. Fixture F's 40 KB of noise has about 2.4 such words expected, fixture A's noise about 30. The 3.5 MB reference Image, which has a root filesystem, has not been checked. Any future kernel could also hit it.
   - **An xz-style swap** (special forms swapped with real-pair forms) is total in-band, but costs about 60 to 100 B of decoder.
   - **Chosen:** `compress` codes the input unfiltered and reports `f = 0`, pack writes `FILTER` = 0, and the decoder skips the inverse. This costs about 7 B, and every input round-trips.
   - The fallback costs compression, so pack prints one line to stderr naming the filter. G1 requires that line to be absent for our kernel. If our kernel ever needs the fallback, the follow-up is the xz-style swap (goes to `size-candidates.md`).
5. **D3: delete, don't flag [decision].** `web/lzma.js`, `tests/lzma.test.mjs`, the `xz` helper in `pack.js`, and `xzC1`/`unxz`/`needsXz` in `tests/pack-page.mjs` all go. v2 is rebuilt from its tag. The container keeps xz 5.8.1 for two things: `tools/compress-experiment.sh`, and CM4's xz yardstick, which keeps `xz`, `C1` and `needsXzBuild` in pack-page.
6. **D4: how the report attributes bytes [decision].** Re-running CM on each part for 0053's marginal split would cost two extra full encodes, about 15 s per build. Instead, the one payload encode records how many stream bytes it has written at each part boundary (`at`, below).
   - In-file shares are those counts, scaled to B. They are exact within the coder's lag of 4 B or less, and they are the bits really spent on each part, in context.
   - "Compressed alone" is `compress(part)` length, an estimate of the part on its own, as today.
   - This needs one extra full encode: the kernel without the archive.
7. **D5: show a message during the decode [decision].** The page is blank for the decode: about 8 s here, and G4 guesses 15 to 30 s on a slow laptop.
   - The fix: put static text in the template's `<pre>`, and have the unpacker run the decode from one `setTimeout`. An inline script's synchronous work blocks the first paint, so text in the HTML alone would not show.
   - The delay is 16 to 99 ms. 0 ms can run before the first frame. G3 confirms the message shows.
   - The first `show()` replaces `pre.textContent`, so the message disappears at the first batch with no extra code.
   - Cost: about 12 B of text and about 17 B of timer. Worth it: without it the page looks broken.
8. **Firefox's slow-script warning [OPEN, G3/G4].** From memory, `dom.max_script_run_time` defaults to 10 s [ASSUMPTION]. A 15 to 30 s decode on a slow laptop would probably show the bar, and pressing Stop kills the boot.
   - Not handled here (pre-launch, measure first).
   - Trigger for a follow-up slice: the bar appears in G3 or G4, or the decode takes more than 30 s. That slice would decode in chunks across timers, at about 40 to 80 B, which also allows a progress figure.
9. **The model is tuned on the v2 Image (not held out).** Any kernel change can lose part of the 17% gain over xz. G1 re-measures every kernel slice, and re-tuning is a separate lever.
10. **Encode speed is about the same as decode [ASSUMPTION]** (CM is symmetric).
    - Our build: payload plus kernel-alone, about 16 s (xz took about 4 s).
    - `make test`: about 3 more minutes, because K8 and PB each pack and decode the 3.5 MB reference (about 8 s/MB each way). The test-writer may share one reference pack between them.
11. **Orchestrator follow-ups.**
    - PROJECT.md vocabulary: add "Stage 3 packing: CM + own RISC-V filter + byte-per-char text".
    - `docs/size-tricks.md`: replace the xz entry.
    - 0056 OQ3 (HTTP charset) and OQ6 (Safari) still stand.
12. **The spec's path [hook].** The write hook blocked the m5 worktree path, so this file is in the main checkout, at `docs/specs/0058-cm-payload.md`. The orchestrator copies it into the worktree (branch m7; the latest spec there is 0057).

## Data Model Delta
There is no persistent data, access control or audit trail, and PROJECT.md names no pin registry or baselined unit.
- **Trust boundary.** Every input is a local build artifact. pack writes n, f and X, and the decoder trusts them.
  - Corrupt or truncated input has one required behaviour: the decode ends, and it either throws or returns exactly n bytes (T1).
  - The work is O(n) whatever the stream holds, because a missing input byte reads as 0.
- **Integrity across values.** These must agree:
  - `LENGTH` = |DTB| + |Image|;
  - `SPLIT` = |DTB|;
  - `FILTER` = the f that `compress` returned for this X.
  A mismatch decodes garbage. K1 (f = 1) and E1 (f = 0) cover both flag values.
- **Atomicity.** Unchanged: OUT is written once, last.

### The filter W (normative; a port of research `hA0`)
- **Layout.** x has n bytes. w_k is LE32 at offset i = 4k. All arithmetic is mod 2^32, and `sext12` sign-extends 12 bits.
- **Scan.** k = 0, 1, ... while i + 8 <= n. So the last whole word, and the n mod 4 trailing bytes, are never examined.
- **JAL.** When (w & 0x7F) = 0x6F and (rd & 0x1B) = 1 (rd = (w >> 7) & 31, so rd is x1 or x5):
  - a = ((J-immediate + i) mod 2^21) >> 1;
  - w becomes (w & 0xFFF) | (a >> 16 & 15) << 12 | (a >> 8 & 255) << 16 | (a & 255) << 24;
  - advance 1 word.
- **AUIPC.** When (w & 0x7F) = 0x17, let w2 = w_{k+1}.
  - If rd != 0, rd = (w2 >> 15) & 31, and (w2 & 3) = 3:
    - addr = (w & 0xFFFFF000) + sext12(w2 >>> 20) + i;
    - w becomes 0x117 | (w2 << 12);
    - w_{k+1} becomes BE32(addr);
    - advance 2 words.
  - Otherwise, if rd = 2, the input is **ambiguous** and W(x) is undefined.
  - Otherwise, advance 1 word.
- **Any other word:** advance 1.
- **Inverse (decoder, only when f = 1).** Same scan and bound, over y.
  - The JAL test holds: m = (a * 2 - i) mod 2^21 goes back into the J-immediate, and the low 12 bits are kept. Advance 1.
  - (w & 0xFFF) = 0x117:
    - a = BE32(i + 4) - i, lo = sext12(a);
    - w becomes 0x17 | (w >>> 27) << 7 | (a - lo);
    - w_{k+1} becomes (w >>> 12) | lo << 20;
    - advance 2.
  - Otherwise advance 1.
- **Why this is a bijection when W(x) is defined.**
  - A converted JAL keeps its low 12 bits, so the inverse sees the same JAL test.
  - Every converted pair starts with 0x117, and no unconverted scanned word has 0x117: that would be an unpaired `auipc x2`, which is excluded.
  - Pairs skip their second word on both sides, so both scans visit the same words.

### Coder and model (normative)
- **Coder.** A 32-bit binary arithmetic coder, as in research `codec.js`.
  - Start with a = 0 and b = 2^32 - 1. The decoder reads x as the first 4 bytes, big-endian.
  - Per bit, with p = P(1) from the model: m = a + floor((b - a) * p). A 1 sets b = m, and a 0 sets a = m + 1 (the decoder decodes a 1 when x <= m).
  - While a and b share their top byte, shift out a byte (the decoder shifts in a byte).
  - The encoder ends with one byte, (a >>> 24) + 1, then drops trailing zero bytes. The decoder reads every byte past the end as 0.
  - Empty input gives the stream `01`.
- **Model.** The research model, ported with the same contexts and constants. The implementer may reshape the code for size, as long as G1's stream bound holds.
  - The model is defined only by IEEE-754 double operations that ECMAScript fixes bit for bit: `+ - * /`, `Math.floor/min/max/abs/round/imul`, integer ops and typed-array stores. None of the implementation-approximated functions (exp, log*, pow, `**`, trig, cbrt, hypot) is used, and neither is Math.random or a clock. This is what makes V8, SpiderMonkey and JavaScriptCore decode the same bytes.
  - Every table is fresh for each call.
  - The tables take about 42 MB: a 2^23-slot Int32Array plus two 2^20 match tables.
  - Any n works, including n not a multiple of 4. Word views need a padded buffer, and that is the implementer's choice.

### Module API
- **`web/cm.js`** (inlined before `web/unpack.js`). It exports:
  - `uncm(d, n, f)`, which returns a Uint8Array of length n: the CM decode of the Uint8Array d, then the inverse filter if f is truthy;
  - the model, under a name of the implementer's choice, which `tools/cm-encode.js` imports.
  The inlining rules of 0055 apply: no imports, names unique among top-level names, and not `t`, `p`, `show` or `boot`. Readable source, and comments say why: the context list, the coder, the filter, and determinism.
- **`tools/cm-encode.js`** (Node only, not shipped). It exports:
  - `filter(x)`, which returns W(x) as a new Uint8Array, or undefined when x is ambiguous;
  - `encode(y, points = [])`, which returns `{ stream, at }`, where `at[j]` is the number of stream bytes written once every bit of the first `points[j]` input bytes has been coded (before the final byte);
  - `compress(x, points = [])`, which returns `{ stream, f, at }`: f = 1 and `encode(filter(x))` when that is defined, otherwise f = 0 and `encode(x)`.
  - The `at` marks never change `stream`.
  - The header says why the file is in `tools/` and why the model is imported.

### Page contract (changes to 0056; the rest stands)
- **X** = `compress(DTB then Image).stream`.
- **B** = the byte 0x01, then E(X). The lead byte exists because netcheck skips a comment only when its first character is not printable, and X[0] can now be any value. 0x01 is not an escape hazard. The unpacker's slice start moves from 5 to 6, which costs 0 B.
- **Placeholders.** Pack replaces `SPLIT`, `LENGTH` (= n) and `FILTER` (0 or 1) with decimal literals in the minified code, all before PAYLOAD is inserted. PAYLOAD's replacement keeps its shape. No other text in the script may contain these names.
- **Unpacker.** At load it calls `setTimeout` once, with a delay of 16 to 99 ms. The callback:
  - reads B back through the function's source text;
  - unescapes and maps it (0056);
  - calls `uncm(bytes, LENGTH, FILTER)`;
  - calls `boot(p.slice(SPLIT), p.slice(0, SPLIT))` once.
  It assigns no reserved global.
- **Template.** `<pre></pre>` becomes `<pre>MSG</pre>`. MSG is 1 to 32 printable ASCII bytes with no `<`, `>` or `&`. "Unpacking..." is suggested; the owner may reword it. Nothing else changes.
- **Pack stderr.** When f = 0, pack writes one line containing `filter` and still exits 0. When f = 1, it writes nothing about the filter.

### Report (changes to 0053/0056)
- **Label lines.** `cm` replaces `xz`, in the same position, and is |X|. `payload` is |B|, lead byte included. Everything else is unchanged.
- **In file.** Pack compresses with points [|DTB|], plus [|DTB| + at, |DTB| + at + |cpio|] when the archive occurs in the Image. G = |X|, and these are the at values:
  - DTB = round(at0 * B / G);
  - programs = round((at2 - at1) * B / G);
  - kernel = B - DTB - programs.
- **Compressed alone.**
  - kernel: `compress` of the Image with the archive cut out, or of the whole Image when there is no archive;
  - programs: `compress` of the cpio;
  - dtb: `compress` of the DTB;
  - emulator and inspector: `compress` of their minified text;
  - page and unpacker: `-`.
- The header comment says these figures are estimates (lag of 4 B or less, and parts alone).

### Files
| File | Change | Owner |
| --- | --- | --- |
| `web/cm.js` (new) | Model, coder (decode side), inverse filter, `uncm`. | implementer |
| `tools/cm-encode.js` (new) | `filter`, `encode`, `compress`. | implementer |
| `web/lzma.js` | Deleted. | implementer |
| `tools/pack.js` | Inline `web/cm` in place of `web/lzma`; `compress` for the payload and for every figure; `LENGTH`/`FILTER`; the lead byte; the stderr line; the `cm` label; the mark-based shares. The header is rewritten (pipeline, why CM, why the fallback, the attribution). | implementer |
| `web/unpack.js` | The timer, slice 6, the `uncm` call. Header updated. | implementer |
| `web/template.html` | MSG in the `<pre>`. | implementer |
| `tools/README.md`, `web/README.md`, `README.md` | Payload, script order, decode time and memory, the message. | implementer |
| `tests/cm.test.mjs` (new) | CM1-CM5, W1-W5, T1, D1, D2, M1, S1. | test-writer |
| `tests/lzma.test.mjs` | Deleted. | test-writer |
| `tests/pack-page.mjs` | Drop `xzC1`, `unxz`, `needsXz`; `needsTerser`/`needsBuild` no longer want xz. `LABELS` `xz` -> `cm`. `payloadOf` checks B[0] = 0x01 and unescapes B[1..]. Fixture F is sanitized (below). Fixture A becomes 512 KiB of noise (below). `roundTrip` fires pending callbacks until `boot` is called. `openPage` seeds the stub pre with the file's static `<pre>` text, as a browser shows it. | test-writer |
| `tests/pack.test.mjs`, `tests/text-payload.test.mjs`, `tests/size-report.test.mjs`, `tests/pack-boot.test.mjs`, `tests/README.md` | ACs below. `tree()` also copies `tools/cm-encode.js`. | test-writer |
| `docs/SIZE.md`, `docs/size-tricks.md`, `docs/notes/size-candidates.md`, `docs/notes/m7.md` | Change row, technique entry, declined and deferred ideas (OQ4, OQ8, out of scope), gate records. | orchestrator |
| `tools/netcheck.js`, `emulator/`, `web/term.js`, `web/loop.js`, `Makefile`, `Dockerfile`, `tools/compress-experiment.sh` | Unchanged. | - |

**Fixtures.**
- **F (sanitized).** Every 4-byte-aligned word of DTB-then-image whose low 12 bits are 0x117 has its first byte changed. So W is defined, and the noise still holds JAL x1/x5-looking words, so W changes bytes.
- **A.** The F tree, plus 524,288 B of seeded noise (no hazard blocks; X is pseudo-random).

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Common rules.**
- "Round-trips" (cm tests) means: with c = `compress(x)`, `uncm(c.stream, x.length, c.f)` is a Uint8Array (checked by tag) of x's length and bytes.
- "Raw round-trips" means `uncm(encode(x).stream, x.length, 0)` equals x.
- "Converted" or "kept" is a precondition on `filter(x)` against x over the case's bytes.
- Fixtures are seeded. Pack tests use `needsTerser` or `needsBuild`, and page round-trips use 0056's `roundTrip`.

**Codec (`tests/cm.test.mjs`)**

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| CM1 | GIVEN: empty; [0x00]; [0xFF]; seeded inputs of length 2, 3, 5, 6 and 7; the 256 values ascending; 4,097 seeded bytes. THEN each raw-round-trips and round-trips, and empty input gives a stream of exactly `01`. | 1 |
| CM2 | GIVEN 300,000 zeros, 300 x 0xAA, "ab" x 50,000, 0x01, then a 70,000 B noise block twice. THEN it raw-round-trips and round-trips, and the stream length is printed. | 1 |
| CM3 | GIVEN 65,536 B of noise. Precondition: `compress(x).f` = 0 (it holds an ambiguous word). THEN it raw-round-trips and round-trips. | 1 |
| CM4 | GIVEN the first 262,144 B of `build/ref/Image` (`needsXzBuild`). Precondition: `filter(x)` is defined and differs from x in at least 1,000 bytes. If not, the test-writer moves the window and records why. THEN it round-trips, the decode takes 10 s or less, and \|stream\| <= 0.95 x \|xz C1 of x\|. Both sizes and the time are printed. | 1 |
| CM5 | GIVEN `build/kernel/Image`; without it the test is skipped with the hint `make kernel`, in the container too. Precondition: f = 1. THEN it round-trips, the decode takes 20 s or less, and \|stream\| and the time are printed. | 1 |

**Filter (`tests/cm.test.mjs`).** Unless stated, each case sits in a 4 KiB zero buffer at a 4-aligned offset other than 0. Each case asserts its precondition, then `compress(x).f` = 1, then the buffer round-trips.

| AC | Cases | Tests |
| --- | --- | --- |
| W1 | JAL. Converted: rd = x1 forward; rd = x5 backward; rd = x1 at i = 16 with offset -0x1000 (the target wraps below 0). Across these three, every immediate bit 1-20 is 1 in one case and 0 in another. Kept: rd = x0, x3, x9 and x17 (each fails the 0x1B mask on another bit). A JAL x1 at an offset of 2 mod 4 is kept (the scan is word-aligned). | 1 |
| W2 | AUIPC. Converted: A1 x5 + ADDI x5; A2 x10 + JALR x1, -4(x10); A3 x6 + LW with imm 0x7FF and with -2048 (two cases); A4 x2 + ADDI x2, x2. Kept: A5 x5 then a word with rs1 = x6; A6 x5 then rs1 = x5 with low bits 00, 01 and 10 (three cases); A7 x0 then rs1 = x0 with low bits 11. A8: AUIPC x5 kept, then a JAL x1 at the next word, converted. A9a: a pair whose w2 is a JAL x1 word with rs1 bits = rd, converted as a pair (output at i+4 = BE32(addr)). A9b: two pairs, one whose BE32(addr) reads as a JAL x1 word and one where it reads as a 0x117 word, both converted, and the word at i+8 handled as a fresh word (a JAL x1 there is converted). | 1 |
| W3 | Edges, for n = 4,096 + r with r in {0, 1, 2, 3}: a pair at 4*floor(n/4) - 8 is converted; a JAL x1 at 4*floor(n/4) - 4 is kept; r trailing bytes `EF 00 ..` are kept. Plus n = 7 (nothing scanned) and n = 8 with a pair at 0 (converted). | 1 |
| W4 | Ambiguity. (a) an unpaired `auipc x2` (next rs1 = x6) at a scanned offset; (b) `auipc x2` then rs1 = x2 with low bits 01. For both, `filter` is undefined, `compress(x).f` = 0, and x round-trips. (c) `auipc x2` at the last whole word; (d) `auipc x2` as the w2 of a pair. For both, `filter` is defined, f = 1, and x round-trips. | 1 |
| W5 | Dense: three seeds of 64 KiB, word slots of AUIPC (rd from x0, x5 and random; x2 only when paired), pair-shaped words, JALs with random rd, low-bits-11 words and random halfwords; any unpaired `auipc x2` at a scanned word is rewritten. Precondition: `filter` is defined and changes at least 1,000 bytes. THEN each round-trips. | 1 |

**Failure, determinism, memory and size (`tests/cm.test.mjs`)**

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| T1 | GIVEN S = `compress(R).stream`, with R = 50,000 B of text, 20,000 B of noise and 50,000 B of other text, N = \|S\|. WHEN `uncm` runs on S cut to k for k in {0, 1, 2, 4, floor(N/2), N-1} (n = \|R\|, f from compress), on S with byte floor(N/2) flipped, and as `uncm(empty, 100000, 1)`. THEN each call either throws or returns a Uint8Array of exactly n bytes. The test's 60 s timeout is the no-hang bound. | 1 (8 cases) |
| D1 | GIVEN fixtures a (CM2) and b (W5 seed 1) in one process. THEN `compress(a)` twice gives identical streams. Encoding a, encoding b, decoding a and decoding b in that order gives a and b. Decoding a again gives the same bytes. | 1 |
| D2 | GIVEN `web/cm.js` minified as in S1. THEN the text contains none of `Math.` followed by exp, expm1, log, log1p, log2, log10, pow, sin, cos, tan, asin, acos, atan, atan2, sinh, cosh, tanh, asinh, acosh, atanh, cbrt, hypot or random; no `**`; no `Date`; no `performance`. | 1 |
| M1 | GIVEN two child `node` processes that import `web/cm.js`. One decodes a 65,536 B stream (n = 65,536). The other decodes n = 0. Each prints `process.resourceUsage().maxRSS`. THEN the difference is 64 MiB or less, and it is printed (expected about 42 MB). | 1 |
| S1 | GIVEN `web/cm.js` minified alone with pack's options plus `top_retain` of its exports. THEN it is 3,100 B or less, printed. Going over needs the owner's sign-off, recorded here. | 1 |

**Packer and page (existing numbering)**

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| K1 | GIVEN F (sanitized). Precondition: `compress(DTB then image).f` = 1. THEN pack's stderr does not contain `filter`, and the page round-trips. | 1 |
| K2 | GIVEN F packed. THEN in `payloadOf(OUT)`, B[0] = 0x01, X equals `compress(DTB then image).stream` byte for byte, and `uncm(X, n, 1)` equals DTB then image. | 1 |
| K3 | As today, with `cm` = \|X\| in place of `xz` and `payload` = \|B\|. `html + code + payload = total`, and page and unpacker is 10,240 B or less. | 1 |
| K5, K6 | Unchanged assertions. `tree()` also copies `tools/cm-encode.js`. | 2 |
| K8 | GIVEN the reference Image and DTB. THEN they round-trip, (\|B\| - 1 - \|X\|) / \|X\| < 1%, netcheck is empty, and f and \|X\| are printed. | 1 |
| E1 | GIVEN fixture A. Preconditions on X = `compress(DTB then image).stream`: f = 0; X holds every byte value and each of `</`, `<!`, `*/`, CR, CR LF, `$&`, `` $` `` and `$'`. THEN pack exits 0, its stderr contains `filter`, its own netcheck is clean, and the page round-trips. | 1 |
| E2 | Unchanged, except that the first comment is at least \|`compress(...).stream`\| + 1 B long and its first body byte is 0x01. | 1 |
| E3 | GIVEN A packed. THEN `payloadOf(OUT).X` equals `compress(A).stream`, and \|B\| <= 1 + \|X\| + escapes (0056's count). The overhead is printed. | 1 |
| E5, N7, N10 | Unchanged. | existing |
| S2 | `web/unpack.js` minified alone is 340 B or less (the timer and the two placeholders), printed. | 1 |
| U1 | GIVEN F packed. THEN OUT holds one `<pre>`, and its content up to `</pre>` is 1 to 32 printable ASCII bytes with no `<`, `>` or `&`. | 1 |
| U2 | GIVEN F packed, opened with the boot spy. THEN right after load, boot has not been called and exactly one callback is pending, with a delay of 16 to 99 ms. After `page.fire()`, boot has been called once with the right arrays. | 1 |
| PB | `tests/pack-boot.test.mjs` boots the reference to `~ # ` as today, through the deferral and the seeded pre. New: once `login: ` shows, the pre text does not contain MSG. | 1 (existing) |
| R1-R7 | R1: `LABELS` with `cm`. R2 and R5: unchanged. R3: in-file dtb, programs and kernel follow the mark formula, with `at` from `compress(DTB then IMAGE, [\|DTB\|, \|DTB\| + AT, \|DTB\| + AT + \|A\|])`. Preconditions: the fixture's mark-based dtb or programs share differs from 0053's marginal one under `compress` lengths, and rounding each share separately misses B. R4: compressed alone = `compress(...)` length of CUT, A and DTB. R6: kernel alone = `compress(IMAGE)` length, and kernel file = B - round(at0 * B / G). R7: unchanged (OUT is identical with and without the archive, so the marks do not change the stream). | 7 |

**Gates**
- **G1 (orchestrator).** `make size CAP=327680` exits 0, with the total expected at 310,500 to 313,500 B. Recorded: the `cm` line, which must be 299,000 B or less (research: 298,415 B), no filter line on stderr, the page-and-unpacker row, and the S1 and S2 sizes. `make test` gives fail 0. `node tools/netcheck.js linux.html` is clean.
- **G2 (orchestrator).** After `make kernel`: `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` passes. Its exact `'# '` check also proves MSG is cleared. CM5 runs, and its time is recorded.
- **G3 (owner, from disk, network off).** Chrome, Firefox, the built-in Chromium, and Safari if a device exists. In each: MSG is visible during the decode, the page boots to `~ # `, and `echo ok` works. Record:
  - the decode time, from a devtools `performance.now()` probe (not shipped);
  - peak memory;
  - whether Firefox shows a slow-script bar (OQ8).
- **G4 (owner).** Decode time on a slow laptop. Guess: 15 to 30 s on a 2015-era dual-core machine, and Firefox 1.2 to 2x Chrome. Above 30 s, or a slow-script bar, triggers the chunked-decode follow-up.

**Must-redden.** Each mutant is traced to a case in its own AC (shared memory proc-20260902-must-redden-clause-needs-verified-mutant-attribution).
- The model is shared, so a model mutant keeps every round trip working. Such mutants are caught only by compression bounds: CM4's xz yardstick, and G1.
- The same holds for a filter mutation made identically on both sides. A one-sided filter mutant breaks the round trip, or the encoder's precondition.

| Mutant | Killed by | Survives / note |
| --- | --- | --- |
| no padding for n mod 4 != 0 (word view throws) | CM1 lengths 1-7 | 0, 4 |
| missing bytes not read as 0 (throw or NaN) | CM1 empty (stream `01`, 4 reads) | |
| decoder decodes a 1 when x < m | CM1 ascending, CM2 | |
| final byte not written, or zeros not dropped | CM1 empty (`01` exact) | longer streams decode either way |
| model state at module scope | D1 second compress, interleaved decode | |
| un-filter skipped when f = 1 | W1 J1, W2 A1, K1 | |
| un-filter applied when f = 0 | CM3 (JAL-like noise words), W4 (a), E1 | |
| compress always f = 1 | W4 (a)/(b), CM3 precondition | |
| compress always f = 0 | W1-W3 (f = 1 asserted), K1 precondition | |
| encoder: no ambiguity check | W4 (a) (f precondition; the decoder mis-converts) | |
| encoder: ambiguity also for a paired or unscanned x2 | W4 (c), (d), W2 A4 | |
| JAL mask x1 only, either side | W1 rd = x5 | |
| JAL mask admits x3/x9/x17 (encoder) | W1 kept cases (each mask bit) | |
| scan step 2 bytes, or a halfword JAL | W1 offset 2 mod 4 (kept) | |
| JAL `+ i` dropped (one side) | W1 J1 (i != 0); wrap case | both sides: G1 |
| pair: rs1 = rd not checked | W2 A5 | |
| pair: low bits not checked (encoder) | W2 A6 (kept precondition) | round trip still works |
| pair allowed for rd = x0 | W2 A7 | |
| decoder marker test on opcode only | W2 A5 (unpaired x5 rewritten) | |
| decoder does not skip w2 | W2 A9a | |
| encoder does not skip w2 | W2 A9b (JAL-looking BE32(addr) converted again) | |
| non-pair advances 2 | W2 A8 (JAL at the next word kept) | |
| sext12 dropped (one side) | W2 A3 -2048, A2 | both sides: G1 |
| LE in place of BE32 (one side) | W2 A1 | |
| scan bound i + 4 <= n (either side) | W3 JAL at the last whole word | |
| bound over ceil(n/4) words | W3 r in {1, 2, 3} | |
| decode bounded by the input, not n | T1 k = 0 (length) | |
| implementation-approximated Math in the model | D2 | |
| table doubled to 2^24 | M1 | |
| decoder bloat | S1, S2 | |
| no lead byte (slice 6 eats X[0]) | K2 B[0], K1 | |
| printable lead | K2, E2 | |
| `LENGTH` = image length only | K1, K2 | |
| `FILTER` constant 1 / 0 | E1 / K1 | |
| placeholders replaced after PAYLOAD | none (random X never holds the names) | reviewer: order unchanged |
| synchronous decode, or delay 0 | U2 | |
| MSG missing | U1 | |
| MSG not cleared | PB, G2 | |
| marginal (re-encode) shares kept | R3 (precondition) | |
| programs = at2 only | R3 | |
| kernel alone = whole Image when an archive exists | R4 | |
| marks change the stream | R7 | |
| label still `xz` | R1, K3 | |
| escape `/` only before lowercase `script`; `$1`/`$$` | none now (X is random) | 0056 code unchanged; reviewer checks the escape and insertion lines are untouched |

**Planned tests.**
- New: 15 in `cm.test.mjs`, plus U1 and U2.
- Reworked: K1, K2, K3, K5, K6, K8, E1, E2, E3, S2, R1, R3, R4, R6.
- Unchanged in code: R2, R5, R7, E5, N7, N10.
- PB: one added assertion.
- Deleted: the 14 tests of `lzma.test.mjs`.

**Pins.**
- D2: cross-engine numeric divergence cannot be observed in one engine; G3 is the behavioural check.
- U1: the paint happens only in a real browser, and the vm has no renderer.
- E2 as in 0056.
- S1, S2 and M1 are bounds, and CM4's is a bound against xz, not a structure.

## Out of Scope
- Chunked or Worker decode, and a progress figure (OQ8 trigger).
- Re-tuning the model per build, LUI pairs (`hL`), and a C-extension-aware filter.
- An xz-style total filter (only if the fallback ever hits our kernel).
- The decoder's behaviour on text pack did not write, beyond T1.
- HTTP hosting (0056 OQ3).
- Kernel changes and `tools/compress-experiment.sh`.

## Review tier
`standard`: it replaces the shipped decode path, the packer's write path and the report, and adds a size-critical module.

## Size impact
- **Stream.**
  - CM over the filtered v2 payload is 298,415 B, against 359,902 B for xz: -61,487 B.
  - Escapes at 0.78% are about 2,330 B (was about 2,810).
  - Plus 1 lead byte.
  - B is about 300,750 B.
- **Code.**
  - `web/cm.js` is about 2,850 to 3,100 B (S1), replacing `web/lzma.js` at 1,948 B: about +950 B.
  - unpack, the placeholder digits and MSG add about +50 B.
  - The page-and-unpacker row grows by about 1 KB, against its 10,240 B budget.
  - Emulator budget: 0 B of 12,288 (0%).
- **Total.** About 311.6 KB (310,500 to 313,500 B), down from 372,591: about 61 KB saved, and about 16 KB under 327,680.
- **Runtime.**
  - Decode about 8 s in Node and in Chromium (was under 0.3 s); G4 guesses 15 to 30 s on a slow laptop.
  - Memory about 42 MB.
  - Build about +12 to 16 s; `make test` about +3 min.
- **Cut first if S1 or G1 is tight:**
  1. the 2-way slot choice in the hash table (bytes, and a small loss in compression);
  2. context 15 or the third mixer weight set (measure the compression cost);
  3. the fallback flag (about -7 B; the filter then fails loudly, and F and A need sanitizing).
