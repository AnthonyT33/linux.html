// The hand-written device tree dts/machine.dts (issue #47), checked through the blob
// `make dtb` compiles from it (build/dts/machine.dtb) and the machine() that loads it.
//
// Values are read from the compiled blob by a small reader below, never from the DTS text.
// Each node is then checked against what the emulator really does at the address the tree
// states: a tree that names a device where there is none boots a kernel that cannot find it.
// A missing build input fails in the container (every container run of make sets
// LHTML_IN_CONTAINER=1, so a missing build can never pass silently) and is skipped on a host,
// the same rule as node-boot.test.mjs. The boot with our 6.18 kernel is opt-in: KERNEL_BOOT=1.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { machine } from '../emulator/machine.js';
import { RAM_BASE, DEFAULT_RAM_SIZE, MemoryAccessError } from '../emulator/memory.js';

const file = (p) => fileURLToPath(new URL(p, import.meta.url));
const DTS = file('../dts/machine.dts');
const DTB = file('../build/dts/machine.dtb');
const REF_IMAGE = file('../build/ref/Image');
const KERNEL_IMAGE = file('../build/kernel/Image');
const IN_CONTAINER = process.env.LHTML_IN_CONTAINER === '1';

// Runs normally, fails in the container, or is skipped on a host (the riscv-tests.test.mjs rule).
function needs(files, hint, name, opts, fn) {
  const missing = files.filter((f) => !existsSync(f));
  if (missing.length === 0) return test(name, opts, fn);
  const why = `${missing.join(' and ')} missing: run \`${hint}\``;
  if (IN_CONTAINER) return test(name, () => assert.fail(why));
  test(name, { ...opts, skip: why }, fn);
}

const DTC_MISSING = spawnSync('dtc', ['--version']).error ? 'dtc missing: run the tests in the toolchain container (`make test`)' : '';
function needsDtc(name, fn) {
  if (!DTC_MISSING) return test(name, fn);
  if (IN_CONTAINER) return test(name, () => assert.fail(DTC_MISSING));
  test(name, { skip: DTC_MISSING }, fn);
}

// --- a minimal flattened-device-tree reader --------------------------------

function parseFdt(buf) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.length);
  const cstr = (o) => { let e = o; while (buf[e] !== 0) e++; return Buffer.from(buf.subarray(o, e)).toString('latin1'); };
  const offStruct = v.getUint32(8), offStrings = v.getUint32(12);
  const stack = [];
  let root = null, p = offStruct;
  for (;;) {
    const tok = v.getUint32(p); p += 4;
    if (tok === 1) {
      const name = cstr(p);
      p += (name.length + 1 + 3) & ~3;
      const node = { name, props: new Map(), kids: [] };
      if (stack.length) stack[stack.length - 1].kids.push(node); else root = node;
      stack.push(node);
    } else if (tok === 2) stack.pop();
    else if (tok === 3) {
      const len = v.getUint32(p), nameoff = v.getUint32(p + 4);
      p += 8;
      stack[stack.length - 1].props.set(cstr(offStrings + nameoff), buf.subarray(p, p + len));
      p += (len + 3) & ~3;
    } else if (tok === 9) return root;
    else if (tok !== 4) throw new Error(`bad FDT token ${tok} at ${p - 4}`);
  }
}

const tree = () => parseFdt(readFileSync(DTB));

function at(root, path) {
  let n = root;
  for (const seg of path.split('/').filter(Boolean)) {
    n = n.kids.find((k) => k.name === seg);
    if (!n) assert.fail(`no node ${path} in build/dts/machine.dtb`);
  }
  return n;
}
function prop(n, name) {
  const d = n.props.get(name);
  if (!d) assert.fail(`node ${n.name || '/'} has no property ${name}`);
  return d;
}
function cells(n, name) {
  const d = prop(n, name);
  assert.strictEqual(d.length % 4, 0, `${name} is not whole cells`);
  const v = new DataView(d.buffer, d.byteOffset, d.length);
  return Array.from({ length: d.length / 4 }, (_, i) => v.getUint32(i * 4));
}
function str(n, name) {
  const d = prop(n, name);
  assert.strictEqual(d[d.length - 1], 0, `${name} is not NUL-terminated`);
  return Buffer.from(d.subarray(0, d.length - 1)).toString('latin1');
}

// --- the machine and the bus ------------------------------------------------

const fresh = (out = () => {}) => machine(new Uint8Array(4), new Uint8Array(readFileSync(DTB)), out);

// Last byte of the window answers, the byte after it is nobody's.
function assertWindow(bus, base, size, what) {
  assert.doesNotThrow(() => bus.load8(base + size - 1), `${what}: last byte of the window ${(base + size - 1).toString(16)} must answer`);
  assert.throws(() => bus.load8(base + size), MemoryAccessError, `${what}: the byte after the window ${(base + size).toString(16)} must fault`);
}

// --- AC2: no dtc warnings ---------------------------------------------------

function compile(dtsPath) {
  const dir = mkdtempSync(join(tmpdir(), 'dts-test-'));
  try {
    const r = spawnSync('dtc', ['-I', 'dts', '-O', 'dtb', '-o', join(dir, 'out.dtb'), dtsPath], { encoding: 'utf8' });
    return { status: r.status, stderr: r.stderr };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

needsDtc('dtc compiles dts/machine.dts with its default checks: exit 0 and an empty stderr', () => {
  assert.ok(existsSync(DTS), 'dts/machine.dts does not exist');
  const r = compile(DTS);
  assert.strictEqual(r.stderr, '');
  assert.strictEqual(r.status, 0);
});

needsDtc('the warning check bites: a node with reg and no unit address makes dtc print a warning', () => {
  assert.ok(existsSync(DTS), 'dts/machine.dts does not exist');
  const src = readFileSync(DTS, 'utf8');
  const end = src.lastIndexOf('};');
  assert.ok(end > 0, 'dts/machine.dts has no closing };');
  const dir = mkdtempSync(join(tmpdir(), 'dts-test-'));
  try {
    const bad = join(dir, 'bad.dts');
    writeFileSync(bad, `${src.slice(0, end)}\tnoaddr { reg = <0x1000 0x10>; };\n${src.slice(end)}`);
    assert.match(compile(bad).stderr, /Warning/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- AC3: size and placement ------------------------------------------------

needs([DTB], 'make dtb', 'the blob is under 2 KiB, a multiple of 64 bytes, with magic d00dfeed and a totalsize equal to its length', {}, (t) => {
  const b = readFileSync(DTB);
  assert.ok(b.length < 2048, `${b.length} bytes is not under the 2,048-byte budget`);
  assert.strictEqual(b.length % 64, 0, `${b.length} is not a multiple of 64`);
  assert.strictEqual(b.readUInt32BE(0).toString(16), 'd00dfeed');
  assert.strictEqual(b.readUInt32BE(4), b.length);
  t.diagnostic(`dtb length: ${b.length} bytes (soft target about 1.1 KiB)`);
});

needs([DTB], 'make dtb', 'machine() puts the blob at a 64-byte-aligned a1, byte for byte, inside the declared memory', {}, () => {
  const b = new Uint8Array(readFileSync(DTB));
  const m = machine(new Uint8Array(4), b, () => {});
  const a1 = m.cpu.regs[11] >>> 0;
  assert.strictEqual(a1 % 64, 0, `a1 = 0x${a1.toString(16)} is not 64-byte aligned`);
  const off = a1 - RAM_BASE;
  const bad = b.findIndex((x, i) => m.cpu.bus.ram[off + i] !== x);
  assert.strictEqual(bad, -1, `RAM at a1 differs from the file at byte ${bad}`);
  const [base, size] = cells(at(tree(), '/memory@80000000'), 'reg');
  assert.ok(a1 >= base && a1 + b.length <= base + size, `blob 0x${a1.toString(16)}+${b.length} is outside the memory 0x${base.toString(16)}+0x${size.toString(16)}`);
});

// --- AC4 to AC8: every node matches the emulator ------------------------------

needs([DTB], 'make dtb', 'memory: device_type memory at the bus RAM base and size, and RAM ends exactly there', {}, () => {
  const n = at(tree(), '/memory@80000000');
  assert.strictEqual(str(n, 'device_type'), 'memory');
  const reg = cells(n, 'reg');
  assert.deepStrictEqual(reg, [RAM_BASE, DEFAULT_RAM_SIZE]);
  assertWindow(fresh().cpu.bus, reg[0], reg[1], 'memory');
});

needs([DTB], 'make dtb', 'uart: ns16550a with a non-zero clock, at the bus address where a store reaches out(), window edges exact', {}, () => {
  const n = at(tree(), '/uart@10000000');
  assert.deepStrictEqual(str(n, 'compatible'), 'ns16550a');
  assert.ok(cells(n, 'clock-frequency')[0] !== 0, 'clock-frequency is 0');
  const [base, size] = cells(n, 'reg');
  const out = [];
  const bus = fresh((b) => out.push(b)).cpu.bus;
  bus.store8(base, 0x41);
  assert.deepStrictEqual(out, [0x41]);
  assertWindow(bus, base, size, 'uart');
});

needs([DTB], 'make dtb', 'clint: riscv,clint0 where mtime reads the ticks, interrupts-extended is the cpu intc phandle with 3 and 7', {}, () => {
  const root = tree();
  const n = at(root, '/clint@11000000');
  assert.strictEqual(str(n, 'compatible'), 'riscv,clint0');
  const [base, size] = cells(n, 'reg');
  const m = fresh();
  m.timer.tick(7);
  assert.strictEqual(m.cpu.bus.load32(base + 0xbff8), 7);
  assertWindow(m.cpu.bus, base, size, 'clint');

  const intc = at(root, '/cpus/cpu@0/interrupt-controller');
  const [P] = cells(intc, 'phandle');
  assert.deepStrictEqual(cells(n, 'interrupts-extended'), [P, 3, P, 7]);
  assert.strictEqual(prop(intc, 'interrupt-controller').length, 0);
  assert.deepStrictEqual(cells(intc, '#interrupt-cells'), [1]);
  assert.strictEqual(str(intc, 'compatible'), 'riscv,cpu-intc');
});

needs([DTB], 'make dtb', 'syscon and poweroff: regmap is the syscon phandle, and a store of the value at the offset stops the machine with 0x5555', {}, () => {
  const root = tree();
  const sys = at(root, '/syscon@11100000');
  const off = at(root, '/poweroff');
  assert.strictEqual(str(sys, 'compatible'), 'syscon');
  assert.strictEqual(str(off, 'compatible'), 'syscon-poweroff');
  const [base, size] = cells(sys, 'reg');
  assert.deepStrictEqual(cells(off, 'regmap'), cells(sys, 'phandle'));
  // syscon.js: "+0 one register"; the device stops at any offset, so only this literal pins it.
  assert.deepStrictEqual(cells(off, 'offset'), [0]);
  assert.deepStrictEqual(cells(off, 'value'), [0x5555]);

  const m = fresh();
  assert.strictEqual(m.stopped, 0);
  const [offset] = cells(off, 'offset'), [value] = cells(off, 'value');
  assert.throws(() => m.cpu.bus.store32(base + offset, value));
  assert.strictEqual(m.stopped, 0x5555);
  assertWindow(fresh().cpu.bus, base, size, 'syscon');
});

needs([DTB], 'make dtb', 'cpus: timebase 1 MHz and hart 0 as rv32ima; the boot hart id is a0', {}, () => {
  const root = tree();
  // machine.js ticks the CLINT 1024 per 1024 steps (1 MIPS) and web/loop.js sleeps d / 1000 ms for d ticks.
  assert.deepStrictEqual(cells(at(root, '/cpus'), 'timebase-frequency'), [1000000]);
  const cpu = at(root, '/cpus/cpu@0');
  assert.deepStrictEqual(cells(cpu, 'reg'), [fresh().cpu.regs[10]]);
  assert.strictEqual(str(cpu, 'compatible'), 'riscv');
  // The emulator implements RV32IMA and the reference kernel parses only this property.
  assert.strictEqual(str(cpu, 'riscv,isa'), 'rv32ima');
});

needs([DTB], 'make dtb', 'chosen: bootargs is exactly earlycon and stdout-path names the ns16550a uart node', {}, () => {
  const root = tree();
  const chosen = at(root, '/chosen');
  // The 8250 OF earlycon takes the port from stdout-path; console=ttyS0 is not needed (spec 0043 OQ2).
  assert.strictEqual(str(chosen, 'bootargs'), 'earlycon');
  const path = str(chosen, 'stdout-path');
  const target = at(root, path.split(':')[0]);
  assert.strictEqual(str(target, 'compatible'), 'ns16550a');
  assert.strictEqual(target, at(root, '/uart@10000000'));
});

// --- AC9 and AC10: real kernels discover the tree ---------------------------

const CHUNK = 65536;

function boot(image) {
  const out = [];
  const m = machine(new Uint8Array(readFileSync(image)), new Uint8Array(readFileSync(DTB)), (b) => out.push(b));
  const all = () => Buffer.from(out).toString('latin1');
  const tail = () => all().slice(-2048);
  const type = (s) => m.rx.push(...Buffer.from(s, 'latin1'));
  // Runs in chunks until done(output since `from`) holds, up to `limit` steps.
  const runUntil = (from, done, what, limit) => {
    while (!done(all().slice(from))) {
      if (m.steps >= limit) assert.fail(`no ${what} after ${m.steps} steps; last 2 KB of output:\n${tail()}`);
      if (m.stopped) assert.fail(`guest stopped (0x${m.stopped.toString(16)}) before ${what}; last 2 KB of output:\n${tail()}`);
      m.run(CHUNK);
    }
  };
  return { m, out, all, tail, type, runUntil };
}

function expectMarkers(b, markers) {
  const text = b.all();
  for (const [what, pattern] of markers) {
    const hit = typeof pattern === 'string' ? text.includes(pattern) : pattern.test(text);
    assert.ok(hit, `boot log has no ${what}; last 2 KB of output:\n${b.tail()}`);
  }
}

needs([REF_IMAGE, DTB], 'make dtb` or `make ref-image', 'the reference kernel boots with our tree, discovers each device, and poweroff -f stops the machine with 0x5555', { timeout: 600000 }, (t) => {
  const b = boot(REF_IMAGE);
  const started = Date.now();
  b.runUntil(0, (o) => o.endsWith('login: '), 'login prompt', 2e9);
  expectMarkers(b, [
    ['earlycon on the ns16550a node', 'earlycon: ns16550a0 at MMIO 0x10000000'],
    ['command line that ends at earlycon', /Kernel command line: earlycon\r?$/m],
    ['64 MiB of RAM found', '/65536K available'],
    ['CLINT timer at 1 MHz', 'timer running at 1000000 Hz'],
    ['ttyS0 probed as a 16550A at the UART base and baud', 'ttyS0 at MMIO 0x10000000 (irq = 0, base_baud = 1048576) is a 16550A'],
    ['the console on ttyS0', 'console [ttyS0] enabled'],
  ]);
  const loginSteps = b.m.steps;

  let mark = b.out.length;
  b.type('root\n');
  b.runUntil(mark, (o) => o.endsWith('# '), 'shell prompt', 2e9);
  mark = b.out.length;
  b.type('poweroff -f\n');
  b.runUntil(mark, () => b.m.stopped !== 0, 'power-off', 2e9);
  assert.ok(b.all().includes('reboot: Power down'), `no "reboot: Power down"; last 2 KB of output:\n${b.tail()}`);
  assert.strictEqual(b.m.stopped, 0x5555);
  t.diagnostic(`steps to login: ${loginSteps}; wall ${((Date.now() - started) / 1000).toFixed(1)} s`);
});

test('our 6.18 kernel discovers the same tree: earlycon, 64 MiB, the 1 MHz timer and the ttyS0 console',
  { skip: process.env.KERNEL_BOOT === '1' ? false : 'opt-in: KERNEL_BOOT=1 (the build needs `make kernel`)', timeout: 600000 },
  (t) => {
    for (const [f, hint] of [[KERNEL_IMAGE, 'make kernel'], [DTB, 'make dtb']]) assert.ok(existsSync(f), `${f} missing: run \`${hint}\``);
    const b = boot(KERNEL_IMAGE);
    const markers = [
      ['earlycon on the ns16550a node', 'earlycon: ns16550a0 at MMIO 0x10000000'],
      ['64 MiB of RAM found', '/65536K available'],
      ['CLINT timer at 1 MHz', 'timer running at 1000000 Hz'],
      ['the console on ttyS0', 'console [ttyS0] enabled'],
    ];
    const started = Date.now();
    b.runUntil(0, (o) => markers.every(([, p]) => o.includes(p)), 'all four discovery lines', 4e8);
    expectMarkers(b, markers);
    t.diagnostic(`steps: ${b.m.steps}; wall ${((Date.now() - started) / 1000).toFixed(1)} s`);
  });
