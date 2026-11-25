// own bijective filter in xz layout. node filters4.js -> payload.hA (jal BE + pairs xz-layout)
const fs = require('fs');
const x = new Uint8Array(fs.readFileSync('payload.bin'));
const bs = (v) => ((v >>> 24) | (v >> 8 & 0xff00) | (v << 8 & 0xff0000) | (v << 24)) | 0;
function fwd(b, o) {
  const out = new Uint8Array(b), I = new Int32Array(out.buffer); let bad = 0, np = 0, nj = 0;
  for (let i = 0, k = 0; i + 8 <= out.length; i += 4, k++) {
    const w = I[k], op = w & 127;
    if (op === 0x6f && ((w >> 7 & 31) & 27) === 1) {
      const imm = ((w >>> 31) << 20 | (w >>> 12 & 255) << 12 | (w >>> 20 & 1) << 11 | (w >>> 21 & 1023) << 1);
      const a = ((imm + i) & 0x1fffff) >> 1; nj++;
      I[k] = (w & 0xfff) | (a >> 16 & 15) << 12 | (a >> 8 & 255) << 16 | (a & 255) << 24;
    } else if (op === 0x17 || (o.lui && op === 0x37)) {
      const rd = w >> 7 & 31, w2 = I[k + 1], u = op === 0x17;
      if (rd && rd === (w2 >> 15 & 31) && o.pairOK(w2)) {
        const addr = ((w & 0xfffff000) + (w2 >> 20) + (u ? i : 0)) | 0; np++;
        I[k] = (u ? 0x117 : 0x137) | (w2 << 12); I[k + 1] = bs(addr); k++; i += 4;
      } else if ((w & 0xfff) === 0x117 || (o.lui && (w & 0xfff) === 0x137)) bad++;
    } else if ((w & 0xfff) === 0x117 || (o.lui && (w & 0xfff) === 0x137)) bad++;
  }
  if (bad) throw new Error('ambiguous auipc x2: ' + bad);
  console.log('pairs', np, 'jals', nj);
  return out;
}
function inv(b, o) {
  const out = new Uint8Array(b), I = new Int32Array(out.buffer);
  for (let i = 0, k = 0; i + 8 <= out.length; i += 4, k++) {
    const w = I[k];
    if ((w & 127) === 0x6f && (((w >> 7 & 31) & 27) === 1)) {
      const a = ((w >>> 12 & 15) << 16 | (w >>> 16 & 255) << 8 | w >>> 24), m = (a * 2 - i) & 0x1fffff;
      I[k] = (w & 0xfff) | (m >> 20 & 1) << 31 | (m >> 1 & 1023) << 21 | (m >> 11 & 1) << 20 | (m >> 12 & 255) << 12;
    } else if ((w & 0xfff) === 0x117 || (o.lui && (w & 0xfff) === 0x137)) {
      const u = (w & 0xfff) === 0x117, a = bs(I[k + 1]) - (u ? i : 0), lo = a << 20 >> 20;
      I[k] = (u ? 0x17 : 0x37) | (w >>> 27) << 7 | (a - lo); I[k + 1] = (w >>> 12) | lo << 20; k++; i += 4;
    }
  }
  return out;
}
const variants = { hL: { lui: 1, pairOK: (w2) => (w2 & 3) === 3 }, hA0: { pairOK: (w2) => (w2 & 3) === 3 }, hB0: { pairOK: (w2) => { const o = w2 & 127; return o === 0x67 || o === 0x03 || o === 0x13 || o === 0x23; } } };
for (const [name, o] of Object.entries(variants)) {
  const f = fwd(x, o), back = inv(f, o);
  console.log(name, Buffer.compare(Buffer.from(back), Buffer.from(x)) === 0 ? 'roundtrip ok' : 'BAD');
  fs.writeFileSync('payload.' + name, f);
}
