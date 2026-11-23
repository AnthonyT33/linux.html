// The tools userland/cat.c, ls.c, mkdir.c, rm.c and dmesg.c (issue #55). Each is built as a static ELF by tools/flatcc.sh and run
// under qemu-riscv32 in a fresh temp directory on the host, so the bytes it writes, the status it exits with and the files it
// leaves behind are all observed from outside. dmesg is read through its refused path: qemu's seccomp profile in the container
// gives syslog an EPERM, so the test records what the program asked for (qemu -strace) and compares the plain run with the
// answer that call got. The same commands run inside our kernel in the opt-in tests/kernel-boot.test.mjs.
//
// A missing cross gcc or qemu-riscv32 fails when LHTML_IN_CONTAINER=1 (hint: make image) and is skipped on a host, the same
// rule as sh.test.mjs:
//
//   docker run --rm -e LHTML_IN_CONTAINER=1 -v "$PWD":/work -w /work linuxhtml-tools node --test tests/tools.test.mjs

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IN_CONTAINER = process.env.LHTML_IN_CONTAINER === '1';
const TOOL = 'riscv32-buildroot-linux-uclibc-';
const TMP = mkdtempSync(join(tmpdir(), 'tools-test-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

function which(cmd) {
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    const p = join(dir, cmd);
    if (dir && existsSync(p)) return p;
  }
  return null;
}
const CC = which(`${TOOL}gcc`), QEMU = which('qemu-riscv32');

function gated(name, needs, fn) {
  const missing = Object.keys(needs).filter((n) => !needs[n]);
  if (!missing.length) return test(name, fn);
  const why = `${missing.join(' and ')} not found; run in the container (make image)`;
  if (IN_CONTAINER) return test(name, () => assert.fail(why));
  return test(name, { skip: why }, () => {});
}
const needRun = { 'cross gcc': CC, 'qemu-riscv32': QEMU };

let n = 0;
const fresh = () => { const d = join(TMP, `d${n++}`); mkdirSync(d); return d; };

const NAMES = ['cat', 'dmesg', 'ls', 'mkdir', 'rm'];
const built = {};
function build(name) {
  built[name] ??= (() => {
    const elf = join(fresh(), `${name}.elf`);
    const r = spawnSync('sh', ['tools/flatcc.sh', '-Os', '-Wall', '-Wextra', '-o', elf, `userland/${name}.c`],
      { cwd: ROOT, encoding: 'utf8', env: { ...process.env, FLATCC_ELF: '1' } });
    return { elf, status: r.status, stderr: r.stderr };
  })();
  return built[name];
}
function elf(name) {
  const b = build(name);
  assert.equal(b.status, 0, `${name}.elf did not build:\n${b.stderr}`);
  return b.elf;
}

// stdout is a Buffer (the fixtures hold NUL and non-UTF-8 bytes); stderr is text.
function run(name, args, { cwd, input = Buffer.alloc(0), flags = [] } = {}) {
  const program = elf(name);
  const r = spawnSync(QEMU, [...flags, program, ...args], { cwd, input, timeout: 10000 });
  assert.ifError(r.error);
  assert.ok(existsSync(program), `${name}.elf was unlinked by its own run`);
  return { status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr.toString('latin1') };
}

function sameBytes(got, want, what) {
  let at = 0;
  while (at < got.length && at < want.length && got[at] === want[at]) at++;
  assert.ok(got.equals(want), `${what}: ${got.length} bytes against ${want.length} wanted, first difference at byte ${at}`);
}
const text = (s) => Buffer.from(s, 'latin1');

gated('AC1: cat, dmesg, ls, mkdir and rm each build through tools/flatcc.sh with no warnings', needRun, () => {
  for (const name of NAMES) {
    const b = build(name);
    assert.equal(b.status, 0, `${name}.c: ${b.stderr}`);
    assert.equal(b.stderr, '', `${name}.c gave warnings`);
  }
});

const A = text('one\n');
const B = Buffer.from(Array.from({ length: 10000 }, (_, i) => (7 * i + 3) & 255));

gated('AC2 K1: cat a b writes both files in order, exactly, and never reads stdin when it has operands', needRun, () => {
  const cwd = fresh();
  writeFileSync(join(cwd, 'a'), A);
  writeFileSync(join(cwd, 'b'), B);
  const r = run('cat', ['a', 'b'], { cwd, input: text('zzz') });
  sameBytes(r.stdout, Buffer.concat([A, B]), 'stdout');
  assert.deepEqual([r.stderr, r.status], ['', 0]);
});

gated('AC2 K2: cat with no operand copies all of stdin, and empty stdin gives empty stdout', needRun, () => {
  const cwd = fresh();
  const full = run('cat', [], { cwd, input: B });
  sameBytes(full.stdout, B, 'stdout for 10,000 bytes of stdin');
  assert.deepEqual([full.stderr, full.status], ['', 0]);
  const none = run('cat', [], { cwd });
  assert.deepEqual([none.stdout.length, none.stderr, none.status], [0, '', 0]);
});

gated('AC2 K3: cat goes on after a missing file and after a directory, names each in stderr, and exits 1', needRun, () => {
  const cwd = fresh();
  writeFileSync(join(cwd, 'a'), A);
  mkdirSync(join(cwd, 'd'));
  const r = run('cat', ['a', 'missing', 'd', 'a'], { cwd });
  assert.deepEqual([r.stdout.toString('latin1'), r.stderr, r.status], ['one\none\n', 'missing: failed\nd: failed\n', 1]);
});

const stdoutLines = (r) => {
  const lines = r.stdout.toString('latin1').split('\n');
  assert.equal(lines.pop(), '', 'stdout does not end in a newline');
  return lines;
};

gated('AC3 L1: ls lists the names of the working directory with no operand, each once, skipping dot names, across many getdents calls and a 250-character name', needRun, () => {
  const cwd = fresh();
  const long = `l${'q'.repeat(249)}`;
  const many = Array.from({ length: 300 }, (_, i) => `n${String(i).padStart(3, '0')}${'z'.repeat(36)}`);
  for (const f of ['a.b', '.hidden', long, ...many]) writeFileSync(join(cwd, f), '');
  mkdirSync(join(cwd, 'sub'));
  const r = run('ls', [], { cwd });
  const want = ['a.b', 'sub', long, ...many].sort();
  const got = stdoutLines(r).sort();
  const missing = want.filter((w) => !got.includes(w)).map((w) => w.slice(0, 12));
  const extra = got.filter((g) => !want.includes(g)).map((g) => JSON.stringify(g.slice(0, 12)));
  assert.deepEqual(got, want, `${got.length} lines against ${want.length}; missing ${missing.slice(0, 5)}; unexpected ${extra.slice(0, 5)}`);
  assert.deepEqual([r.stderr, r.status], ['', 0]);
});

gated('AC3 L2: ls lists several operands one after another, names each failure (a missing path, a file) and exits 1', needRun, () => {
  const cwd = fresh();
  for (const [d, f] of [['sub', 'x'], ['sub2', 'y']]) { mkdirSync(join(cwd, d)); writeFileSync(join(cwd, d, f), ''); }
  mkdirSync(join(cwd, 'empty'));
  writeFileSync(join(cwd, 'a.b'), '');
  const r = run('ls', ['sub', 'missing', 'a.b', 'empty', 'sub2'], { cwd });
  assert.deepEqual([r.stdout.toString('latin1'), r.stderr, r.status], ['x\ny\n', 'missing: failed\na.b: failed\n', 1]);
});

const isDir = (p) => existsSync(p) && statSync(p).isDirectory();

gated('AC4 M1: mkdir makes each directory with mode 0777 less the umask (0775 at umask 002) and prints nothing', needRun, () => {
  const cwd = fresh();
  const old = process.umask(0o002);
  let r;
  try { r = run('mkdir', ['d1', 'd2'], { cwd }); } finally { process.umask(old); }
  assert.deepEqual([r.stdout.length, r.stderr, r.status], [0, '', 0]);
  for (const d of ['d1', 'd2']) {
    assert.ok(isDir(join(cwd, d)), `${d} is not a directory`);
    assert.equal((statSync(join(cwd, d)).mode & 0o777).toString(8), '775', `${d}'s mode`);
  }
});

gated('AC4 M2: mkdir goes on after an existing directory and after a missing parent, names each failure and exits 1', needRun, () => {
  const cwd = fresh();
  mkdirSync(join(cwd, 'd1'));
  const r = run('mkdir', ['d1', 'nope/x', 'd3'], { cwd });
  assert.ok(isDir(join(cwd, 'd3')), 'd3 was not made');
  assert.deepEqual([r.stdout.length, r.stderr, r.status], [0, 'd1: failed\nnope/x: failed\n', 1]);
});

gated('AC5 R1: rm removes each file and prints nothing', needRun, () => {
  const cwd = fresh();
  for (const f of ['f1', 'f2']) writeFileSync(join(cwd, f), 'x');
  const r = run('rm', ['f1', 'f2'], { cwd });
  assert.deepEqual([r.stdout.length, r.stderr, r.status], [0, '', 0]);
  assert.deepEqual(readdirSync(cwd), []);
});

gated('AC5 R2: rm goes on after a directory and after a missing file, leaves the directory, names each failure and exits 1', needRun, () => {
  const cwd = fresh();
  for (const f of ['f3', 'f4']) writeFileSync(join(cwd, f), 'x');
  mkdirSync(join(cwd, 'd'));
  const r = run('rm', ['f3', 'd', 'missing', 'f4'], { cwd });
  assert.deepEqual(readdirSync(cwd), ['d']);
  assert.deepEqual([r.stdout.length, r.stderr, r.status], [0, 'd: failed\nmissing: failed\n', 1]);
});

gated('AC6: mkdir and rm with no operand do nothing, print nothing and exit 0', needRun, () => {
  const cwd = fresh();
  for (const name of ['mkdir', 'rm']) {
    const r = run(name, [], { cwd });
    assert.deepEqual([r.stdout.length, r.stderr, r.status], [0, '', 0], name);
  }
  assert.deepEqual(readdirSync(cwd), []);
});

// The container's seccomp profile refuses syslog (EPERM), so the call's arguments are read at the syscall boundary, and the
// plain run is then compared with the result that same call got.
gated('AC7: dmesg asks syslog for READ_ALL into a buffer of at least 128 KiB, writes exactly what it returned, and on failure prints "dmesg: failed" and exits 1', needRun, () => {
  const cwd = fresh();
  const traced = run('dmesg', [], { cwd, flags: ['-strace'] });
  const call = /syslog\(([^,)]+),([^,)]+),([^,)]+)\)\s*=\s*(-?\d+)/.exec(traced.stderr);
  assert.ok(call, `no syslog( call in the trace:\n${traced.stderr}`);
  const [, action, buf, len, result] = call;
  assert.ok(['SYSLOG_ACTION_READ_ALL', '3'].includes(action), `the action is ${action}, not READ_ALL`);
  assert.ok(buf !== 'NULL' && Number(buf) !== 0, 'the buffer is null');
  assert.ok(Number(len) >= 131072, `the length is ${len}, under 131072`);
  const R = Number(result);
  const r = run('dmesg', [], { cwd });
  if (R < 0) assert.deepEqual([r.stdout.length, r.stderr, r.status], [0, 'dmesg: failed\n', 1]);
  else assert.deepEqual([r.stdout.length, r.stderr, r.status], [R, '', 0]);
});
