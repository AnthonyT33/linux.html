// node mkdec2.js core.js out.js [nofilter]: shipped decoder source U(d, n) = Uint8Array(n)
const fs = require('fs');
const core = fs.readFileSync(process.argv[2], 'utf8').replace(/module\.exports.*\n?/, '');
const nof = process.argv[4] === 'nofilter';
const uf = fs.readFileSync('unfilter.js', 'utf8');
const U = `
function U(d, n) {
  let a = 0, b = 4294967295, x = 0, q = 0;
  for (let i = 4; i--;) x = (x << 8 | d[q++]) >>> 0;
  const o = new Uint8Array(n + 16);
  CM(o, n, (p) => {
    const m = a + Math.floor((b - a) * p), y = x <= m ? (b = m, 1) : (a = m + 1, 0);
    while (!((a ^ b) >>> 24)) { a = a << 8 >>> 0; b = (b << 8 | 255) >>> 0; x = (x << 8 | d[q++]) >>> 0; }
    return y;
  });
  ${nof ? '' : 'UF(o, n);'}
  return o.subarray(16);
}
`;
fs.writeFileSync(process.argv[3], core + (nof ? '' : uf) + U);
