// The byte-per-character payload of tools/pack.js (spec 0056, issues #76, #65): the xz stream X is written into the page one byte
// per character inside one block comment, in a page declared windows-1252, with `*` as the escape lead. Every test works on
// bytes: the packed file is read as a Buffer, `browserScript` of tests/pack-page.mjs plays the browser (its own windows-1252
// table, NUL to U+FFFD, CR to LF, the end of the script), and `payloadOf` reads the comment back. E1 packs fixture A, whose
// blocks are the byte sequences that would break an HTML page (a script end, `<!--`, CR, NUL, `*/`, replacement patterns, ...)
// and boots it through the simulation. E2 pins the shape of the file, E3 the escape, E5 checks the simulation itself, and S2
// bounds the decoder. They need terser and xz on PATH (the gate of pack-page.mjs), except E5.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO, WINDOWS_1252, browserScript, fixtureA, fixtureF, needsTerser, pack, payloadOf, roundTrip, xzC1 } from './pack-page.mjs';

const work = mkdtempSync(join(tmpdir(), 'text-payload-'));
after(() => rmSync(work, { recursive: true, force: true }));

const packs = {};
function packed(name, { image, dtb }) {
  return packs[name] ??= (() => {
    const dir = mkdtempSync(join(work, `${name}-`)), out = join(dir, 'linux.html');
    writeFileSync(join(dir, 'Image'), image);
    writeFileSync(join(dir, 'dtb'), dtb);
    const r = pack(REPO, join(dir, 'Image'), join(dir, 'dtb'), out);
    assert.equal(r.status, 0, `pack failed (${r.status}): ${r.stderr}`);
    return { out, file: readFileSync(out), stdout: r.stdout };
  })();
}
const F = fixtureF(), A = fixtureA();
const packF = () => packed('f', F);
const packA = () => packed('a', A);
const xOf = ({ image, dtb }) => xzC1(Buffer.concat([dtb, image]));

needsTerser('E1 fixture A, full of byte sequences that break a text page, packs with a clean netcheck and round-trips through the browser simulation', { timeout: 300000 }, async () => {
  const X = xOf(A);
  const lost = A.blocks.filter(([, b]) => !X.includes(b)).map(([name]) => name);
  assert.deepStrictEqual(lost, [], 'blocks that xz rewrote or dropped, so the fixture no longer tests them');
  for (let v = 0; v < 256; v++) assert.ok(X.includes(v), `X holds no byte 0x${v.toString(16)}`);
  await roundTrip(packA().out, A.image, A.dtb);
});

needsTerser('E2 the packed file has no BOM, the meta in the first 1,024 bytes before any high byte, one script, one payload comment, text outside it, and the template before the script', { timeout: 120000 }, () => {
  const { file } = packF(), text = file.toString('latin1');

  assert.ok(![[0xef, 0xbb, 0xbf], [0xfe, 0xff], [0xff, 0xfe]].some((bom) => bom.every((x, i) => file[i] === x)), 'the file starts with a BOM');

  const meta = /<meta charset=["']?([^\s>"']+)["']?>/i.exec(text.slice(0, 1024));
  assert.ok(meta, 'no <meta charset=...> in the first 1,024 bytes');
  const high = file.findIndex((b) => b >= 0x80);
  assert.ok(high < 0 || high >= meta.index + meta[0].length, `byte 0x${file[high]?.toString(16)} at ${high} comes before the end of the meta at ${meta.index + meta[0].length}`);
  assert.equal(new TextDecoder(meta[1]).encoding, 'windows-1252', `the label ${meta[1]}`);

  assert.equal((text.match(/<script/gi) ?? []).length, 1, 'count of <script');
  assert.equal((text.match(/<script>/g) ?? []).length, 1, 'count of <script>');
  assert.equal((text.match(/<\/script/gi) ?? []).length, 1, 'count of </script');
  assert.ok(text.endsWith('</script>'), 'the file does not end with </script>');
  assert.ok(!text.includes('<!--'), 'the file holds <!--');

  const open = text.indexOf('/*'), close = text.indexOf('*/');
  assert.ok(open >= 0 && close > open, `the first /* is at ${open} and the first */ at ${close}`);
  assert.equal(text.split('*/').length - 1, 1, 'the file holds more than one */');
  assert.ok(close - open - 2 >= xzC1(Buffer.concat([F.dtb, F.image])).length, 'the first comment is too short to hold the payload');

  const stray = [];
  for (let i = 0; i < file.length; i++) {
    if (i >= open && i < close + 2) continue;
    if (file[i] !== 0x0a && (file[i] < 0x20 || file[i] > 0x7e)) stray.push(i);
  }
  assert.ok(stray.length >= 27 && stray.length <= 33, `${stray.length} bytes outside the comment are not printable ASCII or LF (T holds 27 to 33): at ${stray.slice(0, 5)}`);
  assert.equal(stray.at(-1) - stray[0] + 1, stray.length, `the non-ASCII bytes outside the comment are not one run: ${stray}`);
  const t = stray.map((i) => file[i]);
  assert.ok(t.every((b) => b === 0 || (b >= 0x80 && b <= 0x9f)), `T holds a byte outside {0x00, 0x80-0x9F}: ${t.map((b) => b.toString(16))}`);

  const template = readFileSync(join(REPO, 'web', 'template.html')).toString('latin1').replace(/\r\n/g, '\n');
  assert.equal(text.slice(0, text.indexOf('<script>')), template.slice(0, template.indexOf('<script>')));
});

needsTerser('E3 the payload comment of fixture A decodes to X byte for byte and costs at most the escapes the contract names', { timeout: 300000 }, (t) => {
  const X = xOf(A), { B, X: got } = payloadOf(packA().file);
  const at = got.findIndex((b, i) => b !== X[i]);
  assert.ok(got.equals(X), `X has ${X.length} bytes, the comment decodes to ${got.length}; first difference at ${at}`);
  let escapes = 0;
  X.forEach((b, i) => { if (b === 0x0d || b === 0x2a || (i > 0 && X[i - 1] === 0x3c && (b === 0x2f || b === 0x21))) escapes++; });
  t.diagnostic(`|X| ${X.length}, |B| ${B.length}, overhead ${B.length - X.length} B (${((B.length - X.length) / X.length * 100).toFixed(3)}%), contract allows ${escapes}`);
  assert.ok(B.length <= X.length + escapes, `|B| ${B.length} is above |X| ${X.length} + ${escapes}`);
});

test('E5 the browser simulation maps 0x80, 0x81 and 0x9F, ends lines, NUL and the script as a browser does, throws where a browser would not run the page, and has the table of TextDecoder', () => {
  const HEAD = '<!doctype html><meta charset=l1><script>';
  const page = (body, tail = '</script>') => Buffer.concat([Buffer.from(HEAD), Buffer.from(body, 'latin1'), Buffer.from(tail, 'latin1')]);
  const run = (body, tail) => browserScript(page(body, tail));

  assert.equal(run('\x80\x81\x9f'), '\u20ac\u0081\u0178', '0x80, 0x81 and 0x9F');
  assert.equal(run('a\r\nb\rc\r\r\nd\n\re'), 'a\nb\nc\n\nd\n\ne', 'CR LF and a lone CR become LF');
  assert.equal(run('a\0b\0\0'), 'a\ufffdb\ufffd\ufffd', 'NUL becomes U+FFFD');
  assert.equal(browserScript(Buffer.from(`${HEAD}a</SCRIPT b</script>`)), 'a', 'the first end tag, in any case, followed by a space');
  assert.equal(run('a</scripts>b</script/'), 'a</scripts>b', '</scripts is not an end tag');
  for (const [name, c] of [['TAB', '\t'], ['LF', '\n'], ['FF', '\f'], ['space', ' '], ['slash', '/'], ['>', '>']]) {
    assert.equal(run('a', `</script${c}b</script>`), 'a', `an end tag followed by ${name}`);
  }
  assert.throws(() => run('a<!--b'), undefined, '<!-- in the content');
  assert.throws(() => run('a<b', ''), undefined, 'no end tag');
  assert.throws(() => run('a', '</scrip>'), undefined, 'no end tag, near miss');
  for (const bom of [[0xef, 0xbb, 0xbf], [0xfe, 0xff], [0xff, 0xfe]]) {
    assert.throws(() => browserScript(Buffer.concat([Buffer.from(bom), page('a')])), undefined, `BOM ${bom}`);
  }
  assert.throws(() => browserScript(Buffer.from('<!doctype html><meta charset=utf-8><script>a</script>')), undefined, 'a utf-8 label');
  assert.throws(() => browserScript(Buffer.from('<!doctype html><script>a</script>')), undefined, 'no meta');
  assert.throws(() => browserScript(Buffer.from(`<!doctype html>\x80<meta charset=l1><script>a</script>`, 'latin1')), undefined, 'a high byte before the meta');
  assert.throws(() => browserScript(Buffer.from(`<!doctype html>${' '.repeat(1024)}<meta charset=l1><script>a</script>`)), undefined, 'a meta after the first 1,024 bytes');

  const td = new TextDecoder('windows-1252');
  for (let b = 0; b < 256; b++) {
    assert.equal(WINDOWS_1252[b], td.decode(Uint8Array.of(b)).codePointAt(0), `the table at 0x${b.toString(16)} against TextDecoder`);
  }
  const all = Buffer.from(Array.from({ length: 255 }, (_, i) => i + 1).filter((b) => b !== 0x0d));
  assert.equal(browserScript(page(all.toString('latin1'))), td.decode(all), 'bytes 1 to 255 without CR through the simulation against TextDecoder');
});

needsTerser('S2 web/unpack.js minified alone is 300 bytes or less', (t) => {
  const source = readFileSync(join(REPO, 'web', 'unpack.js'), 'utf8').replace(/\r\n/g, '\n');
  const r = spawnSync('terser --toplevel -m -c passes=3 -f ascii_only', { input: source, encoding: 'utf8', shell: true });
  assert.equal(r.status, 0, `terser failed: ${r.stderr}`);
  const size = r.stdout.trim().replace(/;$/, '').length;
  t.diagnostic(`web/unpack.js minified: ${size} B`);
  assert.ok(size <= 300, `${size} B is above the 300 B budget`);
});
