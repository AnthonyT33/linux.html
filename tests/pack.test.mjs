// The packer tools/pack.js (issue #38, specs 0055 and 0056): `node tools/pack.js IMAGE DTB OUT` builds ONE raw xz stream X of DTB
// then image (RISC-V BCJ, then LZMA2: chain C1 of tests/pack-page.mjs), writes it one byte per character into a block comment of
// a windows-1252 page, and a page whose single classic script holds the minified modules (web/lzma.js among them), the template's
// glue and the unpacker. Every test spawns the packer on a fixture, runs the script of the output through the browser simulation
// of tests/pack-page.mjs (`browserScript`, in node:vm) and checks what a browser would see. They need terser and xz 5.6 or later
// with --riscv on PATH: in the container they fail without them, on a host they are skipped with a hint. K2 and K8 read X back
// with `payloadOf` and decode it with the real xz binary and compare its size with xz C1. K8 also needs the reference build
// (`make ref-image`). The shape of the file is text-payload.test.mjs; the full boot is pack-boot.test.mjs.

import { after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LABELS, REF_DTB, REF_IMAGE, REPO, fixtureF, needsBuild, needsTerser, pack, payloadOf, reportRows, roundTrip, unxz, xzC1 } from './pack-page.mjs';

const work = mkdtempSync(join(tmpdir(), 'pack-test-'));
after(() => rmSync(work, { recursive: true, force: true }));

const F = fixtureF();
const inputs = (dir, image = F.image, dtb = F.dtb) => {
  writeFileSync(join(dir, 'Image'), image);
  writeFileSync(join(dir, 'dtb'), dtb);
  return [join(dir, 'Image'), join(dir, 'dtb')];
};

let packedF;
const packF = () => packedF ??= (() => {
  const dir = mkdtempSync(join(work, 'f-'));
  const [image, dtb] = inputs(dir);
  const out = join(dir, 'linux.html');
  const r = pack(REPO, image, dtb, out);
  assert.equal(r.status, 0, `pack failed (${r.status}): ${r.stderr}`);
  return { out, stdout: r.stdout, file: readFileSync(out) };
})();

// The payload: the comment of the file, read back with the oracle of pack-page.mjs, is a raw xz stream that real xz decodes
// (RISC-V BCJ, then LZMA2) to the DTB then the image, and no larger than xz C1 of the same bytes.
function onePass(file, image, dtb) {
  const { B, X } = payloadOf(file), p = Buffer.concat([dtb, image]);
  assert.ok(unxz(X, '--riscv', '--lzma2').equals(p), 'the payload does not decode, with xz --riscv --lzma2, to the DTB then the image');
  const ref = xzC1(p);
  assert.ok(X.length <= ref.length, `xz ${X.length} B is above the xz C1 size ${ref.length} B`);
  return { xz: X, B };
}

needsTerser('K1 the packed script calls boot once with the image and the DTB as Uint8Arrays, and a machine built from them equals one built from the originals', { timeout: 120000 }, async () => {
  await roundTrip(packF().out, F.image, F.dtb);
});

needsTerser('K2 the payload comment decodes to one raw xz stream of the DTB then the image, no larger than xz C1', { timeout: 120000 }, () => {
  onePass(packF().file, F.image, F.dtb);
});

needsTerser('K3 the report has every row once in order, adds up to the file size, and meets the design budgets', () => {
  const { file, stdout } = packF();
  const rows = reportRows(stdout);
  assert.deepStrictEqual(rows.map((r) => r[0]), LABELS, stdout);
  const r = Object.fromEntries(rows);
  const { xz, B } = onePass(file, F.image, F.dtb);
  assert.equal(r.image, 100003);
  assert.equal(r.dtb, 1536);
  assert.equal(r.xz, xz.length);
  assert.equal(r.payload, B.length);
  assert.equal(r.total, file.length);
  assert.equal(r.html + r.code + r.payload, r.total);
  assert.equal(r['cap margin'], 1048576 - r.total);
  assert.equal(r['1e6 margin'], 1000000 - r.total);
  assert.ok(r.emulator > 0 && r.emulator < r.code, `emulator ${r.emulator}, code ${r.code}`);
  assert.ok(r.inspector > 0 && r.emulator + r.inspector < r.code, `emulator ${r.emulator}, inspector ${r.inspector}, code ${r.code}`);
  assert.ok(r.emulator <= 12288, `emulator is ${r.emulator} B, budget 12,288`);
  assert.ok(r.inspector <= 16384, `inspector is ${r.inspector} B, budget 16,384`);
  const page = r.html + r.code - r.emulator - r.inspector;
  assert.ok(page <= 10240, `page and unpacker are ${page} B, budget 10,240`);
});

// A copy of the sources the packer reads, laid out as in the repo, with every .js file's line endings set to `eol`.
function tree(eol) {
  const root = mkdtempSync(join(work, 'tree-'));
  mkdirSync(join(root, 'tools'));
  for (const f of ['pack.js', 'netcheck.js']) if (existsSync(join(REPO, 'tools', f))) cpSync(join(REPO, 'tools', f), join(root, 'tools', f));
  cpSync(join(REPO, 'package.json'), join(root, 'package.json'));
  cpSync(join(REPO, 'emulator'), join(root, 'emulator'), { recursive: true });
  cpSync(join(REPO, 'web'), join(root, 'web'), { recursive: true });
  for (const d of ['tools', 'emulator', 'web']) {
    for (const f of readdirSync(join(root, d)).filter((n) => n.endsWith('.js'))) {
      const p = join(root, d, f);
      writeFileSync(p, readFileSync(p, 'utf8').replace(/\r\n/g, '\n').replace(/\n/g, eol));
    }
  }
  return root;
}
const packIn = (root, out, [image, dtb] = inputs(root)) => pack(root, image, dtb, out);

needsTerser('K5 the output is deterministic and does not depend on the line endings of the sources', { timeout: 120000 }, async () => {
  const lf = tree('\n'), crlf = tree('\r\n');
  const [image, dtb] = inputs(lf);
  const a = packIn(lf, join(lf, 'a.html'), [image, dtb]);
  assert.equal(a.status, 0, a.stderr);
  // A packer that stamps the time must differ between runs a second apart.
  await new Promise((r) => setTimeout(r, 1100));
  const b = packIn(lf, join(lf, 'b.html'), [image, dtb]);
  assert.equal(b.status, 0, b.stderr);
  const c = packIn(crlf, join(crlf, 'c.html'), [image, dtb]);
  assert.equal(c.status, 0, c.stderr);
  const bytesOf = (root, n) => readFileSync(join(root, n));
  assert.ok(bytesOf(lf, 'a.html').equals(bytesOf(lf, 'b.html')), 'two runs on one tree differ');
  assert.ok(bytesOf(lf, 'a.html').equals(bytesOf(crlf, 'c.html')), 'CRLF sources give other bytes than LF sources');
});

needsTerser('K6 a build that cannot succeed exits non-zero with a message, writes no OUT and leaves an existing OUT alone', { timeout: 120000 }, () => {
  const fails = (what, root, edit, { out = join(root, 'linux.html'), before, inputFiles, mention } = {}) => {
    edit?.(root);
    if (before !== undefined) writeFileSync(out, before);
    const r = packIn(root, out, inputFiles);
    assert.notEqual(r.status, 0, `${what}: exit ${r.status}`);
    assert.ok(r.stderr.trim().length > 0, `${what}: no message on stderr`);
    if (mention) assert.ok(r.stderr.includes(mention), `${what}: stderr does not include ${mention}: ${r.stderr}`);
    if (before === undefined) assert.ok(!existsSync(out), `${what}: OUT was written`);
    else assert.equal(readFileSync(out, 'utf8'), before, `${what}: OUT was changed`);
  };
  const append = (file, text) => (root) => writeFileSync(join(root, file), readFileSync(join(root, file), 'utf8') + text);

  const control = tree('\n');
  const ok = packIn(control, join(control, 'linux.html'));
  assert.equal(ok.status, 0, `an unchanged tree must pack: ${ok.stderr}`);
  assert.ok(existsSync(join(control, 'linux.html')));

  fails('export default in term.js', tree('\n'), append('web/term.js', '\nexport default 0;\n'));
  fails('a duplicate top-level name in loop.js', tree('\n'), append('web/loop.js', '\nconst term = 0;\n'));
  fails('a duplicate top-level name over an existing OUT', tree('\n'), append('web/loop.js', '\nconst term = 0;\n'), { before: 'old' });
  const withNamed = tree('\n');
  append('emulator/machine.js', "\nimport { hex } from './memory.js';\n")(withNamed);
  const plain = packIn(withNamed, join(withNamed, 'linux.html'));
  assert.equal(plain.status, 0, `an extra single-line named import must pack: ${plain.stderr}`);
  fails('an import with `as` in machine.js', tree('\n'), append('emulator/machine.js', "\nimport { Bus as B } from './memory.js';\n"));
  fails('an import with `as` over an existing OUT', tree('\n'), append('emulator/machine.js', "\nimport { hex as h } from './memory.js';\n"), { before: 'old' });
  const comment = (root) => {
    const p = join(root, 'web', 'template.html');
    writeFileSync(p, readFileSync(p, 'utf8').replace('<script>', '<script>/* see https://x.example/ */'));
  };
  fails('a URL in a comment of the template (terser strips it from the output)', tree('\n'), comment, { before: 'old', mention: 'https://x.example' });
  fails('a URL in a statement of loop.js (the template is clean)', tree('\n'), append('web/loop.js', "\nself.u = 'https://x.example/';\n"), { before: 'old', mention: 'https://x.example' });
  const missing = tree('\n');
  fails('a missing IMAGE', missing, undefined, { inputFiles: [join(missing, 'no-such-image'), inputs(missing)[1]] });
});

needsBuild('K8 the reference Image and DTB round trip: byte-identical arguments, equal RAM, one xz stream no larger than xz C1, nothing for netcheck to find, and an escape overhead under 1%', { timeout: 300000 }, async (t) => {
  const image = new Uint8Array(readFileSync(REF_IMAGE)), dtb = new Uint8Array(readFileSync(REF_DTB));
  const out = join(mkdtempSync(join(work, 'ref-')), 'linux.html');
  const r = pack(REPO, REF_IMAGE, REF_DTB, out);
  assert.equal(r.status, 0, `pack failed (${r.status}): ${r.stderr}`);
  t.diagnostic(r.stdout.replace(/\n/g, '; '));
  const rows = Object.fromEntries(reportRows(r.stdout));
  assert.equal(rows.dtb, 1536);
  assert.equal(rows.image, image.length);
  const { B, xz } = onePass(readFileSync(out), image, dtb);
  const overhead = (B.length - xz.length) / xz.length;
  t.diagnostic(`escape overhead ${B.length - xz.length} B, ${(overhead * 100).toFixed(3)}% of ${xz.length} B`);
  assert.ok(overhead < 0.01, `the escapes cost ${(overhead * 100).toFixed(3)}% of the xz stream`);
  const { netcheck } = await import('../tools/netcheck.js');
  assert.deepStrictEqual(netcheck(readFileSync(out, 'latin1')), [], 'the reference output has a netcheck finding');
  await roundTrip(out, image, dtb);
});
