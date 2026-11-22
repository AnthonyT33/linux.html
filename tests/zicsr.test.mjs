// Tests for the Zicsr instructions CSRRW, CSRRS, CSRRC, CSRRWI, CSRRSI and CSRRCI,
// which emulator/rv32i.js registers in its SYSTEM (0x73) handler (issue #25).
//
// A CSR (control and status register) is a 32-bit register outside the 32 general
// ones, named by a 12-bit number. The instruction reads the old value into rd and
// writes a new one:
//
//   funct3  1 CSRRW   new = src          5 CSRRWI   src is the 5-bit rs1 field itself
//           2 CSRRS   new = old | src    6 CSRRSI   (zero-extended), not a register
//           3 CSRRC   new = old & ~src   7 CSRRCI
//
// CSRRS and CSRRC with an rs1 *field* of 0 do not write at all, even if some other
// register holds 0 or the immediate is 0. That is how `csrr` reads a read-only CSR
// without a fault. CSRRW always writes, so it faults on a read-only CSR (number bits
// 11:10 are 3). A number the table does not implement is illegal even to read.
//
// Writes are masked per CSR (WARL: write any, read what the hardware keeps). The
// stored value is (old & ~mask) | (new & mask), so bits outside the mask keep their
// value, for example a device's pending bit in mip.
//
// The CSR file is cpu.c, an Int32Array indexed by CSR number, one per Cpu. The host
// writes it directly and unmasked, so tests preset it that way.
//
// Every case runs from the spec preset: x1..x31 hold 0x1000 + n and pc = PC. The
// step check proves rd and the named CSRs changed and nothing else did. Expected
// values are worked out by hand and written as hex, not recomputed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu, IllegalInstructionError } from '../emulator/cpu.js';
import { Bus, RAM_BASE, hex } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';

const PC = RAM_BASE + 0x400;
const CSRRW = 1, CSRRS = 2, CSRRC = 3, CSRRWI = 5, CSRRSI = 6, CSRRCI = 7; // funct3
const MSTATUS = 0x300, MISA = 0x301, MIE = 0x304, MTVEC = 0x305, MSCRATCH = 0x340, MEPC = 0x341,
  MCAUSE = 0x342, MTVAL = 0x343, MIP = 0x344, MVENDORID = 0xf11, MARCHID = 0xf12, MIMPID = 0xf13, MHARTID = 0xf14;
const TABLE = [MSTATUS, MISA, MIE, MTVEC, MSCRATCH, MEPC, MCAUSE, MTVAL, MIP, MVENDORID, MARCHID, MIMPID, MHARTID];

const csr = (f3, rd, rs1, n) => (n << 20 | rs1 << 15 | f3 << 12 | rd << 7 | 0x73) >>> 0;

function setup(words, { regs = {}, c = {} } = {}) {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  rv32i(cpu);
  cpu.pc = PC;
  [].concat(words).forEach((word, i) => bus.ram.set([word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff], 0x400 + 4 * i));
  for (let n = 1; n < 32; n++) cpu.regs[n] = 0x1000 + n;
  for (const n in regs) cpu.regs[n] = regs[n];
  for (const n in c) cpu.c[n] = c[n];
  return { cpu, before: Int32Array.from(cpu.regs), cBefore: Int32Array.from(cpu.c) };
}

const changedCsrs = (cpu, want) => [...cpu.c.keys()].filter((n) => cpu.c[n] !== want[n]).map((n) => '0x' + n.toString(16) + '=0x' + (cpu.c[n] >>> 0).toString(16));

// rd holds `want` (rd = 0: no register changes), only the CSRs in `after` differ from
// the preset, x0 is 0 and pc moved on by 4.
function check(word, { rd = 6, want = 0, regs, c, after = {}, label = '' } = {}) {
  const { cpu, before, cBefore } = setup(word, { regs, c });
  const tag = hex(word) + ' ' + label;
  cpu.step();
  if (rd) assert.equal(cpu.regs[rd], want | 0, tag + ' rd 0x' + (cpu.regs[rd] >>> 0).toString(16));
  for (let n = 1; n < 32; n++) if (n !== rd) assert.equal(cpu.regs[n], before[n], tag + ' clobbered x' + n);
  assert.equal(cpu.regs[0], 0, tag + ' x0');
  assert.strictEqual(cpu.pc, PC + 4, tag + ' pc');
  for (const n in after) cBefore[n] = after[n];
  assert.deepEqual(changedCsrs(cpu, cBefore), [], tag + ' CSR file');
}

function checkIllegal(word, { regs, c } = {}) {
  const { cpu, before, cBefore } = setup(word, { regs, c });
  const tag = hex(word);
  assert.throws(() => cpu.step(), (e) => {
    assert.ok(e instanceof IllegalInstructionError, tag + ' error type, got ' + e);
    assert.strictEqual(e.pc, PC, tag + ' error pc');
    assert.strictEqual(e.instruction, word, tag + ' error word');
    return true;
  }, tag + ' should be illegal');
  assert.deepEqual(cpu.regs, before, tag + ' registers changed');
  assert.strictEqual(cpu.pc, PC, tag + ' pc moved');
  assert.deepEqual(changedCsrs(cpu, cBefore), [], tag + ' CSR file changed');
}

// Writes x5 to the CSR with CSRRW, then reads it back with csrr x6.
function writeThenRead(n, x5) {
  const { cpu } = setup([csr(CSRRW, 0, 5, n), csr(CSRRS, 6, 0, n)], { regs: { 5: x5 } });
  cpu.step();
  cpu.step();
  return cpu.regs[6] >>> 0;
}

// --- encoder and reset ---------------------------------------------------------

test('the CSR encoder reproduces three words taken from the RISC-V bit layout', () => {
  assert.equal(csr(CSRRS, 10, 0, MHARTID), 0xf1402573); // csrr a0,mhartid
  assert.equal(csr(CSRRW, 0, 5, MTVEC), 0x30529073); // csrw mtvec,t0
  assert.equal(csr(CSRRWI, 6, 5, MSCRATCH), 0x3402d373); // csrrwi x6,mscratch,5
});

test('a fresh Cpu reads 0 from every implemented CSR except misa, which reads 0x40001101 (RV32 with A, I and M)', () => {
  for (const n of TABLE) {
    const want = n === MISA ? 0x40001101 : 0;
    const { cpu } = setup(csr(CSRRS, 6, 0, n));
    cpu.step();
    assert.equal(cpu.regs[6] >>> 0, want, 'csr 0x' + n.toString(16));
    assert.equal(cpu.regs[6], cpu.c[n], 'x6 equals cpu.c[0x' + n.toString(16) + ']');
  }
});

test('each Cpu has its own CSR file: csrw mscratch on one leaves a second Cpu reading 0', () => {
  const a = setup(csr(CSRRW, 0, 5, MSCRATCH)), b = setup(csr(CSRRS, 6, 0, MSCRATCH));
  a.cpu.step();
  b.cpu.step();
  assert.equal(a.cpu.c[MSCRATCH], 0x1005);
  assert.equal(b.cpu.regs[6], 0);
});

// --- read-modify-write ---------------------------------------------------------

test('the six ops give the old value to rd and combine mscratch with rs1 or the 5-bit immediate as their funct3 says', () => {
  const rows = [ // [label, word, mscratch after]; mscratch starts 0x0F0F and x5 = 0x1005
    ['csrrw x5', csr(CSRRW, 6, 5, MSCRATCH), 0x1005],
    ['csrrs x5', csr(CSRRS, 6, 5, MSCRATCH), 0x1f0f],
    ['csrrc x5', csr(CSRRC, 6, 5, MSCRATCH), 0x0f0a],
    ['csrrwi 5', csr(CSRRWI, 6, 5, MSCRATCH), 5],
    ['csrrsi 0x10', csr(CSRRSI, 6, 0x10, MSCRATCH), 0x0f1f],
    ['csrrsi 31', csr(CSRRSI, 6, 31, MSCRATCH), 0x0f1f],
    ['csrrci 3', csr(CSRRCI, 6, 3, MSCRATCH), 0x0f0c],
    ['csrrw with rs1 = x0', csr(CSRRW, 6, 0, MSCRATCH), 0],
    ['csrrwi 0', csr(CSRRWI, 6, 0, MSCRATCH), 0],
  ];
  for (const [label, word, mscratch] of rows) check(word, { want: 0x0f0f, c: { [MSCRATCH]: 0x0f0f }, after: { [MSCRATCH]: mscratch }, label });
  check(csr(CSRRCI, 6, 3, MSCRATCH), { want: -1, c: { [MSCRATCH]: -1 }, after: { [MSCRATCH]: 0xfffffffc }, label: 'csrrci 3 on all ones' });
  check(csr(CSRRW, 6, 5, MSCRATCH), { want: 0x80000001, c: { [MSCRATCH]: 0x80000001 }, after: { [MSCRATCH]: 0x1005 }, label: 'csrrw reads bit 31 as a negative int32' });
});

test('rd may equal rs1 (the source is read first) and rd = x0 still writes the CSR but changes no register', () => {
  check(csr(CSRRW, 5, 5, MSCRATCH), { rd: 5, want: 0x0f0f, c: { [MSCRATCH]: 0x0f0f }, after: { [MSCRATCH]: 0x1005 }, label: 'csrrw x5,mscratch,x5' });
  check(csr(CSRRW, 0, 5, MSCRATCH), { rd: 0, c: { [MSCRATCH]: 0x0f0f }, after: { [MSCRATCH]: 0x1005 }, label: 'csrrw x0,mscratch,x5' });
});

// --- the no-write forms and read-only CSRs -------------------------------------

test('csrrs, csrrc, csrrsi and csrrci with an rs1 field of 0 read without writing, on a read-only CSR too', () => {
  for (const [n, value] of [[MHARTID, 7], [MSCRATCH, 0x0f0f]]) {
    for (const f3 of [CSRRS, CSRRC, CSRRSI, CSRRCI]) check(csr(f3, 6, 0, n), { want: value, c: { [n]: value }, label: 'f3 ' + f3 + ' csr 0x' + n.toString(16) });
  }
});

test('a write to a read-only CSR is illegal, and the write forms are decided by the rs1 field, not by its value', () => {
  const words = [
    csr(CSRRW, 6, 0, MHARTID), 0xf1401073, csr(CSRRWI, 6, 0, MHARTID), // csrrw x6,x0 ; csrrw x0,x0 ; csrrwi 0
    csr(CSRRS, 6, 5, MHARTID), csr(CSRRC, 6, 5, MHARTID), // x5 = 0 below: the field is nonzero, so they write
    csr(CSRRSI, 6, 1, MHARTID), csr(CSRRCI, 6, 1, MHARTID),
  ];
  assert.equal(words[1], csr(CSRRW, 0, 0, MHARTID));
  for (const word of words) checkIllegal(word, { regs: { 5: 0 } });
  for (const n of [MVENDORID, MARCHID, MIMPID]) checkIllegal(csr(CSRRW, 6, 5, n));
});

// --- masks ---------------------------------------------------------------------

test('writing all ones keeps only the writable bits of each CSR, misa ignores the write without a fault, and mtvec drops its low two bits', () => {
  const rows = [ // [csr, value read back after writing 0xFFFFFFFF]
    [MSTATUS, 0x1888], [MISA, 0x40001101], [MIE, 0x888], [MTVEC, 0xfffffffc], [MEPC, 0xfffffffc],
    [MSCRATCH, 0xffffffff], [MCAUSE, 0xffffffff], [MTVAL, 0xffffffff], [MIP, 0],
  ];
  for (const [n, want] of rows) assert.equal(writeThenRead(n, -1), want, 'csr 0x' + n.toString(16));
  assert.equal(writeThenRead(MTVEC, 0x80000003), 0x80000000);
  check(csr(CSRRSI, 6, 31, MIE), { want: 0, after: { [MIE]: 8 }, label: 'csrrsi 31 on mie' });
});

test('a masked write keeps the bits outside the mask: a device mip bit and a high mstatus bit survive', () => {
  check(csr(CSRRW, 6, 0, MIP), { want: 0x880, c: { [MIP]: 0x880 }, after: { [MIP]: 0x880 }, label: 'csrrw x6,mip,x0' });
  check(csr(CSRRW, 6, 5, MSTATUS), { want: 0x80000000, regs: { 5: 8 }, c: { [MSTATUS]: 0x80000000 }, after: { [MSTATUS]: 0x80000008 }, label: 'set MIE' });
  check(csr(CSRRC, 6, 5, MSTATUS), { want: 0x80000008, regs: { 5: -1 }, c: { [MSTATUS]: 0x80000008 }, after: { [MSTATUS]: 0x80000000 }, label: 'clear all' });
});

// --- unimplemented CSRs and reserved funct3 ------------------------------------

test('reading a CSR number outside the table is illegal, as are csrw satp and unimp', () => {
  const absent = [0x000, 0x001, 0x003, 0x100, 0x105, 0x180, 0x302, 0x303, 0x306, 0x33f, 0x345, 0x3a0, 0x3b0, 0x744, 0x7b0, 0x7c0,
    0xb00, 0xc00, 0xc01, 0xc02, 0xf10, 0xf15, 0xfff];
  for (const n of absent) checkIllegal(csr(CSRRS, 6, 0, n));
  checkIllegal(csr(CSRRW, 0, 5, 0x180));
  checkIllegal(0xc0001073);
});

test('funct3 4 is reserved: a SYSTEM word with a valid CSR number and rs1 = x5 is illegal', () => {
  checkIllegal(0x3402c073);
});
