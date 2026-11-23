// Our own kernel and tree run the packed initramfs's /init, which prints hello, and panic when it exits, and then go silent
// (issues #48 and #52), in the Node runner's machine() and in the stage-1 page, and the two logs are the same text. Opt-in:
// KERNEL_BOOT=1 (each boot is about 30 s, and make test never builds a kernel). With it set, a missing build/kernel/Image or
// build/kernel/initramfs.cpio fails with the hint `make kernel`, a missing build/userland/hello.flt with `make userland` and a
// missing build/dts/machine.dtb with `make dtb`; the page test also needs terser, with pack-page.mjs's rule (fails in the
// container, skipped on a host). The archive is parsed here as newc, never read through the build's own listing.
//
// The boots stop on text, never on a step count: step counts move with every kernel build. The guards only end a hang.
// The tests run in file order and share two values: the Node boot's bytes (for the equality test) and the page's final text.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { machine } from '../emulator/machine.js';
import { term } from '../web/term.js';
import { REPO, needsTerser, openPage, pack, reportRows } from './pack-page.mjs';

const IMAGE = join(REPO, 'build', 'kernel', 'Image');
const DTB = join(REPO, 'build', 'dts', 'machine.dtb');
const ARCHIVE = join(REPO, 'build', 'kernel', 'initramfs.cpio');
const HELLO_FLT = join(REPO, 'build', 'userland', 'hello.flt');
const V = /^KERNEL_VERSION=(.+)$/m.exec(readFileSync(join(REPO, 'kernel', 'VERSION'), 'utf8'))[1];
const OPT_IN = process.env.KERNEL_BOOT === '1';
const SKIP = 'opt-in: KERNEL_BOOT=1 (the inputs need `make kernel`, `make userland` and `make dtb`)';
const OPTS = { timeout: 600000 };

const PANIC = 'Kernel panic - not syncing: Attempted to kill init! exitcode=0x00000000';
const E = `---[ end ${PANIC}`;
const HELLO_LINE = /^hello\r?$/gm;
const FORBIDDEN = ['No working init found', 'Failed to execute', 'unable to open an initial console', 'Run /sbin/init'];
// The memory line is printed only after the earlycon copy has ended, so it comes after the ISA and timer lines, not before.
const MARKERS = [
  `Linux version ${V}`,
  'earlycon: ns16550a0 at MMIO 0x10000000',
  'riscv: base ISA extensions aim',
  'timer running at 1000000 Hz',
  '/65536K available',
  'console [ttyS0] enabled',
  'Run /init as init process',
  HELLO_LINE,
  PANIC,
  E,
];

const GUARD_STEPS = 1e9;
const GUARD_CALLBACKS = 100000;
const CHUNK = 65536;
const SILENT_STEPS = 2e7;
const SILENT_CALLBACKS = 300;

let nodeBytes = null;
let pageText = null;

const tail = (s) => s.slice(-2048);
const lastLine = (text) => text.split(/\r?\n/).filter((l) => l.trim() !== '').pop() ?? '';
// The end line's tail ` ]---` is printed after E, a few thousand steps apart from it, so a stop at E alone could land inside
// that tail and make the silence check see it as new output. A stop at the line break after E cannot.
const ended = (text) => { const i = text.indexOf(E); return i >= 0 && text.indexOf('\n', i) >= 0; };

function need(path, make) { assert.ok(existsSync(path), `${path} missing: run \`make ${make}\``); }
function needInputs() { need(IMAGE, 'kernel'); need(DTB, 'dtb'); }

// One newc entry: a 110-byte ASCII header (magic 070701, then 13 fields of 8 hex digits), the name (its NUL counted in
// namesize) padded to 4 bytes from the header start, then the data padded to 4 bytes. The walk ends at TRAILER!!!.
function newcEntries(buf) {
  const entries = [];
  for (let pos = 0; ;) {
    assert.strictEqual(buf.toString('latin1', pos, pos + 6), '070701', `no newc magic at offset ${pos}`);
    const field = (i) => parseInt(buf.toString('latin1', pos + 6 + 8 * i, pos + 14 + 8 * i), 16);
    const [mode, uid, gid, mtime, size, rmaj, rmin, nsize] = [1, 2, 3, 5, 6, 9, 10, 11].map(field);
    const name = buf.toString('latin1', pos + 110, pos + 109 + nsize);
    if (name === 'TRAILER!!!') return entries;
    const start = (pos + 110 + nsize + 3) & ~3;
    entries.push({ name, mode, uid, gid, mtime, rdev: `${rmaj}:${rmin}`, data: buf.subarray(start, start + size) });
    pos = (start + size + 3) & ~3;
  }
}

function find(text, m, pos) {
  if (typeof m === 'string') { const at = text.indexOf(m, pos); return at < 0 ? null : [at, m.length]; }
  m.lastIndex = pos;
  const r = m.exec(text);
  return r && [r.index, r[0].length];
}

// Each marker is found at or after the end of the previous one's first match; the log is printed twice (the earlycon copy,
// then the console replay) and the first matches in sequence are valid in both copies. The hello marker is a whole line.
function assertInOrder(text, what) {
  let pos = 0;
  MARKERS.forEach((m, k) => {
    const hit = find(text, m, pos);
    assert.ok(hit, `${what}: marker ${k + 1} ${String(m)} is not in the log${pos ? ' after the previous marker' : ''}; last 2 KB:\n${tail(text)}`);
    pos = hit[0] + hit[1];
  });
  for (const f of FORBIDDEN) assert.ok(!text.includes(f), `${what}: the log has ${JSON.stringify(f)}; last 2 KB:\n${tail(text)}`);
}

const gate = (name, fn) => (OPT_IN ? test(name, OPTS, fn) : test(name, { skip: SKIP }, fn));
const gatePage = (name, fn) => (OPT_IN ? needsTerser(name, OPTS, fn) : test(name, { skip: SKIP }, fn));

gate('the initramfs archive holds exactly dev, dev/console, init, bin, proc and tmp with fixed owners, times and modes, and init is hello.flt', () => {
  need(ARCHIVE, 'kernel');
  need(HELLO_FLT, 'userland');
  const buf = readFileSync(ARCHIVE);
  assert.strictEqual(buf.toString('latin1', 0, 6), '070701', 'the archive does not start with the newc magic');
  const entries = newcEntries(buf);
  assert.deepStrictEqual(entries.map((e) => [e.name, e.mode.toString(8)]),
    [['dev', '40755'], ['dev/console', '20600'], ['init', '100755'], ['bin', '40755'], ['proc', '40755'], ['tmp', '41777']]);
  assert.strictEqual(entries[1].rdev, '5:1', 'dev/console is not character device 5:1');
  assert.deepStrictEqual(entries.map((e) => [e.name, e.uid, e.gid, e.mtime]), entries.map((e) => [e.name, 0, 0, 0]));
  assert.ok(entries[2].data.equals(readFileSync(HELLO_FLT)), `init is ${entries[2].data.length} bytes and differs from build/userland/hello.flt`);
});

gate('the whole initramfs archive is stored uncompressed inside the kernel Image', (t) => {
  need(IMAGE, 'kernel');
  need(ARCHIVE, 'kernel');
  const at = readFileSync(IMAGE).indexOf(readFileSync(ARCHIVE));
  t.diagnostic(`archive offset in Image: ${at}`);
  assert.ok(at >= 0, 'the archive bytes do not occur in build/kernel/Image');
});

gate('the Node runner boots our kernel and tree, /init prints hello and the kernel panics when it exits, every log marker in order, and then it prints nothing more', (t) => {
  needInputs();
  const out = [];
  const m = machine(new Uint8Array(readFileSync(IMAGE)), new Uint8Array(readFileSync(DTB)), (b) => out.push(b));
  const text = () => Buffer.from(out).toString('latin1');
  const started = Date.now();
  while (!ended(text())) {
    assert.ok(m.steps < GUARD_STEPS, `no panic end line after ${m.steps} steps; last 2 KB:\n${tail(text())}`);
    assert.strictEqual(m.stopped, 0, `the guest stopped (0x${m.stopped.toString(16)}) before the panic end line; last 2 KB:\n${tail(text())}`);
    m.run(CHUNK);
  }
  t.diagnostic(`steps to the panic end line: ${m.steps}; wall ${((Date.now() - started) / 1000).toFixed(1)} s`);
  const log = text();
  nodeBytes = Uint8Array.from(out);
  assertInOrder(log, 'Node boot');
  assert.ok(lastLine(log).startsWith(E), `the last line is ${JSON.stringify(lastLine(log))}, not the panic end line`);
  assert.strictEqual(m.stopped, 0);

  const before = out.length;
  for (let n = 0; n < SILENT_STEPS && !m.stopped; n += CHUNK) m.run(CHUNK);
  assert.strictEqual(out.length, before, `the guest printed ${out.length - before} more bytes after the panic end line: ${JSON.stringify(text().slice(log.length))}`);
  assert.strictEqual(m.stopped, 0, 'the guest stopped by itself after the panic');
});

gatePage('the packed page boots our kernel and tree, shows hello and the kill-init panic, goes silent, and F8 shows the boot timeline on it', async (t) => {
  needInputs();
  const dir = mkdtempSync(join(tmpdir(), 'kernel-boot-'));
  const outFile = join(dir, 'linux.html');
  try {
    const r = pack(REPO, IMAGE, DTB, outFile);
    assert.strictEqual(r.status, 0, `pack failed (${r.status}): ${r.stderr}`);
    const rows = Object.fromEntries(reportRows(r.stdout));
    t.diagnostic(`pack total ${rows.total}, cap margin ${rows['cap margin']}`);

    const page = openPage(outFile);
    try {
      assert.strictEqual(page.loadError, null, `loading the script threw: ${page.loadError?.stack}`);
      const text = () => page.pre.textContent;
      const where = () => `last 2 KB of the page:\n${tail(text())}`;
      const started = Date.now();
      await page.wait(() => page.live !== null || ended(text()), 'the page scheduled its first batch');
      let calls = 0;
      while (!ended(text())) {
        assert.ok(calls++ < GUARD_CALLBACKS, `${GUARD_CALLBACKS} callbacks ran before the panic end line; ${where()}`);
        assert.ok(page.live, `the page left nothing scheduled before the panic end line; ${where()}`);
        page.fire();
      }
      t.diagnostic(`callbacks to the panic end line: ${calls}; wall ${((Date.now() - started) / 1000).toFixed(1)} s`);
      assert.ok(/^hello\r?$/m.test(text()), `no whole line hello; ${where()}`);
      assert.ok(text().includes(PANIC), `no panic line; ${where()}`);
      for (const f of FORBIDDEN) assert.ok(!text().includes(f), `the page text has ${JSON.stringify(f)}; ${where()}`);
      assert.ok(lastLine(text()).startsWith(E), `the last line is ${JSON.stringify(lastLine(text()))}, not the panic end line`);

      const settled = text();
      for (let n = 0; n < SILENT_CALLBACKS && page.live; n++) page.fire();
      assert.strictEqual(text(), settled, 'the page text changed after the panic end line');
      pageText = settled;

      const onkeydown = page.ctx.onkeydown;
      assert.strictEqual(typeof onkeydown, 'function', 'the page set no onkeydown');
      const f8 = () => {
        const r = onkeydown({ key: 'F8', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, preventDefault() {} });
        assert.notStrictEqual(r, false, 'F8: the handler returned false, which cancels the event');
        if (page.live) page.fire();
      };
      const before = text();
      f8();
      const lines = text().replace(/\s+$/, '').split('\n').slice(-5);
      const a = /^([1-9][0-9]*) Linux version$/.exec(lines[0]);
      const b = /^([1-9][0-9]*) init process$/.exec(lines[1]);
      assert.ok(a, `timeline line 1 is ${JSON.stringify(lines[0])}`);
      assert.ok(b, `timeline line 2 is ${JSON.stringify(lines[1])}`);
      assert.ok(Number(a[1]) < Number(b[1]), `Linux version at ${a[1]} is not before init process at ${b[1]}`);
      assert.strictEqual(lines[2], '- login:');
      assert.strictEqual(lines[3], '- # ');
      const now = /^([0-9]+) now$/.exec(lines[4]);
      assert.ok(now, `the now line is ${JSON.stringify(lines[4])}`);
      assert.ok(Number(now[1]) >= Number(b[1]), `now ${now[1]} is before init process at ${b[1]}`);
      f8();
      assert.strictEqual(text(), before, 'the second F8 did not remove the panel');
    } finally { page.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

gate('the page shows the same text as the Node log rendered by term(), once both boots reach the panic', () => {
  assert.notStrictEqual(nodeBytes, null, 'the Node boot test above did not finish, so there is no log to compare');
  assert.notStrictEqual(pageText, null, 'the page boot test above did not finish, so there is no page text to compare');
  const expected = term()(nodeBytes).join('\n').trimEnd();
  assert.strictEqual(pageText.trimEnd(), expected);
});
