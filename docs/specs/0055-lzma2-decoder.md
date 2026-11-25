# 0055 Stage 2, part 1: raw LZMA2 + RISC-V BCJ payload with our own decoder (#76, #64, #65)

## Summary
The payload changes from `base64(gzip -9n (DTB then Image))`, unpacked by `DecompressionStream`, to `base64(raw LZMA2 (RISC-V BCJ (DTB then Image)))`, unpacked by a hand-written pure-JS decoder in the page. base64 stays as it is; byte-per-char is slice 2.
- **New module `web/lzma.js`.** It has one export, `unlzma(bytes) -> Uint8Array`. It decodes a raw LZMA2 stream and then reverses xz's RISC-V BCJ filter over the whole output. It is inlined into the one classic script, before `web/unpack.js`.
- **`tools/pack.js`** compresses with the container's pinned `xz` (5.8.1) using one explicit raw filter chain. The report's `gzip` line becomes `xz`. The attribution keeps its method (0053), with xz sizes in place of gzip sizes.
- **Expected effect.** The file drops from 743,166 B to about 538 to 541 KB (Size impact). The decoder is budgeted at 3,072 B or less in the file.

## Assumptions & Open Questions
1. **Issue text [ASSUMPTION].** I could not run `gh issue view 64/65/76` (no shell). The scope is the dispatch's summary. The orchestrator checks the issues against this spec before red.
2. **BCJ semantics [VERIFY].** The rules in "BCJ un-filter" are transcribed from xz 5.8's `src/liblzma/simple/riscv.c` (filter id 0x0B), from memory. They are consistent with each other: each skip length is exactly what keeps the encoder's and decoder's decisions on the same bytes (see the note under the rules). The tests do not trust this text alone:
   - every positive BCJ fixture asserts, as a precondition, that real `xz` changed those bytes;
   - every negative fixture asserts that `xz` left them alone.
   If xz disagrees with a rule here, xz wins, and the orchestrator corrects this spec before green.
3. **lc/lp/pb [decision].** The pack chain uses `lc=0,lp=2,pb=2`, measured on our 1,157,440 B Image: 397,076 B against 402,568 B for `preset=9e` alone. G3 re-measures a small grid at head. The decoder **honours the properties byte** (about 30 B) instead of hard-coding the triple, so a re-tuned chain cannot silently break the page. Hard-coding is the first cut if the budget is tight (Size impact).
4. **Dictionary [decision].** `preset=9e` gives a 64 MiB dictionary, which is at least the payload size, as required. The decoder ignores dictionary size and dictionary resets: it decodes into one flat buffer, so any distance back to position 0 is reachable. A valid stream decodes the same either way. Each `xz -9e` run needs about 674 MiB in the container; G1 confirms this is fine.
5. **Synchronous decode [ASSUMPTION].** The unpacker may call `boot` synchronously during script load. That blocks the tab for the decode time (expected well under 1 s for about 400 KB) before anything is shown, which is the same as today's blank page while `DecompressionStream` runs. No progress text.
6. **The report line is renamed `gzip` -> `xz` [decision].** It is the honest name for the stream's byte length. `LABELS` in `tests/pack-page.mjs` changes with it. `makefile-test.sh` greps only `^total:` and `^cap margin:`, so it is unaffected.
7. **No decoder row in the size table [decision].** The decoder belongs to "page and unpacker" (design.md: "decode and decompress"), and that row stays at 10,240 B or less (K3). The 3,072 B target is held by test S1 instead.
8. **DTB alignment.** The BCJ scans even stream offsets, so the Image's instructions line up only if the DTB length is even. `make dtb` pads the tree to 64 B (the reference tree is 1,536 B). An odd DTB still round-trips exactly and only compresses worse, so pack adds no check.
9. **Browser floor drops.** `Response.bytes()` and `DecompressionStream` are no longer used. README's "Chrome 132+, Firefox 128+, Safari 18+" sentence is replaced by "any current browser"; the exact floor is left to #43's matrix (G4).

## Data Model Delta
There is no persistent data, access control or audit trail, and PROJECT.md names no pin registry or baselined unit.
- **Trust boundary.** Every input is a local build artifact, and the payload is written by pack itself. The decoder trusts the stream's structure. Its only required failure behaviour is that reading past the end of the input throws (E1). Corrupt input other than truncation has no specified result, except that decoding must terminate: every chunk is bounded by its size fields, and every input read is bounds-checked.
- **Atomicity.** Unchanged: OUT is written once, after every measurement.

### Payload contract (pack.js <-> unpack.js <-> lzma.js)
- **Stream.** `X = xz --format=raw --riscv --lzma2=preset=9e,lc=0,lp=2,pb=2` over stdin. This is chain **C1**, the one place the chain is defined in shipped tooling. The filter order is RISC-V BCJ, then LZMA2. There is no `.xz` header, index, check or end-of-payload marker.
- **Payload.** `PAYLOAD = base64(X(DTB then Image))`, with the padding dropped. `SPLIT` = the DTB length. Both placeholders stay as they are.
- **Unpacker** (`web/unpack.js`, still the last statement). It turns `atob(PAYLOAD)` into bytes, passes them to `unlzma`, and calls `boot(p.slice(SPLIT), p.slice(0, SPLIT))` exactly once, where p is the result.
  - It must not assign the page globals `t`, `p`, `show` or `boot` (pack.js "Reserved names"). An arrow parameter named `p`, as today, is fine.
  - There is no `Response`, `Blob` or `DecompressionStream`.
- **Module rules** (the inlining rules in pack.js). `web/lzma.js` has one top-level declaration, `export const|function unlzma`. It has no imports, and the name must not collide with any other module's top-level name. It has to work as sloppy classic-script code.

### LZMA2 decoding (normative; LZMA symbol coding as in the LZMA SDK's `lzma-specification.txt` / xz `lzma_decoder.c`)
The input is a sequence of chunks, each starting with a control byte c:

| c | Meaning |
| --- | --- |
| `0x00` | End of stream. Return the output. |
| `0x01`, `0x02` | Stored chunk (0x01 also resets the dictionary, which has no effect here). Then a 2-byte big-endian value, which is size - 1. Then that many bytes, copied to the output. |
| `0x80`-`0xFF` | LZMA chunk. Unpacked size U = ((c & 0x1F) << 16) + BE16 + 1. Packed size P = BE16 + 1. If c >= `0xC0`, a properties byte follows, giving lc = v % 9, lp = floor(v / 9) % 5 and pb = floor(v / 45). If c >= `0xA0`, the state is reset: every probability to 1024, state 0, rep0..rep3 to 0. The range coder is re-initialized for **every** LZMA chunk from its P bytes: skip one byte (it is 0), read code from 4 bytes big-endian, and set range to 0xFFFFFFFF. Decode symbols until U bytes have been produced. The next chunk starts P bytes after this chunk's data start. |
| `0x03`-`0x7F` | Invalid. The behaviour is unspecified (no check required). |

- **Across chunks without a reset** (c in `0x80`-`0x9F`), the probabilities, state and reps carry over.
- **Positions are absolute.** pos_state = (total output position) & (2^pb - 1), and the literal context uses (position & (2^lp - 1)) and the previous output byte. Both include stored-chunk bytes.
- **Matches may overlap their source** (distance < length). The copy must be byte by byte forward, not memmove semantics.
- **Hazard.** Do not assume the range decoder stops exactly at the end of a chunk. Use P to find the next control byte.

### BCJ un-filter (xz 5.8 RISC-V, filter id 0x0B, start offset 0) [VERIFY, OQ2]
The un-filter runs after LZMA2, in place, over the whole output O of length N (DTB then Image).
- All arithmetic is mod 2^32. LE32(k) and BE32(k) are the 4 bytes at k read little-endian or big-endian, and `>>>` is a logical shift. The pc of a position is i, the stream offset, not a guest address.
- **Scan.** i = 0, 2, 4, ..., while i + 8 <= N. If N < 8, nothing changes. Bytes at odd offsets are never examined as a start.
- **JAL** (O[i] == 0xEF, meaning opcode 0x6F with rd bit 0 = 1). Let b1..b3 = O[i+1..i+3].
  - If (b1 & 0x0D) != 0 (rd is not x1 or x5): advance 2.
  - Else:
    - a = (((b1 & 0xF0) << 13) | (b2 << 9) | (b3 << 1)) - i
    - O[i+1] = (b1 & 0x0F) | ((a >> 8) & 0xF0)
    - O[i+2] = ((a >> 16) & 0x0F) | ((a >> 7) & 0x10) | ((a << 4) & 0xE0)
    - O[i+3] = ((a >> 4) & 0x7F) | ((a >> 13) & 0x80)
    - advance 4.
- **AUIPC** ((O[i] & 0x7F) == 0x17). Let w = LE32(i).
  - **rd not x0 and not x2** ((w & 0xE80) != 0). Let w2 = LE32(i+4).
    - If (((w << 8) ^ (w2 - 3)) & 0xF8003) != 0 (this is not a pair: rd differs from w2's rs1, or w2's low two bits are not 11): advance **6**.
    - Else, undo the encoder's "fake pair" form:
      - a = (w & 0xFFFFF000) + (w2 >>> 20)
      - LE32(i) = 0x117 | (w2 << 12)
      - LE32(i+4) = a
      - advance 8.
  - **rd is x0 or x2.** Let r = w >>> 27.
    - If ((w - 0x3117) << 18) >>> 0 >= (r & 0x1D) (not the special form: w's bits [13:0] are not 0x3117, or r is x0 or x2): advance 4.
    - Else, restore the real pair:
      - a = BE32(i+4) - i
      - LE32(i+4) = (w >>> 12) | (a << 20)
      - LE32(i) = 0x17 | (r << 7) | ((a + 0x800) & 0xFFFFF000)
      - advance 8.
- **Any other byte:** advance 2.
- **Why these skip lengths.**
  - The non-pair test reads only bytes i+4 (bits 0-1), i+5 (bit 7) and the low nibble of i+6. A conversion that starts at i+6 or later never changes any of those (a JAL keeps its byte 0, and an AUIPC keeps its opcode nibble).
  - The rd in {x0, x2} test reads only w.
  - So the encoder and decoder see the same decision bytes. This is also the internal-consistency argument for OQ2.

### Files

| File | Change | Owner |
| --- | --- | --- |
| `web/lzma.js` (new) | `unlzma`: LZMA2 (table above) then the BCJ un-filter. Comments say why; readable source of about 150-250 lines. | implementer |
| `web/unpack.js` | The new contract above. Header updated (no browser-floor note, the payload formula). | implementer |
| `tools/pack.js` | Inline `web/lzma` before `web/unpack.js`. One xz helper using C1 replaces `gzip9n`, for the payload and for every report measurement. The `gzip` label becomes `xz`. Header: the pipeline, the attribution with xz, and why raw xz rather than the `.xz` container. The error message names xz 5.6+ with `--riscv` on PATH. | implementer |
| `tools/README.md`, `web/README.md`, `README.md` | Payload, chain, script order (lzma.js before unpack.js), unpacker contract, browser floor (OQ9). | implementer |
| `tests/lzma.test.mjs` (new) | L1-L8, B1-B4, E1, S1. | test-writer |
| `tests/pack-page.mjs` | `LABELS` `gzip` -> `xz`. `openPage`'s sandbox drops `Blob`, `Response` and `DecompressionStream`; the comment says the page needs only `document`, `atob` and `Uint8Array`. A shared C1 argument list (the report's definition of "compressed", like `LABELS`), and an xz gate with the gzip rule: it fails in the container and is skipped on a host with a hint. | test-writer |
| `tests/pack.test.mjs` | K2 and K3 and K5 and K8 reworked (ACs below); K2b deleted (its GNU-vs-zlib purpose is gone). | test-writer |
| `tests/size-report.test.mjs` | gz -> xz(C1) throughout. The fixture seed is re-picked so the rounding precondition still holds. | test-writer |
| `tests/pack-boot.test.mjs`, `tests/README.md` | Header comment (no real DecompressionStream); the new file. | test-writer |
| `docs/SIZE.md`, `docs/size-tricks.md`, `docs/notes/m7.md` | Change-log row, the G3 grid, and the technique entry (raw LZMA2 + RISC-V BCJ + own decoder: bytes saved, decoder cost). | orchestrator |
| `emulator/`, `web/template.html`, `web/term.js`, `web/loop.js`, `Makefile`, `Dockerfile`, `kernel/` | Unchanged. The container already pins xz 5.8.1 (memory proc-20261121-xz-riscv-long-help). | - |

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Common rules (decoder tests, `tests/lzma.test.mjs`).**
- "Decodes" means `unlzma(xz <chain> of x)` returns a `Uint8Array` (checked by tag) whose length and bytes equal x.
- The chains are:
  - **C1**: the pack chain;
  - **C2**: `--format=raw --riscv --lzma2=preset=9e` (lc 3, lp 0, pb 2);
  - **C3**: `--format=raw --riscv --lzma2=preset=6,lc=1,lp=3,pb=4`.
- **F(s)**, the filtered bytes, is `xz -dc --format=raw --lzma2` of stream s (LZMA2 only, no BCJ). It is used only for preconditions.
- A small chunk-header walker in the test file reports each chunk's control byte, unpacked size and start position. It is used only for preconditions.
- Fixtures are seeded. Every BCJ fixture position i is even and non-zero unless stated otherwise.

**LZMA2 decoding**

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| L1 | GIVEN an empty x under C1, C2 and C3. THEN unlzma returns a Uint8Array of length 0. | 1 |
| L2 | GIVEN x = [0x41], and separately [0xFF], under C1-C3. Precondition: the stream's first control byte is 0x01 (stored). THEN each decodes. | 1 |
| L3 | GIVEN two fixtures under C1-C3: (a) the 256 byte values in order; (b) 4,096 B made of 16 seeded permutations of 0..255, each the previous one with 16 random swaps. Precondition for (b): its first control byte is >= 0x80 (LZMA, not stored). THEN both decode. | 1 |
| L4 | GIVEN 2,500,000 x 0x00, then 300 x 0xAA, then "ab" x 50,000, then 0x01, under C1-C3. Precondition: some chunk has U > 65,536. THEN it decodes. | 1 |
| L5 | GIVEN two fixtures under C1-C3: (R1) 200,003 random bytes, then a copy of its bytes 1,000-59,999, then 5 random bytes; (R2) 50,000 B of repeated text, then 100,000 random bytes, then 50,000 B of other repeated text. Preconditions: in R1 the first control byte is 0x01, the first LZMA chunk's control byte is in 0xC0-0xDF, and it starts at an output position that is not a multiple of 16; in R2 an LZMA chunk follows a stored chunk that follows an LZMA chunk, and its control byte is >= 0xA0. THEN both decode. | 1 (2 cases) |
| L6 | GIVEN the first 1 MiB of `build/ref/Image` (`needsBuild` gate) under C1. Preconditions: at least 2 LZMA chunks, at least one with control byte in 0x80-0x9F, and F differs from x. THEN it decodes, and the decode takes 5 s or less of wall time in Node (the time is printed as a diagnostic; about 0.2 s is expected). | 1 |
| L7 | GIVEN the whole `build/kernel/Image`, when present, under C1. Without it, skipped with the hint `make kernel`, in the container too (M3's precedent: make test never builds a kernel). THEN it decodes in 5 s or less. | 1 |
| L8 | GIVEN the base64 payload taken from the K1 pack of fixture F. THEN unlzma of its atob bytes equals DTB then Image. This is the same function the page uses, fed from pack's own output. | 1 |

**BCJ un-filter.** Each fixture is a 4 KiB zero-filled buffer with the cases written at fixed even offsets, compressed with C1. For every case the test asserts its precondition on F: "converted" means F differs from x within the case's bytes, and "kept" means F equals x there. Then the whole buffer decodes.

| AC | Cases | Tests |
| --- | --- | --- |
| B1 | JAL. J1: rd=x1, forward, at i of 0 mod 4. J2: rd=x5, backward, at i of 2 mod 4. J2b: rd=x1 at i=16 with offset -0x1000 (the absolute target is below 0 and wraps). Across J1, J2 and J2b every immediate bit 1-20 is 1 in some case and 0 in another. These are converted. J3: rd=x0 (byte 0x6F). J4: rd=x3 (b1 & 0x0D != 0). J7: 0xEF at an odd offset with a following byte whose & 0x0D is 0. These are kept. J6 (skip trap): bytes `EF 00 EF 00` at i (converted), so the original bytes at i+2 look like a JAL x1 that xz skipped (precondition: F equals x at i+4..i+7). | 1 |
| B2 | AUIPC. A1: x5 + ADDI x5,x5,+0x123 (real pair, converted). A2: x10 + JALR x1,0(x10) with immediate -4 (converted; needs the +0x800 rounding). A3: x6 + LW x7 with immediates 0x7FF and 0x800 (= -2048) (two cases, converted). A4: x5 followed by a word whose rs1 != x5, with JAL x1 at i+4 (kept, which shows the skip of 6) and, in a second copy, JAL x1 at i+6 (converted). A5: x0 not special, with bytes i+2..i+3 = `EF 00` (kept: skip 4). A6: rd=x2 with bits [13:0] = 0x3117 and bits [31:27] = x7, the special-looking word xz turns into a fake pair (converted). A7: as A6 with bits [31:27] = x0, and another with x2 (kept). A8: x5 followed by a word with rs1 = x5 whose low two bits are not 11 (kept). A9 (pair skip trap): a real pair whose original inst2 bytes are `EF 80 xx xx` with rs1 = rd, so i+4 looks like a JAL x1 (converted as a pair). | 1 |
| B3 | Window edge, each in its own buffer of length N: a real AUIPC pair at N-8 (converted); a JAL x1 at N-6 (kept); a 6-byte buffer `EF 00 00 00 00 00` (kept). | 1 |
| B4 | Dense mix: 3 seeds, 64 KiB each, built from 2-byte-aligned slots holding AUIPC words (rd drawn from x0, x2, x5 and random), words with low bits 11 and random rs1, JAL words with random rd, and random halfwords. Precondition: F differs from x in at least 1,000 bytes. THEN each decodes. | 1 |

**Failure**

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| E1 | GIVEN S = the C1 stream of L5's R2 (multi-chunk), cut to its first k bytes for k in {0, 1, 2, 4, 6, floor(N/2), N-2, N-1}. WHEN unlzma runs on each cut. THEN each call throws (any value; no message is required) and none returns. The test's 30 s timeout is the no-hang bound. | 1 (8 cases) |

**Size**

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| S1 | GIVEN `web/lzma.js` minified alone with pack's options plus `top_retain=unlzma` (`needsTerser`). THEN its length is 3,072 B or less, printed as a diagnostic. Going over this bound needs the owner's sign-off, recorded in this spec. | 1 |

**Packer and page** (`tests/pack.test.mjs`, `tests/size-report.test.mjs`; existing numbering)

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| K1 | Unchanged assertions. The sandbox no longer has `Blob`, `Response` or `DecompressionStream` (pack-page change). THEN boot is still called once with byte-identical Uint8Arrays, and the RAM is equal. | 1 (existing) |
| K2 | GIVEN F packed. THEN there is exactly one base64 run; its bytes, run through `xz -dc --format=raw --riscv --lzma2`, equal DTB then Image; and its length is no more than `xz` C1 of DTB then Image. | 1 |
| K3 | As today, with the `xz` line = the K2 byte length in place of the `gzip` line, and page and unpacker <= 10,240 B (the decoder now counts here). | 1 |
| K5 | Determinism and CRLF independence as today. The gzip header assertions are removed. | 1 |
| K8 | GIVEN the reference Image and DTB. THEN they round-trip through the page (the decoder over about 3.5 MB, so the existing timeout stays), the payload is no more than xz C1, and netcheck finds nothing. | 1 |
| R1-R7 | Unchanged assertions, with gz(x) replaced by the length of `xz` C1 of x, and G the `xz` line. R1's `LABELS` includes `xz`. | 7 |
| PB | `tests/pack-boot.test.mjs` boots the reference to `~ # ` and runs `echo ok` with the reduced sandbox. | 1 (existing) |

**Gates (orchestrator)**
- **G1.** `make size` exits 0. The total is recorded (expected 538,000-541,000 B), the page-and-unpacker row is recorded, and `make test` gives fail 0. `node tools/netcheck.js linux.html` is clean.
- **G2.** After `make kernel`: `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` passes (our kernel through the new page), and L7 runs instead of skipping.
- **G3.** On `build/kernel/Image`, measure xz C1 against the grid lc 0-3, lp 0-2, pb 0-2 (lc + lp <= 4), `preset=9e`. If another triple is smaller, switch it in pack.js and in pack-page's C1, rerun K2, K3 and R, and record the grid in SIZE.md.
- **G4.** Real browser (Chrome and Firefox, from disk, network off): the page boots to the shell. Record the decode time from a `performance.now()` probe in devtools, not shipped.

**Must-redden.** Each kill is traced to a case in its own AC (shared memory proc-20260902-must-redden-clause-needs-verified-mutant-attribution).

| Mutant | Killed by | Survives / note |
| --- | --- | --- |
| no BCJ un-filter | B1 J1, B2 A1, L6 | |
| JAL rd mask 0x0F (x1 only) | B1 J2 | J1 |
| JAL accepts x3 (mask 0x0C) | B1 J4 | |
| JAL `- i` dropped or `+ i` | B1 J1 (i != 0) | |
| JAL imm bit placement wrong | B1 J1/J2/J2b (every bit both ways) | |
| JAL advance 2 after conversion | B1 J6 | |
| scan step 4 | B1 J2 (i = 2 mod 4) | J1 |
| scan step 1 (odd starts) | B1 J7 | |
| rd test 0xF80 (x2 treated as normal) | B2 A1 (stored as rd=x2) | |
| pair test ignores the low bits | B2 A8 | |
| non-pair advance 4 | B2 A4 (JAL at i+4 kept) | |
| non-pair advance 8 | B2 A4 second copy (JAL at i+6 converted) | |
| pair advance 4 | B2 A9 | |
| rd in {x0,x2} advance 2 | B2 A5 | |
| `+ 0x800` rounding dropped | B2 A2, A3 (0x800) | A3 (0x7FF) |
| real pair `- i` dropped, or LE read of the address | B2 A1 | |
| special test without the `r & 0x1D` clause | B2 A7 | A6 |
| fake-pair branch missing | B2 A6 | |
| bound i + 8 < N | B3 pair at N-8 | |
| bound i + 4 <= N | B3 JAL at N-6 | |
| props byte ignored (lc/lp/pb fixed to C1) | L3(b) under C2 and C3; L5 under C3 | C1 cases |
| pos_state relative to the chunk | L4, L6 (an 0x80-0x9F continuation chunk carries the probabilities; L5 R1 cannot, a reset chunk only relabels contexts) | L6 may also |
| range coder not re-initialized per chunk | L6, L5 R1 | |
| state reset on every chunk (0x80 too) | L6 (a 0x80-0x9F chunk) | |
| state reset ignored (0xA0+) | L5 R2 | |
| props read only when c >= 0xE0 | L5 R1 (0xC0-0xDF) | |
| U high bits (c & 0x1F) ignored | L4 | |
| stored size without the + 1 | L2 | |
| next chunk from the range-decoder position, not P | none certain | equivalent on xz output if the coder ends exactly; accepted |
| overlapping copy as memmove (copyWithin) | L4 | |
| matched-literal path missing | L3(b), L6 | |
| rep1-rep3 / short-rep errors | L6, L7 | |
| returns a plain Array, or an over-long buffer | L1 (length, tag), K1 | |
| reads past the end give 0 or undefined (no throw) | E1 (k = N-1 reads the missing end marker; k = 0 has none) | |
| page still uses DecompressionStream or Response | K1, K8, PB (absent from the sandbox) | |
| `.xz` container instead of raw | K2 (raw decode fails) | |
| `--riscv` left out of the pack chain | K2 (`--riscv` decode corrupts F's JAL-looking bytes) | |
| lc/lp/pb left at the preset | G3 | K2 (bound may still hold on F) |
| report still gzip-based | R3, R4 | |
| label still `gzip` | R1, K3 | |

**Planned tests:** L1-L8 are 8, B1-B4 are 4, E1 is 1 and S1 is 1: 14 new Node tests. K1, K2, K3, K5, K8, R1-R7 and PB are reworked (13). K2b is deleted.

**Pins.**
- C1's argument list is the report's definition of "compressed". It lives once in `tests/pack-page.mjs`, like `LABELS`, and G3 is the only reason to change it.
- S1 is a size bound (shipped bytes, the project's primary goal), not a structural pin.
- Every other assertion compares bytes against real `xz` or against the test's own fixtures.

## Out of Scope
- Byte-per-char text encoding (slice 2) and any change to the template's charset.
- Decoder validation beyond truncation: invalid control bytes, a nonzero first range-coder byte, distances before position 0, and an LZMA chunk that does not end exactly at P. All are deferred hardening.
- A decoder row in the size table, `make INSPECTOR=0`, and the kernel breakdown (`kernel/breakdown.sh`, spec 0054), which stays gzip-based.
- A progress message during decode, Web Workers, and streaming decode.
- `tools/compress-experiment.sh` and its test.

## Review tier
`standard`: it replaces the shipped page's decode path and the build tool's write path, and adds a size-critical module.

## Size impact
- **Payload.** xz C1 of DTB then Image is about 397.7 KB (397,076 B for the Image alone, measured, plus about 0.6 KB for the DTB), so about 530.3 KB of base64. The base64 of the gzip payload was about 736.5 KB. Saving: about 206 KB.
- **Code.**
  - The decoder is about 2.0 to 2.6 KB minified (budget 3,072, S1): LZMA2 about 1.6 to 2.0 KB, BCJ about 0.4 to 0.5 KB.
  - The unpacker loses about 90 B (`Response`/`DecompressionStream`).
  - Page and unpacker goes from about 2.4 KB to about 4.5 to 5 KB, against its 10,240 B budget.
  - The emulator budget: 0 B of 12,288 (0%).
- **Total.** About 538 to 541 KB, from 743,166 B. That is still about 14 to 17 KB above 524,288; slice 2 closes the gap (expected about 440 KB, memory proc-20261121-compression-ceiling).
- **Build time.** Seven xz -9e runs per pack, two of them over about 1.2 MB: about +3 to 4 s.
- **Cut first if the decoder is over budget:** (1) hard-code lc/lp/pb to C1 (about 30 to 40 B, at the cost of OQ3's safety); (2) merge the two AUIPC write-backs into one shared tail; (3) one shared bit-tree helper for the length, slot and align decoders.

## Remaining Slices
- **Slice 2, byte-per-char:** replace base64 with a single-byte-charset text encoding of the raw stream, plus its escape rules, aiming at 524,288 B or less overall (#76).
