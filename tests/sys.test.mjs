// The raw system-call layer userland/sys.h (issue #50): built with the cross gcc as freestanding
// static ELFs and run under qemu-riscv32, so the numbers, argument registers and `_start` are
// observed as behaviour. userland/sysnr.sh checks the numbers against the kernel's own header.
//
// Missing cross gcc or qemu-riscv32 fails when LHTML_IN_CONTAINER=1 (hint: make image) and is
// skipped on a host, the same rule as the riscv-tests files. SYSNR=1 adds the real number check,
// which needs the kernel build volume:
//
//   docker run --rm -e LHTML_IN_CONTAINER=1 -e SYSNR=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools node --test tests/sys.test.mjs

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IN_CONTAINER = process.env.LHTML_IN_CONTAINER === '1';
const TOOL = 'riscv32-buildroot-linux-uclibc-';
const FLAGS = ['-Os', '-Wall', '-Wextra', '-ffreestanding', '-fPIC', '-mno-relax', '-nostdlib', '-static',
  '-march=rv32ima', '-mabi=ilp32', '-Iuserland'];
const ENV = { A: '1', B: '2' };
const TMP = mkdtempSync(join(tmpdir(), 'sys-test-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

function which(cmd) {
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    const p = join(dir, cmd);
    if (dir && existsSync(p)) return p;
  }
  return null;
}
const CC = which(`${TOOL}gcc`), NM = which(`${TOOL}nm`), SIZE = which(`${TOOL}size`), QEMU = which('qemu-riscv32');

function gated(name, needs, fn) {
  const missing = Object.keys(needs).filter((n) => !needs[n]);
  if (!missing.length) return test(name, fn);
  const why = `${missing.join(' and ')} not found; run in the container (make image)`;
  if (IN_CONTAINER) return test(name, () => assert.fail(why));
  return test(name, { skip: why }, () => {});
}

let n = 0;
const fresh = () => { const d = join(TMP, `d${n++}`); mkdirSync(d); return d; };

function build(src, out) {
  return spawnSync(CC, [...FLAGS, '-o', out, src], { cwd: ROOT, encoding: 'utf8' });
}

const built = new Map();
function prog(name) {
  if (!built.has(name)) {
    const out = join(fresh(), name);
    const r = build(name === 'hello' ? 'userland/hello.c' : 'tests/sys-check.c', out);
    assert.equal(r.status, 0, `${name} did not build:\n${r.stderr}`);
    built.set(name, out);
  }
  return built.get(name);
}

function runq(program, args, { cwd, q = [] } = {}) {
  const r = spawnSync(QEMU, [...q, program, ...args], { cwd, env: ENV, encoding: 'utf8', timeout: 10000 });
  assert.ifError(r.error);
  return r;
}

const needBuild = { 'cross gcc': CC };
const needRun = { 'cross gcc': CC, 'qemu-riscv32': QEMU };

const isElf = (file) => readFileSync(file).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]));

// Whole stdout is the expected check lines, then DONE: no FAIL line, no missing, no extra.
function assertChecks(r, names) {
  const out = `${r.stdout}${r.stderr}`;
  assert.deepEqual(r.stdout.split('\n'), [...names.map((x) => `PASS ${x}`), 'DONE', ''], out);
}

gated('AC2a: hello.c and sys-check.c each build with no warnings into an ELF', needBuild, () => {
  for (const [src, name] of [['userland/hello.c', 'hello'], ['tests/sys-check.c', 'sys-check']]) {
    const out = join(fresh(), name);
    const r = build(src, out);
    assert.equal(r.status, 0, `${src}:\n${r.stderr}`);
    assert.equal(r.stderr, '', src);
    assert.ok(isElf(out), `${src} output is not an ELF`);
  }
});

gated('AC2b: a TU of only sys.h and an empty main builds with no warnings and enters at _start', { ...needBuild, nm: NM }, () => {
  const d = fresh();
  writeFileSync(join(d, 'min.c'), '#include "sys.h"\nint main(void){return 0;}\n');
  const out = join(d, 'min');
  const r = build(join(d, 'min.c'), out);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.ok(isElf(out));
  const sym = spawnSync(NM, [out], { encoding: 'utf8' }).stdout.match(/^([0-9a-f]+) T _start$/m);
  assert.ok(sym, '_start is not a global text symbol');
  assert.equal(readFileSync(out).readUInt32LE(24), parseInt(sym[1], 16), 'e_entry is not _start');
});

gated('AC3: hello prints exactly "hello" and a newline, nothing on stderr, exit 0', needRun, (t) => {
  const hello = prog('hello');
  const r = runq(hello, []);
  assert.deepEqual([r.stdout, r.stderr, r.status], ['hello\n', '', 0]);
  if (SIZE) t.diagnostic(spawnSync(SIZE, [hello], { encoding: 'utf8' }).stdout.split('\n')[1]?.trim());
});

gated('AC4a: _start passes argc, argv and envp in order and main\'s result is the status', needRun, () => {
  const p = prog('sys-check');
  const r = runq(p, ['args', 'x', 'yz']);
  assert.deepEqual(r.stdout.split('\n'), [p, 'args', 'x', 'yz', 'A=1', 'B=2', ''], r.stderr);
  assert.equal(r.status, 4);
});

gated('AC4b: with only the mode word, argv is two entries and envp starts right after', needRun, () => {
  const p = prog('sys-check');
  const r = runq(p, ['args']);
  assert.deepEqual(r.stdout.split('\n'), [p, 'args', 'A=1', 'B=2', ''], r.stderr);
  assert.equal(r.status, 2);
});

gated('AC5: exit(42) two calls deep ends the program with status 42 and nothing after it runs', needRun, () => {
  const r = runq(prog('sys-check'), ['exit']);
  assert.equal(r.stdout, '');
  assert.equal(r.status, 42, r.stderr);
});

gated('AC6: files and helpers: mkdirat, chdir, openat, write, read, close, getdents64, unlinkat and slen/scmp', needRun, () => {
  const r = runq(prog('sys-check'), ['files'], { cwd: fresh() });
  assertChecks(r, ['slen_empty', 'slen_abc', 'scmp_equal', 'scmp_less', 'scmp_longer_is_greater',
    'scmp_shorter_is_less', 'scmp_high_byte_is_unsigned', 'mkdirat', 'mkdirat_again_eexist', 'chdir_d',
    'openat_create', 'write_5', 'close', 'close_again_ebadf', 'read_5', 'read_content', 'read_eof',
    'getdents64_positive', 'getdents64_finds_f', 'openat_directory_flag_on_file_enotdir', 'unlinkat_file',
    'openat_after_unlink_enoent', 'chdir_up', 'unlinkat_removedir']);
});

gated('AC7: pipe2 gives two fds that carry bytes, and dup3 returns the new fd but refuses oldfd == newfd', needRun, () => {
  const r = runq(prog('sys-check'), ['pipes']);
  assertChecks(r, ['pipe2', 'pipe2_two_distinct_fds_from_3', 'pipe_write_2', 'pipe_read_hi', 'dup3_returns_newfd',
    'dup3_write_reaches_pipe', 'dup3_same_fd_einval']);
});

gated('AC8a: vfork returns a pid to the parent, the child execs sh, and waitid reports its pid, code and status 7', needRun, () => {
  const p = prog('sys-check');
  const r = runq(p, ['procs']);
  const lines = r.stdout.split('\n');
  for (const name of ['vfork_parent_gets_pid', 'waitid_sh_ok', 'siginfo_pid_is_child', 'siginfo_code_is_exited',
    'siginfo_status_is_7']) assert.ok(lines.includes(`PASS ${name}`), `${name}\n${r.stdout}${r.stderr}`);
});

gated('AC8b: a child\'s stdout goes through a dup3d pipe, a failed execve is -ENOENT, and under -strace clone has CLONE_VM, CLONE_VFORK and SIGCHLD', needRun, () => {
  const p = prog('sys-check');
  const all = ['vfork_parent_gets_pid', 'waitid_sh_ok', 'siginfo_pid_is_child', 'siginfo_code_is_exited',
    'siginfo_status_is_7', 'child_stdout_through_pipe_exact', 'waitid_failed_exec_ok', 'failed_execve_is_enoent_then_exit_5'];
  assertChecks(runq(p, ['procs']), all);
  const traced = runq(p, ['procs'], { q: ['-strace'] });
  assertChecks(traced, all);
  const clones = traced.stderr.split('\n').filter((l) => /\bclone\(/.test(l));
  assert.ok(clones.length >= 3, `three vforks expected, saw:\n${traced.stderr}`);
  // QEMU 10.0.13 prints the known flags by name and the exit signal as the raw number: CLONE_VM|CLONE_VFORK|0x11.
  for (const l of clones) {
    const flags = l.match(/\bclone\(([^,)]*)/)[1].split('|').sort();
    const named = ['0x11', 'CLONE_VFORK', 'CLONE_VM'].join();
    const alt = ['CLONE_VFORK', 'CLONE_VM', 'SIGCHLD'].join();
    assert.ok(flags.join() === named || flags.join() === alt || flags.join() === '0x4111', l);
  }
});

gated('kill(pid, 0) is 0 for a child that exited but was not waited for and -ESRCH once waitid reaped it, and waitid(P_ALL) reports the next child pid', needRun, () => {
  const r = runq(prog('sys-check'), ['zombie']);
  assertChecks(r, ['kill_zero_sees_unreaped_child', 'waitid_pid_ok', 'siginfo_status_is_9', 'kill_zero_after_reap_is_esrch',
    'waitid_all_ok', 'siginfo_pid_is_second_child']);
});

gated('AC9: mount and syslog reach the kernel: a permission error or success, never ENOSYS', needRun, () => {
  const r = runq(prog('sys-check'), ['privileged', fresh()]);
  assertChecks(r, ['mount_reaches_kernel', 'syslog_reaches_kernel']);
});

test('AC10: sysnr.sh compares every __NR_ line of sys.h with the kernel header, whole name and whole number', () => {
  const script = join(ROOT, 'userland', 'sysnr.sh');
  assert.ok(existsSync(script), 'userland/sysnr.sh is missing');
  const sys = (...nr) => ['#ifndef SYS_H', '#define AT_FDCWD -100', ...nr.map(([k, v]) => `#define __NR_${k} ${v}`),
    'static inline long rd(int fd) { return sc(__NR_read, fd); }', '#endif', ''].join('\n');
  const hdr = (...nr) => ['#ifndef _ASM_UNISTD_32_H', ...nr.map(([k, v]) => `#define __NR_${k} ${v}`), '#endif', ''].join('\n');
  const run = (header, sysh) => {
    const d = fresh();
    writeFileSync(join(d, 'sys.h'), sysh);
    if (header !== null) writeFileSync(join(d, 'unistd_32.h'), header);
    return spawnSync('sh', [script, join(d, 'unistd_32.h'), join(d, 'sys.h')], { encoding: 'utf8', timeout: 10000 });
  };
  const own = sys(['read', 63], ['close', 57]);
  const others = [['write', 64], ['readv', 65], ['exit', 93]];
  const rejected = (r, why) => assert.ok(r.status > 0, `${why}: exit ${r.status}\n${r.stderr}`);

  const a = run(hdr(...others, ['read', 63], ['close', 57]), own);
  assert.equal(a.status, 0, `matching numbers: ${a.stderr}`);

  const b = run(hdr(['read', 62], ['close', 57]), own);
  rejected(b, 'wrong number');
  assert.match(b.stderr, /__NR_read\b/);
  assert.doesNotMatch(b.stderr, /__NR_close\b/);

  const c = run(hdr(['read', 63]), own);
  rejected(c, 'missing name');
  assert.match(c.stderr, /__NR_close\b/);
  assert.doesNotMatch(c.stderr, /__NR_read\b/);

  rejected(run(hdr(['read', 63], ['close', 57]), sys(['read', 6], ['close', 57])), 'number is a prefix of the real one');
  rejected(run(hdr(['read', 163], ['close', 57]), own), 'number is a suffix of the header one');
  rejected(run(hdr(['readahead', 63], ['close', 57]), own), 'name is a prefix of another name');
  rejected(run(hdr(['read', 63]), sys()), 'no __NR_ line in sys.h');

  const g = run(null, own);
  rejected(g, 'missing header');
  assert.match(g.stderr, /make kernel/);
});

test('AC11: the real kernel header agrees with every number in sys.h', {
  skip: process.env.SYSNR === '1' ? false : 'opt-in: SYSNR=1 with -v lhtml-kernel:/kbuild, after make kernel',
}, () => {
  const r = spawnSync('sh', ['userland/sysnr.sh'], { cwd: ROOT, encoding: 'utf8', timeout: 10000 });
  assert.equal(r.status, 0, r.stderr);
});
