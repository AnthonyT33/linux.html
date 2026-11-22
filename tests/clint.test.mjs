// Tests for the CLINT, the machine timer and software interrupt device in
// emulator/clint.js (issue #27).
//
// The CLINT ("core-local interruptor") is a small memory-mapped device with three
// registers, mapped by the host at 0x11000000 as the reference device tree says:
//
//   msip      +0x0000  bit 0 is the software interrupt, set and cleared by the guest
//   mtimecmp  +0x4000 (low word), +0x4004 (high word)  64 bits, written by the guest
//   mtime     +0xBFF8 (low word), +0xBFFC (high word)  64 bits, read-only to the guest
//
// Time moves only when the host calls tick(n), so every case here is deterministic.
// After every tick and every guest store the device writes two bits of mip (CSR 0x344)
// for the CPU: bit 3 (MSIP) is msip bit 0 and bit 7 (MTIP) is mtime >= mtimecmp over
// the full 64 bits, both words unsigned.
//
// Every case builds a real Bus and Cpu, maps clint(cpu) and reads and writes it through
// bus.go, as the guest does. Some run real instructions through cpu.step(). Hex values
// are worked out by hand from the register map above.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu } from '../emulator/cpu.js';
import { Bus, RAM_BASE } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';
import { clint } from '../emulator/clint.js';
import { V, MSTATUS, MIE, MIP, arm, expectTrap } from './trap-check.mjs';

const B = 0x11000000;
const MSIP = 0, CMP_LO = 0x4000, CMP_HI = 0x4004, TIME_LO = 0xBFF8, TIME_HI = 0xBFFC;
const PC = RAM_BASE + 0x400;
const MTIP = 0x80, MSIP_BIT = 0x08;
const SW_X8_0_X5 = 0x0082A023;

function rig({ core = false } = {}) {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  const dev = clint(cpu);
  bus.addDevice(B, 0x10000, dev);
  if (core) rv32i(cpu);
  const rd = (off) => bus.go(B + off, 4);
  const wr = (off, v) => bus.go(B + off, 4, v);
  return {
    bus, cpu, dev, rd, wr,
    cmpHiFirst(h, l) { wr(CMP_HI, h); wr(CMP_LO, l); },
    cmpLoFirst(h, l) { wr(CMP_LO, l); wr(CMP_HI, h); },
    mip: () => cpu.c[MIP] >>> 0,
  };
}

const put = (bus, at, word) => bus.ram.set([word & 0xff, word >>> 8 & 0xff, word >>> 16 & 0xff, word >>> 24 & 0xff], at);

// --- registers --------------------------------------------------------------------

test('mtime reads as two words that follow tick: adds, carries into the high word and floors fractions, per device', () => {
  const { dev, rd } = rig();
  const rows = [ // [ticks, lo, hi], applied in order to one device
    [0, 0, 0],
    [5, 5, 0],
    [2 ** 32 - 6, 0xFFFFFFFF, 0],
    [1, 0, 1],
    [2 ** 40, 0, 0x101],
  ];
  for (const [n, lo, hi] of rows) {
    if (n) dev.tick(n);
    assert.equal(rd(TIME_LO), lo, 'lo after tick ' + n);
    assert.equal(rd(TIME_HI), hi, 'hi after tick ' + n);
  }

  const other = rig();
  assert.equal(other.rd(TIME_LO), 0, 'a second device shares nothing: lo');
  assert.equal(other.rd(TIME_HI), 0, 'a second device shares nothing: hi');

  const frac = rig();
  frac.dev.tick(2.5);
  assert.equal(frac.rd(TIME_LO), 2, 'lo reads the floor of 2.5');
  frac.dev.tick(0.5);
  assert.equal(frac.rd(TIME_LO), 3, 'fractions add up: 2.5 + 0.5');
});

test('a guest reads mtime with lw, and its stores to mtime change nothing', () => {
  const { bus, cpu, dev } = rig({ core: true });
  dev.tick(2 ** 32 + 7);
  cpu.pc = PC;
  cpu.regs[5] = B + TIME_LO;
  cpu.regs[8] = 0x12345678;
  [SW_X8_0_X5, 0x0082A223, 0x0002A303, 0x0042A383].forEach((w, i) => put(bus, 0x400 + 4 * i, w));
  for (let i = 0; i < 4; i++) cpu.step();
  assert.equal(cpu.regs[6], 7, 'x6 is mtime lo');
  assert.equal(cpu.regs[7], 1, 'x7 is mtime hi');
  assert.equal(cpu.pc, PC + 16, 'no trap');
});

// --- MTIP -------------------------------------------------------------------------

test('MTIP rises on the tick that makes mtime reach mtimecmp and stays up after', () => {
  const { dev, cmpHiFirst, mip } = rig();
  cmpHiFirst(0, 100);
  dev.tick(99);
  assert.equal(mip(), 0, 'mtime 99 < 100');
  dev.tick(1);
  assert.equal(mip(), MTIP, 'mtime 100 >= 100');
  dev.tick(1);
  assert.equal(mip(), MTIP, 'mtime 101 >= 100');
});

test('mtimecmp compares as one 64-bit unsigned number, not word by word', () => {
  const { dev, wr, cmpLoFirst, cmpHiFirst, mip } = rig();
  cmpLoFirst(1, 0);
  dev.tick(2 ** 32 - 1);
  assert.equal(mip(), 0, 'mtime 0:FFFFFFFF < 1:00000000');
  dev.tick(1);
  assert.equal(mip(), MTIP, 'mtime 1:00000000 >= 1:00000000');
  wr(CMP_LO, 10);
  assert.equal(mip(), 0, 'cmp 1:0000000A > mtime 1:00000000');
  dev.tick(10);
  assert.equal(mip(), MTIP, 'mtime 1:0000000A >= cmp');
  cmpHiFirst(0xFFFFFFFF, 0xFFFFFFFF);
  assert.equal(mip(), 0, 'cmp FFFFFFFF:FFFFFFFF is unsigned, the largest');
  // A low word of 2**31 or more is the common case for Linux; it must not read as negative.
  const b = rig();
  b.cmpHiFirst(0, 0x80000000);
  b.dev.tick(0x7FFFFFFF);
  assert.equal(b.mip(), 0, 'cmp 0:80000000 is above mtime 0:7FFFFFFF');
  b.dev.tick(1);
  assert.equal(b.mip(), MTIP, 'mtime 0:80000000 >= cmp');
});

test('every store to mtimecmp recomputes MTIP at once, whichever word goes first', () => {
  const { dev, wr, cmpHiFirst, mip } = rig();
  cmpHiFirst(0, 100);
  dev.tick(150);
  assert.equal(mip(), MTIP, 'mtime 150 >= 100');

  wr(CMP_HI, 0);
  assert.equal(mip(), MTIP, 'hi-first: hi store alone, cmp still 100');
  wr(CMP_LO, 200);
  assert.equal(mip(), 0, 'hi-first: lo store makes cmp 200 > 150');

  dev.tick(100);
  assert.equal(mip(), MTIP, 'mtime 250 >= 200');

  wr(CMP_LO, 0);
  assert.equal(mip(), MTIP, 'lo-first: transient cmp 0:0 <= mtime');
  wr(CMP_HI, 1);
  assert.equal(mip(), 0, 'lo-first: hi store makes cmp 1:00000000 > 250');
});

test('mtimecmp words are exact: all-ones then a small value, and the compare is >= at equality', () => {
  const { dev, cmpHiFirst, cmpLoFirst, mip } = rig();
  cmpHiFirst(0xFFFFFFFF, 0xFFFFFFFF);
  dev.tick(15);
  assert.equal(mip(), 0, 'cmp 2**64-1 is never reached');
  cmpLoFirst(0, 16);
  assert.equal(mip(), 0, 'cmp 16 > mtime 15');
  dev.tick(1);
  assert.equal(mip(), MTIP, 'mtime 16 >= 16');
});

// --- MSIP -------------------------------------------------------------------------

test('MSIP follows msip bit 0, survives ticks and does not disturb MTIP', () => {
  const { dev, wr, cmpHiFirst, mip } = rig();
  cmpHiFirst(0xFFFFFFFF, 0xFFFFFFFF);
  wr(MSIP, 1);
  assert.equal(mip(), MSIP_BIT, 'store 1 raises bit 3');
  dev.tick(1);
  assert.equal(mip(), MSIP_BIT, 'a tick keeps it');
  wr(MSIP, 0);
  assert.equal(mip(), 0, 'store 0 clears it');

  cmpHiFirst(0, 0);
  assert.equal(mip(), MTIP, 'mtime 1 >= cmp 0');
  wr(MSIP, 1);
  assert.equal(mip(), MTIP | MSIP_BIT, 'both pending');
  wr(MSIP, 0);
  assert.equal(mip(), MTIP, 'clearing msip keeps MTIP');
});

// --- through the CPU --------------------------------------------------------------

test('a due timer interrupts the next step, and a guest store to mtimecmp in the handler clears it', () => {
  const { bus, cpu, dev, cmpHiFirst, mip } = rig({ core: true });
  cpu.pc = PC;
  arm(cpu);
  cpu.c[MIE] = MTIP;
  cpu.c[MSTATUS] = 0x8;
  put(bus, 0x400, 0x00100313);
  put(bus, V - RAM_BASE, SW_X8_0_X5);
  cpu.regs[5] = B + CMP_LO;
  cpu.regs[8] = 200;
  cmpHiFirst(0, 100);
  dev.tick(100);

  expectTrap(cpu, 0x80000007, 0, { mstatus: 0x1880 });
  assert.equal(mip(), MTIP, 'the trap leaves mip alone');

  cpu.step();
  assert.equal(cpu.pc, V + 4, 'the handler store retired');
  assert.equal(mip(), 0, 'cmp 200 > mtime 100');
});

test('a guest store of 1 to msip raises MSIP and the following step takes the software interrupt', () => {
  const { bus, cpu, cmpHiFirst, mip } = rig({ core: true });
  cpu.pc = PC;
  arm(cpu);
  cpu.c[MIE] = MSIP_BIT;
  cpu.c[MSTATUS] = 0x8;
  cmpHiFirst(0xFFFFFFFF, 0xFFFFFFFF);
  cpu.regs[5] = B;
  cpu.regs[8] = 1;
  put(bus, 0x400, SW_X8_0_X5);

  cpu.step();
  assert.equal(cpu.pc, PC + 4, 'the store retired');
  assert.equal(mip(), MSIP_BIT);

  expectTrap(cpu, 0x80000003, 0, { mepc: PC + 4, mstatus: 0x1880 });
});

// --- r, the ticks left until mtimecmp ---------------------------------------------

test('r is mtimecmp minus mtime over 64 bits after every tick and store, NaN while mtimecmp is unset, and MTIP is exactly r <= 0', () => {
  const { dev, wr, mip } = rig();
  const same = (actual, expected, label) => assert.ok(actual === expected, label + ': ' + actual);
  assert.ok(!(dev.r > 0), 'fresh device r ' + dev.r);

  dev.tick(5);
  assert.ok(Number.isNaN(dev.r), 'a: mtimecmp unset, r ' + dev.r);

  wr(CMP_LO, 1000);
  wr(CMP_HI, 0);
  same(dev.r, 995, 'b: 1000 - 5');

  dev.tick(990);
  same(dev.r, 5, 'c: 1000 - 995');
  assert.equal(mip(), 0, 'c: MTIP clear at r 5');
  dev.tick(5);
  same(dev.r, 0, 'c: r 0');
  assert.equal(mip(), MTIP, 'c: MTIP set at r 0');
  dev.tick(3);
  same(dev.r, -3, 'c: r -3');
  assert.equal(mip(), MTIP, 'c: MTIP set at r -3');

  wr(CMP_HI, 1);
  same(dev.r, 2 ** 32 + 1000 - 1003, 'd: the high word counts');
  assert.equal(mip(), 0, 'd: MTIP clear');
});
