// The zero-network check tools/netcheck.js (issue #43): netcheck(text) lists what would make a page load something,
// and `node tools/netcheck.js FILE...` runs it on files. Fixtures are inline strings; a finding is "<rule id> <text>".
// The module is imported inside each test, so a missing module fails that test and not the whole file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO, needsTerser, pack } from './pack-page.mjs';

const findings = async (text) => (await import('../tools/netcheck.js')).netcheck(text);
const idsOf = (list) => new Set(list.map((f) => f.split(' ')[0]));
const ids = async (text) => idsOf(await findings(text));
const set = (...a) => new Set(a);

test('N1 an absolute URL with a scheme, in any case, is a scheme finding', async () => {
  for (const text of ['a="https://x.example/"', "a='http://x'", 'a="HTTPS://X.EXAMPLE"', 'a="ws://x.example"', 'a="file:///etc/passwd"']) {
    const list = await findings(text);
    assert.deepStrictEqual(idsOf(list), set('scheme'), text);
    assert.ok(list.some((f) => f.includes('://')), `${text}: no finding includes ://, got ${JSON.stringify(list)}`);
  }
});

test('N2 a protocol-relative URL is a finding next to the rule of the construct that holds it', async () => {
  for (const text of ['a="//cdn.example/x.js"', "a='//1.2.3.4/'", 'a=`//cdn.example`']) {
    assert.deepStrictEqual(await ids(text), set('protocol-relative'), text);
  }
  assert.deepStrictEqual(await ids('url(//cdn.example/a.png)'), set('css', 'protocol-relative'));
  assert.deepStrictEqual(await ids('<img src=//x.example/a>'), set('attribute', 'protocol-relative'));
});

test('N3 a network API name is an api finding that names it', async () => {
  const cases = [
    ['fetch("x")', 'fetch'], ['new XMLHttpRequest', 'XMLHttpRequest'], ['new WebSocket(u)', 'WebSocket'],
    ['new EventSource(u)', 'EventSource'], ['navigator.sendBeacon(u,d)', 'sendBeacon'], ['new Worker(u)', 'Worker'],
    ['new SharedWorker(u)', 'Worker'], ['navigator.serviceWorker.register(u)', 'Worker'], ['importScripts(u)', 'importScripts'],
    ['import(u)', 'import'], ['import (u)', 'import'],
  ];
  for (const [text, name] of cases) {
    const list = await findings(text);
    assert.deepStrictEqual(idsOf(list), set('api'), text);
    assert.ok(list.some((f) => f.includes(name)), `${text}: no finding includes ${name}, got ${JSON.stringify(list)}`);
  }
});

test('N4 a loading attribute whose value is not data: or a #fragment is an attribute finding', async () => {
  for (const text of [
    '<img src=a.png>', 'x.src=u', '<img srcset="a.png 1x">', '<a href=page.html>', '<a href="page.html#x">',
    '<form action=/post>', '<button formaction=x>', '<video poster=p.png>', '<img src="">', '<use xlink:href="a.svg#i">',
    '<img SRC="x.png?data:">',
  ]) assert.deepStrictEqual(await ids(text), set('attribute'), text);
});

test('N5 CSS url() with a real target and @import are css findings', async () => {
  for (const text of ['b{background:url(x.png)}', 'url("x.png")', "URL( 'x.png' )", 'url(x.png#a)', '@import "x.css"']) {
    assert.deepStrictEqual(await ids(text), set('css'), text);
  }
});

test('N6 allowed forms and near misses give no finding', async () => {
  for (const text of [
    'data:text/plain,x', 'x="a//b"', '// note', 'x="//"',
    'href="#top"', "href='#top'", 'href=#x', '<link href=data:,>', 'src="data:image/gif;base64,R0lG"', 'data-src=x.png', 'xsrc=x', 'x.src==y',
    'url(data:image/png;base64,iVBO)', 'url( "data:,x" )', 'url(#f)',
    'new Response(b)', "new DecompressionStream('gzip')", 'atob(P)', 'new Blob([a])', 'prompt()',
  ]) assert.deepStrictEqual(await findings(text), [], text);
});

test('N7 a block comment whose first character is not TAB, LF or printable ASCII is the payload and is skipped up to its first */, and nothing else is', async () => {
  const body = 'https://x.example/ fetch( src=a';
  const payload = `String(_=>{/*\x01${body}*/})`;
  assert.deepStrictEqual(await findings(payload), [], 'the payload comment was scanned');
  assert.deepStrictEqual(await ids(`${payload};fetch(u);/* b */`), set('api'), 'a statement after the payload comment was swallowed with it');
  assert.deepStrictEqual(await ids(`a="https://x.example/";${payload}`), set('scheme'), 'a literal before the payload comment was swallowed, or the payload was scanned');
  assert.deepStrictEqual(await ids('/* https://x.example/ */'), set('scheme'), 'a comment that starts with a space was skipped');
  assert.deepStrictEqual(await findings(`/*\x80 https://x.example/ */`), [], 'a comment that starts with 0x80 was scanned');

  for (const [name, c] of [['TAB', '\t'], ['LF', '\n'], ['0x20', ' '], ['A', 'A'], ['0x7E', '~']]) {
    assert.ok(idsOf(await findings(`/*${c}${body}*/`)).has('scheme'), `a comment that starts with ${name} was skipped`);
  }
  for (const [name, c] of [['0x01', '\x01'], ['0x08', '\x08'], ['0x0B', '\x0b'], ['CR', '\r'], ['0x1F', '\x1f'], ['0x7F', '\x7f'], ['0x80', '\x80'], ['0x9F', '\x9f'], ['0xFF', '\xff']]) {
    assert.deepStrictEqual(await findings(`/*${c}${body}*/`), [], `a comment that starts with ${name} was scanned`);
  }

  const P = '//cdnfetchWorkerWebSocketEventSourcesendBeaconimportScriptsXMLHttpRequest' + 'A'.repeat(1000);
  assert.ok((await findings(`a="${P}"`)).length > 0, 'a 1,000-character base64 literal is still skipped');
});

test('N8 every finding is reported, not only the first', async () => {
  assert.deepStrictEqual(await ids('<img src=a.png>\nfetch(u)\nb{background:url(b.png)}'), set('attribute', 'api', 'css'));
});

test('N9 the CLI exits 0 and prints nothing for clean files, and non-zero naming each bad file and rule', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netcheck-cli-'));
  try {
    writeFileSync(join(dir, 'clean.html'), '<!doctype html><pre></pre><script>var a=1</script>');
    writeFileSync(join(dir, 'bad.html'), '<script>fetch(u)</script>');
    const run = (...args) => spawnSync(process.execPath, [join(REPO, 'tools', 'netcheck.js'), ...args], { encoding: 'utf8', cwd: dir });
    const clean = run('clean.html');
    assert.equal(clean.status, 0, `clean file: exit ${clean.status}: ${clean.stderr}`);
    assert.equal(clean.stdout, '');
    assert.equal(clean.stderr, '');
    const both = run('clean.html', 'bad.html'), out = both.stdout + both.stderr;
    assert.ok(both.status !== 0 && both.status !== null, `a bad file gave exit ${both.status}`);
    assert.ok(out.includes('bad.html'), `the output does not name bad.html: ${out}`);
    assert.ok(out.includes('api'), `the output does not name the rule: ${out}`);
    assert.ok(!out.includes('clean.html'), `the output names clean.html: ${out}`);
    const none = run();
    assert.ok(none.status !== 0 && none.status !== null, `no argument gave exit ${none.status}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

needsTerser('N10 the real packed page is clean', { timeout: 120000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'netcheck-page-'));
  try {
    let seed = 38;
    const noise = Buffer.from(Array.from({ length: 60000 }, () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 16) & 255));
    writeFileSync(join(dir, 'Image'), noise);
    writeFileSync(join(dir, 'dtb'), Buffer.alloc(1536));
    const out = join(dir, 'linux.html');
    const packed = pack(REPO, join(dir, 'Image'), join(dir, 'dtb'), out);
    assert.equal(packed.status, 0, `pack failed (${packed.status}): ${packed.stderr}`);
    const r = spawnSync(process.execPath, [join(REPO, 'tools', 'netcheck.js'), out], { encoding: 'utf8' });
    assert.equal(r.status, 0, `netcheck on the packed page: exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stdout + r.stderr, '');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
