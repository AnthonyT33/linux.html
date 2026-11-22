// Tests for emulator/rv32i.js: RV32I control flow, JAL, JALR and the six conditional branches.
//
// Two formats are new here (I-type is the one JALR shares with the ALU and loads):
//
//   B-type  imm[12|10:5] rs2[24:20] rs1[19:15] funct3[14:12] imm[4:1|11]  opcode  (BRANCH 0x63)
//   J-type  imm[20|10:1|11|19:12]                            rd[11:7]     opcode  (JAL    0x6F)
//
// The immediates look shuffled, but the sign is always bit 31 and most bits sit
// where the S and I formats keep theirs, so the hardware's immediate selection
// stays small. Both are pc-relative and even (bit 0 is not stored, because
// targets are 2-aligned), so a branch reaches +-4 KiB and a JAL +-1 MiB. A
// decoder that reads them like an I or S immediate is only caught by rows that
// set the scrambled bits one at a time, which is what the "each bit" tests do.
//
// JAL rd,off is a call when rd = ra (x1) and the plain jump `j` when rd = x0:
// it stores pc + 4 in rd and moves pc by off. JALR rd,imm(rs1) is the return
// (`jalr x0,0(ra)`) and the indirect jump: its target is rs1 + imm with bit 0
// cleared, read from the OLD rs1, so rd == rs1 works. A branch not taken goes to
// pc + 4. Targets and links wrap modulo 2^32. There is no alignment trap yet
// (Milestones 3 and 7 revisit it): a 2-aligned target inside RAM just runs.
//
// Every case builds a real Bus and Cpu, writes the instruction into RAM (the wrap
// rows map two small devices through Bus.addDevice), steps once or a few times,
// and checks pc and every register. Expected values come from the RISC-V manual
// and the tables in each case, not from redoing the arithmetic in the emulator.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu, IllegalInstructionError } from '../emulator/cpu.js';
import { Bus, MemoryAccessError, RAM_BASE, hex } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';

// --- encoders ---------------------------------------------------------------

const OP_IMM = 0x13, BRANCH = 0x63, JALR_OP = 0x67, JAL_OP = 0x6f;
const BEQ = 0, BNE = 1, BLT = 4, BGE = 5, BLTU = 6, BGEU = 7; // BRANCH funct3

// `>>> 0` keeps the word unsigned, the form step() hands to handlers.
const I = (imm, rs1, funct3, rd, opcode) =>
  ((imm & 0xfff) << 20 | rs1 << 15 | funct3 << 12 | rd << 7 | opcode) >>> 0;
const B = (imm, rs2, rs1, funct3) =>
  ((imm >> 12 & 1) << 31 | (imm >> 5 & 0x3f) << 25 | rs2 << 20 | rs1 << 15 | funct3 << 12 |
    (imm >> 1 & 0xf) << 8 | (imm >> 11 & 1) << 7 | BRANCH) >>> 0;
const J = (imm, rd) =>
  ((imm >> 20 & 1) << 31 | (imm >> 1 & 0x3ff) << 21 | (imm >> 11 & 1) << 20 |
    (imm >> 12 & 0xff) << 12 | rd << 7 | JAL_OP) >>> 0;

// Defaults match the spec harness: rd = x1, rs1 = x2, rs2 = x3.
const jal = (off, rd = 1) => J(off, rd);
const jalr = (imm, rs1 = 2, rd = 1) => I(imm, rs1, 0, rd, JALR_OP);
const br = (funct3, off = 16, rs1 = 2, rs2 = 3) => B(off, rs2, rs1, funct3);
const addi = (rd, rs1, imm) => I(imm, rs1, 0, rd, OP_IMM);

// --- harness ----------------------------------------------------------------

const PC = RAM_BASE + 0x400;
const E = RAM_BASE + 0x1000; // end of the 4096-byte RAM

function putWord(bus, at, word) {
  bus.ram.set([word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff], at);
}

// `words` is one word or a program placed at PC. `regs` maps register number to
// value (assigning into the Int32Array wraps 0x80000000 to the int32 it really holds).
function setup(words, { regs = {} } = {}) {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  rv32i(cpu);
  cpu.pc = PC;
  [].concat(words).forEach((word, i) => putWord(bus, 0x400 + 4 * i, word));
  for (let n = 1; n < 32; n++) cpu.regs[n] = 0x1000 + n;
  for (const n in regs) cpu.regs[n] = regs[n];
  return { bus, cpu, before: Int32Array.from(cpu.regs) };
}

// pc is `want` (strictly, so unsigned), the registers named in `links` hold
// them as int32, every other register keeps its value and x0 is zero.
function verify(cpu, before, label, want, links = {}) {
  assert.strictEqual(cpu.pc, want, label + ' pc ' + hex(cpu.pc) + ' want ' + hex(want));
  for (let n = 0; n < 32; n++) {
    const expected = n in links ? links[n] | 0 : n ? before[n] : 0;
    assert.equal(cpu.regs[n], expected, label + ' x' + n);
  }
}

// One step of `word`, then verify.
function run(word, want, { regs, links } = {}) {
  const { cpu, before } = setup(word, { regs });
  const label = hex(word);
  cpu.step();
  verify(cpu, before, label, want, links);
}

// Both instructions of a branch pair from the same preset: `taken` says whether
// `first` is taken, and `second` must do the opposite.
function pair(first, second, rows) {
  for (const [x2, x3, taken] of rows) {
    const regs = { 2: x2, 3: x3 };
    run(br(first), taken ? PC + 16 : PC + 4, { regs });
    run(br(second), taken ? PC + 4 : PC + 16, { regs });
  }
}

// A step that must throw `type` carrying `fields`, and then leave every
// register and pc as it was.
function fails(word, type, fields, { regs } = {}) {
  const { cpu, before } = setup(word, { regs });
  const label = hex(word);
  assert.throws(() => cpu.step(), (e) => {
    assert.ok(e instanceof type, label + ' error type, got ' + e);
    for (const k in fields) assert.strictEqual(e[k], fields[k], label + ' error.' + k);
    return true;
  }, label + ' should throw');
  assert.deepEqual(cpu.regs, before, label + ' registers changed');
  assert.strictEqual(cpu.pc, PC, label + ' pc moved');
}

const illegal = (word, opts) => fails(word, IllegalInstructionError, { pc: PC, instruction: word }, opts);

// --- encoder anchor ---------------------------------------------------------

test('the test encoders reproduce eleven words taken from the RISC-V bit layout', () => {
  assert.equal(jal(8), 0x008000ef); // jal x1,8
  assert.equal(jal(0, 0), 0x0000006f); // jal x0,0
  assert.equal(jal(-4, 0), 0xffdff06f); // jal x0,-4
  assert.equal(jal(2048, 0), 0x0010006f); // jal x0,2048
  assert.equal(jal(4096, 0), 0x0000106f); // jal x0,4096
  assert.equal(jalr(0, 1, 0), 0x00008067); // jalr x0,0(x1)
  assert.equal(jalr(-4), 0xffc100e7); // jalr x1,-4(x2)
  assert.equal(B(-4, 0, 5, BNE), 0xfe029ee3); // bne x5,x0,-4
  assert.equal(br(BEQ), 0x00310863); // beq x2,x3,16
  assert.equal(br(BLTU, 2048), 0x003160e3); // bltu x2,x3,2048
  assert.equal(br(BGE, -4096), 0x80315063); // bge x2,x3,-4096
});

// --- branch decisions -------------------------------------------------------

test('BEQ takes the branch on equal registers and BNE on unequal ones', () => {
  pair(BEQ, BNE, [
    [5, 5, true],
    [5, 6, false],
    [0, 0x80000000, false],
    [-1, -1, true],
    [0x80000000, 0x80000000, true],
  ]);
});

test('BLT and BGE compare as signed numbers', () => {
  pair(BLT, BGE, [
    [5, 6, true],
    [6, 5, false],
    [5, 5, false],
    [-1, 1, true],
    [1, -1, false],
    [0x80000000, 0x7fffffff, true],
    [0x7fffffff, 0x80000000, false],
    [0x80000000, -1, true],
  ]);
});

test('BLTU and BGEU compare as unsigned numbers', () => {
  pair(BLTU, BGEU, [
    [5, 6, true],
    [6, 5, false],
    [5, 5, false],
    [-1, 1, false],
    [1, -1, true],
    [0x80000000, 0x7fffffff, false],
    [0x7fffffff, 0x80000000, true],
    [0x80000000, -1, true],
    [-1, -1, false],
  ]);
});

// --- branch targets and the B immediate -------------------------------------

test('a taken branch lands at pc plus the offset: forward, backward, onto itself, and at both ends of the range', () => {
  const regs = { 2: 5, 3: 5 };
  run(br(BEQ, 16), PC + 16, { regs });
  run(br(BEQ, -16), PC - 16, { regs });
  run(br(BEQ, 4094), 0x800013fe, { regs });
  run(br(BEQ, -4096), 0x7ffff400, { regs });
  const { cpu, before } = setup(br(BEQ, 0), { regs });
  cpu.step();
  cpu.step();
  verify(cpu, before, 'beq 0 twice', PC);
  run(br(BNE, -4096), PC + 4, { regs });
  run(br(BNE, 16), PC + 4, { regs });
});

test('every bit of the B immediate lands where the layout puts it', () => {
  const offs = [2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, -4096, -2];
  for (const off of offs) run(B(off, 0, 0, BEQ), PC + off);
});

// --- JAL --------------------------------------------------------------------

test('JAL jumps by the J offset and links pc + 4 into rd', () => {
  run(jal(8), PC + 8, { links: { 1: PC + 4 } });
  run(jal(-8), PC - 8, { links: { 1: PC + 4 } });
  run(jal(0x100, 0), PC + 0x100);
  run(jal(0, 5), PC, { links: { 5: PC + 4 } });
  run(jal(4), PC + 4, { links: { 1: PC + 4 } });
  run(jal(0xffffe), 0x801003fe, { links: { 1: PC + 4 } });
  run(jal(-0x100000), 0x7ff00400, { links: { 1: PC + 4 } });
  run(jal(0x7000, 0), PC + 0x7000);
  run(jal(0x3000, 0), PC + 0x3000);
  run(jal(0x5000, 0), PC + 0x5000);
  run(jal(0x6000, 0), PC + 0x6000);
});

test('every bit of the J immediate lands where the layout puts it, and none of them makes JAL illegal', () => {
  const offs = [-0x100000, -2];
  for (let k = 1; k < 20; k++) offs.push(2 ** k);
  for (const off of offs) run(J(off, 0), PC + off);
});

// --- JALR -------------------------------------------------------------------

test('JALR jumps to rs1 plus the I offset and links pc + 4', () => {
  run(jalr(0), 0x80000600, { regs: { 2: RAM_BASE + 0x600 }, links: { 1: PC + 4 } });
  run(jalr(-2048), 0x80000100, { regs: { 2: RAM_BASE + 0x900 }, links: { 1: PC + 4 } });
  run(jalr(2047), 0x800007fe, { regs: { 2: RAM_BASE }, links: { 1: PC + 4 } });
  run(jalr(0x100, 0), 0x100, { links: { 1: PC + 4 } });
  run(jalr(0, 1, 0), 0x80000500, { regs: { 1: RAM_BASE + 0x500 } });
});

test('JALR reads rs1 before it writes the link when rd is rs1', () => {
  run(jalr(0, 1, 1), 0x80000600, { regs: { 1: RAM_BASE + 0x600 }, links: { 1: PC + 4 } });
  run(jalr(8, 5, 5), 0x80000708, { regs: { 5: RAM_BASE + 0x700 }, links: { 5: PC + 4 } });
  run(jalr(1, 31, 31), 0x80000600, { regs: { 31: RAM_BASE + 0x600 }, links: { 31: PC + 4 } });
});

test('JALR clears bit 0 of the sum and only that bit', () => {
  const rows = [
    [RAM_BASE + 0x500, 1, 0x80000500],
    [RAM_BASE + 0x501, 0, 0x80000500],
    [RAM_BASE + 0x501, 1, 0x80000502],
    [RAM_BASE + 0x503, 0, 0x80000502],
  ];
  for (const [x2, imm, want] of rows) run(jalr(imm), want, { regs: { 2: x2 }, links: { 1: PC + 4 } });
});

// --- wrap -------------------------------------------------------------------

test('targets and links wrap modulo 2^32 at both ends of the address space', () => {
  const LO = new Uint8Array(4096), HI = new Uint8Array(4096);
  const dev = (bytes) => ({
    load(offset, size) { let v = 0; while (size--) v = v * 256 + bytes[offset + size]; return v; },
    store() {},
  });
  function wrapCpu(pc, ...words) {
    LO.fill(0);
    HI.fill(0);
    const bus = new Bus(4096);
    bus.addDevice(0x00000000, 4096, dev(LO));
    bus.addDevice(0xfffff000, 4096, dev(HI));
    const cpu = new Cpu(bus);
    rv32i(cpu);
    cpu.pc = pc;
    words.forEach(([at, word]) => {
      const bytes = at >>> 0 >= 0xfffff000 ? HI : LO;
      bytes.set([word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff], at & 0xfff);
    });
    for (let n = 1; n < 32; n++) cpu.regs[n] = 0x1000 + n;
    return cpu;
  }

  let cpu = wrapCpu(0xfffffffc, [0xfffffffc, jal(8)]);
  let before = Int32Array.from(cpu.regs);
  cpu.step();
  verify(cpu, before, 'jal over the top', 4, { 1: 0 });

  cpu = wrapCpu(0xfffffffc, [0xfffffffc, jalr(0)]);
  cpu.regs[2] = RAM_BASE + 0x100;
  before = Int32Array.from(cpu.regs);
  cpu.step();
  verify(cpu, before, 'jalr over the top', 0x80000100, { 1: 0 });

  cpu = wrapCpu(0, [0, B(-8, 0, 0, BEQ)]);
  before = Int32Array.from(cpu.regs);
  cpu.step();
  verify(cpu, before, 'beq below zero', 0xfffffff8);

  cpu = wrapCpu(0, [0, jal(-4, 0)], [0xfffffffc, jal(8, 0)]);
  before = Int32Array.from(cpu.regs);
  cpu.step();
  verify(cpu, before, 'jal below zero', 0xfffffffc);
  cpu.step();
  verify(cpu, before, 'jal back over the top', 4);
});

test('JALR adds its offset to rs1 with 32-bit wrap', () => {
  run(jalr(1), 0x80000000, { regs: { 2: 0x7fffffff }, links: { 1: PC + 4 } });
  run(jalr(0x401), 0x400, { regs: { 2: -1 }, links: { 1: PC + 4 } });
  run(jalr(-1), 0x7ffffffe, { regs: { 2: 0x80000000 }, links: { 1: PC + 4 } });
});

// --- after the jump ---------------------------------------------------------

test('the step after a jump faults at the target and leaves pc on it', () => {
  const rows = [
    [jal(0x100, 0), {}, PC + 0x100, IllegalInstructionError, { pc: PC + 0x100, instruction: 0 }],
    [jalr(0, 2, 0), { 2: 0 }, 0, MemoryAccessError, { address: 0, kind: 'load' }],
    [jalr(0, 2, 0), { 2: E - 2 }, E - 2, MemoryAccessError, { address: E - 2 }],
    [br(BEQ, -2048, 0, 0), {}, 0x7ffffc00, MemoryAccessError, { address: 0x7ffffc00 }],
  ];
  for (const [word, regs, target, type, fields] of rows) {
    const { cpu } = setup(word, { regs });
    const label = hex(word);
    cpu.step();
    assert.strictEqual(cpu.pc, target, label + ' target');
    const after = Int32Array.from(cpu.regs);
    assert.throws(() => cpu.step(), (e) => {
      assert.ok(e instanceof type, label + ' error type, got ' + e);
      for (const k in fields) assert.strictEqual(e[k], fields[k], label + ' error.' + k);
      return true;
    }, label + ' second step should throw');
    assert.strictEqual(cpu.pc, target, label + ' pc after the fault');
    assert.deepEqual(cpu.regs, after, label + ' registers changed by the fault');
  }
});

test('a jump to a 2-aligned address inside RAM runs the word found there', () => {
  const { bus, cpu } = setup(jalr(0, 2, 0), { regs: { 2: RAM_BASE + 0x503 } });
  putWord(bus, 0x502, addi(5, 0, 7));
  cpu.step();
  assert.strictEqual(cpu.pc, 0x80000502);
  cpu.step();
  assert.equal(cpu.regs[5], 7);
  assert.strictEqual(cpu.pc, 0x80000506);
});

// --- programs ---------------------------------------------------------------

test('a backward BNE loop counts a register down and falls through', () => {
  const { cpu } = setup([addi(5, 0, 3), addi(5, 5, -1), B(-4, 0, 5, BNE), addi(6, 0, 7)]);
  for (let i = 0; i < 3; i++) cpu.step();
  assert.strictEqual(cpu.pc, PC + 4);
  for (let i = 0; i < 5; i++) cpu.step();
  assert.equal(cpu.regs[5], 0);
  assert.equal(cpu.regs[6], 7);
  assert.strictEqual(cpu.pc, PC + 16);
});

test('JAL calls a subroutine and JALR returns through the link register', () => {
  const { cpu } = setup([jal(12), addi(6, 0, 9), jal(0, 0), addi(5, 0, 5), jalr(0, 1, 0)]);
  for (let i = 0; i < 6; i++) cpu.step();
  assert.equal(cpu.regs[1], PC + 4 | 0);
  assert.equal(cpu.regs[5], 5);
  assert.equal(cpu.regs[6], 9);
  assert.strictEqual(cpu.pc, PC + 8);
});

// --- register fields --------------------------------------------------------

test('the high register numbers work in every position', () => {
  run(jal(8, 31), PC + 8, { links: { 31: PC + 4 } });
  run(jalr(0, 30, 17), 0x80000600, { regs: { 30: RAM_BASE + 0x600 }, links: { 17: PC + 4 } });
  run(br(BLT, 16, 29, 28), PC + 16, { regs: { 29: -1, 28: 0 } });
  run(br(BLTU, 16, 29, 28), PC + 4, { regs: { 29: -1, 28: 0 } });
  run(br(BEQ, 8, 2, 20), PC + 8, { regs: { 2: 9, 20: 9 } });
});

// --- illegal encodings ------------------------------------------------------

test('BRANCH funct3 2 and 3 are reserved and throw before anything changes', () => {
  illegal(br(2), { regs: { 2: 5, 3: 5 } });
  illegal(br(3), { regs: { 2: 5, 3: 5 } });
  illegal(br(2, -16), { regs: { 2: 5, 3: 5 } });
  illegal(br(3), { regs: { 2: -1, 3: 1 } });
});

test('JALR with a funct3 other than 0 is reserved and throws before anything changes', () => {
  const regs = { 1: 0x5a5a5a5a, 2: RAM_BASE + 0x600 };
  for (let f3 = 1; f3 < 8; f3++) illegal(I(0, 2, f3, 1, JALR_OP), { regs });
  illegal(I(-4, 2, 4, 1, JALR_OP), { regs });
  illegal(I(0, 2, 1, 2, JALR_OP), { regs });
});

test('opcode 0x6B, between JALR and JAL, stays illegal', () => {
  illegal(0x0000006b);
  illegal(0x0000706b);
});
