// Tests for the RV32M instructions MUL, MULH, MULHSU, MULHU, DIV, DIVU, REM and REMU,
// which emulator/rv32i.js registers together with RV32I (issue #23).
//
// They are OP (0x33) words like ADD, told apart by funct7 = 0x01; funct3 picks the op:
//
//   funct3  0 MUL     1 MULH     2 MULHSU   3 MULHU     low or high 32 bits of the product
//           4 DIV     5 DIVU     6 REM      7 REMU      quotient or remainder
//
// A register holds 32 bits. Whether those bits are a signed or an unsigned number is
// up to each op, and that is what most rows below pin down:
//   MULH treats both sources as signed, MULHU both as unsigned, and MULHSU rs1 as
//   signed but rs2 as unsigned. MUL needs no variant: the low 32 bits of a product
//   are the same either way.
//   DIV and REM are signed, DIVU and REMU unsigned. The quotient rounds toward zero,
//   so the remainder takes the sign of the dividend (-7 / 2 is -3 remainder -1).
//
// Division never traps. x / 0 gives all ones (-1) for DIV and DIVU, and the dividend
// for REM and REMU. The one signed overflow, 0x80000000 / -1, gives 0x80000000 with
// remainder 0, because +2**31 does not fit in 32 bits.
//
// Every row runs from the same preset: x1..x31 hold 0x1000 + n, the case overrides
// x2 and x3, the result goes to x1, and the check proves no other register moved.
// Expected values are worked out by hand and written as hex, not recomputed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu, IllegalInstructionError } from '../emulator/cpu.js';
import { Bus, RAM_BASE, hex } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';

const OP = 0x33, OP_IMM = 0x13, PC = RAM_BASE + 0x400;
const MUL = 0, MULH = 1, MULHSU = 2, MULHU = 3, DIV = 4, DIVU = 5, REM = 6, REMU = 7; // funct3

const R = (funct7, rs2, rs1, funct3, rd, opcode) =>
  (funct7 << 25 | rs2 << 20 | rs1 << 15 | funct3 << 12 | rd << 7 | opcode) >>> 0;
const I = (imm, rs1, funct3, rd, opcode) =>
  ((imm & 0xfff) << 20 | rs1 << 15 | funct3 << 12 | rd << 7 | opcode) >>> 0;

// Defaults match the spec harness: rd = x1, rs1 = x2, rs2 = x3.
const m = (funct3, rd = 1, rs1 = 2, rs2 = 3) => R(1, rs2, rs1, funct3, rd, OP);
const op = (funct3, funct7, rd = 1, rs1 = 2, rs2 = 3) => R(funct7, rs2, rs1, funct3, rd, OP);

function setup(word, regs = {}) {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  rv32i(cpu);
  cpu.pc = PC;
  const at = PC - RAM_BASE;
  bus.ram.set([word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff], at);
  for (let n = 1; n < 32; n++) cpu.regs[n] = 0x1000 + n;
  for (const n in regs) cpu.regs[n] = regs[n];
  return { cpu, before: Int32Array.from(cpu.regs) };
}

// rd holds `want`, every other register is untouched, x0 is 0, pc moved on by 4.
function check(word, want, { rd = 1, regs, label = '' } = {}) {
  const { cpu, before } = setup(word, regs);
  const tag = hex(word) + ' ' + label;
  cpu.step();
  assert.equal(cpu.regs[rd], want | 0, tag + ' result 0x' + (cpu.regs[rd] >>> 0).toString(16));
  for (let n = 1; n < 32; n++) if (n !== rd) assert.equal(cpu.regs[n], before[n], tag + ' clobbered x' + n);
  assert.equal(cpu.regs[0], 0, tag + ' x0');
  assert.strictEqual(cpu.pc, PC + 4, tag + ' pc');
}

function checkIllegal(word) {
  const { cpu, before } = setup(word, { 1: 0x5a5a5a5a });
  const tag = hex(word);
  assert.throws(() => cpu.step(), (e) => {
    assert.ok(e instanceof IllegalInstructionError, tag + ' error type');
    assert.strictEqual(e.pc, PC, tag + ' error pc');
    assert.strictEqual(e.instruction, word, tag + ' error word');
    return true;
  }, tag + ' should be illegal');
  assert.deepEqual(cpu.regs, before, tag + ' registers changed');
  assert.strictEqual(cpu.pc, PC, tag + ' pc moved');
}

// --- encoder -----------------------------------------------------------------

test('the M encoders reproduce the eight words taken from the RISC-V bit layout', () => {
  const words = [0x023100b3, 0x023110b3, 0x023120b3, 0x023130b3, 0x023140b3, 0x023150b3, 0x023160b3, 0x023170b3];
  words.forEach((word, funct3) => assert.equal(m(funct3), word, 'funct3 ' + funct3)); // mul x1,x2,x3 ... remu x1,x2,x3
});

// --- multiply ----------------------------------------------------------------

test('mul gives the low 32 bits of the product, exact where a double would lose them', () => {
  const rows = [ // [x2, x3, x1]
    [6, 7, 42],
    [-6, 7, -42],
    [-6, -7, 42],
    [0x10000, 0x10000, 0], // 2**32: the whole product is above the low word
    [0x10001, 0x10001, 0x20001],
    [0x80000000, -1, 0x80000000],
    [0x80000001, 0x7fffffff, 0xffffffff], // the product is above 2**53, so a double has already lost its low bits
    [0x7fffffff, 0x7fffffff, 1],
  ];
  for (const [x2, x3, want] of rows) check(m(MUL), want, { regs: { 2: x2, 3: x3 } });
});

test('mulh, mulhsu and mulhu give the high 32 bits under three different signedness rules', () => {
  const rows = [ // [x2, x3, mulh, mulhsu, mulhu]
    [6, 7, 0, 0, 0],
    [-1, -1, 0, 0xffffffff, 0xfffffffe],
    [-2, 3, 0xffffffff, 0xffffffff, 2],
    [2, -1, 0xffffffff, 1, 1],
    [0x80000000, 0x80000000, 0x40000000, 0xc0000000, 0x40000000],
    [0x80000000, 0x7fffffff, 0xc0000000, 0xc0000000, 0x3fffffff],
    [0x80000001, 0x7fffffff, 0xc0000000, 0xc0000000, 0x3fffffff], // low word nonzero: a floor of the double goes wrong here
    [0x00200001, 0xfffffffd, 0xffffffff, 0x00200000, 0x00200000], // the double a*b - low is inexact here: only rounding (not truncation) gives the right high word
  ];
  rows.forEach(([x2, x3, mulh, mulhsu, mulhu], i) => {
    const regs = { 2: x2, 3: x3 }, label = 'row r' + (i + 1);
    check(m(MULH), mulh, { regs, label });
    check(m(MULHSU), mulhsu, { regs, label });
    check(m(MULHU), mulhu, { regs, label });
  });
});

// --- divide ------------------------------------------------------------------

test('div, divu, rem and remu round toward zero and read their operands in the right signedness', () => {
  const rows = [ // [x2, x3, div, divu, rem, remu]
    [20, 6, 3, 3, 2, 2],
    [-20, 6, -3, 0x2aaaaaa7, -2, 2],
    [20, -6, -3, 0, 2, 20],
    [-20, -6, 3, 0, -2, 0xffffffec],
    [-7, 2, -3, 0x7ffffffc, -1, 1],
    [0x80000000, 2, 0xc0000000, 0x40000000, 0, 0],
    [0, 5, 0, 0, 0, 0],
  ];
  rows.forEach(([x2, x3, div, divu, rem, remu], i) => {
    const regs = { 2: x2, 3: x3 }, label = 'row d' + (i + 1);
    check(m(DIV), div, { regs, label });
    check(m(DIVU), divu, { regs, label });
    check(m(REM), rem, { regs, label });
    check(m(REMU), remu, { regs, label });
  });
});

test('dividing by zero does not trap: div and divu give -1, rem and remu give the dividend', () => {
  for (const x2 of [20, -20, 0, 0x80000000, -1]) {
    const regs = { 2: x2, 3: 0 }, label = 'x2 ' + x2;
    check(m(DIV), -1, { regs, label });
    check(m(DIVU), -1, { regs, label });
    check(m(REM), x2, { regs, label });
    check(m(REMU), x2, { regs, label });
  }
  check(m(DIV, 1, 2, 0), -1, { regs: { 2: 20 }, label: 'div by x0' });
  check(m(REMU, 1, 2, 0), 20, { regs: { 2: 20 }, label: 'remu by x0' });
});

test('signed overflow: 0x80000000 / -1 gives 0x80000000 with remainder 0, and the neighbours stay exact', () => {
  const rows = [ // [x2, x3, div, rem]
    [0x80000000, -1, 0x80000000, 0],
    [0x80000000, 1, 0x80000000, 0],
    [0x80000001, -1, 0x7fffffff, 0],
    [0x7fffffff, -1, 0x80000001, 0],
  ];
  for (const [x2, x3, div, rem] of rows) {
    check(m(DIV), div, { regs: { 2: x2, 3: x3 } });
    check(m(REM), rem, { regs: { 2: x2, 3: x3 } });
  }
  check(m(DIVU), 0, { regs: { 2: 0x80000000, 3: -1 }, label: 'divu 0x80000000 / 0xFFFFFFFF' });
  check(m(REMU), 0x80000000, { regs: { 2: 0x80000000, 3: -1 }, label: 'remu 0x80000000 % 0xFFFFFFFF' });
});

// --- register fields ---------------------------------------------------------

test('rd may equal a source, registers up to x31 decode in full, and rd = x0 discards the result', () => {
  check(m(MUL, 2, 2, 2), 49, { rd: 2, regs: { 2: 7 }, label: 'mul x2,x2,x2' });
  check(m(DIV, 3, 3, 2), 3, { rd: 3, regs: { 3: 20, 2: 6 }, label: 'div x3,x3,x2' });
  check(m(REMU, 31, 30, 29), 3, { rd: 31, regs: { 30: 23, 29: 5 }, label: 'remu x31,x30,x29' });
  check(m(MULHU, 17, 31, 31), 0xfffffffe, { rd: 17, regs: { 31: -1 }, label: 'mulhu x17,x31,x31' });
  check(m(MUL, 0, 2, 3), 0, { rd: 0, regs: { 2: 6, 3: 7 }, label: 'mul x0,x2,x3' });
});

// --- legality ----------------------------------------------------------------

test('OP words with funct7 other than 0x00, 0x01 and the two 0x20 forms are still illegal', () => {
  const rows = [ // [funct3, funct7]
    [MUL, 0x21], [DIVU, 0x21], [REMU, 0x21], // bit 5 and bit 0 set together
    [MUL, 0x03], [MUL, 0x41], [MUL, 0x09],
  ];
  for (const [funct3, funct7] of rows) checkIllegal(op(funct3, funct7));
});

test('OP-IMM words whose immediate bits 11:5 are 0x01 stay ordinary immediates, not M ops', () => {
  check(I(0x20, 2, 2, 1, OP_IMM), 1, { regs: { 2: 5 }, label: 'slti x1,x2,0x20' });
  check(I(0x20, 2, 3, 1, OP_IMM), 1, { regs: { 2: 1 }, label: 'sltiu x1,x2,0x20' });
  check(I(0x20, 2, 4, 1, OP_IMM), 0x2f, { regs: { 2: 0x0f }, label: 'xori x1,x2,0x20' });
  check(I(0x21, 2, 6, 1, OP_IMM), 0x21, { regs: { 2: 1 }, label: 'ori x1,x2,0x21' });
  check(I(0x20, 2, 7, 1, OP_IMM), 0x20, { regs: { 2: -1 }, label: 'andi x1,x2,0x20' });
});
