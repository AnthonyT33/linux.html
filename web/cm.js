// The stage-3 decoder: uncm(d, n, f) decodes the context-mixing (CM) stream
// d into n bytes and, when f is set, undoes our RISC-V filter. Inlined by
// tools/pack.js before web/unpack.js, which runs it one slice per timer.
// The packer's encoder (tools/cm-encode.js) imports `model` from here, so
// encoder and decoder run one copy of it: two copies could drift apart
// without any error and the page would decode garbage.
//
// How CM works, in short. The stream codes the input one bit at a time, most
// significant bit first. Before each bit the model predicts P(bit = 1) from
// what came before; the arithmetic coder spends about -log2(P) bits on the
// bit that really comes, so good predictions make a short stream. Many
// simple predictors (contexts) each give a guess, and small neural mixers
// learn which to trust. The decoder runs the same model on the bits it has
// already decoded, so it makes the same predictions and can undo the coder.
// It is symmetric: decoding costs as much as encoding (about 8 s per MB in
// Node), but it codes our kernel about 17% smaller than xz did.
//
// Determinism. Encoder and decoder must compute every prediction bit for
// bit the same, in every browser. So the model uses only operations that
// ECMAScript defines exactly: + - * / on doubles, Math.floor/min/max/imul,
// integer ops and typed-array stores. It never calls Math.exp, log, pow, **
// or trig functions (each engine approximates those its own way), nor a
// clock or Math.random. The squash table is built by repeated
// multiplication for that reason. Every table is made fresh in each call,
// so one decode cannot leave state for the next, and two live decodes
// share none. Slicing only suspends and resumes: the arithmetic is the same.
//
// The research behind it (model, constants, contexts and filter, tuned on
// the version 2 Image) is in docs/research/cm/.

// model(n, io) runs the model over n bytes and returns the zero-padded
// buffer x that holds them at x[16..16+n). io(p) codes one bit with
// P(bit = 1) = p and returns the bit: the encoder's io writes the input's
// bit, the decoder's io reads one from the stream. The 16 leading zeros
// let every context read the bytes "before" the start without a test, and
// x is a whole number of words because the model reads it as LE32 words.
// It is a generator so the page can decode in slices: it suspends before
// each byte whose index p in x is a multiple of 65,536, and its return
// value is x. Callers that want it all at once drain it.
export function *model(n, io) {
  const x = new Uint8Array(n + 19 & -4), I = new Int32Array(x.buffer), T = new Int32Array(1 << 23), Q = [], S = [];
  const H = (a, b) => Math.imul(a ^ Math.imul(b + 1, 0x9E3779B1), 0x9E3779B1) ^ a >>> 15;
  // Q is squash (the logistic 1 / (1 + e^-v)) at v = -11 to 11 in steps of
  // 1/256, built as 1 / (1 + 1/r) where r = e^v grows by e^(1/256) per step,
  // which is multiplication only. S, its inverse (stretch), maps a 12-bit
  // probability to the step whose squash is nearest above it.
  const sq = (v) => Q[(v > 11 ? 11 : v < -11 ? -11 : v) * 256 + 2816.5 | 0];
  for (let k = 0, v = 1.67e-5; k < 5633; v *= 1.00391389) Q[k++] = 1 / (1 + 1 / v);
  for (let j = 0, k = 0; j < 4096; S[j++] = (k - 2816) / 256) while (Q[k] * 4096 < j + .5) k++;
  // W: 1,664 sets of 16 mixer weights (1,024 by position and partial byte,
  // 128 by match length, 512 by opcode). V: the final mixer's 3 weights per
  // partial byte. A: the APM, 33 interpolation points per (position, partial
  // byte), each starting at its own squash.
  const W = new Float64Array(1664 * 16).fill(.1), V = new Float64Array(768).fill(1 / 3), A = new Float64Array(33792);
  for (let i = 0; i < 33792; i++) A[i] = sq((i % 33 - 16) / 2);
  const st = new Float64Array(16), id = new Int32Array(15), us = new Int32Array(15), cx = new Int32Array(15), wo = new Int32Array(3), dt = new Float64Array(3), pm = new Float64Array(3);
  // The match model: remembers where each hash of the last L bytes was last
  // seen and predicts the byte that followed, with the match length (capped
  // at 31) as its confidence. Long code repeats (inlined helpers, tables)
  // are where it wins.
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
    // The slice boundary. Only control flow: every table lives in this
    // call's frame, so suspending changes no prediction and the stream is
    // the same as an unsliced run's. p starts at 16, so the first slice is
    // 65,520 bytes and never empty. The yield carries no value: the page
    // tells the last slice by its value alone (web/unpack.js).
    if (!(p & 65535)) yield;
    // RISC-V code is 32-bit words (and 16-bit halves), so most contexts key
    // on pos, the byte's index in its LE word, and on whole earlier words.
    const pos = p & 3, b = p - pos >> 2, w1 = I[b - 1], w2 = I[b - 2], part = I[b] & ~(-1 << 8 * pos) | pos << 24;
    const c1 = x[p - 1], c2 = x[p - 2], c3 = x[p - 3], c4 = x[p - 4], o4 = c1 | c2 << 8 | c3 << 16 | c4 << 24, e5 = m5(p);
    // The 15 contexts, each hashed with its own number:
    //  1 pos; 2 c1; 3 c1,c2; 4 c1..c3; 5 c1..c4; 6 c1..c6 (hashed);
    //  7 c4,c8 (the same byte of the previous two words); 8 c1,c4;
    //  9 the length-5 match (expected byte and length); 10 the length-2 match;
    // 11 the partial word and the low 12 bits of the previous word (opcode, rd);
    // 12 c2,c3; 13 the partial word and the whole word two back;
    // 14 the partial word and the rs/funct bits (mask 3968) of the last 3 words;
    // 15 the partial word and the opcode, funct3 and rs1 bits (mask 28799)
    //    of the last 2 words.
    [pos, c1 | pos << 8, c1 | c2 << 8 | pos << 16, o4 & 0xffffff | pos << 24, o4, H(o4, x[p - 5] | x[p - 6] << 8), c4 | x[p - 8] << 8 | pos << 16, c1 | c4 << 8 | pos << 16,
      e5 | pos << 16, m2(p) | pos << 16, H(part, w1 & 4095), c2 | c3 << 8 | pos << 16, H(part, w2),
      H(part, w1 & 3968 | (w2 & 3968) << 5 | (I[b - 3] & 3968) << 10), H(part, w1 & 28799 | (w2 & 28799) << 16)].map((v, i) => cx[i] = H(i + 1, v));
    // c0 is the byte so far with a leading 1: 1, then 2-3, ... up to 255.
    let c0 = 1;
    while (c0 < 256) {
      // Each context's state for this bit is one 32-bit slot of T: a 16-bit
      // probability, a 4-bit count and a 9-bit check. A slot is looked up in
      // a pair (2-way): on a check miss, the slot with the lower count is
      // replaced with a fresh one (probability 1/2).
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
      // Three mixers with weight sets chosen by (pos, partial byte), by
      // match length, and by the opcode of the current instruction; a final
      // mixer per partial byte averages them, and the APM refines that.
      wo[0] = (pos << 8 | c0) * 16; wo[1] = (1024 + pos * 32 + (e5 ? e5 >> 8 : 31)) * 16; wo[2] = (1152 + ((pos ? x[p - pos] : w1) & 127) * 4 + pos) * 16;
      let d0 = 0, d1 = 0, d2 = 0;
      for (let i = 0; i < 16; i++) { const v = st[i]; d0 += W[wo[0] + i] * v; d1 += W[wo[1] + i] * v; d2 += W[wo[2] + i] * v; }
      pm[0] = sq(dt[0] = d0); pm[1] = sq(dt[1] = d1); pm[2] = sq(dt[2] = d2);
      const dot = V[c0 * 3] * d0 + V[c0 * 3 + 1] * d1 + V[c0 * 3 + 2] * d2;
      const pf = sq(dot), sv = Math.max(-7.99, Math.min(7.99, dot)) * 2 + 16, jj = sv | 0, aw = sv - jj, ai = (pos << 8 | c0) * 33 + jj;
      const y = io(pf + ((A[ai] * (1 - aw) + A[ai + 1] * aw) - pf) * .5);
      // Learn from the bit: each mixer moves along its error gradient, each
      // slot's probability moves toward the bit by 1 / (count + 1.1), and
      // the two APM points move toward it by their interpolation weight.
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
  return x;
}

// The decoder. The coder keeps the interval [a, b] of 32-bit values and x,
// the 4 stream bytes it is looking at. Each bit splits the interval at m in
// proportion to p: x <= m means 1. Once a and b agree on their top byte,
// that byte is settled: shift it out and the next stream byte into x. Past
// the end of d, d[q] is undefined, which | reads as 0: the final
// interval holds the last byte followed by zeros, and a cut stream still
// ends after n bytes.
//
// Then the inverse filter (tools/cm-encode.js has the forward one and why
// it is a bijection). Words i = 4k - 16 of the output, scanned while
// i + 8 <= n, as the encoder scanned them:
// - a JAL with rd x1 or x5 holds a 20-bit absolute target in its top 20 bits
//   (bits 12-15, then 16-23, then 24-31 most significant first); subtract i
//   and put the J-immediate back;
// - a word whose low 12 bits are 0x117 starts a converted AUIPC pair: the
//   next word is the absolute address, big-endian. Subtract i and split it
//   into AUIPC's upper part and the second word's signed 12-bit immediate
//   (hence addr - lo), and the pair's register from bits 27-31.
//
// uncm is a generator too: yield* passes model's slices through, so each
// next() decodes one slice, and the last returns the n bytes.
export function *uncm(d, n, f) {
  let a = 0, b = 4294967295, x = 0, q = 0;
  for (let i = 4; i--;) x = (x << 8 | d[q++]) >>> 0;
  const o = yield* model(n, (p) => {
    const m = a + Math.floor((b - a) * p), y = x <= m ? (b = m, 1) : (a = m + 1, 0);
    while (!((a ^ b) >>> 24)) { a = a << 8 >>> 0; b = (b << 8 | 255) >>> 0; x = (x << 8 | d[q++]) >>> 0; }
    return y;
  }), I = new Int32Array(o.buffer);
  if (f) for (let k = 4; k < (n >> 2) + 3; k++) {
    const w = I[k], i = 4 * k - 16;
    if ((w & 127) == 111 && (w >> 7 & 27) == 1) {
      const m = ((w >>> 12 & 15) << 16 | (w >>> 16 & 255) << 8 | w >>> 24) * 2 - i;
      I[k] = w & 4095 | (m >> 20 & 1) << 31 | (m >> 1 & 1023) << 21 | (m >> 11 & 1) << 20 | (m >> 12 & 255) << 12;
    } else if ((w & 4095) == 279) {
      const addr = (o[4 * k + 4] << 24 | o[4 * k + 5] << 16 | o[4 * k + 6] << 8 | o[4 * k + 7]) - i, lo = addr << 20 >> 20;
      I[k] = 23 | (w >>> 27) << 7 | addr - lo;
      I[++k] = w >>> 12 | lo << 20;
    }
  }
  return o.subarray(16, n + 16);
}
