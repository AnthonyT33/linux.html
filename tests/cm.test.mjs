// The context-mixing payload codec (spec 0058, issue #77): `uncm(d, n, f)` of web/cm.js (the page's decoder) and `filter`, `encode`
// and `compress` of tools/cm-encode.js (the packer's encoder, which imports the model from web/cm.js). "Round-trips" means that
// with c = compress(x), uncm(c.stream, x.length, c.f) is a Uint8Array of x's length and bytes; "raw" skips the filter
// (encode, f = 0). The filter cases are 4 KiB zero buffers with a few words at known offsets; each asserts first that the filter
// converted or kept exactly those bytes (the precondition), then that compress picked the filter (f = 1), then that the buffer
// round-trips. The RISC-V words are built here from the ISA, and the expected filter output is typed from the spec's layout.
// Both modules are imported inside each test, so a missing module fails that test and not the whole file. CM4 and CM5 need the
// reference Image and `make kernel`; S1 and D2 need terser; CM4 uses xz as a yardstick only.
// Since spec 0064 `model` and `uncm` are generators that suspend between slices of 49,152 to 65,536 bytes, so every caller here
// drains them (`drain` of pack-page.mjs, the done value) and G1 to G3 pin the slicing itself.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { C1, REF_IMAGE, REPO, bytes, drain, needsTerser, needsXzBuild, prng, slices, xz } from './pack-page.mjs';

const cm = () => import('../web/cm.js');
const enc = () => import('../tools/cm-encode.js');

const tag = (x) => Object.prototype.toString.call(x);
const buf = (a) => Buffer.from(a.buffer, a.byteOffset, a.length);
const noise = (n, seed) => bytes(n, prng(seed));
const cat = (...a) => Uint8Array.from(Buffer.concat(a.map((x) => Buffer.from(x))));
const firstDiff = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };

function assertSame(got, want, what) {
  assert.equal(tag(got), '[object Uint8Array]', `${what}: not a Uint8Array`);
  assert.equal(got.length, want.length, `${what}: length`);
  if (!buf(got).equals(buf(want))) assert.fail(`${what}: bytes differ, first at ${firstDiff(got, want)}`);
}

async function rawRoundTrips(x, what) {
  const { uncm } = await cm(), { encode } = await enc();
  assertSame(drain(uncm(Uint8Array.from(encode(x).stream), x.length, 0)), x, `${what} (raw)`);
}

async function roundTrips(x, what) {
  const { uncm } = await cm(), { compress } = await enc();
  const c = compress(x);
  assertSame(drain(uncm(Uint8Array.from(c.stream), x.length, c.f)), x, what);
  return c;
}

test('CM1 empty, one-byte, short, ascending and 4,097-byte inputs round-trip raw and filtered, and empty gives the stream 01', async () => {
  const cases = [
    ['[0x00]', Uint8Array.of(0)], ['[0xFF]', Uint8Array.of(255)],
    ...[2, 3, 5, 6, 7].map((n) => [`${n} seeded bytes`, noise(n, 100 + n)]),
    ['the 256 values ascending', Uint8Array.from({ length: 256 }, (_, i) => i)],
    ['4,097 seeded bytes', noise(4097, 4097)],
  ];
  const { encode, compress } = await enc();
  const e = encode(new Uint8Array(0)).stream, c = compress(new Uint8Array(0)).stream;
  assert.deepStrictEqual([...e], [1], 'encode of empty input');
  assert.deepStrictEqual([...c], [1], 'compress of empty input');
  await rawRoundTrips(new Uint8Array(0), 'empty');
  await roundTrips(new Uint8Array(0), 'empty');
  for (const [name, x] of cases) {
    await rawRoundTrips(x, name);
    await roundTrips(x, name);
  }
});

const cm2Input = () => cat(new Uint8Array(300000), new Uint8Array(300).fill(0xaa), Buffer.from('ab'.repeat(50000)), Uint8Array.of(1), noise(70000, 70), noise(70000, 70));

test('CM2 long runs, a repeated pair, a lone 0x01 and a noise block twice round-trip raw and filtered', { timeout: 180000 }, async (t) => {
  const x = cm2Input();
  await rawRoundTrips(x, 'CM2');
  const c = await roundTrips(x, 'CM2');
  t.diagnostic(`CM2: ${x.length} B in, stream ${c.stream.length} B, f ${c.f}`);
});

test('CM3 65,536 bytes of noise that the filter rejects (f = 0) round-trip raw and through compress', async () => {
  const { compress } = await enc();
  const x = noise(65536, 3);
  assert.equal(compress(x).f, 0, 'the fixture no longer holds an ambiguous word, so it does not reach the unfiltered path');
  await rawRoundTrips(x, 'CM3');
  await roundTrips(x, 'CM3');
});

needsXzBuild('CM4 the first 256 KiB of the reference Image round-trips in 10 s, and the stream is at most 0.95 of xz with the old chain', { timeout: 120000 }, async (t) => {
  const { filter, compress } = await enc(), { uncm } = await cm();
  const x = Uint8Array.from(readFileSync(REF_IMAGE).subarray(0, 262144));
  const y = filter(x);
  assert.ok(y, 'the filter rejects this window of the reference Image: move the window');
  let changed = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) changed++;
  assert.ok(changed >= 1000, `the filter changes ${changed} bytes of this window, fewer than 1,000: move the window`);
  const c = compress(x);
  const started = performance.now();
  const got = drain(uncm(Uint8Array.from(c.stream), x.length, c.f));
  const seconds = (performance.now() - started) / 1000;
  assertSame(got, x, 'CM4');
  const ref = xz(C1, Buffer.from(x)).length;
  t.diagnostic(`CM4: stream ${c.stream.length} B, xz C1 ${ref} B (${(c.stream.length / ref).toFixed(3)}), f ${c.f}, decode ${seconds.toFixed(1)} s, filter changes ${changed} B`);
  assert.ok(seconds <= 10, `the decode took ${seconds.toFixed(1)} s`);
  assert.ok(c.stream.length <= 0.95 * ref, `the stream is ${c.stream.length} B against xz ${ref} B: ${(c.stream.length / ref).toFixed(3)} of it`);
});

const KERNEL = join(REPO, 'build', 'kernel', 'Image');
test('CM5 our kernel Image is filtered (f = 1), round-trips, and decodes in 20 s', { timeout: 180000, skip: existsSync(KERNEL) ? false : 'build/kernel/Image is missing: run `make kernel`' }, async (t) => {
  const { compress } = await enc(), { uncm } = await cm();
  const x = Uint8Array.from(readFileSync(KERNEL));
  const c = compress(x);
  assert.equal(c.f, 1, 'our kernel needs the unfiltered fallback');
  const started = performance.now();
  const got = drain(uncm(Uint8Array.from(c.stream), x.length, c.f));
  const seconds = (performance.now() - started) / 1000;
  assertSame(got, x, 'CM5');
  t.diagnostic(`CM5: ${x.length} B in, stream ${c.stream.length} B, decode ${seconds.toFixed(1)} s`);
  assert.ok(seconds <= 20, `the decode took ${seconds.toFixed(1)} s`);
});

// RISC-V words, from the ISA manual.
const jal = (rd, imm) => ((imm >>> 20 & 1) << 31 | (imm >>> 1 & 0x3ff) << 21 | (imm >>> 11 & 1) << 20 | (imm >>> 12 & 0xff) << 12 | rd << 7 | 0x6f) >>> 0;
const auipc = (rd, imm20) => (imm20 << 12 | rd << 7 | 0x17) >>> 0;
const itype = (op, f3, rd, rs1, imm) => ((imm & 0xfff) << 20 | rs1 << 15 | f3 << 12 | rd << 7 | op) >>> 0;
const addi = (rd, rs1, imm) => itype(0x13, 0, rd, rs1, imm);
const jalr = (rd, rs1, imm) => itype(0x67, 0, rd, rs1, imm);
const lw = (rd, rs1, imm) => itype(0x03, 2, rd, rs1, imm);

const view = (x) => new DataView(x.buffer, x.byteOffset, x.length);
const put = (x, at, ...words) => { words.forEach((w, k) => view(x).setUint32(at + 4 * k, w >>> 0, true)); return x; };
const word = (x, at) => view(x).getUint32(at, true);
const page = (...cases) => cases.reduce((x, [at, ...words]) => put(x, at, ...words), new Uint8Array(4096));
const be = (v) => [v >>> 24, v >>> 16 & 255, v >>> 8 & 255, v & 255];
const pairWord = (w2) => (0x117 | w2 << 12) >>> 0;

// Asserts the precondition on `filter(x)` (every `changed` range differs from x, every `kept` range is equal), that `expect`ed
// words are in the output, then f = 1 and the round trip.
async function filterCase(x, what, { changed = [], kept = [], words = {}, bytes: want = {} } = {}) {
  const { filter, compress } = await enc();
  const y = filter(x);
  assert.ok(y, `${what}: the filter is undefined`);
  assert.equal(tag(y), '[object Uint8Array]', `${what}: the filter returned ${tag(y)}`);
  assert.equal(y.length, x.length, `${what}: filter length`);
  for (const [from, to] of changed) assert.ok(!buf(y).subarray(from, to).equals(buf(x).subarray(from, to)), `${what}: bytes ${from} to ${to} were kept, not converted`);
  for (const [from, to] of kept) assert.ok(buf(y).subarray(from, to).equals(buf(x).subarray(from, to)), `${what}: bytes ${from} to ${to} were converted, not kept`);
  for (const [at, w] of Object.entries(words)) assert.equal(word(y, Number(at)).toString(16), (w >>> 0).toString(16), `${what}: filtered word at ${at}`);
  for (const [at, b] of Object.entries(want)) assert.deepStrictEqual([...y.subarray(Number(at), Number(at) + b.length)], b, `${what}: filtered bytes at ${at}`);
  assert.equal(compress(x).f, 1, `${what}: compress did not take the filter`);
  await roundTrips(x, what);
}

test('W1 a JAL with rd x1 or x5 becomes an absolute target (every immediate bit, a wrap below 0), other rd and a halfword-aligned JAL are kept', async () => {
  const J1 = [64, 1, 0xffe], J2 = [128, 5, -0x24], J3 = [16, 1, -0x1000];
  const bit = (b) => [J1, J2, J3].map(([, , imm]) => imm >>> b & 1);
  for (let b = 1; b <= 20; b++) assert.ok(bit(b).includes(0) && bit(b).includes(1), `no case has immediate bit ${b} both set and clear`);
  const words = { 64: 0x1f0800ef, 128: 0x2e0002ef, 16: 0x08f8f0ef };
  for (const [at, rd, imm] of [J1, J2, J3]) {
    await filterCase(page([at, jal(rd, imm)]), `JAL x${rd} at ${at}, imm ${imm}`, { changed: [[at, at + 4]], words: { [at]: words[at] } });
  }
  for (const rd of [0, 3, 9, 17]) {
    await filterCase(page([64, jal(rd, 0x100)]), `JAL x${rd}`, { kept: [[64, 68]] });
  }
  const odd = new Uint8Array(4096);
  view(odd).setUint32(402, jal(1, 0x100), true);
  await filterCase(odd, 'JAL x1 at an offset of 2 mod 4', { kept: [[400, 408]] });
});

test('W2 an AUIPC and a following word that uses its register become one converted pair; every other shape is kept', async () => {
  const pairs = [
    ['A1 auipc x5, addi x5', 64, auipc(5, 0x12345), addi(5, 5, 0x678), 0x123456b8],
    ['A2 auipc x10, jalr x1, -4(x10)', 200, auipc(10, 0x1000), jalr(1, 10, -4), 0x010000c4],
    ['A3 auipc x6, lw imm 0x7FF', 300, auipc(6, 2), lw(7, 6, 0x7ff), 0x0000292b],
    ['A3 auipc x6, lw imm -2048', 300, auipc(6, 2), lw(7, 6, -2048), 0x0000192c],
    ['A4 auipc x2, addi x2, x2', 400, auipc(2, 0xfffff), addi(2, 2, -1), 0xfffff18f],
  ];
  for (const [name, at, w, w2, addr] of pairs) {
    await filterCase(page([at, w, w2]), name, { changed: [[at, at + 8]], words: { [at]: pairWord(w2) }, bytes: { [at + 4]: be(addr) } });
  }
  const a = auipc(5, 0x12345);
  await filterCase(page([64, a, addi(7, 6, 0)]), 'A5 auipc x5 then a word with rs1 x6', { kept: [[64, 72]] });
  for (const low of [0, 1, 2]) {
    await filterCase(page([64, a, 5 << 15 | low]), `A6 auipc x5 then rs1 x5 with low bits ${low}`, { kept: [[64, 72]] });
  }
  await filterCase(page([64, auipc(0, 0x12345), addi(0, 0, 0)]), 'A7 auipc x0 then rs1 x0 with low bits 11', { kept: [[64, 72]] });
  await filterCase(page([64, a, jal(1, 0x100)]), 'A8 auipc x5 kept, then a JAL x1 converted', { kept: [[64, 68]], changed: [[68, 72]], words: { 68: 0xa20000ef } });

  const jal9 = jal(1, 0x128004);
  await filterCase(page([500, a, jal9]), 'A9a a pair whose second word is a JAL x1', { changed: [[500, 508]], words: { 500: pairWord(jal9) }, bytes: { 504: be(0x123449f8) } });
  await filterCase(page([64, auipc(5, 0xef000), addi(5, 5, 0), jal(1, 0x100)], [128, auipc(5, 0x17010), addi(5, 5, 0), jal(1, 0x100)]),
    'A9b a pair whose stored address reads as a JAL x1 and one that reads as an AUIPC x2, each followed by a fresh JAL x1',
    { changed: [[64, 80], [128, 144]], words: { 72: 0xa40000ef, 136: 0xc40000ef }, bytes: { 68: be(0xef000040), 132: be(0x17010080) } });
});

test('W3 only whole words with a word after them are scanned: the window ends at 4 * floor(n / 4) - 8, and n = 7 and n = 8 are the smallest cases', async () => {
  for (let r = 0; r < 4; r++) {
    const n = 4096 + r, L = 4096;
    const sized = (...cases) => { const x = new Uint8Array(n); cases.forEach(([at, ...ws]) => put(x, at, ...ws)); return x; };
    await filterCase(sized([L - 8, auipc(5, 0x12345), addi(5, 5, 0x10)]), `n ${n}: a pair at ${L - 8}`, { changed: [[L - 8, L]] });
    await filterCase(sized([L - 4, jal(1, 0x100)]), `n ${n}: a JAL x1 at the last whole word`, { kept: [[L - 4, L]] });
    if (r) {
      const x = new Uint8Array(n);
      x.set([0xef, 0, 0].slice(0, r), L);
      await filterCase(x, `n ${n}: ${r} trailing bytes of a JAL x1`, { kept: [[L, n]] });
    }
  }
  await filterCase(Uint8Array.of(0xef, 0, 0, 0x10, 0, 0, 0), 'n 7: a JAL x1 at 0, nothing scanned', { kept: [[0, 7]] });
  const eight = put(new Uint8Array(8), 0, auipc(5, 0x12345), addi(5, 5, 0x10));
  await filterCase(eight, 'n 8: a pair at 0', { changed: [[0, 8]], bytes: { 4: be(0x12345010) } });
});

test('W4 an AUIPC x2 that no pair uses makes the input unrepresentable (f = 0, still round-trips); at the last whole word or as a pair second word it does not', async () => {
  const { filter, compress } = await enc();
  const a = auipc(2, 0x12345);
  for (const [name, x] of [
    ['(a) an unpaired auipc x2 with rs1 x6 next', page([64, a, addi(7, 6, 0)])],
    ['(b) auipc x2 then rs1 x2 with low bits 01', page([64, a, 2 << 15 | 1])],
  ]) {
    assert.equal(filter(x), undefined, `${name}: the filter is defined`);
    assert.equal(compress(x).f, 0, `${name}: f`);
    await roundTrips(x, name);
  }
  await filterCase(page([4092, a]), '(c) auipc x2 at the last whole word', { kept: [[4092, 4096]] });
  await filterCase(page([64, auipc(5, 0x12345), 0x28 << 12 | 2 << 7 | 0x17]), '(d) auipc x2 as the second word of a pair', { changed: [[64, 72]] });
});

// A deterministic mix of every shape the filter looks at. An AUIPC x2 that the scan reaches unpaired is rewritten as AUIPC x3.
function dense(seed, n = 65536) {
  const next = prng(seed), pick = (a) => a[Math.floor(next() * a.length)], r32 = () => Math.floor(next() * 4294967296) >>> 0;
  const rd = () => pick([0, 1, 5, 5, 1, 3, 9, 17, Math.floor(next() * 32)]);
  const words = [];
  while (words.length < n / 4) {
    const k = next();
    if (k < 0.2) words.push(auipc(pick([0, 5, 5, Math.floor(next() * 32)]), r32() >>> 12));
    else if (k < 0.45) {
      const reg = pick([0, 5, 5, 2, 10, Math.floor(next() * 32)]);
      words.push(auipc(reg, r32() >>> 12), ((r32() & ~(31 << 15)) | reg << 15 | 3) >>> 0);
    } else if (k < 0.65) words.push(jal(rd(), r32() & 0x1ffffe));
    else if (k < 0.8) words.push((r32() | 3) >>> 0);
    else words.push(r32());
  }
  words.length = n / 4;
  for (let k = 0; 4 * k + 8 <= n;) {
    const w = words[k];
    if ((w & 127) === 0x6f && (w >> 7 & 27) === 1) k++;
    else if ((w & 127) === 0x17) {
      const reg = w >> 7 & 31, w2 = words[k + 1];
      if (reg && reg === (w2 >> 15 & 31) && (w2 & 3) === 3) k += 2;
      else if (reg === 2) words[k] = (w & ~0xf80 | 3 << 7) >>> 0;
      else k++;
    } else k++;
  }
  const x = new Uint8Array(n);
  words.forEach((w, k) => view(x).setUint32(4 * k, w, true));
  return x;
}

test('W5 three dense 64 KiB mixes of AUIPC, pairs, JAL and halfwords change at least 1,000 bytes and round-trip', { timeout: 120000 }, async () => {
  const { filter } = await enc();
  for (const seed of [1, 2, 3]) {
    const x = dense(seed), y = filter(x);
    assert.ok(y, `seed ${seed}: the fixture holds an unpaired auipc x2, so the filter is undefined`);
    let changed = 0;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) changed++;
    assert.ok(changed >= 1000, `seed ${seed}: the filter changes ${changed} bytes`);
    await roundTrips(x, `dense seed ${seed}`);
  }
});

const textOf = (n, seed) => {
  const next = prng(seed), words = ['kernel', 'page', 'byte', 'stream', 'model', 'shell', 'linux', 'html', 'one', 'file', 'boot', 'prompt'];
  let s = '';
  while (s.length < n) s += `${words[Math.floor(next() * words.length)]}${next() < 0.1 ? '.\n' : ' '}`;
  return Buffer.from(s.slice(0, n));
};

test('T1 a cut, flipped or empty stream makes uncm throw or return exactly n bytes, never hang', { timeout: 60000 }, async () => {
  const { uncm } = await cm(), { compress } = await enc();
  const R = cat(textOf(50000, 1), noise(20000, 2), textOf(50000, 3));
  const c = compress(R), S = Uint8Array.from(c.stream), N = S.length;
  const flipped = Uint8Array.from(S);
  flipped[Math.floor(N / 2)] ^= 0xff;
  const cases = [...[0, 1, 2, 4, Math.floor(N / 2), N - 1].map((k) => [`cut to ${k} of ${N}`, S.slice(0, k), R.length, c.f]), [`byte ${Math.floor(N / 2)} flipped`, flipped, R.length, c.f], ['an empty stream, n 100,000', new Uint8Array(0), 100000, 1]];
  for (const [name, d, n, f] of cases) {
    let got;
    try { got = drain(uncm(d, n, f)); } catch (e) { if (e?.code === 'ERR_ASSERTION') throw e; continue; }
    assert.equal(tag(got), '[object Uint8Array]', `${name}: ${tag(got)}`);
    assert.equal(got.length, n, `${name}: length`);
  }
});

test('D1 two encodes of one input give one stream, and decodes interleaved with encodes of another input still give the originals', { timeout: 180000 }, async () => {
  const { uncm } = await cm(), { compress } = await enc();
  const a = cm2Input(), b = dense(1);
  const sa1 = compress(a), sa2 = compress(a), sb = compress(b);
  assert.deepStrictEqual([sa1.f, [...sa1.stream]], [sa2.f, [...sa2.stream]], 'the second encode of the same input differs');
  assertSame(drain(uncm(Uint8Array.from(sa1.stream), a.length, sa1.f)), a, 'decode of a');
  assertSame(drain(uncm(Uint8Array.from(sb.stream), b.length, sb.f)), b, 'decode of b');
  assertSame(drain(uncm(Uint8Array.from(sa1.stream), a.length, sa1.f)), a, 'second decode of a');
});

// io(p) of `model` codes one bit and returns it: here it hands out the bits of `src`, most significant bit first, and counts its calls.
function bitsOf(src) {
  let k = 0;
  const io = () => src[k >> 3] >> (7 - (k++ & 7)) & 1;
  io.calls = () => k;
  return io;
}

// Drives model(n, io) with next(), returning the bytes coded in each slice (io calls / 8, asserted to be whole), the done value
// and the total io calls.
async function modelSlices(n, seed) {
  const { model } = await cm(), src = noise(n, seed), io = bitsOf(src), it = model(n, io);
  assert.equal(typeof it?.next, 'function', `model(n, io) returned ${tag(it)}, a generator was expected`);
  const sizes = [];
  let r, before = 0;
  do {
    r = it.next();
    const calls = io.calls() - before;
    assert.equal(calls % 8, 0, `slice ${sizes.length + 1} made ${calls} io calls, not a whole number of bytes`);
    sizes.push(calls / 8);
    before = io.calls();
    assert.ok(sizes.length <= 100, 'more than 100 slices');
  } while (!r.done);
  return { src, sizes, x: r.value, calls: io.calls() };
}

test('G1 model(140,000, io) suspends into slices of 49,152 to 65,536 bytes (the last at most 65,536) that add up to n, and the done value holds the bytes the io bits spell', { timeout: 120000 }, async () => {
  const n = 140000, { src, sizes, x, calls } = await modelSlices(n, 140000);
  const last = sizes.at(-1);
  assert.ok(sizes.length >= 3, `${sizes.length} slices: ${sizes}`);
  sizes.slice(0, -1).forEach((b, i) => assert.ok(b >= 49152 && b <= 65536, `slice ${i + 1} codes ${b} bytes, outside 49,152 to 65,536`));
  assert.ok(last <= 65536, `the last slice codes ${last} bytes, above 65,536`);
  assert.equal(sizes.reduce((a, b) => a + b, 0), n, `the slices ${sizes} do not add up to n`);
  assert.equal(calls, 8 * n, 'total io calls');
  assertSame(Uint8Array.from(x.subarray(16, 16 + n)), src, 'x[16..16+n)');
});

test('G1b model(1,000, io) is one slice: the first next() is done, with the bytes the io bits spell', async () => {
  const n = 1000, { src, sizes, x } = await modelSlices(n, 1000);
  assert.deepStrictEqual(sizes, [n], 'the first next() of a 1,000-byte model was not its last');
  assertSame(Uint8Array.from(x.subarray(16, 16 + n)), src, 'x[16..16+n)');
});

// A text-like input (compressible, with no AUIPC x2 words) with a JAL x1 every 256 bytes that calls one address: the filter turns
// each into the same absolute target, so compress takes it (f = 1).
function jalMix(n) {
  const x = Uint8Array.from(textOf(n, 64));
  for (let at = 64; at + 4 <= n; at += 256) put(x, at, jal(1, 100000 - at));
  return x;
}

test('G2 uncm(stream, n, 1) of a filtered 140,000-byte input suspends at least twice, and its done value is the input byte for byte', { timeout: 120000 }, async () => {
  const { uncm } = await cm(), { compress, filter } = await enc();
  const x = jalMix(140000), c = compress(x);
  assert.ok(!buf(filter(x)).equals(buf(x)), 'the filter does not change the input');
  assert.equal(c.f, 1, 'compress did not take the filter');
  const { value, suspended } = slices(uncm(Uint8Array.from(c.stream), x.length, 1));
  assert.ok(suspended >= 2, `uncm suspended ${suspended} times`);
  assertSame(value, x, 'G2');
});

test('G3 two uncm generators advanced alternately, one next() at a time, each end with their own input', { timeout: 120000 }, async () => {
  const { uncm } = await cm(), { compress } = await enc();
  const inputs = [Uint8Array.from(textOf(70000, 7)), cat(textOf(35000, 8), noise(35000, 9))].map((x) => ({ x, c: compress(x) }));
  assert.notDeepEqual([...inputs[0].x.subarray(0, 64)], [...inputs[1].x.subarray(0, 64)], 'the two inputs start alike');
  const live = inputs.map(({ x, c }) => {
    const it = uncm(Uint8Array.from(c.stream), x.length, c.f);
    assert.equal(typeof it?.next, 'function', `uncm returned ${tag(it)}, a generator was expected`);
    return { it, r: { done: false }, suspended: 0 };
  });
  while (live.some((d) => !d.r.done)) {
    for (const d of live) if (!d.r.done) { d.r = d.it.next(); if (!d.r.done) d.suspended++; }
  }
  live.forEach((d, i) => {
    assert.ok(d.suspended >= 1, `decode ${i} never suspended, so the two were not interleaved`);
    assertSame(d.r.value, inputs[i].x, `decode ${i}`);
  });
});

const BANNED = /Math\.(exp|expm1|log|log1p|log2|log10|pow|sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|asinh|acosh|atanh|cbrt|hypot|random)\b/;

// web/cm.js as pack minifies it (its `export` words dropped, as inlining does), alone, with its exports kept from removal.
async function minifiedCm() {
  const names = Object.keys(await cm());
  const source = readFileSync(join(REPO, 'web', 'cm.js'), 'utf8').replace(/\r\n/g, '\n').replace(/^export (?=(const|let|function|class) )/gm, '');
  const r = spawnSync(`terser --toplevel -m -c "passes=3,top_retain=[${names.join(',')}]" -f ascii_only`, { input: source, encoding: 'utf8', shell: true });
  assert.equal(r.status, 0, `terser failed: ${r.stderr}`);
  return r.stdout.trim().replace(/;$/, '');
}

needsTerser('D2 the minified decoder uses no Math function that engines approximate, no **, no Date, no performance', async () => {
  const text = await minifiedCm();
  const hit = BANNED.exec(text);
  assert.equal(hit, null, `the text holds ${hit?.[0]}`);
  assert.ok(!/Math(?!\.[a-z])/.test(text), 'Math is used other than as Math.name, so the check above could miss a banned function');
  assert.ok(!text.includes('**'), 'the text holds **');
  assert.ok(!/\bDate\b/.test(text), 'the text holds Date');
  assert.ok(!/\bperformance\b/.test(text), 'the text holds performance');
});

// A child process starts with the peak of its parent's resident set at the fork (Linux folds the forked copy's high-water mark
// into getrusage's maxRSS at exec). The test process is large by now, so the two measured decoders are started by a small
// launcher process instead, whose own size at the fork is that of a bare node.
test('M1 decoding 65,536 bytes takes 64 MiB or less of resident memory more than decoding none', { timeout: 120000 }, async (t) => {
  const { encode } = await enc();
  const dir = mkdtempSync(join(tmpdir(), 'cm-mem-'));
  try {
    writeFileSync(join(dir, 'stream.bin'), encode(noise(65536, 65536)).stream);
    const measured = `import { readFileSync } from 'node:fs';
      const [url, file, n] = process.argv.slice(-3);
      const { uncm } = await import(url);
      const it = uncm(new Uint8Array(readFileSync(file)), Number(n), 0);
      let r;
      do r = it.next(); while (!r.done);
      if (r.value.length !== Number(n)) throw new Error('decoded ' + r.value.length + ' bytes, not ' + n);
      console.log(process.resourceUsage().maxRSS);`;
    const launcher = `import { spawnSync } from 'node:child_process';
      const [code, url, file] = process.argv.slice(-3);
      const rss = (n) => Number(spawnSync(process.execPath, ['--input-type=module', '-e', code, url, file, String(n)], { encoding: 'utf8' }).stdout);
      console.log(rss(0), rss(65536));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', launcher, measured, pathToFileURL(join(REPO, 'web', 'cm.js')).href, join(dir, 'stream.bin')], { encoding: 'utf8' });
    assert.equal(r.status, 0, `the launcher exited ${r.status}: ${r.stderr}`);
    const [base, full] = r.stdout.trim().split(' ').map(Number), grew = (full - base) / 1024;
    assert.ok(base > 0 && full > 0, `the children printed ${JSON.stringify(r.stdout)}`);
    t.diagnostic(`maxRSS n 0: ${base} KB, n 65,536: ${full} KB, difference ${grew.toFixed(1)} MiB`);
    assert.ok(grew <= 64, `decoding grew the resident set by ${grew.toFixed(1)} MiB`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

needsTerser('S1 web/cm.js minified alone with pack\'s options is 3,100 bytes or less', async (t) => {
  const size = (await minifiedCm()).length;
  t.diagnostic(`web/cm.js minified: ${size} B`);
  assert.ok(size <= 3100, `${size} B is above the 3,100 B budget`);
});
