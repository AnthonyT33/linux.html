// Tests for traps, interrupts and privilege modes (issue #26): emulator/cpu.js step()
// and the SYSTEM handler in emulator/rv32i.js.
//
// A trap is how the CPU hands control to software when it cannot or should not carry
// on: an illegal instruction, an ECALL, a bus fault, or an interrupt. Entry saves the
// pc in mepc, the reason in mcause and an extra value in mtval, pushes the interrupt
// and privilege state in mstatus (MPIE = MIE, MIE = 0, MPP = p), switches to machine
// mode (p = 3) and jumps to mtvec. MRET undoes the mstatus push and returns to mepc.
// Privilege p is 3 for machine mode and 0 for user mode.
//
// Every case builds a real Bus and Cpu, writes words into RAM and runs cpu.step().
// trap-check.mjs holds the shared check of what a trapping step leaves behind.
// Words and mstatus values are written as hex worked out from the RISC-V manual.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu } from '../emulator/cpu.js';
import { Bus, RAM_BASE } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';
import { V, MSTATUS, MIE, MEPC, MCAUSE, MIP, arm, snapshot, expectTrap } from './trap-check.mjs';

const PC = RAM_BASE + 0x400;
const E = RAM_BASE + 0x1000; // end of the 4096-byte RAM
const MISA = 0x301, MSCRATCH = 0x340;
const ECALL = 0x00000073, EBREAK = 0x00100073, MRET = 0x30200073, WFI = 0x10500073;
const ADDI_X6_1 = 0x00100313;
const CSRW_MSTATUS_X5 = 0x30029073, CSRS_MSTATUS_X5 = 0x3002a073, CSRR_X6_MSTATUS = 0x30002373;

// `words` are placed at PC. `regs` presets registers over x_n = 0x1000 + n, `c` presets
// CSRs after arm() (so it may replace mtvec or mtval), `p` the privilege.
function setup(words, { regs = {}, c = {}, p, pc = PC } = {}) {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  rv32i(cpu);
  cpu.pc = pc;
  [].concat(words).forEach((word, i) => bus.ram.set([word & 0xff, word >>> 8 & 0xff, word >>> 16 & 0xff, word >>> 24 & 0xff], 0x400 + 4 * i));
  for (let n = 1; n < 32; n++) cpu.regs[n] = 0x1000 + n;
  for (const n in regs) cpu.regs[n] = regs[n];
  arm(cpu);
  for (const n in c) cpu.c[n] = c[n];
  if (p !== undefined) cpu.p = p;
  return { bus, cpu };
}

const hex = (n) => '0x' + (n >>> 0).toString(16);

// --- the CPU state ---------------------------------------------------------------

test('a new Cpu without rv32i has p 3 and its own Int32Array(4096) CSR file holding only misa 0x40101101', () => {
  const a = new Cpu(new Bus(4096)), b = new Cpu(new Bus(4096));
  assert.strictEqual(a.p, 3);
  assert.ok(a.c instanceof Int32Array);
  assert.equal(a.c.length, 4096);
  for (let n = 0; n < 4096; n++) assert.equal(a.c[n], n === MISA ? 0x40101101 : 0, 'csr ' + hex(n));
  a.c[MSCRATCH] = 5;
  assert.notStrictEqual(a.c, b.c);
  assert.equal(b.c[MSCRATCH], 0);
});

// --- trap entry: causes and mtval --------------------------------------------------

test('each trapping step records its cause and mtval, with mepc the pc it started on and pc = mtvec above 2**31', () => {
  const rows = [
    ['word 0 has no handler', { word: 0x00000000 }, 2, 0],
    ['MISC-MEM funct3 2', { word: 0x0000200f }, 2, 0],
    ['ECALL from M', { word: ECALL }, 11, 0],
    ['EBREAK', { word: EBREAK }, 3, 0],
    ['lw x6,0(x5) off the end of RAM', { word: 0x0002a303, regs: { 5: 0x1000 } }, 5, 0x1000],
    ['sw x6,0(x5) off the end of RAM', { word: 0x0062a023, regs: { 5: 0x1000 } }, 7, 0x1000],
    ['amoadd.w x6,x6,(x5) off the end of RAM', { word: 0x0062a32f, regs: { 5: 0x1000 } }, 5, 0x1000],
    ['fetch at 0x1000, outside memory', { word: 0, pc: 0x1000 }, 1, 0x1000],
    ['fetch straddling the end of RAM', { word: 0, pc: E - 2 }, 1, E - 2],
  ];
  for (const [label, { word, regs, pc }, cause, tval] of rows) {
    const { cpu } = setup(word, { regs, pc });
    expectTrap(cpu, cause, tval, { label });
  }
});

test('trap entry copies MIE to MPIE, clears MIE, records p in MPP, keeps other mstatus bits and leaves p 3', () => {
  const rows = [ // [mstatus before, p, mstatus after]
    [0x00000008, 3, 0x00001880],
    [0x80000080, 3, 0x80001800],
    [0x00001808, 0, 0x00000080],
  ];
  for (const [before, p, after] of rows) {
    const { cpu } = setup(EBREAK, { c: { [MSTATUS]: before }, p });
    expectTrap(cpu, 3, 0, { mstatus: after, label: 'mstatus ' + hex(before) + ' p ' + p });
  }
});

test('trap entry clears the LR reservation, so an SC in the handler fails', () => {
  const LR = 0x1002a32f, SC = 0x1862a3af; // lr.w x6,(x5) ; sc.w x7,x6,(x5)
  const { bus, cpu } = setup([LR, ECALL], { regs: { 5: V } });
  bus.ram.set([SC & 0xff, SC >>> 8 & 0xff, SC >>> 16 & 0xff, SC >>> 24 & 0xff], V - RAM_BASE);
  for (let i = 0; i < 3; i++) cpu.step();
  assert.equal(cpu.regs[7], 1);
  assert.strictEqual(cpu.pc, V + 4);
});

test('an error that is not a trap propagates unchanged and leaves pc, registers, CSRs and p alone', () => {
  const { cpu } = setup(0x0000000b);
  const boom = new Error();
  cpu.register(0x0b, () => { throw boom; });
  const before = snapshot(cpu);
  assert.throws(() => cpu.step(), (e) => e === boom);
  assert.strictEqual(cpu.pc, PC);
  assert.deepEqual(cpu.regs, before.regs);
  assert.deepEqual(cpu.c, before.c);
  assert.strictEqual(cpu.p, 3);
});

// --- interrupts ----------------------------------------------------------------------

test('a pending enabled interrupt is taken before the instruction runs, with MSIP 3, MTIP 7 and MEIP 11 ranked as 11 then 3 then 7', () => {
  const rows = [ // [mip, mie, mcause]
    [0x80, 0x80, 0x80000007],
    [0x08, 0x888, 0x80000003],
    [0x88, 0x88, 0x80000003],
    [0x888, 0x888, 0x8000000b],
  ];
  for (const [mip, mie, cause] of rows) {
    const { cpu } = setup(ADDI_X6_1, { c: { [MSTATUS]: 0x8, [MIP]: mip, [MIE]: mie } });
    expectTrap(cpu, cause, 0, { mstatus: 0x1880, label: 'mip ' + hex(mip) + ' mie ' + hex(mie) });
  }
});

test('an interrupt that is masked by mie, by MIE in M-mode or by having nothing pending lets the instruction run', () => {
  const cases = [
    ['MIE 0, mip = mie = MTIP', { [MSTATUS]: 0, [MIP]: 0x80, [MIE]: 0x80 }],
    ['MIE 1, mip MTIP, mie MSIE only', { [MSTATUS]: 8, [MIP]: 0x80, [MIE]: 0x08 }],
    ['MIE 1, nothing pending', { [MSTATUS]: 8, [MIP]: 0, [MIE]: 0x888 }],
  ];
  for (const [label, c] of cases) {
    const { cpu } = setup(ADDI_X6_1, { c });
    const before = snapshot(cpu);
    cpu.step();
    assert.equal(cpu.regs[6], 1, label + ' x6');
    assert.strictEqual(cpu.pc, PC + 4, label + ' pc');
    assert.deepEqual(cpu.c, before.c, label + ' CSRs');
    assert.strictEqual(cpu.p, 3, label + ' p');
  }
});

test('in user mode an interrupt is taken even with MIE 0, and the entry leaves mstatus 0 and p 3', () => {
  const { cpu } = setup(ADDI_X6_1, { c: { [MSTATUS]: 0, [MIP]: 0x80, [MIE]: 0x80 }, p: 0 });
  expectTrap(cpu, 0x80000007, 0, { mstatus: 0 });
});

test('MRET that sets MIE 1 re-enables a pending interrupt: it is taken on the next step with mepc the MRET target', () => {
  const T = PC + 0x100;
  const { cpu } = setup(MRET, { c: { [MSTATUS]: 0x1880, [MEPC]: T, [MIP]: 0x80, [MIE]: 0x80 } });
  cpu.step();
  assert.strictEqual(cpu.pc, T);
  assert.equal(cpu.c[MSTATUS] & 8, 8);
  expectTrap(cpu, 0x80000007, 0, { mstatus: 0x1880, mepc: T });
});

// --- MRET, WFI and privilege ---------------------------------------------------------

test('MRET jumps to mepc, sets MIE from MPIE, MPIE to 1 and MPP to 0, and takes p from the old MPP', () => {
  const T = PC + 0x100;
  const rows = [ // [mstatus before, mstatus after, p after]
    [0x00000080, 0x00000088, 0],
    [0x80001808, 0x80000080, 3],
  ];
  for (const [before, after, p] of rows) {
    const { cpu } = setup(MRET, { c: { [MSTATUS]: before, [MEPC]: T } });
    const snap = snapshot(cpu);
    cpu.step();
    const label = 'mstatus ' + hex(before);
    assert.strictEqual(cpu.pc, T, label + ' pc');
    assert.strictEqual(cpu.c[MSTATUS] >>> 0, after, label + ' mstatus');
    assert.strictEqual(cpu.p, p, label + ' p');
    assert.deepEqual(cpu.regs, snap.regs, label + ' registers');
    for (let n = 0; n < 4096; n++) if (n !== MSTATUS) assert.equal(cpu.c[n], snap.c[n], label + ' CSR ' + hex(n));
  }
});

test('WFI is a no-op in M and U, even with an interrupt pending and masked: only pc moves', () => {
  for (const [label, opts] of [
    ['p 3', { p: 3 }],
    ['p 0', { p: 0 }],
    ['p 3, MIE 0, mip = mie = MTIP', { p: 3, c: { [MSTATUS]: 0, [MIP]: 0x80, [MIE]: 0x80 } }],
  ]) {
    const { cpu } = setup(WFI, opts);
    const before = snapshot(cpu), p = cpu.p;
    cpu.step();
    assert.strictEqual(cpu.pc, PC + 4, label + ' pc');
    assert.deepEqual(cpu.regs, before.regs, label + ' registers');
    assert.deepEqual(cpu.c, before.c, label + ' CSRs');
    assert.strictEqual(cpu.p, p, label + ' p');
  }
});

test('WFI also sets cpu.w in M and U with no trap, and ECALL, EBREAK, MRET, a nop and the illegal 0x105000f3 leave it falsy', () => {
  for (const p of [3, 0]) {
    const { cpu } = setup(WFI, { p });
    const before = snapshot(cpu);
    cpu.step();
    assert.ok(cpu.w, 'p ' + p + ' w ' + cpu.w);
    assert.strictEqual(cpu.pc, PC + 4, 'p ' + p + ' pc');
    assert.equal(cpu.c[MCAUSE], before.c[MCAUSE], 'p ' + p + ' mcause');
  }
  for (const [label, word, p] of [
    ['ECALL in M', ECALL, 3],
    ['EBREAK in U', EBREAK, 0],
    ['MRET in M', MRET, 3],
    ['addi x0,x0,0', 0x00000013, 3],
    ['illegal 0x105000f3', 0x105000f3, 3],
  ]) {
    const { cpu } = setup(word, { p });
    cpu.step();
    assert.ok(!cpu.w, label + ' left w ' + cpu.w);
  }
});

test('in user mode MRET and every Zicsr word are illegal, and the CSR they name keeps its value', () => {
  const words = [MRET, 0x34002373, 0xf1402373, 0x30529073]; // mret ; csrr x6,mscratch ; csrr x6,mhartid ; csrw mtvec,t0
  for (const word of words) {
    const { cpu } = setup(word, { c: { [MSCRATCH]: 0x77 }, p: 0 });
    expectTrap(cpu, 2, 0, { mstatus: 0, label: 'word ' + hex(word) });
  }
});

test('ECALL reports cause 8 from U and 11 from M, EBREAK 3 from U, and each records the mode in MPP', () => {
  for (const [label, word, p, cause, mstatus] of [
    ['ecall from U', ECALL, 0, 8, 0],
    ['ecall from M', ECALL, 3, 11, 0x1800],
    ['ebreak from U', EBREAK, 0, 3, 0],
  ]) {
    const { cpu } = setup(word, { p });
    expectTrap(cpu, cause, 0, { mstatus, label });
  }
});

test('SRET, URET, SFENCE.VMA, MRET and WFI with a nonzero rd or rs1, ECALL with rd, and funct3 4 stay illegal in M', () => {
  const words = [0x10200073, 0x00200073, 0x12000073, 0x302000f3, 0x105000f3, 0x10508073, 0x000000f3, 0x00004073];
  for (const word of words) {
    const { cpu } = setup(word, { p: 3 });
    expectTrap(cpu, 2, 0, { label: 'word ' + hex(word) });
  }
});

// --- MPP is WARL ---------------------------------------------------------------------

function csrwThenRead(x5, write = CSRW_MSTATUS_X5) {
  const { cpu } = setup([write, CSRR_X6_MSTATUS], { regs: { 5: x5 } });
  cpu.step();
  cpu.step();
  return cpu.regs[6] >>> 0;
}

test('writing mstatus makes MPP bit 11 equal bit 12, so 1 reads as 0 and 2 as 3, and MRET then uses the legal value', () => {
  assert.equal(csrwThenRead(0x0800), 0);
  assert.equal(csrwThenRead(0x1000), 0x1800);
  assert.equal(csrwThenRead(0x1888), 0x1888);
  assert.equal(csrwThenRead(0x0808), 0x0008);
  assert.equal(csrwThenRead(0x0800, CSRS_MSTATUS_X5), 0);

  const { cpu } = setup([CSRW_MSTATUS_X5, MRET], { regs: { 5: 0x1000 }, c: { [MEPC]: PC + 0x100 } });
  cpu.step();
  cpu.step();
  assert.strictEqual(cpu.pc, PC + 0x100);
  assert.strictEqual(cpu.p, 3);
});
