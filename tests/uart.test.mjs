// Tests for the 8250-style serial port in emulator/uart.js (issue #28).
//
// The host maps uart(out, rx) at 0x10000000 as byte registers. A store to offset 0 (THR)
// calls out(byte); a load from offset 0 (RBR) shifts one byte off the host's rx array;
// offset 3 is LCR (bit 7 is DLAB, which turns offset 0 into the divisor latch, so a store
// there is dropped); offset 5 is LSR, 0x60 with bit 0 set while rx is non-empty. Every
// other offset reads 0 and ignores stores. Every case goes through bus.go, as the guest does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu } from '../emulator/cpu.js';
import { Bus, RAM_BASE } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';
import { uart } from '../emulator/uart.js';

const U = 0x10000000;
const PC = RAM_BASE + 0x400;
const MIP = 0x344;
const THR = 0, IER = 1, FCR = 2, LCR = 3, MCR = 4, LSR = 5, MSR = 6, SCR = 7;

function rig() {
  const bus = new Bus(4096);
  const got = [];
  const rx = [];
  bus.addDevice(U, 0x100, uart(b => got.push(b), rx));
  return {
    bus, got, rx,
    rd: o => bus.go(U + o, 1),
    wr: (o, v) => bus.go(U + o, 1, v),
  };
}

const put = (bus, at, word) => bus.ram.set([word & 0xff, word >>> 8 & 0xff, word >>> 16 & 0xff, word >>> 24 & 0xff], at);

test('a store to THR calls out with the byte, zero included, and returns undefined', () => {
  const { bus, got } = rig();
  assert.equal(bus.go(U, 1, 0x48), undefined, 'store 0x48 returns undefined');
  assert.deepEqual(got, [0x48]);
  assert.equal(bus.go(U, 1, 0x69), undefined, 'store 0x69 returns undefined');
  assert.deepEqual(got, [0x48, 0x69]);
  assert.equal(bus.go(U, 1, 0), undefined, 'store 0 returns undefined');
  assert.deepEqual(got, [0x48, 0x69, 0], 'byte 0 is output too');
  assert.equal(bus.go(U + LCR, 1, 0x03), undefined, 'LCR store returns undefined');
});

test('stores to every offset except THR never reach out', () => {
  const { wr, got } = rig();
  for (const o of [IER, FCR, MCR, LSR, MSR, SCR]) wr(o, 0x41);
  wr(LCR, 0x03);
  assert.deepEqual(got, [], 'no byte output');
  wr(THR, 0x5A);
  assert.deepEqual(got, [0x5A], 'THR still outputs after those stores');
});

test('the divisor latch is accepted and ignored, with LCR and out held per device', () => {
  const { wr, got } = rig();
  wr(LCR, 0x83);
  wr(THR, 0x6D);
  wr(IER, 0);
  assert.deepEqual(got, [], 'DLAB set by 0x83: divisor 0x6D is not output');

  const b = rig();
  b.wr(THR, 0x41);
  assert.deepEqual(b.got, [0x41], 'a second device starts with DLAB clear');
  assert.deepEqual(got, [], 'and its byte does not reach the first');

  wr(LCR, 0x03);
  wr(THR, 0x41);
  assert.deepEqual(got, [0x41], 'LCR 0x03 clears DLAB: the byte reaches the first device');
  assert.deepEqual(b.got, [0x41], 'and not the second');

  wr(LCR, 0xBF);
  wr(THR, 0x60);
  assert.deepEqual(got, [0x41], 'LCR 0xBF (16850 config mode) also drops THR stores');

  wr(LCR, 0x00);
  wr(THR, 0x42);
  assert.deepEqual(got, [0x41, 0x42], 'LCR 0x00 clears DLAB');
});

test('RBR shifts bytes off rx in order and LSR is 0x60 with bit 0 set while rx is non-empty', () => {
  const { rd, rx } = rig();
  assert.equal(rd(LSR), 0x60, 'empty: THRE and TEMT only');
  rx.push(0x41, 0x0A);
  assert.equal(rd(LSR), 0x61, 'two queued: data ready, bit 0 only');
  assert.equal(rd(THR), 0x41, 'first byte');
  assert.equal(rd(LSR), 0x61, 'one left');
  assert.equal(rd(THR), 0x0A, 'second byte');
  assert.equal(rd(LSR), 0x60, 'drained');
  assert.equal(rd(THR), 0, 'empty RBR reads 0');
  rx.push(0);
  assert.equal(rd(LSR), 0x61, 'a queued byte 0 is data ready');
  assert.equal(rd(THR), 0, 'and reads as 0');
  assert.equal(rd(LSR), 0x60, 'drained again');
});

test('IER, IIR, LCR, MCR, MSR and SCR read 0 whatever was stored, and reading them does not touch rx', () => {
  const { rd, wr, rx, got } = rig();
  wr(FCR, 0xC7);
  wr(IER, 0x0F);
  wr(LCR, 0x03);
  wr(MCR, 0x0B);
  wr(MSR, 0xFF);
  wr(SCR, 0xA5);
  rx.push(0x41);
  for (const [name, o] of [['IER', IER], ['IIR', FCR], ['LCR', LCR], ['MCR', MCR], ['MSR', MSR], ['SCR', SCR]])
    assert.equal(rd(o), 0, name + ' reads 0');
  assert.equal(rd(LSR), 0x61, 'LSR unchanged');
  assert.equal(rd(THR), 0x41, 'RBR still holds the byte');
  assert.deepEqual(got, [], 'nothing was output');
});

test('a guest sb to THR outputs the byte and lbu from LSR and RBR see the queue, with no trap and no interrupt', () => {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  rv32i(cpu);
  const got = [];
  const rx = [];
  bus.addDevice(U, 0x100, uart(b => got.push(b), rx));
  rx.push(0x6B);
  cpu.pc = PC;
  cpu.regs[5] = U;
  cpu.regs[8] = 0x48;
  [0x00828023, 0x0052C303, 0x0002C383, 0x0052C483].forEach((w, i) => put(bus, 0x400 + 4 * i, w));
  for (let i = 0; i < 4; i++) cpu.step();
  assert.deepEqual(got, [0x48], 'sb reached out');
  assert.equal(cpu.regs[6], 0x61, 'x6 is LSR with data ready');
  assert.equal(cpu.regs[7], 0x6B, 'x7 is the queued byte');
  assert.equal(cpu.regs[9], 0x60, 'x9 is LSR after the drain');
  assert.equal(cpu.pc, PC + 16, 'no trap');
  assert.equal(cpu.c[MIP], 0, 'the device raises no interrupt');
});
