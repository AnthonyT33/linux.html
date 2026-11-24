// The size table that tools/pack.js prints after its eleven `label: N` lines (issue #59, specs 0053 and 0058): one row per component
// with raw, compressed-alone and in-file bytes against the budget. Every test packs a fixture in a fresh temp directory and reads
// stdout; the expected numbers are computed here from `compress` of tools/cm-encode.js (the packer's own codec, a library here)
// and the fixture's own bytes, never from pack.js. The in-file shares of the payload are the stream bytes the one encode had
// written when it passed each part's end (the `at` marks of `compress`), scaled to the payload. They need terser on PATH (the gate
// of pack-page.mjs): in the container they fail without it, on a host they are skipped.
// The fixtures: FA is a 100,003-byte image with an archive A at offset 30,000 and A written as `initramfs.cpio` next to it, FN
// is the same image with no sibling file, FS the same image with a sibling of noise that does not occur in it.

import { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HEADER, LABELS, REPO, ROWS, SEPARATOR, bytes, fixtureF, needsTerser, pack, prng, reportRows, reportTable } from './pack-page.mjs';

const work = mkdtempSync(join(tmpdir(), 'size-report-'));
after(() => rmSync(work, { recursive: true, force: true }));

// A is a 2,000-byte copy of the image bytes at 10,000 (a match well inside the history of where A goes, so it costs almost
// nothing inside the Image's stream but about its full size alone) and 500 fresh noise bytes that make A unique. The noise seed
// is one for which the mark-based shares differ from the marginal ones and rounding the three shares one by one misses the
// payload length by 1 (see preconditions()).
const AT = 30000;
const { image: base, dtb: DTB } = fixtureF();
const A = Buffer.concat([base.subarray(10000, 12000), Buffer.from(bytes(500, prng(1)))]);
const IMAGE = Buffer.from(base);
A.copy(IMAGE, AT);
const CUT = Buffer.concat([IMAGE.subarray(0, AT), IMAGE.subarray(AT + A.length)]);
const NOISE = Buffer.from(bytes(2500, prng(2500)));

const cmx = () => import('../tools/cm-encode.js');
const cmLen = async (p) => (await cmx()).compress(Uint8Array.from(p)).stream.length;
const joined = () => Uint8Array.from(Buffer.concat([DTB, IMAGE]));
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
    const row = Object.fromEntries(t.rows.map((x) => [x.name, { raw: x.v[0], alone: x.v[1], file: x.v[2], budget: x.v[3], margin: x.v[4] }]));
    return { out, stdout: r.stdout, file: readFileSync(out), rows, line: Object.fromEntries(rows), table: t, row };
  })();
}
const FA = () => packed('fa', A);
const FN = () => packed('fn', null);
const FS = () => (assert.equal(IMAGE.indexOf(NOISE), -1, 'the stray sibling occurs in the Image'), packed('fs', NOISE));

// The test's own attribution inputs for an image that holds the archive A: the marks of the one encode of the DTB then the image
// at the DTB's end and at A's start and end, and the shares they give.
async function shares(p) {
  const { compress } = await cmx();
  const G = p.line.cm, B = p.line.payload;
  const c = compress(joined(), [DTB.length, DTB.length + AT, DTB.length + AT + A.length]);
  assert.equal(G, c.stream.length, 'the cm line is the size of the compress stream of the DTB then the image');
  const [a0, a1, a2] = c.at, r = (x) => Math.round(x * B / G);
  return { G, B, a0, a1, a2, dtb: r(a0), programs: r(a2 - a1), kernel: B - r(a0) - r(a2 - a1), r };
}

// What makes the fixture able to tell a wrong attribution from the right one.
async function preconditions(p) {
  const sh = await shares(p), { G, B, a0, a1, a2, r } = sh;
  const whole = await cmLen(IMAGE), cut = await cmLen(CUT);
  const marginal = { dtb: r(G - whole), programs: r(whole - cut) };
  assert.ok(marginal.dtb !== sh.dtb || marginal.programs !== sh.programs, `the marginal shares ${marginal.dtb} and ${marginal.programs} equal the mark-based ones`);
  assert.notEqual(B - sh.dtb - sh.programs, r(G - a0 - (a2 - a1)), 'rounding the kernel share on its own gives the remainder here');
  assert.equal(IMAGE.indexOf(A), AT);
  assert.equal(IMAGE.indexOf(A, AT + 1), -1, 'A occurs a second time');
  assert.equal(IMAGE.length, 100003);
  assert.ok(a1 > a0 && a2 > a1, `the marks ${a0}, ${a1}, ${a2} do not increase`);
  return sh;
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
  assert.equal(r.kernel.file + r['user programs'].file + r.dtb.file, l.payload);
  assert.equal(r.total.file, l.total);
  assert.equal(sum(ROWS.slice(0, 6).map((n) => r[n].file)), l.total);
  assert.equal(r.total.file, statSync(p.out).size);
});

needsTerser('R3 the payload is split by the stream bytes written at each part boundary of the one encode, scaled to the payload: dtb, programs, and the kernel takes the remainder', async () => {
  const p = FA(), r = p.row, sh = await preconditions(p);
  assert.equal(r.dtb.file, sh.dtb, `a0 ${sh.a0}, B ${sh.B}, G ${sh.G}`);
  assert.equal(r['user programs'].file, sh.programs, `a1 ${sh.a1}, a2 ${sh.a2}, B ${sh.B}, G ${sh.G}`);
  assert.equal(r.kernel.file, sh.kernel);
});

needsTerser('R4 raw and compressed alone: kernel without the archive, the archive, the tree, the two JavaScript parts, and no figure for the remainder row', async () => {
  const r = FA().row;
  assert.equal(r.kernel.raw, 100003 - A.length);
  assert.equal(r.kernel.alone, await cmLen(CUT));
  assert.equal(r['user programs'].raw, A.length);
  assert.equal(r['user programs'].alone, await cmLen(A));
  assert.equal(r.dtb.raw, 1536);
  assert.equal(r.dtb.alone, await cmLen(DTB));
  for (const n of ['emulator', 'inspector']) {
    assert.equal(r[n].raw, r[n].file, `${n} raw`);
    assert.ok(r[n].alone > 0 && r[n].alone < r[n].raw, `${n} compressed alone ${r[n].alone} against raw ${r[n].raw}`);
  }
  assert.equal(r['page and unpacker'].raw, r['page and unpacker'].file);
  assert.equal(r['page and unpacker'].alone, '-');
});

needsTerser('R5 the budgets are the design rows and every margin is budget minus in file', () => {
  const p = FA(), r = p.row;
  assert.deepStrictEqual(ROWS.map((n) => r[n].budget), [778240, 61440, 2048, 12288, 16384, 10240, 1048576]);
  for (const n of ROWS) assert.equal(r[n].margin, r[n].budget - r[n].file, `${n}: margin`);
  assert.equal(r.total.margin, p.line['cap margin']);
});

for (const [name, get] of [['no sibling file', FN], ['a sibling file that does not occur in the Image', FS]]) {
  needsTerser(`R6 with ${name} the programs row has no figures and the kernel row covers the whole Image`, async () => {
    const p = get(), r = p.row, { compress } = await cmx();
    const G = p.line.cm, B = p.line.payload, c = compress(joined(), [DTB.length]);
    assert.equal(G, c.stream.length, 'the cm line is the size of the compress stream of the DTB then the image');
    assert.deepStrictEqual(p.table.rows[1].v, ['-', '-', '-', 61440, '-']);
    assert.equal(r.kernel.raw, 100003);
    assert.equal(r.kernel.alone, await cmLen(IMAGE));
    assert.equal(r.kernel.file, B - Math.round(c.at[0] * B / G));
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
