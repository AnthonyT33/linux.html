// Tests for the RV32A word instructions LR.W, SC.W and the nine AMOs, which
// emulator/rv32i.js registers together with RV32I and RV32M (issue #24).
//
// All of them are AMO (0x2f) words with funct3 = 2; bits 31:27 (funct5) pick the op:
//
//   funct5  00010 LR     00011 SC      00001 SWAP   00000 ADD
//           00100 XOR    01100 AND     01000 OR
//           10000 MIN    10100 MAX     11000 MINU   11100 MAXU
//
// rd gets the old memory word m (SC: 0 for success, 1 for failure) and memory gets
// op(m, rs2). Bits 26 and 25 (aq, rl) order memory for other harts and are ignored.
//
// LR and SC share one reservation per Cpu. LR records its address; SC stores only if
// that exact address was reserved, and every SC clears the reservation either way.
// A fresh Cpu has none, so its first SC fails.
//
// Every row starts from the same preset: x1..x31 hold 0x1000 + n, x2 = D, x4 = D + 4,
// and the word at D is the row's m, with sentinel words either side of it so a store
// of the wrong width or at the wrong address is seen. Expected values are worked out
// by hand and written as hex, not recomputed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu, IllegalInstructionError } from '../emulator/cpu.js';
import { Bus, MemoryAccessError, RAM_BASE, hex } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';

const AMO = 0x2f, PC = RAM_BASE + 0x400, D = RAM_BASE + 0x800;
const ADD = 0, SWAP = 1, LR = 2, SC = 3, XOR = 4, OR = 8, AND = 12, MIN = 16, MAX = 20, MINU = 24, MAXU = 28; // funct5
const BELOW = 0xa5a5a5a5, ABOVE = 0x5a5a5a5a;

// Defaults match the spec harness: rd = x1, rs1 = x2, rs2 = x3.
const amo = (funct5, rd = 1, rs1 = 2, rs2 = 3, { aq = 0, rl = 0, funct3 = 2 } = {}) =>
  (funct5 << 27 | aq << 26 | rl << 25 | rs2 << 20 | rs1 << 15 | funct3 << 12 | rd << 7 | AMO) >>> 0;
const lr = (rd = 1, rs1 = 2, rs2 = 0, flags) => amo(LR, rd, rs1, rs2, flags);
const sc = (rd = 1, rs1 = 2, rs2 = 3, flags) => amo(SC, rd, rs1, rs2, flags);

function world(m = 0x12345678, bus = new Bus(4096)) {
  const cpu = new Cpu(bus);
  rv32i(cpu);
  cpu.pc = PC;
  for (let n = 1; n < 32; n++) cpu.regs[n] = 0x1000 + n;
  cpu.regs[2] = D;
  cpu.regs[4] = D + 4;
  bus.store32(D - 4, BELOW);
  bus.store32(D, m);
  bus.store32(D + 4, ABOVE);
  return { bus, cpu };
}

const mem = (bus, addr) => bus.load32(addr);
const put = (cpu, word) => cpu.bus.ram.set([word & 0xff, word >>> 8 & 0xff, word >>> 16 & 0xff, word >>> 24 & 0xff], cpu.pc - RAM_BASE);

// Runs one word at the current pc: rd holds `want`, every other register is as it was
// before the step, x0 is 0 and pc moved on by 4.
function exec(cpu, word, want, { rd = 1, label = '' } = {}) {
  const before = Int32Array.from(cpu.regs), at = cpu.pc, tag = hex(word) + ' ' + label;
  put(cpu, word);
  cpu.step();
  assert.equal(cpu.regs[rd], want | 0, tag + ' rd 0x' + (cpu.regs[rd] >>> 0).toString(16));
  for (let n = 1; n < 32; n++) if (n !== rd) assert.equal(cpu.regs[n], before[n], tag + ' clobbered x' + n);
  assert.equal(cpu.regs[0], 0, tag + ' x0');
  assert.strictEqual(cpu.pc, at + 4, tag + ' pc');
}

const wordIs = (bus, addr, want, tag) => assert.equal(mem(bus, addr), want >>> 0, tag + ' word at ' + hex(addr));

function assertUntouched(bus, tag) {
  wordIs(bus, D - 4, BELOW, tag + ' below');
  wordIs(bus, D + 4, ABOVE, tag + ' above');
}

// --- encoder -----------------------------------------------------------------

test('the A encoders reproduce the four words taken from the RISC-V bit layout', () => {
  assert.equal(lr(), 0x100120af); // lr.w x1,(x2)
  assert.equal(sc(), 0x183120af); // sc.w x1,x3,(x2)
  assert.equal(amo(SWAP), 0x083120af); // amoswap.w x1,x3,(x2)
  assert.equal(amo(ADD), 0x003120af); // amoadd.w x1,x3,(x2)
});

// --- reservation -------------------------------------------------------------

test('SC without a reservation fails: rd = 1 and memory is unchanged', () => {
  const { bus, cpu } = world(0x12345678);
  exec(cpu, sc(), 1);
  wordIs(bus, D, 0x12345678, 'D');
  assertUntouched(bus, 'sc');
});

test('LR returns the word and leaves memory alone; the SC after it succeeds with 0 and stores rs2', () => {
  const { bus, cpu } = world(0x80000001);
  exec(cpu, lr(), 0x80000001, { label: 'lr' });
  wordIs(bus, D, 0x80000001, 'D after lr');
  cpu.regs[3] = 0x7777;
  exec(cpu, sc(), 0, { label: 'sc' });
  wordIs(bus, D, 0x7777, 'D after sc');
  assertUntouched(bus, 'lr+sc');
});

test('every SC clears the reservation, whether it succeeded or failed', () => {
  {
    const { bus, cpu } = world(0x12345678);
    exec(cpu, lr(), 0x12345678, { label: 'a: lr D' });
    exec(cpu, sc(), 0, { label: 'a: sc D' });
    cpu.regs[3] = 0x2222;
    exec(cpu, sc(), 1, { label: 'a: second sc D' });
    wordIs(bus, D, 0x1003, 'a: D keeps the first value');
  }
  {
    const { bus, cpu } = world(0x12345678);
    exec(cpu, lr(), 0x12345678, { label: 'b: lr D' });
    exec(cpu, sc(1, 4), 1, { label: 'b: sc (x4)' });
    wordIs(bus, D + 4, ABOVE, 'b: D+4 unchanged');
    exec(cpu, sc(), 1, { label: 'b: sc D after the failed sc' });
    wordIs(bus, D, 0x12345678, 'b: D unchanged');
  }
});

test('the latest LR wins: an LR at another address moves the reservation there', () => {
  {
    const { bus, cpu } = world(0x12345678);
    exec(cpu, lr(), 0x12345678, { label: 'a: lr D' });
    exec(cpu, lr(1, 4), ABOVE, { label: 'a: lr (x4)' });
    exec(cpu, sc(), 1, { label: 'a: sc D' });
    wordIs(bus, D, 0x12345678, 'a: D unchanged');
  }
  {
    const { bus, cpu } = world(0x12345678);
    exec(cpu, lr(), 0x12345678, { label: 'b: lr D' });
    exec(cpu, lr(1, 4), ABOVE, { label: 'b: lr (x4)' });
    exec(cpu, sc(1, 4), 0, { label: 'b: sc (x4)' });
    wordIs(bus, D + 4, 0x1003, 'b: D+4 = x3');
    wordIs(bus, D, 0x12345678, 'b: D unchanged');
  }
});

test('an AMO sets no reservation: SC after amoadd fails and D holds the amoadd result', () => {
  const { bus, cpu } = world(0x10);
  exec(cpu, amo(ADD), 0x10, { label: 'amoadd' });
  exec(cpu, sc(), 1, { label: 'sc' });
  wordIs(bus, D, 0x1013, 'D');
});

test('there is one reservation per Cpu: an LR on one Cpu does not let another Cpu on the same Bus succeed', () => {
  const first = world(0x12345678), second = world(0x12345678, first.bus);
  exec(first.cpu, lr(), 0x12345678, { label: 'cpu 1 lr' });
  exec(second.cpu, sc(), 1, { label: 'cpu 2 sc' });
  wordIs(first.bus, D, 0x12345678, 'D');
});

test('the reservation is the address, not the register: another rs1 holding the same address succeeds, and rd = rs2 still stores the old rs2', () => {
  {
    const { bus, cpu } = world(0x55);
    exec(cpu, lr(2, 2), 0x55, { rd: 2, label: 'a: lr.w x2,(x2)' });
    cpu.regs[5] = D;
    exec(cpu, sc(1, 5), 0, { label: 'a: sc.w x1,x3,(x5)' });
    wordIs(bus, D, 0x1003, 'a: D = x3');
    assert.equal(cpu.regs[2], 0x55, 'a: x2');
  }
  {
    const { bus, cpu } = world(0x12345678);
    exec(cpu, lr(), 0x12345678, { label: 'b: lr D' });
    exec(cpu, sc(3, 2, 3), 0, { rd: 3, label: 'b: sc.w x3,x3,(x2)' });
    wordIs(bus, D, 0x1003, 'b: D = the old x3');
  }
});

// --- AMO ops -----------------------------------------------------------------

test('each AMO returns the old word and stores the new one, reading signed and unsigned in the right places', () => {
  const rows = [ // [name, funct5, p1 (m 0x80000001, x3 3), p2 (m 5, x3 0xFFFFFFFE)]
    ['add', ADD, 0x80000004, 3],
    ['swap', SWAP, 3, 0xfffffffe],
    ['xor', XOR, 0x80000002, 0xfffffffb],
    ['or', OR, 0x80000003, 0xffffffff],
    ['and', AND, 1, 4],
    ['min', MIN, 0x80000001, 0xfffffffe],
    ['max', MAX, 3, 5],
    ['minu', MINU, 3, 5],
    ['maxu', MAXU, 0x80000001, 0xfffffffe],
  ];
  for (const [name, funct5, p1, p2] of rows) {
    for (const [pn, m, x3, want] of [['p1', 0x80000001, 3, p1], ['p2', 5, 0xfffffffe, p2]]) {
      const { bus, cpu } = world(m), label = name + ' ' + pn;
      cpu.regs[3] = x3;
      exec(cpu, amo(funct5), m, { label });
      wordIs(bus, D, want, label);
      assertUntouched(bus, label);
    }
  }
});

test('rd may equal rs1 or rs2, rd = x0 still stores, and x0 as rs2 reads 0', () => {
  {
    const { bus, cpu } = world(10);
    cpu.regs[3] = 7;
    exec(cpu, amo(ADD, 2, 2, 3), 10, { rd: 2, label: 'amoadd.w x2,x3,(x2)' });
    wordIs(bus, D, 17, 'amoadd.w x2');
  }
  {
    const { bus, cpu } = world(10);
    cpu.regs[3] = 7;
    exec(cpu, amo(SWAP, 3, 2, 3), 10, { rd: 3, label: 'amoswap.w x3,x3,(x2)' });
    wordIs(bus, D, 7, 'amoswap.w x3');
  }
  {
    const { bus, cpu } = world(10);
    cpu.regs[3] = 7;
    exec(cpu, amo(ADD, 0, 2, 3), 0, { rd: 0, label: 'amoadd.w x0,x3,(x2)' });
    wordIs(bus, D, 17, 'amoadd.w x0');
  }
  {
    const { bus, cpu } = world(10);
    cpu.regs[3] = 7;
    exec(cpu, amo(OR, 1, 2, 0), 10, { label: 'amoor.w x1,x0,(x2)' });
    wordIs(bus, D, 10, 'amoor.w x0 as rs2');
  }
});

test('aq and rl are ignored: any combination gives the results of aq = rl = 0', () => {
  for (const [aq, rl] of [[1, 0], [0, 1], [1, 1]]) {
    const flags = { aq, rl }, label = 'aq ' + aq + ' rl ' + rl;
    const add = world(0x80000001);
    add.cpu.regs[3] = 3;
    exec(add.cpu, amo(ADD, 1, 2, 3, flags), 0x80000001, { label: label + ' amoadd' });
    wordIs(add.bus, D, 0x80000004, label + ' amoadd');

    const pair = world(0x80000001);
    pair.cpu.regs[3] = 3;
    exec(pair.cpu, lr(1, 2, 0, flags), 0x80000001, { label: label + ' lr' });
    exec(pair.cpu, sc(1, 2, 3, flags), 0, { label: label + ' sc' });
    wordIs(pair.bus, D, 3, label + ' sc');
  }
});

test('a faulting address throws MemoryAccessError for a load and changes no register, pc or RAM', () => {
  for (const [name, word] of [['amoadd', amo(ADD)], ['lr', lr()]]) {
    const { bus, cpu } = world();
    cpu.regs[2] = 0x1000;
    put(cpu, word);
    const regs = Int32Array.from(cpu.regs), ram = Uint8Array.from(bus.ram);
    assert.throws(() => cpu.step(), (e) => {
      assert.ok(e instanceof MemoryAccessError, name + ' error type, got ' + e);
      assert.equal(e.kind, 'load', name + ' kind');
      return true;
    }, name);
    assert.deepEqual(cpu.regs, regs, name + ' registers');
    assert.strictEqual(cpu.pc, PC, name + ' pc');
    assert.deepEqual(bus.ram, ram, name + ' RAM');
  }
});

test('misaligned addresses are not checked: amoadd covers bytes D+1 to D+4 little-endian, and LR then SC there succeeds', () => {
  const setup = () => {
    const w = world();
    w.bus.ram.set([0xaa, 0x01, 0x02, 0x03, 0x04, 0xbb], D - RAM_BASE);
    w.cpu.regs[2] = D + 1;
    w.cpu.regs[3] = 0xff;
    return w;
  };
  const bytes = (bus) => [...bus.ram.subarray(D - RAM_BASE, D - RAM_BASE + 6)];
  {
    const { bus, cpu } = setup();
    exec(cpu, amo(ADD), 0x04030201, { label: 'amoadd at D+1' });
    assert.deepEqual(bytes(bus), [0xaa, 0x00, 0x03, 0x03, 0x04, 0xbb]);
  }
  {
    const { bus, cpu } = setup();
    exec(cpu, lr(), 0x04030201, { label: 'lr at D+1' });
    exec(cpu, sc(), 0, { label: 'sc at D+1' });
    assert.deepEqual(bytes(bus), [0xaa, 0xff, 0x00, 0x00, 0x00, 0xbb]);
  }
});

// --- legality ----------------------------------------------------------------

// The word is illegal before any bus access: the same error with x2 = D and with a
// faulting x2, and nothing changes either time.
function assertIllegal(word, label) {
  for (const x2 of [D, 0x1000]) {
    const { bus, cpu } = world(), tag = label + ' ' + hex(word) + ' x2 ' + hex(x2);
    cpu.regs[2] = x2;
    put(cpu, word);
    const regs = Int32Array.from(cpu.regs), ram = Uint8Array.from(bus.ram);
    assert.throws(() => cpu.step(), (e) => {
      assert.ok(e instanceof IllegalInstructionError, tag + ' error type, got ' + e);
      assert.strictEqual(e.pc, PC, tag + ' error pc');
      assert.strictEqual(e.instruction, word, tag + ' error word');
      return true;
    }, tag);
    assert.deepEqual(cpu.regs, regs, tag + ' registers');
    assert.strictEqual(cpu.pc, PC, tag + ' pc');
    assert.deepEqual(bus.ram, ram, tag + ' RAM');
  }
}

test('funct3 other than 2 is illegal for an AMO word', () => {
  for (const funct3 of [0, 1, 3, 4, 5, 6, 7]) assertIllegal(amo(ADD, 1, 2, 3, { funct3 }), 'funct3 ' + funct3);
});

test('the reserved funct5 values (not 0 to 3, and not a multiple of 4) are illegal', () => {
  const legal = [0, 1, 2, 3, 4, 8, 12, 16, 20, 24, 28];
  for (let funct5 = 0; funct5 < 32; funct5++) if (!legal.includes(funct5)) assertIllegal(amo(funct5), 'funct5 ' + funct5);
});

test('LR with a nonzero rs2 is illegal and sets no reservation', () => {
  for (const rs2 of [1, 2, 4, 8, 16, 31]) {
    const word = lr(1, 2, rs2);
    assertIllegal(word, 'lr rs2 ' + rs2);
    const { bus, cpu } = world(0x12345678);
    put(cpu, word);
    assert.throws(() => cpu.step(), IllegalInstructionError);
    exec(cpu, sc(), 1, { label: 'sc after the illegal lr rs2 ' + rs2 });
    wordIs(bus, D, 0x12345678, 'D after the failed sc');
  }
});
