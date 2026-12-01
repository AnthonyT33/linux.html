// Shared by the pack tests, size-report.test.mjs, cm.test.mjs and text-payload.test.mjs (issues #38, #65, #77), not a test (its
// name is not matched by `node --test`): the gates for tests that need terser and the reference build, `pack()` that spawns
// tools/pack.js, the report parsers, the xz yardstick `xz` with C1 (CM4 compares the CM stream with it), the fixtures F and A,
// `browserScript()` that turns the bytes of a packed file into the text a browser hands to its JS engine, `payloadOf()` that
// reads the payload comment back, `staticText()` that reads the page's `<pre>` text, `slices()` and `drain()` that drive the
// generators `model` and `uncm` of web/cm.js (spec 0064), and `openPage()` and `roundTrip()` that run the script of a packed
// file in node:vm against a stub document.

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
// xz is only CM4's yardstick now. The --riscv filter arrived in xz 5.6 and shows in --long-help only (memory proc-20261121-xz-riscv-long-help).
const hasXz = (() => { const r = spawnSync('xz', ['--long-help'], { encoding: 'utf8' }); return r.status === 0 && /--riscv/.test(r.stdout); })();

// Same rule as riscv-tests and node-boot: runs, fails in the container (every container run sets LHTML_IN_CONTAINER=1),
// or is skipped on a host, each time with a hint. The packer runs terser, so `needsTerser` and `needsBuild` want it.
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
export const needsXzBuild = gate({ xz: true, refBuild: true });
export const needsTerser = gate({ terser: true });
export const needsBuild = gate({ terser: true, refBuild: true });

// C1: the raw filter chain of the old payload (RISC-V BCJ, then LZMA2 with lc 0, lp 2, pb 2), kept as CM4's yardstick: the
// CM stream must beat what xz made of the same bytes.
export const C1 = ['--format=raw', '--riscv', '--lzma2=preset=9e,lc=0,lp=2,pb=2'];

// The output of xz with `args` over `input`, as a Buffer.
export function xz(args, input) {
  const r = spawnSync('xz', args, { input, maxBuffer: 256 << 20 });
  assert.equal(r.status, 0, `xz ${args.join(' ')} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}

export function prng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const bytes = (n, next) => Uint8Array.from({ length: n }, () => next() * 256);

// Words of `buf` (a Buffer or Uint8Array, read at 4-aligned offsets) whose low 12 bits are 0x117, an AUIPC into x2, get their first
// byte changed. The CM filter (spec 0058) cannot represent an unpaired one, so this keeps fixture F inside what it can.
function sanitize(buf) {
  for (let i = 0; i + 4 <= buf.length; i += 4) if (buf[i] === 0x17 && (buf[i + 1] & 15) === 1) buf[i] ^= 1;
  return buf;
}

// Fixture F (sanitized, spec 0058): 100,003 bytes of seeded noise and repeated text (so a compressor has something to find), and
// a 1,536-byte tree holding the memory size word that machine() rewrites. The noise still holds JAL words with rd x1 or x5, so
// the filter changes bytes, but no word that the filter would reject.
export function fixtureF() {
  const next = prng(38), text = Buffer.from('one html file, one kernel, one shell; ');
  const image = new Uint8Array(100003);
  for (let at = 0; at < image.length; at += 1500) {
    image.set(bytes(600, next), at);
    for (let i = at + 600; i < Math.min(at + 1500, image.length); i++) image[i] = text[i % text.length];
  }
  const dtb = Buffer.from(bytes(1536, prng(1536)));
  dtb.writeUInt32BE(0x03ffc000, 0x13c);
  return { image: sanitize(image), dtb: new Uint8Array(sanitize(dtb)) };
}

// Fixture A (spec 0058): the F tree with 524,288 bytes of seeded noise after the image. Unsanitized noise holds unpaired AUIPC x2
// words, so the filter fails and pack takes the unfiltered fallback (f = 0); the CM stream of noise is pseudo-random, so it holds
// every byte value and every byte sequence that is a hazard for a text payload in an HTML page (the end of a script, `<!`, CR,
// `*/`, replacement patterns). text-payload.test.mjs asserts that it does, from X itself.
export function fixtureA() {
  const { image, dtb } = fixtureF();
  return { image: new Uint8Array(Buffer.concat([image, bytes(524288, prng(77))])), dtb };
}

// node <root>/tools/pack.js IMAGE DTB OUT, from a directory that is not the repo, so nothing depends on the cwd.
export function pack(root, image, dtb, out) {
  return spawnSync(process.execPath, [join(root, 'tools', 'pack.js'), image, dtb, out],
    { encoding: 'utf8', cwd: tmpdir(), maxBuffer: 64 << 20, timeout: 600000 });
}

export const LABELS = ['image', 'dtb', 'cm', 'payload', 'code', 'emulator', 'inspector', 'html', 'total', 'cap margin', '1e6 margin'];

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
    append(...parts) { this._text += parts.map(String).join(''); },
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

// The oracle for the payload comment (spec 0056, 0058): B is the bytes between the first `/*` of the file and the first `*/` after
// it, B[0] is the lead byte 0x01, and X is B[1..] with every `*` and the code byte c after it replaced by c - 0x40.
export function payloadOf(buf) {
  buf = Buffer.from(buf.buffer, buf.byteOffset, buf.length);
  const open = buf.indexOf('/*'), close = open < 0 ? -1 : buf.indexOf('*/', open + 2);
  assert.ok(close > open, 'the file has no block comment holding a payload');
  const B = buf.subarray(open + 2, close), X = [];
  assert.equal(B[0], 0x01, 'the payload comment does not start with the lead byte 0x01');
  for (let i = 1; i < B.length; i++) {
    if (B[i] !== 0x2a) { X.push(B[i]); continue; }
    assert.ok(i + 1 < B.length, 'the payload comment ends with a lone *');
    X.push(B[++i] - 0x40);
  }
  return { B: Buffer.from(B), X: Buffer.from(X) };
}

// The text between <pre> and </pre> in the page the file holds, as a browser shows it before any script runs (spec 0058).
export function staticText(buf) {
  const m = /<pre>([^<]*)<\/pre>/.exec(Buffer.from(buf.buffer, buf.byteOffset, buf.length).toString('latin1'));
  assert.ok(m, 'the file has no <pre>...</pre>');
  return m[1];
}

// Drives a generator (spec 0064: `model` and `uncm` suspend between slices) to its end: { value, suspended } where `suspended` is
// the number of next() calls that did not finish it. `drain` is the value alone.
export function slices(it) {
  assert.equal(typeof it?.next, 'function', `a generator was expected, got ${Object.prototype.toString.call(it)}`);
  let r, suspended = 0;
  while (!(r = it.next()).done) suspended++;
  return { value: r.value, suspended };
}
export const drain = (it) => slices(it).value;

const same = (a, b) => Buffer.from(a.buffer, a.byteOffset, a.length).equals(Buffer.from(b.buffer, b.byteOffset, b.length));

// boot got the two parts byte for byte, as real Uint8Arrays: the call spied by `openPage`'s `boot`.
export function assertBootCall(c, image, dtb) {
  assert.deepStrictEqual(c.tags, ['[object Uint8Array]', '[object Uint8Array]']);
  assert.equal(c.copy[0].length, image.length, 'image length');
  assert.equal(c.copy[1].length, dtb.length, 'dtb length');
  assert.ok(same(c.copy[0], image), 'the first argument is not the image');
  assert.ok(same(c.copy[1], dtb), 'the second argument is not the dtb');
}
export const spyBoot = (calls) => (...a) => calls.push({ a, tags: a.map((x) => Object.prototype.toString.call(x)), copy: a.map((x) => Uint8Array.from(x ?? [])) });

// K1 and the packing tests: the page's callbacks run until boot is called (the unpacker decodes in slices of at most 65,536
// bytes, one timer callback each, spec 0064, so at most ceil(n / 49,152) + 2 of them for n packed bytes); boot gets the two parts
// byte for byte, as real Uint8Arrays, once, and a machine built from them equals one built from the originals.
export async function roundTrip(out, image, dtb) {
  const calls = [];
  const page = openPage(out, { boot: spyBoot(calls) });
  try {
    assert.equal(page.loadError, null, `loading the script threw: ${page.loadError?.stack}`);
    const limit = Math.ceil((image.length + dtb.length) / 49152) + 2;
    for (let n = 0; calls.length === 0; n++) {
      assert.ok(n < limit, `${limit} callbacks ran and boot was not called`);
      assert.ok(page.live, 'the page left nothing scheduled and boot was not called');
      page.fire();
    }
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(calls.length, 1, `boot was called ${calls.length} times`);
    const [c] = calls;
    assertBootCall(c, image, dtb);
    const { machine } = await import('../emulator/machine.js');
    const got = machine(c.a[0], c.a[1], () => {}), want = machine(image, dtb, () => {});
    assert.equal(got.cpu.regs[11], want.cpu.regs[11], 'a1');
    assert.ok(same(got.cpu.bus.ram, want.cpu.bus.ram), 'RAM differs');
  } finally { page.close(); }
}

// Runs the script a browser would run for the packed file `outFile` (browserScript) in a vm context that offers what the page
// needs and nothing more: a document with one pre (holding the file's static <pre> text, as a browser shows it), Uint8Array, a fake
// clock and a one-callback scheduler. There is no atob,
// Blob, Response, DecompressionStream, fetch, XMLHttpRequest or WebSocket, so a page that still decodes base64 or decompresses
// with the browser's streams fails to load. Uint8Array is the host's, so arrays share one realm. With `boot`, the page's own
// `boot =` assignment is a silent no-op and the spy is called.
// The clock advances 1 ms per Date.now() call plus every slept delay. `live.ms` is the delay as a browser converts it (WebIDL
// long: ToNumber, NaN to 0, truncated, so an undefined delay is 0), and `fire` passes the call's extra arguments on to the callback;
// the clock still sleeps the delay as it was given, so the virtual time of the boot tests does not change.
export function openPage(outFile, { boot } = {}) {
  const script = browserScript(readFileSync(outFile));
  const { pre, document } = stubDocument();
  pre.textContent = staticText(readFileSync(outFile));
  let slept = 0, ticks = 0, ids = 0;
  const page = { pre, live: null, ctx: null, loadError: null, rejected: null };
  const sandbox = {
    document, Uint8Array,
    Date: { now: () => slept + ++ticks },
    setTimeout(fn, ms, ...args) {
      assert.ok(!page.live, 'setTimeout was called while an earlier callback is still pending');
      const long = Math.trunc(Number(ms));
      page.live = { id: ++ids, fn, args, given: ms, ms: Number.isFinite(long) ? long : 0 };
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
    if (p.given > 0) slept += p.given;
    p.fn(...p.args);
  };
  return page;
}
