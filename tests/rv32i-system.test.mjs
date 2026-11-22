// Tests for emulator/rv32i.js: RV32I MISC-MEM (FENCE, FENCE.I) and SYSTEM (ECALL, EBREAK).
//
// FENCE orders memory accesses and FENCE.I makes stores visible to instruction
// fetch. This emulator has one hart that finishes every load and store in program
// order before the next instruction, and every step() fetches through the Bus with
// no decoded-instruction cache. There is nothing to order or flush, so both are
// no-ops: only pc moves. (A future decode cache would make FENCE.I flush it.)
// Their unused rd/rs1 fields, FENCE's fm/pred/succ bits and FENCE.I's immediate
// are ignored, as the manual requires of a base implementation.
//
// ECALL and EBREAK are requests to the "execution environment": in Linux a user
// program's system call traps to the kernel, EBREAK is the debugger breakpoint. Both
// take a trap (ECALL cause 8 from U and 11 from M, EBREAK cause 3), covered with the
// rest of trap entry in trap.test.mjs; here ECALL ends the riscv-tests pass tail and
// the illegal SYSTEM words are checked. Of the funct3 0 SYSTEM words only ECALL,
// EBREAK, WFI and MRET are legal (the last two are in trap.test.mjs): every stray bit
// is illegal. The CSR instructions (funct3 1 to 3 and 5 to 7) are Zicsr, covered in
// zicsr.test.mjs; the words here name CSRs 0 and 1, which are not implemented, so
// they stay illegal.
//
// Every case builds a real Bus and Cpu, writes the word into RAM and runs it
// through cpu.step(). Words are literal hex from the spec, checked against the bit
// layout; the single-bit rows are generated so no field bit can be skipped.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu } from '../emulator/cpu.js';
import { Bus, RAM_BASE, hex } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';
import { arm, expectTrap } from './trap-check.mjs';

const ECALL = 0x00000073, EBREAK = 0x00100073;
const MISC_MEM = 0x0f, SYSTEM = 0x73;

const addi = (rd, rs1, imm) => ((imm & 0xfff) << 20 | rs1 << 15 | rd << 7 | 0x13) >>> 0;

const PC = RAM_BASE + 0x400;

function putWord(bus, at, word) {
  bus.ram.set([word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff], at);
}

function setup(words) {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  rv32i(cpu);
  cpu.pc = PC;
  [].concat(words).forEach((word, i) => putWord(bus, 0x400 + 4 * i, word));
  for (let n = 1; n < 32; n++) cpu.regs[n] = 0x1000 + n;
  arm(cpu);
  return { bus, cpu, before: Int32Array.from(cpu.regs), ramBefore: Uint8Array.from(bus.ram) };
}

// pc is `want` (strictly, so unsigned), the registers named in `links` hold them
// as int32, every other register keeps its preset and x0 is zero.
function verify(cpu, before, label, want, links = {}) {
  assert.strictEqual(cpu.pc, want, label + ' pc ' + hex(cpu.pc) + ' want ' + hex(want));
  for (let n = 0; n < 32; n++) {
    const expected = n in links ? links[n] | 0 : n ? before[n] : 0;
    assert.equal(cpu.regs[n], expected, label + ' x' + n);
  }
}

// A step that does nothing but move pc to PC + 4: no register, no RAM, no CSR.
function noop(word) {
  const { cpu, before, bus, ramBefore } = setup(word);
  const cBefore = Int32Array.from(cpu.c), label = hex(word);
  cpu.step();
  verify(cpu, before, label, PC + 4);
  assert.deepEqual(bus.ram, ramBefore, label + ' RAM changed');
  assert.deepEqual(cpu.c, cBefore, label + ' CSRs changed');
}

// A step that traps with illegal instruction (cause 2, mtval 0), changing nothing else.
function illegal(word) {
  const { cpu } = setup(word);
  expectTrap(cpu, 2, 0, { label: hex(word) });
}

// --- FENCE and FENCE.I ------------------------------------------------------

test('FENCE only moves pc, whatever its pred, succ, fm, rd and rs1 fields hold', () => {
  for (const word of [
    0x0000000f, 0x0ff0000f, 0x0330000f, 0x8330000f, 0x0100000f, 0x000f8f8f, 0xffff8f8f,
  ]) noop(word);
});

test('FENCE ignores each non-funct3 bit set on its own, including rd and rs1 of x16 or more', () => {
  for (let bit = 7; bit < 32; bit++) {
    if (bit >= 12 && bit < 15) continue;
    noop((MISC_MEM | 1 << bit) >>> 0);
  }
});

test('FENCE.I only moves pc, whatever its rd, rs1 and immediate fields hold', () => {
  for (const word of [0x0000100f, 0x000f9f8f, 0xffff9f8f]) noop(word);
});

test('FENCE.I ignores each non-funct3 bit set on its own', () => {
  for (let bit = 7; bit < 32; bit++) {
    if (bit >= 12 && bit < 15) continue;
    noop((MISC_MEM | 1 << 12 | 1 << bit) >>> 0);
  }
});

test('MISC-MEM words with funct3 2 to 7 trap as illegal, bare or with every other bit set', () => {
  for (const word of [
    0x0000200f, 0x0000300f, 0x0000400f, 0x0000500f, 0x0000600f, 0x0000700f, 0xffffaf8f, 0xffffff8f,
  ]) illegal(word);
  for (let f = 2; f < 8; f++) {
    illegal((MISC_MEM | f << 12 | 0xffff8f80) >>> 0);
    for (const bit of [7, 11, 15, 19, 20, 24, 31]) illegal((MISC_MEM | f << 12 | 1 << bit) >>> 0);
  }
});

// --- program ------------------------------------------------------------------

test('the riscv-tests pass tail runs four steps, then its ECALL traps with cause 11 and mepc PC + 16', () => {
  const { cpu, before } = setup([
    0x0ff0000f, addi(3, 0, 1), addi(17, 0, 93), addi(10, 0, 0), ECALL, addi(5, 0, 2),
  ]);
  for (let i = 0; i < 4; i++) cpu.step();
  assert.deepEqual([cpu.regs[3], cpu.regs[17], cpu.regs[10], cpu.pc], [1, 93, 0, PC + 16]);
  expectTrap(cpu, 11, 0, { mepc: PC + 16 });
  assert.equal(cpu.regs[5], before[5]);
});

// --- illegal SYSTEM words -----------------------------------------------------

test('SRET, SFENCE.VMA and every funct3 other than 0 on the unimplemented CSRs 0 and 1 are illegal', () => {
  for (const word of [
    0x10200073, 0x12000073,
    0x00001073, 0x00002073, 0x00003073, 0x00004073, 0x00005073, 0x00006073, 0x00007073,
    0x00101073,
  ]) illegal(word);
});

test('SYSTEM words with a nonzero rd, rs1 or immediate are illegal', () => {
  for (const word of [
    0x000000f3, 0x00000ff3, 0x001000f3,
    0x00008073, 0x000f8073, 0x00108073,
    0x00200073, 0x00300073, 0x80000073, 0x80100073, 0xfff00073, 0xfffffff3,
  ]) illegal(word);
});

test('setting any single bit of ECALL other than bit 20 makes the word illegal, and bit 20 alone makes it EBREAK', () => {
  for (let bit = 7; bit < 32; bit++) {
    const word = (SYSTEM | 1 << bit) >>> 0;
    if (bit === 20) {
      const { cpu } = setup(word);
      expectTrap(cpu, 3, 0, { label: 'bit 20 is EBREAK' });
    } else illegal(word);
  }
});

test('setting any single bit of EBREAK other than bit 20 makes the word illegal', () => {
  for (let bit = 7; bit < 32; bit++) if (bit !== 20) illegal((EBREAK | 1 << bit) >>> 0);
});
