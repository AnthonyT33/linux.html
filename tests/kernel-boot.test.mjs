// Our own kernel and tree run the packed initramfs's /init and our shell (issues #48, #52 to #56, #81), in the Node runner's
// machine() and in the stage-1 page, and the two consoles show the same text. The kernel is built with PRINTK off, so it prints
// nothing: the console holds exactly `# ` at the first prompt, and at the last prompt it holds `# ` and the typed commands'
// texts and nothing else (a stray byte from the kernel, init's respawn or the shell fails the whole-output equality). /init
// starts /bin/sh, which prompts with `# `; the tests type eighteen commands at it, each only after the prompt before it has
// appeared: a builtin, a `;` list, a command that does not exist, a nested shell that inherits the working directory, the nested
// shell's exit status, init's respawn of the shell after `exit`, the new shell's own working directory, and then the tools: mkdir,
// ls over two directories, rm of /init (the one regular file the guest has besides the tools), a failing rm that names both
// operands and cat reading the console until Ctrl-D; last the pipes and redirections: a builtin into cat, a file written and read
// back, an append read through a three-stage pipeline, a redirected ls, and a redirection that fails to open. A leaked pipe end
// would show here as a prompt that never comes. The Node boot pushes the bytes the page's send() queues (Enter is CR, Ctrl-D is
// 4), the page boot presses the keys through its keydown handler. Opt-in: KERNEL_BOOT=1 (each boot is about 30 s, and make test
// never builds a kernel). With it set, a missing build/kernel/Image or build/kernel/initramfs.cpio fails with the hint
// `make kernel`, a missing build/userland/<name>.flt (init, sh or a tool) with `make userland` and a missing
// build/dts/machine.dtb with `make dtb`; the page test also needs terser, with pack-page.mjs's rule (fails in the container,
// skipped on a host). The archive is parsed here as newc, never read through the build's own listing.
//
// The boots stop on text, never on a step count: step counts move with every kernel build. The guards only end a hang, and a
// silent kernel leaves no log, so a guard's text names the step count and the pc.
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
const TOOLS = ['cat', 'ls', 'mkdir', 'rm'];
const toolFlt = (name) => join(REPO, 'build', 'userland', `${name}.flt`);
const OPT_IN = process.env.KERNEL_BOOT === '1';
const SKIP = 'opt-in: KERNEL_BOOT=1 (the inputs need `make kernel`, `make userland` and `make dtb`)';
const OPTS = { timeout: 600000 };

// Each command and what the console shows from the prompt it was typed at to the next prompt, with CR removed. A third item
// is more keys typed right after the command's Enter (cat's input).
const CTRL_D = { key: 'd', ctrlKey: true };
const SESSION = [
  ['echo ok', 'echo ok\nok\n# '],
  ['cd /tmp; pwd', 'cd /tmp; pwd\n/tmp\n# '],
  ['nosuch', 'nosuch\nnosuch: not found\n# '],
  ['sh', 'sh\n# '],
  ['pwd', 'pwd\n/tmp\n# '],
  ['exit 3', 'exit 3\n[exit 3]\n# '],
  ['exit', 'exit\n# '],
  ['pwd', 'pwd\n/\n# '],
  ['mkdir /tmp/d', 'mkdir /tmp/d\n# '],
  ['ls /tmp /dev', 'ls /tmp /dev\nd\nconsole\n# '],
  ['rm /init', 'rm /init\n# '],
  ['rm /init /tmp/d', 'rm /init /tmp/d\n/init: failed\n/tmp/d: failed\n[exit 1]\n# '],
  ['cat', 'cat\nhi\nhi\n# ', ['h', 'i', 'Enter', CTRL_D]],
  ['echo hi | cat', 'echo hi | cat\nhi\n# '],
  ['echo x > /tmp/f; cat < /tmp/f', 'echo x > /tmp/f; cat < /tmp/f\nx\n# '],
  ['echo y >> /tmp/f; cat /tmp/f | cat | cat', 'echo y >> /tmp/f; cat /tmp/f | cat | cat\nx\ny\n# '],
  ['ls /dev > /tmp/l; cat /tmp/l', 'ls /dev > /tmp/l; cat /tmp/l\nconsole\n# '],
  ['cat < /tmp/nosuch | cat', 'cat < /tmp/nosuch | cat\n/tmp/nosuch: not found\n# '],
];
const bytesOf = (cmd, more = []) => Buffer.from(`${cmd}\r${more.map((k) => (k === 'Enter' ? '\r' : k === CTRL_D ? '\x04' : k)).join('')}`, 'latin1');
const keyOf = (key) => ({ key: 'x', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...(typeof key === 'string' ? { key } : key) });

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

const gate = (name, fn) => (OPT_IN ? test(name, OPTS, fn) : test(name, { skip: SKIP }, fn));
const gatePage = (name, fn) => (OPT_IN ? needsTerser(name, OPTS, fn) : test(name, { skip: SKIP }, fn));

gate('the initramfs archive holds exactly dev, dev/console, init, bin, bin/sh, the four tools, proc and tmp with fixed owners, times and modes, init is init.flt, bin/sh is sh.flt and each tool is its .flt', () => {
  need(ARCHIVE, 'kernel');
  need(INIT_FLT, 'userland');
  need(SH_FLT, 'userland');
  for (const name of TOOLS) need(toolFlt(name), 'userland');
  const buf = readFileSync(ARCHIVE);
  assert.strictEqual(buf.toString('latin1', 0, 6), '070701', 'the archive does not start with the newc magic');
  const entries = newcEntries(buf);
  assert.deepStrictEqual(entries.map((e) => [e.name, e.mode.toString(8)]),
    [['dev', '40755'], ['dev/console', '20600'], ['init', '100755'], ['bin', '40755'], ['bin/sh', '100755'],
      ...TOOLS.map((name) => [`bin/${name}`, '100755']), ['proc', '40755'], ['tmp', '41777']]);
  assert.strictEqual(entries[1].rdev, '5:1', 'dev/console is not character device 5:1');
  assert.deepStrictEqual(entries.map((e) => [e.name, e.uid, e.gid, e.mtime]), entries.map((e) => [e.name, 0, 0, 0]));
  const data = (name) => entries.find((e) => e.name === name).data;
  assert.ok(data('init').equals(readFileSync(INIT_FLT)), `init is ${data('init').length} bytes and differs from build/userland/init.flt`);
  assert.ok(data('bin/sh').equals(readFileSync(SH_FLT)), `bin/sh is ${data('bin/sh').length} bytes and differs from build/userland/sh.flt`);
  for (const name of TOOLS) assert.ok(data(`bin/${name}`).equals(readFileSync(toolFlt(name))), `bin/${name} is ${data(`bin/${name}`).length} bytes and differs from build/userland/${name}.flt`);
});

gate('the whole initramfs archive is stored uncompressed inside the kernel Image', (t) => {
  need(IMAGE, 'kernel');
  need(ARCHIVE, 'kernel');
  const at = readFileSync(IMAGE).indexOf(readFileSync(ARCHIVE));
  t.diagnostic(`archive offset in Image: ${at}`);
  assert.ok(at >= 0, 'the archive bytes do not occur in build/kernel/Image');
});

gate('the Node runner boots our kernel and tree to a console that holds exactly "# ", runs eighteen typed commands, and ends with "# " plus their texts and nothing else', (t) => {
  needInputs();
  const out = [];
  const m = machine(new Uint8Array(readFileSync(IMAGE)), new Uint8Array(readFileSync(DTB)), (b) => out.push(b));
  const text = () => Buffer.from(out).toString('latin1');
  const since = (from) => noCR(Buffer.from(out.slice(from)).toString('latin1'));
  const started = Date.now();
  const where = () => `after ${m.steps} steps at pc 0x${m.cpu.pc.toString(16)}; last 2 KB:
${tail(text())}`;
  const runUntil = (done, what) => {
    while (!done()) {
      assert.ok(m.steps < GUARD_STEPS, `no ${what} ${where()}`);
      assert.strictEqual(m.stopped, 0, `the guest stopped (0x${m.stopped.toString(16)}) before ${what} ${where()}`);
      m.run(CHUNK);
    }
  };
  runUntil(() => text().endsWith('# '), 'first shell prompt');
  const firstPrompt = m.steps;
  assert.strictEqual(text(), '# ', `the console before the first prompt is not empty; ${where()}`);
  SESSION.forEach(([cmd, want, more], k) => {
    const from = out.length;
    m.rx.push(...bytesOf(cmd, more));
    runUntil(() => since(from).endsWith('# '), `prompt after C${k + 1} ${JSON.stringify(cmd)}`);
    assert.strictEqual(since(from), want, `C${k + 1} ${JSON.stringify(cmd)}; ${where()}`);
  });
  t.diagnostic(`steps to the first prompt: ${firstPrompt}; to the last prompt: ${m.steps}; wall ${((Date.now() - started) / 1000).toFixed(1)} s`);
  assert.strictEqual(noCR(text()), `# ${SESSION.map(([, want]) => want).join('')}`, `the console holds something besides the prompt and the commands' texts; ${where()}`);
  nodeBytes = Uint8Array.from(out);
  assert.strictEqual(m.stopped, 0);
});

gatePage('the packed page boots our kernel and tree to a console of exactly "# ", runs the eighteen commands typed through its keydown handler, and F8 shows a timeline where init and the shell prompt are recorded, once, and the two kernel-text stages are unseen', async (t) => {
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
      await pump(() => text().endsWith('# '), 'the first shell prompt');
      assert.strictEqual(text(), '# ', `the page text before the first prompt is not empty; ${where()}`);
      t.diagnostic(`wall to the first prompt: ${((Date.now() - started) / 1000).toFixed(1)} s`);

      const onkeydown = page.ctx.onkeydown;
      assert.strictEqual(typeof onkeydown, 'function', 'the page set no onkeydown');
      const f8 = () => {
        const r = onkeydown({ key: 'F8', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, preventDefault() {} });
        assert.notStrictEqual(r, false, 'F8: the handler returns false, which cancels the event');
        if (page.live) page.fire();
      };
      // Our kernel prints nothing, so only init (the first system call from user mode) and the shell's prompt are ever seen.
      const timeline = (when) => {
        f8();
        const lines = text().replace(/\s+$/, '').split('\n').slice(-5);
        assert.strictEqual(lines[0], '- Linux version', `${when}: stage 1; ${JSON.stringify(lines)}`);
        assert.match(lines[1], /^[1-9][0-9]* init process$/, `${when}: stage 2 is ${JSON.stringify(lines[1])}`);
        assert.strictEqual(lines[2], '- login:', `${when}: stage 3; ${JSON.stringify(lines)}`);
        assert.match(lines[3], /^[1-9][0-9]* # $/, `${when}: stage 4 is ${JSON.stringify(lines[3])}`);
        assert.match(lines[4], /^[1-9][0-9]* now$/, `${when}: the now line is ${JSON.stringify(lines[4])}`);
        const [init, shell, now] = [lines[1], lines[3], lines[4]].map((l) => Number.parseInt(l, 10));
        assert.ok(init < shell && shell <= now, `${when}: init ${init}, shell ${shell}, now ${now} are not in order`);
        return { init, shell };
      };
      const atPrompt = timeline('at the first prompt');
      f8();
      assert.strictEqual(text(), '# ', 'resuming from the first prompt left the console as something besides "# "');
      for (const [k, [cmd, want, more]] of SESSION.entries()) {
        const t0 = text();
        const keys = [...cmd, 'Enter', ...(more ?? [])];
        let prevented = 0;
        for (const key of keys) onkeydown({ ...keyOf(key), preventDefault: () => { prevented++; } });
        assert.strictEqual(prevented, keys.length, `C${k + 1}: a key of ${JSON.stringify(cmd)} was not cancelled`);
        await pump(() => text() !== t0 && text().endsWith('\n# '), `the prompt after C${k + 1} ${JSON.stringify(cmd)}`);
        assert.strictEqual(text(), t0 + want, `C${k + 1} ${JSON.stringify(cmd)}; ${where()}`);
      }
      pageText = text();

      assert.deepStrictEqual(timeline('after the eighteen commands'), atPrompt, 'the init and shell stages moved between the two reads');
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
