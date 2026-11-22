// Tests for emulator/rv32i.js: the RV32I arithmetic and logic instructions.
//
// A RISC-V instruction is one 32-bit word. The low 7 bits are the opcode, which
// picks the family (cpu.js looks the handler up from it). The rest of the word
// is laid out by "format", and these tests only use three:
//
//   R-type  funct7[31:25] rs2[24:20] rs1[19:15] funct3[14:12] rd[11:7] opcode
//           register op register -> register (add x3,x1,x2)
//   I-type  imm[31:20]               rs1[19:15] funct3[14:12] rd[11:7] opcode
//           register op 12-bit constant -> register (addi x1,x2,5)
//   U-type  imm[31:12]                                         rd[11:7] opcode
//           a 20-bit constant placed in the top bits (lui, auipc)
//
// rd is the destination register, rs1 and rs2 the sources. funct3 (and for R
// type funct7) say which operation within the family. Only bit 30 matters for
// the arithmetic choice: it turns ADD into SUB and logical shift right (SRL)
// into arithmetic shift right (SRA); the other funct7 bits must be zero.
//
// Two ideas the cases lean on:
//   - Sign extension: the 12-bit I immediate is a signed number, so its top bit
//     (bit 31 of the word) is copied upward to fill 32 bits. 0xFFF is -1, not
//     4095, and 0x800 is -2048. That is why `andi x1,x2,-1` keeps every bit.
//   - Two's complement: a register is just 32 bits. SLT compares them as signed
//     numbers (0x80000000 is the smallest) while SLTU compares them as unsigned
//     (0x80000000 is above 0x7FFFFFFF), so the two disagree for values whose
//     top bit is set. Add and subtract wrap around modulo 2**32.
//
// Every test builds a fresh Cpu with rv32i(cpu) registered, writes one
// instruction into RAM, steps once and checks the result. Expected values are
// worked out by hand from the RISC-V manual, never by redoing the maths with
// the same operators the emulator uses. All registers the case does not name
// start at distinct non-zero values (0x1000 + n), so an instruction that writes
// the wrong register, or reads the wrong source, shows up as a changed or wrong
// value. The word-building helpers below are anchored to six words known from
// the specification, so they are not trusted on their own.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu, IllegalInstructionError } from '../emulator/cpu.js';
import { Bus, RAM_BASE, hex } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';

// --- encoders: build instruction words so each case reads like assembly ------

const OP = 0x33, OP_IMM = 0x13, LUI = 0x37, AUIPC = 0x17;
const ADD = 0, SLL = 1, SLT = 2, SLTU = 3, XOR = 4, SR = 5, OR = 6, AND = 7; // funct3

// `>>> 0` keeps the word unsigned, the form step() hands to handlers (bit 31 set must not go negative).
const R = (funct7, rs2, rs1, funct3, rd, opcode) =>
  (funct7 << 25 | rs2 << 20 | rs1 << 15 | funct3 << 12 | rd << 7 | opcode) >>> 0;
const I = (imm, rs1, funct3, rd, opcode) =>
  ((imm & 0xfff) << 20 | rs1 << 15 | funct3 << 12 | rd << 7 | opcode) >>> 0;
const U = (imm20, rd, opcode) => (imm20 << 12 | rd << 7 | opcode) >>> 0;

// Defaults match the spec harness: rd = x1, rs1 = x2, rs2 = x3.
const op = (funct3, funct7 = 0, rd = 1, rs1 = 2, rs2 = 3) => R(funct7, rs2, rs1, funct3, rd, OP);
const opImm = (funct3, imm, rd = 1, rs1 = 2) => I(imm, rs1, funct3, rd, OP_IMM);
// Shift-immediates reuse the I immediate: funct7 sits in imm[11:5], shamt in imm[4:0].
const shiftImm = (funct3, funct7, shamt, rd = 1, rs1 = 2) => opImm(funct3, funct7 << 5 | shamt, rd, rs1);

// --- harness ----------------------------------------------------------------

// Written straight into bus.ram so these tests do not depend on store32.
function putWord(bus, at, word) {
  bus.ram.set([word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff], at);
}

// `regs` maps register number to value; assigning into the Int32Array wraps
// 0x80000000 to the int32 the register really holds.
function setup(word, { pc = RAM_BASE, regs = {} } = {}) {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  rv32i(cpu);
  cpu.pc = pc;
  putWord(bus, pc - RAM_BASE, word);
  for (let n = 1; n < 32; n++) cpu.regs[n] = 0x1000 + n;
  for (const n in regs) cpu.regs[n] = regs[n];
  return { bus, cpu, before: Int32Array.from(cpu.regs) };
}

// Runs one instruction and checks the whole machine state, not just rd:
// rd holds `want`, every other register is untouched, pc moved on by 4.
function check(word, want, { rd = 1, regs, pc = RAM_BASE } = {}) {
  const { cpu, before } = setup(word, { pc, regs });
  const label = hex(word);
  cpu.step();
  assert.equal(cpu.regs[rd], want | 0, label + ' result');
  for (let n = 1; n < 32; n++) if (n !== rd) assert.equal(cpu.regs[n], before[n], label + ' clobbered x' + n);
  assert.equal(cpu.regs[0], 0, label + ' x0');
  assert.strictEqual(cpu.pc, pc + 4, label + ' pc');
}

// An illegal encoding must raise before touching anything.
function checkIllegal(word, { pc = RAM_BASE, regs } = {}) {
  const { cpu, before } = setup(word, { pc, regs });
  const label = hex(word);
  assert.throws(() => cpu.step(), (e) => {
    assert.ok(e instanceof IllegalInstructionError, label + ' error type');
    assert.strictEqual(e.pc, pc, label + ' error pc');
    assert.strictEqual(e.instruction, word, label + ' error word');
    return true;
  }, label + ' should be illegal');
  assert.deepEqual(cpu.regs, before, label + ' registers changed');
  assert.strictEqual(cpu.pc, pc, label + ' pc moved');
}

// --- encoder anchor ----------------------------------------------------------

test('the test encoders reproduce six words taken from the RISC-V bit layout', () => {
  assert.equal(opImm(ADD, 1, 1, 0), 0x00100093); // addi x1,x0,1
  assert.equal(opImm(ADD, -1, 1, 0), 0xfff00093); // addi x1,x0,-1
  assert.equal(op(ADD, 0, 3, 1, 2), 0x002081b3); // add x3,x1,x2
  assert.equal(op(ADD, 0x20, 3, 1, 2), 0x402081b3); // sub x3,x1,x2
  assert.equal(shiftImm(SR, 0x20, 3), 0x40315093); // srai x1,x2,3
  assert.equal(U(0x12345, 5, LUI), 0x123452b7); // lui x5,0x12345
});

// --- U-type: LUI, AUIPC -----------------------------------------------------

test('lui puts the 20-bit immediate in the top bits and clears the low 12', () => {
  check(U(0x12345, 5, LUI), 0x12345000, { rd: 5 });
});

test('lui with all immediate bits set gives 0xFFFFF000, the int32 -4096', () => {
  check(U(0xfffff, 31, LUI), 0xfffff000, { rd: 31 });
});

test('auipc adds the immediate to the address of the auipc itself, not pc + 4', () => {
  const pc = 0x80000008;
  check(U(0, 1, AUIPC), 0x80000008, { rd: 1, pc });
  check(U(1, 2, AUIPC), 0x80001008, { rd: 2, pc });
});

test('auipc wraps modulo 2**32', () => {
  check(U(0x80000, 3, AUIPC), 0, { rd: 3 });
  check(U(0xfffff, 4, AUIPC), 0x7ffff000, { rd: 4 });
});

// --- OP-IMM (0x13) ----------------------------------------------------------

test('addi adds a sign-extended 12-bit immediate and wraps', () => {
  const rows = [ // [x2, imm, result]
    [10, 5, 15],
    [0, -2048, -2048],
    [0, 2047, 2047],
    [0, -1, -1],
    [0x7fffffff, 1, 0x80000000],
  ];
  for (const [x2, imm, want] of rows) check(opImm(ADD, imm), want, { regs: { 2: x2 } });
});

test('addi with imm bit 10 set still adds: bit 30 only means SUB in the register-register form', () => {
  check(opImm(ADD, 0x400), 0x401, { regs: { 2: 1 } });
});

test('slti compares signed against the sign-extended immediate', () => {
  const rows = [ // [x2, imm, result]
    [-5, -4, 1],
    [-4, -4, 0],
    [3, -1, 0],
    [-1, 1, 1],
    [0x80000000, 1, 1],
  ];
  for (const [x2, imm, want] of rows) check(opImm(SLT, imm), want, { regs: { 2: x2 } });
});

test('sltiu sign-extends the immediate first and then compares as unsigned', () => {
  const rows = [ // [x2, imm, result]
    [0, 1, 1],
    [5, 1, 0],
    [1, -1, 1], // -1 becomes 0xFFFFFFFF, the largest unsigned value
    [0x80000000, -1, 1],
    [0xffffffff, -1, 0],
    [0x80000000, 1, 0], // above 0x7FFFFFFF as unsigned, though negative as signed
  ];
  for (const [x2, imm, want] of rows) check(opImm(SLTU, imm), want, { regs: { 2: x2 } });
});

test('xori, ori and andi on small values give three different results', () => {
  check(opImm(XOR, 10), 6, { regs: { 2: 12 } });
  check(opImm(OR, 10), 14, { regs: { 2: 12 } });
  check(opImm(AND, 10), 8, { regs: { 2: 12 } });
});

test('xori, ori and andi sign-extend a negative immediate to 32 bits', () => {
  check(opImm(XOR, -1), 0xedcba987, { regs: { 2: 0x12345678 } });
  check(opImm(OR, -2048), 0xfffff800, { regs: { 2: 0 } });
  check(opImm(AND, -1), 0x12345678, { regs: { 2: 0x12345678 } });
  check(opImm(AND, 0x7ff), 0x7ff, { regs: { 2: -1 } });
});

test('slli and srli shift by the shamt field and fill with zeros', () => {
  const rows = [ // [funct3, x2, shamt, result]
    [SLL, 1, 31, 0x80000000],
    [SLL, 0x12345678, 4, 0x23456780],
    [SR, 0x80000000, 31, 1],
    [SR, -16, 2, 0x3ffffffc],
    [SR, -1, 0, -1],
  ];
  for (const [funct3, x2, shamt, want] of rows) check(shiftImm(funct3, 0, shamt), want, { regs: { 2: x2 } });
});

test('srai (funct7 0x20) shifts right and copies the sign bit in', () => {
  const rows = [ // [x2, shamt, result]
    [-16, 2, -4],
    [0x80000000, 31, -1],
    [0x7ffffff0, 4, 0x07ffffff],
  ];
  for (const [x2, shamt, want] of rows) check(shiftImm(SR, 0x20, shamt), want, { regs: { 2: x2 } });
});

// --- OP (0x33) --------------------------------------------------------------

test('add and sub use rs1 then rs2, in that order', () => {
  const regs = { 2: 12, 3: 10 };
  check(op(ADD), 22, { regs });
  check(op(ADD, 0x20), 2, { regs });
  check(op(ADD, 0x20, 1, 3, 2), -2, { regs }); // rs1 = x3, rs2 = x2
});

test('add and sub wrap modulo 2**32', () => {
  check(op(ADD), 0x80000000, { regs: { 2: 0x7fffffff, 3: 1 } });
  check(op(ADD, 0x20), -1, { regs: { 2: 0, 3: 1 } });
  check(op(ADD, 0x20), 0x7fffffff, { regs: { 2: 0x80000000, 3: 1 } });
});

test('slt compares signed and sltu compares unsigned for registers', () => {
  const rows = [ // [x2, x3, slt, sltu]
    [-1, 1, 1, 0],
    [1, 0x80000000, 0, 1],
    [0x80000000, 0x7fffffff, 1, 0],
    [7, 7, 0, 0],
  ];
  for (const [x2, x3, slt, sltu] of rows) {
    check(op(SLT), slt, { regs: { 2: x2, 3: x3 } });
    check(op(SLTU), sltu, { regs: { 2: x2, 3: x3 } });
  }
});

test('sltu x1,x0,x3 is "x3 is non-zero" (the snez idiom), reading x0 as 0', () => {
  check(op(SLTU, 0, 1, 0, 3), 1, { regs: { 3: 5 } });
  check(op(SLTU, 0, 1, 0, 3), 0, { regs: { 3: 0 } });
});

test('xor, or and and combine register bits', () => {
  for (const [x2, x3, xor, or, and] of [
    [12, 10, 6, 14, 8],
    [0xf0f0f0f0, 0xff00ff00, 0x0ff00ff0, 0xfff0fff0, 0xf000f000],
  ]) {
    check(op(XOR), xor, { regs: { 2: x2, 3: x3 } });
    check(op(OR), or, { regs: { 2: x2, 3: x3 } });
    check(op(AND), and, { regs: { 2: x2, 3: x3 } });
  }
});

test('sll, srl and sra shift rs1 by the value in rs2, with sra copying the sign', () => {
  const regs = (x2, x3) => ({ regs: { 2: x2, 3: x3 } });
  check(op(SLL), 0x80000000, regs(1, 31));
  check(op(SR), 0x3ffffffc, regs(-16, 2));
  check(op(SR, 0x20), -4, regs(-16, 2));
});

test('register shifts use only the low 5 bits of rs2, so 32 means 0', () => {
  const regs = (x2, x3) => ({ regs: { 2: x2, 3: x3 } });
  check(op(SLL), 2, regs(1, 33));
  check(op(SLL), 0x12345678, regs(0x12345678, 32));
  check(op(SR), 0x0fffffff, regs(-1, 0xffffffe4)); // low 5 bits are 4
  check(op(SR, 0x20), -1, regs(0x80000000, 63));
  check(op(SR, 0x20), -4, regs(-16, 34));
});

// --- register fields and x0 -------------------------------------------------

test('register numbers up to x31 decode in full in rd, rs1 and rs2', () => {
  check(op(ADD, 0x20, 31, 30, 29), 93, { rd: 31, regs: { 30: 100, 29: 7 } });
  check(opImm(ADD, -1, 17, 16), -1, { rd: 17, regs: { 16: 0 } });
  check(U(1, 16, LUI), 0x1000, { rd: 16 });
});

test('rd = x0 is legal in every family: the write is discarded and nothing else changes', () => {
  const words = [
    U(0x12345, 0, LUI),
    U(1, 0, AUIPC),
    opImm(ADD, 5, 0, 2),
    shiftImm(SR, 0x20, 1, 0, 2),
    op(ADD, 0, 0, 2, 3),
    0x00000013, // nop: addi x0,x0,0
  ];
  for (const word of words) check(word, 0, { rd: 0 });
});

test('x0 reads as 0 for the next instruction even after an instruction aimed a write at it', () => {
  const { cpu, bus } = setup(opImm(ADD, -1, 0, 0));
  putWord(bus, 4, op(ADD, 0, 5, 0, 0)); // add x5,x0,x0
  cpu.step();
  cpu.step();
  assert.equal(cpu.regs[5], 0);
});

// --- illegal encodings ------------------------------------------------------

test('OP rejects funct7 values RV32I leaves undefined, including M-extension funct7 0x01', () => {
  const rows = [ // [funct3, funct7]
    [ADD, 0x01], [AND, 0x01], // mul, remu
    [SLL, 0x20], [SLT, 0x20], [SLTU, 0x20], [XOR, 0x20], [OR, 0x20], [AND, 0x20], // 0x20 is only for sub and sra
    [ADD, 0x40], // bit 31 set: the word must still be reported unsigned
    [ADD, 0x21],
    [SR, 0x02],
    [ADD, 0x04], [ADD, 0x08], // funct7 bits 2 and 3 are not allowed either
  ];
  for (const [funct3, funct7] of rows) checkIllegal(op(funct3, funct7), { pc: 0x80000008 });
});

test('an illegal OP word leaves a pre-set rd, every other register and pc unchanged', () => {
  checkIllegal(0x023100b3, { regs: { 1: 0x5a5a5a5a, 2: 6, 3: 7 } }); // mul x1,x2,x3
});

test('OP-IMM shifts reject funct7 values other than 0 (and 0x20 for right shifts)', () => {
  const rows = [ // [funct3, funct7]
    [SLL, 0x20], [SLL, 0x01], [SLL, 0x40],
    [SR, 0x01], [SR, 0x21], [SR, 0x40], [SR, 0x10], [SR, 0x08],
  ];
  for (const [funct3, funct7] of rows) checkIllegal(shiftImm(funct3, funct7, 1));
});

test('an illegal OP-IMM shift leaves a pre-set rd, every other register and pc unchanged', () => {
  checkIllegal(shiftImm(SLL, 0x20, 1), { regs: { 1: 0x5a5a5a5a } });
});

test('OP-IMM words that look like bad shifts stay legal when funct3 is not a shift', () => {
  check(opImm(ADD, 32), 33, { regs: { 2: 1 } }); // funct7 field 0x01
  check(opImm(AND, 0x400), 0x400, { regs: { 2: -1 } }); // funct7 field 0x20
  check(opImm(OR, -1), -1, { regs: { 2: 0 } }); // funct7 field 0x7F
  check(opImm(SLT, 0x400), 1, { regs: { 2: 0 } }); // funct7 field 0x20
});
