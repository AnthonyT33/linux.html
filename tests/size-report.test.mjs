// The size table that tools/pack.js prints after its eleven `label: N` lines (issue #59, spec 0053): one row per component with
// raw, compressed-alone and in-file bytes against the budget. Every test packs a fixture in a fresh temp directory and reads
// stdout; the expected numbers are computed here from GNU `gzip -9n` and the fixture's own bytes, never from pack.js. They need
// terser on PATH (the gate of pack-page.mjs) and GNU gzip: in the container they fail without them, on a host they are skipped.
// The fixtures: FA is a 100,003-byte image with an archive A at offset 30,000 and A written as `initramfs.cpio` next to it, FN
// is the same image with no sibling file, FS the same image with a sibling of noise that does not occur in it.

import { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HEADER, LABELS, REPO, ROWS, SEPARATOR, needsTerser, pack, reportRows, reportTable } from './pack-page.mjs';

const work = mkdtempSync(join(tmpdir(), 'size-report-'));
after(() => rmSync(work, { recursive: true, force: true }));

function prng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const bytes = (n, next) => Uint8Array.from({ length: n }, () => next() * 256);

// Fixture F of pack.test.mjs: 100,003 bytes of seeded noise and repeated text, and a 1,536-byte tree with a memory-size word.
function fixtureF() {
  const next = prng(38), text = Buffer.from('one html file, one kernel, one shell; ');
  const image = Buffer.alloc(100003);
  for (let at = 0; at < image.length; at += 1500) {
    image.set(bytes(600, next), at);
    for (let i = at + 600; i < Math.min(at + 1500, image.length); i++) image[i] = text[i % text.length];
  }
  const dtb = Buffer.from(bytes(1536, prng(1536)));
  dtb.writeUInt32BE(0x03ffc000, 0x13c);
  return { image, dtb };
}

// A is a 2,000-byte copy of the image bytes at 10,000 (within deflate's 32 KiB window of where A goes, so it costs almost
// nothing inside the Image's stream but about its full size alone) and 500 fresh noise bytes that make A unique. The noise seed
// is the one for which rounding the three shares one by one misses the payload length by 1 (see preconditions()).
const AT = 30000;
const { image: base, dtb: DTB } = fixtureF();
const A = Buffer.concat([base.subarray(10000, 12000), Buffer.from(bytes(500, prng(1)))]);
const IMAGE = Buffer.from(base);
A.copy(IMAGE, AT);
const CUT = Buffer.concat([IMAGE.subarray(0, AT), IMAGE.subarray(AT + A.length)]);
const NOISE = Buffer.from(bytes(2500, prng(2500)));

const gz = (p) => {
  const r = spawnSync('gzip', ['-9n'], { input: p, maxBuffer: 64 << 20 });
  if (r.error) assert.fail(`gzip is not on PATH (${r.error.code}): the expected sizes come from GNU gzip -9n`);
  assert.equal(r.status, 0, `gzip -9n exited ${r.status}: ${r.stderr}`);
  return r.stdout.length;
};
const sum = (a) => a.reduce((x, y) => x + y, 0);

const packs = {};
function packed(name, sibling) {
  return packs[name] ??= (() => {
    const dir = mkdtempSync(join(work, `${name}-`)), out = join(dir, 'linux.html');
    writeFileSync(join(dir, 'Image'), IMAGE);
    writeFileSync(join(dir, 'dtb'), DTB);
    if (sibling) writeFileSync(join(dir, 'initramfs.cpio'), sibling);
    const r = pack(REPO, join(dir, 'Image'), join(dir, 'dtb'), out);
    assert.equal(r.status, 0, `pack failed (${r.status}): ${r.stderr}`);
    const rows = reportRows(r.stdout), t = reportTable(r.stdout);
    assert.equal(t.header, HEADER, `no table header in the report:\n${r.stdout}`);
    const row = Object.fromEntries(t.rows.map((x) => [x.name, { raw: x.v[0], gz: x.v[1], file: x.v[2], budget: x.v[3], margin: x.v[4] }]));
    return { out, stdout: r.stdout, file: readFileSync(out), rows, line: Object.fromEntries(rows), table: t, row };
  })();
}
const FA = () => packed('fa', A);
const FN = () => packed('fn', null);
const FS = () => (assert.equal(IMAGE.indexOf(NOISE), -1, 'the stray sibling occurs in the Image'), packed('fs', NOISE));

// The test's own attribution inputs for an image that holds the archive A (spec: marginal cost inside the one stream).
function shares(p) {
  const G = p.line.gzip, B = p.line.base64, whole = gz(IMAGE), cut = gz(CUT);
  assert.equal(G, gz(Buffer.concat([DTB, IMAGE])), 'the gzip line is the size of gzip -9n over the DTB then the image');
  return { G, B, whole, cut, d: G - whole, u: whole - cut };
}

// What makes the fixture able to tell a wrong attribution from the right one.
function preconditions({ G, B, d, u, cut }) {
  const r = (x) => Math.round(x * B / G);
  assert.notEqual(B - r(d) - r(u), r(cut), 'rounding the kernel share on its own gives the remainder here');
  assert.equal(IMAGE.indexOf(A), AT);
  assert.equal(IMAGE.indexOf(A, AT + 1), -1, 'A occurs a second time');
  assert.equal(IMAGE.length, 100003);
  assert.ok(gz(A) - u > 500, `gz(A) ${gz(A)} - u ${u} is not above 500`);
  assert.notEqual(gz(DTB), d, 'gz(DTB) equals d');
}

needsTerser('R1 the report keeps its eleven label lines first, then the table header, separator and the seven rows in order', { timeout: 120000 }, () => {
  const p = FA(), lines = p.stdout.split('\n');
  assert.deepStrictEqual(p.rows.map((r) => r[0]), LABELS, p.stdout);
  const lastLabel = lines.findLastIndex((l) => /^[a-z0-9 ]+: -?\d+\s*$/.test(l) && LABELS.includes(l.split(':')[0]));
  assert.ok(lastLabel >= 0 && lastLabel < p.table.at, `the table starts at line ${p.table.at}, the last label line is ${lastLabel}`);
  assert.equal(p.table.header, HEADER);
  assert.equal(p.table.separator, SEPARATOR);
  assert.deepStrictEqual(p.table.rows.map((r) => r.name), ROWS);
  for (const r of p.table.rows) assert.equal(r.cells.length, 6, `row ${r.name}: ${r.cells}`);
  const prog = p.table.rows[1].v;
  assert.ok(prog.every((x) => typeof x === 'number'), `user programs has a '-' although the archive sits next to the Image: ${prog}`);
});

needsTerser('R2 the in-file column adds up: JavaScript rows from the label lines, the rest of the payload, the total equal to the file', () => {
  const p = FA(), l = p.line, r = p.row;
  assert.equal(r.emulator.file, l.emulator);
  assert.equal(r.inspector.file, l.inspector);
  assert.equal(r['page and unpacker'].file, l.html + l.code - l.emulator - l.inspector);
  assert.equal(r.kernel.file + r['user programs'].file + r.dtb.file, l.base64);
  assert.equal(r.total.file, l.total);
  assert.equal(sum(ROWS.slice(0, 6).map((n) => r[n].file)), l.total);
  assert.equal(r.total.file, statSync(p.out).size);
});

needsTerser('R3 the payload is split marginally: dtb and programs by what the stream would lose without them, the kernel takes the remainder', () => {
  const p = FA(), r = p.row, sh = shares(p), { G, B, d, u } = sh;
  preconditions(sh);
  assert.equal(r.dtb.file, Math.round(d * B / G), `d ${d}, B ${B}, G ${G}`);
  assert.equal(r['user programs'].file, Math.round(u * B / G), `u ${u}, B ${B}, G ${G}`);
  assert.equal(r.kernel.file, B - Math.round(d * B / G) - Math.round(u * B / G));
});

needsTerser('R4 raw and compressed-alone: kernel without the archive, the archive, the tree, the two JavaScript parts, and no figure for the remainder row', () => {
  const r = FA().row;
  assert.equal(r.kernel.raw, 100003 - A.length);
  assert.equal(r.kernel.gz, gz(CUT));
  assert.equal(r['user programs'].raw, A.length);
  assert.equal(r['user programs'].gz, gz(A));
  assert.equal(r.dtb.raw, 1536);
  assert.equal(r.dtb.gz, gz(DTB));
  for (const n of ['emulator', 'inspector']) {
    assert.equal(r[n].raw, r[n].file, `${n} raw`);
    assert.ok(r[n].gz > 0 && r[n].gz < r[n].raw, `${n} compressed alone ${r[n].gz} against raw ${r[n].raw}`);
  }
  assert.equal(r['page and unpacker'].raw, r['page and unpacker'].file);
  assert.equal(r['page and unpacker'].gz, '-');
});

needsTerser('R5 the budgets are the design rows and every margin is budget minus in file', () => {
  const p = FA(), r = p.row;
  assert.deepStrictEqual(ROWS.map((n) => r[n].budget), [778240, 61440, 2048, 12288, 16384, 10240, 1048576]);
  for (const n of ROWS) assert.equal(r[n].margin, r[n].budget - r[n].file, `${n}: margin`);
  assert.equal(r.total.margin, p.line['cap margin']);
});

for (const [name, get] of [['no sibling file', FN], ['a sibling file that does not occur in the Image', FS]]) {
  needsTerser(`R6 with ${name} the programs row has no figures and the kernel row covers the whole Image`, () => {
    const p = get(), r = p.row, { G, B, whole, d } = shares(p);
    assert.deepStrictEqual(p.table.rows[1].v, ['-', '-', '-', 61440, '-']);
    assert.equal(r.kernel.raw, 100003);
    assert.equal(r.kernel.gz, whole);
    assert.equal(r.kernel.file, B - Math.round(d * B / G));
    assert.deepStrictEqual(r.dtb, FA().row.dtb);
  });
}

needsTerser('R7 an archive next to the Image changes neither the packed file nor the eleven label lines', () => {
  const a = FA(), n = FN(), s = FS();
  assert.ok(a.file.equals(n.file), 'OUT differs between the pack with the archive and the pack without');
  assert.ok(a.file.equals(s.file), 'OUT differs between the pack with the archive and the pack with a stray file');
  assert.deepStrictEqual(a.rows, n.rows);
  assert.deepStrictEqual(a.rows, s.rows);
});
