// Our own kernel and tree run the packed initramfs's /init and our shell (issues #48, #52, #53 and #54), in the Node runner's
// machine() and in the stage-1 page, and the two consoles show the same text. /init starts /bin/sh, which prompts with `# `;
// the tests type eight commands at it, each only after the prompt before it has appeared: a builtin, a `;` list, a command that
// does not exist, a nested shell that inherits the working directory, the nested shell's exit status, init's respawn of the shell
// after `exit`, and the new shell's own working directory. The Node boot pushes the bytes the page's send() queues (Enter is CR),
// the page boot presses the keys through its keydown handler. Opt-in: KERNEL_BOOT=1 (each boot is about 30 s, and make test
// never builds a kernel). With it set, a missing build/kernel/Image or build/kernel/initramfs.cpio fails with the hint
// `make kernel`, a missing build/userland/init.flt or sh.flt with `make userland` and a missing build/dts/machine.dtb with
// `make dtb`; the page test also needs terser, with pack-page.mjs's rule (fails in the container, skipped on a host). The
// archive is parsed here as newc, never read through the build's own listing.
//
// The boots stop on text, never on a step count: step counts move with every kernel build. The guards only end a hang.
// The tests run in file order and share two values: the Node boot's bytes (for the equality test) and the page's text.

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
const INIT_FLT = join(REPO, 'build', 'userland', 'init.flt');
const SH_FLT = join(REPO, 'build', 'userland', 'sh.flt');
const V = /^KERNEL_VERSION=(.+)$/m.exec(readFileSync(join(REPO, 'kernel', 'VERSION'), 'utf8'))[1];
const OPT_IN = process.env.KERNEL_BOOT === '1';
const SKIP = 'opt-in: KERNEL_BOOT=1 (the inputs need `make kernel`, `make userland` and `make dtb`)';
const OPTS = { timeout: 600000 };

// The memory line is printed only after the earlycon copy has ended, so it comes after the ISA and timer lines, not before.
const MARKERS = [
  `Linux version ${V}`,
  'earlycon: ns16550a0 at MMIO 0x10000000',
  'riscv: base ISA extensions aim',
  'timer running at 1000000 Hz',
  '/65536K available',
  'console [ttyS0] enabled',
  'Run /init as init process',
];
const FORBIDDEN = ['No working init found', 'Failed to execute', 'unable to open an initial console', 'Run /sbin/init', 'Kernel panic'];

// Each command and what the console shows from the prompt it was typed at to the next prompt, with CR removed.
const SESSION = [
  ['echo ok', 'echo ok\nok\n# '],
  ['cd /tmp; pwd', 'cd /tmp; pwd\n/tmp\n# '],
  ['nosuch', 'nosuch\nnosuch: not found\n# '],
  ['sh', 'sh\n# '],
  ['pwd', 'pwd\n/tmp\n# '],
  ['exit 3', 'exit 3\n[exit 3]\n# '],
  ['exit', 'exit\n# '],
  ['pwd', 'pwd\n/\n# '],
];

const GUARD_STEPS = 1e9;
const GUARD_CALLBACKS = 100000;
const CHUNK = 65536;

let nodeBytes = null;
let pageText = null;

const tail = (s) => s.slice(-2048);
const noCR = (s) => s.replace(/\r/g, '');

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

// Each marker is found at or after the end of the previous one's first match; the log is printed twice (the earlycon copy,
// then the console replay) and the first matches in sequence are valid in both copies.
function assertInOrder(text, what) {
  let pos = 0;
  MARKERS.forEach((m, k) => {
    const at = text.indexOf(m, pos);
    assert.ok(at >= 0, `${what}: marker ${k + 1} ${m} is not in the log${pos ? ' after the previous marker' : ''}; last 2 KB:\n${tail(text)}`);
    pos = at + m.length;
  });
}

function assertNoFailure(text, what) {
  for (const f of FORBIDDEN) assert.ok(!text.includes(f), `${what}: the log has ${JSON.stringify(f)}; last 2 KB:\n${tail(text)}`);
}

function assertNoStub(text, what) {
  for (const f of ['stub sh', 'reaped']) assert.ok(!text.includes(f), `${what}: the log has ${JSON.stringify(f)}, so the stub shell ran; last 2 KB:\n${tail(text)}`);
}

const gate = (name, fn) => (OPT_IN ? test(name, OPTS, fn) : test(name, { skip: SKIP }, fn));
const gatePage = (name, fn) => (OPT_IN ? needsTerser(name, OPTS, fn) : test(name, { skip: SKIP }, fn));

gate('the initramfs archive holds exactly dev, dev/console, init, bin, bin/sh, proc and tmp with fixed owners, times and modes, init is init.flt and bin/sh is sh.flt', () => {
  need(ARCHIVE, 'kernel');
  need(INIT_FLT, 'userland');
  need(SH_FLT, 'userland');
  const buf = readFileSync(ARCHIVE);
  assert.strictEqual(buf.toString('latin1', 0, 6), '070701', 'the archive does not start with the newc magic');
  const entries = newcEntries(buf);
  assert.deepStrictEqual(entries.map((e) => [e.name, e.mode.toString(8)]),
    [['dev', '40755'], ['dev/console', '20600'], ['init', '100755'], ['bin', '40755'], ['bin/sh', '100755'], ['proc', '40755'], ['tmp', '41777']]);
  assert.strictEqual(entries[1].rdev, '5:1', 'dev/console is not character device 5:1');
  assert.deepStrictEqual(entries.map((e) => [e.name, e.uid, e.gid, e.mtime]), entries.map((e) => [e.name, 0, 0, 0]));
  assert.ok(entries[2].data.equals(readFileSync(INIT_FLT)), `init is ${entries[2].data.length} bytes and differs from build/userland/init.flt`);
  assert.ok(entries[4].data.equals(readFileSync(SH_FLT)), `bin/sh is ${entries[4].data.length} bytes and differs from build/userland/sh.flt`);
});

gate('the whole initramfs archive is stored uncompressed inside the kernel Image', (t) => {
  need(IMAGE, 'kernel');
  need(ARCHIVE, 'kernel');
  const at = readFileSync(IMAGE).indexOf(readFileSync(ARCHIVE));
  t.diagnostic(`archive offset in Image: ${at}`);
  assert.ok(at >= 0, 'the archive bytes do not occur in build/kernel/Image');
});

gate('the Node runner boots our kernel and tree to our shell and runs eight typed commands: every log marker in order, each command prints its text and the next prompt, and there is no panic', (t) => {
  needInputs();
  const out = [];
  const m = machine(new Uint8Array(readFileSync(IMAGE)), new Uint8Array(readFileSync(DTB)), (b) => out.push(b));
  const text = () => Buffer.from(out).toString('latin1');
  const since = (from) => noCR(Buffer.from(out.slice(from)).toString('latin1'));
  const started = Date.now();
  const runUntil = (done, what) => {
    while (!done()) {
      assert.ok(m.steps < GUARD_STEPS, `no ${what} after ${m.steps} steps; last 2 KB:\n${tail(text())}`);
      assert.strictEqual(m.stopped, 0, `the guest stopped (0x${m.stopped.toString(16)}) before ${what}; last 2 KB:\n${tail(text())}`);
      m.run(CHUNK);
    }
  };
  const afterInit = () => { const all = text(), at = all.indexOf(MARKERS[MARKERS.length - 1]); return at < 0 ? '' : all.slice(at); };
  runUntil(() => afterInit().endsWith('# '), 'first shell prompt after init starts');
  const firstPrompt = m.steps;
  SESSION.forEach(([cmd, want], k) => {
    const from = out.length;
    m.rx.push(...Buffer.from(`${cmd}\r`, 'latin1'));
    runUntil(() => since(from).endsWith('# '), `prompt after C${k + 1} ${JSON.stringify(cmd)}`);
    assert.strictEqual(since(from), want, `C${k + 1} ${JSON.stringify(cmd)}; last 2 KB:\n${tail(text())}`);
  });
  t.diagnostic(`steps to the first prompt: ${firstPrompt}; to the last prompt: ${m.steps}; wall ${((Date.now() - started) / 1000).toFixed(1)} s`);
  const log = text();
  nodeBytes = Uint8Array.from(out);
  assertInOrder(log, 'Node boot');
  assertNoFailure(log, 'Node boot');
  assertNoStub(log, 'Node boot');
  assert.strictEqual(m.stopped, 0);
});

gatePage('the packed page boots our kernel and tree to our shell, runs the eight commands typed through its keydown handler, and F8 shows the boot timeline on it', async (t) => {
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
      const pump = async (done, what) => {
        await page.wait(() => page.live !== null || done(), `the page scheduled something for ${what}`);
        for (let calls = 0; !done(); calls++) {
          assert.ok(calls < GUARD_CALLBACKS, `${GUARD_CALLBACKS} callbacks ran before ${what}; ${where()}`);
          assert.ok(page.live, `the page left nothing scheduled before ${what}; ${where()}`);
          page.fire();
        }
      };
      await pump(() => text().endsWith('\n# '), 'the first shell prompt');
      t.diagnostic(`wall to the first prompt: ${((Date.now() - started) / 1000).toFixed(1)} s`);

      const onkeydown = page.ctx.onkeydown;
      assert.strictEqual(typeof onkeydown, 'function', 'the page set no onkeydown');
      for (const [k, [cmd, want]] of SESSION.entries()) {
        const t0 = text();
        const keys = [...cmd, 'Enter'];
        let prevented = 0;
        for (const key of keys) onkeydown({ key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, preventDefault: () => { prevented++; } });
        assert.strictEqual(prevented, keys.length, `C${k + 1}: a key of ${JSON.stringify(cmd)} was not cancelled`);
        await pump(() => text() !== t0 && text().endsWith('\n# '), `the prompt after C${k + 1} ${JSON.stringify(cmd)}`);
        assert.strictEqual(text(), t0 + want, `C${k + 1} ${JSON.stringify(cmd)}; ${where()}`);
      }
      assertNoFailure(text(), 'page');
      pageText = text();

      const f8 = () => {
        const r = onkeydown({ key: 'F8', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, preventDefault() {} });
        assert.notStrictEqual(r, false, 'F8: the handler returns false, which cancels the event');
        if (page.live) page.fire();
      };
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
      // The guest keeps printing, and resuming runs a batch first, so the text may have grown; the panel must be gone.
      assert.ok(text().startsWith(pageText), 'the second F8 changed the terminal text it started from');
      assert.ok(!/^[0-9]+ now$/m.test(text()), 'the second F8 did not remove the panel');
    } finally { page.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

gate('the page shows the same text as the Node log rendered by term(), both taken at the last prompt', () => {
  assert.notStrictEqual(nodeBytes, null, 'the Node boot test above did not finish, so there is no log to compare');
  assert.notStrictEqual(pageText, null, 'the page boot test above did not finish, so there is no page text to compare');
  assert.strictEqual(pageText, term()(nodeBytes).join('\n'));
});
