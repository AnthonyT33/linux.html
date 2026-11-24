// Tests for the serial port in emulator/uart.js (issue #28, LiteUART registers spec 0059).
//
// The host maps uart(out, rx) at 0x10000000. 8250 personality (the reference kernel): a store
// to offset 0 (THR) calls out(byte); a load from offset 0 (RBR) shifts one byte off the host's
// rx array; offset 3 is LCR (bit 7 is DLAB, which turns offset 0 into the divisor latch, so a
// store there is dropped); offset 5 is LSR, 0x60 with bit 0 set while rx is non-empty; offsets
// 1, 2, 4, 6 and 7 read 0. LiteUART personality (our kernel, word accesses): RXTX at +0 (same as
// RBR/THR), TXFULL at +4 (reads 0), RXEMPTY at +0x08 and EV_PENDING at +0x10, both loads with
// no side effect. Every other offset ignores stores and never pops rx. Every case goes through
// bus.go, as the guest does.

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

test('IER, IIR, LCR, MCR, MSR and SCR read 0 whatever was stored, with rx empty and with rx non-empty, and reading them does not touch rx', () => {
  const { rd, wr, rx, got } = rig();
  wr(FCR, 0xC7);
  wr(IER, 0x0F);
  wr(LCR, 0x03);
  wr(MCR, 0x0B);
  wr(MSR, 0xFF);
  wr(SCR, 0xA5);
  const regs = [['IER', IER], ['IIR', FCR], ['LCR', LCR], ['MCR', MCR], ['MSR', MSR], ['SCR', SCR]];
  for (const [name, o] of regs) assert.equal(rd(o), 0, name + ' reads 0 with rx empty');
  rx.push(0x41);
  for (const [name, o] of regs) assert.equal(rd(o), 0, name + ' reads 0 with rx non-empty');
  assert.equal(rd(LSR), 0x61, 'LSR unchanged');
  assert.equal(rd(THR), 0x41, 'RBR still holds the byte');
  assert.deepEqual(got, [], 'nothing was output');
});

test('a load at any offset from 0x09 to 0xFF other than 0x10 leaves a queued byte for the next load at +0', () => {
  for (let o = 0x09; o < 0x100; o++) {
    if (o === 0x10) continue;
    const { rd, rx } = rig();
    rx.push(0x55);
    assert.doesNotThrow(() => rd(o), 'a load at +0x' + o.toString(16) + ' must not throw');
    assert.equal(rd(THR), 0x55, 'a load at +0x' + o.toString(16) + ' must not pop rx');
  }
});

test('a store at any offset from 0x08 to 0xFF is ignored: nothing reaches out and rx is untouched', () => {
  for (let o = 0x08; o < 0x100; o++) {
    const { wr, rd, rx, got } = rig();
    rx.push(0x55);
    assert.doesNotThrow(() => wr(o, 0x41), 'a store at +0x' + o.toString(16) + ' must not throw');
    assert.deepEqual(got, [], 'a store at +0x' + o.toString(16) + ' must not reach out');
    assert.equal(rd(THR), 0x55, 'a store at +0x' + o.toString(16) + ' must not pop rx');
  }
});

const SIZES = [1, 2, 4];

test('RXEMPTY at +0x08 reads 1 with rx empty, at every access size', () => {
  const { bus } = rig();
  for (const s of SIZES) assert.equal(bus.go(U + 0x08, s), 1, 'size ' + s);
});

test('RXEMPTY at +0x08 reads 0 while a byte 0 is queued, does not pop it, and reads 1 once +0 has taken it', () => {
  for (const s of SIZES) {
    const { bus, rx } = rig();
    rx.push(0);
    assert.equal(bus.go(U + 0x08, s), 0, 'size ' + s + ': byte 0 queued is non-empty');
    assert.equal(bus.go(U + 0x08, s), 0, 'size ' + s + ': a second load still reads 0');
    assert.deepEqual(rx, [0], 'size ' + s + ': rx still holds the byte');
    assert.equal(bus.go(U, s), 0, 'size ' + s + ': +0 pops the byte');
    assert.equal(bus.go(U + 0x08, s), 1, 'size ' + s + ': drained');
  }
});

test('RXEMPTY follows the queue through +0 loads: 0, 0x41, 0, 0x0A, 1', () => {
  const { bus, rx } = rig();
  rx.push(0x41, 0x0A);
  const seq = [0x08, 0, 0x08, 0, 0x08].map(o => bus.go(U + o, 4));
  assert.deepEqual(seq, [0, 0x41, 0, 0x0A, 1]);
});

test('EV_PENDING at +0x10 reads 1 with rx empty, at every access size', () => {
  const { bus } = rig();
  for (const s of SIZES) assert.equal(bus.go(U + 0x10, s), 1, 'size ' + s);
});

test('EV_PENDING at +0x10 reads 3 while a byte 0 is queued, does not pop it, and reads 1 once +0 has taken it', () => {
  for (const s of SIZES) {
    const { bus, rx } = rig();
    rx.push(0);
    assert.equal(bus.go(U + 0x10, s), 3, 'size ' + s + ': byte 0 queued');
    assert.equal(bus.go(U + 0x10, s), 3, 'size ' + s + ': a second load still reads 3');
    assert.deepEqual(rx, [0], 'size ' + s + ': rx still holds the byte');
    assert.equal(bus.go(U, s), 0, 'size ' + s + ': +0 pops the byte');
    assert.equal(bus.go(U + 0x10, s), 1, 'size ' + s + ': drained');
  }
});

test('the LiteUART word-access pattern: EV_ENABLE and EV_PENDING stores are inert, TXFULL reads 0, and a store at +0 reaches out once', () => {
  const { bus, got } = rig();
  bus.go(U + 0x14, 4, 2);
  bus.go(U + 0x10, 4, 0x83);
  assert.equal(bus.go(U + 0x04, 4), 0, 'TXFULL reads 0');
  bus.go(U + 0x00, 4, 0x41);
  assert.deepEqual(got, [0x41], 'out was called exactly once, with 0x41');
  bus.go(U + 0x00, 4, 0x42);
  assert.deepEqual(got, [0x41, 0x42], 'a later store at +0 still reaches out');
});

test('stores at +0x10 and +0x14 never act as LCR, whichever value they carry', () => {
  for (const v of [0x80, 0x83, 0xBF, 0xFF]) for (const o of [0x10, 0x14]) {
    const { bus, got } = rig();
    bus.go(U + o, 4, v);
    bus.go(U, 4, 0x41);
    assert.deepEqual(got, [0x41], 'store 0x' + v.toString(16) + ' at +0x' + o.toString(16) + ' must not set DLAB');
  }
});

test('the LiteUART polled receive loop yields the queued bytes in order and leaves rx empty', () => {
  const { bus, rx } = rig();
  rx.push(0x68, 0x69);
  const bytes = [];
  assert.ok(bus.go(U + 0x10, 4) & 2, 'EV_PENDING has EV_RX');
  while (bus.go(U + 0x08, 4) === 0) {
    bytes.push(bus.go(U, 4));
    bus.go(U + 0x10, 4, 2);
  }
  assert.deepEqual(bytes, [0x68, 0x69]);
  assert.deepEqual(rx, [], 'rx is empty');
  assert.equal(bus.go(U + 0x10, 4) & 2, 0, 'EV_PENDING no longer has EV_RX');
});

test('the polled transmit gate: EV_PENDING bit 0 stays set with rx empty and while bytes are queued', () => {
  const { bus, rx } = rig();
  assert.equal(bus.go(U + 0x10, 4) & 1, 1, 'empty');
  rx.push(0x41);
  assert.equal(bus.go(U + 0x10, 4) & 1, 1, 'one queued');
  bus.go(U, 4);
  bus.go(U + 0x10, 4, 2);
  assert.equal(bus.go(U + 0x10, 4) & 1, 1, 'drained and acknowledged');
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
