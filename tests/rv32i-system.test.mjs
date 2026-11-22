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
// program's system call traps to the kernel, EBREAK is the debugger breakpoint.
// Until traps exist (Milestone 3) the environment is a host hook,
// cpu.ecall(cpu, word), set after rv32i(cpu) and read when the instruction runs.
// It sees cpu.pc on the instruction itself. If it returns, step() moves pc past
// the instruction; if it throws, the error escapes and pc stays put. With no hook
// the instruction is illegal. Of the funct3 0 SYSTEM words only those two exact encodings
// are legal: MRET, WFI and every stray bit are rejected first. The CSR instructions
// (funct3 1 to 3 and 5 to 7) are Zicsr, covered in zicsr.test.mjs; the words here
// name CSRs 0 and 1, which are not implemented, so they stay illegal.
//
// Every case builds a real Bus and Cpu, writes the word into RAM and runs it
// through cpu.step(). Words are literal hex from the spec, checked against the bit
// layout; the single-bit rows are generated so no field bit can be skipped.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu, IllegalInstructionError } from '../emulator/cpu.js';
import { Bus, RAM_BASE, hex } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';

const ECALL = 0x00000073, EBREAK = 0x00100073;
const MISC_MEM = 0x0f, SYSTEM = 0x73;

const addi = (rd, rs1, imm) => ((imm & 0xfff) << 20 | rs1 << 15 | rd << 7 | 0x13) >>> 0;

const PC = RAM_BASE + 0x400;

function putWord(bus, at, word) {
  bus.ram.set([word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff], at);
}

// The hook records its arguments, cpu.pc and a copy of the registers at call time.
function makeSpy(cpu) {
  const spy = (...args) => spy.calls.push({ args, pc: cpu.pc, regs: Int32Array.from(cpu.regs) });
  spy.calls = [];
  return spy;
}

// `hook: false` leaves cpu.ecall unset. The hook is installed after rv32i(cpu).
function setup(words, { hook = true } = {}) {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  rv32i(cpu);
  cpu.pc = PC;
  [].concat(words).forEach((word, i) => putWord(bus, 0x400 + 4 * i, word));
  for (let n = 1; n < 32; n++) cpu.regs[n] = 0x1000 + n;
  const spy = makeSpy(cpu);
  if (hook) cpu.ecall = spy;
  return { bus, cpu, spy, before: Int32Array.from(cpu.regs), ramBefore: Uint8Array.from(bus.ram) };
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

// A step that does nothing but move pc to PC + 4: no register, no RAM, no hook call.
function noop(word) {
  const { cpu, spy, before, bus, ramBefore } = setup(word);
  const label = hex(word);
  cpu.step();
  verify(cpu, before, label, PC + 4);
  assert.deepEqual(bus.ram, ramBefore, label + ' RAM changed');
  assert.equal(spy.calls.length, 0, label + ' hook called');
}

// A step that throws IllegalInstructionError(PC, word), then leaves every register
// and pc as they were, with the hook (when installed) never called.
function illegal(word, opts) {
  const { cpu, spy, before } = setup(word, opts);
  const label = hex(word);
  assert.throws(() => cpu.step(), (e) => {
    assert.ok(e instanceof IllegalInstructionError, label + ' error type, got ' + e);
    assert.strictEqual(e.pc, PC, label + ' error.pc');
    assert.strictEqual(e.instruction, word, label + ' error.instruction');
    return true;
  }, label + ' should throw');
  assert.deepEqual(cpu.regs, before, label + ' registers changed');
  assert.strictEqual(cpu.pc, PC, label + ' pc moved');
  assert.equal(spy.calls.length, 0, label + ' hook called');
}

// One ECALL or EBREAK step with the hook installed.
function hosted(word, hookFn) {
  const s = setup(word);
  if (hookFn) s.cpu.ecall = hookFn;
  return s;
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

test('MISC-MEM words with funct3 2 to 7 throw IllegalInstructionError, bare or with every other bit set', () => {
  for (const word of [
    0x0000200f, 0x0000300f, 0x0000400f, 0x0000500f, 0x0000600f, 0x0000700f, 0xffffaf8f, 0xffffff8f,
  ]) illegal(word);
  for (let f = 2; f < 8; f++) {
    illegal((MISC_MEM | f << 12 | 0xffff8f80) >>> 0);
    for (const bit of [7, 11, 15, 19, 20, 24, 31]) illegal((MISC_MEM | f << 12 | 1 << bit) >>> 0);
  }
});

// --- ECALL and EBREAK with a hook -------------------------------------------

test('ECALL calls the hook once with the cpu and 0x73, on its own pc, then pc moves to PC + 4', () => {
  const { cpu, spy, before } = setup(ECALL);
  cpu.step();
  assert.equal(spy.calls.length, 1);
  assert.strictEqual(spy.calls[0].args[0], cpu);
  assert.strictEqual(spy.calls[0].args[1], 0x73);
  assert.strictEqual(spy.calls[0].pc, PC);
  assert.deepEqual(spy.calls[0].regs, before);
  verify(cpu, before, 'ecall', PC + 4);
});

test('EBREAK calls the hook once with the cpu and 0x00100073, on its own pc, then pc moves to PC + 4', () => {
  const { cpu, spy, before } = setup(EBREAK);
  cpu.step();
  assert.equal(spy.calls.length, 1);
  assert.strictEqual(spy.calls[0].args[0], cpu);
  assert.strictEqual(spy.calls[0].args[1], 0x00100073);
  assert.strictEqual(spy.calls[0].pc, PC);
  assert.deepEqual(spy.calls[0].regs, before);
  verify(cpu, before, 'ebreak', PC + 4);
});

test('register writes made by the hook stay, and x0 is zero again after the step', () => {
  for (const word of [ECALL, EBREAK]) {
    const { cpu, before } = hosted(word, (c) => { c.regs[10] = 42; c.regs[0] = 7; });
    cpu.step();
    verify(cpu, before, hex(word), PC + 4, { 10: 42 });
  }
});

test('a hook that throws stops the step with that same error and pc stays on the instruction', () => {
  for (const word of [ECALL, EBREAK]) {
    const e = new Error('stop');
    const { cpu, spy, before } = hosted(word, () => { throw e; });
    assert.throws(() => cpu.step(), (got) => got === e, hex(word) + ' error identity');
    assert.strictEqual(cpu.pc, PC, hex(word) + ' pc after throw');
    assert.deepEqual(cpu.regs, before, hex(word) + ' registers after throw');
    cpu.ecall = spy;
    cpu.step();
    assert.equal(spy.calls.length, 1, hex(word) + ' hook calls on retry');
    assert.strictEqual(spy.calls[0].pc, PC, hex(word) + ' pc on retry');
    assert.strictEqual(cpu.pc, PC + 4, hex(word) + ' pc after retry');
  }
});

test('a hook that sets pc to target - 4 redirects the next pc to the target', () => {
  const T = RAM_BASE + 0x800;
  for (const word of [ECALL, EBREAK]) {
    const { cpu, before } = hosted(word, (c) => { c.pc = T - 4; });
    cpu.step();
    verify(cpu, before, hex(word), T);
  }
});

test('ECALL and EBREAK without a hook throw IllegalInstructionError and change nothing', () => {
  for (const word of [ECALL, EBREAK]) illegal(word, { hook: false });
});

// --- program ------------------------------------------------------------------

test('the riscv-tests pass tail runs five steps to the hook, then execution continues past the ecall', () => {
  const { cpu, before } = setup([
    0x0ff0000f, addi(3, 0, 1), addi(17, 0, 93), addi(10, 0, 0), ECALL, addi(5, 0, 2),
  ]);
  let record, done = false;
  cpu.ecall = (c) => {
    record = [c.regs[3], c.regs[17], c.regs[10], c.pc];
    done = true;
  };
  let steps = 0;
  while (!done && steps < 20) { cpu.step(); steps++; }
  assert.equal(steps, 5);
  assert.deepEqual(record, [1, 93, 0, PC + 16]);
  assert.strictEqual(cpu.pc, PC + 20);
  assert.equal(cpu.regs[5], before[5]);
  cpu.step();
  assert.equal(cpu.regs[5], 2);
  assert.strictEqual(cpu.pc, PC + 24);
});

// --- illegal SYSTEM words -----------------------------------------------------

test('MRET, SRET, WFI, SFENCE.VMA and every funct3 other than 0 on the unimplemented CSRs 0 and 1 are illegal and never reach the hook', () => {
  for (const word of [
    0x30200073, 0x10200073, 0x10500073, 0x12000073,
    0x00001073, 0x00002073, 0x00003073, 0x00004073, 0x00005073, 0x00006073, 0x00007073,
    0x00101073,
  ]) illegal(word);
});

test('SYSTEM words with a nonzero rd, rs1 or immediate are illegal and never reach the hook', () => {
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
      const { cpu, spy } = setup(word);
      cpu.step();
      assert.equal(spy.calls.length, 1, 'bit 20 hook calls');
      assert.strictEqual(spy.calls[0].args[1], EBREAK);
    } else illegal(word);
  }
});

test('setting any single bit of EBREAK other than bit 20 makes the word illegal', () => {
  for (let bit = 7; bit < 32; bit++) if (bit !== 20) illegal((EBREAK | 1 << bit) >>> 0);
});
