// The stage-2 decompressor: unlzma(bytes) decodes a raw LZMA2 stream (what
// `xz --format=raw --riscv --lzma2=...` writes, no .xz header, index or check)
// and then undoes xz's RISC-V BCJ filter over the whole output. Inlined by
// tools/pack.js before web/unpack.js, which calls it once at load.
//
// References: the LZMA SDK's lzma-specification.txt (symbol coding), xz's
// src/liblzma/lzma/lzma2_decoder.c (chunk headers) and simple/riscv.c (BCJ).
//
// Simplifications that are exact for our input, a stream pack.js made:
// - One flat output array and no dictionary window. The payload is smaller
//   than its 64 MiB dictionary, so every distance stays reachable, and
//   dictionary size and dictionary resets can be ignored.
// - Positions (pos_state, the literal position bits) count from the stream
//   start. xz counts from the last dictionary reset, which it writes only in
//   the first chunk, so both agree.
// - Only truncation is detected: every byte read is bounds-checked and
//   throws past the end, so a cut stream can neither return nor hang. Other
//   corrupt input gives some result, but still terminates, because each
//   chunk stops at its unpacked size.
//
// Probability layout in P (indices), from the SDK's CLzmaDec: IsMatch at 0
// and IsRep0Long at 192 (state * 16 + pos_state each), IsRep, IsRepG0,
// IsRepG1, IsRepG2 at 384, 396, 408, 420 (+ state), the distance slot trees
// at 432 (64 per length state), the special-distance reverse trees at 688,
// the align tree at 803, the match and rep length coders at 819 and 1333
// (choice, choice2, 16 low trees, 16 mid trees, one high tree: 514 each),
// and the literal coders at 1846, 0x300 per context. LZMA2 allows at most
// lc + lp = 4, so there are at most 16 literal contexts.
export function unlzma(s) {
  const o = [], P = new Uint16Array(1846 + 0x300 * 16);
  let q = 0, R, C, lc, lp, pb, st, r0, r1, r2, r3, c;
  const next = () => {
    if (q < s.length) return s[q++];
    throw Error('truncated');
  };
  // The chunk header's sizes are big-endian 16-bit values minus one.
  const be16 = () => next() * 256 + next() + 1;
  // Range coder state is kept in plain numbers, not int32: R and C stay
  // below 2^32, and >>> 11 reads R as unsigned. Normalizing after each bit
  // (as the SDK's reference decoder does) reads exactly the bytes the
  // encoder wrote for the chunk.
  const norm = () => {
    if (R < 1 << 24) R *= 256, C = C * 256 + next();
  };
  const bit = (i) => {
    let b = (R >>> 11) * P[i];
    if (C < b) R = b, P[i] += (2048 - P[i]) >> 5, b = 0;
    else R -= b, C -= b, P[i] -= P[i] >> 5, b = 1;
    norm();
    return b;
  };
  // A bit tree of n bits rooted at b + 1: the value, or with rev the bits in
  // reverse order (the distance and align trees are read low bit first).
  const tree = (b, n, rev) => {
    let m = 1, x = 0;
    for (let i = 0; i < n; i++) {
      const t = bit(b + m);
      m += m + t;
      x |= t << i;
    }
    return rev ? x : m - (1 << n);
  };
  // Match length minus 2: 0-7 from a low tree, 8-15 from a mid tree (both per
  // pos_state), 16-271 from the high tree.
  const len = (b, ps) => bit(b) ? bit(b + 1) ? 16 + tree(b + 258, 8) : 8 + tree(b + 130 + ps * 8, 3) : tree(b + 2 + ps * 8, 3);

  while ((c = next())) {
    // 1 and 2: a stored chunk. (0x03-0x7F are invalid and read as stored.)
    if (c < 128) {
      for (let u = be16(); u--;) o.push(next());
      continue;
    }
    const end = o.length + (c & 31) * 65536 + be16(), at = be16();
    if (c > 191) {
      let v = next();
      lc = v % 9, v = v / 9 | 0, lp = v % 5, pb = v / 5 | 0;
    }
    if (c > 159) P.fill(1024), st = r0 = r1 = r2 = r3 = 0;
    // The next chunk starts at the packed size, whatever the coder read.
    const stop = q + at;
    // The coder restarts in every LZMA chunk: one 0 byte, then 4 bytes of
    // code. The 0 byte is read into C too, where it adds nothing.
    C = 0, R = 0xFFFFFFFF;
    for (let i = 5; i--;) C = C * 256 + next();
    while (o.length < end) {
      const n = o.length, ps = n & (1 << pb) - 1;
      if (!bit((st << 4) + ps)) {
        // A literal. After a match (st >= 7) its bits are coded against the
        // byte at rep0 while they agree (off = 256), then plainly (off = 0).
        const b = 1846 + 0x300 * (((n & (1 << lp) - 1) << lc) + (o[n - 1] >> 8 - lc));
        let m = o[n - r0 - 1], off = st < 7 ? 0 : 256, x = 1;
        while (x < 256) {
          m <<= 1;
          const t = m & off, y = bit(b + off + t + x);
          x += x + y;
          off &= y ? t : ~t;
        }
        o.push(x & 255);
        st = st < 4 ? 0 : st < 10 ? st - 3 : st - 6;
        continue;
      }
      let l;
      if (bit(384 + st)) {
        if (!bit(396 + st)) {
          // A short rep: one byte from rep0.
          if (!bit(192 + (st << 4) + ps)) {
            st = st < 7 ? 9 : 11;
            o.push(o[n - r0 - 1]);
            continue;
          }
        } else {
          let d;
          if (!bit(408 + st)) d = r1;
          else {
            if (!bit(420 + st)) d = r2;
            else d = r3, r3 = r2;
            r2 = r1;
          }
          r1 = r0, r0 = d;
        }
        l = len(1333, ps);
        st = st < 7 ? 8 : 11;
      } else {
        r3 = r2, r2 = r1, r1 = r0;
        l = len(819, ps);
        st = st < 7 ? 7 : 10;
        const slot = tree(432 + ((l < 3 ? l : 3) << 6), 6);
        if (slot < 4) r0 = slot;
        else {
          const k = (slot >> 1) - 1;
          r0 = (2 | slot & 1) << k;
          if (slot < 14) r0 += tree(688 + r0 - slot, k, 1);
          else {
            // Direct bits: fixed 50% probability, no model.
            for (let i = k - 4; i--;) {
              R = R >>> 1;
              const y = C >= R;
              if (y) C -= R;
              r0 += y << i + 4;
              norm();
            }
            r0 += tree(803, 4, 1);
          }
        }
      }
      // Byte by byte, so a match may overlap the bytes it is copying.
      for (l += 2; l--;) o.push(o[o.length - r0 - 1]);
    }
    q = stop;
  }

  // The RISC-V BCJ un-filter (xz 5.8, simple/riscv.c, start offset 0), in
  // place. The encoder made JAL targets and AUIPC pairs absolute so repeated
  // calls compress better; this makes them pc-relative again. The pc is the
  // stream offset i. Each skip length is the encoder's, so both make their
  // decisions on the same bytes.
  const O = new Uint8Array(o), D = new DataView(O.buffer);
  for (let i = 0; i + 8 <= O.length; i += 2) {
    if (O[i] == 0xEF) {
      // JAL with rd = x1 or x5 (the call registers); any other rd is skipped.
      const b1 = O[i + 1];
      if (b1 & 0x0D) continue;
      const a = (((b1 & 0xF0) << 13) | (O[i + 2] << 9) | (O[i + 3] << 1)) - i;
      O[i + 1] = (b1 & 15) | (a >> 8 & 0xF0);
      O[i + 2] = (a >> 16 & 15) | (a >> 7 & 16) | (a << 4 & 0xE0);
      O[i + 3] = (a >> 4 & 0x7F) | (a >> 13 & 0x80);
      i += 2;
    } else if ((O[i] & 0x7F) == 0x17) {
      let w = D.getUint32(i, 1), w2;
      if (w & 0xE80) {
        // rd is not x0 or x2. The encoder turned every real pair into the
        // special form below, so a pair here is its "fake pair": an
        // original rd x2 word that looked like the special form, moved out
        // of its way. Undo that; anything that is not a pair is kept.
        w2 = D.getUint32(i + 4, 1);
        if (((w << 8) ^ (w2 - 3)) & 0xF8003) {
          i += 4;
          continue;
        }
        const a = (w & 0xFFFFF000) + (w2 >>> 20);
        w = 0x117 | w2 << 12;
        w2 = a;
      } else {
        // rd is x0 or x2: the encoder's special form of a real AUIPC pair,
        // with the pair's rd in bits 27-31 and the absolute address,
        // big-endian, in the second word. rd x0 or x2 there means it is not.
        const r = w >>> 27;
        if (((w - 0x3117) << 18) >>> 0 >= (r & 0x1D)) {
          i += 2;
          continue;
        }
        const a = D.getUint32(i + 4) - i;
        w2 = (w >>> 12) | (a << 20);
        // + 0x800: the second instruction's 12-bit immediate is signed.
        w = 0x17 | (r << 7) | ((a + 0x800) & 0xFFFFF000);
      }
      D.setUint32(i, w, 1);
      D.setUint32(i + 4, w2, 1);
      i += 6;
    }
  }
  return O;
}
