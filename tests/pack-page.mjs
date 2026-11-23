// Shared by the pack tests, size-report.test.mjs and lzma.test.mjs (issue #38), not a test (its name is not matched by
// `node --test`): the gates for tests that need terser, xz and the reference build, `pack()` that spawns tools/pack.js,
// the report parsers, the xz helpers with C1 (the report's definition of "compressed"), the shared fixture F, and
// `openPage()` that runs the script of a packed file in node:vm against a stub document.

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

// node <root>/tools/pack.js IMAGE DTB OUT, from a directory that is not the repo, so nothing depends on the cwd.
export function pack(root, image, dtb, out) {
  return spawnSync(process.execPath, [join(root, 'tools', 'pack.js'), image, dtb, out],
    { encoding: 'utf8', cwd: tmpdir(), maxBuffer: 64 << 20, timeout: 300000 });
}

export const LABELS = ['image', 'dtb', 'xz', 'base64', 'code', 'emulator', 'inspector', 'html', 'total', 'cap margin', '1e6 margin'];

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

// Runs the script of the packed file `outFile` in a vm context that offers what the page needs and nothing more:
// a document with one pre, atob and Uint8Array, a fake clock and a one-callback scheduler. There is no Blob, Response,
// DecompressionStream, fetch, XMLHttpRequest or WebSocket, so a page that still decompresses with the browser's streams
// fails to load. Uint8Array is the host's, so arrays share one realm. With `boot`, the page's own `boot =` assignment
// is a silent no-op and the spy is called.
// The clock advances 1 ms per Date.now() call plus every slept delay.
export function openPage(outFile, { boot } = {}) {
  const text = readFileSync(outFile, 'latin1');
  const script = text.slice(text.indexOf('<script>') + 8, text.lastIndexOf('</script>'));
  const { pre, document } = stubDocument();
  let slept = 0, ticks = 0, ids = 0;
  const page = { pre, live: null, ctx: null, loadError: null, rejected: null };
  const sandbox = {
    document, atob, Uint8Array,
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
