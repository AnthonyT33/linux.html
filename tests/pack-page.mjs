// Shared by pack.test.mjs and pack-boot.test.mjs (issue #38), not a test (its name is not matched by `node --test`):
// the gate for tests that need terser (and the reference build), `pack()` that spawns tools/pack.js, the report
// parsers, and `openPage()` that runs the script of a packed file in node:vm against a stub document.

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

// Same rule as riscv-tests and node-boot: runs, fails in the container (every container run sets LHTML_IN_CONTAINER=1),
// or is skipped on a host, each time with a hint.
function gate(refBuild) {
  const missing = [];
  if (!hasTerser) missing.push('terser is not on PATH: run in the container (make test)');
  const files = refBuild ? [REF_IMAGE, REF_DTB].filter((f) => !existsSync(f)) : [];
  if (files.length) missing.push(`${files.join(' and ')} missing: run \`make ref-image\` to fetch them`);
  const reason = missing.join('; ');
  return (name, opts, fn) => {
    if (!reason) return test(name, opts, fn);
    if (process.env.LHTML_IN_CONTAINER === '1') return test(name, () => assert.fail(reason));
    test(name, { ...opts, skip: reason }, fn);
  };
}
export const needsTerser = gate(false);
export const needsBuild = gate(true);

// node <root>/tools/pack.js IMAGE DTB OUT, from a directory that is not the repo, so nothing depends on the cwd.
export function pack(root, image, dtb, out) {
  return spawnSync(process.execPath, [join(root, 'tools', 'pack.js'), image, dtb, out],
    { encoding: 'utf8', cwd: tmpdir(), maxBuffer: 64 << 20, timeout: 300000 });
}

export const LABELS = ['image', 'dtb', 'gzip', 'base64', 'code', 'emulator', 'inspector', 'html', 'total', 'cap margin', '1e6 margin'];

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

// Runs the script of the packed file `outFile` in a vm context that offers what a browser page has and nothing more:
// a document with one pre, atob, Blob, Response, DecompressionStream, a fake clock and a one-callback scheduler. There
// is no fetch, XMLHttpRequest or WebSocket. Uint8Array is the host's, so streams and arrays share one realm and a decode
// cannot hang on a mismatch. With `boot`, the page's own `boot =` assignment is a silent no-op and the spy is called.
// The clock advances 1 ms per Date.now() call plus every slept delay.
export function openPage(outFile, { boot } = {}) {
  const text = readFileSync(outFile, 'latin1');
  const script = text.slice(text.indexOf('<script>') + 8, text.lastIndexOf('</script>'));
  const { pre, document } = stubDocument();
  let slept = 0, ticks = 0, ids = 0;
  const page = { pre, live: null, ctx: null, loadError: null, rejected: null };
  const sandbox = {
    document, atob, Blob, Response, DecompressionStream, Uint8Array,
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
