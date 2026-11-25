// codec.js: node codec.js enc|dec core.js in out [n]  ; or exports
const fs = require('fs');
function enc(CM, data) {
  const n = data.length, out = []; let a = 0, b = 4294967295, k = 0;
  CM(new Uint8Array(n + 16), n, (p) => {
    const y = data[k >> 3] >> (7 - (k & 7)) & 1; k++;
    const m = a + Math.floor((b - a) * p);
    if (y) b = m; else a = m + 1;
    while (!((a ^ b) >>> 24)) { out.push(b >>> 24); a = a << 8 >>> 0; b = (b << 8 | 255) >>> 0; }
    return y;
  });
  out.push((a >>> 24) + 1); // decoder pads with zeros; (top byte + 1) followed by zeros lies in (a, b]
  while (out.length && out[out.length - 1] === 0) out.pop();
  return Uint8Array.from(out);
}
function dec(CM, d, n) {
  let a = 0, b = 4294967295, x = 0, q = 0; const o = new Uint8Array(n + 16);
  for (let i = 4; i--;) x = (x << 8 | d[q++]) >>> 0;
  CM(o, n, (p) => {
    const m = a + Math.floor((b - a) * p), y = x <= m ? (b = m, 1) : (a = m + 1, 0);
    while (!((a ^ b) >>> 24)) { a = a << 8 >>> 0; b = (b << 8 | 255) >>> 0; x = (x << 8 | d[q++]) >>> 0; }
    return y;
  });
  return o.subarray(16);
}
module.exports = { enc, dec };
if (require.main === module) {
  const { CM } = require(process.argv[2]); const data = new Uint8Array(fs.readFileSync(process.argv[3]));
  let t = Date.now(); const e = enc(CM, data); console.log('enc bytes', e.length, 'sec', (Date.now() - t) / 1000);
  fs.writeFileSync(process.argv[4] || 'out.cm', e);
  t = Date.now(); const r = dec(CM, e, data.length); const dsec = (Date.now() - t) / 1000;
  console.log('dec sec', dsec, Buffer.compare(Buffer.from(r), Buffer.from(data)) === 0 ? 'ROUNDTRIP OK' : 'MISMATCH');
}
