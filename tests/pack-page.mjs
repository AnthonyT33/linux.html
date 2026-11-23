// Shared by the pack tests, size-report.test.mjs, lzma.test.mjs and text-payload.test.mjs (issues #38, #65), not a test (its
// name is not matched by `node --test`): the gates for tests that need terser, xz and the reference build, `pack()` that
// spawns tools/pack.js, the report parsers, the xz helpers with C1 (the report's definition of "compressed"), the fixtures F
// and A, `browserScript()` that turns the bytes of a packed file into the text a browser hands to its JS engine, `payloadOf()`
// that reads the payload comment back, and `openPage()` and `roundTrip()` that run the script of a packed file in node:vm
// against a stub document.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

export const REPO = fileURLToPath(new URL('../', import.meta.url));
export const REF_IMAGE = join(REPO, 'build', 'ref', 'Image');
export const REF_DTB = join(REPO, 'build', 'dts', 'ref.dtb');

const hasTerser = spawnSync('terser', ['--version'], { shell: true, stdio: 'ignore' }).status === 0;
// The --riscv filter arrived in xz 5.6 and shows in --long-help only (memory proc-20261121-xz-riscv-long-help).
const hasXz = (() => { const r = spawnSync('xz', ['--long-help'], { encoding: 'utf8' }); return r.status === 0 && /--riscv/.test(r.stdout); })();

// Same rule as riscv-tests and node-boot: runs, fails in the container (every container run sets LHTML_IN_CONTAINER=1),
// or is skipped on a host, each time with a hint. The packer runs terser and xz, so `needsTerser` and `needsBuild` want both.
function gate({ terser = false, xz: wantXz = false, refBuild = false }) {
  const missing = [];
  if (terser && !hasTerser) missing.push('terser is not on PATH: run in the container (make test)');
  if (wantXz && !hasXz) missing.push('xz 5.6 or later with --riscv is not on PATH: run in the container (make test)');
  const files = refBuild ? [REF_IMAGE, REF_DTB].filter((f) => !existsSync(f)) : [];
  if (files.length) missing.push(`${files.join(' and ')} missing: run \`make ref-image\` to fetch them`);
  const reason = missing.join('; ');
  return (name, opts, fn) => {
    if (!reason) return test(name, opts, fn);
    if (process.env.LHTML_IN_CONTAINER === '1') return test(name, () => assert.fail(reason));
    test(name, { ...opts, skip: reason }, fn);
  };
}
export const needsXz = gate({ xz: true });
export const needsXzBuild = gate({ xz: true, refBuild: true });
export const needsTerser = gate({ terser: true, xz: true });
export const needsBuild = gate({ terser: true, xz: true, refBuild: true });

// C1: the one raw filter chain of the payload, as pack.js passes it to xz (RISC-V BCJ, then LZMA2 with lc 0, lp 2, pb 2).
// Only a re-tuned chain (spec 0055, G3) changes this list.
export const C1 = ['--format=raw', '--riscv', '--lzma2=preset=9e,lc=0,lp=2,pb=2'];

// The output of xz with `args` over `input`, as a Buffer.
export function xz(args, input) {
  const r = spawnSync('xz', args, { input, maxBuffer: 256 << 20 });
  assert.equal(r.status, 0, `xz ${args.join(' ')} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}
export const xzC1 = (p) => xz(C1, p);
// The bytes xz decodes `stream` to under the filters in `filters` (for example '--riscv', '--lzma2').
export const unxz = (stream, ...filters) => xz(['-dc', '--format=raw', ...filters], stream);

export function prng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const bytes = (n, next) => Uint8Array.from({ length: n }, () => next() * 256);

// Fixture F: 100,003 bytes of seeded noise and repeated text (so a compressor has something to find), and a 1,536-byte tree
// holding the memory size word that machine() rewrites.
export function fixtureF() {
  const next = prng(38), text = Buffer.from('one html file, one kernel, one shell; ');
  const image = new Uint8Array(100003);
  for (let at = 0; at < image.length; at += 1500) {
    image.set(bytes(600, next), at);
    for (let i = at + 600; i < Math.min(at + 1500, image.length); i++) image[i] = text[i % text.length];
  }
  const dtb = Buffer.from(bytes(1536, prng(1536)));
  dtb.writeUInt32BE(0x03ffc000, 0x13c);
  return { image, dtb: new Uint8Array(dtb) };
}

// Fixture A (spec 0056): the F tree and 262,144 bytes of seeded noise, so xz stores the image in stored chunks and every byte
// passes through verbatim. Each block of `blocks` is written at its own 4 KiB-spaced offset, noise on both sides. The blocks
// are the byte sequences that are hazards for a text payload in an HTML page (the end of a script, an escaped state, line
// ends, NUL, the comment and escape look-alikes, replacement patterns, JS delimiters, high bytes, placeholder names and
// things netcheck would flag). The seed and the offsets keep the xz RISC-V filter away from them; text-payload.test.mjs
// asserts that they all reach X.
export function fixtureA() {
  const { dtb } = fixtureF();
  const image = Buffer.from(bytes(262144, prng(56)));
  const t = (s) => Buffer.from(s, 'latin1');
  const run = (from, to) => Buffer.from(Array.from({ length: to - from + 1 }, (_, i) => from + i));
  const blocks = [
    ['script end', t('</script>')], ['script end, upper case', t('</SCRIPT>')], ['script end, mixed case and slash', t('</sCrIpT/')],
    ['script end, TAB', t('</script\t')], ['script end, LF', t('</script\n')], ['script end, FF', t('</script\f')],
    ['script end, space', t('</script ')], ['double <', t('<</script>')], ['lone </', t('</')],
    ['comment open', t('<!--')], ['comment open and script', t('<!--<script>')], ['double escaped', t('<<!--x<script >-->')], ['lone <!', t('<!')],
    ['CR', t('\r')], ['CR LF', t('\r\n')], ['CR CR LF', t('\r\r\n')], ['LF CR', t('\n\r')],
    ['NUL', t('\0')], ['NUL NUL NUL', t('\0\0\0')], ['NUL 0', t('\x000')], ['NUL 7', t('\x007')], ['NUL 9', t('\x009')], ['NUL 0x80', Buffer.from([0, 0x80])],
    ['*', t('*')], ['**', t('**')], ['*/', t('*/')], ['/*', t('/*')], ['**/', t('**/')],
    ['*M', t('*M')], ['*j', t('*j')], ['*o', t('*o')], ['*a', t('*a')], ['* CR', t('*\r')], ['<*o', t('<*o')],
    ['$&', t('$&')], ['$`', t('$`')], ["$'", t("$'")], ['$$', t('$$')], ['$1', t('$1')], ['$<n>', t('$<n>')],
    ['backslash', t('\\')], ['double quote', t('"')], ['single quote', t("'")], ['backtick', t('`')], ['${', t('${')],
    ['0x80 to 0x9F', run(0x80, 0x9f)], ['0xA0 0xAD 0xFF', Buffer.from([0xa0, 0xad, 0xff])], ['UTF-8 BOM', Buffer.from([0xef, 0xbb, 0xbf])],
    ['U+2028 in UTF-8', Buffer.from([0xe2, 0x80, 0xa8])], ['0x00 to 0xFF', run(0, 255)],
    ['SPLIT', t('SPLIT')], ['PAYLOAD', t('PAYLOAD')],
    ['network look-alikes', t('https://x.example/ src=x fetch( url(x) //cdn.example')],
  ];
  blocks.forEach(([, b], i) => b.copy(image, 4096 * (i + 1)));
  return { image: new Uint8Array(image), dtb, blocks };
}

// node <root>/tools/pack.js IMAGE DTB OUT, from a directory that is not the repo, so nothing depends on the cwd.
export function pack(root, image, dtb, out) {
  return spawnSync(process.execPath, [join(root, 'tools', 'pack.js'), image, dtb, out],
    { encoding: 'utf8', cwd: tmpdir(), maxBuffer: 64 << 20, timeout: 300000 });
}

export const LABELS = ['image', 'dtb', 'xz', 'payload', 'code', 'emulator', 'inspector', 'html', 'total', 'cap margin', '1e6 margin'];

// The report lines of stdout, as [label, number] pairs in the order printed.
export function reportRows(stdout) {
  const rows = [];
  for (const line of stdout.split('\n')) {
    const m = /^([a-z0-9 ]+): (-?\d+)\s*$/.exec(line);
    if (m && LABELS.includes(m[1])) rows.push([m[1], Number(m[2])]);
  }
  return rows;
}

// The table that follows those lines (spec 0053): this header, this separator, then one row per ROWS entry, in order.
export const HEADER = '| Component | Raw | Compressed alone | In file | Budget | Margin |';
export const SEPARATOR = '| --- | ---: | ---: | ---: | ---: | ---: |';
export const ROWS = ['kernel', 'user programs', 'dtb', 'emulator', 'inspector', 'page and unpacker', 'total'];

// Every line of stdout that starts with `|`, as { at, header, separator, rows } where `at` is the line number of the first one
// (-1 when there is none) and each row is { name, cells } with the five value cells as numbers, or '-' for "not applicable".
export function reportTable(stdout) {
  const lines = stdout.split('\n');
  const bars = lines.flatMap((l, i) => (l.startsWith('|') ? [[i, l.trimEnd()]] : []));
  const cells = (l) => l.split('|').slice(1, -1).map((c) => c.trim());
  const num = (c) => (/^-?\d+$/.test(c) ? Number(c) : c);
  return {
    at: bars.length ? bars[0][0] : -1,
    header: bars[0]?.[1],
    separator: bars[1]?.[1],
    rows: bars.slice(2).map(([, l]) => ({ cells: cells(l), name: cells(l)[0], v: cells(l).slice(1).map(num) })),
  };
}

const stubDocument = () => {
  const pre = {
    _text: '',
    get textContent() { return this._text; },
    set textContent(v) { this._text = v == null ? '' : String(v); },
    _top: 0,
    get scrollTop() { return this._top; },
    set scrollTop(v) { this._top = Math.min(v, this.scrollHeight); },
    get scrollHeight() { return 16 * this.textContent.split('\n').length; },
    set innerHTML(v) { throw new Error('innerHTML'); },
    set outerHTML(v) { throw new Error('outerHTML'); },
    insertAdjacentHTML() { throw new Error('insertAdjacentHTML'); },
  };
  return { pre, document: { body: { firstChild: pre, firstElementChild: pre, children: [pre] }, querySelector: () => pre, getElementsByTagName: () => [pre] } };
};

// The WHATWG windows-1252 index for 0x80 to 0x9F, typed from the standard (not from TextDecoder, which E5 checks against it).
// Every other byte is its own code point. Five bytes (0x81, 0x8D, 0x8F, 0x90, 0x9D) map to the C1 control of the same value.
export const WINDOWS_1252 = [
  ...Array.from({ length: 0x80 }, (_, b) => b),
  0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008d, 0x017d, 0x008f,
  0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178,
  ...Array.from({ length: 0x60 }, (_, b) => 0xa0 + b),
];

// What a browser hands to its JS engine for the one classic script of the page `buf` (the bytes of the file), as a string.
// Each step is the WHATWG behaviour it names; what a browser would not run as a script throws instead.
export function browserScript(buf) {
  if ([[0xef, 0xbb, 0xbf], [0xfe, 0xff], [0xff, 0xfe]].some((bom) => bom.every((x, i) => buf[i] === x))) throw new Error('the file starts with a byte order mark');
  const meta = /<meta charset=["']?([^\s>"']+)["']?>/i.exec(buf.subarray(0, 1024).toString('latin1'));
  if (!meta) throw new Error('no <meta charset=...> in the first 1024 bytes');
  const high = buf.findIndex((b) => b >= 0x80);
  if (high >= 0 && high < meta.index + meta[0].length) throw new Error(`a byte >= 0x80 at ${high} comes before the end of the meta`);
  if (new TextDecoder(meta[1]).encoding !== 'windows-1252') throw new Error(`the label ${meta[1]} is not windows-1252`);
  const text = buf.toString('latin1')
    .replace(/[\x80-\x9f]/g, (c) => String.fromCharCode(WINDOWS_1252[c.charCodeAt()]))
    .replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const start = text.indexOf('<script>') + 8;
  if (start < 8) throw new Error('no <script>');
  const end = /<\/script[\t\n\f />]/gi;
  end.lastIndex = start;
  const m = end.exec(text);
  if (!m) throw new Error('the script has no end tag, a browser would not run it');
  const content = text.slice(start, m.index);
  if (content.includes('<!--')) throw new Error('<!-- in the script: the escaped states are not modelled, a browser may not run it');
  return content.replace(/\0/g, '\ufffd');
}

// The oracle for the payload comment (spec 0056): B is the bytes between the first `/*` of the file and the first `*/` after it,
// X is B with every `*` and the code byte c after it replaced by c - 0x40.
export function payloadOf(buf) {
  buf = Buffer.from(buf.buffer, buf.byteOffset, buf.length);
  const open = buf.indexOf('/*'), close = open < 0 ? -1 : buf.indexOf('*/', open + 2);
  assert.ok(close > open, 'the file has no block comment holding a payload');
  const B = buf.subarray(open + 2, close), X = [];
  for (let i = 0; i < B.length; i++) {
    if (B[i] !== 0x2a) { X.push(B[i]); continue; }
    assert.ok(i + 1 < B.length, 'the payload comment ends with a lone *');
    X.push(B[++i] - 0x40);
  }
  return { B: Buffer.from(B), X: Buffer.from(X) };
}

const same = (a, b) => Buffer.from(a.buffer, a.byteOffset, a.length).equals(Buffer.from(b.buffer, b.byteOffset, b.length));

// K1 and the packing tests: boot gets the two parts byte for byte, as real Uint8Arrays, once, and a machine built from them
// equals one built from the originals.
export async function roundTrip(out, image, dtb) {
  const calls = [];
  const page = openPage(out, { boot: (...a) => calls.push({ a, tags: a.map((x) => Object.prototype.toString.call(x)), copy: a.map((x) => Uint8Array.from(x ?? [])) }) });
  try {
    assert.equal(page.loadError, null, `loading the script threw: ${page.loadError?.stack}`);
    await page.wait(() => calls.length > 0, 'boot was called');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(calls.length, 1, `boot was called ${calls.length} times`);
    const [c] = calls;
    assert.deepStrictEqual(c.tags, ['[object Uint8Array]', '[object Uint8Array]']);
    assert.equal(c.copy[0].length, image.length, 'image length');
    assert.equal(c.copy[1].length, dtb.length, 'dtb length');
    assert.ok(same(c.copy[0], image), 'the first argument is not the image');
    assert.ok(same(c.copy[1], dtb), 'the second argument is not the dtb');
    const { machine } = await import('../emulator/machine.js');
    const got = machine(c.a[0], c.a[1], () => {}), want = machine(image, dtb, () => {});
    assert.equal(got.cpu.regs[11], want.cpu.regs[11], 'a1');
    assert.ok(same(got.cpu.bus.ram, want.cpu.bus.ram), 'RAM differs');
  } finally { page.close(); }
}

// Runs the script a browser would run for the packed file `outFile` (browserScript) in a vm context that offers what the page
// needs and nothing more: a document with one pre, Uint8Array, a fake clock and a one-callback scheduler. There is no atob,
// Blob, Response, DecompressionStream, fetch, XMLHttpRequest or WebSocket, so a page that still decodes base64 or decompresses
// with the browser's streams fails to load. Uint8Array is the host's, so arrays share one realm. With `boot`, the page's own
// `boot =` assignment is a silent no-op and the spy is called.
// The clock advances 1 ms per Date.now() call plus every slept delay.
export function openPage(outFile, { boot } = {}) {
  const script = browserScript(readFileSync(outFile));
  const { pre, document } = stubDocument();
  let slept = 0, ticks = 0, ids = 0;
  const page = { pre, live: null, ctx: null, loadError: null, rejected: null };
  const sandbox = {
    document, Uint8Array,
    Date: { now: () => slept + ++ticks },
    setTimeout(fn, ms) {
      assert.ok(!page.live, 'setTimeout was called while an earlier callback is still pending');
      page.live = { id: ++ids, fn, ms };
      return ids;
    },
    clearTimeout(id) { if (page.live && page.live.id === id) page.live = null; },
  };
  if (boot) Object.defineProperty(sandbox, 'boot', { value: boot, writable: false });
  page.ctx = vm.createContext(sandbox);
  const onRejection = (e) => { page.rejected ??= e; };
  process.on('unhandledRejection', onRejection);
  page.close = () => process.off('unhandledRejection', onRejection);
  try { vm.runInContext(script, page.ctx, { filename: 'linux.html' }); } catch (e) { page.loadError = e; }

  // Polls (real time) until cond() holds; a rejection inside the page or the 60 s limit fails with `what`.
  page.wait = async (cond, what, ms = 60000) => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (page.rejected) throw new Error(`the page rejected a promise before ${what}: ${page.rejected?.stack ?? page.rejected}`);
      if (Date.now() > end) throw new Error(`${ms} ms passed before ${what}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  // Runs the pending callback as a browser would: its delay is slept first.
  page.fire = () => {
    const p = page.live;
    page.live = null;
    if (p.ms > 0) slept += p.ms;
    p.fn();
  };
  return page;
}
