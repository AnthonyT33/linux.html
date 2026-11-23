// userland/init.c (issue #53), built as a static ELF and run as the first program under qemu-riscv32 -strace,
// with the host's /bin/sh (dash) standing in for the shell, so the respawn loop is observed as behaviour: init
// vforks its shell, blocks in waitid(P_ALL, 0, ..., WEXITED), and starts the next shell when that one is reaped.
// The kernel-side half (orphans, the stub shell) is tests/kernel-boot.test.mjs.
//
// A missing cross gcc or qemu-riscv32 fails when LHTML_IN_CONTAINER=1 (hint: make image) and is skipped on a
// host, the same rule as sys.test.mjs:
//
//   docker run --rm -e LHTML_IN_CONTAINER=1 -v "$PWD":/work -w /work linuxhtml-tools node --test tests/init.test.mjs

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IN_CONTAINER = process.env.LHTML_IN_CONTAINER === '1';
const TMP = mkdtempSync(join(tmpdir(), 'init-test-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

function which(cmd) {
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    const p = join(dir, cmd);
    if (dir && existsSync(p)) return p;
  }
  return null;
}
const CC = which('riscv32-buildroot-linux-uclibc-gcc'), QEMU = which('qemu-riscv32');

function gated(name, needs, fn) {
  const missing = Object.keys(needs).filter((n) => !needs[n]);
  if (!missing.length) return test(name, fn);
  const why = `${missing.join(' and ')} not found; run in the container (make image)`;
  if (IN_CONTAINER) return test(name, () => assert.fail(why));
  return test(name, { skip: why }, () => {});
}

const LIMIT_MS = 10000;
const CAP = 1 << 20;
const CLONE_LINE = /^.*\bclone\(.*$/gm;
const ARGS_OF_REAP = /^(0|P_ALL),0,0x[0-9a-f]+,(0x4|WEXITED)$/;

// Runs init until its stderr (the strace) holds three clone lines, then kills it. The shell's stdin is a pipe that
// carries one command and ends, so the first shell prints a line and every later one reads end of file and exits.
function runInit(elf) {
  return new Promise((done) => {
    const q = spawn(QEMU, ['-strace', elf], { env: { T: 'v' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', killedByTest = false, timedOut = false;
    const stop = () => { killedByTest = true; q.kill('SIGKILL'); };
    const timer = setTimeout(() => { timedOut = true; q.kill('SIGKILL'); }, LIMIT_MS);
    q.stdin.on('error', () => {});
    q.stdin.end('echo "$0 $T"\n');
    q.stdout.on('data', (b) => { if (out.length < CAP) out += b; });
    q.stderr.on('data', (b) => {
      if (err.length < CAP) err += b;
      if (!killedByTest && (err.match(CLONE_LINE) || []).length >= 3) stop();
    });
    q.on('close', (code, signal) => { clearTimeout(timer); done({ out, err, code, signal, killedByTest, timedOut }); });
  });
}

// Each call in the strace is "PID name(args" and its " = result" follows later, so a child's own lines can sit between
// the two. The clone and waitid entries are found by their text, in the order they arrive.
function calls(err) {
  return [...err.matchAll(/(\d+) (clone|waitid)\(([^)\n]*)/g)].map((m) => ({ at: m.index, pid: m[1], name: m[2], args: m[3] }));
}

gated('init builds with no warning and, run under qemu, starts /bin/sh with its own argv and envp, reaps it with waitid(P_ALL, 0, WEXITED) and starts it again, without ever exiting', { 'cross gcc': CC, 'qemu-riscv32': QEMU }, async () => {
  const elf = join(TMP, 'init.elf');
  const b = spawnSync('sh', ['tools/flatcc.sh', '-Os', '-Wall', '-Wextra', '-o', elf, 'userland/init.c'],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env, FLATCC_ELF: '1' } });
  assert.equal(b.status, 0, `userland/init.c did not build:\n${b.stderr}`);
  assert.equal(b.stderr, '', 'userland/init.c built with warnings');

  const r = await runInit(elf);
  const clones = (r.err.match(CLONE_LINE) || []).length;
  assert.ok(!r.timedOut, `${LIMIT_MS} ms passed with ${clones} clone lines; stderr:\n${r.err.slice(0, 4000)}`);
  assert.ok(r.killedByTest, `init ended by itself (code ${r.code}, signal ${r.signal}) after ${clones} clone lines; stderr:\n${r.err.slice(0, 4000)}`);
  assert.equal(r.signal, 'SIGKILL');
  assert.ok(['sh v\n', '/bin/sh v\n'].includes(r.out), `stdout is ${JSON.stringify(r.out)}: the shell must see init's own envp (T=v) and argv[0] sh or /bin/sh`);

  const cs = calls(r.err);
  const cl = cs.filter((c) => c.name === 'clone');
  assert.ok(cl.length >= 3, `three clone entries expected:\n${r.err.slice(0, 4000)}`);
  assert.ok(cl.every((c) => c.pid === cl[0].pid), 'the clone calls are not all from init');
  for (let i = 0; i < 2; i++) {
    const reaped = cs.filter((c, k) => {
      const reply = r.err.slice(c.at, cs[k + 1]?.at);
      return c.name === 'waitid' && c.pid === cl[0].pid && c.at > cl[i].at && c.at < cl[i + 1].at
        && ARGS_OF_REAP.test(c.args) && / = 0\b/.test(reply) && !/ = -/.test(reply);
    });
    assert.ok(reaped.length >= 1, `no waitid(P_ALL, 0, siginfo, WEXITED) = 0 by init between clone ${i + 1} and ${i + 2}:\n${r.err.slice(0, 4000)}`);
  }
  assert.match(r.err, /\bexecve\("\/bin\/sh"/, 'no execve of /bin/sh');
});
