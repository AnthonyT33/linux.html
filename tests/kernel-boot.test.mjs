// Our own kernel and tree boot to the no-init panic and then go silent (issue #48), in the Node runner's machine() and in the
// stage-1 page, and the two logs are the same text. Opt-in: KERNEL_BOOT=1 (each boot is about 30 s, and make test never builds
// a kernel). With it set, a missing build/kernel/Image fails with the hint `make kernel` and a missing build/dts/machine.dtb with
// `make dtb`; the page test also needs terser, with pack-page.mjs's rule (fails in the container, skipped on a host).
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
const V = /^KERNEL_VERSION=(.+)$/m.exec(readFileSync(join(REPO, 'kernel', 'VERSION'), 'utf8'))[1];
const OPT_IN = process.env.KERNEL_BOOT === '1';
const SKIP = 'opt-in: KERNEL_BOOT=1 (the inputs need `make kernel` and `make dtb`)';
const OPTS = { timeout: 600000 };

const PANIC = 'Kernel panic - not syncing: No working init found.';
const E = `---[ end ${PANIC}`;
// The memory line is printed only after the earlycon copy has ended, so it comes after the ISA and timer lines, not before.
const MARKERS = [
  `Linux version ${V}`,
  'earlycon: ns16550a0 at MMIO 0x10000000',
  'riscv: base ISA extensions aim',
  'timer running at 1000000 Hz',
  '/65536K available',
  'console [ttyS0] enabled',
  'Run /sbin/init as init process',
  'Run /etc/init as init process',
  'Run /bin/init as init process',
  'Run /bin/sh as init process',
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

function needInputs() {
  assert.ok(existsSync(IMAGE), `${IMAGE} missing: run \`make kernel\``);
  assert.ok(existsSync(DTB), `${DTB} missing: run \`make dtb\``);
}

// Each marker is found at or after the end of the previous one's first match; the log is printed twice (the earlycon copy,
// then the console replay) and the first matches in sequence are valid in both copies.
function assertInOrder(text, what) {
  let pos = 0;
  MARKERS.forEach((m, k) => {
    const at = text.indexOf(m, pos);
    assert.ok(at >= 0, `${what}: marker ${k + 1} ${JSON.stringify(m)} is not in the log${pos ? ' after the previous marker' : ''}; last 2 KB:\n${tail(text)}`);
    pos = at + m.length;
  });
}

const gate = (name, fn) => (OPT_IN ? test(name, OPTS, fn) : test(name, { skip: SKIP }, fn));
const gatePage = (name, fn) => (OPT_IN ? needsTerser(name, OPTS, fn) : test(name, { skip: SKIP }, fn));

gate('the Node runner boots our kernel and tree to the no-init panic, every log marker in order, and then prints nothing more', (t) => {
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

gatePage('the packed page boots our kernel and tree to the no-init panic, goes silent, and F8 shows the boot timeline on it', async (t) => {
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
      assert.ok(text().includes(PANIC), `no panic line; ${where()}`);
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
