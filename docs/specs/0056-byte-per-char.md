# 0056 Stage 2, part 2: byte-per-character payload in a windows-1252 page (#76, #65)

## Summary
The payload stops being base64. The raw xz stream X (chain C1, spec 0055, unchanged) is written into the file one byte per character, inside a JS block comment, in a page declared `windows-1252`. The page gets the comment's text back through the function source text (`Function.prototype.toString`), undoes a 2-value escape, and maps each character back to its byte through a 32-to-33-byte reverse table that is itself written as raw bytes.
- **Expected effect.** The file goes from 539,460 B to about 410.3 KB (409,500 to 411,500 B). That is about 114 KB under 524,288 and about 129 KB saved. The escape overhead is about 0.78% of X (about 3.1 KB). The decoder grows by about 130 to 170 B.
- **Touched.** `tools/pack.js` (emits it), `web/unpack.js` (reads it), `web/template.html` (the charset), `tools/netcheck.js` (the payload rule), and the test helpers (a browser-decoding simulation and a payload oracle).
- The spec runs to about 24 KB because the HTML/JS hazard analysis is the whole point of the slice.

## Assumptions & Open Questions
1. **Issue #65 not read [ASSUMPTION].** I have no shell, so `gh issue view 65` was not run. The scope is the dispatch's text. The orchestrator checks #65 against this spec before red.
2. **Label `l1` [decision, verify in G2].** `l1` is the shortest WHATWG label for windows-1252 (2 B, against 5 for `utf-8`, a 3 B saving). If any browser in G2 does not honour it, use `latin1` (+4 B). No test pins the label: E2 only requires that it resolves to windows-1252.
3. **Served over HTTP: this breaks [OPEN, owner, for M8].** An HTTP `Content-Type: ...; charset=utf-8` header overrides the meta. GitHub Pages sends one for `.html`, so the page would decode as UTF-8 and fail. From disk (the product's primary mode) nothing overrides the meta. Publishing (M8) needs one of these:
   - a host that sends no charset, or sends `windows-1252`;
   - download-only distribution;
   - an explicit decision to accept the risk.
   This is not part of this slice. It is recorded here so that M8 does not discover it.
4. **Two platform behaviours this relies on (decision, verified by G2).** Both are fully specified, not quirks.
   - (a) The HTML tokenizer turns NUL into U+FFFD in script data. This saves escaping NUL (about 1.55 KB).
   - (b) `Function.prototype.toString` returns the exact source text (ES2019). This lets the payload sit in a comment.
   - The real kernel payload holds about 1,550 NULs, and every byte value hundreds of times. So a boot to the shell in G2 proves (a), (b), the label, and the decoding of all 256 bytes in that browser.
   - If (b) fails anywhere, the fallback is a template literal: one more escaped value, +1.55 KB. It is in the escape-cost table below.
5. **Node fidelity [VERIFY at red, by E5].** The simulation uses the test's own windows-1252 table, typed from the WHATWG index. E5 also cross-checks Node's `TextDecoder` for the file's label against that table. If E5 fails only because of the container's Node, for example an ICU build or a latin1 fast-path bug, the orchestrator decides whether to mark the cross-check as a skip with a note. The simulation does not depend on it.
6. **Safari [OPEN].** The owner works on Windows. G2's Safari run needs a Mac or iOS device. If none is available, record it as untested in `docs/notes/m7.md`. Do not block on it.
7. **The report label is renamed `base64` -> `payload` [decision].** `payload` is |B|, the comment body. The table's in-file payload shares scale by it. `makefile-test.sh` greps only `total`/`cap margin` (0055 OQ6).
8. **Deferred size ideas** (orchestrator: `docs/notes/size-candidates.md`):
   - Pick the escape lead, or an additive byte key, per build to hit the rarest values: about 100 to 300 B on near-uniform data, and it costs decoder bytes.
   - base-255 coding: about 0.14% overhead, but it needs big-number code.

## Data Model Delta
There is no persistent data, access control or audit trail, and PROJECT.md names no pin registry or baselined unit.
- **Trust boundary.** Every input is a local build artifact. The decoder trusts the text that pack wrote. The only failure behaviour is 0055's (unlzma throws on truncation).
- **Atomicity.** Unchanged: OUT is written once, after every measurement and both netcheck calls.

### Encoding decision (why windows-1252, and why a comment)
- **The label.** Under the WHATWG Encoding standard, which Chrome, Firefox and Safari implement, every windows-1252 label maps to one decoder: `l1`, `latin1`, `iso-8859-1`, `ascii`, `us-ascii`, `cp1252`, `windows-1252`. That decoder turns each of the 256 bytes into a distinct code point, with no U+FFFD:
  - 0x00-0x7F and 0xA0-0xFF are identity;
  - 0x81, 0x8D, 0x8F, 0x90 and 0x9D map to U+0081, U+008D, U+008F, U+0090 and U+009D;
  - the other 27 bytes of 0x80-0x9F map to typographic code points (0x80 is U+20AC).
- **No label gives identity Latin-1.** `x-user-defined`, which would, is forced to windows-1252 for documents by HTML's prescan.
- **Other single-byte charsets are worse.** ISO-8859-2 to -16 and windows-1250/1251/1254 and up need 96-entry tables. ISO-8859-3/6/7/8 and windows-874/1253/1255 have holes that decode to U+FFFD.
- **UTF-16** doubles the roughly 9.7 KB of code and has surrogate holes.
- So the decoder needs a reverse table only for 0x80-0x9F, plus U+FFFD for NUL.

| Container (all in a windows-1252 page) | Values that need an escape | Overhead on X | Decoder |
| --- | --- | --- | --- |
| JS `"..."` literal | `\`, `"`, LF, CR (NUL becomes U+FFFD) | 4/256, about 1.56% | JS unescapes |
| JS template literal | `\`, backtick, CR (plus rare `${`) | 3/256, about 1.17% | JS unescapes |
| **Block comment, read through the function source text, escape lead `*`** | **CR, `*`** (plus rare `</` and `<!`) | **2/256, about 0.78%** | its own unescape (about 50 B) |
| `<script type=x>` data block or `<plaintext>`, read from the DOM | CR, the lead | 2/256 | a DOM read, a second element or onload; rejected (same overhead, more code, and the page is no longer one script) |

The chosen row saves about 1.5 KB net over the template literal. The lead `*` also removes the comment's own hazard, `*/`.

### HTML and JS hazards, and how each is handled
| Hazard | Rule |
| --- | --- |
| BOM sniffing (EF BB BF, FE FF, FF FE) | The file starts with `<!doctype`. E2(a). |
| Meta must be inside the first 1024 bytes | `<meta charset=l1>` stays at byte 15, before any byte >= 0x80. E2(b). |
| NUL becomes U+FFFD in script data | Not escaped. The decoder maps U+FFFD to 0x00. |
| CR, and CRLF, become LF (input stream preprocessing) | CR is always escaped. Raw LF is safe in a comment and in HTML. |
| `</script` + TAB/LF/FF/space/`/`/`>` (any case) ends the script | A `/` directly after a `<` byte is escaped, so `</` never appears in B. |
| `<!--` then `<script` makes the double-escaped state, where `</script>` no longer closes the script | A `!` directly after a `<` byte is escaped, so `<!` never appears in B. |
| `*/` ends the comment | Every raw `*` is escaped, and no escape code is `/`. |
| JS line terminators, quotes, backslash, `${` | Irrelevant inside a block comment. |
| C1 and other controls | A parse error in name only: they are kept as they are. |
| `String.prototype.replace` `$&`, `` $` ``, `$'` and `$$` in pack's insertion | Pack must insert the text with no `$`-pattern interpretation. |
| Placeholder text (`SPLIT`, `PAYLOAD`) occurring in the payload | Every placeholder is replaced in the minified code before the payload is inserted. PAYLOAD and SPLIT stay the only placeholders. |

### Payload contract (pack.js <-> unpack.js <-> netcheck.js <-> tests); normative
- **X.** As in 0055: `xz` C1 over DTB then Image. X[0] is an LZMA2 control byte, 0x01, 0x02 or 0x80-0xFF, so never printable ASCII.
- **E(X), the escape.** Scan X from the start. A byte b is written as the two bytes `*` and b + 0x40 when either:
  - b is 0x0D or 0x2A (`*`), or
  - b is 0x2F (`/`) or 0x21 (`!`) and the previous byte of X is 0x3C (`<`).
  Every other byte is written as itself. The codes are therefore `*M` for CR, `*j` for `*`, `*o` for `/` and `*a` for `!`. No code is `/`, CR or `<`.
- **B** = E(X). B is the whole body of the file's one payload comment `/*B*/`. That comment sits in a function expression, which PAYLOAD's replacement supplies, and the unpacker reads B back through that function's source text. The exact wrapper (`_=>{/*B*/}` or another) is the implementer's choice.
- **T, the reverse table.** One quoted string literal in PAYLOAD's replacement text, outside B. It holds 27 to 33 **raw** bytes drawn from {0x00, 0x80-0x9F}, so that the browser's own decoding builds it. Every byte 0x80-0x9F that the decoder needs is in it.
  - A raw 0x00 there becomes U+FFFD, which is how the decoder can map U+FFFD to 0.
  - The order and the index arithmetic are the implementer's choice.
  - T must not be written with JS escapes: terser's `ascii_only` would write `\x80` (U+0080), which is the wrong code point.
- **Decoder (unpack.js).** Get B from the source text. Replace each `*` and the following character c with the character (c - 0x40). Map each character to a byte:
  - a character found in T gives its byte;
  - any other character gives its char code.
  Pass the bytes to `unlzma`. Then call `boot(p.slice(SPLIT), p.slice(0, SPLIT))` once, as in 0055. There is no `atob`. The reserved globals `t`, `p`, `show` and `boot` are not assigned.
- **OUT bytes.** Pack builds OUT as a binary string, one character per byte, and writes it as `latin1`. `total` is OUT's byte length.
- **Report.** `payload: |B|` replaces `base64:`. `code` = script bytes - |B|, so the wrapper and T count as code, in the page-and-unpacker row. The shares use B = |B|.
- **netcheck payload rule (replaces the base64 rule).** Each block comment whose first body character is not TAB, LF or 0x20-0x7E is removed, up to and including its first `*/`. The rest of the text is scanned as today.
  - Why this cannot hide a URL by accident: hand-written comments start with a space or a letter, and B starts with X[0], never printable.
  - The CLI reads files as `latin1` (bytes = characters, exact for the rules; no test, because UTF-8 reading gives the same findings).

### Test-side contract (`tests/pack-page.mjs`)
- **`browserScript(buf)`**, the simulation of what a browser hands to its JS engine (each step is normative):
  - (S-a) Throw if `buf` starts with a BOM.
  - (S-b) The first 1024 bytes hold `<meta charset=LABEL>`, before any byte >= 0x80, and `new TextDecoder(LABEL).encoding` is `windows-1252` (Node uses the WHATWG label table).
  - (S-c) Decode with the test's own windows-1252 table: identity, except the 32 WHATWG code points for 0x80-0x9F, written as literals.
  - (S-d) CRLF becomes LF, then CR becomes LF.
  - (S-e) The script content runs from after the first `<script>` to the first case-insensitive `</script` followed by TAB, LF, FF, space, `/` or `>`. Throw if there is no such end (a browser would not run the script), or if `<!--` occurs in the content (the escaped states are not modelled; a browser may not run it). U+0000 in the content becomes U+FFFD.
- **`openPage`** runs `browserScript(file)` instead of today's `latin1` read and `lastIndexOf('</script>')`. Its sandbox drops `atob` (the page needs only `document`, `String` and `Uint8Array`). `roundTrip` moves here from `pack.test.mjs` so E1 can share it.
- **`payloadOf(buf)`**, the oracle:
  - B = the bytes between the file's first `/*` and the first `*/` after it.
  - X = B with each `*` and code byte c replaced by c - 0x40.
  - It returns `{ B, X }` and is used by K2, K3, L8, E3, K8 and the R tests.
- **Fixture A** (`fixtureA()`), for the adversarial tests.
  - The DTB is F.dtb. The image is 262,144 B of seeded noise, so xz stores it in stored chunks and the bytes pass through verbatim.
  - These blocks are written at 4 KiB-spaced offsets, each with noise around it:
    - **Script end**: `</script>`, `</SCRIPT>`, `</sCrIpT/`, `</script` followed by TAB, LF, FF or space (one block each), `<</script>`, and a lone `</`.
    - **Escaped states**: `<!--`, `<!--<script>`, `<<!--x<script >-->`, and a lone `<!`.
    - **Line ends**: CR, CR LF, CR CR LF, LF CR.
    - **NUL**: NUL; NUL NUL NUL; NUL followed by `0`, `7` and `9`; NUL followed by 0x80.
    - **Comment and escape look-alikes**: `*`, `**`, `*/`, `/*`, `**/`, `*M`, `*j`, `*o`, `*a`, `*` followed by CR, `<*o`.
    - **Replacement patterns**: `$&`, `` $` ``, `$'`, `$$`, `$1`, `$<n>`.
    - **JS delimiters**: `\`, `"`, `'`, backtick, `${`.
    - **High bytes**: 0x80-0x9F in order; 0xA0, 0xAD, 0xFF; EF BB BF; E2 80 A8; 0x00-0xFF ascending.
    - **Placeholder names**: `SPLIT`, `PAYLOAD`.
    - **Network look-alikes**: `https://x.example/ src=x fetch( url(x) //cdn.example`.
  - Precondition, asserted in E1: X = `xzC1(DTB then image)` contains every block verbatim, and all 256 byte values. The BCJ filter can rewrite bytes near 0xEF or x17 words, so the seed and offsets are picked to make this hold, as in 0055.

### Files
| File | Change | Owner |
| --- | --- | --- |
| `web/template.html` | `<meta charset=utf-8>` becomes `<meta charset=l1>`. Nothing else. | implementer |
| `web/unpack.js` | The decoder above. The header gives the contract, the hazard reasons in short, and why the payload is a comment. | implementer |
| `tools/pack.js` | E(X); the PAYLOAD replacement (wrapper, B and T) inserted with no `$` patterns, after every placeholder; OUT written as latin1; the `payload` label. The header (pipeline step 3, "Why ascii_only", "Why a string literal") is rewritten for the new layout. | implementer |
| `tools/netcheck.js` | The payload rule above replaces `PAYLOAD`. The CLI reads latin1. The header comment is updated. | implementer |
| `tools/README.md`, `web/README.md`, `README.md` | Payload format, charset, hazards, the netcheck payload rule, and OQ3's hosting caveat (one sentence in README). | implementer |
| `tests/pack-page.mjs` | `browserScript`, `payloadOf`, `fixtureA`, `roundTrip` moved here, `openPage` changed, `LABELS` with `base64` -> `payload`. | test-writer |
| `tests/text-payload.test.mjs` (new) | E1, E2, E3, E5, S2. | test-writer |
| `tests/pack.test.mjs` | K2, K3 and K8 reworked; K4 deleted (its assertions move to E2); `runs`/`decode` removed. | test-writer |
| `tests/lzma.test.mjs` | L8 takes X from `payloadOf`. | test-writer |
| `tests/size-report.test.mjs` | `base64` -> `payload` (B = the `payload` line). | test-writer |
| `tests/netcheck.test.mjs` | N7 reworked (below). N10 is unchanged and now covers raw bytes. | test-writer |
| `tests/README.md` | The simulation and the new file. | test-writer |
| `docs/SIZE.md`, `docs/size-tricks.md`, `docs/notes/m7.md`, `docs/notes/size-candidates.md` | Change-log row, technique entry (bytes saved, decoder cost), gate records, declined ideas (OQ8, the template-literal fallback). | orchestrator |
| `web/lzma.js`, `emulator/`, `Makefile`, `tools/compress-experiment.sh` | Unchanged. | - |

## Acceptance Criteria (GIVEN/WHEN/THEN)
"Round-trips" means `roundTrip(out, image, dtb)`: `openPage` (and so `browserScript`) loads without error, `boot` is called once with byte-identical Uint8Arrays, and a machine built from them equals one built from the originals (K1's assertions). Every pack test uses the `needsTerser` gate, and the reference tests use `needsBuild`.

**Encoding (`tests/text-payload.test.mjs`)**

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| E1 | GIVEN fixture A (preconditions as above). WHEN it is packed. THEN pack exits 0 (its own netcheck of OUT is clean even though B holds the network look-alikes), and the page round-trips. | 1 |
| E2 | GIVEN fixture F packed. THEN: (a) there is no BOM; (b) the meta is within the first 1024 bytes, before any byte >= 0x80, and its label resolves to windows-1252; (c) there is exactly one `<script`, one `<script>` and one case-insensitive `</script`, the file ends with `</script>`, and there is no `<!--`; (d) the first `/*` in the file opens B, and the file holds exactly one `*/`; (e) outside B, every byte is printable ASCII or LF, except one contiguous run of 27 to 33 bytes, all from {0x00, 0x80-0x9F} (T); (f) the text before `<script>` equals the template's. | 1 |
| E3 | GIVEN fixture A packed, and X = `xzC1(DTB then image)`. THEN `payloadOf(OUT).X` equals X byte for byte, and \|B\| <= \|X\| + n(0x0D) + n(0x2A) + n(i: X[i-1] = 0x3C and X[i] is 0x2F or 0x21), where n counts over X. The overhead \|B\| - \|X\| is printed as a diagnostic. | 1 |
| E5 | GIVEN hand-made buffers. THEN `browserScript`: maps 0x80 to U+20AC, 0x81 to U+0081 and 0x9F to U+0178; turns CR LF and lone CR into LF; turns NUL into U+FFFD inside the script; ends the script at `</SCRIPT ` (the first end, not the last); throws on `<!--` in the content, on a missing end, and on a BOM. Its table also equals `new TextDecoder('windows-1252')` over all 256 bytes (OQ5). | 1 (several cases) |
| S2 | GIVEN `web/unpack.js` minified alone with pack's options. THEN it is 300 B or less (printed). Going over needs the owner's sign-off, recorded here. | 1 |

**Packer and page (existing numbering)**

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| K1 | Unchanged assertions, now through `browserScript`. The sandbox has no `atob`. | 1 (existing) |
| K2 | GIVEN F packed. THEN `payloadOf` X, run through `xz -dc --format=raw --riscv --lzma2`, equals DTB then Image, and \|X\| <= `xzC1` length. | 1 |
| K3 | As today, with `payload` = \|B\| in place of `base64`, and `html + code + payload = total`. Page and unpacker <= 10,240 B. | 1 |
| K5 | Unchanged: deterministic and CRLF-independent, now including the raw bytes. | 1 (existing) |
| K8 | GIVEN the reference Image and DTB. THEN they round-trip, K2's checks hold, `netcheck(latin1 text)` is empty, and (\|B\| - \|X\|) / \|X\| < 1%. The percentage is printed (about 0.78% expected). | 1 |
| L8 | `unlzma(payloadOf(OUT of F).X)` equals DTB then Image. | 1 |
| R1-R7 | Unchanged assertions, with the `payload` line in place of `base64`. | 7 |
| PB | Unchanged: `tests/pack-boot.test.mjs` boots the reference to `~ # ` through `openPage`, and so through the simulation. | 1 (existing) |
| N7 | netcheck: (a) `String(_=>{/*\x01https://x.example/ fetch( src=a*/})` gives no finding; (b) the same with `;fetch(u);/* b */` after the comment gives `api`; (c) `a="https://x.example/";` before the comment gives `scheme`; (d) `/* https://x.example/ */` gives `scheme`; (e) today's 1,000-character base64 literal holding `//cdn...` gives findings (the old rule is gone); (f) a comment whose first body character is `\x80` and that holds a URL gives no finding. | 1 |
| N10 | Unchanged: the packed page of noise is clean through the CLI. | 1 (existing) |

**Gates (orchestrator and owner)**
- **G1.** `make size` exits 0. The total is recorded (expected 409,500 to 411,500 B), the payload line and the page-and-unpacker row are recorded, and the decoder delta (row delta plus T) is recorded, expected to be 200 B or less. `make test` gives fail 0. `node tools/netcheck.js linux.html` is clean.
- **G2 (owner, real browsers, from disk, network off).** Chrome, Firefox and Safari (OQ6) each open `linux.html` by `file://`. Each boots to `~ # ` and runs `echo ok` and `ls /bin`. Record per browser: the version, the result, `document.characterSet` from devtools (expected `windows-1252`), and the console being clean of encoding warnings. If `l1` fails anywhere, use `latin1` and rerun.
- **G3 (owner, optional).** One browser with a non-Western OS or browser locale (for example Japanese): it still boots. This shows the meta, not the locale default, decides the charset.

**Must-redden.** Each mutant is traced to a case in its own AC (shared memory proc-20260902-must-redden-clause-needs-verified-mutant-attribution).

| Mutant | Killed by | Survives / note |
| --- | --- | --- |
| CR not escaped | E1 line-end blocks (the simulation turns CR into LF); K1 on F | |
| `*` not escaped | E1 `*/` (the comment ends early) and `*M`/`*j`/`*o`/`*a` (data read as escapes) | |
| `/` after `<` not escaped | E1 `</script>` (the script ends inside B, then a SyntaxError) | E2 (F may hold no `</`) |
| `/` escaped only before lowercase `script` | E1 `</SCRIPT>` and `</sCrIpT/` | E1 `</script>` |
| `!` after `<` not escaped | E1 `<!--` blocks (the simulation throws) | lone `<!` |
| escape codes other than b + 0x40 (with a matching decoder) | E3 (the oracle's X differs) | E1 |
| NUL, `\`, a quote, LF or backtick also escaped; or every `/` escaped | E3 bound; K8 (> 1% for an extra common value) | E1 |
| U+FFFD decoded as 0xFD (no NUL entry) | E1 NUL blocks; K1 on F | |
| no reverse table (`& 255`) | E1 0x80-0x9F block (0x80 would become 0xAC) | |
| T written with JS escapes | E1 0x80-0x9F block; E2(e) | |
| OUT written as UTF-8 | K1, E1 (two characters per high byte); E2(e) | K3 (byteLength agrees) |
| `$` patterns interpreted on insertion | E1 `$&`, `` $` ``, `$'` | `$1`, `$$` may survive |
| payload inserted before SPLIT is replaced | E1 `SPLIT` block | |
| a third placeholder replaced after the payload | none certain | the "two placeholders only" rule is checked by the reviewer |
| meta left at utf-8 | E2(b); every simulation-based test (S-b) | |
| BOM written | E2(a) | |
| simulation slices to the last `</script>` | E5 | test infrastructure |
| simulation keeps U+0000 | E5 | it would hide the U+FFFD mutant above |
| simulation decodes as latin1 | E5 (0x80 to U+20AC) | |
| netcheck payload rule missing | E1 (pack's own netcheck fails on the look-alike block); N7(a), N7(f) | |
| payload rule greedy to the last `*/` | N7(b) | |
| payload rule also skips ASCII-first comments | N7(d) | |
| old base64 rule kept | N7(e) | |
| page still uses `atob` | K1 (absent from the sandbox) | |
| wrapper sliced off by one | K1 on F at the start (slice(4, ...)); at the end it is equivalent (the extra byte follows the LZMA2 end marker and unlzma never reads it) | |
| unescape step missing | E1 `*` block; K1 on F | |
| label still `base64`, or payload measured wrongly | R1, K3 | |
| decoder bloat | S2 | |

**Planned tests:** 5 new (E1, E2, E3, E5, S2). Reworked: K2, K3, K8, L8, N7 and R1-R7. K1, K5, PB and N10 are unchanged in code and change behaviour through `openPage`. K4 is deleted (moved to E2).

**Pins.**
- E2's byte-shape checks are the file format itself, which is the product (BOM, meta position, the hazard sequences, T as raw bytes). E2(e)'s "printable ASCII outside B and T" cannot be observed by running the page, because a browser and the simulation decode any stray high byte the same way. It is the dispatch's "the charset must not change the code" property, and it was already K4's.
- S2 is a size bound, not a structural pin.
- The escape codes are normative, so E3's oracle and bound are exact.

## Out of Scope
- Serving over HTTP and choosing a host (OQ3, M8).
- Per-build choice of the escape lead or a key, and base-255 coding (OQ8).
- `tools/compress-experiment.sh`'s "1 B/char" column, which models 5 JS-string escapes where the real scheme has 2. The orchestrator notes this in SIZE.md; the script is unchanged.
- The decoder's behaviour on text pack did not write (an unknown escape code, a `*` at the end of B).
- Kernel and emulator changes; `make INSPECTOR=0`.

## Review tier
`standard`: it changes the shipped page's charset and decode path, the packer's write path, and the zero-network checker.

## Size impact
- **Payload.** X = 397,307 B (dispatch). Escapes are about 2/256 of X, about 3,104 B. Rare `</` and `<!` add about 12 B. So |B| is about 400,420 B, against 529,743 B of base64: about 129,300 B saved.
- **Code.**
  - The decoder delta is about +130 to +170 B:
    - unescape, about 50 to 60 B;
    - per-character map, about 35 B;
    - wrapper and source read, about 20 B;
    - T, about 35 B;
    - minus `atob` and the quotes, about 8 B.
  - The meta label saves 3 B.
  - The page-and-unpacker row grows by about 150 B, against its 10,240 B budget.
  - Emulator budget: 0 B of 12,288 (0%).
- **Total.** About 410.3 KB (409,500 to 411,500 B), from 539,460 B: about 114 KB under 524,288 and about 638 KB under the cap.
- **Decode time.** About 20 to 60 ms more for the unescape and the map over about 400 K characters. Build time is unchanged.
- **Cut first if the decoder goes over S2 or G1:**
  1. T's order picked so that the index arithmetic is the shortest (for example 0x00 first, then the byte is `i && i + 127`);
  2. the unescape as a 4-entry string lookup instead of `fromCharCode`;
  3. drop the 5 identity bytes from T (27 entries) if that makes the map shorter.
