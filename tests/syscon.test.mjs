// Tests for the power-off and restart register in emulator/syscon.js (issue #29).
//
// The host maps syscon(stop) at 0x11100000 where the reference device tree puts it. Linux's
// syscon-poweroff and syscon-reboot drivers each do one 32-bit regmap_update_bits at offset 0:
// a read, then a write of 0x5555 (power off) or 0x7777 (restart). A store of exactly one of
// those two values calls stop(value) synchronously; every other value is ignored. Every load
// reads 0, so the read-modify-write always decides to write. Cases go through bus.go, as the
// guest does, and two run real instructions through cpu.step().

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu } from '../emulator/cpu.js';
import { Bus, RAM_BASE } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';
import { syscon } from '../emulator/syscon.js';

const S = 0x11100000;
const PC = RAM_BASE + 0x400;
const MEPC = 0x341, MCAUSE = 0x342;
const LW_X6_0_X5 = 0x0002A303, SW_X8_0_X5 = 0x0082A023;

function rig(dev) {
  const bus = new Bus(4096);
  const log = [];
  bus.addDevice(S, 0x1000, dev ?? syscon(v => log.push(v)));
  return { bus, log };
}

const put = (bus, at, word) => bus.ram.set([word & 0xff, word >>> 8 & 0xff, word >>> 16 & 0xff, word >>> 24 & 0xff], at);

test('a store of 0x5555 calls stop with it every time, and each device calls its own stop', () => {
  const { bus, log } = rig();
  assert.equal(bus.go(S, 4, 0x5555), undefined, 'store returns undefined');
  assert.deepEqual(log, [0x5555]);
  bus.go(S, 4, 0x5555);
  assert.deepEqual(log, [0x5555, 0x5555], 'no latch: a second store calls stop again');
  const { bus: busB, log: logB } = rig();
  busB.go(S, 4, 0x5555);
  assert.deepEqual(logB, [0x5555], 'device B calls its own stop');
  assert.deepEqual(log, [0x5555, 0x5555], 'device A unchanged');
  bus.go(S, 4, 0x7777);
  assert.deepEqual(log, [0x5555, 0x5555, 0x7777], 'device A still calls its own stop after B is built');
  assert.deepEqual(logB, [0x5555], 'device B unchanged');
});

test('a store of 0x7777 calls stop with 0x7777 and returns undefined', () => {
  const { bus, log } = rig();
  assert.equal(bus.go(S, 4, 0x7777), undefined, 'store returns undefined');
  assert.deepEqual(log, [0x7777]);
});

test('every other value is ignored and returns undefined', () => {
  const { bus, log } = rig();
  for (const v of [0, 1, 0x1111, 0x3333, 0x5554, 0x5556, 0x7776, 0x7778, 0x15555, 0x17777, 0xFFFFFFFF])
    assert.equal(bus.go(S, 4, v), undefined, 'store 0x' + v.toString(16) + ' returns undefined');
  assert.deepEqual(log, [], 'stop was never called');
});

test('a load reads 0 on a fresh device, after a store of 0x1234, and after a store of 0x5555', () => {
  const { bus, log } = rig();
  assert.equal(bus.go(S, 4), 0, 'fresh');
  bus.go(S, 4, 0x1234);
  assert.equal(bus.go(S, 4), 0, 'after 0x1234');
  bus.go(S, 4, 0x5555);
  assert.deepEqual(log, [0x5555]);
  assert.equal(bus.go(S, 4), 0, 'after 0x5555');
});

test('a guest lw then sw of 0x5555 reads 0, calls stop once, and the store retires with no trap', () => {
  const { bus, log } = rig();
  const cpu = new Cpu(bus);
  rv32i(cpu);
  cpu.pc = PC;
  cpu.regs[5] = S;
  cpu.regs[6] = -1;
  cpu.regs[8] = 0x5555;
  [LW_X6_0_X5, SW_X8_0_X5].forEach((w, i) => put(bus, 0x400 + 4 * i, w));
  cpu.step();
  cpu.step();
  assert.equal(cpu.regs[6], 0, 'x6 is the register read');
  assert.deepEqual(log, [0x5555]);
  assert.equal(cpu.pc, PC + 8, 'pc advanced past the store');
  assert.equal(cpu.c[MCAUSE], 0, 'no trap');
});

test('a stop that throws unwinds the step with pc unmoved and no trap entered', () => {
  const E = new Error('off');
  const { bus } = rig(syscon(() => { throw E; }));
  const cpu = new Cpu(bus);
  rv32i(cpu);
  cpu.pc = PC;
  cpu.regs[5] = S;
  cpu.regs[8] = 0x7777;
  put(bus, 0x400, SW_X8_0_X5);
  assert.throws(() => cpu.step(), e => e === E, 'step rethrows exactly the host error');
  assert.equal(cpu.pc, PC, 'pc still at the store');
  assert.equal(cpu.c[MEPC], 0, 'mepc untouched');
  assert.equal(cpu.c[MCAUSE], 0, 'mcause untouched');
});
