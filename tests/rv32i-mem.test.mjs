// Tests for emulator/rv32i.js: the RV32I loads (LB LH LW LBU LHU) and stores (SB SH SW).
//
// Two instruction formats are new here, both with the same fields in the same
// places as the formats in rv32i.test.mjs:
//
//   I-type  imm[31:20]               rs1[19:15] funct3[14:12] rd[11:7]      opcode  (LOAD 0x03)
//   S-type  imm[31:25] rs2[24:20]    rs1[19:15] funct3[14:12] imm[11:7]     opcode  (STORE 0x23)
//
// A load reads memory at rs1 + imm into rd. A store has no destination
// register, so the field where rd normally sits (bits 11:7) carries the LOW five
// bits of the offset, and the high seven bits sit in bits 31:25. The offset is
// split so that rs1, rs2 and funct3 stay where every other format puts them, which
// lets the hardware read the register numbers without knowing the format. A
// decoder that reads an S-type offset like an I-type one gets the high seven
// bits and the rs2 number instead, which is why the offset rows below pick values
// whose two halves are told apart (31 = low half only, 2016 = high half only).
//
// funct3 gives the width (0 byte, 1 half, 2 word) and, for loads, bit 2 means
// "zero-extend" (LBU, LHU). Sign extension: LB of 0x80 is -128 (0xFFFFFF80),
// LBU of 0x80 is 128. The offset is sign-extended too, so -1 is 0xFFF.
//
// Memory is little-endian: the lowest address holds the least significant byte.
// Misaligned accesses (a word at an address that is not a multiple of 4) are
// allowed and behave exactly like aligned ones; Milestone 3 (traps) may revisit
// that. An address is rs1 + offset wrapped to 32 bits, so 0x7FFFFFFF + 0x101 is
// 0x80000100, not a negative or a 33-bit number.
//
// Every case builds a real Bus and Cpu, writes the instruction into RAM, steps,
// and checks registers, pc and RAM bytes. Memory is preset by writing bus.ram
// directly, never through the CPU, so a broken store cannot hide a broken load.
// Expected values come from the RISC-V manual and the byte tables in each case,
// not from redoing the arithmetic with the emulator's own operators.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu, IllegalInstructionError } from '../emulator/cpu.js';
import { Bus, MemoryAccessError, RAM_BASE, hex } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';

// --- encoders ---------------------------------------------------------------

const LOAD = 0x03, STORE = 0x23;
const LB = 0, LH = 1, LW = 2, LBU = 4, LHU = 5; // load funct3
const SB = 0, SH = 1, SW = 2; // store funct3

// `>>> 0` keeps the word unsigned, the form step() hands to handlers.
const I = (imm, rs1, funct3, rd, opcode) =>
  ((imm & 0xfff) << 20 | rs1 << 15 | funct3 << 12 | rd << 7 | opcode) >>> 0;
const S = (imm, rs2, rs1, funct3, opcode) =>
  ((imm >> 5 & 0x7f) << 25 | rs2 << 20 | rs1 << 15 | funct3 << 12 | (imm & 31) << 7 | opcode) >>> 0;

// Defaults match the spec harness: rd = x1, rs1 = x2, rs2 = x3.
const ld = (funct3, off, rd = 1, rs1 = 2) => I(off, rs1, funct3, rd, LOAD);
const st = (funct3, off, rs2 = 3, rs1 = 2) => S(off, rs2, rs1, funct3, STORE);

// --- harness ----------------------------------------------------------------

const PC = RAM_BASE + 0x400;
const A = RAM_BASE + 0x100; // load data
const C = RAM_BASE + 0x200; // store target
const B = RAM_BASE + 0x800; // base for the S-immediate rows
const E = RAM_BASE + 0x1000; // end of the 4096-byte RAM

// Written straight into bus.ram so these tests do not depend on the Bus store path.
function putWord(bus, at, word) {
  bus.ram.set([word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff], at);
}

// `words` is one word or a program placed at PC. `regs` maps register number to
// value (assigning into the Int32Array wraps 0x80000000 to the int32 it really
// holds); `ram` maps a RAM offset to the bytes preset there. The 0xAA sentinels
// around the store target show any byte a store writes by mistake.
function setup(words, { regs = {}, ram = {} } = {}) {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  rv32i(cpu);
  cpu.pc = PC;
  bus.ram.fill(0xaa, 0x1f0, 0x220);
  [].concat(words).forEach((word, i) => putWord(bus, 0x400 + 4 * i, word));
  for (const at in ram) bus.ram.set(ram[at], +at);
  for (let n = 1; n < 32; n++) cpu.regs[n] = 0x1000 + n;
  for (const n in regs) cpu.regs[n] = regs[n];
  return { bus, cpu, before: Int32Array.from(cpu.regs), ramBefore: Uint8Array.from(bus.ram) };
}

function firstDiff(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i;
  return -1;
}

// One load: rd holds `want`, every other register is untouched, x0 is zero,
// pc moved on by 4 and no RAM byte changed.
function load(word, want, { rd = 1, regs, ram } = {}) {
  const { cpu, bus, before, ramBefore } = setup(word, { regs, ram });
  const label = hex(word);
  cpu.step();
  assert.equal(cpu.regs[rd], want | 0, label + ' result');
  for (let n = 1; n < 32; n++) if (n !== rd) assert.equal(cpu.regs[n], before[n], label + ' clobbered x' + n);
  assert.equal(cpu.regs[0], 0, label + ' x0');
  assert.strictEqual(cpu.pc, PC + 4, label + ' pc');
  assert.strictEqual(firstDiff(bus.ram, ramBefore), -1, label + ' load wrote RAM');
}

// One store: no register changed, pc moved on by 4, and RAM differs from its
// previous contents only by `writes` (RAM offset -> bytes).
function store(word, writes, { regs, ram } = {}) {
  const { cpu, bus, before, ramBefore } = setup(word, { regs, ram });
  const label = hex(word), want = Uint8Array.from(ramBefore);
  for (const at in writes) want.set(writes[at], +at);
  cpu.step();
  assert.deepEqual(cpu.regs, before, label + ' registers changed');
  assert.strictEqual(cpu.pc, PC + 4, label + ' pc');
  const bad = firstDiff(bus.ram, want);
  assert.strictEqual(bad, -1, label + ' wrong RAM byte at offset ' + bad);
}

// A step that must throw `type` carrying `fields`, and then leave every
// register, pc and RAM byte as it was.
function fails(word, type, fields, { regs, ram } = {}) {
  const { cpu, bus, before, ramBefore } = setup(word, { regs, ram });
  const label = hex(word);
  assert.throws(() => cpu.step(), (e) => {
    assert.ok(e instanceof type, label + ' error type, got ' + e);
    for (const k in fields) assert.strictEqual(e[k], fields[k], label + ' error.' + k);
    return true;
  }, label + ' should throw');
  assert.deepEqual(cpu.regs, before, label + ' registers changed');
  assert.strictEqual(cpu.pc, PC, label + ' pc moved');
  assert.strictEqual(firstDiff(bus.ram, ramBefore), -1, label + ' RAM changed');
}

const busFault = (word, address, kind, opts) => fails(word, MemoryAccessError, { address, kind }, opts);
const illegal = (word, opts) => fails(word, IllegalInstructionError, { pc: PC, instruction: word }, opts);

// --- encoder anchor ---------------------------------------------------------

test('the test encoders reproduce seven words taken from the RISC-V bit layout', () => {
  assert.equal(ld(LW, 0), 0x00012083); // lw x1,0(x2)
  assert.equal(ld(LB, -1), 0xfff10083); // lb x1,-1(x2)
  assert.equal(ld(LBU, 0), 0x00014083); // lbu x1,0(x2)
  assert.equal(st(SW, 0, 1), 0x00112023); // sw x1,0(x2)
  assert.equal(st(SW, 12, 1), 0x00112623); // sw x1,12(x2)
  assert.equal(st(SB, -1), 0xfe310fa3); // sb x3,-1(x2)
  assert.equal(st(SH, 2016), 0x7e311023); // sh x3,2016(x2)
});

// --- loads: width and signedness --------------------------------------------

test('LB sign-extends and LBU zero-extends a byte', () => {
  const ram = { 0x100: [0x80, 0x7f, 0xff, 0x01, 0xaa] };
  for (const [off, lb, lbu] of [[0, -128, 0x80], [1, 0x7f, 0x7f], [2, -1, 0xff], [3, 1, 1]]) {
    load(ld(LB, off), lb, { regs: { 2: A }, ram });
    load(ld(LBU, off), lbu, { regs: { 2: A }, ram });
  }
});

test('LH sign-extends and LHU zero-extends a halfword', () => {
  const ram = { 0x100: [0x00, 0x80, 0xff, 0x7f, 0xff, 0xff, 0x34, 0x12, 0xaa, 0xaa] };
  for (const [off, lh, lhu] of [[0, 0xffff8000, 0x8000], [2, 0x7fff, 0x7fff], [4, -1, 0xffff], [6, 0x1234, 0x1234]]) {
    load(ld(LH, off), lh, { regs: { 2: A }, ram });
    load(ld(LHU, off), lhu, { regs: { 2: A }, ram });
  }
});

test('LW reads four bytes little-endian, including values with the top bit set', () => {
  const ram = { 0x100: [0x78, 0x56, 0x34, 0x12, 0x00, 0x00, 0x00, 0x80, 0xff, 0xff, 0xff, 0xff] };
  load(ld(LW, 0), 0x12345678, { regs: { 2: A }, ram });
  load(ld(LW, 4), 0x80000000, { regs: { 2: A }, ram });
  load(ld(LW, 8), -1, { regs: { 2: A }, ram });
});

test('load offsets are signed 12-bit, from -2048 to 2047', () => {
  const ram = { 0x100: [0x78, 0x56, 0x34, 0x12], 0x7ff: [0xe7] };
  load(ld(LW, -16), 0x12345678, { regs: { 2: A + 0x10 }, ram });
  load(ld(LHU, -2048), 0x5678, { regs: { 2: RAM_BASE + 0x900 }, ram });
  load(ld(LBU, 2047), 0xe7, { regs: { 2: RAM_BASE }, ram });
});

test('loads that end exactly at the end of RAM succeed', () => {
  const ram = { 0xffc: [0x12, 0x34, 0xfe, 0x80] };
  load(ld(LB, 0), -128, { regs: { 2: E - 1 }, ram });
  load(ld(LBU, 0), 0x80, { regs: { 2: E - 1 }, ram });
  load(ld(LH, 0), 0xffff80fe, { regs: { 2: E - 2 }, ram });
  load(ld(LHU, 0), 0x80fe, { regs: { 2: E - 2 }, ram });
  load(ld(LW, 0), 0x80fe3412, { regs: { 2: E - 4 }, ram });
});

// --- stores: S-immediate, width, truncation ---------------------------------

test('the S-type offset is rebuilt from imm[11:5] and imm[4:0], sign-extended from bit 31', () => {
  const rows = [[0, 0x800], [31, 0x81f], [2016, 0xfe0], [-2048, 0x000], [-1, 0x7ff], [2047, 0xfff]];
  for (const [off, at] of rows) store(st(SB, off), { [at]: [0x5a] }, { regs: { 2: B, 3: 0x5a } });
  // rs2 = x28 (0b11100) has bits 4:2 set while imm[4:0] = 0: any offset bit leaking in from rs2 moves the write.
  store(st(SB, 0, 28), { 0x200: [0x5a] }, { regs: { 2: C, 28: 0x5a } });
});

test('SB, SH and SW write only the low 1, 2 and 4 bytes of the value, little-endian', () => {
  const regs = { 2: C, 3: 0xf1e2d3c4 };
  store(st(SB, 0), { 0x200: [0xc4] }, { regs });
  store(st(SH, 0), { 0x200: [0xc4, 0xd3] }, { regs });
  store(st(SW, 0), { 0x200: [0xc4, 0xd3, 0xe2, 0xf1] }, { regs });
});

// --- endianness through the Bus ---------------------------------------------

test('a stored word reads back as the same bytes, halfword and word', () => {
  const program = [
    st(SW, 0), ld(LB, 0, 4), ld(LB, 1, 5), ld(LB, 2, 6), ld(LB, 3, 7), ld(LHU, 2, 8), ld(LW, 0, 9),
  ];
  const { cpu, bus, before } = setup(program, { regs: { 2: C, 3: 0x12345678 } });
  for (let i = 0; i < 7; i++) cpu.step();
  assert.deepEqual([...bus.ram.subarray(0x200, 0x204)], [0x78, 0x56, 0x34, 0x12]);
  const want = Int32Array.from(before);
  want.set([0x78, 0x56, 0x34, 0x12, 0x1234, 0x12345678], 4);
  assert.deepEqual(cpu.regs, want);
  assert.strictEqual(cpu.pc, RAM_BASE + 0x41c);
});

// --- misaligned accesses are allowed ----------------------------------------

test('misaligned loads work like aligned ones', () => {
  const ram = { 0x100: [0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99] };
  const rows = [[LW, 1, 0x55443322], [LW, 2, 0x66554433], [LW, 3, 0x77665544], [LH, 1, 0x3322], [LHU, 3, 0x5544], [LH, 7, 0xffff9988]];
  for (const [funct3, off, want] of rows) load(ld(funct3, off), want, { regs: { 2: A }, ram });
});

test('misaligned stores write the same bytes at the odd address and nothing else', () => {
  const regs = { 2: C, 3: 0xa1b2c3d4 };
  store(st(SW, 1), { 0x201: [0xd4, 0xc3, 0xb2, 0xa1] }, { regs });
  store(st(SW, 2), { 0x202: [0xd4, 0xc3, 0xb2, 0xa1] }, { regs });
  store(st(SH, 1), { 0x201: [0xd4, 0xc3] }, { regs });
});

// --- address wrap -----------------------------------------------------------

test('an address that wraps past the int32 sign boundary still lands in RAM', () => {
  load(ld(LBU, 0x101), 0xc3, { regs: { 2: 0x7fffffff }, ram: { 0x100: [0xc3] } });
  store(st(SB, 0x201), { 0x200: [0x1e] }, { regs: { 2: 0x7fffffff, 3: 0x1e } });
});

test('an address that wraps outside RAM faults with the wrapped unsigned address', () => {
  const regs = { 1: 0x5a5a5a5a };
  busFault(ld(LB, -1), 0x7fffffff, 'load', { regs: { ...regs, 2: 0x80000000 } });
  busFault(ld(LB, 1), 0, 'load', { regs: { ...regs, 2: -1 } });
  busFault(ld(LW, -2048, 1, 0), 0xfffff800, 'load', { regs });
});

// --- Bus faults -------------------------------------------------------------

test('a load that runs off the end of RAM faults and leaves rd alone', () => {
  const regs = { 1: 0x5a5a5a5a };
  busFault(ld(LW, 0), E - 2, 'load', { regs: { ...regs, 2: E - 2 } });
  busFault(ld(LBU, 0), E, 'load', { regs: { ...regs, 2: E } });
});

test('a store that runs off the end of RAM faults and writes no byte', () => {
  const ram = { 0xff8: Array(8).fill(0xaa) };
  busFault(st(SW, 0), E - 2, 'store', { regs: { 2: E - 2, 3: -1 }, ram });
  busFault(st(SH, 1), E - 1, 'store', { regs: { 2: E - 2, 3: -1 }, ram });
});

// --- rd = x0 ----------------------------------------------------------------

test('a load into x0 succeeds and changes nothing', () => {
  load(ld(LW, 0, 0), 0, { rd: 0, regs: { 2: A }, ram: { 0x100: [0x78, 0x56, 0x34, 0x12] } });
});

test('a load into x0 still faults when the address is bad', () => {
  busFault(ld(LB, 0, 0), 0, 'load', { regs: { 2: 0 } });
});

// --- register fields --------------------------------------------------------

test('register fields reach x31, x17, x2 and x28/x29 and no other register changes', () => {
  const ram = { 0x100: [0x78, 0x56, 0x34, 0x12] };
  load(ld(LW, 0, 31, 30), 0x12345678, { rd: 31, regs: { 30: A }, ram });
  load(ld(LBU, 3, 17, 16), 0x12, { rd: 17, regs: { 16: A }, ram });
  load(ld(LW, 0, 2, 2), 0x12345678, { rd: 2, regs: { 2: A }, ram });
  store(st(SW, -4, 29, 28), { 0x200: [0x0d, 0xf0, 0xad, 0x0b] }, { regs: { 28: C + 4, 29: 0x0badf00d } });
});

// --- illegal encodings ------------------------------------------------------

test('LOAD funct3 3, 6 and 7 are illegal and never reach memory', () => {
  const regs = { 1: 0x5a5a5a5a, 2: A };
  for (const funct3 of [3, 6, 7]) illegal(ld(funct3, 0), { regs });
  illegal(ld(6, -1), { regs: { ...regs, 2: A + 1 } });
  illegal(ld(3, 0), { regs: { ...regs, 2: 0 } });
});

test('STORE funct3 3 to 7 are illegal and write nothing', () => {
  const regs = { 2: C, 3: -1 };
  for (const funct3 of [3, 4, 5, 6, 7]) illegal(S(0, 3, 2, funct3, STORE), { regs });
  illegal(S(-1, 3, 2, 4, STORE), { regs: { ...regs, 2: C + 1 } });
  illegal(S(0, 3, 2, 5, STORE), { regs: { ...regs, 2: 0 } });
});
