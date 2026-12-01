// The CM encoder: the packer's side of web/cm.js. Node only, never shipped.
// It lives in tools/ because it is build tooling that produces what ships
// (only tools/ ships). The
// model is imported from web/cm.js, not copied: encoder and decoder must
// predict every bit the same, and a second copy could drift silently.
//
// filter(x) is our RISC-V filter W, encode(y) the arithmetic coder over the
// model, and compress(x) both, with a fallback for inputs W cannot code.

import { model } from '../web/cm.js';

// The filter makes branch targets absolute, so calls to one function become
// repeated bytes the model can predict. x is read as LE32 words w_k at
// i = 4k, scanned while i + 8 <= n (the last whole word, and any trailing
// bytes, are never examined):
// - JAL with rd x1 or x5 (calls; rd & 0x1B = 1 admits exactly those): the
//   target (J-immediate + i) mod 2^21, halved, goes into the top 20 bits,
//   most significant byte first; the low 12 bits (opcode, rd) are kept.
// - AUIPC rd (rd not x0) followed by a 32-bit word that reads rs1 = rd: the
//   pair becomes 0x117 | w2 << 12 (the second word's low 20 bits, whose rs1
//   field holds rd) and the absolute address (AUIPC's upper part + the
//   second word's signed immediate + i), big-endian.
// It is a bijection because a converted JAL keeps its low 12 bits (the
// inverse sees the same JAL test), every converted pair starts with 0x117,
// and pairs skip their second word on both sides. The one word that breaks
// it is an unpaired AUIPC x2 at a scanned position: its low 12 bits are
// 0x117 too, so the inverse would take it for a pair. Then W(x) is
// undefined and filter returns undefined.
export function filter(x) {
  const n = x.length, y = new Uint8Array(n + 3 & -4), D = new DataView(y.buffer);
  y.set(x);
  for (let i = 0; i + 8 <= n; i += 4) {
    const w = D.getInt32(i, true);
    if ((w & 127) === 0x6f && (w >> 7 & 27) === 1) {
      const imm = (w >>> 31) << 20 | (w >>> 12 & 255) << 12 | (w >>> 20 & 1) << 11 | (w >>> 21 & 1023) << 1;
      const a = (imm + i & 0x1fffff) >> 1;
      D.setInt32(i, w & 0xfff | (a >> 16 & 15) << 12 | (a >> 8 & 255) << 16 | (a & 255) << 24, true);
    } else if ((w & 127) === 0x17) {
      const rd = w >> 7 & 31, w2 = D.getInt32(i + 4, true);
      if (rd && rd === (w2 >> 15 & 31) && (w2 & 3) === 3) {
        D.setInt32(i, 0x117 | w2 << 12, true);
        D.setInt32(i + 4, (w & 0xfffff000) + (w2 >> 20) + i | 0);
        i += 4;
      } else if (rd === 2) return;
    }
  }
  return y.slice(0, n);
}

// The arithmetic coder of web/cm.js, encode side: the same interval split,
// and each settled top byte is written. It ends with one byte past a's top
// byte, which with the zeros the decoder reads past the end lies inside
// the final interval. (That byte is at least 1, so the stream never ends in
// a zero that could be dropped.) at[j] is the
// stream length once every bit of the first points[j] bytes is coded, the
// report's measure of what each part of the input cost in context.
export function encode(y, points = []) {
  const n = y.length, out = [], marks = new Int32Array(n + 1);
  let a = 0, b = 4294967295, k = 0;
  // model is the page's generator (it suspends between slices so the page
  // can repaint); the encoder has nothing to show, so it runs it to the end.
  const run = model(n, (p) => {
    const bit = y[k >> 3] >> (7 - (k & 7)) & 1, m = a + Math.floor((b - a) * p);
    if (bit) b = m; else a = m + 1;
    while (!((a ^ b) >>> 24)) { out.push(b >>> 24); a = a << 8 >>> 0; b = (b << 8 | 255) >>> 0; }
    if (!(++k & 7)) marks[k >> 3] = out.length;
    return bit;
  });
  while (!run.next().done);
  out.push((a >>> 24) + 1);
  return { stream: Uint8Array.from(out), at: points.map((j) => marks[j]) };
}

// The payload codec: filtered when W(x) is defined (f = 1), otherwise x as
// it is (f = 0), so every input round-trips. The fallback costs
// compression, which is why the packer says when it happens.
export function compress(x, points = []) {
  const y = filter(x);
  return { ...encode(y ?? x, points), f: y ? 1 : 0 };
}
