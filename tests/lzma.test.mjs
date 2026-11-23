// The in-page LZMA2 decoder `unlzma` of web/lzma.js (spec 0055): raw LZMA2 chunks, then the reverse of xz's RISC-V BCJ filter
// over the whole output. The oracle is the real `xz` binary (5.6 or later, with --riscv): every fixture x is compressed with
// `xz --format=raw` under one of the chains below and `unlzma` must give x back. "Decodes" always means a Uint8Array of exactly
// x's length and bytes. Preconditions are asserted against xz itself before the decoder runs (the control bytes of the stream,
// and for the BCJ fixtures whether xz changed the bytes: F is the stream decoded with LZMA2 only, so F differs from x exactly
// where the filter converted). A fixture that stopped exercising its path therefore fails loudly instead of passing.
// They need xz on PATH (the gate of pack-page.mjs): in the container they fail without it, on a host they are skipped.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { C1, REF_IMAGE, REPO, bytes, fixtureF, needsTerser, needsXz, needsXzBuild, pack, prng, unxz, xz } from './pack-page.mjs';

const C2 = ['--format=raw', '--riscv', '--lzma2=preset=9e'];
const C3 = ['--format=raw', '--riscv', '--lzma2=preset=6,lc=1,lp=3,pb=4'];
const CHAINS = [['C1', C1], ['C2', C2], ['C3', C3]];

// Imported inside each test, after its preconditions, so a missing module fails as "missing" and not before the fixtures
// have been checked against xz.
const decoder = async () => (await import('../web/lzma.js')).unlzma;

// The chunks of an LZMA2 stream: control byte, unpacked size, stream offset, and output offset.
function chunks(s) {
  const list = [];
  let p = 0, out = 0;
  for (;;) {
    const c = s[p];
    assert.ok(c !== undefined, 'the stream ends without an end marker');
    if (c === 0) return list;
    assert.ok(c < 3 || c >= 0x80, `control byte 0x${c.toString(16)} at ${p}`);
    let U, size;
    if (c < 3) { U = ((s[p + 1] << 8) | s[p + 2]) + 1; size = 3 + U; }
    else { U = ((c & 0x1f) << 16) + ((s[p + 1] << 8) | s[p + 2]) + 1; size = 5 + (c >= 0xc0 ? 1 : 0) + ((s[p + 3] << 8) | s[p + 4]) + 1; }
    list.push({ c, U, at: p, out });
    p += size;
    out += U;
  }
}

function firstDiff(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

function assertDecodes(unlzma, stream, x, what) {
  const got = unlzma(new Uint8Array(stream));
  assert.equal(Object.prototype.toString.call(got), '[object Uint8Array]', `${what}: not a Uint8Array`);
  assert.equal(got.length, x.length, `${what}: length`);
  if (!Buffer.from(got.buffer, got.byteOffset, got.length).equals(x)) assert.fail(`${what}: bytes differ, first at ${firstDiff(got, x)}`);
}

// Compresses x under every chain, checks `pre(stream, chainName)` on each stream, then decodes each.
async function decodesUnder(x, what, pre = () => {}) {
  const streams = CHAINS.map(([name, chain]) => [name, xz(chain, x)]);
  for (const [name, s] of streams) pre(s, name);
  const unlzma = await decoder();
  for (const [name, s] of streams) assertDecodes(unlzma, s, x, `${what} under ${name}`);
}

const buf = (...a) => Buffer.from(a);
const cat = (...a) => Buffer.concat(a);
const noise = (n, seed) => Buffer.from(bytes(n, prng(seed)));
// R2: text, then noise, then other text. The noise is 250,000 bytes, not the spec's 100,000: xz keeps up to about 65,000
// incompressible bytes inside the first LZMA chunk, so with 100,000 there is no stored chunk at all (C1 gives 0xE1, 0x81).
const fixtureR2 = () => cat(repeated('the quick brown fox jumps over the lazy dog. ', 50000), noise(250000, 7), repeated('pack my box with five dozen liquor jugs! ', 50000));
const repeated = (text, n) => Buffer.from(text.repeat(Math.ceil(n / text.length)).slice(0, n));

needsXz('L1 an empty input decodes to an empty Uint8Array under C1, C2 and C3', async () => {
  await decodesUnder(Buffer.alloc(0), 'empty');
});

needsXz('L2 a one-byte stored chunk decodes (0x41 and 0xFF)', async () => {
  for (const b of [0x41, 0xff]) {
    await decodesUnder(buf(b), `[${b}]`, (s, name) => assert.equal(s[0], 0x01, `${name}: first control byte`));
  }
});

needsXz('L3 the 256 byte values in order, and 16 permutations of them differing by 16 swaps each, decode', async () => {
  await decodesUnder(Buffer.from(Array.from({ length: 256 }, (_, i) => i)), 'ascending bytes');
  const next = prng(3), r = (n) => Math.floor(next() * n);
  const perm = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = r(i + 1); [perm[i], perm[j]] = [perm[j], perm[i]]; }
  const parts = [];
  for (let k = 0; k < 16; k++) {
    parts.push(Buffer.from(perm));
    for (let s = 0; s < 16; s++) { const a = r(256), b = r(256); [perm[a], perm[b]] = [perm[b], perm[a]]; }
  }
  const x = cat(...parts);
  assert.equal(x.length, 4096);
  await decodesUnder(x, 'permutations', (s, name) => assert.ok(s[0] >= 0x80, `${name}: first control byte 0x${s[0].toString(16)} is not an LZMA chunk`));
});

needsXz('L4 long runs and overlapping matches decode: 2.5 MB of zeros, a run of 0xAA, "ab" repeated, a last byte', { timeout: 120000 }, async () => {
  const x = cat(Buffer.alloc(2500000), Buffer.alloc(300, 0xaa), repeated('ab', 100000), buf(0x01));
  await decodesUnder(x, 'runs', (s, name) => assert.ok(chunks(s).some((k) => k.U > 65536), `${name}: no chunk above 65,536 bytes`));
});

needsXz('L5 chunks of every kind in sequence decode: stored, LZMA after stored, state reset only, at positions off the pb grid', { timeout: 120000 }, async () => {
  const a = noise(200003, 5);
  const r1 = cat(a, a.subarray(1000, 60000), noise(5, 6));
  await decodesUnder(r1, 'R1', (s, name) => {
    const list = chunks(s), lz = list.findIndex((k) => k.c >= 0x80);
    assert.equal(list[0].c, 0x01, `${name}: first control byte`);
    assert.ok(lz > 0, `${name}: no LZMA chunk after the stored chunks`);
    assert.ok(list[lz].c >= 0xc0 && list[lz].c <= 0xdf, `${name}: first LZMA chunk has control byte 0x${list[lz].c.toString(16)}`);
    assert.notEqual(list[lz].out % 16, 0, `${name}: the first LZMA chunk starts at output ${list[lz].out}, a multiple of 16`);
  });
  const r2 = fixtureR2();
  await decodesUnder(r2, 'R2', (s, name) => {
    const list = chunks(s);
    const at = list.findIndex((k, i) => i >= 2 && k.c >= 0x80 && list[i - 1].c < 3 && list.slice(0, i - 1).some((q) => q.c >= 0x80));
    assert.ok(at > 0, `${name}: no LZMA chunk after a stored chunk that follows an LZMA chunk`);
    assert.ok(list[at].c >= 0xa0, `${name}: that chunk has control byte 0x${list[at].c.toString(16)}`);
  });
});

needsXzBuild('L6 the first MiB of the reference Image decodes in 5 s or less', { timeout: 120000 }, async (t) => {
  const x = readFileSync(REF_IMAGE).subarray(0, 1 << 20), s = xz(C1, x), list = chunks(s);
  assert.ok(list.filter((k) => k.c >= 0x80).length >= 2, 'fewer than two LZMA chunks');
  assert.ok(list.some((k) => k.c >= 0x80 && k.c <= 0x9f), 'no LZMA chunk that keeps the state (0x80-0x9F)');
  assert.ok(!unxz(s, '--lzma2').equals(x), 'xz left the Image unchanged: the BCJ filter did nothing');
  const unlzma = await decoder();
  const t0 = performance.now();
  assertDecodes(unlzma, s, x, 'the Image prefix');
  const ms = performance.now() - t0;
  t.diagnostic(`decode ${ms.toFixed(0)} ms for ${x.length} bytes`);
  assert.ok(ms <= 5000, `${ms.toFixed(0)} ms`);
});

const KERNEL_IMAGE = join(REPO, 'build', 'kernel', 'Image');
const needsKernel = existsSync(KERNEL_IMAGE) ? needsXz : (name, opts, fn) => test(name, { ...opts, skip: `${KERNEL_IMAGE} missing: run \`make kernel\`` }, fn);
needsKernel('L7 our whole kernel Image decodes in 5 s or less', { timeout: 120000 }, async (t) => {
  const x = readFileSync(KERNEL_IMAGE), s = xz(C1, x);
  const unlzma = await decoder();
  const t0 = performance.now();
  assertDecodes(unlzma, s, x, 'the kernel Image');
  const ms = performance.now() - t0;
  t.diagnostic(`decode ${ms.toFixed(0)} ms for ${x.length} bytes`);
  assert.ok(ms <= 5000, `${ms.toFixed(0)} ms`);
});

needsTerser('L8 the payload of the pack of fixture F decodes to the DTB then the image', { timeout: 120000 }, async () => {
  const F = fixtureF(), dir = mkdtempSync(join(tmpdir(), 'lzma-pack-'));
  try {
    writeFileSync(join(dir, 'Image'), F.image);
    writeFileSync(join(dir, 'dtb'), F.dtb);
    const out = join(dir, 'linux.html');
    const r = pack(REPO, join(dir, 'Image'), join(dir, 'dtb'), out);
    assert.equal(r.status, 0, `pack failed (${r.status}): ${r.stderr}`);
    const found = readFileSync(out, 'latin1').match(/[A-Za-z0-9+/]{1000,}={0,2}/g) ?? [];
    assert.equal(found.length, 1, `${found.length} base64 runs`);
    const stream = Uint8Array.from(atob(found[0]), (c) => c.charCodeAt());
    assertDecodes(await decoder(), stream, Buffer.concat([F.dtb, F.image]), 'the payload');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// RISC-V words, little-endian. J-type immediates are the byte offsets of the original jump.
const word = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const auipc = (rd, imm20) => word(0x17 | (rd << 7) | (imm20 << 12));
const jal = (rd, off) => word(0x6f | (rd << 7) | (((off >> 20) & 1) << 31) | (((off >> 1) & 0x3ff) << 21) | (((off >> 11) & 1) << 20) | (((off >> 12) & 0xff) << 12));
const itype = (op, rd, f3, rs1, imm) => word(op | (rd << 7) | (f3 << 12) | (rs1 << 15) | ((imm & 0xfff) << 20));
const addi = (rd, rs1, imm) => itype(0x13, rd, 0, rs1, imm);
const jalr = (rd, rs1, imm) => itype(0x67, rd, 0, rs1, imm);
const lw = (rd, rs1, imm) => itype(0x03, rd, 2, rs1, imm);

// A zero-filled buffer of N bytes with each case's bytes written at its offset, compressed with C1. A case says what xz
// must have done to its window (`bytes`, from `at`): 'converted' (F differs there) or 'kept' (F equals x there), and may name
// `untouched` ranges xz must have left alone. Then the whole buffer must decode.
async function bcj(N, cases, what) {
  const x = Buffer.alloc(N);
  for (const c of cases) c.bytes.copy(x, c.at);
  const stream = xz(C1, x), F = unxz(stream, '--lzma2');
  assert.equal(F.length, N, `${what}: the LZMA2-only decode has another length`);
  const same = (from, to) => F.subarray(from, to).equals(x.subarray(from, to));
  for (const c of cases) {
    assert.equal(c.at % 2, 0, `${c.name}: odd offset`);
    assert.equal(same(c.at, c.at + c.bytes.length), c.want === 'kept', `${what} ${c.name}: xz did not leave it ${c.want}`);
    for (const [from, to] of c.untouched ?? []) assert.ok(same(from, to), `${what} ${c.name}: xz changed bytes ${from}..${to}`);
  }
  assertDecodes(await decoder(), stream, x, what);
}
const put = (name, where, b, want, untouched) => ({ name, at: where, bytes: b, want, untouched });

needsXz('B1 JAL: x1 and x5 converted in both directions and at i of 0 and 2 mod 4, every immediate bit both ways; x0, x3 and odd offsets kept; no JAL inside a converted one', async () => {
  const J1 = jal(1, 0x55554), J2 = jal(5, -0x55556), J2b = jal(1, -0x1000);
  for (let bit = 1; bit <= 20; bit++) {
    const set = [0x55554, -0x55556, -0x1000].map((off) => (off >> bit) & 1);
    assert.ok(set.includes(0) && set.includes(1), `immediate bit ${bit} is ${set} in J1, J2, J2b`);
  }
  await bcj(4096, [
    put('J1', 0x100, J1, 'converted'),
    put('J2', 0x202, J2, 'converted'),
    put('J2b', 16, J2b, 'converted'),
    put('J3', 0x300, jal(0, 0x1234), 'kept'),
    put('J4', 0x400, jal(3, 0x2468), 'kept'),
    put('J7', 0x501 - 1, buf(0, 0xef, 0x00, 0x34, 0x12, 0), 'kept'),
    put('J6', 0x600, buf(0xef, 0x00, 0xef, 0x00), 'converted', [[0x604, 0x608]]),
  ], 'JAL');
});

needsXz('B2 AUIPC: real pairs converted, rounding both ways, skips of 4, 6 and 8, the special form and the fake pair', async () => {
  await bcj(4096, [
    put('A1', 0x800, cat(auipc(5, 0x12345), addi(5, 5, 0x123)), 'converted'),
    put('A2', 0x820, cat(auipc(10, 0x54321), jalr(1, 10, -4)), 'converted'),
    put('A3 0x7FF', 0x840, cat(auipc(6, 0x1abcd), lw(7, 6, 0x7ff)), 'converted'),
    put('A3 0x800', 0x860, cat(auipc(6, 0x1abce), lw(7, 6, -2048)), 'converted'),
    put('A4 JAL at i+4', 0x880, cat(auipc(5, 0x2468a), jal(1, 0x1234)), 'kept'),
    put('A4 JAL at i+6', 0x8a0, cat(auipc(5, 0x2468b), buf(0x03, 0x00), jal(1, 0x1236)), 'converted'),
    put('A5', 0x8c0, buf(0x17, 0x00, 0xef, 0x00), 'kept'),
    put('A6', 0x900, cat(word((7 << 27) | (0x1a5a << 14) | 0x3117), buf(0x20, 0x00, 0x34, 0x12)), 'converted'),
    put('A7 x0', 0x920, cat(word((0 << 27) | (0x1a5a << 14) | 0x3117), buf(0x20, 0x00, 0x34, 0x12)), 'kept'),
    put('A7 x2', 0x940, cat(word((2 << 27) | (0x1a5a << 14) | 0x3117), buf(0x20, 0x00, 0x34, 0x12)), 'kept'),
    put('A8 low bits 00', 0x960, cat(auipc(5, 0x13579), buf(0x04, 0x80, 0x02, 0x00)), 'kept'),
    put('A8 low bits 01', 0x970, cat(auipc(5, 0x1357a), buf(0x05, 0x80, 0x02, 0x00)), 'kept'),
    put('A8 low bits 10', 0x980, cat(auipc(5, 0x1357b), buf(0x06, 0x80, 0x02, 0x00)), 'kept'),
    put('A9', 0x9a0, cat(auipc(5, 0x2bcde), buf(0xef, 0x80, 0x02, 0x00)), 'converted'),
    put('A6 then a JAL-looking word', 0x9c0, cat(word((7 << 27) | (0x1a5a << 14) | 0x3117), buf(0xef, 0x00, 0x12, 0x00)), 'converted'),
  ], 'AUIPC');
});

needsXz('B3 the window edge: an AUIPC pair at N-8 is converted, a JAL at N-6 and a six-byte buffer are kept', async () => {
  await bcj(4096, [put('pair at N-8', 4088, cat(auipc(5, 0x1357), addi(5, 5, 0x7f)), 'converted')], 'pair at N-8');
  await bcj(4096, [put('JAL at N-6', 4090, jal(1, 0x1236), 'kept')], 'JAL at N-6');
  await bcj(6, [put('six bytes', 0, buf(0xef, 0, 0, 0, 0, 0), 'kept')], 'six bytes');
});

needsXz('B4 a dense mix of AUIPC pairs, special forms, JALs and random halfwords decodes, three seeds of 64 KiB', { timeout: 120000 }, async () => {
  const dense = (seed) => {
    const next = prng(seed), r = (n) => Math.floor(next() * n), r32 = () => (r(65536) * 65536 + r(65536)) >>> 0;
    const reg = () => [0, 2, 5, 1 + r(31)][r(4)];
    const out = Buffer.alloc(65536);
    let p = 0;
    while (p + 12 <= out.length) {
      let item;
      switch (r(8)) {
        case 0: item = auipc(reg(), r(1 << 20)); break;
        case 1: { const rd = reg(); item = cat(auipc(rd, r(1 << 20)), word((r32() & ~0xf8003) | (rd << 15) | 3)); break; }
        case 2: item = word(r32() | 3); break;
        case 3: item = jal(r(32), (r(1 << 20) - (1 << 19)) * 2); break;
        case 4: item = cat(word(((r(3) === 0 ? 2 : r(32)) << 27) | (r(1 << 13) << 14) | 0x3117), word(r32())); break;
        case 5: item = cat(auipc(reg(), r(1 << 20)), word(r32())); break;
        default: item = noise(2, r32()).subarray(0, 2);
      }
      item.copy(out, p);
      p += item.length;
    }
    return out;
  };
  for (const seed of [11, 12, 13]) {
    const x = dense(seed), stream = xz(C1, x), F = unxz(stream, '--lzma2');
    let changed = 0;
    for (let i = 0; i < x.length; i++) changed += F[i] !== x[i];
    assert.ok(changed >= 1000, `seed ${seed}: xz changed only ${changed} bytes`);
    assertDecodes(await decoder(), stream, x, `dense mix, seed ${seed}`);
  }
});

needsXz('E1 a truncated multi-chunk stream throws at every cut', { timeout: 30000 }, async () => {
  const S = xz(C1, fixtureR2()), N = S.length;
  assert.ok(chunks(S).length >= 4, 'the stream has fewer than four chunks');
  const unlzma = await decoder();
  for (const k of [0, 1, 2, 4, 6, Math.floor(N / 2), N - 2, N - 1]) {
    assert.throws(() => unlzma(new Uint8Array(S.subarray(0, k))), undefined, `a stream cut to ${k} of ${N} bytes returned`);
  }
});

needsTerser('S1 web/lzma.js minified alone is 3,072 bytes or less', (t) => {
  const source = readFileSync(join(REPO, 'web', 'lzma.js'), 'utf8').replace(/\r\n/g, '\n').replace(/^export (?=(const|let|function|class) )/gm, '');
  const r = spawnSync('terser --toplevel -m -c passes=3,top_retain=unlzma -f ascii_only', { input: source, encoding: 'utf8', shell: true });
  assert.equal(r.status, 0, `terser failed: ${r.stderr}`);
  const size = r.stdout.trim().replace(/;$/, '').length;
  t.diagnostic(`web/lzma.js minified: ${size} B`);
  assert.ok(size <= 3072, `${size} B is above the 3,072 B budget`);
});
