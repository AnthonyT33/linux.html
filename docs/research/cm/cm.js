// core8.js: the context-mixing model (v-final candidate). See README.md for what each context does.
// CM(x, n, io): x = zeroed Uint8Array(n + 16); the n decoded bytes land at x[16..].
// io(p) codes one bit with P(bit = 1) = p and returns the bit.
function CM(x, n, io) {
  const I = new Int32Array(x.buffer), T = new Int32Array(1 << 23), Q = [], S = [];
  const H = (a, b) => Math.imul(a ^ Math.imul(b + 1, 0x9E3779B1), 0x9E3779B1) ^ a >>> 15;
  const sq = (v) => Q[(v > 11 ? 11 : v < -11 ? -11 : v) * 256 + 2816.5 | 0];
  for (let k = 0, v = 1.67e-5; k < 5633; v *= 1.00391389) Q[k++] = 1 / (1 + 1 / v);
  for (let j = 0, k = 0; j < 4096; S[j++] = (k - 2816) / 256) while (Q[k] * 4096 < j + .5) k++;
  const W = new Float64Array(1664 * 16).fill(.1), V = new Float64Array(768).fill(1 / 3), A = new Float64Array(33792);
  for (let i = 0; i < 33792; i++) A[i] = sq((i % 33 - 16) / 2);
  const st = new Float64Array(16), id = new Int32Array(15), us = new Int32Array(15), cx = new Int32Array(15), wo = new Int32Array(3), dt = new Float64Array(3), pm = new Float64Array(3);
  // match model: remembers where each hash of the last L bytes was last seen and predicts the byte that followed
  const MM = (L) => {
    const t = new Int32Array(1 << 20);
    let q = 0, l = 0;
    return (p) => {
      l = l && x[q] == x[p - 1] ? (q++, l + 1) : 0;
      let h = 0;
      for (let i = 1; i <= L; i++) h = H(h, x[p - i]);
      h >>>= 12;
      if (!l && (q = t[h])) {
        while (l < 64 && x[q - 1 - l] == x[p - 1 - l]) l++;
        if (l < L) l = 0;
      }
      t[h] = p;
      return l ? x[q] | Math.min(l, 31) << 8 : 0;
    };
  };
  const m5 = MM(5), m2 = MM(2);
  for (let p = 16; p < n + 16; p++) {
    const pos = p & 3, b = p - pos >> 2, w1 = I[b - 1], w2 = I[b - 2], part = I[b] & ~(-1 << 8 * pos) | pos << 24;
    const c1 = x[p - 1], c2 = x[p - 2], c3 = x[p - 3], c4 = x[p - 4], o4 = c1 | c2 << 8 | c3 << 16 | c4 << 24, e5 = m5(p);
    [pos, c1 | pos << 8, c1 | c2 << 8 | pos << 16, o4 & 0xffffff | pos << 24, o4, H(o4, x[p - 5] | x[p - 6] << 8), c4 | x[p - 8] << 8 | pos << 16, c1 | c4 << 8 | pos << 16,
      e5 | pos << 16, m2(p) | pos << 16, H(part, w1 & 4095), c2 | c3 << 8 | pos << 16, H(part, w2),
      H(part, w1 & 3968 | (w2 & 3968) << 5 | (I[b - 3] & 3968) << 10), H(part, w1 & 28799 | (w2 & 28799) << 16)].map((v, i) => cx[i] = H(i + 1, v));
    let c0 = 1;
    while (c0 < 256) {
      for (let i = 0; i < 15; i++) {
        const h = Math.imul(cx[i] + c0, 0x9E3779B1);
        let j = h >>> 9, u = T[j];
        if ((u & 511) != (h & 511)) {
          const v = T[j ^ 1];
          if ((v & 511) == (h & 511)) j ^= 1, u = v;
          else (v >> 9 & 15) < (u >> 9 & 15) && (j ^= 1), u = 1 << 31 | h & 511;
        }
        id[i] = j; us[i] = u; st[i] = S[u >>> 20];
      }
      st[15] = .3;
      // three weight sets: by (pos, partial byte), by match length, by the opcode of the instruction
      wo[0] = (pos << 8 | c0) * 16; wo[1] = (1024 + pos * 32 + (e5 ? e5 >> 8 : 31)) * 16; wo[2] = (1152 + ((pos ? x[p - pos] : w1) & 127) * 4 + pos) * 16;
      let d0 = 0, d1 = 0, d2 = 0;
      for (let i = 0; i < 16; i++) { const v = st[i]; d0 += W[wo[0] + i] * v; d1 += W[wo[1] + i] * v; d2 += W[wo[2] + i] * v; }
      pm[0] = sq(dt[0] = d0); pm[1] = sq(dt[1] = d1); pm[2] = sq(dt[2] = d2);
      const dot = V[c0 * 3] * d0 + V[c0 * 3 + 1] * d1 + V[c0 * 3 + 2] * d2;
      const pf = sq(dot), sv = Math.max(-7.99, Math.min(7.99, dot)) * 2 + 16, jj = sv | 0, aw = sv - jj, ai = (pos << 8 | c0) * 33 + jj;
      const y = io(pf + ((A[ai] * (1 - aw) + A[ai + 1] * aw) - pf) * .5);
      for (let m = 0; m < 3; m++) {
        for (let i = 0; i < 16; i++) W[wo[m] + i] += (y - pm[m]) * .004 * st[i];
        V[c0 * 3 + m] += (y - pf) * .002 * dt[m];
      }
      for (let i = 0; i < 15; i++) {
        const u = us[i], k = u >> 9 & 15, q = u >>> 16;
        T[id[i]] = q + ((y * 65535 - q) / (k + 1.1) | 0) << 16 | (k < 9 ? k + 1 : k) << 9 | u & 511;
      }
      A[ai] += (y - A[ai]) * .02 * (1 - aw); A[ai + 1] += (y - A[ai + 1]) * .02 * aw;
      c0 += c0 + y;
    }
    x[p] = c0;
  }
}
module.exports = { CM };
