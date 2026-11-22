// Tests for emulator/node-runner.js (issue #32): the machine() factory that wires Bus,
// Cpu, rv32i, CLINT, UART and syscon at the reference layout, and the CLI around it.
//
// machine() is driven in-process. The CLI is spawned with the running Node on small
// synthetic images (HELLO, REBOOT, REGS, TRAP, TIMER, FAULT, ECHO) written to a temp
// directory, so these tests need neither the 3.5 MB reference Image nor a TTY (except C9).
// Each program is a list of [word, disassembly]; the disassembly is the expected trace
// text, and at load every word is checked against emulator/disasm.js so a fixture typo
// fails loudly here instead of as a confusing CLI mismatch.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { machine } from '../emulator/node-runner.js';
import { disasm } from '../emulator/disasm.js';
import { RAM_BASE, DEFAULT_RAM_SIZE } from '../emulator/memory.js';

const RUNNER = fileURLToPath(new URL('../emulator/node-runner.js', import.meta.url));
const REPO = fileURLToPath(new URL('..', import.meta.url));

// --- programs -----------------------------------------------------------------------

const hex8 = (n) => (n >>> 0).toString(16).padStart(8, '0');

const I = (op, rd, f3, rs1, imm) => (imm & 0xfff) << 20 | rs1 << 15 | f3 << 12 | rd << 7 | op;
const S = (f3, rs1, rs2, imm) => (imm >> 5 & 0x7f) << 25 | rs2 << 20 | rs1 << 15 | f3 << 12 | (imm & 31) << 7 | 0x23;
const B = (f3, rs1, rs2, o) => (o >> 12 & 1) << 31 | (o >> 5 & 63) << 25 | rs2 << 20 | rs1 << 15 | f3 << 12 | (o >> 1 & 15) << 8 | (o >> 11 & 1) << 7 | 0x63;
const U = (op, rd, imm20) => imm20 << 12 | rd << 7 | op;
const J = (rd, o) => (o >> 20 & 1) << 31 | (o >> 1 & 0x3ff) << 21 | (o >> 11 & 1) << 20 | (o >> 12 & 0xff) << 12 | rd << 7 | 0x6f;
const [T0, T1, T2, T3, T4, T5, T6] = [5, 6, 7, 28, 29, 30, 31];

const HELLO = [
  [0x100002b7, 'lui t0,0x10000'],
  [0x06800313, 'addi t1,zero,104'],
  [0x00628023, 'sb t1,0(t0)'],
  [0x06900313, 'addi t1,zero,105'],
  [0x00628023, 'sb t1,0(t0)'],
  [0x00a00313, 'addi t1,zero,10'],
  [0x00628023, 'sb t1,0(t0)'],
  [0x111003b7, 'lui t2,0x11100'],
  [0x00005e37, 'lui t3,0x5'],
  [0x555e0e13, 'addi t3,t3,1365'],
  [0x01c3a023, 'sw t3,0(t2)'],
  [0x05800313, 'addi t1,zero,88'],
  [0x00628023, 'sb t1,0(t0)'],
  [0x0000006f, 'jal zero,0x80000034'],
];
const REBOOT = HELLO.map((row, i) => i === 8 ? [0x00007e37, 'lui t3,0x7'] : i === 9 ? [0x777e0e13, 'addi t3,t3,1911'] : row);
const REGS = [
  [0x00500513, 'addi a0,zero,5'],
  [0x00600593, 'addi a1,zero,6'],
  [0x00700613, 'addi a2,zero,7'],
  [0x00800693, 'addi a3,zero,8'],
  [0x0000006f, 'jal zero,0x80000010'],
];
const ZERO = [0, '.word 0x0'];
const TRAP = [
  [0x00000297, 'auipc t0,0x0'],
  [0x02028293, 'addi t0,t0,32'],
  [0x30529073, 'csrrw zero,mtvec,t0'],
  ZERO, ZERO, ZERO, ZERO, ZERO,
  [0x10000337, 'lui t1,0x10000'],
  [0x04800393, 'addi t2,zero,72'],
  [0x00730023, 'sb t2,0(t1)'],
  [0x00000073, 'ecall'],
];
const TIMER = [
  [0x110042b7, 'lui t0,0x11004'],
  [0x0002a223, 'sw zero,4(t0)'],
  [0x7d000313, 'addi t1,zero,2000'],
  [0x0062a023, 'sw t1,0(t0)'],
  [0x08000393, 'addi t2,zero,128'],
  [0x30439073, 'csrrw zero,mie,t2'],
  [0x00800393, 'addi t2,zero,8'],
  [0x30039073, 'csrrw zero,mstatus,t2'],
  [0x0000006f, 'jal zero,0x80000020'],
];
const FAULT = [[0x00000067, 'jalr zero,0(zero)']];
// '>' once, then: wait for LSR bit 0, read RBR into t4; 'q' stores 0x5555 to syscon, anything else writes t4 + 1.
const ECHO = [
  [U(0x37, T0, 0x10000), 'lui t0,0x10000'],
  [I(0x13, T1, 0, 0, 62), 'addi t1,zero,62'],
  [S(0, T0, T1, 0), 'sb t1,0(t0)'],
  [U(0x37, T2, 0x11100), 'lui t2,0x11100'],
  [I(0x03, T3, 4, T0, 5), 'lbu t3,5(t0)'],
  [I(0x13, T3, 7, T3, 1), 'andi t3,t3,1'],
  [B(0, T3, 0, -8), 'beq t3,zero,0x80000010'],
  [I(0x03, T4, 4, T0, 0), 'lbu t4,0(t0)'],
  [I(0x13, T5, 0, 0, 113), 'addi t5,zero,113'],
  [B(1, T4, T5, 20), 'bne t4,t5,0x80000038'],
  [U(0x37, T6, 5), 'lui t6,0x5'],
  [I(0x13, T6, 0, T6, 1365), 'addi t6,t6,1365'],
  [S(2, T2, T6, 0), 'sw t6,0(t2)'],
  [J(0, 0), 'jal zero,0x80000034'],
  [I(0x13, T4, 0, T4, 1), 'addi t4,t4,1'],
  [S(0, T0, T4, 0), 'sb t4,0(t0)'],
  [J(0, -48), 'jal zero,0x80000010'],
];

for (const [name, prog] of Object.entries({ HELLO, REBOOT, REGS, TRAP, TIMER, FAULT, ECHO })) {
  prog.forEach(([word, text], i) => {
    const got = disasm(word, RAM_BASE + 4 * i);
    if (got !== text) throw new Error(`fixture ${name}[${i}]: ${hex8(word)} disassembles to "${got}", expected "${text}"`);
  });
}

const words = (prog) => Uint8Array.from(prog.flatMap(([w]) => [w & 255, w >>> 8 & 255, w >>> 16 & 255, w >>> 24 & 255]));
const traceLine = (prog, i) => `${hex8(RAM_BASE + 4 * i)} ${hex8(prog[i][0])} ${prog[i][1]}`;

// --- machine() helpers --------------------------------------------------------------

const DTB16 = new Uint8Array(16);

function boot(prog, dtb = DTB16) {
  const out = [];
  const m = machine(words(prog), dtb, (b) => out.push(b));
  return { m, out };
}
const text = (bytes) => String.fromCharCode(...bytes);
const mtime = (m) => m.cpu.bus.go(0x1100bff8, 4);

// --- machine(): layout --------------------------------------------------------------

test('machine() puts the image at RAM offset 0, the DTB 192 bytes below the RAM end, and points a1 at it', () => {
  const image = Uint8Array.from({ length: 10 }, (_, i) => i + 1);
  const dtb = new Uint8Array(1536).fill(0xab);
  dtb.set([0x12, 0x34, 0x56, 0x78], 0x13c);
  const m = machine(image, dtb, () => {});
  const ram = m.cpu.bus.ram;
  assert.strictEqual(ram.length, DEFAULT_RAM_SIZE);
  assert.deepStrictEqual(Array.from(ram.subarray(0, 10)), Array.from(image));
  assert.deepStrictEqual(Array.from(ram.subarray(0x3fff940, 0x3fff940 + 1536)), Array.from(dtb));
  assert.strictEqual(m.cpu.pc, 0x80000000);
  assert.strictEqual(m.cpu.p, 3);
  assert.strictEqual(m.cpu.regs[10], 0);
  assert.strictEqual(m.cpu.regs[11] >>> 0, 0x83fff940);

  const small = new Uint8Array(100).fill(0xcd);
  const s = machine(image, small, () => {});
  assert.strictEqual(s.cpu.regs[11] >>> 0, 0x83fffedc);
  const ram2 = s.cpu.bus.ram;
  assert.deepStrictEqual(Array.from(ram2.subarray(0x3fffedc, 0x3fffedc + 100)), Array.from(small));
  assert.ok(ram2.subarray(0x3fffedc + 100).every((b) => b === 0), 'RAM above the DTB is not all zero');
});

test('machine() rewrites the DTB memory size at 0x13c to the DTB offset, big-endian, and copies every other byte', () => {
  const dtb = Uint8Array.from({ length: 1536 }, (_, i) => (i * 7 + 3) & 255);
  dtb.set([0x03, 0xff, 0xc0, 0x00], 0x13c);
  const m = machine(new Uint8Array(4), dtb, () => {});
  const got = m.cpu.bus.ram.subarray(0x3fff940, 0x3fff940 + 1536);
  assert.deepStrictEqual(Array.from(got.subarray(0x13c, 0x140)), [0x03, 0xff, 0xf9, 0x40]);
  const rest = (a) => [...Array.from(a.subarray(0, 0x13c)), ...Array.from(a.subarray(0x140))];
  assert.deepStrictEqual(rest(got), rest(dtb));
});

// --- machine(): devices, time, stops, steps, errors ----------------------------------

test('machine() wires the UART to out and rx, and the syscon to stopped', () => {
  const { m, out } = boot(ECHO);
  m.run(1e5);
  assert.deepStrictEqual(out, [0x3e]);
  m.rx.push(0x61, 0x0a);
  m.run(1e5);
  assert.deepStrictEqual(out, [0x3e, 0x62, 0x0b]);
  assert.strictEqual(m.stopped, 0);
  m.rx.push(0x71);
  m.run(1e5);
  assert.strictEqual(m.stopped, 0x5555);
});

test('machine() ticks the CLINT 1024 per 1024 steps in total, however run() calls are split, and on the f path too', () => {
  const m = boot([[0x0000006f, 'jal zero,0x80000000']]).m;
  const row = (n) => { m.run(n); return mtime(m); };
  assert.strictEqual(row(1023), 0);
  assert.strictEqual(row(1), 1024);
  assert.strictEqual(row(5000), 5120);

  const fresh = boot([[0x0000006f, 'jal zero,0x80000000']]).m;
  fresh.run(6024);
  assert.strictEqual(mtime(fresh), 5120);

  const g = boot([[0x0000006f, 'jal zero,0x80000000']]).m;
  let calls = 0;
  g.run(2000, () => ++calls === 1500);
  assert.strictEqual(g.steps, 1499);
  assert.strictEqual(mtime(g), 1024);
  g.run(1000);
  assert.strictEqual(g.steps, 2499);
  assert.strictEqual(mtime(g), 2048);
});

test('machine() stops precisely at the poweroff or restart store: stopped holds the value and no later instruction runs', () => {
  for (const [name, prog, value] of [['HELLO', HELLO, 0x5555], ['REBOOT', REBOOT, 0x7777]]) {
    const { m, out } = boot(prog);
    m.run(100);
    assert.strictEqual(m.stopped, value, name + ': stopped');
    assert.strictEqual(text(out), 'hi\n', name + ': out');
  }
});

test('machine() counts steps exactly, including a run(n, f) that f stops early', () => {
  const { m } = boot(REGS);
  let calls = 0;
  m.run(10, () => ++calls === 4);
  assert.strictEqual(m.steps, 3);
  assert.deepStrictEqual([10, 11, 12, 13].map((r) => m.cpu.regs[r]), [5, 6, 7, 0]);
  m.run(5);
  assert.strictEqual(m.steps, 8);
});

test('machine() lets a host error from a device or handler propagate out of run() unchanged', () => {
  const E = new Error('host');
  const { m } = boot([[0x0000000b, '.word 0xb']]);
  m.cpu.register(0x0b, () => { throw E; });
  assert.throws(() => m.run(10), (e) => e === E);
});

// --- CLI helpers --------------------------------------------------------------------

let dir;
const files = {};
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'node-runner-'));
  files.dtb = join(dir, 'dtb.bin');
  writeFileSync(files.dtb, DTB16);
  for (const [name, prog] of Object.entries({ HELLO, REBOOT, REGS, TRAP, TIMER, FAULT, ECHO })) {
    files[name] = join(dir, name + '.bin');
    writeFileSync(files[name], words(prog));
  }
});
after(() => rmSync(dir, { recursive: true, force: true }));

function cli(args, input = '', guardMs = 30000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUNNER, ...args], { cwd: REPO, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    const guard = setTimeout(() => { child.kill(); reject(new Error('node-runner did not exit within the guard: ' + args.join(' '))); }, guardMs);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(guard);
      resolve({ code, stdout: Buffer.concat(out).toString('latin1'), stderr: Buffer.concat(err).toString('latin1') });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
const run = (name, flags = [], input = '') => cli([...flags, files[name], files.dtb], input);
const lines = (s) => s.split('\n').filter((l) => l !== '');
const summary = (r) => lines(r.stderr).at(-1);
const traceLines = (r) => lines(r.stderr).filter((l) => /^[0-9a-f]{8} ([0-9a-f]{8}|\?{8})( |$)/.test(l));
const trapLines = (r) => lines(r.stderr).filter((l) => l.startsWith('trap '));
const dumpValue = (r, name) => {
  const all = [...r.stderr.matchAll(new RegExp(`(?:^|\\s)${name} ([0-9a-f]{8})(?=\\s|$)`, 'g'))];
  return all.length ? all.at(-1)[1] : undefined;
};
const summaryMatches = (r, reason, steps) =>
  new RegExp(`^node-runner: ${reason}, ${steps === undefined ? '\\d+' : steps} steps, \\S+ s$`).test(summary(r));

// --- CLI: exit codes, stdin, stdout ---------------------------------------------------

test('CLI: a guest poweroff writes all of its output, exits 0 and names poweroff in the summary', async () => {
  const r = await run('HELLO');
  assert.strictEqual(r.stdout, 'hi\n');
  assert.strictEqual(r.code, 0);
  assert.ok(summaryMatches(r, 'poweroff'), summary(r));
});

test('CLI: a guest restart (0x7777) exits 3 with the output flushed and restart in the summary', async () => {
  const r = await run('REBOOT');
  assert.strictEqual(r.stdout, 'hi\n');
  assert.strictEqual(r.code, 3);
  assert.ok(summaryMatches(r, 'restart'), summary(r));
});

test('CLI: piped stdin bytes reach the guest unchanged, and EOF on a pipe does not end a free run', async () => {
  const a = await run('ECHO', [], 'a\nbq');
  assert.strictEqual(a.stdout, '>b\x0bc');
  assert.strictEqual(a.code, 0);

  const b = await run('ECHO', ['--max-insns=16777216'], 'ab');
  assert.strictEqual(b.code, 2);
  assert.strictEqual(b.stdout, '>bc');
});

// --- CLI: --max-insns, --trace, --until-trap, --step ----------------------------------

test('CLI: --max-insns=N stops after exactly N steps with exit 2 and a register dump', async () => {
  const a = await run('REGS', ['--max-insns=3']);
  assert.strictEqual(a.code, 2);
  assert.ok(summaryMatches(a, 'max-insns', 3), summary(a));
  assert.deepStrictEqual(
    ['pc', 'a0', 'a2', 'a3', 'priv'].map((n) => dumpValue(a, n)),
    ['8000000c', '00000005', '00000007', '00000000', '00000003'],
  );

  const b = await run('REGS', ['--max-insns=0']);
  assert.strictEqual(b.code, 2);
  assert.ok(summaryMatches(b, 'max-insns', 0), summary(b));
  assert.deepStrictEqual(['pc', 'a0'].map((n) => dumpValue(b, n)), ['80000000', '00000000']);
});

test('CLI: --trace prints one line before each step, from step N with --trace=N', async () => {
  const a = await run('HELLO', ['--trace']);
  assert.deepStrictEqual(traceLines(a), Array.from({ length: 11 }, (_, i) => traceLine(HELLO, i)));
  assert.strictEqual(traceLines(a)[0], '80000000 100002b7 lui t0,0x10000');
  assert.strictEqual(traceLines(a)[9], '80000024 555e0e13 addi t3,t3,1365');
  assert.strictEqual(traceLines(a)[10], '80000028 01c3a023 sw t3,0(t2)');
  assert.strictEqual(a.stdout, 'hi\n');

  const b = await run('REGS', ['--trace=2', '--max-insns=4']);
  assert.deepStrictEqual(traceLines(b), [traceLine(REGS, 2), traceLine(REGS, 3)]);
  assert.strictEqual(b.code, 2);
});

test('CLI: --trace prints ???????? when the fetch faults, and a trap line after every trap entry', async () => {
  const f = await run('FAULT', ['--trace', '--max-insns=3']);
  assert.deepStrictEqual(lines(f.stderr).filter((l) => traceLines(f).includes(l) || l.startsWith('trap ')), [
    '80000000 00000067 jalr zero,0(zero)',
    '00000000 ????????',
    'trap 00000001 00000000 00000000',
    '00000000 ????????',
    'trap 00000001 00000000 00000000',
  ]);
  assert.strictEqual(f.code, 2);

  const t = await run('TRAP', ['--trace', '--max-insns=6']);
  const seq = lines(t.stderr).filter((l) => traceLines(t).includes(l) || l.startsWith('trap '));
  const at = (want, from) => { const i = seq.indexOf(want, from); assert.ok(i >= from, `missing "${want}" after index ${from}: ${seq.join(' | ')}`); return i; };
  const i = at('8000000c 00000000 .word 0x0', 0);
  const j = at('trap 00000002 8000000c 00000000', i + 1);
  at('80000020 10000337 lui t1,0x10000', j + 1);
});

test('CLI: --until-trap stops at the trap entry pc before the handler runs, honours the cause list, and compares causes as int32', async () => {
  const rows = [
    ['TRAP', ['--until-trap'], 'trap 00000002 8000000c 00000000', '', '80000020'],
    ['TRAP', ['--until-trap=11'], 'trap 0000000b 8000002c 00000000', 'H', '80000020'],
    ['TRAP', ['--until-trap=2,11'], 'trap 00000002 8000000c 00000000', '', '80000020'],
    ['TIMER', ['--until-trap=-2147483641'], 'trap 80000007 80000020 00000000', undefined, undefined],
  ];
  for (const [name, flags, trap, stdout, pc] of rows) {
    const r = await run(name, flags);
    const tag = `${name} ${flags.join(' ')}: `;
    assert.strictEqual(r.code, 4, tag + 'exit code');
    assert.deepStrictEqual(trapLines(r), [trap], tag + 'trap lines');
    if (pc !== undefined) assert.strictEqual(dumpValue(r, 'pc'), pc, tag + 'dump pc');
    if (stdout !== undefined) assert.strictEqual(r.stdout, stdout, tag + 'stdout');
    assert.ok(summaryMatches(r, 'trap'), tag + summary(r));
  }
  const timer = await run('TIMER', ['--until-trap=-2147483641']);
  assert.ok(summaryMatches(timer, 'trap', 2049), summary(timer));

  const unmatched = await run('TIMER', ['--until-trap=7', '--max-insns=5000']);
  assert.strictEqual(unmatched.code, 2);
});

test('CLI: --step prints the next instruction before each command; empty runs 1, N runs N, r dumps, EOF exits 0', async () => {
  const a = await run('REGS', ['--step'], '\n\n2\nr\n');
  const want = [0, 1, 2, 4, 4].map((i) => traceLine(REGS, i));
  assert.deepStrictEqual(traceLines(a), want);
  assert.strictEqual(a.code, 0);
  assert.ok(summaryMatches(a, 'end of input', 4), summary(a));
  assert.strictEqual(dumpValue(a, 'a3'), '00000008');

  const b = await run('REGS', ['--max-insns=2', '--step'], '\n');
  assert.deepStrictEqual(traceLines(b), [traceLine(REGS, 2), traceLine(REGS, 3)]);
  assert.strictEqual(b.code, 0);

  const c = await run('TRAP', ['--until-trap', '--step'], '');
  assert.deepStrictEqual(traceLines(c), [traceLine(TRAP, 8)]);
  assert.strictEqual(c.code, 0);
});

// --- CLI: usage and a missing file ----------------------------------------------------

test('CLI: a bad flag, a bad flag value or three paths exit 1 with usage:, and a missing image names its path and make node-boot', async () => {
  const { REGS: img, dtb } = files;
  for (const args of [['--bogus', img, dtb], ['--max-insns=x', img, dtb], ['--max-insns=-1', img, dtb], ['--until-trap=a', img, dtb], [img, dtb, img]]) {
    const r = await cli(args);
    assert.strictEqual(r.code, 1, args.join(' '));
    assert.ok(r.stderr.includes('usage:'), `${args.join(' ')}: ${r.stderr}`);
  }
  const missing = join(dir, 'no-such-image.bin');
  const r = await cli([missing, dtb]);
  assert.strictEqual(r.code, 1);
  assert.ok(r.stderr.includes(missing), r.stderr);
  assert.ok(r.stderr.includes('make node-boot'), r.stderr);
});

// --- CLI: raw TTY ---------------------------------------------------------------------

const hasScript = process.platform !== 'win32' && spawnSync('sh', ['-c', 'command -v script']).status === 0;

test('CLI: on a TTY stdin is raw (no local echo, bytes one at a time) and 0x03 ends the run with exit 130', { skip: !hasScript && 'needs a Unix host with `script`', timeout: 60000 }, async () => {
  const q = (s) => `'${s.replaceAll("'", "'\\''")}'`;
  const child = spawn('script', ['-qfec', `${q(process.execPath)} ${q(RUNNER)} ${q(files.ECHO)} ${q(files.dtb)}`, '/dev/null'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d.toString('latin1'); });
  const exited = new Promise((resolve) => child.on('close', resolve));
  const waitFor = async (pred, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (pred()) return true;
    return pred();
  };
  try {
    assert.ok(await waitFor(() => out.includes('>'), 10000), 'no > from the guest: ' + JSON.stringify(out));
    const mark = out.length;
    child.stdin.write('a');
    assert.ok(await waitFor(() => out.slice(mark).includes('b'), 10000), 'no b without a newline: ' + JSON.stringify(out));
    assert.ok(!out.slice(mark).includes('a'), 'the TTY echoed a: ' + JSON.stringify(out.slice(mark)));
    child.stdin.write('\x03');
    const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('timeout'), 10000))]);
    assert.strictEqual(code, 130);
  } finally {
    child.kill();
  }
});
